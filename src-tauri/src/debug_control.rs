use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{ExitStatus, Stdio};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

use crate::commands::openocd::{get_openocd_status_inner, start_openocd_inner, stop_openocd_inner};
use crate::gdb::mi::send_gdb_mi_command_wait;
use crate::gdb::process::{get_gdb_status_from_state, start_gdb_process, stop_gdb_process};
use crate::gdb::target::interrupt_target_inner;
use crate::process::no_window_command;
use crate::session_control::{
    display_command, effective_openocd_config, inspect_debug_ports, ActiveWorkspaceConfig,
    CaptureTraceContext, DebugJob, DebugSessionControlState, FirmwareIdentity, LastFlashRecord,
};
use crate::state::{
    GdbProcessState, OpenOcdProcessState, TelemetryCaptureSession, TelemetryHistoryState,
};
use crate::types::{GdbConfig, OpenOcdConfig, OpenOcdStatus};
use crate::utils::time::timestamp_ms;

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DiagnosticProfile {
    #[allow(dead_code)]
    schema_version: u32,
    sets: HashMap<String, DiagnosticSet>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DiagnosticSet {
    description: String,
    signals: Vec<DiagnosticSignal>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DiagnosticSignal {
    id: String,
    label: String,
    patterns: Vec<String>,
}

#[derive(Debug)]
struct CommandCapture {
    status: Option<ExitStatus>,
    stdout: String,
    stderr: String,
    timed_out: bool,
}

#[derive(Clone, Debug)]
struct FlashClassification {
    write_completed: bool,
    verification_passed: Option<bool>,
    failure_class: Option<String>,
}

struct FirmwareFlashPlan {
    openocd_config: OpenOcdConfig,
    elf_path: String,
    identity: FirmwareIdentity,
    verification_mode: String,
    reconnect: bool,
    timeout_ms: u64,
}

pub fn workspace_active_config_value(app: &AppHandle) -> Value {
    let state = app.state::<DebugSessionControlState>();
    json!({
        "activeConfig": state.active_config(),
        "lease": state.current_lease(),
        "activeJob": state.active_job(),
        "lastFlash": state.last_flash(),
    })
}

pub fn record_capture_trace_context(app: &AppHandle, capture_id: &str) -> CaptureTraceContext {
    let control = app.state::<DebugSessionControlState>();
    let active_config = control.active_config();
    let firmware = active_config
        .as_ref()
        .and_then(|config| config.elf_path.as_deref())
        .map(|path| control.firmware_identity(path));
    let openocd = active_config
        .as_ref()
        .map(|config| effective_openocd_config(&config.openocd));
    let last_flash = control.last_flash().filter(|record| {
        firmware
            .as_ref()
            .and_then(|identity| identity.sha256.as_ref())
            .zip(record.firmware.sha256.as_ref())
            .is_some_and(|(selected, flashed)| selected.eq_ignore_ascii_case(flashed))
    });
    let context = CaptureTraceContext {
        capture_id: capture_id.to_string(),
        captured_at_ms: timestamp_ms(),
        active_config,
        firmware,
        openocd,
        last_flash,
    };
    control.set_capture_trace_context(context.clone());
    context
}

pub fn debug_preflight_value(app: &AppHandle) -> Value {
    let control = app.state::<DebugSessionControlState>();
    let openocd_state = app.state::<OpenOcdProcessState>();
    let gdb_state = app.state::<GdbProcessState>();
    let active = control.active_config();
    let openocd_status = get_openocd_status_inner(&openocd_state);
    let gdb_status = get_gdb_status_from_state(&gdb_state);
    let tracked_pid = openocd_status.pid;
    let running_config = openocd_state
        .last_config
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .clone();
    let selected_config = active
        .as_ref()
        .map(|config| config.openocd.clone())
        .or_else(|| running_config.clone());
    let ports = inspect_debug_ports(selected_config.as_ref(), tracked_pid);
    let selected_effective = selected_config.as_ref().map(effective_openocd_config);
    let running_effective = openocd_state
        .last_effective_config
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .clone();
    let running_executable = openocd_state
        .last_executable
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .clone();
    let running_args = openocd_state
        .last_args
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .clone();
    let running_started_at_ms = *openocd_state
        .last_started_at_ms
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    let actual_dpidr = openocd_state
        .dpidr
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .clone();
    let expected_dpidr = active
        .as_ref()
        .and_then(|config| config.expected_dpidr.clone())
        .or_else(|| {
            selected_effective
                .as_ref()
                .and_then(|config| config.expected_dpidr.clone())
        });
    let firmware = active
        .as_ref()
        .and_then(|config| config.elf_path.as_deref())
        .or(gdb_status.elf_path.as_deref())
        .map(|path| control.firmware_identity(path));

    let mut issues = Vec::new();
    if active.is_none() {
        push_issue(
            &mut issues,
            "warning",
            "no_active_workspace_config",
            "The UI has not synchronized an active workspace configuration. Runtime fallbacks may be incomplete.",
        );
    }
    if selected_config.is_none() {
        push_issue(
            &mut issues,
            "error",
            "openocd_config_missing",
            "No effective OpenOCD configuration is available.",
        );
    }
    if let Some(config) = active.as_ref() {
        let profile_mode_mismatch = config
            .expected_openocd_mode
            .as_deref()
            .is_some_and(|expected| expected != config.openocd.mode);
        if profile_mode_mismatch {
            push_issue(
                &mut issues,
                "error",
                "device_profile_mode_mismatch",
                &format!(
                    "Device profile expects OpenOCD mode '{}', but the active mode is '{}'.",
                    config.expected_openocd_mode.as_deref().unwrap_or("unknown"),
                    config.openocd.mode
                ),
            );
        }
        let custom_cfg_present = config
            .custom_cfg_file
            .as_ref()
            .is_some_and(|value| !value.trim().is_empty())
            || config
                .openocd
                .cfg_files
                .as_ref()
                .is_some_and(|files| files.iter().any(|value| !value.trim().is_empty()));
        if config.openocd.mode != "custom" && custom_cfg_present {
            push_issue(
                &mut issues,
                if config.expected_openocd_mode.as_deref() == Some("custom")
                    || config.expected_dpidr.is_some()
                {
                    "error"
                } else {
                    "warning"
                },
                "custom_cfg_ignored_by_split",
                "OpenOCD is in split mode, so custom cfg files are not part of the final argv.",
            );
        }
    }
    if let Some(effective) = selected_effective.as_ref() {
        if !command_is_available(&effective.executable) {
            push_issue(
                &mut issues,
                "error",
                "openocd_executable_missing",
                &format!(
                    "OpenOCD executable is not available: {}",
                    effective.executable
                ),
            );
        }
        for file in &effective.config_files {
            if !file.exists {
                push_issue(
                    &mut issues,
                    "error",
                    "openocd_cfg_missing",
                    &format!("OpenOCD cfg is missing: {}", file.resolved_path),
                );
            } else if let Some(error) = file.error.as_deref() {
                push_issue(
                    &mut issues,
                    "error",
                    "openocd_cfg_unreadable",
                    &format!(
                        "OpenOCD cfg cannot be hashed: {} ({error})",
                        file.resolved_path
                    ),
                );
            }
        }
    }
    let config_drift = openocd_status.running
        && selected_effective
            .as_ref()
            .zip(running_effective.as_ref())
            .is_some_and(|(selected, running)| selected.config_hash != running.config_hash);
    if config_drift {
        push_issue(
            &mut issues,
            "error",
            "openocd_config_drift",
            "The active OpenOCD configuration differs from the configuration used to start the running process.",
        );
    }
    if let Some(error) = ports
        .iter()
        .find_map(|port| port.inspection_error.as_deref())
    {
        push_issue(&mut issues, "error", "debug_port_inspection_failed", error);
    }
    for port in &ports {
        if port.occupied && !port.tracked_by_octolink {
            push_issue(
                &mut issues,
                "error",
                "debug_port_owned_externally",
                &format!(
                    "Port {} is owned by PID {:?} ({}) outside the tracked OctoLink session.",
                    port.port,
                    port.pid,
                    port.process_name.as_deref().unwrap_or("unknown process")
                ),
            );
        }
    }
    if let Some(identity) = firmware.as_ref() {
        if !identity.exists {
            push_issue(
                &mut issues,
                "error",
                "elf_missing",
                identity.error.as_deref().unwrap_or("ELF file is missing."),
            );
        }
    } else {
        push_issue(
            &mut issues,
            "warning",
            "elf_not_selected",
            "No ELF image is selected, so firmware identity cannot be established.",
        );
    }
    if openocd_status.running && !openocd_status.target_ready {
        push_issue(
            &mut issues,
            "error",
            "target_not_detected",
            openocd_status
                .last_error
                .as_deref()
                .unwrap_or("OpenOCD is running but target examination has not succeeded."),
        );
    }
    if openocd_status.running && !openocd_status.gdb_server_ready {
        push_issue(
            &mut issues,
            "error",
            "openocd_gdb_server_not_ready",
            "OpenOCD is running but has not reported a ready GDB server.",
        );
    }
    if let (Some(expected), Some(actual)) = (expected_dpidr.as_ref(), actual_dpidr.as_ref()) {
        if !expected.eq_ignore_ascii_case(actual) {
            push_issue(
                &mut issues,
                "error",
                "dpidr_mismatch",
                &format!("Configured DPIDR {expected} does not match detected DPIDR {actual}."),
            );
        }
    } else if openocd_status.running && expected_dpidr.is_some() && actual_dpidr.is_none() {
        push_issue(
            &mut issues,
            "error",
            "dpidr_not_observed",
            "An expected DPIDR is configured, but the running OpenOCD session has not reported one.",
        );
    }

    let ready_to_connect = selected_config.is_some()
        && !issues
            .iter()
            .any(|issue| issue.get("severity").and_then(Value::as_str) == Some("error"));
    let failure_classes: Vec<String> = issues
        .iter()
        .filter(|issue| issue.get("severity").and_then(Value::as_str) == Some("error"))
        .filter_map(|issue| {
            issue
                .get("code")
                .and_then(Value::as_str)
                .map(str::to_string)
        })
        .collect();

    json!({
        "generatedAtMs": timestamp_ms(),
        "readyToConnect": ready_to_connect,
        "failureClasses": failure_classes,
        "issues": issues,
        "workspace": active,
        "fieldSources": active.as_ref().map(|config| &config.field_sources),
        "firmware": firmware,
        "selectedOpenocd": selected_effective,
        "runningOpenocd": {
            "status": openocd_status,
            "executable": running_executable,
            "args": running_args,
            "commandLine": running_executable.as_ref().map(|executable| display_command(executable, &running_args)),
            "startedAtMs": running_started_at_ms,
            "launchSnapshot": running_effective,
            "configDrift": config_drift,
        },
        "gdb": gdb_status,
        "ports": ports,
        "dpidr": {
            "expected": expected_dpidr,
            "detected": actual_dpidr,
            "source": if active.as_ref().and_then(|config| config.expected_dpidr.as_ref()).is_some() {
                "workspace"
            } else if selected_effective.as_ref().and_then(|config| config.expected_dpidr.as_ref()).is_some() {
                "openocd_cfg"
            } else {
                "unknown"
            }
        },
        "debugLease": control.current_lease(),
        "activeJob": control.active_job(),
        "lastFlash": control.last_flash(),
    })
}

pub fn recover_debug_stack(
    app: &AppHandle,
    reconnect: bool,
    halt_after_connect: bool,
    force_restart_openocd: bool,
    timeout_ms: u64,
) -> Result<Value, String> {
    let timeout_ms = timeout_ms.clamp(500, 30_000);
    let control = app.state::<DebugSessionControlState>();
    if let Some(active_job) = control.active_job() {
        return Err(format!(
            "Debug job {} ({}) is still {} at stage '{}'. Poll debug_job_get before recovery.",
            active_job.id, active_job.kind, active_job.status, active_job.stage
        ));
    }
    let openocd_state = app.state::<OpenOcdProcessState>();
    let gdb_state = app.state::<GdbProcessState>();
    let active = control.active_config();
    let preflight_before = debug_preflight_value(app);
    let mut stages = Vec::new();

    let openocd_config = active
        .as_ref()
        .map(|config| config.openocd.clone())
        .or_else(|| {
            openocd_state
                .last_config
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .clone()
        })
        .ok_or_else(|| "No OpenOCD config is available for stack recovery.".to_string())?;
    let desired_openocd = effective_openocd_config(&openocd_config);
    if let Err(error) = validate_effective_openocd(&desired_openocd) {
        return Ok(json!({
            "success": false,
            "failureClass": "openocd_config_invalid",
            "message": error,
            "preflightBefore": preflight_before,
        }));
    }
    let gdb_before = get_gdb_status_from_state(&gdb_state);
    let gdb_config = active_gdb_config(active.as_ref(), &gdb_state, &gdb_before)
        .ok_or_else(|| "No GDB/ELF config is available for stack recovery.".to_string())?;

    match stop_gdb_process(&gdb_state) {
        Ok(status) => stages.push(stage_value("stop_gdb", true, &status.message, None)),
        Err(error) => stages.push(stage_value(
            "stop_gdb",
            false,
            "GDB stop returned a warning.",
            Some(error),
        )),
    }

    let openocd_before = get_openocd_status_inner(&openocd_state);
    let running_effective = openocd_state
        .last_effective_config
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .clone();
    let config_drift = openocd_before.running
        && running_effective
            .as_ref()
            .is_none_or(|running| running.config_hash != desired_openocd.config_hash);
    if config_drift {
        stages.push(stage_value(
            "inspect_openocd_config",
            false,
            "The tracked OpenOCD launch differs from the active configuration; recovery will restart it.",
            None,
        ));
    }
    let restart_openocd = force_restart_openocd
        || !openocd_before.running
        || !openocd_before.gdb_server_ready
        || !openocd_before.target_ready
        || config_drift;
    if restart_openocd && openocd_before.running {
        match stop_openocd_inner(&openocd_state) {
            Ok(status) => stages.push(stage_value("stop_openocd", true, &status.message, None)),
            Err(error) => {
                return Err(format!(
                    "Failed to stop tracked OpenOCD before recovery: {error}"
                ));
            }
        }
    } else if openocd_before.running {
        stages.push(stage_value(
            "inspect_openocd",
            true,
            "Tracked OpenOCD is healthy; restart was not required.",
            None,
        ));
    }

    let mut openocd_after = get_openocd_status_inner(&openocd_state);
    if !openocd_after.running {
        let inspected_ports = inspect_debug_ports(Some(&openocd_config), None);
        if let Some(error) = inspected_ports
            .iter()
            .find_map(|port| port.inspection_error.clone())
        {
            return Ok(json!({
                "success": false,
                "failureClass": "debug_port_inspection_failed",
                "message": error,
                "ports": inspected_ports,
                "stages": stages,
                "preflightBefore": preflight_before,
            }));
        }
        let external: Vec<_> = inspected_ports
            .into_iter()
            .filter(|port| port.occupied)
            .collect();
        if !external.is_empty() {
            return Ok(json!({
                "success": false,
                "failureClass": "debug_chain_owned_externally",
                "message": "Recovery stopped because an untracked process owns an OpenOCD port.",
                "externalPortOwners": external,
                "stages": stages,
                "preflightBefore": preflight_before,
            }));
        }
        match start_openocd_inner(openocd_config, app.clone(), &openocd_state) {
            Ok(status) => stages.push(stage_value(
                "start_openocd",
                status.running,
                &status.message,
                None,
            )),
            Err(error) => {
                return Ok(json!({
                    "success": false,
                    "failureClass": "openocd_start_failed",
                    "message": error,
                    "stages": stages,
                    "preflightBefore": preflight_before,
                }));
            }
        }
        openocd_after = wait_for_openocd(&openocd_state, timeout_ms);
    }
    if !openocd_after.gdb_server_ready || !openocd_after.target_ready {
        return Ok(json!({
            "success": false,
            "failureClass": if !openocd_after.target_ready { "target_not_detected" } else { "openocd_gdb_server_not_ready" },
            "message": openocd_after.last_error.clone().unwrap_or_else(|| "OpenOCD did not become ready before timeout.".to_string()),
            "openocd": openocd_after,
            "stages": stages,
            "preflightBefore": preflight_before,
        }));
    }

    let expected_dpidr = active
        .as_ref()
        .and_then(|config| config.expected_dpidr.clone())
        .or_else(|| desired_openocd.expected_dpidr.clone());
    let detected_dpidr = openocd_state
        .dpidr
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .clone();
    if let Some(expected) = expected_dpidr.as_ref() {
        let dpidr_matches = detected_dpidr
            .as_ref()
            .is_some_and(|actual| expected.eq_ignore_ascii_case(actual));
        if !dpidr_matches {
            return Ok(json!({
                "success": false,
                "failureClass": if detected_dpidr.is_some() { "dpidr_mismatch" } else { "dpidr_not_observed" },
                "message": if let Some(actual) = detected_dpidr.as_ref() {
                    format!("Configured DPIDR {expected} does not match detected DPIDR {actual}.")
                } else {
                    format!("Configured DPIDR {expected} was not observed in the OpenOCD session.")
                },
                "expectedDpidr": expected,
                "detectedDpidr": detected_dpidr,
                "openocd": openocd_after,
                "stages": stages,
                "preflightBefore": preflight_before,
            }));
        }
    }

    let gdb_started = match start_gdb_process(&gdb_config, app, &gdb_state) {
        Ok(status) => status,
        Err(error) => {
            return Ok(json!({
                "success": false,
                "failureClass": "gdb_start_failed",
                "message": error,
                "stages": stages,
                "preflightBefore": preflight_before,
            }));
        }
    };
    stages.push(stage_value(
        "start_gdb",
        gdb_started.running,
        &gdb_started.message,
        None,
    ));
    if !gdb_started.running {
        return Ok(json!({
            "success": false,
            "failureClass": "gdb_start_failed",
            "message": gdb_started.message,
            "stages": stages,
            "preflightBefore": preflight_before,
        }));
    }

    let mut connected = false;
    if reconnect {
        match send_gdb_mi_command_wait(
            "-target-select extended-remote localhost:3333",
            timeout_ms,
            &gdb_state,
            Some(app),
            false,
        ) {
            Ok((_token, raw)) => {
                connected = raw.contains("^connected") || raw.contains("^done");
                if let Ok(mut state) = gdb_state.connected_to_target.lock() {
                    *state = connected;
                }
                stages.push(stage_value(
                    "connect_gdb",
                    connected,
                    if connected {
                        "GDB connected to OpenOCD."
                    } else {
                        "GDB responded without confirming connection."
                    },
                    if connected {
                        None
                    } else {
                        Some(first_lines(&raw, 5))
                    },
                ));
            }
            Err(error) => stages.push(stage_value(
                "connect_gdb",
                false,
                "GDB failed to connect to OpenOCD.",
                Some(error),
            )),
        }
    }

    let mut halted = false;
    if halt_after_connect && (!reconnect || connected) {
        match interrupt_target_inner(app, &gdb_state, false) {
            Ok(()) => {
                halted = true;
                stages.push(stage_value("halt_target", true, "Target halted.", None));
            }
            Err(error) => stages.push(stage_value(
                "halt_target",
                false,
                "Target halt failed; recovery will not retry it.",
                Some(error),
            )),
        }
    }
    let success =
        gdb_started.running && (!reconnect || connected) && (!halt_after_connect || halted);
    Ok(json!({
        "success": success,
        "failureClass": if success { Value::Null } else if reconnect && !connected { json!("gdb_connect_failed") } else { json!("target_halt_failed") },
        "message": if success { "OpenOCD and GDB stack recovered." } else { "Stack recovery completed with an unresolved stage." },
        "stages": stages,
        "preflightBefore": preflight_before,
        "preflightAfter": debug_preflight_value(app),
        "gdb": get_gdb_status_from_state(&gdb_state),
        "openocd": get_openocd_status_inner(&openocd_state),
    }))
}

pub fn start_firmware_flash_job(
    app: &AppHandle,
    owner_connection_id: String,
    elf_override: Option<String>,
    verification_mode: String,
    reconnect: bool,
    timeout_ms: u64,
) -> Result<DebugJob, String> {
    if !matches!(verification_mode.as_str(), "none" | "openocd" | "readback") {
        return Err("verifyMode must be one of: none, openocd, readback".to_string());
    }
    let control = app.state::<DebugSessionControlState>();
    let active = control.active_config();
    let openocd_state = app.state::<OpenOcdProcessState>();
    let openocd_config = active
        .as_ref()
        .map(|config| config.openocd.clone())
        .or_else(|| {
            openocd_state
                .last_config
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .clone()
        })
        .ok_or_else(|| "No OpenOCD configuration is available for flashing.".to_string())?;
    let elf_path = elf_override
        .filter(|value| !value.trim().is_empty())
        .or_else(|| active.as_ref().and_then(|config| config.elf_path.clone()))
        .ok_or_else(|| "No ELF path is available for flashing.".to_string())?;
    validate_effective_openocd(&effective_openocd_config(&openocd_config))?;
    let identity = control.firmware_identity(&elf_path);
    if !identity.exists {
        return Err(identity
            .error
            .unwrap_or_else(|| "ELF does not exist.".to_string()));
    }
    validate_tcl_path(&elf_path)?;

    let job = control.create_job("firmware_flash", Some(owner_connection_id))?;
    emit_job(app, &job);
    let job_id = job.id.clone();
    let app_clone = app.clone();
    let plan = FirmwareFlashPlan {
        openocd_config,
        elf_path,
        identity,
        verification_mode,
        reconnect,
        timeout_ms: timeout_ms.clamp(10_000, 10 * 60 * 1000),
    };
    thread::spawn(move || {
        let guarded = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            run_firmware_flash_job(&app_clone, &job_id, plan);
        }));
        if guarded.is_err() {
            finish_job_error(
                &app_clone,
                &job_id,
                "flash_worker_panicked",
                "Firmware flash worker terminated unexpectedly.".to_string(),
            );
        }
    });
    Ok(job)
}

