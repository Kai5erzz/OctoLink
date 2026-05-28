use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};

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
#[serde(rename_all = "camelCase")]
struct OpenOcdConfig {
    mode: String, // "split" | "custom"

    // executable
    executable_path: Option<String>,

    // script search path (-s)
    scripts_dir: Option<String>,

    // old split mode fields
    interface_cfg: Option<String>,
    target_cfg: Option<String>,
    adapter_speed: Option<u32>,

    // new custom mode: list of full cfg file paths (-f)
    cfg_files: Option<Vec<String>>,

    // extra -c commands
    commands: Option<Vec<String>>,

    // disable telnet/tcl ports to avoid log spam
    #[serde(default = "default_true")]
    disable_telnet_tcl: bool,
}

fn default_true() -> bool {
    true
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

/// Build OpenOCD args based on config mode.
fn build_openocd_args(config: &OpenOcdConfig) -> Vec<String> {
    let mut args: Vec<String> = Vec::new();

    // Scripts dir (-s)
    if let Some(ref scripts) = config.scripts_dir {
        if !scripts.trim().is_empty() {
            args.push("-s".into());
            args.push(scripts.trim().to_string());
        }
    }

    match config.mode.as_str() {
        "custom" => {
            // Custom mode: use cfg_files as-is (full paths)
            if let Some(ref cfgs) = config.cfg_files {
                for cfg in cfgs {
                    let trimmed = cfg.trim();
                    if !trimmed.is_empty() {
                        args.push("-f".into());
                        args.push(trimmed.to_string());
                    }
                }
            }
            // Extra -c commands
            if let Some(ref cmds) = config.commands {
                for cmd in cmds {
                    let trimmed = cmd.trim();
                    if !trimmed.is_empty() {
                        args.push("-c".into());
                        args.push(trimmed.to_string());
                    }
                }
            }
        }
        _ => {
            // Split mode: interface/xxx.cfg, target/xxx.cfg
            if let Some(ref iface) = config.interface_cfg {
                if !iface.trim().is_empty() {
                    args.push("-f".into());
                    args.push(format!("interface/{}", iface.trim()));
                }
            }
            if let Some(ref target) = config.target_cfg {
                if !target.trim().is_empty() {
                    args.push("-f".into());
                    args.push(format!("target/{}", target.trim()));
                }
            }
            if let Some(speed) = config.adapter_speed {
                args.push("-c".into());
                args.push(format!("adapter speed {}", speed));
            }
        }
    }

    // Disable telnet/tcl ports if requested (avoids log spam from port probing)
    if config.disable_telnet_tcl {
        args.push("-c".into());
        args.push("tcl_port disabled; telnet_port disabled".into());
    }

    args
}

/// Resolve the OpenOCD executable path.
fn resolve_openocd_exe(config: &OpenOcdConfig) -> String {
    config
        .executable_path
        .as_ref()
        .filter(|p| !p.trim().is_empty())
        .map(|p| p.trim().to_string())
        .unwrap_or_else(|| "openocd".to_string())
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

    let exe = resolve_openocd_exe(&config);
    let args = build_openocd_args(&config);

    // Build full command string for logging
    let mut cmd_display = exe.clone();
    for arg in &args {
        cmd_display.push(' ');
        if arg.contains(' ') {
            cmd_display.push('"');
            cmd_display.push_str(arg);
            cmd_display.push('"');
        } else {
            cmd_display.push_str(arg);
        }
    }

    // Emit the full command to openocd-log before starting
    let _ = app.emit(
        "openocd-log",
        &OpenOcdLogEvent {
            stream: "octolink".to_string(),
            line: format!("[octolink -> openocd] {}", cmd_display),
            timestamp_ms: timestamp_ms(),
        },
    );

    let mut child = Command::new(&exe)
        .args(&args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed to start openocd ({}): {}", exe, e))?;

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
            || lower.contains("dropped 'telnet' connection")
            || lower.contains("dropped 'tcl' connection")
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
    gdb_path: Option<String>,
}

#[derive(Clone, Serialize)]
struct GdbStatus {
    running: bool,
    pid: Option<u32>,
    elf_path: Option<String>,
    connected_to_target: bool,
    target_state: String,
    last_stop_reason: Option<String>,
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
    target_state: Arc<Mutex<String>>,
    last_stop_reason: Arc<Mutex<Option<String>>>,
    last_exit_code: Mutex<Option<i32>>,
    next_token: Mutex<u64>,
    pending_responses: PendingResponses,
    pending_accumulators: PendingAccumulators,
    command_lock: Mutex<()>,
    watch_poll_lock: Mutex<()>,
    target_running_seq: Arc<Mutex<u64>>,
    target_stopped_seq: Arc<Mutex<u64>>,
    display_watch_map: Mutex<HashMap<u32, String>>,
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

    let gdb_exe = config.gdb_path
        .as_ref()
        .filter(|p| !p.trim().is_empty())
        .map(|p| p.trim().to_string())
        .unwrap_or_else(|| "arm-none-eabi-gdb".to_string());

    let mut child = Command::new(&gdb_exe)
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

    {
        let mut ts = state.target_state.lock().map_err(|e| e.to_string())?;
        *ts = "unknown".to_string();
    }

    {
        let mut ls = state.last_stop_reason.lock().map_err(|e| e.to_string())?;
        *ls = None;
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
    let target_state_for_thread = Arc::clone(&state.target_state);
    let last_stop_reason_for_thread = Arc::clone(&state.last_stop_reason);
    let running_seq_for_thread = Arc::clone(&state.target_running_seq);
    let stopped_seq_for_thread = Arc::clone(&state.target_stopped_seq);

    // Spawn stdout reader with token parsing, accumulator, and target state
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

                        // Parse target state from REAL GDB/MI async records only
                        // *running / ^running → running + increment seq
                        if line_str.contains("*running") || line_str.contains("^running") {
                            if let Ok(mut ts) = target_state_for_thread.lock() {
                                *ts = "running".to_string();
                            }
                            if let Ok(mut seq) = running_seq_for_thread.lock() {
                                *seq += 1;
                            }
                        }
                        // *stopped / stopped-threads → stopped + increment seq
                        if line_str.contains("*stopped") || line_str.contains("stopped-threads") {
                            if let Ok(mut ts) = target_state_for_thread.lock() {
                                *ts = "stopped".to_string();
                            }
                            if let Ok(mut ls) = last_stop_reason_for_thread.lock() {
                                *ls = Some(line_str.trim().to_string());
                            }
                            if let Ok(mut seq) = stopped_seq_for_thread.lock() {
                                *seq += 1;
                            }
                        }
                        // Monitor halt responses: update state but do NOT increment seq
                        if line_str.contains("target halted")
                            || line_str.contains("@\"target halted")
                            || line_str.contains("halted")
                        {
                            if let Ok(mut ts) = target_state_for_thread.lock() {
                                if *ts != "stopped" {
                                    *ts = "stopped".to_string();
                                }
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
                            if let Ok(mut ts) = target_state_for_thread.lock() {
                                *ts = "unknown".to_string();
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
        target_state: "unknown".to_string(),
        last_stop_reason: None,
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
            target_state: "unknown".to_string(),
            last_stop_reason: None,
            last_exit_code: exit_code,
            message: format!("GDB stopped (was pid {})", pid),
        })
    } else {
        Ok(GdbStatus {
            running: false,
            pid: None,
            elf_path: None,
            connected_to_target: false,
            target_state: "unknown".to_string(),
            last_stop_reason: None,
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
            GdbStatus {
                running: true,
                pid: Some(child.id()),
                elf_path: ep.clone(),
                connected_to_target: *ct,
                target_state: ts,
                last_stop_reason: ls,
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
                target_state: "unknown".to_string(),
                last_stop_reason: None,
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
            target_state: "unknown".to_string(),
            last_stop_reason: None,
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

            // Auto-resume target after successful connection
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

            // Build current GDB status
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

/// Send a MI command without token wait. For -exec-continue / -exec-interrupt
/// that rely on async records (*running, *stopped) rather than token responses.
fn send_gdb_mi_command_no_wait(
    command_body: &str,
    state: &GdbProcessState,
    app: Option<&AppHandle>,
    emit_debug_log: bool,
) -> Result<(), String> {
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

    let full_cmd = format!("{}\n", command_body);

    if emit_debug_log {
        if let Some(app_handle) = app {
            let debug_line = format!("[octolink -> gdb no-wait] {}", command_body);
            let _ = app_handle.emit(
                "gdb-log",
                &GdbLogEvent {
                    stream: "octolink".to_string(),
                    line: debug_line,
                    timestamp_ms: timestamp_ms(),
                },
            );
        }
    }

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
    Ok(())
}

/// Internal: send a token-prefixed MI command and wait for the result line.
/// `command_body` must include the leading dash, e.g. "-data-evaluate-expression \"uwTick\""
/// `emit_debug_log` controls whether to emit [octolink -> gdb] to frontend log.
fn send_gdb_mi_command_wait(
    command_body: &str,
    timeout_ms: u64,
    state: &GdbProcessState,
    app: Option<&AppHandle>,
    emit_debug_log: bool,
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

    // Debug: emit what we're actually sending (only if requested)
    if emit_debug_log {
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
/// `emit_debug_log` controls whether to emit [octolink -> gdb] to frontend log.
fn evaluate_expression_inner(
    expression: &str,
    timeout_ms: u64,
    state: &GdbProcessState,
    app: Option<&AppHandle>,
    emit_debug_log: bool,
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

    let result = send_gdb_mi_command_wait(&command_body, timeout_ms, state, app, emit_debug_log);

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
    let _lock = state.command_lock.lock().map_err(|e| e.to_string())?;
    let timeout = request.timeout_ms.unwrap_or(2000);
    Ok(evaluate_expression_inner(&request.expression, timeout, &state, Some(&app), true))
}

/// Internal batch evaluate — caller must hold command_lock.
fn batch_evaluate_expressions_inner(
    expressions: &[String],
    timeout_ms: u64,
    state: &GdbProcessState,
    app: Option<&AppHandle>,
) -> BatchEvaluateResult {
    let start = timestamp_ms();
    let mut results = Vec::with_capacity(expressions.len());
    let mut success_count = 0usize;
    let mut error_count = 0usize;

    for expr in expressions {
        let r = evaluate_expression_inner(expr, timeout_ms, state, app, false);
        if r.success {
            success_count += 1;
        } else {
            error_count += 1;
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

    let elapsed = timestamp_ms() - start;

    BatchEvaluateResult {
        results,
        success_count,
        error_count,
        elapsed_ms: elapsed,
    }
}

#[tauri::command]
fn batch_evaluate_expressions(
    request: WatchExpressionRequest,
    app: AppHandle,
    state: tauri::State<'_, GdbProcessState>,
) -> Result<BatchEvaluateResult, String> {
    let _lock = state.command_lock.lock().map_err(|e| e.to_string())?;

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

    if request.expressions.is_empty() {
        return Err("Expression list is empty".to_string());
    }
    if request.expressions.len() > 32 {
        return Err("Too many expressions (max 32)".to_string());
    }

    let timeout = request.timeout_ms.unwrap_or(500);
    Ok(batch_evaluate_expressions_inner(&request.expressions, timeout, &state, Some(&app)))
}

// ── Demo 7.5: GDB Target Control ───────────────────────────────────────────

/// Wait for target_running_seq to exceed seq_before.
/// This means a REAL *running or ^running was received from GDB.
fn wait_for_new_running(
    state: &GdbProcessState,
    seq_before: u64,
    timeout_ms: u64,
) -> Result<u64, String> {
    let deadline = SystemTime::now() + Duration::from_millis(timeout_ms);
    while SystemTime::now() < deadline {
        let seq = *state.target_running_seq.lock().unwrap_or_else(|e| e.into_inner());
        if seq > seq_before {
            return Ok(seq);
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    let seq = *state.target_running_seq.lock().unwrap_or_else(|e| e.into_inner());
    let ts = state.target_state.lock().unwrap_or_else(|e| e.into_inner()).clone();
    Err(format!(
        "Timeout waiting for new *running (seq before={}, now={}, state='{}')",
        seq_before, seq, ts
    ))
}

/// Wait for target_stopped_seq to exceed seq_before.
/// This means a REAL *stopped or stopped-threads was received from GDB.
fn wait_for_new_stopped(
    state: &GdbProcessState,
    seq_before: u64,
    timeout_ms: u64,
) -> Result<u64, String> {
    let deadline = SystemTime::now() + Duration::from_millis(timeout_ms);
    while SystemTime::now() < deadline {
        let seq = *state.target_stopped_seq.lock().unwrap_or_else(|e| e.into_inner());
        if seq > seq_before {
            return Ok(seq);
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    let seq = *state.target_stopped_seq.lock().unwrap_or_else(|e| e.into_inner());
    let ts = state.target_state.lock().unwrap_or_else(|e| e.into_inner()).clone();
    Err(format!(
        "Timeout waiting for new *stopped (seq before={}, now={}, state='{}')",
        seq_before, seq, ts
    ))
}

/// Send Ctrl-C (0x03) to GDB stdin to interrupt the target.
/// This often produces a real *stopped async record.
fn send_gdb_ctrl_c(
    state: &GdbProcessState,
    app: Option<&AppHandle>,
    emit_debug_log: bool,
) -> Result<(), String> {
    if emit_debug_log {
        if let Some(app_handle) = app {
            let _ = app_handle.emit(
                "gdb-log",
                &GdbLogEvent {
                    stream: "octolink".to_string(),
                    line: "[octolink -> gdb ctrl-c] 0x03".to_string(),
                    timestamp_ms: timestamp_ms(),
                },
            );
        }
    }
    let mut si = state.stdin.lock().map_err(|e| e.to_string())?;
    if let Some(ref mut stdin) = *si {
        stdin
            .write_all(&[0x03])
            .map_err(|e| format!("Failed to write Ctrl-C: {}", e))?;
        stdin
            .flush()
            .map_err(|e| format!("Failed to flush Ctrl-C: {}", e))?;
    } else {
        return Err("GDB stdin not available".to_string());
    }
    Ok(())
}

/// Emit a watch-step debug log line.
fn emit_watch_step(app: &AppHandle, msg: &str) {
    let _ = app.emit(
        "gdb-log",
        &GdbLogEvent {
            stream: "octolink".to_string(),
            line: format!("[watch-step] {}", msg),
            timestamp_ms: timestamp_ms(),
        },
    );
}

/// Internal continue_target — caller must hold command_lock.
/// Sends -exec-continue and waits for a NEW *running event from GDB.
fn continue_target_inner(
    app: &AppHandle,
    state: &GdbProcessState,
    emit_debug_log: bool,
) -> Result<(), String> {
    let running_seq_before = *state.target_running_seq.lock().unwrap_or_else(|e| e.into_inner());

    send_gdb_mi_command_no_wait("-exec-continue", state, Some(app), emit_debug_log)?;

    // Wait for a new *running event
    match wait_for_new_running(state, running_seq_before, 1500) {
        Ok(seq) => {
            if emit_debug_log {
                emit_watch_step(app, &format!("running confirmed seq={}", seq));
            }
            Ok(())
        }
        Err(_e) => {
            // Fallback: monitor resume
            let escaped = escape_mi_string("monitor resume");
            let cmd_body = format!("-interpreter-exec console \"{}\"", escaped);
            let _ = send_gdb_mi_command_wait(&cmd_body, 1500, state, Some(app), emit_debug_log);
            // monitor resume may not produce *running, so manually set state
            if let Ok(mut ts) = state.target_state.lock() {
                *ts = "running".to_string();
            }
            if emit_debug_log {
                emit_watch_step(app, "continue: fallback monitor resume (no fresh *running)");
            }
            // Return Ok even if no fresh *running — resume is best-effort
            Ok(())
        }
    }
}

#[tauri::command]
fn continue_target(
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

/// Internal interrupt_target — caller must hold command_lock.
/// Multi-level halt strategy, each level requires a FRESH *stopped event.
fn interrupt_target_inner(
    app: &AppHandle,
    state: &GdbProcessState,
    emit_debug_log: bool,
) -> Result<(), String> {
    // Level 1: -exec-interrupt --all
    let stop_seq_before = *state.target_stopped_seq.lock().unwrap_or_else(|e| e.into_inner());
    let _ = send_gdb_mi_command_no_wait("-exec-interrupt --all", state, Some(app), emit_debug_log);
    if wait_for_new_stopped(state, stop_seq_before, 1000).is_ok() {
        if emit_debug_log {
            let seq = *state.target_stopped_seq.lock().unwrap_or_else(|e| e.into_inner());
            emit_watch_step(app, &format!("stopped via exec-interrupt --all seq={}", seq));
        }
        return Ok(());
    }

    // Level 2: -exec-interrupt
    let stop_seq_before = *state.target_stopped_seq.lock().unwrap_or_else(|e| e.into_inner());
    let _ = send_gdb_mi_command_no_wait("-exec-interrupt", state, Some(app), emit_debug_log);
    if wait_for_new_stopped(state, stop_seq_before, 1000).is_ok() {
        if emit_debug_log {
            let seq = *state.target_stopped_seq.lock().unwrap_or_else(|e| e.into_inner());
            emit_watch_step(app, &format!("stopped via exec-interrupt seq={}", seq));
        }
        return Ok(());
    }

    // Level 3: Ctrl-C
    let stop_seq_before = *state.target_stopped_seq.lock().unwrap_or_else(|e| e.into_inner());
    let _ = send_gdb_ctrl_c(state, Some(app), emit_debug_log);
    if wait_for_new_stopped(state, stop_seq_before, 1500).is_ok() {
        if emit_debug_log {
            let seq = *state.target_stopped_seq.lock().unwrap_or_else(|e| e.into_inner());
            emit_watch_step(app, &format!("stopped via ctrl-c seq={}", seq));
        }
        return Ok(());
    }

    // Level 4: monitor halt + ctrl-c (monitor halt may not produce *stopped itself)
    let escaped_halt = escape_mi_string("monitor halt");
    let cmd_halt = format!("-interpreter-exec console \"{}\"", escaped_halt);
    let _ = send_gdb_mi_command_wait(&cmd_halt, 1500, state, Some(app), emit_debug_log);

    let escaped_wait = escape_mi_string("monitor wait_halt 1000");
    let cmd_wait = format!("-interpreter-exec console \"{}\"", escaped_wait);
    let _ = send_gdb_mi_command_wait(&cmd_wait, 1500, state, Some(app), emit_debug_log);

    // After monitor halt, try ctrl-c again to get GDB to produce *stopped
    let stop_seq_before = *state.target_stopped_seq.lock().unwrap_or_else(|e| e.into_inner());
    let _ = send_gdb_ctrl_c(state, Some(app), emit_debug_log);
    if wait_for_new_stopped(state, stop_seq_before, 1500).is_ok() {
        if emit_debug_log {
            let seq = *state.target_stopped_seq.lock().unwrap_or_else(|e| e.into_inner());
            emit_watch_step(app, &format!("stopped via monitor halt + ctrl-c seq={}", seq));
        }
        return Ok(());
    }

    let current = state.target_state.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let seq = *state.target_stopped_seq.lock().unwrap_or_else(|e| e.into_inner());
    Err(format!(
        "Target may be halted by OpenOCD, but GDB did not report a fresh *stopped event; cannot evaluate expressions safely. state='{}', stopped_seq={}",
        current, seq
    ))
}

#[tauri::command]
fn interrupt_target(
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
fn reset_halt_target(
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
fn reset_run_target(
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

// ── Demo 7.5: Watch Poll with mode ─────────────────────────────────────────

#[derive(Clone, Serialize, Deserialize)]
struct WatchPollRequest {
    expressions: Vec<String>,
    timeout_ms: Option<u64>,
    mode: String,
    run_before_halt_ms: Option<u64>,
}

#[derive(Clone, Serialize)]
struct WatchPollResult {
    mode: String,
    target_state_before: String,
    target_state_after: String,
    resumed: bool,
    batch: Option<BatchEvaluateResult>,
    warning: Option<String>,
    error: Option<String>,
    elapsed_ms: u128,
    steps: Vec<String>,
    running_seq_before: u64,
    running_seq_after: u64,
    stopped_seq_before: u64,
    stopped_seq_after: u64,
}

#[tauri::command]
fn watch_poll(
    request: WatchPollRequest,
    app: AppHandle,
    state: tauri::State<'_, GdbProcessState>,
) -> Result<WatchPollResult, String> {
    // Re-entry guard: prevent overlapping watch polls
    let _watch_guard = match state.watch_poll_lock.try_lock() {
        Ok(guard) => guard,
        Err(_) => return Err("Watch poll is already running".to_string()),
    };

    let _lock = state.command_lock.lock().map_err(|e| e.to_string())?;

    // Check GDB running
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
    let target_state_before = state.target_state.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let mut resumed = false;
    let mut warning: Option<String> = None;
    let run_delay = request.run_before_halt_ms.unwrap_or(100);

    // Emit one summary log line instead of per-command logs
    {
        let _ = app.emit(
            "gdb-log",
            &GdbLogEvent {
                stream: "octolink".to_string(),
                line: format!(
                    "[watch] poll mode={} exprs={} run_delay={}ms",
                    request.mode,
                    request.expressions.len(),
                    run_delay
                ),
                timestamp_ms: timestamp_ms(),
            },
        );
    }

    let poll_start = timestamp_ms();
    let running_seq_before = *state.target_running_seq.lock().unwrap_or_else(|e| e.into_inner());
    let stopped_seq_before = *state.target_stopped_seq.lock().unwrap_or_else(|e| e.into_inner());
    let mut steps: Vec<String> = vec!["poll_start".to_string()];

    emit_watch_step(&app, &format!(
        "poll_start running_seq={} stopped_seq={} state='{}'",
        running_seq_before, stopped_seq_before, target_state_before
    ));

    // Helper macro to build WatchPollResult with seq diagnostics
    macro_rules! build_result {
        ($mode:expr, $before:expr, $resumed:expr, $batch:expr, $warn:expr, $err:expr, $steps:expr) => {{
            WatchPollResult {
                mode: $mode.to_string(),
                target_state_before: $before,
                target_state_after: state.target_state.lock().unwrap_or_else(|e| e.into_inner()).clone(),
                resumed: $resumed,
                batch: $batch,
                warning: $warn,
                error: $err,
                elapsed_ms: timestamp_ms() - poll_start,
                steps: $steps,
                running_seq_before,
                running_seq_after: *state.target_running_seq.lock().unwrap_or_else(|e| e.into_inner()),
                stopped_seq_before,
                stopped_seq_after: *state.target_stopped_seq.lock().unwrap_or_else(|e| e.into_inner()),
            }
        }};
    }

    let result = match request.mode.as_str() {
        "halted_snapshot" => {
            if target_state_before != "stopped" {
                warning = Some("Target is not stopped; GDB expression reads may fail or be stale.".to_string());
            }
            steps.push("batch_read".to_string());
            let batch = batch_evaluate_expressions_inner(&request.expressions, timeout, &state, Some(&app));
            steps.push("poll_done".to_string());
            build_result!(&request.mode, target_state_before, false, Some(batch), warning, None, steps)
        }
        "sample_running" => {
            // Step: ensure running before sample
            if target_state_before != "running" {
                steps.push("resume_before_sample_start".to_string());
                emit_watch_step(&app, "continue_start (pre-sample)");
                if let Err(e) = continue_target_inner(&app, &state, false) {
                    steps.push("resume_before_sample_failed".to_string());
                    return Ok(build_result!(&request.mode, target_state_before, false, None, None,
                        Some(format!("Resume before sample failed: {}", e)), steps));
                }
                steps.push("running_confirmed_before_sample".to_string());
            } else {
                steps.push("already_running_before_sample".to_string());
            }

            // Step: let firmware run
            steps.push(format!("ran_for_{}ms", run_delay));
            emit_watch_step(&app, &format!("ran_for_{}ms", run_delay));
            std::thread::sleep(Duration::from_millis(run_delay));

            // Step: halt target — MUST get fresh *stopped
            steps.push("halt_start".to_string());
            emit_watch_step(&app, "halt_start");
            match interrupt_target_inner(&app, &state, false) {
                Ok(()) => {
                    let seq = *state.target_stopped_seq.lock().unwrap_or_else(|e| e.into_inner());
                    steps.push("halt_confirmed_by_gdb_stopped_event".to_string());
                    emit_watch_step(&app, &format!("halt_confirmed stopped_seq={}", seq));
                }
                Err(e) => {
                    steps.push("halt_failed_no_fresh_stopped".to_string());
                    emit_watch_step(&app, &format!("halt_failed: {}", e));
                    return Ok(build_result!(&request.mode, target_state_before, false, None, None,
                        Some(format!("Halt failed — {}", e)), steps));
                }
            }

            // Step: batch read (only because we have a confirmed fresh stopped)
            steps.push("batch_read_start".to_string());
            emit_watch_step(&app, "batch_read_start");
            let batch = batch_evaluate_expressions_inner(&request.expressions, timeout, &state, Some(&app));
            steps.push("batch_read_done".to_string());

            // Log per-expression results
            for r in &batch.results {
                emit_watch_step(&app, &format!(
                    "expr {} {}",
                    r.expression,
                    if r.success { format!("value={:?}", r.value) } else { format!("error={:?}", r.error) }
                ));
            }

            if batch.error_count > 0 {
                warning = Some(format!("{} of {} expressions failed; see per-variable errors.",
                    batch.error_count, batch.results.len()));
            }

            // Step: resume after read
            steps.push("resume_after_read_start".to_string());
            emit_watch_step(&app, "resume_after_read_start");
            match continue_target_inner(&app, &state, false) {
                Ok(()) => {
                    let seq = *state.target_running_seq.lock().unwrap_or_else(|e| e.into_inner());
                    steps.push("resume_after_read_confirmed".to_string());
                    emit_watch_step(&app, &format!("resume_confirmed running_seq={}", seq));
                    resumed = true;
                }
                Err(e) => {
                    steps.push("resume_after_read_failed".to_string());
                    emit_watch_step(&app, &format!("resume_failed: {}", e));
                    warning = Some(format!("Resume after read failed: {}", e));
                }
            }

            steps.push("poll_done".to_string());
            build_result!(&request.mode, target_state_before, resumed, Some(batch), warning, None, steps)
        }
        "halt_read_resume" => {
            if target_state_before == "running" {
                let _ = interrupt_target_inner(&app, &state, false);
                steps.push("interrupted".to_string());
            }
            steps.push("batch_read".to_string());
            let batch = batch_evaluate_expressions_inner(&request.expressions, timeout, &state, Some(&app));
            steps.push("batch_read_done".to_string());
            if target_state_before == "running" {
                let _ = continue_target_inner(&app, &state, false);
                resumed = true;
                steps.push("resumed".to_string());
            }
            steps.push("poll_done".to_string());
            build_result!(&request.mode, target_state_before, resumed, Some(batch), warning, None, steps)
        }
        "running_read" => {
            warning = Some("Running read is experimental and may not work with GDB expression evaluation.".to_string());
            steps.push("batch_read".to_string());
            let batch = batch_evaluate_expressions_inner(&request.expressions, timeout, &state, Some(&app));
            steps.push("poll_done".to_string());
            build_result!(&request.mode, target_state_before, false, Some(batch), warning, None, steps)
        }
        "openocd_memory_sample" => {
            // This mode should not be handled via watch_poll — it uses openocd_sample_memory directly.
            // Return an error directing the frontend to use the dedicated command.
            return Err("openocd_memory_sample mode should use openocd_sample_memory command directly".to_string());
        }
        _ => {
            return Err(format!("Unknown watch mode: {}", request.mode));
        }
    };

    Ok(result)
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
    let _lock = state.command_lock.lock().map_err(|e| e.to_string())?;
    let valid_addr = validate_address(&address)?;
    let expr = format!("*((unsigned int*){})", valid_addr);
    Ok(evaluate_expression_inner(&expr, 3000, &state, Some(&app), true))
}

// ── Demo 7: Watch Variables ─────────────────────────────────────────────────

#[derive(Clone, Serialize, Deserialize)]
struct WatchExpressionRequest {
    expressions: Vec<String>,
    timeout_ms: Option<u64>,
}

#[derive(Clone, Serialize)]
struct WatchExpressionResult {
    expression: String,
    success: bool,
    value: Option<String>,
    error: Option<String>,
    raw_response: String,
    timestamp_ms: u128,
}

#[derive(Clone, Serialize)]
struct BatchEvaluateResult {
    results: Vec<WatchExpressionResult>,
    success_count: usize,
    error_count: usize,
    elapsed_ms: u128,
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
fn flash_with_openocd(
    config: OpenOcdConfig,
    elf_path: String,
    app: AppHandle,
) -> Result<String, String> {
    let exe = resolve_openocd_exe(&config);
    let mut args = build_openocd_args(&config);

    // Add flash command
    args.push("-c".into());
    args.push(format!("program {} verify reset exit", elf_path.trim()));

    // Build full command string for logging
    let mut cmd_display = exe.clone();
    for arg in &args {
        cmd_display.push(' ');
        if arg.contains(' ') {
            cmd_display.push('"');
            cmd_display.push_str(arg);
            cmd_display.push('"');
        } else {
            cmd_display.push_str(arg);
        }
    }

    let _ = app.emit(
        "openocd-log",
        &OpenOcdLogEvent {
            stream: "octolink".to_string(),
            line: format!("[octolink -> flash] {}", cmd_display),
            timestamp_ms: timestamp_ms(),
        },
    );

    let output = Command::new(&exe)
        .args(&args)
        .output()
        .map_err(|e| format!("Failed to run openocd flash ({}): {}", exe, e))?;

    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    let combined = format!("{}{}", stdout, stderr);

    let _ = app.emit(
        "openocd-log",
        &OpenOcdLogEvent {
            stream: "flash".to_string(),
            line: combined.clone(),
            timestamp_ms: timestamp_ms(),
        },
    );

    if output.status.success() {
        Ok(format!("Flash succeeded.\n{}", combined))
    } else {
        Err(format!(
            "Flash failed (exit code: {:?}).\n{}",
            output.status.code(),
            combined
        ))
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

// ── Demo 7.9: OpenOCD Memory Sample Watch ───────────────────────────────────

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ResolvedWatchExpression {
    expression: String,
    address: u64,
    size: u32,
    value_type: String,
    address_raw: String,
    size_raw: String,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ResolveWatchRequest {
    expression: String,
    value_type: String,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpenOcdSampleRequest {
    watches: Vec<ResolvedWatchExpression>,
    run_before_halt_ms: Option<u64>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct OpenOcdSampleValue {
    expression: String,
    address: u64,
    size: u32,
    value_type: String,
    success: bool,
    value: Option<String>,
    raw_bytes_hex: Option<String>,
    raw_response: String,
    error: Option<String>,
    timestamp_ms: u128,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct OpenOcdSampleResult {
    success: bool,
    values: Vec<OpenOcdSampleValue>,
    warning: Option<String>,
    error: Option<String>,
    elapsed_ms: u128,
    steps: Vec<String>,
}

/// Parse an integer-like value from GDB output.
/// Handles: "0x24000000", "(uint32_t *) 0x24000000", "604000256", etc.
fn parse_gdb_integer_like_value(value: &str) -> Option<u64> {
    let trimmed = value.trim();
    // Try to find 0x... hex prefix
    if let Some(pos) = trimmed.find("0x") {
        let hex_part = &trimmed[pos + 2..];
        let hex_digits: String = hex_part.chars().take_while(|c| c.is_ascii_hexdigit()).collect();
        if !hex_digits.is_empty() {
            return u64::from_str_radix(&hex_digits, 16).ok();
        }
    }
    // Try to find 0X... hex prefix
    if let Some(pos) = trimmed.find("0X") {
        let hex_part = &trimmed[pos + 2..];
        let hex_digits: String = hex_part.chars().take_while(|c| c.is_ascii_hexdigit()).collect();
        if !hex_digits.is_empty() {
            return u64::from_str_radix(&hex_digits, 16).ok();
        }
    }
    // Try decimal digits
    let digits: String = trimmed.chars().take_while(|c| c.is_ascii_digit()).collect();
    if !digits.is_empty() {
        return digits.parse::<u64>().ok();
    }
    None
}

/// Read until we see an OpenOCD ">" prompt or short timeout.
/// Returns all lines read (excluding the prompt itself).
fn read_until_prompt(
    reader: &mut BufReader<&TcpStream>,
    per_read_timeout_ms: u64,
) -> String {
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

/// Send a single command to OpenOCD via telnet (port 4444) and return the response.
fn openocd_telnet_command(command: &str, timeout_ms: u64) -> Result<String, String> {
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

    // Read initial banner/prompt (best effort, short timeout)
    let _ = read_until_prompt(&mut reader, 200);

    // Send command
    let cmd_line = format!("{}\n", command);
    writer
        .write_all(cmd_line.as_bytes())
        .map_err(|e| format!("Failed to write command: {}", e))?;
    writer.flush().map_err(|e| format!("Failed to flush: {}", e))?;

    // Read response
    Ok(read_until_prompt(&mut reader, timeout_ms))
}

/// Send multiple commands over a SINGLE telnet connection to OpenOCD.
/// This avoids repeated connect/disconnect cycles that cause log spam and slowness.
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

    // Read initial banner/prompt (best effort, short timeout)
    let _ = read_until_prompt(&mut reader, 200);

    let mut all_response = String::new();
    let per_cmd_timeout = Duration::from_millis(200);

    for cmd in commands {
        let cmd_line = format!("{}\n", cmd);
        writer
            .write_all(cmd_line.as_bytes())
            .map_err(|e| format!("Failed to write '{}': {}", cmd, e))?;
        writer.flush().map_err(|e| format!("Failed to flush: {}", e))?;

        // Short sleep to let OpenOCD process
        std::thread::sleep(Duration::from_millis(50));

        // Read response for this command
        let resp = read_until_prompt(&mut reader, per_cmd_timeout.as_millis() as u64);
        if !resp.is_empty() {
            all_response.push_str(&resp);
        }
    }

    Ok(all_response)
}

#[tauri::command]
fn resolve_watch_expression(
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

    // Resolve address: (unsigned long)&<expr>
    let addr_expr = format!("(unsigned long)&{}", expr);
    let addr_result = evaluate_expression_inner(&addr_expr, 3000, &state, Some(&app), true);
    if !addr_result.success {
        return Err(format!(
            "Failed to resolve address for '{}': {}",
            expr,
            addr_result.error.unwrap_or_else(|| "Unknown error".to_string())
        ));
    }
    let address_raw = addr_result.value.unwrap_or_default();
    let address = parse_gdb_integer_like_value(&address_raw)
        .ok_or_else(|| format!("Could not parse address from GDB response: '{}'", address_raw))?;

    // Resolve size: sizeof(<expr>)
    let size_expr = format!("sizeof({})", expr);
    let size_result = evaluate_expression_inner(&size_expr, 3000, &state, Some(&app), true);
    if !size_result.success {
        return Err(format!(
            "Failed to resolve size for '{}': {}",
            expr,
            size_result.error.unwrap_or_else(|| "Unknown error".to_string())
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
fn openocd_sample_memory(
    request: OpenOcdSampleRequest,
    _app: AppHandle,
) -> Result<OpenOcdSampleResult, String> {
    let poll_start = timestamp_ms();
    let mut steps: Vec<String> = vec!["poll_start".to_string()];
    let warning: Option<String> = None;

    let run_delay = request.run_before_halt_ms.unwrap_or(100);

    // Step: let firmware run
    if run_delay > 0 {
        steps.push(format!("ran_for_{}ms", run_delay));
        std::thread::sleep(Duration::from_millis(run_delay));
    }

    // Build batch command list — single connection, all commands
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

    // Execute all commands over a single telnet connection
    let cmd_refs: Vec<&str> = commands.iter().map(|s| s.as_str()).collect();
    let raw = openocd_telnet_commands(&cmd_refs, 3000)?;

    steps.push("openocd_batch_telnet_done".to_string());

    // Parse each watch from the shared raw response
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

// ── Demo 9.0: GDB Display Poll (LinkScope-style) ───────────────────────────

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DisplayWatchConfigRequest {
    expressions: Vec<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DisplayWatchItem {
    index: u32,
    expression: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DisplayWatchConfigResult {
    success: bool,
    display_map: Vec<DisplayWatchItem>,
    raw_response: String,
    error: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DisplayPollRequest {
    timeout_ms: Option<u64>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DisplayPollValue {
    index: u32,
    expression: String,
    success: bool,
    value: Option<String>,
    raw_line: String,
    error: Option<String>,
    timestamp_ms: u128,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DisplayPollResult {
    success: bool,
    values: Vec<DisplayPollValue>,
    raw_response: String,
    elapsed_ms: u128,
    error: Option<String>,
}

/// Extract text content from GDB console stream lines (~"..." format).
fn extract_gdb_console_text(raw: &str) -> String {
    let mut result = String::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        // Match ~"..." pattern
        if trimmed.starts_with("~\"") {
            let inner = &trimmed[2..];
            // Find closing quote (unescaped)
            let mut chars = inner.chars().peekable();
            let mut text = String::new();
            while let Some(c) = chars.next() {
                match c {
                    '"' => break,
                    '\\' => {
                        if let Some(next) = chars.next() {
                            match next {
                                'n' => text.push('\n'),
                                't' => text.push('\t'),
                                '"' => text.push('"'),
                                '\\' => text.push('\\'),
                                _ => {
                                    text.push('\\');
                                    text.push(next);
                                }
                            }
                        }
                    }
                    _ => text.push(c),
                }
            }
            result.push_str(&text);
        }
    }
    result
}

/// Parse display output lines like "1: uwTick = 12345"
fn parse_display_line(line: &str) -> Option<(u32, String, String)> {
    let trimmed = line.trim();
    // Find index: at the start
    let colon_pos = trimmed.find(':')?;
    let index: u32 = trimmed[..colon_pos].trim().parse().ok()?;
    let rest = trimmed[colon_pos + 1..].trim();
    // Find = separator
    let eq_pos = rest.find('=')?;
    let expr_part = rest[..eq_pos].trim().to_string();
    let value_part = rest[eq_pos + 1..].trim().to_string();
    Some((index, expr_part, value_part))
}

#[tauri::command]
fn configure_gdb_display_watch(
    request: DisplayWatchConfigRequest,
    app: AppHandle,
    state: tauri::State<'_, GdbProcessState>,
) -> Result<DisplayWatchConfigResult, String> {
    let _lock = state.command_lock.lock().map_err(|e| e.to_string())?;

    // Check GDB running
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

    // Clear existing displays
    let clear_cmd = "-interpreter-exec console \"delete display\"";
    let (_, raw) = send_gdb_mi_command_wait(clear_cmd, 2000, &state, Some(&app), true)?;
    all_raw.push_str(&raw);
    all_raw.push('\n');

    // Add each expression
    for expr in &request.expressions {
        let escaped = escape_mi_string(expr);
        let cmd = format!("-interpreter-exec console \"display {}\"", escaped);
        let (_, raw) = send_gdb_mi_command_wait(&cmd, 2000, &state, Some(&app), true)?;
        all_raw.push_str(&raw);
        all_raw.push('\n');

        // Parse the display index from console output
        // Try to extract from ~"N: expr = value"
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
            // Fallback: use sequential index
            let idx = display_map.len() as u32 + 1;
            display_map.push(DisplayWatchItem {
                index: idx,
                expression: expr.clone(),
            });
        }
    }

    // Store the display map
    {
        let mut map = state
            .display_watch_map
            .lock()
            .map_err(|e| e.to_string())?;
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
fn poll_gdb_display(
    request: DisplayPollRequest,
    app: AppHandle,
    state: tauri::State<'_, GdbProcessState>,
) -> Result<DisplayPollResult, String> {
    let _lock = state.command_lock.lock().map_err(|e| e.to_string())?;

    // Check GDB running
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

    // Send "display" command to refresh all display items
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

    // For any display_map entries not found in output, mark as failed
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

// ── File I/O (minimal, for profile system) ──────────────────────────────────

#[tauri::command]
fn read_text_file(path: String) -> Result<String, String> {
    std::fs::read_to_string(&path).map_err(|e| format!("Failed to read {}: {}", path, e))
}

#[tauri::command]
fn write_text_file(path: String, contents: String) -> Result<(), String> {
    if let Some(parent) = std::path::Path::new(&path).parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("Failed to create directory: {}", e))?;
    }
    std::fs::write(&path, &contents).map_err(|e| format!("Failed to write {}: {}", path, e))
}

// ── ELF Symbol Browser ─────────────────────────────────────────────────────

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ListElfSymbolsRequest {
    #[serde(alias = "elf_path")]
    elf_path: String,
    #[serde(alias = "toolchain_bin_dir")]
    toolchain_bin_dir: Option<String>,
    #[serde(alias = "nm_path")]
    nm_path: Option<String>,
    #[serde(alias = "include_functions")]
    include_functions: Option<bool>,
    #[serde(alias = "max_symbols")]
    max_symbols: Option<usize>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ElfSymbol {
    name: String,
    address: String,
    size: Option<u64>,
    symbol_type: String,
    section_hint: String,
    is_function: bool,
    is_variable: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ListElfSymbolsResult {
    success: bool,
    symbols: Vec<ElfSymbol>,
    raw_count: usize,
    elapsed_ms: u128,
    command: String,
    error: Option<String>,
}

fn classify_nm_type(t: &str) -> (&'static str, bool, bool) {
    // Returns (section_hint, is_function, is_variable)
    match t {
        "B" | "b" | "S" | "s" => (".bss", false, true),
        "D" | "d" => (".data", false, true),
        "R" | "r" => (".rodata", false, true),
        "C" | "c" => (".common", false, true),
        "V" | "v" => (".bss", false, true),
        "T" | "t" => (".text", true, false),
        "W" | "w" => (".text", true, false),
        _ => ("unknown", false, false),
    }
}

#[tauri::command]
fn list_elf_symbols(request: ListElfSymbolsRequest) -> Result<ListElfSymbolsResult, String> {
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

    // Determine nm executable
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

    let args = vec!["--defined-only", "--print-size", "--numeric-sort", &elf_path];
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
            error: Some(format!("nm failed (exit {}): {}", output.status.code().unwrap_or(-1), stderr.trim())),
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
            (parts[0].to_string(), sz, parts[2].to_string(), parts[3..].join(" "))
        } else if parts.len() == 3 {
            (parts[0].to_string(), None, parts[1].to_string(), parts[2].to_string())
        } else {
            continue;
        };

        // Skip empty names
        if name.is_empty() {
            continue;
        }
        // Skip $ symbols
        if name.starts_with('$') {
            continue;
        }
        // Skip symbols with dots (compiler-generated)
        if name.contains('.') {
            continue;
        }

        let type_char = symbol_type.chars().next().unwrap_or('?');
        let (section_hint, is_function, is_variable) = classify_nm_type(&type_char.to_string());

        // Filter functions unless requested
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

fn resolve_nm_path(toolchain_bin_dir: Option<&str>) -> String {
    if let Some(dir) = toolchain_bin_dir {
        if !dir.trim().is_empty() {
            let nm_name = if cfg!(target_os = "windows") {
                "arm-none-eabi-nm.exe"
            } else {
                "arm-none-eabi-nm"
            };
            return std::path::Path::new(dir.trim())
                .join(nm_name)
                .to_string_lossy()
                .to_string();
        }
    }
    "arm-none-eabi-nm".to_string()
}

// ── GDB Type Query ─────────────────────────────────────────────────────────

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GdbQueryTypeRequest {
    expression: String,
    #[serde(alias = "include_ptype")]
    include_ptype: Option<bool>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct GdbTypeInfo {
    expression: String,
    success: bool,
    type_name: Option<String>,
    raw_whatis: String,
    raw_ptype: Option<String>,
    value_type_hint: Option<String>,
    drawable: bool,
    expandable: bool,
    error: Option<String>,
}

fn classify_gdb_type(type_name: &str) -> (Option<String>, bool, bool) {
    let t = type_name.trim();
    let lower = t.to_lowercase();

    // Remove const/volatile prefixes
    let clean = lower
        .replace("volatile ", "")
        .replace("const ", "")
        .replace("static ", "");

    // Float types
    if clean == "float" || clean == "volatile float" {
        return (Some("float".to_string()), true, false);
    }
    if clean == "double" {
        return (Some("float".to_string()), true, false);
    }

    // Integer types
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
    if clean == "int32_t" || clean == "int" || clean == "long" || clean == "signed int" || clean == "long int" {
        return (Some("i32".to_string()), true, false);
    }
    if clean == "uint32_t" || clean == "unsigned int" || clean == "unsigned long" || clean == "unsigned" || clean == "unsigned long int" {
        return (Some("u32".to_string()), true, false);
    }
    if clean == "int64_t" || clean == "long long" || clean == "signed long long" {
        return (Some("i32".to_string()), true, false); // fallback to i32
    }
    if clean == "uint64_t" || clean == "unsigned long long" {
        return (Some("u32".to_string()), true, false); // fallback to u32
    }
    if clean == "bool" || clean == "_Bool" {
        return (Some("u8".to_string()), true, false);
    }

    // Pointer types
    if t.ends_with('*') || t.ends_with(" *") {
        return (Some("u32".to_string()), true, false);
    }

    // Enum
    if lower.starts_with("enum ") {
        return (Some("i32".to_string()), true, false);
    }

    // Struct/union/class
    if lower.starts_with("struct ") || lower.starts_with("union ") || lower.starts_with("class ") {
        return (None, false, true);
    }

    // Array types
    if t.contains('[') {
        return (None, false, true);
    }

    // Function types
    if t.contains('(') {
        return (None, false, false);
    }

    // Default
    (None, true, false)
}

fn parse_gdb_type_from_console(raw: &str) -> Option<String> {
    // Look for "type = ..." pattern in MI console output
    // MI output looks like: ~"type = float\n"
    for line in raw.lines() {
        let line = line.trim();
        // Strip MI prefix ~"
        let content = if line.starts_with("~\"") {
            &line[2..]
        } else {
            line
        };
        // Strip trailing \n" and quotes
        let content = content.trim_end_matches("\\n\"").trim_end_matches('"').trim();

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
fn gdb_query_type(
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

    // whatis
    let escaped = escape_mi_string(&format!("whatis {}", expr));
    let cmd_body = format!("-interpreter-exec console \"{}\"", escaped);
    let whatis_result = send_gdb_mi_command_wait(&cmd_body, 2000, &state, Some(&app), false);

    let (raw_whatis, type_name, success, error) = match whatis_result {
        Ok((_token, raw)) => {
            let tn = parse_gdb_type_from_console(&raw);
            if tn.is_some() {
                (raw, tn, true, None)
            } else if raw.contains("^error") {
                let msg = extract_mi_string_field(&raw, "msg").unwrap_or_else(|| "whatis failed".to_string());
                (raw, None, false, Some(msg))
            } else {
                // Try to parse anyway
                let tn = parse_gdb_type_from_console(&raw);
                let has_type = tn.is_some();
                let err = if has_type { None } else { Some("Could not parse type from output".to_string()) };
                (raw, tn, has_type, err)
            }
        }
        Err(e) => (String::new(), None, false, Some(e)),
    };

    // ptype if requested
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

// ── GDB List Global Variables ──────────────────────────────────────────────

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GdbListVariablesRequest {
    include_static: Option<bool>,
    include_functions: Option<bool>,
    filter: Option<String>,
    #[serde(alias = "max_variables")]
    max_variables: Option<usize>,
    #[serde(alias = "include_system_files")]
    include_system_files: Option<bool>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct GdbVariableSymbol {
    name: String,
    source_file: String,
    source_path: Option<String>,
    declaration: String,
    type_text: Option<String>,
    expression: String,
    is_static: bool,
    is_function: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct GdbListVariablesResult {
    success: bool,
    variables: Vec<GdbVariableSymbol>,
    source_files: Vec<String>,
    raw_response: String,
    elapsed_ms: u128,
    error: Option<String>,
    diagnostics: Option<OfflineGdbDiagnostics>,
}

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
                Some(other) => { out.push('\\'); out.push(other); }
                None => out.push('\\'),
            }
        } else {
            out.push(c);
        }
    }
    out
}

fn decode_gdb_console_text(raw: &str) -> String {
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
            // Don't force a newline — only use what the payload contains.
            // This preserves "File " + "path:\n" as a single "File path:\n".
            continue;
        }
        // Skip non-console MI lines (^done, ^error, (gdb), etc.)
        // They don't contain variable info.
    }
    out
}

fn basename_path(path: &str) -> String {
    path.replace('\\', "/")
        .split('/')
        .filter(|s| !s.is_empty())
        .last()
        .unwrap_or(path)
        .to_string()
}

fn is_c_keyword(s: &str) -> bool {
    matches!(
        s,
        "auto" | "break" | "case" | "char" | "const" | "continue" | "default"
            | "do" | "double" | "else" | "enum" | "extern" | "float" | "for"
            | "goto" | "if" | "int" | "long" | "register" | "return" | "short"
            | "signed" | "sizeof" | "static" | "struct" | "switch" | "typedef"
            | "union" | "unsigned" | "void" | "volatile" | "while" | "_Bool"
            | "_Complex" | "_Imaginary" | "inline" | "restrict"
    )
}

fn extract_last_identifier(decl: &str) -> String {
    // Remove trailing semicolons, braces, and initialization
    let s = decl.trim().trim_end_matches(';').trim();
    // Remove leading } for nested struct closing lines like "} nested;" or "} nested[2];"
    let s = if s.starts_with('}') {
        s[1..].trim()
    } else {
        s
    };
    // Remove = ... initialization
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
    // Take last whitespace-separated token
    let parts: Vec<&str> = s.split_whitespace().collect();
    if let Some(last) = parts.last() {
        // Handle pointers like *ptr
        let name = last.trim_start_matches('*').trim_start_matches('&');
        // Remove array suffix
        let name = name.split('[').next().unwrap_or(name).trim();
        // Validate: must be a valid C identifier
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

fn is_system_source_path(path: &str) -> bool {
    let p = path.replace('\\', "/").to_lowercase();
    p.contains("gnu-tools")
        || p.contains("newlib")
        || p.contains("arm-none-eabi")
        || p.contains("/libc/")
        || p.contains("\\libc\\")
        || p.contains("/gcc/")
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
    // Paths that look like system/library paths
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
    // Must contain a C type keyword to be a variable declaration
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
    // Must have at least 2 tokens (type + name)
    s.split_whitespace().count() >= 2
}

#[tauri::command]
fn gdb_list_global_variables(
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

        // Handle pending "File" prefix from split GDB output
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

        // Check for complete file header: "File path:"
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

        // Handle bare "File" (split header — next line should be the path)
        if subline == "File" {
            pending_file_prefix = true;
            continue;
        }

        // Skip junk lines
        if should_skip_info_variables_line(subline) {
            continue;
        }

        // Skip system library variables unless requested
        if current_is_system && !include_system_files {
            continue;
        }

        // Try to parse as variable declaration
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
        let source_file = current_source_basename.clone()
            .unwrap_or_else(|| basename_path(&source_path));

        variables.push(GdbVariableSymbol {
            name: name.clone(),
            source_file,
            source_path: if source_path.is_empty() { None } else { Some(source_path) },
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

// ── GDB Expand Expression ──────────────────────────────────────────────────

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GdbExpandExpressionRequest {
    expression: String,
    #[serde(alias = "max_array_items")]
    max_array_items: Option<usize>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct GdbExpressionChild {
    name: String,
    expression: String,
    type_name: Option<String>,
    value_type_hint: Option<String>,
    drawable: bool,
    expandable: bool,
    child_kind: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct GdbExpandExpressionResult {
    success: bool,
    expression: String,
    type_name: Option<String>,
    children: Vec<GdbExpressionChild>,
    raw_ptype: String,
    error: Option<String>,
}

fn has_top_level_braces(text: &str) -> bool {
    // Check if the type definition has struct/union/class braces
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
    // Also check for bare braces (anonymous struct)
    if text.contains('{') && text.contains('}') {
        // Make sure it's not just an array with braces
        let first_brace = text.find('{').unwrap_or(0);
        let before = &text[..first_brace].to_lowercase();
        if !before.ends_with('[') {
            return true;
        }
    }
    false
}

fn parse_struct_children(ptype_text: &str, parent_expr: &str) -> Vec<GdbExpressionChild> {
    let mut children = Vec::new();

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

        let child_expr = format!("{}.{}", parent_expr, field_name);

        // Determine expandability: arrays and structs are expandable
        let lower = line.to_lowercase();
        let is_array_field = line.contains('[');
        let is_struct_field = lower.starts_with("struct ") || lower.starts_with("union ") || lower.starts_with("class ") || line.starts_with('}');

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

fn parse_array_children(parent_expr: &str, len: usize, max_array: usize) -> Vec<GdbExpressionChild> {
    let mut children = Vec::new();
    let count = len.min(max_array);
    for i in 0..count {
        children.push(GdbExpressionChild {
            name: format!("[{}]", i),
            expression: format!("{}[{}]", parent_expr, i),
            type_name: None,
            value_type_hint: None,
            drawable: true,
            expandable: false,
            child_kind: "array_item".to_string(),
        });
    }
    children
}

fn parse_top_level_array_type(ptype_text: &str) -> Option<usize> {
    // Match patterns like "type = float [3]" or "type = int [10]"
    // Must be on the type = line, not inside braces
    for line in ptype_text.lines() {
        let line = line.trim();
        if !line.starts_with("type ") {
            continue;
        }
        // Find the last [N] on this line
        if let Some(bracket_start) = line.rfind('[') {
            let after = &line[bracket_start + 1..];
            if let Some(bracket_end) = after.find(']') {
                let size_str = after[..bracket_end].trim();
                if let Ok(size) = size_str.parse::<usize>() {
                    if size > 0 {
                        return Some(size);
                    }
                }
            }
        }
    }
    None
}

fn parse_ptype_children(raw_ptype: &str, parent_expr: &str, max_array: usize) -> Vec<GdbExpressionChild> {
    let ptype_text = decode_gdb_console_text(raw_ptype);
    parse_ptype_children_from_text(&ptype_text, parent_expr, max_array)
}

fn parse_ptype_children_from_text(ptype_text: &str, parent_expr: &str, max_array: usize) -> Vec<GdbExpressionChild> {
    let text = ptype_text.trim();
    if text.is_empty() {
        return vec![];
    }
    if has_top_level_braces(text) {
        return parse_struct_children(text, parent_expr);
    }
    if let Some(len) = parse_top_level_array_type(text) {
        return parse_array_children(parent_expr, len, max_array);
    }
    vec![]
}

#[tauri::command]
fn gdb_expand_expression(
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

    // First get the type name via whatis
    let escaped_whatis = escape_mi_string(&format!("whatis {}", expr));
    let cmd_whatis = format!("-interpreter-exec console \"{}\"", escaped_whatis);
    let type_name = match send_gdb_mi_command_wait(&cmd_whatis, 2000, &state, Some(&app), false) {
        Ok((_token, raw)) => parse_gdb_type_from_console(&raw),
        Err(_) => None,
    };

    // Then get ptype for expansion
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

    let children = parse_ptype_children(&raw_ptype, expr, max_array);

    Ok(GdbExpandExpressionResult {
        success: true,
        expression: expr.to_string(),
        type_name,
        children,
        raw_ptype,
        error: None,
    })
}

// ── File Fingerprint ──────────────────────────────────────────────────────

#[derive(Serialize)]
struct FileFingerprint {
    size: u64,
    modified_ms: u128,
}

#[tauri::command]
fn get_file_fingerprint(path: String) -> Result<FileFingerprint, String> {
    let meta = std::fs::metadata(&path).map_err(|e| format!("Cannot read file: {}", e))?;
    let modified = meta.modified().map_err(|e| format!("Cannot read mtime: {}", e))?;
    let ms = modified.duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis();
    Ok(FileFingerprint { size: meta.len(), modified_ms: ms })
}

// ── Batch Offline GDB (replaces broken persistent state) ──────────────────

struct OfflineGdbBatchOutput {
    stdout: String,
    stderr: String,
    combined: String,
    exit_code: Option<i32>,
    timed_out: bool,
    command_display: String,
}

fn head_str(s: &str, max_chars: usize) -> String { s.chars().take(max_chars).collect() }

fn run_offline_gdb_batch(gdb_exe: &str, elf_path: &str, gdb_commands: &[&str], timeout_secs: u64) -> Result<String, String> { run_offline_gdb_batch_out(gdb_exe, elf_path, gdb_commands, timeout_secs).map(|o| o.combined) }

fn run_offline_gdb_batch_out(gdb_exe: &str, elf_path: &str, gdb_commands: &[&str], timeout_secs: u64) -> Result<OfflineGdbBatchOutput, String> {
    if elf_path.is_empty() { return Err("ELF path is empty".into()); }
    if !std::path::Path::new(elf_path).exists() { return Err(format!("ELF not found: {}", elf_path)); }
    let command_display = format!("{} -q -nx --batch {} {}", gdb_exe, elf_path, gdb_commands.iter().map(|c| format!("-ex \"{}\"", c)).collect::<Vec<_>>().join(" "));

    let mut cmd = Command::new(gdb_exe);
    cmd.arg("-q").arg("-nx").arg("--batch").arg(elf_path);
    for ex in gdb_commands { cmd.arg("-ex").arg(ex); }
    cmd.stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped());

    let mut child = cmd.spawn().map_err(|e| format!("Failed to start {}: {}", gdb_exe, e))?;
    let start = Instant::now();
    let timeout = std::time::Duration::from_secs(timeout_secs);
    let mut timed_out = false;

    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let output = child.wait_with_output().map_err(|e| format!("wait: {}", e))?;
                let stdout = String::from_utf8_lossy(&output.stdout).to_string();
                let stderr = String::from_utf8_lossy(&output.stderr).to_string();
                let combined = format!("{}\n{}", stdout, stderr).trim().to_string();
                return Ok(OfflineGdbBatchOutput { stdout, stderr, combined, exit_code: status.code(), timed_out, command_display });
            }
            Ok(None) => {
                if start.elapsed() > timeout {
                    let _ = child.kill();
                    let _ = timed_out; // suppress unused warning
                    timed_out = true;
                    // Wait for kill to finalize
                    let _ = child.wait();
                    return Err(format!("Offline GDB timed out after {}s", timeout_secs));
                }
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
            Err(e) => { let _ = child.kill(); return Err(format!("GDB wait error: {}", e)); }
        }
    }
}

fn decode_gdb_text_auto(raw: &str) -> String {
    let mi = decode_gdb_console_text(raw);
    if !mi.trim().is_empty() { return mi; }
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
        if subline.is_empty() { continue; }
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
        if subline == "File" { pending_file_prefix = true; continue; }
        if should_skip_info_variables_line(subline) { continue; }
        let decl = if let Some(colon_pos) = subline.find(':') {
            let prefix = subline[..colon_pos].trim();
            if prefix.chars().all(|c| c.is_ascii_digit()) { subline[colon_pos + 1..].trim() } else { subline }
        } else { subline };
        let decl = decl.trim();
        if decl.is_empty() || !looks_like_variable_declaration(decl) { continue; }
        if is_function_declaration(decl) { continue; }
        let name = extract_last_identifier(decl);
        if name.is_empty() || name.starts_with('$') || name.starts_with('.') { continue; }
        variables.push(GdbVariableSymbol {
            name: name.clone(),
            source_file: current_source_basename.clone().unwrap_or_else(|| "unknown".to_string()),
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

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OfflineListRequest { elf_path: String, gdb_path: Option<String> }

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct OfflineGdbDiagnostics {
    command_display: String,
    gdb_path: String,
    elf_path: String,
    exit_code: Option<i32>,
    timed_out: bool,
    stdout_head: String,
    stderr_head: String,
    stdout_len: usize,
    stderr_len: usize,
}

#[tauri::command]
fn offline_gdb_list_variables(req: OfflineListRequest) -> Result<GdbListVariablesResult, String> {
    let gdb_exe = req.gdb_path.as_deref().unwrap_or("arm-none-eabi-gdb").to_string();
    let start = std::time::Instant::now();
    let out = run_offline_gdb_batch_out(&gdb_exe, &req.elf_path, &["set pagination off", "set print elements 0", "info variables"], 25)?;
    let raw = out.combined.clone();
    let (variables, source_files) = parse_batch_info_variables(&raw);
    let has_vars = !variables.is_empty();
    let diag = OfflineGdbDiagnostics {
        command_display: out.command_display, gdb_path: gdb_exe, elf_path: req.elf_path.clone(),
        exit_code: out.exit_code, timed_out: out.timed_out,
        stdout_head: head_str(&out.stdout, 2000), stderr_head: head_str(&out.stderr, 2000),
        stdout_len: out.stdout.len(), stderr_len: out.stderr.len(),
    };
    Ok(GdbListVariablesResult {
        success: has_vars, variables, source_files,
        raw_response: raw, elapsed_ms: start.elapsed().as_millis(),
        error: if has_vars { None } else { Some("Offline GDB produced no variables".into()) },
        diagnostics: Some(diag),
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OfflineQueryRequest { elf_path: String, gdb_path: Option<String>, expression: String }

#[tauri::command]
fn offline_gdb_query_type(req: OfflineQueryRequest) -> Result<GdbTypeInfo, String> {
    let gdb_exe = req.gdb_path.as_deref().unwrap_or("arm-none-eabi-gdb");
    let cmd = format!("whatis {}", req.expression);
    let raw = run_offline_gdb_batch(gdb_exe, &req.elf_path, &["set pagination off", &cmd], 15)?;
    let decoded = decode_gdb_console_text(&raw);
    let cleaned = decoded.trim().to_string();
    let type_name = parse_gdb_type_from_console(&raw);
    let (value_type_hint, drawable, expandable) = if let Some(ref tn) = type_name { classify_gdb_type(tn) } else { (None, false, false) };
    Ok(GdbTypeInfo {
        expression: req.expression.clone(), success: true, type_name, raw_whatis: cleaned, raw_ptype: None,
        value_type_hint, drawable, expandable, error: None,
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OfflineExpandRequest { elf_path: String, gdb_path: Option<String>, expression: String, max_array_items: Option<usize> }

#[tauri::command]
fn offline_gdb_expand_expression(req: OfflineExpandRequest) -> Result<GdbExpandExpressionResult, String> {
    let gdb_exe = req.gdb_path.as_deref().unwrap_or("arm-none-eabi-gdb");
    let cmd = format!("ptype {}", req.expression);
    let raw_ptype = run_offline_gdb_batch(gdb_exe, &req.elf_path, &["set pagination off", &cmd], 15)?;
    let decoded = decode_gdb_console_text(&raw_ptype);
    let cleaned = if decoded.trim().is_empty() {
        raw_ptype.clone()
    } else {
        decoded.trim().to_string()
    };
    let type_name = parse_gdb_type_from_console(&raw_ptype);
    let children = parse_ptype_children_from_text(&cleaned, &req.expression, req.max_array_items.unwrap_or(16));
    Ok(GdbExpandExpressionResult {
        success: true, expression: req.expression.clone(), type_name, children, raw_ptype: cleaned, error: None,
    })
}

// ── NM Fallback ─────────────────────────────────────────────────────────

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OfflineNmListRequest { elf_path: String, nm_path: Option<String>, gdb_path: Option<String> }

fn resolve_nm_exe_path(nm_path: Option<&str>, gdb_path: Option<&str>) -> String {
    if let Some(p) = nm_path { if !p.trim().is_empty() { return p.trim().to_string(); } }
    if let Some(gdb) = gdb_path {
        let path = std::path::Path::new(gdb);
        if let Some(parent) = path.parent() {
            let nm_name = if cfg!(windows) { "arm-none-eabi-nm.exe" } else { "arm-none-eabi-nm" };
            return parent.join(nm_name).to_string_lossy().to_string();
        }
    }
    "arm-none-eabi-nm".to_string()
}

#[tauri::command]
fn offline_nm_list_variables(req: OfflineNmListRequest) -> Result<GdbListVariablesResult, String> {
    let nm_exe = resolve_nm_exe_path(req.nm_path.as_deref(), req.gdb_path.as_deref());
    let start = std::time::Instant::now();
    if req.elf_path.is_empty() { return Err("ELF path is empty".into()); }
    if !std::path::Path::new(&req.elf_path).exists() { return Err(format!("ELF not found: {}", req.elf_path)); }
    let mut cmd = Command::new(&nm_exe);
    cmd.arg("-S").arg("--defined-only").arg("--demangle").arg(&req.elf_path);
    cmd.stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| format!("Failed to start nm: {}", e))?;
    let timeout = std::time::Duration::from_secs(15);
    let beg = Instant::now();
    let mut timed_out = false;
    let (stdout, stderr, exit_code) = loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let output = child.wait_with_output().map_err(|e| format!("wait: {}", e))?;
                break (String::from_utf8_lossy(&output.stdout).to_string(), String::from_utf8_lossy(&output.stderr).to_string(), status.code());
            }
            Ok(None) => { if beg.elapsed() > timeout { let _ = child.kill(); timed_out = true; let _ = child.wait(); break (String::new(), "nm timed out".into(), None); } std::thread::sleep(std::time::Duration::from_millis(50)); }
            Err(e) => { let _ = child.kill(); return Err(format!("nm error: {}", e)); }
        }
    };
    let combined = format!("{}\n{}", stdout, stderr);
    let mut variables = Vec::new();
    let _timed_out = timed_out; // suppress unused warning
    for line in stdout.lines() {
        let line = line.trim();
        if line.is_empty() { continue; }
        let parts: Vec<&str> = line.splitn(4, ' ').collect();
        if parts.len() < 2 { continue; }
        // nm -S output: "addr size type name" (4 fields) or "addr type name" (3 fields)
        let (_addr, sym_type, name) = if parts.len() >= 4 && parts[2].len() == 1 && parts[2].chars().next().map(|c| c.is_ascii_alphabetic()).unwrap_or(false) {
            (parts[0], parts[2], parts[3])
        } else if parts.len() >= 3 {
            (parts[0], parts[1], parts[2])
        } else {
            (parts[0], "", parts[1])
        };
        let name = name.trim();
        if name.is_empty() || name.starts_with("__") || name.starts_with("_e") || name.starts_with("_s") { continue; }
        let s_type = sym_type.trim().to_uppercase();
        let is_var = matches!(s_type.as_str(), "B"|"b"|"D"|"d"|"R"|"r"|"S"|"s"|"C"|"c");
        if !is_var { continue; }
        variables.push(GdbVariableSymbol {
            name: name.to_string(), source_file: "nm".into(), source_path: None,
            declaration: format!("{} {}", sym_type, name), type_text: None, expression: name.to_string(),
            is_static: sym_type.chars().next().map(|c| c.is_lowercase()).unwrap_or(false), is_function: false,
        });
    }
    let has_vars = !variables.is_empty();
    let diag = OfflineGdbDiagnostics {
        command_display: format!("{} -S --defined-only --demangle {}", nm_exe, req.elf_path),
        gdb_path: nm_exe, elf_path: req.elf_path.clone(),
        exit_code, timed_out,
        stdout_head: head_str(&stdout, 2000), stderr_head: head_str(&stderr, 2000),
        stdout_len: stdout.len(), stderr_len: stderr.len(),
    };
    Ok(GdbListVariablesResult {
        success: has_vars, variables, source_files: vec!["nm".into()],
        raw_response: combined, elapsed_ms: start.elapsed().as_millis(),
        error: if has_vars { None } else { Some("nm found no variables".into()) },
        diagnostics: Some(diag),
    })
}

// ── Offline Symbol Indexer (deprecated, kept for compat) ─────────────────

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct OfflineSymbolIndexerStatus {
    running: bool,
    ready: bool,
    elf_path: Option<String>,
    source_count: usize,
    variable_count: usize,
    last_error: Option<String>,
    message: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StartOfflineSymbolIndexerRequest {
    elf_path: String,
    gdb_path: Option<String>,
}

struct OfflineSymbolIndexerState {
    child: Mutex<Option<Child>>,
    stdin: Mutex<Option<ChildStdin>>,
    elf_path: Mutex<Option<String>>,
    status: Mutex<OfflineSymbolIndexerStatus>,
    pending: Mutex<HashMap<u64, String>>,
    next_token: Mutex<u64>,
    command_lock: Mutex<()>,
    source_count: Mutex<usize>,
    variable_count: Mutex<usize>,
}

fn send_offline_mi_command(
    cmd: &str,
    timeout_ms: u64,
    state: &OfflineSymbolIndexerState,
) -> Result<(u64, String), String> {
    let _lock = state.command_lock.lock().map_err(|e| e.to_string())?;
    let mut si = state.stdin.lock().map_err(|e| e.to_string())?;
    let si_ref = si.as_mut().ok_or("Offline GDB stdin not available")?;

    let token = {
        let mut tk = state.next_token.lock().map_err(|e| e.to_string())?;
        let t = *tk;
        *tk = t + 1;
        t
    };

    let full_cmd = format!("{}{}\n", token, cmd);
    si_ref.write_all(full_cmd.as_bytes()).map_err(|e| format!("Write error: {}", e))?;
    si_ref.flush().map_err(|e| format!("Flush error: {}", e))?;

    let mut pending = state.pending.lock().map_err(|e| e.to_string())?;
    let start = std::time::Instant::now();
    let deadline = start + std::time::Duration::from_millis(timeout_ms);

    loop {
        if std::time::Instant::now() > deadline {
            pending.remove(&token);
            return Err(format!("Offline GDB timeout after {}ms", timeout_ms));
        }
        if let Some(result) = pending.remove(&token) {
            return Ok((token, result));
        }
        drop(pending);
        std::thread::sleep(std::time::Duration::from_millis(10));
        pending = state.pending.lock().map_err(|e| e.to_string())?;
    }
}

fn start_offline_gdb_reader(_app: AppHandle, state: Arc<OfflineSymbolIndexerState>) {
    std::thread::spawn(move || {
        let child_guard = state.child.lock();
        if let Ok(mut guard) = child_guard {
            if let Some(ref mut child) = *guard {
                let stdout = match child.stdout.take() {
                    Some(s) => s,
                    None => return,
                };
                drop(guard);
                let reader = BufReader::new(stdout);
                let mut buf = String::new();
                // Accumulate lines until we see a token-prefixed result
                for line_result in reader.lines() {
                    let line = match line_result {
                        Ok(l) => l,
                        Err(_) => break,
                    };
                    // Check if this line starts with a token we're tracking
                    if let Some((token, _rc, _)) = parse_token_result(&line) {
                        let mut pending = match state.pending.lock() {
                            Ok(p) => p,
                            Err(_) => break,
                        };
                        // Accumulate the full multi-line response
                        let full = if buf.is_empty() {
                            line.clone()
                        } else {
                            let combined = format!("{}\n{}", buf, line);
                            buf.clear();
                            combined
                        };
                        pending.insert(token, full);
                    } else if line.starts_with('~') || line.starts_with('@') || line.starts_with('&') {
                        // Console/stream output — accumulate
                        if !buf.is_empty() {
                            buf.push('\n');
                        }
                        buf.push_str(&line);
                    } else if line == "(gdb)" {
                        // prompt — ignore
                    }
                }
            }
        }
    });
}

#[tauri::command]
fn start_offline_symbol_indexer(
    request: StartOfflineSymbolIndexerRequest,
    app: AppHandle,
    state: tauri::State<'_, OfflineSymbolIndexerState>,
) -> Result<OfflineSymbolIndexerStatus, String> {
    let mut guard = state.child.lock().map_err(|e| e.to_string())?;
    if guard.is_some() {
        return Err("Offline symbol indexer is already running".to_string());
    }

    let gdb_exe = request.gdb_path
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
            running: false, ready: false, elf_path: None, source_count: 0, variable_count: 0, last_error: None, message: String::new(),
        }),
        pending: Mutex::new(HashMap::new()),
        next_token: Mutex::new(1),
        command_lock: Mutex::new(()),
        source_count: Mutex::new(0),
        variable_count: Mutex::new(0),
    });
    // Transfer state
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

#[tauri::command]
fn stop_offline_symbol_indexer(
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

#[tauri::command]
fn get_offline_symbol_status(
    state: tauri::State<'_, OfflineSymbolIndexerState>,
) -> OfflineSymbolIndexerStatus {
    state.status.lock().map(|s| s.clone()).unwrap_or(OfflineSymbolIndexerStatus {
        running: false, ready: false, elf_path: None, source_count: 0, variable_count: 0, last_error: None, message: "Unknown".to_string(),
    })
}

#[tauri::command]
fn offline_list_global_variables(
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
                success: false, variables: vec![], source_files: vec![],
                raw_response: String::new(), elapsed_ms: start.elapsed().as_millis(), error: Some(e),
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
        if subline.is_empty() { continue; }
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
                        if let Some(ref base) = current_source_basename { source_files_set.insert(base.clone()); }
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
                if let Some(ref base) = current_source_basename { source_files_set.insert(base.clone()); }
            }
            continue;
        }
        if subline == "File" { pending_file_prefix = true; continue; }
        if should_skip_info_variables_line(subline) { continue; }
        if current_is_system && !include_system_files { continue; }
        let decl = if let Some(colon_pos) = subline.find(':') {
            let prefix = subline[..colon_pos].trim();
            if prefix.chars().all(|c| c.is_ascii_digit()) { subline[colon_pos + 1..].trim() } else { subline }
        } else { subline };
        let decl = decl.trim();
        if decl.is_empty() || !looks_like_variable_declaration(decl) { continue; }
        let is_func = is_function_declaration(decl);
        if is_func && !include_functions { continue; }
        let name = extract_last_identifier(decl);
        if name.is_empty() || name.starts_with('$') || name.starts_with('.') { continue; }
        let expr = if is_func { name.clone() } else { name.clone() };
        variables.push(GdbVariableSymbol {
            name, source_file: current_source_basename.clone().unwrap_or_else(|| "unknown".to_string()),
            source_path: current_source_path.clone(),
            declaration: decl.to_string(), type_text: None, expression: expr,
            is_static: decl.contains("static"), is_function: is_func,
        });
    }

    let source_files: Vec<String> = source_files_set.into_iter().collect();
    Ok(GdbListVariablesResult {
        success: true, variables, source_files,
        raw_response, elapsed_ms: start.elapsed().as_millis(), error: None,
        diagnostics: None,
    })
}

#[tauri::command]
fn offline_query_type(
    request: GdbQueryTypeRequest,
    _app: AppHandle,
    state: tauri::State<'_, OfflineSymbolIndexerState>,
) -> Result<GdbTypeInfo, String> {
    let ready = state.status.lock().map_err(|e| e.to_string())?.ready;
    if !ready { return Err("Offline symbol indexer is not running".to_string()); }
    let escaped = escape_mi_string(&format!("whatis {}", request.expression));
    let cmd = format!("-interpreter-exec console \"{}\"", escaped);
    let result = send_offline_mi_command(&cmd, 4000, &state);
    let (raw_whatis, type_name, success, error) = match result {
        Ok((_token, raw)) => {
            let tn = parse_gdb_type_from_console(&raw);
            if tn.is_some() { (raw, tn, true, None) }
            else if raw.contains("^error") {
                let msg = extract_mi_string_field(&raw, "msg").unwrap_or_else(|| "whatis failed".to_string());
                (raw, None, false, Some(msg))
            } else {
                let tn2 = parse_gdb_type_from_console(&raw);
                let has_type = tn2.is_some();
                let err = if has_type { None } else { Some("Could not parse type from output".to_string()) };
                (raw, tn2, has_type, err)
            }
        }
        Err(e) => (String::new(), None, false, Some(e)),
    };
    let (value_type_hint, drawable, expandable) = if let Some(ref tn) = type_name {
        classify_gdb_type(tn)
    } else { (None, false, false) };
    Ok(GdbTypeInfo {
        expression: request.expression.clone(), success, type_name, raw_whatis, raw_ptype: None,
        value_type_hint, drawable, expandable, error,
    })
}

#[tauri::command]
fn offline_expand_expression(
    request: GdbExpandExpressionRequest,
    _app: AppHandle,
    state: tauri::State<'_, OfflineSymbolIndexerState>,
) -> Result<GdbExpandExpressionResult, String> {
    let ready = state.status.lock().map_err(|e| e.to_string())?.ready;
    if !ready { return Err("Offline symbol indexer is not running".to_string()); }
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
        Err(e) => return Ok(GdbExpandExpressionResult {
            success: false, expression: expr.to_string(), type_name: None,
            children: vec![], raw_ptype: String::new(), error: Some(format!("ptype failed: {}", e)),
        }),
    };
    let children = parse_ptype_children(&raw_ptype, expr, request.max_array_items.unwrap_or(16));
    Ok(GdbExpandExpressionResult {
        success: true, expression: expr.to_string(), type_name, children, raw_ptype, error: None,
    })
}

// ── Serial Port Management ─────────────────────────────────────────────────

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SerialPortInfoDto {
    port_name: String,
    port_type: String,
    manufacturer: Option<String>,
    product: Option<String>,
    serial_number: Option<String>,
    vid: Option<u16>,
    pid: Option<u16>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SerialOpenRequest {
    port_name: String,
    baud_rate: u32,
    data_bits: Option<u8>,
    stop_bits: Option<u8>,
    parity: Option<String>,
    flow_control: Option<String>,
    timeout_ms: Option<u64>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SerialWriteRequest {
    data: Vec<u8>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SerialStatus {
    open: bool,
    port_name: Option<String>,
    baud_rate: Option<u32>,
    rx_bytes: u64,
    tx_bytes: u64,
    last_error: Option<String>,
    message: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SerialRxEvent {
    port_name: String,
    bytes: Vec<u8>,
    text_lossy: String,
    timestamp_ms: u128,
}

struct SerialPortState {
    writer: Mutex<Option<Box<dyn serialport::SerialPort>>>,
    running: Arc<AtomicBool>,
    port_name: Mutex<Option<String>>,
    baud_rate: Mutex<Option<u32>>,
    rx_bytes: Arc<Mutex<u64>>,
    tx_bytes: Arc<Mutex<u64>>,
    last_error: Arc<Mutex<Option<String>>>,
}

fn map_data_bits(bits: u8) -> serialport::DataBits {
    match bits {
        5 => serialport::DataBits::Five,
        6 => serialport::DataBits::Six,
        7 => serialport::DataBits::Seven,
        _ => serialport::DataBits::Eight,
    }
}

fn map_stop_bits(bits: u8) -> serialport::StopBits {
    match bits {
        2 => serialport::StopBits::Two,
        _ => serialport::StopBits::One,
    }
}

fn map_parity(p: &str) -> serialport::Parity {
    match p.to_lowercase().as_str() {
        "even" => serialport::Parity::Even,
        "odd" => serialport::Parity::Odd,
        _ => serialport::Parity::None,
    }
}

fn map_flow_control(fc: &str) -> serialport::FlowControl {
    match fc.to_lowercase().as_str() {
        "software" => serialport::FlowControl::Software,
        "hardware" => serialport::FlowControl::Hardware,
        _ => serialport::FlowControl::None,
    }
}

fn make_serial_status(state: &SerialPortState) -> SerialStatus {
    let port_name = state.port_name.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let baud_rate = *state.baud_rate.lock().unwrap_or_else(|e| e.into_inner());
    let rx_bytes = *state.rx_bytes.lock().unwrap_or_else(|e| e.into_inner());
    let tx_bytes = *state.tx_bytes.lock().unwrap_or_else(|e| e.into_inner());
    let last_error = state.last_error.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let running = state.running.load(Ordering::SeqCst);
    let message = if running {
        format!("Serial port {} open at {} baud", port_name.as_deref().unwrap_or("?"), baud_rate.unwrap_or(0))
    } else {
        "Serial port closed".to_string()
    };
    SerialStatus { open: running, port_name, baud_rate, rx_bytes, tx_bytes, last_error, message }
}

#[tauri::command]
fn list_serial_ports() -> Result<Vec<SerialPortInfoDto>, String> {
    let ports = serialport::available_ports().map_err(|e| e.to_string())?;
    Ok(ports.into_iter().map(|p| {
        let port_type = match &p.port_type {
            serialport::SerialPortType::UsbPort(info) => {
                SerialPortInfoDto {
                    port_name: p.port_name.clone(),
                    port_type: "usb".to_string(),
                    manufacturer: info.manufacturer.clone(),
                    product: info.product.clone(),
                    serial_number: info.serial_number.clone(),
                    vid: Some(info.vid),
                    pid: Some(info.pid),
                }
            }
            serialport::SerialPortType::BluetoothPort => SerialPortInfoDto {
                port_name: p.port_name.clone(),
                port_type: "bluetooth".to_string(),
                manufacturer: None, product: None, serial_number: None, vid: None, pid: None,
            },
            serialport::SerialPortType::PciPort => SerialPortInfoDto {
                port_name: p.port_name.clone(),
                port_type: "pci".to_string(),
                manufacturer: None, product: None, serial_number: None, vid: None, pid: None,
            },
            _ => SerialPortInfoDto {
                port_name: p.port_name.clone(),
                port_type: "unknown".to_string(),
                manufacturer: None, product: None, serial_number: None, vid: None, pid: None,
            },
        };
        port_type
    }).collect())
}

#[tauri::command]
fn open_serial(
    request: SerialOpenRequest,
    app: AppHandle,
    state: tauri::State<'_, SerialPortState>,
) -> Result<SerialStatus, String> {
    // Close existing port first
    {
        let mut w = state.writer.lock().map_err(|e| e.to_string())?;
        *w = None;
    }
    state.running.store(false, Ordering::SeqCst);
    // Give old reader thread time to exit
    std::thread::sleep(Duration::from_millis(80));

    // Reset counters for new session
    if let Ok(mut rx) = state.rx_bytes.lock() { *rx = 0; }
    if let Ok(mut tx) = state.tx_bytes.lock() { *tx = 0; }
    if let Ok(mut le) = state.last_error.lock() { *le = None; }

    let data_bits = map_data_bits(request.data_bits.unwrap_or(8));
    let stop_bits = map_stop_bits(request.stop_bits.unwrap_or(1));
    let parity = map_parity(&request.parity.as_deref().unwrap_or("none"));
    let flow_control = map_flow_control(&request.flow_control.as_deref().unwrap_or("none"));
    let timeout = Duration::from_millis(request.timeout_ms.unwrap_or(50));

    let port = serialport::new(&request.port_name, request.baud_rate)
        .data_bits(data_bits)
        .stop_bits(stop_bits)
        .parity(parity)
        .flow_control(flow_control)
        .timeout(timeout)
        .open()
        .map_err(|e| format!("Failed to open {}: {}", request.port_name, e))?;

    let mut reader_port = port.try_clone().map_err(|e| format!("Failed to clone port: {}", e))?;

    {
        let mut w = state.writer.lock().map_err(|e| e.to_string())?;
        *w = Some(port);
    }
    {
        let mut pn = state.port_name.lock().map_err(|e| e.to_string())?;
        *pn = Some(request.port_name.clone());
    }
    {
        let mut br = state.baud_rate.lock().map_err(|e| e.to_string())?;
        *br = Some(request.baud_rate);
    }
    state.running.store(true, Ordering::SeqCst);

    let running_flag = Arc::clone(&state.running);
    let rx_bytes_shared = Arc::clone(&state.rx_bytes);
    let last_error_shared = Arc::clone(&state.last_error);
    let app_clone = app.clone();
    let port_name_clone = request.port_name.clone();

    std::thread::spawn(move || {
        let mut buf = vec![0u8; 4096];
        loop {
            if !running_flag.load(Ordering::SeqCst) {
                break;
            }
            match reader_port.read(&mut buf) {
                Ok(0) => {
                    std::thread::sleep(Duration::from_millis(5));
                    continue;
                }
                Ok(n) => {
                    let bytes = buf[..n].to_vec();
                    let text_lossy = String::from_utf8_lossy(&bytes).to_string();
                    if let Ok(mut rx) = rx_bytes_shared.lock() {
                        *rx += n as u64;
                    }
                    let _ = app_clone.emit("serial-rx", SerialRxEvent {
                        port_name: port_name_clone.clone(),
                        bytes: bytes.clone(),
                        text_lossy,
                        timestamp_ms: timestamp_ms(),
                    });
                }
                Err(ref e) if e.kind() == std::io::ErrorKind::TimedOut || e.kind() == std::io::ErrorKind::WouldBlock => {
                    continue;
                }
                Err(e) => {
                    if let Ok(mut le) = last_error_shared.lock() { *le = Some(e.to_string()); }
                    let _ = app_clone.emit("serial-status-updated", &());
                    break;
                }
            }
        }
    });

    let _ = app.emit("serial-status-updated", &());
    Ok(make_serial_status(&state))
}

#[tauri::command]
fn close_serial(state: tauri::State<'_, SerialPortState>) -> Result<SerialStatus, String> {
    state.running.store(false, Ordering::SeqCst);
    {
        let mut w = state.writer.lock().map_err(|e| e.to_string())?;
        *w = None;
    }
    {
        let mut pn = state.port_name.lock().map_err(|e| e.to_string())?;
        *pn = None;
    }
    {
        let mut br = state.baud_rate.lock().map_err(|e| e.to_string())?;
        *br = None;
    }
    Ok(make_serial_status(&state))
}

#[tauri::command]
fn get_serial_status(state: tauri::State<'_, SerialPortState>) -> Result<SerialStatus, String> {
    Ok(make_serial_status(&state))
}

#[tauri::command]
fn write_serial(
    request: SerialWriteRequest,
    state: tauri::State<'_, SerialPortState>,
) -> Result<SerialStatus, String> {
    let mut w = state.writer.lock().map_err(|e| e.to_string())?;
    let writer = w.as_mut().ok_or("Serial port is not open".to_string())?;
    writer.write_all(&request.data).map_err(|e| format!("Write error: {}", e))?;
    writer.flush().map_err(|e| format!("Flush error: {}", e))?;
    if let Ok(mut tx) = state.tx_bytes.lock() {
        *tx += request.data.len() as u64;
    }
    Ok(make_serial_status(&state))
}

#[tauri::command]
fn clear_serial_counters(state: tauri::State<'_, SerialPortState>) -> Result<SerialStatus, String> {
    if let Ok(mut rx) = state.rx_bytes.lock() { *rx = 0; }
    if let Ok(mut tx) = state.tx_bytes.lock() { *tx = 0; }
    if let Ok(mut le) = state.last_error.lock() { *le = None; }
    Ok(make_serial_status(&state))
}

// ── Window control fallback commands ───────────────────────────────────────

#[tauri::command]
fn octolink_window_minimize(app: AppHandle) -> Result<(), String> {
    let win = app
        .get_webview_window("main")
        .ok_or_else(|| "main window not found".to_string())?;
    win.minimize().map_err(|e| e.to_string())
}

#[tauri::command]
fn octolink_window_toggle_maximize(app: AppHandle) -> Result<(), String> {
    let win = app
        .get_webview_window("main")
        .ok_or_else(|| "main window not found".to_string())?;
    let is_maximized = win.is_maximized().map_err(|e| e.to_string())?;
    if is_maximized {
        win.unmaximize().map_err(|e| e.to_string())
    } else {
        win.maximize().map_err(|e| e.to_string())
    }
}

#[tauri::command]
fn octolink_window_close(app: AppHandle) -> Result<(), String> {
    let win = app
        .get_webview_window("main")
        .ok_or_else(|| "main window not found".to_string())?;
    win.close().map_err(|e| e.to_string())
}

// ── App Entry ───────────────────────────────────────────────────────────────

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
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
            target_state: Arc::new(Mutex::new("unknown".to_string())),
            last_stop_reason: Arc::new(Mutex::new(None)),
            last_exit_code: Mutex::new(None),
            next_token: Mutex::new(1001),
            pending_responses: Arc::new(Mutex::new(HashMap::new())),
            pending_accumulators: Arc::new(Mutex::new(HashMap::new())),
            command_lock: Mutex::new(()),
            watch_poll_lock: Mutex::new(()),
            target_running_seq: Arc::new(Mutex::new(0)),
            target_stopped_seq: Arc::new(Mutex::new(0)),
            display_watch_map: Mutex::new(HashMap::new()),
        })
        .manage(OfflineSymbolIndexerState {
            child: Mutex::new(None),
            stdin: Mutex::new(None),
            elf_path: Mutex::new(None),
            status: Mutex::new(OfflineSymbolIndexerStatus {
                running: false, ready: false, elf_path: None, source_count: 0, variable_count: 0, last_error: None, message: "Not started".to_string(),
            }),
            pending: Mutex::new(HashMap::new()),
            next_token: Mutex::new(1),
            command_lock: Mutex::new(()),
            source_count: Mutex::new(0),
            variable_count: Mutex::new(0),
        })
        .manage(SerialPortState {
            writer: Mutex::new(None),
            running: Arc::new(AtomicBool::new(false)),
            port_name: Mutex::new(None),
            baud_rate: Mutex::new(None),
            rx_bytes: Arc::new(Mutex::new(0)),
            tx_bytes: Arc::new(Mutex::new(0)),
            last_error: Arc::new(Mutex::new(None)),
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
            batch_evaluate_expressions,
            continue_target,
            interrupt_target,
            reset_halt_target,
            reset_run_target,
            watch_poll,
            read_memory_u32,
            read_memory_bytes,
            monitor_mdw,
            resolve_watch_expression,
            openocd_sample_memory,
            flash_with_openocd,
            configure_gdb_display_watch,
            poll_gdb_display,
            read_text_file,
            write_text_file,
            list_elf_symbols,
            gdb_query_type,
            gdb_list_global_variables,
            gdb_expand_expression,
            start_offline_symbol_indexer,
            stop_offline_symbol_indexer,
            get_offline_symbol_status,
            offline_list_global_variables,
            offline_query_type,
            offline_expand_expression,
            get_file_fingerprint,
            offline_gdb_list_variables,
            offline_gdb_query_type,
            offline_gdb_expand_expression,
            offline_nm_list_variables,
            list_serial_ports,
            open_serial,
            close_serial,
            get_serial_status,
            write_serial,
            clear_serial_counters,
            octolink_window_minimize,
            octolink_window_toggle_maximize,
            octolink_window_close
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
