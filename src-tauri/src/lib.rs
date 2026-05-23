use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::net::{SocketAddr, TcpStream};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};

// ── Demo 1: Backend Status ──────────────────────────────────────────────────

#[derive(Serialize)]
struct BackendStatus {
    app_name: String,
    backend: String,
    status: String,
    version: String,
    message: String,
}

#[tauri::command]
fn get_backend_status() -> BackendStatus {
    BackendStatus {
        app_name: "OctoLink".to_string(),
        backend: "Rust/Tauri".to_string(),
        status: "ready".to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        message: "OctoLink backend is running".to_string(),
    }
}

// ── Demo 2: Toolchain Check ─────────────────────────────────────────────────

#[derive(Serialize)]
struct ToolStatus {
    name: String,
    command: String,
    available: bool,
    version: Option<String>,
    error: Option<String>,
}

fn check_single_tool(name: &str, cmd: &str) -> ToolStatus {
    let parts: Vec<&str> = cmd.split_whitespace().collect();
    let program = parts[0];
    let args = &parts[1..];

    match Command::new(program).args(args).output() {
        Ok(output) => {
            let stdout = String::from_utf8_lossy(&output.stdout);
            let stderr = String::from_utf8_lossy(&output.stderr);
            let combined = format!("{}{}", stdout, stderr);
            let first_lines: String = combined.lines().take(2).collect::<Vec<_>>().join("\n");

            if output.status.success() || !first_lines.trim().is_empty() {
                ToolStatus {
                    name: name.to_string(),
                    command: cmd.to_string(),
                    available: true,
                    version: Some(first_lines),
                    error: None,
                }
            } else {
                ToolStatus {
                    name: name.to_string(),
                    command: cmd.to_string(),
                    available: false,
                    version: None,
                    error: Some(format!("exit code: {}", output.status.code().unwrap_or(-1))),
                }
            }
        }
        Err(e) => ToolStatus {
            name: name.to_string(),
            command: cmd.to_string(),
            available: false,
            version: None,
            error: Some(e.to_string()),
        },
    }
}

#[tauri::command]
fn check_toolchain() -> Vec<ToolStatus> {
    let tools = [
        ("OpenOCD", "openocd --version"),
        ("arm-none-eabi-gdb", "arm-none-eabi-gdb --version"),
        ("arm-none-eabi-gcc", "arm-none-eabi-gcc --version"),
        ("arm-none-eabi-nm", "arm-none-eabi-nm --version"),
        ("arm-none-eabi-objdump", "arm-none-eabi-objdump --version"),
    ];

    tools
        .iter()
        .map(|(name, cmd)| check_single_tool(name, cmd))
        .collect()
}

// ── Shared helpers ──────────────────────────────────────────────────────────

fn timestamp_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
}

fn check_tcp_port(port: u16, timeout_ms: u64) -> bool {
    let addr: SocketAddr = match format!("127.0.0.1:{}", port).parse() {
        Ok(a) => a,
        Err(_) => return false,
    };
    TcpStream::connect_timeout(&addr, Duration::from_millis(timeout_ms)).is_ok()
}

fn check_openocd_ports() -> (bool, bool, bool) {
    (
        check_tcp_port(3333, 200),
        check_tcp_port(4444, 200),
        check_tcp_port(6666, 200),
    )
}

fn check_child_alive(child: &mut Child) -> bool {
    matches!(child.try_wait(), Ok(None))
}

/// Extract a quoted string field from a GDB/MI line.
/// e.g. extract_mi_string_field(r#"1001^done,value="123""#, "value") => Some("123")
fn extract_mi_string_field(line: &str, field: &str) -> Option<String> {
    let pattern = format!("{}=\"", field);
    let start = line.find(&pattern)? + pattern.len();
    let mut result = String::new();
    let mut chars = line[start..].chars();
    loop {
        match chars.next() {
            Some('"') => break,
            Some('\\') => {
                if let Some(c) = chars.next() {
                    match c {
                        'n' => result.push('\n'),
                        't' => result.push('\t'),
                        '"' => result.push('"'),
                        '\\' => result.push('\\'),
                        _ => {
                            result.push('\\');
                            result.push(c);
                        }
                    }
                }
            }
            Some(c) => result.push(c),
            None => return None,
        }
    }
    Some(result)
}

