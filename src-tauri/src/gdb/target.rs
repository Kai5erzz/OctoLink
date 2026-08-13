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
    if target_state_has_async_confirmation(state, "running", "gdb_async_running") {
        return Ok(());
    }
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
        Err(primary_error) => {
            let escaped = escape_mi_string("monitor resume");
            let cmd_body = format!("-interpreter-exec console \"{}\"", escaped);
            let fallback_result =
                send_gdb_mi_command_wait(&cmd_body, 1500, state, Some(app), emit_debug_log);
            if fallback_result.is_ok() {
                if let Ok(seq) = wait_for_new_running(state, running_seq_before, 1500) {
                    if emit_debug_log {
                        emit_watch_step(
                            app,
                            &format!("running confirmed after monitor resume seq={}", seq),
                        );
                    }
                    return Ok(());
                }
            }
            Err(format!(
                "Could not confirm target resume: no fresh *running event arrived. Primary result: {primary_error}; monitor resume result: {}",
                fallback_result
                    .err()
                    .unwrap_or_else(|| "accepted without async confirmation".to_string())
            ))
        }
    }
}

pub fn target_state_has_async_confirmation(
    state: &GdbProcessState,
    expected_state: &str,
    expected_source: &str,
) -> bool {
    let current = state
        .target_state
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    let source = state
        .target_state_source
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    current == expected_state && source == expected_source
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
    if target_state_has_async_confirmation(state, "stopped", "gdb_async_stopped") {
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

pub fn reset_halt_target_inner(
    app: &AppHandle,
    state: &GdbProcessState,
    emit_debug_log: bool,
) -> Result<u64, String> {
    let stopped_seq_before = *state
        .target_stopped_seq
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let escaped = escape_mi_string("monitor reset halt");
    let command = format!("-interpreter-exec console \"{}\"", escaped);
    send_gdb_mi_command_no_wait(&command, state, Some(app), emit_debug_log)?;
    wait_for_new_stopped(state, stopped_seq_before, 4_000)
}

pub fn reset_run_target_inner(
    app: &AppHandle,
    state: &GdbProcessState,
    emit_debug_log: bool,
) -> Result<u64, String> {
    let running_seq_before = *state
        .target_running_seq
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let escaped = escape_mi_string("monitor reset run");
    let command = format!("-interpreter-exec console \"{}\"", escaped);
    send_gdb_mi_command_no_wait(&command, state, Some(app), emit_debug_log)?;
    wait_for_new_running(state, running_seq_before, 4_000)
}

#[cfg(test)]
mod tests {
    use super::target_state_has_async_confirmation;
    use crate::state::init_gdb_state;

    #[test]
    fn stopped_cache_requires_async_provenance() {
        let state = init_gdb_state();
        *state.target_state.lock().unwrap() = "stopped".to_string();
        *state.target_state_source.lock().unwrap() = "command_pending".to_string();
        assert!(!target_state_has_async_confirmation(
            &state,
            "stopped",
            "gdb_async_stopped"
        ));

        *state.target_state_source.lock().unwrap() = "gdb_async_stopped".to_string();
        assert!(target_state_has_async_confirmation(
            &state,
            "stopped",
            "gdb_async_stopped"
        ));
    }
}
