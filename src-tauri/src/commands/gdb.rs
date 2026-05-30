use std::io::Write;
use tauri::AppHandle;

use crate::gdb::eval::{batch_evaluate_expressions_inner, evaluate_expression_inner, set_gdb_variable_inner};
use crate::gdb::mi::{send_gdb_mi_command_no_wait, send_gdb_mi_command_wait};
use crate::gdb::process::{get_gdb_status_from_state, start_gdb_process, stop_gdb_process};
use crate::gdb::target::{
    continue_target_inner, interrupt_target_inner,
};
use crate::state::GdbProcessState;
use crate::types::{
    BatchEvaluateResult, ConnectGdbResult, EvaluateExpressionRequest, EvaluateExpressionResult,
    GdbCommandResult, GdbConfig,
    GdbStatus, SetGdbVariableRequest, SetGdbVariableResult, WatchExpressionRequest,
};
use crate::utils::mi::{escape_mi_string, extract_mi_string_field};
use crate::utils::process::check_child_alive;
use crate::utils::time::timestamp_ms;

#[tauri::command]
pub fn start_gdb(
    config: GdbConfig,
    app: AppHandle,
    state: tauri::State<'_, GdbProcessState>,
) -> Result<GdbStatus, String> {
    start_gdb_process(&config, &app, &state)
}

#[tauri::command]
pub fn stop_gdb(state: tauri::State<'_, GdbProcessState>) -> Result<GdbStatus, String> {
    stop_gdb_process(&state)
}

#[tauri::command]
pub fn get_gdb_status(state: tauri::State<'_, GdbProcessState>) -> GdbStatus {
    get_gdb_status_from_state(&state)
}

#[tauri::command]
pub fn send_gdb_mi_command(
    command: String,
    state: tauri::State<'_, GdbProcessState>,
) -> Result<GdbCommandResult, String> {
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

    let mut si = state.stdin.lock().map_err(|e| e.to_string())?;
    if let Some(ref mut stdin) = *si {
        let mut cmd = command;
        if !cmd.ends_with('\n') {
            cmd.push('\n');
        }
        stdin
            .write_all(cmd.as_bytes())
            .map_err(|e| format!("Failed to write to GDB stdin: {}", e))?;
        stdin.flush().map_err(|e| format!("Failed to flush: {}", e))?;

        Ok(GdbCommandResult {
            sent: true,
            command: cmd.trim().to_string(),
            message: "Command sent".to_string(),
        })
    } else {
        Err("GDB stdin not available".to_string())
    }
}

#[tauri::command]
pub fn connect_gdb_to_openocd(
    app: AppHandle,
    state: tauri::State<'_, GdbProcessState>,
) -> Result<ConnectGdbResult, String> {
    let _lock = state.command_lock.lock().map_err(|e| e.to_string())?;
    let cmd_body = "-target-select extended-remote localhost:3333";
    let timeout_ms: u64 = 8000;

    let result = send_gdb_mi_command_wait(cmd_body, timeout_ms, &state, Some(&app), true);

    match result {
        Ok((_token, raw)) => {
            let connected = raw.contains("^connected") || raw.contains("^done");
            {
                let mut ct = state
                    .connected_to_target
                    .lock()
                    .map_err(|e| e.to_string())?;
                *ct = connected;
            }

            if connected {
                let _ = send_gdb_mi_command_no_wait(
                    "-interpreter-exec console \"monitor resume\"",
                    &state,
                    Some(&app),
                    true,
                );
                if let Ok(mut ts) = state.target_state.lock() {
                    *ts = "running".to_string();
                }
            }

            let message = if connected {
                "Connected to OpenOCD; target resumed by monitor resume".to_string()
            } else if raw.contains("^error") {
                let msg = extract_mi_string_field(&raw, "msg").unwrap_or_else(|| raw.clone());
                format!("Connection failed: {}", msg)
            } else {
                format!("Unexpected response: {}", raw)
            };

            let ep = state.elf_path.lock().unwrap_or_else(|e| e.into_inner());
            let pid = {
                let guard = state.child.lock().unwrap_or_else(|e| e.into_inner());
                guard.as_ref().map(|c| c.id())
            };
            let ts = state.target_state.lock().unwrap_or_else(|e| e.into_inner()).clone();
            let ls = state.last_stop_reason.lock().unwrap_or_else(|e| e.into_inner()).clone();
            let status = GdbStatus {
                running: true,
                pid,
                elf_path: ep.clone(),
                connected_to_target: connected,
                target_state: ts,
                last_stop_reason: ls,
                last_exit_code: None,
                message: message.clone(),
            };

            Ok(ConnectGdbResult {
                sent: true,
                command: cmd_body.to_string(),
                success: connected,
                status,
                message,
                raw_response: Some(raw),
            })
        }
        Err(e) => {
            let ep = state.elf_path.lock().unwrap_or_else(|e| e.into_inner());
            let ct = state
                .connected_to_target
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let pid = {
                let guard = state.child.lock().unwrap_or_else(|e| e.into_inner());
                guard.as_ref().map(|c| c.id())
            };
            let ts = state.target_state.lock().unwrap_or_else(|e| e.into_inner()).clone();
            let ls = state.last_stop_reason.lock().unwrap_or_else(|e| e.into_inner()).clone();
            let status = GdbStatus {
                running: true,
                pid,
                elf_path: ep.clone(),
                connected_to_target: *ct,
                target_state: ts,
                last_stop_reason: ls,
                last_exit_code: None,
                message: e.clone(),
            };

            Ok(ConnectGdbResult {
                sent: true,
                command: cmd_body.to_string(),
                success: false,
                status,
                message: e,
                raw_response: None,
            })
        }
    }
}