fn run_firmware_flash_job(app: &AppHandle, job_id: &str, plan: FirmwareFlashPlan) {
    let FirmwareFlashPlan {
        openocd_config,
        elf_path,
        identity,
        verification_mode,
        reconnect,
        timeout_ms,
    } = plan;
    update_job(
        app,
        job_id,
        "running",
        "preflight",
        5,
        "Validating firmware and debug-chain ownership.",
        None,
    );
    let openocd_state = app.state::<OpenOcdProcessState>();
    let gdb_state = app.state::<GdbProcessState>();
    let control = app.state::<DebugSessionControlState>();
    let gdb_before = get_gdb_status_from_state(&gdb_state);
    let active = control.active_config();
    let gdb_config = active_gdb_config(active.as_ref(), &gdb_state, &gdb_before);

    update_job(
        app,
        job_id,
        "running",
        "stop_gdb",
        12,
        "Stopping tracked GDB.",
        None,
    );
    if let Err(error) = stop_gdb_process(&gdb_state) {
        update_job(
            app,
            job_id,
            "running",
            "stop_gdb",
            15,
            "GDB stop returned a warning.",
            Some(error),
        );
    }

    update_job(
        app,
        job_id,
        "running",
        "stop_openocd",
        20,
        "Stopping tracked OpenOCD before flash.",
        None,
    );
    if get_openocd_status_inner(&openocd_state).running {
        if let Err(error) = stop_openocd_inner(&openocd_state) {
            finish_job_error(app, job_id, "stop_openocd_failed", error);
            return;
        }
    }

    thread::sleep(Duration::from_millis(200));
    let inspected_ports = inspect_debug_ports(Some(&openocd_config), None);
    if let Some(error) = inspected_ports
        .iter()
        .find_map(|port| port.inspection_error.clone())
    {
        finish_job(
            app,
            job_id,
            "failed",
            "Flash stopped because debug-port ownership could not be determined.",
            Some(json!({
                "failureClass": "debug_port_inspection_failed",
                "ports": inspected_ports,
                "writeCompleted": false,
            })),
            Some(error),
            Vec::new(),
        );
        return;
    }
    let external: Vec<_> = inspected_ports
        .into_iter()
        .filter(|port| port.occupied)
        .collect();
    if !external.is_empty() {
        finish_job(
            app,
            job_id,
            "failed",
            "Flash stopped because another process owns the debug chain.",
            Some(json!({
                "failureClass": "debug_chain_owned_externally",
                "externalPortOwners": external,
                "writeCompleted": false,
            })),
            Some("An untracked process owns an OpenOCD port.".to_string()),
            Vec::new(),
        );
        return;
    }

    let effective = effective_openocd_config(&openocd_config);
    let mut args = effective.args.clone();
    let tcl_path = elf_path.replace('\\', "/");
    let flash_command = match verification_mode.as_str() {
        "none" => format!("program {{{tcl_path}}} reset exit"),
        "readback" => {
            format!("program {{{tcl_path}}}; verify_image {{{tcl_path}}}; reset run; shutdown")
        }
        _ => format!("program {{{tcl_path}}} verify reset exit"),
    };
    args.push("-c".to_string());
    args.push(flash_command);
    let command_line = display_command(&effective.executable, &args);
    update_job(
        app,
        job_id,
        "running",
        "write",
        35,
        "Writing firmware.",
        Some(command_line.clone()),
    );
    let capture = match run_command_capture(&effective.executable, &args, timeout_ms) {
        Ok(capture) => capture,
        Err(error) => {
            finish_job_error(app, job_id, "flash_process_start_failed", error);
            return;
        }
    };
    let combined = format!("{}\n{}", capture.stdout, capture.stderr);
    let classification = classify_flash_output(
        capture.status.as_ref().is_some_and(ExitStatus::success),
        capture.timed_out,
        &verification_mode,
        &combined,
    );
    update_job(
        app,
        job_id,
        "running",
        "verify",
        72,
        if classification.write_completed {
            "Firmware write completed; evaluating verification result."
        } else {
            "Firmware write was not confirmed."
        },
        Some(first_lines(&combined, 80)),
    );

    let mut reconnect_result = Value::Null;
    let mut reconnect_ok = !reconnect;
    if classification.write_completed && reconnect {
        update_job(
            app,
            job_id,
            "running",
            "reconnect",
            82,
            "Restarting OpenOCD and GDB after flash.",
            None,
        );
        reconnect_result = reconnect_after_flash(
            app,
            &openocd_config,
            gdb_config.as_ref(),
            timeout_ms.min(15_000),
        );
        reconnect_ok = reconnect_result
            .get("success")
            .and_then(Value::as_bool)
            .unwrap_or(false);
    }

    if classification.write_completed {
        control.set_last_flash(LastFlashRecord {
            job_id: job_id.to_string(),
            firmware: identity.clone(),
            verification_mode: verification_mode.clone(),
            write_completed: true,
            verification_passed: classification.verification_passed,
            completed_at_ms: timestamp_ms(),
        });
    }

    let status = if !classification.write_completed {
        "failed"
    } else if classification.verification_passed == Some(false)
        || classification.failure_class.is_some()
        || !reconnect_ok
    {
        "partial"
    } else {
        "succeeded"
    };
    let failure_class = classification.failure_class.clone().or_else(|| {
        if !reconnect_ok {
            Some("reconnect_failed_after_flash".to_string())
        } else {
            None
        }
    });
    let result = json!({
        "firmware": identity,
        "commandLine": command_line,
        "exitCode": capture.status.and_then(|status| status.code()),
        "timedOut": capture.timed_out,
        "writeCompleted": classification.write_completed,
        "verificationMode": verification_mode,
        "verificationPassed": classification.verification_passed,
        "reconnectRequested": reconnect,
        "reconnect": reconnect_result,
        "failureClass": failure_class,
        "outputTail": last_lines(&combined, 80),
    });
    finish_job(
        app,
        job_id,
        status,
        match status {
            "succeeded" => "Firmware write, verification, and requested reconnect completed.",
            "partial" if classification.write_completed => {
                "Firmware write completed, but verification or reconnect was not confirmed."
            }
            _ => "Firmware write was not confirmed.",
        },
        Some(result),
        failure_class,
        Vec::new(),
    );
}

