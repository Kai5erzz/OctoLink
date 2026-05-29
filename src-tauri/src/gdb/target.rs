use std::io::Write;
use std::time::{Duration, SystemTime};
use tauri::{AppHandle, Emitter};

use crate::gdb::mi::{send_gdb_mi_command_no_wait, send_gdb_mi_command_wait};
use crate::state::GdbProcessState;
use crate::types::GdbLogEvent;
use crate::utils::mi::escape_mi_string;
use crate::utils::time::timestamp_ms;

/// Wait for target_running_seq to exceed seq_before.
pub fn wait_for_new_running(
    state: &GdbProcessState,
    seq_before: u64,
    timeout_ms: u64,
) -> Result<u64, String> {
    let deadline = SystemTime::now() + Duration::from_millis(timeout_ms);
    while SystemTime::now() < deadline {
        let seq = *state.target_running_seq.lock().unwrap_or_else(|e| e.into_inner());
        if seq > seq_before {
            return Ok(seq);
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    let seq = *state.target_running_seq.lock().unwrap_or_else(|e| e.into_inner());
    let ts = state.target_state.lock().unwrap_or_else(|e| e.into_inner()).clone();
    Err(format!(
        "Timeout waiting for new *running (seq before={}, now={}, state='{}')",
        seq_before, seq, ts
    ))
}

/// Wait for target_stopped_seq to exceed seq_before.
pub fn wait_for_new_stopped(
    state: &GdbProcessState,
    seq_before: u64,
    timeout_ms: u64,
) -> Result<u64, String> {
    let deadline = SystemTime::now() + Duration::from_millis(timeout_ms);
    while SystemTime::now() < deadline {
        let seq = *state.target_stopped_seq.lock().unwrap_or_else(|e| e.into_inner());
        if seq > seq_before {
            return Ok(seq);
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    let seq = *state.target_stopped_seq.lock().unwrap_or_else(|e| e.into_inner());
    let ts = state.target_state.lock().unwrap_or_else(|e| e.into_inner()).clone();
    Err(format!(
        "Timeout waiting for new *stopped (seq before={}, now={}, state='{}')",
        seq_before, seq, ts
    ))
}

/// Send Ctrl-C (0x03) to GDB stdin to interrupt the target.
pub fn send_gdb_ctrl_c(
    state: &GdbProcessState,
    app: Option<&AppHandle>,
    emit_debug_log: bool,
) -> Result<(), String> {
    if emit_debug_log {
        if let Some(app_handle) = app {
            let _ = app_handle.emit(
                "gdb-log",
                &GdbLogEvent {
                    stream: "octolink".to_string(),
                    line: "[octolink -> gdb ctrl-c] 0x03".to_string(),
                    timestamp_ms: timestamp_ms(),
                },
            );
        }
    }
    let mut si = state.stdin.lock().map_err(|e| e.to_string())?;
    if let Some(ref mut stdin) = *si {
        stdin
            .write_all(&[0x03])
            .map_err(|e| format!("Failed to write Ctrl-C: {}", e))?;
        stdin
            .flush()
            .map_err(|e| format!("Failed to flush Ctrl-C: {}", e))?;
    } else {
        return Err("GDB stdin not available".to_string());
    }
    Ok(())
}

/// Emit a watch-step debug log line.
pub fn emit_watch_step(app: &AppHandle, msg: &str) {
    let _ = app.emit(
        "gdb-log",
        &GdbLogEvent {
            stream: "octolink".to_string(),
            line: format!("[watch-step] {}", msg),
            timestamp_ms: timestamp_ms(),
        },
    );
}

/// Internal continue_target — caller must hold command_lock.
pub fn continue_target_inner(
    app: &AppHandle,
    state: &GdbProcessState,
    emit_debug_log: bool,
) -> Result<(), String> {
    let running_seq_before = *state.target_running_seq.lock().unwrap_or_else(|e| e.into_inner());

    send_gdb_mi_command_no_wait("-exec-continue", state, Some(app), emit_debug_log)?;

    match wait_for_new_running(state, running_seq_before, 1500) {
        Ok(seq) => {
            if emit_debug_log {
                emit_watch_step(app, &format!("running confirmed seq={}", seq));
            }
            Ok(())
        }
        Err(_e) => {
            let escaped = escape_mi_string("monitor resume");
            let cmd_body = format!("-interpreter-exec console \"{}\"", escaped);
            let _ = send_gdb_mi_command_wait(&cmd_body, 1500, state, Some(app), emit_debug_log);
            if let Ok(mut ts) = state.target_state.lock() {
                *ts = "running".to_string();
            }
            if emit_debug_log {
                emit_watch_step(app, "continue: fallback monitor resume (no fresh *running)");
            }
            Ok(())
        }
    }
}

/// Internal interrupt_target — caller must hold command_lock.
/// Multi-level halt strategy, each level requires a FRESH *stopped event.
pub fn interrupt_target_inner(
    app: &AppHandle,
    state: &GdbProcessState,
    emit_debug_log: bool,
) -> Result<(), String> {
    // Level 1: -exec-interrupt --all
    let stop_seq_before = *state.target_stopped_seq.lock().unwrap_or_else(|e| e.into_inner());
    let _ = send_gdb_mi_command_no_wait("-exec-interrupt --all", state, Some(app), emit_debug_log);
    if wait_for_new_stopped(state, stop_seq_before, 1000).is_ok() {
        if emit_debug_log {
            let seq = *state.target_stopped_seq.lock().unwrap_or_else(|e| e.into_inner());
            emit_watch_step(app, &format!("stopped via exec-interrupt --all seq={}", seq));
        }
        return Ok(());
    }

    // Level 2: -exec-interrupt
    let stop_seq_before = *state.target_stopped_seq.lock().unwrap_or_else(|e| e.into_inner());
    let _ = send_gdb_mi_command_no_wait("-exec-interrupt", state, Some(app), emit_debug_log);
    if wait_for_new_stopped(state, stop_seq_before, 1000).is_ok() {
        if emit_debug_log {
            let seq = *state.target_stopped_seq.lock().unwrap_or_else(|e| e.into_inner());
            emit_watch_step(app, &format!("stopped via exec-interrupt seq={}", seq));
        }
        return Ok(());
    }

    // Level 3: Ctrl-C
    let stop_seq_before = *state.target_stopped_seq.lock().unwrap_or_else(|e| e.into_inner());
    let _ = send_gdb_ctrl_c(state, Some(app), emit_debug_log);
    if wait_for_new_stopped(state, stop_seq_before, 1500).is_ok() {
        if emit_debug_log {
            let seq = *state.target_stopped_seq.lock().unwrap_or_else(|e| e.into_inner());
            emit_watch_step(app, &format!("stopped via ctrl-c seq={}", seq));
        }
        return Ok(());
    }

    // Level 4: monitor halt + ctrl-c
    let escaped_halt = escape_mi_string("monitor halt");
    let cmd_halt = format!("-interpreter-exec console \"{}\"", escaped_halt);
    let _ = send_gdb_mi_command_wait(&cmd_halt, 1500, state, Some(app), emit_debug_log);

    let escaped_wait = escape_mi_string("monitor wait_halt 1000");
    let cmd_wait = format!("-interpreter-exec console \"{}\"", escaped_wait);
    let _ = send_gdb_mi_command_wait(&cmd_wait, 1500, state, Some(app), emit_debug_log);

    let stop_seq_before = *state.target_stopped_seq.lock().unwrap_or_else(|e| e.into_inner());
    let _ = send_gdb_ctrl_c(state, Some(app), emit_debug_log);
    if wait_for_new_stopped(state, stop_seq_before, 1500).is_ok() {
        if emit_debug_log {
            let seq = *state.target_stopped_seq.lock().unwrap_or_else(|e| e.into_inner());
            emit_watch_step(app, &format!("stopped via monitor halt + ctrl-c seq={}", seq));
        }
        return Ok(());
    }

    let current = state.target_state.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let seq = *state.target_stopped_seq.lock().unwrap_or_else(|e| e.into_inner());
    Err(format!(
        "Target may be halted by OpenOCD, but GDB did not report a fresh *stopped event; cannot evaluate expressions safely. state='{}', stopped_seq={}",
        current, seq
    ))
}
