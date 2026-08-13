use std::fs;
use std::io::{BufRead, BufReader};
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

use crate::openocd::args::{build_openocd_args, openocd_port_error, resolve_openocd_exe};
use crate::openocd::parser::{parse_openocd_line, OpenOcdParserState};
use crate::openocd::process::make_stopped_status;
use crate::process::no_window_command;
use crate::state::OpenOcdProcessState;
use crate::types::{
    OpenOcdCfgFileLists, OpenOcdConfig, OpenOcdLogEvent, OpenOcdPreset, OpenOcdStatus,
};
use crate::utils::process::{check_child_alive, check_openocd_ports, check_tcp_port};
use crate::utils::time::timestamp_ms;

#[tauri::command]
pub fn get_openocd_presets() -> Vec<OpenOcdPreset> {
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
pub fn list_openocd_cfg_files(scripts_dir: String) -> OpenOcdCfgFileLists {
    let root = Path::new(scripts_dir.trim());
    if scripts_dir.trim().is_empty() {
        return OpenOcdCfgFileLists {
            interfaces: vec![],
            targets: vec![],
            error: Some("OpenOCD scripts directory is empty".to_string()),
        };
    }
    if !root.is_dir() {
        return OpenOcdCfgFileLists {
            interfaces: vec![],
            targets: vec![],
            error: Some(format!(
                "OpenOCD scripts directory does not exist: {}",
                root.display()
            )),
        };
    }

    let mut errors = Vec::new();
    let interfaces = read_cfg_names(&root.join("interface"), &mut errors);
    let targets = read_cfg_names(&root.join("target"), &mut errors);

    OpenOcdCfgFileLists {
        interfaces,
        targets,
        error: if errors.is_empty() {
            None
        } else {
            Some(errors.join("; "))
        },
    }
}

fn read_cfg_names(dir: &Path, errors: &mut Vec<String>) -> Vec<String> {
    if !dir.is_dir() {
        errors.push(format!("Missing {}", dir.display()));
        return vec![];
    }
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) => {
            errors.push(format!("Failed to read {}: {}", dir.display(), e));
            return vec![];
        }
    };

    let mut names = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path
            .extension()
            .and_then(|s| s.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("cfg"))
        {
            if let Some(name) = path.file_name().and_then(|s| s.to_str()) {
                names.push(name.to_string());
            }
        }
    }
    names.sort_by_key(|name| name.to_lowercase());
    names
}

#[tauri::command]
pub fn start_openocd(
    config: OpenOcdConfig,
    app: AppHandle,
    state: tauri::State<'_, OpenOcdProcessState>,
) -> Result<OpenOcdStatus, String> {
    start_openocd_inner(config, app, &state)
}

