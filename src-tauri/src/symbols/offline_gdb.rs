use std::io::{BufRead, BufReader, Write};
use std::process::Command;
use std::sync::Arc;
use std::time::{Duration, Instant};

use crate::state::OfflineSymbolIndexerState;
use crate::utils::mi::parse_token_result;

pub struct OfflineGdbBatchOutput {
    pub stdout: String,
    pub stderr: String,
    pub combined: String,
    pub exit_code: Option<i32>,
    pub timed_out: bool,
    pub command_display: String,
}

pub fn head_str(s: &str, max_chars: usize) -> String {
    s.chars().take(max_chars).collect()
}

pub fn run_offline_gdb_batch(
    gdb_exe: &str,
    elf_path: &str,
    gdb_commands: &[&str],
    timeout_secs: u64,
) -> Result<String, String> {
    run_offline_gdb_batch_out(gdb_exe, elf_path, gdb_commands, timeout_secs).map(|o| o.combined)
}

pub fn run_offline_gdb_batch_out(
    gdb_exe: &str,
    elf_path: &str,
    gdb_commands: &[&str],
    timeout_secs: u64,
) -> Result<OfflineGdbBatchOutput, String> {
    if elf_path.is_empty() {
        return Err("ELF path is empty".into());
    }
    if !std::path::Path::new(elf_path).exists() {
        return Err(format!("ELF not found: {}", elf_path));
    }
    let command_display = format!(
        "{} -q -nx --batch {} {}",
        gdb_exe,
        elf_path,
        gdb_commands
            .iter()
            .map(|c| format!("-ex \"{}\"", c))
            .collect::<Vec<_>>()
            .join(" ")
    );

    let mut cmd = Command::new(gdb_exe);
    cmd.arg("-q").arg("-nx").arg("--batch").arg(elf_path);
    for ex in gdb_commands {
        cmd.arg("-ex").arg(ex);
    }
    cmd.stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to start {}: {}", gdb_exe, e))?;
    let start = Instant::now();
    let timeout = Duration::from_secs(timeout_secs);
    let mut timed_out = false;

    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let output = child
                    .wait_with_output()
                    .map_err(|e| format!("wait: {}", e))?;
                let stdout = String::from_utf8_lossy(&output.stdout).to_string();
                let stderr = String::from_utf8_lossy(&output.stderr).to_string();
                let combined = format!("{}\n{}", stdout, stderr).trim().to_string();
                return Ok(OfflineGdbBatchOutput {
                    stdout,
                    stderr,
                    combined,
                    exit_code: status.code(),
                    timed_out,
                    command_display,
                });
            }
            Ok(None) => {
                if start.elapsed() > timeout {
                    let _ = child.kill();
                    timed_out = true;
                    let _ = child.wait();
                    let _ = timed_out; // suppress unused warning
                    return Err(format!("Offline GDB timed out after {}s", timeout_secs));
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            Err(e) => {
                let _ = child.kill();
                return Err(format!("GDB wait error: {}", e));
            }
        }
    }
}

pub fn send_offline_mi_command(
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
    si_ref
        .write_all(full_cmd.as_bytes())
        .map_err(|e| format!("Write error: {}", e))?;
    si_ref
        .flush()
        .map_err(|e| format!("Flush error: {}", e))?;

    let mut pending = state.pending.lock().map_err(|e| e.to_string())?;
    let deadline = Instant::now() + Duration::from_millis(timeout_ms);

    loop {
        if Instant::now() > deadline {
            pending.remove(&token);
            return Err(format!("Offline GDB timeout after {}ms", timeout_ms));
        }
        if let Some(result) = pending.remove(&token) {
            return Ok((token, result));
        }
        drop(pending);
        std::thread::sleep(Duration::from_millis(10));
        pending = state.pending.lock().map_err(|e| e.to_string())?;
    }
}

pub fn start_offline_gdb_reader(_app: tauri::AppHandle, state: Arc<OfflineSymbolIndexerState>) {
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
                for line_result in reader.lines() {
                    let line = match line_result {
                        Ok(l) => l,
                        Err(_) => break,
                    };
                    if let Some((token, _rc, _)) = parse_token_result(&line) {
                        let mut pending = match state.pending.lock() {
                            Ok(p) => p,
                            Err(_) => break,
                        };
                        let full = if buf.is_empty() {
                            line.clone()
                        } else {
                            let combined = format!("{}\n{}", buf, line);
                            buf.clear();
                            combined
                        };
                        pending.insert(token, full);
                    } else if line.starts_with('~')
                        || line.starts_with('@')
                        || line.starts_with('&')
                    {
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
