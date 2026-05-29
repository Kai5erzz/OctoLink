use std::process::Command;

use crate::types::ToolStatus;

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
pub fn check_toolchain() -> Vec<ToolStatus> {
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

#[tauri::command]
pub fn kill_all_openocd_processes() -> Result<String, String> {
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
        if combined.contains("not found") || combined.contains("No tasks") {
            Ok("No openocd.exe processes found.".to_string())
        } else {
            Err(format!("taskkill failed: {}", combined))
        }
    }
}

#[tauri::command]
pub fn kill_all_gdb_processes() -> Result<String, String> {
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