fn reconnect_after_flash(
    app: &AppHandle,
    openocd_config: &OpenOcdConfig,
    gdb_config: Option<&GdbConfig>,
    timeout_ms: u64,
) -> Value {
    let openocd_state = app.state::<OpenOcdProcessState>();
    let gdb_state = app.state::<GdbProcessState>();
    let mut stages = Vec::new();
    let start = match start_openocd_inner(openocd_config.clone(), app.clone(), &openocd_state) {
        Ok(status) => status,
        Err(error) => {
            return json!({
                "success": false,
                "failureClass": "openocd_restart_failed",
                "error": error,
            })
        }
    };
    stages.push(stage_value(
        "start_openocd",
        start.running,
        &start.message,
        None,
    ));
    let ready = wait_for_openocd(&openocd_state, timeout_ms);
    if !ready.gdb_server_ready || !ready.target_ready {
        return json!({
            "success": false,
            "failureClass": if !ready.target_ready { "target_not_detected_after_flash" } else { "openocd_not_ready_after_flash" },
            "openocd": ready,
            "stages": stages,
        });
    }
    let expected_dpidr = effective_openocd_config(openocd_config).expected_dpidr;
    let detected_dpidr = openocd_state
        .dpidr
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .clone();
    if let Some(expected) = expected_dpidr.as_ref() {
        let matches = detected_dpidr
            .as_ref()
            .is_some_and(|actual| expected.eq_ignore_ascii_case(actual));
        if !matches {
            return json!({
                "success": false,
                "openocdReconnected": true,
                "gdbReconnected": false,
                "failureClass": if detected_dpidr.is_some() { "dpidr_mismatch_after_flash" } else { "dpidr_not_observed_after_flash" },
                "expectedDpidr": expected,
                "detectedDpidr": detected_dpidr,
                "stages": stages,
            });
        }
    }
    let Some(gdb_config) = gdb_config else {
        return json!({
            "success": false,
            "openocdReconnected": true,
            "gdbReconnected": false,
            "failureClass": "gdb_config_missing_after_flash",
            "message": "OpenOCD restarted, but no saved GDB/ELF config was available for the requested reconnect.",
            "stages": stages,
        });
    };
    let start_gdb = match start_gdb_process(gdb_config, app, &gdb_state) {
        Ok(status) => status,
        Err(error) => {
            return json!({
                "success": false,
                "failureClass": "gdb_restart_failed",
                "error": error,
                "stages": stages,
            })
        }
    };
    stages.push(stage_value(
        "start_gdb",
        start_gdb.running,
        &start_gdb.message,
        None,
    ));
    match send_gdb_mi_command_wait(
        "-target-select extended-remote localhost:3333",
        timeout_ms,
        &gdb_state,
        Some(app),
        false,
    ) {
        Ok((_token, raw)) => {
            let connected = raw.contains("^connected") || raw.contains("^done");
            if let Ok(mut state) = gdb_state.connected_to_target.lock() {
                *state = connected;
            }
            stages.push(stage_value(
                "connect_gdb",
                connected,
                if connected {
                    "GDB connected."
                } else {
                    "GDB connection was not confirmed."
                },
                None,
            ));
            json!({
                "success": connected,
                "openocdReconnected": true,
                "gdbReconnected": connected,
                "failureClass": if connected { Value::Null } else { json!("gdb_connect_failed") },
                "stages": stages,
            })
        }
        Err(error) => json!({
            "success": false,
            "openocdReconnected": true,
            "gdbReconnected": false,
            "failureClass": "gdb_connect_failed",
            "error": error,
            "stages": stages,
        }),
    }
}

