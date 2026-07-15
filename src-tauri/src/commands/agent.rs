use reqwest::header::{ACCEPT, ACCEPT_ENCODING, USER_AGENT};
use serde::Deserialize;
use serde_json::Value;
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;
use tokio::sync::oneshot;

#[derive(Default)]
pub struct AgentRequestRegistry {
    pending: Mutex<HashMap<String, oneshot::Sender<()>>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentChatCompletionRequest {
    pub endpoint: String,
    pub api_key: String,
    pub body: Value,
    pub timeout_ms: Option<u64>,
    pub request_id: Option<String>,
}

#[tauri::command]
pub async fn agent_chat_completion(
    request: AgentChatCompletionRequest,
    registry: tauri::State<'_, AgentRequestRegistry>,
) -> Result<Value, String> {
    let endpoint = normalize_openai_chat_endpoint(request.endpoint.trim());
    if endpoint.is_empty() {
        return Err("API endpoint is required".to_string());
    }
    let endpoint_lower = endpoint.to_ascii_lowercase();
    if !(endpoint_lower.starts_with("https://") || endpoint_lower.starts_with("http://")) {
        return Err("Only http:// and https:// API endpoints are allowed".to_string());
    }
    if request.api_key.trim().is_empty() {
        return Err("API key is required".to_string());
    }

    let timeout_ms = effective_agent_timeout_ms(request.timeout_ms);
    let client = reqwest::Client::builder()
        .timeout(Duration::from_millis(timeout_ms))
        .no_gzip()
        .no_brotli()
        .no_zstd()
        .no_deflate()
        .http1_only()
        .build()
        .map_err(|e| format!("Failed to create API client: {}", e))?;

    let request_id = request
        .request_id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    let cancel_rx = if let Some(id) = request_id.as_ref() {
        let (cancel_tx, cancel_rx) = oneshot::channel();
        let previous = registry
            .pending
            .lock()
            .map_err(|e| e.to_string())?
            .insert(id.clone(), cancel_tx);
        if let Some(previous) = previous {
            let _ = previous.send(());
        }
        Some(cancel_rx)
    } else {
        None
    };

    let operation = async {
        let response = client
            .post(endpoint)
            .header(ACCEPT, "application/json")
            .header(ACCEPT_ENCODING, "identity")
            .header(USER_AGENT, "OctoLink PID Agent")
            .bearer_auth(request.api_key.trim())
            .json(&request.body)
            .send()
            .await
            .map_err(format_reqwest_error("API request failed", timeout_ms))?;

        let status = response.status();
        let content_encoding = response
            .headers()
            .get(reqwest::header::CONTENT_ENCODING)
            .and_then(|value| value.to_str().ok())
            .unwrap_or("identity")
            .to_string();
        let bytes = response.bytes().await.map_err(|e| {
            if e.is_timeout() {
                format!(
                    "API response timed out while reading the model output after {}s (status {}, content-encoding {}). Increase the Agent API timeout or use a faster model.",
                    timeout_ms / 1000,
                    status.as_u16(),
                    content_encoding,
                )
            } else {
                format!(
                    "Failed to read API response bytes: {} (status {}, content-encoding {})",
                    e,
                    status.as_u16(),
                    content_encoding,
                )
            }
        })?;
        let text = String::from_utf8_lossy(&bytes).to_string();
        if !status.is_success() {
            let body = text.chars().take(1200).collect::<String>();
            return Err(format!(
                "API {} (content-encoding {}): {}",
                status.as_u16(),
                content_encoding,
                if body.trim().is_empty() {
                    "<empty response body>".to_string()
                } else {
                    body
                },
            ));
        }
        serde_json::from_str::<Value>(&text).map_err(|e| {
            format!(
                "API returned non-JSON response: {} (content-encoding {}): {}",
                e,
                content_encoding,
                text.chars().take(600).collect::<String>(),
            )
        })
    };

    let result = if let Some(cancel_rx) = cancel_rx {
        tokio::select! {
            result = operation => result,
            _ = cancel_rx => Err("Agent request cancelled".to_string()),
        }
    } else {
        operation.await
    };

    if let Some(id) = request_id {
        if let Ok(mut pending) = registry.pending.lock() {
            pending.remove(&id);
        }
    }
    result
}

#[tauri::command]
pub fn cancel_agent_request(
    request_id: String,
    registry: tauri::State<'_, AgentRequestRegistry>,
) -> Result<bool, String> {
    let sender = registry
        .pending
        .lock()
        .map_err(|e| e.to_string())?
        .remove(request_id.trim());
    Ok(sender
        .map(|sender| sender.send(()).is_ok())
        .unwrap_or(false))
}

fn effective_agent_timeout_ms(timeout_ms: Option<u64>) -> u64 {
    timeout_ms.unwrap_or(120_000).clamp(120_000, 300_000)
}

fn format_reqwest_error(
    prefix: &'static str,
    timeout_ms: u64,
) -> impl FnOnce(reqwest::Error) -> String {
    move |e| {
        if e.is_timeout() {
            format!(
                "{}: timed out while waiting for the API after {}s",
                prefix,
                timeout_ms / 1000,
            )
        } else {
            format!("{}: {}", prefix, e)
        }
    }
}

fn normalize_openai_chat_endpoint(endpoint: &str) -> String {
    let trimmed = endpoint.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return String::new();
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.ends_with("/chat/completions") {
        return trimmed.to_string();
    }
    if lower.ends_with("/v1") || lower.ends_with("/v2") || lower.ends_with("/openai/v1") {
        return format!("{}/chat/completions", trimmed);
    }
    format!("{}/v1/chat/completions", trimmed)
}

#[cfg(test)]
mod tests {
    use super::{effective_agent_timeout_ms, normalize_openai_chat_endpoint};

    #[test]
    fn normalizes_openai_compatible_base_urls() {
        assert_eq!(
            normalize_openai_chat_endpoint("https://api.deepseek.com"),
            "https://api.deepseek.com/v1/chat/completions"
        );
        assert_eq!(
            normalize_openai_chat_endpoint("https://api.deepseek.com/v1"),
            "https://api.deepseek.com/v1/chat/completions"
        );
        assert_eq!(
            normalize_openai_chat_endpoint("https://relay.example.com/openai/v1"),
            "https://relay.example.com/openai/v1/chat/completions"
        );
        assert_eq!(
            normalize_openai_chat_endpoint("https://api.openai.com/v1/chat/completions"),
            "https://api.openai.com/v1/chat/completions"
        );
    }

    #[test]
    fn uses_llm_sized_agent_timeout() {
        assert_eq!(effective_agent_timeout_ms(None), 120_000);
        assert_eq!(effective_agent_timeout_ms(Some(30_000)), 120_000);
        assert_eq!(effective_agent_timeout_ms(Some(180_000)), 180_000);
        assert_eq!(effective_agent_timeout_ms(Some(600_000)), 300_000);
    }
}
