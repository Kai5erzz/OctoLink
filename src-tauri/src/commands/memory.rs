use std::io::{BufRead, BufReader, Write};
use std::net::{SocketAddr, TcpStream};
use std::time::{Duration, SystemTime};
use tauri::AppHandle;

use crate::gdb::eval::evaluate_expression_inner;
use crate::gdb::mi::send_gdb_mi_command_wait;
use crate::state::GdbProcessState;
use crate::types::{
    EvaluateExpressionResult, OpenOcdMonitorResult, OpenOcdSampleRequest, OpenOcdSampleResult,
    OpenOcdSampleValue, ReadMemoryBytesResult, ResolveWatchRequest, ResolvedWatchExpression,
};
use crate::utils::mi::{escape_mi_string, extract_mi_string_field};
use crate::utils::time::timestamp_ms;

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

fn extract_monitor_hex_value(response: &str, addr_prefix: &str) -> Option<String> {
    for line in response.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with(addr_prefix) {
            if let Some(colon_pos) = trimmed.find(':') {
                let after_colon = trimmed[colon_pos + 1..].trim();
                let val = after_colon.split_whitespace().next()?;
                if val.chars().all(|c| c.is_ascii_hexdigit()) && !val.is_empty() {
                    return Some(format!("0x{}", val.to_uppercase()));
                }
            }
        }
    }
    None
}

fn parse_gdb_integer_like_value(value: &str) -> Option<u64> {
    let trimmed = value.trim();
    if let Some(pos) = trimmed.find("0x") {
        let hex_part = &trimmed[pos + 2..];
        let hex_digits: String = hex_part
            .chars()
            .take_while(|c| c.is_ascii_hexdigit())
            .collect();
        if !hex_digits.is_empty() {
            return u64::from_str_radix(&hex_digits, 16).ok();
        }
    }
    if let Some(pos) = trimmed.find("0X") {
        let hex_part = &trimmed[pos + 2..];
        let hex_digits: String = hex_part
            .chars()
            .take_while(|c| c.is_ascii_hexdigit())
            .collect();
        if !hex_digits.is_empty() {
            return u64::from_str_radix(&hex_digits, 16).ok();
        }
    }
    let digits: String = trimmed.chars().take_while(|c| c.is_ascii_digit()).collect();
    if !digits.is_empty() {
        return digits.parse::<u64>().ok();
    }
    None
}

fn read_until_prompt(reader: &mut BufReader<&TcpStream>, per_read_timeout_ms: u64) -> String {
    let mut response = String::new();
    let deadline = SystemTime::now() + Duration::from_millis(per_read_timeout_ms);
    loop {
        if SystemTime::now() >= deadline {
            break;
        }
        let mut line = String::new();
        match reader.read_line(&mut line) {
            Ok(0) => break,
            Ok(_) => {
                let trimmed = line.trim_end();
                if trimmed == ">" || trimmed.ends_with("> ") {
                    break;
                }
                response.push_str(trimmed);
                response.push('\n');
            }
            Err(ref e)
                if e.kind() == std::io::ErrorKind::TimedOut
                    || e.kind() == std::io::ErrorKind::WouldBlock =>
            {
                break;
            }
            Err(_) => break,
        }
    }
    response
}

fn openocd_telnet_commands(commands: &[&str], timeout_ms: u64) -> Result<String, String> {
    let addr: SocketAddr = "127.0.0.1:4444"
        .parse()
        .map_err(|e| format!("Failed to parse address: {}", e))?;

    let stream = TcpStream::connect_timeout(&addr, Duration::from_millis(timeout_ms))
        .map_err(|e| format!("Failed to connect to OpenOCD telnet: {}", e))?;

    stream
        .set_read_timeout(Some(Duration::from_millis(200)))
        .map_err(|e| format!("Failed to set read timeout: {}", e))?;
    stream
        .set_write_timeout(Some(Duration::from_millis(timeout_ms)))
        .map_err(|e| format!("Failed to set write timeout: {}", e))?;

    let mut reader = BufReader::new(&stream);
    let mut writer = &stream;

    let _ = read_until_prompt(&mut reader, 200);

    let mut all_response = String::new();
    let per_cmd_timeout = Duration::from_millis(200);

    for cmd in commands {
        let cmd_line = format!("{}\n", cmd);
        writer
            .write_all(cmd_line.as_bytes())
            .map_err(|e| format!("Failed to write '{}': {}", cmd, e))?;
        writer
            .flush()
            .map_err(|e| format!("Failed to flush: {}", e))?;

        std::thread::sleep(Duration::from_millis(50));

        let resp = read_until_prompt(&mut reader, per_cmd_timeout.as_millis() as u64);
        if !resp.is_empty() {
            all_response.push_str(&resp);
        }
    }

    Ok(all_response)
}

