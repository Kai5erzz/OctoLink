//! Tauri entry points for a safe, opt-in virtual MCU serial source.
//!
//! The source never opens, writes to, or interferes with a physical serial
//! port.  It produces `serial-rx` events with the same payload as the real
//! reader and records the same values into telemetry history.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::json;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, State};

use crate::octolab;
use crate::serial::virtual_mcu::{
    encode_live_frames, generate_training, generate_validation, live_sample, normalized_period_ms,
    telemetry_for_sample, VirtualPlant, VirtualSample, VIRTUAL_PORT_NAME,
};
use crate::state::{TelemetryHistoryState, VirtualMcuState};
use crate::types::{
    SerialRxEvent, VirtualMcuBundleResult, VirtualMcuGenerateRequest, VirtualMcuStartRequest,
    VirtualMcuStatus,
};
use crate::utils::time::timestamp_ms;

const DEFAULT_TRAINING_DURATION_MS: u64 = 28_000;
const DEFAULT_VALIDATION_DURATION_MS: u64 = 20_000;
const MAX_EXPORT_DURATION_MS: u64 = 400_000;

#[tauri::command]
pub fn virtual_mcu_start(
    request: VirtualMcuStartRequest,
    app: AppHandle,
    state: State<'_, VirtualMcuState>,
    telemetry: State<'_, TelemetryHistoryState>,
) -> Result<VirtualMcuStatus, String> {
    let period_ms = normalized_period_ms(request.sample_period_ms);
    let seed = request.seed.unwrap_or(20_260_802);
    let generation = state.generation.fetch_add(1, Ordering::SeqCst) + 1;
    let session_id = format!("virtual-mcu-{seed}-{generation}");

    state.running.store(false, Ordering::SeqCst);
    if let Ok(mut value) = state.session_id.lock() {
        *value = Some(session_id);
    }
    if let Ok(mut value) = state.seed.lock() {
        *value = Some(seed);
    }
    if let Ok(mut value) = state.sample_period_ms.lock() {
        *value = period_ms;
    }
    if let Ok(mut value) = state.emitted_samples.lock() {
        *value = 0;
    }
    if let Ok(mut value) = state.last_error.lock() {
        *value = None;
    }
    state.running.store(true, Ordering::SeqCst);

    spawn_virtual_source(
        app.clone(),
        Arc::clone(&state.running),
        Arc::clone(&state.generation),
        generation,
        Arc::clone(&state.emitted_samples),
        Arc::clone(&state.last_error),
        telemetry.inner().clone(),
        seed,
        period_ms,
    );
    let _ = app.emit("serial-status-updated", &());
    Ok(virtual_mcu_status_inner(&state))
}

#[tauri::command]
pub fn virtual_mcu_stop(
    app: AppHandle,
    state: State<'_, VirtualMcuState>,
) -> Result<VirtualMcuStatus, String> {
    state.running.store(false, Ordering::SeqCst);
    state.generation.fetch_add(1, Ordering::SeqCst);
    let _ = app.emit("serial-status-updated", &());
    Ok(virtual_mcu_status_inner(&state))
}

#[tauri::command]
pub fn virtual_mcu_status(state: State<'_, VirtualMcuState>) -> Result<VirtualMcuStatus, String> {
    Ok(virtual_mcu_status_inner(&state))
}