#[tauri::command]
pub fn evaluate_expression(
    request: EvaluateExpressionRequest,
    app: AppHandle,
    state: tauri::State<'_, GdbProcessState>,
) -> Result<EvaluateExpressionResult, String> {
    let _lock = state.command_lock.lock().map_err(|e| e.to_string())?;
    let timeout = request.timeout_ms.unwrap_or(2000);
    Ok(evaluate_expression_inner(&request.expression, timeout, &state, Some(&app), true))
}

#[tauri::command]
pub fn batch_evaluate_expressions(
    request: WatchExpressionRequest,
    app: AppHandle,
    state: tauri::State<'_, GdbProcessState>,
) -> Result<BatchEvaluateResult, String> {
    let _lock = state.command_lock.lock().map_err(|e| e.to_string())?;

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

    if request.expressions.is_empty() {
        return Err("Expression list is empty".to_string());
    }
    if request.expressions.len() > 32 {
        return Err("Too many expressions (max 32)".to_string());
    }

    let timeout = request.timeout_ms.unwrap_or(500);
    Ok(batch_evaluate_expressions_inner(&request.expressions, timeout, &state, Some(&app)))
}

#[tauri::command]
pub fn continue_target(
    app: AppHandle,
    state: tauri::State<'_, GdbProcessState>,
) -> Result<GdbCommandResult, String> {
    let _lock = state.command_lock.lock().map_err(|e| e.to_string())?;
    continue_target_inner(&app, &state, true)?;
    Ok(GdbCommandResult {
        sent: true,
        command: "-exec-continue".to_string(),
        message: "Target continued and running".to_string(),
    })
}

#[tauri::command]
pub fn interrupt_target(
    app: AppHandle,
    state: tauri::State<'_, GdbProcessState>,
) -> Result<GdbCommandResult, String> {
    let _lock = state.command_lock.lock().map_err(|e| e.to_string())?;
    interrupt_target_inner(&app, &state, true)?;
    Ok(GdbCommandResult {
        sent: true,
        command: "-exec-interrupt".to_string(),
        message: "Target interrupted and stopped".to_string(),
    })
}

#[tauri::command]
pub fn reset_halt_target(
    app: AppHandle,
    state: tauri::State<'_, GdbProcessState>,
) -> Result<GdbCommandResult, String> {
    let _lock = state.command_lock.lock().map_err(|e| e.to_string())?;
    let escaped = escape_mi_string("monitor reset halt");
    let cmd_body = format!("-interpreter-exec console \"{}\"", escaped);
    let result = send_gdb_mi_command_wait(&cmd_body, 3000, &state, Some(&app), true);
    if let Ok(mut ts) = state.target_state.lock() {
        *ts = "stopped".to_string();
    }
    match result {
        Ok((_token, raw)) => Ok(GdbCommandResult {
            sent: true,
            command: "monitor reset halt".to_string(),
            message: format!("Reset halt sent. {}", raw.lines().next().unwrap_or("")),
        }),
        Err(e) => Ok(GdbCommandResult {
            sent: true,
            command: "monitor reset halt".to_string(),
            message: format!("Reset halt sent (timeout/ack): {}", e),
        }),
    }
}

