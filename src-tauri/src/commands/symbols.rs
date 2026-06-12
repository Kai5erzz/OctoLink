use std::process::{Command, Stdio};
use tauri::AppHandle;

use crate::gdb::mi::send_gdb_mi_command_wait;
use crate::gdb::watch_display::{extract_gdb_console_text, parse_display_line};
use crate::state::GdbProcessState;
use crate::symbols::elf::classify_nm_type;
use crate::symbols::nm::{resolve_nm_exe_path, resolve_nm_path};
use crate::symbols::offline_gdb::{head_str, run_offline_gdb_batch, run_offline_gdb_batch_out};
use crate::types::*;
use crate::utils::mi::{escape_mi_string, extract_mi_string_field};
use crate::utils::path::{basename_path, is_c_keyword, is_system_source_path};
use crate::utils::process::check_child_alive;
use crate::utils::time::timestamp_ms;

// ── Display Watch ─────────────────────────────────────────────────────────

#[tauri::command]
pub fn configure_gdb_display_watch(
    request: DisplayWatchConfigRequest,
    app: AppHandle,
    state: tauri::State<'_, GdbProcessState>,
) -> Result<DisplayWatchConfigResult, String> {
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

    let mut all_raw = String::new();
    let mut display_map: Vec<DisplayWatchItem> = Vec::new();

    let clear_cmd = "-interpreter-exec console \"delete display\"";
    let (_, raw) = send_gdb_mi_command_wait(clear_cmd, 2000, &state, Some(&app), true)?;
    all_raw.push_str(&raw);
    all_raw.push('\n');

    for expr in &request.expressions {
        let escaped = escape_mi_string(expr);
        let cmd = format!("-interpreter-exec console \"display {}\"", escaped);
        let (_, raw) = send_gdb_mi_command_wait(&cmd, 2000, &state, Some(&app), true)?;
        all_raw.push_str(&raw);
        all_raw.push('\n');

        let console_text = extract_gdb_console_text(&raw);
        let mut found = false;
        for line in console_text.lines() {
            if let Some((idx, parsed_expr, _)) = parse_display_line(line) {
                display_map.push(DisplayWatchItem {
                    index: idx,
                    expression: if parsed_expr.is_empty() {
                        expr.clone()
                    } else {
                        parsed_expr
                    },
                });
                found = true;
                break;
            }
        }
        if !found {
            let idx = display_map.len() as u32 + 1;
            display_map.push(DisplayWatchItem {
                index: idx,
                expression: expr.clone(),
            });
        }
    }

    {
        let mut map = state.display_watch_map.lock().map_err(|e| e.to_string())?;
        map.clear();
        for item in &display_map {
            map.insert(item.index, item.expression.clone());
        }
    }

    Ok(DisplayWatchConfigResult {
        success: true,
        display_map,
        raw_response: all_raw,
        error: None,
    })
}

#[tauri::command]
pub fn poll_gdb_display(
    request: DisplayPollRequest,
    app: AppHandle,
    state: tauri::State<'_, GdbProcessState>,
) -> Result<DisplayPollResult, String> {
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

    let timeout = request.timeout_ms.unwrap_or(500);
    let poll_start = timestamp_ms();

    let cmd = "-interpreter-exec console \"display\"";
    let (_, raw) = send_gdb_mi_command_wait(cmd, timeout, &state, Some(&app), false)?;

    let console_text = extract_gdb_console_text(&raw);
    let display_map = state
        .display_watch_map
        .lock()
        .unwrap_or_else(|e| e.into_inner());

    let mut values: Vec<DisplayPollValue> = Vec::new();

    for line in console_text.lines() {
        if let Some((index, parsed_expr, value)) = parse_display_line(line) {
            let expression = display_map
                .get(&index)
                .cloned()
                .unwrap_or_else(|| parsed_expr.clone());

            values.push(DisplayPollValue {
                index,
                expression,
                success: true,
                value: Some(value),
                raw_line: line.to_string(),
                error: None,
                timestamp_ms: timestamp_ms(),
            });
        }
    }

    for (idx, expr) in display_map.iter() {
        if !values.iter().any(|v| v.index == *idx) {
            values.push(DisplayPollValue {
                index: *idx,
                expression: expr.clone(),
                success: false,
                value: None,
                raw_line: String::new(),
                error: Some("No display output found for this index".to_string()),
                timestamp_ms: timestamp_ms(),
            });
        }
    }

    Ok(DisplayPollResult {
        success: values.iter().all(|v| v.success),
        values,
        raw_response: raw,
        elapsed_ms: timestamp_ms() - poll_start,
        error: None,
    })
}

// ── File I/O ──────────────────────────────────────────────────────────────

#[tauri::command]
pub fn read_text_file(path: String) -> Result<String, String> {
    std::fs::read_to_string(&path).map_err(|e| format!("Failed to read {}: {}", path, e))
}

#[tauri::command]
pub fn write_text_file(path: String, contents: String) -> Result<(), String> {
    if let Some(parent) = std::path::Path::new(&path).parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create directory: {}", e))?;
    }
    std::fs::write(&path, &contents).map_err(|e| format!("Failed to write {}: {}", path, e))
}

#[tauri::command]
pub fn get_file_fingerprint(path: String) -> Result<FileFingerprint, String> {
    let meta = std::fs::metadata(&path).map_err(|e| format!("Cannot read file: {}", e))?;
    let modified = meta
        .modified()
        .map_err(|e| format!("Cannot read mtime: {}", e))?;
    let ms = modified
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    Ok(FileFingerprint {
        size: meta.len(),
        modified_ms: ms,
    })
}

// ── ELF Symbol Browser ────────────────────────────────────────────────────

