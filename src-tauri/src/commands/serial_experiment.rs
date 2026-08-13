//! Explicit lifecycle for capture-only physical serial experiments.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;

use serde_json::json;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, State};

use crate::octolab;
use crate::serial::experiment::flush_and_close_files;
use crate::serial::virtual_mcu::VIRTUAL_PORT_NAME;
use crate::state::{SerialExperimentSession, SerialExperimentState, SerialPortState};
use crate::types::{
    SerialExperimentAbortRequest, SerialExperimentArmRequest, SerialExperimentFinishRequest,
    SerialExperimentListItem, SerialExperimentListRequest, SerialExperimentStartRequest,
    SerialExperimentStatus,
};
use crate::utils::time::timestamp_ms;

const START_CONFIRMATION_ERROR: &str = "Explicit capture confirmation is required";
const TRAINING_ROLE: &str = "identification-training";
const VALIDATION_ROLE: &str = "independent-validation";

#[tauri::command]
pub fn serial_experiment_arm(
    request: SerialExperimentArmRequest,
    app: AppHandle,
    state: State<'_, SerialExperimentState>,
) -> Result<SerialExperimentStatus, String> {
    if !request.safety_acknowledged || !request.pc_disconnect_not_safety_acknowledged {
        return Err("Arming requires safety acknowledgement and confirmation that PC disconnect is not a safety control".to_string());
    }
    let port_name = request.port_name.trim();
    if port_name.is_empty() || port_name == VIRTUAL_PORT_NAME {
        return Err("A physical serial port name is required for a real experiment".to_string());
    }
    let experiment_name = request
        .experiment_name
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned);
    if experiment_name
        .as_deref()
        .is_some_and(|value| value.len() > 120)
    {
        return Err("Experiment name must be at most 120 characters".to_string());
    }
    // Compatibility policy: older desktop clients did not send a role. Treat
    // those captures as training only; never silently label them validation.
    let experiment_role = normalize_experiment_role(request.experiment_role.as_deref())?;
    let mut session_guard = state.session.lock().map_err(|error| error.to_string())?;
    if let Some(existing) = session_guard.as_ref() {
        if matches!(existing.phase.as_str(), "armed" | "capturing") {
            return Err(
                "An experiment is already armed or capturing; finish or abort it first".to_string(),
            );
        }
    }
    let current_dir = std::env::current_dir()
        .map_err(|error| format!("Failed to resolve current directory: {error}"))?;
    let workspace = octolab::canonical_workspace(request.workspace_path.as_deref(), &current_dir)?;
    let runs_dir = octolab::prepare_runs_directory(&workspace)?;
    let run_id = format!("serial-experiment-{}", timestamp_ms());
    let run_dir = runs_dir.join(&run_id);
    fs::create_dir(&run_dir).map_err(|error| {
        format!(
            "Failed to create immutable serial experiment run directory ({}): {error}",
            run_dir.display()
        )
    })?;
    let armed_at_ms = timestamp_ms();
    state
        .binary_frame_buffer
        .lock()
        .map_err(|error| error.to_string())?
        .clear();
    *session_guard = Some(SerialExperimentSession {
        phase: "armed".to_string(),
        run_id,
        run_dir,
        port_name: port_name.to_string(),
        experiment_name,
        experiment_role,
        armed_at_ms,
        started_at_ms: None,
        finished_at_ms: None,
        abort_reason: None,
        received_chunks: 0,
        received_bytes: 0,
        mcu_timestamp_count: 0,
        first_mcu_timestamp_ms: None,
        last_mcu_timestamp_ms: None,
        mcu_sequence_count: 0,
        first_mcu_sequence: None,
        last_mcu_sequence: None,
        dropped_sequence_count: 0,
        out_of_order_sequence_count: 0,
        last_error: None,
    });
    let status = status_from_session(session_guard.as_ref());
    let _ = app.emit("serial-experiment-status-updated", &status);
    Ok(status)
}

