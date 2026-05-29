use std::io::{BufRead, BufReader, Write};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

use crate::state::GdbProcessState;
use crate::types::{GdbConfig, GdbLogEvent, GdbStatus};
use crate::utils::mi::parse_token_result;
use crate::utils::process::check_child_alive;
use crate::utils::time::timestamp_ms;

pub fn start_gdb_process(
    config: &GdbConfig,
    app: &AppHandle,
    state: &GdbProcessState,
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

    let pending_for_thread = state.pending_responses.clone();
    let accumulators_for_thread = state.pending_accumulators.clone();
    let connected_for_thread = Arc::clone(&state.connected_to_target);
    let target_state_for_thread = Arc::clone(&state.target_state);
    let last_stop_reason_for_thread = Arc::clone(&state.last_stop_reason);
    let running_seq_for_thread = Arc::clone(&state.target_running_seq);
    let stopped_seq_for_thread = Arc::clone(&state.target_stopped_seq);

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

                        if let Ok(mut accs) = accumulators_for_thread.lock() {
                            for acc in accs.values_mut() {
                                acc.push(line_str.clone());
                            }
                        }

                        if line_str.contains("*running") || line_str.contains("^running") {
                            if let Ok(mut ts) = target_state_for_thread.lock() {
                                *ts = "running".to_string();
                            }
                            if let Ok(mut seq) = running_seq_for_thread.lock() {
                                *seq += 1;
                            }
                        }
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

                        if let Some((token, result_class, _)) = parse_token_result(line_str) {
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
        elf_path: config.elf_path.clone(),
        connected_to_target: false,
        target_state: "unknown".to_string(),
        last_stop_reason: None,
        last_exit_code: None,
        message: format!("GDB started (pid {})", pid),
    })
}

pub fn stop_gdb_process(state: &GdbProcessState) -> Result<GdbStatus, String> {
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

pub fn get_gdb_status_from_state(state: &GdbProcessState) -> GdbStatus {
    let mut guard = state.child.lock().unwrap_or_else(|e| e.into_inner());

    if let Some(child) = guard.as_mut() {
        if check_child_alive(child) {
            let ep = state.elf_path.lock().unwrap_or_else(|e| e.into_inner());
            let ct = state
                .connected_to_target
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let ct_msg = if *ct { "connected" } else { "not connected" };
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
