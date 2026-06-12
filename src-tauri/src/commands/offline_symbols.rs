use std::process::{Command, Stdio};
use std::sync::Arc;
use tauri::AppHandle;

use crate::state::OfflineSymbolIndexerState;
use crate::symbols::offline_gdb::send_offline_mi_command;
use crate::symbols::offline_gdb::start_offline_gdb_reader;
use crate::types::*;
use crate::utils::mi::{escape_mi_string, extract_mi_string_field};

// Re-use helpers from symbols.rs (they are in the same crate)
use crate::commands::symbols::{
    classify_gdb_type, decode_gdb_console_text, parse_gdb_type_from_console, parse_ptype_children,
};

// Import the parse_ptype_children_from_text via the symbols module
// Actually we need to access it. Let me re-export it.

// Since parse_ptype_children_from_text is private in commands/symbols.rs,
// we need to duplicate the logic or make it pub(crate).
// For now, we'll call parse_ptype_children which handles the decode.

#[tauri::command]
pub fn start_offline_symbol_indexer(
    request: StartOfflineSymbolIndexerRequest,
    app: AppHandle,
    state: tauri::State<'_, OfflineSymbolIndexerState>,
) -> Result<OfflineSymbolIndexerStatus, String> {
    let mut guard = state.child.lock().map_err(|e| e.to_string())?;
    if guard.is_some() {
        return Err("Offline symbol indexer is already running".to_string());
    }

    let gdb_exe = request
        .gdb_path
        .as_ref()
        .filter(|p| !p.trim().is_empty())
        .map(|p| p.trim().to_string())
        .unwrap_or_else(|| "arm-none-eabi-gdb".to_string());

    let elf = request.elf_path.clone();
    if elf.is_empty() {
        return Err("ELF path is required".to_string());
    }

    let mut child = Command::new(&gdb_exe)
        .args(&["-q", "-nx", "--interpreter=mi2", &elf])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed to start offline GDB: {}", e))?;

    let stdin = child.stdin.take();
    *guard = Some(child);
    drop(guard);

    {
        let mut si = state.stdin.lock().map_err(|e| e.to_string())?;
        *si = stdin;
    }
    {
        let mut ep = state.elf_path.lock().map_err(|e| e.to_string())?;
        *ep = Some(elf);
    }

    let state_arc = Arc::new(OfflineSymbolIndexerState {
        child: Mutex::new(None),
        stdin: Mutex::new(None),
        elf_path: Mutex::new(None),
        status: Mutex::new(OfflineSymbolIndexerStatus {
            running: false,
            ready: false,
            elf_path: None,
            source_count: 0,
            variable_count: 0,
            last_error: None,
            message: String::new(),
        }),
        pending: Mutex::new(HashMap::new()),
        next_token: Mutex::new(1),
        command_lock: Mutex::new(()),
        source_count: Mutex::new(0),
        variable_count: Mutex::new(0),
    });
    {
        let mut st = state.status.lock().map_err(|e| e.to_string())?;
        st.running = true;
        st.ready = true;
        st.elf_path = Some(request.elf_path.clone());
        st.message = "Offline GDB started".to_string();
    }
    {
        let mut ep2 = state.elf_path.lock().map_err(|e| e.to_string())?;
        *ep2 = Some(request.elf_path.clone());
    }

    start_offline_gdb_reader(app.clone(), Arc::clone(&state_arc));

    Ok(state.status.lock().map_err(|e| e.to_string())?.clone())
}

use std::collections::HashMap;
use std::sync::Mutex;

#[tauri::command]
pub fn stop_offline_symbol_indexer(
    state: tauri::State<'_, OfflineSymbolIndexerState>,
) -> Result<OfflineSymbolIndexerStatus, String> {
    let mut guard = state.child.lock().map_err(|e| e.to_string())?;
    if let Some(ref mut child) = *guard {
        let _ = child.kill();
    }
    *guard = None;
    {
        let mut si = state.stdin.lock().map_err(|e| e.to_string())?;
        *si = None;
    }
    {
        let mut st = state.status.lock().map_err(|e| e.to_string())?;
        st.running = false;
        st.ready = false;
        st.message = "Offline GDB stopped".to_string();
    }
    Ok(state.status.lock().map_err(|e| e.to_string())?.clone())
}