#[tauri::command]
pub fn list_elf_symbols(request: ListElfSymbolsRequest) -> Result<ListElfSymbolsResult, String> {
    let start = std::time::Instant::now();
    let elf_path = request.elf_path.trim().to_string();
    if elf_path.is_empty() {
        return Ok(ListElfSymbolsResult {
            success: false,
            symbols: vec![],
            raw_count: 0,
            elapsed_ms: start.elapsed().as_millis(),
            command: String::new(),
            error: Some("ELF path is empty".to_string()),
        });
    }

    if !std::path::Path::new(&elf_path).exists() {
        return Ok(ListElfSymbolsResult {
            success: false,
            symbols: vec![],
            raw_count: 0,
            elapsed_ms: start.elapsed().as_millis(),
            command: String::new(),
            error: Some(format!("ELF file not found: {}", elf_path)),
        });
    }

    let nm_exe = if let Some(ref nm) = request.nm_path {
        if !nm.trim().is_empty() {
            nm.trim().to_string()
        } else {
            resolve_nm_path(request.toolchain_bin_dir.as_deref())
        }
    } else {
        resolve_nm_path(request.toolchain_bin_dir.as_deref())
    };

    let include_functions = request.include_functions.unwrap_or(false);
    let max_symbols = request.max_symbols.unwrap_or(5000);

    let args = vec![
        "--defined-only",
        "--print-size",
        "--numeric-sort",
        &elf_path,
    ];
    let cmd_str = format!("{} {}", nm_exe, args.join(" "));

    let output = Command::new(&nm_exe)
        .args(&args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .map_err(|e| format!("Failed to run {}: {}", nm_exe, e));

    let output = match output {
        Ok(o) => o,
        Err(e) => {
            return Ok(ListElfSymbolsResult {
                success: false,
                symbols: vec![],
                raw_count: 0,
                elapsed_ms: start.elapsed().as_millis(),
                command: cmd_str,
                error: Some(e),
            });
        }
    };

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Ok(ListElfSymbolsResult {
            success: false,
            symbols: vec![],
            raw_count: 0,
            elapsed_ms: start.elapsed().as_millis(),
            command: cmd_str,
            error: Some(format!(
                "nm failed (exit {}): {}",
                output.status.code().unwrap_or(-1),
                stderr.trim()
            )),
        });
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    let mut symbols = Vec::new();
    let mut raw_count = 0;

    for line in stdout.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        raw_count += 1;

        let parts: Vec<&str> = line.split_whitespace().collect();
        let (address, size, symbol_type, name) = if parts.len() >= 4 {
            let sz = u64::from_str_radix(parts[1], 16).ok();
            (
                parts[0].to_string(),
                sz,
                parts[2].to_string(),
                parts[3..].join(" "),
            )
        } else if parts.len() == 3 {
            (
                parts[0].to_string(),
                None,
                parts[1].to_string(),
                parts[2].to_string(),
            )
        } else {
            continue;
        };

        if name.is_empty() {
            continue;
        }
        if name.starts_with('$') {
            continue;
        }
        if name.contains('.') {
            continue;
        }

        let type_char = symbol_type.chars().next().unwrap_or('?');
        let (section_hint, is_function, is_variable) = classify_nm_type(&type_char.to_string());

        if is_function && !include_functions {
            continue;
        }

        symbols.push(ElfSymbol {
            name,
            address: format!("0x{}", address),
            size,
            symbol_type,
            section_hint: section_hint.to_string(),
            is_function,
            is_variable,
        });

        if symbols.len() >= max_symbols {
            break;
        }
    }

    Ok(ListElfSymbolsResult {
        success: true,
        symbols,
        raw_count,
        elapsed_ms: start.elapsed().as_millis(),
        command: cmd_str,
        error: None,
    })
}

// ── GDB Type Query ────────────────────────────────────────────────────────

pub(crate) fn classify_gdb_type(type_name: &str) -> (Option<String>, bool, bool) {
    let t = type_name.trim();
    let lower = t.to_lowercase();
    let clean = lower
        .replace("volatile ", "")
        .replace("const ", "")
        .replace("static ", "");

    if clean == "float" || clean == "volatile float" {
        return (Some("float".to_string()), true, false);
    }
    if clean == "double" {
        return (Some("float".to_string()), true, false);
    }
    if clean == "int8_t" || clean == "signed char" || clean == "char" {
        return (Some("i8".to_string()), true, false);
    }
    if clean == "uint8_t" || clean == "unsigned char" {
        return (Some("u8".to_string()), true, false);
    }
    if clean == "int16_t" || clean == "short" || clean == "signed short" || clean == "short int" {
        return (Some("i16".to_string()), true, false);
    }
    if clean == "uint16_t" || clean == "unsigned short" || clean == "unsigned short int" {
        return (Some("u16".to_string()), true, false);
    }
    if clean == "int32_t"
        || clean == "int"
        || clean == "long"
        || clean == "signed int"
        || clean == "long int"
    {
        return (Some("i32".to_string()), true, false);
    }
    if clean == "uint32_t"
        || clean == "unsigned int"
        || clean == "unsigned long"
        || clean == "unsigned"
        || clean == "unsigned long int"
    {
        return (Some("u32".to_string()), true, false);
    }
    if clean == "int64_t" || clean == "long long" || clean == "signed long long" {
        return (Some("i32".to_string()), true, false);
    }
    if clean == "uint64_t" || clean == "unsigned long long" {
        return (Some("u32".to_string()), true, false);
    }
    if clean == "bool" || clean == "_Bool" {
        return (Some("u8".to_string()), true, false);
    }
    if t.ends_with('*') || t.ends_with(" *") {
        return (Some("u32".to_string()), true, true);
    }
    if lower.starts_with("enum ") {
        return (Some("i32".to_string()), true, false);
    }
    if lower.starts_with("struct ") || lower.starts_with("union ") || lower.starts_with("class ") {
        return (None, false, true);
    }
    if t.contains('[') {
        return (None, false, true);
    }
    if t.contains('(') {
        return (None, false, false);
    }
    (None, true, false)
}

pub(crate) fn parse_gdb_type_from_console(raw: &str) -> Option<String> {
    for line in raw.lines() {
        let line = line.trim();
        let content = if line.starts_with("~\"") {
            &line[2..]
        } else {
            line
        };
        let content = content
            .trim_end_matches("\\n\"")
            .trim_end_matches('"')
            .trim();

        if let Some(pos) = content.find("type = ") {
            let type_str = &content[pos + 7..];
            let type_str = type_str.trim().trim_end_matches(';').trim();
            if !type_str.is_empty() {
                return Some(type_str.to_string());
            }
        }
    }
    None
}