#[tauri::command]
pub fn serial_experiment_start(
    request: SerialExperimentStartRequest,
    app: AppHandle,
    serial: State<'_, SerialPortState>,
    state: State<'_, SerialExperimentState>,
) -> Result<SerialExperimentStatus, String> {
    if !request.confirmed || !request.pc_disconnect_not_safety_acknowledged {
        return Err(START_CONFIRMATION_ERROR.to_string());
    }
    let actual_port = serial
        .port_name
        .lock()
        .map_err(|error| error.to_string())?
        .clone();
    let physical_open = serial.running.load(std::sync::atomic::Ordering::SeqCst)
        && serial
            .writer
            .lock()
            .map_err(|error| error.to_string())?
            .is_some();
    let mut session_guard = state.session.lock().map_err(|error| error.to_string())?;
    let session = session_guard
        .as_mut()
        .ok_or_else(|| "Arm a physical serial experiment before starting capture".to_string())?;
    if session.phase != "armed" {
        return Err("Only an armed experiment can start capture".to_string());
    }
    if !physical_open || actual_port.as_deref() != Some(session.port_name.as_str()) {
        return Err(
            "The armed physical serial port is not currently open; no capture was started"
                .to_string(),
        );
    }
    let raw_path = session.run_dir.join("telemetry.bin");
    let capture_path = session.run_dir.join("capture.jsonl");
    let raw_file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&raw_path)
        .map_err(|error| format!("Failed to create raw telemetry evidence: {error}"))?;
    let capture_file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&capture_path)
        .map_err(|error| format!("Failed to create capture metadata: {error}"))?;
    *state.raw_file.lock().map_err(|error| error.to_string())? = Some(raw_file);
    *state
        .capture_file
        .lock()
        .map_err(|error| error.to_string())? = Some(capture_file);
    session.phase = "capturing".to_string();
    session.started_at_ms = Some(timestamp_ms());
    append_lifecycle_event(
        &session.run_dir,
        json!({
            "type": "CAPTURE_STARTED",
            "timestampMs": session.started_at_ms,
            "portName": session.port_name,
            "hardwareClosedLoopTested": false,
            "pcDisconnectIsSafetyControl": false,
        }),
    )?;
    let status = status_from_session(Some(session));
    let _ = app.emit("serial-experiment-status-updated", &status);
    Ok(status)
}

#[tauri::command]
pub fn serial_experiment_abort(
    request: SerialExperimentAbortRequest,
    app: AppHandle,
    state: State<'_, SerialExperimentState>,
) -> Result<SerialExperimentStatus, String> {
    if !request.confirmed {
        return Err(START_CONFIRMATION_ERROR.to_string());
    }
    let reason = request.reason.trim();
    if reason.is_empty() || reason.len() > 500 {
        return Err("Abort reason is required and must be at most 500 characters".to_string());
    }
    finalize(&state, "aborted", Some(reason.to_string()))?;
    let status = serial_experiment_status_inner(&state);
    let _ = app.emit("serial-experiment-status-updated", &status);
    Ok(status)
}

#[tauri::command]
pub fn serial_experiment_finish(
    request: SerialExperimentFinishRequest,
    app: AppHandle,
    state: State<'_, SerialExperimentState>,
) -> Result<SerialExperimentStatus, String> {
    if !request.confirmed {
        return Err(START_CONFIRMATION_ERROR.to_string());
    }
    finalize(&state, "finished", None)?;
    let status = serial_experiment_status_inner(&state);
    let _ = app.emit("serial-experiment-status-updated", &status);
    Ok(status)
}

#[tauri::command]
pub fn serial_experiment_status(
    state: State<'_, SerialExperimentState>,
) -> Result<SerialExperimentStatus, String> {
    Ok(serial_experiment_status_inner(&state))
}

/// Lists checksum-verified, terminal physical-serial captures for a workspace.
/// Damaged, partial and non-terminal directories are deliberately invisible.
#[tauri::command]
pub fn serial_experiment_list(
    request: SerialExperimentListRequest,
) -> Result<Vec<SerialExperimentListItem>, String> {
    let current_dir = std::env::current_dir()
        .map_err(|error| format!("Failed to resolve current directory: {error}"))?;
    let workspace = octolab::canonical_workspace(request.workspace_path.as_deref(), &current_dir)?;
    let runs_dir = octolab::prepare_runs_directory(&workspace)?;
    let entries = fs::read_dir(&runs_dir)
        .map_err(|error| format!("Failed to enumerate serial experiment runs: {error}"))?;
    let mut items = entries
        .filter_map(Result::ok)
        .filter_map(|entry| read_finalized_experiment(&entry.path()))
        .collect::<Vec<_>>();
    items.sort_by(|left, right| {
        right
            .finished_at_ms
            .cmp(&left.finished_at_ms)
            .then_with(|| right.run_id.cmp(&left.run_id))
    });
    items.truncate(40);
    Ok(items)
}

