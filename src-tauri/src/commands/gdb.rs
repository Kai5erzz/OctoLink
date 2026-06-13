use std::io::Write;
use tauri::AppHandle;

use crate::gdb::eval::{batch_evaluate_expressions_inner, evaluate_expression_inner};
use crate::gdb::mi::{send_gdb_mi_command_no_wait, send_gdb_mi_command_wait};
use crate::gdb::process::{get_gdb_status_from_state, start_gdb_process, stop_gdb_process};
use crate::gdb::target::{continue_target_inner, interrupt_target_inner};
use crate::state::GdbProcessState;
use crate::types::{
    BatchEvaluateResult, ConnectGdbResult, EvaluateExpressionRequest, EvaluateExpressionResult,
    GdbCommandResult, GdbConfig, GdbStatus, WatchExpressionRequest, WriteGdbVariableRequest,
    WriteGdbVariableResult,
};
use crate::utils::mi::{escape_mi_string, extract_mi_string_field};
use crate::utils::process::check_child_alive;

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
        stdin
            .flush()
            .map_err(|e| format!("Failed to flush: {}", e))?;

        Ok(GdbCommandResult {
            sent: true,
            command: cmd.trim().to_string(),
            message: "Command sent".to_string(),
        })
    } else {
        Err("GDB stdin not available".to_string())
    }
}

fn is_inspector_query_allowed(command: &str) -> Result<(), String> {
    let trimmed = command.trim().to_ascii_lowercase();
    if trimmed.is_empty() {
        return Err("Command is empty".to_string());
    }
    let blocked = [
        "-gdb-exit",
        "-exec-run",
        "-exec-start",
        "-exec-arguments",
        "-gdb-set",
    ];
    for prefix in blocked {
        if trimmed.starts_with(prefix) {
            return Err(format!(
                "Command '{}' is blocked in the Inspector console",
                prefix
            ));
        }
    }
    Ok(())
}