#[tauri::command]
pub fn gdb_query_type(
    request: GdbQueryTypeRequest,
    app: AppHandle,
    state: tauri::State<'_, GdbProcessState>,
) -> Result<GdbTypeInfo, String> {
    let expr = request.expression.trim().to_string();
    if expr.is_empty() {
        return Ok(GdbTypeInfo {
            expression: String::new(),
            success: false,
            type_name: None,
            raw_whatis: String::new(),
            raw_ptype: None,
            value_type_hint: None,
            drawable: false,
            expandable: false,
            error: Some("Expression is empty".to_string()),
        });
    }

    let _lock = state.command_lock.lock().map_err(|e| e.to_string())?;

    let escaped = escape_mi_string(&format!("whatis {}", expr));
    let cmd_body = format!("-interpreter-exec console \"{}\"", escaped);
    let whatis_result = send_gdb_mi_command_wait(&cmd_body, 2000, &state, Some(&app), false);

    let (raw_whatis, type_name, success, error) = match whatis_result {
        Ok((_token, raw)) => {
            let tn = parse_gdb_type_from_console(&raw);
            if tn.is_some() {
                (raw, tn, true, None)
            } else if raw.contains("^error") {
                let msg = extract_mi_string_field(&raw, "msg")
                    .unwrap_or_else(|| "whatis failed".to_string());
                (raw, None, false, Some(msg))
            } else {
                let tn = parse_gdb_type_from_console(&raw);
                let has_type = tn.is_some();
                let err = if has_type {
                    None
                } else {
                    Some("Could not parse type from output".to_string())
                };
                (raw, tn, has_type, err)
            }
        }
        Err(e) => (String::new(), None, false, Some(e)),
    };

    let raw_ptype = if request.include_ptype.unwrap_or(false) && success {
        let escaped = escape_mi_string(&format!("ptype {}", expr));
        let cmd_body = format!("-interpreter-exec console \"{}\"", escaped);
        match send_gdb_mi_command_wait(&cmd_body, 2000, &state, Some(&app), false) {
            Ok((_token, raw)) => Some(raw),
            Err(_) => None,
        }
    } else {
        None
    };

    let (value_type_hint, drawable, expandable) = if let Some(ref tn) = type_name {
        classify_gdb_type(tn)
    } else {
        (None, false, false)
    };

    Ok(GdbTypeInfo {
        expression: expr,
        success,
        type_name,
        raw_whatis,
        raw_ptype,
        value_type_hint,
        drawable,
        expandable,
        error,
    })
}

// ── GDB List Global Variables ─────────────────────────────────────────────

fn decode_gdb_escaped_string(s: &str) -> String {
    let mut out = String::new();
    let mut chars = s.chars();
    while let Some(c) = chars.next() {
        if c == '\\' {
            match chars.next() {
                Some('n') => out.push('\n'),
                Some('t') => out.push('\t'),
                Some('r') => out.push('\r'),
                Some('"') => out.push('"'),
                Some('\\') => out.push('\\'),
                Some(other) => {
                    out.push('\\');
                    out.push(other);
                }
                None => out.push('\\'),
            }
        } else {
            out.push(c);
        }
    }
    out
}

pub(crate) fn decode_gdb_console_text(raw: &str) -> String {
    let mut out = String::new();
    for line in raw.lines() {
        let s = line.trim();
        if s.starts_with("~\"") {
            let mut payload = &s[2..];
            if payload.ends_with('"') {
                payload = &payload[..payload.len() - 1];
            }
            let decoded = decode_gdb_escaped_string(payload);
            out.push_str(&decoded);
            continue;
        }
    }
    out
}

