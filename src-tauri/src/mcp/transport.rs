use std::io::{self, BufRead, BufReader, Write};
use std::net::TcpStream;

use super::protocol::{JsonRpcRequest, JsonRpcResponse};

// ── Stdio transport (kept for reference / integration testing) ───────────

/// Read one JSON-RPC message from stdin (newline-delimited JSON).
/// Returns None on EOF.
pub fn read_request_stdio() -> Option<JsonRpcRequest> {
    let stdin = io::stdin();
    let mut line = String::new();
    match stdin.lock().read_line(&mut line) {
        Ok(0) => None,
        Ok(_) => parse_line(&line),
        Err(_) => None,
    }
}

/// Write one JSON-RPC response to stdout (newline-delimited JSON).
pub fn write_response_stdio(response: &JsonRpcResponse) {
    let stdout = io::stdout();
    let mut out = stdout.lock();
    write_json_line(&mut out, response);
}

// ── TCP transport ────────────────────────────────────────────────────────

/// Read one JSON-RPC message from a TCP stream (newline-delimited JSON).
/// Returns None on connection close or error.
pub fn read_request_tcp(stream: &TcpStream) -> Option<JsonRpcRequest> {
    let mut reader = BufReader::new(stream);
    let mut line = String::new();
    match reader.read_line(&mut line) {
        Ok(0) => None,
        Ok(_) => parse_line(&line),
        Err(_) => None,
    }
}

/// Write one JSON-RPC response to a TCP stream (newline-delimited JSON).
pub fn write_response_tcp(stream: &mut TcpStream, response: &JsonRpcResponse) {
    write_json_line(stream, response);
}

// ── Shared helpers ───────────────────────────────────────────────────────

fn parse_line(line: &str) -> Option<JsonRpcRequest> {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return Some(JsonRpcRequest {
            jsonrpc: "2.0".to_string(),
            id: None,
            method: "".to_string(),
            params: None,
        });
    }
    match serde_json::from_str::<JsonRpcRequest>(trimmed) {
        Ok(req) => Some(req),
        Err(e) => Some(JsonRpcRequest {
            jsonrpc: "2.0".to_string(),
            id: None,
            method: "__parse_error__".to_string(),
            params: Some(serde_json::json!({ "error": e.to_string() })),
        }),
    }
}

fn write_json_line(writer: &mut impl Write, response: &JsonRpcResponse) {
    if let Ok(json) = serde_json::to_string(response) {
        let _ = writer.write_all(json.as_bytes());
        let _ = writer.write_all(b"\n");
        let _ = writer.flush();
    }
}