#[tauri::command]
pub fn query_gdb_mi_command(
    command: String,
    timeout_ms: Option<u64>,
    app: AppHandle,
    state: tauri::State<'_, GdbProcessState>,
) -> Result<String, String> {
    is_inspector_query_allowed(&command)?;
    let _lock = state.command_lock.lock().map_err(|e| e.to_string())?;
    let timeout = timeout_ms.unwrap_or(2500).clamp(100, 15000);
    let (_token, raw) =
        send_gdb_mi_command_wait(command.trim(), timeout, &state, Some(&app), true)?;
    Ok(raw)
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

            let mut post_connect_note: Option<String> = None;
            if connected {
                let reset_cmd = "-interpreter-exec console \"monitor reset run\"";
                let reset = crate::gdb::mi::send_gdb_mi_command_no_wait(
                    reset_cmd,
                    &state,
                    Some(&app),
                    true,
                );
                if let Ok(mut ts) = state.target_state.lock() {
                    *ts = "running".to_string();
                }
                if let Ok(mut ls) = state.last_stop_reason.lock() {
                    *ls = None;
                }
                match reset {
                    Ok(()) => {
                        if let Ok(mut seq) = state.target_running_seq.lock() {
                            *seq += 1;
                        }
                        post_connect_note =
                            Some("reset-run command sent asynchronously".to_string());
                    }
                    Err(e) => {
                        post_connect_note =
                            Some(format!("connected, but reset-run could not be sent: {}", e));
                    }
                }
            }

            let message = if connected {
                format!(
                    "Connected to OpenOCD; {}",
                    post_connect_note.unwrap_or_else(|| "target reset and running".to_string())
                )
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
            let ts = state
                .target_state
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone();
            let ls = state
                .last_stop_reason
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone();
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
            let ts = state
                .target_state
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone();
            let ls = state
                .last_stop_reason
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone();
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
    Ok(evaluate_expression_inner(
        &request.expression,
        timeout,
        &state,
        Some(&app),
        true,
    ))
}

#[tauri::command]
pub fn write_gdb_variable(
    request: WriteGdbVariableRequest,
    app: AppHandle,
    state: tauri::State<'_, GdbProcessState>,
) -> Result<WriteGdbVariableResult, String> {
    let expression = request.expression.trim().to_string();
    let value = request.value.trim().to_string();
    if expression.is_empty() {
        return Err("Expression is empty".to_string());
    }
    if value.is_empty() {
        return Err("Value is empty".to_string());
    }
    if expression.contains('\n')
        || expression.contains('\r')
        || value.contains('\n')
        || value.contains('\r')
    {
        return Err("Expression and value must be single-line".to_string());
    }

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

    let timeout = request.timeout_ms.unwrap_or(2500);
    let console_cmd = format!("set var {} = {}", expression, value);
    let escaped = escape_mi_string(&console_cmd);
    let command_body = format!("-interpreter-exec console \"{}\"", escaped);
    let target_state = state
        .target_state
        .lock()
        .map(|g| g.clone())
        .unwrap_or_else(|_| "unknown".to_string());

    if target_state == "running" {
        match send_gdb_mi_command_no_wait(&command_body, &state, Some(&app), true) {
            Ok(()) => {
                return Ok(WriteGdbVariableResult {
                    expression,
                    requested_value: value,
                    success: true,
                    verified: false,
                    read_back_value: None,
                    write_raw_response: "set var sent asynchronously while target is running"
                        .to_string(),
                    read_raw_response: String::new(),
                    error: None,
                });
            }
            Err(e) => {
                return Ok(WriteGdbVariableResult {
                    expression,
                    requested_value: value,
                    success: false,
                    verified: false,
                    read_back_value: None,
                    write_raw_response: String::new(),
                    read_raw_response: String::new(),
                    error: Some(e),
                });
            }
        }
    }

    let write_result = send_gdb_mi_command_wait(&command_body, timeout, &state, Some(&app), true);
    match write_result {
        Ok((_token, write_raw)) => {
            if write_raw.contains("^error") {
                let msg = extract_mi_string_field(&write_raw, "msg")
                    .unwrap_or_else(|| "GDB rejected variable write".to_string());
                return Ok(WriteGdbVariableResult {
                    expression,
                    requested_value: value,
                    success: false,
                    verified: false,
                    read_back_value: None,
                    write_raw_response: write_raw,
                    read_raw_response: String::new(),
                    error: Some(msg),
                });
            }

            let mut read_back =
                evaluate_expression_inner(&expression, timeout, &state, Some(&app), false);
            let verified = read_back.success && read_back.value.is_some();
            if let Err(e) = continue_target_inner(&app, &state, true) {
                let resume_note = format!("\n[octolink] resume after write failed: {}", e);
                read_back.raw_response.push_str(&resume_note);
            }
            Ok(WriteGdbVariableResult {
                expression,
                requested_value: value,
                success: verified,
                verified,
                read_back_value: read_back.value,
                write_raw_response: write_raw,
                read_raw_response: read_back.raw_response,
                error: read_back.error,
            })
        }
        Err(e) => Ok(WriteGdbVariableResult {
            expression,
            requested_value: value,
            success: false,
            verified: false,
            read_back_value: None,
            write_raw_response: String::new(),
            read_raw_response: String::new(),
            error: Some(e),
        }),
    }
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
    Ok(batch_evaluate_expressions_inner(
        &request.expressions,
        timeout,
        &state,
        Some(&app),
    ))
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
    send_gdb_mi_command_no_wait(&cmd_body, &state, Some(&app), true)?;
    if let Ok(mut ts) = state.target_state.lock() {
        *ts = "stopped".to_string();
    }
    Ok(GdbCommandResult {
        sent: true,
        command: "monitor reset halt".to_string(),
        message: "Reset halt sent asynchronously; waiting for GDB/OpenOCD stopped event."
            .to_string(),
    })
}

#[tauri::command]
pub fn reset_run_target(
    app: AppHandle,
    state: tauri::State<'_, GdbProcessState>,
) -> Result<GdbCommandResult, String> {
    let _lock = state.command_lock.lock().map_err(|e| e.to_string())?;
    let escaped = escape_mi_string("monitor reset run");
    let cmd_body = format!("-interpreter-exec console \"{}\"", escaped);
    send_gdb_mi_command_no_wait(&cmd_body, &state, Some(&app), true)?;
    if let Ok(mut ts) = state.target_state.lock() {
        *ts = "running".to_string();
    }
    Ok(GdbCommandResult {
        sent: true,
        command: "monitor reset run".to_string(),
        message: "Reset run sent asynchronously; waiting for target state updates.".to_string(),
    })
}
