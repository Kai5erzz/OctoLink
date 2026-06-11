use std::io::Write;

use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use crate::commands::backend::get_backend_status;
use crate::commands::offline_symbols::get_offline_symbol_status_inner;
use crate::commands::openocd::get_openocd_status_inner;
use crate::commands::serial::{
    clear_serial_counters_inner, close_serial_inner, list_serial_ports, open_serial_inner,
};
use crate::gdb::eval::evaluate_expression_inner;
use crate::gdb::mi::send_gdb_mi_command_wait;
use crate::gdb::process::{get_gdb_status_from_state, start_gdb_process, stop_gdb_process};
use crate::gdb::target::{continue_target_inner, interrupt_target_inner, verify_target_halted};
use crate::serial::port::make_serial_status;
use crate::state::{
    DebugInspectorState, GdbProcessState, OfflineSymbolIndexerState, OpenOcdProcessState,
    SerialPortState,
};
use crate::types::{
    EvaluateExpressionResult, GdbCommandResult, GdbConfig, GdbReadSafeResult, ReadMemoryBytesResult,
    SerialOpenRequest, WatchExpressionResult, WriteGdbVariableResult,
};
use crate::utils::mi::{escape_mi_string, extract_mi_string_field};
use crate::utils::process::check_child_alive;
use crate::utils::time::timestamp_ms;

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
    let confirmed = args
        .get("confirm")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    if !confirmed {
        Err(ToolResult::error(format!(
            "This operation requires \"confirm\": true in arguments. Set confirm to true to execute {}.",
            tool_name
        )))
    } else {
        Ok(())
    }
}

