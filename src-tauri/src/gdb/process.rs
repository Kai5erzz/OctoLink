use serde_json::json;
use std::io::{BufRead, BufReader, Write};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc;
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

use crate::gdb::mi::send_gdb_mi_command_wait;
use crate::process::no_window_command;
use crate::state::{
    DebugInspectorState, GdbProcessState, InspectorBreakpointInfo, InspectorTargetSummary,
};
use crate::types::{GdbConfig, GdbLogEvent, GdbStatus};
use crate::utils::mi::parse_token_result;
use crate::utils::process::check_child_alive;
use crate::utils::time::timestamp_ms;

/// Minimal payload for the inspector state-changed event emitted from the stdout reader.
#[derive(Clone, serde::Serialize)]
struct InspectorChangesPayload {
    changes: Vec<String>,
}

fn async_execution_state(line: &str) -> Option<&'static str> {
    let record = line
        .trim_start()
        .trim_start_matches(|ch: char| ch.is_ascii_digit());
    if record.starts_with("*running") {
        Some("running")
    } else if record.starts_with("*stopped") {
        Some("stopped")
    } else {
        None
    }
}

fn extract_mi_value(raw: &str, key: &str) -> Option<String> {
    let pattern = format!("{}=\"", key);
    let start = raw.find(&pattern)? + pattern.len();
    let rest = &raw[start..];
    let end = rest.find('"')?;
    Some(rest[..end].replace("\\\\", "\\").replace("\\\"", "\""))
}

fn parse_stop_reason(raw: &str) -> Option<String> {
    extract_mi_value(raw, "reason")
}

fn update_inspector_from_async_stop(app: &AppHandle, raw: &str) {
    let Some(inspector) = app.try_state::<DebugInspectorState>() else {
        return;
    };

    let pc = extract_mi_value(raw, "addr");
    let func = extract_mi_value(raw, "func");
    let file = extract_mi_value(raw, "fullname").or_else(|| extract_mi_value(raw, "file"));
    let line = extract_mi_value(raw, "line").and_then(|s| s.parse::<u32>().ok());
    let reason = parse_stop_reason(raw).unwrap_or_else(|| "stopped".to_string());

    let elf_path = {
        let summary = inspector
            .target_summary
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        summary.elf_path.clone()
    };
    let summary = InspectorTargetSummary {
        gdb_running: true,
        target_state: "stopped".to_string(),
        connected: true,
        pc: pc.clone(),
        current_function: func.clone(),
        current_file: file.clone(),
        current_line: line,
        stop_reason: Some(reason.clone()),
        elf_path,
    };
    inspector.update_target_summary(summary);

    if let (Some(f), Some(l)) = (file.clone(), line) {
        inspector.update_source_location(&f, l, func.clone(), pc.clone());
    }

    let event_type = match reason.as_str() {
        "breakpoint-hit" => "breakpoint_hit",
        "end-stepping-range" | "function-finished" => "target_step",
        "signal-received" => "target_interrupt",
        _ => "target_interrupt",
    };
    let bp = extract_mi_value(raw, "bkptno");
    let location = match (&file, line) {
        (Some(f), Some(l)) => format!("{}:{}", f, l),
        (Some(f), None) => f.clone(),
        _ => "unknown".to_string(),
    };
    let summary_text = match reason.as_str() {
        "breakpoint-hit" => format!(
            "Breakpoint #{} hit @ {}",
            bp.as_deref().unwrap_or("?"),
            location
        ),
        "end-stepping-range" => format!("Step stopped @ {}", location),
        "function-finished" => format!("Step out stopped @ {}", location),
        "signal-received" => format!("Interrupted @ {}", location),
        _ => format!("Target stopped ({}) @ {}", reason, location),
    };
    let dedupe_key = format!(
        "{}:{}:{}:{}:{}",
        reason,
        bp.as_deref().unwrap_or(""),
        pc.as_deref().unwrap_or(""),
        file.as_deref().unwrap_or(""),
        line.map(|v| v.to_string()).unwrap_or_default()
    );
    let should_record = {
        let mut last = inspector
            .last_recorded_stop_reason
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if last.as_deref() == Some(dedupe_key.as_str()) {
            false
        } else {
            *last = Some(dedupe_key);
            true
        }
    };
    if should_record {
        // Build structured detail instead of dumping raw MI
        let detail = format!(
            "reason={} bkpt={} pc={} func={}",
            reason,
            bp.as_deref().unwrap_or("-"),
            pc.as_deref().unwrap_or("-"),
            func.as_deref().unwrap_or("-"),
        );
        inspector.record_event(
            event_type,
            "gdb_async_stop",
            &summary_text,
            Some(detail),
            true,
            file,
            line,
        );
        let pet_label = match reason.as_str() {
            "breakpoint-hit" => format!("hit #{}", bp.as_deref().unwrap_or("?")),
            "end-stepping-range" => "step stopped".to_string(),
            "function-finished" => "step out done".to_string(),
            "signal-received" => "target paused".to_string(),
            _ => "target stopped".to_string(),
        };
        let pet_mood = match reason.as_str() {
            "breakpoint-hit" => "breakpoint",
            "end-stepping-range" | "function-finished" => "stepping",
            _ => "debugging",
        };
        let _ = app.emit(
            "octopet-status",
            json!({
                "mood": pet_mood,
                "label": pet_label,
                "ttlMs": 3400,
            }),
        );
    }
}

