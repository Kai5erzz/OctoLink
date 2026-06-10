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

    match send_gdb_mi_command_wait(probe_cmd, probe_timeout_ms, state, app, emit_debug_log) {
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
    // Level 1: -exec-interrupt --all (wait for MI response and *stopped)
    let stop_seq_before = *state.target_stopped_seq.lock().unwrap_or_else(|e| e.into_inner());
    let _ = send_gdb_mi_command_wait("-exec-interrupt --all", 1500, state, Some(app), emit_debug_log);
    if wait_for_new_stopped(state, stop_seq_before, 1000).is_ok() {
        if emit_debug_log {
            let seq = *state.target_stopped_seq.lock().unwrap_or_else(|e| e.into_inner());
            emit_watch_step(app, &format!("stopped via exec-interrupt --all seq={}", seq));
        }
        return Ok(());
    }

    // Level 2: monitor halt + monitor wait_halt (via MI console interpreter)
    // This halts the target at the OpenOCD/JTAG level, independent of GDB's interrupt.
    let escaped_halt = escape_mi_string("monitor halt");
    let cmd_halt = format!("-interpreter-exec console \"{}\"", escaped_halt);
    let _ = send_gdb_mi_command_wait(&cmd_halt, 2000, state, Some(app), emit_debug_log);

    let escaped_wait = escape_mi_string("monitor wait_halt 1000");
    let cmd_wait = format!("-interpreter-exec console \"{}\"", escaped_wait);
    let _ = send_gdb_mi_command_wait(&cmd_wait, 2000, state, Some(app), emit_debug_log);

    // After monitor halt, try -exec-interrupt --all again to get a clean *stopped event
    let stop_seq_before = *state.target_stopped_seq.lock().unwrap_or_else(|e| e.into_inner());
    let _ = send_gdb_mi_command_wait("-exec-interrupt --all", 1500, state, Some(app), emit_debug_log);
    if wait_for_new_stopped(state, stop_seq_before, 1000).is_ok() {
        if emit_debug_log {
            let seq = *state.target_stopped_seq.lock().unwrap_or_else(|e| e.into_inner());
            emit_watch_step(app, &format!("stopped via monitor halt + exec-interrupt seq={}", seq));
        }
        return Ok(());
    }

    // Level 3: probe GDB to check if target is actually halted.
    // OpenOCD may have halted the target (via monitor halt) but GDB missed
    // the *stopped event. Probe before Ctrl-C; after Ctrl-C we must not send
    // another token-prefixed MI command until a fresh *stopped is observed.
    if let Ok(true) = verify_target_halted(state, Some(app), emit_debug_log) {
        if emit_debug_log {
            let seq = *state.target_stopped_seq.lock().unwrap_or_else(|e| e.into_inner());
            emit_watch_step(app, &format!("stopped via verify_target_halted probe seq={}", seq));
        }
        return Ok(());
    }

    // Level 4: Ctrl-C as absolute last resort.
    // After sending Ctrl-C, we do NOT send any more token-prefixed commands
    // in this interrupt attempt to avoid stdin corruption like
    // `\0031005-interpreter-exec ...`.
    let stop_seq_before = *state.target_stopped_seq.lock().unwrap_or_else(|e| e.into_inner());
    let _ = send_gdb_ctrl_c(state, Some(app), emit_debug_log);
    // Give GDB time to process Ctrl-C and emit *stopped without sending any more commands.
    if wait_for_new_stopped(state, stop_seq_before, 2000).is_ok() {
        if emit_debug_log {
            let seq = *state.target_stopped_seq.lock().unwrap_or_else(|e| e.into_inner());
            emit_watch_step(app, &format!("stopped via ctrl-c seq={}", seq));
        }
        return Ok(());
    }

    let current = state.target_state.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let seq = *state.target_stopped_seq.lock().unwrap_or_else(|e| e.into_inner());
    Err(format!(
        "Could not confirm target halt after multiple attempts. Ctrl-C was sent as the final fallback, \
         but no fresh *stopped event arrived. state='{}', stopped_seq={}. Try Reset Halt as fallback.",
        current, seq
    ))
}