/// Parse a token-prefixed result line. Returns (token, result_class, full_line).
/// e.g. "1001^done,value=\"123\"" => Some((1001, "done", ...))
/// e.g. "1002^error,msg=\"...\"" => Some((1002, "error", ...))
fn parse_token_result(line: &str) -> Option<(u64, &str, &str)> {
    // Find where the digit prefix ends
    let caret_pos = line.find('^')?;
    let token_str = &line[..caret_pos];
    let token: u64 = token_str.parse().ok()?;
    let after_caret = &line[caret_pos + 1..];
    // result class is up to first ',' or end
    let result_class = match after_caret.find(',') {
        Some(pos) => &after_caret[..pos],
        None => after_caret,
    };
    Some((token, result_class, line))
}

// ── Demo 3 & 4: OpenOCD Subprocess ──────────────────────────────────────────

#[derive(Clone, Serialize, Deserialize)]
struct OpenOcdConfig {
    interface_cfg: String,
    target_cfg: String,
    adapter_speed: u32,
    extra_args: Option<Vec<String>>,
}

#[derive(Clone, Serialize)]
struct OpenOcdStatus {
    running: bool,
    pid: Option<u32>,
    gdb_port_ready: bool,
    telnet_port_ready: bool,
    tcl_port_ready: bool,
    last_exit_code: Option<i32>,
    message: String,
}

#[derive(Clone, Serialize)]
struct OpenOcdLogEvent {
    stream: String,
    line: String,
    timestamp_ms: u128,
}

#[derive(Clone, Serialize)]
struct OpenOcdPreset {
    name: String,
    interface_cfg: String,
    target_cfg: String,
    adapter_speed: u32,
    description: String,
}

struct OpenOcdProcessState {
    child: Mutex<Option<Child>>,
    last_exit_code: Mutex<Option<i32>>,
}

#[tauri::command]
fn get_openocd_presets() -> Vec<OpenOcdPreset> {
    vec![
        OpenOcdPreset {
            name: "CMSIS-DAP + STM32H7".to_string(),
            interface_cfg: "cmsis-dap.cfg".to_string(),
            target_cfg: "stm32h7x.cfg".to_string(),
            adapter_speed: 10000,
            description: "Generic CMSIS-DAP adapter for STM32H7 targets".to_string(),
        },
        OpenOcdPreset {
            name: "CMSIS-DAP + STM32F4".to_string(),
            interface_cfg: "cmsis-dap.cfg".to_string(),
            target_cfg: "stm32f4x.cfg".to_string(),
            adapter_speed: 8000,
            description: "Generic CMSIS-DAP adapter for STM32F4 targets".to_string(),
        },
        OpenOcdPreset {
            name: "CMSIS-DAP + STM32G4".to_string(),
            interface_cfg: "cmsis-dap.cfg".to_string(),
            target_cfg: "stm32g4x.cfg".to_string(),
            adapter_speed: 8000,
            description: "Generic CMSIS-DAP adapter for STM32G4 targets".to_string(),
        },
        OpenOcdPreset {
            name: "ST-Link + STM32H7".to_string(),
            interface_cfg: "stlink.cfg".to_string(),
            target_cfg: "stm32h7x.cfg".to_string(),
            adapter_speed: 10000,
            description: "ST-Link adapter for STM32H7 targets".to_string(),
        },
        OpenOcdPreset {
            name: "ST-Link + STM32F4".to_string(),
            interface_cfg: "stlink.cfg".to_string(),
            target_cfg: "stm32f4x.cfg".to_string(),
            adapter_speed: 8000,
            description: "ST-Link adapter for STM32F4 targets".to_string(),
        },
        OpenOcdPreset {
            name: "J-Link + STM32H7".to_string(),
            interface_cfg: "jlink.cfg".to_string(),
            target_cfg: "stm32h7x.cfg".to_string(),
            adapter_speed: 10000,
            description: "J-Link adapter for STM32H7 targets".to_string(),
        },
    ]
}

