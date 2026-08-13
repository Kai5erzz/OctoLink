//! Deterministic MCU-shaped source for exercising the *existing* serial RX
//! contract without opening a COM device.  The virtual source only emits
//! valid OctoLink v1 binary frames; decoding remains a frontend concern just
//! as it is for a physical MCU.

use std::collections::VecDeque;

use crate::state::TelemetrySample;

pub const VIRTUAL_PORT_NAME: &str = "virtual://octolab-mcu";
pub const DEFAULT_SAMPLE_PERIOD_MS: u64 = 20;
pub const MIN_SAMPLE_PERIOD_MS: u64 = 10;
pub const MAX_SAMPLE_PERIOD_MS: u64 = 1_000;
/// Fixed OctoLink v1 metadata mappings used by physical-identification runs:
/// 249 is the per-sample sequence and 250 is MCU-local time in microseconds.
pub const MCU_SEQUENCE_VAR_ID: u16 = 249;
pub const MCU_TIMESTAMP_US_VAR_ID: u16 = 250;
pub const MCU_METADATA_VALUE_TYPE_U32: u8 = 2;

#[derive(Clone, Debug)]
pub struct VirtualSample {
    pub index: u64,
    pub time_seconds: f64,
    pub input_command: f64,
    pub input_applied: f64,
    pub output: f64,
    pub reference: Option<f64>,
}

#[derive(Clone, Debug)]
pub struct VirtualPlant {
    dt: f64,
    state: f64,
    delay_line: VecDeque<f64>,
    rng: u64,
    index: u64,
}

impl VirtualPlant {
    pub fn new(seed: u64, sample_period_ms: u64) -> Self {
        let dt = sample_period_ms as f64 / 1_000.0;
        let delay_samples = (0.08 / dt).round().max(0.0) as usize;
        Self {
            dt,
            state: 0.0,
            delay_line: VecDeque::from(vec![0.0; delay_samples]),
            rng: seed ^ 0x9E37_79B9_7F4A_7C15,
            index: 0,
        }
    }

    pub fn step(&mut self, command: f64, reference: Option<f64>) -> VirtualSample {
        let input_applied = apply_actuator(command);
        let output = self.state + self.noise() * 0.003;
        let delayed = if self.delay_line.is_empty() {
            input_applied
        } else {
            let delayed = self.delay_line.pop_front().unwrap_or(0.0);
            self.delay_line.push_back(input_applied);
            delayed
        };
        let a = (-self.dt / 0.42).exp();
        self.state = a * self.state + 1.65 * (1.0 - a) * delayed;
        let sample = VirtualSample {
            index: self.index,
            time_seconds: self.index as f64 * self.dt,
            input_command: command,
            input_applied,
            output,
            reference,
        };
        self.index += 1;
        sample
    }

    fn noise(&mut self) -> f64 {
        // A tiny deterministic, zero-mean source avoids a runtime rand
        // dependency and keeps exported bundles reproducible from the seed.
        self.rng = self
            .rng
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        let unit = ((self.rng >> 11) as f64) / ((1_u64 << 53) as f64);
        unit.mul_add(2.0, -1.0)
    }
}

pub fn normalized_period_ms(period: Option<u64>) -> u64 {
    period
        .unwrap_or(DEFAULT_SAMPLE_PERIOD_MS)
        .clamp(MIN_SAMPLE_PERIOD_MS, MAX_SAMPLE_PERIOD_MS)
}

pub fn generate_training(seed: u64, period_ms: u64, duration_ms: u64) -> Vec<VirtualSample> {
    let count = sample_count(duration_ms, period_ms);
    let mut plant = VirtualPlant::new(seed ^ 0x101, period_ms);
    let mut random = seed ^ 0xA17C0;
    let levels = [-1.15, -0.82, -0.52, 0.52, 0.82, 1.15];
    let mut level = 0.0;
    let mut hold_remaining = 0usize;
    let warmup = sample_count(1_000, period_ms);
    (0..count)
        .map(|index| {
            if index >= warmup && hold_remaining == 0 {
                random = next_random(random);
                level = levels[(random as usize) % levels.len()];
                let min_hold = sample_count(180, period_ms).max(1);
                let variable_hold = sample_count(300, period_ms).max(1);
                hold_remaining = min_hold + ((random >> 8) as usize % variable_hold);
            }
            if index >= warmup {
                hold_remaining = hold_remaining.saturating_sub(1);
            }
            plant.step(if index < warmup { 0.0 } else { level }, None)
        })
        .collect()
}