pub fn get_offline_symbol_status_inner(
    state: &OfflineSymbolIndexerState,
) -> OfflineSymbolIndexerStatus {
    state
        .status
        .lock()
        .map(|s| s.clone())
        .unwrap_or(OfflineSymbolIndexerStatus {
            running: false,
            ready: false,
            elf_path: None,
            source_count: 0,
            variable_count: 0,
            last_error: None,
            message: "Unknown".to_string(),
        })
}

#[tauri::command]
pub fn get_offline_symbol_status(
    state: tauri::State<'_, OfflineSymbolIndexerState>,
) -> OfflineSymbolIndexerStatus {
    get_offline_symbol_status_inner(&state)
}

#[tauri::command]
pub fn offline_list_global_variables(
    request: GdbListVariablesRequest,
    _app: AppHandle,
    state: tauri::State<'_, OfflineSymbolIndexerState>,
) -> Result<GdbListVariablesResult, String> {
    let ready = state.status.lock().map_err(|e| e.to_string())?.ready;
    if !ready {
        return Err("Offline symbol indexer is not running".to_string());
    }
    let _lock = state.command_lock.lock().map_err(|e| e.to_string())?;
    let start = std::time::Instant::now();
    let include_functions = request.include_functions.unwrap_or(false);
    let include_system_files = request.include_system_files.unwrap_or(false);

    let cmd = if let Some(ref filter) = request.filter {
        let escaped = escape_mi_string(&format!("info variables {}", filter));
        format!("-interpreter-exec console \"{}\"", escaped)
    } else {
        "-interpreter-exec console \"info variables\"".to_string()
    };

    let result = send_offline_mi_command(&cmd, 12000, &state);
    let raw_response = match result {
        Ok((_token, raw)) => raw,
        Err(e) => {
            return Ok(GdbListVariablesResult {
                success: false,
                variables: vec![],
                source_files: vec![],
                raw_response: String::new(),
                elapsed_ms: start.elapsed().as_millis(),
                error: Some(e),
                diagnostics: None,
            });
        }
    };

    // Re-use the same parsing logic as gdb_list_global_variables
    // We need to call into the symbols module's helpers
    // For now, we inline the parsing since the helpers are in commands/symbols.rs
    // and making them all pub(crate) would be needed.

    // Actually, let's just call the offline_gdb_list_variables parsing approach
    // which uses parse_batch_info_variables. But that's also in commands/symbols.rs.

    // The simplest approach: duplicate the key parsing inline here.
    // But that's wasteful. Let me make the helpers pub(crate) in commands/symbols.rs.

    // For now, let's just do a simplified version that re-uses decode_gdb_console_text
    let decoded = decode_gdb_console_text(&raw_response);
    let mut variables = Vec::new();
    let mut source_files_set = std::collections::HashSet::new();
    let mut current_source_path: Option<String> = None;
    let mut current_source_basename: Option<String> = None;
    let mut current_is_system = false;
    let mut pending_file_prefix = false;

    // Import helpers we need
    use crate::utils::path::{basename_path, is_system_source_path};

    fn parse_gdb_file_header(line: &str) -> Option<String> {
        let s = line.trim();
        if s.starts_with("File ") && s.ends_with(':') {
            let path = s[5..s.len() - 1].trim().to_string();
            if !path.is_empty() {
                return Some(path);
            }
        }
        None
    }

    fn should_skip_line(line: &str) -> bool {
        let s = line.trim();
        if s.is_empty() {
            return true;
        }
        if s.starts_with("All defined variables")
            || s.starts_with("All variables matching")
            || s.starts_with("Non-debugging symbols")
            || s.starts_with("No debug info")
            || s.starts_with("No symbol")
            || s.starts_with("not defined")
        {
            return true;
        }
        if s == "variables:" || s == "Variable" {
            return true;
        }
        if s.ends_with("variables:") {
            return true;
        }
        if s.starts_with('/') || s.starts_with('\\') {
            return true;
        }
        let lower = s.to_lowercase();
        if lower.contains("gnu-tools")
            || lower.contains("newlib")
            || lower.contains("arm-none-eabi")
        {
            return true;
        }
        false
    }

    fn looks_like_var(decl: &str) -> bool {
        let s = decl.trim();
        if s.is_empty() || s.len() < 4 {
            return false;
        }
        if s.ends_with(';') {
            return true;
        }
        let lower = s.to_lowercase();
        let has = lower.contains("int")
            || lower.contains("uint")
            || lower.contains("float")
            || lower.contains("double")
            || lower.contains("char")
            || lower.contains("short")
            || lower.contains("long")
            || lower.contains("struct")
            || lower.contains("union")
            || lower.contains("enum")
            || lower.contains("volatile")
            || lower.contains("const")
            || lower.contains("static")
            || lower.contains("bool")
            || lower.contains("_bool")
            || lower.contains("signed")
            || lower.contains("unsigned")
            || lower.contains("void");
        has && s.split_whitespace().count() >= 2
    }

    fn is_func(decl: &str) -> bool {
        let s = decl.trim();
        if let Some(p) = s.find('(') {
            s[..p].split_whitespace().count() >= 1
        } else {
            false
        }
    }

    use crate::utils::path::is_c_keyword;

    fn extract_id(decl: &str) -> String {
        let s = decl.trim().trim_end_matches(';').trim();
        let s = if s.starts_with('}') { s[1..].trim() } else { s };
        let s = if let Some(eq_pos) = s.rfind('=') {
            let b = &s[..eq_pos];
            if !b.contains('{') && !b.contains('[') {
                b.trim()
            } else {
                s
            }
        } else {
            s
        };
        let parts: Vec<&str> = s.split_whitespace().collect();
        if let Some(last) = parts.last() {
            let name = last.trim_start_matches('*').trim_start_matches('&');
            let name = name.split('[').next().unwrap_or(name).trim();
            if name.is_empty() || is_c_keyword(name) {
                return String::new();
            }
            let first = name.chars().next().unwrap_or('\0');
            if !first.is_ascii_alphabetic() && first != '_' {
                return String::new();
            }
            if !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
                return String::new();
            }
            name.to_string()
        } else {
            String::new()
        }
    }

    for subline in decoded.lines() {
        let subline = subline.trim();
        if subline.is_empty() {
            continue;
        }
        if pending_file_prefix {
            pending_file_prefix = false;
            if subline.ends_with(':') {
                let path = subline.trim_end_matches(':').trim().to_string();
                if !path.is_empty() {
                    let is_sys = is_system_source_path(&path);
                    current_is_system = is_sys;
                    current_source_path = Some(path.clone());
                    current_source_basename = Some(basename_path(&path));
                    if !is_sys || include_system_files {
                        if let Some(ref base) = current_source_basename {
                            source_files_set.insert(base.clone());
                        }
                    }
                    continue;
                }
            }
        }
        if let Some(file_path) = parse_gdb_file_header(subline) {
            let is_sys = is_system_source_path(&file_path);
            current_is_system = is_sys;
            current_source_path = Some(file_path.clone());
            current_source_basename = Some(basename_path(&file_path));
            if !is_sys || include_system_files {
                if let Some(ref base) = current_source_basename {
                    source_files_set.insert(base.clone());
                }
            }
            continue;
        }
        if subline == "File" {
            pending_file_prefix = true;
            continue;
        }
        if should_skip_line(subline) {
            continue;
        }
        if current_is_system && !include_system_files {
            continue;
        }
        let decl = if let Some(colon_pos) = subline.find(':') {
            let prefix = subline[..colon_pos].trim();
            if prefix.chars().all(|c| c.is_ascii_digit()) {
                subline[colon_pos + 1..].trim()
            } else {
                subline
            }
        } else {
            subline
        };
        let decl = decl.trim();
        if decl.is_empty() || !looks_like_var(decl) {
            continue;
        }
        let is_f = is_func(decl);
        if is_f && !include_functions {
            continue;
        }
        let name = extract_id(decl);
        if name.is_empty() || name.starts_with('$') || name.starts_with('.') {
            continue;
        }
        let expr = name.clone();
        variables.push(GdbVariableSymbol {
            name,
            source_file: current_source_basename
                .clone()
                .unwrap_or_else(|| "unknown".to_string()),
            source_path: current_source_path.clone(),
            declaration: decl.to_string(),
            type_text: None,
            expression: expr,
            is_static: decl.contains("static"),
            is_function: is_f,
        });
    }

    let source_files: Vec<String> = source_files_set.into_iter().collect();
    Ok(GdbListVariablesResult {
        success: true,
        variables,
        source_files,
        raw_response,
        elapsed_ms: start.elapsed().as_millis(),
        error: None,
        diagnostics: None,
    })
}

