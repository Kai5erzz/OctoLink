use std::io::Write;
use std::time::{Duration, SystemTime};
use tauri::{AppHandle, Emitter};

use crate::state::GdbProcessState;
use crate::types::GdbLogEvent;
use crate::utils::process::check_child_alive;
use crate::utils::time::timestamp_ms;

fn command_allowed_while_running(command_body: &str) -> bool {
    let cmd = command_body.trim();
    cmd.starts_with("-exec-continue")
        || cmd.starts_with("exec-continue")
        || cmd.starts_with("-exec-interrupt")
        || cmd.starts_with("exec-interrupt")
        || cmd.starts_with("-break-insert")
        || cmd.starts_with("break-insert")
        || cmd.starts_with("-break-delete")
        || cmd.starts_with("break-delete")
        || cmd.starts_with("-break-list")
        || cmd.starts_with("break-list")
        || cmd.starts_with("-gdb-version")
        || cmd.starts_with("gdb-version")
        || cmd.starts_with("-gdb-exit")
        || cmd.starts_with("gdb-exit")
        || cmd.starts_with("-interpreter-exec console \"display")
        || cmd.starts_with("interpreter-exec console \"display")
        || cmd.starts_with("-interpreter-exec console \"delete display")
        || cmd.starts_with("interpreter-exec console \"delete display")
        || cmd.contains("set var ")
        || cmd.contains("monitor reset halt")
        || cmd.contains("monitor reset run")
}

fn reject_if_running_for_wait(command_body: &str, state: &GdbProcessState) -> Result<(), String> {
    let target_state = state
        .target_state
        .lock()
        .map(|g| g.clone())
        .unwrap_or_else(|_| "unknown".to_string());
    if target_state == "running" && !command_allowed_while_running(command_body) {
        return Err(format!(
            "Refusing synchronous GDB/MI command while target is running: '{}'. \
             Interrupt the target first, wait for a breakpoint, or use telemetry history for live data.",
            command_body.trim()
        ));
    }
    Ok(())
}

/// Send a MI command without token wait. For -exec-continue / -exec-interrupt
/// that rely on async records (*running, *stopped) rather than token responses.
pub fn send_gdb_mi_command_no_wait(
    command_body: &str,
    state: &GdbProcessState,
    app: Option<&AppHandle>,
    emit_debug_log: bool,
) -> Result<(), String> {
    {
        let mut guard = state.child.lock().map_err(|e| e.to_string())?;
        if let Some(child) = guard.as_mut() {
            if !check_child_alive(child) {
                return Err("GDB is not running".to_string());
            }
        } else {
            return Err("GDB is not running".to_string());
        }
    }

    let full_cmd = format!("{}\n", command_body);
    let _queue_guard = state.mi_queue_lock.lock().map_err(|e| e.to_string())?;

    if emit_debug_log {
        if let Some(app_handle) = app {
            let debug_line = format!("[octolink -> gdb no-wait] {}", command_body);
            let _ = app_handle.emit(
                "gdb-log-batch",
                &[GdbLogEvent {
                    stream: "octolink".to_string(),
                    line: debug_line,
                    timestamp_ms: timestamp_ms(),
                }],
            );
        }
    }

    let mut si = state.stdin.lock().map_err(|e| e.to_string())?;
    if let Some(ref mut stdin) = *si {
        stdin
            .write_all(full_cmd.as_bytes())
            .map_err(|e| format!("Failed to write to GDB stdin: {}", e))?;
        stdin
            .flush()
            .map_err(|e| format!("Failed to flush: {}", e))?;
    } else {
        return Err("GDB stdin not available".to_string());
    }
    Ok(())
}

/// Internal: send a token-prefixed MI command and wait for the result line.
/// `command_body` must include the leading dash, e.g. "-data-evaluate-expression \"uwTick\""
/// `emit_debug_log` controls whether to emit [octolink -> gdb] to frontend log.
pub fn send_gdb_mi_command_wait(
    command_body: &str,
    timeout_ms: u64,
    state: &GdbProcessState,
    app: Option<&AppHandle>,
    emit_debug_log: bool,
) -> Result<(u64, String), String> {
    send_gdb_mi_command_wait_inner(command_body, timeout_ms, state, app, emit_debug_log, true)
}

