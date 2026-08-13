use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::json;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager};

use crate::gdb::mi::{send_gdb_mi_command_no_wait, send_gdb_mi_command_wait};
use crate::gdb::process::get_gdb_status_from_state;
use crate::gdb::target::target_state_has_async_confirmation;

use crate::state::{
    DebugInspectorState, GdbProcessState, InspectorBreakpointInfo, InspectorTargetSummary,
};
use crate::utils::mi::escape_mi_string;
use crate::utils::process::check_child_alive;

// ── Event Emission ──────────────────────────────────────────────────────

/// Payload for the state-changed event emitted to the inspector window.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectorStateChangedPayload {
    /// Which parts changed: "timeline", "breakpoints", "variables", "source_location", "target"
    pub changes: Vec<String>,
}

/// Emit a state-changed event to the inspector window (best-effort, never fails).
pub fn emit_state_changed(app: &AppHandle, changes: Vec<String>) {
    let payload = InspectorStateChangedPayload { changes };
    // Emit to all windows; the inspector window listens for this event.
    // Using emit (not emit_to) is simpler and the inspector window filters by event name.
    let _ = app.emit("agent_debug_inspector_state_changed", payload);
}

fn emit_octopet_status(app: &AppHandle, mood: &str, label: &str, ttl_ms: u64) {
    let _ = app.emit(
        "octopet-status",
        json!({
            "mood": mood,
            "label": label,
            "ttlMs": ttl_ms,
        }),
    );
}

// ── Source Read Result ───────────────────────────────────────────────────

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectorSourceReadResult {
    pub normalized_path: String,
    pub exists: bool,
    pub content: Option<String>,
    pub error: Option<String>,
}

// ── Tauri Commands ────────────────────────────────────────────────────────

#[tauri::command]
pub fn get_agent_debug_inspector_state(
    app: AppHandle,
) -> crate::state::DebugInspectorStateSnapshot {
    // Sync target summary from live GDB state before returning snapshot
    sync_target_summary(&app);
    let inspector = app.state::<DebugInspectorState>();
    inspector.snapshot()
}

#[tauri::command]
pub fn clear_agent_debug_inspector_timeline(app: AppHandle) {
    let inspector = app.state::<DebugInspectorState>();
    inspector.clear_timeline();
}

// ── Source File Listing ───────────────────────────────────────────────────

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceFileEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
}

