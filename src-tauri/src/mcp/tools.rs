use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use crate::commands::backend::get_backend_status;
use crate::commands::offline_symbols::get_offline_symbol_status_inner;
use crate::commands::openocd::get_openocd_status_inner;
use crate::commands::serial::list_serial_ports;
use crate::gdb::eval::evaluate_expression_inner;
use crate::gdb::mi::send_gdb_mi_command_wait;
use crate::gdb::process::get_gdb_status_from_state;
use crate::gdb::target::{continue_target_inner, interrupt_target_inner};
use crate::serial::port::make_serial_status;
use crate::state::{GdbProcessState, OfflineSymbolIndexerState, OpenOcdProcessState, SerialPortState};
use crate::types::{EvaluateExpressionResult, GdbCommandResult, ReadMemoryBytesResult, WriteGdbVariableResult};
use crate::utils::mi::{escape_mi_string, extract_mi_string_field};
use crate::utils::process::check_child_alive;

use super::protocol::{Tool, ToolResult};

// ── GDB/MI command safety ──────────────────────────────────────────────────

/// Commands that must never be sent through gdb_send_mi_command.
const BLOCKED_MI_COMMANDS: &[&str] = &[
    "-gdb-exit",
    "-exec-run",
    "-exec-start",
    "-exec-arguments",
    "-gdb-set",
];

fn is_mi_command_safe(command: &str) -> Result<(), String> {
    let trimmed = command.trim();
    if trimmed.is_empty() {
        return Err("Command is empty".to_string());
    }
    let lower = trimmed.to_lowercase();
    for blocked in BLOCKED_MI_COMMANDS {
        if lower.starts_with(&blocked.to_lowercase()) {
            return Err(format!(
                "Command '{}' is blocked for safety. Use dedicated tools for target control.",
                blocked
            ));
        }
    }
    Ok(())
}

// ── Helpers ────────────────────────────────────────────────────────────────

fn extract_string_arg<'a>(args: &'a Value, key: &str) -> Result<String, ToolResult> {
    args.get(key)
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .ok_or_else(|| ToolResult::error(format!("Missing or invalid '{}'", key)))
}

fn extract_opt_u64(args: &Value, key: &str) -> Option<u64> {
    args.get(key).and_then(|v| v.as_u64())
}

fn extract_opt_u32(args: &Value, key: &str) -> Option<u32> {
    args.get(key).and_then(|v| v.as_u64().map(|n| n as u32))
}

fn require_confirm(args: &Value, tool_name: &str) -> Result<(), ToolResult> {
    let confirmed = args.get("confirm").and_then(|v| v.as_bool()).unwrap_or(false);
    if !confirmed {
        Err(ToolResult::error(format!(
            "This operation requires \"confirm\": true in arguments. Set confirm to true to execute {}.",
            tool_name
        )))
    } else {
        Ok(())
    }
}

// ── Tool definitions ───────────────────────────────────────────────────────