#[tauri::command]
pub fn read_memory_u32(
    address: String,
    app: AppHandle,
    state: tauri::State<'_, GdbProcessState>,
) -> Result<EvaluateExpressionResult, String> {
    let _lock = state.command_lock.lock().map_err(|e| e.to_string())?;
    let valid_addr = validate_address(&address)?;
    let expr = format!("*((unsigned int*){})", valid_addr);
    Ok(evaluate_expression_inner(
        &expr,
        3000,
        &state,
        Some(&app),
        true,
    ))
}

#[tauri::command]
pub fn read_memory_bytes(
    address: String,
    length: u32,
    app: AppHandle,
    state: tauri::State<'_, GdbProcessState>,
) -> Result<ReadMemoryBytesResult, String> {
    let _lock = state.command_lock.lock().map_err(|e| e.to_string())?;
    let valid_addr = validate_address(&address)?;
    if length == 0 || length > 1024 {
        return Err("length must be 1..1024".to_string());
    }

    let command_body = format!("-data-read-memory-bytes {} {}", valid_addr, length);
    let result = send_gdb_mi_command_wait(&command_body, 5000, &state, Some(&app), true);

    match result {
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
                Ok(ReadMemoryBytesResult {
                    address: valid_addr,
                    length,
                    success: true,
                    raw_response: raw,
                    contents_hex: contents,
                    bytes,
                    u32_le,
                    error: None,
                })
            } else if raw.contains("^error") {
                let msg = extract_mi_string_field(&raw, "msg")
                    .unwrap_or_else(|| "Unknown error".to_string());
                Ok(ReadMemoryBytesResult {
                    address: valid_addr,
                    length,
                    success: false,
                    raw_response: raw,
                    contents_hex: None,
                    bytes: None,
                    u32_le: None,
                    error: Some(msg),
                })
            } else {
                Ok(ReadMemoryBytesResult {
                    address: valid_addr,
                    length,
                    success: false,
                    raw_response: raw,
                    contents_hex: None,
                    bytes: None,
                    u32_le: None,
                    error: Some("Unexpected response format".to_string()),
                })
            }
        }
        Err(e) => Ok(ReadMemoryBytesResult {
            address: valid_addr,
            length,
            success: false,
            raw_response: String::new(),
            contents_hex: None,
            bytes: None,
            u32_le: None,
            error: Some(e),
        }),
    }
}

#[tauri::command]
pub fn monitor_mdw(
    address: String,
    count: u32,
    app: AppHandle,
    state: tauri::State<'_, GdbProcessState>,
) -> Result<OpenOcdMonitorResult, String> {
    let _lock = state.command_lock.lock().map_err(|e| e.to_string())?;
    let valid_addr = validate_address(&address)?;
    if count == 0 || count > 64 {
        return Err("count must be 1..64".to_string());
    }

    let escaped_cmd = escape_mi_string(&format!("monitor mdw {} {}", valid_addr, count));
    let command_body = format!("-interpreter-exec console \"{}\"", escaped_cmd);
    let result = send_gdb_mi_command_wait(&command_body, 5000, &state, Some(&app), true);

    let addr_lower = valid_addr.to_lowercase();

    match result {
        Ok((_token, raw)) => {
            let parsed = if raw.contains("^done") {
                extract_monitor_hex_value(&raw, &addr_lower)
            } else {
                None
            };
            let error = if raw.contains("^error") {
                extract_mi_string_field(&raw, "msg")
            } else {
                None
            };
            Ok(OpenOcdMonitorResult {
                command: format!("monitor mdw {} {}", valid_addr, count),
                success: raw.contains("^done"),
                raw_response: raw,
                parsed_value: parsed,
                error,
            })
        }
        Err(e) => Ok(OpenOcdMonitorResult {
            command: format!("monitor mdw {} {}", valid_addr, count),
            success: false,
            raw_response: String::new(),
            parsed_value: None,
            error: Some(e),
        }),
    }
}

