use std::path::{Path, PathBuf};

use crate::process::no_window_command;
use crate::types::ToolStatus;
use serde::{Deserialize, Serialize};

fn check_single_tool(name: &str, cmd: &str) -> ToolStatus {
    let parts: Vec<&str> = cmd.split_whitespace().collect();
    let program = parts[0];
    let args = &parts[1..];

    match no_window_command(program).args(args).output() {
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
    let output = no_window_command("taskkill")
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
    let output = no_window_command("taskkill")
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

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceHealthRequest {
    pub elf_path: Option<String>,
    pub gdb_exe_path: Option<String>,
    pub ocd_exe_path: Option<String>,
    pub ocd_scripts_dir: Option<String>,
    pub interface_cfg: Option<String>,
    pub target_cfg: Option<String>,
    pub serial_port_name: Option<String>,
    pub mcp_proxy_path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceHealthItem {
    pub id: String,
    pub label: String,
    pub status: String,
    pub message: String,
    pub fix_hint: String,
}

fn health_item(
    id: &str,
    label: &str,
    status: &str,
    message: String,
    fix_hint: &str,
) -> WorkspaceHealthItem {
    WorkspaceHealthItem {
        id: id.to_string(),
        label: label.to_string(),
        status: status.to_string(),
        message,
        fix_hint: fix_hint.to_string(),
    }
}

fn present(value: &Option<String>) -> Option<String> {
    value
        .as_ref()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

fn resolve_cfg_path(
    scripts_dir: &Option<String>,
    cfg: &Option<String>,
    category: &str,
) -> Option<PathBuf> {
    let cfg = present(cfg)?;
    let path = PathBuf::from(&cfg);
    if path.is_absolute() {
        return Some(path);
    }
    let scripts = present(scripts_dir)?;
    Some(Path::new(&scripts).join(category).join(cfg))
}

fn check_file_item(
    id: &str,
    label: &str,
    path: Option<String>,
    fix_hint: &str,
) -> WorkspaceHealthItem {
    match path {
        Some(path) if Path::new(&path).is_file() => health_item(id, label, "ok", path, fix_hint),
        Some(path) => health_item(
            id,
            label,
            "fail",
            format!("Missing file: {}", path),
            fix_hint,
        ),
        None => health_item(id, label, "fail", "Not configured".to_string(), fix_hint),
    }
}

fn check_dir_item(
    id: &str,
    label: &str,
    path: Option<String>,
    fix_hint: &str,
) -> WorkspaceHealthItem {
    match path {
        Some(path) if Path::new(&path).is_dir() => health_item(id, label, "ok", path, fix_hint),
        Some(path) => health_item(
            id,
            label,
            "fail",
            format!("Missing directory: {}", path),
            fix_hint,
        ),
        None => health_item(id, label, "fail", "Not configured".to_string(), fix_hint),
    }
}

fn check_gdb_runnable(path: Option<String>) -> WorkspaceHealthItem {
    let Some(path) = path else {
        return health_item(
            "gdb",
            "GDB",
            "fail",
            "Not configured".to_string(),
            "Browse or configure arm-none-eabi-gdb.",
        );
    };
    if !Path::new(&path).is_file() {
        return health_item(
            "gdb",
            "GDB",
            "fail",
            format!("Missing file: {}", path),
            "Browse or configure arm-none-eabi-gdb.",
        );
    }
    match no_window_command(&path).arg("--version").output() {
        Ok(output) => {
            let text = format!(
                "{}{}",
                String::from_utf8_lossy(&output.stdout),
                String::from_utf8_lossy(&output.stderr)
            );
            let first = text.lines().next().unwrap_or("GDB responded").to_string();
            health_item("gdb", "GDB", "ok", first, "Ready")
        }
        Err(err) => health_item(
            "gdb",
            "GDB",
            "fail",
            err.to_string(),
            "Check file permissions or select another GDB executable.",
        ),
    }
}

#[tauri::command]
pub fn check_workspace_health(request: WorkspaceHealthRequest) -> Vec<WorkspaceHealthItem> {
    let mut items = Vec::new();
    items.push(check_file_item(
        "elf",
        "ELF",
        present(&request.elf_path),
        "Select the built ELF file.",
    ));
    items.push(check_file_item(
        "openocd",
        "OpenOCD exe",
        present(&request.ocd_exe_path),
        "Select openocd.exe.",
    ));
    items.push(check_dir_item(
        "openocd_scripts",
        "OpenOCD scripts",
        present(&request.ocd_scripts_dir),
        "Select OpenOCD scripts directory.",
    ));
    items.push(check_gdb_runnable(present(&request.gdb_exe_path)));

    let interface_path = resolve_cfg_path(
        &request.ocd_scripts_dir,
        &request.interface_cfg,
        "interface",
    )
    .map(|p| p.to_string_lossy().to_string());
    items.push(check_file_item(
        "interface_cfg",
        "Interface CFG",
        interface_path,
        "Pick a debugger interface cfg.",
    ));

    let target_path = resolve_cfg_path(&request.ocd_scripts_dir, &request.target_cfg, "target")
        .map(|p| p.to_string_lossy().to_string());
    items.push(check_file_item(
        "target_cfg",
        "Target CFG",
        target_path,
        "Pick a target cfg.",
    ));

    items.push(match present(&request.serial_port_name) {
        Some(port) => health_item(
            "serial",
            "Serial port",
            "warn",
            format!("Configured: {}. Occupancy is checked when opening.", port),
            "Refresh ports or close the app holding this port.",
        ),
        None => health_item(
            "serial",
            "Serial port",
            "warn",
            "No serial port selected".to_string(),
            "Refresh ports and select a port if stream telemetry is needed.",
        ),
    });

    items.push(check_file_item(
        "mcp_proxy",
        "MCP proxy",
        present(&request.mcp_proxy_path),
        "Rebuild release or check sidecar packaging.",
    ));
    items
}