fn start_target_motion(
    app: &AppHandle,
    state: &GdbProcessState,
    mi_command: &str,
    action_name: &str,
) -> Result<Value, String> {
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

    let state_before = state
        .target_state
        .lock()
        .map(|g| g.clone())
        .unwrap_or_else(|_| "unknown".to_string());
    let running_seq_before = *state.target_running_seq.lock().unwrap_or_else(|e| e.into_inner());
    let stopped_seq_before = *state.target_stopped_seq.lock().unwrap_or_else(|e| e.into_inner());

    match send_gdb_mi_command_wait(mi_command, 1500, state, Some(app), false) {
        Ok((_token, raw)) => {
            let accepted = raw.contains("^running") || raw.contains("*running") || raw.contains("^done");
            if accepted {
                if let Ok(mut ts) = state.target_state.lock() {
                    *ts = "running".to_string();
                }
            }
            let state_after = state
                .target_state
                .lock()
                .map(|g| g.clone())
                .unwrap_or_else(|_| "unknown".to_string());
            let running_seq_after =
                *state.target_running_seq.lock().unwrap_or_else(|e| e.into_inner());
            let stopped_seq_after =
                *state.target_stopped_seq.lock().unwrap_or_else(|e| e.into_inner());
            Ok(json!({
                "command": mi_command,
                "action": action_name,
                "success": accepted,
                "commandAccepted": accepted,
                "asyncStopExpected": accepted,
                "target_state_before": state_before,
                "target_state_after": state_after,
                "running_seq_before": running_seq_before,
                "running_seq_after": running_seq_after,
                "stopped_seq_before": stopped_seq_before,
                "stopped_seq_after": stopped_seq_after,
                "rawResponse": raw,
                "message": if accepted {
                    format!("{} started; wait for the next stop event, then call debug_get_session_state.", action_name)
                } else {
                    format!("GDB did not accept {}. See rawResponse.", action_name)
                }
            }))
        }
        Err(e) => {
            let state_after = state
                .target_state
                .lock()
                .map(|g| g.clone())
                .unwrap_or_else(|_| "unknown".to_string());
            let running_seq_after =
                *state.target_running_seq.lock().unwrap_or_else(|e| e.into_inner());
            let stopped_seq_after =
                *state.target_stopped_seq.lock().unwrap_or_else(|e| e.into_inner());
            Ok(json!({
                "command": mi_command,
                "action": action_name,
                "sent": true,
                "success": false,
                "commandAccepted": false,
                "asyncStopExpected": false,
                "target_state_before": state_before,
                "target_state_after": state_after,
                "running_seq_before": running_seq_before,
                "running_seq_after": running_seq_after,
                "stopped_seq_before": stopped_seq_before,
                "stopped_seq_after": stopped_seq_after,
                "error": e,
                "next_suggestion": "Call gdb_health_check. If GDB is unresponsive, use gdb_recover_session with confirm:true."
            }))
        }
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
            name: "gdb_health_check".to_string(),
            description: "Quickly checks whether the GDB/MI session still responds. Use this after a timeout before issuing more GDB commands."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "timeoutMs": {
                        "type": "integer",
                        "description": "Health probe timeout in milliseconds. Default: 700."
                    }
                },
                "required": []
            }),
        },
        Tool {
            name: "gdb_recover_session".to_string(),
            description: "Recover a stuck GDB/MI session by stopping GDB, restarting it with the last OctoLink GDB config, and optionally reconnecting to OpenOCD. Requires confirm:true."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "confirm": {
                        "type": "boolean",
                        "description": "Must be true to execute. This restarts the GDB process."
                    },
                    "reconnect": {
                        "type": "boolean",
                        "description": "Reconnect to OpenOCD after restarting GDB. Default: true."
                    },
                    "connectTimeoutMs": {
                        "type": "integer",
                        "description": "Reconnect timeout in milliseconds. Default: 6000."
                    }
                },
                "required": ["confirm"]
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
        Tool {
            name: "get_debug_context".to_string(),
            description: "Returns a single snapshot of all debug subsystems: backend, OpenOCD, GDB, serial, and offline symbols, plus a timestamp."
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
            name: "gdb_evaluate_expressions".to_string(),
            description: "Evaluate multiple GDB expressions on the halted target in a single batch. Acquires the GDB lock once and evaluates each expression sequentially. Supports up to 256 expressions; the server auto-chunks internally (32 per chunk). Returns chunk_count, count, and per-expression results. Read-only, no confirm required."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "expressions": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Array of GDB expressions to evaluate (1..256 items, each non-empty and single-line). Server auto-chunks at 32 internally."
                    },
                    "timeoutMs": {
                        "type": "integer",
                        "description": "Timeout in milliseconds per expression (default 2000)"
                    }
                },
                "required": ["expressions"]
            }),
        },
        Tool {
            name: "gdb_read_expressions_safe".to_string(),
            description: "Safely batch-read GDB expressions with automatic halt/resume. If the target is running and haltIfRunning=true, it will be halted first; if halted by this call and resumeAfterRead=true, it will be resumed after reading. If halt fails and allowReadWhileRunning=false (default), returns immediately with readAttempted=false instead of attempting reads that will likely timeout. Read-only on variables, no confirm required. Returns GdbReadSafeResult JSON."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "expressions": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Array of GDB expressions to evaluate (1..256 items, each non-empty and single-line). Server auto-chunks at 32 internally."
                    },
                    "timeoutMs": {
                        "type": "integer",
                        "description": "Timeout in milliseconds per expression (default 2000)"
                    },
                    "haltIfRunning": {
                        "type": "boolean",
                        "description": "If true and target is running, halt it before reading (default true)"
                    },
                    "resumeAfterRead": {
                        "type": "boolean",
                        "description": "If true and this call halted the target, resume it after reading (default false)"
                    },
                    "allowReadWhileRunning": {
                        "type": "boolean",
                        "description": "If false (default), when halt fails the tool returns immediately with readAttempted=false. If true, attempts expression reads even if halt failed (may timeout per-expression)."
                    }
                },
                "required": ["expressions"]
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
        // ── Breakpoint / stepping tools ─────────────────────────────────
        Tool {
            name: "gdb_list_breakpoints".to_string(),
            description: "List all current breakpoints (read-only). Sends -break-list to GDB and returns the parsed breakpoint table."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {},
                "required": []
            }),
        },
        Tool {
            name: "gdb_set_breakpoint".to_string(),
            description: "Set a breakpoint at a location (function name, file:line, address, etc.). Sends -break-insert with optional -t (temporary) and -h (hardware) flags. Requires confirm:true."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "location": {
                        "type": "string",
                        "description": "Breakpoint location: function name, file:line, *address, etc."
                    },
                    "temporary": {
                        "type": "boolean",
                        "description": "If true, breakpoint is deleted after first hit (-t flag). Default: false."
                    },
                    "hardware": {
                        "type": "boolean",
                        "description": "If true, use hardware breakpoint (-h flag). Default: false."
                    },
                    "confirm": {
                        "type": "boolean",
                        "description": "Must be true to execute. Acknowledges a breakpoint will be set."
                    }
                },
                "required": ["location", "confirm"]
            }),
        },
        Tool {
            name: "gdb_delete_breakpoint".to_string(),
            description: "Delete a breakpoint by its numeric ID. Sends -break-delete. Requires confirm:true."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "breakpointId": {
                        "type": "string",
                        "description": "Breakpoint number (digits only, e.g. '1') or dotted number (e.g. '1.2')."
                    },
                    "confirm": {
                        "type": "boolean",
                        "description": "Must be true to execute. Acknowledges the breakpoint will be deleted."
                    }
                },
                "required": ["breakpointId", "confirm"]
            }),
        },
        Tool {
            name: "target_step".to_string(),
            description: "Step one source line, stepping into function calls. Sends -exec-step. Requires confirm:true."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "confirm": {
                        "type": "boolean",
                        "description": "Must be true to execute. Acknowledges the target will step into a function."
                    }
                },
                "required": ["confirm"]
            }),
        },
        Tool {
            name: "target_next".to_string(),
            description: "Step one source line, stepping over function calls. Sends -exec-next. Requires confirm:true."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "confirm": {
                        "type": "boolean",
                        "description": "Must be true to execute. Acknowledges the target will step over a function."
                    }
                },
                "required": ["confirm"]
            }),
        },
        Tool {
            name: "target_finish".to_string(),
            description: "Step out of the current function and stop in the caller. Sends -exec-finish. Requires confirm:true."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "confirm": {
                        "type": "boolean",
                        "description": "Must be true to execute. Acknowledges the target will step out of the current function."
                    }
                },
                "required": ["confirm"]
            }),
        },
        // ── Serial write (state-changing, requires confirm) ──────────────
        Tool {
            name: "serial_write".to_string(),
            description: "Write data to the currently-open serial port. Supports text (UTF-8) or hex encoding, with optional CR/LF append. Requires confirm:true."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "data": {
                        "type": "string",
                        "description": "Data to send. For text encoding this is a UTF-8 string. For hex encoding, pairs of hex digits (spaces, commas, and 0x prefixes are tolerated)."
                    },
                    "encoding": {
                        "type": "string",
                        "enum": ["text", "hex"],
                        "description": "How to interpret 'data'. Default: text."
                    },
                    "appendNewline": {
                        "type": "string",
                        "enum": ["none", "lf", "crlf"],
                        "description": "Append a line ending after the encoded payload. Default: none."
                    },
                    "confirm": {
                        "type": "boolean",
                        "description": "Must be true to execute. Acknowledges data will be sent to the serial port."
                    }
                },
                "required": ["data", "confirm"]
            }),
        },
        // ── Serial open (state-changing, requires confirm) ───────────────
        Tool {
            name: "serial_open".to_string(),
            description: "Open a serial port with the given parameters. Closes any previously-open port first. Requires confirm:true."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "portName": {
                        "type": "string",
                        "description": "Serial port name, e.g. COM3 or /dev/ttyUSB0"
                    },
                    "baudRate": {
                        "type": "integer",
                        "description": "Baud rate, e.g. 115200"
                    },
                    "dataBits": {
                        "type": "integer",
                        "description": "Data bits: 5, 6, 7, or 8. Default: 8."
                    },
                    "stopBits": {
                        "type": "integer",
                        "description": "Stop bits: 1 or 2. Default: 1."
                    },
                    "parity": {
                        "type": "string",
                        "description": "Parity mode: none, even, odd. Default: none."
                    },
                    "flowControl": {
                        "type": "string",
                        "description": "Flow control: none, hardware, software. Default: none."
                    },
                    "timeoutMs": {
                        "type": "integer",
                        "description": "Read timeout in milliseconds. Default: 50."
                    },
                    "confirm": {
                        "type": "boolean",
                        "description": "Must be true to execute. Acknowledges a serial port will be opened."
                    }
                },
                "required": ["portName", "baudRate", "confirm"]
            }),
        },
        // ── Serial close (state-changing, requires confirm) ──────────────
        Tool {
            name: "serial_close".to_string(),
            description: "Close the currently-open serial port. Safe to call even if no port is open. Requires confirm:true."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "confirm": {
                        "type": "boolean",
                        "description": "Must be true to execute. Acknowledges the serial port will be closed."
                    }
                },
                "required": ["confirm"]
            }),
        },
        // ── Serial clear counters (state-changing, requires confirm) ─────
        Tool {
            name: "serial_clear_counters".to_string(),
            description: "Reset RX/TX byte counters and clear the last serial error. Requires confirm:true."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "confirm": {
                        "type": "boolean",
                        "description": "Must be true to execute. Acknowledges counters will be reset."
                    }
                },
                "required": ["confirm"]
            }),
        },
        // ── Debug Inspector high-level tools ─────────────────────────────
        Tool {
            name: "debug_get_session_state".to_string(),
            description: "Returns a snapshot of the Debug Inspector session: target running/stopped status, breakpoint list, recent watched variables, timeline summary (last 20 events), and current source location. Recommended as the first call to understand the current debug context. Read-only, no confirm required. / 返回 Debug Inspector 当前会话状态快照：目标运行状态、断点列表、最近变量、timeline 摘要（最近 20 条）、当前源码位置。推荐作为调试的第一个调用。只读，不需要 confirm。"
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {},
                "required": []
            }),
        },
        Tool {
            name: "debug_clear_session_timeline".to_string(),
            description: "Clears the Debug Inspector timeline log. Does not affect breakpoints or watched variable cache. Read-only, no confirm required. / 清空 Debug Inspector 的 timeline 记录，不影响断点和变量缓存。只读，不需要 confirm。"
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {},
                "required": []
            }),
        },
        Tool {
            name: "debug_get_source_context".to_string(),
            description: "Returns a source code snippet around a given file:line. If file/line are omitted, uses the Inspector's current execution position. Supports contextLines (default 20, max 100) and sourceRoot for path resolution. Content is capped at 64KB. Read-only, no confirm required. / 获取源码上下文片段。file/line 可选，不传则使用 Inspector 当前执行位置。支持 contextLines（默认 20，最大 100）和 sourceRoot 路径解析。内容上限 64KB。只读，不需要 confirm。"
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "file": {
                        "type": "string",
                        "description": "Source file path. If omitted, uses the Inspector's current execution position file. / 源码文件路径（可选），不传则使用 Inspector 当前执行位置的 file。"
                    },
                    "line": {
                        "type": "integer",
                        "description": "Target line number. If omitted, uses the Inspector's current execution position line. / 目标行号（可选），不传则使用 Inspector 当前执行位置的 line。"
                    },
                    "sourceRoot": {
                        "type": "string",
                        "description": "Source root directory for path resolution. If omitted, uses the Inspector's configured source root. / 源码根目录，用于路径解析。不传则使用 Inspector 已配置的 source root。"
                    },
                    "contextLines": {
                        "type": "integer",
                        "description": "Number of context lines above and below the target line. Default 20, max 100. / 目标行上下的上下文行数，默认 20，最大 100。"
                    }
                },
                "required": []
            }),
        },
        Tool {
            name: "debug_open_source_location".to_string(),
            description: "Sets the Inspector's current source location (file + line). The Inspector window will jump to this position on next refresh and a timeline event is recorded. Does not affect target execution. Read-only, no confirm required. / 设置 Inspector 当前源码位置（file + line），Inspector 窗口下次刷新跳到该位置并记录 timeline 事件。不影响目标执行。只读，不需要 confirm。"
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "file": {
                        "type": "string",
                        "description": "Source file path. / 源码文件路径。"
                    },
                    "line": {
                        "type": "integer",
                        "description": "Line number. / 行号。"
                    }
                },
                "required": ["file", "line"]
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
        "gdb_health_check" => {
            let timeout = extract_opt_u64(args, "timeoutMs").unwrap_or(700);
            let state = app.state::<GdbProcessState>();
            let status_before = get_gdb_status_from_state(&state);
            let started_at = timestamp_ms();
            let _lock = match state.command_lock.try_lock() {
                Ok(g) => g,
                Err(e) => {
                    let result = json!({
                        "success": false,
                        "responsive": false,
                        "busy": true,
                        "gdbStatus": status_before,
                        "elapsedMs": timestamp_ms().saturating_sub(started_at),
                        "message": format!("GDB command lane is busy: {}", e),
                        "nextSuggestion": "Wait for the current command to finish. If it stays busy after a timeout, use gdb_recover_session with confirm:true."
                    });
                    return match serde_json::to_string_pretty(&result) {
                        Ok(json) => ToolResult::text(json),
                        Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                    };
                }
            };

            let probe = send_gdb_mi_command_wait("-gdb-version", timeout, &state, Some(app), false);
            let status_after = get_gdb_status_from_state(&state);
            let result = match probe {
                Ok((_token, raw)) => json!({
                    "success": true,
                    "responsive": true,
                    "busy": false,
                    "gdbStatus": status_after,
                    "elapsedMs": timestamp_ms().saturating_sub(started_at),
                    "rawFirstLine": raw.lines().next().unwrap_or(""),
                    "message": "GDB/MI is responsive."
                }),
                Err(e) => json!({
                    "success": false,
                    "responsive": false,
                    "busy": false,
                    "gdbStatusBefore": status_before,
                    "gdbStatusAfter": status_after,
                    "elapsedMs": timestamp_ms().saturating_sub(started_at),
                    "error": e,
                    "nextSuggestion": "Use gdb_recover_session with confirm:true to restart GDB and reconnect to OpenOCD."
                }),
            };
            match serde_json::to_string_pretty(&result) {
                Ok(json) => ToolResult::text(json),
                Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
            }
        }
        "gdb_recover_session" => {
            if let Err(e) = require_confirm(args, "gdb_recover_session") {
                return e;
            }
            let reconnect = args
                .get("reconnect")
                .and_then(|v| v.as_bool())
                .unwrap_or(true);
            let connect_timeout = extract_opt_u64(args, "connectTimeoutMs").unwrap_or(6000);
            let state = app.state::<GdbProcessState>();
            let _lock = match state.command_lock.lock() {
                Ok(g) => g,
                Err(e) => return ToolResult::error(e.to_string()),
            };

            let status_before = get_gdb_status_from_state(&state);
            let config = {
                let saved = state
                    .last_config
                    .lock()
                    .map(|g| g.clone())
                    .unwrap_or(None);
                saved.or_else(|| {
                    status_before.elf_path.clone().map(|elf| GdbConfig {
                        elf_path: Some(elf),
                        gdb_path: None,
                    })
                })
            };
            let Some(config) = config else {
                let result = json!({
                    "success": false,
                    "gdbRestarted": false,
                    "reconnected": false,
                    "statusBefore": status_before,
                    "message": "No previous GDB config is available. Start GDB once from OctoLink UI so MCP can remember the ELF/GDB path, then retry recovery."
                });
                return match serde_json::to_string_pretty(&result) {
                    Ok(json) => ToolResult::text(json),
                    Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                };
            };

            let mut steps: Vec<String> = Vec::new();
            match stop_gdb_process(&state) {
                Ok(s) => steps.push(format!("stop_gdb: {}", s.message)),
                Err(e) => steps.push(format!("stop_gdb warning: {}", e)),
            }

            let start_status = match start_gdb_process(&config, app, &state) {
                Ok(s) => {
                    steps.push(format!("start_gdb: {}", s.message));
                    s
                }
                Err(e) => {
                    let result = json!({
                        "success": false,
                        "gdbRestarted": false,
                        "reconnected": false,
                        "statusBefore": status_before,
                        "steps": steps,
                        "error": e,
                        "nextSuggestion": "Check the configured GDB executable path and ELF path in OctoLink, then start GDB from the UI once."
                    });
                    return match serde_json::to_string_pretty(&result) {
                        Ok(json) => ToolResult::text(json),
                        Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                    };
                }
            };

            let mut reconnect_raw: Option<String> = None;
            let mut reconnect_error: Option<String> = None;
            let mut reconnected = false;
            if reconnect {
                match send_gdb_mi_command_wait(
                    "-target-select extended-remote localhost:3333",
                    connect_timeout,
                    &state,
                    Some(app),
                    false,
                ) {
                    Ok((_token, raw)) => {
                        reconnected = raw.contains("^connected") || raw.contains("^done");
                        if let Ok(mut ct) = state.connected_to_target.lock() {
                            *ct = reconnected;
                        }
                        steps.push(if reconnected {
                            "connect_gdb_to_openocd: connected".to_string()
                        } else {
                            "connect_gdb_to_openocd: response received but not connected".to_string()
                        });
                        reconnect_raw = Some(raw);
                    }
                    Err(e) => {
                        steps.push(format!("connect_gdb_to_openocd failed: {}", e));
                        reconnect_error = Some(e);
                    }
                }
            }

            let status_after = get_gdb_status_from_state(&state);
            let success = start_status.running && (!reconnect || reconnected);
            let result = json!({
                "success": success,
                "gdbRestarted": start_status.running,
                "reconnected": reconnected,
                "statusBefore": status_before,
                "statusAfter": status_after,
                "steps": steps,
                "reconnectRawFirstLine": reconnect_raw.as_deref().and_then(|raw| raw.lines().next()),
                "reconnectError": reconnect_error,
                "message": if success {
                    "GDB session recovered."
                } else if start_status.running {
                    "GDB restarted, but reconnect to OpenOCD was not confirmed."
                } else {
                    "GDB recovery failed."
                },
                "nextSuggestion": if success {
                    "Call debug_get_session_state, then use target_interrupt or set breakpoints as needed."
                } else {
                    "Check OpenOCD status and target power/debug cable, then retry gdb_recover_session or reconnect from OctoLink UI."
                }
            });
            match serde_json::to_string_pretty(&result) {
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
        "list_serial_ports" => match list_serial_ports() {
            Ok(ports) => match serde_json::to_string_pretty(&ports) {
                Ok(json) => ToolResult::text(json),
                Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
            },
            Err(e) => ToolResult::error(e),
        },
        "get_offline_symbol_status" => {
            let state = app.state::<OfflineSymbolIndexerState>();
            let status = get_offline_symbol_status_inner(&state);
            match serde_json::to_string_pretty(&status) {
                Ok(json) => ToolResult::text(json),
                Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
            }
        }
        "get_debug_context" => {
            let backend = get_backend_status();
            let openocd_state = app.state::<OpenOcdProcessState>();
            let openocd = get_openocd_status_inner(&openocd_state);
            let gdb_state = app.state::<GdbProcessState>();
            let gdb = get_gdb_status_from_state(&gdb_state);
            let serial_state = app.state::<SerialPortState>();
            let serial = make_serial_status(&serial_state);
            let offline_state = app.state::<OfflineSymbolIndexerState>();
            let offline_symbols = get_offline_symbol_status_inner(&offline_state);
            let result = json!({
                "backend": backend,
                "openocd": openocd,
                "gdb": gdb,
                "serial": serial,
                "offlineSymbols": offline_symbols,
                "generatedAtMs": timestamp_ms(),
            });
            match serde_json::to_string_pretty(&result) {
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

        // ── gdb_evaluate_expressions (batch, auto-chunked) ───────────────
        "gdb_evaluate_expressions" => {
            const MAX_EXPRS: usize = 256;
            const CHUNK_SIZE: usize = 32;
            let expressions_val = match args.get("expressions") {
                Some(v) => v,
                None => return ToolResult::error("Missing 'expressions'".to_string()),
            };
            let expressions_arr = match expressions_val.as_array() {
                Some(a) => a,
                None => return ToolResult::error("'expressions' must be an array".to_string()),
            };
            if expressions_arr.is_empty() {
                return ToolResult::error("'expressions' must contain at least 1 item".to_string());
            }
            if expressions_arr.len() > MAX_EXPRS {
                return ToolResult::error(format!(
                    "'expressions' must contain at most {} items, got {}",
                    MAX_EXPRS,
                    expressions_arr.len()
                ));
            }
            let mut expressions: Vec<String> = Vec::with_capacity(expressions_arr.len());
            for (i, v) in expressions_arr.iter().enumerate() {
                let s = match v.as_str() {
                    Some(s) => s,
                    None => {
                        return ToolResult::error(format!("'expressions[{}]' must be a string", i))
                    }
                };
                if s.is_empty() {
                    return ToolResult::error(format!("'expressions[{}]' is empty", i));
                }
                if s.contains('\n') || s.contains('\r') {
                    return ToolResult::error(format!("'expressions[{}]' must be single-line", i));
                }
                expressions.push(s.to_string());
            }
            let timeout = extract_opt_u64(args, "timeoutMs").unwrap_or(2000);
            let count = expressions.len();
            let chunk_count = (count + CHUNK_SIZE - 1) / CHUNK_SIZE;
            let state = app.state::<GdbProcessState>();
            let _lock = match state.command_lock.lock() {
                Ok(g) => g,
                Err(e) => return ToolResult::error(e.to_string()),
            };
            // Verify GDB is alive once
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
            let mut results: Vec<Value> = Vec::with_capacity(count);
            let mut all_success = true;
            for chunk in expressions.chunks(CHUNK_SIZE) {
                for expr in chunk {
                    let r: EvaluateExpressionResult =
                        evaluate_expression_inner(expr, timeout, &state, Some(app), false);
                    if !r.success {
                        all_success = false;
                    }
                    results.push(json!({
                        "expression": r.expression,
                        "success": r.success,
                        "value": r.value,
                        "error": r.error,
                    }));
                }
            }
            let output = json!({
                "success": all_success,
                "count": count,
                "chunk_count": chunk_count,
                "results": results,
            });
            match serde_json::to_string_pretty(&output) {
                Ok(json) => ToolResult::text(json),
                Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
            }
        }

        // ── gdb_read_expressions_safe ───────────────────────────────────
        "gdb_read_expressions_safe" => {
            const MAX_EXPRS: usize = 256;
            const CHUNK_SIZE: usize = 32;
            let start_ts = timestamp_ms();
            let expressions_val = match args.get("expressions") {
                Some(v) => v,
                None => return ToolResult::error("Missing 'expressions'".to_string()),
            };
            let expressions_arr = match expressions_val.as_array() {
                Some(a) => a,
                None => return ToolResult::error("'expressions' must be an array".to_string()),
            };
            if expressions_arr.is_empty() {
                return ToolResult::error("'expressions' must contain at least 1 item".to_string());
            }
            if expressions_arr.len() > MAX_EXPRS {
                return ToolResult::error(format!(
                    "'expressions' must contain at most {} items, got {}",
                    MAX_EXPRS,
                    expressions_arr.len()
                ));
            }
            let mut expressions: Vec<String> = Vec::with_capacity(expressions_arr.len());
            for (i, v) in expressions_arr.iter().enumerate() {
                let s = match v.as_str() {
                    Some(s) => s,
                    None => {
                        return ToolResult::error(format!("'expressions[{}]' must be a string", i))
                    }
                };
                if s.is_empty() {
                    return ToolResult::error(format!("'expressions[{}]' is empty", i));
                }
                if s.contains('\n') || s.contains('\r') {
                    return ToolResult::error(format!("'expressions[{}]' must be single-line", i));
                }
                expressions.push(s.to_string());
            }
            let timeout = extract_opt_u64(args, "timeoutMs").unwrap_or(2000);
            let halt_if_running = args
                .get("haltIfRunning")
                .and_then(|v| v.as_bool())
                .unwrap_or(true);
            let resume_after_read = args
                .get("resumeAfterRead")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let allow_read_while_running = args
                .get("allowReadWhileRunning")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let count = expressions.len();
            let chunk_count = (count + CHUNK_SIZE - 1) / CHUNK_SIZE;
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
            // Read target state before
            let target_state_before = match state.target_state.lock() {
                Ok(g) => g.clone(),
                Err(_) => "unknown".to_string(),
            };
            let mut warnings: Vec<String> = Vec::new();
            let mut halted_by_us = false;
            // If running and haltIfRunning, try to halt
            if target_state_before == "running" && halt_if_running {
                match interrupt_target_inner(app, &state, false) {
                    Ok(()) => {
                        halted_by_us = true;
                    }
                    Err(e) => {
                        let halt_err = format!("Failed to halt running target: {}", e);
                        if !allow_read_while_running {
                            // Last resort: probe GDB to check if target is actually halted
                            // despite the missing *stopped event (known OpenOCD/GDB desync).
                            match verify_target_halted(&state, Some(app), false) {
                                Ok(true) => {
                                    // Target is actually halted — proceed with reads
                                    warnings.push(halt_err.clone());
                                    warnings.push(
                                        "verify_target_halted probe succeeded: target is halted despite missing *stopped event."
                                            .to_string(),
                                    );
                                }
                                _ => {
                                    // Early return: halt failed and caller opted out of reading while running
                                    warnings.push(halt_err);
                                    let target_state_after = match state.target_state.lock() {
                                        Ok(g) => g.clone(),
                                        Err(_) => "unknown".to_string(),
                                    };
                                    let result = GdbReadSafeResult {
                                        target_state_before,
                                        target_state_after,
                                        halted: false,
                                        resumed: false,
                                        success: false,
                                        read_attempted: false,
                                        halt_succeeded: false,
                                        count,
                                        chunk_count,
                                        results: Vec::new(),
                                        warnings,
                                        recommended_next_tool: Some("target_reset_halt".to_string()),
                                        recommended_next_args: Some(json!({ "confirm": true })),
                                        elapsed_ms: timestamp_ms() - start_ts,
                                    };
                                    return match serde_json::to_string_pretty(&result) {
                                        Ok(json) => ToolResult::text(json),
                                        Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                                    };
                                }
                            }
                        }
                        // allow_read_while_running == true: degrade gracefully
                        warnings.push(halt_err);
                        warnings.push(
                            "allowReadWhileRunning=true: attempting reads while target state is still running; per-expression timeouts are possible."
                                .to_string(),
                        );
                    }
                }
            }
            // Evaluate expressions in chunks
            let mut results: Vec<WatchExpressionResult> = Vec::with_capacity(count);
            let mut all_success = true;
            for chunk in expressions.chunks(CHUNK_SIZE) {
                for expr in chunk {
                    let r: EvaluateExpressionResult =
                        evaluate_expression_inner(expr, timeout, &state, Some(app), false);
                    if !r.success {
                        all_success = false;
                    }
                    results.push(WatchExpressionResult {
                        expression: r.expression,
                        success: r.success,
                        value: r.value,
                        error: r.error,
                        raw_response: r.raw_response,
                        timestamp_ms: timestamp_ms(),
                    });
                }
            }
            // Resume if we halted and resumeAfterRead is true
            let mut resumed = false;
            if halted_by_us && resume_after_read {
                match continue_target_inner(app, &state, false) {
                    Ok(()) => {
                        resumed = true;
                    }
                    Err(e) => {
                        warnings.push(format!("Failed to resume target after read: {}", e));
                    }
                }
            }
            // Read target state after
            let target_state_after = match state.target_state.lock() {
                Ok(g) => g.clone(),
                Err(_) => "unknown".to_string(),
            };
            let halt_succeeded = target_state_before != "running" || halted_by_us;
            let result = GdbReadSafeResult {
                target_state_before,
                target_state_after,
                halted: halted_by_us,
                resumed,
                success: all_success,
                read_attempted: true,
                halt_succeeded,
                count,
                chunk_count,
                results,
                warnings,
                recommended_next_tool: None,
                recommended_next_args: None,
                elapsed_ms: timestamp_ms() - start_ts,
            };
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
                                Some(
                                    b[0] as u32
                                        | ((b[1] as u32) << 8)
                                        | ((b[2] as u32) << 16)
                                        | ((b[3] as u32) << 24),
                                )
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
            let state_before = state
                .target_state
                .lock()
                .map(|g| g.clone())
                .unwrap_or_else(|_| "unknown".to_string());
            match interrupt_target_inner(app, &state, false) {
                Ok(()) => {
                    let state_after = state
                        .target_state
                        .lock()
                        .map(|g| g.clone())
                        .unwrap_or_else(|_| "unknown".to_string());
                    let result = json!({
                        "sent": true,
                        "command": "-exec-interrupt",
                        "success": true,
                        "target_state_before": state_before,
                        "target_state_after": state_after,
                        "message": "Target interrupt requested and GDB reported a stopped event"
                    });
                    match serde_json::to_string_pretty(&result) {
                        Ok(json) => ToolResult::text(json),
                        Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                    }
                }
                Err(e) => {
                    let state_after = state
                        .target_state
                        .lock()
                        .map(|g| g.clone())
                        .unwrap_or_else(|_| "unknown".to_string());
                    let stopped_seq = state.target_stopped_seq.lock().map(|g| *g).unwrap_or(0);
                    // If target is actually stopped, treat as success with warning
                    if state_after == "stopped" {
                        let result = json!({
                            "sent": true,
                            "command": "-exec-interrupt",
                            "success": true,
                            "warning": format!("No fresh *stopped event but target state is stopped: {}", e),
                            "target_state_before": state_before,
                            "target_state_after": state_after,
                            "stopped_seq": stopped_seq,
                            "message": "Target is stopped (may have already been halted)"
                        });
                        match serde_json::to_string_pretty(&result) {
                            Ok(json) => ToolResult::text(json),
                            Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                        }
                    } else {
                        let result = json!({
                            "sent": true,
                            "command": "-exec-interrupt",
                            "success": false,
                            "target_state_before": state_before,
                            "target_state_after": state_after,
                            "stopped_seq": stopped_seq,
                            "warning": e,
                            "next_suggestion": "Try gdb_read_expressions_safe for reads, or gdb_send_mi_command with -interpreter-exec console \"interrupt\" if manual recovery is needed."
                        });
                        match serde_json::to_string_pretty(&result) {
                            Ok(json) => ToolResult::text(json),
                            Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                        }
                    }
                }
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
            let state_before = state.target_state.lock().map(|g| g.clone()).unwrap_or_else(|_| "unknown".to_string());
            let escaped = escape_mi_string("monitor reset halt");
            let cmd_body = format!("-interpreter-exec console \"{}\"", escaped);
            let result = send_gdb_mi_command_wait(&cmd_body, 2000, &state, Some(app), false);
            match result {
                Ok((_token, raw)) => {
                    if let Ok(mut ts) = state.target_state.lock() {
                        *ts = "stopped".to_string();
                    }
                    let state_after = state.target_state.lock().map(|g| g.clone()).unwrap_or_else(|_| "unknown".to_string());
                    let result = json!({
                        "sent": true,
                        "command": "monitor reset halt",
                        "success": true,
                        "target_state_before": state_before,
                        "target_state_after": state_after,
                        "message": format!("Reset halt sent. {}", raw.lines().next().unwrap_or(""))
                    });
                    match serde_json::to_string_pretty(&result) {
                        Ok(json) => ToolResult::text(json),
                        Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                    }
                }
                Err(e) => {
                    // Check actual state after timeout
                    let state_after = state.target_state.lock().map(|g| g.clone()).unwrap_or_else(|_| "unknown".to_string());
                    if state_after == "stopped" {
                        let result = json!({
                            "sent": true,
                            "command": "monitor reset halt",
                            "success": true,
                            "warning": format!("Command timed out but target state is stopped: {}", e),
                            "target_state_before": state_before,
                            "target_state_after": state_after,
                            "message": "Reset halt completed; target is stopped"
                        });
                        match serde_json::to_string_pretty(&result) {
                            Ok(json) => ToolResult::text(json),
                            Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                        }
                    } else {
                        let result = json!({
                            "sent": true,
                            "command": "monitor reset halt",
                            "success": false,
                            "target_state_before": state_before,
                            "target_state_after": state_after,
                            "error": e,
                            "gdb_may_be_unresponsive": true,
                            "next_suggestion": "Call gdb_health_check. If responsive=false, call gdb_recover_session with confirm:true, then inspect debug_get_session_state."
                        });
                        match serde_json::to_string_pretty(&result) {
                            Ok(json) => ToolResult::text(json),
                            Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                        }
                    }
                }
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
            let cmd_result = match result {
                Ok((_token, raw)) => {
                    if let Ok(mut ts) = state.target_state.lock() {
                        *ts = "running".to_string();
                    }
                    GdbCommandResult {
                        sent: true,
                        command: "monitor reset run".to_string(),
                        message: format!("Reset run sent. {}", raw.lines().next().unwrap_or("")),
                    }
                }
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
            if expr.contains('\n')
                || expr.contains('\r')
                || val.contains('\n')
                || val.contains('\r')
            {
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
            let target_state = state
                .target_state
                .lock()
                .map(|g| g.clone())
                .unwrap_or_else(|_| "unknown".to_string());
            if target_state == "running" {
                // Probe GDB to check if target is actually halted despite missing *stopped event
                match verify_target_halted(&state, Some(app), false) {
                    Ok(true) => {
                        // Target is actually halted — allow write to proceed
                    }
                    _ => {
                        let result = json!({
                            "expression": expr,
                            "requested_value": val,
                            "success": false,
                            "verified": false,
                            "target_state": target_state,
                            "error": "Target is running; refusing to write a GDB variable because the command is likely to timeout or produce an unsafe partial state.",
                            "next_suggestion": "Halt the target first. For normal inspection use gdb_read_expressions_safe; for a deliberate reset-halt call target_reset_halt with confirm:true, then retry write_gdb_variable."
                        });
                        return match serde_json::to_string_pretty(&result) {
                            Ok(json) => ToolResult::text(json),
                            Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                        };
                    }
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
                        let read_back =
                            evaluate_expression_inner(&expr, timeout, &state, Some(app), false);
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

        // ── gdb_list_breakpoints ───────────────────────────────────────
        "gdb_list_breakpoints" => {
            let state = app.state::<GdbProcessState>();
            let _lock = match state.command_lock.lock() {
                Ok(g) => g,
                Err(e) => return ToolResult::error(e.to_string()),
            };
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
            match send_gdb_mi_command_wait("-break-list", 3000, &state, Some(app), false) {
                Ok((_token, raw)) => {
                    let success = raw.contains("^done");
                    let result = json!({
                        "command": "-break-list",
                        "success": success,
                        "rawResponse": raw,
                        "message": if success { "Breakpoint list retrieved" } else { "Failed to list breakpoints" }
                    });
                    match serde_json::to_string_pretty(&result) {
                        Ok(json) => ToolResult::text(json),
                        Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                    }
                }
                Err(e) => ToolResult::error(format!("GDB/MI command failed: {}", e)),
            }
        }

        // ── gdb_set_breakpoint ─────────────────────────────────────────
        "gdb_set_breakpoint" => {
            if let Err(e) = require_confirm(args, "gdb_set_breakpoint") {
                return e;
            }
            let location = match extract_string_arg(args, "location") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let location = location.trim();
            if location.is_empty() {
                return ToolResult::error("Location is empty".to_string());
            }
            if location.contains('\n') || location.contains('\r') {
                return ToolResult::error(
                    "Location must not contain newline characters".to_string(),
                );
            }
            let temporary = args
                .get("temporary")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let hardware = args
                .get("hardware")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let mut flags = String::new();
            if temporary {
                flags.push_str(" -t");
            }
            if hardware {
                flags.push_str(" -h");
            }
            let escaped_location = escape_mi_string(location);
            let command_body = format!("-break-insert{} \"{}\"", flags, escaped_location);
            let state = app.state::<GdbProcessState>();
            let _lock = match state.command_lock.lock() {
                Ok(g) => g,
                Err(e) => return ToolResult::error(e.to_string()),
            };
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
            match send_gdb_mi_command_wait(&command_body, 3000, &state, Some(app), false) {
                Ok((_token, raw)) => {
                    let success = raw.contains("^done");
                    let message = if success {
                        format!("Breakpoint set at '{}'", location)
                    } else {
                        format!("Failed to set breakpoint at '{}'", location)
                    };
                    let result = json!({
                        "command": command_body,
                        "success": success,
                        "rawResponse": raw,
                        "message": message
                    });
                    match serde_json::to_string_pretty(&result) {
                        Ok(json) => ToolResult::text(json),
                        Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                    }
                }
                Err(e) => ToolResult::error(format!("GDB/MI command failed: {}", e)),
            }
        }

        // ── gdb_delete_breakpoint ──────────────────────────────────────
        "gdb_delete_breakpoint" => {
            if let Err(e) = require_confirm(args, "gdb_delete_breakpoint") {
                return e;
            }
            let bp_id = match extract_string_arg(args, "breakpointId") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let bp_id = bp_id.trim();
            if bp_id.is_empty() {
                return ToolResult::error("breakpointId is empty".to_string());
            }
            if !is_valid_breakpoint_id(bp_id) {
                return ToolResult::error(format!(
                    "Invalid breakpointId '{}'. Must be digits or dotted digits (e.g. '1' or '1.2').",
                    bp_id
                ));
            }
            let command_body = format!("-break-delete {}", bp_id);
            let state = app.state::<GdbProcessState>();
            let _lock = match state.command_lock.lock() {
                Ok(g) => g,
                Err(e) => return ToolResult::error(e.to_string()),
            };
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
            match send_gdb_mi_command_wait(&command_body, 3000, &state, Some(app), false) {
                Ok((_token, raw)) => {
                    let success = raw.contains("^done");
                    let message = if success {
                        format!("Breakpoint {} deleted", bp_id)
                    } else {
                        format!("Failed to delete breakpoint {}", bp_id)
                    };
                    let result = json!({
                        "command": command_body,
                        "success": success,
                        "rawResponse": raw,
                        "message": message
                    });
                    match serde_json::to_string_pretty(&result) {
                        Ok(json) => ToolResult::text(json),
                        Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                    }
                }
                Err(e) => ToolResult::error(format!("GDB/MI command failed: {}", e)),
            }
        }

        // ── target_step ────────────────────────────────────────────────
        "target_step" => {
            if let Err(e) = require_confirm(args, "target_step") {
                return e;
            }
            let state = app.state::<GdbProcessState>();
            let _lock = match state.command_lock.lock() {
                Ok(g) => g,
                Err(e) => return ToolResult::error(e.to_string()),
            };
            match start_target_motion(app, &state, "-exec-step", "Step Into") {
                Ok(result) => match serde_json::to_string_pretty(&result) {
                    Ok(json) => ToolResult::text(json),
                    Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                },
                Err(e) => ToolResult::error(e),
            }
        }

        "target_next" => {
            if let Err(e) = require_confirm(args, "target_next") {
                return e;
            }
            let state = app.state::<GdbProcessState>();
            let _lock = match state.command_lock.lock() {
                Ok(g) => g,
                Err(e) => return ToolResult::error(e.to_string()),
            };
            match start_target_motion(app, &state, "-exec-next", "Step Over") {
                Ok(result) => match serde_json::to_string_pretty(&result) {
                    Ok(json) => ToolResult::text(json),
                    Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                },
                Err(e) => ToolResult::error(e),
            }
        }

        "target_finish" => {
            if let Err(e) = require_confirm(args, "target_finish") {
                return e;
            }
            let state = app.state::<GdbProcessState>();
            let _lock = match state.command_lock.lock() {
                Ok(g) => g,
                Err(e) => return ToolResult::error(e.to_string()),
            };
            match start_target_motion(app, &state, "-exec-finish", "Step Out") {
                Ok(result) => match serde_json::to_string_pretty(&result) {
                    Ok(json) => ToolResult::text(json),
                    Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                },
                Err(e) => ToolResult::error(e),
            }
        }

        "__legacy_target_step" => {
            if let Err(e) = require_confirm(args, "target_step") {
                return e;
            }
            let state = app.state::<GdbProcessState>();
            let _lock = match state.command_lock.lock() {
                Ok(g) => g,
                Err(e) => return ToolResult::error(e.to_string()),
            };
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
            let state_before = state.target_state.lock().map(|g| g.clone()).unwrap_or_else(|_| "unknown".to_string());
            let seq_before = *state.target_stopped_seq.lock().unwrap_or_else(|e| e.into_inner());
            match send_gdb_mi_command_wait("-exec-step", 3000, &state, Some(app), false) {
                Ok((_token, raw)) => {
                    let success = raw.contains("^done") || raw.contains("*running");
                    let state_after = state.target_state.lock().map(|g| g.clone()).unwrap_or_else(|_| "unknown".to_string());
                    let seq_after = *state.target_stopped_seq.lock().unwrap_or_else(|e| e.into_inner());
                    let result = json!({
                        "command": "-exec-step",
                        "success": success,
                        "target_state_before": state_before,
                        "target_state_after": state_after,
                        "seq_before": seq_before,
                        "seq_after": seq_after,
                        "rawResponse": raw,
                        "message": "Step into executed"
                    });
                    match serde_json::to_string_pretty(&result) {
                        Ok(json) => ToolResult::text(json),
                        Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                    }
                }
                Err(e) => {
                    let state_after = state.target_state.lock().map(|g| g.clone()).unwrap_or_else(|_| "unknown".to_string());
                    let seq_after = *state.target_stopped_seq.lock().unwrap_or_else(|e| e.into_inner());
                    // If target is actually stopped, treat as success with warning
                    if state_after == "stopped" {
                        let result = json!({
                            "command": "-exec-step",
                            "sent": true,
                            "success": true,
                            "warning": format!("Command timed out but target state is stopped: {}", e),
                            "target_state_before": state_before,
                            "target_state_after": state_after,
                            "seq_before": seq_before,
                            "seq_after": seq_after,
                            "message": "Step may have completed; target is stopped"
                        });
                        match serde_json::to_string_pretty(&result) {
                            Ok(json) => ToolResult::text(json),
                            Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                        }
                    } else {
                        let result = json!({
                            "command": "-exec-step",
                            "sent": true,
                            "success": false,
                            "target_state_before": state_before,
                            "target_state_after": state_after,
                            "seq_before": seq_before,
                            "seq_after": seq_after,
                            "error": e,
                            "next_suggestion": "Check if GDB is responsive. Try gdb_read_expressions_safe or target_reset_halt if needed."
                        });
                        match serde_json::to_string_pretty(&result) {
                            Ok(json) => ToolResult::text(json),
                            Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                        }
                    }
                }
            }
        }

        // ── target_next ────────────────────────────────────────────────
        "__legacy_target_next" => {
            if let Err(e) = require_confirm(args, "target_next") {
                return e;
            }
            let state = app.state::<GdbProcessState>();
            let _lock = match state.command_lock.lock() {
                Ok(g) => g,
                Err(e) => return ToolResult::error(e.to_string()),
            };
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
            let state_before = state.target_state.lock().map(|g| g.clone()).unwrap_or_else(|_| "unknown".to_string());
            let seq_before = *state.target_stopped_seq.lock().unwrap_or_else(|e| e.into_inner());
            match send_gdb_mi_command_wait("-exec-next", 3000, &state, Some(app), false) {
                Ok((_token, raw)) => {
                    let success = raw.contains("^done") || raw.contains("*running");
                    let state_after = state.target_state.lock().map(|g| g.clone()).unwrap_or_else(|_| "unknown".to_string());
                    let seq_after = *state.target_stopped_seq.lock().unwrap_or_else(|e| e.into_inner());
                    let result = json!({
                        "command": "-exec-next",
                        "success": success,
                        "target_state_before": state_before,
                        "target_state_after": state_after,
                        "seq_before": seq_before,
                        "seq_after": seq_after,
                        "rawResponse": raw,
                        "message": "Step over executed"
                    });
                    match serde_json::to_string_pretty(&result) {
                        Ok(json) => ToolResult::text(json),
                        Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                    }
                }
                Err(e) => {
                    let state_after = state.target_state.lock().map(|g| g.clone()).unwrap_or_else(|_| "unknown".to_string());
                    let seq_after = *state.target_stopped_seq.lock().unwrap_or_else(|e| e.into_inner());
                    // If target is actually stopped, treat as success with warning
                    if state_after == "stopped" {
                        let result = json!({
                            "command": "-exec-next",
                            "sent": true,
                            "success": true,
                            "warning": format!("Command timed out but target state is stopped: {}", e),
                            "target_state_before": state_before,
                            "target_state_after": state_after,
                            "seq_before": seq_before,
                            "seq_after": seq_after,
                            "message": "Step may have completed; target is stopped"
                        });
                        match serde_json::to_string_pretty(&result) {
                            Ok(json) => ToolResult::text(json),
                            Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                        }
                    } else {
                        let result = json!({
                            "command": "-exec-next",
                            "sent": true,
                            "success": false,
                            "target_state_before": state_before,
                            "target_state_after": state_after,
                            "seq_before": seq_before,
                            "seq_after": seq_after,
                            "error": e,
                            "next_suggestion": "Check if GDB is responsive. Try gdb_read_expressions_safe or target_reset_halt if needed."
                        });
                        match serde_json::to_string_pretty(&result) {
                            Ok(json) => ToolResult::text(json),
                            Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                        }
                    }
                }
            }
        }

        // ── serial_write ────────────────────────────────────────────────
        "serial_write" => {
            if let Err(e) = require_confirm(args, "serial_write") {
                return e;
            }
            let data = match extract_string_arg(args, "data") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let encoding = args
                .get("encoding")
                .and_then(|v| v.as_str())
                .unwrap_or("text");
            let append_newline = args
                .get("appendNewline")
                .and_then(|v| v.as_str())
                .unwrap_or("none");
            let state = app.state::<SerialPortState>();
            // Check port is open
            if !state.running.load(std::sync::atomic::Ordering::SeqCst) {
                return ToolResult::error(
                    "Serial port is not open. Open a port before writing.".to_string(),
                );
            }
            // Encode payload
            let mut payload: Vec<u8> = match encoding {
                "hex" => match parse_hex_data(&data) {
                    Ok(bytes) => bytes,
                    Err(e) => return ToolResult::error(e),
                },
                "text" => data.as_bytes().to_vec(),
                _ => {
                    return ToolResult::error(format!(
                        "Invalid encoding '{}'. Use 'text' or 'hex'.",
                        encoding
                    ))
                }
            };
            // Append line ending
            match append_newline {
                "lf" => payload.push(0x0A),
                "crlf" => {
                    payload.push(0x0D);
                    payload.push(0x0A);
                }
                "none" => {}
                _ => {
                    return ToolResult::error(format!(
                        "Invalid appendNewline '{}'. Use 'none', 'lf', or 'crlf'.",
                        append_newline
                    ))
                }
            }
            // Write to serial port
            let write_result = {
                let mut guard = match state.writer.lock() {
                    Ok(g) => g,
                    Err(e) => return ToolResult::error(e.to_string()),
                };
                if let Some(port) = guard.as_mut() {
                    match port.write_all(&payload) {
                        Ok(()) => port.flush(),
                        Err(e) => Err(e),
                    }
                } else {
                    return ToolResult::error("Serial port writer is not available.".to_string());
                }
            };
            if let Err(e) = write_result {
                return ToolResult::error(format!("Serial write failed: {}", e));
            }
            // Update tx counter
            {
                let mut tx = match state.tx_bytes.lock() {
                    Ok(g) => g,
                    Err(e) => return ToolResult::error(e.to_string()),
                };
                *tx += payload.len() as u64;
            }
            // Return current serial status
            let status = make_serial_status(&state);
            match serde_json::to_string_pretty(&status) {
                Ok(json) => ToolResult::text(json),
                Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
            }
        }

        // ── serial_open ────────────────────────────────────────────────
        "serial_open" => {
            if let Err(e) = require_confirm(args, "serial_open") {
                return e;
            }
            let port_name = match extract_string_arg(args, "portName") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let port_name = port_name.trim().to_string();
            if port_name.is_empty() {
                return ToolResult::error("portName is empty".to_string());
            }
            if port_name.contains('\n') || port_name.contains('\r') {
                return ToolResult::error("portName must be single-line".to_string());
            }
            let baud_rate = match args.get("baudRate").and_then(|v| v.as_u64()) {
                Some(b) if b > 0 && b <= u32::MAX as u64 => b as u32,
                Some(_) => return ToolResult::error("baudRate must be 1..4294967295".to_string()),
                None => return ToolResult::error("Missing or invalid 'baudRate'".to_string()),
            };
            let data_bits = match args.get("dataBits").and_then(|v| v.as_u64()) {
                Some(n @ 5..=8) => Some(n as u8),
                Some(_) => return ToolResult::error("dataBits must be 5, 6, 7, or 8".to_string()),
                None => None,
            };
            let stop_bits = match args.get("stopBits").and_then(|v| v.as_u64()) {
                Some(n @ 1..=2) => Some(n as u8),
                Some(_) => return ToolResult::error("stopBits must be 1 or 2".to_string()),
                None => None,
            };
            let request = SerialOpenRequest {
                port_name,
                baud_rate,
                data_bits,
                stop_bits,
                parity: args
                    .get("parity")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string()),
                flow_control: args
                    .get("flowControl")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string()),
                timeout_ms: extract_opt_u64(args, "timeoutMs"),
            };
            let state = app.state::<SerialPortState>();
            match open_serial_inner(request, app, &state) {
                Ok(status) => match serde_json::to_string_pretty(&status) {
                    Ok(json) => ToolResult::text(json),
                    Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                },
                Err(e) => ToolResult::error(e),
            }
        }

        // ── serial_close ───────────────────────────────────────────────
        "serial_close" => {
            if let Err(e) = require_confirm(args, "serial_close") {
                return e;
            }
            let state = app.state::<SerialPortState>();
            match close_serial_inner(&state) {
                Ok(status) => match serde_json::to_string_pretty(&status) {
                    Ok(json) => ToolResult::text(json),
                    Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                },
                Err(e) => ToolResult::error(e),
            }
        }

        // ── serial_clear_counters ──────────────────────────────────────
        "serial_clear_counters" => {
            if let Err(e) = require_confirm(args, "serial_clear_counters") {
                return e;
            }
            let state = app.state::<SerialPortState>();
            match clear_serial_counters_inner(&state) {
                Ok(status) => match serde_json::to_string_pretty(&status) {
                    Ok(json) => ToolResult::text(json),
                    Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                },
                Err(e) => ToolResult::error(e),
            }
        }

        // ── debug_get_session_state ────────────────────────────────────
        "debug_get_session_state" => {
            let inspector = app.state::<DebugInspectorState>();
            // Sync target summary first (best-effort)
            crate::commands::inspector::sync_frame_after_control(app);
            let snapshot = inspector.snapshot();
            // Build a compact summary for the agent
            let timeline_summary: Vec<Value> = snapshot
                .timeline
                .iter()
                .rev()
                .take(20)
                .map(|e| {
                    json!({
                        "id": e.id,
                        "eventType": e.event_type,
                        "toolName": e.tool_name,
                        "summary": e.summary,
                        "success": e.success,
                        "file": e.file,
                        "line": e.line,
                    })
                })
                .collect();

            // Build a human-readable position summary for the agent
            let position_summary = if !snapshot.target.gdb_running {
                "GDB 未连接".to_string()
            } else if snapshot.target.target_state == "running" {
                "目标运行中".to_string()
            } else {
                let func_part = snapshot.target.current_function.as_deref().unwrap_or("");
                let file_part = snapshot.target.current_file.as_deref()
                    .and_then(|f| f.rsplit('/').next())
                    .unwrap_or("");
                let line_part = snapshot.target.current_line
                    .map(|l| format!(":{}", l))
                    .unwrap_or_default();
                let pc_part = snapshot.target.pc.as_deref()
                    .map(|p| format!(" ({})", p))
                    .unwrap_or_default();
                if !func_part.is_empty() {
                    format!("stopped · {}{}", func_part, line_part)
                } else if !file_part.is_empty() {
                    format!("stopped · {}{}", file_part, line_part)
                } else {
                    format!("stopped{}", pc_part)
                }
            };

            // Build recommendations for agent quick-decision
            let recommendations = build_recommendations(&snapshot, &position_summary);

            let result = json!({
                "target": {
                    "gdbRunning": snapshot.target.gdb_running,
                    "targetState": snapshot.target.target_state,
                    "connected": snapshot.target.connected,
                    "pc": snapshot.target.pc,
                    "currentFunction": snapshot.target.current_function,
                    "currentFile": snapshot.target.current_file,
                    "currentLine": snapshot.target.current_line,
                    "stopReason": snapshot.target.stop_reason,
                    "elfPath": snapshot.target.elf_path,
                    "positionSummary": position_summary,
                },
                "breakpointCount": snapshot.breakpoints.len(),
                "breakpoints": snapshot.breakpoints,
                "variableCount": snapshot.variables.len(),
                "variables": snapshot.variables,
                "timelineEventCount": snapshot.timeline.len(),
                "recentTimeline": timeline_summary,
                "currentSourceLocation": snapshot.current_source_location,
                "generatedAtMs": snapshot.generated_at_ms,
                "recommendations": recommendations,
            });
            match serde_json::to_string_pretty(&result) {
                Ok(json) => ToolResult::text(json),
                Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
            }
        }

        // ── debug_clear_session_timeline ───────────────────────────────
        "debug_clear_session_timeline" => {
            // Actual clear happens in update_side_state via record_mcp_tool_event.
            // Here we just confirm success.
            let result = json!({
                "success": true,
                "message": "Inspector timeline cleared"
            });
            match serde_json::to_string_pretty(&result) {
                Ok(json) => ToolResult::text(json),
                Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
            }
        }

        // ── debug_get_source_context ──────────────────────────────────
        "debug_get_source_context" => {
            const MAX_CONTEXT_LINES: usize = 100;
            const DEFAULT_CONTEXT_LINES: usize = 20;
            const MAX_CONTENT_BYTES: usize = 64 * 1024; // 64KB limit

            let inspector = app.state::<DebugInspectorState>();
            let context_lines = args
                .get("contextLines")
                .and_then(|v| v.as_u64())
                .map(|n| n.min(MAX_CONTEXT_LINES as u64) as usize)
                .unwrap_or(DEFAULT_CONTEXT_LINES);

            // Resolve file and line: from args or from current source location
            let file_arg = args.get("file").and_then(|v| v.as_str()).map(|s| s.to_string());
            let line_arg = args.get("line").and_then(|v| v.as_u64()).map(|n| n as u32);

            // Save original arg values for metadata (before they are consumed by the match)
            let file_arg_value: Option<String> = file_arg.clone();
            let line_arg_value: Option<u64> = args.get("line").and_then(|v| v.as_u64());
            let source_root = args.get("sourceRoot").and_then(|v| v.as_str()).map(|s| s.to_string());

            let (file, line) = match (file_arg, line_arg) {
                (Some(f), Some(l)) => (f, l),
                (Some(f), None) => {
                    // Use current line if available
                    let loc = inspector.current_source_location.lock().unwrap_or_else(|e| e.into_inner());
                    let l = loc.as_ref().filter(|l| l.file == f).map(|l| l.line).unwrap_or(1);
                    (f, l)
                }
                (None, Some(l)) => {
                    let loc = inspector.current_source_location.lock().unwrap_or_else(|e| e.into_inner());
                    match loc.as_ref() {
                        Some(loc) => (loc.file.clone(), l),
                        None => return ToolResult::error("No file specified and no current source location set".to_string()),
                    }
                }
                (None, None) => {
                    let loc = inspector.current_source_location.lock().unwrap_or_else(|e| e.into_inner());
                    match loc.as_ref() {
                        Some(loc) => (loc.file.clone(), loc.line),
                        None => {
                            // Fall back to target summary
                            let ts = inspector.target_summary.lock().unwrap_or_else(|e| e.into_inner());
                            match (&ts.current_file, ts.current_line) {
                                (Some(f), Some(l)) => (f.clone(), l),
                                _ => return ToolResult::error("No file/line specified and no current execution position available".to_string()),
                            }
                        }
                    }
                }
            };

            if file.is_empty() {
                return ToolResult::error("File path is empty".to_string());
            }

            // Reuse the existing path resolution from get_agent_debug_source
            let source_result = crate::commands::inspector::get_agent_debug_source(
                file.clone(),
                source_root,
            );

            if !source_result.exists || source_result.content.is_none() {
                let err_msg = source_result.error.unwrap_or_else(|| "File not found".to_string());
                let result = json!({
                    "file": file,
                    "line": line,
                    "exists": false,
                    "error": err_msg,
                });
                return match serde_json::to_string_pretty(&result) {
                    Ok(json) => ToolResult::text(json),
                    Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                };
            }

            let content = source_result.content.unwrap();
            let all_lines: Vec<&str> = content.lines().collect();
            let total_lines = all_lines.len();

            // Calculate line range (1-based line numbers)
            let target_line = (line as usize).max(1).min(total_lines.max(1));
            let half_ctx = context_lines / 2;
            let start_line = if target_line > half_ctx { target_line - half_ctx } else { 1 };
            let end_line = (start_line + context_lines - 1).min(total_lines);

            // Extract the snippet
            let snippet: String = all_lines
                .get((start_line - 1)..end_line)
                .map(|lines| lines.join("\n"))
                .unwrap_or_default();

            // Truncate if too large
            let (truncated, snippet) = if snippet.len() > MAX_CONTENT_BYTES {
                let truncated_bytes: Vec<u8> = snippet.bytes().take(MAX_CONTENT_BYTES).collect();
                let truncated_str = String::from_utf8_lossy(&truncated_bytes).to_string();
                (true, format!("{}...\n[truncated, {} bytes total]", truncated_str, snippet.len()))
            } else {
                (false, snippet)
            };

            // Calculate snippet line count
            let snippet_line_count = snippet.lines().count();

            let result = json!({
                // Legacy fields (backward compatible)
                "file": source_result.normalized_path,
                "line": line,
                "startLine": start_line,
                "endLine": end_line,
                "totalLines": total_lines,
                "contextLines": context_lines,
                "truncated": truncated,
                "snippet": snippet,
                // New metadata fields for agent clarity
                "requestedFile": file_arg_value,
                "requestedLine": line_arg_value,
                "resolvedPath": source_result.normalized_path,
                "lineCount": snippet_line_count,
            });
            match serde_json::to_string_pretty(&result) {
                Ok(json) => ToolResult::text(json),
                Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
            }
        }

        // ── debug_open_source_location ─────────────────────────────────
        "debug_open_source_location" => {
            let file = match extract_string_arg(args, "file") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let line = match args.get("line").and_then(|v| v.as_u64()) {
                Some(l) if l > 0 => l as u32,
                _ => return ToolResult::error("Missing or invalid 'line' (must be > 0)".to_string()),
            };
            if file.is_empty() {
                return ToolResult::error("'file' is empty".to_string());
            }

            // Update source location (actual update happens in update_side_state after this returns)
            let inspector = app.state::<DebugInspectorState>();
            inspector.update_source_location(&file, line, None, None);

            // Best-effort: focus the inspector window if it is already open.
            // Does NOT auto-create the window — user must open it manually from the menu.
            {
                use tauri::Manager;
                if let Some(win) = app.get_webview_window("inspector") {
                    let _ = win.show();
                    let _ = win.set_focus();
                }
            }

            let result = json!({
                "success": true,
                "file": file,
                "line": line,
                "message": format!("Source location updated to {}:{}", file, line),
            });
            match serde_json::to_string_pretty(&result) {
                Ok(json) => ToolResult::text(json),
                Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
            }
        }

        _ => ToolResult::error(format!("Unknown tool: {}", name)),
    }
}

// ── Recommendations builder ───────────────────────────────────────────────

/// Build a compact recommendations object for the agent to quickly decide the next action.
fn build_recommendations(
    snapshot: &crate::state::DebugInspectorStateSnapshot,
    position_summary: &str,
) -> Value {
    let gdb_running = snapshot.target.gdb_running;
    let target_state = snapshot.target.target_state.as_str();
    let connected = snapshot.target.connected;

    // Collect recent errors (last 5 failed timeline events)
    let recent_errors: Vec<Value> = snapshot
        .timeline
        .iter()
        .rev()
        .filter(|e| !e.success)
        .take(5)
        .map(|e| {
            json!({
                "toolName": e.tool_name,
                "summary": e.summary,
            })
        })
        .collect();

    // Build recommended next action based on state
    let (recommended_action, recommended_tool, recommended_args) = if !gdb_running {
        (
            "GDB is not running. Start GDB from OctoLink before using debug tools.",
            "get_gdb_status",
            json!({}),
        )
    } else if !connected {
        (
            "GDB is running but not connected to target. Check OpenOCD and GDB connection.",
            "get_openocd_status",
            json!({}),
        )
    } else if target_state == "running" {
        (
            "Target is running. Use target_interrupt to halt, then inspect variables or source.",
            "target_interrupt",
            json!({}),
        )
    } else if target_state == "stopped" {
        // Target is halted — suggest inspection
        if snapshot.current_source_location.is_some() {
            (
                "Target is stopped. Read variables at current location or step through code.",
                "gdb_evaluate_expressions",
                json!({ "expressions": ["<your_variable>"] }),
            )
        } else {
            (
                "Target is stopped. Get source context or read variables.",
                "debug_get_source_context",
                json!({}),
            )
        }
    } else {
        (
            "Check GDB and OpenOCD status to understand the current state.",
            "get_debug_context",
            json!({}),
        )
    };

    json!({
        "mcpReady": gdb_running && connected,
        "gdbRunning": gdb_running,
        "targetState": target_state,
        "currentLocation": position_summary,
        "recentErrors": recent_errors,
        "recommendedAction": recommended_action,
        "recommendedTool": recommended_tool,
        "recommendedArgs": recommended_args,
    })
}

// ── Private helpers (copied from commands/memory.rs) ───────────────────────

/// Validate a breakpoint ID: digits only, or dotted digits like "1.2".
fn is_valid_breakpoint_id(id: &str) -> bool {
    !id.is_empty()
        && id
            .split('.')
            .all(|part| !part.is_empty() && part.chars().all(|c| c.is_ascii_digit()))
}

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

/// Parse a hex string that may contain spaces, commas, and 0x prefixes.
/// Returns an error if the cleaned string contains non-hex characters or has an odd length.
fn parse_hex_data(raw: &str) -> Result<Vec<u8>, String> {
    let mut cleaned = String::new();
    for token in raw.split(|c: char| c.is_ascii_whitespace() || c == ',') {
        if token.is_empty() {
            continue;
        }
        cleaned.push_str(
            token
                .strip_prefix("0x")
                .or_else(|| token.strip_prefix("0X"))
                .unwrap_or(token),
        );
    }
    if cleaned.is_empty() {
        return Ok(Vec::new());
    }
    if !cleaned.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(format!(
            "Invalid hex data: non-hex characters found after cleanup. Cleaned string: '{}'",
            cleaned
        ));
    }
    if cleaned.len() % 2 != 0 {
        return Err(format!(
            "Invalid hex data: odd number of hex digits ({}) after cleanup.",
            cleaned.len()
        ));
    }
    Ok(hex_to_bytes(&cleaned))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_hex_data_mixed_format() {
        let result = parse_hex_data("0x01 02,0Xff").unwrap();
        assert_eq!(result, vec![1, 2, 255]);
    }

    #[test]
    fn parse_hex_data_rejects_odd_length() {
        assert!(parse_hex_data("0x012").is_err());
    }

    #[test]
    fn parse_hex_data_rejects_non_hex() {
        assert!(parse_hex_data("0xGG").is_err());
    }

    #[test]
    fn parse_hex_data_empty_is_ok() {
        assert_eq!(parse_hex_data("  ,  ").unwrap(), Vec::<u8>::new());
    }

    #[test]
    fn is_valid_breakpoint_id_accepts_digits() {
        assert!(is_valid_breakpoint_id("1"));
    }

    #[test]
    fn is_valid_breakpoint_id_accepts_dotted() {
        assert!(is_valid_breakpoint_id("1.2"));
    }

    #[test]
    fn is_valid_breakpoint_id_rejects_empty() {
        assert!(!is_valid_breakpoint_id(""));
    }

    #[test]
    fn is_valid_breakpoint_id_rejects_trailing_dot() {
        assert!(!is_valid_breakpoint_id("1."));
    }

    #[test]
    fn is_valid_breakpoint_id_rejects_alpha() {
        assert!(!is_valid_breakpoint_id("abc"));
    }

    // ── build_recommendations ──────────────────────────────────────────

    use crate::state::{
        DebugInspectorStateSnapshot, InspectorSourceLocation,
        InspectorTargetSummary, InspectorTimelineEntry,
    };

    fn make_snapshot(
        gdb_running: bool,
        target_state: &str,
        connected: bool,
        has_source_location: bool,
        recent_errors: Vec<(String, String)>,
    ) -> DebugInspectorStateSnapshot {
        let timeline: Vec<InspectorTimelineEntry> = recent_errors
            .into_iter()
            .enumerate()
            .map(|(i, (tool, summary))| InspectorTimelineEntry {
                id: i as u64,
                timestamp_ms: 1000 + i as u128,
                event_type: "mcp_tool_call".to_string(),
                tool_name: tool,
                summary,
                detail: None,
                success: false,
                file: None,
                line: None,
            })
            .collect();

        DebugInspectorStateSnapshot {
            target: InspectorTargetSummary {
                gdb_running,
                target_state: target_state.to_string(),
                connected,
                pc: Some("0x08001000".to_string()),
                current_function: Some("main".to_string()),
                current_file: Some("main.c".to_string()),
                current_line: Some(42),
                stop_reason: Some("breakpoint-hit".to_string()),
                elf_path: Some("/path/to/elf".to_string()),
            },
            breakpoints: Vec::new(),
            variables: Vec::new(),
            timeline,
            current_source_location: if has_source_location {
                Some(InspectorSourceLocation {
                    file: "main.c".to_string(),
                    line: 42,
                    function: Some("main".to_string()),
                    pc: Some("0x08001000".to_string()),
                    updated_at_ms: 1000,
                })
            } else {
                None
            },
            generated_at_ms: 2000,
        }
    }

    #[test]
    fn recommendations_gdb_not_running() {
        let snapshot = make_snapshot(false, "unknown", false, false, vec![]);
        let rec = build_recommendations(&snapshot, "GDB 未连接");
        assert_eq!(rec["mcpReady"], false);
        assert_eq!(rec["gdbRunning"], false);
        assert_eq!(rec["recommendedTool"], "get_gdb_status");
        assert!(rec["recommendedAction"].as_str().unwrap().contains("not running"));
    }

    #[test]
    fn recommendations_not_connected() {
        let snapshot = make_snapshot(true, "unknown", false, false, vec![]);
        let rec = build_recommendations(&snapshot, "stopped");
        assert_eq!(rec["mcpReady"], false);
        assert_eq!(rec["gdbRunning"], true);
        assert_eq!(rec["recommendedTool"], "get_openocd_status");
        assert!(rec["recommendedAction"].as_str().unwrap().contains("not connected"));
    }

    #[test]
    fn recommendations_target_running() {
        let snapshot = make_snapshot(true, "running", true, false, vec![]);
        let rec = build_recommendations(&snapshot, "目标运行中");
        assert_eq!(rec["mcpReady"], true);
        assert_eq!(rec["targetState"], "running");
        assert_eq!(rec["recommendedTool"], "target_interrupt");
        assert!(rec["recommendedAction"].as_str().unwrap().contains("interrupt"));
    }

    #[test]
    fn recommendations_target_stopped_with_source() {
        let snapshot = make_snapshot(true, "stopped", true, true, vec![]);
        let rec = build_recommendations(&snapshot, "stopped · main:42");
        assert_eq!(rec["mcpReady"], true);
        assert_eq!(rec["targetState"], "stopped");
        assert_eq!(rec["recommendedTool"], "gdb_evaluate_expressions");
        assert!(rec["recommendedAction"].as_str().unwrap().contains("stopped"));
    }

    #[test]
    fn recommendations_target_stopped_no_source() {
        let snapshot = make_snapshot(true, "stopped", true, false, vec![]);
        let rec = build_recommendations(&snapshot, "stopped · 0x08001000");
        assert_eq!(rec["recommendedTool"], "debug_get_source_context");
    }

    #[test]
    fn recommendations_with_recent_errors() {
        let errors = vec![
            ("gdb_evaluate_expression".to_string(), "FAIL gdb_evaluate_expression foo: timeout".to_string()),
            ("target_interrupt".to_string(), "FAIL target_interrupt: no response".to_string()),
        ];
        let snapshot = make_snapshot(true, "stopped", true, true, errors);
        let rec = build_recommendations(&snapshot, "stopped · main:42");
        let recent_errors = rec["recentErrors"].as_array().unwrap();
        assert_eq!(recent_errors.len(), 2);
        // Timeline is iterated in reverse (most recent first)
        assert_eq!(recent_errors[0]["toolName"], "target_interrupt");
        assert_eq!(recent_errors[1]["toolName"], "gdb_evaluate_expression");
    }

    #[test]
    fn recommendations_errors_limited_to_five() {
        let errors: Vec<(String, String)> = (0..10)
            .map(|i| (format!("tool_{}", i), format!("error {}", i)))
            .collect();
        let snapshot = make_snapshot(true, "stopped", true, true, errors);
        let rec = build_recommendations(&snapshot, "stopped · main:42");
        let recent_errors = rec["recentErrors"].as_array().unwrap();
        assert_eq!(recent_errors.len(), 5);
    }
}