pub fn serial_experiment_status_inner(state: &SerialExperimentState) -> SerialExperimentStatus {
    let session = state
        .session
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    status_from_session(session.as_ref())
}

fn finalize(
    state: &SerialExperimentState,
    terminal_phase: &str,
    abort_reason: Option<String>,
) -> Result<(), String> {
    let (run_dir, run_id, event) = {
        let mut session_guard = state.session.lock().map_err(|error| error.to_string())?;
        let session = session_guard
            .as_mut()
            .ok_or_else(|| "No serial experiment has been armed".to_string())?;
        if session.phase != "capturing"
            && !(terminal_phase == "aborted" && session.phase == "armed")
        {
            return Err(
                "Only an active physical serial capture can be finished or aborted".to_string(),
            );
        }
        session.phase = terminal_phase.to_string();
        session.finished_at_ms = Some(timestamp_ms());
        session.abort_reason = abort_reason;
        let event = json!({
            "type": if terminal_phase == "finished" { "CAPTURE_FINISHED" } else { "CAPTURE_ABORTED" },
            "timestampMs": session.finished_at_ms,
            "reason": session.abort_reason,
        });
        (session.run_dir.clone(), session.run_id.clone(), event)
    };
    ensure_evidence_files(state, &run_dir)?;
    flush_and_close_files(state)?;
    append_lifecycle_event(&run_dir, event)?;
    let session_guard = state.session.lock().map_err(|error| error.to_string())?;
    let session = session_guard
        .as_ref()
        .ok_or_else(|| "Serial experiment state was lost while finalizing".to_string())?;
    write_manifest(&run_dir, &run_id, session)?;
    Ok(())
}

fn ensure_evidence_files(state: &SerialExperimentState, run_dir: &Path) -> Result<(), String> {
    if state
        .raw_file
        .lock()
        .map_err(|error| error.to_string())?
        .is_none()
    {
        let file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(run_dir.join("telemetry.bin"))
            .map_err(|error| format!("Failed to create empty raw telemetry evidence: {error}"))?;
        *state.raw_file.lock().map_err(|error| error.to_string())? = Some(file);
    }
    if state
        .capture_file
        .lock()
        .map_err(|error| error.to_string())?
        .is_none()
    {
        let file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(run_dir.join("capture.jsonl"))
            .map_err(|error| format!("Failed to create empty capture metadata: {error}"))?;
        *state
            .capture_file
            .lock()
            .map_err(|error| error.to_string())? = Some(file);
    }
    Ok(())
}

fn append_lifecycle_event(run_dir: &Path, event: serde_json::Value) -> Result<(), String> {
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(run_dir.join("events.jsonl"))
        .map_err(|error| format!("Failed to open experiment lifecycle log: {error}"))?;
    serde_json::to_writer(&mut file, &event)
        .map_err(|error| format!("Failed to serialize experiment lifecycle event: {error}"))?;
    writeln!(file).map_err(|error| format!("Failed to write experiment lifecycle event: {error}"))
}