/// List source files under a directory. Limits depth and count to avoid freezes.
/// Only includes common source file extensions and directories.
#[tauri::command]
pub fn list_source_files(dir: String, max_depth: Option<usize>) -> Vec<SourceFileEntry> {
    let root = Path::new(&dir);
    if !root.is_dir() {
        return vec![];
    }
    let depth = max_depth.unwrap_or(10).min(16);
    let mut entries = Vec::new();
    let mut count = 0u32;
    let max_count = 10000u32;
    collect_source_files(root, root, depth, 0, &mut entries, &mut count, max_count);
    entries.sort_by(|a, b| {
        // dirs first, then by name
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    entries
}

const SOURCE_EXTENSIONS: &[&str] = &[
    "c", "h", "cpp", "hpp", "cc", "cxx", "hxx", "s", "S", "asm", "ld", "lds", "rs", "py", "js",
    "ts", "tsx", "jsx", "json", "toml", "yaml", "yml", "md", "txt", "cfg", "ini", "mk", "makefile",
    "cmake",
];

fn is_source_file(name: &str) -> bool {
    if let Some(ext) = Path::new(name).extension().and_then(|e| e.to_str()) {
        SOURCE_EXTENSIONS
            .iter()
            .any(|se| se.eq_ignore_ascii_case(ext))
    } else {
        // Include Makefile, CMakeLists.txt etc.
        let lower = name.to_lowercase();
        lower == "makefile"
            || lower == "cmake"
            || lower == "cmakelists.txt"
            || lower == ".gitignore"
            || lower == ".clang-format"
    }
}

fn should_skip_dir(name: &str) -> bool {
    // Skip hidden dirs, build dirs, common non-source dirs
    let lower = name.to_lowercase();
    name.starts_with('.')
        || lower == "build"
        || lower == "node_modules"
        || lower == "target"
        || lower == "__pycache__"
        || lower == "debug"
        || lower == "release"
}

fn collect_source_files(
    root: &Path,
    dir: &Path,
    max_depth: usize,
    depth: usize,
    entries: &mut Vec<SourceFileEntry>,
    count: &mut u32,
    max_count: u32,
) {
    if depth > max_depth || *count >= max_count {
        return;
    }
    let read_dir = match std::fs::read_dir(dir) {
        Ok(rd) => rd,
        Err(_) => return,
    };
    for entry in read_dir {
        if *count >= max_count {
            break;
        }
        let entry = match entry {
            Ok(e) => e,
            Err(_) => continue,
        };
        let file_name = entry.file_name().to_string_lossy().to_string();
        let file_type = match entry.file_type() {
            Ok(ft) => ft,
            Err(_) => continue,
        };
        if file_type.is_dir() {
            if should_skip_dir(&file_name) {
                continue;
            }
            let full_path = entry.path();
            let rel = full_path.strip_prefix(root).unwrap_or(&full_path);
            entries.push(SourceFileEntry {
                name: file_name.clone(),
                path: rel.to_string_lossy().to_string(),
                is_dir: true,
            });
            *count += 1;
            collect_source_files(
                root,
                &full_path,
                max_depth,
                depth + 1,
                entries,
                count,
                max_count,
            );
        } else if file_type.is_file() && is_source_file(&file_name) {
            let full_path = entry.path();
            let rel = full_path.strip_prefix(root).unwrap_or(&full_path);
            entries.push(SourceFileEntry {
                name: file_name,
                path: rel.to_string_lossy().to_string(),
                is_dir: false,
            });
            *count += 1;
        }
    }
}

// ── Target Summary Sync ───────────────────────────────────────────────────

/// Read live GDB state and update the inspector's target summary.
fn sync_target_summary(app: &AppHandle) {
    let inspector = app.state::<DebugInspectorState>();
    let gdb_state = app.state::<GdbProcessState>();
    let gdb_status = get_gdb_status_from_state(&gdb_state);

    // Only use the last stop frame while the target is stopped. Once the target
    // resumes, stale stop reasons must not leak into the live target summary.
    let stop_reason_str = if gdb_status.target_state == "stopped" {
        gdb_status.last_stop_reason.clone().unwrap_or_default()
    } else {
        String::new()
    };
    let (pc, func, file, line) = parse_frame_from_stop_reason(&stop_reason_str);

    // Extract a clean stop reason (e.g. "breakpoint-hit" instead of the full raw MI string)
    let stop_reason_clean = if stop_reason_str.is_empty() {
        None
    } else {
        parse_stop_reason_summary(&stop_reason_str).or_else(|| Some(truncate(&stop_reason_str, 80)))
    };

    let summary = InspectorTargetSummary {
        gdb_running: gdb_status.running,
        target_state: gdb_status.target_state.clone(),
        connected: gdb_status.connected_to_target,
        pc: pc.clone(),
        current_function: func,
        current_file: file.clone(),
        current_line: line,
        stop_reason: stop_reason_clean.clone(),
        elf_path: gdb_status.elf_path.clone(),
    };
    inspector.update_target_summary(summary);

    // Breakpoint-hit timeline entries are recorded by the GDB stdout reader at
    // the moment the async *stopped record arrives. The snapshot sync path must
    // stay read-only; otherwise every UI refresh can duplicate the same hit.
}

/// Parse GDB/MI *stopped frame fields from a stop reason string.
/// Looks for patterns like:
///   frame={addr="0x08001234",func="main",file="main.c",line="42"}
fn parse_frame_from_stop_reason(
    raw: &str,
) -> (Option<String>, Option<String>, Option<String>, Option<u32>) {
    let pc = extract_mi_value(raw, "addr");
    let func = extract_mi_value(raw, "func");
    let file = extract_mi_value(raw, "file");
    let line = extract_mi_value(raw, "line").and_then(|s| s.parse::<u32>().ok());
    (pc, func, file, line)
}

/// Extract a quoted value for a key from a GDB/MI response string.
/// e.g. from `frame={addr="0x08001234",func="main"}` extract "main" for key "func".
fn extract_mi_value(raw: &str, key: &str) -> Option<String> {
    // Look for key="value" pattern
    let pattern = format!("{}=\"", key);
    if let Some(start) = raw.find(&pattern) {
        let value_start = start + pattern.len();
        if let Some(end) = raw[value_start..].find('"') {
            return Some(raw[value_start..value_start + end].to_string());
        }
    }
    None
}

// ── MCP Tool Event Recording Helpers ──────────────────────────────────────

/// Record an MCP tool call event in the inspector timeline.
/// Also updates breakpoints/variables when applicable.
/// This function MUST NOT fail — errors are silently ignored to avoid breaking tool execution.
pub fn record_mcp_tool_event(
    app: &AppHandle,
    tool_name: &str,
    args: &Value,
    result_json: &str,
    success: bool,
) {
    let inspector = match app.try_state::<DebugInspectorState>() {
        Some(s) => s,
        None => return,
    };

    let (event_type, summary, detail, file, line) =
        classify_tool_event(tool_name, args, result_json, success);
    emit_octopet_for_tool(app, &event_type, tool_name, &summary, success);

    inspector.record_event(
        &event_type,
        tool_name,
        &summary,
        detail,
        success,
        file,
        line,
    );

    // Update side-state based on tool type
    update_side_state(app, &inspector, tool_name, args, result_json, success);

    // Emit state-changed event to the inspector window
    let mut changes = vec!["timeline".to_string()];
    match tool_name {
        "gdb_set_breakpoint" | "gdb_delete_breakpoint" | "gdb_list_breakpoints" => {
            changes.push("breakpoints".to_string());
        }
        "gdb_evaluate_expression" | "write_gdb_variable" | "debug_write_and_verify" => {
            changes.push("variables".to_string());
        }
        "target_step" | "target_next" | "target_interrupt" | "target_continue"
        | "target_reset_halt" => {
            changes.push("target".to_string());
            changes.push("source_location".to_string());
        }
        "debug_open_source_location" => {
            changes.push("source_location".to_string());
        }
        "debug_clear_session_timeline" => {
            changes.clear();
            changes.push("timeline".to_string());
        }
        _ => {}
    }
    emit_state_changed(app, changes);
}

fn emit_octopet_for_tool(
    app: &AppHandle,
    event_type: &str,
    tool_name: &str,
    summary: &str,
    success: bool,
) {
    if !success {
        let failed_label = if summary.to_lowercase().contains("timeout") {
            "gdb timeout".to_string()
        } else {
            format!("{} failed", compact_tool_label(tool_name))
        };
        emit_octopet_status(app, "error", &failed_label, 4200);
        return;
    }
    let label = match tool_name {
        "target_step" => "step into",
        "target_next" => "step over",
        "target_finish" => "step out",
        "target_continue" => "continue target",
        "target_interrupt" => "pause target",
        "target_reset_halt" => "reset halt",
        "target_reset_run" => "reset run",
        "gdb_set_breakpoint" => "set breakpoint",
        "gdb_delete_breakpoint" => "delete breakpoint",
        "write_gdb_variable" => "write variable",
        "gdb_evaluate_expression" => "read variable",
        "gdb_evaluate_expressions" | "gdb_read_expressions_safe" => "read variables",
        "read_memory_u32" | "read_memory_bytes" => "read memory",
        "telemetry_start_capture" => "capturing telemetry",
        "telemetry_stop_capture" => "capture stopped",
        "telemetry_get_history" => "reading history",
        "telemetry_find_series" | "telemetry_suggest_series" => "finding telemetry",
        "tuning_write_and_observe" => "writing and observing",
        "tuning_step_response" => "analyzing response",
        "tuning_compare_before_after" => "comparing response",
        "get_mcp_session_health" => "checking health",
        "gdb_health_check" => "checking gdb",
        "serial_write" => "serial write",
        "serial_open" => "serial open",
        "serial_close" => "serial close",
        _ => match event_type {
            "breakpoint_hit" => "breakpoint hit",
            "target_step" => "debug step",
            "target_reset" => "target reset",
            "breakpoint_set" => "set breakpoint",
            "breakpoint_delete" => "delete breakpoint",
            "variable_write" => "write variable",
            "expression_eval" => "read variable",
            "memory_read" => "read memory",
            "telemetry_capture" => "capturing telemetry",
            "telemetry_read" => "watching telemetry",
            "tuning" => "analyzing response",
            "health" => "checking health",
            _ => "agent action",
        },
    };
    let mood = match event_type {
        "breakpoint_hit" => "breakpoint",
        "target_step" => "stepping",
        "target_reset" => "resetting",
        "breakpoint_set" | "breakpoint_delete" | "target_continue" | "target_interrupt" => {
            "debugging"
        }
        "variable_write" => "writing",
        "expression_eval" | "memory_read" => "reading",
        "telemetry_capture" => "receiving",
        "telemetry_read" => "reading",
        "tuning" => "writing",
        "health" => "mcp",
        "error" => "error",
        _ => "mcp",
    };
    let text = if event_type == "breakpoint_hit" {
        truncate(summary, 28)
    } else {
        label.to_string()
    };
    emit_octopet_status(app, mood, &text, 2600);
}

fn compact_tool_label(tool_name: &str) -> String {
    tool_name
        .trim_start_matches("target_")
        .trim_start_matches("gdb_")
        .replace('_', " ")
}

/// Classify the event type and build summary/detail from tool name, args, and result.
fn classify_tool_event(
    tool_name: &str,
    args: &Value,
    result_json: &str,
    success: bool,
) -> (String, String, Option<String>, Option<String>, Option<u32>) {
    match tool_name {
        // ── Breakpoint tools ──────────────────────────────────────────
        "gdb_set_breakpoint" => {
            let loc = args.get("location").and_then(|v| v.as_str()).unwrap_or("?");
            let (file, line) = parse_file_line(loc);
            if success {
                (
                    "breakpoint_set".to_string(),
                    format!("Set breakpoint @ {}", loc),
                    None,
                    file,
                    line,
                )
            } else {
                let err = extract_error_brief(result_json);
                (
                    "breakpoint_set".to_string(),
                    format!("FAIL gdb_set_breakpoint @ {}: {}", loc, truncate(&err, 60)),
                    Some(err),
                    file,
                    line,
                )
            }
        }
        "gdb_delete_breakpoint" => {
            let bp_id = args
                .get("breakpointId")
                .and_then(|v| v.as_str())
                .unwrap_or("?");
            if success {
                (
                    "breakpoint_delete".to_string(),
                    format!("Delete breakpoint #{}", bp_id),
                    None,
                    None,
                    None,
                )
            } else {
                let err = extract_error_brief(result_json);
                (
                    "breakpoint_delete".to_string(),
                    format!(
                        "FAIL gdb_delete_breakpoint #{}: {}",
                        bp_id,
                        truncate(&err, 60)
                    ),
                    Some(err),
                    None,
                    None,
                )
            }
        }
        "gdb_list_breakpoints" => {
            let summary = "List breakpoints".to_string();
            ("breakpoint_list".to_string(), summary, None, None, None)
        }

        // ── Target control tools ──────────────────────────────────────
        "target_continue" => (
            "target_continue".to_string(),
            "Continue".to_string(),
            None,
            None,
            None,
        ),
        "target_interrupt" => (
            "target_interrupt".to_string(),
            "Interrupt target".to_string(),
            None,
            None,
            None,
        ),
        "target_reset_halt" => (
            "target_reset".to_string(),
            "Reset and halt".to_string(),
            None,
            None,
            None,
        ),
        "target_reset_run" => (
            "target_reset".to_string(),
            "Reset and run".to_string(),
            None,
            None,
            None,
        ),

        // ── Stepping tools ────────────────────────────────────────────
        "target_step" => {
            let (file, line) = extract_frame_from_result(result_json);
            if success {
                if let Some((bp_num, func, bp_file, bp_line)) =
                    detect_breakpoint_from_result(result_json)
                {
                    let location = match (&bp_file, bp_line) {
                        (Some(f), Some(l)) => format!("{}:{}", f, l),
                        (Some(f), None) => f.clone(),
                        _ => "unknown".to_string(),
                    };
                    let summary = format!("Breakpoint hit #{} @ {}", bp_num, location);
                    let detail = func.map(|f| format!("Function: {}", f));
                    return (
                        "breakpoint_hit".to_string(),
                        summary,
                        detail,
                        bp_file.or(file),
                        bp_line.or(line),
                    );
                }
            }
            (
                "target_step".to_string(),
                "Step into".to_string(),
                None,
                file,
                line,
            )
        }
        "target_next" => {
            let (file, line) = extract_frame_from_result(result_json);
            if success {
                if let Some((bp_num, func, bp_file, bp_line)) =
                    detect_breakpoint_from_result(result_json)
                {
                    let location = match (&bp_file, bp_line) {
                        (Some(f), Some(l)) => format!("{}:{}", f, l),
                        (Some(f), None) => f.clone(),
                        _ => "unknown".to_string(),
                    };
                    let summary = format!("Breakpoint hit #{} @ {}", bp_num, location);
                    let detail = func.map(|f| format!("Function: {}", f));
                    return (
                        "breakpoint_hit".to_string(),
                        summary,
                        detail,
                        bp_file.or(file),
                        bp_line.or(line),
                    );
                }
            }
            (
                "target_step".to_string(),
                "Step over".to_string(),
                None,
                file,
                line,
            )
        }

        // ── Expression evaluation tools ───────────────────────────────
        "gdb_evaluate_expression" => {
            let expr = args
                .get("expression")
                .and_then(|v| v.as_str())
                .unwrap_or("?");
            if success {
                let val = extract_result_field(result_json, "value");
                (
                    "expression_eval".to_string(),
                    format!("Eval: {}", truncate(expr, 60)),
                    val.map(|v| format!("= {}", v)),
                    None,
                    None,
                )
            } else {
                let err = extract_error_brief(result_json);
                (
                    "expression_eval".to_string(),
                    format!(
                        "FAIL gdb_evaluate_expression {}: {}",
                        truncate(expr, 40),
                        truncate(&err, 50)
                    ),
                    Some(err),
                    None,
                    None,
                )
            }
        }
        "gdb_evaluate_expressions" => {
            let count = args
                .get("expressions")
                .and_then(|v| v.as_array())
                .map(|a| a.len())
                .unwrap_or(0);
            let summary = format!("Batch evaluate ({} expressions)", count);
            ("expression_eval".to_string(), summary, None, None, None)
        }
        "gdb_read_expressions_safe" => {
            let count = args
                .get("expressions")
                .and_then(|v| v.as_array())
                .map(|a| a.len())
                .unwrap_or(0);
            let summary = format!("Safe batch read ({} expressions)", count);
            ("expression_eval".to_string(), summary, None, None, None)
        }

        // ── Variable write ────────────────────────────────────────────
        "write_gdb_variable" => {
            let expr = args
                .get("expression")
                .and_then(|v| v.as_str())
                .unwrap_or("?");
            let val = args.get("value").and_then(|v| v.as_str()).unwrap_or("?");
            if success {
                (
                    "variable_write".to_string(),
                    format!("Write: {} = {}", truncate(expr, 40), truncate(val, 40)),
                    None,
                    None,
                    None,
                )
            } else {
                let err = extract_error_brief(result_json);
                (
                    "variable_write".to_string(),
                    format!(
                        "FAIL write_gdb_variable {}: {}",
                        truncate(expr, 30),
                        truncate(&err, 50)
                    ),
                    Some(err),
                    None,
                    None,
                )
            }
        }

        // ── Memory read ───────────────────────────────────────────────
        "read_memory_u32" | "read_memory_bytes" => {
            let addr = args.get("address").and_then(|v| v.as_str()).unwrap_or("?");
            if success {
                (
                    "memory_read".to_string(),
                    format!("Memory read @ {}", addr),
                    None,
                    None,
                    None,
                )
            } else {
                let err = extract_error_brief(result_json);
                (
                    "memory_read".to_string(),
                    format!("FAIL memory_read @ {}: {}", addr, truncate(&err, 50)),
                    Some(err),
                    None,
                    None,
                )
            }
        }

        // ── Raw MI command ────────────────────────────────────────────
        "gdb_send_mi_command" => {
            let cmd = args.get("command").and_then(|v| v.as_str()).unwrap_or("?");
            if success {
                (
                    "mcp_tool_call".to_string(),
                    format!("MI: {}", truncate(cmd, 80)),
                    None,
                    None,
                    None,
                )
            } else {
                let err = extract_error_brief(result_json);
                (
                    "mcp_tool_call".to_string(),
                    format!("FAIL gdb_send_mi_command: {}", truncate(&err, 60)),
                    Some(err),
                    None,
                    None,
                )
            }
        }

        // ── Status / read-only tools ──────────────────────────────────
        "get_backend_status"
        | "get_openocd_status"
        | "get_gdb_status"
        | "get_serial_status"
        | "list_serial_ports"
        | "get_offline_symbol_status"
        | "get_debug_context" => {
            let summary = format!("{}", tool_name);
            ("info".to_string(), summary, None, None, None)
        }

        // ── Serial tools ──────────────────────────────────────────────
        "serial_write" | "serial_open" | "serial_close" | "serial_clear_counters" => {
            let summary = format!("Serial: {}", tool_name);
            ("info".to_string(), summary, None, None, None)
        }

        // ── Debug Inspector high-level tools ─────────────────────────
        "telemetry_start_capture" => {
            let key = args.get("key").and_then(|v| v.as_str()).unwrap_or("auto");
            (
                "telemetry_capture".to_string(),
                format!("Capture telemetry: {}", truncate(key, 40)),
                None,
                None,
                None,
            )
        }
        "telemetry_stop_capture" => (
            "telemetry_capture".to_string(),
            "Stop telemetry capture".to_string(),
            None,
            None,
            None,
        ),
        "telemetry_get_history" => {
            let key = args.get("key").and_then(|v| v.as_str()).unwrap_or("auto");
            (
                "telemetry_read".to_string(),
                format!("Read telemetry history: {}", truncate(key, 40)),
                None,
                None,
                None,
            )
        }
        "telemetry_find_series" | "telemetry_suggest_series" => {
            let query = args.get("query").and_then(|v| v.as_str()).unwrap_or("");
            (
                "telemetry_read".to_string(),
                format!("Find telemetry: {}", truncate(query, 40)),
                None,
                None,
                None,
            )
        }
        "tuning_write_and_observe" => {
            let expr = args
                .get("expression")
                .and_then(|v| v.as_str())
                .unwrap_or("variable");
            (
                "tuning".to_string(),
                format!("Tune write+observe: {}", truncate(expr, 40)),
                None,
                None,
                None,
            )
        }
        "tuning_step_response" => (
            "tuning".to_string(),
            "Analyze step response".to_string(),
            None,
            None,
            None,
        ),
        "tuning_compare_before_after" => (
            "tuning".to_string(),
            "Compare tuning response".to_string(),
            None,
            None,
            None,
        ),
        "get_mcp_session_health" | "get_mcp_permission_policy" | "gdb_health_check" => (
            "health".to_string(),
            format!("Health: {}", tool_name),
            None,
            None,
            None,
        ),

        "debug_get_session_state" => (
            "info".to_string(),
            "Get Inspector session state".to_string(),
            None,
            None,
            None,
        ),
        "debug_clear_session_timeline" => (
            "info".to_string(),
            "Clear Inspector timeline".to_string(),
            None,
            None,
            None,
        ),
        "debug_get_source_context" => {
            let file = args.get("file").and_then(|v| v.as_str()).unwrap_or("");
            let line = args.get("line").and_then(|v| v.as_u64()).unwrap_or(0);
            let summary = if file.is_empty() {
                "Get source context (current location)".to_string()
            } else {
                format!("Get source context: {}:{}", file, line)
            };
            ("info".to_string(), summary, None, None, None)
        }
        "debug_open_source_location" => {
            let file = args.get("file").and_then(|v| v.as_str()).unwrap_or("?");
            let line = args.get("line").and_then(|v| v.as_u64()).unwrap_or(0);
            let (f, l) = parse_file_line(file);
            let display_file = f.as_deref().unwrap_or(file);
            let summary = format!("Open source: {}:{}", display_file, line);
            (
                "info".to_string(),
                summary,
                None,
                f,
                l.or(Some(line as u32)),
            )
        }

        // ── Fallback ──────────────────────────────────────────────────
        _ => {
            let summary = format!("Tool call: {}", tool_name);
            ("mcp_tool_call".to_string(), summary, None, None, None)
        }
    }
}

/// Update breakpoints / variables based on tool execution.
fn update_side_state(
    app: &AppHandle,
    inspector: &DebugInspectorState,
    tool_name: &str,
    args: &Value,
    result_json: &str,
    success: bool,
) {
    match tool_name {
        "gdb_set_breakpoint" | "gdb_delete_breakpoint" | "gdb_list_breakpoints" => {
            // After any breakpoint change, refresh the breakpoint list
            refresh_breakpoints_from_gdb(app, inspector);
        }
        "gdb_evaluate_expression" => {
            if success {
                if let Some(expr) = args.get("expression").and_then(|v| v.as_str()) {
                    let val = extract_result_field(result_json, "value");
                    let err = extract_result_field(result_json, "error");
                    inspector.upsert_variable(expr, val, err);
                }
            }
        }
        "write_gdb_variable" | "debug_write_and_verify" => {
            if let Some(expr) = args.get("expression").and_then(|v| v.as_str()) {
                if success {
                    // Read back value is in the result
                    let read_back = extract_result_field(result_json, "readBackValue");
                    inspector.upsert_variable(expr, read_back, None);
                }
            }
        }
        // After stepping/interrupt/continue/reset_halt, try to sync frame info from GDB
        "target_step" | "target_next" | "target_interrupt" | "target_continue"
        | "target_reset_halt" => {
            sync_frame_after_control(app);
        }
        "debug_open_source_location" => {
            // Update current source location from args
            let file = args.get("file").and_then(|v| v.as_str()).unwrap_or("");
            let line = args.get("line").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
            if !file.is_empty() && line > 0 {
                inspector.update_source_location(file, line, None, None);
            }
        }
        "debug_clear_session_timeline" => {
            inspector.clear_timeline();
        }
        _ => {}
    }
}

/// Attempt to refresh breakpoints by querying GDB's `-break-list` MI command.
/// This is a best-effort operation; failure is silently ignored.
fn refresh_breakpoints_from_gdb(app: &AppHandle, inspector: &DebugInspectorState) {
    let gdb_state = match app.try_state::<GdbProcessState>() {
        Some(s) => s,
        None => return,
    };

    // Quick check: is GDB running?
    {
        let mut guard = match gdb_state.child.lock() {
            Ok(g) => g,
            Err(_) => return,
        };
        if let Some(child) = guard.as_mut() {
            if !crate::utils::process::check_child_alive(child) {
                return;
            }
        } else {
            return;
        }
    }

    // Try to get the command lock (non-blocking attempt; skip if busy)
    let _lock = match gdb_state.command_lock.try_lock() {
        Ok(g) => g,
        Err(_) => return, // GDB is busy; skip refresh
    };

    match crate::gdb::mi::send_gdb_mi_command_wait(
        "-break-list",
        2000,
        &gdb_state,
        Some(app),
        false,
    ) {
        Ok((_token, raw)) => {
            let bps = parse_breakpoints_from_mi(&raw);
            inspector.update_breakpoints(bps);
        }
        Err(_) => {
            // Silently ignore — breakpoint list is best-effort
        }
    }
}

/// Parse breakpoint entries from a GDB/MI `-break-list` response.
/// The response contains `bkpt={...}` entries.
fn parse_breakpoints_from_mi(raw: &str) -> Vec<InspectorBreakpointInfo> {
    let mut bps = Vec::new();

    // Find all `bkpt={` blocks
    let mut search_start = 0;
    while let Some(bkpt_start) = raw[search_start..].find("bkpt={") {
        let absolute_start = search_start + bkpt_start;
        // Find matching closing brace
        let mut depth = 0;
        let mut end = absolute_start;
        for (i, ch) in raw[absolute_start..].char_indices() {
            match ch {
                '{' => depth += 1,
                '}' => {
                    depth -= 1;
                    if depth == 0 {
                        end = absolute_start + i + 1;
                        break;
                    }
                }
                _ => {}
            }
        }
        if depth != 0 {
            break; // malformed
        }

        let block = &raw[absolute_start..end];
        let bp = parse_single_breakpoint(block);
        bps.push(bp);
        search_start = end;
    }

    bps
}

/// Parse a single `bkpt={...}` block into an InspectorBreakpointInfo.
fn parse_single_breakpoint(block: &str) -> InspectorBreakpointInfo {
    let id = extract_mi_value(block, "number").unwrap_or_else(|| "?".to_string());
    let bp_type = extract_mi_value(block, "type").unwrap_or_else(|| "breakpoint".to_string());
    let enabled = extract_mi_value(block, "enabled")
        .map(|v| v == "y")
        .unwrap_or(true);
    let address = extract_mi_value(block, "addr");
    let function = extract_mi_value(block, "func");
    let file = extract_mi_value(block, "file");
    let line = extract_mi_value(block, "line").and_then(|s| s.parse::<u32>().ok());
    let condition = extract_mi_value(block, "cond");
    let hit_count = extract_mi_value(block, "times")
        .and_then(|s| s.parse::<u32>().ok())
        .unwrap_or(0);

    InspectorBreakpointInfo {
        id,
        bp_type,
        enabled,
        address,
        function,
        file,
        line,
        condition,
        hit_count,
    }
}

// ── Utility helpers ───────────────────────────────────────────────────────

/// Parse `file:line` from a location string like "main.c:42" or "main".
fn parse_file_line(location: &str) -> (Option<String>, Option<u32>) {
    if let Some(colon_pos) = location.rfind(':') {
        let file_part = &location[..colon_pos];
        let line_part = &location[colon_pos + 1..];
        if let Ok(line_num) = line_part.parse::<u32>() {
            return (Some(file_part.to_string()), Some(line_num));
        }
    }
    (None, None)
}

/// Try to extract a file/line from a GDB/MI result JSON string.
fn extract_frame_from_result(result_json: &str) -> (Option<String>, Option<u32>) {
    // Look for frame info in the result
    let file =
        extract_result_field(result_json, "file").or_else(|| extract_mi_value(result_json, "file"));
    let line = extract_result_field(result_json, "line")
        .or_else(|| extract_mi_value(result_json, "line"))
        .and_then(|s| s.parse::<u32>().ok());
    (file, line)
}

/// Detect a breakpoint-hit from a tool result JSON that contains `rawResponse`.
/// Parses the raw GDB/MI response for `reason="breakpoint-hit"` and extracts the
/// breakpoint number plus frame info. Returns (bp_number, function, file, line).
fn detect_breakpoint_from_result(
    result_json: &str,
) -> Option<(String, Option<String>, Option<String>, Option<u32>)> {
    let v: Value = serde_json::from_str(result_json).ok()?;
    let raw = v.get("rawResponse")?.as_str()?;
    if !raw.contains("reason=\"breakpoint-hit\"") {
        return None;
    }
    let bp_num = extract_mi_value(raw, "bkptno").unwrap_or_else(|| "?".to_string());
    let (_, func, file, line) = parse_frame_from_stop_reason(raw);
    Some((bp_num, func, file, line))
}

/// Parse a human-readable stop reason from a raw GDB/MI `*stopped` record.
/// e.g. `*stopped,reason="breakpoint-hit",...` → "breakpoint-hit"
fn parse_stop_reason_summary(raw: &str) -> Option<String> {
    extract_mi_value(raw, "reason")
}

/// Extract a brief error message from a tool result JSON.
/// Tries "error" field first, then "message", then "warning".
/// Returns "unknown error" if nothing found.
fn extract_error_brief(json_str: &str) -> String {
    extract_result_field(json_str, "error")
        .or_else(|| extract_result_field(json_str, "message"))
        .or_else(|| extract_result_field(json_str, "warning"))
        .unwrap_or_else(|| "unknown error".to_string())
}

/// Extract a field value from a JSON string (best-effort, won't panic).
fn extract_result_field(json_str: &str, key: &str) -> Option<String> {
    let pattern = format!("\"{}\":", key);
    if let Some(start) = json_str.find(&pattern) {
        let after_key = &json_str[start + pattern.len()..];
        let trimmed = after_key.trim_start();
        if trimmed.starts_with('"') {
            // String value
            let value_start = 1;
            if let Some(end) = trimmed[value_start..].find('"') {
                return Some(trimmed[value_start..value_start + end].to_string());
            }
        } else if trimmed.starts_with("null") {
            return None;
        } else {
            // Non-string value (number, bool)
            let end = trimmed
                .find(|c: char| c == ',' || c == '}' || c == '\n' || c == ' ')
                .unwrap_or(trimmed.len());
            return Some(trimmed[..end].to_string());
        }
    }
    None
}

fn truncate(s: &str, max_len: usize) -> String {
    if s.len() <= max_len {
        s.to_string()
    } else {
        // Find a valid UTF-8 char boundary at or before max_len
        let mut end = max_len;
        while end > 0 && !s.is_char_boundary(end) {
            end -= 1;
        }
        format!("{}…", &s[..end])
    }
}

// ── Frame Sync (best-effort after step/interrupt) ────────────────────────

/// After a stepping or interrupt command, try to query GDB for the current frame
/// and update the inspector's target summary and current source location.
/// This is best-effort; failure is silently ignored so it never blocks the tool response.
pub fn sync_frame_after_control(app: &AppHandle) {
    let inspector = match app.try_state::<DebugInspectorState>() {
        Some(s) => s,
        None => return,
    };
    let gdb_state = match app.try_state::<GdbProcessState>() {
        Some(s) => s,
        None => return,
    };

    // Quick check: is GDB running and target stopped?
    {
        let mut guard = match gdb_state.child.lock() {
            Ok(g) => g,
            Err(_) => return,
        };
        if let Some(child) = guard.as_mut() {
            if !crate::utils::process::check_child_alive(child) {
                return;
            }
        } else {
            return;
        }
    }
    if !target_state_has_async_confirmation(&gdb_state, "stopped", "gdb_async_stopped") {
        return;
    }

    // Try to get the command lock (non-blocking; skip if busy)
    let _lock = match gdb_state.command_lock.try_lock() {
        Ok(g) => g,
        Err(_) => return,
    };

    // Send -stack-info-frame to get current frame
    match crate::gdb::mi::send_gdb_mi_command_wait(
        "-stack-info-frame",
        1500,
        &gdb_state,
        Some(app),
        false,
    ) {
        Ok((_token, raw)) => {
            if raw.contains("^done") {
                let pc = extract_mi_value(&raw, "addr");
                let func = extract_mi_value(&raw, "func");
                let file = extract_mi_value(&raw, "file");
                let line = extract_mi_value(&raw, "line").and_then(|s| s.parse::<u32>().ok());

                // Update target summary with fresh frame info
                let mut summary = inspector
                    .target_summary
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                if pc.is_some() {
                    summary.pc = pc.clone();
                }
                if func.is_some() {
                    summary.current_function = func.clone();
                }
                if file.is_some() {
                    summary.current_file = file.clone();
                }
                if line.is_some() {
                    summary.current_line = line;
                }

                // Update current source location
                if let (Some(f), Some(l)) = (file, line) {
                    drop(summary); // release lock before calling update_source_location
                    inspector.update_source_location(&f, l, func, pc);
                }

                // Emit state-changed event for target + source_location updates
                emit_state_changed(
                    app,
                    vec!["target".to_string(), "source_location".to_string()],
                );
            }
        }
        Err(_) => {
            // Silently ignore — frame sync is best-effort
        }
    }
}

// ── Inspector Debug Command Result Types ─────────────────────────────────

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectorBpResult {
    pub success: bool,
    pub breakpoint_id: Option<String>,
    pub file: Option<String>,
    pub line: Option<u32>,
    pub message: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectorStepResult {
    pub success: bool,
    pub file: Option<String>,
    pub line: Option<u32>,
    pub function: Option<String>,
    pub message: String,
}

// ── Normalize path for breakpoint dedup comparison ────────────────────────

fn normalize_file_path_for_compare(path: &str) -> String {
    let lower = path.to_lowercase();
    let fwd = lower.replace('\\', "/");
    let stripped = fwd.strip_prefix("./").unwrap_or(&fwd);
    stripped.trim_end_matches('/').to_string()
}

fn breakpoint_paths_match(left: &str, right: &str) -> bool {
    let left = normalize_file_path_for_compare(left);
    let right = normalize_file_path_for_compare(right);
    left == right
        || left.ends_with(&format!("/{}", right))
        || right.ends_with(&format!("/{}", left))
}

// ── Inner helpers that assume command_lock is already held ────────────────

/// Refresh breakpoints from GDB. Caller MUST hold command_lock.
fn refresh_breakpoints_inner(
    app: &AppHandle,
    inspector: &DebugInspectorState,
    gdb_state: &GdbProcessState,
) {
    match send_gdb_mi_command_wait("-break-list", 2000, gdb_state, Some(app), false) {
        Ok((_token, raw)) => {
            let bps = parse_breakpoints_from_mi(&raw);
            inspector.update_breakpoints(bps);
        }
        Err(_) => {}
    }
}

/// Sync frame after control. Caller MUST hold command_lock.
fn sync_frame_after_control_inner(app: &AppHandle, gdb_state: &GdbProcessState) {
    let inspector = match app.try_state::<DebugInspectorState>() {
        Some(s) => s,
        None => return,
    };
    {
        let ts = gdb_state
            .target_state
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        if ts != "stopped" {
            return;
        }
    }
    match send_gdb_mi_command_wait("-stack-info-frame", 1500, gdb_state, Some(app), false) {
        Ok((_token, raw)) => {
            if raw.contains("^done") {
                let frame_block = extract_mi_value(&raw, "frame").unwrap_or_default();
                let pc = extract_mi_value(&frame_block, "addr");
                let func = extract_mi_value(&frame_block, "func");
                let file = extract_mi_value(&frame_block, "file");
                let line =
                    extract_mi_value(&frame_block, "line").and_then(|s| s.parse::<u32>().ok());

                let mut summary = inspector
                    .target_summary
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                if pc.is_some() {
                    summary.pc = pc.clone();
                }
                if func.is_some() {
                    summary.current_function = func.clone();
                }
                if file.is_some() {
                    summary.current_file = file.clone();
                }
                if line.is_some() {
                    summary.current_line = line;
                }

                if let (Some(f), Some(l)) = (file, line) {
                    drop(summary);
                    inspector.update_source_location(&f, l, func, pc);
                }
                emit_state_changed(
                    app,
                    vec!["target".to_string(), "source_location".to_string()],
                );
            }
        }
        Err(_) => {}
    }
}

/// Cortex-Debug-style stepping: return as soon as GDB accepts the command and
/// reports ^running. The subsequent *stopped async record updates Inspector
/// source location/timeline from the stdout reader.
fn start_step_command(
    app: &AppHandle,
    gdb_state: &GdbProcessState,
    mi_command: &str,
    timeout_ms: u64,
) -> InspectorStepResult {
    let action_name = match mi_command {
        "-exec-step" => "Step Into",
        "-exec-next" => "Step Over",
        "-exec-finish" => "Step Out",
        _ => mi_command,
    };

    match send_gdb_mi_command_wait(mi_command, timeout_ms, gdb_state, Some(app), false) {
        Ok((_token, raw)) => {
            let started = raw.contains("^running") || raw.contains("*running");
            if !started {
                return InspectorStepResult {
                    success: false,
                    file: None,
                    line: None,
                    function: None,
                    message: format!("GDB rejected {}: {}", action_name, truncate(&raw, 120)),
                };
            }
            // The stdout reader is the sole owner of execution-state updates;
            // this command response only proves that GDB accepted the step.
        }
        Err(e) => {
            return InspectorStepResult {
                success: false,
                file: None,
                line: None,
                function: None,
                message: format!("{} failed to start: {}", action_name, e),
            };
        }
    }

    emit_state_changed(app, vec!["target".to_string(), "timeline".to_string()]);

    InspectorStepResult {
        success: true,
        file: None,
        line: None,
        function: None,
        message: format!("{} started; waiting for target stop event", action_name),
    }
}

// ── Inspector Debug Tauri Commands ───────────────────────────────────────

#[tauri::command]
pub fn inspector_set_breakpoint(app: AppHandle, location: String) -> InspectorBpResult {
    let inspector = match app.try_state::<DebugInspectorState>() {
        Some(s) => s,
        None => {
            return InspectorBpResult {
                success: false,
                breakpoint_id: None,
                file: None,
                line: None,
                message: "Inspector state not available".to_string(),
            }
        }
    };
    let gdb_state = match app.try_state::<GdbProcessState>() {
        Some(s) => s,
        None => {
            return InspectorBpResult {
                success: false,
                breakpoint_id: None,
                file: None,
                line: None,
                message: "GDB state not available".to_string(),
            }
        }
    };

    // Acquire command lock
    let _lock = match gdb_state.command_lock.lock() {
        Ok(g) => g,
        Err(e) => {
            return InspectorBpResult {
                success: false,
                breakpoint_id: None,
                file: None,
                line: None,
                message: format!("Failed to acquire lock: {}", e),
            }
        }
    };

    // Check GDB alive
    {
        let mut guard = match gdb_state.child.lock() {
            Ok(g) => g,
            Err(e) => {
                return InspectorBpResult {
                    success: false,
                    breakpoint_id: None,
                    file: None,
                    line: None,
                    message: format!("Lock error: {}", e),
                }
            }
        };
        if let Some(child) = guard.as_mut() {
            if !check_child_alive(child) {
                return InspectorBpResult {
                    success: false,
                    breakpoint_id: None,
                    file: None,
                    line: None,
                    message: "GDB is not running".to_string(),
                };
            }
        } else {
            return InspectorBpResult {
                success: false,
                breakpoint_id: None,
                file: None,
                line: None,
                message: "GDB is not running".to_string(),
            };
        }
    }

    // Parse target file:line from location for dedup check
    let (target_file, target_line) = parse_file_line(&location);
    let target_state = gdb_state
        .target_state
        .lock()
        .map(|g| g.clone())
        .unwrap_or_else(|_| "unknown".to_string());

    if target_state == "running" {
        let escaped_location = escape_mi_string(&location);
        let command_body = format!("-break-insert \"{}\"", escaped_location);
        match crate::gdb::mi::send_gdb_mi_command_no_wait(
            &command_body,
            &gdb_state,
            Some(&app),
            false,
        ) {
            Ok(()) => {
                let pending_id = format!("pending:{}", crate::utils::time::timestamp_ms());
                {
                    let mut bps = inspector
                        .breakpoints
                        .lock()
                        .unwrap_or_else(|e| e.into_inner());
                    let already_present = bps.iter().any(|bp| {
                        if let (Some(bp_file), Some(bp_line), Some(tf), Some(tl)) =
                            (&bp.file, bp.line, &target_file, target_line)
                        {
                            breakpoint_paths_match(bp_file, tf) && bp_line == tl
                        } else {
                            false
                        }
                    });
                    if !already_present {
                        bps.push(InspectorBreakpointInfo {
                            id: pending_id.clone(),
                            bp_type: "pending".to_string(),
                            enabled: true,
                            address: None,
                            function: None,
                            file: target_file.clone(),
                            line: target_line,
                            condition: None,
                            hit_count: 0,
                        });
                    }
                }
                let summary = format!("Queued breakpoint @ {}", location);
                let _ = inspector.record_event(
                    "breakpoint_set",
                    "inspector_set_breakpoint",
                    &summary,
                    Some("Target is running; breakpoint command was sent asynchronously and will be confirmed on the next breakpoint refresh.".to_string()),
                    true,
                    target_file.clone(),
                    target_line,
                );
                emit_state_changed(
                    &app,
                    vec!["timeline".to_string(), "breakpoints".to_string()],
                );
                return InspectorBpResult {
                    success: true,
                    breakpoint_id: Some(pending_id),
                    file: target_file,
                    line: target_line,
                    message: summary,
                };
            }
            Err(e) => {
                let _ = inspector.record_event(
                    "breakpoint_set",
                    "inspector_set_breakpoint",
                    &format!("FAIL queue breakpoint @ {}: {}", location, truncate(&e, 60)),
                    Some(e.clone()),
                    false,
                    target_file.clone(),
                    target_line,
                );
                emit_state_changed(
                    &app,
                    vec!["timeline".to_string(), "breakpoints".to_string()],
                );
                return InspectorBpResult {
                    success: false,
                    breakpoint_id: None,
                    file: target_file,
                    line: target_line,
                    message: format!("GDB error: {}", e),
                };
            }
        }
    }

    // Dedup: check existing breakpoints
    match send_gdb_mi_command_wait("-break-list", 2000, &gdb_state, Some(&app), false) {
        Ok((_token, raw)) => {
            let existing_bps = parse_breakpoints_from_mi(&raw);
            let mut dup_found = false;
            let mut dup_id = String::new();
            let mut dup_file = String::new();
            let mut dup_line = 0u32;
            for bp in &existing_bps {
                if !bp.enabled {
                    continue;
                }
                if let (Some(bp_file), Some(bp_line)) = (&bp.file, bp.line) {
                    if let (Some(ref tf), Some(tl)) = (&target_file, target_line) {
                        if breakpoint_paths_match(bp_file, tf) && bp_line == tl {
                            dup_found = true;
                            dup_id = bp.id.clone();
                            dup_file = tf.clone();
                            dup_line = tl;
                            break;
                        }
                    }
                }
            }
            if dup_found {
                // Already exists — update inspector state and return success
                inspector.update_breakpoints(existing_bps);
                let _ = inspector.record_event(
                    "breakpoint_set",
                    "inspector_set_breakpoint",
                    &format!(
                        "Breakpoint already exists #{} @ {}:{}",
                        dup_id, dup_file, dup_line
                    ),
                    None,
                    true,
                    Some(dup_file.clone()),
                    Some(dup_line),
                );
                emit_state_changed(
                    &app,
                    vec!["timeline".to_string(), "breakpoints".to_string()],
                );
                return InspectorBpResult {
                    success: true,
                    breakpoint_id: Some(dup_id.clone()),
                    file: Some(dup_file.clone()),
                    line: Some(dup_line),
                    message: format!(
                        "Breakpoint already set #{} @ {}:{}",
                        dup_id, dup_file, dup_line
                    ),
                };
            }
        }
        Err(_) => {
            // Can't list — proceed with insert anyway
        }
    }

    // Insert breakpoint
    let escaped_location = escape_mi_string(&location);
    let command_body = format!("-break-insert \"{}\"", escaped_location);
    match send_gdb_mi_command_wait(&command_body, 3000, &gdb_state, Some(&app), false) {
        Ok((_token, raw)) => {
            let success = raw.contains("^done");
            if success {
                // Parse breakpoint info from the insert result
                let bp_id = extract_breakpoint_id_from_insert(&raw);
                let (file, line) = extract_frame_from_result(&raw);
                let actual_file = file.or(target_file.clone());
                let actual_line = line.or(target_line);

                // Refresh full breakpoint list
                refresh_breakpoints_inner(&app, &inspector, &gdb_state);

                let summary = match (&bp_id, &actual_file, actual_line) {
                    (Some(id), Some(f), Some(l)) => format!("Set breakpoint #{} @ {}:{}", id, f, l),
                    (Some(id), _, _) => format!("Set breakpoint #{}", id),
                    _ => format!("Set breakpoint @ {}", location),
                };
                let _ = inspector.record_event(
                    "breakpoint_set",
                    "inspector_set_breakpoint",
                    &summary,
                    None,
                    true,
                    actual_file.clone(),
                    actual_line,
                );
                emit_state_changed(
                    &app,
                    vec!["timeline".to_string(), "breakpoints".to_string()],
                );

                InspectorBpResult {
                    success: true,
                    breakpoint_id: bp_id,
                    file: actual_file,
                    line: actual_line,
                    message: summary,
                }
            } else {
                let err = extract_error_brief(&raw);
                let _ = inspector.record_event(
                    "breakpoint_set",
                    "inspector_set_breakpoint",
                    &format!("FAIL set breakpoint @ {}: {}", location, truncate(&err, 60)),
                    Some(err.clone()),
                    false,
                    target_file.clone(),
                    target_line,
                );
                emit_state_changed(
                    &app,
                    vec!["timeline".to_string(), "breakpoints".to_string()],
                );
                InspectorBpResult {
                    success: false,
                    breakpoint_id: None,
                    file: target_file,
                    line: target_line,
                    message: format!("Failed to set breakpoint: {}", truncate(&err, 120)),
                }
            }
        }
        Err(e) => {
            let _ = inspector.record_event(
                "breakpoint_set",
                "inspector_set_breakpoint",
                &format!("FAIL set breakpoint @ {}: {}", location, truncate(&e, 60)),
                Some(e.clone()),
                false,
                target_file.clone(),
                target_line,
            );
            emit_state_changed(
                &app,
                vec!["timeline".to_string(), "breakpoints".to_string()],
            );
            InspectorBpResult {
                success: false,
                breakpoint_id: None,
                file: target_file,
                line: target_line,
                message: format!("GDB error: {}", e),
            }
        }
    }
}

#[tauri::command]
pub fn inspector_delete_breakpoint(app: AppHandle, id: String) -> InspectorBpResult {
    let inspector = match app.try_state::<DebugInspectorState>() {
        Some(s) => s,
        None => {
            return InspectorBpResult {
                success: false,
                breakpoint_id: None,
                file: None,
                line: None,
                message: "Inspector state not available".to_string(),
            }
        }
    };
    let gdb_state = match app.try_state::<GdbProcessState>() {
        Some(s) => s,
        None => {
            return InspectorBpResult {
                success: false,
                breakpoint_id: None,
                file: None,
                line: None,
                message: "GDB state not available".to_string(),
            }
        }
    };

    let _lock = match gdb_state.command_lock.lock() {
        Ok(g) => g,
        Err(e) => {
            return InspectorBpResult {
                success: false,
                breakpoint_id: None,
                file: None,
                line: None,
                message: format!("Failed to acquire lock: {}", e),
            }
        }
    };
    {
        let mut guard = match gdb_state.child.lock() {
            Ok(g) => g,
            Err(e) => {
                return InspectorBpResult {
                    success: false,
                    breakpoint_id: None,
                    file: None,
                    line: None,
                    message: format!("Lock error: {}", e),
                }
            }
        };
        if let Some(child) = guard.as_mut() {
            if !check_child_alive(child) {
                return InspectorBpResult {
                    success: false,
                    breakpoint_id: None,
                    file: None,
                    line: None,
                    message: "GDB is not running".to_string(),
                };
            }
        } else {
            return InspectorBpResult {
                success: false,
                breakpoint_id: None,
                file: None,
                line: None,
                message: "GDB is not running".to_string(),
            };
        }
    }

    let command_body = format!("-break-delete {}", id);
    let target_state = gdb_state
        .target_state
        .lock()
        .map(|g| g.clone())
        .unwrap_or_else(|_| "unknown".to_string());
    if target_state == "running" {
        return match send_gdb_mi_command_no_wait(&command_body, &gdb_state, Some(&app), false) {
            Ok(()) => {
                {
                    let mut bps = inspector
                        .breakpoints
                        .lock()
                        .unwrap_or_else(|e| e.into_inner());
                    bps.retain(|bp| bp.id != id);
                }
                let _ = inspector.record_event(
                    "breakpoint_delete",
                    "inspector_delete_breakpoint",
                    &format!("Queued delete breakpoint #{}", id),
                    Some("Target is running; delete command was sent asynchronously.".to_string()),
                    true,
                    None,
                    None,
                );
                emit_state_changed(
                    &app,
                    vec!["timeline".to_string(), "breakpoints".to_string()],
                );
                InspectorBpResult {
                    success: true,
                    breakpoint_id: Some(id.clone()),
                    file: None,
                    line: None,
                    message: format!("Breakpoint #{} delete queued", id),
                }
            }
            Err(e) => {
                let _ = inspector.record_event(
                    "breakpoint_delete",
                    "inspector_delete_breakpoint",
                    &format!("FAIL queue delete breakpoint #{}: {}", id, truncate(&e, 60)),
                    Some(e.clone()),
                    false,
                    None,
                    None,
                );
                emit_state_changed(
                    &app,
                    vec!["timeline".to_string(), "breakpoints".to_string()],
                );
                InspectorBpResult {
                    success: false,
                    breakpoint_id: Some(id.clone()),
                    file: None,
                    line: None,
                    message: format!("GDB error: {}", e),
                }
            }
        };
    }

    match send_gdb_mi_command_wait(&command_body, 3000, &gdb_state, Some(&app), false) {
        Ok((_token, raw)) => {
            let success = raw.contains("^done");
            if success {
                refresh_breakpoints_inner(&app, &inspector, &gdb_state);
                let _ = inspector.record_event(
                    "breakpoint_delete",
                    "inspector_delete_breakpoint",
                    &format!("Delete breakpoint #{}", id),
                    None,
                    true,
                    None,
                    None,
                );
                emit_state_changed(
                    &app,
                    vec!["timeline".to_string(), "breakpoints".to_string()],
                );
                InspectorBpResult {
                    success: true,
                    breakpoint_id: Some(id.clone()),
                    file: None,
                    line: None,
                    message: format!("Breakpoint #{} deleted", id),
                }
            } else {
                let err = extract_error_brief(&raw);
                let _ = inspector.record_event(
                    "breakpoint_delete",
                    "inspector_delete_breakpoint",
                    &format!("FAIL delete breakpoint #{}: {}", id, truncate(&err, 60)),
                    Some(err.clone()),
                    false,
                    None,
                    None,
                );
                emit_state_changed(
                    &app,
                    vec!["timeline".to_string(), "breakpoints".to_string()],
                );
                InspectorBpResult {
                    success: false,
                    breakpoint_id: Some(id.clone()),
                    file: None,
                    line: None,
                    message: format!(
                        "Failed to delete breakpoint #{}: {}",
                        id,
                        truncate(&err, 120)
                    ),
                }
            }
        }
        Err(e) => {
            let _ = inspector.record_event(
                "breakpoint_delete",
                "inspector_delete_breakpoint",
                &format!("FAIL delete breakpoint #{}: {}", id, truncate(&e, 60)),
                Some(e.clone()),
                false,
                None,
                None,
            );
            emit_state_changed(
                &app,
                vec!["timeline".to_string(), "breakpoints".to_string()],
            );
            InspectorBpResult {
                success: false,
                breakpoint_id: Some(id.clone()),
                file: None,
                line: None,
                message: format!("GDB error: {}", e),
            }
        }
    }
}

#[tauri::command]
pub fn inspector_list_breakpoints(app: AppHandle) -> Vec<InspectorBreakpointInfo> {
    let inspector = match app.try_state::<DebugInspectorState>() {
        Some(s) => s,
        None => return vec![],
    };
    let gdb_state = match app.try_state::<GdbProcessState>() {
        Some(s) => s,
        None => return vec![],
    };

    let _lock = match gdb_state.command_lock.lock() {
        Ok(g) => g,
        Err(_) => return vec![],
    };
    {
        let mut guard = match gdb_state.child.lock() {
            Ok(g) => g,
            Err(_) => return vec![],
        };
        if let Some(child) = guard.as_mut() {
            if !check_child_alive(child) {
                return vec![];
            }
        } else {
            return vec![];
        }
    }

    match send_gdb_mi_command_wait("-break-list", 3000, &gdb_state, Some(&app), false) {
        Ok((_token, raw)) => {
            let bps = parse_breakpoints_from_mi(&raw);
            inspector.update_breakpoints(bps.clone());
            emit_state_changed(&app, vec!["breakpoints".to_string()]);
            bps
        }
        Err(_) => vec![],
    }
}

#[tauri::command]
pub fn inspector_step_into(app: AppHandle) -> InspectorStepResult {
    let gdb_state = match app.try_state::<GdbProcessState>() {
        Some(s) => s,
        None => {
            return InspectorStepResult {
                success: false,
                file: None,
                line: None,
                function: None,
                message: "GDB state not available".to_string(),
            }
        }
    };

    let _lock = match gdb_state.command_lock.try_lock() {
        Ok(g) => g,
        Err(e) => {
            return InspectorStepResult {
                success: false,
                file: None,
                line: None,
                function: None,
                message: format!(
                    "GDB is busy; wait for the current operation to finish before Step Into. ({})",
                    e
                ),
            }
        }
    };
    {
        let mut guard = match gdb_state.child.lock() {
            Ok(g) => g,
            Err(e) => {
                return InspectorStepResult {
                    success: false,
                    file: None,
                    line: None,
                    function: None,
                    message: format!("Lock error: {}", e),
                }
            }
        };
        if let Some(child) = guard.as_mut() {
            if !check_child_alive(child) {
                return InspectorStepResult {
                    success: false,
                    file: None,
                    line: None,
                    function: None,
                    message: "GDB is not running".to_string(),
                };
            }
        } else {
            return InspectorStepResult {
                success: false,
                file: None,
                line: None,
                function: None,
                message: "GDB is not running".to_string(),
            };
        }
    }

    // Verify target is stopped before stepping
    {
        let ts = gdb_state
            .target_state
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        if ts != "stopped" {
            return InspectorStepResult {
                success: false,
                file: None,
                line: None,
                function: None,
                message: format!("Target is not stopped (state='{}'). Interrupt first.", ts),
            };
        }
    }

    let result = start_step_command(&app, &gdb_state, "-exec-step", 1500);

    // Record timeline event
    if let Some(inspector) = app.try_state::<DebugInspectorState>() {
        if result.success {
            let loc = match (&result.file, result.line) {
                (Some(f), Some(l)) => format!("{}:{}", f, l),
                _ => "unknown".to_string(),
            };
            let _ = inspector.record_event(
                "target_step",
                "inspector_step_into",
                &format!("Step into → {}", loc),
                None,
                true,
                result.file.clone(),
                result.line,
            );
        } else {
            let _ = inspector.record_event(
                "target_step",
                "inspector_step_into",
                &format!("FAIL step into: {}", truncate(&result.message, 80)),
                Some(result.message.clone()),
                false,
                None,
                None,
            );
        }
        emit_state_changed(
            &app,
            vec![
                "timeline".to_string(),
                "target".to_string(),
                "source_location".to_string(),
            ],
        );
    }

    result
}

#[tauri::command]
pub fn inspector_step_over(app: AppHandle) -> InspectorStepResult {
    let gdb_state = match app.try_state::<GdbProcessState>() {
        Some(s) => s,
        None => {
            return InspectorStepResult {
                success: false,
                file: None,
                line: None,
                function: None,
                message: "GDB state not available".to_string(),
            }
        }
    };

    let _lock = match gdb_state.command_lock.try_lock() {
        Ok(g) => g,
        Err(e) => {
            return InspectorStepResult {
                success: false,
                file: None,
                line: None,
                function: None,
                message: format!(
                    "GDB is busy; wait for the current operation to finish before Step Over. ({})",
                    e
                ),
            }
        }
    };
    {
        let mut guard = match gdb_state.child.lock() {
            Ok(g) => g,
            Err(e) => {
                return InspectorStepResult {
                    success: false,
                    file: None,
                    line: None,
                    function: None,
                    message: format!("Lock error: {}", e),
                }
            }
        };
        if let Some(child) = guard.as_mut() {
            if !check_child_alive(child) {
                return InspectorStepResult {
                    success: false,
                    file: None,
                    line: None,
                    function: None,
                    message: "GDB is not running".to_string(),
                };
            }
        } else {
            return InspectorStepResult {
                success: false,
                file: None,
                line: None,
                function: None,
                message: "GDB is not running".to_string(),
            };
        }
    }

    {
        let ts = gdb_state
            .target_state
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        if ts != "stopped" {
            return InspectorStepResult {
                success: false,
                file: None,
                line: None,
                function: None,
                message: format!("Target is not stopped (state='{}'). Interrupt first.", ts),
            };
        }
    }

    let result = start_step_command(&app, &gdb_state, "-exec-next", 1500);

    if let Some(inspector) = app.try_state::<DebugInspectorState>() {
        if result.success {
            let loc = match (&result.file, result.line) {
                (Some(f), Some(l)) => format!("{}:{}", f, l),
                _ => "unknown".to_string(),
            };
            let _ = inspector.record_event(
                "target_step",
                "inspector_step_over",
                &format!("Step over → {}", loc),
                None,
                true,
                result.file.clone(),
                result.line,
            );
        } else {
            let _ = inspector.record_event(
                "target_step",
                "inspector_step_over",
                &format!("FAIL step over: {}", truncate(&result.message, 80)),
                Some(result.message.clone()),
                false,
                None,
                None,
            );
        }
        emit_state_changed(
            &app,
            vec![
                "timeline".to_string(),
                "target".to_string(),
                "source_location".to_string(),
            ],
        );
    }

    result
}

#[tauri::command]
pub fn inspector_step_out(app: AppHandle) -> InspectorStepResult {
    let gdb_state = match app.try_state::<GdbProcessState>() {
        Some(s) => s,
        None => {
            return InspectorStepResult {
                success: false,
                file: None,
                line: None,
                function: None,
                message: "GDB state not available".to_string(),
            }
        }
    };

    let _lock = match gdb_state.command_lock.try_lock() {
        Ok(g) => g,
        Err(e) => {
            return InspectorStepResult {
                success: false,
                file: None,
                line: None,
                function: None,
                message: format!(
                    "GDB is busy; wait for the current operation to finish before Step Out. ({})",
                    e
                ),
            }
        }
    };
    {
        let mut guard = match gdb_state.child.lock() {
            Ok(g) => g,
            Err(e) => {
                return InspectorStepResult {
                    success: false,
                    file: None,
                    line: None,
                    function: None,
                    message: format!("Lock error: {}", e),
                }
            }
        };
        if let Some(child) = guard.as_mut() {
            if !check_child_alive(child) {
                return InspectorStepResult {
                    success: false,
                    file: None,
                    line: None,
                    function: None,
                    message: "GDB is not running".to_string(),
                };
            }
        } else {
            return InspectorStepResult {
                success: false,
                file: None,
                line: None,
                function: None,
                message: "GDB is not running".to_string(),
            };
        }
    }

    {
        let ts = gdb_state
            .target_state
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        if ts != "stopped" {
            return InspectorStepResult {
                success: false,
                file: None,
                line: None,
                function: None,
                message: format!("Target is not stopped (state='{}'). Interrupt first.", ts),
            };
        }
    }

    let result = start_step_command(&app, &gdb_state, "-exec-finish", 1500);

    if let Some(inspector) = app.try_state::<DebugInspectorState>() {
        if result.success {
            let loc = match (&result.file, result.line) {
                (Some(f), Some(l)) => format!("{}:{}", f, l),
                _ => "unknown".to_string(),
            };
            let _ = inspector.record_event(
                "target_step",
                "inspector_step_out",
                &format!("Step out → {}", loc),
                None,
                true,
                result.file.clone(),
                result.line,
            );
        } else {
            let _ = inspector.record_event(
                "target_step",
                "inspector_step_out",
                &format!("FAIL step out: {}", truncate(&result.message, 80)),
                Some(result.message.clone()),
                false,
                None,
                None,
            );
        }
        emit_state_changed(
            &app,
            vec![
                "timeline".to_string(),
                "target".to_string(),
                "source_location".to_string(),
            ],
        );
    }

    result
}

// ── Inspector Interrupt / Continue Result Types ──────────────────────────

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectorInterruptResult {
    pub success: bool,
    pub file: Option<String>,
    pub line: Option<u32>,
    pub function: Option<String>,
    pub message: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectorContinueResult {
    pub success: bool,
    pub message: String,
}

// ── Inspector Interrupt Command ──────────────────────────────────────────

#[tauri::command]
pub fn inspector_interrupt_target(app: AppHandle) -> InspectorInterruptResult {
    let inspector = match app.try_state::<DebugInspectorState>() {
        Some(s) => s,
        None => {
            return InspectorInterruptResult {
                success: false,
                file: None,
                line: None,
                function: None,
                message: "Inspector state not available".to_string(),
            }
        }
    };
    let gdb_state = match app.try_state::<GdbProcessState>() {
        Some(s) => s,
        None => {
            return InspectorInterruptResult {
                success: false,
                file: None,
                line: None,
                function: None,
                message: "GDB state not available".to_string(),
            }
        }
    };

    let _lock = match gdb_state.command_lock.try_lock() {
        Ok(g) => g,
        Err(e) => return InspectorInterruptResult {
            success: false, file: None, line: None, function: None,
            message: format!(
                "GDB is busy; wait for the current operation to finish, then try Interrupt again. If the target is stuck, use Reset Halt. ({})",
                e
            ),
        },
    };
    {
        let mut guard = match gdb_state.child.lock() {
            Ok(g) => g,
            Err(e) => {
                return InspectorInterruptResult {
                    success: false,
                    file: None,
                    line: None,
                    function: None,
                    message: format!("Lock error: {}", e),
                }
            }
        };
        if let Some(child) = guard.as_mut() {
            if !check_child_alive(child) {
                return InspectorInterruptResult {
                    success: false,
                    file: None,
                    line: None,
                    function: None,
                    message: "GDB is not running".to_string(),
                };
            }
        } else {
            return InspectorInterruptResult {
                success: false,
                file: None,
                line: None,
                function: None,
                message: "GDB is not running".to_string(),
            };
        }
    }

    {
        let ts = gdb_state
            .target_state
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        if ts == "stopped" {
            sync_frame_after_control_inner(&app, &gdb_state);
            refresh_breakpoints_inner(&app, &inspector, &gdb_state);
            let summary = inspector
                .target_summary
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let file = summary.current_file.clone();
            let line = summary.current_line;
            let function = summary.current_function.clone();
            drop(summary);
            let loc = match (&file, line) {
                (Some(f), Some(l)) => format!("{}:{}", f, l),
                (Some(f), None) => f.clone(),
                _ => "current frame".to_string(),
            };
            let summary_text = format!("Target already stopped at {}", loc);
            let _ = inspector.record_event(
                "target_interrupt",
                "inspector_interrupt_target",
                &summary_text,
                None,
                true,
                file.clone(),
                line,
            );
            emit_state_changed(
                &app,
                vec![
                    "timeline".to_string(),
                    "target".to_string(),
                    "source_location".to_string(),
                    "breakpoints".to_string(),
                ],
            );
            return InspectorInterruptResult {
                success: true,
                file,
                line,
                function,
                message: summary_text,
            };
        }
    }

    // Prefer an IDE-style async pause request. Some OpenOCD/GDB remote sessions
    // do not answer the MI token promptly while running, but still emit *stopped
    // later. Keeping this command non-blocking prevents the Inspector from
    // looking broken during normal pause attempts.
    let state_before = gdb_state
        .target_state
        .lock()
        .map(|g| g.clone())
        .unwrap_or_else(|_| "unknown".to_string());
    if state_before == "running" {
        match send_gdb_mi_command_no_wait("-exec-interrupt --all", &gdb_state, Some(&app), false) {
            Ok(()) => {
                let summary_text = "Interrupt requested; waiting for target to stop".to_string();
                let _ = inspector.record_event(
                    "target_interrupt",
                    "inspector_interrupt_target",
                    &summary_text,
                    Some("Pause request was sent asynchronously. The source view will update when GDB emits *stopped.".to_string()),
                    true,
                    None,
                    None,
                );
                emit_octopet_status(&app, "debugging", "pause target", 2400);
                emit_state_changed(&app, vec!["timeline".to_string(), "target".to_string()]);
                return InspectorInterruptResult {
                    success: true,
                    file: None,
                    line: None,
                    function: None,
                    message: summary_text,
                };
            }
            Err(e) => {
                let _ = inspector.record_event(
                    "target_interrupt",
                    "inspector_interrupt_target",
                    &format!("FAIL interrupt request: {}", truncate(&e, 80)),
                    Some(e.clone()),
                    false,
                    None,
                    None,
                );
                emit_octopet_status(&app, "error", "pause failed", 4200);
                emit_state_changed(&app, vec!["timeline".to_string()]);
                return InspectorInterruptResult {
                    success: false,
                    file: None,
                    line: None,
                    function: None,
                    message: format!("Interrupt request failed: {}", e),
                };
            }
        }
    }

    // Fallback for unusual non-running states.
    match crate::gdb::target::interrupt_target_inner(&app, &gdb_state, false) {
        Ok(()) => {
            // Sync frame info after interrupt
            sync_frame_after_control_inner(&app, &gdb_state);
            // Refresh breakpoints
            refresh_breakpoints_inner(&app, &inspector, &gdb_state);

            // Read updated frame info
            let summary = inspector
                .target_summary
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let file = summary.current_file.clone();
            let line = summary.current_line;
            let function = summary.current_function.clone();
            drop(summary);

            let loc = match (&file, line) {
                (Some(f), Some(l)) => format!("{}:{}", f, l),
                (Some(f), None) => f.clone(),
                _ => "unknown".to_string(),
            };
            let summary_text = format!("Interrupt → stopped at {}", loc);

            let _ = inspector.record_event(
                "target_interrupt",
                "inspector_interrupt_target",
                &summary_text,
                None,
                true,
                file.clone(),
                line,
            );
            emit_state_changed(
                &app,
                vec![
                    "timeline".to_string(),
                    "target".to_string(),
                    "source_location".to_string(),
                    "breakpoints".to_string(),
                ],
            );

            InspectorInterruptResult {
                success: true,
                file,
                line,
                function,
                message: summary_text,
            }
        }
        Err(e) => {
            let ts = gdb_state
                .target_state
                .lock()
                .map(|g| g.clone())
                .unwrap_or_default();
            if ts == "stopped" {
                sync_frame_after_control_inner(&app, &gdb_state);
                refresh_breakpoints_inner(&app, &inspector, &gdb_state);
                let summary = inspector
                    .target_summary
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                let file = summary.current_file.clone();
                let line = summary.current_line;
                let function = summary.current_function.clone();
                drop(summary);
                let loc = match (&file, line) {
                    (Some(f), Some(l)) => format!("{}:{}", f, l),
                    (Some(f), None) => f.clone(),
                    _ => "current frame".to_string(),
                };
                let summary_text = format!(
                    "Interrupt confirmed target stopped at {} (late GDB response)",
                    loc
                );
                let _ = inspector.record_event(
                    "target_interrupt",
                    "inspector_interrupt_target",
                    &summary_text,
                    Some(e.clone()),
                    true,
                    file.clone(),
                    line,
                );
                emit_state_changed(
                    &app,
                    vec![
                        "timeline".to_string(),
                        "target".to_string(),
                        "source_location".to_string(),
                        "breakpoints".to_string(),
                    ],
                );
                return InspectorInterruptResult {
                    success: true,
                    file,
                    line,
                    function,
                    message: summary_text,
                };
            }

            let _ = inspector.record_event(
                "target_interrupt",
                "inspector_interrupt_target",
                &format!("FAIL interrupt: {}", truncate(&e, 80)),
                Some(e.clone()),
                false,
                None,
                None,
            );
            emit_state_changed(&app, vec!["timeline".to_string()]);

            InspectorInterruptResult {
                success: false,
                file: None,
                line: None,
                function: None,
                message: format!(
                    "Interrupt failed: {} Suggestion: use Reset Halt, then refresh state.",
                    e
                ),
            }
        }
    }
}

// ── Inspector Continue Command ───────────────────────────────────────────

#[tauri::command]
pub fn inspector_continue_target(app: AppHandle) -> InspectorContinueResult {
    let inspector = match app.try_state::<DebugInspectorState>() {
        Some(s) => s,
        None => {
            return InspectorContinueResult {
                success: false,
                message: "Inspector state not available".to_string(),
            }
        }
    };
    let gdb_state = match app.try_state::<GdbProcessState>() {
        Some(s) => s,
        None => {
            return InspectorContinueResult {
                success: false,
                message: "GDB state not available".to_string(),
            }
        }
    };

    let _lock = match gdb_state.command_lock.try_lock() {
        Ok(g) => g,
        Err(e) => {
            return InspectorContinueResult {
                success: false,
                message: format!(
                    "GDB is busy; wait for the current operation to finish before Continue. ({})",
                    e
                ),
            }
        }
    };
    {
        let mut guard = match gdb_state.child.lock() {
            Ok(g) => g,
            Err(e) => {
                return InspectorContinueResult {
                    success: false,
                    message: format!("Lock error: {}", e),
                }
            }
        };
        if let Some(child) = guard.as_mut() {
            if !check_child_alive(child) {
                return InspectorContinueResult {
                    success: false,
                    message: "GDB is not running".to_string(),
                };
            }
        } else {
            return InspectorContinueResult {
                success: false,
                message: "GDB is not running".to_string(),
            };
        }
    }

    // Record the "continue" event immediately (before waiting for async stop)
    let _ = inspector.record_event(
        "target_continue",
        "inspector_continue_target",
        "Continue — target running, waiting for breakpoint...",
        None,
        true,
        None,
        None,
    );
    emit_state_changed(&app, vec!["timeline".to_string(), "target".to_string()]);

    match crate::gdb::target::continue_target_inner(&app, &gdb_state, false) {
        Ok(()) => InspectorContinueResult {
            success: true,
            message: "Target continued and running".to_string(),
        },
        Err(e) => {
            let _ = inspector.record_event(
                "target_continue",
                "inspector_continue_target",
                &format!("FAIL continue: {}", truncate(&e, 80)),
                Some(e.clone()),
                false,
                None,
                None,
            );
            emit_state_changed(&app, vec!["timeline".to_string()]);
            InspectorContinueResult {
                success: false,
                message: format!("Continue failed: {}", e),
            }
        }
    }
}

/// Extract breakpoint number from a `-break-insert` result.
/// Looks for `bkpt={number="1",...}` in the raw response.
fn extract_breakpoint_id_from_insert(raw: &str) -> Option<String> {
    // Try finding bkpt={...} block
    if let Some(start) = raw.find("bkpt={") {
        let block_start = start + "bkpt={".len();
        if let Some(end) = raw[block_start..].find('}') {
            let block = &raw[block_start..block_start + end];
            return extract_mi_value(block, "number");
        }
    }
    // Fallback: look for number="N" pattern directly
    extract_mi_value(raw, "number")
}

// ── Source File Reading ──────────────────────────────────────────────────

/// Read a source file with intelligent path resolution against a source root.
/// Strategy:
///   1. Normalize separators and try the path directly
///   2. If relative, join with source_root
///   3. If absolute but missing, extract suffix after common prefixes and join with source_root
///   4. Fallback: search by basename under source_root (depth ≤ 6, max 50 results)
#[tauri::command]
pub fn get_agent_debug_source(
    file: String,
    source_root: Option<String>,
) -> InspectorSourceReadResult {
    let normalized = normalize_path(&file);

    // Try direct path first
    if let Some(result) = try_read_path(&normalized) {
        return result;
    }

    // Try source_root strategies
    if let Some(ref root) = source_root {
        let root_path = Path::new(root);
        if !root_path.is_dir() {
            return InspectorSourceReadResult {
                normalized_path: normalized.clone(),
                exists: false,
                content: None,
                error: Some(format!("Source root does not exist: {}", root)),
            };
        }

        // Strategy 1: relative path — join root/file
        if !is_absolute_path(&normalized) {
            let candidate = root_path.join(&normalized);
            if let Some(result) = try_read_path(&candidate.to_string_lossy()) {
                return result;
            }
        }

        // Strategy 2: absolute path — extract suffix after common prefix segments
        if let Some(suffix) = extract_suffix_after_common_prefix(&normalized) {
            let candidate = root_path.join(&suffix);
            if let Some(result) = try_read_path(&candidate.to_string_lossy()) {
                return result;
            }
        }

        // Strategy 3: basename search (limited depth)
        let basename = Path::new(&normalized)
            .file_name()
            .map(|n| n.to_string_lossy().to_string());
        if let Some(ref name) = basename {
            if !name.is_empty() {
                if let Some(found) = search_by_basename(root_path, name, 6) {
                    if let Some(result) = try_read_path(&found.to_string_lossy()) {
                        return result;
                    }
                }
            }
        }

        return InspectorSourceReadResult {
            normalized_path: normalized,
            exists: false,
            content: None,
            error: Some(format!("File not found under source root: {}", root)),
        };
    }

    InspectorSourceReadResult {
        normalized_path: normalized,
        exists: false,
        content: None,
        error: Some("File not found and no source root configured".to_string()),
    }
}

/// Normalize path separators to forward slashes.
fn normalize_path(path: &str) -> String {
    path.replace('\\', "/")
}

/// Check if a normalized path looks absolute (starts with / or has a drive letter like C:/).
fn is_absolute_path(path: &str) -> bool {
    path.starts_with('/')
        || (path.len() >= 3
            && path.as_bytes()[0].is_ascii_alphabetic()
            && path.as_bytes()[1] == b':'
            && (path.as_bytes()[2] == b'/' || path.as_bytes()[2] == b'\\'))
}

/// Maximum file size to read into memory (10 MB).
const MAX_SOURCE_FILE_BYTES: u64 = 10 * 1024 * 1024;

/// Try to read a file at the given path. Returns Some(result) if the file exists and is readable.
fn try_read_path(path_str: &str) -> Option<InspectorSourceReadResult> {
    let path = Path::new(path_str);
    if path.is_file() {
        // Guard: refuse to read excessively large files to avoid OOM
        if let Ok(meta) = std::fs::metadata(path) {
            if meta.len() > MAX_SOURCE_FILE_BYTES {
                return Some(InspectorSourceReadResult {
                    normalized_path: path.to_string_lossy().to_string(),
                    exists: true,
                    content: None,
                    error: Some(format!(
                        "File too large ({} bytes, limit {} bytes)",
                        meta.len(),
                        MAX_SOURCE_FILE_BYTES
                    )),
                });
            }
        }
        match std::fs::read_to_string(path) {
            Ok(content) => Some(InspectorSourceReadResult {
                normalized_path: path.to_string_lossy().to_string(),
                exists: true,
                content: Some(content),
                error: None,
            }),
            Err(e) => Some(InspectorSourceReadResult {
                normalized_path: path.to_string_lossy().to_string(),
                exists: true,
                content: None,
                error: Some(format!("Read error: {}", e)),
            }),
        }
    } else {
        None
    }
}

/// Common directory prefixes that compilers / build systems embed in debug info.
const COMMON_PREFIXES: &[&str] = &[
    "User/",
    "Users/",
    "Core/",
    "Drivers/",
    "Src/",
    "src/",
    "Inc/",
    "inc/",
    "Source/",
    "source/",
    "app/",
    "App/",
    "task/",
    "Task/",
    "lib/",
    "Lib/",
    "components/",
    "middleware/",
    "platform/",
    "HAL/",
    "hal/",
    "CMSIS/",
    "Middlewares/",
    "Projects/",
    "MDK-ARM/",
    "arm/",
    "startup/",
];

/// Given an absolute path that doesn't exist locally, try to find a suffix starting
/// after one of the COMMON_PREFIXES. E.g.:
///   /home/builder/project/Core/Src/main.c  →  Core/Src/main.c
fn extract_suffix_after_common_prefix(path: &str) -> Option<String> {
    for prefix in COMMON_PREFIXES {
        // Find "/Core/" or "Core/" pattern
        let with_slash = format!("/{}", prefix);
        if let Some(pos) = path.find(&with_slash) {
            let suffix = &path[pos + 1..]; // skip the leading '/'
            if !suffix.is_empty() {
                return Some(suffix.to_string());
            }
        }
        // Also try at the very beginning (relative-ish paths)
        if path.starts_with(prefix) {
            return Some(path.to_string());
        }
    }
    None
}

/// Recursively search for a file by basename under `root`, up to `max_depth`.
/// Returns the first match. Limits total entries scanned to avoid hanging.
fn search_by_basename(root: &Path, basename: &str, max_depth: u32) -> Option<PathBuf> {
    let mut visited = 0usize;
    search_by_basename_inner(root, basename, max_depth, 0, &mut visited)
}

fn search_by_basename_inner(
    dir: &Path,
    basename: &str,
    max_depth: u32,
    depth: u32,
    visited: &mut usize,
) -> Option<PathBuf> {
    if depth > max_depth || *visited > 5000 {
        return None;
    }
    let entries = match std::fs::read_dir(dir) {
        Ok(e) => e,
        Err(_) => return None,
    };
    for entry in entries {
        if *visited > 5000 {
            return None;
        }
        let entry = match entry {
            Ok(e) => e,
            Err(_) => continue,
        };
        *visited += 1;
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        let path = entry.path();

        // Skip hidden dirs and common build/output dirs
        if name_str.starts_with('.') || name_str == "node_modules" || name_str == "target" {
            continue;
        }

        if path.is_file() && name_str == basename {
            return Some(path);
        }
        if path.is_dir() {
            if let Some(found) =
                search_by_basename_inner(&path, basename, max_depth, depth + 1, visited)
            {
                return Some(found);
            }
        }
    }
    None
}

// ── Tests ─────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::fs;
    use std::io::Write;

    /// Create a temporary directory with a unique name under std::env::temp_dir().
    fn make_temp_dir(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("octolink_test_{}_{}", name, std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    // ── parse_file_line ──────────────────────────────────────────────────

    #[test]
    fn parse_file_line_simple() {
        let (file, line) = parse_file_line("main.c:42");
        assert_eq!(file.as_deref(), Some("main.c"));
        assert_eq!(line, Some(42));
    }

    #[test]
    fn parse_file_line_no_line() {
        let (file, line) = parse_file_line("main");
        assert!(file.is_none());
        assert!(line.is_none());
    }

    #[test]
    fn parse_file_line_invalid_line_number() {
        let (file, line) = parse_file_line("main.c:abc");
        assert!(file.is_none());
        assert!(line.is_none());
    }

    #[test]
    fn parse_file_line_path_with_colons() {
        // "C:/Users/test/main.c:10" — rfind(':') should find the last colon
        let (file, line) = parse_file_line("C:/Users/test/main.c:10");
        assert_eq!(file.as_deref(), Some("C:/Users/test/main.c"));
        assert_eq!(line, Some(10));
    }

    #[test]
    fn parse_file_line_zero_line() {
        let (file, line) = parse_file_line("test.rs:0");
        assert_eq!(file.as_deref(), Some("test.rs"));
        assert_eq!(line, Some(0));
    }

    // ── truncate ─────────────────────────────────────────────────────────

    #[test]
    fn truncate_short_string_unchanged() {
        assert_eq!(truncate("hello", 10), "hello");
    }

    #[test]
    fn truncate_exact_boundary() {
        assert_eq!(truncate("hello", 5), "hello");
    }

    #[test]
    fn truncate_ascii_adds_ellipsis() {
        let result = truncate("hello world", 5);
        assert_eq!(result, "hello…");
    }

    #[test]
    fn truncate_chinese_utf8_boundary() {
        // 中 = 3 bytes in UTF-8
        let s = "中文测试内容";
        // Each Chinese char is 3 bytes. truncate at 7 bytes should cut at 6 (2 chars).
        let result = truncate(s, 7);
        assert!(result.ends_with('…'));
        assert!(result.len() <= 10); // 6 bytes + 3 bytes for '…'
    }

    #[test]
    fn truncate_chinese_exact_char_boundary() {
        // 3 Chinese chars = 9 bytes. Truncate at 9 should keep all 3.
        let s = "中文字";
        assert_eq!(truncate(s, 9), "中文字");
    }

    #[test]
    fn truncate_empty_string() {
        assert_eq!(truncate("", 5), "");
    }

    #[test]
    fn truncate_zero_max_len() {
        // max_len=0: end=0, s[..0] is valid, so we get "…"
        assert_eq!(truncate("abc", 0), "…");
    }

    // ── extract_mi_value ─────────────────────────────────────────────────

    #[test]
    fn extract_mi_value_simple() {
        let raw = r#"frame={addr="0x08001234",func="main"}"#;
        assert_eq!(extract_mi_value(raw, "func").as_deref(), Some("main"));
        assert_eq!(extract_mi_value(raw, "addr").as_deref(), Some("0x08001234"));
    }

    #[test]
    fn extract_mi_value_missing_key() {
        let raw = r#"frame={addr="0x08001234"}"#;
        assert!(extract_mi_value(raw, "func").is_none());
    }

    #[test]
    fn extract_mi_value_empty_value() {
        let raw = r#"func="""#;
        assert_eq!(extract_mi_value(raw, "func").as_deref(), Some(""));
    }

    #[test]
    fn extract_mi_value_no_closing_quote() {
        let raw = r#"func="main"#;
        assert!(extract_mi_value(raw, "func").is_none());
    }

    #[test]
    fn extract_mi_value_line_number() {
        let raw = r#"line="42""#;
        assert_eq!(extract_mi_value(raw, "line").as_deref(), Some("42"));
    }

    #[test]
    fn extract_mi_value_stack_info_frame_fields() {
        let raw = r#"101^done,frame={level="0",addr="0x0800a1a2",func="prvIdleTask",file="D:/Project/tasks.c",line="3529"}"#;
        assert_eq!(extract_mi_value(raw, "addr").as_deref(), Some("0x0800a1a2"));
        assert_eq!(
            extract_mi_value(raw, "func").as_deref(),
            Some("prvIdleTask")
        );
        assert_eq!(
            extract_mi_value(raw, "file").as_deref(),
            Some("D:/Project/tasks.c")
        );
        assert_eq!(extract_mi_value(raw, "line").as_deref(), Some("3529"));
    }

    #[test]
    fn breakpoint_paths_match_absolute_and_relative() {
        assert!(breakpoint_paths_match(
            "D:/User/Project/knexus_driver_module/common/User/app/test.c",
            "common/User/app/test.c"
        ));
        assert!(breakpoint_paths_match(
            "D:\\User\\Project\\knexus_driver_module\\common\\User\\app\\test.c",
            "common/User/app/test.c"
        ));
    }

    // ── parse_frame_from_stop_reason ─────────────────────────────────────

    #[test]
    fn parse_frame_full() {
        let raw = r#"*stopped,reason="breakpoint-hit",frame={addr="0x08001234",func="main",file="main.c",line="42"}"#;
        let (pc, func, file, line) = parse_frame_from_stop_reason(raw);
        assert_eq!(pc.as_deref(), Some("0x08001234"));
        assert_eq!(func.as_deref(), Some("main"));
        assert_eq!(file.as_deref(), Some("main.c"));
        assert_eq!(line, Some(42));
    }

    #[test]
    fn parse_frame_partial() {
        let raw = r#"frame={func="handler",addr="0x08000000"}"#;
        let (pc, func, file, line) = parse_frame_from_stop_reason(raw);
        assert_eq!(pc.as_deref(), Some("0x08000000"));
        assert_eq!(func.as_deref(), Some("handler"));
        assert!(file.is_none());
        assert!(line.is_none());
    }

    #[test]
    fn parse_frame_empty() {
        let (pc, func, file, line) = parse_frame_from_stop_reason("");
        assert!(pc.is_none());
        assert!(func.is_none());
        assert!(file.is_none());
        assert!(line.is_none());
    }

    // ── parse_stop_reason_summary ────────────────────────────────────────

    #[test]
    fn parse_stop_reason_summary_hit() {
        let raw = r#"*stopped,reason="breakpoint-hit",frame={...}"#;
        assert_eq!(
            parse_stop_reason_summary(raw).as_deref(),
            Some("breakpoint-hit")
        );
    }

    #[test]
    fn parse_stop_reason_summary_none() {
        assert!(parse_stop_reason_summary("no reason here").is_none());
    }

    // ── extract_result_field ─────────────────────────────────────────────

    #[test]
    fn extract_result_field_string_value() {
        let json = r#"{"value":"42","type":"int"}"#;
        assert_eq!(extract_result_field(json, "value").as_deref(), Some("42"));
    }

    #[test]
    fn extract_result_field_number_value() {
        let json = r#"{"count": 123, "ok": true}"#;
        assert_eq!(extract_result_field(json, "count").as_deref(), Some("123"));
    }

    #[test]
    fn extract_result_field_null_value() {
        let json = r#"{"value": null}"#;
        assert!(extract_result_field(json, "value").is_none());
    }

    #[test]
    fn extract_result_field_missing_key() {
        let json = r#"{"other": 1}"#;
        assert!(extract_result_field(json, "value").is_none());
    }

    #[test]
    fn extract_result_field_bool_value() {
        let json = r#"{"ok": true}"#;
        assert_eq!(extract_result_field(json, "ok").as_deref(), Some("true"));
    }

    // ── normalize_path ───────────────────────────────────────────────────

    #[test]
    fn normalize_path_backslashes() {
        assert_eq!(normalize_path("C:\\Users\\test"), "C:/Users/test");
    }

    #[test]
    fn normalize_path_already_forward() {
        assert_eq!(normalize_path("/home/user"), "/home/user");
    }

    #[test]
    fn normalize_path_mixed() {
        assert_eq!(normalize_path("C:\\Users/test\\file"), "C:/Users/test/file");
    }

    // ── is_absolute_path ─────────────────────────────────────────────────

    #[test]
    fn is_absolute_unix() {
        assert!(is_absolute_path("/home/user/main.c"));
    }

    #[test]
    fn is_absolute_windows_drive() {
        assert!(is_absolute_path("C:/Users/test"));
    }

    #[test]
    fn is_absolute_windows_drive_backslash() {
        assert!(is_absolute_path("C:\\Users\\test"));
    }

    #[test]
    fn is_absolute_relative() {
        assert!(!is_absolute_path("src/main.c"));
    }

    #[test]
    fn is_absolute_empty() {
        assert!(!is_absolute_path(""));
    }

    #[test]
    fn is_absolute_single_char() {
        assert!(!is_absolute_path("a"));
    }

    // ── extract_suffix_after_common_prefix ───────────────────────────────

    #[test]
    fn extract_suffix_core_src() {
        let path = "/home/builder/project/Core/Src/main.c";
        assert_eq!(
            extract_suffix_after_common_prefix(path).as_deref(),
            Some("Core/Src/main.c")
        );
    }

    #[test]
    fn extract_suffix_users() {
        let path = "C:/Users/dev/project/main.c";
        assert_eq!(
            extract_suffix_after_common_prefix(path).as_deref(),
            Some("Users/dev/project/main.c")
        );
    }

    #[test]
    fn extract_suffix_no_match() {
        assert!(extract_suffix_after_common_prefix("/random/path/file.c").is_none());
    }

    #[test]
    fn extract_suffix_starts_with_prefix() {
        // "src/main.c" starts with "src/"
        assert_eq!(
            extract_suffix_after_common_prefix("src/main.c").as_deref(),
            Some("src/main.c")
        );
    }

    // ── parse_single_breakpoint ──────────────────────────────────────────

    #[test]
    fn parse_single_breakpoint_full() {
        let block = r#"bkpt={number="1",type="breakpoint",enabled="y",addr="0x08001000",func="main",file="main.c",line="10",cond="",times="0"}"#;
        let bp = parse_single_breakpoint(block);
        assert_eq!(bp.id, "1");
        assert_eq!(bp.bp_type, "breakpoint");
        assert!(bp.enabled);
        assert_eq!(bp.address.as_deref(), Some("0x08001000"));
        assert_eq!(bp.function.as_deref(), Some("main"));
        assert_eq!(bp.file.as_deref(), Some("main.c"));
        assert_eq!(bp.line, Some(10));
        assert_eq!(bp.hit_count, 0);
    }

    #[test]
    fn parse_single_breakpoint_disabled() {
        let block = r#"bkpt={number="2",type="breakpoint",enabled="n"}"#;
        let bp = parse_single_breakpoint(block);
        assert_eq!(bp.id, "2");
        assert!(!bp.enabled);
    }

    #[test]
    fn parse_single_breakpoint_hit_count() {
        let block = r#"bkpt={number="3",type="breakpoint",enabled="y",times="7"}"#;
        let bp = parse_single_breakpoint(block);
        assert_eq!(bp.hit_count, 7);
    }

    #[test]
    fn parse_single_breakpoint_with_condition() {
        let block = r#"bkpt={number="4",type="breakpoint",enabled="y",cond="x > 5"}"#;
        let bp = parse_single_breakpoint(block);
        assert_eq!(bp.condition.as_deref(), Some("x > 5"));
    }

    // ── parse_breakpoints_from_mi ────────────────────────────────────────

    #[test]
    fn parse_breakpoints_multiple() {
        let raw = r#"^done,BreakpointTable={nr_rows="2",nr_cols="6",hdr=[...],body=[bkpt={number="1",type="breakpoint",enabled="y",addr="0x08001000",func="main",file="main.c",line="10",times="0"},bkpt={number="2",type="breakpoint",enabled="y",addr="0x08002000",func="handler",file="handler.c",line="5",times="3"}]}"#;
        let bps = parse_breakpoints_from_mi(raw);
        assert_eq!(bps.len(), 2);
        assert_eq!(bps[0].id, "1");
        assert_eq!(bps[0].function.as_deref(), Some("main"));
        assert_eq!(bps[1].id, "2");
        assert_eq!(bps[1].function.as_deref(), Some("handler"));
        assert_eq!(bps[1].hit_count, 3);
    }

    #[test]
    fn parse_breakpoints_empty() {
        let bps = parse_breakpoints_from_mi("^done,BreakpointTable={nr_rows=\"0\"}");
        assert!(bps.is_empty());
    }

    // ── extract_frame_from_result ────────────────────────────────────────

    #[test]
    fn extract_frame_from_result_json_format() {
        let json = r#"{"file":"main.c","line":42}"#;
        let (file, line) = extract_frame_from_result(json);
        assert_eq!(file.as_deref(), Some("main.c"));
        assert_eq!(line, Some(42));
    }

    #[test]
    fn extract_frame_from_result_mi_format() {
        let raw = r#"file="test.rs",line="100""#;
        let (file, line) = extract_frame_from_result(raw);
        assert_eq!(file.as_deref(), Some("test.rs"));
        assert_eq!(line, Some(100));
    }

    #[test]
    fn extract_frame_from_result_empty() {
        let (file, line) = extract_frame_from_result("{}");
        assert!(file.is_none());
        assert!(line.is_none());
    }

    // ── detect_breakpoint_from_result ────────────────────────────────────

    #[test]
    fn detect_breakpoint_hit() {
        let json = r#"{"rawResponse":"*stopped,reason=\"breakpoint-hit\",bkptno=\"1\",frame={addr=\"0x08001000\",func=\"main\",file=\"main.c\",line=\"10\"}}"}"#;
        let result = detect_breakpoint_from_result(json);
        assert!(result.is_some());
        let (bp_num, func, file, line) = result.unwrap();
        assert_eq!(bp_num, "1");
        assert_eq!(func.as_deref(), Some("main"));
        assert_eq!(file.as_deref(), Some("main.c"));
        assert_eq!(line, Some(10));
    }

    #[test]
    fn detect_breakpoint_not_hit() {
        let json = r#"{"rawResponse":"*stopped,reason=\"signal-received\""}"#;
        assert!(detect_breakpoint_from_result(json).is_none());
    }

    #[test]
    fn detect_breakpoint_no_raw_response() {
        let json = r#"{"value": 42}"#;
        assert!(detect_breakpoint_from_result(json).is_none());
    }

    // ── try_read_path ────────────────────────────────────────────────────

    #[test]
    fn try_read_path_existing_file() {
        let dir = make_temp_dir("try_read");
        let file = dir.join("test.txt");
        fs::write(&file, "hello world").unwrap();

        let result = try_read_path(&file.to_string_lossy());
        assert!(result.is_some());
        let r = result.unwrap();
        assert!(r.exists);
        assert_eq!(r.content.as_deref(), Some("hello world"));
        assert!(r.error.is_none());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn try_read_path_nonexistent_file() {
        let result = try_read_path("/nonexistent/path/file.txt");
        assert!(result.is_none());
    }

    #[test]
    fn try_read_path_directory() {
        let dir = make_temp_dir("try_read_dir");
        let result = try_read_path(&dir.to_string_lossy());
        // A directory is not a file, so should return None
        assert!(result.is_none());
        let _ = fs::remove_dir_all(&dir);
    }

    // ── get_agent_debug_source ───────────────────────────────────────────

    #[test]
    fn get_agent_debug_source_direct_path() {
        let dir = make_temp_dir("direct_path");
        let file = dir.join("main.c");
        fs::write(&file, "int main() {}").unwrap();

        let result = get_agent_debug_source(file.to_string_lossy().to_string(), None);
        assert!(result.exists);
        assert_eq!(result.content.as_deref(), Some("int main() {}"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn get_agent_debug_source_with_source_root_relative() {
        let dir = make_temp_dir("source_root");
        let sub = dir.join("src");
        fs::create_dir_all(&sub).unwrap();
        let file = sub.join("main.c");
        fs::write(&file, "void init() {}").unwrap();

        let result = get_agent_debug_source(
            "src/main.c".to_string(),
            Some(dir.to_string_lossy().to_string()),
        );
        assert!(result.exists);
        assert_eq!(result.content.as_deref(), Some("void init() {}"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn get_agent_debug_source_with_source_root_not_found() {
        let dir = make_temp_dir("not_found");
        let result = get_agent_debug_source(
            "missing.c".to_string(),
            Some(dir.to_string_lossy().to_string()),
        );
        assert!(!result.exists);
        assert!(result.error.is_some());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn get_agent_debug_source_invalid_root() {
        let result = get_agent_debug_source(
            "main.c".to_string(),
            Some("/nonexistent_root_dir_12345".to_string()),
        );
        assert!(!result.exists);
        assert!(result.error.as_deref().unwrap().contains("does not exist"));
    }

    #[test]
    fn get_agent_debug_source_no_root_no_file() {
        let result =
            get_agent_debug_source("/absolutely/nonexistent/path/main.c".to_string(), None);
        assert!(!result.exists);
        assert!(result.error.is_some());
    }

    // ── get_agent_debug_source: common prefix extraction ─────────────────

    #[test]
    fn get_agent_debug_source_common_prefix_core_src() {
        // Simulate a path with /Core/Src/ prefix that should be found via suffix extraction
        let dir = make_temp_dir("common_prefix");
        let sub = dir.join("Core").join("Src");
        fs::create_dir_all(&sub).unwrap();
        let file = sub.join("main.c");
        fs::write(&file, "int main() { return 0; }").unwrap();

        // Use an absolute path with a fake prefix but with /Core/Src/ in it
        let fake_path = "/fake/home/builder/project/Core/Src/main.c".to_string();
        let result = get_agent_debug_source(fake_path, Some(dir.to_string_lossy().to_string()));
        assert!(
            result.exists,
            "should find file via common prefix suffix extraction"
        );
        assert_eq!(result.content.as_deref(), Some("int main() { return 0; }"));

        let _ = fs::remove_dir_all(&dir);
    }

    // ── get_agent_debug_source: basename search ──────────────────────────

    #[test]
    fn get_agent_debug_source_basename_search() {
        let dir = make_temp_dir("basename_search");
        let sub = dir.join("deep").join("nested").join("path");
        fs::create_dir_all(&sub).unwrap();
        let file = sub.join("rare_file.c");
        fs::write(&file, "/* found */").unwrap();

        // The file won't be found by direct path or suffix extraction,
        // but basename search should find it.
        let result = get_agent_debug_source(
            "/some/other/path/rare_file.c".to_string(),
            Some(dir.to_string_lossy().to_string()),
        );
        assert!(result.exists, "should find file via basename search");
        assert_eq!(result.content.as_deref(), Some("/* found */"));

        let _ = fs::remove_dir_all(&dir);
    }

    // ── get_agent_debug_source: Chinese path / content ───────────────────

    #[test]
    fn get_agent_debug_source_chinese_content() {
        let dir = make_temp_dir("chinese_content");
        let file = dir.join("test.c");
        let content = "// 中文注释\nint main() { return 0; }\n// 结束";
        fs::write(&file, content).unwrap();

        let result = get_agent_debug_source(file.to_string_lossy().to_string(), None);
        assert!(result.exists);
        assert_eq!(result.content.as_deref(), Some(content));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn get_agent_debug_source_chinese_filename() {
        let dir = make_temp_dir("chinese_name");
        let file = dir.join("测试文件.c");
        fs::write(&file, "int x = 1;").unwrap();

        let result = get_agent_debug_source(file.to_string_lossy().to_string(), None);
        assert!(result.exists);
        assert_eq!(result.content.as_deref(), Some("int x = 1;"));

        let _ = fs::remove_dir_all(&dir);
    }

    // ── search_by_basename ───────────────────────────────────────────────

    #[test]
    fn search_by_basename_finds_nested() {
        let dir = make_temp_dir("search_nested");
        let sub = dir.join("a").join("b").join("c");
        fs::create_dir_all(&sub).unwrap();
        fs::write(sub.join("target.c"), "").unwrap();

        let found = search_by_basename(&dir, "target.c", 6);
        assert!(found.is_some());
        assert!(found.unwrap().ends_with("target.c"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn search_by_basename_respects_depth() {
        let dir = make_temp_dir("search_depth");
        let sub = dir
            .join("a")
            .join("b")
            .join("c")
            .join("d")
            .join("e")
            .join("f")
            .join("g");
        fs::create_dir_all(&sub).unwrap();
        fs::write(sub.join("deep.c"), "").unwrap();

        // depth=6 should not find a file 7 levels deep
        let found = search_by_basename(&dir, "deep.c", 6);
        assert!(found.is_none());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn search_by_basename_skips_hidden() {
        let dir = make_temp_dir("search_hidden");
        let hidden = dir.join(".hidden");
        fs::create_dir_all(&hidden).unwrap();
        fs::write(hidden.join("secret.c"), "").unwrap();
        // Also add a visible file
        fs::write(dir.join("secret.c"), "").unwrap();

        let found = search_by_basename(&dir, "secret.c", 2);
        assert!(found.is_some());
        // Should find the non-hidden one
        assert!(!found.unwrap().to_string_lossy().contains(".hidden"));

        let _ = fs::remove_dir_all(&dir);
    }

    // ── try_read_path: file too large guard ──────────────────────────────

    #[test]
    fn try_read_path_rejects_oversized_file() {
        let dir = make_temp_dir("oversized");
        let file = dir.join("huge.c");
        // Create a file just over the limit
        let size = (MAX_SOURCE_FILE_BYTES + 1) as usize;
        let data = vec![b'x'; size];
        let mut f = fs::File::create(&file).unwrap();
        f.write_all(&data).unwrap();
        drop(f);

        let result = try_read_path(&file.to_string_lossy());
        assert!(result.is_some());
        let r = result.unwrap();
        assert!(r.exists);
        assert!(r.content.is_none());
        assert!(r.error.as_deref().unwrap().contains("File too large"));

        let _ = fs::remove_dir_all(&dir);
    }

    // ── classify_tool_event: breakpoint tools ────────────────────────────

    #[test]
    fn classify_tool_event_set_breakpoint() {
        let args = json!({"location": "main.c:42"});
        let result_json = r#"{"breakpointNumber": 1}"#;
        let (event_type, summary, _detail, file, line) =
            classify_tool_event("gdb_set_breakpoint", &args, result_json, true);
        assert_eq!(event_type, "breakpoint_set");
        assert!(summary.contains("main.c:42"));
        assert_eq!(file.as_deref(), Some("main.c"));
        assert_eq!(line, Some(42));
    }

    #[test]
    fn classify_tool_event_delete_breakpoint() {
        let args = json!({"breakpointId": "3"});
        let (event_type, summary, _, _, _) =
            classify_tool_event("gdb_delete_breakpoint", &args, "", true);
        assert_eq!(event_type, "breakpoint_delete");
        assert!(summary.contains("#3"));
    }

    #[test]
    fn classify_tool_event_list_breakpoints() {
        let args = json!({});
        let (event_type, summary, _, _, _) =
            classify_tool_event("gdb_list_breakpoints", &args, "", true);
        assert_eq!(event_type, "breakpoint_list");
        assert!(summary.contains("List breakpoints"));
    }

    // ── classify_tool_event: target control ──────────────────────────────

    #[test]
    fn classify_tool_event_target_continue() {
        let args = json!({});
        let (event_type, _, _, _, _) = classify_tool_event("target_continue", &args, "", true);
        assert_eq!(event_type, "target_continue");
    }

    #[test]
    fn classify_tool_event_target_step() {
        let args = json!({});
        let (event_type, summary, _, _, _) = classify_tool_event("target_step", &args, "{}", true);
        assert_eq!(event_type, "target_step");
        assert!(summary.contains("Step"));
    }

    // ── classify_tool_event: expression evaluation ───────────────────────

    #[test]
    fn classify_tool_event_evaluate_expression() {
        let args = json!({"expression": "myVar"});
        let result_json = r#"{"value": "42"}"#;
        let (event_type, summary, detail, _, _) =
            classify_tool_event("gdb_evaluate_expression", &args, result_json, true);
        assert_eq!(event_type, "expression_eval");
        assert!(summary.contains("myVar"));
        assert!(detail.unwrap().contains("42"));
    }

    // ── classify_tool_event: debug_get_source_context ────────────────────

    #[test]
    fn classify_tool_event_source_context_with_file() {
        let args = json!({"file": "main.c", "line": 10});
        let (event_type, summary, _, _, _) =
            classify_tool_event("debug_get_source_context", &args, "", true);
        assert_eq!(event_type, "info");
        assert!(summary.contains("main.c:10"));
    }

    #[test]
    fn classify_tool_event_source_context_no_file() {
        let args = json!({});
        let (event_type, summary, _, _, _) =
            classify_tool_event("debug_get_source_context", &args, "", true);
        assert_eq!(event_type, "info");
        assert!(summary.contains("current location"));
    }

    // ── classify_tool_event: unknown tool fallback ───────────────────────

    #[test]
    fn classify_tool_event_unknown_tool() {
        let args = json!({});
        let (event_type, summary, _, _, _) = classify_tool_event("some_new_tool", &args, "", true);
        assert_eq!(event_type, "mcp_tool_call");
        assert!(summary.contains("some_new_tool"));
    }

    // ── classify_tool_event: failure detail ──────────────────────────────

    #[test]
    fn classify_tool_event_set_breakpoint_failure() {
        let args = json!({"location": "main.c:10"});
        let result_json = r#"{"error": "not found"}"#;
        let (_, summary, detail, _, _) =
            classify_tool_event("gdb_set_breakpoint", &args, result_json, false);
        // Summary now includes tool name and brief error
        assert!(summary.contains("FAIL gdb_set_breakpoint"));
        assert!(summary.contains("not found"));
        // Detail contains the error message
        assert_eq!(detail.unwrap(), "not found");
    }

    #[test]
    fn classify_tool_event_evaluate_expression_failure() {
        let args = json!({"expression": "myVar"});
        let result_json = r#"{"error": "target not halted"}"#;
        let (_, summary, detail, _, _) =
            classify_tool_event("gdb_evaluate_expression", &args, result_json, false);
        assert!(summary.contains("FAIL gdb_evaluate_expression"));
        assert!(summary.contains("target not halted"));
        assert_eq!(detail.unwrap(), "target not halted");
    }

    #[test]
    fn classify_tool_event_write_variable_failure() {
        let args = json!({"expression": "x", "value": "10"});
        let result_json = r#"{"error": "target is running"}"#;
        let (_, summary, detail, _, _) =
            classify_tool_event("write_gdb_variable", &args, result_json, false);
        assert!(summary.contains("FAIL write_gdb_variable"));
        assert!(summary.contains("target is running"));
        assert_eq!(detail.unwrap(), "target is running");
    }

    #[test]
    fn classify_tool_event_mi_command_failure() {
        let args = json!({"command": "-data-evaluate-expression foo"});
        let result_json = r#"{"error": "GDB timeout"}"#;
        let (_, summary, detail, _, _) =
            classify_tool_event("gdb_send_mi_command", &args, result_json, false);
        assert!(summary.contains("FAIL gdb_send_mi_command"));
        assert!(summary.contains("GDB timeout"));
        assert_eq!(detail.unwrap(), "GDB timeout");
    }

    #[test]
    fn classify_tool_event_memory_read_failure() {
        let args = json!({"address": "0x4000", "length": 64});
        let result_json = r#"{"error": "invalid address"}"#;
        let (_, summary, detail, _, _) =
            classify_tool_event("read_memory_bytes", &args, result_json, false);
        assert!(summary.contains("FAIL memory_read"));
        assert!(summary.contains("invalid address"));
        assert_eq!(detail.unwrap(), "invalid address");
    }

    #[test]
    fn classify_tool_event_delete_breakpoint_failure() {
        let args = json!({"breakpointId": "3"});
        let result_json = r#"{"error": "breakpoint not found"}"#;
        let (_, summary, detail, _, _) =
            classify_tool_event("gdb_delete_breakpoint", &args, result_json, false);
        assert!(summary.contains("FAIL gdb_delete_breakpoint #3"));
        assert!(summary.contains("breakpoint not found"));
        assert_eq!(detail.unwrap(), "breakpoint not found");
    }

    // ── extract_error_brief ─────────────────────────────────────────────

    #[test]
    fn extract_error_brief_from_error_field() {
        let json = r#"{"error": "something went wrong"}"#;
        assert_eq!(extract_error_brief(json), "something went wrong");
    }

    #[test]
    fn extract_error_brief_from_message_field() {
        let json = r#"{"message": "GDB timeout"}"#;
        assert_eq!(extract_error_brief(json), "GDB timeout");
    }

    #[test]
    fn extract_error_brief_from_warning_field() {
        let json = r#"{"warning": "partial result"}"#;
        assert_eq!(extract_error_brief(json), "partial result");
    }

    #[test]
    fn extract_error_brief_fallback() {
        let json = r#"{"other": "data"}"#;
        assert_eq!(extract_error_brief(json), "unknown error");
    }

    #[test]
    fn extract_error_brief_empty() {
        assert_eq!(extract_error_brief("{}"), "unknown error");
    }
}
