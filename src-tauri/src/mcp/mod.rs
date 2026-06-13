pub mod protocol;
pub mod server;
pub mod tools;
pub mod transport;

use std::sync::atomic::{AtomicBool, Ordering};
use tauri::AppHandle;

use crate::types::McpServerStatus;
use serde_json::Value;

/// Default TCP port for the MCP server listener.
pub const DEFAULT_MCP_PORT: u16 = 48731;

/// Global flag shared with the MCP server thread.
static MCP_RUNNING: AtomicBool = AtomicBool::new(false);

/// The port the server is actually listening on (set once at startup).
static MCP_PORT: std::sync::atomic::AtomicU16 = std::sync::atomic::AtomicU16::new(0);

/// Start the MCP server on a localhost TCP listener.
/// If already running, returns current status. Otherwise spawns a background
/// thread that listens on `127.0.0.1:<port>` (default 48731).
#[tauri::command]
pub fn start_mcp_server(app: AppHandle, port: Option<u16>) -> McpServerStatus {
    if MCP_RUNNING.load(Ordering::Relaxed) {
        return get_mcp_status();
    }

    let listen_port = port.unwrap_or(DEFAULT_MCP_PORT);
    MCP_RUNNING.store(true, Ordering::SeqCst);
    MCP_PORT.store(listen_port, Ordering::Relaxed);

    std::thread::spawn(move || {
        match server::run_tcp_server(&app, &MCP_RUNNING, listen_port) {
            Ok(bound) => {
                MCP_PORT.store(bound, Ordering::Relaxed);
            }
            Err(_e) => {
                // Bind or runtime failure — flag as stopped
            }
        }
        MCP_RUNNING.store(false, Ordering::SeqCst);
        MCP_PORT.store(0, Ordering::Relaxed);
    });

    // Give the listener a moment to bind before reporting status
    std::thread::sleep(std::time::Duration::from_millis(50));
    get_mcp_status()
}

/// Gracefully stop the MCP server. Sets the running flag to false; the
/// listener loop exits on its next iteration and any active connection
/// will finish its current request then close.
#[tauri::command]
pub fn stop_mcp_server() -> McpServerStatus {
    MCP_RUNNING.store(false, Ordering::SeqCst);
    // Small grace period so the listener thread can exit
    std::thread::sleep(std::time::Duration::from_millis(60));
    get_mcp_status()
}

#[tauri::command]
pub fn get_mcp_status() -> McpServerStatus {
    let running = MCP_RUNNING.load(Ordering::Relaxed);
    let port = MCP_PORT.load(Ordering::Relaxed);
    McpServerStatus {
        running,
        message: if running {
            format!("MCP server running on 127.0.0.1:{}", port)
        } else {
            "MCP server is not running".to_string()
        },
        port: if running { Some(port) } else { None },
    }
}

#[tauri::command]
pub fn get_mcp_session_health_snapshot(app: AppHandle) -> Value {
    tools::mcp_session_health_value(&app)
}

#[tauri::command]
pub fn get_mcp_permission_policy_snapshot() -> Value {
    tools::mcp_permission_policy_value()
}