#[tauri::command]
pub fn reset_run_target(
    app: AppHandle,
    state: tauri::State<'_, GdbProcessState>,
) -> Result<GdbCommandResult, String> {
    let _lock = state.command_lock.lock().map_err(|e| e.to_string())?;
    let escaped = escape_mi_string("monitor reset run");
    let cmd_body = format!("-interpreter-exec console \"{}\"", escaped);
    let result = send_gdb_mi_command_wait(&cmd_body, 3000, &state, Some(&app), true);
    if let Ok(mut ts) = state.target_state.lock() {
        *ts = "running".to_string();
    }
    match result {
        Ok((_token, raw)) => Ok(GdbCommandResult {
            sent: true,
            command: "monitor reset run".to_string(),
            message: format!("Reset run sent. {}", raw.lines().next().unwrap_or("")),
        }),
        Err(e) => Ok(GdbCommandResult {
            sent: true,
            command: "monitor reset run".to_string(),
            message: format!("Reset run sent (timeout/ack): {}", e),
        }),
    }
}

fn compare_set_value_loosely(requested: &str, readback: &str) -> bool {
    let req = requested.trim();
    let rb = readback.trim();
    if req == rb { return true; }
    // Try numeric comparison
    if let (Ok(a), Ok(b)) = (req.parse::<f64>(), rb.parse::<f64>()) {
        let diff = (a - b).abs();
        if diff <= 1e-6 { return true; }
        let max_val = a.abs().max(b.abs());
        if max_val > 1e-12 && diff / max_val <= 1e-6 { return true; }
    }
    // Try hex comparison
    let parse_hex = |s: &str| -> Option<u64> {
        let s = s.trim();
        if s.starts_with("0x") || s.starts_with("0X") {
            u64::from_str_radix(&s[2..], 16).ok()
        } else {
            s.parse::<u64>().ok()
        }
    };
    if let (Some(a), Some(b)) = (parse_hex(req), parse_hex(rb)) {
        if a == b { return true; }
    }
    false
}

/// Send a console command via `-interpreter-exec console` and wait for the result.
/// Returns Ok(raw_response) on success, Err(error_message) on failure.
/// Unlike interrupt_target_inner, this does NOT use raw Ctrl-C or async *stopped events,
/// avoiding the risk of command bytes being concatenated with subsequent MI commands.
fn gdb_console_wait(
    command: &str,
    timeout_ms: u64,
    state: &GdbProcessState,
    app: Option<&AppHandle>,
    emit_debug_log: bool,
) -> Result<String, String> {
    let escaped = escape_mi_string(command);
    let cmd_body = format!("-interpreter-exec console \"{}\"", escaped);
    match send_gdb_mi_command_wait(&cmd_body, timeout_ms, state, app, emit_debug_log) {
        Ok((_token, raw)) => {
            if raw.contains("^error") {
                let msg = extract_mi_string_field(&raw, "msg").unwrap_or_else(|| raw.clone());
                Err(msg)
            } else {
                Ok(raw)
            }
        }
        Err(e) => Err(e),
    }
}

/// Halt the target for a variable write operation.
/// Uses `monitor halt` via interpreter-exec (NOT raw Ctrl-C) to avoid stdin corruption.
/// Falls back to `-exec-interrupt` MI command if monitor halt fails.
fn halt_target_for_variable_write(
    app: &AppHandle,
    state: &GdbProcessState,
    timeout_ms: u64,
) -> Result<String, String> {
    // Primary: OpenOCD monitor halt (works via extended-remote)
    match gdb_console_wait("monitor halt", timeout_ms, state, Some(app), true) {
        Ok(raw) => {
            if let Ok(mut ts) = state.target_state.lock() {
                *ts = "stopped".to_string();
            }
            Ok(raw)
        }
        Err(e1) => {
            // Fallback: MI -exec-interrupt (token-based, no raw Ctrl-C)
            let r = send_gdb_mi_command_wait("-exec-interrupt", timeout_ms, state, Some(app), true);
            match r {
                Ok((_token, raw)) => {
                    if raw.contains("^error") {
                        let msg = extract_mi_string_field(&raw, "msg").unwrap_or_else(|| raw.clone());
                        Err(format!("monitor halt failed: {}; -exec-interrupt failed: {}", e1, msg))
                    } else {
                        if let Ok(mut ts) = state.target_state.lock() {
                            *ts = "stopped".to_string();
                        }
                        Ok(raw)
                    }
                }
                Err(e2) => Err(format!("monitor halt failed: {}; -exec-interrupt failed: {}", e1, e2)),
            }
        }
    }
}