#[tauri::command]
fn start_openocd(
    config: OpenOcdConfig,
    app: AppHandle,
    state: tauri::State<'_, OpenOcdProcessState>,
) -> Result<OpenOcdStatus, String> {
    let mut guard = state.child.lock().map_err(|e| e.to_string())?;
    if guard.is_some() {
        return Err("OpenOCD is already running".to_string());
    }

    let mut args: Vec<String> = vec![
        "-f".into(),
        format!("interface/{}", config.interface_cfg),
        "-f".into(),
        format!("target/{}", config.target_cfg),
        "-c".into(),
        format!("adapter speed {}", config.adapter_speed),
    ];
    if let Some(extra) = &config.extra_args {
        args.extend(extra.iter().cloned());
    }

    let mut child = Command::new("openocd")
        .args(&args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed to start openocd: {}", e))?;

    let pid = child.id();
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    *guard = Some(child);
    drop(guard);

    if let Some(stdout) = stdout {
        let app_clone = app.clone();
        std::thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines() {
                match line {
                    Ok(line) => {
                        let _ = app_clone.emit(
                            "openocd-log",
                            &OpenOcdLogEvent {
                                stream: "stdout".to_string(),
                                line,
                                timestamp_ms: timestamp_ms(),
                            },
                        );
                    }
                    Err(_) => break,
                }
            }
        });
    }

    if let Some(stderr) = stderr {
        let app_clone = app.clone();
        std::thread::spawn(move || {
            let reader = BufReader::new(stderr);
            for line in reader.lines() {
                match line {
                    Ok(line) => {
                        let _ = app_clone.emit(
                            "openocd-log",
                            &OpenOcdLogEvent {
                                stream: "stderr".to_string(),
                                line,
                                timestamp_ms: timestamp_ms(),
                            },
                        );
                    }
                    Err(_) => break,
                }
            }
        });
    }

    std::thread::sleep(Duration::from_millis(800));

    let mut guard2 = state.child.lock().map_err(|e| e.to_string())?;
    let alive = guard2
        .as_mut()
        .map(|c| check_child_alive(c))
        .unwrap_or(false);

    if !alive {
        let exit_code = guard2
            .as_mut()
            .and_then(|c| c.wait().ok())
            .and_then(|s| s.code());
        *guard2 = None;
        {
            let mut ec = state.last_exit_code.lock().map_err(|e| e.to_string())?;
            *ec = exit_code;
        }
        let msg = match exit_code {
            Some(code) => format!("OpenOCD exited immediately (exit code {})", code),
            None => "OpenOCD exited immediately".to_string(),
        };
        return Ok(OpenOcdStatus {
            running: false,
            pid: None,
            gdb_port_ready: false,
            telnet_port_ready: false,
            tcl_port_ready: false,
            last_exit_code: exit_code,
            message: msg,
        });
    }

    let (gdb, telnet, tcl) = check_openocd_ports();
    let message = if gdb {
        format!("OpenOCD started (pid {}) — GDB port ready", pid)
    } else {
        format!("OpenOCD started (pid {}) — GDB port not ready yet", pid)
    };

    Ok(OpenOcdStatus {
        running: true,
        pid: Some(pid),
        gdb_port_ready: gdb,
        telnet_port_ready: telnet,
        tcl_port_ready: tcl,
        last_exit_code: None,
        message,
    })
}

#[tauri::command]
fn stop_openocd(state: tauri::State<'_, OpenOcdProcessState>) -> Result<OpenOcdStatus, String> {
    let mut guard = state.child.lock().map_err(|e| e.to_string())?;
    if let Some(mut child) = guard.take() {
        let pid = child.id();
        let _ = child.kill();
        let exit_code = child.wait().ok().and_then(|s| s.code());
        {
            let mut ec = state.last_exit_code.lock().map_err(|e| e.to_string())?;
            *ec = exit_code;
        }
        Ok(OpenOcdStatus {
            running: false,
            pid: None,
            gdb_port_ready: false,
            telnet_port_ready: false,
            tcl_port_ready: false,
            last_exit_code: exit_code,
            message: format!("OpenOCD stopped (was pid {})", pid),
        })
    } else {
        Ok(OpenOcdStatus {
            running: false,
            pid: None,
            gdb_port_ready: false,
            telnet_port_ready: false,
            tcl_port_ready: false,
            last_exit_code: None,
            message: "OpenOCD is not running".to_string(),
        })
    }
}

#[tauri::command]
fn get_openocd_status(state: tauri::State<'_, OpenOcdProcessState>) -> OpenOcdStatus {
    let mut guard = state.child.lock().unwrap_or_else(|e| e.into_inner());

    if let Some(child) = guard.as_mut() {
        if check_child_alive(child) {
            let (gdb, telnet, tcl) = check_openocd_ports();
            OpenOcdStatus {
                running: true,
                pid: Some(child.id()),
                gdb_port_ready: gdb,
                telnet_port_ready: telnet,
                tcl_port_ready: tcl,
                last_exit_code: None,
                message: "OpenOCD is running".to_string(),
            }
        } else {
            let exit_code = child.wait().ok().and_then(|s| s.code());
            let pid = child.id();
            *guard = None;
            {
                let mut ec = state.last_exit_code.lock().unwrap_or_else(|e| e.into_inner());
                *ec = exit_code;
            }
            OpenOcdStatus {
                running: false,
                pid: None,
                gdb_port_ready: false,
                telnet_port_ready: false,
                tcl_port_ready: false,
                last_exit_code: exit_code,
                message: format!(
                    "OpenOCD exited (was pid {}, exit code: {:?})",
                    pid, exit_code
                ),
            }
        }
    } else {
        let ec = state
            .last_exit_code
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        OpenOcdStatus {
            running: false,
            pid: None,
            gdb_port_ready: false,
            telnet_port_ready: false,
            tcl_port_ready: false,
            last_exit_code: *ec,
            message: "OpenOCD is not running".to_string(),
        }
    }
}