pub fn start_openocd_inner(
    config: OpenOcdConfig,
    app: AppHandle,
    state: &OpenOcdProcessState,
) -> Result<OpenOcdStatus, String> {
    if check_tcp_port(3333, 200) {
        return Err(openocd_port_error(3333));
    }
    if !config.disable_telnet_tcl {
        if check_tcp_port(4444, 200) {
            return Err(openocd_port_error(4444));
        }
        if check_tcp_port(6666, 200) {
            return Err(openocd_port_error(6666));
        }
    }

    let mut guard = state.child.lock().map_err(|e| e.to_string())?;
    if guard.is_some() {
        return Err("OpenOCD is already running (tracked by OctoLink)".to_string());
    }

    let exe = resolve_openocd_exe(&config);
    let args = build_openocd_args(&config);
    let effective_config = crate::session_control::effective_openocd_config(&config);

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
            line: format!("[octolink -> openocd] {}", cmd_display),
            timestamp_ms: timestamp_ms(),
        },
    );

    let mut child = no_window_command(&exe)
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

    *state
        .last_config
        .lock()
        .unwrap_or_else(|error| error.into_inner()) = Some(config.clone());
    *state
        .last_executable
        .lock()
        .unwrap_or_else(|error| error.into_inner()) = Some(exe.clone());
    *state
        .last_args
        .lock()
        .unwrap_or_else(|error| error.into_inner()) = args.clone();
    *state
        .last_effective_config
        .lock()
        .unwrap_or_else(|error| error.into_inner()) = Some(effective_config);
    *state
        .last_started_at_ms
        .lock()
        .unwrap_or_else(|error| error.into_inner()) = Some(timestamp_ms());

    if let Ok(mut gr) = state.gdb_server_ready.lock() {
        *gr = false;
    }
    if let Ok(mut tr) = state.telnet_server_ready.lock() {
        *tr = false;
    }
    if let Ok(mut cr) = state.tcl_server_ready.lock() {
        *cr = false;
    }
    if let Ok(mut tgt) = state.target_ready.lock() {
        *tgt = false;
    }
    if let Ok(mut ti) = state.target_info.lock() {
        *ti = None;
    }
    if let Ok(mut detected) = state.dpidr.lock() {
        *detected = None;
    }
    if let Ok(mut le) = state.last_error.lock() {
        *le = None;
    }
    if let Ok(mut ec) = state.last_exit_code.lock() {
        *ec = None;
    }

    let parser_state = OpenOcdParserState::from(state);

    if let Some(stdout) = stdout {
        let app_clone = app.clone();
        let parser_state = parser_state.clone();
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
                        parse_openocd_line(l, &parser_state);
                        let _ = app_clone.emit("openocd-status-updated", &());
                    }
                    Err(_) => break,
                }
            }
        });
    }

    if let Some(stderr) = stderr {
        let app_clone = app.clone();
        let parser_state = parser_state.clone();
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
                        parse_openocd_line(l, &parser_state);
                        let _ = app_clone.emit("openocd-status-updated", &());
                    }
                    Err(_) => break,
                }
            }
        });
    }

    std::thread::sleep(Duration::from_millis(800));

    let mut guard2 = state.child.lock().map_err(|e| e.to_string())?;
    let alive = guard2.as_mut().map(check_child_alive).unwrap_or(false);

    if !alive {
        let exit_code = guard2
            .as_mut()
            .and_then(|c| c.wait().ok())
            .and_then(|s| s.code());
        *guard2 = None;
        if let Ok(mut ec) = state.last_exit_code.lock() {
            *ec = exit_code;
        }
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

#[tauri::command]
pub fn stop_openocd(state: tauri::State<'_, OpenOcdProcessState>) -> Result<OpenOcdStatus, String> {
    stop_openocd_inner(&state)
}

pub fn stop_openocd_inner(state: &OpenOcdProcessState) -> Result<OpenOcdStatus, String> {
    let mut guard = state.child.lock().map_err(|e| e.to_string())?;
    if let Some(mut child) = guard.take() {
        let pid = child.id();
        let _ = child.kill();
        let exit_code = child.wait().ok().and_then(|s| s.code());
        if let Ok(mut ec) = state.last_exit_code.lock() {
            *ec = exit_code;
        }
        if let Ok(mut gr) = state.gdb_server_ready.lock() {
            *gr = false;
        }
        if let Ok(mut tr) = state.telnet_server_ready.lock() {
            *tr = false;
        }
        if let Ok(mut cr) = state.tcl_server_ready.lock() {
            *cr = false;
        }
        if let Ok(mut tgt) = state.target_ready.lock() {
            *tgt = false;
        }
        if let Ok(mut ti) = state.target_info.lock() {
            *ti = None;
        }
        if let Ok(mut detected) = state.dpidr.lock() {
            *detected = None;
        }
        if let Ok(mut le) = state.last_error.lock() {
            *le = None;
        }
        let mut status = make_stopped_status(exit_code);
        status.message = format!("OpenOCD stopped (was pid {})", pid);
        Ok(status)
    } else {
        Ok(make_stopped_status(None))
    }
}

pub fn get_openocd_status_inner(state: &OpenOcdProcessState) -> OpenOcdStatus {
    let mut guard = state.child.lock().unwrap_or_else(|e| e.into_inner());

    if let Some(child) = guard.as_mut() {
        if check_child_alive(child) {
            let (gdb_occ, tel_occ, tcl_occ) = check_openocd_ports();
            let gdb_srv = *state
                .gdb_server_ready
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let tel_srv = *state
                .telnet_server_ready
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let tcl_srv = *state
                .tcl_server_ready
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let tgt = *state.target_ready.lock().unwrap_or_else(|e| e.into_inner());
            let ti = state
                .target_info
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone();
            let le = state
                .last_error
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone();

            let message = if gdb_srv && tgt {
                "OpenOCD target ready and GDB server ready".to_string()
            } else if !gdb_srv {
                "OpenOCD is running, but current process has not reported GDB server ready"
                    .to_string()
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
            if let Ok(mut ec) = state.last_exit_code.lock() {
                *ec = exit_code;
            }
            if let Ok(mut gr) = state.gdb_server_ready.lock() {
                *gr = false;
            }
            if let Ok(mut tr) = state.telnet_server_ready.lock() {
                *tr = false;
            }
            if let Ok(mut cr) = state.tcl_server_ready.lock() {
                *cr = false;
            }
            if let Ok(mut tgt) = state.target_ready.lock() {
                *tgt = false;
            }
            let mut status = make_stopped_status(exit_code);
            status.message = format!(
                "OpenOCD exited (was pid {}, exit code: {:?})",
                pid, exit_code
            );
            status
        }
    } else {
        let ec = state
            .last_exit_code
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        make_stopped_status(*ec)
    }
}

#[tauri::command]
pub fn get_openocd_status(state: tauri::State<'_, OpenOcdProcessState>) -> OpenOcdStatus {
    get_openocd_status_inner(&state)
}

#[tauri::command]
pub fn flash_with_openocd(
    config: OpenOcdConfig,
    elf_path: String,
    app: AppHandle,
) -> Result<String, String> {
    let exe = resolve_openocd_exe(&config);
    let mut args = build_openocd_args(&config);

    args.push("-c".into());
    args.push(format!("program {} verify reset exit", elf_path.trim()));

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

    let output = no_window_command(&exe)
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