/// Returns the list of MCP tools exposed by this server.
pub fn tool_definitions() -> Vec<Tool> {
    vec![
        // ── Existing read-only status tools ─────────────────────────────
        Tool {
            name: "get_backend_status".to_string(),
            description: "Returns OctoLink backend status including app name, version, and readiness."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {},
                "required": []
            }),
        },
        Tool {
            name: "get_openocd_status".to_string(),
            description: "Returns the current OpenOCD process status: running, PID, port readiness, target detection, and last error."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {},
                "required": []
            }),
        },
        Tool {
            name: "get_gdb_status".to_string(),
            description: "Returns the current GDB process status: running, PID, ELF path, target connection state, and last stop reason."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {},
                "required": []
            }),
        },
        Tool {
            name: "get_serial_status".to_string(),
            description: "Returns the current serial port status: open/closed, port name, baud rate, RX/TX byte counters."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {},
                "required": []
            }),
        },
        Tool {
            name: "list_serial_ports".to_string(),
            description: "Lists all available serial ports on the system with name, type, manufacturer, VID/PID."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {},
                "required": []
            }),
        },
        Tool {
            name: "get_offline_symbol_status".to_string(),
            description: "Returns the offline symbol indexer status: running, ready, ELF path, source/variable counts."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {},
                "required": []
            }),
        },
        // ── New debug tools ─────────────────────────────────────────────
        Tool {
            name: "gdb_evaluate_expression".to_string(),
            description: "Evaluate a GDB expression on the halted target and return its value. Requires GDB to be running and connected."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "expression": {
                        "type": "string",
                        "description": "GDB expression to evaluate, e.g. variable name, register, pointer deref, struct.field"
                    },
                    "timeoutMs": {
                        "type": "integer",
                        "description": "Timeout in milliseconds (default 2000)"
                    }
                },
                "required": ["expression"]
            }),
        },
        Tool {
            name: "gdb_send_mi_command".to_string(),
            description: "Send a raw GDB/MI command and wait for the response. For advanced debugging. Dangerous commands (-gdb-exit, -exec-run, etc.) are blocked."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "command": {
                        "type": "string",
                        "description": "GDB/MI command to send, e.g. '-data-evaluate-expression \"uwTick\"', '-interpreter-exec console \"info registers\"'"
                    },
                    "timeoutMs": {
                        "type": "integer",
                        "description": "Timeout in milliseconds (default 3000)"
                    }
                },
                "required": ["command"]
            }),
        },
        Tool {
            name: "read_memory_u32".to_string(),
            description: "Read a single 32-bit word from target memory via GDB expression cast. Target must be halted."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "address": {
                        "type": "string",
                        "description": "Memory address in hex (0x...) or decimal"
                    }
                },
                "required": ["address"]
            }),
        },
        Tool {
            name: "read_memory_bytes".to_string(),
            description: "Read a block of raw bytes from target memory via GDB -data-read-memory-bytes. Returns hex, raw bytes, and u32 LE interpretation. Target must be halted."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "address": {
                        "type": "string",
                        "description": "Start address in hex (0x...) or decimal"
                    },
                    "length": {
                        "type": "integer",
                        "description": "Number of bytes to read (1..1024)"
                    }
                },
                "required": ["address", "length"]
            }),
        },
        Tool {
            name: "target_continue".to_string(),
            description: "Resume execution of the target. The target will be running after this call. Requires confirm:true."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "confirm": {
                        "type": "boolean",
                        "description": "Must be true to execute. Acknowledges the target will start running."
                    }
                },
                "required": ["confirm"]
            }),
        },
        Tool {
            name: "target_interrupt".to_string(),
            description: "Halt/interrupt the running target. Uses multi-level halt strategy (-exec-interrupt, Ctrl-C, monitor halt)."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {},
                "required": []
            }),
        },
        Tool {
            name: "target_reset_halt".to_string(),
            description: "Reset the target and halt immediately (monitor reset halt). Target will be stopped after this call. Requires confirm:true."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "confirm": {
                        "type": "boolean",
                        "description": "Must be true to execute. Acknowledges the target will be reset."
                    }
                },
                "required": ["confirm"]
            }),
        },
        Tool {
            name: "target_reset_run".to_string(),
            description: "Reset the target and let it run freely (monitor reset run). Target will be running after this call. Requires confirm:true."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "confirm": {
                        "type": "boolean",
                        "description": "Must be true to execute. Acknowledges the target will be reset and running."
                    }
                },
                "required": ["confirm"]
            }),
        },
        Tool {
            name: "write_gdb_variable".to_string(),
            description: "Write a value to a GDB variable/expression on the halted target, then read it back to verify. Requires confirm:true. Target must be halted."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "expression": {
                        "type": "string",
                        "description": "GDB expression to write to, e.g. 'myVar', '(*ptr).field', 'array[3]'"
                    },
                    "value": {
                        "type": "string",
                        "description": "Value to assign (as a C/GDB expression), e.g. '42', '0xFF', '\"hello\"'"
                    },
                    "valueType": {
                        "type": "string",
                        "description": "Optional type hint for documentation (not used by GDB, included in response)"
                    },
                    "confirm": {
                        "type": "boolean",
                        "description": "Must be true to execute. Acknowledges the target memory will be modified."
                    }
                },
                "required": ["expression", "value", "confirm"]
            }),
        },
    ]
}

