use serde_json::json;
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::AppHandle;

use super::protocol::{
    InitializeResult, JsonRpcResponse, ServerCapabilities, ServerInfo, ToolsCapability,
};
use super::tools;
use super::transport;

const PROTOCOL_VERSION: &str = "2024-11-05";
const SERVER_NAME: &str = "octolink-mcp";
const SERVER_VERSION: &str = env!("CARGO_PKG_VERSION");

/// Runs the MCP TCP server on `127.0.0.1:port`.
/// Accepts connections one at a time; each connection is handled synchronously.
/// Returns the bound port on success, or an error string.
pub fn run_tcp_server(app: &AppHandle, running: &AtomicBool, port: u16) -> Result<u16, String> {
    let addr = format!("127.0.0.1:{}", port);
    let listener = TcpListener::bind(&addr).map_err(|e| format!("Bind failed: {}", e))?;

    // Non-blocking accept so we can poll the running flag
    listener
        .set_nonblocking(true)
        .map_err(|e| format!("set_nonblocking failed: {}", e))?;

    let bound_port = listener.local_addr().map(|a| a.port()).unwrap_or(port);

    while running.load(Ordering::Relaxed) {
        match listener.accept() {
            Ok((stream, _peer)) => {
                let _ = stream.set_nonblocking(false);
                handle_connection(&stream, app, running);
            }
            Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                // No pending connection — sleep briefly to avoid busy-spin
                std::thread::sleep(std::time::Duration::from_millis(50));
                continue;
            }
            Err(_) => {
                std::thread::sleep(std::time::Duration::from_millis(100));
                continue;
            }
        }
    }

    Ok(bound_port)
}

/// Process all JSON-RPC messages on a single TCP connection until EOF or stop.
fn handle_connection(stream: &TcpStream, app: &AppHandle, running: &AtomicBool) {
    // Use a BufReader that we keep across the connection lifetime
    let mut reader = std::io::BufReader::new(stream.try_clone().unwrap());
    let mut write_stream = stream.try_clone().unwrap();

    loop {
        if !running.load(Ordering::Relaxed) {
            break;
        }

        let mut line = String::new();
        use std::io::BufRead;
        let n = match reader.read_line(&mut line) {
            Ok(n) => n,
            Err(_) => break,
        };
        if n == 0 {
            break; // connection closed
        }

        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }

        let request: super::protocol::JsonRpcRequest = match serde_json::from_str(trimmed) {
            Ok(r) => r,
            Err(_) => {
                let resp = JsonRpcResponse::error(None, -32700, "Parse error".to_string());
                transport::write_response_tcp(&mut write_stream, &resp);
                continue;
            }
        };

        if request.method.is_empty() {
            continue;
        }

        if let Some(response) = handle_request(&request, app) {
            transport::write_response_tcp(&mut write_stream, &response);
        }
    }
}

/// Returns `None` for JSON-RPC notifications (id absent or null) — per spec, no response.
fn handle_request(
    request: &super::protocol::JsonRpcRequest,
    app: &AppHandle,
) -> Option<JsonRpcResponse> {
    let is_notification = matches!(&request.id, None | Some(serde_json::Value::Null));

    let response = match request.method.as_str() {
        "initialize" => handle_initialize(request),
        "notifications/initialized" => {
            // Notification — acknowledge silently (no response sent)
            return None;
        }
        "tools/list" => handle_tools_list(request),
        "tools/call" => handle_tools_call(request, app),
        "ping" => JsonRpcResponse::success(request.id.clone(), json!({})),
        _ => JsonRpcResponse::error(
            request.id.clone(),
            -32601,
            format!("Method not found: {}", request.method),
        ),
    };

    // If the client sent a notification (id absent/null), suppress the response
    if is_notification {
        return None;
    }
    Some(response)
}

fn handle_initialize(request: &super::protocol::JsonRpcRequest) -> JsonRpcResponse {
    let result = InitializeResult {
        protocol_version: PROTOCOL_VERSION.to_string(),
        capabilities: ServerCapabilities {
            tools: Some(ToolsCapability {
                list_changed: false,
            }),
        },
        server_info: ServerInfo {
            name: SERVER_NAME.to_string(),
            version: SERVER_VERSION.to_string(),
        },
    };
    JsonRpcResponse::success(request.id.clone(), json!(result))
}

fn handle_tools_list(request: &super::protocol::JsonRpcRequest) -> JsonRpcResponse {
    let defs = tools::tool_definitions();
    JsonRpcResponse::success(request.id.clone(), json!({ "tools": defs }))
}

fn handle_tools_call(
    request: &super::protocol::JsonRpcRequest,
    app: &AppHandle,
) -> JsonRpcResponse {
    let params = match &request.params {
        Some(p) => p,
        None => {
            return JsonRpcResponse::error(
                request.id.clone(),
                -32602,
                "Missing params".to_string(),
            );
        }
    };

    let name = match params.get("name").and_then(|v| v.as_str()) {
        Some(n) => n,
        None => {
            return JsonRpcResponse::error(
                request.id.clone(),
                -32602,
                "Missing 'name' in params".to_string(),
            );
        }
    };

    let arguments = params.get("arguments");
    let result = tools::call_tool(name, app, arguments);

    // Record the tool call in the Debug Inspector timeline (best-effort, never fails)
    let result_json = serde_json::to_string(&result).unwrap_or_default();
    let success = !result_json.contains("\"isError\":true");
    let args_value = arguments.cloned().unwrap_or_else(|| json!({}));
    crate::commands::inspector::record_mcp_tool_event(
        app,
        name,
        &args_value,
        &result_json,
        success,
    );

    JsonRpcResponse::success(request.id.clone(), json!(result))
}