// ── Demo 5 & 6: GDB/MI Subprocess ──────────────────────────────────────────

#[derive(Clone, Serialize, Deserialize)]
struct GdbConfig {
    elf_path: Option<String>,
}

#[derive(Clone, Serialize)]
struct GdbStatus {
    running: bool,
    pid: Option<u32>,
    elf_path: Option<String>,
    connected_to_target: bool,
    last_exit_code: Option<i32>,
    message: String,
}

#[derive(Clone, Serialize)]
struct GdbLogEvent {
    stream: String,
    line: String,
    timestamp_ms: u128,
}

#[derive(Clone, Serialize)]
struct GdbCommandResult {
    sent: bool,
    command: String,
    message: String,
}

#[derive(Clone, Serialize, Deserialize)]
struct EvaluateExpressionRequest {
    expression: String,
    timeout_ms: Option<u64>,
}

#[derive(Clone, Serialize)]
struct EvaluateExpressionResult {
    expression: String,
    success: bool,
    value: Option<String>,
    raw_response: String,
    error: Option<String>,
}

type PendingResponses = Arc<Mutex<HashMap<u64, String>>>;

struct GdbProcessState {
    child: Mutex<Option<Child>>,
    stdin: Mutex<Option<ChildStdin>>,
    elf_path: Mutex<Option<String>>,
    connected_to_target: Arc<Mutex<bool>>,
    last_exit_code: Mutex<Option<i32>>,
    next_token: Mutex<u64>,
    pending_responses: PendingResponses,
}

#[tauri::command]
fn start_gdb(
    config: GdbConfig,
    app: AppHandle,
    state: tauri::State<'_, GdbProcessState>,
) -> Result<GdbStatus, String> {
    let mut guard = state.child.lock().map_err(|e| e.to_string())?;
    if guard.is_some() {
        return Err("GDB is already running".to_string());
    }

    let mut args: Vec<String> = vec!["--interpreter=mi2".into(), "--quiet".into()];
    if let Some(ref elf) = config.elf_path {
        if !elf.is_empty() {
            args.push(elf.clone());
        }
    }

    let mut child = Command::new("arm-none-eabi-gdb")
        .args(&args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed to start GDB: {}", e))?;

    let pid = child.id();
    let stdin = child.stdin.take();
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    *guard = Some(child);
    drop(guard);

    {
        let mut si = state.stdin.lock().map_err(|e| e.to_string())?;
        *si = stdin;
    }

    {
        let mut ep = state.elf_path.lock().map_err(|e| e.to_string())?;
        *ep = config.elf_path.clone();
    }

    {
        let mut ct = state
            .connected_to_target
            .lock()
            .map_err(|e| e.to_string())?;
        *ct = false;
    }

    // Reset token counter and pending responses
    {
        let mut tok = state.next_token.lock().map_err(|e| e.to_string())?;
        *tok = 1001;
    }
    {
        let mut pending = state
            .pending_responses
            .lock()
            .map_err(|e| e.to_string())?;
        pending.clear();
    }

    // Clone Arcs for the stdout reader thread
    let pending_for_thread = state.pending_responses.clone();
    let connected_for_thread = Arc::clone(&state.connected_to_target);

    // Spawn stdout reader with token parsing
    if let Some(stdout) = stdout {
        let app_clone = app.clone();
        std::thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines() {
                match line {
                    Ok(ref line_str) => {
                        let _ = app_clone.emit(
                            "gdb-log",
                            &GdbLogEvent {
                                stream: "stdout".to_string(),
                                line: line_str.clone(),
                                timestamp_ms: timestamp_ms(),
                            },
                        );

                        // Check for token result
                        if let Some((token, result_class, _)) = parse_token_result(line_str) {
                            if let Ok(mut pending) = pending_for_thread.lock() {
                                pending.insert(token, line_str.clone());
                            }

                            // Update connected_to_target based on result class
                            if let Ok(mut ct) = connected_for_thread.lock() {
                                if result_class == "connected" {
                                    *ct = true;
                                }
                                if result_class == "exit"
                                    || (result_class == "error"
                                        && (line_str.contains("Remote communication error")
                                            || line_str.contains("detached")))
                                {
                                    *ct = false;
                                }
                            }
                        }
                    }
                    Err(_) => break,
                }
            }
        });
    }

    // Spawn stderr reader
    if let Some(stderr) = stderr {
        let app_clone = app.clone();
        std::thread::spawn(move || {
            let reader = BufReader::new(stderr);
            for line in reader.lines() {
                match line {
                    Ok(line) => {
                        let _ = app_clone.emit(
                            "gdb-log",
                            &GdbLogEvent {
                                stream: "stderr".to_string(),
                                line,
                                timestamp_ms: timestamp_ms(),
                            },
                        );
                    }
                    Err(_) => break,
                }
            }
        });
    }

    Ok(GdbStatus {
        running: true,
        pid: Some(pid),
        elf_path: config.elf_path,
        connected_to_target: false,
        last_exit_code: None,
        message: format!("GDB started (pid {})", pid),
    })
}