/// Resume the target after a variable write operation.
/// Uses `monitor resume` via interpreter-exec (consistent with connect_gdb_to_openocd).
fn resume_target_after_variable_write(
    app: &AppHandle,
    state: &GdbProcessState,
) -> bool {
    let _ = gdb_console_wait("monitor resume", 1000, state, Some(app), true);
    if let Ok(mut ts) = state.target_state.lock() {
        *ts = "running".to_string();
    }
    true
}

#[tauri::command]
pub fn set_gdb_variable(
    request: SetGdbVariableRequest,
    app: AppHandle,
    state: tauri::State<'_, GdbProcessState>,
) -> Result<SetGdbVariableResult, String> {
    let _lock = state.command_lock.lock().map_err(|e| e.to_string())?;

    // Check GDB is alive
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

    let expr = request.expression.trim().to_string();
    let val = request.value.trim().to_string();
    if expr.is_empty() { return Err("Expression is empty".to_string()); }
    if val.is_empty() { return Err("Value is empty".to_string()); }

    let timeout = request.timeout_ms.unwrap_or(2000);
    let verify = request.verify.unwrap_or(true);
    let halt_if_running = request.halt_if_running.unwrap_or(true);
    let start = timestamp_ms();

    let target_state_before = state.target_state.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let was_running = target_state_before == "running";

    // Halt if needed — use halt_target_for_variable_write which uses monitor halt
    // (NOT interrupt_target_inner which sends raw Ctrl-C that corrupts stdin).
    if was_running && halt_if_running {
        if let Err(e) = halt_target_for_variable_write(&app, &state, timeout.max(3000)) {
            return Ok(SetGdbVariableResult {
                expression: expr,
                requested_value: val,
                success: false,
                write_raw_response: String::new(),
                readback_value: None,
                readback_raw_response: String::new(),
                verified: false,
                target_state_before,
                target_state_after: state.target_state.lock().unwrap_or_else(|e| e.into_inner()).clone(),
                resumed: false,
                error: Some(format!("Halt failed before write: {}", e)),
                elapsed_ms: timestamp_ms() - start,
            });
        }
    }

    // Write
    let (write_ok, write_raw, write_err) = set_gdb_variable_inner(&expr, &val, timeout, &state, Some(&app), true);

    if !write_ok {
        // Try to resume if we halted
        let mut resumed = false;
        if was_running && halt_if_running {
            resumed = resume_target_after_variable_write(&app, &state);
        }
        return Ok(SetGdbVariableResult {
            expression: expr,
            requested_value: val,
            success: false,
            write_raw_response: write_raw,
            readback_value: None,
            readback_raw_response: String::new(),
            verified: false,
            target_state_before,
            target_state_after: state.target_state.lock().unwrap_or_else(|e| e.into_inner()).clone(),
            resumed,
            error: write_err,
            elapsed_ms: timestamp_ms() - start,
        });
    }

    // Verify by reading back
    let (readback_value, readback_raw, verified) = if verify {
        let eval = evaluate_expression_inner(&expr, timeout, &state, Some(&app), false);
        if eval.success {
            let rb = eval.value.clone().unwrap_or_default();
            let v = compare_set_value_loosely(&val, &rb);
            (eval.value, eval.raw_response, v)
        } else {
            (None, eval.raw_response, false)
        }
    } else {
        (None, String::new(), true) // no verify = assume ok
    };

    // Resume if we halted
    let mut resumed = false;
    if was_running && halt_if_running {
        resumed = resume_target_after_variable_write(&app, &state);
    }

    let error = if !verified && write_ok {
        let rb_str = readback_value.as_deref().unwrap_or("?");
        Some(format!("Written but readback differs: requested={}, readback={}", val, rb_str))
    } else {
        write_err
    };

    Ok(SetGdbVariableResult {
        expression: expr,
        requested_value: val,
        success: write_ok,
        write_raw_response: write_raw,
        readback_value,
        readback_raw_response: readback_raw,
        verified,
        target_state_before,
        target_state_after: state.target_state.lock().unwrap_or_else(|e| e.into_inner()).clone(),
        resumed,
        error,
        elapsed_ms: timestamp_ms() - start,
    })
}