pub fn configure_diagnostic_watch_set(
    app: &AppHandle,
    requested_sets: &[String],
    elf_override: Option<&str>,
) -> Result<Value, String> {
    let profile: DiagnosticProfile = serde_json::from_str(include_str!(
        "../../docs/skills/octolink-mcp/profiles/diagnostic-watch-sets.json"
    ))
    .map_err(|error| format!("Embedded diagnostic profile is invalid: {error}"))?;
    let control = app.state::<DebugSessionControlState>();
    let elf_path = elf_override
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .or_else(|| control.active_config().and_then(|config| config.elf_path))
        .ok_or_else(|| {
            "No ELF path is available for diagnostic watch-set discovery.".to_string()
        })?;
    let index = crate::symbols::dwarf::index_dwarf_variables(&elf_path, true, false, 100_000)?;
    let mut selected_expressions = HashSet::new();
    let mut selected = Vec::new();
    let mut sets_result = Vec::new();

    for requested in requested_sets {
        let key = requested.trim().to_ascii_lowercase();
        let Some(set) = profile.sets.get(&key) else {
            return Err(format!(
                "Unknown diagnostic watch set '{requested}'. Available sets: {}",
                profile.sets.keys().cloned().collect::<Vec<_>>().join(", ")
            ));
        };
        let mut matched = Vec::new();
        let mut missing = Vec::new();
        let mut low_confidence = Vec::new();
        for signal in &set.signals {
            let best = index
                .variables
                .iter()
                .filter(|variable| !selected_expressions.contains(&variable.expression))
                .filter_map(|variable| {
                    let score = diagnostic_match_score(variable, &signal.patterns);
                    (score > 0).then_some((score, variable))
                })
                .max_by(|(score_a, variable_a), (score_b, variable_b)| {
                    score_a.cmp(score_b).then_with(|| {
                        variable_b
                            .expression
                            .len()
                            .cmp(&variable_a.expression.len())
                    })
                });
            if let Some((score, variable)) = best {
                matched.push(signal.id.clone());
                if score < 700 {
                    low_confidence.push(signal.id.clone());
                }
                selected_expressions.insert(variable.expression.clone());
                selected.push(json!({
                    "expression": variable.expression,
                    "label": signal.label,
                    "signal": signal.id,
                    "diagnosticSet": key,
                    "typeName": variable.type_name,
                    "sourcePath": variable.source_path,
                    "matchScore": score,
                    "matchQuality": if score >= 1000 { "exact" } else if score >= 700 { "suffix" } else { "contains" },
                }));
            } else {
                missing.push(signal.id.clone());
            }
        }
        sets_result.push(json!({
            "name": key,
            "description": set.description,
            "matchedSignals": matched,
            "missingSignals": missing,
            "lowConfidenceSignals": low_confidence,
            "coverage": if set.signals.is_empty() { 1.0 } else { matched.len() as f64 / set.signals.len() as f64 },
        }));
    }

    let request_id = control.next_watch_set_request_id();
    let expression_count = selected.len();
    let mapping_coverage_sufficient = sets_result.iter().all(|set| {
        set.get("missingSignals")
            .and_then(Value::as_array)
            .is_some_and(Vec::is_empty)
            && set
                .get("lowConfidenceSignals")
                .and_then(Value::as_array)
                .is_some_and(Vec::is_empty)
    });
    let event = json!({
        "requestId": request_id,
        "sets": requested_sets,
        "elfPath": elf_path,
        "expressions": selected,
    });
    app.emit("octolink-telemetry-watch-set-request", &event)
        .map_err(|error| format!("Failed to dispatch diagnostic watch set to UI: {error}"))?;
    let ui_receipt = wait_for_watch_set_receipt(&control, &request_id, 1_000);
    let applied_to_ui = ui_receipt.as_ref().is_some_and(|receipt| {
        receipt.rejected.is_empty()
            && receipt.added.len() + receipt.already_subscribed.len() >= expression_count
    });
    Ok(json!({
        "requestId": request_id,
        "elfPath": elf_path,
        "sets": sets_result,
        "expressions": selected,
        "expressionCount": expression_count,
        "dispatchedToUi": true,
        "appliedToUi": applied_to_ui,
        "uiReceipt": ui_receipt,
        "mappingCoverageSufficient": mapping_coverage_sufficient,
        "pollingConfigured": ui_receipt.as_ref().is_some_and(|receipt| receipt.polling),
        "streaming": false,
        "dataReady": false,
        "sampleCount": 0,
        "evidenceStatus": "insufficient_data",
        "evidenceSufficient": false,
        "nextTool": "telemetry_watch_set_status",
        "next": if applied_to_ui {
            "The watch set is applied in the UI, but that does not prove data arrived. Poll telemetry_watch_set_status until dataReady=true before drawing a hardware conclusion."
        } else {
            "The main UI has not confirmed the watch set. Poll telemetry_watch_set_status with requestId before collecting samples."
        },
    }))
}

