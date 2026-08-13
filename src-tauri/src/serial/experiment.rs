//! Raw physical-serial experiment evidence capture.
//!
//! This module intentionally observes bytes only.  It has no access to a
//! serial writer and cannot be used as a safety controller for hardware.

use std::io::Write;

use serde_json::{json, Value};

use crate::state::SerialExperimentState;

/// Called from the existing physical serial reader just before `serial-rx` is
/// emitted.  A capture only accepts its armed physical port, preserving the
/// separation from `virtual://octolab-mcu`.
pub fn record_serial_bytes(
    state: &SerialExperimentState,
    port_name: &str,
    bytes: &[u8],
    received_at_ms: u128,
) {
    if bytes.is_empty() {
        return;
    }
    let (receive_sequence, event) = {
        let mut session_guard = state
            .session
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let Some(session) = session_guard.as_mut() else {
            return;
        };
        if session.phase != "capturing" || session.port_name != port_name {
            return;
        }
        let mut metadata_records = parse_metadata_records(bytes);
        metadata_records.extend(parse_octolink_metadata_records(state, bytes));
        session.received_chunks += 1;
        session.received_bytes += bytes.len() as u64;
        let receive_sequence = session.received_chunks;
        for metadata in &metadata_records {
            if let Some(mcu_time_ms) = metadata.mcu_time_ms {
                session.mcu_timestamp_count += 1;
                session.first_mcu_timestamp_ms.get_or_insert(mcu_time_ms);
                session.last_mcu_timestamp_ms = Some(mcu_time_ms);
            }
            if let Some(sequence) = metadata.sequence {
                session.mcu_sequence_count += 1;
                if let Some(previous) = session.last_mcu_sequence {
                    if sequence > previous + 1 {
                        session.dropped_sequence_count += sequence - previous - 1;
                    } else if sequence <= previous {
                        session.out_of_order_sequence_count += 1;
                    }
                } else {
                    session.first_mcu_sequence = Some(sequence);
                }
                session.last_mcu_sequence = Some(sequence);
            }
        }
        (
            receive_sequence,
            json!({
                "type": "SERIAL_RX",
                "receivedAtMs": received_at_ms,
                "receiveSequence": receive_sequence,
                "byteLength": bytes.len(),
                "mcuMetadata": metadata_records.iter().map(|metadata| json!({
                    "mcuTimeMs": metadata.mcu_time_ms,
                    "mcuSequence": metadata.sequence,
                })).collect::<Vec<_>>(),
            }),
        )
    };

    if let Err(error) = write_capture_bytes(state, bytes, &event) {
        let mut session_guard = state
            .session
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        if let Some(session) = session_guard.as_mut() {
            session.phase = "failed".to_string();
            session.last_error = Some(error);
        }
    }

    let _ = receive_sequence; // retained in capture.jsonl as external evidence.
}

pub fn flush_and_close_files(state: &SerialExperimentState) -> Result<(), String> {
    for file_slot in [&state.raw_file, &state.capture_file] {
        let mut file = file_slot.lock().map_err(|error| error.to_string())?;
        if let Some(mut open_file) = file.take() {
            open_file
                .flush()
                .map_err(|error| format!("Failed to flush capture evidence: {error}"))?;
            open_file
                .sync_all()
                .map_err(|error| format!("Failed to sync capture evidence: {error}"))?;
        }
    }
    Ok(())
}

fn write_capture_bytes(
    state: &SerialExperimentState,
    bytes: &[u8],
    event: &Value,
) -> Result<(), String> {
    {
        let mut raw = state.raw_file.lock().map_err(|error| error.to_string())?;
        let file = raw
            .as_mut()
            .ok_or_else(|| "Raw experiment telemetry file is not open".to_string())?;
        file.write_all(bytes)
            .map_err(|error| format!("Failed to write raw experiment telemetry: {error}"))?;
    }
    let mut capture = state
        .capture_file
        .lock()
        .map_err(|error| error.to_string())?;
    let file = capture
        .as_mut()
        .ok_or_else(|| "Experiment metadata file is not open".to_string())?;
    serde_json::to_writer(&mut *file, event)
        .map_err(|error| format!("Failed to serialize experiment metadata: {error}"))?;
    file.write_all(b"\n")
        .map_err(|error| format!("Failed to write experiment metadata: {error}"))
}

#[derive(Default)]
struct Metadata {
    mcu_time_ms: Option<u64>,
    sequence: Option<u64>,
}

/// Retain legacy JSON/key-value metadata when older firmware provides it.
/// The physical identification profile uses dedicated binary frames 249/250;
/// this text path is evidence accounting only and is never used to reconstruct
/// the analysis time axis.
fn parse_metadata_records(bytes: &[u8]) -> Vec<Metadata> {
    let Ok(text) = std::str::from_utf8(bytes) else {
        return Vec::new();
    };
    let mut metadata_records = Vec::new();
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        if let Ok(Value::Object(object)) = serde_json::from_str::<Value>(line) {
            let mcu_time_ms = numeric_field(&object, &["mcuTimeMs", "mcu_time_ms"]);
            let sequence = numeric_field(&object, &["sequence", "seq", "mcuSequence"]);
            if mcu_time_ms.is_some() || sequence.is_some() {
                metadata_records.push(Metadata {
                    mcu_time_ms,
                    sequence,
                });
                continue;
            }
        }
        let mcu_time_ms = key_value_number(line, &["mcu_time_ms", "mcuTimeMs"]);
        let sequence = key_value_number(line, &["sequence", "seq", "mcuSequence"]);
        if mcu_time_ms.is_some() || sequence.is_some() {
            metadata_records.push(Metadata {
                mcu_time_ms,
                sequence,
            });
        }
    }
    metadata_records
}

