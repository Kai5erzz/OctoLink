use std::io::Write;
use std::time::{Duration, SystemTime};
use tauri::{AppHandle, Emitter};

use crate::gdb::mi::{
    send_gdb_mi_command_no_wait, send_gdb_mi_command_wait, send_gdb_mi_probe_command_wait,
};
use crate::state::GdbProcessState;
use crate::types::{GdbLogEvent, StateProbeResult};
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
        let seq = *state
            .target_running_seq
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if seq > seq_before {
            return Ok(seq);
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    let seq = *state
        .target_running_seq
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let ts = state
        .target_state
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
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
        let seq = *state
            .target_stopped_seq
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if seq > seq_before {
            return Ok(seq);
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    let seq = *state
        .target_stopped_seq
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let ts = state
        .target_state
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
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
                "gdb-log-batch",
                &[GdbLogEvent {
                    stream: "octolink".to_string(),
                    line: "[octolink -> gdb ctrl-c] 0x03".to_string(),
                    timestamp_ms: timestamp_ms(),
                }],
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
        "gdb-log-batch",
        &[GdbLogEvent {
            stream: "octolink".to_string(),
            line: format!("[watch-step] {}", msg),
            timestamp_ms: timestamp_ms(),
        }],
    );
}

/// Internal continue_target — caller must hold command_lock.
pub fn continue_target_inner(
    app: &AppHandle,
    state: &GdbProcessState,
    emit_debug_log: bool,
) -> Result<(), String> {
    let running_seq_before = *state
        .target_running_seq
        .lock()
        .unwrap_or_else(|e| e.into_inner());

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

/// Lightweight probe to check whether the target is actually halted even when
/// `target_state` says "running". Sends `-stack-info-frame` with a short timeout.
/// If GDB responds (success OR error), the target is halted — updates state and
/// returns `Ok(true)`. If GDB does not respond (timeout), returns `Ok(false)`.
/// Caller must hold `command_lock`.
pub fn verify_target_halted(
    state: &GdbProcessState,
    app: Option<&AppHandle>,
    emit_debug_log: bool,
) -> Result<bool, String> {
    let probe_cmd = "-stack-info-frame";
    let probe_timeout_ms: u64 = 500;

    match send_gdb_mi_probe_command_wait(probe_cmd, probe_timeout_ms, state, app, emit_debug_log) {
        Ok((_token, raw)) => {
            // GDB responded — target is halted, even if the command returned ^error
            // (e.g. "No frames on the stack" after reset-halt). Update state.
            if let Ok(mut ts) = state.target_state.lock() {
                *ts = "stopped".to_string();
            }
            if let Ok(mut seq) = state.target_stopped_seq.lock() {
                *seq += 1;
            }
            if let Ok(mut ls) = state.last_stop_reason.lock() {
                if ls.is_none() {
                    *ls = Some(format!("[verify_target_halted] {}", raw));
                }
            }
            Ok(true)
        }
        Err(e) => {
            // Timeout or GDB not running — target is likely running or GDB unresponsive
            if emit_debug_log {
                if let Some(app_handle) = app {
                    emit_watch_step(
                        app_handle,
                        &format!("verify_target_halted: no response ({})", e),
                    );
                }
            }
            Ok(false)
        }
    }
}

/// Internal interrupt_target — caller must hold command_lock.
///
/// Multi-level halt strategy. Each level attempts to get a fresh *stopped event.
///
/// IMPORTANT: We avoid sending raw Ctrl-C (0x03) bytes before token-prefixed MI
/// commands because Ctrl-C bytes can corrupt the GDB stdin stream — GDB may read
/// the 0x03 as part of the next command's token prefix, producing
/// `\0031005-interpreter-exec ...` which GDB rejects as "Undefined command".
///
/// Strategy:
///   1. `-exec-interrupt --all` (MI, wait for response + *stopped)
///   2. `monitor halt` + `monitor wait_halt` (via -interpreter-exec console)
///   3. `-exec-interrupt --all` again (MI) — after monitor halt the target may be
///      in a state where GDB interrupt works
///   4. Ctrl-C as absolute last resort — after sending, we do NOT send any more
///      token-prefixed commands in this attempt
pub fn interrupt_target_inner(
    app: &AppHandle,
    state: &GdbProcessState,
    emit_debug_log: bool,
) -> Result<(), String> {
    let current = state
        .target_state
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    if current == "stopped" {
        return Ok(());
    }

    // Level 1: cortex-debug's default path: send MI exec-interrupt and observe
    // the async *stopped record. Do not synchronously wait for the command token:
    // some remote sessions only emit *stopped and leave the token response late.
    let stop_seq_before = *state
        .target_stopped_seq
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let interrupt_result =
        send_gdb_mi_command_no_wait("-exec-interrupt --all", state, Some(app), emit_debug_log);
    if interrupt_result.is_ok() && wait_for_new_stopped(state, stop_seq_before, 2200).is_ok() {
        if emit_debug_log {
            let seq = *state
                .target_stopped_seq
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            emit_watch_step(app, &format!("stopped via exec-interrupt seq={}", seq));
        }
        return Ok(());
    }
    if state
        .target_state
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_str()
        == "stopped"
    {
        return Ok(());
    }

    // Level 2: Ctrl-C/SIGINT fallback. This mirrors cortex-debug's alternate
    // gdbInterruptMode and is useful when the MI command itself is wedged.
    let stop_seq_before = *state
        .target_stopped_seq
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let _ = send_gdb_ctrl_c(state, Some(app), emit_debug_log);
    if wait_for_new_stopped(state, stop_seq_before, 2000).is_ok() {
        if emit_debug_log {
            let seq = *state
                .target_stopped_seq
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            emit_watch_step(app, &format!("stopped via ctrl-c seq={}", seq));
        }
        return Ok(());
    }
    if state
        .target_state
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_str()
        == "stopped"
    {
        return Ok(());
    }

    let current = state
        .target_state
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    let seq = *state
        .target_stopped_seq
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    Err(format!(
        "Could not confirm target halt after exec-interrupt and Ctrl-C. \
         No fresh *stopped event arrived. state='{}', stopped_seq={}. \
         The GDB remote session may be wedged; use gdb_recover_session, or target_reset_halt if a reset is acceptable.",
        current, seq
    ))
}

/// Lightweight non-blocking probe to verify target state when it says "running".
///
/// This is designed for health/session reporting where blocking on the GDB
/// command lock would be unacceptable. Uses `try_lock` — if another GDB
/// command is in progress, the probe is skipped and the caller gets back
/// `probed: false`.
///
/// When the probe succeeds and GDB confirms the target is halted, the
/// function corrects `target_state` to `"stopped"`, sets `last_stop_reason`
/// to `"state_probe"`, and bumps `target_stopped_seq`.
///
/// Caller should be on a path that has access to the `AppHandle` (e.g. MCP
/// tool handlers).
pub fn probe_target_state_if_running(
    state: &GdbProcessState,
    app: Option<&AppHandle>,
    reason: &str,
) -> StateProbeResult {
    // Check if GDB child is alive
    {
        let mut guard = match state.child.lock() {
            Ok(g) => g,
            Err(_) => return StateProbeResult::skipped("unknown", reason),
        };
        if let Some(child) = guard.as_mut() {
            if !crate::utils::process::check_child_alive(child) {
                return StateProbeResult::skipped("unknown", reason);
            }
        } else {
            return StateProbeResult::skipped("unknown", reason);
        }
    }

    // Only probe when state says "running"
    let current_state = state
        .target_state
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    if current_state != "running" {
        return StateProbeResult::skipped(&current_state, reason);
    }

    // Try to acquire the command lock without blocking
    let _lock = match state.command_lock.try_lock() {
        Ok(g) => g,
        Err(_) => {
            // GDB is busy — skip probe rather than block
            return StateProbeResult {
                probed: true,
                probe_success: false,
                state_changed: false,
                state_before: current_state.clone(),
                state_after: current_state,
                reason: reason.to_string(),
                error: Some("GDB command lock is busy; state probe skipped".to_string()),
                confidence: "probe_failed".to_string(),
            };
        }
    };

    // Run the existing verify_target_halted probe (500ms timeout)
    match verify_target_halted(state, app, false) {
        Ok(true) => {
            // Target is actually halted — state was already updated by verify_target_halted.
            // Set a clear last_stop_reason for the agent.
            if let Ok(mut ls) = state.last_stop_reason.lock() {
                *ls = Some("state_probe".to_string());
            }
            let new_state = state
                .target_state
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone();
            StateProbeResult {
                probed: true,
                probe_success: true,
                state_changed: true,
                state_before: current_state,
                state_after: new_state,
                reason: reason.to_string(),
                error: None,
                confidence: "verified_halted".to_string(),
            }
        }
        Ok(false) => {
            // GDB did not respond — target is likely running or GDB unresponsive
            StateProbeResult {
                probed: true,
                probe_success: false,
                state_changed: false,
                state_before: current_state.clone(),
                state_after: current_state,
                reason: reason.to_string(),
                error: Some("Probe command timed out or GDB did not respond".to_string()),
                confidence: "probe_failed".to_string(),
            }
        }
        Err(e) => StateProbeResult::probe_failed(&current_state, reason, Some(e)),
    }
}