pub fn export_telemetry_capture(
    app: &AppHandle,
    capture_id: &str,
    format: &str,
    output_dir: Option<&str>,
) -> Result<Value, String> {
    let telemetry = app.state::<TelemetryHistoryState>();
    let control = app.state::<DebugSessionControlState>();
    let capture = telemetry
        .get_capture(capture_id)
        .ok_or_else(|| format!("Telemetry capture '{capture_id}' was not found."))?;
    let normalized_format = match format {
        "json" => "json",
        "long_csv" | "csv" | "" => "long_csv",
        _ => return Err("format must be 'long_csv' or 'json'".to_string()),
    };
    let capture_context = control.capture_trace_context(capture_id);
    let current_active = control.active_config();
    let active = match capture_context.as_ref() {
        Some(context) => context.active_config.clone(),
        None => current_active.clone(),
    };
    let directory =
        resolve_export_directory(output_dir, active.as_ref().or(current_active.as_ref()))?;
    fs::create_dir_all(&directory)
        .map_err(|error| format!("Failed to create capture export directory: {error}"))?;
    let stem = sanitize_file_component(capture.name.as_deref().unwrap_or(capture.id.as_str()));
    let extension = if normalized_format == "json" {
        "json"
    } else {
        "csv"
    };
    let data_path = unique_output_path(&directory, &stem, extension);
    if normalized_format == "json" {
        let bytes = serde_json::to_vec_pretty(&json!({
            "schemaVersion": 1,
            "format": "octolink.telemetry.long",
            "capture": capture,
        }))
        .map_err(|error| format!("Failed to serialize telemetry JSON: {error}"))?;
        fs::write(&data_path, bytes)
            .map_err(|error| format!("Failed to write telemetry JSON: {error}"))?;
    } else {
        fs::write(&data_path, capture_to_long_csv(&capture))
            .map_err(|error| format!("Failed to write telemetry CSV: {error}"))?;
    }

    let firmware = match capture_context.as_ref() {
        Some(context) => context.firmware.clone(),
        None => active
            .as_ref()
            .and_then(|config| config.elf_path.as_deref())
            .map(|path| control.firmware_identity(path)),
    };
    let openocd = match capture_context.as_ref() {
        Some(context) => context.openocd.clone(),
        None => active
            .as_ref()
            .map(|config| effective_openocd_config(&config.openocd)),
    };
    let last_flash = match capture_context.as_ref() {
        Some(context) => context.last_flash.clone(),
        None => control.last_flash(),
    };
    let data_sha256 = hash_path(&data_path)?;
    let mappings = capture_variable_mappings(&capture);
    let manifest_path = data_path.with_extension(format!("{extension}.manifest.json"));
    let manifest = json!({
        "schemaVersion": 1,
        "kind": "octolink.telemetry.capture-manifest",
        "captureId": capture.id,
        "captureName": capture.name,
        "captureStatus": capture.status,
        "sampleCount": capture.sample_count,
        "createdAtMs": capture.created_at_ms,
        "startedAtMs": capture.started_at_ms,
        "stoppedAtMs": capture.stopped_at_ms,
        "stopReason": capture.stop_reason,
        "exportedAtMs": timestamp_ms(),
        "data": {
            "path": data_path.to_string_lossy(),
            "format": normalized_format,
            "sha256": data_sha256,
            "schema": ["timestamp_ms", "relative_time_s", "source", "key", "label", "value", "text", "raw"],
        },
        "variableMappings": mappings,
        "captureContext": capture_context,
        "workspace": active,
        "firmware": firmware,
        "openocdConfigHash": openocd.as_ref().map(|config| &config.config_hash),
        "lastFlash": last_flash,
    });
    fs::write(
        &manifest_path,
        serde_json::to_vec_pretty(&manifest)
            .map_err(|error| format!("Failed to serialize capture manifest: {error}"))?,
    )
    .map_err(|error| format!("Failed to write capture manifest: {error}"))?;
    Ok(json!({
        "success": true,
        "captureId": capture_id,
        "format": normalized_format,
        "sampleCount": capture.sample_count,
        "dataPath": data_path.to_string_lossy(),
        "manifestPath": manifest_path.to_string_lossy(),
        "dataSha256": data_sha256,
        "manifest": manifest,
    }))
}