fn extract_last_identifier(decl: &str) -> String {
    let s = decl.trim().trim_end_matches(';').trim();
    let s = if s.starts_with('}') { s[1..].trim() } else { s };
    let s = if let Some(eq_pos) = s.rfind('=') {
        let before_eq = &s[..eq_pos];
        if !before_eq.contains('{') && !before_eq.contains('[') {
            before_eq.trim()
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

fn is_function_declaration(decl: &str) -> bool {
    let s = decl.trim();
    if let Some(paren_pos) = s.find('(') {
        let before = &s[..paren_pos];
        if before.split_whitespace().count() >= 1 {
            return true;
        }
    }
    false
}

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

fn should_skip_info_variables_line(line: &str) -> bool {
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
    if lower.contains("gnu-tools") || lower.contains("newlib") || lower.contains("arm-none-eabi") {
        return true;
    }
    false
}

fn looks_like_variable_declaration(decl: &str) -> bool {
    let s = decl.trim();
    if s.is_empty() || s.len() < 4 {
        return false;
    }
    if s.ends_with(';') {
        return true;
    }
    let lower = s.to_lowercase();
    let has_type_keyword = lower.contains("int")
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
    if !has_type_keyword {
        return false;
    }
    s.split_whitespace().count() >= 2
}

#[tauri::command]
pub fn gdb_list_global_variables(
    request: GdbListVariablesRequest,
    app: AppHandle,
    state: tauri::State<'_, GdbProcessState>,
) -> Result<GdbListVariablesResult, String> {
    let _lock = state.command_lock.lock().map_err(|e| e.to_string())?;
    let start = std::time::Instant::now();
    let include_static = request.include_static.unwrap_or(true);
    let include_functions = request.include_functions.unwrap_or(false);
    let include_system_files = request.include_system_files.unwrap_or(false);
    let max_variables = request.max_variables.unwrap_or(50000).min(100000);

    let cmd = if let Some(ref filter) = request.filter {
        let escaped = escape_mi_string(&format!("info variables {}", filter));
        format!("-interpreter-exec console \"{}\"", escaped)
    } else {
        "-interpreter-exec console \"info variables\"".to_string()
    };

    let result = send_gdb_mi_command_wait(&cmd, 8000, &state, Some(&app), false);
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

    let decoded = decode_gdb_console_text(&raw_response);
    let mut variables = Vec::new();
    let mut source_files_set = std::collections::HashSet::new();
    let mut current_source_path: Option<String> = None;
    let mut current_source_basename: Option<String> = None;
    let mut current_is_system = false;
    let mut pending_file_prefix = false;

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

        if should_skip_info_variables_line(subline) {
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
        if decl.is_empty() || !looks_like_variable_declaration(decl) {
            continue;
        }

        let is_func = is_function_declaration(decl);
        if is_func && !include_functions {
            continue;
        }

        let name = extract_last_identifier(decl);
        if name.is_empty() || name.starts_with('$') || name.starts_with('.') {
            continue;
        }

        let is_static = decl.starts_with("static ");
        if !include_static && is_static {
            continue;
        }

        let source_path = current_source_path.clone().unwrap_or_default();
        let source_file = current_source_basename
            .clone()
            .unwrap_or_else(|| basename_path(&source_path));

        variables.push(GdbVariableSymbol {
            name: name.clone(),
            source_file,
            source_path: if source_path.is_empty() {
                None
            } else {
                Some(source_path)
            },
            declaration: decl.to_string(),
            type_text: None,
            expression: name,
            is_static,
            is_function: is_func,
        });

        if variables.len() >= max_variables {
            break;
        }
    }

    let mut source_files: Vec<String> = source_files_set.into_iter().collect();
    source_files.sort();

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

// ── GDB Expand Expression ─────────────────────────────────────────────────

fn has_top_level_braces(text: &str) -> bool {
    let lower = text.to_lowercase();
    if lower.contains("struct {") || lower.contains("struct ") && lower.contains('{') {
        return true;
    }
    if lower.contains("union {") || lower.contains("union ") && lower.contains('{') {
        return true;
    }
    if lower.contains("class {") || lower.contains("class ") && lower.contains('{') {
        return true;
    }
    if text.contains('{') && text.contains('}') {
        let first_brace = text.find('{').unwrap_or(0);
        let before = &text[..first_brace].to_lowercase();
        if !before.ends_with('[') {
            return true;
        }
    }
    false
}

fn parse_struct_children_with_access(
    ptype_text: &str,
    parent_expr: &str,
    force_pointer_access: bool,
) -> Vec<GdbExpressionChild> {
    let mut children = Vec::new();
    let pointer_parent = force_pointer_access || ptype_text.trim().contains('*');

    let in_braces = if let Some(start) = ptype_text.find('{') {
        if let Some(end) = ptype_text.rfind('}') {
            &ptype_text[start + 1..end]
        } else {
            return children;
        }
    } else {
        return children;
    };

    for line in in_braces.lines() {
        let line = line.trim();
        if line.is_empty() || line == "public:" || line == "private:" || line == "protected:" {
            continue;
        }
        if line.contains('(') {
            continue;
        }
        let line = line.trim_end_matches(';').trim();
        if line.is_empty() {
            continue;
        }

        let field_name = extract_last_identifier(line);
        if field_name.is_empty() {
            continue;
        }

        let child_expr = if pointer_parent {
            format!("{}->{}", parent_expr, field_name)
        } else {
            format!("{}.{}", parent_expr, field_name)
        };

        let lower = line.to_lowercase();
        let is_array_field = line.contains('[');
        let is_struct_field = lower.starts_with("struct ")
            || lower.starts_with("union ")
            || lower.starts_with("class ")
            || line.starts_with('}');

        let (vt, drawable, expandable) = if is_array_field || is_struct_field {
            (None, false, true)
        } else {
            classify_gdb_type(line)
        };

        children.push(GdbExpressionChild {
            name: field_name,
            expression: child_expr,
            type_name: Some(line.to_string()),
            value_type_hint: vt,
            drawable,
            expandable,
            child_kind: "field".to_string(),
        });
    }

    children
}

fn parse_struct_children(ptype_text: &str, parent_expr: &str) -> Vec<GdbExpressionChild> {
    parse_struct_children_with_access(ptype_text, parent_expr, false)
}

fn strip_gdb_type_prefix(text: &str) -> String {
    let s = text.trim();
    if let Some(rest) = s.strip_prefix("type =") {
        rest.trim().to_string()
    } else if let Some(rest) = s.strip_prefix("type ") {
        rest.trim_start_matches('=').trim().to_string()
    } else {
        s.to_string()
    }
}

fn parse_array_length(range_text: &str) -> Option<usize> {
    let s = range_text.trim();
    if s.is_empty() {
        return None;
    }
    if let Ok(size) = s.parse::<usize>() {
        return if size > 0 { Some(size) } else { None };
    }
    if let Some((start, end)) = s.split_once("..") {
        let start = start.trim().parse::<isize>().ok()?;
        let end = end.trim().parse::<isize>().ok()?;
        if end >= start {
            let len = (end - start + 1) as usize;
            return if len > 0 { Some(len) } else { None };
        }
    }
    None
}

fn brace_depth_at(text: &str, byte_pos: usize) -> i32 {
    let mut depth = 0;
    for (idx, ch) in text.char_indices() {
        if idx >= byte_pos {
            break;
        }
        match ch {
            '{' => depth += 1,
            '}' => depth -= 1,
            _ => {}
        }
    }
    depth
}

fn parse_array_children(
    parent_expr: &str,
    len: usize,
    max_array: usize,
    element_type: Option<&str>,
) -> Vec<GdbExpressionChild> {
    let mut children = Vec::new();
    let count = len.min(max_array);
    let element_type = element_type.map(str::trim).filter(|s| !s.is_empty());
    let (value_type_hint, drawable, expandable) = if let Some(t) = element_type {
        let (vt, d, e) = classify_gdb_type(t);
        let lower = t.to_lowercase();
        let structural = lower.starts_with("struct ")
            || lower.starts_with("union ")
            || lower.starts_with("class ")
            || lower.contains('{')
            || lower.contains('[');
        let unknown_typedef = vt.is_none()
            && d
            && !e
            && !structural
            && t.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
            && (lower.ends_with("_t") || lower.contains("obj") || lower.contains("object"));
        (
            vt,
            d && !structural && !unknown_typedef,
            e || structural || unknown_typedef,
        )
    } else {
        (None, true, true)
    };
    for i in 0..count {
        children.push(GdbExpressionChild {
            name: format!("[{}]", i),
            expression: format!("{}[{}]", parent_expr, i),
            type_name: element_type.map(|s| s.to_string()),
            value_type_hint: value_type_hint.clone(),
            drawable,
            expandable,
            child_kind: "array_item".to_string(),
        });
    }
    children
}

fn parse_top_level_array_type(ptype_text: &str) -> Option<(usize, String)> {
    let text = ptype_text.trim().trim_end_matches(';').trim();
    let mut bracket_start = None;
    for (idx, ch) in text.char_indices() {
        if ch == '[' && brace_depth_at(text, idx) == 0 {
            bracket_start = Some(idx);
            break;
        }
    }
    let bracket_start = bracket_start?;
    let bracket_end = text[bracket_start + 1..].find(']')? + bracket_start + 1;
    let len = parse_array_length(&text[bracket_start + 1..bracket_end])?;
    let suffix = text[bracket_end + 1..].trim();
    let suffix_is_type_body = suffix.starts_with('{')
        || suffix.starts_with("struct ")
        || suffix.starts_with("union ")
        || suffix.starts_with("class ")
        || suffix.contains('{');
    if !suffix.is_empty()
        && !suffix_is_type_body
        && !suffix
            .chars()
            .all(|ch| ch.is_ascii_whitespace() || matches!(ch, '[' | ']' | '.' | '-' | '0'..='9'))
    {
        return None;
    }
    let mut element_type = strip_gdb_type_prefix(&text[..bracket_start]);
    if !suffix.is_empty() {
        element_type.push(' ');
        element_type.push_str(suffix);
    }
    Some((len, element_type.trim().to_string()))
}

pub(crate) fn parse_ptype_children(
    raw_ptype: &str,
    parent_expr: &str,
    max_array: usize,
) -> Vec<GdbExpressionChild> {
    let ptype_text = decode_gdb_console_text(raw_ptype);
    parse_ptype_children_from_text(&ptype_text, parent_expr, max_array)
}

fn parse_ptype_children_from_text(
    ptype_text: &str,
    parent_expr: &str,
    max_array: usize,
) -> Vec<GdbExpressionChild> {
    let text = ptype_text.trim();
    if text.is_empty() {
        return vec![];
    }
    if let Some((len, element_type)) = parse_top_level_array_type(text) {
        return parse_array_children(parent_expr, len, max_array, Some(&element_type));
    }
    if has_top_level_braces(text) {
        return parse_struct_children(text, parent_expr);
    }
    vec![]
}

fn parse_pointer_target_children_from_text(
    ptype_text: &str,
    parent_expr: &str,
    max_array: usize,
) -> Vec<GdbExpressionChild> {
    let text = ptype_text.trim();
    if text.is_empty() {
        return vec![];
    }
    if let Some((len, element_type)) = parse_top_level_array_type(text) {
        return parse_array_children(parent_expr, len, max_array, Some(&element_type));
    }
    if has_top_level_braces(text) {
        return parse_struct_children_with_access(text, parent_expr, true);
    }
    vec![]
}

fn parse_array_children_from_type_name(
    type_name: Option<&str>,
    parent_expr: &str,
    max_array: usize,
) -> Vec<GdbExpressionChild> {
    if let Some(type_name) = type_name {
        if let Some((len, element_type)) = parse_top_level_array_type(type_name) {
            return parse_array_children(parent_expr, len, max_array, Some(&element_type));
        }
    }
    vec![]
}

fn is_pointer_type_name(type_name: Option<&str>) -> bool {
    type_name
        .map(|t| {
            let t = t.trim();
            t.ends_with('*') || t.ends_with(" *")
        })
        .unwrap_or(false)
}

#[tauri::command]
pub fn gdb_expand_expression(
    request: GdbExpandExpressionRequest,
    app: AppHandle,
    state: tauri::State<'_, GdbProcessState>,
) -> Result<GdbExpandExpressionResult, String> {
    let _lock = state.command_lock.lock().map_err(|e| e.to_string())?;
    let expr = request.expression.trim();
    if expr.is_empty() {
        return Ok(GdbExpandExpressionResult {
            success: false,
            expression: String::new(),
            type_name: None,
            children: vec![],
            raw_ptype: String::new(),
            error: Some("Expression is empty".to_string()),
        });
    }
    let max_array = request.max_array_items.unwrap_or(16);

    let escaped_whatis = escape_mi_string(&format!("whatis {}", expr));
    let cmd_whatis = format!("-interpreter-exec console \"{}\"", escaped_whatis);
    let type_name = match send_gdb_mi_command_wait(&cmd_whatis, 2000, &state, Some(&app), false) {
        Ok((_token, raw)) => parse_gdb_type_from_console(&raw),
        Err(_) => None,
    };

    let escaped_ptype = escape_mi_string(&format!("ptype {}", expr));
    let cmd_ptype = format!("-interpreter-exec console \"{}\"", escaped_ptype);
    let raw_ptype = match send_gdb_mi_command_wait(&cmd_ptype, 4000, &state, Some(&app), false) {
        Ok((_token, raw)) => raw,
        Err(e) => {
            return Ok(GdbExpandExpressionResult {
                success: false,
                expression: expr.to_string(),
                type_name,
                children: vec![],
                raw_ptype: String::new(),
                error: Some(format!("ptype failed: {}", e)),
            });
        }
    };

    let array_children = parse_array_children_from_type_name(type_name.as_deref(), expr, max_array);
    let mut children = if !array_children.is_empty() {
        array_children
    } else {
        parse_ptype_children(&raw_ptype, expr, max_array)
    };
    let mut result_raw_ptype = raw_ptype;
    if children.is_empty() && is_pointer_type_name(type_name.as_deref()) {
        let escaped_deref_ptype = escape_mi_string(&format!("ptype *({})", expr));
        let cmd_deref_ptype = format!("-interpreter-exec console \"{}\"", escaped_deref_ptype);
        if let Ok((_token, raw)) =
            send_gdb_mi_command_wait(&cmd_deref_ptype, 4000, &state, Some(&app), false)
        {
            let decoded = decode_gdb_console_text(&raw);
            let cleaned = if decoded.trim().is_empty() {
                raw.clone()
            } else {
                decoded
            };
            let deref_children = parse_pointer_target_children_from_text(&cleaned, expr, max_array);
            if !deref_children.is_empty() {
                children = deref_children;
                result_raw_ptype = raw;
            }
        }
    }

    Ok(GdbExpandExpressionResult {
        success: true,
        expression: expr.to_string(),
        type_name,
        children,
        raw_ptype: result_raw_ptype,
        error: None,
    })
}

// ── Offline GDB Commands ──────────────────────────────────────────────────

fn decode_gdb_text_auto(raw: &str) -> String {
    let mi = decode_gdb_console_text(raw);
    if !mi.trim().is_empty() {
        return mi;
    }
    raw.to_string()
}

fn parse_batch_info_variables(raw: &str) -> (Vec<GdbVariableSymbol>, Vec<String>) {
    let mut variables = Vec::new();
    let mut source_files_set = std::collections::HashSet::new();
    let mut current_source_path: Option<String> = None;
    let mut current_source_basename: Option<String> = None;
    let mut pending_file_prefix = false;

    let decoded = decode_gdb_text_auto(raw);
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
                    current_source_path = Some(path.clone());
                    current_source_basename = Some(basename_path(&path));
                    source_files_set.insert(basename_path(&path));
                    continue;
                }
            }
        }
        if let Some(file_path) = parse_gdb_file_header(subline) {
            current_source_path = Some(file_path.clone());
            current_source_basename = Some(basename_path(&file_path));
            source_files_set.insert(basename_path(&file_path));
            continue;
        }
        if subline == "File" {
            pending_file_prefix = true;
            continue;
        }
        if should_skip_info_variables_line(subline) {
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
        if decl.is_empty() || !looks_like_variable_declaration(decl) {
            continue;
        }
        if is_function_declaration(decl) {
            continue;
        }
        let name = extract_last_identifier(decl);
        if name.is_empty() || name.starts_with('$') || name.starts_with('.') {
            continue;
        }
        variables.push(GdbVariableSymbol {
            name: name.clone(),
            source_file: current_source_basename
                .clone()
                .unwrap_or_else(|| "unknown".to_string()),
            source_path: current_source_path.clone(),
            declaration: decl.to_string(),
            type_text: None,
            expression: name,
            is_static: decl.contains("static"),
            is_function: false,
        });
    }
    let source_files: Vec<String> = source_files_set.into_iter().collect();
    (variables, source_files)
}

#[tauri::command]
pub fn offline_gdb_list_variables(
    req: OfflineListRequest,
) -> Result<GdbListVariablesResult, String> {
    let gdb_exe = req
        .gdb_path
        .as_deref()
        .unwrap_or("arm-none-eabi-gdb")
        .to_string();
    let start = std::time::Instant::now();
    let out = run_offline_gdb_batch_out(
        &gdb_exe,
        &req.elf_path,
        &[
            "set pagination off",
            "set print elements 0",
            "info variables",
        ],
        25,
    )?;
    let raw = out.combined.clone();
    let (variables, source_files) = parse_batch_info_variables(&raw);
    let has_vars = !variables.is_empty();
    let diag = OfflineGdbDiagnostics {
        command_display: out.command_display,
        gdb_path: gdb_exe,
        elf_path: req.elf_path.clone(),
        exit_code: out.exit_code,
        timed_out: out.timed_out,
        stdout_head: head_str(&out.stdout, 2000),
        stderr_head: head_str(&out.stderr, 2000),
        stdout_len: out.stdout.len(),
        stderr_len: out.stderr.len(),
    };
    Ok(GdbListVariablesResult {
        success: has_vars,
        variables,
        source_files,
        raw_response: raw,
        elapsed_ms: start.elapsed().as_millis(),
        error: if has_vars {
            None
        } else {
            Some("Offline GDB produced no variables".into())
        },
        diagnostics: Some(diag),
    })
}

#[tauri::command]
pub fn offline_gdb_query_type(req: OfflineQueryRequest) -> Result<GdbTypeInfo, String> {
    let gdb_exe = req.gdb_path.as_deref().unwrap_or("arm-none-eabi-gdb");
    let cmd = format!("whatis {}", req.expression);
    let raw = run_offline_gdb_batch(gdb_exe, &req.elf_path, &["set pagination off", &cmd], 15)?;
    let decoded = decode_gdb_console_text(&raw);
    let cleaned = decoded.trim().to_string();
    let type_name = parse_gdb_type_from_console(&raw);
    let (value_type_hint, drawable, expandable) = if let Some(ref tn) = type_name {
        classify_gdb_type(tn)
    } else {
        (None, false, false)
    };
    Ok(GdbTypeInfo {
        expression: req.expression.clone(),
        success: true,
        type_name,
        raw_whatis: cleaned,
        raw_ptype: None,
        value_type_hint,
        drawable,
        expandable,
        error: None,
    })
}

#[tauri::command]
pub fn offline_gdb_expand_expression(
    req: OfflineExpandRequest,
) -> Result<GdbExpandExpressionResult, String> {
    let gdb_exe = req.gdb_path.as_deref().unwrap_or("arm-none-eabi-gdb");
    let whatis_cmd = format!("whatis {}", req.expression);
    let raw_whatis = run_offline_gdb_batch(
        gdb_exe,
        &req.elf_path,
        &["set pagination off", &whatis_cmd],
        15,
    )
    .ok();
    let type_name_from_whatis = raw_whatis.as_deref().and_then(parse_gdb_type_from_console);
    let cmd = format!("ptype {}", req.expression);
    let raw_ptype =
        run_offline_gdb_batch(gdb_exe, &req.elf_path, &["set pagination off", &cmd], 15)?;
    let decoded = decode_gdb_console_text(&raw_ptype);
    let cleaned = if decoded.trim().is_empty() {
        raw_ptype.clone()
    } else {
        decoded.trim().to_string()
    };
    let type_name = type_name_from_whatis.or_else(|| parse_gdb_type_from_console(&raw_ptype));
    let max_array = req.max_array_items.unwrap_or(16);
    let array_children =
        parse_array_children_from_type_name(type_name.as_deref(), &req.expression, max_array);
    let mut children = if !array_children.is_empty() {
        array_children
    } else {
        parse_ptype_children_from_text(&cleaned, &req.expression, max_array)
    };
    let mut result_raw_ptype = cleaned;
    if children.is_empty() && is_pointer_type_name(type_name.as_deref()) {
        let deref_cmd = format!("ptype *({})", req.expression);
        if let Ok(raw_deref_ptype) = run_offline_gdb_batch(
            gdb_exe,
            &req.elf_path,
            &["set pagination off", &deref_cmd],
            15,
        ) {
            let decoded = decode_gdb_console_text(&raw_deref_ptype);
            let cleaned_deref = if decoded.trim().is_empty() {
                raw_deref_ptype.clone()
            } else {
                decoded.trim().to_string()
            };
            let deref_children =
                parse_pointer_target_children_from_text(&cleaned_deref, &req.expression, max_array);
            if !deref_children.is_empty() {
                children = deref_children;
                result_raw_ptype = cleaned_deref;
            }
        }
    }
    Ok(GdbExpandExpressionResult {
        success: true,
        expression: req.expression.clone(),
        type_name,
        children,
        raw_ptype: result_raw_ptype,
        error: None,
    })
}

// ── NM Fallback ───────────────────────────────────────────────────────────

#[tauri::command]
pub fn offline_nm_list_variables(
    req: OfflineNmListRequest,
) -> Result<GdbListVariablesResult, String> {
    let nm_exe = resolve_nm_exe_path(req.nm_path.as_deref(), req.gdb_path.as_deref());
    let start = std::time::Instant::now();
    if req.elf_path.is_empty() {
        return Err("ELF path is empty".into());
    }
    if !std::path::Path::new(&req.elf_path).exists() {
        return Err(format!("ELF not found: {}", req.elf_path));
    }
    let mut cmd = Command::new(&nm_exe);
    cmd.arg("-S")
        .arg("--defined-only")
        .arg("--demangle")
        .arg(&req.elf_path);
    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to start nm: {}", e))?;
    let timeout = std::time::Duration::from_secs(15);
    let beg = std::time::Instant::now();
    let mut timed_out = false;
    let (stdout, stderr, exit_code) = loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let output = child
                    .wait_with_output()
                    .map_err(|e| format!("wait: {}", e))?;
                break (
                    String::from_utf8_lossy(&output.stdout).to_string(),
                    String::from_utf8_lossy(&output.stderr).to_string(),
                    status.code(),
                );
            }
            Ok(None) => {
                if beg.elapsed() > timeout {
                    let _ = child.kill();
                    timed_out = true;
                    let _ = child.wait();
                    break (String::new(), "nm timed out".into(), None);
                }
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
            Err(e) => {
                let _ = child.kill();
                return Err(format!("nm error: {}", e));
            }
        }
    };
    let combined = format!("{}\n{}", stdout, stderr);
    let mut variables = Vec::new();
    let _timed_out = timed_out;
    for line in stdout.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let parts: Vec<&str> = line.splitn(4, ' ').collect();
        if parts.len() < 2 {
            continue;
        }
        let (_addr, sym_type, name) = if parts.len() >= 4
            && parts[2].len() == 1
            && parts[2]
                .chars()
                .next()
                .map(|c| c.is_ascii_alphabetic())
                .unwrap_or(false)
        {
            (parts[0], parts[2], parts[3])
        } else if parts.len() >= 3 {
            (parts[0], parts[1], parts[2])
        } else {
            (parts[0], "", parts[1])
        };
        let name = name.trim();
        if name.is_empty()
            || name.starts_with("__")
            || name.starts_with("_e")
            || name.starts_with("_s")
        {
            continue;
        }
        let s_type = sym_type.trim().to_uppercase();
        let is_var = matches!(
            s_type.as_str(),
            "B" | "b" | "D" | "d" | "R" | "r" | "S" | "s" | "C" | "c"
        );
        if !is_var {
            continue;
        }
        variables.push(GdbVariableSymbol {
            name: name.to_string(),
            source_file: "nm".into(),
            source_path: None,
            declaration: format!("{} {}", sym_type, name),
            type_text: None,
            expression: name.to_string(),
            is_static: sym_type
                .chars()
                .next()
                .map(|c| c.is_lowercase())
                .unwrap_or(false),
            is_function: false,
        });
    }
    let has_vars = !variables.is_empty();
    let diag = OfflineGdbDiagnostics {
        command_display: format!("{} -S --defined-only --demangle {}", nm_exe, req.elf_path),
        gdb_path: nm_exe,
        elf_path: req.elf_path.clone(),
        exit_code,
        timed_out,
        stdout_head: head_str(&stdout, 2000),
        stderr_head: head_str(&stderr, 2000),
        stdout_len: stdout.len(),
        stderr_len: stderr.len(),
    };
    Ok(GdbListVariablesResult {
        success: has_vars,
        variables,
        source_files: vec!["nm".into()],
        raw_response: combined,
        elapsed_ms: start.elapsed().as_millis(),
        error: if has_vars {
            None
        } else {
            Some("nm found no variables".into())
        },
        diagnostics: Some(diag),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expands_struct_array_as_array_items() {
        let ptype = r#"
type = struct SensorSample {
    float x;
    float y;
} [3]
"#;
        let children = parse_ptype_children_from_text(ptype, "samples", 16);
        assert_eq!(children.len(), 3);
        assert_eq!(children[0].name, "[0]");
        assert_eq!(children[0].expression, "samples[0]");
        assert_eq!(children[0].child_kind, "array_item");
        assert!(children[0].expandable);
        assert!(!children[0].drawable);
        assert!(children[0]
            .type_name
            .as_deref()
            .unwrap_or("")
            .contains("struct SensorSample"));
    }

    #[test]
    fn expands_struct_array_when_dimension_precedes_body() {
        let ptype = r#"
type = struct SensorSample [2] {
    float x;
    float y;
}
"#;
        let children = parse_ptype_children_from_text(ptype, "samples", 16);
        assert_eq!(children.len(), 2);
        assert_eq!(children[0].name, "[0]");
        assert_eq!(children[0].expression, "samples[0]");
        assert_eq!(children[0].child_kind, "array_item");
        assert!(children[0].expandable);
        assert!(!children[0].drawable);
        assert!(children[0]
            .type_name
            .as_deref()
            .unwrap_or("")
            .contains("struct SensorSample"));
    }

    #[test]
    fn expands_scalar_array_as_drawable_items() {
        let ptype = "type = float [4]";
        let children = parse_ptype_children_from_text(ptype, "values", 16);
        assert_eq!(children.len(), 4);
        assert_eq!(children[2].expression, "values[2]");
        assert_eq!(children[2].value_type_hint.as_deref(), Some("float"));
        assert!(children[2].drawable);
        assert!(!children[2].expandable);
    }

    #[test]
    fn keeps_array_fields_expandable_inside_structs() {
        let ptype = r#"
type = struct Packet {
    uint8_t payload[8];
    int state;
}
"#;
        let children = parse_ptype_children_from_text(ptype, "packet", 16);
        let payload = children
            .iter()
            .find(|child| child.name == "payload")
            .unwrap();
        let state = children.iter().find(|child| child.name == "state").unwrap();
        assert!(payload.expandable);
        assert!(!payload.drawable);
        assert_eq!(payload.expression, "packet.payload");
        assert!(state.drawable);
        assert!(!state.expandable);
    }

    #[test]
    fn expands_first_dimension_of_multidimensional_arrays() {
        let ptype = "type = float [3][4]";
        let children = parse_ptype_children_from_text(ptype, "matrix", 16);
        assert_eq!(children.len(), 3);
        assert_eq!(children[0].expression, "matrix[0]");
        assert_eq!(children[0].type_name.as_deref(), Some("float [4]"));
        assert!(children[0].expandable);
        assert!(!children[0].drawable);
    }

    #[test]
    fn falls_back_to_array_children_from_type_name() {
        let children = parse_array_children_from_type_name(Some("float [3]"), "values", 16);
        assert_eq!(children.len(), 3);
        assert_eq!(children[0].expression, "values[0]");
        assert!(children[0].drawable);
        assert!(!children[0].expandable);
    }

    #[test]
    fn falls_back_to_struct_array_children_from_type_name() {
        let children =
            parse_array_children_from_type_name(Some("struct Packet [2]"), "packets", 16);
        assert_eq!(children.len(), 2);
        assert_eq!(children[1].expression, "packets[1]");
        assert!(children[1].expandable);
        assert!(!children[1].drawable);
        assert_eq!(children[1].type_name.as_deref(), Some("struct Packet"));
    }

    #[test]
    fn keeps_typedef_struct_array_items_expandable() {
        let children = parse_array_children_from_type_name(Some("leg_obj_t [2]"), "leg_obj", 16);
        assert_eq!(children.len(), 2);
        assert_eq!(children[0].expression, "leg_obj[0]");
        assert_eq!(children[0].type_name.as_deref(), Some("leg_obj_t"));
        assert!(children[0].expandable);
        assert!(!children[0].drawable);
    }

    #[test]
    fn keeps_typedef_pointer_array_items_expandable() {
        let children = parse_array_children_from_type_name(
            Some("dji_motor_object_t * [3]"),
            "shoot_motor",
            16,
        );
        assert_eq!(children.len(), 3);
        assert_eq!(children[2].expression, "shoot_motor[2]");
        assert_eq!(
            children[2].type_name.as_deref(),
            Some("dji_motor_object_t *")
        );
        assert_eq!(children[2].value_type_hint.as_deref(), Some("u32"));
        assert!(children[2].drawable);
        assert!(children[2].expandable);
    }

    #[test]
    fn expands_real_gdb_typedef_pointer_array_ptype() {
        let ptype = r#"
type = struct dji_motor_object {
    FDCAN_HandleTypeDef *can;
    uint8_t can_id;
    dji_motor_measure_t measure;
    uint32_t tx_id;
    uint32_t rx_id;
    uint8_t send_group;
    uint8_t message_num;
    motor_type_e motor_type;
    motor_working_type_e stop_flag;
    void *controller;
    int16_t (*control)(dji_motor_measure_t);
} *[3]
"#;
        let children = parse_ptype_children_from_text(ptype, "shoot_motor", 16);
        assert_eq!(children.len(), 3);
        assert_eq!(children[2].expression, "shoot_motor[2]");
        assert_eq!(
            children[2]
                .type_name
                .as_deref()
                .unwrap_or("")
                .contains("struct dji_motor_object"),
            true
        );
        assert!(children[2].type_name.as_deref().unwrap_or("").contains('*'));
        assert!(children[2].expandable);
    }

    #[test]
    fn expands_pointer_struct_fields_with_arrow_operator() {
        let ptype = r#"
type = struct dji_motor_object {
    FDCAN_HandleTypeDef *can;
    uint8_t can_id;
    dji_motor_measure_t measure;
    int16_t (*control)(dji_motor_measure_t);
} *
"#;
        let children = parse_ptype_children_from_text(ptype, "shoot_motor[2]", 16);
        assert_eq!(children.len(), 3);
        assert_eq!(children[0].expression, "shoot_motor[2]->can");
        assert_eq!(children[1].expression, "shoot_motor[2]->can_id");
        assert_eq!(children[2].expression, "shoot_motor[2]->measure");
    }

    #[test]
    fn expands_dereferenced_pointer_target_with_arrow_operator() {
        let ptype = r#"
type = struct DjiMotor {
    int speed;
    float current;
}
"#;
        let children = parse_pointer_target_children_from_text(ptype, "shoot_motor[2]", 16);
        assert_eq!(children.len(), 2);
        assert_eq!(children[0].expression, "shoot_motor[2]->speed");
        assert_eq!(children[1].expression, "shoot_motor[2]->current");
    }
}