#[tauri::command]
pub fn resolve_watch_expression(
    request: ResolveWatchRequest,
    app: AppHandle,
    state: tauri::State<'_, GdbProcessState>,
) -> Result<ResolvedWatchExpression, String> {
    let expr = request.expression.trim().to_string();
    if expr.is_empty() {
        return Err("Expression is empty".to_string());
    }
    let value_type = request.value_type.trim().to_string();

    let _lock = state.command_lock.lock().map_err(|e| e.to_string())?;

    let addr_expr = format!("(unsigned long)&{}", expr);
    let addr_result = evaluate_expression_inner(&addr_expr, 3000, &state, Some(&app), true);
    if !addr_result.success {
        return Err(format!(
            "Failed to resolve address for '{}': {}",
            expr,
            addr_result
                .error
                .unwrap_or_else(|| "Unknown error".to_string())
        ));
    }
    let address_raw = addr_result.value.unwrap_or_default();
    let address = parse_gdb_integer_like_value(&address_raw).ok_or_else(|| {
        format!(
            "Could not parse address from GDB response: '{}'",
            address_raw
        )
    })?;

    let size_expr = format!("sizeof({})", expr);
    let size_result = evaluate_expression_inner(&size_expr, 3000, &state, Some(&app), true);
    if !size_result.success {
        return Err(format!(
            "Failed to resolve size for '{}': {}",
            expr,
            size_result
                .error
                .unwrap_or_else(|| "Unknown error".to_string())
        ));
    }
    let size_raw = size_result.value.unwrap_or_default();
    let size = parse_gdb_integer_like_value(&size_raw)
        .ok_or_else(|| format!("Could not parse size from GDB response: '{}'", size_raw))?
        as u32;

    Ok(ResolvedWatchExpression {
        expression: expr,
        address,
        size,
        value_type,
        address_raw,
        size_raw,
    })
}

#[tauri::command]
pub async fn openocd_sample_memory(
    request: OpenOcdSampleRequest,
    _app: AppHandle,
) -> Result<OpenOcdSampleResult, String> {
    let poll_start = timestamp_ms();
    let mut steps: Vec<String> = vec!["poll_start".to_string()];
    let warning: Option<String> = None;

    let run_delay = request.run_before_halt_ms.unwrap_or(100);

    if run_delay > 0 {
        steps.push(format!("ran_for_{}ms", run_delay));
        tokio::time::sleep(Duration::from_millis(run_delay)).await;
    }

    let mut commands: Vec<String> = Vec::new();
    commands.push("halt".to_string());
    steps.push("openocd_halt_sent".to_string());

    commands.push("wait_halt 1000".to_string());
    steps.push("openocd_wait_halt_sent".to_string());

    for watch in &request.watches {
        let mdw = format!("mdw 0x{:x} 1", watch.address);
        steps.push(format!("mdw_0x{:x}", watch.address));
        commands.push(mdw);
    }

    commands.push("resume".to_string());
    steps.push("openocd_resume_sent".to_string());

    steps.push("openocd_batch_telnet_start".to_string());

    let raw = tauri::async_runtime::spawn_blocking(move || {
        let cmd_refs: Vec<&str> = commands.iter().map(|s| s.as_str()).collect();
        openocd_telnet_commands(&cmd_refs, 3000)
    })
    .await
    .map_err(|e| format!("spawn_blocking failed: {}", e))??;

    steps.push("openocd_batch_telnet_done".to_string());

    let mut values: Vec<OpenOcdSampleValue> = Vec::new();
    let ts = timestamp_ms();

    for watch in &request.watches {
        let addr_prefix = format!("0x{:x}", watch.address);
        let hex_val = extract_monitor_hex_value(&raw, &addr_prefix);

        if let Some(ref hv) = hex_val {
            let word = u32::from_str_radix(hv.trim_start_matches("0x"), 16).unwrap_or(0);
            let display_value = match watch.value_type.as_str() {
                "u32" => Some(word.to_string()),
                "i32" => Some((word as i32).to_string()),
                "float" => {
                    let f = f32::from_bits(word);
                    Some(format!("{:.6}", f))
                }
                "u16" => Some(((word & 0xFFFF) as u16).to_string()),
                "i16" => Some(((word & 0xFFFF) as i16).to_string()),
                "u8" => Some(((word & 0xFF) as u8).to_string()),
                "i8" => Some(((word & 0xFF) as i8).to_string()),
                "raw" => Some(format!("0x{:08X}", word)),
                _ => Some(word.to_string()),
            };
            values.push(OpenOcdSampleValue {
                expression: watch.expression.clone(),
                address: watch.address,
                size: watch.size,
                value_type: watch.value_type.clone(),
                success: true,
                value: display_value,
                raw_bytes_hex: Some(format!("0x{:08X}", word)),
                raw_response: raw.clone(),
                error: None,
                timestamp_ms: ts,
            });
        } else {
            values.push(OpenOcdSampleValue {
                expression: watch.expression.clone(),
                address: watch.address,
                size: watch.size,
                value_type: watch.value_type.clone(),
                success: false,
                value: None,
                raw_bytes_hex: None,
                raw_response: raw.clone(),
                error: Some(format!("Could not parse mdw response for {}", addr_prefix)),
                timestamp_ms: ts,
            });
        }
    }

    steps.push("poll_done".to_string());

    let error_count = values.iter().filter(|v| !v.success).count();

    Ok(OpenOcdSampleResult {
        success: error_count == 0,
        values,
        warning,
        error: None,
        elapsed_ms: timestamp_ms() - poll_start,
        steps,
    })
}
