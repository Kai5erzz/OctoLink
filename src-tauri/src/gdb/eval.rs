use tauri::AppHandle;

use crate::gdb::mi::send_gdb_mi_command_wait;
use crate::state::GdbProcessState;
use crate::types::{BatchEvaluateResult, EvaluateExpressionResult, WatchExpressionResult};
use crate::utils::mi::{escape_mi_string, extract_mi_string_field};
use crate::utils::time::timestamp_ms;

/// Unified expression evaluation — used by both evaluate_expression and read_memory_u32.
/// `emit_debug_log` controls whether to emit [octolink -> gdb] to frontend log.
pub fn evaluate_expression_inner(
    expression: &str,
    timeout_ms: u64,
    state: &GdbProcessState,
    app: Option<&AppHandle>,
    emit_debug_log: bool,
) -> EvaluateExpressionResult {
    let expr = expression.trim();
    if expr.is_empty() {
        return EvaluateExpressionResult {
            expression: String::new(),
            success: false,
            value: None,
            raw_response: String::new(),
            error: Some("Expression is empty".to_string()),
        };
    }

    let escaped = escape_mi_string(expr);
    let command_body = format!("-data-evaluate-expression \"{}\"", escaped);

    let result = send_gdb_mi_command_wait(&command_body, timeout_ms, state, app, emit_debug_log);

    match result {
        Ok((_token, raw)) => {
            if raw.contains("^done") {
                let value = extract_mi_string_field(&raw, "value");
                EvaluateExpressionResult {
                    expression: expr.to_string(),
                    success: true,
                    value,
                    raw_response: raw,
                    error: None,
                }
            } else if raw.contains("^error") {
                let error_msg = extract_mi_string_field(&raw, "msg")
                    .unwrap_or_else(|| "Unknown error".to_string());
                EvaluateExpressionResult {
                    expression: expr.to_string(),
                    success: false,
                    value: None,
                    raw_response: raw,
                    error: Some(error_msg),
                }
            } else {
                EvaluateExpressionResult {
                    expression: expr.to_string(),
                    success: false,
                    value: None,
                    raw_response: raw,
                    error: Some("Unexpected response format".to_string()),
                }
            }
        }
        Err(e) => EvaluateExpressionResult {
            expression: expr.to_string(),
            success: false,
            value: None,
            raw_response: String::new(),
            error: Some(e),
        },
    }
}

/// Internal batch evaluate — caller must hold command_lock.
pub fn batch_evaluate_expressions_inner(
    expressions: &[String],
    timeout_ms: u64,
    state: &GdbProcessState,
    app: Option<&AppHandle>,
) -> BatchEvaluateResult {
    let start = timestamp_ms();
    let mut results = Vec::with_capacity(expressions.len());
    let mut success_count = 0usize;
    let mut error_count = 0usize;

    for expr in expressions {
        let r = evaluate_expression_inner(expr, timeout_ms, state, app, false);
        if r.success {
            success_count += 1;
        } else {
            error_count += 1;
        }
        results.push(WatchExpressionResult {
            expression: r.expression,
            success: r.success,
            value: r.value,
            error: r.error,
            raw_response: r.raw_response,
            timestamp_ms: timestamp_ms(),
        });
    }

    let elapsed = timestamp_ms() - start;

    BatchEvaluateResult {
        results,
        success_count,
        error_count,
        elapsed_ms: elapsed,
    }
}

/// Write a GDB variable via console command. Caller must hold command_lock.
/// Returns (success, raw_response, error_message).
pub fn set_gdb_variable_inner(
    expression: &str,
    value: &str,
    timeout_ms: u64,
    state: &GdbProcessState,
    app: Option<&AppHandle>,
    emit_debug_log: bool,
) -> (bool, String, Option<String>) {
    let expr = expression.trim();
    let val = value.trim();

    if expr.is_empty() {
        return (
            false,
            String::new(),
            Some("Expression is empty".to_string()),
        );
    }
    if val.is_empty() {
        return (false, String::new(), Some("Value is empty".to_string()));
    }
    // Prevent injection: reject newlines
    if expr.contains('\n') || expr.contains('\r') {
        return (
            false,
            String::new(),
            Some("Expression contains newline".to_string()),
        );
    }
    if val.contains('\n') || val.contains('\r') {
        return (
            false,
            String::new(),
            Some("Value contains newline".to_string()),
        );
    }

    let console_cmd = format!("set var {} = {}", expr, val);
    let escaped = escape_mi_string(&console_cmd);
    let command_body = format!("-interpreter-exec console \"{}\"", escaped);

    let result = send_gdb_mi_command_wait(&command_body, timeout_ms, state, app, emit_debug_log);

    match result {
        Ok((_token, raw)) => {
            if raw.contains("^done") {
                (true, raw, None)
            } else if raw.contains("^error") {
                let msg = extract_mi_string_field(&raw, "msg")
                    .unwrap_or_else(|| "Unknown write error".to_string());
                (false, raw, Some(msg))
            } else {
                (false, raw, Some("Unexpected response format".to_string()))
            }
        }
        Err(e) => (false, String::new(), Some(e)),
    }
}