static LAST_BP_MODIFIED_EMIT_MS: AtomicU64 = AtomicU64::new(0);
const BP_MODIFIED_THROTTLE_MS: u64 = 100;

fn update_inspector_breakpoint_modified(app: &AppHandle, raw: &str) {
    let Some(inspector) = app.try_state::<DebugInspectorState>() else {
        return;
    };
    let Some(number) = extract_mi_value(raw, "number") else {
        return;
    };
    let hit_count = extract_mi_value(raw, "times").and_then(|s| s.parse::<u32>().ok());
    let file = extract_mi_value(raw, "fullname").or_else(|| extract_mi_value(raw, "file"));
    let line = extract_mi_value(raw, "line").and_then(|s| s.parse::<u32>().ok());
    let func = extract_mi_value(raw, "func");
    let addr = extract_mi_value(raw, "addr");
    let enabled = extract_mi_value(raw, "enabled").map(|v| v != "n");

    let mut bps = inspector
        .breakpoints
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if let Some(bp) = bps.iter_mut().find(|bp| bp.id == number) {
        if let Some(v) = hit_count {
            bp.hit_count = v;
        }
        if file.is_some() {
            bp.file = file;
        }
        if line.is_some() {
            bp.line = line;
        }
        if func.is_some() {
            bp.function = func;
        }
        if addr.is_some() {
            bp.address = addr;
        }
        if let Some(v) = enabled {
            bp.enabled = v;
        }
        return;
    }

    if let (Some(ref created_file), Some(created_line)) = (&file, line) {
        if let Some(pos) = bps.iter().position(|bp| {
            bp.id.starts_with("pending:")
                && bp
                    .file
                    .as_deref()
                    .map(|pending_file| breakpoint_paths_match(pending_file, created_file))
                    .unwrap_or(false)
                && bp.line == Some(created_line)
        }) {
            bps.remove(pos);
        }
    }

    bps.push(InspectorBreakpointInfo {
        id: number,
        bp_type: "breakpoint".to_string(),
        enabled: enabled.unwrap_or(true),
        address: addr,
        function: func,
        file,
        line,
        condition: None,
        hit_count: hit_count.unwrap_or(0),
    });
}