fn active_gdb_config(
    active: Option<&ActiveWorkspaceConfig>,
    gdb_state: &GdbProcessState,
    status: &crate::types::GdbStatus,
) -> Option<GdbConfig> {
    let saved = gdb_state
        .last_config
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .clone();
    let elf_path = active
        .and_then(|config| config.elf_path.clone())
        .or_else(|| saved.as_ref().and_then(|config| config.elf_path.clone()))
        .or_else(|| status.elf_path.clone());
    let gdb_path = active
        .and_then(|config| config.gdb_path.clone())
        .or_else(|| saved.and_then(|config| config.gdb_path));
    elf_path.map(|elf_path| GdbConfig {
        elf_path: Some(elf_path),
        gdb_path,
    })
}

fn wait_for_openocd(state: &OpenOcdProcessState, timeout_ms: u64) -> OpenOcdStatus {
    let started = Instant::now();
    let timeout = Duration::from_millis(timeout_ms.clamp(500, 30_000));
    loop {
        let status = get_openocd_status_inner(state);
        if !status.running
            || (status.gdb_server_ready && status.target_ready)
            || started.elapsed() >= timeout
        {
            return status;
        }
        thread::sleep(Duration::from_millis(100));
    }
}

fn wait_for_watch_set_receipt(
    state: &DebugSessionControlState,
    request_id: &str,
    timeout_ms: u64,
) -> Option<crate::session_control::TelemetryWatchSetReceipt> {
    let started = Instant::now();
    let timeout = Duration::from_millis(timeout_ms.clamp(100, 5_000));
    loop {
        if let Some(receipt) = state.watch_set_receipt(request_id) {
            return Some(receipt);
        }
        if started.elapsed() >= timeout {
            return None;
        }
        thread::sleep(Duration::from_millis(20));
    }
}