fn write_manifest(
    run_dir: &Path,
    run_id: &str,
    session: &SerialExperimentSession,
) -> Result<(), String> {
    let raw_path = run_dir.join("telemetry.bin");
    let capture_path = run_dir.join("capture.jsonl");
    let raw_len = fs::metadata(&raw_path)
        .map_err(|error| format!("Raw telemetry evidence is missing: {error}"))?
        .len();
    let capture_len = fs::metadata(&capture_path)
        .map_err(|error| format!("Capture metadata evidence is missing: {error}"))?
        .len();
    let manifest = json!({
        "schemaVersion": "octolab.serial-experiment/v1",
        "runId": run_id,
        "status": session.phase,
        "experimentName": session.experiment_name,
        "experimentRole": session.experiment_role,
        "portName": session.port_name,
        "armedAtMs": session.armed_at_ms,
        "startedAtMs": session.started_at_ms,
        "finishedAtMs": session.finished_at_ms,
        "abortReason": session.abort_reason,
        "hardwareClosedLoopTested": false,
        "pcDisconnectIsSafetyControl": false,
        "rawTelemetry": {
            "format": "octolink.serial.raw/v1",
            "path": "telemetry.bin",
            "sha256": sha256_file(&raw_path)?,
            "byteLength": raw_len,
        },
        "captureMetadata": {
            "path": "capture.jsonl",
            "sha256": sha256_file(&capture_path)?,
            "byteLength": capture_len,
            "receivedChunks": session.received_chunks,
            "receivedBytes": session.received_bytes,
            "mcuTimestampCount": session.mcu_timestamp_count,
            "firstMcuTimestampMs": session.first_mcu_timestamp_ms,
            "lastMcuTimestampMs": session.last_mcu_timestamp_ms,
            "mcuSequenceCount": session.mcu_sequence_count,
            "firstMcuSequence": session.first_mcu_sequence,
            "lastMcuSequence": session.last_mcu_sequence,
            "droppedSequenceCount": session.dropped_sequence_count,
            "outOfOrderSequenceCount": session.out_of_order_sequence_count,
            "sequenceCoverage": if session.mcu_sequence_count == 0 { "unavailable" } else { "reported-by-mcu" },
        }
    });
    let temp_path = run_dir.join("manifest.json.tmp");
    let manifest_path = run_dir.join("manifest.json");
    fs::write(
        &temp_path,
        serde_json::to_vec_pretty(&manifest)
            .map_err(|error| format!("Failed to serialize experiment manifest: {error}"))?,
    )
    .map_err(|error| format!("Failed to write experiment manifest: {error}"))?;
    fs::rename(&temp_path, &manifest_path)
        .map_err(|error| format!("Failed to finalize immutable experiment manifest: {error}"))
}

fn sha256_file(path: &Path) -> Result<String, String> {
    let bytes =
        fs::read(path).map_err(|error| format!("Failed to read evidence for checksum: {error}"))?;
    Ok(format!("{:x}", Sha256::digest(bytes)))
}

fn status_from_session(session: Option<&SerialExperimentSession>) -> SerialExperimentStatus {
    let Some(session) = session else {
        return SerialExperimentStatus {
            phase: "idle".to_string(),
            run_id: None,
            run_dir: None,
            port_name: None,
            experiment_name: None,
            experiment_role: None,
            armed_at_ms: None,
            started_at_ms: None,
            finished_at_ms: None,
            abort_reason: None,
            received_chunks: 0,
            received_bytes: 0,
            mcu_timestamp_count: 0,
            first_mcu_timestamp_ms: None,
            last_mcu_timestamp_ms: None,
            mcu_sequence_count: 0,
            first_mcu_sequence: None,
            last_mcu_sequence: None,
            dropped_sequence_count: 0,
            out_of_order_sequence_count: 0,
            hardware_closed_loop_tested: false,
            pc_disconnect_is_safety_control: false,
            last_error: None,
            message: "No physical serial experiment armed".to_string(),
        };
    };
    SerialExperimentStatus {
        phase: session.phase.clone(),
        run_id: Some(session.run_id.clone()),
        run_dir: Some(session.run_dir.to_string_lossy().into_owned()),
        port_name: Some(session.port_name.clone()),
        experiment_name: session.experiment_name.clone(),
        experiment_role: Some(session.experiment_role.clone()),
        armed_at_ms: Some(session.armed_at_ms),
        started_at_ms: session.started_at_ms,
        finished_at_ms: session.finished_at_ms,
        abort_reason: session.abort_reason.clone(),
        received_chunks: session.received_chunks,
        received_bytes: session.received_bytes,
        mcu_timestamp_count: session.mcu_timestamp_count,
        first_mcu_timestamp_ms: session.first_mcu_timestamp_ms,
        last_mcu_timestamp_ms: session.last_mcu_timestamp_ms,
        mcu_sequence_count: session.mcu_sequence_count,
        first_mcu_sequence: session.first_mcu_sequence,
        last_mcu_sequence: session.last_mcu_sequence,
        dropped_sequence_count: session.dropped_sequence_count,
        out_of_order_sequence_count: session.out_of_order_sequence_count,
        hardware_closed_loop_tested: false,
        pc_disconnect_is_safety_control: false,
        last_error: session.last_error.clone(),
        message: format!("Physical serial experiment {}", session.phase),
    }
}