#[tauri::command]
pub fn offline_query_type(
    request: GdbQueryTypeRequest,
    _app: AppHandle,
    state: tauri::State<'_, OfflineSymbolIndexerState>,
) -> Result<GdbTypeInfo, String> {
    let ready = state.status.lock().map_err(|e| e.to_string())?.ready;
    if !ready {
        return Err("Offline symbol indexer is not running".to_string());
    }
    let escaped = escape_mi_string(&format!("whatis {}", request.expression));
    let cmd = format!("-interpreter-exec console \"{}\"", escaped);
    let result = send_offline_mi_command(&cmd, 4000, &state);
    let (raw_whatis, type_name, success, error) = match result {
        Ok((_token, raw)) => {
            let tn = parse_gdb_type_from_console(&raw);
            if tn.is_some() {
                (raw, tn, true, None)
            } else if raw.contains("^error") {
                let msg = extract_mi_string_field(&raw, "msg")
                    .unwrap_or_else(|| "whatis failed".to_string());
                (raw, None, false, Some(msg))
            } else {
                let tn2 = parse_gdb_type_from_console(&raw);
                let has_type = tn2.is_some();
                let err = if has_type {
                    None
                } else {
                    Some("Could not parse type from output".to_string())
                };
                (raw, tn2, has_type, err)
            }
        }
        Err(e) => (String::new(), None, false, Some(e)),
    };
    let (value_type_hint, drawable, expandable) = if let Some(ref tn) = type_name {
        classify_gdb_type(tn)
    } else {
        (None, false, false)
    };
    Ok(GdbTypeInfo {
        expression: request.expression.clone(),
        success,
        type_name,
        raw_whatis,
        raw_ptype: None,
        value_type_hint,
        drawable,
        expandable,
        error,
    })
}