fn breakpoint_paths_match(left: &str, right: &str) -> bool {
    let normalize = |value: &str| {
        value
            .replace('\\', "/")
            .trim_start_matches("./")
            .to_lowercase()
    };
    let left = normalize(left);
    let right = normalize(right);
    left == right
        || left.ends_with(&format!("/{}", right))
        || right.ends_with(&format!("/{}", left))
}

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

    let gdb_exe = config
        .gdb_path
        .as_ref()
        .filter(|p| !p.trim().is_empty())
        .map(|p| p.trim().to_string())
        .unwrap_or_else(|| "arm-none-eabi-gdb".to_string());

    let mut child = no_window_command(&gdb_exe)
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
        let mut cfg = state.last_config.lock().map_err(|e| e.to_string())?;
        *cfg = Some(config.clone());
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
        let mut source = state
            .target_state_source
            .lock()
            .map_err(|e| e.to_string())?;
        *source = "lifecycle".to_string();
    }
    {
        let mut updated = state
            .target_state_updated_at_ms
            .lock()
            .map_err(|e| e.to_string())?;
        *updated = Some(timestamp_ms());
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
        let mut pending = state.pending_responses.lock().map_err(|e| e.to_string())?;
        pending.clear();
    }
    {
        let mut accs = state
            .pending_accumulators
            .lock()
            .map_err(|e| e.to_string())?;
        accs.clear();
    }

    let pending_for_thread = state.pending_responses.clone();
    let accumulators_for_thread = state.pending_accumulators.clone();
    let connected_for_thread = Arc::clone(&state.connected_to_target);
    let target_state_for_thread = Arc::clone(&state.target_state);
    let target_state_source_for_thread = Arc::clone(&state.target_state_source);
    let target_state_updated_at_for_thread = Arc::clone(&state.target_state_updated_at_ms);
    let last_stop_reason_for_thread = Arc::clone(&state.last_stop_reason);
    let running_seq_for_thread = Arc::clone(&state.target_running_seq);
    let stopped_seq_for_thread = Arc::clone(&state.target_stopped_seq);

    let (log_tx, log_rx) = mpsc::channel::<GdbLogEvent>();

    // Batch-flush thread: collects log events from both stdout and stderr
    // senders and emits them every BATCH_FLUSH_MS or when BATCH_MAX_LINES reached.
    // Uses recv_timeout so quiet GDB output is still flushed promptly.
    let batch_app = app.clone();
    std::thread::spawn(move || {
        let mut batch: Vec<GdbLogEvent> = Vec::new();
        const BATCH_MAX_LINES: usize = 50;
        const BATCH_FLUSH_MS: u64 = 50;

        loop {
            match log_rx.recv_timeout(Duration::from_millis(BATCH_FLUSH_MS)) {
                Ok(event) => {
                    batch.push(event);
                    if batch.len() >= BATCH_MAX_LINES {
                        let _ = batch_app.emit("gdb-log-batch", batch.as_slice());
                        batch.clear();
                    }
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    if !batch.is_empty() {
                        let _ = batch_app.emit("gdb-log-batch", batch.as_slice());
                        batch.clear();
                    }
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    if !batch.is_empty() {
                        let _ = batch_app.emit("gdb-log-batch", batch.as_slice());
                    }
                    break;
                }
            }
        }
    });

    if let Some(stdout) = stdout {
        let tx = log_tx.clone();
        let app_clone = app.clone();
        std::thread::spawn(move || {
            let reader = BufReader::new(stdout);

            for line in reader.lines() {
                match line {
                    Ok(ref line_str) => {
                        let _ = tx.send(GdbLogEvent {
                            stream: "stdout".to_string(),
                            line: line_str.clone(),
                            timestamp_ms: timestamp_ms(),
                        });

                        if let Ok(mut accs) = accumulators_for_thread.lock() {
                            for acc in accs.values_mut() {
                                acc.push(line_str.clone());
                            }
                        }

                        let async_state = async_execution_state(line_str);
                        if async_state == Some("running") {
                            if let Ok(mut ts) = target_state_for_thread.lock() {
                                *ts = "running".to_string();
                            }
                            if let Ok(mut source) = target_state_source_for_thread.lock() {
                                *source = "gdb_async_running".to_string();
                            }
                            if let Ok(mut updated) = target_state_updated_at_for_thread.lock() {
                                *updated = Some(timestamp_ms());
                            }
                            if let Ok(mut ls) = last_stop_reason_for_thread.lock() {
                                *ls = None;
                            }
                            if let Some(inspector) = app_clone.try_state::<DebugInspectorState>() {
                                {
                                    let mut summary = inspector
                                        .target_summary
                                        .lock()
                                        .unwrap_or_else(|e| e.into_inner());
                                    summary.gdb_running = true;
                                    summary.target_state = "running".to_string();
                                    summary.stop_reason = None;
                                }
                                let mut last = inspector
                                    .last_recorded_stop_reason
                                    .lock()
                                    .unwrap_or_else(|e| e.into_inner());
                                *last = None;
                            }
                            if let Ok(mut seq) = running_seq_for_thread.lock() {
                                *seq += 1;
                            }
                        }
                        if async_state == Some("stopped") {
                            if let Ok(mut ts) = target_state_for_thread.lock() {
                                *ts = "stopped".to_string();
                            }
                            if let Ok(mut source) = target_state_source_for_thread.lock() {
                                *source = "gdb_async_stopped".to_string();
                            }
                            if let Ok(mut updated) = target_state_updated_at_for_thread.lock() {
                                *updated = Some(timestamp_ms());
                            }
                            if let Ok(mut ls) = last_stop_reason_for_thread.lock() {
                                *ls = Some(line_str.trim().to_string());
                            }
                            if let Ok(mut seq) = stopped_seq_for_thread.lock() {
                                *seq += 1;
                            }
                            update_inspector_from_async_stop(&app_clone, line_str);
                            // Notify inspector frontend to refresh (e.g. breakpoint-hit after continue)
                            let _ = app_clone.emit(
                                "agent_debug_inspector_state_changed",
                                InspectorChangesPayload {
                                    changes: vec![
                                        "target".to_string(),
                                        "source_location".to_string(),
                                        "breakpoints".to_string(),
                                        "timeline".to_string(),
                                    ],
                                },
                            );
                        }
                        if line_str.starts_with("=breakpoint-modified")
                            || line_str.starts_with("=breakpoint-created")
                        {
                            update_inspector_breakpoint_modified(&app_clone, line_str);
                            // Throttle emit to avoid flooding frontend during rapid stepping
                            let now = timestamp_ms() as u64;
                            let last = LAST_BP_MODIFIED_EMIT_MS.load(Ordering::Relaxed);
                            if now.saturating_sub(last) >= BP_MODIFIED_THROTTLE_MS {
                                LAST_BP_MODIFIED_EMIT_MS.store(now, Ordering::Relaxed);
                                let _ = app_clone.emit(
                                    "agent_debug_inspector_state_changed",
                                    InspectorChangesPayload {
                                        changes: vec![
                                            "breakpoints".to_string(),
                                            "timeline".to_string(),
                                            "target".to_string(),
                                        ],
                                    },
                                );
                            }
                        }

                        if let Some((token, result_class, _)) = parse_token_result(line_str) {
                            let accumulated = if let Ok(mut accs) = accumulators_for_thread.lock() {
                                accs.remove(&token)
                            } else {
                                None
                            };
                            if let Some(accumulated) = accumulated {
                                let response = if accumulated.is_empty() {
                                    line_str.clone()
                                } else {
                                    accumulated.join("\n")
                                };
                                if let Ok(mut pending) = pending_for_thread.lock() {
                                    pending.insert(token, response);
                                }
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
        let tx_err = log_tx;
        std::thread::spawn(move || {
            let reader = BufReader::new(stderr);

            for line in reader.lines() {
                match line {
                    Ok(line_str) => {
                        let _ = tx_err.send(GdbLogEvent {
                            stream: "stderr".to_string(),
                            line: line_str,
                            timestamp_ms: timestamp_ms(),
                        });
                    }
                    Err(_) => break,
                }
            }
        });
    }

    // Consume every initialization response before exposing the session. This
    // prevents a late untracked ^done record from being captured as the first
    // UI/MCP command's response.
    let initialization = (|| -> Result<(), String> {
        let _command_guard = state.command_lock.lock().map_err(|e| e.to_string())?;
        for command in [
            "-gdb-set mi-async on",
            "-gdb-set pagination off",
            "-gdb-set width 0",
            "-gdb-set print elements 0",
            "-gdb-set print repeats 0",
            "-interpreter-exec console \"set print demangle on\"",
            "-interpreter-exec console \"set print asm-demangle on\"",
            "-enable-pretty-printing",
        ] {
            send_gdb_mi_command_wait(command, 1500, state, Some(app), false)?;
        }
        Ok(())
    })();
    if let Err(error) = initialization {
        let _ = stop_gdb_process(state);
        return Err(format!("Failed to initialize GDB/MI session: {}", error));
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
            let mut ct = state
                .connected_to_target
                .lock()
                .map_err(|e| e.to_string())?;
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
                let mut ec = state
                    .last_exit_code
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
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

#[cfg(test)]
mod tests {
    use super::async_execution_state;

    #[test]
    fn execution_state_accepts_only_async_records() {
        assert_eq!(
            async_execution_state("*running,thread-id=\"all\""),
            Some("running")
        );
        assert_eq!(
            async_execution_state("1007*stopped,reason=\"breakpoint-hit\""),
            Some("stopped")
        );
        assert_eq!(async_execution_state("1008^running"), None);
        assert_eq!(
            async_execution_state("@\"target halted due to debug-request\""),
            None
        );
        assert_eq!(async_execution_state("monitor: CPU halted"), None);
        assert_eq!(
            async_execution_state("thread-info,stopped-threads=\"all\""),
            None
        );
    }
}
