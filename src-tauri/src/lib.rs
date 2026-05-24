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

/// Escape a string for GDB/MI protocol (inside double quotes).
fn escape_mi_string(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\t' => out.push_str("\\t"),
            _ => out.push(c),
        }
    }
    out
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
    gdb_port_occupied: bool,
    telnet_port_occupied: bool,
    tcl_port_occupied: bool,
    gdb_server_ready: bool,
    telnet_server_ready: bool,
    tcl_server_ready: bool,
    target_ready: bool,
    target_info: Option<String>,
    last_error: Option<String>,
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
    gdb_server_ready: Arc<Mutex<bool>>,
    telnet_server_ready: Arc<Mutex<bool>>,
    tcl_server_ready: Arc<Mutex<bool>>,
    target_ready: Arc<Mutex<bool>>,
    target_info: Arc<Mutex<Option<String>>>,
    last_error: Arc<Mutex<Option<String>>>,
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

fn openocd_port_error(port: u16) -> String {
    format!(
        "Port {} is already occupied. Another OpenOCD process may be running. \
         Run taskkill /F /IM openocd.exe or stop the existing process first.",
        port
    )
}

#[tauri::command]
fn start_openocd(
    config: OpenOcdConfig,
    app: AppHandle,
    state: tauri::State<'_, OpenOcdProcessState>,
) -> Result<OpenOcdStatus, String> {
    // Pre-check: refuse to start if ports are already occupied
    if check_tcp_port(3333, 200) {
        return Err(openocd_port_error(3333));
    }
    if check_tcp_port(4444, 200) {
        return Err(openocd_port_error(4444));
    }
    if check_tcp_port(6666, 200) {
        return Err(openocd_port_error(6666));
    }

    let mut guard = state.child.lock().map_err(|e| e.to_string())?;
    if guard.is_some() {
        return Err("OpenOCD is already running (tracked by OctoLink)".to_string());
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

    // Reset ALL status fields
    if let Ok(mut gr) = state.gdb_server_ready.lock() { *gr = false; }
    if let Ok(mut tr) = state.telnet_server_ready.lock() { *tr = false; }
    if let Ok(mut cr) = state.tcl_server_ready.lock() { *cr = false; }
    if let Ok(mut tgt) = state.target_ready.lock() { *tgt = false; }
    if let Ok(mut ti) = state.target_info.lock() { *ti = None; }
    if let Ok(mut le) = state.last_error.lock() { *le = None; }
    if let Ok(mut ec) = state.last_exit_code.lock() { *ec = None; }

    // Clone Arcs for threads
    let gdb_arc = Arc::clone(&state.gdb_server_ready);
    let tel_arc = Arc::clone(&state.telnet_server_ready);
    let tcl_arc = Arc::clone(&state.tcl_server_ready);
    let tgt_arc = Arc::clone(&state.target_ready);
    let ti_arc = Arc::clone(&state.target_info);
    let le_arc = Arc::clone(&state.last_error);

    // Helper closure: parse a log line and update all relevant state
    fn parse_openocd_line(
        line: &str,
        gdb: &Arc<Mutex<bool>>,
        tel: &Arc<Mutex<bool>>,
        tcl: &Arc<Mutex<bool>>,
        tgt: &Arc<Mutex<bool>>,
        ti: &Arc<Mutex<Option<String>>>,
        le: &Arc<Mutex<Option<String>>>,
    ) {
        let lower = line.to_lowercase();

        // Skip noise from port probing or existing GDB connections
        if lower.contains("bad file descriptor")
            || lower.contains("attempted 'gdb' connection rejected")
            || lower.contains("rejected 'gdb' connection")
        {
            return;
        }

        // Server ready
        if lower.contains("listening on port 3333") || lower.contains("starting gdb server on 3333") {
            if let Ok(mut r) = gdb.lock() { *r = true; }
        }
        if lower.contains("listening on port 4444") || lower.contains("starting telnet server on 4444") {
            if let Ok(mut r) = tel.lock() { *r = true; }
        }
        if lower.contains("listening on port 6666") || lower.contains("starting tcl server on 6666") {
            if let Ok(mut r) = tcl.lock() { *r = true; }
        }

        // Target ready
        if lower.contains("cortex-m")
            || lower.contains("processor detected")
            || lower.contains("target has")
            || lower.contains("examination succeed")
            || lower.contains("swd dpidr")
        {
            if let Ok(mut r) = tgt.lock() { *r = true; }
            if let Ok(mut i) = ti.lock() { *i = Some(line.trim().to_string()); }
        }

        // Target errors
        if lower.contains("cmd_connect failed")
            || lower.contains("cmd_info failed")
            || lower.contains("cannot read idr")
            || lower.contains("error submitting usb write")
            || lower.contains("target examination failed")
            || lower.contains("protocol error with rcmd")
        {
            if let Ok(mut r) = tgt.lock() { *r = false; }
            if let Ok(mut e) = le.lock() { *e = Some(line.trim().to_string()); }
        }
        if lower.starts_with("error:") {
            if let Ok(mut e) = le.lock() { *e = Some(line.trim().to_string()); }
        }
    }

    if let Some(stdout) = stdout {
        let app_clone = app.clone();
        let g = Arc::clone(&gdb_arc);
        let te = Arc::clone(&tel_arc);
        let tc = Arc::clone(&tcl_arc);
        let tg = Arc::clone(&tgt_arc);
        let ti = Arc::clone(&ti_arc);
        let le = Arc::clone(&le_arc);
        std::thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines() {
                match line {
                    Ok(ref l) => {
                        let _ = app_clone.emit(
                            "openocd-log",
                            &OpenOcdLogEvent {
                                stream: "stdout".to_string(),
                                line: l.clone(),
                                timestamp_ms: timestamp_ms(),
                            },
                        );
                        parse_openocd_line(l, &g, &te, &tc, &tg, &ti, &le);
                        // Notify frontend to refresh OpenOCD status
                        let _ = app_clone.emit("openocd-status-updated", &());
                    }
                    Err(_) => break,
                }
            }
        });
    }

    if let Some(stderr) = stderr {
        let app_clone = app.clone();
        let g = Arc::clone(&gdb_arc);
        let te = Arc::clone(&tel_arc);
        let tc = Arc::clone(&tcl_arc);
        let tg = Arc::clone(&tgt_arc);
        let ti = Arc::clone(&ti_arc);
        let le = Arc::clone(&le_arc);
        std::thread::spawn(move || {
            let reader = BufReader::new(stderr);
            for line in reader.lines() {
                match line {
                    Ok(ref l) => {
                        let _ = app_clone.emit(
                            "openocd-log",
                            &OpenOcdLogEvent {
                                stream: "stderr".to_string(),
                                line: l.clone(),
                                timestamp_ms: timestamp_ms(),
                            },
                        );
                        parse_openocd_line(l, &g, &te, &tc, &tg, &ti, &le);
                        let _ = app_clone.emit("openocd-status-updated", &());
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
        if let Ok(mut ec) = state.last_exit_code.lock() { *ec = exit_code; }
        let msg = match exit_code {
            Some(code) => format!("OpenOCD exited immediately (exit code {})", code),
            None => "OpenOCD exited immediately".to_string(),
        };
        return Ok(OpenOcdStatus {
            running: false,
            pid: None,
            gdb_port_occupied: false,
            telnet_port_occupied: false,
            tcl_port_occupied: false,
            gdb_server_ready: false,
            telnet_server_ready: false,
            tcl_server_ready: false,
            target_ready: false,
            target_info: None,
            last_error: None,
            last_exit_code: exit_code,
            message: msg,
        });
    }

    let (gdb_occ, tel_occ, tcl_occ) = check_openocd_ports();
    Ok(OpenOcdStatus {
        running: true,
        pid: Some(pid),
        gdb_port_occupied: gdb_occ,
        telnet_port_occupied: tel_occ,
        tcl_port_occupied: tcl_occ,
        gdb_server_ready: false,
        telnet_server_ready: false,
        tcl_server_ready: false,
        target_ready: false,
        target_info: None,
        last_error: None,
        last_exit_code: None,
        message: format!("OpenOCD started (pid {})", pid),
    })
}

fn make_stopped_status(exit_code: Option<i32>) -> OpenOcdStatus {
    OpenOcdStatus {
        running: false,
        pid: None,
        gdb_port_occupied: false,
        telnet_port_occupied: false,
        tcl_port_occupied: false,
        gdb_server_ready: false,
        telnet_server_ready: false,
        tcl_server_ready: false,
        target_ready: false,
        target_info: None,
        last_error: None,
        last_exit_code: exit_code,
        message: "OpenOCD is not running".to_string(),
    }
}

#[tauri::command]
fn stop_openocd(state: tauri::State<'_, OpenOcdProcessState>) -> Result<OpenOcdStatus, String> {
    let mut guard = state.child.lock().map_err(|e| e.to_string())?;
    if let Some(mut child) = guard.take() {
        let pid = child.id();
        let _ = child.kill();
        let exit_code = child.wait().ok().and_then(|s| s.code());
        if let Ok(mut ec) = state.last_exit_code.lock() { *ec = exit_code; }
        if let Ok(mut gr) = state.gdb_server_ready.lock() { *gr = false; }
        if let Ok(mut tr) = state.telnet_server_ready.lock() { *tr = false; }
        if let Ok(mut cr) = state.tcl_server_ready.lock() { *cr = false; }
        if let Ok(mut tgt) = state.target_ready.lock() { *tgt = false; }
        if let Ok(mut ti) = state.target_info.lock() { *ti = None; }
        if let Ok(mut le) = state.last_error.lock() { *le = None; }
        let mut status = make_stopped_status(exit_code);
        status.message = format!("OpenOCD stopped (was pid {})", pid);
        Ok(status)
    } else {
        Ok(make_stopped_status(None))
    }
}

#[tauri::command]
fn get_openocd_status(state: tauri::State<'_, OpenOcdProcessState>) -> OpenOcdStatus {
    let mut guard = state.child.lock().unwrap_or_else(|e| e.into_inner());

    if let Some(child) = guard.as_mut() {
        if check_child_alive(child) {
            let (gdb_occ, tel_occ, tcl_occ) = check_openocd_ports();
            let gdb_srv = *state.gdb_server_ready.lock().unwrap_or_else(|e| e.into_inner());
            let tel_srv = *state.telnet_server_ready.lock().unwrap_or_else(|e| e.into_inner());
            let tcl_srv = *state.tcl_server_ready.lock().unwrap_or_else(|e| e.into_inner());
            let tgt = *state.target_ready.lock().unwrap_or_else(|e| e.into_inner());
            let ti = state.target_info.lock().unwrap_or_else(|e| e.into_inner()).clone();
            let le = state.last_error.lock().unwrap_or_else(|e| e.into_inner()).clone();

            let message = if gdb_srv && tgt {
                "OpenOCD target ready and GDB server ready".to_string()
            } else if !gdb_srv {
                "OpenOCD is running, but current process has not reported GDB server ready".to_string()
            } else {
                "OpenOCD is running, but target is not ready".to_string()
            };

            OpenOcdStatus {
                running: true,
                pid: Some(child.id()),
                gdb_port_occupied: gdb_occ,
                telnet_port_occupied: tel_occ,
                tcl_port_occupied: tcl_occ,
                gdb_server_ready: gdb_srv,
                telnet_server_ready: tel_srv,
                tcl_server_ready: tcl_srv,
                target_ready: tgt,
                target_info: ti,
                last_error: le,
                last_exit_code: None,
                message,
            }
        } else {
            let pid = child.id();
            let exit_code = child.wait().ok().and_then(|s| s.code());
            *guard = None;
            if let Ok(mut ec) = state.last_exit_code.lock() { *ec = exit_code; }
            if let Ok(mut gr) = state.gdb_server_ready.lock() { *gr = false; }
            if let Ok(mut tr) = state.telnet_server_ready.lock() { *tr = false; }
            if let Ok(mut cr) = state.tcl_server_ready.lock() { *cr = false; }
            if let Ok(mut tgt) = state.target_ready.lock() { *tgt = false; }
            let mut status = make_stopped_status(exit_code);
            status.message = format!("OpenOCD exited (was pid {}, exit code: {:?})", pid, exit_code);
            status
        }
    } else {
        let ec = state.last_exit_code.lock().unwrap_or_else(|e| e.into_inner());
        make_stopped_status(*ec)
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

#[derive(Clone, Serialize)]
struct ConnectGdbResult {
    sent: bool,
    command: String,
    success: bool,
    status: GdbStatus,
    message: String,
    raw_response: Option<String>,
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

type PendingAccumulators = Arc<Mutex<HashMap<u64, Vec<String>>>>;

struct GdbProcessState {
    child: Mutex<Option<Child>>,
    stdin: Mutex<Option<ChildStdin>>,
    elf_path: Mutex<Option<String>>,
    connected_to_target: Arc<Mutex<bool>>,
    last_exit_code: Mutex<Option<i32>>,
    next_token: Mutex<u64>,
    pending_responses: PendingResponses,
    pending_accumulators: PendingAccumulators,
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
    let accumulators_for_thread = state.pending_accumulators.clone();
    let connected_for_thread = Arc::clone(&state.connected_to_target);

    // Spawn stdout reader with token parsing and accumulator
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

                        // Accumulate lines for all pending tokens
                        if let Ok(mut accs) = accumulators_for_thread.lock() {
                            for acc in accs.values_mut() {
                                acc.push(line_str.clone());
                            }
                        }

                        // Check for token result
                        if let Some((token, result_class, _)) = parse_token_result(line_str) {
                            // Build accumulated response: all lines collected for this token
                            let accumulated = if let Ok(mut accs) = accumulators_for_thread.lock() {
                                accs.remove(&token).unwrap_or_default()
                            } else {
                                Vec::new()
                            };
                            let response = if accumulated.is_empty() {
                                line_str.clone()
                            } else {
                                accumulated.join("\n")
                            };
                            if let Ok(mut pending) = pending_for_thread.lock() {
                                pending.insert(token, response);
                            }

                            // Update connected_to_target based on result class
                            if let Ok(mut ct) = connected_for_thread.lock() {
                                if result_class == "connected" {
                                    *ct = true;
                                }
                                if result_class == "exit"
                                    || (result_class == "error"
                                        && (line_str.contains("Remote communication error")
                                            || line_str.contains("detached")
                                            || line_str.contains("Connection timed out")
                                            || line_str.contains("Connection refused")
                                            || line_str.contains("The program is not being run")))
                                {
                                    *ct = false;
                                }
                            }
                        }

                        // Also check async records (no token prefix)
                        if line_str.starts_with("^exit")
                            || line_str.starts_with("=thread-group-exited")
                        {
                            if let Ok(mut ct) = connected_for_thread.lock() {
                                *ct = false;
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
            let ct_msg = if *ct {
                "connected"
            } else {
                "not connected"
            };
            GdbStatus {
                running: true,
                pid: Some(child.id()),
                elf_path: ep.clone(),
                connected_to_target: *ct,
                last_exit_code: None,
                message: format!("GDB is running ({})", ct_msg),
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
    app: AppHandle,
    state: tauri::State<'_, GdbProcessState>,
) -> Result<ConnectGdbResult, String> {
    let cmd_body = "-target-select extended-remote localhost:3333";
    let timeout_ms: u64 = 8000;

    let result = send_gdb_mi_command_wait(cmd_body, timeout_ms, &state, Some(&app));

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

            let message = if connected {
                "Connected to OpenOCD localhost:3333".to_string()
            } else if raw.contains("^error") {
                let msg = extract_mi_string_field(&raw, "msg").unwrap_or_else(|| raw.clone());
                format!("Connection failed: {}", msg)
            } else {
                format!("Unexpected response: {}", raw)
            };

            // Build current GDB status
            let ep = state.elf_path.lock().unwrap_or_else(|e| e.into_inner());
            let pid = {
                let guard = state.child.lock().unwrap_or_else(|e| e.into_inner());
                guard.as_ref().map(|c| c.id())
            };
            let status = GdbStatus {
                running: true,
                pid,
                elf_path: ep.clone(),
                connected_to_target: connected,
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
            // Timeout or send failure
            let ep = state.elf_path.lock().unwrap_or_else(|e| e.into_inner());
            let ct = state
                .connected_to_target
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let pid = {
                let guard = state.child.lock().unwrap_or_else(|e| e.into_inner());
                guard.as_ref().map(|c| c.id())
            };
            let status = GdbStatus {
                running: true,
                pid,
                elf_path: ep.clone(),
                connected_to_target: *ct,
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

/// Internal: send a token-prefixed MI command and wait for the result line.
/// `command_body` must include the leading dash, e.g. "-data-evaluate-expression \"uwTick\""
fn send_gdb_mi_command_wait(
    command_body: &str,
    timeout_ms: u64,
    state: &GdbProcessState,
    app: Option<&AppHandle>,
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

    // Build full command: "1001-data-evaluate-expression \"expr\""
    let full_cmd = format!("{}{}\n", token, command_body);

    // Register accumulator for this token
    {
        let mut accs = state
            .pending_accumulators
            .lock()
            .map_err(|e| e.to_string())?;
        accs.insert(token, Vec::new());
    }

    // Debug: emit what we're actually sending
    if let Some(app_handle) = app {
        let debug_line = format!("[octolink -> gdb] {}{}", token, command_body);
        let _ = app_handle.emit(
            "gdb-log",
            &GdbLogEvent {
                stream: "octolink".to_string(),
                line: debug_line,
                timestamp_ms: timestamp_ms(),
            },
        );
    }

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
            // Clean up pending entry and accumulator
            let _ = state
                .pending_responses
                .lock()
                .map(|mut p| p.remove(&token));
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

/// Unified expression evaluation — used by both evaluate_expression and read_memory_u32.
fn evaluate_expression_inner(
    expression: &str,
    timeout_ms: u64,
    state: &GdbProcessState,
    app: Option<&AppHandle>,
) -> EvaluateExpressionResult {
    let expr = expression.trim();
    if expr.is_empty() {
        return EvaluateExpressionResult {
            expression: String::new(),
            success: false,
            value: None,
            raw_response: String::new(),
            error: Some("Expression is empty".to_string()),
        };
    }

    let escaped = escape_mi_string(expr);
    let command_body = format!("-data-evaluate-expression \"{}\"", escaped);

    let result = send_gdb_mi_command_wait(&command_body, timeout_ms, state, app);

    match result {
        Ok((_token, raw)) => {
            if raw.contains("^done") {
                let value = extract_mi_string_field(&raw, "value");
                EvaluateExpressionResult {
                    expression: expr.to_string(),
                    success: true,
                    value,
                    raw_response: raw,
                    error: None,
                }
            } else if raw.contains("^error") {
                let error_msg = extract_mi_string_field(&raw, "msg")
                    .unwrap_or_else(|| "Unknown error".to_string());
                EvaluateExpressionResult {
                    expression: expr.to_string(),
                    success: false,
                    value: None,
                    raw_response: raw,
                    error: Some(error_msg),
                }
            } else {
                EvaluateExpressionResult {
                    expression: expr.to_string(),
                    success: false,
                    value: None,
                    raw_response: raw,
                    error: Some("Unexpected response format".to_string()),
                }
            }
        }
        Err(e) => EvaluateExpressionResult {
            expression: expr.to_string(),
            success: false,
            value: None,
            raw_response: String::new(),
            error: Some(e),
        },
    }
}

#[tauri::command]
fn evaluate_expression(
    request: EvaluateExpressionRequest,
    app: AppHandle,
    state: tauri::State<'_, GdbProcessState>,
) -> Result<EvaluateExpressionResult, String> {
    let timeout = request.timeout_ms.unwrap_or(2000);
    Ok(evaluate_expression_inner(&request.expression, timeout, &state, Some(&app)))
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

#[tauri::command]
fn read_memory_u32(
    address: String,
    app: AppHandle,
    state: tauri::State<'_, GdbProcessState>,
) -> Result<EvaluateExpressionResult, String> {
    let valid_addr = validate_address(&address)?;
    let expr = format!("*((unsigned int*){})", valid_addr);
    Ok(evaluate_expression_inner(&expr, 3000, &state, Some(&app)))
}

// ── Demo 6.8: Memory Bytes & Monitor ────────────────────────────────────────

#[derive(Clone, Serialize)]
struct ReadMemoryBytesResult {
    address: String,
    length: u32,
    success: bool,
    raw_response: String,
    contents_hex: Option<String>,
    bytes: Option<Vec<u8>>,
    u32_le: Option<u32>,
    error: Option<String>,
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

#[tauri::command]
fn read_memory_bytes(
    address: String,
    length: u32,
    app: AppHandle,
    state: tauri::State<'_, GdbProcessState>,
) -> Result<ReadMemoryBytesResult, String> {
    let valid_addr = validate_address(&address)?;
    if length == 0 || length > 1024 {
        return Err("length must be 1..1024".to_string());
    }

    let command_body = format!("-data-read-memory-bytes {} {}", valid_addr, length);
    let result = send_gdb_mi_command_wait(&command_body, 5000, &state, Some(&app));

    match result {
        Ok((_token, raw)) => {
            if raw.contains("^done") {
                // Extract contents from: contents="71c21f41"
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

#[derive(Clone, Serialize)]
struct OpenOcdMonitorResult {
    command: String,
    success: bool,
    raw_response: String,
    parsed_value: Option<String>,
    error: Option<String>,
}

fn extract_monitor_hex_value(response: &str, addr_prefix: &str) -> Option<String> {
    // Look for line like: 0xe000ed00: 411fc271
    for line in response.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with(addr_prefix) {
            if let Some(colon_pos) = trimmed.find(':') {
                let after_colon = trimmed[colon_pos + 1..].trim();
                // Take first whitespace-separated token
                let val = after_colon.split_whitespace().next()?;
                // Validate it looks like hex
                if val.chars().all(|c| c.is_ascii_hexdigit()) && !val.is_empty() {
                    return Some(format!("0x{}", val.to_uppercase()));
                }
            }
        }
    }
    None
}

#[tauri::command]
fn monitor_mdw(
    address: String,
    count: u32,
    app: AppHandle,
    state: tauri::State<'_, GdbProcessState>,
) -> Result<OpenOcdMonitorResult, String> {
    let valid_addr = validate_address(&address)?;
    if count == 0 || count > 64 {
        return Err("count must be 1..64".to_string());
    }

    let escaped_cmd = escape_mi_string(&format!("monitor mdw {} {}", valid_addr, count));
    let command_body = format!("-interpreter-exec console \"{}\"", escaped_cmd);
    let result = send_gdb_mi_command_wait(&command_body, 5000, &state, Some(&app));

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
fn kill_all_openocd_processes() -> Result<String, String> {
    let output = Command::new("taskkill")
        .args(["/F", "/IM", "openocd.exe"])
        .output()
        .map_err(|e| format!("Failed to run taskkill: {}", e))?;

    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    let combined = format!("{}{}", stdout, stderr).trim().to_string();

    if output.status.success() {
        Ok(if combined.is_empty() {
            "No openocd.exe processes found.".to_string()
        } else {
            combined
        })
    } else {
        // taskkill returns non-zero if no process found — not a fatal error
        if combined.contains("not found") || combined.contains("No tasks") {
            Ok("No openocd.exe processes found.".to_string())
        } else {
            Err(format!("taskkill failed: {}", combined))
        }
    }
}

#[tauri::command]
fn kill_all_gdb_processes() -> Result<String, String> {
    let output = Command::new("taskkill")
        .args(["/F", "/IM", "arm-none-eabi-gdb.exe"])
        .output()
        .map_err(|e| format!("Failed to run taskkill: {}", e))?;

    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    let combined = format!("{}{}", stdout, stderr).trim().to_string();

    if output.status.success() {
        Ok(if combined.is_empty() {
            "No arm-none-eabi-gdb.exe processes found.".to_string()
        } else {
            combined
        })
    } else {
        if combined.contains("not found") || combined.contains("No tasks") {
            Ok("No arm-none-eabi-gdb.exe processes found.".to_string())
        } else {
            Err(format!("taskkill failed: {}", combined))
        }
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
            gdb_server_ready: Arc::new(Mutex::new(false)),
            telnet_server_ready: Arc::new(Mutex::new(false)),
            tcl_server_ready: Arc::new(Mutex::new(false)),
            target_ready: Arc::new(Mutex::new(false)),
            target_info: Arc::new(Mutex::new(None)),
            last_error: Arc::new(Mutex::new(None)),
        })
        .manage(GdbProcessState {
            child: Mutex::new(None),
            stdin: Mutex::new(None),
            elf_path: Mutex::new(None),
            connected_to_target: Arc::new(Mutex::new(false)),
            last_exit_code: Mutex::new(None),
            next_token: Mutex::new(1001),
            pending_responses: Arc::new(Mutex::new(HashMap::new())),
            pending_accumulators: Arc::new(Mutex::new(HashMap::new())),
        })
        .invoke_handler(tauri::generate_handler![
            get_backend_status,
            check_toolchain,
            start_openocd,
            stop_openocd,
            get_openocd_status,
            get_openocd_presets,
            kill_all_openocd_processes,
            kill_all_gdb_processes,
            start_gdb,
            stop_gdb,
            get_gdb_status,
            send_gdb_mi_command,
            connect_gdb_to_openocd,
            evaluate_expression,
            read_memory_u32,
            read_memory_bytes,
            monitor_mdw
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