#[tauri::command]
pub fn virtual_mcu_generate_run_bundles(
    request: VirtualMcuGenerateRequest,
    state: State<'_, VirtualMcuState>,
    telemetry: State<'_, TelemetryHistoryState>,
) -> Result<VirtualMcuBundleResult, String> {
    let period_ms = normalized_period_ms(request.sample_period_ms);
    let seed = request.seed.unwrap_or(20_260_802);
    let training_duration_ms = request
        .training_duration_ms
        .unwrap_or(DEFAULT_TRAINING_DURATION_MS)
        .clamp(period_ms, MAX_EXPORT_DURATION_MS);
    let validation_duration_ms = request
        .validation_duration_ms
        .unwrap_or(DEFAULT_VALIDATION_DURATION_MS)
        .clamp(period_ms, MAX_EXPORT_DURATION_MS);
    let training = generate_training(seed, period_ms, training_duration_ms);
    let validation = generate_validation(seed, period_ms, validation_duration_ms);

    let current_dir = std::env::current_dir()
        .map_err(|error| format!("Failed to resolve current directory: {error}"))?;
    let workspace = octolab::canonical_workspace(request.workspace_path.as_deref(), &current_dir)?;
    let runs_dir = octolab::prepare_runs_directory(&workspace)?;
    let run_id = format!("virtual-mcu-{}-{seed}", timestamp_ms());
    let run_dir = create_new_run_directory(&runs_dir, &run_id)?;
    let training_dir = run_dir.join("training-run");
    let validation_dir = run_dir.join("validation-run");
    write_bundle(
        &training_dir,
        &run_id,
        "identification-training",
        "seeded-variable-amplitude-prbs",
        seed,
        period_ms,
        &training,
    )?;
    write_bundle(
        &validation_dir,
        &run_id,
        "independent-validation",
        "seeded-multisine",
        seed,
        period_ms,
        &validation,
    )?;
    fs::write(
        run_dir.join("virtual-mcu.json"),
        serde_json::to_vec_pretty(&json!({
            "schemaVersion": "octolink.virtual-mcu/v1",
            "source": VIRTUAL_PORT_NAME,
            "seed": seed,
            "samplePeriodMs": period_ms,
            "trainingRun": "training-run",
            "validationRun": "validation-run"
        }))
        .map_err(|error| format!("Failed to serialize virtual MCU metadata: {error}"))?,
    )
    .map_err(|error| format!("Failed to write virtual MCU metadata: {error}"))?;

    // The exported series are also immediately available to the existing
    // agent telemetry tools.  Timestamps are monotonic but not presented as
    // real wall-clock measurements; manifests retain the MCU time column.
    let now = timestamp_ms();
    let mut telemetry_samples = Vec::with_capacity((training.len() + validation.len()) * 9);
    telemetry_samples.extend(training.iter().flat_map(|sample| {
        telemetry_for_sample(
            sample,
            now.saturating_add((sample.time_seconds * 1_000.0) as u128),
        )
    }));
    let validation_base = now.saturating_add(training_duration_ms as u128 + period_ms as u128);
    telemetry_samples.extend(validation.iter().flat_map(|sample| {
        telemetry_for_sample(
            sample,
            validation_base.saturating_add((sample.time_seconds * 1_000.0) as u128),
        )
    }));
    telemetry.record_samples(telemetry_samples);
    if let Ok(mut last_error) = state.last_error.lock() {
        *last_error = None;
    }

    Ok(VirtualMcuBundleResult {
        run_id,
        run_dir: run_dir.to_string_lossy().into_owned(),
        training_samples: training.len(),
        validation_samples: validation.len(),
        training_bundle_dir: training_dir.to_string_lossy().into_owned(),
        validation_bundle_dir: validation_dir.to_string_lossy().into_owned(),
    })
}

pub fn virtual_mcu_status_inner(state: &VirtualMcuState) -> VirtualMcuStatus {
    let running = state.running.load(Ordering::SeqCst);
    let session_id = state
        .session_id
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .clone();
    let seed = *state.seed.lock().unwrap_or_else(|error| error.into_inner());
    let sample_period_ms = *state
        .sample_period_ms
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    let emitted_samples = *state
        .emitted_samples
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    let last_error = state
        .last_error
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .clone();
    VirtualMcuStatus {
        running,
        port_name: VIRTUAL_PORT_NAME.to_string(),
        session_id,
        seed,
        sample_period_ms,
        emitted_samples,
        last_error,
        message: if running {
            format!("Virtual MCU streaming at {sample_period_ms} ms")
        } else {
            "Virtual MCU stopped".to_string()
        },
    }
}

