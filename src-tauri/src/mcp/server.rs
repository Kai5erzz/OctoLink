use serde_json::json;
use std::borrow::Cow;
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use tauri::{AppHandle, Manager};

use super::protocol::{
    InitializeParams, InitializeResult, JsonRpcResponse, McpClientContext, ServerCapabilities,
    ServerInfo, ToolResult, ToolsCapability,
};
use super::tools;
use super::transport;

const PROTOCOL_VERSION: &str = "2024-11-05";
const SERVER_NAME: &str = "octolink-mcp";
const SERVER_VERSION: &str = env!("CARGO_PKG_VERSION");
const MAX_CONNECTIONS: usize = 8;
const CLIENT_IDLE_TIMEOUT_SECS: u64 = 30 * 60;
const CONNECTION_POLL_INTERVAL_MS: u64 = 500;
const INSPECTOR_RESULT_PREVIEW_BYTES: usize = 64 * 1024;
static NEXT_CONNECTION_ID: AtomicU64 = AtomicU64::new(1);

fn inspector_result_preview(result: &ToolResult) -> Cow<'_, str> {
    let text = result
        .content
        .first()
        .map(|content| content.text.as_str())
        .unwrap_or("");
    if text.len() <= INSPECTOR_RESULT_PREVIEW_BYTES {
        return Cow::Borrowed(text);
    }
    let mut end = INSPECTOR_RESULT_PREVIEW_BYTES;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    Cow::Owned(format!(
        "{}\n...[inspector preview truncated]",
        &text[..end]
    ))
}

fn tool_result_succeeded(result: &ToolResult) -> bool {
    if result.is_error == Some(true) {
        return false;
    }
    let Some(text) = result.content.first().map(|content| content.text.as_str()) else {
        return true;
    };
    serde_json::from_str::<serde_json::Value>(text)
        .ok()
        .and_then(|value| value.get("success").and_then(|success| success.as_bool()))
        .unwrap_or(true)
}