#[tauri::command]
fn stop_gdb(state: tauri::State<'_, GdbProcessState>) -> Result<GdbStatus, String> {
    {
        let mut si = state.stdin.lock().map_err(|e| e.to_string())?;
        if let Some(ref mut stdin) = *si {
            let _ = stdin.write_all(b"-gdb-exit\n");
            let _ = stdin.flush();
        }
        *si = None;
    }

    std::thread::sleep(Duration::from_millis(300));

    let mut guard = state.child.lock().map_err(|e| e.to_string())?;
    if let Some(mut child) = guard.take() {
        let pid = child.id();
        if check_child_alive(&mut child) {
            let _ = child.kill();
        }
        let exit_code = child.wait().ok().and_then(|s| s.code());
        {
            let mut ec = state.last_exit_code.lock().map_err(|e| e.to_string())?;
            *ec = exit_code;
        }
        {
            let mut ct = state.connected_to_target.lock().map_err(|e| e.to_string())?;
            *ct = false;
        }
        {
            let mut ep = state.elf_path.lock().map_err(|e| e.to_string())?;
            *ep = None;
        }
        Ok(GdbStatus {
            running: false,
            pid: None,
            elf_path: None,
            connected_to_target: false,
            last_exit_code: exit_code,
            message: format!("GDB stopped (was pid {})", pid),
        })
    } else {
        Ok(GdbStatus {
            running: false,
            pid: None,
            elf_path: None,
            connected_to_target: false,
            last_exit_code: None,
            message: "GDB is not running".to_string(),
        })
    }
}

#[tauri::command]
fn get_gdb_status(state: tauri::State<'_, GdbProcessState>) -> GdbStatus {
    let mut guard = state.child.lock().unwrap_or_else(|e| e.into_inner());

    if let Some(child) = guard.as_mut() {
        if check_child_alive(child) {
            let ep = state.elf_path.lock().unwrap_or_else(|e| e.into_inner());
            let ct = state
                .connected_to_target
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            GdbStatus {
                running: true,
                pid: Some(child.id()),
                elf_path: ep.clone(),
                connected_to_target: *ct,
                last_exit_code: None,
                message: "GDB is running".to_string(),
            }
        } else {
            let exit_code = child.wait().ok().and_then(|s| s.code());
            *guard = None;
            {
                let mut ec = state.last_exit_code.lock().unwrap_or_else(|e| e.into_inner());
                *ec = exit_code;
            }
            {
                let mut si = state.stdin.lock().unwrap_or_else(|e| e.into_inner());
                *si = None;
            }
            {
                let mut ct = state
                    .connected_to_target
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                *ct = false;
            }
            {
                let mut ep = state.elf_path.lock().unwrap_or_else(|e| e.into_inner());
                *ep = None;
            }
            GdbStatus {
                running: false,
                pid: None,
                elf_path: None,
                connected_to_target: false,
                last_exit_code: exit_code,
                message: format!("GDB exited (exit code: {:?})", exit_code),
            }
        }
    } else {
        let ec = state
            .last_exit_code
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        GdbStatus {
            running: false,
            pid: None,
            elf_path: None,
            connected_to_target: false,
            last_exit_code: *ec,
            message: "GDB is not running".to_string(),
        }
    }
}