/// Dispatch a tool call by name with optional arguments. Returns the tool result.
pub fn call_tool(name: &str, app: &AppHandle, args: Option<&Value>) -> ToolResult {
    let no_args = json!({});
    let args = args.unwrap_or(&no_args);

    match name {
        // ── Existing read-only tools ────────────────────────────────────
        "get_backend_status" => {
            let status = get_backend_status();
            match serde_json::to_string_pretty(&status) {
                Ok(json) => ToolResult::text(json),
                Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
            }
        }
        "get_openocd_status" => {
            let state = app.state::<OpenOcdProcessState>();
            let status = get_openocd_status_inner(&state);
            match serde_json::to_string_pretty(&status) {
                Ok(json) => ToolResult::text(json),
                Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
            }
        }
        "get_gdb_status" => {
            let state = app.state::<GdbProcessState>();
            let status = get_gdb_status_from_state(&state);
            match serde_json::to_string_pretty(&status) {
                Ok(json) => ToolResult::text(json),
                Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
            }
        }
        "get_serial_status" => {
            let state = app.state::<SerialPortState>();
            let status = make_serial_status(&state);
            match serde_json::to_string_pretty(&status) {
                Ok(json) => ToolResult::text(json),
                Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
            }
        }
        "list_serial_ports" => {
            match list_serial_ports() {
                Ok(ports) => match serde_json::to_string_pretty(&ports) {
                    Ok(json) => ToolResult::text(json),
                    Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                },
                Err(e) => ToolResult::error(e),
            }
        }
        "get_offline_symbol_status" => {
            let state = app.state::<OfflineSymbolIndexerState>();
            let status = get_offline_symbol_status_inner(&state);
            match serde_json::to_string_pretty(&status) {
                Ok(json) => ToolResult::text(json),
                Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
            }
        }

        // ── gdb_evaluate_expression ─────────────────────────────────────
        "gdb_evaluate_expression" => {
            let expression = match extract_string_arg(args, "expression") {
                Ok(v) => v,
                Err(e) => return e,
            };
            if expression.trim().is_empty() {
                return ToolResult::error("Expression is empty".to_string());
            }
            let timeout = extract_opt_u64(args, "timeoutMs").unwrap_or(2000);
            let state = app.state::<GdbProcessState>();
            let _lock = match state.command_lock.lock() {
                Ok(g) => g,
                Err(e) => return ToolResult::error(e.to_string()),
            };
            let result: EvaluateExpressionResult =
                evaluate_expression_inner(&expression, timeout, &state, Some(app), false);
            match serde_json::to_string_pretty(&result) {
                Ok(json) => ToolResult::text(json),
                Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
            }
        }

        // ── gdb_send_mi_command ─────────────────────────────────────────
        "gdb_send_mi_command" => {
            let command = match extract_string_arg(args, "command") {
                Ok(v) => v,
                Err(e) => return e,
            };
            if let Err(e) = is_mi_command_safe(&command) {
                return ToolResult::error(e);
            }
            let timeout = extract_opt_u64(args, "timeoutMs").unwrap_or(3000);
            let state = app.state::<GdbProcessState>();
            let _lock = match state.command_lock.lock() {
                Ok(g) => g,
                Err(e) => return ToolResult::error(e.to_string()),
            };
            // Verify GDB is alive
            {
                let mut guard = match state.child.lock() {
                    Ok(g) => g,
                    Err(e) => return ToolResult::error(e.to_string()),
                };
                if let Some(child) = guard.as_mut() {
                    if !check_child_alive(child) {
                        return ToolResult::error("GDB is not running".to_string());
                    }
                } else {
                    return ToolResult::error("GDB is not running".to_string());
                }
            }
            match send_gdb_mi_command_wait(&command, timeout, &state, Some(app), false) {
                Ok((_token, raw)) => {
                    let result = json!({
                        "command": command,
                        "success": true,
                        "rawResponse": raw
                    });
                    match serde_json::to_string_pretty(&result) {
                        Ok(json) => ToolResult::text(json),
                        Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                    }
                }
                Err(e) => ToolResult::error(format!("GDB/MI command failed: {}", e)),
            }
        }

        // ── read_memory_u32 ─────────────────────────────────────────────
        "read_memory_u32" => {
            let address = match extract_string_arg(args, "address") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let state = app.state::<GdbProcessState>();
            let _lock = match state.command_lock.lock() {
                Ok(g) => g,
                Err(e) => return ToolResult::error(e.to_string()),
            };
            let valid_addr = match validate_address(&address) {
                Ok(v) => v,
                Err(e) => return ToolResult::error(e),
            };
            let expr = format!("*((unsigned int*){})", valid_addr);
            let result: EvaluateExpressionResult =
                evaluate_expression_inner(&expr, 3000, &state, Some(app), false);
            match serde_json::to_string_pretty(&result) {
                Ok(json) => ToolResult::text(json),
                Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
            }
        }

        // ── read_memory_bytes ───────────────────────────────────────────
        "read_memory_bytes" => {
            let address = match extract_string_arg(args, "address") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let length = match extract_opt_u32(args, "length") {
                Some(l) => l,
                None => return ToolResult::error("Missing or invalid 'length'".to_string()),
            };
            if length == 0 || length > 1024 {
                return ToolResult::error("length must be 1..1024".to_string());
            }
            let state = app.state::<GdbProcessState>();
            let _lock = match state.command_lock.lock() {
                Ok(g) => g,
                Err(e) => return ToolResult::error(e.to_string()),
            };
            let valid_addr = match validate_address(&address) {
                Ok(v) => v,
                Err(e) => return ToolResult::error(e),
            };
            let command_body = format!("-data-read-memory-bytes {} {}", valid_addr, length);
            let result = send_gdb_mi_command_wait(&command_body, 5000, &state, Some(app), false);
            let mem_result: ReadMemoryBytesResult = match result {
                Ok((_token, raw)) => {
                    if raw.contains("^done") {
                        let contents = extract_mi_string_field(&raw, "contents");
                        let bytes = contents.as_deref().map(hex_to_bytes);
                        let u32_le = bytes.as_ref().and_then(|b| {
                            if b.len() >= 4 {
                                Some(b[0] as u32
                                    | ((b[1] as u32) << 8)
                                    | ((b[2] as u32) << 16)
                                    | ((b[3] as u32) << 24))
                            } else {
                                None
                            }
                        });
                        ReadMemoryBytesResult {
                            address: valid_addr,
                            length,
                            success: true,
                            raw_response: raw,
                            contents_hex: contents,
                            bytes,
                            u32_le,
                            error: None,
                        }
                    } else if raw.contains("^error") {
                        let msg = extract_mi_string_field(&raw, "msg")
                            .unwrap_or_else(|| "Unknown error".to_string());
                        ReadMemoryBytesResult {
                            address: valid_addr,
                            length,
                            success: false,
                            raw_response: raw,
                            contents_hex: None,
                            bytes: None,
                            u32_le: None,
                            error: Some(msg),
                        }
                    } else {
                        ReadMemoryBytesResult {
                            address: valid_addr,
                            length,
                            success: false,
                            raw_response: raw,
                            contents_hex: None,
                            bytes: None,
                            u32_le: None,
                            error: Some("Unexpected response format".to_string()),
                        }
                    }
                }
                Err(e) => ReadMemoryBytesResult {
                    address: valid_addr,
                    length,
                    success: false,
                    raw_response: String::new(),
                    contents_hex: None,
                    bytes: None,
                    u32_le: None,
                    error: Some(e),
                },
            };
            match serde_json::to_string_pretty(&mem_result) {
                Ok(json) => ToolResult::text(json),
                Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
            }
        }

        // ── target_continue ─────────────────────────────────────────────
        "target_continue" => {
            if let Err(e) = require_confirm(args, "target_continue") {
                return e;
            }
            let state = app.state::<GdbProcessState>();
            let _lock = match state.command_lock.lock() {
                Ok(g) => g,
                Err(e) => return ToolResult::error(e.to_string()),
            };
            match continue_target_inner(app, &state, false) {
                Ok(()) => {
                    let result = GdbCommandResult {
                        sent: true,
                        command: "-exec-continue".to_string(),
                        message: "Target continued and running".to_string(),
                    };
                    match serde_json::to_string_pretty(&result) {
                        Ok(json) => ToolResult::text(json),
                        Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                    }
                }
                Err(e) => ToolResult::error(e),
            }
        }

        // ── target_interrupt ────────────────────────────────────────────
        "target_interrupt" => {
            let state = app.state::<GdbProcessState>();
            let _lock = match state.command_lock.lock() {
                Ok(g) => g,
                Err(e) => return ToolResult::error(e.to_string()),
            };
            match interrupt_target_inner(app, &state, false) {
                Ok(()) => {
                    let result = GdbCommandResult {
                        sent: true,
                        command: "-exec-interrupt".to_string(),
                        message: "Target interrupted and stopped".to_string(),
                    };
                    match serde_json::to_string_pretty(&result) {
                        Ok(json) => ToolResult::text(json),
                        Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                    }
                }
                Err(e) => ToolResult::error(e),
            }
        }

        // ── target_reset_halt ───────────────────────────────────────────
        "target_reset_halt" => {
            if let Err(e) = require_confirm(args, "target_reset_halt") {
                return e;
            }
            let state = app.state::<GdbProcessState>();
            let _lock = match state.command_lock.lock() {
                Ok(g) => g,
                Err(e) => return ToolResult::error(e.to_string()),
            };
            let escaped = escape_mi_string("monitor reset halt");
            let cmd_body = format!("-interpreter-exec console \"{}\"", escaped);
            let result = send_gdb_mi_command_wait(&cmd_body, 3000, &state, Some(app), false);
            if let Ok(mut ts) = state.target_state.lock() {
                *ts = "stopped".to_string();
            }
            let cmd_result = match result {
                Ok((_token, raw)) => GdbCommandResult {
                    sent: true,
                    command: "monitor reset halt".to_string(),
                    message: format!("Reset halt sent. {}", raw.lines().next().unwrap_or("")),
                },
                Err(e) => GdbCommandResult {
                    sent: true,
                    command: "monitor reset halt".to_string(),
                    message: format!("Reset halt sent (timeout/ack): {}", e),
                },
            };
            match serde_json::to_string_pretty(&cmd_result) {
                Ok(json) => ToolResult::text(json),
                Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
            }
        }

        // ── target_reset_run ────────────────────────────────────────────
        "target_reset_run" => {
            if let Err(e) = require_confirm(args, "target_reset_run") {
                return e;
            }
            let state = app.state::<GdbProcessState>();
            let _lock = match state.command_lock.lock() {
                Ok(g) => g,
                Err(e) => return ToolResult::error(e.to_string()),
            };
            let escaped = escape_mi_string("monitor reset run");
            let cmd_body = format!("-interpreter-exec console \"{}\"", escaped);
            let result = send_gdb_mi_command_wait(&cmd_body, 3000, &state, Some(app), false);
            if let Ok(mut ts) = state.target_state.lock() {
                *ts = "running".to_string();
            }
            let cmd_result = match result {
                Ok((_token, raw)) => GdbCommandResult {
                    sent: true,
                    command: "monitor reset run".to_string(),
                    message: format!("Reset run sent. {}", raw.lines().next().unwrap_or("")),
                },
                Err(e) => GdbCommandResult {
                    sent: true,
                    command: "monitor reset run".to_string(),
                    message: format!("Reset run sent (timeout/ack): {}", e),
                },
            };
            match serde_json::to_string_pretty(&cmd_result) {
                Ok(json) => ToolResult::text(json),
                Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
            }
        }

        // ── write_gdb_variable ──────────────────────────────────────────
        "write_gdb_variable" => {
            if let Err(e) = require_confirm(args, "write_gdb_variable") {
                return e;
            }
            let expression = match extract_string_arg(args, "expression") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let value = match extract_string_arg(args, "value") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let expr = expression.trim().to_string();
            let val = value.trim().to_string();
            if expr.is_empty() {
                return ToolResult::error("Expression is empty".to_string());
            }
            if val.is_empty() {
                return ToolResult::error("Value is empty".to_string());
            }
            if expr.contains('\n') || expr.contains('\r') || val.contains('\n') || val.contains('\r') {
                return ToolResult::error("Expression and value must be single-line".to_string());
            }
            let timeout = extract_opt_u64(args, "timeoutMs").unwrap_or(2500);
            let state = app.state::<GdbProcessState>();
            let _lock = match state.command_lock.lock() {
                Ok(g) => g,
                Err(e) => return ToolResult::error(e.to_string()),
            };
            // Verify GDB is alive
            {
                let mut guard = match state.child.lock() {
                    Ok(g) => g,
                    Err(e) => return ToolResult::error(e.to_string()),
                };
                if let Some(child) = guard.as_mut() {
                    if !check_child_alive(child) {
                        return ToolResult::error("GDB is not running".to_string());
                    }
                } else {
                    return ToolResult::error("GDB is not running".to_string());
                }
            }
            let console_cmd = format!("set var {} = {}", expr, val);
            let escaped = escape_mi_string(&console_cmd);
            let command_body = format!("-interpreter-exec console \"{}\"", escaped);
            let write_result =
                send_gdb_mi_command_wait(&command_body, timeout, &state, Some(app), false);
            let write_result_obj: WriteGdbVariableResult = match write_result {
                Ok((_token, write_raw)) => {
                    if write_raw.contains("^error") {
                        let msg = extract_mi_string_field(&write_raw, "msg")
                            .unwrap_or_else(|| "GDB rejected variable write".to_string());
                        WriteGdbVariableResult {
                            expression: expr.clone(),
                            requested_value: val.clone(),
                            success: false,
                            verified: false,
                            read_back_value: None,
                            write_raw_response: write_raw,
                            read_raw_response: String::new(),
                            error: Some(msg),
                        }
                    } else {
                        let read_back = evaluate_expression_inner(
                            &expr, timeout, &state, Some(app), false,
                        );
                        let verified = read_back.success && read_back.value.is_some();
                        WriteGdbVariableResult {
                            expression: expr,
                            requested_value: val,
                            success: verified,
                            verified,
                            read_back_value: read_back.value,
                            write_raw_response: write_raw,
                            read_raw_response: read_back.raw_response,
                            error: read_back.error,
                        }
                    }
                }
                Err(e) => WriteGdbVariableResult {
                    expression: expr,
                    requested_value: val,
                    success: false,
                    verified: false,
                    read_back_value: None,
                    write_raw_response: String::new(),
                    read_raw_response: String::new(),
                    error: Some(e),
                },
            };
            match serde_json::to_string_pretty(&write_result_obj) {
                Ok(json) => ToolResult::text(json),
                Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
            }
        }

        _ => ToolResult::error(format!("Unknown tool: {}", name)),
    }
}

// ── Private helpers (copied from commands/memory.rs) ───────────────────────

fn validate_address(addr: &str) -> Result<String, String> {
    let trimmed = addr.trim();
    if trimmed.is_empty() {
        return Err("Address is empty".to_string());
    }
    if trimmed.starts_with("0x") || trimmed.starts_with("0X") {
        let hex_part = &trimmed[2..];
        if hex_part.is_empty() || !hex_part.chars().all(|c| c.is_ascii_hexdigit()) {
            return Err(format!("Invalid hex address: {}", trimmed));
        }
        Ok(trimmed.to_string())
    } else if trimmed.chars().all(|c| c.is_ascii_digit()) {
        Ok(trimmed.to_string())
    } else {
        Err(format!("Invalid address format: {}", trimmed))
    }
}

fn hex_to_bytes(hex: &str) -> Vec<u8> {
    let mut bytes = Vec::new();
    let chars: Vec<char> = hex.chars().collect();
    let mut i = 0;
    while i + 1 < chars.len() {
        let hi = chars[i].to_digit(16).unwrap_or(0) as u8;
        let lo = chars[i + 1].to_digit(16).unwrap_or(0) as u8;
        bytes.push((hi << 4) | lo);
        i += 2;
    }
    bytes
}