fn stage_value(name: &str, success: bool, message: &str, detail: Option<String>) -> Value {
    json!({
        "stage": name,
        "success": success,
        "message": message,
        "detail": detail,
        "timestampMs": timestamp_ms(),
    })
}

fn push_issue(issues: &mut Vec<Value>, severity: &str, code: &str, message: &str) {
    issues.push(json!({
        "severity": severity,
        "code": code,
        "message": message,
    }));
}

fn command_is_available(executable: &str) -> bool {
    let path = Path::new(executable);
    if path.is_absolute() || executable.contains('/') || executable.contains('\\') {
        return path.is_file();
    }
    #[cfg(windows)]
    return no_window_command("where")
        .arg(executable)
        .output()
        .is_ok_and(|output| output.status.success());
    #[cfg(not(windows))]
    return no_window_command("sh")
        .args([
            "-c",
            &format!("command -v '{}'", executable.replace('\'', "'\\''")),
        ])
        .output()
        .is_ok_and(|output| output.status.success());
}

fn validate_effective_openocd(
    effective: &crate::session_control::EffectiveOpenOcdConfig,
) -> Result<(), String> {
    if !command_is_available(&effective.executable) {
        return Err(format!(
            "OpenOCD executable is not available: {}",
            effective.executable
        ));
    }
    if let Some(file) = effective
        .config_files
        .iter()
        .find(|file| !file.exists || file.error.is_some())
    {
        return Err(format!(
            "OpenOCD configuration is unavailable: {} ({})",
            file.resolved_path,
            file.error.as_deref().unwrap_or("file does not exist")
        ));
    }
    Ok(())
}

fn validate_tcl_path(path: &str) -> Result<(), String> {
    if path.contains(['\n', '\r', '{', '}']) {
        Err("ELF path contains characters that cannot be safely passed to OpenOCD Tcl.".to_string())
    } else {
        Ok(())
    }
}

fn run_command_capture(
    executable: &str,
    args: &[String],
    timeout_ms: u64,
) -> Result<CommandCapture, String> {
    let mut child = no_window_command(executable)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("Failed to start {executable}: {error}"))?;
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let stdout_reader = thread::spawn(move || read_pipe(stdout));
    let stderr_reader = thread::spawn(move || read_pipe(stderr));
    let started = Instant::now();
    let timeout = Duration::from_millis(timeout_ms);
    let (status, timed_out, wait_error) = loop {
        match child.try_wait() {
            Ok(Some(status)) => break (Some(status), false, None),
            Ok(None) if started.elapsed() < timeout => thread::sleep(Duration::from_millis(100)),
            Ok(None) => {
                let _ = child.kill();
                break (child.wait().ok(), true, None);
            }
            Err(error) => {
                let _ = child.kill();
                let status = child.wait().ok();
                break (
                    status,
                    false,
                    Some(format!("Failed while waiting for {executable}: {error}")),
                );
            }
        }
    };
    let stdout = stdout_reader.join().unwrap_or_default();
    let stderr = stderr_reader.join().unwrap_or_default();
    if let Some(error) = wait_error {
        return Err(error);
    }
    Ok(CommandCapture {
        status,
        stdout: String::from_utf8_lossy(&stdout).to_string(),
        stderr: String::from_utf8_lossy(&stderr).to_string(),
        timed_out,
    })
}

fn read_pipe<T: Read>(pipe: Option<T>) -> Vec<u8> {
    let Some(pipe) = pipe else {
        return Vec::new();
    };
    let mut bytes = Vec::new();
    let mut reader = BufReader::new(pipe);
    let _ = reader.read_to_end(&mut bytes);
    bytes
}

fn classify_flash_output(
    success: bool,
    timed_out: bool,
    verification_mode: &str,
    output: &str,
) -> FlashClassification {
    let lower = output.to_ascii_lowercase();
    let write_marker = [
        "wrote ",
        "downloaded ",
        "programming finished",
        "programmed ",
        "flash write_image",
    ]
    .iter()
    .any(|marker| lower.contains(marker));
    let verification_failure = lower.contains("verify failed")
        || lower.contains("verification failed")
        || lower.contains("verify_image")
            && (lower.contains("timed out") || lower.contains("error:"));
    let verification_requested = verification_mode != "none";
    let write_completed = write_marker || (success && !timed_out);
    let verification_passed =
        verification_requested.then_some(success && !timed_out && !verification_failure);
    let failure_class = if timed_out && write_completed && verification_requested {
        Some("verification_timeout_after_write".to_string())
    } else if verification_failure && write_completed {
        Some("verification_failed_after_write".to_string())
    } else if timed_out && write_completed {
        Some("flash_timeout_after_write".to_string())
    } else if timed_out {
        Some("flash_timeout".to_string())
    } else if !success && write_completed {
        Some("flash_command_failed_after_write".to_string())
    } else if !write_completed {
        Some("flash_write_not_confirmed".to_string())
    } else {
        None
    };
    FlashClassification {
        write_completed,
        verification_passed,
        failure_class,
    }
}

fn update_job(
    app: &AppHandle,
    id: &str,
    status: &str,
    stage: &str,
    progress: u8,
    message: &str,
    log: Option<String>,
) {
    if let Some(job) = app
        .state::<DebugSessionControlState>()
        .update_job(id, status, stage, progress, message, log)
    {
        emit_job(app, &job);
    }
}

fn finish_job(
    app: &AppHandle,
    id: &str,
    status: &str,
    message: &str,
    result: Option<Value>,
    error: Option<String>,
    artifact_paths: Vec<String>,
) {
    if let Some(job) = app.state::<DebugSessionControlState>().finish_job(
        id,
        status,
        message,
        result,
        error,
        artifact_paths,
    ) {
        emit_job(app, &job);
    }
}

fn finish_job_error(app: &AppHandle, id: &str, failure_class: &str, error: String) {
    finish_job(
        app,
        id,
        "failed",
        "Firmware flash transaction failed.",
        Some(json!({
            "failureClass": failure_class,
            "writeCompleted": false,
        })),
        Some(error),
        Vec::new(),
    );
}

fn emit_job(app: &AppHandle, job: &DebugJob) {
    let _ = app.emit("octolink-debug-job-updated", job);
}

fn first_lines(text: &str, limit: usize) -> String {
    text.lines().take(limit).collect::<Vec<_>>().join("\n")
}

fn last_lines(text: &str, limit: usize) -> String {
    let lines: Vec<&str> = text.lines().collect();
    lines[lines.len().saturating_sub(limit)..].join("\n")
}