fn spawn_virtual_source(
    app: AppHandle,
    running: Arc<std::sync::atomic::AtomicBool>,
    generation: Arc<std::sync::atomic::AtomicU64>,
    expected_generation: u64,
    emitted_samples: Arc<Mutex<u64>>,
    last_error: Arc<Mutex<Option<String>>>,
    telemetry: TelemetryHistoryState,
    seed: u64,
    period_ms: u64,
) {
    std::thread::spawn(move || {
        let mut plant = VirtualPlant::new(seed, period_ms);
        while running.load(Ordering::SeqCst)
            && generation.load(Ordering::SeqCst) == expected_generation
        {
            let sample = live_sample(&mut plant);
            let bytes = encode_live_frames(&sample);
            let event = SerialRxEvent {
                port_name: VIRTUAL_PORT_NAME.to_string(),
                text_lossy: String::from_utf8_lossy(&bytes).into_owned(),
                bytes,
                timestamp_ms: timestamp_ms(),
            };
            if let Err(error) = app.emit("serial-rx", event) {
                if let Ok(mut value) = last_error.lock() {
                    *value = Some(format!("Failed to emit virtual serial data: {error}"));
                }
                break;
            }
            telemetry.record_samples(telemetry_for_sample(&sample, timestamp_ms()));
            if let Ok(mut count) = emitted_samples.lock() {
                *count += 1;
            }
            std::thread::sleep(Duration::from_millis(period_ms));
        }
    });
}

fn create_new_run_directory(runs_dir: &Path, run_id: &str) -> Result<PathBuf, String> {
    let run_dir = runs_dir.join(run_id);
    fs::create_dir(&run_dir).map_err(|error| {
        format!(
            "Failed to create virtual MCU run directory ({}): {error}",
            run_dir.display()
        )
    })?;
    Ok(run_dir)
}

fn write_bundle(
    directory: &Path,
    run_id: &str,
    role: &str,
    excitation: &str,
    seed: u64,
    period_ms: u64,
    samples: &[VirtualSample],
) -> Result<(), String> {
    fs::create_dir(directory)
        .map_err(|error| format!("Failed to create bundle directory: {error}"))?;
    let telemetry_path = directory.join("telemetry.csv");
    let mut telemetry = fs::File::create(&telemetry_path)
        .map_err(|error| format!("Failed to create virtual MCU telemetry: {error}"))?;
    writeln!(
        telemetry,
        "sample_index,mcu_time_s,input_command,input_applied,output,reference"
    )
    .map_err(|error| format!("Failed to write virtual MCU telemetry header: {error}"))?;
    for sample in samples {
        writeln!(
            telemetry,
            "{},{:.9},{:.12},{:.12},{:.12},{}",
            sample.index,
            sample.time_seconds,
            sample.input_command,
            sample.input_applied,
            sample.output,
            sample
                .reference
                .map(|value| format!("{value:.12}"))
                .unwrap_or_default()
        )
        .map_err(|error| format!("Failed to write virtual MCU telemetry: {error}"))?;
    }
    telemetry
        .flush()
        .map_err(|error| format!("Failed to finalize virtual MCU telemetry: {error}"))?;
    let checksum = sha256_file(&telemetry_path)?;
    // Preserve the exact binary stream that a physical target would have put
    // on the wire.  CSV remains the stable V1 import surface; this artifact
    // is an auditable evidence attachment and is optional for older bundles.
    let raw_telemetry_path = directory.join("telemetry.bin");
    let mut raw_telemetry = Vec::with_capacity(samples.len() * 92);
    for sample in samples {
        raw_telemetry.extend(encode_live_frames(sample));
    }
    fs::write(&raw_telemetry_path, &raw_telemetry)
        .map_err(|error| format!("Failed to write virtual MCU binary telemetry: {error}"))?;
    let raw_telemetry_checksum = sha256_file(&raw_telemetry_path)?;
    write_json(
        &directory.join("manifest.json"),
        &json!({
            "schemaVersion": "octolab.run-bundle/v1",
            "runId": run_id,
            "role": role,
            "excitation": excitation,
            "seed": seed,
            "samplePeriodSeconds": period_ms as f64 / 1000.0,
            "sampleCount": samples.len(),
            "signals": ["input_command", "input_applied", "output"],
            "telemetry": "telemetry.csv",
            "telemetrySha256": checksum,
            "rawTelemetry": {
                "format": "octolink.binary/v1",
                "path": "telemetry.bin",
                "sha256": raw_telemetry_checksum,
                "byteLength": raw_telemetry.len(),
                "framesPerSample": 9
            }
        }),
    )?;
    let mut events = fs::File::create(directory.join("events.jsonl"))
        .map_err(|error| format!("Failed to create virtual MCU event log: {error}"))?;
    writeln!(
        events,
        "{}",
        json!({"type": "RUN_STARTED", "source": VIRTUAL_PORT_NAME})
    )
    .map_err(|error| format!("Failed to write virtual MCU start event: {error}"))?;
    writeln!(
        events,
        "{}",
        json!({"type": "RUN_FINISHED", "sampleCount": samples.len()})
    )
    .map_err(|error| format!("Failed to write virtual MCU finish event: {error}"))?;
    Ok(())
}