#[tauri::command]
fn send_gdb_mi_command(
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
fn connect_gdb_to_openocd(
    state: tauri::State<'_, GdbProcessState>,
) -> Result<GdbCommandResult, String> {
    let cmd = "-target-select extended-remote localhost:3333";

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
        stdin
            .write_all(format!("{}\n", cmd).as_bytes())
            .map_err(|e| format!("Failed to write to GDB stdin: {}", e))?;
        stdin.flush().map_err(|e| format!("Failed to flush: {}", e))?;

        {
            let mut ct = state
                .connected_to_target
                .lock()
                .map_err(|e| e.to_string())?;
            *ct = true;
        }

        Ok(GdbCommandResult {
            sent: true,
            command: cmd.to_string(),
            message: "Connect command sent to GDB".to_string(),
        })
    } else {
        Err("GDB stdin not available".to_string())
    }
}

/// Internal: send a token-prefixed MI command and wait for the result line.
fn send_gdb_mi_command_wait(
    command_body: &str,
    timeout_ms: u64,
    state: &GdbProcessState,
) -> Result<(u64, String), String> {
    // Check GDB is running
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

    // Allocate token
    let token = {
        let mut tok = state.next_token.lock().map_err(|e| e.to_string())?;
        let t = *tok;
        *tok += 1;
        t
    };

    // Build full command: "1001-data-evaluate-expression expr"
    let full_cmd = format!("{}{}\n", token, command_body);

    // Send
    {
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
    }

    // Wait for response
    let deadline = SystemTime::now() + Duration::from_millis(timeout_ms);
    loop {
        {
            let mut pending = state
                .pending_responses
                .lock()
                .map_err(|e| e.to_string())?;
            if let Some(response) = pending.remove(&token) {
                return Ok((token, response));
            }
        }

        if SystemTime::now() >= deadline {
            // Clean up pending entry just in case
            let _ = state
                .pending_responses
                .lock()
                .map(|mut p| p.remove(&token));
            return Err(format!(
                "Timeout waiting for GDB response to token {}",
                token
            ));
        }

        std::thread::sleep(Duration::from_millis(10));
    }
}

#[tauri::command]
fn evaluate_expression(
    request: EvaluateExpressionRequest,
    state: tauri::State<'_, GdbProcessState>,
) -> Result<EvaluateExpressionResult, String> {
    let expr = request.expression.trim().to_string();
    if expr.is_empty() {
        return Err("Expression is empty".to_string());
    }

    let timeout = request.timeout_ms.unwrap_or(2000);
    let command_body = format!("-data-evaluate-expression {}", expr);

    let (_token, raw) = send_gdb_mi_command_wait(&command_body, timeout, &state)?;

    // Parse result
    if raw.contains("^done") {
        let value = extract_mi_string_field(&raw, "value");
        Ok(EvaluateExpressionResult {
            expression: expr,
            success: true,
            value,
            raw_response: raw,
            error: None,
        })
    } else if raw.contains("^error") {
        let error_msg = extract_mi_string_field(&raw, "msg")
            .unwrap_or_else(|| "Unknown error".to_string());
        Ok(EvaluateExpressionResult {
            expression: expr,
            success: false,
            value: None,
            raw_response: raw,
            error: Some(error_msg),
        })
    } else {
        Ok(EvaluateExpressionResult {
            expression: expr,
            success: false,
            value: None,
            raw_response: raw,
            error: Some("Unexpected response format".to_string()),
        })
    }
}

// ── App Entry ───────────────────────────────────────────────────────────────

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .manage(OpenOcdProcessState {
            child: Mutex::new(None),
            last_exit_code: Mutex::new(None),
        })
        .manage(GdbProcessState {
            child: Mutex::new(None),
            stdin: Mutex::new(None),
            elf_path: Mutex::new(None),
            connected_to_target: Arc::new(Mutex::new(false)),
            last_exit_code: Mutex::new(None),
            next_token: Mutex::new(1001),
            pending_responses: Arc::new(Mutex::new(HashMap::new())),
        })
        .invoke_handler(tauri::generate_handler![
            get_backend_status,
            check_toolchain,
            start_openocd,
            stop_openocd,
            get_openocd_status,
            get_openocd_presets,
            start_gdb,
            stop_gdb,
            get_gdb_status,
            send_gdb_mi_command,
            connect_gdb_to_openocd,
            evaluate_expression
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