fn diagnostic_match_score(
    variable: &crate::symbols::dwarf::DwarfVariable,
    patterns: &[String],
) -> usize {
    let expression = normalize_match(&variable.expression);
    let name = normalize_match(&variable.name);
    patterns
        .iter()
        .map(|pattern| normalize_match(pattern))
        .filter_map(|pattern| {
            if expression == pattern || name == pattern {
                Some(1000 + pattern.len())
            } else if expression.ends_with(&pattern) || name.ends_with(&pattern) {
                Some(700 + pattern.len())
            } else if expression.contains(&pattern) || name.contains(&pattern) {
                Some(400 + pattern.len())
            } else {
                None
            }
        })
        .max()
        .unwrap_or(0)
}

fn normalize_match(value: &str) -> String {
    value
        .chars()
        .filter(|character| character.is_ascii_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

fn resolve_export_directory(
    output_dir: Option<&str>,
    active: Option<&ActiveWorkspaceConfig>,
) -> Result<PathBuf, String> {
    if let Some(path) = output_dir.map(str::trim).filter(|value| !value.is_empty()) {
        return Ok(PathBuf::from(path));
    }
    if let Some(workspace_path) = active
        .and_then(|config| config.workspace_path.as_deref())
        .map(PathBuf::from)
    {
        let root = if workspace_path.is_dir() {
            workspace_path
        } else {
            workspace_path
                .parent()
                .map(Path::to_path_buf)
                .unwrap_or(workspace_path)
        };
        return Ok(root.join(".octolink").join("captures"));
    }
    std::env::current_dir()
        .map(|path| path.join(".octolink").join("captures"))
        .map_err(|error| format!("Cannot resolve capture export directory: {error}"))
}

fn sanitize_file_component(value: &str) -> String {
    let cleaned: String = value
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || matches!(character, '-' | '_') {
                character
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches('_');
    if trimmed.is_empty() {
        "capture".to_string()
    } else {
        trimmed.chars().take(80).collect()
    }
}

fn unique_output_path(directory: &Path, stem: &str, extension: &str) -> PathBuf {
    let timestamp = timestamp_ms();
    let base = directory.join(format!("{stem}-{timestamp}.{extension}"));
    if !base.exists() {
        return base;
    }
    for index in 2..1000 {
        let candidate = directory.join(format!("{stem}-{timestamp}-{index}.{extension}"));
        if !candidate.exists() {
            return candidate;
        }
    }
    base
}

fn capture_to_long_csv(capture: &TelemetryCaptureSession) -> String {
    let mut output = String::from("timestamp_ms,relative_time_s,source,key,label,value,text,raw\n");
    let origin = capture
        .samples
        .first()
        .map(|sample| sample.timestamp_ms)
        .unwrap_or(0);
    for sample in &capture.samples {
        let relative = sample.timestamp_ms.saturating_sub(origin) as f64 / 1000.0;
        let columns = [
            sample.timestamp_ms.to_string(),
            format!("{relative:.6}"),
            sample.source.clone(),
            sample.key.clone(),
            sample.label.clone().unwrap_or_default(),
            sample
                .value
                .map(|value| value.to_string())
                .unwrap_or_default(),
            sample.text.clone().unwrap_or_default(),
            sample.raw.clone().unwrap_or_default(),
        ];
        output.push_str(
            &columns
                .iter()
                .map(|value| csv_escape(value))
                .collect::<Vec<_>>()
                .join(","),
        );
        output.push('\n');
    }
    output
}

fn csv_escape(value: &str) -> String {
    if value.contains([',', '"', '\r', '\n']) {
        format!("\"{}\"", value.replace('"', "\"\""))
    } else {
        value.to_string()
    }
}

fn capture_variable_mappings(capture: &TelemetryCaptureSession) -> Vec<Value> {
    let mut seen = HashSet::new();
    capture
        .samples
        .iter()
        .filter_map(|sample| {
            let id = format!("{}:{}", sample.source, sample.key);
            if !seen.insert(id) {
                return None;
            }
            let (semantic_key, unit) = crate::mcp::tools::telemetry_export_mapping(
                &sample.source,
                &sample.key,
                sample.label.as_deref(),
            );
            Some(json!({
                "source": sample.source,
                "key": sample.key,
                "label": sample.label,
                "semanticKey": semantic_key,
                "unit": unit,
            }))
        })
        .collect()
}

fn hash_path(path: &Path) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    let bytes =
        fs::read(path).map_err(|error| format!("Failed to hash {}: {error}", path.display()))?;
    let mut digest = Sha256::new();
    digest.update(bytes);
    Ok(format!("{:x}", digest.finalize()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::TelemetrySample;

    #[test]
    fn embedded_diagnostic_profile_is_valid() {
        let profile: DiagnosticProfile = serde_json::from_str(include_str!(
            "../../docs/skills/octolink-mcp/profiles/diagnostic-watch-sets.json"
        ))
        .unwrap();
        for required in ["bmi088", "can", "boot", "rtos"] {
            assert!(profile.sets.contains_key(required));
            assert!(!profile.sets[required].signals.is_empty());
        }
    }

    #[test]
    fn classifies_write_success_with_verify_timeout_as_partial() {
        let result = classify_flash_output(
            false,
            true,
            "readback",
            "wrote 4096 bytes\nError: verify_image timed out",
        );
        assert!(result.write_completed);
        assert_eq!(result.verification_passed, Some(false));
        assert_eq!(
            result.failure_class.as_deref(),
            Some("verification_timeout_after_write")
        );
    }

    #[test]
    fn classifies_nonzero_exit_after_write_as_partial() {
        let result = classify_flash_output(
            false,
            false,
            "none",
            "wrote 4096 bytes\nError: target reset failed",
        );
        assert!(result.write_completed);
        assert_eq!(result.verification_passed, None);
        assert_eq!(
            result.failure_class.as_deref(),
            Some("flash_command_failed_after_write")
        );
    }

    #[test]
    fn long_csv_has_a_single_unambiguous_raw_column() {
        let capture = TelemetryCaptureSession {
            id: "cap-1".to_string(),
            name: None,
            source: None,
            key: None,
            start_condition: None,
            stop_condition: None,
            max_duration_ms: None,
            status: "stopped".to_string(),
            created_at_ms: 100,
            started_at_ms: Some(100),
            stopped_at_ms: Some(200),
            stop_reason: Some("test".to_string()),
            sample_count: 2,
            samples: vec![
                TelemetrySample {
                    timestamp_ms: 100,
                    source: "gdb".to_string(),
                    key: "a".to_string(),
                    label: Some("A".to_string()),
                    value: Some(1.0),
                    text: None,
                    raw: Some("raw,a".to_string()),
                },
                TelemetrySample {
                    timestamp_ms: 200,
                    source: "gdb".to_string(),
                    key: "b".to_string(),
                    label: Some("B".to_string()),
                    value: Some(2.0),
                    text: None,
                    raw: Some("raw,b".to_string()),
                },
            ],
        };
        let csv = capture_to_long_csv(&capture);
        assert_eq!(csv.lines().next().unwrap().matches("raw").count(), 1);
        assert_eq!(csv.lines().count(), 3);
    }
}