pub fn generate_validation(seed: u64, period_ms: u64, duration_ms: u64) -> Vec<VirtualSample> {
    let count = sample_count(duration_ms, period_ms);
    let mut plant = VirtualPlant::new(seed ^ 0x202, period_ms);
    let phase_a = phase(seed ^ 0xB41D8);
    let phase_b = phase(seed ^ 0xD003);
    (0..count)
        .map(|index| {
            let t = index as f64 * period_ms as f64 / 1_000.0;
            let warm = ((t - 0.5) / 0.8).clamp(0.0, 1.0);
            let command = warm
                * (0.66 * (std::f64::consts::TAU * 0.19 * t + phase_a).sin()
                    + 0.31 * (std::f64::consts::TAU * 0.047 * t + phase_b).sin());
            plant.step(command.clamp(-1.08, 1.08), None)
        })
        .collect()
}

pub fn live_sample(plant: &mut VirtualPlant) -> VirtualSample {
    let t = plant.index as f64 * plant.dt;
    let command = (0.72 * (std::f64::consts::TAU * 0.18 * t).sin()
        + 0.24 * (std::f64::consts::TAU * 0.061 * t + 0.7).sin())
    .clamp(-1.0, 1.0);
    plant.step(command, None)
}

/// Packs scalar values into the legacy OctoLink v1 framing accepted by the
/// current `decodeOctolinkFrames` implementation (A5 5A, little-endian).
pub fn encode_live_frames(sample: &VirtualSample) -> Vec<u8> {
    let torque = sample.input_applied * 0.42;
    let command_rpm = sample.input_command * 1_000.0;
    let feedback_rpm = sample.output * 1_000.0;
    let temperature_c = 31.0 + sample.output.abs() * 6.0;
    let control_error = sample.input_command - sample.output;
    // A sample group always begins with stream 230, followed by its scalar
    // telemetry, the sample sequence, and MCU-local microsecond metadata.
    // Saturation is deliberate:
    // the wire protocol is u32 and should never wrap into a false timestamp or
    // sequence after its representable range is exhausted.
    let mcu_sequence = mcu_sequence(sample);
    let mcu_timestamp_us = mcu_timestamp_us(sample);
    let mut bytes = Vec::with_capacity(7 * 14 + 2 * 11);
    bytes.extend(encode_u8(230, 1)); // running state
    bytes.extend(encode_u8(231, 7)); // deterministic motor identifier
    bytes.extend(encode_f32(235, torque as f32));
    bytes.extend(encode_f32(236, command_rpm as f32));
    bytes.extend(encode_f32(240, feedback_rpm as f32));
    bytes.extend(encode_f32(242, temperature_c as f32));
    bytes.extend(encode_f32(248, control_error as f32));
    bytes.extend(encode_u32(MCU_SEQUENCE_VAR_ID, mcu_sequence));
    bytes.extend(encode_u32(MCU_TIMESTAMP_US_VAR_ID, mcu_timestamp_us));
    bytes
}

pub fn telemetry_for_sample(sample: &VirtualSample, timestamp_ms: u128) -> Vec<TelemetrySample> {
    let fields = [
        ("stream:230", "driver_state", 1.0),
        ("stream:231", "motor_id", 7.0),
        ("stream:235", "motor_torque_Nm", sample.input_applied * 0.42),
        (
            "stream:236",
            "commanded_speed_rpm",
            sample.input_command * 1_000.0,
        ),
        ("stream:240", "speed_feedback_rpm", sample.output * 1_000.0),
        (
            "stream:242",
            "driver_temperature_C",
            31.0 + sample.output.abs() * 6.0,
        ),
        (
            "stream:248",
            "control_error",
            sample.input_command - sample.output,
        ),
        ("stream:249", "mcu_sequence", mcu_sequence(sample) as f64),
        (
            "stream:250",
            "mcu_timestamp_us",
            mcu_timestamp_us(sample) as f64,
        ),
    ];
    fields
        .into_iter()
        .map(|(key, label, value)| TelemetrySample {
            timestamp_ms,
            source: "stream".to_string(),
            key: key.to_string(),
            label: Some(format!("{label} {key}")),
            value: Some(value),
            text: Some(format!("{value:.6}")),
            raw: None,
        })
        .collect()
}

fn sample_count(duration_ms: u64, period_ms: u64) -> usize {
    (duration_ms / period_ms).clamp(1, 20_000) as usize
}

fn apply_actuator(command: f64) -> f64 {
    let limited = command.clamp(-1.0, 1.0);
    if limited.abs() <= 0.025 {
        0.0
    } else {
        limited.signum() * (limited.abs() - 0.025)
    }
}

fn next_random(value: u64) -> u64 {
    value
        .wrapping_mul(6_364_136_223_846_793_005)
        .wrapping_add(1_442_695_040_888_963_407)
}

fn phase(seed: u64) -> f64 {
    let value = next_random(seed) >> 11;
    value as f64 / ((1_u64 << 53) as f64) * std::f64::consts::TAU
}