/// Extract mandatory physical-profile metadata from OctoLink binary frames.
/// Serial reads may split a frame at any byte, so the undecoded suffix lives
/// in `SerialExperimentState` until the next chunk arrives. Invalid bytes are
/// only skipped for metadata accounting; the immutable raw stream remains
/// untouched and the strict Python importer will still reject corruption.
fn parse_octolink_metadata_records(state: &SerialExperimentState, bytes: &[u8]) -> Vec<Metadata> {
    const MAX_TRACKED_PAYLOAD: usize = 8 * 1024;
    let mut buffer = state
        .binary_frame_buffer
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    buffer.extend_from_slice(bytes);
    let mut records = Vec::new();
    loop {
        let Some(magic) = buffer.windows(2).position(|window| window == [0xA5, 0x5A]) else {
            let keep_trailing_magic = buffer.last().copied() == Some(0xA5);
            buffer.clear();
            if keep_trailing_magic {
                buffer.push(0xA5);
            }
            break;
        };
        if magic > 0 {
            buffer.drain(..magic);
        }
        if buffer.len() < 10 {
            break;
        }
        let payload_len = usize::from(buffer[7]) | (usize::from(buffer[8]) << 8);
        if payload_len > MAX_TRACKED_PAYLOAD {
            buffer.drain(..1);
            continue;
        }
        let frame_len = 10 + payload_len;
        if buffer.len() < frame_len {
            break;
        }
        let crc_index = 9 + payload_len;
        let crc = buffer[2..crc_index]
            .iter()
            .fold(0_u8, |value, byte| value ^ byte);
        if crc != buffer[crc_index] {
            buffer.drain(..1);
            continue;
        }
        let version = buffer[2];
        let var_id = u16::from(buffer[3]) | (u16::from(buffer[4]) << 8);
        let value_type = buffer[5];
        let shape_len = buffer[6];
        if version == 1 && value_type == 2 && shape_len == 0 && payload_len == 4 {
            let value = u32::from_le_bytes([buffer[9], buffer[10], buffer[11], buffer[12]]) as u64;
            match var_id {
                249 => records.push(Metadata {
                    mcu_time_ms: None,
                    sequence: Some(value),
                }),
                250 => records.push(Metadata {
                    mcu_time_ms: Some(value / 1_000),
                    sequence: None,
                }),
                _ => {}
            }
        }
        buffer.drain(..frame_len);
    }
    records
}

fn numeric_field(object: &serde_json::Map<String, Value>, names: &[&str]) -> Option<u64> {
    names.iter().find_map(|name| match object.get(*name) {
        Some(Value::Number(value)) => value.as_u64(),
        Some(Value::String(value)) => value.parse::<u64>().ok(),
        _ => None,
    })
}

fn key_value_number(line: &str, names: &[&str]) -> Option<u64> {
    names.iter().find_map(|name| {
        let start = line.find(name)? + name.len();
        let suffix = line[start..].trim_start_matches(|character| {
            character == '=' || character == ':' || character == ' '
        });
        let digits: String = suffix
            .chars()
            .take_while(|character| character.is_ascii_digit())
            .collect();
        digits.parse::<u64>().ok()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_optional_json_and_key_value_metadata() {
        let json = parse_metadata_records(br#"{"mcuTimeMs":120,"sequence":44}"#);
        assert_eq!(json[0].mcu_time_ms, Some(120));
        assert_eq!(json[0].sequence, Some(44));
        let key_value = parse_metadata_records(b"rpm=42 mcu_time_ms=121 seq=46\n");
        assert_eq!(key_value[0].mcu_time_ms, Some(121));
        assert_eq!(key_value[0].sequence, Some(46));
        let many = parse_metadata_records(b"mcu_time_ms=122 seq=47\nmcu_time_ms=123 seq=48\n");
        assert_eq!(many.len(), 2);
        let binary = parse_metadata_records(&[0xA5, 0x5A, 1, 0]);
        assert!(binary.is_empty());
    }

    #[test]
    fn extracts_binary_sequence_and_microsecond_time_across_chunks() {
        let state = crate::state::init_serial_experiment_state();
        let frame = |var_id: u16, value: u32| {
            let mut bytes = vec![0xA5, 0x5A, 1, var_id as u8, (var_id >> 8) as u8, 2, 0, 4, 0];
            bytes.extend(value.to_le_bytes());
            let crc = bytes[2..].iter().fold(0_u8, |crc, byte| crc ^ byte);
            bytes.push(crc);
            bytes
        };
        let mut stream = frame(249, 42);
        stream.extend(frame(250, 1_234_567));
        assert!(parse_octolink_metadata_records(&state, &stream[..7]).is_empty());
        let metadata = parse_octolink_metadata_records(&state, &stream[7..]);
        assert_eq!(metadata.len(), 2);
        assert_eq!(metadata[0].sequence, Some(42));
        assert_eq!(metadata[1].mcu_time_ms, Some(1_234));
    }
}