/// Send a bounded, read-only probe command even when the cached target state
/// says "running". This is only for state reconciliation; normal synchronous
/// expression/memory reads must keep using `send_gdb_mi_command_wait`.
pub fn send_gdb_mi_probe_command_wait(
    command_body: &str,
    timeout_ms: u64,
    state: &GdbProcessState,
    app: Option<&AppHandle>,
    emit_debug_log: bool,
) -> Result<(u64, String), String> {
    let cmd = command_body.trim();
    if !matches!(
        cmd,
        "-stack-info-frame" | "-thread-info" | "-gdb-version" | "gdb-version"
    ) {
        return Err(format!("Command is not allowed for state probe: '{}'", cmd));
    }
    send_gdb_mi_command_wait_inner(command_body, timeout_ms, state, app, emit_debug_log, false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn running_allowlist_keeps_stack_frame_guarded_for_normal_waits() {
        assert!(!command_allowed_while_running("-stack-info-frame"));
        assert!(command_allowed_while_running("-exec-interrupt --all"));
        assert!(command_allowed_while_running("-break-insert main"));
    }
}

fn send_gdb_mi_command_wait_inner(
    command_body: &str,
    timeout_ms: u64,
    state: &GdbProcessState,
    app: Option<&AppHandle>,
    emit_debug_log: bool,
    reject_when_running: bool,
) -> Result<(u64, String), String> {
    if reject_when_running {
        reject_if_running_for_wait(command_body, state)?;
    }

    {
        let mut guard = state.child.lock().map_err(|e| e.to_string())?;
        if let Some(child) = guard.as_mut() {
            if !check_child_alive(child) {
                return Err("GDB is not running".to_string());
            }
        } else {
            return Err("GDB is not running".to_string());
        }
    }

    let _queue_guard = state.mi_queue_lock.lock().map_err(|e| e.to_string())?;

    let token = {
        let mut tok = state.next_token.lock().map_err(|e| e.to_string())?;
        let t = *tok;
        *tok += 1;
        t
    };

    let full_cmd = format!("{}{}\n", token, command_body);

    {
        let mut accs = state
            .pending_accumulators
            .lock()
            .map_err(|e| e.to_string())?;
        accs.insert(token, Vec::new());
    }

    if emit_debug_log {
        if let Some(app_handle) = app {
            let debug_line = format!("[octolink -> gdb] {}{}", token, command_body);
            let _ = app_handle.emit(
                "gdb-log-batch",
                &[GdbLogEvent {
                    stream: "octolink".to_string(),
                    line: debug_line,
                    timestamp_ms: timestamp_ms(),
                }],
            );
        }
    }

    {
        let mut si = state.stdin.lock().map_err(|e| e.to_string())?;
        if let Some(ref mut stdin) = *si {
            if let Err(e) = stdin.write_all(full_cmd.as_bytes()) {
                let _ = state
                    .pending_accumulators
                    .lock()
                    .map(|mut a| a.remove(&token));
                return Err(format!("Failed to write to GDB stdin: {}", e));
            }
            if let Err(e) = stdin.flush() {
                let _ = state
                    .pending_accumulators
                    .lock()
                    .map(|mut a| a.remove(&token));
                return Err(format!("Failed to flush: {}", e));
            }
        } else {
            let _ = state
                .pending_accumulators
                .lock()
                .map(|mut a| a.remove(&token));
            return Err("GDB stdin not available".to_string());
        }
    }

    let deadline = SystemTime::now() + Duration::from_millis(timeout_ms);
    loop {
        {
            let mut pending = state.pending_responses.lock().map_err(|e| e.to_string())?;
            if let Some(response) = pending.remove(&token) {
                return Ok((token, response));
            }
        }

        if SystemTime::now() >= deadline {
            let _ = state.pending_responses.lock().map(|mut p| p.remove(&token));
            let _ = state
                .pending_accumulators
                .lock()
                .map(|mut a| a.remove(&token));
            return Err(format!(
                "Timeout waiting for GDB response to token {}",
                token
            ));
        }

        std::thread::sleep(Duration::from_millis(10));
    }
}