fn encode_u8(var_id: u16, value: u8) -> Vec<u8> {
    encode_frame(var_id, 7, &[value])
}

fn encode_f32(var_id: u16, value: f32) -> Vec<u8> {
    encode_frame(var_id, 3, &value.to_le_bytes())
}

fn encode_u32(var_id: u16, value: u32) -> Vec<u8> {
    encode_frame(var_id, MCU_METADATA_VALUE_TYPE_U32, &value.to_le_bytes())
}

fn mcu_timestamp_us(sample: &VirtualSample) -> u32 {
    // `time_seconds` is deterministic for normal samples, but guard manually
    // constructed/non-finite values as well as the u32 wire limit.
    let microseconds = (sample.time_seconds * 1_000_000.0).round();
    if microseconds.is_nan() || microseconds <= 0.0 {
        0
    } else if microseconds >= u32::MAX as f64 {
        u32::MAX
    } else {
        microseconds as u32
    }
}

fn mcu_sequence(sample: &VirtualSample) -> u32 {
    u32::try_from(sample.index).unwrap_or(u32::MAX)
}

fn encode_frame(var_id: u16, value_type: u8, payload: &[u8]) -> Vec<u8> {
    let mut frame = vec![
        0xA5,
        0x5A,
        1,
        var_id as u8,
        (var_id >> 8) as u8,
        value_type,
        0,
    ];
    frame.extend((payload.len() as u16).to_le_bytes());
    frame.extend(payload);
    let crc = frame[2..].iter().fold(0_u8, |crc, byte| crc ^ byte);
    frame.push(crc);
    frame
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frames_follow_the_existing_octolink_v1_contract() {
        let sample = VirtualPlant::new(7, 20).step(0.5, None);
        let bytes = encode_live_frames(&sample);
        assert_eq!(bytes[0..3], [0xA5, 0x5A, 1]);
        assert_eq!(bytes.len(), 7 * 14 + 2 * 11);
        let mut cursor = 0;
        let mut frames = Vec::new();
        while cursor < bytes.len() {
            let var_id = bytes[cursor + 3] as u16 | ((bytes[cursor + 4] as u16) << 8);
            let value_type = bytes[cursor + 5];
            let payload_len = bytes[cursor + 7] as usize | ((bytes[cursor + 8] as usize) << 8);
            let crc_index = cursor + 9 + payload_len;
            assert_eq!(
                bytes[cursor + 2..crc_index]
                    .iter()
                    .fold(0_u8, |crc, byte| crc ^ byte),
                bytes[crc_index]
            );
            frames.push((var_id, value_type, bytes[cursor + 9..crc_index].to_vec()));
            cursor = crc_index + 1;
        }
        assert_eq!(frames[0].0, 230);
        assert_eq!(
            frames[7],
            (MCU_SEQUENCE_VAR_ID, 2, 0_u32.to_le_bytes().to_vec())
        );
        assert_eq!(
            frames[8],
            (MCU_TIMESTAMP_US_VAR_ID, 2, 0_u32.to_le_bytes().to_vec())
        );
    }

    #[test]
    fn generated_runs_are_deterministic_and_independent() {
        let first = generate_training(20260802, 20, 2_000);
        let second = generate_training(20260802, 20, 2_000);
        let validation = generate_validation(20260802, 20, 2_000);
        assert_eq!(first.len(), 100);
        assert_eq!(first[30].input_command, second[30].input_command);
        assert_ne!(first[70].input_command, validation[70].input_command);
    }

    #[test]
    fn metadata_saturates_instead_of_wrapping() {
        let sample = VirtualSample {
            index: u64::MAX,
            time_seconds: f64::INFINITY,
            input_command: 0.0,
            input_applied: 0.0,
            output: 0.0,
            reference: None,
        };
        assert_eq!(mcu_timestamp_us(&sample), u32::MAX);
        assert_eq!(mcu_sequence(&sample), u32::MAX);
    }

    #[test]
    fn metadata_uses_rounded_mcu_time_and_sample_index() {
        let sample = VirtualSample {
            index: 42,
            time_seconds: 0.0236,
            input_command: 0.0,
            input_applied: 0.0,
            output: 0.0,
            reference: None,
        };
        assert_eq!(mcu_timestamp_us(&sample), 23_600);
        assert_eq!(mcu_sequence(&sample), 42);
        let telemetry = telemetry_for_sample(&sample, 1);
        assert_eq!(telemetry.len(), 9);
        assert_eq!(telemetry[7].key, "stream:249");
        assert_eq!(telemetry[8].key, "stream:250");
        assert_eq!(
            telemetry[7].label.as_deref(),
            Some("mcu_sequence stream:249")
        );
        assert_eq!(
            telemetry[8].label.as_deref(),
            Some("mcu_timestamp_us stream:250")
        );
    }
}
