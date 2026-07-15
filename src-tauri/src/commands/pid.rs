use std::time::Instant;

use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use crate::gdb::eval::{evaluate_expression_inner, set_gdb_variable_inner};
use crate::gdb::target::{continue_target_inner, interrupt_target_inner};
use crate::state::GdbProcessState;
use crate::utils::process::check_child_alive;

const MAX_TRANSACTION_WRITES: usize = 16;

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PidWriteRequest {
    pub expression: String,
    pub value: String,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PidWriteTransactionRequest {
    pub writes: Vec<PidWriteRequest>,
    pub timeout_ms: Option<u64>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PidWriteEntryResult {
    pub expression: String,
    pub requested_value: String,
    pub previous_value: Option<String>,
    pub read_back_value: Option<String>,
    pub success: bool,
    pub verified: bool,
    pub rolled_back: bool,
    pub rollback_read_back_value: Option<String>,
    pub error: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PidWriteTransactionResult {
    pub success: bool,
    pub rolled_back: bool,
    pub target_state_before: String,
    pub target_state_after: String,
    pub resumed: bool,
    pub elapsed_ms: u128,
    pub writes: Vec<PidWriteEntryResult>,
    pub error: Option<String>,
}

#[tauri::command]
pub fn pid_write_transaction(
    request: PidWriteTransactionRequest,
    app: AppHandle,
    state: tauri::State<'_, GdbProcessState>,
) -> Result<PidWriteTransactionResult, String> {
    let started = Instant::now();
    validate_request(&request)?;
    let _command_guard = state.command_lock.lock().map_err(|e| e.to_string())?;

    {
        let mut child_guard = state.child.lock().map_err(|e| e.to_string())?;
        if let Some(child) = child_guard.as_mut() {
            if !check_child_alive(child) {
                return Err("GDB is not running".to_string());
            }
        } else {
            return Err("GDB is not running".to_string());
        }
    }

    let target_state_before = state
        .target_state
        .lock()
        .map(|value| value.clone())
        .unwrap_or_else(|_| "unknown".to_string());
    let should_resume = target_state_before == "running";
    let timeout_ms = request.timeout_ms.unwrap_or(2500).clamp(500, 10_000);

    if should_resume {
        interrupt_target_inner(&app, &state, true)?;
    } else if target_state_before != "stopped" {
        return Err(format!(
            "Target state is '{}'; connect and halt the target before writing PID gains",
            target_state_before
        ));
    }

    let mut entries = request
        .writes
        .iter()
        .map(|write| PidWriteEntryResult {
            expression: write.expression.trim().to_string(),
            requested_value: write.value.trim().to_string(),
            previous_value: None,
            read_back_value: None,
            success: false,
            verified: false,
            rolled_back: false,
            rollback_read_back_value: None,
            error: None,
        })
        .collect::<Vec<_>>();

    let mut transaction_error = None;
    let mut write_attempted_count = 0usize;

    // Capture every old value before changing anything. A partial baseline is
    // not enough for a safe rollback, so preflight failure aborts the batch.
    for entry in &mut entries {
        let result =
            evaluate_expression_inner(&entry.expression, timeout_ms, &state, Some(&app), false);
        if result.success {
            entry.previous_value = result.value;
        } else {
            let message = result
                .error
                .unwrap_or_else(|| "Could not read current value".to_string());
            entry.error = Some(message.clone());
            transaction_error = Some(format!(
                "Preflight read failed for '{}': {}",
                entry.expression, message
            ));
            break;
        }
    }

    if transaction_error.is_none() {
        for entry in &mut entries {
            write_attempted_count += 1;
            let (written, _raw, write_error) = set_gdb_variable_inner(
                &entry.expression,
                &entry.requested_value,
                timeout_ms,
                &state,
                Some(&app),
                false,
            );
            if !written {
                let message = write_error.unwrap_or_else(|| "GDB rejected the write".to_string());
                entry.error = Some(message.clone());
                transaction_error = Some(format!(
                    "Write failed for '{}': {}",
                    entry.expression, message
                ));
                break;
            }

            let read_back =
                evaluate_expression_inner(&entry.expression, timeout_ms, &state, Some(&app), false);
            entry.read_back_value = read_back.value.clone();
            entry.verified = read_back.success
                && read_back
                    .value
                    .as_deref()
                    .map(|value| values_equivalent(&entry.requested_value, value))
                    .unwrap_or(false);
            entry.success = entry.verified;

            if !entry.verified {
                let message = read_back.error.unwrap_or_else(|| {
                    format!(
                        "Read-back '{}' does not match requested '{}'",
                        read_back.value.unwrap_or_default(),
                        entry.requested_value
                    )
                });
                entry.error = Some(message.clone());
                transaction_error = Some(format!(
                    "Verification failed for '{}': {}",
                    entry.expression, message
                ));
                break;
            }
        }
    }

    let mut rolled_back = false;
    if transaction_error.is_some() && write_attempted_count > 0 {
        rolled_back = true;
        for entry in entries[..write_attempted_count].iter_mut().rev() {
            let Some(previous) = entry.previous_value.clone() else {
                continue;
            };
            let (restored, _raw, restore_error) = set_gdb_variable_inner(
                &entry.expression,
                &previous,
                timeout_ms,
                &state,
                Some(&app),
                false,
            );
            if !restored {
                let note = restore_error.unwrap_or_else(|| "Rollback write failed".to_string());
                append_error(&mut entry.error, format!("Rollback failed: {}", note));
                continue;
            }
            let verify =
                evaluate_expression_inner(&entry.expression, timeout_ms, &state, Some(&app), false);
            entry.rollback_read_back_value = verify.value.clone();
            entry.rolled_back = verify.success
                && verify
                    .value
                    .as_deref()
                    .map(|value| values_equivalent(&previous, value))
                    .unwrap_or(false);
            if !entry.rolled_back {
                append_error(
                    &mut entry.error,
                    "Rollback could not be verified".to_string(),
                );
            }
        }
    }

    let mut resumed = false;
    if should_resume {
        match continue_target_inner(&app, &state, true) {
            Ok(()) => resumed = true,
            Err(error) => {
                let note = format!("Failed to restore running state: {}", error);
                transaction_error = Some(match transaction_error {
                    Some(current) => format!("{}; {}", current, note),
                    None => note,
                });
            }
        }
    }

    let target_state_after = state
        .target_state
        .lock()
        .map(|value| value.clone())
        .unwrap_or_else(|_| "unknown".to_string());
    let success = transaction_error.is_none() && entries.iter().all(|entry| entry.verified);

    Ok(PidWriteTransactionResult {
        success,
        rolled_back,
        target_state_before,
        target_state_after,
        resumed,
        elapsed_ms: started.elapsed().as_millis(),
        writes: entries,
        error: transaction_error,
    })
}

fn validate_request(request: &PidWriteTransactionRequest) -> Result<(), String> {
    if request.writes.is_empty() {
        return Err("PID write transaction is empty".to_string());
    }
    if request.writes.len() > MAX_TRANSACTION_WRITES {
        return Err(format!(
            "Too many PID writes (max {})",
            MAX_TRANSACTION_WRITES
        ));
    }
    for write in &request.writes {
        let expression = write.expression.trim();
        let value = write.value.trim();
        if expression.is_empty() || value.is_empty() {
            return Err("PID expressions and values cannot be empty".to_string());
        }
        if expression.contains(['\n', '\r']) || value.contains(['\n', '\r']) {
            return Err("PID expressions and values must be single-line".to_string());
        }
        if !parse_numeric(value).is_some() {
            return Err(format!("PID value '{}' is not numeric", value));
        }
    }
    Ok(())
}

fn values_equivalent(expected: &str, actual: &str) -> bool {
    match (parse_numeric(expected), parse_numeric(actual)) {
        (Some(expected), Some(actual)) => {
            let tolerance = 1e-6_f64.max(expected.abs() * 1e-4);
            (expected - actual).abs() <= tolerance
        }
        _ => expected.trim() == actual.trim(),
    }
}

fn parse_numeric(value: &str) -> Option<f64> {
    let trimmed = value.trim();
    let token = trimmed
        .rsplit_once('=')
        .map(|(_, tail)| tail.trim())
        .unwrap_or(trimmed)
        .trim_matches(|ch| ch == '(' || ch == ')');
    if let Some(hex) = token
        .strip_prefix("-0x")
        .or_else(|| token.strip_prefix("-0X"))
    {
        return u64::from_str_radix(hex, 16)
            .ok()
            .map(|value| -(value as f64));
    }
    if let Some(hex) = token
        .strip_prefix("0x")
        .or_else(|| token.strip_prefix("0X"))
    {
        return u64::from_str_radix(hex, 16).ok().map(|value| value as f64);
    }
    token.parse::<f64>().ok()
}

fn append_error(target: &mut Option<String>, note: String) {
    *target = Some(match target.take() {
        Some(current) => format!("{}; {}", current, note),
        None => note,
    });
}

#[cfg(test)]
mod tests {
    use super::{parse_numeric, values_equivalent};

    #[test]
    fn parses_decimal_and_hex_values() {
        assert_eq!(parse_numeric("1.25"), Some(1.25));
        assert_eq!(parse_numeric("0x10"), Some(16.0));
        assert_eq!(parse_numeric("-0x10"), Some(-16.0));
    }

    #[test]
    fn verifies_float_read_back_with_gdb_precision_noise() {
        assert!(values_equivalent("0.1", "0.100000001"));
        assert!(!values_equivalent("0.1", "0.12"));
    }
}