fn normalize_experiment_role(value: Option<&str>) -> Result<String, String> {
    let role = value.map(str::trim).filter(|value| !value.is_empty());
    match role.unwrap_or(TRAINING_ROLE) {
        TRAINING_ROLE => Ok(TRAINING_ROLE.to_string()),
        VALIDATION_ROLE => Ok(VALIDATION_ROLE.to_string()),
        _ => Err(format!(
            "experimentRole must be {TRAINING_ROLE} or {VALIDATION_ROLE}"
        )),
    }
}

fn read_finalized_experiment(run_dir: &Path) -> Option<SerialExperimentListItem> {
    if !run_dir.is_dir() {
        return None;
    }
    let manifest: serde_json::Value =
        serde_json::from_slice(&fs::read(run_dir.join("manifest.json")).ok()?).ok()?;
    if manifest.get("schemaVersion")?.as_str()? != "octolab.serial-experiment/v1" {
        return None;
    }
    let run_id = manifest.get("runId")?.as_str()?.to_string();
    let status = manifest.get("status")?.as_str()?.to_string();
    if !matches!(status.as_str(), "finished" | "aborted") {
        return None;
    }
    let raw = manifest.get("rawTelemetry")?;
    let capture = manifest.get("captureMetadata")?;
    let raw_path = run_dir.join("telemetry.bin");
    let capture_path = run_dir.join("capture.jsonl");
    if raw.get("path")?.as_str()? != "telemetry.bin"
        || capture.get("path")?.as_str()? != "capture.jsonl"
        || manifest.get("hardwareClosedLoopTested")?.as_bool()? != false
        || manifest.get("pcDisconnectIsSafetyControl")?.as_bool()? != false
        || raw.get("byteLength")?.as_u64()? != fs::metadata(&raw_path).ok()?.len()
        || capture.get("byteLength")?.as_u64()? != fs::metadata(&capture_path).ok()?.len()
        || raw.get("sha256")?.as_str()? != sha256_file(&raw_path).ok()?
        || capture.get("sha256")?.as_str()? != sha256_file(&capture_path).ok()?
    {
        return None;
    }
    let role = match manifest.get("experimentRole")?.as_str()? {
        TRAINING_ROLE => "training",
        VALIDATION_ROLE => "validation",
        _ => return None,
    };
    Some(SerialExperimentListItem {
        run_id,
        run_dir: run_dir.to_string_lossy().into_owned(),
        experiment_role: role.to_string(),
        experiment_name: manifest
            .get("experimentName")
            .and_then(serde_json::Value::as_str)
            .map(str::to_owned),
        port_name: manifest.get("portName")?.as_str()?.to_string(),
        status,
        received_bytes: capture.get("receivedBytes")?.as_u64()?,
        received_chunks: capture.get("receivedChunks")?.as_u64()?,
        mcu_timestamp_count: capture.get("mcuTimestampCount")?.as_u64()?,
        mcu_sequence_count: capture.get("mcuSequenceCount")?.as_u64()?,
        dropped_sequence_count: capture.get("droppedSequenceCount")?.as_u64()?,
        out_of_order_sequence_count: capture.get("outOfOrderSequenceCount")?.as_u64()?,
        finished_at_ms: manifest.get("finishedAtMs")?.as_u64()? as u128,
        hardware_closed_loop_tested: manifest.get("hardwareClosedLoopTested")?.as_bool()?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::serial::experiment::record_serial_bytes;
    use crate::state::init_serial_experiment_state;
    use std::sync::atomic::{AtomicU64, Ordering};

    static COUNTER: AtomicU64 = AtomicU64::new(0);

    #[test]
    fn records_sequence_gaps_and_finalizes_immutable_evidence() {
        let root = std::env::temp_dir().join(format!(
            "octolink-serial-experiment-test-{}-{}",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&root).unwrap();
        let state = init_serial_experiment_state();
        *state.session.lock().unwrap() = Some(SerialExperimentSession {
            phase: "capturing".to_string(),
            run_id: "run".to_string(),
            run_dir: root.clone(),
            port_name: "COM9".to_string(),
            experiment_name: Some("test".to_string()),
            experiment_role: TRAINING_ROLE.to_string(),
            armed_at_ms: 1,
            started_at_ms: Some(2),
            finished_at_ms: None,
            abort_reason: None,
            received_chunks: 0,
            received_bytes: 0,
            mcu_timestamp_count: 0,
            first_mcu_timestamp_ms: None,
            last_mcu_timestamp_ms: None,
            mcu_sequence_count: 0,
            first_mcu_sequence: None,
            last_mcu_sequence: None,
            dropped_sequence_count: 0,
            out_of_order_sequence_count: 0,
            last_error: None,
        });
        *state.raw_file.lock().unwrap() =
            Some(std::fs::File::create(root.join("telemetry.bin")).unwrap());
        *state.capture_file.lock().unwrap() =
            Some(std::fs::File::create(root.join("capture.jsonl")).unwrap());
        record_serial_bytes(&state, "COM9", b"mcu_time_ms=100 seq=7\n", 10);
        record_serial_bytes(&state, "COM9", b"mcu_time_ms=120 seq=10\n", 20);
        finalize(&state, "finished", None).unwrap();
        let manifest: serde_json::Value =
            serde_json::from_slice(&fs::read(root.join("manifest.json")).unwrap()).unwrap();
        assert_eq!(manifest["hardwareClosedLoopTested"], false);
        assert_eq!(manifest["pcDisconnectIsSafetyControl"], false);
        assert_eq!(manifest["experimentRole"], TRAINING_ROLE);
        assert_eq!(manifest["captureMetadata"]["droppedSequenceCount"], 2);
        assert_eq!(manifest["captureMetadata"]["mcuTimestampCount"], 2);
        let item = read_finalized_experiment(&root).expect("finalized manifest is listable");
        assert_eq!(item.experiment_role, "training");
        assert_eq!(item.received_chunks, 2);
        let manifest_bytes = fs::read(root.join("manifest.json")).unwrap();
        let mut tampered_manifest: serde_json::Value =
            serde_json::from_slice(&manifest_bytes).unwrap();
        tampered_manifest["rawTelemetry"]["byteLength"] = serde_json::json!(0);
        fs::write(
            root.join("manifest.json"),
            serde_json::to_vec(&tampered_manifest).unwrap(),
        )
        .unwrap();
        assert!(read_finalized_experiment(&root).is_none());
        tampered_manifest["rawTelemetry"]["byteLength"] =
            manifest["rawTelemetry"]["byteLength"].clone();
        tampered_manifest["hardwareClosedLoopTested"] = serde_json::json!(true);
        fs::write(
            root.join("manifest.json"),
            serde_json::to_vec(&tampered_manifest).unwrap(),
        )
        .unwrap();
        assert!(read_finalized_experiment(&root).is_none());
        tampered_manifest["hardwareClosedLoopTested"] = serde_json::json!(false);
        tampered_manifest["pcDisconnectIsSafetyControl"] = serde_json::json!(true);
        fs::write(
            root.join("manifest.json"),
            serde_json::to_vec(&tampered_manifest).unwrap(),
        )
        .unwrap();
        assert!(read_finalized_experiment(&root).is_none());
        fs::write(root.join("manifest.json"), &manifest_bytes).unwrap();
        let mut capture_length_tampered: serde_json::Value =
            serde_json::from_slice(&fs::read(root.join("manifest.json")).unwrap()).unwrap();
        capture_length_tampered["captureMetadata"]["byteLength"] = serde_json::json!(0);
        fs::write(
            root.join("manifest.json"),
            serde_json::to_vec(&capture_length_tampered).unwrap(),
        )
        .unwrap();
        assert!(read_finalized_experiment(&root).is_none());
        fs::write(root.join("manifest.json"), &manifest_bytes).unwrap();
        fs::write(root.join("telemetry.bin"), b"tampered").unwrap();
        assert!(read_finalized_experiment(&root).is_none());
        assert!(root.join("telemetry.bin").is_file());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn experiment_roles_are_strict_with_a_safe_legacy_default() {
        assert_eq!(normalize_experiment_role(None).unwrap(), TRAINING_ROLE);
        assert_eq!(
            normalize_experiment_role(Some(" independent-validation ")).unwrap(),
            VALIDATION_ROLE
        );
        assert!(normalize_experiment_role(Some("validation")).is_err());
    }
}