/// Runs the MCP TCP server on `127.0.0.1:port`.
/// Each accepted connection is handled on its own thread so that the accept loop
/// can immediately return to accepting new connections (concurrent clients).
/// Returns the bound port on success, or an error string.
pub fn run_tcp_server(
    app: &AppHandle,
    running: &'static AtomicBool,
    port: u16,
) -> Result<u16, String> {
    let addr = format!("127.0.0.1:{}", port);
    let listener = TcpListener::bind(&addr).map_err(|e| format!("Bind failed: {}", e))?;

    // Non-blocking accept so we can poll the running flag
    listener
        .set_nonblocking(true)
        .map_err(|e| format!("set_nonblocking failed: {}", e))?;

    let bound_port = listener.local_addr().map(|a| a.port()).unwrap_or(port);

    let active_connections = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));

    while running.load(Ordering::Relaxed) {
        match listener.accept() {
            Ok((stream, peer)) => {
                // A short timeout lets workers observe server shutdown; the separate idle
                // deadline still keeps healthy, quiet MCP clients connected.
                stream
                    .set_read_timeout(Some(std::time::Duration::from_millis(
                        CONNECTION_POLL_INTERVAL_MS,
                    )))
                    .ok();

                let _ = stream.set_nonblocking(false);
                let app_clone = app.clone();

                // Connection cap: reject new clients if already at max
                let active = active_connections.load(Ordering::Relaxed);
                if active >= MAX_CONNECTIONS {
                    let _ = stream.shutdown(std::net::Shutdown::Both);
                    drop(stream);
                    eprintln!(
                        "[MCP] connection rejected (already at {} cap)",
                        MAX_CONNECTIONS
                    );
                    std::thread::sleep(std::time::Duration::from_millis(100));
                    continue;
                }

                let active_clone = active_connections.clone();
                active_connections.fetch_add(1, Ordering::Relaxed);

                std::thread::spawn(move || {
                    handle_connection(stream, peer.to_string(), &app_clone, running);
                    active_clone.fetch_sub(1, Ordering::Relaxed);
                });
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
fn handle_connection(
    stream: TcpStream,
    peer: String,
    app: &AppHandle,
    running: &'static AtomicBool,
) {
    // Use a BufReader that we keep across the connection lifetime
    let mut reader = std::io::BufReader::new(stream.try_clone().unwrap());
    let mut write_stream = stream;
    let mut context = McpClientContext {
        connection_id: format!("mcp-{}", NEXT_CONNECTION_ID.fetch_add(1, Ordering::Relaxed)),
        peer: Some(peer),
        client_name: String::new(),
        client_version: String::new(),
    };
    let mut last_activity = std::time::Instant::now();

    loop {
        if !running.load(Ordering::Relaxed) {
            break;
        }

        let mut line = String::new();
        use std::io::BufRead;
        let n = match reader.read_line(&mut line) {
            Ok(n) => n,
            Err(ref error)
                if matches!(
                    error.kind(),
                    std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                ) =>
            {
                if last_activity.elapsed()
                    >= std::time::Duration::from_secs(CLIENT_IDLE_TIMEOUT_SECS)
                {
                    break;
                }
                continue;
            }
            Err(_) => break,
        };
        if n == 0 {
            break; // connection closed
        }
        last_activity = std::time::Instant::now();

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

        if let Some(response) = handle_request(&request, app, &mut context) {
            transport::write_response_tcp(&mut write_stream, &response);
        }
    }

    app.state::<crate::session_control::DebugSessionControlState>()
        .release_connection(&context.connection_id);
}

/// Returns `None` for JSON-RPC notifications (id absent or null) — per spec, no response.
fn handle_request(
    request: &super::protocol::JsonRpcRequest,
    app: &AppHandle,
    context: &mut McpClientContext,
) -> Option<JsonRpcResponse> {
    let is_notification = matches!(&request.id, None | Some(serde_json::Value::Null));

    let response = match request.method.as_str() {
        "initialize" => handle_initialize(request, context),
        "notifications/initialized" => {
            // Notification — acknowledge silently (no response sent)
            return None;
        }
        "tools/list" => handle_tools_list(request),
        "tools/call" => handle_tools_call(request, app, context),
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

fn handle_initialize(
    request: &super::protocol::JsonRpcRequest,
    context: &mut McpClientContext,
) -> JsonRpcResponse {
    if let Some(params) = request
        .params
        .as_ref()
        .and_then(|value| serde_json::from_value::<InitializeParams>(value.clone()).ok())
    {
        context.client_name = params.client_info.name;
        context.client_version = params.client_info.version;
    }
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
    context: &McpClientContext,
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
    let result = tools::call_tool(name, app, arguments, context);

    // Record the tool call in the Debug Inspector timeline (best-effort, never fails)
    let success = tool_result_succeeded(&result);
    let result_preview = inspector_result_preview(&result);
    let args_value = arguments.cloned().unwrap_or_else(|| json!({}));
    crate::commands::inspector::record_mcp_tool_event(
        app,
        name,
        &args_value,
        &result_preview,
        success,
    );

    JsonRpcResponse::success(request.id.clone(), json!(result))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inspector_preview_uses_tool_text_without_outer_json_encoding() {
        let result = ToolResult::text(r#"{"value":"42"}"#);
        assert_eq!(inspector_result_preview(&result), r#"{"value":"42"}"#);
    }

    #[test]
    fn inspector_preview_caps_large_results_on_utf8_boundary() {
        let text = format!(
            "{}{}",
            "a".repeat(INSPECTOR_RESULT_PREVIEW_BYTES - 1),
            "值".repeat(100)
        );
        let result = ToolResult::text(text);
        let preview = inspector_result_preview(&result);
        assert!(preview.ends_with("...[inspector preview truncated]"));
        assert!(preview.len() < INSPECTOR_RESULT_PREVIEW_BYTES + 64);
    }

    #[test]
    fn business_failure_is_recorded_as_failed_timeline_event() {
        assert!(!tool_result_succeeded(&ToolResult::text(
            r#"{"success":false,"error":"target running"}"#
        )));
        assert!(tool_result_succeeded(&ToolResult::text(
            r#"{"success":true}"#
        )));
        assert!(!tool_result_succeeded(&ToolResult::error("denied")));
    }
}