fn write_json(path: &Path, value: &serde_json::Value) -> Result<(), String> {
    fs::write(
        path,
        serde_json::to_vec(value).map_err(|error| format!("Failed to serialize JSON: {error}"))?,
    )
    .map_err(|error| format!("Failed to write {}: {error}", path.display()))
}

fn sha256_file(path: &Path) -> Result<String, String> {
    let bytes = fs::read(path).map_err(|error| format!("Failed to checksum telemetry: {error}"))?;
    Ok(format!("{:x}", Sha256::digest(bytes)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static COUNTER: AtomicU64 = AtomicU64::new(0);

    #[test]
    fn writes_v1_compatible_training_and_validation_bundles() {
        let root = std::env::temp_dir().join(format!(
            "octolink-virtual-mcu-test-{}-{}",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&root).unwrap();
        let training = generate_training(7, 20, 100);
        let validation = generate_validation(7, 20, 100);
        write_bundle(
            &root.join("training-run"),
            "run",
            "identification-training",
            "prbs",
            7,
            20,
            &training,
        )
        .unwrap();
        write_bundle(
            &root.join("validation-run"),
            "run",
            "independent-validation",
            "multisine",
            7,
            20,
            &validation,
        )
        .unwrap();
        let manifest: serde_json::Value =
            serde_json::from_slice(&fs::read(root.join("training-run/manifest.json")).unwrap())
                .unwrap();
        assert_eq!(manifest["schemaVersion"], "octolab.run-bundle/v1");
        assert_eq!(manifest["sampleCount"], 5);
        assert!(root.join("validation-run/events.jsonl").is_file());
        let raw = &manifest["rawTelemetry"];
        let raw_path = root.join("training-run/telemetry.bin");
        assert_eq!(raw["format"], "octolink.binary/v1");
        assert_eq!(raw["path"], "telemetry.bin");
        assert_eq!(raw["framesPerSample"], 9);
        assert_eq!(raw["byteLength"], fs::metadata(&raw_path).unwrap().len());
        assert_eq!(raw["sha256"], sha256_file(&raw_path).unwrap());
        let bytes = fs::read(raw_path).unwrap();
        assert_eq!(bytes.len(), 5 * (7 * 14 + 2 * 11));
        assert_eq!(&bytes[..3], &[0xA5, 0x5A, 1]);
        let _ = fs::remove_dir_all(root);
    }
}