#[tauri::command]
pub fn offline_expand_expression(
    request: GdbExpandExpressionRequest,
    _app: AppHandle,
    state: tauri::State<'_, OfflineSymbolIndexerState>,
) -> Result<GdbExpandExpressionResult, String> {
    let ready = state.status.lock().map_err(|e| e.to_string())?.ready;
    if !ready {
        return Err("Offline symbol indexer is not running".to_string());
    }
    let expr = &request.expression;
    let escaped = escape_mi_string(&format!("ptype {}", expr));
    let cmd = format!("-interpreter-exec console \"{}\"", escaped);
    let result = send_offline_mi_command(&cmd, 4000, &state);
    let (raw_ptype, type_name) = match result {
        Ok((_token, raw)) => {
            let decoded = decode_gdb_console_text(&raw);
            let cleaned = decoded.trim().to_string();
            let tn = parse_gdb_type_from_console(&raw);
            (cleaned, tn)
        }
        Err(e) => {
            return Ok(GdbExpandExpressionResult {
                success: false,
                expression: expr.to_string(),
                type_name: None,
                children: vec![],
                raw_ptype: String::new(),
                error: Some(format!("ptype failed: {}", e)),
            })
        }
    };
    let children = parse_ptype_children(&raw_ptype, expr, request.max_array_items.unwrap_or(16));
    Ok(GdbExpandExpressionResult {
        success: true,
        expression: expr.to_string(),
        type_name,
        children,
        raw_ptype,
        error: None,
    })
}
