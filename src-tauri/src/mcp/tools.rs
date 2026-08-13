use std::io::Write;
use std::time::{Duration, SystemTime};

use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use crate::commands::backend::get_backend_status;
use crate::commands::offline_symbols::get_offline_symbol_status_inner;
use crate::commands::openocd::get_openocd_status_inner;
use crate::commands::serial::{
    clear_serial_counters_inner, close_serial_inner, list_serial_ports, open_serial_inner,
};
use crate::gdb::eval::evaluate_expression_inner;
use crate::gdb::mi::{send_gdb_mi_command_no_wait, send_gdb_mi_command_wait};
use crate::gdb::process::get_gdb_status_from_state;
use crate::gdb::target::{
    continue_target_inner, interrupt_target_inner, reset_halt_target_inner, reset_run_target_inner,
    target_state_has_async_confirmation, wait_for_new_running, wait_for_new_stopped,
};
use crate::serial::port::make_serial_status;
use crate::session_control::DebugSessionControlState;
use crate::state::{
    DebugInspectorState, DebugInspectorStateSnapshot, GdbProcessState, OfflineSymbolIndexerState,
    OpenOcdProcessState, SerialPortState, TelemetryCaptureSession, TelemetryHistoryState,
    TelemetrySample, TelemetrySeriesSnapshot,
};
use crate::types::{
    EvaluateExpressionResult, GdbCommandResult, GdbReadSafeResult, ReadMemoryBytesResult,
    SerialOpenRequest, WatchExpressionResult, WriteGdbVariableResult,
};
use crate::utils::mi::{escape_mi_string, extract_mi_string_field};
use crate::utils::process::check_child_alive;
use crate::utils::time::timestamp_ms;

use super::protocol::{McpClientContext, Tool, ToolResult};

// GDB/MI command safety

/// Raw MI is intentionally a narrow read-only escape hatch. Dedicated MCP
/// tools own every operation that can change the target or debugger state.
const ALLOWED_READ_ONLY_MI_COMMANDS: &[&str] = &[
    "-break-list",
    "-data-read-memory-bytes",
    "-gdb-version",
    "-stack-info-frame",
    "-stack-list-frames",
    "-stack-list-locals",
    "-stack-list-variables",
    "-thread-info",
    "-thread-list-ids",
];

fn is_mi_command_safe(command: &str) -> Result<(), String> {
    let trimmed = command.trim();
    if trimmed.is_empty() {
        return Err("Command is empty".to_string());
    }
    if command.contains(['\n', '\r', '\0']) {
        return Err("Raw GDB/MI commands must contain exactly one line.".to_string());
    }
    let lower = trimmed.to_lowercase();
    if ALLOWED_READ_ONLY_MI_COMMANDS
        .iter()
        .any(|allowed| lower == *allowed || lower.starts_with(&format!("{allowed} ")))
    {
        Ok(())
    } else {
        Err("Raw GDB/MI accepts only the documented read-only allowlist. Use a dedicated MCP tool for target control, writes, console commands, or debugger configuration.".to_string())
    }
}

// Helpers

fn extract_string_arg(args: &Value, key: &str) -> Result<String, ToolResult> {
    args.get(key)
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .ok_or_else(|| ToolResult::error(format!("Missing or invalid '{}'", key)))
}

fn extract_opt_u64(args: &Value, key: &str) -> Option<u64> {
    args.get(key).and_then(|v| v.as_u64())
}

fn extract_opt_u32(args: &Value, key: &str) -> Option<u32> {
    args.get(key).and_then(|v| v.as_u64().map(|n| n as u32))
}

fn extract_opt_bool(args: &Value, key: &str) -> Option<bool> {
    args.get(key).and_then(|v| v.as_bool())
}

fn extract_opt_usize(args: &Value, key: &str) -> Option<usize> {
    args.get(key).and_then(|v| v.as_u64().map(|n| n as usize))
}

fn require_confirm(args: &Value, tool_name: &str) -> Result<(), ToolResult> {
    let confirmed = args
        .get("confirm")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    if !confirmed {
        Err(ToolResult::error(format!(
            "This operation requires \"confirm\": true in arguments. Set confirm to true to execute {}.",
            tool_name
        )))
    } else {
        Ok(())
    }
}

fn required_debug_authorization(name: &str, args: &Value) -> Option<&'static str> {
    match name {
        "debug_flow_start" => Some(
            if args
                .get("flow")
                .is_some_and(crate::debug_flow::flow_requires_halt)
            {
                "allow_halt"
            } else {
                "observe_only"
            },
        ),
        "firmware_flash" => Some("allow_flash"),
        "target_reset_halt"
        | "target_reset_run"
        | "debug_recover_stack"
        | "gdb_recover_session"
        | "debug_recover_session" => Some("allow_reset"),
        "target_interrupt"
        | "target_continue"
        | "target_step"
        | "target_next"
        | "target_finish"
        | "write_gdb_variable"
        | "debug_write_and_verify"
        | "debug_run_to_breakpoint"
        | "debug_step_until"
        | "debug_watch_expression_until_changed"
        | "debug_collect_variable_dataset"
        | "gdb_set_breakpoint"
        | "gdb_delete_breakpoint"
        | "telemetry_configure_watch_set"
        | "tuning_write_and_observe"
        | "tuning_step_response" => Some("allow_halt"),
        "gdb_read_expressions_safe"
            if args
                .get("haltIfRunning")
                .and_then(Value::as_bool)
                .unwrap_or(true) =>
        {
            Some("allow_halt")
        }
        _ => None,
    }
}

fn uses_gdb_state_channel(name: &str) -> bool {
    name.starts_with("gdb_")
        || name.starts_with("target_")
        || name.starts_with("debug_")
        || name.starts_with("read_memory_")
        || name.starts_with("write_gdb_")
        || name.starts_with("tuning_")
        || name == "telemetry_configure_watch_set"
}

fn ensure_single_line(value: &str, label: &str) -> Result<(), ToolResult> {
    if value.contains('\n') || value.contains('\r') {
        Err(ToolResult::error(format!("{} must be single-line", label)))
    } else {
        Ok(())
    }
}

/// Normalize a key, label, or query string for fuzzy matching.
///
/// Strips common separators (spaces, underscores, hyphens) and lowercases,
/// so `"mini gimbal pitch error"`, `"miniGimbalPitchError"`, and
/// `"mini_gimbal_pitch_error"` all normalize to `"minigimbalpitcherror"`.
fn normalize_for_match(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            ' ' | '_' | '-' => {}
            _ => out.extend(ch.to_lowercase()),
        }
    }
    out
}

fn json_text(value: Value) -> ToolResult {
    match serde_json::to_string_pretty(&value) {
        Ok(json) => ToolResult::text(json),
        Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
    }
}

fn parse_breakpoint_id(raw: &str) -> Option<String> {
    extract_mi_string_field(raw, "number").or_else(|| extract_mi_string_field(raw, "bkptno"))
}

fn gdb_value_truthy(value: Option<&str>) -> bool {
    let Some(value) = value else {
        return false;
    };
    let trimmed = value.trim().trim_matches('"').trim();
    if trimmed.is_empty() {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    if matches!(
        lower.as_str(),
        "0" | "false" | "no" | "nil" | "null" | "void"
    ) {
        return false;
    }
    if let Some(hex) = lower.strip_prefix("0x") {
        return u64::from_str_radix(hex.trim_matches(|c: char| !c.is_ascii_hexdigit()), 16)
            .map(|v| v != 0)
            .unwrap_or(true);
    }
    if let Ok(v) = lower.parse::<f64>() {
        return v != 0.0;
    }
    true
}

fn telemetry_sample_stats(samples: &[TelemetrySample], generated_at_ms: u128) -> Value {
    let count = samples.len();
    let first_timestamp_ms = samples.first().map(|sample| sample.timestamp_ms);
    let last_timestamp_ms = samples.last().map(|sample| sample.timestamp_ms);
    let duration_ms = first_timestamp_ms
        .zip(last_timestamp_ms)
        .map(|(first, last)| last.saturating_sub(first));
    let age_ms = last_timestamp_ms.map(|last| generated_at_ms.saturating_sub(last));
    let mut numeric_count = 0usize;
    let mut min_value: Option<f64> = None;
    let mut max_value: Option<f64> = None;
    let mut sum = 0.0f64;
    let mut first_value: Option<f64> = None;
    let mut last_value: Option<f64> = None;
    for value in samples.iter().filter_map(|sample| sample.value) {
        if !value.is_finite() {
            continue;
        }
        numeric_count += 1;
        if first_value.is_none() {
            first_value = Some(value);
        }
        last_value = Some(value);
        min_value = Some(min_value.map(|current| current.min(value)).unwrap_or(value));
        max_value = Some(max_value.map(|current| current.max(value)).unwrap_or(value));
        sum += value;
    }
    let sample_rate_hz = duration_ms.and_then(|duration| {
        if duration > 0 && count > 1 {
            Some(((count - 1) as f64) * 1000.0 / duration as f64)
        } else {
            None
        }
    });
    let latest = samples.last();
    json!({
        "count": count,
        "numericCount": numeric_count,
        "textCount": samples.iter().filter(|sample| sample.text.is_some()).count(),
        "firstTimestampMs": first_timestamp_ms,
        "lastTimestampMs": last_timestamp_ms,
        "durationMs": duration_ms,
        "ageMs": age_ms,
        "sampleRateHz": sample_rate_hz,
        "firstValue": first_value,
        "lastValue": last_value,
        "min": min_value,
        "max": max_value,
        "mean": if numeric_count > 0 { Some(sum / numeric_count as f64) } else { None },
        "delta": first_value.zip(last_value).map(|(first, last)| last - first),
        "latestText": latest.and_then(|sample| sample.text.clone()),
        "latestRaw": latest.and_then(|sample| sample.raw.clone()),
    })
}

fn telemetry_series_response(
    series: Vec<TelemetrySeriesSnapshot>,
    generated_at_ms: u128,
    include_samples: bool,
) -> Vec<Value> {
    series
        .into_iter()
        .map(|snapshot| {
            let summary = telemetry_sample_stats(&snapshot.samples, generated_at_ms);
            let semantic_key = telemetry_semantic_key(&snapshot);
            let display_name = telemetry_display_name(&snapshot);
            let unit = telemetry_unit_for_snapshot(&snapshot);
            let profile = if snapshot.source == "stream" {
                default_stream_profile(&snapshot.key)
            } else {
                None
            };
            if include_samples {
                json!({
                    "source": snapshot.source,
                    "key": snapshot.key,
                    "semanticKey": semantic_key,
                    "displayName": display_name,
                    "label": snapshot.label,
                    "unit": unit,
                    "profile": profile,
                    "count": snapshot.count,
                    "summary": summary,
                    "samples": snapshot.samples,
                })
            } else {
                json!({
                    "source": snapshot.source,
                    "key": snapshot.key,
                    "semanticKey": semantic_key,
                    "displayName": display_name,
                    "label": snapshot.label,
                    "unit": unit,
                    "profile": profile,
                    "count": snapshot.count,
                    "summary": summary,
                })
            }
        })
        .collect()
}

fn telemetry_capture_response(
    capture: TelemetryCaptureSession,
    generated_at_ms: u128,
    include_samples: bool,
) -> Value {
    let summary = telemetry_sample_stats(&capture.samples, generated_at_ms);
    if include_samples {
        json!({
            "capture": capture,
            "summary": summary,
        })
    } else {
        json!({
            "capture": {
                "id": capture.id,
                "name": capture.name,
                "source": capture.source,
                "key": capture.key,
                "startCondition": capture.start_condition,
                "stopCondition": capture.stop_condition,
                "maxDurationMs": capture.max_duration_ms,
                "status": capture.status,
                "createdAtMs": capture.created_at_ms,
                "startedAtMs": capture.started_at_ms,
                "stoppedAtMs": capture.stopped_at_ms,
                "stopReason": capture.stop_reason,
                "sampleCount": capture.sample_count,
            },
            "summary": summary,
        })
    }
}

struct StreamBindingEntry {
    key: &'static str,
    semantic: &'static str,
    unit: Option<&'static str>,
    profile: &'static str,
}

/// Table-driven default stream bindings. Add new profiles here.
const STREAM_BINDINGS: &[StreamBindingEntry] = &[
    // mini_gimbal (OctoLite demo), streams 210..222
    StreamBindingEntry {
        key: "stream:210",
        semantic: "mini_gimbal_clock_ms",
        unit: Some("ms"),
        profile: "mini_gimbal",
    },
    StreamBindingEntry {
        key: "stream:211",
        semantic: "mini_gimbal_state",
        unit: None,
        profile: "mini_gimbal",
    },
    StreamBindingEntry {
        key: "stream:212",
        semantic: "mini_gimbal_imu_roll",
        unit: Some("deg"),
        profile: "mini_gimbal",
    },
    StreamBindingEntry {
        key: "stream:213",
        semantic: "mini_gimbal_imu_pitch",
        unit: Some("deg"),
        profile: "mini_gimbal",
    },
    StreamBindingEntry {
        key: "stream:214",
        semantic: "mini_gimbal_imu_yaw",
        unit: Some("deg"),
        profile: "mini_gimbal",
    },
    StreamBindingEntry {
        key: "stream:215",
        semantic: "mini_gimbal_pitch_error_deg",
        unit: Some("deg"),
        profile: "mini_gimbal",
    },
    StreamBindingEntry {
        key: "stream:216",
        semantic: "mini_gimbal_yaw_error_deg",
        unit: Some("deg"),
        profile: "mini_gimbal",
    },
    StreamBindingEntry {
        key: "stream:217",
        semantic: "mini_gimbal_pitch_cmd_rad_s",
        unit: Some("rad/s"),
        profile: "mini_gimbal",
    },
    StreamBindingEntry {
        key: "stream:218",
        semantic: "mini_gimbal_yaw_cmd_rad_s",
        unit: Some("rad/s"),
        profile: "mini_gimbal",
    },
    StreamBindingEntry {
        key: "stream:219",
        semantic: "mini_gimbal_pitch_cmd_rpm",
        unit: Some("rpm"),
        profile: "mini_gimbal",
    },
    StreamBindingEntry {
        key: "stream:220",
        semantic: "mini_gimbal_yaw_cmd_rpm",
        unit: Some("rpm"),
        profile: "mini_gimbal",
    },
    StreamBindingEntry {
        key: "stream:221",
        semantic: "mini_gimbal_imu_rx_count",
        unit: None,
        profile: "mini_gimbal",
    },
    StreamBindingEntry {
        key: "stream:222",
        semantic: "mini_gimbal_last_status",
        unit: None,
        profile: "mini_gimbal",
    },
    // test_jc_driver, streams 230..248
    StreamBindingEntry {
        key: "stream:230",
        semantic: "test_jc_driver_state",
        unit: None,
        profile: "test_jc_driver",
    },
    StreamBindingEntry {
        key: "stream:231",
        semantic: "test_jc_driver_active_motor_id",
        unit: None,
        profile: "test_jc_driver",
    },
    StreamBindingEntry {
        key: "stream:232",
        semantic: "test_jc_driver_active_model",
        unit: None,
        profile: "test_jc_driver",
    },
    StreamBindingEntry {
        key: "stream:233",
        semantic: "test_jc_driver_active_role",
        unit: None,
        profile: "test_jc_driver",
    },
    StreamBindingEntry {
        key: "stream:234",
        semantic: "test_jc_driver_step_index",
        unit: None,
        profile: "test_jc_driver",
    },
    StreamBindingEntry {
        key: "stream:235",
        semantic: "test_jc_driver_commanded_torque_nm",
        unit: Some("Nm"),
        profile: "test_jc_driver",
    },
    StreamBindingEntry {
        key: "stream:236",
        semantic: "test_jc_driver_commanded_speed_rpm",
        unit: Some("rpm"),
        profile: "test_jc_driver",
    },
    StreamBindingEntry {
        key: "stream:237",
        semantic: "test_jc_driver_commanded_position_deg",
        unit: Some("deg"),
        profile: "test_jc_driver",
    },
    StreamBindingEntry {
        key: "stream:238",
        semantic: "test_jc_driver_voltage_v",
        unit: Some("V"),
        profile: "test_jc_driver",
    },
    StreamBindingEntry {
        key: "stream:239",
        semantic: "test_jc_driver_bus_current_a",
        unit: Some("A"),
        profile: "test_jc_driver",
    },
    StreamBindingEntry {
        key: "stream:240",
        semantic: "test_jc_driver_speed_feedback_rpm",
        unit: Some("rpm"),
        profile: "test_jc_driver",
    },
    StreamBindingEntry {
        key: "stream:241",
        semantic: "test_jc_driver_position_feedback_deg",
        unit: Some("deg"),
        profile: "test_jc_driver",
    },
    StreamBindingEntry {
        key: "stream:242",
        semantic: "test_jc_driver_drv_temp_c",
        unit: Some("C"),
        profile: "test_jc_driver",
    },
    StreamBindingEntry {
        key: "stream:243",
        semantic: "test_jc_driver_mot_temp_c",
        unit: Some("C"),
        profile: "test_jc_driver",
    },
    StreamBindingEntry {
        key: "stream:244",
        semantic: "test_jc_driver_error_code",
        unit: None,
        profile: "test_jc_driver",
    },
    StreamBindingEntry {
        key: "stream:245",
        semantic: "test_jc_driver_tx_count",
        unit: None,
        profile: "test_jc_driver",
    },
    StreamBindingEntry {
        key: "stream:246",
        semantic: "test_jc_driver_rx_count",
        unit: None,
        profile: "test_jc_driver",
    },
    StreamBindingEntry {
        key: "stream:247",
        semantic: "test_jc_driver_timeout_count",
        unit: None,
        profile: "test_jc_driver",
    },
    StreamBindingEntry {
        key: "stream:248",
        semantic: "test_jc_driver_last_status",
        unit: None,
        profile: "test_jc_driver",
    },
];

fn default_stream_binding(key: &str) -> Option<(&'static str, Option<&'static str>)> {
    STREAM_BINDINGS
        .iter()
        .find(|entry| entry.key == key)
        .map(|entry| (entry.semantic, entry.unit))
}

fn default_stream_profile(key: &str) -> Option<&'static str> {
    STREAM_BINDINGS
        .iter()
        .find(|entry| entry.key == key)
        .map(|entry| entry.profile)
}

fn default_semantic_key(source: &str, key: &str) -> Option<&'static str> {
    match source {
        "stream" => default_stream_binding(key).map(|(name, _unit)| name),
        _ => None,
    }
}

fn default_semantic_unit(source: &str, key: &str) -> Option<&'static str> {
    match source {
        "stream" => default_stream_binding(key).and_then(|(_name, unit)| unit),
        _ => None,
    }
}

fn query_terms(query: &str) -> Vec<String> {
    query
        .split(|ch: char| !ch.is_ascii_alphanumeric())
        .map(normalize_for_match)
        .filter(|term| term.len() >= 2)
        .collect()
}

fn telemetry_search_blob(
    snapshot: &TelemetrySeriesSnapshot,
    semantic: Option<&str>,
    display: &str,
) -> String {
    let mut blob = format!(
        "{} {} {} {}",
        snapshot.key,
        snapshot.label.as_deref().unwrap_or(""),
        semantic.unwrap_or(""),
        display
    );
    let normalized = normalize_for_match(&blob);
    if normalized.contains("drv") {
        blob.push_str(" driver");
    }
    if normalized.contains("mot") {
        blob.push_str(" motor");
    }
    if normalized.contains("temp") {
        blob.push_str(" temperature");
    }
    if normalized.contains("cmd") || normalized.contains("commanded") {
        blob.push_str(" cmd command commanded");
    }
    if normalized.contains("tx") {
        blob.push_str(" transmit transmitted");
    }
    if normalized.contains("rx") {
        blob.push_str(" receive received");
    }
    normalize_for_match(&blob)
}

fn clean_semantic_label(label: Option<&str>, source: &str, key: &str) -> Option<String> {
    let label = label?.trim();
    if label.is_empty() || label == key {
        return None;
    }
    let first = label.split_whitespace().next().unwrap_or(label).trim();
    if first.is_empty()
        || first == key
        || first.eq_ignore_ascii_case("raw")
        || first.starts_with("var_")
        || first.starts_with("stream:")
    {
        return None;
    }
    if source == "stream" || source == "gdb" {
        Some(first.to_string())
    } else {
        None
    }
}

fn telemetry_semantic_key(snapshot: &TelemetrySeriesSnapshot) -> Option<String> {
    default_semantic_key(&snapshot.source, &snapshot.key)
        .map(ToString::to_string)
        .or_else(|| {
            clean_semantic_label(snapshot.label.as_deref(), &snapshot.source, &snapshot.key)
        })
}

fn telemetry_display_name(snapshot: &TelemetrySeriesSnapshot) -> String {
    telemetry_semantic_key(snapshot)
        .or_else(|| snapshot.label.clone())
        .unwrap_or_else(|| snapshot.key.clone())
}

fn telemetry_unit_for_name(name: &str) -> Option<&'static str> {
    let n = normalize_for_match(name);
    if n.contains("rpm") {
        Some("rpm")
    } else if n.contains("rads") || n.contains("radps") || n.contains("radpersec") {
        Some("rad/s")
    } else if n.contains("clockms") || n.contains("timems") || n.ends_with("ms") {
        Some("ms")
    } else if n.contains("yaw")
        || n.contains("pitch")
        || n.contains("roll")
        || n.contains("angle")
        || n.contains("deg")
    {
        Some("deg")
    } else if n.contains("gyro") || n.contains("rate") || n.contains("speed") {
        Some("deg/s")
    } else if n.contains("current") || n.contains("amp") {
        Some("A")
    } else if n.contains("volt") || n.contains("vbus") {
        Some("V")
    } else {
        None
    }
}

fn telemetry_unit_for_snapshot(snapshot: &TelemetrySeriesSnapshot) -> Option<&'static str> {
    default_semantic_unit(&snapshot.source, &snapshot.key)
        .or_else(|| telemetry_unit_for_name(&telemetry_display_name(snapshot)))
}

pub(crate) fn telemetry_export_mapping(
    source: &str,
    key: &str,
    label: Option<&str>,
) -> (Option<String>, Option<String>) {
    let semantic = default_semantic_key(source, key)
        .map(str::to_string)
        .or_else(|| clean_semantic_label(label, source, key));
    let display = semantic.as_deref().or(label).unwrap_or(key);
    let unit = default_semantic_unit(source, key)
        .or_else(|| telemetry_unit_for_name(display))
        .map(str::to_string);
    (semantic, unit)
}

fn telemetry_query_score(
    snapshot: &TelemetrySeriesSnapshot,
    query: Option<&str>,
) -> (i32, Vec<String>) {
    let generated_at_ms = timestamp_ms();
    let mut score = 0i32;
    let mut reasons = Vec::new();
    let display = telemetry_display_name(snapshot);
    let semantic = telemetry_semantic_key(snapshot);
    let unit = telemetry_unit_for_snapshot(snapshot);

    if let Some(last_ts) = snapshot.samples.last().map(|s| s.timestamp_ms) {
        let age_ms = generated_at_ms.saturating_sub(last_ts);
        if age_ms < 1000 {
            score += 100;
            reasons.push("very fresh (<1s)".to_string());
        } else if age_ms < 5000 {
            score += 50;
            reasons.push("recent (<5s)".to_string());
        } else if age_ms < 10000 {
            score += 20;
            reasons.push("within window".to_string());
        }
    }

    let count = snapshot.samples.len();
    if count > 100 {
        score += 30;
        reasons.push(format!("{} samples - high density", count));
    } else if count > 10 {
        score += 15;
        reasons.push(format!("{} samples", count));
    } else {
        reasons.push(format!("{} samples - sparse", count));
    }

    let duration_ms = snapshot
        .samples
        .first()
        .zip(snapshot.samples.last())
        .map(|(f, l)| l.timestamp_ms.saturating_sub(f.timestamp_ms));
    let rate = duration_ms.and_then(|d| {
        if d > 0 && count > 1 {
            Some((count - 1) as f64 * 1000.0 / d as f64)
        } else {
            None
        }
    });
    if let Some(rate) = rate {
        if rate >= 10.0 {
            score += 25;
            reasons.push(format!("~{:.0} Hz - high rate", rate));
        } else if rate >= 1.0 {
            score += 10;
            reasons.push(format!("~{:.1} Hz", rate));
        }
    }

    if let Some(q) = query {
        let q_norm = normalize_for_match(q);
        let terms = query_terms(q);
        let key_norm = normalize_for_match(&snapshot.key);
        let label_norm = snapshot.label.as_deref().map(normalize_for_match);
        let semantic_norm = semantic.as_deref().map(normalize_for_match);
        let display_norm = normalize_for_match(&display);
        let blob_norm = telemetry_search_blob(snapshot, semantic.as_deref(), &display);
        if key_norm == q_norm
            || semantic_norm.as_deref() == Some(q_norm.as_str())
            || display_norm == q_norm
        {
            score += 240;
            reasons.push("exact semantic/key match".to_string());
        } else if semantic_norm
            .as_deref()
            .map(|value| value.contains(&q_norm) || q_norm.contains(value))
            .unwrap_or(false)
        {
            score += 180;
            reasons.push("semantic name matches query".to_string());
        } else if key_norm.contains(&q_norm) || q_norm.contains(&key_norm) {
            score += 120;
            reasons.push("raw key matches query".to_string());
        } else if display_norm.contains(&q_norm) || q_norm.contains(&display_norm) {
            score += 100;
            reasons.push("display name matches query".to_string());
        } else if label_norm
            .as_deref()
            .map(|value| value.contains(&q_norm))
            .unwrap_or(false)
        {
            score += 80;
            reasons.push("label contains query".to_string());
        }

        if !terms.is_empty() {
            let matched_terms = terms
                .iter()
                .filter(|term| blob_norm.contains(term.as_str()))
                .count();
            if matched_terms == terms.len() {
                score += 220;
                reasons.push(format!("all query terms matched ({})", terms.join(", ")));
            } else if matched_terms > 0 {
                score += (matched_terms as i32) * 35;
                reasons.push(format!("{} query term(s) matched", matched_terms));
            }
        }

        if let Some(semantic_norm) = semantic_norm.as_deref() {
            if (q_norm.contains("driver") || q_norm.contains("drv"))
                && semantic_norm.contains("drv")
            {
                score += 90;
                reasons.push("driver/drv abbreviation match".to_string());
            }
            if (q_norm.contains("motor") || q_norm.contains("mot")) && semantic_norm.contains("mot")
            {
                score += 90;
                reasons.push("motor/mot abbreviation match".to_string());
            }
        }
    }

    if let Some(unit) = unit {
        reasons.push(format!("unit inferred as {}", unit));
    }
    if let Some(v) = snapshot.samples.last().and_then(|s| s.value) {
        reasons.push(format!("latest value: {:.4}", v));
    }
    (score, reasons)
}

fn telemetry_candidate_value(
    snapshot: TelemetrySeriesSnapshot,
    generated_at_ms: u128,
    score: i32,
    reasons: Vec<String>,
    include_samples: bool,
) -> Value {
    let summary = telemetry_sample_stats(&snapshot.samples, generated_at_ms);
    let semantic_key = telemetry_semantic_key(&snapshot);
    let display_name = telemetry_display_name(&snapshot);
    let unit = telemetry_unit_for_snapshot(&snapshot);
    let profile = if snapshot.source == "stream" {
        default_stream_profile(&snapshot.key)
    } else {
        None
    };
    let samples = if include_samples {
        json!(snapshot.samples)
    } else {
        Value::Null
    };
    json!({
        "source": snapshot.source,
        "key": snapshot.key,
        "semanticKey": semantic_key,
        "displayName": display_name,
        "label": snapshot.label,
        "unit": unit,
        "profile": profile,
        "score": score,
        "reason": reasons.join("; "),
        "summary": summary,
        "count": snapshot.count,
        "samples": samples,
    })
}

fn find_telemetry_candidates(
    telemetry: &TelemetryHistoryState,
    source: Option<&str>,
    query: Option<&str>,
    since_ms: Option<u128>,
    limit_per_series: usize,
    max_series: usize,
) -> Vec<(i32, Vec<String>, TelemetrySeriesSnapshot)> {
    let normalized_query = query.map(normalize_for_match);
    let mut scored: Vec<_> = telemetry
        .get_history(source, None, since_ms, limit_per_series)
        .into_iter()
        .map(|snapshot| {
            let (score, reasons) = telemetry_query_score(&snapshot, query);
            (score, reasons, snapshot)
        })
        .collect();
    scored.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| {
                let a_ts = a.2.samples.last().map(|s| s.timestamp_ms).unwrap_or(0);
                let b_ts = b.2.samples.last().map(|s| s.timestamp_ms).unwrap_or(0);
                b_ts.cmp(&a_ts)
            })
            .then(a.2.source.cmp(&b.2.source))
            .then(a.2.key.cmp(&b.2.key))
    });
    if let Some(q) = normalized_query.as_deref() {
        scored.retain(|(score, _reasons, snapshot)| {
            *score > 0
                || normalize_for_match(&snapshot.key).contains(q)
                || snapshot
                    .label
                    .as_deref()
                    .map(|label| normalize_for_match(label).contains(q))
                    .unwrap_or(false)
                || telemetry_semantic_key(snapshot)
                    .as_deref()
                    .map(|key| normalize_for_match(key).contains(q))
                    .unwrap_or(false)
        });
    }
    scored.truncate(max_series);
    scored
}

fn telemetry_selector_exactness(selector: &str, snapshot: &TelemetrySeriesSnapshot) -> bool {
    let query = normalize_for_match(selector);
    if query.is_empty() {
        return false;
    }
    normalize_for_match(&snapshot.key) == query
        || telemetry_semantic_key(snapshot)
            .as_deref()
            .map(|key| normalize_for_match(key) == query)
            .unwrap_or(false)
        || normalize_for_match(&telemetry_display_name(snapshot)) == query
}

fn looks_like_exact_telemetry_selector(selector: &str) -> bool {
    let trimmed = selector.trim();
    trimmed.starts_with("stream:")
        || trimmed.starts_with("gdb:")
        || trimmed.contains('_')
        || trimmed.contains("::")
        || trimmed.contains("->")
        || trimmed.contains('.')
}

fn resolve_telemetry_key(
    telemetry: &TelemetryHistoryState,
    source: Option<&str>,
    key_or_query: Option<&str>,
    since_ms: Option<u128>,
) -> Option<TelemetrySeriesSnapshot> {
    let selector = key_or_query.map(str::trim).filter(|s| !s.is_empty());
    let exact = telemetry.get_history(source, selector, since_ms, 5000);
    if let Some(first) = exact.into_iter().next() {
        return Some(first);
    }
    let candidates = find_telemetry_candidates(telemetry, source, selector, since_ms, 5000, 8);
    if let Some(selector) = selector {
        if looks_like_exact_telemetry_selector(selector) {
            return candidates
                .into_iter()
                .map(|(_, _, snapshot)| snapshot)
                .find(|snapshot| telemetry_selector_exactness(selector, snapshot));
        }
    }
    candidates
        .into_iter()
        .next()
        .map(|(_score, _reasons, snapshot)| snapshot)
}

fn numeric_samples(samples: &[TelemetrySample]) -> Vec<(u128, f64)> {
    samples
        .iter()
        .filter_map(|sample| sample.value.map(|value| (sample.timestamp_ms, value)))
        .filter(|(_, value)| value.is_finite())
        .collect()
}

fn tuning_metrics(samples: &[TelemetrySample], target: Option<f64>) -> Value {
    let values = numeric_samples(samples);
    if values.is_empty() {
        return json!({
            "sampleCount": 0,
            "usable": false,
            "message": "No numeric telemetry samples available"
        });
    }
    let sample_count = values.len();
    let first_ts = values.first().map(|v| v.0).unwrap_or(0);
    let last_ts = values.last().map(|v| v.0).unwrap_or(first_ts);
    let duration_ms = last_ts.saturating_sub(first_ts);
    let first_value = values.first().map(|v| v.1).unwrap_or(0.0);
    let last_value = values.last().map(|v| v.1).unwrap_or(first_value);
    let min_value = values.iter().map(|(_, v)| *v).fold(f64::INFINITY, f64::min);
    let max_value = values
        .iter()
        .map(|(_, v)| *v)
        .fold(f64::NEG_INFINITY, f64::max);
    let mean = values.iter().map(|(_, v)| *v).sum::<f64>() / sample_count as f64;
    let tail_start = sample_count.saturating_sub((sample_count / 5).max(1));
    let tail = &values[tail_start..];
    let tail_mean = tail.iter().map(|(_, v)| *v).sum::<f64>() / tail.len() as f64;
    let tail_variance = tail
        .iter()
        .map(|(_, v)| {
            let d = *v - tail_mean;
            d * d
        })
        .sum::<f64>()
        / tail.len() as f64;
    let tail_stddev = tail_variance.sqrt();
    let reference = target.unwrap_or(tail_mean);
    let steady_state_error = tail_mean - reference;
    let overshoot = if reference >= first_value {
        (max_value - reference).max(0.0)
    } else {
        (reference - min_value).max(0.0)
    };
    let tolerance = (reference.abs() * 0.02).max(0.01);
    let response_time_ms = values
        .iter()
        .find(|(_, value)| (*value - reference).abs() <= tolerance)
        .map(|(ts, _)| ts.saturating_sub(first_ts));
    let mut sign_crossings = 0usize;
    let mut last_sign = 0i8;
    for (_, value) in &values {
        let diff = *value - reference;
        let sign = if diff > tolerance {
            1
        } else if diff < -tolerance {
            -1
        } else {
            0
        };
        if sign != 0 && last_sign != 0 && sign != last_sign {
            sign_crossings += 1;
        }
        if sign != 0 {
            last_sign = sign;
        }
    }
    let mut peak_count = 0usize;
    for window in values.windows(3) {
        let a = window[0].1;
        let b = window[1].1;
        let c = window[2].1;
        if (b > a && b > c) || (b < a && b < c) {
            peak_count += 1;
        }
    }
    let oscillation_trend = if sign_crossings >= 4 || peak_count >= 8 {
        "oscillating"
    } else if tail_stddev > (max_value - min_value).abs() * 0.15 {
        "settling_noise"
    } else {
        "stable_or_settling"
    };
    json!({
        "sampleCount": sample_count,
        "usable": true,
        "durationMs": duration_ms,
        "firstValue": first_value,
        "lastValue": last_value,
        "min": min_value,
        "max": max_value,
        "mean": mean,
        "tailMean": tail_mean,
        "tailStddev": tail_stddev,
        "target": target,
        "reference": reference,
        "overshoot": overshoot,
        "steadyStateError": steady_state_error,
        "responseTimeMs": response_time_ms,
        "signCrossings": sign_crossings,
        "peakCount": peak_count,
        "oscillationTrend": oscillation_trend,
    })
}

fn infer_tuning_selector(text: &str) -> Option<&'static str> {
    let n = normalize_for_match(text);
    let is_yaw = n.contains("yaw");
    let is_pitch = n.contains("pitch");
    let is_cmd = n.contains("cmd") || n.contains("rpm") || n.contains("output");
    let is_error = n.contains("error") || n.contains("err");
    let is_gain = n.contains("kp")
        || n.contains("ki")
        || n.contains("kd")
        || n.contains("gain")
        || n.contains("pid");
    match (is_yaw, is_pitch, is_cmd, is_error, is_gain) {
        (true, _, true, _, _) => Some("mini_gimbal_yaw_cmd_rpm"),
        (_, true, true, _, _) => Some("mini_gimbal_pitch_cmd_rpm"),
        (true, _, _, true, _) => Some("mini_gimbal_yaw_error_deg"),
        (_, true, _, true, _) => Some("mini_gimbal_pitch_error_deg"),
        (true, _, _, _, true) => Some("mini_gimbal_yaw_error_deg"),
        (_, true, _, _, true) => Some("mini_gimbal_pitch_error_deg"),
        (true, _, _, _, _) => Some("mini_gimbal_imu_yaw"),
        (_, true, _, _, _) => Some("mini_gimbal_imu_pitch"),
        _ => None,
    }
}

fn metric_f64(metrics: &Value, key: &str) -> Option<f64> {
    metrics
        .get(key)
        .and_then(|v| v.as_f64())
        .filter(|v| v.is_finite())
}

fn metric_str<'a>(metrics: &'a Value, key: &str) -> Option<&'a str> {
    metrics
        .get(key)
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
}

fn tuning_trend_tags(metrics: &Value) -> Vec<String> {
    if !metrics
        .get("usable")
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
    {
        return vec!["no_numeric_samples".to_string()];
    }
    let mut tags = Vec::new();
    let oscillation = metric_str(metrics, "oscillationTrend").unwrap_or("unknown");
    tags.push(oscillation.to_string());
    if let Some(overshoot) = metric_f64(metrics, "overshoot") {
        if overshoot.abs() > 1.0 {
            tags.push("overshoot_visible".to_string());
        }
    }
    if let Some(error) = metric_f64(metrics, "steadyStateError") {
        if error.abs() > 1.0 {
            tags.push("steady_error_visible".to_string());
        }
    }
    if let Some(response_ms) = metric_f64(metrics, "responseTimeMs") {
        if response_ms > 3000.0 {
            tags.push("slow_response".to_string());
        } else {
            tags.push("responsive".to_string());
        }
    }
    tags
}

fn telemetry_window_has_numeric_samples(samples: &[TelemetrySample]) -> bool {
    samples
        .iter()
        .any(|sample| sample.value.is_some_and(f64::is_finite))
}

fn is_expected_confirmation_rejection(event: &crate::state::InspectorTimelineEntry) -> bool {
    if event.success {
        return false;
    }
    let text = format!(
        "{} {}",
        event.summary,
        event.detail.as_deref().unwrap_or_default()
    )
    .to_ascii_lowercase();
    text.contains("requires \"confirm\": true")
        || text.contains("requires confirm:true")
        || text.contains("requires confirm: true")
        || text.contains("confirm must be true")
}

fn tuning_improvement(before: &Value, after: &Value) -> Option<bool> {
    if !before
        .get("usable")
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
        || !after
            .get("usable")
            .and_then(|v| v.as_bool())
            .unwrap_or(false)
    {
        return None;
    }
    let before_std = metric_f64(before, "tailStddev")?;
    let after_std = metric_f64(after, "tailStddev")?;
    let before_err = metric_f64(before, "steadyStateError").unwrap_or(0.0).abs();
    let after_err = metric_f64(after, "steadyStateError").unwrap_or(0.0).abs();
    Some(after_std <= before_std * 1.05 && after_err <= before_err.max(0.01) * 1.10)
}

fn tuning_recommended_action(metrics: &Value, improved: Option<bool>) -> String {
    if improved == Some(true) {
        return "The after window looks at least as stable as before; keep observing steady-state error before increasing gains again.".to_string();
    }
    if improved == Some(false) {
        return "The after window looks worse; consider reverting the write or reducing the related gain.".to_string();
    }
    match metric_str(metrics, "oscillationTrend").unwrap_or("unknown") {
        "oscillating" => "Oscillation is visible; reduce gain or add damping before increasing response speed.".to_string(),
        "settling_noise" => "Response is noisy while settling; collect a longer window or reduce aggressive gain changes.".to_string(),
        _ => {
            if metric_f64(metrics, "responseTimeMs").unwrap_or(0.0) > 3000.0 {
                "Response looks stable but slow; a small gain increase may be reasonable.".to_string()
            } else {
                "Response looks stable enough; compare before/after windows before the next tuning step.".to_string()
            }
        }
    }
}

fn tuning_natural_summary(series_name: &str, metrics: &Value, improved: Option<bool>) -> String {
    if !metrics
        .get("usable")
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
    {
        return format!(
            "{} did not produce usable numeric telemetry samples.",
            series_name
        );
    }
    let samples = metrics
        .get("sampleCount")
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    let duration = metrics
        .get("durationMs")
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    let oscillation = metric_str(metrics, "oscillationTrend").unwrap_or("unknown");
    let tail_mean = metric_f64(metrics, "tailMean").unwrap_or(0.0);
    let tail_std = metric_f64(metrics, "tailStddev").unwrap_or(0.0);
    let error = metric_f64(metrics, "steadyStateError").unwrap_or(0.0);
    let improved_text = match improved {
        Some(true) => "The after window looks improved or stable.",
        Some(false) => "The after window looks worse than before.",
        None => "No before/after improvement decision was made.",
    };
    format!(
        "{} observed {} samples over {} ms. Trend={}, tailMean={:.4}, tailStddev={:.4}, steadyStateError={:.4}. {}",
        series_name, samples, duration, oscillation, tail_mean, tail_std, error, improved_text
    )
}

pub fn mcp_permission_policy_value() -> Value {
    let readonly = [
        "workspace_get_active_config",
        "debug_preflight",
        "firmware_image_identity",
        "debug_job_get",
        "debug_job_list",
        "debug_flow_validate",
        "debug_flow_get",
        "telemetry_watch_set_status",
        "telemetry_capture_export",
        "get_backend_status",
        "get_openocd_status",
        "get_gdb_status",
        "get_debug_context",
        "get_serial_status",
        "list_serial_ports",
        "get_offline_symbol_status",
        "gdb_evaluate_expression",
        "gdb_evaluate_expressions",
        "read_memory_u32",
        "read_memory_bytes",
        "gdb_list_breakpoints",
        "debug_get_session_state",
        "debug_list_variables",
        "debug_inspect_variable",
        "debug_diagnose_session",
        "get_mcp_session_health",
        "get_mcp_permission_policy",
        "debug_get_source_context",
        "debug_export_session_report",
        "debug_get_session_timeline",
        "debug_get_breakpoint_hits",
        "debug_get_variable_history",
        "telemetry_find_series",
        "telemetry_suggest_series",
        "telemetry_list_series",
        "telemetry_get_history",
        "telemetry_start_capture",
        "telemetry_get_capture",
        "telemetry_list_captures",
        "telemetry_stop_capture",
        "tuning_compare_before_after",
    ];
    let may_halt_without_confirm = [
        "target_interrupt",
        "gdb_read_expressions_safe",
        "telemetry_configure_watch_set",
    ];
    let may_halt = [
        "debug_flow_start",
        "target_continue",
        "target_step",
        "target_next",
        "target_finish",
        "gdb_set_breakpoint",
        "gdb_delete_breakpoint",
        "debug_run_to_breakpoint",
        "debug_step_until",
        "debug_watch_expression_until_changed",
        "debug_collect_variable_dataset",
    ];
    let write_variable = [
        "write_gdb_variable",
        "debug_write_and_verify",
        "tuning_write_and_observe",
        "tuning_step_response",
    ];
    let reset_target = [
        "target_reset_halt",
        "target_reset_run",
        "gdb_recover_session",
        "debug_recover_session",
        "debug_recover_stack",
    ];
    let lease_control = ["debug_session_takeover", "release_debug_lease"];
    let flow_control = ["debug_flow_cancel"];
    let flash = ["firmware_flash"];
    let serial_tx = [
        "serial_open",
        "serial_close",
        "serial_write",
        "serial_clear_counters",
    ];
    let mut tools = Vec::new();
    for (level, confirm, names) in [
        ("readonly", false, readonly.as_slice()),
        ("may_halt", false, may_halt_without_confirm.as_slice()),
        ("may_halt", true, may_halt.as_slice()),
        ("write_variable", true, write_variable.as_slice()),
        ("reset_target", true, reset_target.as_slice()),
        ("lease_control", true, lease_control.as_slice()),
        ("flow_control", true, flow_control.as_slice()),
        ("flash", true, flash.as_slice()),
        ("serial_tx", true, serial_tx.as_slice()),
    ] {
        for name in names {
            tools.push(json!({
                "tool": name,
                "name": name,
                "permissionLevel": level,
                "level": level,
                "requiresConfirm": confirm,
                "confirmRequired": confirm,
            }));
        }
    }
    json!({
        "mode": "confirm_required",
        "levels": ["readonly", "may_halt", "write_variable", "reset_target", "lease_control", "flow_control", "flash", "serial_tx"],
        "rules": [
            "readonly tools may run without confirm:true",
            "MCP calls that alter SWD or target state also require a connection-bound debug lease; cancelling an already-authorized flow only requires flow ownership",
            "gdb_read_expressions_safe requires allow_halt when haltIfRunning is true (the default)",
            "target motion, writes, reset, recovery, flash, and serial TX require confirm:true",
            "untracked OpenOCD/VS Code port owners are reported and never killed automatically"
        ],
        "tools": tools,
    })
}

pub fn mcp_session_health_value(app: &AppHandle) -> Value {
    let gdb_state = app.state::<GdbProcessState>();
    let openocd_state = app.state::<OpenOcdProcessState>();
    let serial_state = app.state::<SerialPortState>();
    let inspector = app.state::<DebugInspectorState>();
    let telemetry = app.state::<TelemetryHistoryState>();
    let gdb = get_gdb_status_from_state(&gdb_state);
    let openocd = get_openocd_status_inner(&openocd_state);
    let serial = make_serial_status(&serial_state);
    let mcp = crate::mcp::get_mcp_status();
    let snapshot = inspector.snapshot();
    let generated_at_ms = timestamp_ms();
    let recent_telemetry_series_count = telemetry
        .get_history(None, None, Some(generated_at_ms.saturating_sub(10_000)), 1)
        .len();
    let recent_errors: Vec<_> = snapshot
        .timeline
        .iter()
        .rev()
        .filter(|event| !event.success && !is_expected_confirmation_rejection(event))
        .take(20)
        .collect();
    let timeout_count = recent_errors
        .iter()
        .filter(|event| {
            let text = format!(
                "{} {}",
                event.summary,
                event.detail.clone().unwrap_or_default()
            )
            .to_lowercase();
            text.contains("timeout") || text.contains("timed out")
        })
        .count();
    let wedged_hint = timeout_count >= 2
        || recent_errors.iter().any(|event| {
            let text = format!(
                "{} {}",
                event.summary,
                event.detail.clone().unwrap_or_default()
            )
            .to_lowercase();
            text.contains("wedged") || text.contains("unresponsive")
        });
    let recent_halt_failure = recent_errors.iter().any(|event| {
        let text = format!(
            "{} {} {}",
            event.tool_name,
            event.summary,
            event.detail.clone().unwrap_or_default()
        )
        .to_lowercase();
        (text.contains("interrupt") || text.contains("halt")) && text.contains("timeout")
    });
    let severe_openocd_error = openocd.last_error.as_deref().is_some_and(|error| {
        let error = error.to_lowercase();
        [
            "context restore failed",
            "aborting resume",
            "target not halted",
            "unable to halt",
            "target failure",
        ]
        .iter()
        .any(|needle| error.contains(needle))
    });
    let gdb_likely_wedged = wedged_hint || recent_halt_failure || severe_openocd_error;

    // Health is strictly observational. Target state comes only from the last
    // GDB async execution record; this path must never issue a GDB command.
    let gdb_response = gdb;
    let target_state_current = gdb_state
        .target_state
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    let target_state_source = gdb_state
        .target_state_source
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    let target_state_updated_at_ms = *gdb_state
        .target_state_updated_at_ms
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let stopped_confirmed =
        target_state_has_async_confirmation(&gdb_state, "stopped", "gdb_async_stopped");
    let running_confirmed =
        target_state_has_async_confirmation(&gdb_state, "running", "gdb_async_running");

    let health = if !openocd.running || !openocd.gdb_server_ready {
        "needs_openocd"
    } else if !gdb_response.running || !gdb_response.connected_to_target {
        "needs_gdb"
    } else if gdb_likely_wedged {
        "wedged"
    } else if running_confirmed {
        "target_running_limited"
    } else if !stopped_confirmed || timeout_count > 0 {
        "degraded"
    } else {
        "ready"
    };

    let can_read_variables = gdb_response.running
        && gdb_response.connected_to_target
        && !gdb_likely_wedged
        && stopped_confirmed;
    let can_write_variables = can_read_variables;
    let safe_sync_gdb = can_read_variables;
    let safe_telemetry_only =
        target_state_current == "running" && recent_telemetry_series_count > 0;
    let gdb_running = gdb_response.running;
    let openocd_running = openocd.running;
    let mcp_running = mcp.running;
    let suggested_workflow = match health {
        "needs_openocd" => "needs_openocd",
        "needs_gdb" => "needs_gdb",
        "wedged" => {
            if safe_telemetry_only {
                "telemetry_first_recover_later"
            } else {
                "recover_gdb"
            }
        }
        "target_running_limited" => {
            if safe_telemetry_only {
                "telemetry_first"
            } else {
                "telemetry_setup_or_recover"
            }
        }
        "ready" => "gdb_stopped_read",
        _ => "diagnose",
    };
    let recommended_tool = match health {
        "needs_openocd" => "get_openocd_status",
        "needs_gdb" => "debug_recover_stack",
        "wedged" => "debug_recover_stack",
        "target_running_limited" => "telemetry_find_series",
        "degraded" => "gdb_health_check",
        _ => "get_debug_context",
    };
    let next_args = match recommended_tool {
        "debug_recover_stack" => json!({ "confirm": true }),
        "telemetry_find_series" => {
            json!({ "query": "yaw", "source": "stream", "timeWindowMs": 10000 })
        }
        _ => json!({}),
    };
    let result = json!({
        "generatedAtMs": generated_at_ms,
        "health": health,
        "mcp": mcp,
        "gdb": gdb_response,
        "openocd": openocd,
        "serial": serial,
        "targetState": target_state_current,
        "targetStateSource": target_state_source,
        "targetStateUpdatedAtMs": target_state_updated_at_ms,
        "targetStateConfirmed": stopped_confirmed || running_confirmed,
        "targetStateObservation": "cached_from_last_gdb_async_event",
        "gdbRunning": gdb_running,
        "openocdRunning": openocd_running,
        "mcpRunning": mcp_running,
        "safeReadVariables": can_read_variables,
        "safeWriteVariables": can_write_variables,
        "safeSynchronousGdb": safe_sync_gdb,
        "safeTelemetryOnly": safe_telemetry_only,
        "recentTelemetrySeriesCount": recent_telemetry_series_count,
        "gdbLikelyWedged": gdb_likely_wedged,
        "severeOpenOcdError": severe_openocd_error,
        "suggestedWorkflow": suggested_workflow,
        "suggestRecovery": health == "wedged" || health == "needs_gdb",
        "recentGdbTimeouts": timeout_count,
        "recentTimeouts": timeout_count,
        "recentErrorCount": recent_errors.len(),
        "recommendedTool": recommended_tool,
        "nextTool": recommended_tool,
        "nextArgs": next_args,
        "recommendedAction": match health {
            "needs_openocd" => "Start or fix OpenOCD before Agent debugging.",
            "needs_gdb" => "Recover or start GDB, then reconnect to OpenOCD.",
            "wedged" => "Stop retrying synchronous GDB commands; request allow_reset authorization and run debug_recover_stack once.",
            "target_running_limited" => "Target is running; use telemetry_find_series and telemetry_get_history before synchronous GDB reads.",
            "degraded" => "Run gdb_health_check before more GDB operations.",
            _ => "Session looks ready.",
        },
        "recentErrors": recent_errors.into_iter().map(|event| json!({
            "timestampMs": event.timestamp_ms,
            "toolName": event.tool_name,
            "summary": event.summary,
            "detail": event.detail,
        })).collect::<Vec<_>>(),
    });

    result
}

fn evaluate_debug_expression(
    expression: &str,
    timeout_ms: u64,
    state: &GdbProcessState,
    app: Option<&AppHandle>,
) -> EvaluateExpressionResult {
    let expr = expression.trim();
    if expr.eq_ignore_ascii_case("$pc") || expr.eq_ignore_ascii_case("pc") {
        match send_gdb_mi_command_wait("-stack-info-frame", timeout_ms, state, app, false) {
            Ok((_token, raw)) => {
                if let Some(addr) = extract_mi_string_field(&raw, "addr") {
                    return EvaluateExpressionResult {
                        expression: expr.to_string(),
                        success: true,
                        value: Some(addr),
                        raw_response: raw,
                        error: None,
                    };
                }
                return EvaluateExpressionResult {
                    expression: expr.to_string(),
                    success: false,
                    value: None,
                    raw_response: raw,
                    error: Some("Could not extract PC address from stack frame".to_string()),
                };
            }
            Err(e) => {
                return EvaluateExpressionResult {
                    expression: expr.to_string(),
                    success: false,
                    value: None,
                    raw_response: String::new(),
                    error: Some(e),
                };
            }
        }
    }
    evaluate_expression_inner(expr, timeout_ms, state, app, false)
}

fn markdown_cell(value: &str) -> String {
    value
        .replace('\\', "\\\\")
        .replace('|', "\\|")
        .replace(['\r', '\n'], " ")
}

fn markdown_opt(value: Option<&String>) -> String {
    value
        .map(|s| markdown_cell(s))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "-".to_string())
}

fn debug_session_report_markdown(snapshot: &DebugInspectorStateSnapshot) -> String {
    let mut out = String::new();
    out.push_str("# OctoLink Debug Session Report\n\n");
    out.push_str(&format!("- Generated: {} ms\n", snapshot.generated_at_ms));
    out.push_str(&format!("- GDB running: {}\n", snapshot.target.gdb_running));
    out.push_str(&format!(
        "- Target state: {}\n",
        markdown_cell(&snapshot.target.target_state)
    ));
    out.push_str(&format!("- Connected: {}\n", snapshot.target.connected));
    out.push_str(&format!(
        "- PC: {}\n",
        markdown_opt(snapshot.target.pc.as_ref())
    ));
    out.push_str(&format!(
        "- Function: {}\n",
        markdown_opt(snapshot.target.current_function.as_ref())
    ));
    out.push_str(&format!(
        "- Source: {}{}\n",
        markdown_opt(snapshot.target.current_file.as_ref()),
        snapshot
            .target
            .current_line
            .map(|line| format!(":{}", line))
            .unwrap_or_default()
    ));
    out.push_str(&format!(
        "- Stop reason: {}\n",
        markdown_opt(snapshot.target.stop_reason.as_ref())
    ));
    out.push_str(&format!(
        "- ELF: {}\n\n",
        markdown_opt(snapshot.target.elf_path.as_ref())
    ));

    out.push_str("## Breakpoints\n\n");
    if snapshot.breakpoints.is_empty() {
        out.push_str("_No breakpoints recorded._\n\n");
    } else {
        out.push_str("| ID | Type | Enabled | Location | Hits | Condition |\n");
        out.push_str("| --- | --- | --- | --- | ---: | --- |\n");
        for bp in &snapshot.breakpoints {
            let location = match (&bp.file, bp.line, &bp.function, &bp.address) {
                (Some(file), Some(line), _, _) => format!("{}:{}", file, line),
                (_, _, Some(function), _) => function.clone(),
                (_, _, _, Some(address)) => address.clone(),
                _ => "-".to_string(),
            };
            out.push_str(&format!(
                "| {} | {} | {} | {} | {} | {} |\n",
                markdown_cell(&bp.id),
                markdown_cell(&bp.bp_type),
                bp.enabled,
                markdown_cell(&location),
                bp.hit_count,
                markdown_opt(bp.condition.as_ref())
            ));
        }
        out.push('\n');
    }

    out.push_str("## Watch Variables\n\n");
    if snapshot.variables.is_empty() {
        out.push_str("_No watched variables recorded._\n\n");
    } else {
        out.push_str("| Expression | Value | Error | Updated(ms) |\n");
        out.push_str("| --- | --- | --- | ---: |\n");
        for var in &snapshot.variables {
            out.push_str(&format!(
                "| {} | {} | {} | {} |\n",
                markdown_cell(&var.expression),
                markdown_opt(var.value.as_ref()),
                markdown_opt(var.error.as_ref()),
                var.last_update_ms
            ));
        }
        out.push('\n');
    }

    out.push_str("## Current Source\n\n");
    if let Some(loc) = &snapshot.current_source_location {
        out.push_str(&format!(
            "- Location: {}:{}\n",
            markdown_cell(&loc.file),
            loc.line
        ));
        out.push_str(&format!(
            "- Function: {}\n",
            markdown_opt(loc.function.as_ref())
        ));
        out.push_str(&format!("- PC: {}\n", markdown_opt(loc.pc.as_ref())));
        out.push_str(&format!("- Updated: {} ms\n\n", loc.updated_at_ms));
    } else {
        out.push_str("_No current source location recorded._\n\n");
    }

    out.push_str("## Timeline\n\n");
    if snapshot.timeline.is_empty() {
        out.push_str("_Timeline is empty._\n");
    } else {
        out.push_str("| ID | Time(ms) | Result | Tool/Event | Summary | Location |\n");
        out.push_str("| ---: | ---: | --- | --- | --- | --- |\n");
        for entry in snapshot.timeline.iter().rev().take(50).rev() {
            let location = match (&entry.file, entry.line) {
                (Some(file), Some(line)) => format!("{}:{}", file, line),
                (Some(file), None) => file.clone(),
                _ => "-".to_string(),
            };
            let result = if entry.success { "OK" } else { "FAIL" };
            let tool = if entry.tool_name.is_empty() {
                entry.event_type.clone()
            } else {
                entry.tool_name.clone()
            };
            out.push_str(&format!(
                "| {} | {} | {} | {} | {} | {} |\n",
                entry.id,
                entry.timestamp_ms,
                result,
                markdown_cell(&tool),
                markdown_cell(&entry.summary),
                markdown_cell(&location)
            ));
        }
    }

    out
}

fn debug_session_report_markdown_with_context(
    snapshot: &DebugInspectorStateSnapshot,
    app: &AppHandle,
) -> String {
    let mut out = debug_session_report_markdown(snapshot);
    let health = mcp_session_health_value(app);
    out.push_str("\n\n## MCP Health\n\n");
    out.push_str(&format!(
        "- Health: {}\n",
        health
            .get("health")
            .and_then(|v| v.as_str())
            .unwrap_or("unknown")
    ));
    out.push_str(&format!(
        "- Safe read variables: {}\n",
        health
            .get("safeReadVariables")
            .and_then(|v| v.as_bool())
            .unwrap_or(false)
    ));
    out.push_str(&format!(
        "- Safe write variables: {}\n",
        health
            .get("safeWriteVariables")
            .and_then(|v| v.as_bool())
            .unwrap_or(false)
    ));
    out.push_str(&format!(
        "- Recent GDB timeouts: {}\n",
        health
            .get("recentGdbTimeouts")
            .and_then(|v| v.as_u64())
            .unwrap_or(0)
    ));
    out.push_str(&format!(
        "- Recommended tool: {}\n\n",
        health
            .get("recommendedTool")
            .and_then(|v| v.as_str())
            .unwrap_or("-")
    ));

    let write_events: Vec<_> = snapshot
        .timeline
        .iter()
        .filter(|event| {
            event.tool_name == "write_gdb_variable" || event.tool_name.contains("tuning_")
        })
        .collect();
    out.push_str("## Variable Writes and Tuning Actions\n\n");
    if write_events.is_empty() {
        out.push_str("_No write/tuning actions recorded._\n\n");
    } else {
        out.push_str("| Time(ms) | Result | Tool | Summary |\n");
        out.push_str("| ---: | --- | --- | --- |\n");
        for event in write_events.iter().rev().take(30).rev() {
            out.push_str(&format!(
                "| {} | {} | {} | {} |\n",
                event.timestamp_ms,
                if event.success { "OK" } else { "FAIL" },
                markdown_cell(&event.tool_name),
                markdown_cell(&event.summary)
            ));
        }
        out.push('\n');
    }

    let telemetry = app.state::<TelemetryHistoryState>();
    let now = timestamp_ms();
    let recent_since = now.saturating_sub(10_000);
    let mut series = telemetry.get_history(None, None, Some(recent_since), 64);
    series.sort_by(|a, b| {
        let a_ts = a.samples.last().map(|s| s.timestamp_ms).unwrap_or(0);
        let b_ts = b.samples.last().map(|s| s.timestamp_ms).unwrap_or(0);
        b_ts.cmp(&a_ts)
    });
    out.push_str("## Recent Telemetry Trends\n\n");
    if series.is_empty() {
        out.push_str("_No recent telemetry samples cached._\n\n");
    } else {
        out.push_str("| Source | Key | Semantic | Samples | Last | Rate |\n");
        out.push_str("| --- | --- | --- | ---: | ---: | ---: |\n");
        for snap in series.into_iter().take(20) {
            let stats = telemetry_sample_stats(&snap.samples, now);
            out.push_str(&format!(
                "| {} | {} | {} | {} | {} | {} |\n",
                markdown_cell(&snap.source),
                markdown_cell(&snap.key),
                markdown_cell(&telemetry_display_name(&snap)),
                stats.get("count").and_then(|v| v.as_u64()).unwrap_or(0),
                stats
                    .get("lastValue")
                    .map(|v| v.to_string())
                    .unwrap_or_else(|| "-".to_string()),
                stats
                    .get("sampleRateHz")
                    .map(|v| v.to_string())
                    .unwrap_or_else(|| "-".to_string())
            ));
        }
        out.push('\n');
    }

    let captures = telemetry.list_captures();
    out.push_str("## Telemetry Captures\n\n");
    if captures.is_empty() {
        out.push_str("_No telemetry captures recorded._\n\n");
    } else {
        out.push_str("| ID | Name | Source | Key | Status | Samples | Stop Reason |\n");
        out.push_str("| --- | --- | --- | --- | --- | ---: | --- |\n");
        for capture in captures.iter().rev().take(20).rev() {
            out.push_str(&format!(
                "| {} | {} | {} | {} | {} | {} | {} |\n",
                markdown_cell(&capture.id),
                markdown_opt(capture.name.as_ref()),
                markdown_opt(capture.source.as_ref()),
                markdown_opt(capture.key.as_ref()),
                markdown_cell(&capture.status),
                capture.sample_count,
                markdown_opt(capture.stop_reason.as_ref())
            ));
        }
        out.push('\n');
    }

    out.push_str("## Suggested Next Steps\n\n");
    out.push_str("- Use `get_mcp_session_health` before further destructive debug actions.\n");
    out.push_str(
        "- Use `telemetry_find_series` before capture or tuning if the exact key is unclear.\n",
    );
    out.push_str("- Prefer `tuning_compare_before_after` when evaluating whether a parameter change helped.\n");
    out
}

fn debug_position_summary(snapshot: &DebugInspectorStateSnapshot) -> String {
    if !snapshot.target.gdb_running {
        "GDB is not running".to_string()
    } else if snapshot.target.target_state == "running" {
        "Target is running".to_string()
    } else {
        let func_part = snapshot.target.current_function.as_deref().unwrap_or("");
        let file_part = snapshot
            .target
            .current_file
            .as_deref()
            .and_then(|f| f.rsplit('/').next())
            .unwrap_or("");
        let line_part = snapshot
            .target
            .current_line
            .map(|l| format!(":{}", l))
            .unwrap_or_default();
        let pc_part = snapshot
            .target
            .pc
            .as_deref()
            .map(|p| format!(" ({})", p))
            .unwrap_or_default();
        if !func_part.is_empty() {
            format!("stopped at {}{}", func_part, line_part)
        } else if !file_part.is_empty() {
            format!("stopped at {}{}", file_part, line_part)
        } else {
            format!("stopped{}", pc_part)
        }
    }
}

fn start_target_motion(
    app: &AppHandle,
    state: &GdbProcessState,
    mi_command: &str,
    action_name: &str,
) -> Result<Value, String> {
    {
        let mut guard = state.child.lock().map_err(|e| e.to_string())?;
        if let Some(child) = guard.as_mut() {
            if !check_child_alive(child) {
                return Err("GDB is not running".to_string());
            }
        } else {
            return Err("GDB is not running".to_string());
        }
    }

    let state_before = state
        .target_state
        .lock()
        .map(|g| g.clone())
        .unwrap_or_else(|_| "unknown".to_string());
    let running_seq_before = *state
        .target_running_seq
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let stopped_seq_before = *state
        .target_stopped_seq
        .lock()
        .unwrap_or_else(|e| e.into_inner());

    match send_gdb_mi_command_no_wait(mi_command, state, Some(app), false) {
        Ok(()) => {
            let running_receipt = wait_for_new_running(state, running_seq_before, 1_500);
            let state_after = state
                .target_state
                .lock()
                .map(|g| g.clone())
                .unwrap_or_else(|_| "unknown".to_string());
            let running_seq_after = *state
                .target_running_seq
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let stopped_seq_after = *state
                .target_stopped_seq
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let confirmed = running_receipt.is_ok();
            Ok(json!({
                "command": mi_command,
                "action": action_name,
                "sent": true,
                "success": confirmed,
                "commandAccepted": true,
                "asyncRunningObserved": confirmed,
                "asyncStopExpected": true,
                "target_state_before": state_before,
                "target_state_after": state_after,
                "running_seq_before": running_seq_before,
                "running_seq_after": running_seq_after,
                "stopped_seq_before": stopped_seq_before,
                "stopped_seq_after": stopped_seq_after,
                "message": if confirmed {
                    format!("{} confirmed running; wait for the next stop event, then call debug_get_session_state.", action_name)
                } else {
                    format!("{} command was sent, but no fresh *running event confirmed motion.", action_name)
                },
                "error": running_receipt.err(),
            }))
        }
        Err(e) => {
            let state_after = state
                .target_state
                .lock()
                .map(|g| g.clone())
                .unwrap_or_else(|_| "unknown".to_string());
            let running_seq_after = *state
                .target_running_seq
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let stopped_seq_after = *state
                .target_stopped_seq
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            Ok(json!({
                "command": mi_command,
                "action": action_name,
                "sent": true,
                "success": false,
                "commandAccepted": false,
                "asyncStopExpected": false,
                "target_state_before": state_before,
                "target_state_after": state_after,
                "running_seq_before": running_seq_before,
                "running_seq_after": running_seq_after,
                "stopped_seq_before": stopped_seq_before,
                "stopped_seq_after": stopped_seq_after,
                "error": e,
                "next_suggestion": "Call gdb_health_check. If GDB is unresponsive, request allow_reset authorization and use debug_recover_stack once."
            }))
        }
    }
}

// Tool definitions

/// Returns the list of MCP tools exposed by this server.
pub fn tool_definitions() -> Vec<Tool> {
    vec![
        Tool {
            name: "workspace_get_active_config".to_string(),
            description: "Returns the runtime workspace/device configuration seen by MCP, including per-field provenance, active debug lease, and last flashed firmware identity."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {},
                "required": []
            }),
        },
        Tool {
            name: "debug_preflight".to_string(),
            description: "Mandatory first step for board debugging. Reports the selected and running OpenOCD argv/cfg hashes, config drift, port owners, expected/detected DPIDR, target state, ELF identity, and failure classes without taking control of SWD."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {},
                "required": []
            }),
        },
        Tool {
            name: "debug_session_takeover".to_string(),
            description: "Acquire or renew the MCP debug-chain lease after explicit user authorization. The lease is bound to this MCP connection and is released when the connection closes."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "authorization": {
                        "type": "string",
                        "enum": ["observe_only", "allow_halt", "allow_reset", "allow_flash"],
                        "description": "Maximum action authorized by the user for this lease."
                    },
                    "ttlMs": { "type": "integer", "description": "Lease duration, 5000-3600000 ms. Default: 300000." },
                    "reason": { "type": "string", "description": "Short user-visible reason for taking the debug chain." },
                    "force": { "type": "boolean", "description": "Replace another connection's active lease. Use only with explicit takeover authorization; a non-empty reason is required." },
                    "confirm": { "type": "boolean", "description": "Must be true." }
                },
                "required": ["authorization", "confirm"]
            }),
        },
        Tool {
            name: "release_debug_lease".to_string(),
            description: "Release this MCP connection's debug-chain lease. Does not stop or reset the target."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "leaseId": { "type": "string" },
                    "force": { "type": "boolean", "description": "Release a lease owned by another connection. Requires confirm:true." },
                    "confirm": { "type": "boolean", "description": "Required only when force=true." }
                },
                "required": []
            }),
        },
        Tool {
            name: "debug_recover_stack".to_string(),
            description: "Recover the complete OpenOCD-to-GDB stack using the effective runtime config. It never kills untracked port owners, returns a stage result and failureClass, and requires an allow_reset lease plus confirm:true."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "confirm": { "type": "boolean" },
                    "reconnect": { "type": "boolean", "description": "Reconnect GDB to localhost:3333. Default: true." },
                    "haltAfterConnect": { "type": "boolean", "description": "Halt once after reconnect. Default: false; no automatic retries." },
                    "forceRestartOpenocd": { "type": "boolean", "description": "Restart tracked OpenOCD even if healthy. Default: false." },
                    "timeoutMs": { "type": "integer", "description": "Per-stage readiness timeout. Default: 8000." }
                },
                "required": ["confirm"]
            }),
        },
        Tool {
            name: "firmware_image_identity".to_string(),
            description: "Returns the canonical ELF path, SHA-256, build-id, size/mtime and nearest Git commit/dirty state. Uses the active ELF when elfPath is omitted."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": { "elfPath": { "type": "string" } },
                "required": []
            }),
        },
        Tool {
            name: "firmware_flash".to_string(),
            description: "Start a transactional asynchronous flash job: stop tracked GDB/OpenOCD, refuse external port ownership, write, separately classify verification, reset, and optionally reconnect. Requires an allow_flash lease and confirm:true."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "elfPath": { "type": "string", "description": "Defaults to the active workspace ELF." },
                    "verifyMode": { "type": "string", "enum": ["none", "openocd", "readback"], "description": "Default: openocd." },
                    "reconnect": { "type": "boolean", "description": "Restart OpenOCD/GDB after writing. Default: true." },
                    "timeoutMs": { "type": "integer", "description": "Flash process timeout. Default: 120000." },
                    "confirm": { "type": "boolean" }
                },
                "required": ["confirm"]
            }),
        },
        Tool {
            name: "debug_job_get".to_string(),
            description: "Get current stage, progress, logs, artifacts and final result for an asynchronous debug job."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": { "jobId": { "type": "string" } },
                "required": ["jobId"]
            }),
        },
        Tool {
            name: "debug_job_list".to_string(),
            description: "List recent asynchronous debug jobs and their progress."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": { "limit": { "type": "integer", "description": "1-100, default 20." } },
                "required": []
            }),
        },
        Tool {
            name: "debug_flow_validate".to_string(),
            description: "Compile and validate an Agent-authored declarative debug flow without touching the MCU. Returns required authorization, bounded worst-case reads, and validation errors. Use before debug_flow_start."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "flow": { "type": "object", "description": "An octolink.debug-flow/v1 document." }
                },
                "required": ["flow"]
            }),
        },
        Tool {
            name: "debug_flow_start".to_string(),
            description: "Start a validated debug flow as one deterministic local job. The local runner schedules reads and conditions without waiting for Agent responses. The complete flow is authorized up front, bounded by duration/read/audit limits, and requires an observe_only or allow_halt connection lease plus confirm:true."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "flow": { "type": "object", "description": "An octolink.debug-flow/v1 document. Supported actions: read, waitUntil, halt, continue, delay, log." },
                    "confirm": { "type": "boolean", "description": "Must be true. Confirms execution of the complete bounded flow." }
                },
                "required": ["flow", "confirm"]
            }),
        },
        Tool {
            name: "debug_flow_get".to_string(),
            description: "Get status and the bounded structured audit log for a debug flow job. Read-only; use debug_job_get for the generic job summary."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": { "jobId": { "type": "string" } },
                "required": ["jobId"]
            }),
        },
        Tool {
            name: "debug_flow_cancel".to_string(),
            description: "Request cancellation of a running debug flow owned by this MCP connection. Cancellation is cooperative and checked during waits and between GDB operations. Requires confirm:true; it does not grant any new target capability."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "jobId": { "type": "string" },
                    "confirm": { "type": "boolean", "description": "Must be true." }
                },
                "required": ["jobId", "confirm"]
            }),
        },
        Tool {
            name: "telemetry_configure_watch_set".to_string(),
            description: "Resolve a named diagnostic set (bmi088, can, boot, rtos) against real DWARF variables, report coverage/missing evidence, and ask the UI to add the matched watches. Requires an allow_halt lease because the UI may start GDB watch polling; no confirm flag is required."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "sets": { "type": "array", "items": { "type": "string", "enum": ["bmi088", "can", "boot", "rtos"] }, "minItems": 1 },
                    "elfPath": { "type": "string", "description": "Defaults to the active ELF." }
                },
                "required": ["sets"]
            }),
        },
        Tool {
            name: "telemetry_watch_set_status".to_string(),
            description: "Return the main UI receipt plus backend sample evidence for a diagnostic watch-set request. UI connected/polling fields only describe configuration; dataReady is true only after OctoLink has cached a real numeric sample for an applied expression."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": { "requestId": { "type": "string" } },
                "required": ["requestId"]
            }),
        },
        Tool {
            name: "telemetry_capture_export".to_string(),
            description: "Export an existing telemetry capture as unambiguous long CSV or JSON with a manifest containing schema, variable mapping, config hash, ELF identity and flash task ID."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "captureId": { "type": "string" },
                    "format": { "type": "string", "enum": ["long_csv", "json"], "description": "Default: long_csv." },
                    "outputDir": { "type": "string" }
                },
                "required": ["captureId"]
            }),
        },
        // Existing read-only status tools
        Tool {
            name: "get_backend_status".to_string(),
            description: "Returns OctoLink backend status including app name, version, and readiness."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {},
                "required": []
            }),
        },
        Tool {
            name: "get_openocd_status".to_string(),
            description: "Returns the current OpenOCD process status: running, PID, port readiness, target detection, and last error."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {},
                "required": []
            }),
        },
        Tool {
            name: "get_gdb_status".to_string(),
            description: "Returns the current GDB process status: running, PID, ELF path, target connection state, and last stop reason."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {},
                "required": []
            }),
        },
        Tool {
            name: "gdb_health_check".to_string(),
            description: "Quickly checks whether the GDB/MI session still responds. Use this after a timeout before issuing more GDB commands."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "timeoutMs": {
                        "type": "integer",
                        "description": "Health probe timeout in milliseconds. Default: 700."
                    }
                },
                "required": []
            }),
        },
        Tool {
            name: "gdb_recover_session".to_string(),
            description: "Compatibility alias for debug_recover_stack. Recovers the tracked OpenOCD/GDB chain and requires an allow_reset lease plus confirm:true."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "confirm": {
                        "type": "boolean",
                        "description": "Must be true to execute. Recovery may restart tracked OpenOCD and GDB."
                    },
                    "reconnect": {
                        "type": "boolean",
                        "description": "Reconnect to OpenOCD after restarting GDB. Default: true."
                    },
                    "connectTimeoutMs": {
                        "type": "integer",
                        "description": "Reconnect timeout in milliseconds. Default: 8000."
                    }
                },
                "required": ["confirm"]
            }),
        },
        Tool {
            name: "debug_recover_session".to_string(),
            description: "Compatibility alias for debug_recover_stack. Recovers the tracked OpenOCD/GDB chain and requires an allow_reset lease plus confirm:true."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "confirm": {
                        "type": "boolean",
                        "description": "Must be true to execute. Recovery may restart tracked OpenOCD and GDB."
                    },
                    "reconnect": {
                        "type": "boolean",
                        "description": "Reconnect to OpenOCD after restarting GDB. Default: true."
                    },
                    "connectTimeoutMs": {
                        "type": "integer",
                        "description": "Reconnect timeout in milliseconds. Default: 8000."
                    }
                },
                "required": ["confirm"]
            }),
        },
        Tool {
            name: "debug_write_and_verify".to_string(),
            description: "Agent-friendly write flow: halt the target if needed, write a GDB expression, read it back, and return structured verification. Requires confirm:true."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "expression": { "type": "string", "description": "GDB expression to assign, e.g. 'motor.speed' or 'array[2]'." },
                    "value": { "type": "string", "description": "C/GDB value expression to write." },
                    "timeoutMs": { "type": "integer", "description": "Timeout in milliseconds per GDB command. Default: 2500." },
                    "confirm": { "type": "boolean", "description": "Must be true to execute. This modifies target memory/state." }
                },
                "required": ["expression", "value", "confirm"]
            }),
        },
        Tool {
            name: "debug_capture_fault_context".to_string(),
            description: "Capture an agent-readable Cortex-M/GDB fault snapshot: GDB status, frame, backtrace, core registers, and common fault registers. Best-effort and read-only."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "timeoutMs": { "type": "integer", "description": "Timeout in milliseconds per GDB query. Default: 800." }
                },
                "required": []
            }),
        },
        Tool {
            name: "debug_run_to_breakpoint".to_string(),
            description: "Set a breakpoint, continue execution, and wait for a stop event. Designed for agents running to a known source/function location. Requires confirm:true."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "location": { "type": "string", "description": "Breakpoint location: function, file:line, or *address." },
                    "temporary": { "type": "boolean", "description": "Use a temporary one-shot breakpoint. Default: true." },
                    "hardware": { "type": "boolean", "description": "Use hardware breakpoint. Default: false." },
                    "timeoutMs": { "type": "integer", "description": "Wait timeout for a stop event. Default: 10000." },
                    "confirm": { "type": "boolean", "description": "Must be true to execute. This sets a breakpoint and runs the target." }
                },
                "required": ["location", "confirm"]
            }),
        },
        Tool {
            name: "debug_step_until".to_string(),
            description: "Repeatedly step into/over until an expression changes or a condition evaluates truthy. Requires confirm:true."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "expression": { "type": "string", "description": "Expression to sample after each step." },
                    "condition": { "type": "string", "description": "Optional GDB expression condition. Stop when truthy/non-zero." },
                    "maxSteps": { "type": "integer", "description": "Maximum steps, 1..200. Default: 20." },
                    "stepMode": { "type": "string", "enum": ["into", "over"], "description": "Step into or over. Default: over." },
                    "timeoutMs": { "type": "integer", "description": "Timeout per step command/stop wait. Default: 1500." },
                    "confirm": { "type": "boolean", "description": "Must be true to execute. This advances target execution." }
                },
                "required": ["expression", "confirm"]
            }),
        },
        Tool {
            name: "debug_watch_expression_until_changed".to_string(),
            description: "Poll an expression until its value changes or timeout. Can optionally halt the target first. Requires confirm:true because it may halt execution."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "expression": { "type": "string", "description": "Expression to poll." },
                    "intervalMs": { "type": "integer", "description": "Polling interval. Default: 100." },
                    "timeoutMs": { "type": "integer", "description": "Overall timeout. Default: 10000." },
                    "haltIfRunning": { "type": "boolean", "description": "Interrupt target first if it is running. Default: false." },
                    "confirm": { "type": "boolean", "description": "Must be true to execute. This may halt the target or repeatedly query GDB." }
                },
                "required": ["expression", "confirm"]
            }),
        },
        Tool {
            name: "get_serial_status".to_string(),
            description: "Returns the current serial port status: open/closed, port name, baud rate, RX/TX byte counters."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {},
                "required": []
            }),
        },
        Tool {
            name: "list_serial_ports".to_string(),
            description: "Lists all available serial ports on the system with name, type, manufacturer, VID/PID."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {},
                "required": []
            }),
        },
        Tool {
            name: "get_offline_symbol_status".to_string(),
            description: "Returns the offline symbol indexer status: running, ready, ELF path, source/variable counts."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {},
                "required": []
            }),
        },
        Tool {
            name: "get_debug_context".to_string(),
            description: "Returns a single snapshot of all debug subsystems: backend, OpenOCD, GDB, serial, and offline symbols, plus a timestamp."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {},
                "required": []
            }),
        },
        // New debug tools
        Tool {
            name: "gdb_evaluate_expression".to_string(),
            description: "Evaluate a GDB expression on the halted target and return its value. Requires GDB to be running and connected."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "expression": {
                        "type": "string",
                        "description": "GDB expression to evaluate, e.g. variable name, register, pointer deref, struct.field"
                    },
                    "timeoutMs": {
                        "type": "integer",
                        "description": "Timeout in milliseconds (default 2000)"
                    }
                },
                "required": ["expression"]
            }),
        },
        Tool {
            name: "gdb_evaluate_expressions".to_string(),
            description: "Evaluate multiple GDB expressions on the halted target in a single batch. Acquires the GDB lock once and evaluates each expression sequentially. Supports up to 256 expressions; the server auto-chunks internally (32 per chunk). Returns chunk_count, count, and per-expression results. Read-only, no confirm required."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "expressions": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Array of GDB expressions to evaluate (1..256 items, each non-empty and single-line). Server auto-chunks at 32 internally."
                    },
                    "timeoutMs": {
                        "type": "integer",
                        "description": "Timeout in milliseconds per expression (default 2000)"
                    }
                },
                "required": ["expressions"]
            }),
        },
        Tool {
            name: "gdb_read_expressions_safe".to_string(),
            description: "Safely batch-read GDB expressions with at most one automatic halt/resume. haltIfRunning=true (the default) requires an allow_halt debug lease. If halt fails, it returns readAttempted=false and recommends telemetry; do not retry interrupts or synchronous reads in a loop. No confirm flag is required."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "expressions": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Array of GDB expressions to evaluate (1..256 items, each non-empty and single-line). Server auto-chunks at 32 internally."
                    },
                    "timeoutMs": {
                        "type": "integer",
                        "description": "Timeout in milliseconds per expression (default 2000)"
                    },
                    "haltIfRunning": {
                        "type": "boolean",
                        "description": "If true and target is running, halt it before reading (default true)"
                    },
                    "resumeAfterRead": {
                        "type": "boolean",
                        "description": "If true and this call halted the target, resume it after reading (default false)"
                    },
                    "allowReadWhileRunning": {
                        "type": "boolean",
                        "description": "If false (default), when halt fails the tool returns immediately with readAttempted=false. If true, attempts expression reads even if halt failed (may timeout per-expression)."
                    }
                },
                "required": ["expressions"]
            }),
        },
        Tool {
            name: "gdb_send_mi_command".to_string(),
            description: "Send one strictly read-only GDB/MI query and wait for the response. Only a small allowlist of data, stack, thread, breakpoint-list, and version queries is accepted; use dedicated tools for every state-changing operation."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "command": {
                        "type": "string",
                        "description": "One allowlisted read-only GDB/MI command, e.g. '-thread-info', '-stack-info-frame', '-break-list', or '-data-read-memory-bytes 0x20000000 16'. Expression evaluation and interpreter console commands are rejected; use dedicated tools instead."
                    },
                    "timeoutMs": {
                        "type": "integer",
                        "description": "Timeout in milliseconds (default 3000)"
                    }
                },
                "required": ["command"]
            }),
        },
        Tool {
            name: "read_memory_u32".to_string(),
            description: "Read a single 32-bit word from target memory via GDB expression cast. Target must be halted."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "address": {
                        "type": "string",
                        "description": "Memory address in hex (0x...) or decimal"
                    }
                },
                "required": ["address"]
            }),
        },
        Tool {
            name: "read_memory_bytes".to_string(),
            description: "Read a block of raw bytes from target memory via GDB -data-read-memory-bytes. Returns hex, raw bytes, and u32 LE interpretation. Target must be halted."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "address": {
                        "type": "string",
                        "description": "Start address in hex (0x...) or decimal"
                    },
                    "length": {
                        "type": "integer",
                        "description": "Number of bytes to read (1..1024)"
                    }
                },
                "required": ["address", "length"]
            }),
        },
        Tool {
            name: "target_continue".to_string(),
            description: "Resume execution of the target. The target will be running after this call. Requires confirm:true."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "confirm": {
                        "type": "boolean",
                        "description": "Must be true to execute. Acknowledges the target will start running."
                    }
                },
                "required": ["confirm"]
            }),
        },
        Tool {
            name: "target_interrupt".to_string(),
            description: "Halt/interrupt the running target. Uses multi-level halt strategy (-exec-interrupt, Ctrl-C, monitor halt)."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {},
                "required": []
            }),
        },
        Tool {
            name: "target_reset_halt".to_string(),
            description: "Reset the target and halt immediately (monitor reset halt). Target will be stopped after this call. Requires confirm:true."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "confirm": {
                        "type": "boolean",
                        "description": "Must be true to execute. Acknowledges the target will be reset."
                    }
                },
                "required": ["confirm"]
            }),
        },
        Tool {
            name: "target_reset_run".to_string(),
            description: "Reset the target and let it run freely (monitor reset run). Target will be running after this call. Requires confirm:true."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "confirm": {
                        "type": "boolean",
                        "description": "Must be true to execute. Acknowledges the target will be reset and running."
                    }
                },
                "required": ["confirm"]
            }),
        },
        Tool {
            name: "write_gdb_variable".to_string(),
            description: "Write a value to a GDB variable/expression. If the target is running, OctoLink sends the write asynchronously without read-back. If the target is stopped, OctoLink writes, reads back, then resumes execution automatically. Requires confirm:true."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "expression": {
                        "type": "string",
                        "description": "GDB expression to write to, e.g. 'myVar', '(*ptr).field', 'array[3]'"
                    },
                    "value": {
                        "type": "string",
                        "description": "Value to assign (as a C/GDB expression), e.g. '42', '0xFF', '\"hello\"'"
                    },
                    "valueType": {
                        "type": "string",
                        "description": "Optional type hint for documentation (not used by GDB, included in response)"
                    },
                    "confirm": {
                        "type": "boolean",
                        "description": "Must be true to execute. Acknowledges the target memory will be modified."
                    }
                },
                "required": ["expression", "value", "confirm"]
            }),
        },
        // Breakpoint / stepping tools
        Tool {
            name: "gdb_list_breakpoints".to_string(),
            description: "List all current breakpoints (read-only). Sends -break-list to GDB and returns the parsed breakpoint table."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {},
                "required": []
            }),
        },
        Tool {
            name: "gdb_set_breakpoint".to_string(),
            description: "Set a breakpoint at a location (function name, file:line, address, etc.). Sends -break-insert with optional -t (temporary) and -h (hardware) flags. Requires confirm:true."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "location": {
                        "type": "string",
                        "description": "Breakpoint location: function name, file:line, *address, etc."
                    },
                    "temporary": {
                        "type": "boolean",
                        "description": "If true, breakpoint is deleted after first hit (-t flag). Default: false."
                    },
                    "hardware": {
                        "type": "boolean",
                        "description": "If true, use hardware breakpoint (-h flag). Default: false."
                    },
                    "haltIfRunning": {
                        "type": "boolean",
                        "description": "If target is running, interrupt it before setting the breakpoint. Default: false; IDE-like behavior is to set breakpoints while running."
                    },
                    "resumeAfter": {
                        "type": "boolean",
                        "description": "If this tool halted the target, continue execution after setting the breakpoint. Default: true."
                    },
                    "confirm": {
                        "type": "boolean",
                        "description": "Must be true to execute. Acknowledges a breakpoint will be set."
                    }
                },
                "required": ["location", "confirm"]
            }),
        },
        Tool {
            name: "gdb_delete_breakpoint".to_string(),
            description: "Delete a breakpoint by its numeric ID. Sends -break-delete. Requires confirm:true."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "breakpointId": {
                        "type": "string",
                        "description": "Breakpoint number (digits only, e.g. '1') or dotted number (e.g. '1.2')."
                    },
                    "confirm": {
                        "type": "boolean",
                        "description": "Must be true to execute. Acknowledges the breakpoint will be deleted."
                    }
                },
                "required": ["breakpointId", "confirm"]
            }),
        },
        Tool {
            name: "target_step".to_string(),
            description: "Step one source line, stepping into function calls. Sends -exec-step. Requires confirm:true."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "confirm": {
                        "type": "boolean",
                        "description": "Must be true to execute. Acknowledges the target will step into a function."
                    }
                },
                "required": ["confirm"]
            }),
        },
        Tool {
            name: "target_next".to_string(),
            description: "Step one source line, stepping over function calls. Sends -exec-next. Requires confirm:true."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "confirm": {
                        "type": "boolean",
                        "description": "Must be true to execute. Acknowledges the target will step over a function."
                    }
                },
                "required": ["confirm"]
            }),
        },
        Tool {
            name: "target_finish".to_string(),
            description: "Step out of the current function and stop in the caller. Sends -exec-finish. Requires confirm:true."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "confirm": {
                        "type": "boolean",
                        "description": "Must be true to execute. Acknowledges the target will step out of the current function."
                    }
                },
                "required": ["confirm"]
            }),
        },
        // Serial write (state-changing, requires confirm)
        Tool {
            name: "serial_write".to_string(),
            description: "Write data to the currently-open serial port. Supports text (UTF-8) or hex encoding, with optional CR/LF append. Requires confirm:true."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "data": {
                        "type": "string",
                        "description": "Data to send. For text encoding this is a UTF-8 string. For hex encoding, pairs of hex digits (spaces, commas, and 0x prefixes are tolerated)."
                    },
                    "encoding": {
                        "type": "string",
                        "enum": ["text", "hex"],
                        "description": "How to interpret 'data'. Default: text."
                    },
                    "appendNewline": {
                        "type": "string",
                        "enum": ["none", "lf", "crlf"],
                        "description": "Append a line ending after the encoded payload. Default: none."
                    },
                    "confirm": {
                        "type": "boolean",
                        "description": "Must be true to execute. Acknowledges data will be sent to the serial port."
                    }
                },
                "required": ["data", "confirm"]
            }),
        },
        // Serial open (state-changing, requires confirm)
        Tool {
            name: "serial_open".to_string(),
            description: "Open a serial port with the given parameters. Closes any previously-open port first. Requires confirm:true."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "portName": {
                        "type": "string",
                        "description": "Serial port name, e.g. COM3 or /dev/ttyUSB0"
                    },
                    "baudRate": {
                        "type": "integer",
                        "description": "Baud rate, e.g. 115200"
                    },
                    "dataBits": {
                        "type": "integer",
                        "description": "Data bits: 5, 6, 7, or 8. Default: 8."
                    },
                    "stopBits": {
                        "type": "integer",
                        "description": "Stop bits: 1 or 2. Default: 1."
                    },
                    "parity": {
                        "type": "string",
                        "description": "Parity mode: none, even, odd. Default: none."
                    },
                    "flowControl": {
                        "type": "string",
                        "description": "Flow control: none, hardware, software. Default: none."
                    },
                    "timeoutMs": {
                        "type": "integer",
                        "description": "Read timeout in milliseconds. Default: 50."
                    },
                    "confirm": {
                        "type": "boolean",
                        "description": "Must be true to execute. Acknowledges a serial port will be opened."
                    }
                },
                "required": ["portName", "baudRate", "confirm"]
            }),
        },
        // Serial close (state-changing, requires confirm)
        Tool {
            name: "serial_close".to_string(),
            description: "Close the currently-open serial port. Safe to call even if no port is open. Requires confirm:true."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "confirm": {
                        "type": "boolean",
                        "description": "Must be true to execute. Acknowledges the serial port will be closed."
                    }
                },
                "required": ["confirm"]
            }),
        },
        // Serial clear counters (state-changing, requires confirm)
        Tool {
            name: "serial_clear_counters".to_string(),
            description: "Reset RX/TX byte counters and clear the last serial error. Requires confirm:true."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "confirm": {
                        "type": "boolean",
                        "description": "Must be true to execute. Acknowledges counters will be reset."
                    }
                },
                "required": ["confirm"]
            }),
        },
        // Debug Inspector high-level tools
        Tool {
            name: "debug_get_session_state".to_string(),
            description: "Returns a cache-only snapshot of the Debug Inspector session: last async target state and provenance, breakpoint list, recent watched variables, timeline summary, and current source location. It never sends a GDB command. Recommended as the first call to understand the current debug context. Read-only, no confirm required."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {},
                "required": []
            }),
        },
        Tool {
            name: "debug_list_variables".to_string(),
            description: "Lists global/static variable candidates directly from the current ELF DWARF data. Use this before reading or inspecting variables when the exact expression is unknown. Supports fuzzy filtering by name, type, or source file. Read-only and does not touch the target."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "query": {
                        "type": "string",
                        "description": "Optional case-insensitive substring matched against expression, type, and source path."
                    },
                    "maxResults": {
                        "type": "integer",
                        "description": "Maximum candidates returned. Default 100, max 500."
                    },
                    "includeStatic": {
                        "type": "boolean",
                        "description": "Include file-static and function-static variables. Default true."
                    },
                    "includeSystemFiles": {
                        "type": "boolean",
                        "description": "Include variables from toolchain/system sources. Default false."
                    }
                },
                "required": []
            }),
        },
        Tool {
            name: "debug_inspect_variable".to_string(),
            description: "Reads one halted-target expression through GDB/MI variable objects and returns its current value, canonical type, and structured child fields/array items. Handles typedefs, pointers, anonymous fields, C++ access groups, and pretty-printers. Read-only; it never halts or resumes the target."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "expression": {
                        "type": "string",
                        "description": "GDB expression returned by debug_list_variables or a child expression from a previous inspection."
                    },
                    "maxChildren": {
                        "type": "integer",
                        "description": "Maximum immediate children returned. Default 32, max 256."
                    },
                    "includeRaw": {
                        "type": "boolean",
                        "description": "Include raw GDB/MI responses for diagnostics. Default false."
                    }
                },
                "required": ["expression"]
            }),
        },
        Tool {
            name: "debug_clear_session_timeline".to_string(),
            description: "Clears the Debug Inspector timeline log. Does not affect breakpoints or watched variable cache. Read-only, no confirm required."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {},
                "required": []
            }),
        },
        Tool {
            name: "debug_export_session_report".to_string(),
            description: "Exports the current Debug Inspector session as Markdown: target state, breakpoints, watched variables, current source location, and the recent timeline. Read-only, no confirm required."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {},
                "required": []
            }),
        },
        Tool {
            name: "debug_get_session_timeline".to_string(),
            description: "Returns Debug Inspector timeline events with optional filters. Useful for agents to review MCP calls, GDB actions, breakpoint hits, and failures without pulling the full session state."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "limit": {
                        "type": "integer",
                        "description": "Maximum events to return. Default 50, max 100."
                    },
                    "eventType": {
                        "type": "string",
                        "description": "Optional exact event type filter, e.g. breakpoint_hit, mcp_tool_call, target_step, error."
                    },
                    "toolName": {
                        "type": "string",
                        "description": "Optional exact MCP tool name filter."
                    },
                    "success": {
                        "type": "boolean",
                        "description": "Optional success filter."
                    }
                },
                "required": []
            }),
        },
        Tool {
            name: "debug_get_breakpoint_hits".to_string(),
            description: "Returns breakpoint-hit timeline events plus the current breakpoint hit counts. Read-only, no confirm required."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "limit": {
                        "type": "integer",
                        "description": "Maximum hit events to return. Default 50, max 100."
                    }
                },
                "required": []
            }),
        },
        Tool {
            name: "debug_get_variable_history".to_string(),
            description: "Returns recent Inspector variable samples for trend review. Supports optional time window filters (sinceMs/untilMs) for fetching historical data over a specific period. Read-only, no confirm required. All returned samples are from the Inspector in-memory cache; no GDB target access."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "expression": {
                        "type": "string",
                        "description": "Optional exact watched expression to return."
                    },
                    "limit": {
                        "type": "integer",
                        "description": "Maximum samples per variable. Default 50, max 120."
                    },
                    "sinceMs": {
                        "type": "integer",
                        "description": "Only include samples with timestamp >= sinceMs (epoch ms). For relative windows, compute now - windowMs."
                    },
                    "untilMs": {
                        "type": "integer",
                        "description": "Only include samples with timestamp <= untilMs (epoch ms). Defaults to now if omitted."
                    }
                },
                "required": []
            }),
        },
        Tool {
            name: "debug_diagnose_session".to_string(),
            description: "Returns a cache-only agent diagnostic bundle: last async target state and provenance, recommendations, recent errors, recent timeline, breakpoint hits, and variable changes. It never sends a GDB command. Read-only, no confirm required."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "timelineLimit": {
                        "type": "integer",
                        "description": "Recent timeline events to include. Default 20, max 100."
                    },
                    "variableHistoryLimit": {
                        "type": "integer",
                        "description": "Recent samples per variable to inspect for change summaries. Default 5, max 120."
                    }
                },
                "required": []
            }),
        },
        Tool {
            name: "get_mcp_session_health".to_string(),
            description: "Returns a strictly observational Agent readiness summary before tool calls: GDB/OpenOCD/MCP status, last async target state and provenance, severe OpenOCD errors, safe read/write flags, and recommended next action. It never sends a GDB command. Read-only, no confirm required."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {},
                "required": []
            }),
        },
        Tool {
            name: "get_mcp_permission_policy".to_string(),
            description: "Returns OctoLink MCP tool permission levels (readonly, may_halt, write_variable, reset_target, serial_tx) and whether confirm:true is required. Read-only, no confirm required."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {},
                "required": []
            }),
        },
        Tool {
            name: "telemetry_get_history".to_string(),
            description: "Returns recent cached telemetry datasets from GDB watches and stream variables, with per-series summary stats (latest/min/max/mean/delta/sampleRate/age). Use this for live tuning instead of repeatedly polling GDB while the target is running. Read-only, no confirm required."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "source": {
                        "type": "string",
                        "description": "Optional source filter, usually 'gdb' or 'stream'."
                    },
                    "key": {
                        "type": "string",
                        "description": "Optional exact series key, such as a GDB expression ('uwTick') or stream key."
                    },
                    "sinceMs": {
                        "type": "integer",
                        "description": "Only include samples with timestamp >= sinceMs (epoch ms)."
                    },
                    "timeWindowMs": {
                        "type": "integer",
                        "description": "Relative window ending now, for example 5000 for the last 5 seconds. Ignored when sinceMs is provided."
                    },
                    "limitPerSeries": {
                        "type": "integer",
                        "description": "Maximum samples per series. Default 500, max 5000."
                    },
                    "maxSeries": {
                        "type": "integer",
                        "description": "Maximum number of series returned. Default 64, max 128."
                    },
                    "includeSamples": {
                        "type": "boolean",
                        "description": "Whether to include raw samples. Default true. Set false for a compact stats-only response."
                    }
                },
                "required": []
            }),
        },
        Tool {
            name: "telemetry_list_series".to_string(),
            description: "Lists currently available cached telemetry series with compact latest-value summaries. Use this before telemetry_start_capture when the agent does not know the exact stream key or GDB watch expression. Read-only, no confirm required."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "source": {
                        "type": "string",
                        "description": "Optional source filter, usually 'gdb' or 'stream'."
                    },
                    "query": {
                        "type": "string",
                        "description": "Optional fuzzy filter matched against key and label, such as 'yaw', '214', or 'uwTick'."
                    },
                    "timeWindowMs": {
                        "type": "integer",
                        "description": "Only list series with samples in the recent window. Default 10000."
                    },
                    "maxSeries": {
                        "type": "integer",
                        "description": "Maximum number of series returned. Default 64, max 128."
                    }
                },
                "required": []
            }),
        },
        Tool {
            name: "telemetry_suggest_series".to_string(),
            description: "Agent-friendly discovery tool: ranks active telemetry series by natural-language query, semantic key, raw key, unit, recency, density, and rate. Use this before telemetry_get_history, telemetry_start_capture, or tuning when the exact source+key is not known. Queries like 'yaw rpm', 'pitch rpm', 'yaw error', 'imu yaw', and 'cmd rpm' are supported. Read-only, no confirm required."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "query": {
                        "type": "string",
                        "description": "Optional natural-language or keyword filter matched against key and label, such as 'yaw', 'motor', '214', or 'uwTick'."
                    },
                    "source": {
                        "type": "string",
                        "description": "Optional source filter, usually 'gdb' or 'stream'."
                    },
                    "timeWindowMs": {
                        "type": "integer",
                        "description": "Only consider series with samples in the recent window. Default 10000."
                    },
                    "maxSeries": {
                        "type": "integer",
                        "description": "Maximum number of candidates returned. Default 16, max 64."
                    }
                },
                "required": []
            }),
        },
        Tool {
            name: "telemetry_find_series".to_string(),
            description: "Alias of telemetry_suggest_series for natural-language Agent discovery. Input yaw, yaw rpm, pitch rpm, pitch error, imu yaw, stream:220, or a semantic key like mini_gimbal_yaw_cmd_rpm; returns ranked likely telemetry sources with source/key/semanticKey/displayName/unit/score/reason/summary. Read-only, no confirm required."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "query": {
                        "type": "string",
                        "description": "Natural-language query or key, such as 'yaw', 'pitch error', 'imu', 'stream:214', or 'mini_gimbal_imu_yaw'."
                    },
                    "source": {
                        "type": "string",
                        "description": "Optional source filter, usually 'stream' or 'gdb'."
                    },
                    "timeWindowMs": {
                        "type": "integer",
                        "description": "Only consider series with samples in this recent window. Default 10000."
                    },
                    "maxSeries": {
                        "type": "integer",
                        "description": "Maximum candidates returned. Default 16, max 64."
                    }
                },
                "required": []
            }),
        },
        Tool {
            name: "telemetry_start_capture".to_string(),
            description: "Creates a trigger-based telemetry capture session. Matching incoming GDB/stream samples are recorded after startCondition becomes true and stop when stopCondition becomes true or maxDurationMs elapses. Conditions support simple numeric comparisons over value or v, such as value > 10. By default, if the requested source/key has no recent samples, the tool returns captureUsable:false without creating a capture. Call telemetry_suggest_series or telemetry_list_series first to discover available keys. Pass allowEmptyCapture:true to force creation anyway. Read-only setup, no confirm required."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "name": {
                        "type": "string",
                        "description": "Optional human readable capture name."
                    },
                    "source": {
                        "type": "string",
                        "description": "Optional source filter, usually 'gdb' or 'stream'."
                    },
                    "key": {
                        "type": "string",
                        "description": "Optional exact series key/expression to capture."
                    },
                    "startCondition": {
                        "type": "string",
                        "description": "Optional numeric condition. If omitted, capture starts on the first matching sample. Examples: 'value > 0.5', 'v == 1'."
                    },
                    "stopCondition": {
                        "type": "string",
                        "description": "Optional numeric condition that stops capture when true. Examples: 'value < 0.1', 'v >= 100'."
                    },
                    "maxDurationMs": {
                        "type": "integer",
                        "description": "Optional maximum recording duration after capture starts. Prevents forgotten captures from growing indefinitely."
                    },
                    "allowEmptyCapture": {
                        "type": "boolean",
                        "description": "If true, create the capture even when the requested source/key has no recent samples. Default false; the tool rejects and suggests alternatives instead."
                    },
                    "recentWindowMs": {
                        "type": "integer",
                        "description": "Window used to decide whether source/key has recent samples before creating the capture. Default 10000."
                    }
                },
                "required": []
            }),
        },
        Tool {
            name: "telemetry_get_capture".to_string(),
            description: "Returns one telemetry capture session and its samples by id. Read-only, no confirm required."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "id": {
                        "type": "string",
                        "description": "Capture id returned by telemetry_start_capture."
                    },
                    "includeSamples": {
                        "type": "boolean",
                        "description": "Whether to include raw samples. Default true. Set false for a compact stats-only response."
                    }
                },
                "required": ["id"]
            }),
        },
        Tool {
            name: "telemetry_list_captures".to_string(),
            description: "Lists telemetry capture sessions, including waiting/recording/stopped state and sample counts. Read-only, no confirm required."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {},
                "required": []
            }),
        },
        Tool {
            name: "telemetry_stop_capture".to_string(),
            description: "Manually stops a telemetry capture session and returns the final dataset. Use when the user says the test phase is done. No target-side effect, no confirm required."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "id": {
                        "type": "string",
                        "description": "Capture id returned by telemetry_start_capture."
                    },
                    "reason": {
                        "type": "string",
                        "description": "Optional stop reason. Default manualStop."
                    }
                },
                "required": ["id"]
            }),
        },
        Tool {
            name: "tuning_write_and_observe".to_string(),
            description: "Writes a GDB variable, then observes a matching telemetry series for a short window and returns before/after samples, tuning metrics, trendTags, naturalSummary, improved, and recommendedNextAction. If telemetryKey is omitted, OctoLink infers mini gimbal yaw/pitch/error/cmd telemetry from the expression name. Prefers telemetry over synchronous GDB reads while the target is running. Requires confirm:true because it writes target state."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "expression": { "type": "string", "description": "GDB variable/expression to write." },
                    "value": { "type": "string", "description": "Value passed to GDB set var." },
                    "telemetryKey": { "type": "string", "description": "Raw or semantic telemetry key to observe. If omitted, query is used." },
                    "query": { "type": "string", "description": "Natural language query used to find telemetry, e.g. yaw or pitch error." },
                    "source": { "type": "string", "description": "Preferred telemetry source, default stream." },
                    "observeMs": { "type": "integer", "description": "Observation window after write. Default 4000, clamped 1000..10000." },
                    "targetValue": { "type": "number", "description": "Optional expected target/reference value for step metrics." },
                    "confirm": { "type": "boolean", "description": "Must be true to write the variable." }
                },
                "required": ["expression", "value", "confirm"]
            }),
        },
        Tool {
            name: "tuning_step_response".to_string(),
            description: "Runs a step-response observation, optionally writing a setpoint/control variable first, and returns overshoot, steady-state error, response speed, oscillation trend, trendTags, naturalSummary, and recommendedNextAction. If telemetryKey/query is omitted, it internally suggests an active telemetry series instead of failing immediately. Requires confirm:true when writing."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "inputExpression": { "type": "string", "description": "Optional GDB variable to write before observing, such as a setpoint or kp." },
                    "inputValue": { "type": "string", "description": "Value for inputExpression." },
                    "telemetryKey": { "type": "string", "description": "Raw or semantic telemetry key to observe." },
                    "query": { "type": "string", "description": "Natural-language telemetry query." },
                    "source": { "type": "string", "description": "Preferred telemetry source, default stream." },
                    "targetValue": { "type": "number", "description": "Expected final target/reference value." },
                    "observeMs": { "type": "integer", "description": "Observation window after optional write. Default 5000, clamped 1000..15000." },
                    "confirm": { "type": "boolean", "description": "Must be true when inputExpression/inputValue is provided." }
                },
                "required": []
            }),
        },
        Tool {
            name: "tuning_compare_before_after".to_string(),
            description: "Compares two telemetry windows or captures by raw key or semantic key. Both windows must contain real numeric samples; otherwise it returns success=false, telemetryUsable=false, improved=null, and insufficient_data without gain or stability advice. Read-only, no confirm required."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "source": { "type": "string", "description": "Telemetry source, default stream." },
                    "telemetryKey": { "type": "string", "description": "Raw or semantic telemetry key to compare." },
                    "query": { "type": "string", "description": "Natural-language telemetry query." },
                    "beforeCaptureId": { "type": "string", "description": "Optional capture id for the before dataset." },
                    "afterCaptureId": { "type": "string", "description": "Optional capture id for the after dataset." },
                    "splitTimestampMs": { "type": "integer", "description": "Optional timestamp splitting recent history into before/after windows." },
                    "timeWindowMs": { "type": "integer", "description": "History window when captures are omitted. Default 10000." },
                    "targetValue": { "type": "number", "description": "Optional reference value for both windows." }
                },
                "required": []
            }),
        },
        Tool {
            name: "debug_get_source_context".to_string(),
            description: "Returns a source code snippet around a given file:line. If file/line are omitted, uses the Inspector current execution position. Supports contextLines and sourceRoot for path resolution. Content is capped at 64KB. Read-only, no confirm required."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "file": {
                        "type": "string",
                        "description": "Source file path. If omitted, uses the Inspector current execution position file."
                    },
                    "line": {
                        "type": "integer",
                        "description": "Target line number. If omitted, uses the Inspector current execution position line."
                    },
                    "sourceRoot": {
                        "type": "string",
                        "description": "Source root directory for path resolution. If omitted, uses the configured Inspector source root."
                    },
                    "contextLines": {
                        "type": "integer",
                        "description": "Number of context lines above and below the target line. Default 20, max 100."
                    }
                },
                "required": []
            }),
        },
        Tool {
            name: "debug_collect_variable_dataset".to_string(),
            description: "Collect a time-series dataset by polling multiple GDB expressions at a fixed interval over a duration. Designed for parameter tuning: pass a list of expressions, an interval, and a duration; the tool batch-reads all expressions each tick and returns a structured dataset. Requires confirm:true because it halts the target during collection."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "expressions": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "GDB expressions to poll each tick (1..32)."
                    },
                    "intervalMs": {
                        "type": "integer",
                        "description": "Polling interval in ms. Default 200, clamped 50..5000."
                    },
                    "durationMs": {
                        "type": "integer",
                        "description": "Total collection window in ms. Default 5000, clamped 500..30000."
                    },
                    "timeoutMs": {
                        "type": "integer",
                        "description": "Timeout per expression evaluation in ms. Default 1000, clamped 200..10000."
                    },
                    "haltIfRunning": {
                        "type": "boolean",
                        "description": "Halt the target before collection. Default true. If false and target is running, returns an error."
                    },
                    "resumeAfter": {
                        "type": "boolean",
                        "description": "Resume target after collection completes. Default false."
                    },
                    "confirm": {
                        "type": "boolean",
                        "description": "Must be true to execute. This halts the target and repeatedly queries GDB."
                    }
                },
                "required": ["expressions", "confirm"]
            }),
        },
        Tool {
            name: "debug_open_source_location".to_string(),
            description: "Sets the Inspector current source location (file + line). The Inspector window will jump to this position on next refresh and a timeline event is recorded. Does not affect target execution. Read-only, no confirm required."
                .to_string(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "file": {
                        "type": "string",
                        "description": "Source file path."
                    },
                    "line": {
                        "type": "integer",
                        "description": "Line number."
                    }
                },
                "required": ["file", "line"]
            }),
        },
    ]
}

/// Dispatch a tool call by name with optional arguments. Returns the tool result.
pub fn call_tool(
    name: &str,
    app: &AppHandle,
    args: Option<&Value>,
    context: &McpClientContext,
) -> ToolResult {
    let no_args = json!({});
    let args = args.unwrap_or(&no_args);

    if let Some(required) = required_debug_authorization(name, args) {
        let state = app.state::<DebugSessionControlState>();
        if let Err(error) = state.require_lease(&context.connection_id, required) {
            return ToolResult::error(error);
        }
        if let Some(job) = state.active_job() {
            if name != "firmware_flash" {
                return ToolResult::error(format!(
                    "Debug job {} ({}) owns the target state channel and is {} at stage '{}'. Poll debug_job_get before issuing another state-changing tool.",
                    job.id, job.kind, job.status, job.stage
                ));
            }
        }
    }

    if uses_gdb_state_channel(name)
        && !matches!(
            name,
            "debug_session_takeover"
                | "debug_flow_get"
                | "debug_flow_cancel"
                | "debug_job_get"
                | "debug_job_list"
        )
    {
        if let Some(job) = app.state::<DebugSessionControlState>().active_job() {
            return ToolResult::error(format!(
                "Debug job {} ({}) owns the GDB/target channel and is {} at stage '{}'. Poll the job or cancel it before issuing another GDB operation.",
                job.id, job.kind, job.status, job.stage
            ));
        }
    }

    match name {
        "workspace_get_active_config" => {
            json_text(crate::debug_control::workspace_active_config_value(app))
        }
        "debug_preflight" => json_text(crate::debug_control::debug_preflight_value(app)),
        "debug_session_takeover" => {
            if let Err(error) = require_confirm(args, name) {
                return error;
            }
            let authorization = match extract_string_arg(args, "authorization") {
                Ok(value) => value,
                Err(error) => return error,
            };
            let state = app.state::<DebugSessionControlState>();
            match state.acquire_lease(
                &context.connection_id,
                &context.display_name(),
                authorization.trim(),
                extract_opt_u64(args, "ttlMs"),
                args.get("reason")
                    .and_then(Value::as_str)
                    .map(str::to_string),
                extract_opt_bool(args, "force").unwrap_or(false),
            ) {
                Ok(lease) => json_text(json!({
                    "success": true,
                    "lease": lease,
                    "client": context,
                    "message": "Debug-chain lease acquired for this MCP connection."
                })),
                Err(error) => ToolResult::error(error),
            }
        }
        "release_debug_lease" => {
            let force = extract_opt_bool(args, "force").unwrap_or(false);
            if force {
                if let Err(error) = require_confirm(args, name) {
                    return error;
                }
            }
            let state = app.state::<DebugSessionControlState>();
            match state.release_lease(
                &context.connection_id,
                args.get("leaseId").and_then(Value::as_str),
                force,
            ) {
                Ok(released) => json_text(json!({
                    "success": true,
                    "released": released,
                    "message": if released.is_some() { "Debug-chain lease released." } else { "No active debug-chain lease." }
                })),
                Err(error) => ToolResult::error(error),
            }
        }
        "debug_recover_stack" => {
            if let Err(error) = require_confirm(args, name) {
                return error;
            }
            match crate::debug_control::recover_debug_stack(
                app,
                extract_opt_bool(args, "reconnect").unwrap_or(true),
                extract_opt_bool(args, "haltAfterConnect").unwrap_or(false),
                extract_opt_bool(args, "forceRestartOpenocd").unwrap_or(false),
                extract_opt_u64(args, "timeoutMs").unwrap_or(8000),
            ) {
                Ok(value) => json_text(value),
                Err(error) => ToolResult::error(error),
            }
        }
        "gdb_recover_session" | "debug_recover_session" => {
            if let Err(error) = require_confirm(args, name) {
                return error;
            }
            match crate::debug_control::recover_debug_stack(
                app,
                extract_opt_bool(args, "reconnect").unwrap_or(true),
                false,
                false,
                extract_opt_u64(args, "connectTimeoutMs").unwrap_or(8000),
            ) {
                Ok(value) => json_text(value),
                Err(error) => ToolResult::error(error),
            }
        }
        "firmware_image_identity" => {
            let state = app.state::<DebugSessionControlState>();
            let path = args
                .get("elfPath")
                .and_then(Value::as_str)
                .map(str::to_string)
                .or_else(|| state.active_config().and_then(|config| config.elf_path));
            match path {
                Some(path) => json_text(json!({ "firmware": state.firmware_identity(&path) })),
                None => {
                    ToolResult::error("No ELF path was provided and no active ELF is configured.")
                }
            }
        }
        "firmware_flash" => {
            if let Err(error) = require_confirm(args, name) {
                return error;
            }
            match crate::debug_control::start_firmware_flash_job(
                app,
                context.connection_id.clone(),
                args.get("elfPath")
                    .and_then(Value::as_str)
                    .map(str::to_string),
                args.get("verifyMode")
                    .and_then(Value::as_str)
                    .unwrap_or("openocd")
                    .to_string(),
                extract_opt_bool(args, "reconnect").unwrap_or(true),
                extract_opt_u64(args, "timeoutMs").unwrap_or(120_000),
            ) {
                Ok(job) => json_text(json!({
                    "accepted": true,
                    "job": job,
                    "nextTool": "debug_job_get",
                    "nextArgs": { "jobId": job.id },
                })),
                Err(error) => ToolResult::error(error),
            }
        }
        "debug_job_get" => {
            let id = match extract_string_arg(args, "jobId") {
                Ok(value) => value,
                Err(error) => return error,
            };
            let state = app.state::<DebugSessionControlState>();
            match state.get_job(&id) {
                Some(job) => json_text(json!({ "job": job })),
                None => ToolResult::error(format!("Debug job '{id}' was not found.")),
            }
        }
        "debug_job_list" => {
            let state = app.state::<DebugSessionControlState>();
            let jobs = state.list_jobs(extract_opt_usize(args, "limit").unwrap_or(20));
            json_text(json!({ "count": jobs.len(), "jobs": jobs }))
        }
        "debug_flow_validate" => {
            let Some(flow) = args.get("flow") else {
                return ToolResult::error("Missing or invalid 'flow'");
            };
            match crate::debug_flow::validate_flow_value(flow) {
                Ok(compiled) => json_text(json!({
                    "valid": true,
                    "compiled": compiled,
                    "nextTool": "debug_flow_start",
                })),
                Err(errors) => json_text(json!({ "valid": false, "errors": errors })),
            }
        }
        "debug_flow_start" => {
            if let Err(error) = require_confirm(args, name) {
                return error;
            }
            let Some(flow) = args.get("flow") else {
                return ToolResult::error("Missing or invalid 'flow'");
            };
            let compiled = match crate::debug_flow::validate_flow_value(flow) {
                Ok(compiled) => compiled,
                Err(errors) => {
                    return json_text(
                        json!({ "accepted": false, "valid": false, "errors": errors }),
                    )
                }
            };
            match crate::debug_flow::start_flow_job(app, context.connection_id.clone(), compiled) {
                Ok(job) => json_text(json!({
                    "accepted": true,
                    "job": job,
                    "nextTool": "debug_flow_get",
                    "nextArgs": { "jobId": job.id },
                })),
                Err(error) => ToolResult::error(error),
            }
        }
        "debug_flow_get" => {
            let id = match extract_string_arg(args, "jobId") {
                Ok(value) => value,
                Err(error) => return error,
            };
            match app
                .state::<crate::debug_flow::DebugFlowState>()
                .snapshot(&id)
            {
                Some(run) => json_text(json!({ "run": run })),
                None => ToolResult::error(format!("Debug flow run '{id}' was not found.")),
            }
        }
        "debug_flow_cancel" => {
            if let Err(error) = require_confirm(args, name) {
                return error;
            }
            let id = match extract_string_arg(args, "jobId") {
                Ok(value) => value,
                Err(error) => return error,
            };
            let flows = app.state::<crate::debug_flow::DebugFlowState>();
            let jobs = app.state::<DebugSessionControlState>();
            match flows.cancel(&id, &context.connection_id, &jobs) {
                Ok(()) => json_text(
                    json!({ "success": true, "jobId": id, "message": "Cancellation requested." }),
                ),
                Err(error) => ToolResult::error(error),
            }
        }
        "telemetry_configure_watch_set" => {
            let sets = match args.get("sets").and_then(Value::as_array) {
                Some(values) if !values.is_empty() => values
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect::<Vec<_>>(),
                _ => return ToolResult::error("sets must be a non-empty string array."),
            };
            match crate::debug_control::configure_diagnostic_watch_set(
                app,
                &sets,
                args.get("elfPath").and_then(Value::as_str),
            ) {
                Ok(value) => json_text(value),
                Err(error) => ToolResult::error(error),
            }
        }
        "telemetry_watch_set_status" => {
            let request_id = match extract_string_arg(args, "requestId") {
                Ok(value) => value,
                Err(error) => return error,
            };
            let state = app.state::<DebugSessionControlState>();
            let receipt = state.watch_set_receipt(request_id.trim());
            let telemetry = app.state::<TelemetryHistoryState>();
            let applied_expressions = receipt
                .as_ref()
                .map(|receipt| {
                    receipt
                        .added
                        .iter()
                        .chain(receipt.already_subscribed.iter())
                        .collect::<std::collections::HashSet<_>>()
                })
                .unwrap_or_default();
            let applied = receipt.as_ref().is_some_and(|receipt| {
                receipt.rejected.is_empty() && !applied_expressions.is_empty()
            });
            let applied_at_ms = receipt.as_ref().map(|receipt| receipt.timestamp_ms);
            let matching_samples = if applied_expressions.is_empty() {
                Vec::new()
            } else {
                telemetry
                    .get_history(Some("gdb"), None, applied_at_ms, 5000)
                    .into_iter()
                    .flat_map(|series| series.samples)
                    .filter(|sample| applied_expressions.contains(&sample.key))
                    .collect::<Vec<_>>()
            };
            let numeric_samples = matching_samples
                .iter()
                .filter(|sample| sample.value.is_some_and(f64::is_finite))
                .collect::<Vec<_>>();
            let data_ready = applied && !numeric_samples.is_empty();
            let first_sample_at_ms = numeric_samples
                .iter()
                .map(|sample| sample.timestamp_ms)
                .min();
            let last_sample_at_ms = numeric_samples
                .iter()
                .map(|sample| sample.timestamp_ms)
                .max();
            json_text(json!({
                "requestId": request_id,
                "acknowledged": receipt.is_some(),
                "applied": applied,
                "pollingConfigured": receipt.as_ref().is_some_and(|receipt| receipt.polling),
                "streaming": data_ready,
                "dataReady": data_ready,
                "sampleCount": numeric_samples.len(),
                "firstSampleAtMs": first_sample_at_ms,
                "lastSampleAtMs": last_sample_at_ms,
                "evidenceSufficient": data_ready,
                "evidenceStatus": if data_ready { "samples_received" } else { "insufficient_data" },
                "next": if receipt.is_none() {
                    "The main UI has not acknowledged this watch-set request. Poll this tool again."
                } else if !applied {
                    "The watch set was not fully applied. Inspect the receipt rejection details before collecting data."
                } else if !data_ready {
                    "The watch set is applied, but OctoLink has not cached a numeric sample for it yet. Keep the target/data source active and poll again; do not draw a hardware conclusion from polling=true."
                } else {
                    "Real backend samples are available for this applied watch set."
                },
                "receipt": receipt,
            }))
        }
        "telemetry_capture_export" => {
            let capture_id = match extract_string_arg(args, "captureId") {
                Ok(value) => value,
                Err(error) => return error,
            };
            match crate::debug_control::export_telemetry_capture(
                app,
                &capture_id,
                args.get("format")
                    .and_then(Value::as_str)
                    .unwrap_or("long_csv"),
                args.get("outputDir").and_then(Value::as_str),
            ) {
                Ok(value) => json_text(value),
                Err(error) => ToolResult::error(error),
            }
        }
        // Existing read-only tools
        "get_backend_status" => {
            let status = get_backend_status();
            match serde_json::to_string_pretty(&status) {
                Ok(json) => ToolResult::text(json),
                Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
            }
        }
        "get_openocd_status" => {
            let state = app.state::<OpenOcdProcessState>();
            let status = get_openocd_status_inner(&state);
            match serde_json::to_string_pretty(&status) {
                Ok(json) => ToolResult::text(json),
                Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
            }
        }
        "get_gdb_status" => {
            let state = app.state::<GdbProcessState>();
            let status = get_gdb_status_from_state(&state);
            match serde_json::to_string_pretty(&status) {
                Ok(json) => ToolResult::text(json),
                Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
            }
        }
        "gdb_health_check" => {
            let timeout = extract_opt_u64(args, "timeoutMs").unwrap_or(700);
            let state = app.state::<GdbProcessState>();
            let status_before = get_gdb_status_from_state(&state);
            let started_at = timestamp_ms();
            let _lock = match state.command_lock.try_lock() {
                Ok(g) => g,
                Err(e) => {
                    let result = json!({
                        "success": false,
                        "responsive": false,
                        "busy": true,
                        "gdbStatus": status_before,
                        "elapsedMs": timestamp_ms().saturating_sub(started_at),
                        "message": format!("GDB command lane is busy: {}", e),
                        "nextSuggestion": "Wait for the current command to finish. If it stays busy, request allow_reset and use debug_recover_stack once."
                    });
                    return match serde_json::to_string_pretty(&result) {
                        Ok(json) => ToolResult::text(json),
                        Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                    };
                }
            };

            let probe = send_gdb_mi_command_wait("-gdb-version", timeout, &state, Some(app), false);
            let status_after = get_gdb_status_from_state(&state);
            let result = match probe {
                Ok((_token, raw)) => json!({
                    "success": true,
                    "responsive": true,
                    "busy": false,
                    "gdbStatus": status_after,
                    "elapsedMs": timestamp_ms().saturating_sub(started_at),
                    "rawFirstLine": raw.lines().next().unwrap_or(""),
                    "message": "GDB/MI is responsive."
                }),
                Err(e) => json!({
                    "success": false,
                    "responsive": false,
                    "busy": false,
                    "gdbStatusBefore": status_before,
                    "gdbStatusAfter": status_after,
                    "elapsedMs": timestamp_ms().saturating_sub(started_at),
                    "error": e,
                    "nextSuggestion": "Request allow_reset authorization and use debug_recover_stack once."
                }),
            };
            match serde_json::to_string_pretty(&result) {
                Ok(json) => ToolResult::text(json),
                Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
            }
        }
        "debug_write_and_verify" => {
            if let Err(e) = require_confirm(args, "debug_write_and_verify") {
                return e;
            }
            let expression = match extract_string_arg(args, "expression") {
                Ok(v) => v.trim().to_string(),
                Err(e) => return e,
            };
            let value = match extract_string_arg(args, "value") {
                Ok(v) => v.trim().to_string(),
                Err(e) => return e,
            };
            if expression.is_empty() || value.is_empty() {
                return ToolResult::error("expression and value must be non-empty".to_string());
            }
            if let Err(e) = ensure_single_line(&expression, "expression") {
                return e;
            }
            if let Err(e) = ensure_single_line(&value, "value") {
                return e;
            }

            let timeout = extract_opt_u64(args, "timeoutMs").unwrap_or(2500);
            let state = app.state::<GdbProcessState>();
            let _lock = match state.command_lock.lock() {
                Ok(g) => g,
                Err(e) => return ToolResult::error(e.to_string()),
            };
            let state_before = state
                .target_state
                .lock()
                .map(|g| g.clone())
                .unwrap_or_else(|_| "unknown".to_string());
            let mut halted_by_tool = false;
            if !target_state_has_async_confirmation(&state, "stopped", "gdb_async_stopped") {
                match interrupt_target_inner(app, &state, false) {
                    Ok(()) => halted_by_tool = state_before == "running",
                    Err(e) => {
                        let target_state = state
                            .target_state
                            .lock()
                            .map(|g| g.clone())
                            .unwrap_or_else(|_| "unknown".to_string());
                        if !target_state_has_async_confirmation(
                            &state,
                            "stopped",
                            "gdb_async_stopped",
                        ) {
                            return json_text(json!({
                                "success": false,
                                "verified": false,
                                "expression": expression,
                                "requestedValue": value,
                                "target_state_before": state_before,
                                "target_state_after": target_state,
                                "haltedByTool": false,
                                "error": e,
                                "nextSuggestion": "Call gdb_health_check once. If the stack is unhealthy, use debug_recover_stack; do not loop interrupt or reset attempts."
                            }));
                        }
                    }
                }
            }

            let command = format!("set var {} = {}", expression, value);
            let escaped = escape_mi_string(&command);
            let command_body = format!("-interpreter-exec console \"{}\"", escaped);
            let write_result =
                send_gdb_mi_command_wait(&command_body, timeout, &state, Some(app), false);
            let state_after_write = state
                .target_state
                .lock()
                .map(|g| g.clone())
                .unwrap_or_else(|_| "unknown".to_string());
            match write_result {
                Ok((_token, write_raw)) => {
                    if write_raw.contains("^error") {
                        let msg = extract_mi_string_field(&write_raw, "msg")
                            .unwrap_or_else(|| "GDB rejected variable write".to_string());
                        return json_text(json!({
                            "success": false,
                            "verified": false,
                            "expression": expression,
                            "requestedValue": value,
                            "target_state_before": state_before,
                            "target_state_after": state_after_write,
                            "haltedByTool": halted_by_tool,
                            "writeRawResponse": write_raw,
                            "error": msg
                        }));
                    }
                    let read_back =
                        evaluate_expression_inner(&expression, timeout, &state, Some(app), false);
                    let verified = read_back.success && read_back.value.is_some();
                    let read_value = read_back.value.clone();
                    json_text(json!({
                        "success": verified,
                        "verified": verified,
                        "expression": expression,
                        "requestedValue": value,
                        "readBackValue": read_value,
                        "target_state_before": state_before,
                        "target_state_after": state_after_write,
                        "haltedByTool": halted_by_tool,
                        "writeRawResponse": write_raw,
                        "readRawResponse": read_back.raw_response,
                        "readError": read_back.error,
                        "message": if verified { "Write completed and read-back succeeded." } else { "Write was sent, but read-back verification failed." }
                    }))
                }
                Err(e) => json_text(json!({
                    "success": false,
                    "verified": false,
                    "expression": expression,
                    "requestedValue": value,
                    "target_state_before": state_before,
                    "target_state_after": state_after_write,
                    "haltedByTool": halted_by_tool,
                    "error": e,
                    "nextSuggestion": "Call gdb_health_check once. If responsive=false, use debug_recover_stack with an allow_reset lease and confirm:true."
                })),
            }
        }
        "debug_capture_fault_context" => {
            let timeout = extract_opt_u64(args, "timeoutMs").unwrap_or(800);
            let state = app.state::<GdbProcessState>();
            let _lock = match state.command_lock.lock() {
                Ok(g) => g,
                Err(e) => return ToolResult::error(e.to_string()),
            };
            let status = get_gdb_status_from_state(&state);
            let mut expressions = vec![
                ("pc", "$pc"),
                ("sp", "$sp"),
                ("lr", "$lr"),
                ("xpsr", "$xpsr"),
                ("ipsr", "$ipsr"),
                ("msp", "$msp"),
                ("psp", "$psp"),
                ("control", "$control"),
                ("shcsr", "*(unsigned int*)0xE000ED24"),
                ("cfsr", "*(unsigned int*)0xE000ED28"),
                ("hfsr", "*(unsigned int*)0xE000ED2C"),
                ("dfsr", "*(unsigned int*)0xE000ED30"),
                ("mmfar", "*(unsigned int*)0xE000ED34"),
                ("bfar", "*(unsigned int*)0xE000ED38"),
                ("afsr", "*(unsigned int*)0xE000ED3C"),
            ];
            let mut register_results: Vec<Value> = Vec::new();
            for (label, expr) in expressions.drain(..) {
                let r = evaluate_expression_inner(expr, timeout, &state, Some(app), false);
                register_results.push(json!({
                    "name": label,
                    "expression": expr,
                    "success": r.success,
                    "value": r.value,
                    "error": r.error,
                    "rawResponse": r.raw_response
                }));
            }
            let frame = match send_gdb_mi_command_wait(
                "-stack-info-frame",
                timeout,
                &state,
                Some(app),
                false,
            ) {
                Ok((_token, raw)) => json!({ "success": true, "rawResponse": raw }),
                Err(e) => json!({ "success": false, "error": e }),
            };
            let backtrace = match send_gdb_mi_command_wait(
                "-stack-list-frames 0 16",
                timeout * 2,
                &state,
                Some(app),
                false,
            ) {
                Ok((_token, raw)) => json!({ "success": true, "rawResponse": raw }),
                Err(e) => json!({ "success": false, "error": e }),
            };
            let last_stop_reason = state
                .last_stop_reason
                .lock()
                .map(|g| g.clone())
                .unwrap_or(None);
            json_text(json!({
                "success": true,
                "generatedAtMs": timestamp_ms(),
                "gdbStatus": status,
                "lastStopReason": last_stop_reason,
                "frame": frame,
                "backtrace": backtrace,
                "registers": register_results,
                "notes": [
                    "Cortex-M fault registers are read by address and may fail if the target/core does not expose them.",
                    "Use this snapshot in bug reports or before recovering a stuck debug session."
                ]
            }))
        }
        "debug_run_to_breakpoint" => {
            if let Err(e) = require_confirm(args, "debug_run_to_breakpoint") {
                return e;
            }
            let location = match extract_string_arg(args, "location") {
                Ok(v) => v.trim().to_string(),
                Err(e) => return e,
            };
            if location.is_empty() {
                return ToolResult::error("location is empty".to_string());
            }
            if let Err(e) = ensure_single_line(&location, "location") {
                return e;
            }
            let temporary = extract_opt_bool(args, "temporary").unwrap_or(true);
            let hardware = extract_opt_bool(args, "hardware").unwrap_or(false);
            let timeout = extract_opt_u64(args, "timeoutMs").unwrap_or(10000);
            let state = app.state::<GdbProcessState>();
            let _lock = match state.command_lock.lock() {
                Ok(g) => g,
                Err(e) => return ToolResult::error(e.to_string()),
            };
            let mut flags = String::new();
            if temporary {
                flags.push_str(" -t");
            }
            if hardware {
                flags.push_str(" -h");
            }
            let command_body =
                format!("-break-insert{} \"{}\"", flags, escape_mi_string(&location));
            let set_result =
                send_gdb_mi_command_wait(&command_body, 3000, &state, Some(app), false);
            let (breakpoint_id, set_raw) = match set_result {
                Ok((_token, raw)) => (parse_breakpoint_id(&raw), raw),
                Err(e) => {
                    return json_text(json!({
                        "success": false,
                        "breakpointSet": false,
                        "location": location,
                        "error": e,
                        "nextSuggestion": "Call gdb_health_check. If GDB is responsive, verify the breakpoint location and retry."
                    }));
                }
            };
            let stop_seq_before = *state
                .target_stopped_seq
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let continue_result = continue_target_inner(app, &state, false);
            if let Err(e) = continue_result {
                return json_text(json!({
                    "success": false,
                    "breakpointSet": true,
                    "breakpointId": breakpoint_id,
                    "location": location,
                    "setRawResponse": set_raw,
                    "continueError": e,
                    "nextSuggestion": "Call debug_get_session_state, then retry target_continue if appropriate."
                }));
            }
            let wait_result = wait_for_new_stopped(&state, stop_seq_before, timeout);
            let status_after = get_gdb_status_from_state(&state);
            let stop_reason = state
                .last_stop_reason
                .lock()
                .map(|g| g.clone())
                .unwrap_or(None);
            let hit_observed = wait_result.is_ok()
                && stop_reason
                    .as_deref()
                    .map(|s| {
                        s.contains("breakpoint-hit")
                            && breakpoint_id
                                .as_deref()
                                .map(|id| {
                                    s.contains(&format!("bkptno=\"{}\"", id))
                                        || s.contains(&format!("number=\"{}\"", id))
                                        || s.contains(id)
                                })
                                .unwrap_or(true)
                    })
                    .unwrap_or(false);
            json_text(json!({
                "success": hit_observed,
                "breakpointSet": true,
                "breakpointId": breakpoint_id,
                "location": location,
                "temporary": temporary,
                "hardware": hardware,
                "continued": true,
                "hitObserved": hit_observed,
                "waitResult": match wait_result { Ok(seq) => json!({"success": true, "stoppedSeq": seq}), Err(e) => json!({"success": false, "error": e}) },
                "gdbStatus": status_after,
                "lastStopReason": stop_reason,
                "setRawResponse": set_raw,
                "nextSuggestion": if hit_observed { "Call debug_get_session_state or debug_get_source_context to inspect the hit location." } else { "If the target is still running, call target_interrupt. Then inspect debug_get_session_state." }
            }))
        }
        "debug_step_until" => {
            if let Err(e) = require_confirm(args, "debug_step_until") {
                return e;
            }
            let expression = match extract_string_arg(args, "expression") {
                Ok(v) => v.trim().to_string(),
                Err(e) => return e,
            };
            if expression.is_empty() {
                return ToolResult::error("expression is empty".to_string());
            }
            if let Err(e) = ensure_single_line(&expression, "expression") {
                return e;
            }
            let condition = args
                .get("condition")
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            if let Some(cond) = &condition {
                if let Err(e) = ensure_single_line(cond, "condition") {
                    return e;
                }
            }
            let max_steps = extract_opt_usize(args, "maxSteps")
                .unwrap_or(20)
                .clamp(1, 200);
            let step_mode = args
                .get("stepMode")
                .and_then(|v| v.as_str())
                .unwrap_or("over");
            let mi_command = if step_mode == "into" {
                "-exec-step"
            } else {
                "-exec-next"
            };
            let action = if step_mode == "into" {
                "Step Into"
            } else {
                "Step Over"
            };
            let timeout = extract_opt_u64(args, "timeoutMs").unwrap_or(1500);
            let state = app.state::<GdbProcessState>();
            let _lock = match state.command_lock.lock() {
                Ok(g) => g,
                Err(e) => return ToolResult::error(e.to_string()),
            };
            let state_before = state
                .target_state
                .lock()
                .map(|g| g.clone())
                .unwrap_or_else(|_| "unknown".to_string());
            if state_before == "running" {
                return json_text(json!({
                    "success": false,
                    "stepsTaken": 0,
                    "target_state_before": state_before,
                    "message": "Target is running; step_until requires a halted target.",
                    "nextSuggestion": "Call target_interrupt first, then retry debug_step_until."
                }));
            }
            let initial = evaluate_debug_expression(&expression, timeout, &state, Some(app));
            if !initial.success {
                return json_text(json!({
                    "success": false,
                    "stepsTaken": 0,
                    "expression": expression,
                    "initialError": initial.error,
                    "initialRawResponse": initial.raw_response,
                    "target_state_before": state_before,
                    "nextSuggestion": "Check the expression in the current frame. For PC use '$pc' or 'pc'."
                }));
            }
            let initial_value = initial.value.clone();
            let mut samples: Vec<Value> = Vec::new();
            samples.push(json!({
                "step": 0,
                "expressionValue": initial.value,
                "expressionSuccess": initial.success,
                "expressionError": initial.error,
                "conditionValue": Value::Null,
                "conditionMet": false
            }));
            let mut stopped_reason = "max_steps".to_string();
            let mut condition_met = false;
            let mut expression_changed = false;
            let mut steps_taken = 0usize;
            for step in 1..=max_steps {
                let stop_seq_before = *state
                    .target_stopped_seq
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                let motion = start_target_motion(app, &state, mi_command, action);
                let motion_ok = motion
                    .as_ref()
                    .ok()
                    .and_then(|v| v.get("success").and_then(|b| b.as_bool()))
                    .unwrap_or(false);
                if !motion_ok {
                    stopped_reason = "step_command_failed".to_string();
                    samples.push(json!({
                        "step": step,
                        "motion": motion.unwrap_or_else(|e| json!({"success": false, "error": e}))
                    }));
                    break;
                }
                let wait = wait_for_new_stopped(&state, stop_seq_before, timeout.saturating_mul(2));
                if wait.is_err() {
                    stopped_reason = "step_stop_timeout".to_string();
                    samples.push(json!({
                        "step": step,
                        "waitError": wait.err()
                    }));
                    steps_taken = step;
                    break;
                }
                let value_result =
                    evaluate_debug_expression(&expression, timeout, &state, Some(app));
                let condition_result = condition
                    .as_ref()
                    .map(|cond| evaluate_expression_inner(cond, timeout, &state, Some(app), false));
                let cond_value = condition_result.as_ref().and_then(|r| r.value.clone());
                let cond_met = condition_result
                    .as_ref()
                    .map(|r| r.success && gdb_value_truthy(r.value.as_deref()))
                    .unwrap_or(false);
                let changed = condition.is_none() && value_result.value != initial_value;
                samples.push(json!({
                    "step": step,
                    "expressionValue": value_result.value,
                    "expressionSuccess": value_result.success,
                    "expressionError": value_result.error,
                    "conditionValue": cond_value,
                    "conditionMet": cond_met
                }));
                steps_taken = step;
                if cond_met {
                    condition_met = true;
                    stopped_reason = "condition_met".to_string();
                    break;
                }
                if changed {
                    expression_changed = true;
                    stopped_reason = "expression_changed".to_string();
                    break;
                }
            }
            json_text(json!({
                "success": condition_met || expression_changed,
                "expression": expression,
                "condition": condition,
                "stepMode": step_mode,
                "stepsTaken": steps_taken,
                "maxSteps": max_steps,
                "initialValue": initial_value,
                "conditionMet": condition_met,
                "expressionChanged": expression_changed,
                "stoppedReason": stopped_reason,
                "samples": samples,
                "gdbStatus": get_gdb_status_from_state(&state),
                "nextSuggestion": "Call debug_get_session_state to inspect current source location and timeline."
            }))
        }
        "debug_watch_expression_until_changed" => {
            if let Err(e) = require_confirm(args, "debug_watch_expression_until_changed") {
                return e;
            }
            let expression = match extract_string_arg(args, "expression") {
                Ok(v) => v.trim().to_string(),
                Err(e) => return e,
            };
            if expression.is_empty() {
                return ToolResult::error("expression is empty".to_string());
            }
            if let Err(e) = ensure_single_line(&expression, "expression") {
                return e;
            }
            let interval = extract_opt_u64(args, "intervalMs")
                .unwrap_or(100)
                .clamp(20, 5000);
            let timeout = extract_opt_u64(args, "timeoutMs")
                .unwrap_or(10000)
                .clamp(100, 120000);
            let halt_if_running = extract_opt_bool(args, "haltIfRunning").unwrap_or(false);
            let state = app.state::<GdbProcessState>();
            let _lock = match state.command_lock.lock() {
                Ok(g) => g,
                Err(e) => return ToolResult::error(e.to_string()),
            };
            let state_before = state
                .target_state
                .lock()
                .map(|g| g.clone())
                .unwrap_or_else(|_| "unknown".to_string());
            let mut halted_by_tool = false;
            if state_before == "running" {
                if halt_if_running {
                    match interrupt_target_inner(app, &state, false) {
                        Ok(()) => halted_by_tool = true,
                        Err(e) => {
                            return json_text(json!({
                                "success": false,
                                "changed": false,
                                "expression": expression,
                                "error": e,
                                "target_state_before": state_before,
                                "nextSuggestion": "Call gdb_health_check once, then use debug_recover_stack if the chain is unresponsive."
                            }));
                        }
                    }
                } else {
                    return json_text(json!({
                        "success": false,
                        "changed": false,
                        "expression": expression,
                        "target_state_before": state_before,
                        "message": "Target is running and haltIfRunning=false; refusing to poll GDB expressions that are likely to timeout.",
                        "nextSuggestion": "Set haltIfRunning:true, or use serial/stream telemetry for live-running watches."
                    }));
                }
            }
            let start = timestamp_ms();
            let deadline = SystemTime::now() + Duration::from_millis(timeout);
            let first = evaluate_expression_inner(&expression, 1000, &state, Some(app), false);
            let initial_value = first.value.clone();
            let mut samples = vec![json!({
                "elapsedMs": 0,
                "value": first.value,
                "success": first.success,
                "error": first.error
            })];
            let mut final_value = initial_value.clone();
            let mut changed = false;
            while SystemTime::now() < deadline {
                std::thread::sleep(Duration::from_millis(interval));
                let r = evaluate_expression_inner(&expression, 1000, &state, Some(app), false);
                let elapsed = timestamp_ms().saturating_sub(start);
                final_value = r.value.clone();
                if samples.len() < 128 {
                    samples.push(json!({
                        "elapsedMs": elapsed,
                        "value": r.value,
                        "success": r.success,
                        "error": r.error
                    }));
                }
                if final_value != initial_value {
                    changed = true;
                    break;
                }
            }
            json_text(json!({
                "success": changed,
                "changed": changed,
                "expression": expression,
                "initialValue": initial_value,
                "finalValue": final_value,
                "elapsedMs": timestamp_ms().saturating_sub(start),
                "intervalMs": interval,
                "timeoutMs": timeout,
                "haltedByTool": halted_by_tool,
                "target_state_before": state_before,
                "target_state_after": state.target_state.lock().map(|g| g.clone()).unwrap_or_else(|_| "unknown".to_string()),
                "samples": samples,
                "nextSuggestion": if changed { "Use debug_capture_fault_context or debug_get_session_state if you need more context." } else { "No change before timeout; consider a longer timeout or a breakpoint-based workflow." }
            }))
        }
        "debug_collect_variable_dataset" => {
            if let Err(e) = require_confirm(args, "debug_collect_variable_dataset") {
                return e;
            }
            let expressions_val = match args.get("expressions") {
                Some(v) => v,
                None => return ToolResult::error("Missing 'expressions'".to_string()),
            };
            let expressions_arr = match expressions_val.as_array() {
                Some(a) => a,
                None => return ToolResult::error("'expressions' must be an array".to_string()),
            };
            if expressions_arr.is_empty() {
                return ToolResult::error("'expressions' must contain at least 1 item".to_string());
            }
            if expressions_arr.len() > 32 {
                return ToolResult::error(format!(
                    "'expressions' must contain at most 32 items, got {}",
                    expressions_arr.len()
                ));
            }

            let mut expressions: Vec<String> = Vec::with_capacity(expressions_arr.len());
            for (i, v) in expressions_arr.iter().enumerate() {
                let Some(s) = v.as_str() else {
                    return ToolResult::error(format!("'expressions[{}]' must be a string", i));
                };
                let s = s.trim();
                if s.is_empty() {
                    return ToolResult::error(format!("'expressions[{}]' is empty", i));
                }
                if s.contains('\n') || s.contains('\r') {
                    return ToolResult::error(format!("'expressions[{}]' must be single-line", i));
                }
                expressions.push(s.to_string());
            }

            let interval = extract_opt_u64(args, "intervalMs")
                .unwrap_or(200)
                .clamp(50, 5000);
            let duration = extract_opt_u64(args, "durationMs")
                .unwrap_or(5000)
                .clamp(500, 30000);
            let per_eval_timeout = extract_opt_u64(args, "timeoutMs")
                .unwrap_or(1000)
                .clamp(200, 10000);
            let halt_if_running = extract_opt_bool(args, "haltIfRunning").unwrap_or(true);
            let resume_after = extract_opt_bool(args, "resumeAfter").unwrap_or(false);
            let state = app.state::<GdbProcessState>();
            let _lock = match state.command_lock.lock() {
                Ok(g) => g,
                Err(e) => return ToolResult::error(e.to_string()),
            };
            let state_before = state
                .target_state
                .lock()
                .map(|g| g.clone())
                .unwrap_or_else(|_| "unknown".to_string());
            let mut halted_by_tool = false;
            let mut resume_warning: Option<String> = None;
            if state_before == "running" {
                if halt_if_running {
                    match interrupt_target_inner(app, &state, false) {
                        Ok(()) => halted_by_tool = true,
                        Err(e) => {
                            return json_text(json!({
                                "success": false,
                                "expressions": expressions,
                                "sampleCount": 0,
                                "target_state_before": state_before,
                                "haltedByTool": false,
                                "error": e,
                                "nextSuggestion": "Call gdb_health_check. If unresponsive, request allow_reset and call debug_recover_stack once. Prefer telemetry_get_history for a running target."
                            }));
                        }
                    }
                } else {
                    return json_text(json!({
                        "success": false,
                        "expressions": expressions,
                        "sampleCount": 0,
                        "target_state_before": state_before,
                        "message": "Target is running and haltIfRunning=false; refusing to poll GDB expressions because this can block remote GDB.",
                        "nextSuggestion": "Use telemetry_get_history for stream/live data, or retry with haltIfRunning:true."
                    }));
                }
            }

            let started_at = timestamp_ms();
            let deadline = SystemTime::now() + Duration::from_millis(duration);
            let mut samples: Vec<Value> = Vec::new();
            let mut tick = 0usize;
            while SystemTime::now() <= deadline {
                let now = timestamp_ms();
                let elapsed_ms = now.saturating_sub(started_at);
                let values: Vec<Value> = expressions
                    .iter()
                    .map(|expr| {
                        let result =
                            evaluate_debug_expression(expr, per_eval_timeout, &state, Some(app));
                        json!({
                            "expression": expr,
                            "success": result.success,
                            "value": result.value,
                            "error": result.error
                        })
                    })
                    .collect();
                samples.push(json!({
                    "index": tick,
                    "timestampMs": now,
                    "elapsedMs": elapsed_ms,
                    "values": values
                }));
                tick += 1;

                if elapsed_ms >= duration as u128 {
                    break;
                }
                std::thread::sleep(Duration::from_millis(interval));
            }

            let mut resumed = false;
            if halted_by_tool && resume_after {
                match continue_target_inner(app, &state, false) {
                    Ok(()) => resumed = true,
                    Err(e) => resume_warning = Some(e),
                }
            }
            let state_after = state
                .target_state
                .lock()
                .map(|g| g.clone())
                .unwrap_or_else(|_| "unknown".to_string());
            json_text(json!({
                "success": true,
                "expressions": expressions,
                "intervalMs": interval,
                "durationMs": duration,
                "timeoutMs": per_eval_timeout,
                "sampleCount": samples.len(),
                "target_state_before": state_before,
                "target_state_after": state_after,
                "haltedByTool": halted_by_tool,
                "resumeAfter": resume_after,
                "resumed": resumed,
                "warning": resume_warning,
                "samples": samples,
                "nextSuggestion": "For live stream history without halting the MCU, use telemetry_get_history or telemetry_start_capture."
            }))
        }
        "get_serial_status" => {
            let state = app.state::<SerialPortState>();
            let status = make_serial_status(&state);
            match serde_json::to_string_pretty(&status) {
                Ok(json) => ToolResult::text(json),
                Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
            }
        }
        "list_serial_ports" => match list_serial_ports() {
            Ok(ports) => match serde_json::to_string_pretty(&ports) {
                Ok(json) => ToolResult::text(json),
                Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
            },
            Err(e) => ToolResult::error(e),
        },
        "get_offline_symbol_status" => {
            let state = app.state::<OfflineSymbolIndexerState>();
            let status = get_offline_symbol_status_inner(&state);
            match serde_json::to_string_pretty(&status) {
                Ok(json) => ToolResult::text(json),
                Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
            }
        }
        "get_debug_context" => {
            let backend = get_backend_status();
            let openocd_state = app.state::<OpenOcdProcessState>();
            let openocd = get_openocd_status_inner(&openocd_state);
            let gdb_state = app.state::<GdbProcessState>();
            let gdb = get_gdb_status_from_state(&gdb_state);
            let serial_state = app.state::<SerialPortState>();
            let serial = make_serial_status(&serial_state);
            let offline_state = app.state::<OfflineSymbolIndexerState>();
            let offline_symbols = get_offline_symbol_status_inner(&offline_state);
            let result = json!({
                "backend": backend,
                "openocd": openocd,
                "gdb": gdb,
                "serial": serial,
                "offlineSymbols": offline_symbols,
                "generatedAtMs": timestamp_ms(),
            });
            match serde_json::to_string_pretty(&result) {
                Ok(json) => ToolResult::text(json),
                Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
            }
        }

        // gdb_evaluate_expression
        "gdb_evaluate_expression" => {
            let expression = match extract_string_arg(args, "expression") {
                Ok(v) => v,
                Err(e) => return e,
            };
            if expression.trim().is_empty() {
                return ToolResult::error("Expression is empty".to_string());
            }
            let timeout = extract_opt_u64(args, "timeoutMs").unwrap_or(2000);
            let state = app.state::<GdbProcessState>();
            let _lock = match state.command_lock.lock() {
                Ok(g) => g,
                Err(e) => return ToolResult::error(e.to_string()),
            };
            let result: EvaluateExpressionResult =
                evaluate_expression_inner(&expression, timeout, &state, Some(app), false);
            match serde_json::to_string_pretty(&result) {
                Ok(json) => ToolResult::text(json),
                Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
            }
        }

        // gdb_evaluate_expressions (batch, auto-chunked)
        "gdb_evaluate_expressions" => {
            const MAX_EXPRS: usize = 256;
            const CHUNK_SIZE: usize = 32;
            let expressions_val = match args.get("expressions") {
                Some(v) => v,
                None => return ToolResult::error("Missing 'expressions'".to_string()),
            };
            let expressions_arr = match expressions_val.as_array() {
                Some(a) => a,
                None => return ToolResult::error("'expressions' must be an array".to_string()),
            };
            if expressions_arr.is_empty() {
                return ToolResult::error("'expressions' must contain at least 1 item".to_string());
            }
            if expressions_arr.len() > MAX_EXPRS {
                return ToolResult::error(format!(
                    "'expressions' must contain at most {} items, got {}",
                    MAX_EXPRS,
                    expressions_arr.len()
                ));
            }
            let mut expressions: Vec<String> = Vec::with_capacity(expressions_arr.len());
            for (i, v) in expressions_arr.iter().enumerate() {
                let s = match v.as_str() {
                    Some(s) => s,
                    None => {
                        return ToolResult::error(format!("'expressions[{}]' must be a string", i))
                    }
                };
                if s.is_empty() {
                    return ToolResult::error(format!("'expressions[{}]' is empty", i));
                }
                if s.contains('\n') || s.contains('\r') {
                    return ToolResult::error(format!("'expressions[{}]' must be single-line", i));
                }
                expressions.push(s.to_string());
            }
            let timeout = extract_opt_u64(args, "timeoutMs").unwrap_or(2000);
            let count = expressions.len();
            let chunk_count = count.div_ceil(CHUNK_SIZE);
            let state = app.state::<GdbProcessState>();
            let _lock = match state.command_lock.lock() {
                Ok(g) => g,
                Err(e) => return ToolResult::error(e.to_string()),
            };
            // Verify GDB is alive once
            {
                let mut guard = match state.child.lock() {
                    Ok(g) => g,
                    Err(e) => return ToolResult::error(e.to_string()),
                };
                if let Some(child) = guard.as_mut() {
                    if !check_child_alive(child) {
                        return ToolResult::error("GDB is not running".to_string());
                    }
                } else {
                    return ToolResult::error("GDB is not running".to_string());
                }
            }
            let mut results: Vec<Value> = Vec::with_capacity(count);
            let mut all_success = true;
            for chunk in expressions.chunks(CHUNK_SIZE) {
                for expr in chunk {
                    let r: EvaluateExpressionResult =
                        evaluate_expression_inner(expr, timeout, &state, Some(app), false);
                    if !r.success {
                        all_success = false;
                    }
                    results.push(json!({
                        "expression": r.expression,
                        "success": r.success,
                        "value": r.value,
                        "error": r.error,
                    }));
                }
            }
            let output = json!({
                "success": all_success,
                "count": count,
                "chunk_count": chunk_count,
                "results": results,
            });
            match serde_json::to_string_pretty(&output) {
                Ok(json) => ToolResult::text(json),
                Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
            }
        }

        // gdb_read_expressions_safe
        "gdb_read_expressions_safe" => {
            const MAX_EXPRS: usize = 256;
            const CHUNK_SIZE: usize = 32;
            let start_ts = timestamp_ms();
            let expressions_val = match args.get("expressions") {
                Some(v) => v,
                None => return ToolResult::error("Missing 'expressions'".to_string()),
            };
            let expressions_arr = match expressions_val.as_array() {
                Some(a) => a,
                None => return ToolResult::error("'expressions' must be an array".to_string()),
            };
            if expressions_arr.is_empty() {
                return ToolResult::error("'expressions' must contain at least 1 item".to_string());
            }
            if expressions_arr.len() > MAX_EXPRS {
                return ToolResult::error(format!(
                    "'expressions' must contain at most {} items, got {}",
                    MAX_EXPRS,
                    expressions_arr.len()
                ));
            }
            let mut expressions: Vec<String> = Vec::with_capacity(expressions_arr.len());
            for (i, v) in expressions_arr.iter().enumerate() {
                let s = match v.as_str() {
                    Some(s) => s,
                    None => {
                        return ToolResult::error(format!("'expressions[{}]' must be a string", i))
                    }
                };
                if s.is_empty() {
                    return ToolResult::error(format!("'expressions[{}]' is empty", i));
                }
                if s.contains('\n') || s.contains('\r') {
                    return ToolResult::error(format!("'expressions[{}]' must be single-line", i));
                }
                expressions.push(s.to_string());
            }
            let timeout = extract_opt_u64(args, "timeoutMs").unwrap_or(2000);
            let halt_if_running = args
                .get("haltIfRunning")
                .and_then(|v| v.as_bool())
                .unwrap_or(true);
            let resume_after_read = args
                .get("resumeAfterRead")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let allow_read_while_running = args
                .get("allowReadWhileRunning")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let count = expressions.len();
            let chunk_count = count.div_ceil(CHUNK_SIZE);
            let state = app.state::<GdbProcessState>();
            let _lock = match state.command_lock.lock() {
                Ok(g) => g,
                Err(e) => return ToolResult::error(e.to_string()),
            };
            // Verify GDB is alive
            {
                let mut guard = match state.child.lock() {
                    Ok(g) => g,
                    Err(e) => return ToolResult::error(e.to_string()),
                };
                if let Some(child) = guard.as_mut() {
                    if !check_child_alive(child) {
                        return ToolResult::error("GDB is not running".to_string());
                    }
                } else {
                    return ToolResult::error("GDB is not running".to_string());
                }
            }
            // Read target state before
            let target_state_before = match state.target_state.lock() {
                Ok(g) => g.clone(),
                Err(_) => "unknown".to_string(),
            };
            let stopped_confirmed =
                target_state_has_async_confirmation(&state, "stopped", "gdb_async_stopped");
            let mut warnings: Vec<String> = Vec::new();
            let mut halted_by_us = false;
            // A cached "stopped" string is insufficient: only a GDB async stop
            // receipt authorizes stopped-only reads.
            if !stopped_confirmed && halt_if_running {
                match interrupt_target_inner(app, &state, false) {
                    Ok(()) => {
                        halted_by_us = target_state_before == "running";
                    }
                    Err(e) => {
                        let halt_err = format!("Failed to halt running target: {}", e);
                        if !allow_read_while_running {
                            warnings.push(halt_err);
                            let target_state_after = match state.target_state.lock() {
                                Ok(g) => g.clone(),
                                Err(_) => "unknown".to_string(),
                            };
                            let next_args = json!({
                                "query": "yaw",
                                "source": "stream",
                                "timeWindowMs": 10000
                            });
                            warnings.push(
                                "Do not issue a stopped-only probe after halt failure. Use telemetry history, or ask for allow_reset before recovery/reset."
                                    .to_string(),
                            );
                            let result = GdbReadSafeResult {
                                target_state_before,
                                target_state_after,
                                halted: false,
                                resumed: false,
                                success: false,
                                read_attempted: false,
                                halt_succeeded: false,
                                count,
                                chunk_count,
                                results: Vec::new(),
                                warnings,
                                recommended_next_tool: Some("telemetry_find_series".to_string()),
                                recommended_next_args: Some(next_args.clone()),
                                next_tool: Some("telemetry_find_series".to_string()),
                                next_args: Some(next_args),
                                next_reason: Some("The target could not be halted cleanly; telemetry is safer than repeated interrupt/read attempts.".to_string()),
                                workflow_hint: Some("telemetry_first; if exact GDB reads are mandatory, ask for allow_reset before one debug_recover_stack call or reset.".to_string()),
                                elapsed_ms: timestamp_ms() - start_ts,
                            };
                            return match serde_json::to_string_pretty(&result) {
                                Ok(json) => ToolResult::text(json),
                                Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                            };
                        }
                        // allow_read_while_running == true: degrade gracefully
                        warnings.push(halt_err);
                        warnings.push(
                            "allowReadWhileRunning=true: attempting reads while target state is still running; per-expression timeouts are possible."
                                .to_string(),
                        );
                    }
                }
            } else if !stopped_confirmed && !allow_read_while_running {
                return json_text(json!({
                    "success": false,
                    "readAttempted": false,
                    "targetStateBefore": target_state_before,
                    "error": "Target is not confirmed stopped and haltIfRunning is false.",
                    "nextSuggestion": "Use telemetry, or retry with haltIfRunning:true under allow_halt authorization."
                }));
            }
            // Evaluate expressions in chunks
            let mut results: Vec<WatchExpressionResult> = Vec::with_capacity(count);
            let mut all_success = true;
            for chunk in expressions.chunks(CHUNK_SIZE) {
                for expr in chunk {
                    let r: EvaluateExpressionResult =
                        evaluate_expression_inner(expr, timeout, &state, Some(app), false);
                    if !r.success {
                        all_success = false;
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
            }
            // Resume if we halted and resumeAfterRead is true
            let mut resumed = false;
            if halted_by_us && resume_after_read {
                match continue_target_inner(app, &state, false) {
                    Ok(()) => {
                        resumed = true;
                    }
                    Err(e) => {
                        warnings.push(format!("Failed to resume target after read: {}", e));
                    }
                }
            }
            // Read target state after
            let target_state_after = match state.target_state.lock() {
                Ok(g) => g.clone(),
                Err(_) => "unknown".to_string(),
            };
            let halt_succeeded =
                target_state_has_async_confirmation(&state, "stopped", "gdb_async_stopped");
            let result = GdbReadSafeResult {
                target_state_before,
                target_state_after,
                halted: halted_by_us,
                resumed,
                success: all_success,
                read_attempted: true,
                halt_succeeded,
                count,
                chunk_count,
                results,
                warnings,
                recommended_next_tool: None,
                recommended_next_args: None,
                next_tool: None,
                next_args: None,
                next_reason: None,
                workflow_hint: None,
                elapsed_ms: timestamp_ms() - start_ts,
            };
            match serde_json::to_string_pretty(&result) {
                Ok(json) => ToolResult::text(json),
                Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
            }
        }

        // gdb_send_mi_command
        "gdb_send_mi_command" => {
            let command = match extract_string_arg(args, "command") {
                Ok(v) => v,
                Err(e) => return e,
            };
            if let Err(e) = is_mi_command_safe(&command) {
                return ToolResult::error(e);
            }
            let timeout = extract_opt_u64(args, "timeoutMs").unwrap_or(3000);
            let state = app.state::<GdbProcessState>();
            let _lock = match state.command_lock.lock() {
                Ok(g) => g,
                Err(e) => return ToolResult::error(e.to_string()),
            };
            // Verify GDB is alive
            {
                let mut guard = match state.child.lock() {
                    Ok(g) => g,
                    Err(e) => return ToolResult::error(e.to_string()),
                };
                if let Some(child) = guard.as_mut() {
                    if !check_child_alive(child) {
                        return ToolResult::error("GDB is not running".to_string());
                    }
                } else {
                    return ToolResult::error("GDB is not running".to_string());
                }
            }
            match send_gdb_mi_command_wait(&command, timeout, &state, Some(app), false) {
                Ok((_token, raw)) => {
                    let result = json!({
                        "command": command,
                        "success": true,
                        "rawResponse": raw
                    });
                    match serde_json::to_string_pretty(&result) {
                        Ok(json) => ToolResult::text(json),
                        Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                    }
                }
                Err(e) => ToolResult::error(format!("GDB/MI command failed: {}", e)),
            }
        }

        // read_memory_u32
        "read_memory_u32" => {
            let address = match extract_string_arg(args, "address") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let state = app.state::<GdbProcessState>();
            let _lock = match state.command_lock.lock() {
                Ok(g) => g,
                Err(e) => return ToolResult::error(e.to_string()),
            };
            let valid_addr = match validate_address(&address) {
                Ok(v) => v,
                Err(e) => return ToolResult::error(e),
            };
            let expr = format!("*((unsigned int*){})", valid_addr);
            let result: EvaluateExpressionResult =
                evaluate_expression_inner(&expr, 3000, &state, Some(app), false);
            match serde_json::to_string_pretty(&result) {
                Ok(json) => ToolResult::text(json),
                Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
            }
        }

        // read_memory_bytes
        "read_memory_bytes" => {
            let address = match extract_string_arg(args, "address") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let length = match extract_opt_u32(args, "length") {
                Some(l) => l,
                None => return ToolResult::error("Missing or invalid 'length'".to_string()),
            };
            if length == 0 || length > 1024 {
                return ToolResult::error("length must be 1..1024".to_string());
            }
            let state = app.state::<GdbProcessState>();
            let _lock = match state.command_lock.lock() {
                Ok(g) => g,
                Err(e) => return ToolResult::error(e.to_string()),
            };
            let valid_addr = match validate_address(&address) {
                Ok(v) => v,
                Err(e) => return ToolResult::error(e),
            };
            let command_body = format!("-data-read-memory-bytes {} {}", valid_addr, length);
            let result = send_gdb_mi_command_wait(&command_body, 5000, &state, Some(app), false);
            let mem_result: ReadMemoryBytesResult = match result {
                Ok((_token, raw)) => {
                    if raw.contains("^done") {
                        let contents = extract_mi_string_field(&raw, "contents");
                        let bytes = contents.as_deref().map(hex_to_bytes);
                        let u32_le = bytes.as_ref().and_then(|b| {
                            if b.len() >= 4 {
                                Some(
                                    b[0] as u32
                                        | ((b[1] as u32) << 8)
                                        | ((b[2] as u32) << 16)
                                        | ((b[3] as u32) << 24),
                                )
                            } else {
                                None
                            }
                        });
                        ReadMemoryBytesResult {
                            address: valid_addr,
                            length,
                            success: true,
                            raw_response: raw,
                            contents_hex: contents,
                            bytes,
                            u32_le,
                            error: None,
                        }
                    } else if raw.contains("^error") {
                        let msg = extract_mi_string_field(&raw, "msg")
                            .unwrap_or_else(|| "Unknown error".to_string());
                        ReadMemoryBytesResult {
                            address: valid_addr,
                            length,
                            success: false,
                            raw_response: raw,
                            contents_hex: None,
                            bytes: None,
                            u32_le: None,
                            error: Some(msg),
                        }
                    } else {
                        ReadMemoryBytesResult {
                            address: valid_addr,
                            length,
                            success: false,
                            raw_response: raw,
                            contents_hex: None,
                            bytes: None,
                            u32_le: None,
                            error: Some("Unexpected response format".to_string()),
                        }
                    }
                }
                Err(e) => ReadMemoryBytesResult {
                    address: valid_addr,
                    length,
                    success: false,
                    raw_response: String::new(),
                    contents_hex: None,
                    bytes: None,
                    u32_le: None,
                    error: Some(e),
                },
            };
            match serde_json::to_string_pretty(&mem_result) {
                Ok(json) => ToolResult::text(json),
                Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
            }
        }

        // target_continue
        "target_continue" => {
            if let Err(e) = require_confirm(args, "target_continue") {
                return e;
            }
            let state = app.state::<GdbProcessState>();
            let _lock = match state.command_lock.lock() {
                Ok(g) => g,
                Err(e) => return ToolResult::error(e.to_string()),
            };
            match continue_target_inner(app, &state, false) {
                Ok(()) => {
                    let result = GdbCommandResult {
                        sent: true,
                        command: "-exec-continue".to_string(),
                        message: "Target continued and running".to_string(),
                    };
                    match serde_json::to_string_pretty(&result) {
                        Ok(json) => ToolResult::text(json),
                        Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                    }
                }
                Err(e) => ToolResult::error(e),
            }
        }

        // target_interrupt
        "target_interrupt" => {
            let state = app.state::<GdbProcessState>();
            let _lock = match state.command_lock.lock() {
                Ok(g) => g,
                Err(e) => return ToolResult::error(e.to_string()),
            };
            let state_before = state
                .target_state
                .lock()
                .map(|g| g.clone())
                .unwrap_or_else(|_| "unknown".to_string());
            match interrupt_target_inner(app, &state, false) {
                Ok(()) => json_text(json!({
                    "sent": true,
                    "command": "-exec-interrupt --all",
                    "success": true,
                    "asyncStopObserved": true,
                    "target_state_before": state_before,
                    "target_state_after": "stopped",
                    "message": "Target halt confirmed by a GDB *stopped event."
                })),
                Err(e) => json_text(json!({
                    "sent": false,
                    "command": "-exec-interrupt --all",
                    "success": false,
                    "target_state_before": state_before,
                    "error": e,
                    "next_suggestion": "No fresh *stopped event confirmed the halt. Call gdb_health_check; do not perform stopped-only reads."
                })),
            }
        }

        // target_reset_halt
        "target_reset_halt" => {
            if let Err(e) = require_confirm(args, "target_reset_halt") {
                return e;
            }
            let state = app.state::<GdbProcessState>();
            let _lock = match state.command_lock.lock() {
                Ok(g) => g,
                Err(e) => return ToolResult::error(e.to_string()),
            };
            let state_before = state
                .target_state
                .lock()
                .map(|g| g.clone())
                .unwrap_or_else(|_| "unknown".to_string());
            match reset_halt_target_inner(app, &state, false) {
                Ok(seq) => json_text(json!({
                    "sent": true,
                    "command": "monitor reset halt",
                    "success": true,
                    "asyncStopObserved": true,
                    "stoppedSeq": seq,
                    "target_state_before": state_before,
                    "target_state_after": "stopped",
                    "message": "Reset halt confirmed by a fresh GDB *stopped event."
                })),
                Err(e) => json_text(json!({
                    "sent": true,
                    "command": "monitor reset halt",
                    "success": false,
                    "asyncStopObserved": false,
                    "target_state_before": state_before,
                    "target_state_after": state.target_state.lock().map(|g| g.clone()).unwrap_or_else(|_| "unknown".to_string()),
                    "error": e,
                    "next_suggestion": "The reset-halt was not confirmed. Call gdb_health_check; do not perform stopped-only reads."
                })),
            }
        }

        // target_reset_run
        "target_reset_run" => {
            if let Err(e) = require_confirm(args, "target_reset_run") {
                return e;
            }
            let state = app.state::<GdbProcessState>();
            let _lock = match state.command_lock.lock() {
                Ok(g) => g,
                Err(e) => return ToolResult::error(e.to_string()),
            };
            match reset_run_target_inner(app, &state, false) {
                Ok(seq) => json_text(json!({
                    "sent": true,
                    "command": "monitor reset run",
                    "success": true,
                    "asyncRunningObserved": true,
                    "runningSeq": seq,
                    "message": "Reset run confirmed by a fresh GDB *running event."
                })),
                Err(e) => json_text(json!({
                    "sent": true,
                    "command": "monitor reset run",
                    "success": false,
                    "asyncRunningObserved": false,
                    "error": e,
                    "next_suggestion": "Reset-run was not confirmed; inspect cached session state and OpenOCD health."
                })),
            }
        }

        // write_gdb_variable
        "write_gdb_variable" => {
            if let Err(e) = require_confirm(args, "write_gdb_variable") {
                return e;
            }
            let expression = match extract_string_arg(args, "expression") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let value = match extract_string_arg(args, "value") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let expr = expression.trim().to_string();
            let val = value.trim().to_string();
            if expr.is_empty() {
                return ToolResult::error("Expression is empty".to_string());
            }
            if val.is_empty() {
                return ToolResult::error("Value is empty".to_string());
            }
            if expr.contains('\n')
                || expr.contains('\r')
                || val.contains('\n')
                || val.contains('\r')
            {
                return ToolResult::error("Expression and value must be single-line".to_string());
            }
            let timeout = extract_opt_u64(args, "timeoutMs").unwrap_or(2500);
            let state = app.state::<GdbProcessState>();
            let _lock = match state.command_lock.lock() {
                Ok(g) => g,
                Err(e) => return ToolResult::error(e.to_string()),
            };
            // Verify GDB is alive
            {
                let mut guard = match state.child.lock() {
                    Ok(g) => g,
                    Err(e) => return ToolResult::error(e.to_string()),
                };
                if let Some(child) = guard.as_mut() {
                    if !check_child_alive(child) {
                        return ToolResult::error("GDB is not running".to_string());
                    }
                } else {
                    return ToolResult::error("GDB is not running".to_string());
                }
            }
            let target_state = state
                .target_state
                .lock()
                .map(|g| g.clone())
                .unwrap_or_else(|_| "unknown".to_string());
            if !target_state_has_async_confirmation(&state, "stopped", "gdb_async_stopped") {
                return json_text(json!({
                    "expression": expr,
                    "requested_value": val,
                    "success": false,
                    "verified": false,
                    "target_state": target_state,
                    "error": "Target is not confirmed stopped; refusing an unverified asynchronous variable write.",
                    "next_suggestion": "Halt the target first and wait for a fresh *stopped event, then retry."
                }));
            }
            let console_cmd = format!("set var {} = {}", expr, val);
            let escaped = escape_mi_string(&console_cmd);
            let command_body = format!("-interpreter-exec console \"{}\"", escaped);
            let write_result =
                send_gdb_mi_command_wait(&command_body, timeout, &state, Some(app), false);
            let write_result_obj: WriteGdbVariableResult = match write_result {
                Ok((_token, write_raw)) => {
                    if write_raw.contains("^error") {
                        let msg = extract_mi_string_field(&write_raw, "msg")
                            .unwrap_or_else(|| "GDB rejected variable write".to_string());
                        WriteGdbVariableResult {
                            expression: expr.clone(),
                            requested_value: val.clone(),
                            success: false,
                            verified: false,
                            read_back_value: None,
                            write_raw_response: write_raw,
                            read_raw_response: String::new(),
                            error: Some(msg),
                        }
                    } else {
                        let mut read_back =
                            evaluate_expression_inner(&expr, timeout, &state, Some(app), false);
                        let verified = read_back.success && read_back.value.is_some();
                        let mut error = read_back.error;
                        if let Err(e) = continue_target_inner(app, &state, false) {
                            let resume_note =
                                format!("\n[octolink] resume after write failed: {}", e);
                            read_back.raw_response.push_str(&resume_note);
                            error = match error {
                                Some(existing) => {
                                    Some(format!("{}; resume after write failed: {}", existing, e))
                                }
                                None => Some(format!("resume after write failed: {}", e)),
                            };
                        }
                        WriteGdbVariableResult {
                            expression: expr,
                            requested_value: val,
                            success: verified,
                            verified,
                            read_back_value: read_back.value,
                            write_raw_response: write_raw,
                            read_raw_response: read_back.raw_response,
                            error,
                        }
                    }
                }
                Err(e) => WriteGdbVariableResult {
                    expression: expr,
                    requested_value: val,
                    success: false,
                    verified: false,
                    read_back_value: None,
                    write_raw_response: String::new(),
                    read_raw_response: String::new(),
                    error: Some(e),
                },
            };
            match serde_json::to_string_pretty(&write_result_obj) {
                Ok(json) => ToolResult::text(json),
                Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
            }
        }

        // gdb_list_breakpoints
        "gdb_list_breakpoints" => {
            let state = app.state::<GdbProcessState>();
            let _lock = match state.command_lock.lock() {
                Ok(g) => g,
                Err(e) => return ToolResult::error(e.to_string()),
            };
            {
                let mut guard = match state.child.lock() {
                    Ok(g) => g,
                    Err(e) => return ToolResult::error(e.to_string()),
                };
                if let Some(child) = guard.as_mut() {
                    if !check_child_alive(child) {
                        return ToolResult::error("GDB is not running".to_string());
                    }
                } else {
                    return ToolResult::error("GDB is not running".to_string());
                }
            }
            match send_gdb_mi_command_wait("-break-list", 3000, &state, Some(app), false) {
                Ok((_token, raw)) => {
                    let success = raw.contains("^done");
                    let result = json!({
                        "command": "-break-list",
                        "success": success,
                        "rawResponse": raw,
                        "message": if success { "Breakpoint list retrieved" } else { "Failed to list breakpoints" }
                    });
                    match serde_json::to_string_pretty(&result) {
                        Ok(json) if success => ToolResult::text(json),
                        Ok(json) => ToolResult::error(json),
                        Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                    }
                }
                Err(e) => ToolResult::error(format!("GDB/MI command failed: {}", e)),
            }
        }

        // gdb_set_breakpoint
        "gdb_set_breakpoint" => {
            if let Err(e) = require_confirm(args, "gdb_set_breakpoint") {
                return e;
            }
            let location = match extract_string_arg(args, "location") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let location = location.trim();
            if location.is_empty() {
                return ToolResult::error("Location is empty".to_string());
            }
            if location.contains('\n') || location.contains('\r') {
                return ToolResult::error(
                    "Location must not contain newline characters".to_string(),
                );
            }
            let temporary = args
                .get("temporary")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let hardware = args
                .get("hardware")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let mut flags = String::new();
            if temporary {
                flags.push_str(" -t");
            }
            if hardware {
                flags.push_str(" -h");
            }
            let escaped_location = escape_mi_string(location);
            let command_body = format!("-break-insert{} \"{}\"", flags, escaped_location);
            let state = app.state::<GdbProcessState>();
            let _lock = match state.command_lock.lock() {
                Ok(g) => g,
                Err(e) => return ToolResult::error(e.to_string()),
            };
            {
                let mut guard = match state.child.lock() {
                    Ok(g) => g,
                    Err(e) => return ToolResult::error(e.to_string()),
                };
                if let Some(child) = guard.as_mut() {
                    if !check_child_alive(child) {
                        return ToolResult::error("GDB is not running".to_string());
                    }
                } else {
                    return ToolResult::error("GDB is not running".to_string());
                }
            }
            let state_before = state
                .target_state
                .lock()
                .map(|g| g.clone())
                .unwrap_or_else(|_| "unknown".to_string());
            let halt_if_running = extract_opt_bool(args, "haltIfRunning").unwrap_or(false);
            let resume_after = extract_opt_bool(args, "resumeAfter").unwrap_or(true);
            let mut halted_by_tool = false;
            let mut halt_warning: Option<String> = None;
            if state_before == "running" {
                if halt_if_running {
                    match interrupt_target_inner(app, &state, false) {
                        Ok(()) => halted_by_tool = true,
                        Err(e) => {
                            return json_text(json!({
                                "command": command_body,
                                "success": false,
                                "location": location,
                                "target_state_before": state_before,
                                "haltedByTool": false,
                                "error": e,
                                "nextSuggestion": "Call gdb_health_check. If unresponsive, request allow_reset and call debug_recover_stack once, then set the breakpoint again."
                            }));
                        }
                    }
                } else {
                    return match send_gdb_mi_command_no_wait(
                        &command_body,
                        &state,
                        Some(app),
                        false,
                    ) {
                        Ok(()) => json_text(json!({
                            "command": command_body,
                            "success": true,
                            "async": true,
                            "location": location,
                            "target_state_before": state_before,
                            "message": "Breakpoint insert request sent asynchronously while target is running.",
                            "nextSuggestion": "Call gdb_list_breakpoints or debug_get_session_state shortly to confirm the breakpoint number."
                        })),
                        Err(e) => json_text(json!({
                            "command": command_body,
                            "success": false,
                            "location": location,
                            "target_state_before": state_before,
                            "error": e,
                            "nextSuggestion": "Call gdb_health_check. If responsive=false, request allow_reset and call debug_recover_stack once."
                        })),
                    };
                }
            }
            match send_gdb_mi_command_wait(&command_body, 3000, &state, Some(app), false) {
                Ok((_token, raw)) => {
                    let success = raw.contains("^done");
                    let mut resumed = false;
                    if success && halted_by_tool && resume_after {
                        match continue_target_inner(app, &state, false) {
                            Ok(()) => resumed = true,
                            Err(e) => {
                                halt_warning =
                                    Some(format!("Breakpoint set but resume failed: {}", e))
                            }
                        }
                    }
                    let message = if success {
                        format!("Breakpoint set at '{}'", location)
                    } else {
                        format!("Failed to set breakpoint at '{}'", location)
                    };
                    let state_after = state
                        .target_state
                        .lock()
                        .map(|g| g.clone())
                        .unwrap_or_else(|_| "unknown".to_string());
                    let result = json!({
                        "command": command_body,
                        "success": success,
                        "location": location,
                        "target_state_before": state_before,
                        "target_state_after": state_after,
                        "haltedByTool": halted_by_tool,
                        "resumeAfter": resume_after,
                        "resumed": resumed,
                        "warning": halt_warning,
                        "rawResponse": raw,
                        "message": message
                    });
                    match serde_json::to_string_pretty(&result) {
                        Ok(json) if success => ToolResult::text(json),
                        Ok(json) => ToolResult::error(json),
                        Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                    }
                }
                Err(e) => {
                    let state_after = state
                        .target_state
                        .lock()
                        .map(|g| g.clone())
                        .unwrap_or_else(|_| "unknown".to_string());
                    ToolResult::error(json!({
                        "command": command_body,
                        "success": false,
                        "location": location,
                        "target_state_before": state_before,
                        "target_state_after": state_after,
                        "haltedByTool": halted_by_tool,
                        "error": e,
                        "nextSuggestion": "Call gdb_health_check. If responsive=false, request allow_reset and call debug_recover_stack once."
                    }).to_string())
                }
            }
        }

        // gdb_delete_breakpoint
        "gdb_delete_breakpoint" => {
            if let Err(e) = require_confirm(args, "gdb_delete_breakpoint") {
                return e;
            }
            let bp_id = match extract_string_arg(args, "breakpointId") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let bp_id = bp_id.trim();
            if bp_id.is_empty() {
                return ToolResult::error("breakpointId is empty".to_string());
            }
            if !is_valid_breakpoint_id(bp_id) {
                return ToolResult::error(format!(
                    "Invalid breakpointId '{}'. Must be digits or dotted digits (e.g. '1' or '1.2').",
                    bp_id
                ));
            }
            let command_body = format!("-break-delete {}", bp_id);
            let state = app.state::<GdbProcessState>();
            let _lock = match state.command_lock.lock() {
                Ok(g) => g,
                Err(e) => return ToolResult::error(e.to_string()),
            };
            {
                let mut guard = match state.child.lock() {
                    Ok(g) => g,
                    Err(e) => return ToolResult::error(e.to_string()),
                };
                if let Some(child) = guard.as_mut() {
                    if !check_child_alive(child) {
                        return ToolResult::error("GDB is not running".to_string());
                    }
                } else {
                    return ToolResult::error("GDB is not running".to_string());
                }
            }
            let state_before = state
                .target_state
                .lock()
                .map(|g| g.clone())
                .unwrap_or_else(|_| "unknown".to_string());
            if state_before == "running" {
                return match send_gdb_mi_command_no_wait(&command_body, &state, Some(app), false) {
                    Ok(()) => json_text(json!({
                        "command": command_body,
                        "success": true,
                        "async": true,
                        "breakpointId": bp_id,
                        "target_state_before": state_before,
                        "message": format!("Breakpoint {} delete request sent asynchronously", bp_id)
                    })),
                    Err(e) => json_text(json!({
                        "command": command_body,
                        "success": false,
                        "breakpointId": bp_id,
                        "target_state_before": state_before,
                        "error": e,
                        "nextSuggestion": "Call gdb_health_check. If responsive=false, request allow_reset and call debug_recover_stack once."
                    })),
                };
            }
            match send_gdb_mi_command_wait(&command_body, 3000, &state, Some(app), false) {
                Ok((_token, raw)) => {
                    let success = raw.contains("^done");
                    let message = if success {
                        format!("Breakpoint {} deleted", bp_id)
                    } else {
                        format!("Failed to delete breakpoint {}", bp_id)
                    };
                    let result = json!({
                        "command": command_body,
                        "success": success,
                        "rawResponse": raw,
                        "message": message
                    });
                    match serde_json::to_string_pretty(&result) {
                        Ok(json) => ToolResult::text(json),
                        Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                    }
                }
                Err(e) => ToolResult::error(format!("GDB/MI command failed: {}", e)),
            }
        }

        // target_step
        "target_step" => {
            if let Err(e) = require_confirm(args, "target_step") {
                return e;
            }
            let state = app.state::<GdbProcessState>();
            let _lock = match state.command_lock.lock() {
                Ok(g) => g,
                Err(e) => return ToolResult::error(e.to_string()),
            };
            match start_target_motion(app, &state, "-exec-step", "Step Into") {
                Ok(result) => match serde_json::to_string_pretty(&result) {
                    Ok(json) => ToolResult::text(json),
                    Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                },
                Err(e) => ToolResult::error(e),
            }
        }

        "target_next" => {
            if let Err(e) = require_confirm(args, "target_next") {
                return e;
            }
            let state = app.state::<GdbProcessState>();
            let _lock = match state.command_lock.lock() {
                Ok(g) => g,
                Err(e) => return ToolResult::error(e.to_string()),
            };
            match start_target_motion(app, &state, "-exec-next", "Step Over") {
                Ok(result) => match serde_json::to_string_pretty(&result) {
                    Ok(json) => ToolResult::text(json),
                    Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                },
                Err(e) => ToolResult::error(e),
            }
        }

        "target_finish" => {
            if let Err(e) = require_confirm(args, "target_finish") {
                return e;
            }
            let state = app.state::<GdbProcessState>();
            let _lock = match state.command_lock.lock() {
                Ok(g) => g,
                Err(e) => return ToolResult::error(e.to_string()),
            };
            match start_target_motion(app, &state, "-exec-finish", "Step Out") {
                Ok(result) => match serde_json::to_string_pretty(&result) {
                    Ok(json) => ToolResult::text(json),
                    Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                },
                Err(e) => ToolResult::error(e),
            }
        }

        "__legacy_target_step" => {
            if let Err(e) = require_confirm(args, "target_step") {
                return e;
            }
            let state = app.state::<GdbProcessState>();
            let _lock = match state.command_lock.lock() {
                Ok(g) => g,
                Err(e) => return ToolResult::error(e.to_string()),
            };
            {
                let mut guard = match state.child.lock() {
                    Ok(g) => g,
                    Err(e) => return ToolResult::error(e.to_string()),
                };
                if let Some(child) = guard.as_mut() {
                    if !check_child_alive(child) {
                        return ToolResult::error("GDB is not running".to_string());
                    }
                } else {
                    return ToolResult::error("GDB is not running".to_string());
                }
            }
            let state_before = state
                .target_state
                .lock()
                .map(|g| g.clone())
                .unwrap_or_else(|_| "unknown".to_string());
            let seq_before = *state
                .target_stopped_seq
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            match send_gdb_mi_command_wait("-exec-step", 3000, &state, Some(app), false) {
                Ok((_token, raw)) => {
                    let success = raw.contains("^done") || raw.contains("*running");
                    let state_after = state
                        .target_state
                        .lock()
                        .map(|g| g.clone())
                        .unwrap_or_else(|_| "unknown".to_string());
                    let seq_after = *state
                        .target_stopped_seq
                        .lock()
                        .unwrap_or_else(|e| e.into_inner());
                    let result = json!({
                        "command": "-exec-step",
                        "success": success,
                        "target_state_before": state_before,
                        "target_state_after": state_after,
                        "seq_before": seq_before,
                        "seq_after": seq_after,
                        "rawResponse": raw,
                        "message": "Step into executed"
                    });
                    match serde_json::to_string_pretty(&result) {
                        Ok(json) => ToolResult::text(json),
                        Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                    }
                }
                Err(e) => {
                    let state_after = state
                        .target_state
                        .lock()
                        .map(|g| g.clone())
                        .unwrap_or_else(|_| "unknown".to_string());
                    let seq_after = *state
                        .target_stopped_seq
                        .lock()
                        .unwrap_or_else(|e| e.into_inner());
                    // If target is actually stopped, treat as success with warning
                    if state_after == "stopped" {
                        let result = json!({
                            "command": "-exec-step",
                            "sent": true,
                            "success": true,
                            "warning": format!("Command timed out but target state is stopped: {}", e),
                            "target_state_before": state_before,
                            "target_state_after": state_after,
                            "seq_before": seq_before,
                            "seq_after": seq_after,
                            "message": "Step may have completed; target is stopped"
                        });
                        match serde_json::to_string_pretty(&result) {
                            Ok(json) => ToolResult::text(json),
                            Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                        }
                    } else {
                        let result = json!({
                            "command": "-exec-step",
                            "sent": true,
                            "success": false,
                            "target_state_before": state_before,
                            "target_state_after": state_after,
                            "seq_before": seq_before,
                            "seq_after": seq_after,
                            "error": e,
                            "next_suggestion": "Check if GDB is responsive. Try gdb_read_expressions_safe or target_reset_halt if needed."
                        });
                        match serde_json::to_string_pretty(&result) {
                            Ok(json) => ToolResult::text(json),
                            Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                        }
                    }
                }
            }
        }

        // target_next
        "__legacy_target_next" => {
            if let Err(e) = require_confirm(args, "target_next") {
                return e;
            }
            let state = app.state::<GdbProcessState>();
            let _lock = match state.command_lock.lock() {
                Ok(g) => g,
                Err(e) => return ToolResult::error(e.to_string()),
            };
            {
                let mut guard = match state.child.lock() {
                    Ok(g) => g,
                    Err(e) => return ToolResult::error(e.to_string()),
                };
                if let Some(child) = guard.as_mut() {
                    if !check_child_alive(child) {
                        return ToolResult::error("GDB is not running".to_string());
                    }
                } else {
                    return ToolResult::error("GDB is not running".to_string());
                }
            }
            let state_before = state
                .target_state
                .lock()
                .map(|g| g.clone())
                .unwrap_or_else(|_| "unknown".to_string());
            let seq_before = *state
                .target_stopped_seq
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            match send_gdb_mi_command_wait("-exec-next", 3000, &state, Some(app), false) {
                Ok((_token, raw)) => {
                    let success = raw.contains("^done") || raw.contains("*running");
                    let state_after = state
                        .target_state
                        .lock()
                        .map(|g| g.clone())
                        .unwrap_or_else(|_| "unknown".to_string());
                    let seq_after = *state
                        .target_stopped_seq
                        .lock()
                        .unwrap_or_else(|e| e.into_inner());
                    let result = json!({
                        "command": "-exec-next",
                        "success": success,
                        "target_state_before": state_before,
                        "target_state_after": state_after,
                        "seq_before": seq_before,
                        "seq_after": seq_after,
                        "rawResponse": raw,
                        "message": "Step over executed"
                    });
                    match serde_json::to_string_pretty(&result) {
                        Ok(json) => ToolResult::text(json),
                        Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                    }
                }
                Err(e) => {
                    let state_after = state
                        .target_state
                        .lock()
                        .map(|g| g.clone())
                        .unwrap_or_else(|_| "unknown".to_string());
                    let seq_after = *state
                        .target_stopped_seq
                        .lock()
                        .unwrap_or_else(|e| e.into_inner());
                    // If target is actually stopped, treat as success with warning
                    if state_after == "stopped" {
                        let result = json!({
                            "command": "-exec-next",
                            "sent": true,
                            "success": true,
                            "warning": format!("Command timed out but target state is stopped: {}", e),
                            "target_state_before": state_before,
                            "target_state_after": state_after,
                            "seq_before": seq_before,
                            "seq_after": seq_after,
                            "message": "Step may have completed; target is stopped"
                        });
                        match serde_json::to_string_pretty(&result) {
                            Ok(json) => ToolResult::text(json),
                            Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                        }
                    } else {
                        let result = json!({
                            "command": "-exec-next",
                            "sent": true,
                            "success": false,
                            "target_state_before": state_before,
                            "target_state_after": state_after,
                            "seq_before": seq_before,
                            "seq_after": seq_after,
                            "error": e,
                            "next_suggestion": "Check if GDB is responsive. Try gdb_read_expressions_safe or target_reset_halt if needed."
                        });
                        match serde_json::to_string_pretty(&result) {
                            Ok(json) => ToolResult::text(json),
                            Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                        }
                    }
                }
            }
        }

        // serial_write
        "serial_write" => {
            if let Err(e) = require_confirm(args, "serial_write") {
                return e;
            }
            let data = match extract_string_arg(args, "data") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let encoding = args
                .get("encoding")
                .and_then(|v| v.as_str())
                .unwrap_or("text");
            let append_newline = args
                .get("appendNewline")
                .and_then(|v| v.as_str())
                .unwrap_or("none");
            let state = app.state::<SerialPortState>();
            // Check port is open
            if !state.running.load(std::sync::atomic::Ordering::SeqCst) {
                return ToolResult::error(
                    "Serial port is not open. Open a port before writing.".to_string(),
                );
            }
            // Encode payload
            let mut payload: Vec<u8> = match encoding {
                "hex" => match parse_hex_data(&data) {
                    Ok(bytes) => bytes,
                    Err(e) => return ToolResult::error(e),
                },
                "text" => data.as_bytes().to_vec(),
                _ => {
                    return ToolResult::error(format!(
                        "Invalid encoding '{}'. Use 'text' or 'hex'.",
                        encoding
                    ))
                }
            };
            // Append line ending
            match append_newline {
                "lf" => payload.push(0x0A),
                "crlf" => {
                    payload.push(0x0D);
                    payload.push(0x0A);
                }
                "none" => {}
                _ => {
                    return ToolResult::error(format!(
                        "Invalid appendNewline '{}'. Use 'none', 'lf', or 'crlf'.",
                        append_newline
                    ))
                }
            }
            // Write to serial port
            let write_result = {
                let mut guard = match state.writer.lock() {
                    Ok(g) => g,
                    Err(e) => return ToolResult::error(e.to_string()),
                };
                if let Some(port) = guard.as_mut() {
                    match port.write_all(&payload) {
                        Ok(()) => port.flush(),
                        Err(e) => Err(e),
                    }
                } else {
                    return ToolResult::error("Serial port writer is not available.".to_string());
                }
            };
            if let Err(e) = write_result {
                return ToolResult::error(format!("Serial write failed: {}", e));
            }
            // Update tx counter
            {
                let mut tx = match state.tx_bytes.lock() {
                    Ok(g) => g,
                    Err(e) => return ToolResult::error(e.to_string()),
                };
                *tx += payload.len() as u64;
            }
            // Return current serial status
            let status = make_serial_status(&state);
            match serde_json::to_string_pretty(&status) {
                Ok(json) => ToolResult::text(json),
                Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
            }
        }

        // serial_open
        "serial_open" => {
            if let Err(e) = require_confirm(args, "serial_open") {
                return e;
            }
            let port_name = match extract_string_arg(args, "portName") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let port_name = port_name.trim().to_string();
            if port_name.is_empty() {
                return ToolResult::error("portName is empty".to_string());
            }
            if port_name.contains('\n') || port_name.contains('\r') {
                return ToolResult::error("portName must be single-line".to_string());
            }
            let baud_rate = match args.get("baudRate").and_then(|v| v.as_u64()) {
                Some(b) if b > 0 && b <= u32::MAX as u64 => b as u32,
                Some(_) => return ToolResult::error("baudRate must be 1..4294967295".to_string()),
                None => return ToolResult::error("Missing or invalid 'baudRate'".to_string()),
            };
            let data_bits = match args.get("dataBits").and_then(|v| v.as_u64()) {
                Some(n @ 5..=8) => Some(n as u8),
                Some(_) => return ToolResult::error("dataBits must be 5, 6, 7, or 8".to_string()),
                None => None,
            };
            let stop_bits = match args.get("stopBits").and_then(|v| v.as_u64()) {
                Some(n @ 1..=2) => Some(n as u8),
                Some(_) => return ToolResult::error("stopBits must be 1 or 2".to_string()),
                None => None,
            };
            let request = SerialOpenRequest {
                port_name,
                baud_rate,
                data_bits,
                stop_bits,
                parity: args
                    .get("parity")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string()),
                flow_control: args
                    .get("flowControl")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string()),
                timeout_ms: extract_opt_u64(args, "timeoutMs"),
            };
            let state = app.state::<SerialPortState>();
            match open_serial_inner(request, app, &state) {
                Ok(status) => match serde_json::to_string_pretty(&status) {
                    Ok(json) => ToolResult::text(json),
                    Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                },
                Err(e) => ToolResult::error(e),
            }
        }

        // serial_close
        "serial_close" => {
            if let Err(e) = require_confirm(args, "serial_close") {
                return e;
            }
            let state = app.state::<SerialPortState>();
            match close_serial_inner(&state) {
                Ok(status) => match serde_json::to_string_pretty(&status) {
                    Ok(json) => ToolResult::text(json),
                    Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                },
                Err(e) => ToolResult::error(e),
            }
        }

        // serial_clear_counters
        "serial_clear_counters" => {
            if let Err(e) = require_confirm(args, "serial_clear_counters") {
                return e;
            }
            let state = app.state::<SerialPortState>();
            match clear_serial_counters_inner(&state) {
                Ok(status) => match serde_json::to_string_pretty(&status) {
                    Ok(json) => ToolResult::text(json),
                    Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                },
                Err(e) => ToolResult::error(e),
            }
        }

        "debug_list_variables" => {
            let state = app.state::<GdbProcessState>();
            let elf_path = state
                .elf_path
                .lock()
                .map(|path| path.clone())
                .unwrap_or(None);
            let Some(elf_path) = elf_path else {
                return json_text(json!({
                    "success": false,
                    "error": "No ELF is loaded in the current GDB session.",
                    "nextSuggestion": "Start GDB with the project ELF in OctoLink, then call debug_list_variables again."
                }));
            };
            let query = args
                .get("query")
                .and_then(|value| value.as_str())
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(|value| value.to_lowercase());
            let max_results = extract_opt_usize(args, "maxResults")
                .unwrap_or(100)
                .clamp(1, 500);
            let include_static = extract_opt_bool(args, "includeStatic").unwrap_or(true);
            let include_system_files =
                extract_opt_bool(args, "includeSystemFiles").unwrap_or(false);
            let started_at = timestamp_ms();
            let index = match crate::symbols::dwarf::index_dwarf_variables(
                &elf_path,
                include_static,
                include_system_files,
                100_000,
            ) {
                Ok(index) => index,
                Err(error) => {
                    return json_text(json!({
                        "success": false,
                        "elfPath": elf_path,
                        "error": error,
                        "nextSuggestion": "Confirm the ELF contains DWARF debug information and was built with -g."
                    }));
                }
            };
            let indexed_count = index.variables.len();
            let unit_count = index.unit_count;
            let skipped_units = index.skipped_units;
            let mut candidates: Vec<_> = index
                .variables
                .into_iter()
                .filter(|variable| {
                    let Some(query) = query.as_deref() else {
                        return true;
                    };
                    variable.expression.to_lowercase().contains(query)
                        || variable
                            .type_name
                            .as_deref()
                            .map(|value| value.to_lowercase().contains(query))
                            .unwrap_or(false)
                        || variable
                            .source_path
                            .as_deref()
                            .map(|value| value.to_lowercase().contains(query))
                            .unwrap_or(false)
                })
                .collect();
            candidates.sort_by(|left, right| {
                left.expression
                    .cmp(&right.expression)
                    .then(left.source_path.cmp(&right.source_path))
            });
            let matched_count = candidates.len();
            candidates.truncate(max_results);
            let first_expression = candidates
                .first()
                .map(|variable| variable.expression.clone());
            json_text(json!({
                "success": true,
                "elfPath": elf_path,
                "query": query,
                "indexedVariableCount": indexed_count,
                "matchedVariableCount": matched_count,
                "returnedCount": candidates.len(),
                "truncated": matched_count > candidates.len(),
                "unitCount": unit_count,
                "skippedUnitCount": skipped_units,
                "elapsedMs": timestamp_ms().saturating_sub(started_at),
                "variables": candidates,
                "nextTool": first_expression.as_ref().map(|_| "debug_inspect_variable"),
                "nextArgs": first_expression.map(|expression| json!({ "expression": expression })),
                "nextSuggestion": if matched_count == 0 {
                    "Try a shorter query or omit query. If the expected variable is still absent, confirm it was not optimized out and that the ELF contains full DWARF data."
                } else {
                    "Choose a returned expression and call debug_inspect_variable while the target is stopped."
                }
            }))
        }

        "debug_inspect_variable" => {
            let expression = match extract_string_arg(args, "expression") {
                Ok(value) => value.trim().to_string(),
                Err(error) => return error,
            };
            if expression.is_empty() {
                return ToolResult::error("expression must be non-empty".to_string());
            }
            if let Err(error) = ensure_single_line(&expression, "expression") {
                return error;
            }
            let max_children = extract_opt_usize(args, "maxChildren")
                .unwrap_or(32)
                .clamp(1, 256);
            let include_raw = extract_opt_bool(args, "includeRaw").unwrap_or(false);
            let state = app.state::<GdbProcessState>();
            let gdb_status = get_gdb_status_from_state(&state);
            if !gdb_status.running {
                return json_text(json!({
                    "success": false,
                    "expression": expression,
                    "gdbStatus": gdb_status,
                    "error": "GDB is not running.",
                    "nextSuggestion": "Start GDB with the project ELF, connect to OpenOCD, halt at a breakpoint, then retry."
                }));
            }
            if gdb_status.target_state == "running" {
                return json_text(json!({
                    "success": false,
                    "expression": expression,
                    "gdbStatus": gdb_status,
                    "error": "The target is running; variable-object reads require a stopped target.",
                    "nextTool": "target_interrupt",
                    "nextArgs": {},
                    "nextSuggestion": "Call target_interrupt once, wait for a stopped state, then retry debug_inspect_variable. For uninterrupted live data, use telemetry_find_series instead."
                }));
            }
            let _lock = match state.command_lock.try_lock() {
                Ok(lock) => lock,
                Err(error) => {
                    return json_text(json!({
                        "success": false,
                        "busy": true,
                        "expression": expression,
                        "error": format!("GDB command lane is busy: {}", error),
                        "nextSuggestion": "Wait for the active GDB command to complete, then retry once."
                    }));
                }
            };
            let started_at = timestamp_ms();
            match crate::commands::symbols::expand_gdb_variable_object(
                &expression,
                max_children,
                &state,
                app,
            ) {
                Ok(expansion) => {
                    let returned_children = expansion.children.len();
                    let truncated = expansion.has_more
                        || expansion.num_children > returned_children
                        || returned_children >= max_children;
                    json_text(json!({
                        "success": true,
                        "expression": expansion.expression,
                        "typeName": expansion.type_name,
                        "value": expansion.value,
                        "numChildren": expansion.num_children,
                        "returnedChildren": returned_children,
                        "dynamic": expansion.dynamic,
                        "hasMore": expansion.has_more,
                        "truncated": truncated,
                        "children": expansion.children,
                        "rawResponse": if include_raw { Some(expansion.raw_response) } else { None },
                        "gdbStatus": get_gdb_status_from_state(&state),
                        "elapsedMs": timestamp_ms().saturating_sub(started_at),
                        "nextSuggestion": if returned_children > 0 {
                            "Inspect any expandable child by calling debug_inspect_variable with that child's expression."
                        } else {
                            "This expression has no expandable children. Use its value directly or inspect a different variable."
                        }
                    }))
                }
                Err(error) => json_text(json!({
                    "success": false,
                    "expression": expression,
                    "gdbStatus": get_gdb_status_from_state(&state),
                    "elapsedMs": timestamp_ms().saturating_sub(started_at),
                    "error": error,
                    "nextSuggestion": "Confirm the target is stopped and the expression is in scope. Use debug_list_variables to select an exact ELF expression; after a timeout, call gdb_health_check before retrying."
                })),
            }
        }

        // debug_get_session_state
        "debug_get_session_state" => {
            let inspector = app.state::<DebugInspectorState>();
            let gdb_state = app.state::<GdbProcessState>();
            // Cache-only snapshot. This readonly tool must not send a GDB
            // command, because stopped-only queries can alter a running target
            // on some remote stubs.
            let snapshot = inspector.snapshot();
            let target_state_source = gdb_state
                .target_state_source
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone();
            let target_state_updated_at_ms = *gdb_state
                .target_state_updated_at_ms
                .lock()
                .unwrap_or_else(|e| e.into_inner());

            // Build a compact summary for the agent
            let timeline_summary: Vec<Value> = snapshot
                .timeline
                .iter()
                .rev()
                .take(20)
                .map(|e| {
                    json!({
                        "id": e.id,
                        "eventType": e.event_type,
                        "toolName": e.tool_name,
                        "summary": e.summary,
                        "success": e.success,
                        "file": e.file,
                        "line": e.line,
                    })
                })
                .collect();

            // Build a human-readable position summary for the agent
            let position_summary = debug_position_summary(&snapshot);

            // Build recommendations for agent quick-decision
            let recommendations = build_recommendations(&snapshot, &position_summary);
            let elf_loaded = snapshot.target.elf_path.is_some();
            let can_inspect_variable =
                snapshot.target.gdb_running && snapshot.target.target_state == "stopped";

            let result = json!({
                "target": {
                    "gdbRunning": snapshot.target.gdb_running,
                    "targetState": snapshot.target.target_state,
                    "targetStateSource": target_state_source,
                    "targetStateUpdatedAtMs": target_state_updated_at_ms,
                    "observationMode": "cached_from_last_gdb_async_event",
                    "connected": snapshot.target.connected,
                    "pc": snapshot.target.pc,
                    "currentFunction": snapshot.target.current_function,
                    "currentFile": snapshot.target.current_file,
                    "currentLine": snapshot.target.current_line,
                    "stopReason": snapshot.target.stop_reason,
                    "elfPath": snapshot.target.elf_path,
                    "positionSummary": position_summary,
                },
                "variableInspector": {
                    "elfLoaded": elf_loaded,
                    "canListVariables": elf_loaded,
                    "canInspectValues": can_inspect_variable,
                    "listTool": "debug_list_variables",
                    "inspectTool": "debug_inspect_variable",
                    "workflow": if can_inspect_variable {
                        "List candidates only when needed, then inspect the exact expression."
                    } else if snapshot.target.target_state == "running" {
                        "Use telemetry for live data, or interrupt once before inspecting GDB values."
                    } else {
                        "Load an ELF and stop at a valid frame before inspecting values."
                    }
                },
                "breakpointCount": snapshot.breakpoints.len(),
                "breakpoints": snapshot.breakpoints,
                "variableCount": snapshot.variables.len(),
                "variables": snapshot.variables,
                "timelineEventCount": snapshot.timeline.len(),
                "recentTimeline": timeline_summary,
                "currentSourceLocation": snapshot.current_source_location,
                "generatedAtMs": snapshot.generated_at_ms,
                "recommendations": recommendations,
            });
            match serde_json::to_string_pretty(&result) {
                Ok(json) => ToolResult::text(json),
                Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
            }
        }

        // debug_clear_session_timeline
        "debug_clear_session_timeline" => {
            // Actual clear happens in update_side_state via record_mcp_tool_event.
            // Here we just confirm success.
            let result = json!({
                "success": true,
                "message": "Inspector timeline cleared"
            });
            match serde_json::to_string_pretty(&result) {
                Ok(json) => ToolResult::text(json),
                Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
            }
        }

        // debug_export_session_report
        "debug_export_session_report" => {
            let inspector = app.state::<DebugInspectorState>();
            let snapshot = inspector.snapshot();
            ToolResult::text(debug_session_report_markdown_with_context(&snapshot, app))
        }

        "debug_get_session_timeline" => {
            let inspector = app.state::<DebugInspectorState>();
            let snapshot = inspector.snapshot();
            let limit = extract_opt_usize(args, "limit").unwrap_or(50).clamp(1, 100);
            let event_type = args.get("eventType").and_then(|v| v.as_str());
            let tool_name = args.get("toolName").and_then(|v| v.as_str());
            let success = args.get("success").and_then(|v| v.as_bool());
            let mut events: Vec<Value> = snapshot
                .timeline
                .iter()
                .rev()
                .filter(|e| event_type.map(|t| e.event_type == t).unwrap_or(true))
                .filter(|e| tool_name.map(|t| e.tool_name == t).unwrap_or(true))
                .filter(|e| success.map(|s| e.success == s).unwrap_or(true))
                .take(limit)
                .map(|e| {
                    json!({
                        "id": e.id,
                        "timestampMs": e.timestamp_ms,
                        "eventType": e.event_type,
                        "toolName": e.tool_name,
                        "summary": e.summary,
                        "detail": e.detail,
                        "success": e.success,
                        "file": e.file,
                        "line": e.line,
                    })
                })
                .collect();
            events.reverse();
            json_text(json!({
                "count": events.len(),
                "limit": limit,
                "filters": {
                    "eventType": event_type,
                    "toolName": tool_name,
                    "success": success,
                },
                "events": events,
            }))
        }

        "debug_get_breakpoint_hits" => {
            let inspector = app.state::<DebugInspectorState>();
            let snapshot = inspector.snapshot();
            let limit = extract_opt_usize(args, "limit").unwrap_or(50).clamp(1, 100);
            let mut hit_events: Vec<Value> = snapshot
                .timeline
                .iter()
                .rev()
                .filter(|e| e.event_type == "breakpoint_hit")
                .take(limit)
                .map(|e| {
                    json!({
                        "id": e.id,
                        "timestampMs": e.timestamp_ms,
                        "summary": e.summary,
                        "detail": e.detail,
                        "file": e.file,
                        "line": e.line,
                        "success": e.success,
                    })
                })
                .collect();
            hit_events.reverse();
            let breakpoints_with_hits: Vec<Value> = snapshot
                .breakpoints
                .iter()
                .filter(|bp| bp.hit_count > 0)
                .map(|bp| {
                    json!({
                        "id": bp.id,
                        "type": bp.bp_type,
                        "enabled": bp.enabled,
                        "address": bp.address,
                        "function": bp.function,
                        "file": bp.file,
                        "line": bp.line,
                        "condition": bp.condition,
                        "hitCount": bp.hit_count,
                    })
                })
                .collect();
            json_text(json!({
                "hitEventCount": hit_events.len(),
                "breakpointsWithHitsCount": breakpoints_with_hits.len(),
                "hitEvents": hit_events,
                "breakpointsWithHits": breakpoints_with_hits,
            }))
        }

        "debug_get_variable_history" => {
            let inspector = app.state::<DebugInspectorState>();
            let snapshot = inspector.snapshot();
            let limit = extract_opt_usize(args, "limit").unwrap_or(50).clamp(1, 120);
            let expression = args.get("expression").and_then(|v| v.as_str());
            let since_ms = args.get("sinceMs").and_then(|v| v.as_u64()).map(u128::from);
            let until_ms = args.get("untilMs").and_then(|v| v.as_u64()).map(u128::from);
            let variables: Vec<Value> = snapshot
                .variables
                .iter()
                .filter(|var| {
                    expression
                        .map(|expr| var.expression == expr)
                        .unwrap_or(true)
                })
                .map(|var| {
                    let mut samples: Vec<Value> = var
                        .history
                        .iter()
                        .rev()
                        .filter(|s| {
                            let after_since = since_ms.map(|t| s.timestamp_ms >= t).unwrap_or(true);
                            let before_until =
                                until_ms.map(|t| s.timestamp_ms <= t).unwrap_or(true);
                            after_since && before_until
                        })
                        .take(limit)
                        .map(|sample| {
                            json!({
                                "timestampMs": sample.timestamp_ms,
                                "value": sample.value,
                                "error": sample.error,
                            })
                        })
                        .collect();
                    samples.reverse();
                    json!({
                        "expression": var.expression,
                        "currentValue": var.value,
                        "currentError": var.error,
                        "lastUpdateMs": var.last_update_ms,
                        "sampleCount": samples.len(),
                        "fromCache": true,
                        "samples": samples,
                    })
                })
                .collect();
            json_text(json!({
                "count": variables.len(),
                "limit": limit,
                "expression": expression,
                "sinceMs": since_ms,
                "untilMs": until_ms,
                "fromCache": true,
                "variables": variables,
            }))
        }

        "debug_diagnose_session" => {
            let inspector = app.state::<DebugInspectorState>();
            let gdb_state = app.state::<GdbProcessState>();
            let snapshot = inspector.snapshot();
            let target_state_source = gdb_state
                .target_state_source
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone();
            let target_state_updated_at_ms = *gdb_state
                .target_state_updated_at_ms
                .lock()
                .unwrap_or_else(|e| e.into_inner());

            let timeline_limit = extract_opt_usize(args, "timelineLimit")
                .unwrap_or(20)
                .clamp(1, 100);
            let history_limit = extract_opt_usize(args, "variableHistoryLimit")
                .unwrap_or(5)
                .clamp(1, 120);
            let position_summary = debug_position_summary(&snapshot);
            let recommendations = build_recommendations(&snapshot, &position_summary);
            let session_health = mcp_session_health_value(app);

            let mut recent_timeline: Vec<Value> = snapshot
                .timeline
                .iter()
                .rev()
                .take(timeline_limit)
                .map(|e| {
                    json!({
                        "id": e.id,
                        "timestampMs": e.timestamp_ms,
                        "eventType": e.event_type,
                        "toolName": e.tool_name,
                        "summary": e.summary,
                        "detail": e.detail,
                        "success": e.success,
                        "file": e.file,
                        "line": e.line,
                    })
                })
                .collect();
            recent_timeline.reverse();

            let recent_errors: Vec<Value> = snapshot
                .timeline
                .iter()
                .rev()
                .filter(|e| !e.success && !is_expected_confirmation_rejection(e))
                .take(10)
                .map(|e| {
                    json!({
                        "id": e.id,
                        "timestampMs": e.timestamp_ms,
                        "eventType": e.event_type,
                        "toolName": e.tool_name,
                        "summary": e.summary,
                        "detail": e.detail,
                    })
                })
                .collect();

            let breakpoint_hits: Vec<Value> = snapshot
                .timeline
                .iter()
                .rev()
                .filter(|e| e.event_type == "breakpoint_hit")
                .take(10)
                .map(|e| {
                    json!({
                        "id": e.id,
                        "timestampMs": e.timestamp_ms,
                        "summary": e.summary,
                        "file": e.file,
                        "line": e.line,
                    })
                })
                .collect();

            let variable_summaries: Vec<Value> = snapshot
                .variables
                .iter()
                .map(|var| {
                    let samples: Vec<_> = var.history.iter().rev().take(history_limit).collect();
                    let latest = samples.first().and_then(|s| s.value.as_ref());
                    let oldest = samples.last().and_then(|s| s.value.as_ref());
                    let changed = samples.len() >= 2 && latest != oldest;
                    json!({
                        "expression": var.expression,
                        "currentValue": var.value,
                        "currentError": var.error,
                        "lastUpdateMs": var.last_update_ms,
                        "sampleCountInspected": samples.len(),
                        "changedInRecentSamples": changed,
                        "oldestInspectedValue": oldest,
                        "latestInspectedValue": latest,
                    })
                })
                .collect();

            let result = json!({
                "target": {
                    "gdbRunning": snapshot.target.gdb_running,
                    "targetState": snapshot.target.target_state,
                    "targetStateSource": target_state_source,
                    "targetStateUpdatedAtMs": target_state_updated_at_ms,
                    "observationMode": "cached_from_last_gdb_async_event",
                    "connected": snapshot.target.connected,
                    "pc": snapshot.target.pc,
                    "currentFunction": snapshot.target.current_function,
                    "currentFile": snapshot.target.current_file,
                    "currentLine": snapshot.target.current_line,
                    "stopReason": snapshot.target.stop_reason,
                    "elfPath": snapshot.target.elf_path,
                    "positionSummary": position_summary,
                },
                "sessionHealth": session_health,
                "recommendations": recommendations,
                "counts": {
                    "breakpoints": snapshot.breakpoints.len(),
                    "variables": snapshot.variables.len(),
                    "timelineEvents": snapshot.timeline.len(),
                    "recentErrors": recent_errors.len(),
                    "recentBreakpointHits": breakpoint_hits.len(),
                },
                "recentErrors": recent_errors,
                "recentBreakpointHits": breakpoint_hits,
                "variableSummaries": variable_summaries,
                "recentTimeline": recent_timeline,
                "nextReportTool": "debug_export_session_report",
            });
            json_text(result)
        }

        // telemetry_suggest_series
        "get_mcp_session_health" => json_text(mcp_session_health_value(app)),

        "get_mcp_permission_policy" => json_text(mcp_permission_policy_value()),

        "telemetry_suggest_series" | "telemetry_find_series" => {
            let telemetry = app.state::<TelemetryHistoryState>();
            let max_series = extract_opt_usize(args, "maxSeries")
                .unwrap_or(16)
                .clamp(1, 64);
            let source_filter = args
                .get("source")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let query = args
                .get("query")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let normalized_query = query.map(normalize_for_match);
            let generated_at_ms = timestamp_ms();
            let window_ms = extract_opt_u64(args, "timeWindowMs").unwrap_or(10_000);
            let since_ms = generated_at_ms.saturating_sub(window_ms as u128);
            let candidates: Vec<Value> = find_telemetry_candidates(
                &telemetry,
                source_filter,
                query,
                Some(since_ms),
                256,
                max_series,
            )
            .into_iter()
            .map(|(score, reasons, snap)| {
                telemetry_candidate_value(snap, generated_at_ms, score, reasons, false)
            })
            .collect();

            json_text(json!({
                "generatedAtMs": generated_at_ms,
                "query": query,
                "normalizedQuery": normalized_query.clone(),
                "source": source_filter,
                "timeWindowMs": window_ms,
                "candidateCount": candidates.len(),
                "candidates": candidates,
                "nextSuggestion": if candidates.is_empty() {
                    "No recent telemetry series matched. Ask the user to enable a GDB watch or stream variable in OctoLink, then retry."
                } else {
                    "Pick the best source+key from candidates, then call telemetry_start_capture or telemetry_get_history."
                }
            }))
        }

        // telemetry_list_series
        "telemetry_list_series" => {
            let telemetry = app.state::<TelemetryHistoryState>();
            let max_series = extract_opt_usize(args, "maxSeries")
                .unwrap_or(64)
                .clamp(1, 128);
            let source = args
                .get("source")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let query = args
                .get("query")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(normalize_for_match);
            let generated_at_ms = timestamp_ms();
            let window_ms = extract_opt_u64(args, "timeWindowMs").unwrap_or(10_000);
            let since_ms = generated_at_ms.saturating_sub(window_ms as u128);
            let mut series = telemetry.get_history(source, None, Some(since_ms), 64);

            if let Some(query) = query.as_deref() {
                series.retain(|snapshot| {
                    normalize_for_match(&snapshot.key).contains(query)
                        || snapshot
                            .label
                            .as_deref()
                            .map(|label| normalize_for_match(label).contains(query))
                            .unwrap_or(false)
                        || telemetry_semantic_key(snapshot)
                            .as_deref()
                            .map(|key| normalize_for_match(key).contains(query))
                            .unwrap_or(false)
                        || normalize_for_match(&telemetry_display_name(snapshot)).contains(query)
                });
            }

            series.sort_by(|a, b| {
                let a_ts = a
                    .samples
                    .last()
                    .map(|sample| sample.timestamp_ms)
                    .unwrap_or(0);
                let b_ts = b
                    .samples
                    .last()
                    .map(|sample| sample.timestamp_ms)
                    .unwrap_or(0);
                b_ts.cmp(&a_ts)
                    .then(a.source.cmp(&b.source))
                    .then(a.key.cmp(&b.key))
            });
            let total_series_count = series.len();
            if series.len() > max_series {
                series.truncate(max_series);
            }
            let response_series = telemetry_series_response(series, generated_at_ms, false);

            json_text(json!({
                "generatedAtMs": generated_at_ms,
                "source": source,
                "query": query,
                "timeWindowMs": window_ms,
                "maxSeries": max_series,
                "seriesCount": response_series.len(),
                "totalSeriesCount": total_series_count,
                "omittedSeriesCount": total_series_count.saturating_sub(response_series.len()),
                "series": response_series,
                "selectionHint": "Use source + key from one of these series when calling telemetry_get_history or telemetry_start_capture.",
                "captureExample": response_series.first().map(|series| json!({
                    "source": series.get("source").cloned().unwrap_or(Value::Null),
                    "key": series.get("key").cloned().unwrap_or(Value::Null),
                    "maxDurationMs": 5000
                })),
                "nextSuggestion": if response_series.is_empty() {
                    "No recent telemetry series matched. Ask the user to enable a GDB watch or stream variable in OctoLink, then retry."
                } else {
                    "Pick the closest source/key, then call telemetry_get_history for recent data or telemetry_start_capture for a triggered recording."
                }
            }))
        }

        "telemetry_get_history" => {
            let telemetry = app.state::<TelemetryHistoryState>();
            let limit = extract_opt_usize(args, "limitPerSeries")
                .unwrap_or(500)
                .clamp(1, 5000);
            let max_series = extract_opt_usize(args, "maxSeries")
                .unwrap_or(64)
                .clamp(1, 128);
            let include_samples = extract_opt_bool(args, "includeSamples").unwrap_or(true);
            let source = args
                .get("source")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let key = args
                .get("key")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let generated_at_ms = timestamp_ms();
            let since_ms = extract_opt_u64(args, "sinceMs")
                .map(|v| v as u128)
                .or_else(|| {
                    extract_opt_u64(args, "timeWindowMs")
                        .map(|window| generated_at_ms.saturating_sub(window as u128))
                });
            let resolved = key.and_then(|selector| {
                resolve_telemetry_key(&telemetry, source, Some(selector), since_ms)
            });
            let resolved_source = resolved.as_ref().map(|s| s.source.as_str()).or(source);
            let resolved_key = resolved.as_ref().map(|s| s.key.as_str()).or(key);
            let mut series = telemetry.get_history(resolved_source, resolved_key, since_ms, limit);
            let total_series_count = series.len();
            if series.len() > max_series {
                series.truncate(max_series);
            }
            let response_series =
                telemetry_series_response(series, generated_at_ms, include_samples);

            json_text(json!({
                "generatedAtMs": generated_at_ms,
                "source": source,
                "key": key,
                "resolvedSource": resolved_source,
                "resolvedKey": resolved_key,
                "resolvedSemanticKey": resolved.as_ref().and_then(telemetry_semantic_key),
                "sinceMs": since_ms,
                "limitPerSeries": limit,
                "maxSeries": max_series,
                "includeSamples": include_samples,
                "seriesCount": response_series.len(),
                "totalSeriesCount": total_series_count,
                "omittedSeriesCount": total_series_count.saturating_sub(response_series.len()),
                "series": response_series,
                "notes": [
                    "Samples come from OctoLink's frontend telemetry cache.",
                    "GDB data is available when watched expressions are being refreshed.",
                    "Stream data is available when serial stream variables are being received.",
                    "Use includeSamples:false when you only need latest/min/max/mean/sampleRate summaries."
                ],
                "nextSuggestion": if response_series.is_empty() {
                    "No matching cached telemetry. Ask the user to enable the GDB watch or stream variable in OctoLink, then retry with a recent timeWindowMs."
                } else {
                    "Use the per-series summary for trend decisions; fetch raw samples only when plotting or doing numerical fitting."
                }
            }))
        }

        "telemetry_start_capture" => {
            let telemetry = app.state::<TelemetryHistoryState>();
            let clean_string = |key: &str| {
                args.get(key)
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string)
            };
            let mut source = clean_string("source");
            let mut key = clean_string("key");
            let allow_empty = extract_opt_bool(args, "allowEmptyCapture").unwrap_or(false);
            let generated_at_ms = timestamp_ms();
            let recent_window_ms = extract_opt_u64(args, "recentWindowMs").unwrap_or(10_000);
            let recent_since_ms = generated_at_ms.saturating_sub(recent_window_ms as u128);
            let requested_key = key.clone();
            let resolved = key.as_deref().and_then(|selector| {
                resolve_telemetry_key(
                    &telemetry,
                    source.as_deref(),
                    Some(selector),
                    Some(recent_since_ms),
                )
            });
            if let Some(snapshot) = resolved.as_ref() {
                source = Some(snapshot.source.clone());
                key = Some(snapshot.key.clone());
            }
            let recent_matches =
                telemetry.get_history(source.as_deref(), key.as_deref(), Some(recent_since_ms), 1);
            let key_status = if source.is_some() || key.is_some() {
                if recent_matches.is_empty() {
                    "noRecentSamples"
                } else {
                    "recentSamplesAvailable"
                }
            } else {
                "unfilteredCapture"
            };

            // Guard: if source/key specified but no recent samples, reject unless allowEmptyCapture
            if key_status == "noRecentSamples" && !allow_empty {
                let query_lower = key.as_ref().map(|value| normalize_for_match(value));
                let mut suggestions =
                    telemetry.get_history(source.as_deref(), None, Some(recent_since_ms), 64);
                if suggestions.is_empty() && source.is_some() {
                    suggestions = telemetry.get_history(None, None, Some(recent_since_ms), 64);
                }
                suggestions.sort_by(|a, b| {
                    let a_ts = a.samples.last().map(|s| s.timestamp_ms).unwrap_or(0);
                    let b_ts = b.samples.last().map(|s| s.timestamp_ms).unwrap_or(0);
                    let score = |snap: &TelemetrySeriesSnapshot| -> i32 {
                        let Some(query) = query_lower.as_deref() else {
                            return 0;
                        };
                        let key_norm = normalize_for_match(&snap.key);
                        let label_norm = snap.label.as_deref().map(normalize_for_match);
                        if key_norm == *query {
                            300
                        } else if key_norm.contains(query) {
                            180
                        } else if query.contains(&key_norm) {
                            120
                        } else if label_norm
                            .as_deref()
                            .map(|label| label.contains(query))
                            .unwrap_or(false)
                        {
                            100
                        } else {
                            0
                        }
                    };
                    score(b)
                        .cmp(&score(a))
                        .then(b_ts.cmp(&a_ts))
                        .then(a.source.cmp(&b.source))
                        .then(a.key.cmp(&b.key))
                });
                suggestions.truncate(16);
                let suggested_series: Vec<Value> = suggestions
                    .into_iter()
                    .map(|snap| {
                        let stats = telemetry_sample_stats(&snap.samples, generated_at_ms);
                        let semantic_key = telemetry_semantic_key(&snap);
                        let display_name = telemetry_display_name(&snap);
                        let unit = telemetry_unit_for_snapshot(&snap);
                        let mut reasons = Vec::new();
                        if let Some(rate) = stats.get("sampleRateHz").and_then(|v| v.as_f64()) {
                            if rate > 0.0 {
                                reasons.push(format!("active at ~{:.1} Hz", rate));
                            }
                        }
                        if let Some(age) = stats.get("ageMs").and_then(|v| v.as_f64()) {
                            if age < 5000.0 {
                                reasons.push("fresh data".to_string());
                            }
                        }
                        if let Some(count) = stats.get("count").and_then(|v| v.as_u64()) {
                            if count > 10 {
                                reasons.push(format!("{} samples cached", count));
                            }
                        }
                        json!({
                            "source": snap.source,
                            "key": snap.key,
                            "semanticKey": semantic_key,
                            "displayName": display_name,
                            "unit": unit,
                            "label": snap.label,
                            "reasons": reasons,
                            "summary": stats,
                        })
                    })
                    .collect();

                return json_text(json!({
                    "captureUsable": false,
                    "keyStatus": key_status,
                    "source": source,
                    "key": key,
                    "requestedKey": requested_key,
                    "resolvedSemanticKey": resolved.as_ref().and_then(telemetry_semantic_key),
                    "recentWindowMs": recent_window_ms,
                    "suggestedSeries": suggested_series,
                    "hint": "The requested source/key has no recent samples. Pick one of suggestedSeries and retry, or call telemetry_suggest_series / telemetry_list_series to discover available keys. Pass allowEmptyCapture:true to force creation anyway.",
                    "conditionSyntax": "Use numeric comparisons over 'value' or 'v': value > 10, v <= 0.5, value == 1.",
                }));
            }

            let session = match telemetry.start_capture(
                clean_string("name"),
                source.clone(),
                key.clone(),
                clean_string("startCondition"),
                clean_string("stopCondition"),
                extract_opt_u64(args, "maxDurationMs"),
            ) {
                Ok(session) => session,
                Err(error) => return ToolResult::error(error),
            };
            let trace_context =
                crate::debug_control::record_capture_trace_context(app, &session.id);
            json_text(json!({
                "capture": session,
                "traceContext": trace_context,
                "captureUsable": true,
                "keyStatus": key_status,
                "requestedKey": requested_key,
                "resolvedSemanticKey": resolved.as_ref().and_then(telemetry_semantic_key),
                "recentWindowMs": recent_window_ms,
                "conditionSyntax": "Use numeric comparisons over 'value' or 'v': value > 10, v <= 0.5, value == 1.",
                "durationGuard": "Set maxDurationMs to stop automatically after capture starts, or call telemetry_stop_capture manually.",
                "userFlow": "If the variable/threshold is unclear, ask the user which source/key and start/stop condition they want before creating the capture.",
                "next": if key_status == "unfilteredCapture" {
                    "Unfiltered capture created. Wait for matching telemetry to arrive, then call telemetry_get_capture or telemetry_list_captures."
                } else {
                    "Wait for matching telemetry to arrive, then call telemetry_get_capture or telemetry_list_captures."
                }
            }))
        }

        "telemetry_get_capture" => {
            let id = match extract_string_arg(args, "id") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let include_samples = extract_opt_bool(args, "includeSamples").unwrap_or(true);
            let generated_at_ms = timestamp_ms();
            let telemetry = app.state::<TelemetryHistoryState>();
            match telemetry.get_capture(&id) {
                Some(capture) => json_text(telemetry_capture_response(
                    capture,
                    generated_at_ms,
                    include_samples,
                )),
                None => ToolResult::error(format!("Telemetry capture '{}' not found", id)),
            }
        }

        "telemetry_list_captures" => {
            let telemetry = app.state::<TelemetryHistoryState>();
            let captures = telemetry.list_captures();
            json_text(json!({
                "count": captures.len(),
                "captures": captures,
            }))
        }

        "telemetry_stop_capture" => {
            let id = match extract_string_arg(args, "id") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let reason = args
                .get("reason")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("manualStop");
            let telemetry = app.state::<TelemetryHistoryState>();
            match telemetry.stop_capture(&id, reason) {
                Some(capture) => {
                    json_text(telemetry_capture_response(capture, timestamp_ms(), true))
                }
                None => ToolResult::error(format!("Telemetry capture '{}' not found", id)),
            }
        }

        "tuning_write_and_observe" => {
            if let Err(e) = require_confirm(args, "tuning_write_and_observe") {
                return e;
            }
            let expression = match extract_string_arg(args, "expression") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let value = match extract_string_arg(args, "value") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let observe_ms = extract_opt_u64(args, "observeMs")
                .unwrap_or(4000)
                .clamp(1000, 10000);
            let source = args
                .get("source")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .or(Some("stream"));
            let explicit_selector = args
                .get("telemetryKey")
                .or_else(|| args.get("key"))
                .or_else(|| args.get("query"))
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let inferred_selector = explicit_selector
                .map(ToString::to_string)
                .or_else(|| infer_tuning_selector(&expression).map(ToString::to_string));
            let selector = inferred_selector.as_deref().unwrap_or(expression.as_str());
            let selector_inferred = explicit_selector.is_none() && inferred_selector.is_some();
            let target_value = args.get("targetValue").and_then(|v| v.as_f64());
            let telemetry = app.state::<TelemetryHistoryState>();
            let before_end = timestamp_ms();
            let before_since = before_end.saturating_sub(observe_ms as u128);
            let before =
                resolve_telemetry_key(&telemetry, source, Some(selector), Some(before_since));
            let write_args = json!({
                "expression": expression,
                "value": value,
                "confirm": true,
            });
            let write_started_ms = timestamp_ms();
            let write_result = call_tool("write_gdb_variable", app, Some(&write_args), context);
            std::thread::sleep(Duration::from_millis(observe_ms));
            let after_since = write_started_ms;
            let after =
                resolve_telemetry_key(&telemetry, source, Some(selector), Some(after_since));
            let chosen = after.as_ref().or(before.as_ref());
            let Some(chosen) = chosen else {
                let suggestions = find_telemetry_candidates(
                    &telemetry,
                    source,
                    Some(selector),
                    Some(before_since),
                    256,
                    8,
                )
                .into_iter()
                .map(|(score, reasons, snap)| {
                    telemetry_candidate_value(snap, timestamp_ms(), score, reasons, false)
                })
                .collect::<Vec<_>>();
                return json_text(json!({
                    "success": false,
                    "writeResult": write_result,
                    "telemetryUsable": false,
                    "selector": selector,
                    "selectorInferred": selector_inferred,
                    "suggestedSeries": suggestions,
                    "nextTool": "telemetry_find_series",
                    "nextArgs": { "query": selector, "source": source, "timeWindowMs": 10000 },
                    "message": "Variable write was attempted, but no matching telemetry samples were available for observation."
                }));
            };
            let before_samples = before
                .as_ref()
                .map(|s| s.samples.clone())
                .unwrap_or_default();
            let after_samples = telemetry
                .get_history(
                    Some(&chosen.source),
                    Some(&chosen.key),
                    Some(after_since),
                    5000,
                )
                .into_iter()
                .next()
                .map(|s| s.samples)
                .unwrap_or_default();
            let before_metrics = tuning_metrics(&before_samples, target_value);
            let metrics = tuning_metrics(&after_samples, target_value);
            let improved = tuning_improvement(&before_metrics, &metrics);
            let display_name = telemetry_display_name(chosen);
            let natural_summary = tuning_natural_summary(&display_name, &metrics, improved);
            let recommended_next_action = tuning_recommended_action(&metrics, improved);
            let trend_tags = tuning_trend_tags(&metrics);
            json_text(json!({
                "success": true,
                "writeResult": write_result,
                "telemetryUsable": !after_samples.is_empty(),
                "observedMs": observe_ms,
                "selector": selector,
                "selectorInferred": selector_inferred,
                "series": {
                    "source": chosen.source,
                    "key": chosen.key,
                    "semanticKey": telemetry_semantic_key(chosen),
                    "displayName": display_name,
                    "unit": telemetry_unit_for_snapshot(chosen),
                },
                "beforeSummary": telemetry_sample_stats(&before_samples, timestamp_ms()),
                "afterSummary": telemetry_sample_stats(&after_samples, timestamp_ms()),
                "beforeMetrics": before_metrics,
                "metrics": metrics,
                "improved": improved,
                "trendTags": trend_tags,
                "naturalSummary": natural_summary,
                "recommendedNextAction": recommended_next_action,
                "recommendation": "Use tuning_compare_before_after or repeat with a different parameter if overshoot, steadyStateError, or oscillationTrend is not acceptable."
            }))
        }

        "tuning_step_response" => {
            let input_expression = args
                .get("inputExpression")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let input_value = args
                .get("inputValue")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty());
            if input_expression.is_some() || input_value.is_some() {
                if let Err(e) = require_confirm(args, "tuning_step_response") {
                    return e;
                }
            }
            let observe_ms = extract_opt_u64(args, "observeMs")
                .unwrap_or(5000)
                .clamp(1000, 15000);
            let source = args
                .get("source")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .or(Some("stream"));
            let explicit_selector = args
                .get("telemetryKey")
                .or_else(|| args.get("key"))
                .or_else(|| args.get("query"))
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let inferred_selector = explicit_selector.map(ToString::to_string).or_else(|| {
                input_expression
                    .and_then(infer_tuning_selector)
                    .map(ToString::to_string)
            });
            let selector_inferred = explicit_selector.is_none() && inferred_selector.is_some();
            let target_value = args.get("targetValue").and_then(|v| v.as_f64());
            let write_result = match (input_expression, input_value) {
                (Some(expr), Some(val)) => {
                    let write_args = json!({ "expression": expr, "value": val, "confirm": true });
                    Some(call_tool(
                        "write_gdb_variable",
                        app,
                        Some(&write_args),
                        context,
                    ))
                }
                (None, None) => None,
                _ => {
                    return ToolResult::error(
                        "inputExpression and inputValue must be provided together.".to_string(),
                    )
                }
            };
            let started_ms = timestamp_ms();
            std::thread::sleep(Duration::from_millis(observe_ms));
            let telemetry = app.state::<TelemetryHistoryState>();
            let series = if let Some(selector) = inferred_selector.as_deref() {
                resolve_telemetry_key(&telemetry, source, Some(selector), Some(started_ms))
            } else {
                find_telemetry_candidates(&telemetry, source, None, Some(started_ms), 256, 1)
                    .into_iter()
                    .next()
                    .map(|(_score, _reasons, snapshot)| snapshot)
            };
            let Some(series) = series else {
                let suggestion_query = inferred_selector.as_deref();
                let suggestions = find_telemetry_candidates(
                    &telemetry,
                    source,
                    suggestion_query,
                    Some(started_ms.saturating_sub(10_000)),
                    256,
                    8,
                )
                .into_iter()
                .map(|(score, reasons, snap)| {
                    telemetry_candidate_value(snap, timestamp_ms(), score, reasons, false)
                })
                .collect::<Vec<_>>();
                return json_text(json!({
                    "success": false,
                    "telemetryUsable": false,
                    "writeResult": write_result,
                    "selector": inferred_selector,
                    "selectorInferred": selector_inferred,
                    "suggestedSeries": suggestions,
                    "nextTool": "telemetry_find_series",
                    "nextArgs": { "query": suggestion_query.unwrap_or("yaw"), "source": source, "timeWindowMs": 10000 },
                    "message": "No telemetry samples were available for the step response window."
                }));
            };
            let samples = telemetry
                .get_history(
                    Some(&series.source),
                    Some(&series.key),
                    Some(started_ms),
                    5000,
                )
                .into_iter()
                .next()
                .map(|s| s.samples)
                .unwrap_or_default();
            let metrics = tuning_metrics(&samples, target_value);
            let display_name = telemetry_display_name(&series);
            let natural_summary = tuning_natural_summary(&display_name, &metrics, None);
            let recommended_next_action = tuning_recommended_action(&metrics, None);
            let trend_tags = tuning_trend_tags(&metrics);
            json_text(json!({
                "success": true,
                "writeResult": write_result,
                "observedMs": observe_ms,
                "selector": inferred_selector,
                "selectorInferred": selector_inferred,
                "series": {
                    "source": series.source,
                    "key": series.key,
                    "semanticKey": telemetry_semantic_key(&series),
                    "displayName": display_name,
                    "unit": telemetry_unit_for_snapshot(&series),
                },
                "summary": telemetry_sample_stats(&samples, timestamp_ms()),
                "metrics": metrics,
                "trendTags": trend_tags,
                "naturalSummary": natural_summary,
                "recommendedNextAction": recommended_next_action,
                "recommendation": "Lower gain if overshoot or oscillationTrend is high; increase gain if responseTimeMs is too slow and oscillation is low."
            }))
        }

        "tuning_compare_before_after" => {
            let telemetry = app.state::<TelemetryHistoryState>();
            let target_value = args.get("targetValue").and_then(|v| v.as_f64());
            let before_capture = args.get("beforeCaptureId").and_then(|v| v.as_str());
            let after_capture = args.get("afterCaptureId").and_then(|v| v.as_str());
            let before_samples;
            let after_samples;
            let source = args
                .get("source")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .or(Some("stream"));
            let selector = args
                .get("telemetryKey")
                .or_else(|| args.get("key"))
                .or_else(|| args.get("query"))
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty());
            if let (Some(before_id), Some(after_id)) = (before_capture, after_capture) {
                before_samples = telemetry
                    .get_capture(before_id)
                    .map(|capture| capture.samples)
                    .unwrap_or_default();
                after_samples = telemetry
                    .get_capture(after_id)
                    .map(|capture| capture.samples)
                    .unwrap_or_default();
            } else {
                let now = timestamp_ms();
                let window_ms = extract_opt_u64(args, "timeWindowMs").unwrap_or(10_000);
                let split = args
                    .get("splitTimestampMs")
                    .and_then(|v| v.as_u64())
                    .map(u128::from)
                    .unwrap_or(now.saturating_sub((window_ms / 2) as u128));
                let since = now.saturating_sub(window_ms as u128);
                let Some(series) = resolve_telemetry_key(&telemetry, source, selector, Some(since))
                else {
                    return json_text(json!({
                        "success": false,
                        "telemetryUsable": false,
                        "nextTool": "telemetry_find_series",
                        "nextArgs": { "query": selector.unwrap_or("yaw"), "source": source, "timeWindowMs": 10000 },
                        "message": "No matching telemetry series found. Call telemetry_find_series first."
                    }));
                };
                let samples = telemetry
                    .get_history(Some(&series.source), Some(&series.key), Some(since), 5000)
                    .into_iter()
                    .next()
                    .map(|s| s.samples)
                    .unwrap_or_default();
                before_samples = samples
                    .iter()
                    .filter(|s| s.timestamp_ms < split)
                    .cloned()
                    .collect::<Vec<_>>();
                after_samples = samples
                    .iter()
                    .filter(|s| s.timestamp_ms >= split)
                    .cloned()
                    .collect::<Vec<_>>();
            }
            let before_has_numeric = telemetry_window_has_numeric_samples(&before_samples);
            let after_has_numeric = telemetry_window_has_numeric_samples(&after_samples);
            let before_metrics = tuning_metrics(&before_samples, target_value);
            let after_metrics = tuning_metrics(&after_samples, target_value);
            if !before_has_numeric || !after_has_numeric {
                let missing_windows = [
                    (!before_has_numeric).then_some("before"),
                    (!after_has_numeric).then_some("after"),
                ]
                .into_iter()
                .flatten()
                .collect::<Vec<_>>();
                return json_text(json!({
                    "success": false,
                    "telemetryUsable": false,
                    "evidenceStatus": "insufficient_data",
                    "missingNumericWindows": missing_windows,
                    "beforeSummary": telemetry_sample_stats(&before_samples, timestamp_ms()),
                    "afterSummary": telemetry_sample_stats(&after_samples, timestamp_ms()),
                    "beforeMetrics": before_metrics,
                    "afterMetrics": after_metrics,
                    "improved": Value::Null,
                    "trendTags": ["insufficient_data"],
                    "naturalSummary": "A before/after decision was not made because at least one comparison window contains no numeric telemetry samples.",
                    "recommendedNextAction": "Collect real numeric samples for both before and after windows, then run this comparison again.",
                    "recommendation": "Insufficient data. No gain, stability, or mechanical diagnosis is justified from these windows."
                }));
            }
            let improved = tuning_improvement(&before_metrics, &after_metrics);
            let natural_summary = tuning_natural_summary(
                "before/after telemetry comparison",
                &after_metrics,
                improved,
            );
            let recommended_next_action = tuning_recommended_action(&after_metrics, improved);
            json_text(json!({
                "success": true,
                "telemetryUsable": true,
                "evidenceStatus": "numeric_samples_available",
                "beforeSummary": telemetry_sample_stats(&before_samples, timestamp_ms()),
                "afterSummary": telemetry_sample_stats(&after_samples, timestamp_ms()),
                "beforeMetrics": before_metrics,
                "afterMetrics": after_metrics,
                "improved": improved,
                "trendTags": tuning_trend_tags(&after_metrics),
                "naturalSummary": natural_summary,
                "recommendedNextAction": recommended_next_action,
                "recommendation": if improved == Some(true) {
                    "After window is at least as stable as before. Check steadyStateError and responseTimeMs for final tuning."
                } else {
                    "After window is noisier or less stable. Consider reducing gain or checking mechanical/measurement noise."
                }
            }))
        }

        "debug_get_source_context" => {
            const MAX_CONTEXT_LINES: usize = 100;
            const DEFAULT_CONTEXT_LINES: usize = 20;
            const MAX_CONTENT_BYTES: usize = 64 * 1024; // 64KB limit

            let inspector = app.state::<DebugInspectorState>();
            let context_lines = args
                .get("contextLines")
                .and_then(|v| v.as_u64())
                .map(|n| n.min(MAX_CONTEXT_LINES as u64) as usize)
                .unwrap_or(DEFAULT_CONTEXT_LINES);

            // Resolve file and line: from args or from current source location
            let file_arg = args
                .get("file")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let line_arg = args.get("line").and_then(|v| v.as_u64()).map(|n| n as u32);

            // Save original arg values for metadata (before they are consumed by the match)
            let file_arg_value: Option<String> = file_arg.clone();
            let line_arg_value: Option<u64> = args.get("line").and_then(|v| v.as_u64());
            let source_root = args
                .get("sourceRoot")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());

            let (file, line) = match (file_arg, line_arg) {
                (Some(f), Some(l)) => (f, l),
                (Some(f), None) => {
                    // Use current line if available
                    let loc = inspector
                        .current_source_location
                        .lock()
                        .unwrap_or_else(|e| e.into_inner());
                    let l = loc
                        .as_ref()
                        .filter(|l| l.file == f)
                        .map(|l| l.line)
                        .unwrap_or(1);
                    (f, l)
                }
                (None, Some(l)) => {
                    let loc = inspector
                        .current_source_location
                        .lock()
                        .unwrap_or_else(|e| e.into_inner());
                    match loc.as_ref() {
                        Some(loc) => (loc.file.clone(), l),
                        None => {
                            return ToolResult::error(
                                "No file specified and no current source location set".to_string(),
                            )
                        }
                    }
                }
                (None, None) => {
                    let loc = inspector
                        .current_source_location
                        .lock()
                        .unwrap_or_else(|e| e.into_inner());
                    match loc.as_ref() {
                        Some(loc) => (loc.file.clone(), loc.line),
                        None => {
                            // Fall back to target summary
                            let ts = inspector
                                .target_summary
                                .lock()
                                .unwrap_or_else(|e| e.into_inner());
                            match (&ts.current_file, ts.current_line) {
                                (Some(f), Some(l)) => (f.clone(), l),
                                _ => return ToolResult::error("No file/line specified and no current execution position available".to_string()),
                            }
                        }
                    }
                }
            };

            if file.is_empty() {
                return ToolResult::error("File path is empty".to_string());
            }

            // Reuse the existing path resolution from get_agent_debug_source
            let source_result =
                crate::commands::inspector::get_agent_debug_source(file.clone(), source_root);

            if !source_result.exists || source_result.content.is_none() {
                let err_msg = source_result
                    .error
                    .unwrap_or_else(|| "File not found".to_string());
                let result = json!({
                    "file": file,
                    "line": line,
                    "exists": false,
                    "error": err_msg,
                });
                return match serde_json::to_string_pretty(&result) {
                    Ok(json) => ToolResult::text(json),
                    Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
                };
            }

            let Some(content) = source_result.content else {
                return ToolResult::error(
                    "Source content missing after successful source lookup".to_string(),
                );
            };
            let all_lines: Vec<&str> = content.lines().collect();
            let total_lines = all_lines.len();

            // Calculate line range (1-based line numbers)
            let target_line = (line as usize).max(1).min(total_lines.max(1));
            let half_ctx = context_lines / 2;
            let start_line = if target_line > half_ctx {
                target_line - half_ctx
            } else {
                1
            };
            let end_line = (start_line + context_lines - 1).min(total_lines);

            // Extract the snippet
            let snippet: String = all_lines
                .get((start_line - 1)..end_line)
                .map(|lines| lines.join("\n"))
                .unwrap_or_default();

            // Truncate if too large
            let (truncated, snippet) = if snippet.len() > MAX_CONTENT_BYTES {
                let truncated_bytes: Vec<u8> = snippet.bytes().take(MAX_CONTENT_BYTES).collect();
                let truncated_str = String::from_utf8_lossy(&truncated_bytes).to_string();
                (
                    true,
                    format!(
                        "{}...\n[truncated, {} bytes total]",
                        truncated_str,
                        snippet.len()
                    ),
                )
            } else {
                (false, snippet)
            };

            // Calculate snippet line count
            let snippet_line_count = snippet.lines().count();

            let result = json!({
                // Legacy fields (backward compatible)
                "file": source_result.normalized_path,
                "line": line,
                "startLine": start_line,
                "endLine": end_line,
                "totalLines": total_lines,
                "contextLines": context_lines,
                "truncated": truncated,
                "snippet": snippet,
                // New metadata fields for agent clarity
                "requestedFile": file_arg_value,
                "requestedLine": line_arg_value,
                "resolvedPath": source_result.normalized_path,
                "lineCount": snippet_line_count,
            });
            match serde_json::to_string_pretty(&result) {
                Ok(json) => ToolResult::text(json),
                Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
            }
        }

        // debug_open_source_location
        "debug_open_source_location" => {
            let file = match extract_string_arg(args, "file") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let line = match args.get("line").and_then(|v| v.as_u64()) {
                Some(l) if l > 0 => l as u32,
                _ => {
                    return ToolResult::error("Missing or invalid 'line' (must be > 0)".to_string())
                }
            };
            if file.is_empty() {
                return ToolResult::error("'file' is empty".to_string());
            }

            // Update source location (actual update happens in update_side_state after this returns)
            let inspector = app.state::<DebugInspectorState>();
            inspector.update_source_location(&file, line, None, None);

            // Best-effort: focus the inspector window if it is already open.
            // Does not auto-create the window; user must open it manually from the menu.
            {
                use tauri::Manager;
                if let Some(win) = app.get_webview_window("inspector") {
                    let _ = win.show();
                    let _ = win.set_focus();
                }
            }

            let result = json!({
                "success": true,
                "file": file,
                "line": line,
                "message": format!("Source location updated to {}:{}", file, line),
            });
            match serde_json::to_string_pretty(&result) {
                Ok(json) => ToolResult::text(json),
                Err(e) => ToolResult::error(format!("Serialization error: {}", e)),
            }
        }

        _ => ToolResult::error(format!("Unknown tool: {}", name)),
    }
}

// Recommendations builder

/// Build a compact recommendations object for the agent to quickly decide the next action.
fn build_recommendations(
    snapshot: &crate::state::DebugInspectorStateSnapshot,
    position_summary: &str,
) -> Value {
    let gdb_running = snapshot.target.gdb_running;
    let target_state = snapshot.target.target_state.as_str();
    let connected = snapshot.target.connected;

    // Collect recent errors (last 5 failed timeline events)
    let recent_errors: Vec<Value> = snapshot
        .timeline
        .iter()
        .rev()
        .filter(|e| !e.success && !is_expected_confirmation_rejection(e))
        .take(5)
        .map(|e| {
            json!({
                "toolName": e.tool_name,
                "summary": e.summary,
            })
        })
        .collect();

    // Build recommended next action based on state
    let (recommended_action, recommended_tool, recommended_args) = if !gdb_running {
        (
            "GDB is not running. Start GDB from OctoLink before using debug tools.",
            "get_gdb_status",
            json!({}),
        )
    } else if !connected {
        (
            "GDB is running but not connected to target. Check OpenOCD and GDB connection.",
            "get_openocd_status",
            json!({}),
        )
    } else if target_state == "running" {
        (
            "The last GDB async event says the target is running. Use cached telemetry, or call target_interrupt under allow_halt before stopped-only inspection.",
            "telemetry_find_series",
            json!({ "source": "stream", "timeWindowMs": 10000 }),
        )
    } else if target_state == "stopped" {
        // Target is halted; suggest inspection
        if snapshot.current_source_location.is_some() {
            (
                "Target is stopped. Read variables at current location or step through code.",
                "gdb_evaluate_expressions",
                json!({ "expressions": ["<your_variable>"] }),
            )
        } else {
            (
                "Target is stopped. Get source context or read variables.",
                "debug_get_source_context",
                json!({}),
            )
        }
    } else {
        (
            "Check GDB and OpenOCD status to understand the current state.",
            "get_debug_context",
            json!({}),
        )
    };

    json!({
        "mcpReady": gdb_running && connected,
        "gdbRunning": gdb_running,
        "targetState": target_state,
        "currentLocation": position_summary,
        "recentErrors": recent_errors,
        "recommendedAction": recommended_action,
        "recommendedTool": recommended_tool,
        "recommendedArgs": recommended_args,
        "considerTargetInterrupt": target_state == "running",
    })
}

// Private helpers (copied from commands/memory.rs)

/// Validate a breakpoint ID: digits only, or dotted digits like "1.2".
fn is_valid_breakpoint_id(id: &str) -> bool {
    !id.is_empty()
        && id
            .split('.')
            .all(|part| !part.is_empty() && part.chars().all(|c| c.is_ascii_digit()))
}

fn validate_address(addr: &str) -> Result<String, String> {
    let trimmed = addr.trim();
    if trimmed.is_empty() {
        return Err("Address is empty".to_string());
    }
    if trimmed.starts_with("0x") || trimmed.starts_with("0X") {
        let hex_part = &trimmed[2..];
        if hex_part.is_empty() || !hex_part.chars().all(|c| c.is_ascii_hexdigit()) {
            return Err(format!("Invalid hex address: {}", trimmed));
        }
        Ok(trimmed.to_string())
    } else if trimmed.chars().all(|c| c.is_ascii_digit()) {
        Ok(trimmed.to_string())
    } else {
        Err(format!("Invalid address format: {}", trimmed))
    }
}

fn hex_to_bytes(hex: &str) -> Vec<u8> {
    let mut bytes = Vec::new();
    let chars: Vec<char> = hex.chars().collect();
    let mut i = 0;
    while i + 1 < chars.len() {
        let hi = chars[i].to_digit(16).unwrap_or(0) as u8;
        let lo = chars[i + 1].to_digit(16).unwrap_or(0) as u8;
        bytes.push((hi << 4) | lo);
        i += 2;
    }
    bytes
}

/// Parse a hex string that may contain spaces, commas, and 0x prefixes.
/// Returns an error if the cleaned string contains non-hex characters or has an odd length.
fn parse_hex_data(raw: &str) -> Result<Vec<u8>, String> {
    let mut cleaned = String::new();
    for token in raw.split(|c: char| c.is_ascii_whitespace() || c == ',') {
        if token.is_empty() {
            continue;
        }
        cleaned.push_str(
            token
                .strip_prefix("0x")
                .or_else(|| token.strip_prefix("0X"))
                .unwrap_or(token),
        );
    }
    if cleaned.is_empty() {
        return Ok(Vec::new());
    }
    if !cleaned.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(format!(
            "Invalid hex data: non-hex characters found after cleanup. Cleaned string: '{}'",
            cleaned
        ));
    }
    if !cleaned.len().is_multiple_of(2) {
        return Err(format!(
            "Invalid hex data: odd number of hex digits ({}) after cleanup.",
            cleaned.len()
        ));
    }
    Ok(hex_to_bytes(&cleaned))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_hex_data_mixed_format() {
        let result = parse_hex_data("0x01 02,0Xff").unwrap();
        assert_eq!(result, vec![1, 2, 255]);
    }

    #[test]
    fn parse_hex_data_rejects_odd_length() {
        assert!(parse_hex_data("0x012").is_err());
    }

    #[test]
    fn parse_hex_data_rejects_non_hex() {
        assert!(parse_hex_data("0xGG").is_err());
    }

    #[test]
    fn parse_hex_data_empty_is_ok() {
        assert_eq!(parse_hex_data("  ,  ").unwrap(), Vec::<u8>::new());
    }

    #[test]
    fn normalize_for_match_ignores_common_separators() {
        assert_eq!(
            normalize_for_match("mini gimbal-pitch_error"),
            "minigimbalpitcherror"
        );
        assert_eq!(
            normalize_for_match("mini_gimbal_pitch_error"),
            normalize_for_match("mini gimbal pitch error")
        );
    }

    fn telemetry_stream_snapshot(key: &str) -> TelemetrySeriesSnapshot {
        TelemetrySeriesSnapshot {
            source: "stream".to_string(),
            key: key.to_string(),
            label: Some(format!("var_{} {}", key.trim_start_matches("stream:"), key)),
            count: 100,
            samples: vec![TelemetrySample {
                timestamp_ms: 1000,
                source: "stream".to_string(),
                key: key.to_string(),
                label: Some(format!("var_{}", key.trim_start_matches("stream:"))),
                value: Some(1.0),
                text: Some("1.0".to_string()),
                raw: Some(format!("bin:{}", key.trim_start_matches("stream:"))),
            }],
        }
    }

    #[test]
    fn telemetry_semantic_key_uses_default_stream_binding() {
        let snapshot = TelemetrySeriesSnapshot {
            source: "stream".to_string(),
            key: "stream:214".to_string(),
            label: Some("var_214 stream:214".to_string()),
            count: 1,
            samples: vec![TelemetrySample {
                timestamp_ms: 1000,
                source: "stream".to_string(),
                key: "stream:214".to_string(),
                label: Some("var_214".to_string()),
                value: Some(12.5),
                text: Some("12.5".to_string()),
                raw: Some("bin:214".to_string()),
            }],
        };
        assert_eq!(
            telemetry_semantic_key(&snapshot).as_deref(),
            Some("mini_gimbal_imu_yaw")
        );
        assert_eq!(telemetry_display_name(&snapshot), "mini_gimbal_imu_yaw");
        assert_eq!(
            telemetry_unit_for_name(&telemetry_display_name(&snapshot)),
            Some("deg")
        );
        let query = normalize_for_match("yaw");
        let (score, reasons) = telemetry_query_score(&snapshot, Some(&query));
        assert!(score > 0);
        assert!(reasons
            .iter()
            .any(|r| r.contains("semantic") || r.contains("match")));
    }

    #[test]
    fn telemetry_default_bindings_cover_mini_gimbal_series() {
        assert_eq!(
            default_semantic_key("stream", "stream:210"),
            Some("mini_gimbal_clock_ms")
        );
        assert_eq!(default_semantic_unit("stream", "stream:210"), Some("ms"));
        assert_eq!(
            default_semantic_key("stream", "stream:219"),
            Some("mini_gimbal_pitch_cmd_rpm")
        );
        assert_eq!(default_semantic_unit("stream", "stream:219"), Some("rpm"));
        assert_eq!(
            default_semantic_key("stream", "stream:220"),
            Some("mini_gimbal_yaw_cmd_rpm")
        );
        assert_eq!(default_semantic_unit("stream", "stream:220"), Some("rpm"));
        assert_eq!(
            default_semantic_key("stream", "stream:222"),
            Some("mini_gimbal_last_status")
        );
    }

    #[test]
    fn telemetry_query_score_prefers_axis_and_unit_matches() {
        let yaw_rpm = telemetry_stream_snapshot("stream:220");
        let yaw_angle = telemetry_stream_snapshot("stream:214");
        let pitch_rpm = telemetry_stream_snapshot("stream:219");

        let (yaw_rpm_score, yaw_rpm_reasons) = telemetry_query_score(&yaw_rpm, Some("yaw rpm"));
        let (yaw_angle_score, _) = telemetry_query_score(&yaw_angle, Some("yaw rpm"));
        let (pitch_rpm_score, _) = telemetry_query_score(&pitch_rpm, Some("yaw rpm"));

        assert!(
            yaw_rpm_score > yaw_angle_score,
            "yaw rpm should outrank yaw angle"
        );
        assert!(
            yaw_rpm_score > pitch_rpm_score,
            "yaw rpm should outrank pitch rpm"
        );
        assert!(yaw_rpm_reasons
            .iter()
            .any(|reason| reason.contains("query terms")));

        let (pitch_rpm_score, _) = telemetry_query_score(&pitch_rpm, Some("pitch rpm"));
        let (yaw_rpm_score, _) = telemetry_query_score(&yaw_rpm, Some("pitch rpm"));
        assert!(
            pitch_rpm_score > yaw_rpm_score,
            "pitch rpm should outrank yaw rpm"
        );
    }

    #[test]
    fn tuning_selector_infers_mini_gimbal_telemetry_from_expression() {
        assert_eq!(
            infer_tuning_selector("mini_gimbal_yaw_kp"),
            Some("mini_gimbal_yaw_error_deg")
        );
        assert_eq!(
            infer_tuning_selector("yaw_cmd_rpm"),
            Some("mini_gimbal_yaw_cmd_rpm")
        );
        assert_eq!(
            infer_tuning_selector("pitch_error"),
            Some("mini_gimbal_pitch_error_deg")
        );
        assert_eq!(
            infer_tuning_selector("pitch_speed_cmd"),
            Some("mini_gimbal_pitch_cmd_rpm")
        );
    }

    #[test]
    fn exact_semantic_selector_does_not_fallback_to_unrelated_fresh_stream() {
        let telemetry = crate::state::init_telemetry_history_state();
        telemetry.record_samples(vec![TelemetrySample {
            timestamp_ms: 1000,
            source: "stream".to_string(),
            key: "stream:230".to_string(),
            label: Some("var_230 stream:230".to_string()),
            value: Some(10.0),
            text: Some("10".to_string()),
            raw: Some("bin:230".to_string()),
        }]);

        assert!(resolve_telemetry_key(
            &telemetry,
            Some("stream"),
            Some("mini_gimbal_yaw_cmd_rpm"),
            None
        )
        .is_none());
    }

    #[test]
    fn exact_semantic_selector_resolves_matching_default_stream() {
        let telemetry = crate::state::init_telemetry_history_state();
        telemetry.record_samples(vec![TelemetrySample {
            timestamp_ms: 1000,
            source: "stream".to_string(),
            key: "stream:220".to_string(),
            label: Some("var_220 stream:220".to_string()),
            value: Some(42.0),
            text: Some("42".to_string()),
            raw: Some("bin:220".to_string()),
        }]);

        let resolved = resolve_telemetry_key(
            &telemetry,
            Some("stream"),
            Some("mini_gimbal_yaw_cmd_rpm"),
            None,
        )
        .expect("semantic selector should resolve stream:220");
        assert_eq!(resolved.key, "stream:220");
        assert_eq!(
            telemetry_semantic_key(&resolved).as_deref(),
            Some("mini_gimbal_yaw_cmd_rpm")
        );
    }

    #[test]
    fn default_stream_binding_covers_test_jc_driver_series() {
        assert_eq!(
            default_semantic_key("stream", "stream:230"),
            Some("test_jc_driver_state")
        );
        assert_eq!(default_semantic_unit("stream", "stream:230"), None);
        assert_eq!(
            default_semantic_key("stream", "stream:231"),
            Some("test_jc_driver_active_motor_id")
        );
        assert_eq!(
            default_semantic_key("stream", "stream:235"),
            Some("test_jc_driver_commanded_torque_nm")
        );
        assert_eq!(default_semantic_unit("stream", "stream:235"), Some("Nm"));
        assert_eq!(
            default_semantic_key("stream", "stream:236"),
            Some("test_jc_driver_commanded_speed_rpm")
        );
        assert_eq!(default_semantic_unit("stream", "stream:236"), Some("rpm"));
        assert_eq!(
            default_semantic_key("stream", "stream:240"),
            Some("test_jc_driver_speed_feedback_rpm")
        );
        assert_eq!(default_semantic_unit("stream", "stream:240"), Some("rpm"));
        assert_eq!(
            default_semantic_key("stream", "stream:242"),
            Some("test_jc_driver_drv_temp_c")
        );
        assert_eq!(default_semantic_unit("stream", "stream:242"), Some("C"));
        assert_eq!(
            default_semantic_key("stream", "stream:248"),
            Some("test_jc_driver_last_status")
        );
    }

    #[test]
    fn default_stream_profile_returns_test_jc_driver() {
        assert_eq!(default_stream_profile("stream:230"), Some("test_jc_driver"));
        assert_eq!(default_stream_profile("stream:248"), Some("test_jc_driver"));
        assert_eq!(default_stream_profile("stream:210"), Some("mini_gimbal"));
        assert_eq!(default_stream_profile("stream:999"), None);
    }

    #[test]
    fn telemetry_query_score_ranks_test_jc_driver_speed_feedback_rpm() {
        let commanded_speed = telemetry_stream_snapshot("stream:236");
        let speed_feedback = telemetry_stream_snapshot("stream:240");
        let state = telemetry_stream_snapshot("stream:230");

        // "speed feedback rpm" should rank stream:240 first
        let (fb_score, _) = telemetry_query_score(&speed_feedback, Some("speed feedback rpm"));
        let (cmd_score, _) = telemetry_query_score(&commanded_speed, Some("speed feedback rpm"));
        let (st_score, _) = telemetry_query_score(&state, Some("speed feedback rpm"));
        assert!(
            fb_score > cmd_score,
            "speed feedback rpm: stream:240 should outrank stream:236"
        );
        assert!(
            fb_score > st_score,
            "speed feedback rpm: stream:240 should outrank stream:230"
        );

        // "commanded speed rpm" should rank stream:236 first
        let (cmd_score2, _) = telemetry_query_score(&commanded_speed, Some("commanded speed rpm"));
        let (fb_score2, _) = telemetry_query_score(&speed_feedback, Some("commanded speed rpm"));
        assert!(
            cmd_score2 > fb_score2,
            "commanded speed rpm: stream:236 should outrank stream:240"
        );
    }

    #[test]
    fn telemetry_query_score_ranks_test_jc_driver_motor_id() {
        let motor_id = telemetry_stream_snapshot("stream:231");
        let state = telemetry_stream_snapshot("stream:230");
        let speed = telemetry_stream_snapshot("stream:236");

        let (id_score, _) = telemetry_query_score(&motor_id, Some("motor id"));
        let (st_score, _) = telemetry_query_score(&state, Some("motor id"));
        let (sp_score, _) = telemetry_query_score(&speed, Some("motor id"));
        assert!(
            id_score > st_score,
            "motor id: stream:231 should outrank stream:230"
        );
        assert!(
            id_score > sp_score,
            "motor id: stream:231 should outrank stream:236"
        );
    }

    #[test]
    fn telemetry_query_score_ranks_test_jc_driver_drv_temp() {
        let drv_temp = telemetry_stream_snapshot("stream:242");
        let mot_temp = telemetry_stream_snapshot("stream:243");
        let state = telemetry_stream_snapshot("stream:230");

        // "drv temp" should rank stream:242 first
        let (drv_score, _) = telemetry_query_score(&drv_temp, Some("drv temp"));
        let (mot_score, _) = telemetry_query_score(&mot_temp, Some("drv temp"));
        let (st_score, _) = telemetry_query_score(&state, Some("drv temp"));
        assert!(
            drv_score > mot_score,
            "drv temp: stream:242 should outrank stream:243"
        );
        assert!(
            drv_score > st_score,
            "drv temp: stream:242 should outrank stream:230"
        );

        // "driver temperature" should also rank stream:242 first
        let (drv_score2, _) = telemetry_query_score(&drv_temp, Some("driver temperature"));
        let (mot_score2, _) = telemetry_query_score(&mot_temp, Some("driver temperature"));
        assert!(
            drv_score2 > mot_score2,
            "driver temperature: stream:242 should outrank stream:243"
        );
    }

    #[test]
    fn exact_semantic_selector_resolves_test_jc_driver_speed_feedback_rpm() {
        let telemetry = crate::state::init_telemetry_history_state();
        telemetry.record_samples(vec![TelemetrySample {
            timestamp_ms: 1000,
            source: "stream".to_string(),
            key: "stream:240".to_string(),
            label: Some("var_240 stream:240".to_string()),
            value: Some(1500.0),
            text: Some("1500".to_string()),
            raw: Some("bin:240".to_string()),
        }]);

        let resolved = resolve_telemetry_key(
            &telemetry,
            Some("stream"),
            Some("test_jc_driver_speed_feedback_rpm"),
            None,
        )
        .expect("semantic selector should resolve stream:240");
        assert_eq!(resolved.key, "stream:240");
        assert_eq!(
            telemetry_semantic_key(&resolved).as_deref(),
            Some("test_jc_driver_speed_feedback_rpm")
        );
    }

    #[test]
    fn exact_mini_gimbal_selector_does_not_resolve_to_test_jc_driver_streams() {
        let telemetry = crate::state::init_telemetry_history_state();
        // Only test_jc_driver streams active (230..248)
        for id in 230u32..=248 {
            telemetry.record_samples(vec![TelemetrySample {
                timestamp_ms: 1000,
                source: "stream".to_string(),
                key: format!("stream:{}", id),
                label: Some(format!("var_{} stream:{}", id, id)),
                value: Some(1.0),
                text: Some("1".to_string()),
                raw: Some(format!("bin:{}", id)),
            }]);
        }

        // mini_gimbal_yaw_cmd_rpm must NOT resolve to any test_jc_driver stream
        assert!(resolve_telemetry_key(
            &telemetry,
            Some("stream"),
            Some("mini_gimbal_yaw_cmd_rpm"),
            None
        )
        .is_none());
    }

    #[test]
    fn tuning_metrics_reports_basic_step_response() {
        let samples: Vec<TelemetrySample> = [0.0, 4.0, 8.0, 11.0, 10.2, 10.0]
            .into_iter()
            .enumerate()
            .map(|(i, value)| TelemetrySample {
                timestamp_ms: (i as u128) * 100,
                source: "stream".to_string(),
                key: "stream:214".to_string(),
                label: Some("mini_gimbal_imu_yaw".to_string()),
                value: Some(value),
                text: Some(value.to_string()),
                raw: None,
            })
            .collect();
        let metrics = tuning_metrics(&samples, Some(10.0));
        assert_eq!(metrics["usable"], true);
        assert_eq!(metrics["sampleCount"], 6);
        assert_eq!(metrics["responseTimeMs"], 400);
        assert!(metrics["overshoot"].as_f64().unwrap() >= 1.0);
        assert_eq!(metrics["oscillationTrend"], "stable_or_settling");
    }

    #[test]
    fn is_valid_breakpoint_id_accepts_digits() {
        assert!(is_valid_breakpoint_id("1"));
    }

    #[test]
    fn is_valid_breakpoint_id_accepts_dotted() {
        assert!(is_valid_breakpoint_id("1.2"));
    }

    #[test]
    fn is_valid_breakpoint_id_rejects_empty() {
        assert!(!is_valid_breakpoint_id(""));
    }

    #[test]
    fn is_valid_breakpoint_id_rejects_trailing_dot() {
        assert!(!is_valid_breakpoint_id("1."));
    }

    #[test]
    fn is_valid_breakpoint_id_rejects_alpha() {
        assert!(!is_valid_breakpoint_id("abc"));
    }

    // build_recommendations

    use crate::state::{
        DebugInspectorStateSnapshot, InspectorBreakpointInfo, InspectorSourceLocation,
        InspectorTargetSummary, InspectorTimelineEntry, InspectorVariableInfo,
        InspectorVariableSample,
    };

    fn make_snapshot(
        gdb_running: bool,
        target_state: &str,
        connected: bool,
        has_source_location: bool,
        recent_errors: Vec<(String, String)>,
    ) -> DebugInspectorStateSnapshot {
        let timeline: Vec<InspectorTimelineEntry> = recent_errors
            .into_iter()
            .enumerate()
            .map(|(i, (tool, summary))| InspectorTimelineEntry {
                id: i as u64,
                timestamp_ms: 1000 + i as u128,
                event_type: "mcp_tool_call".to_string(),
                tool_name: tool,
                summary,
                detail: None,
                success: false,
                file: None,
                line: None,
            })
            .collect();

        DebugInspectorStateSnapshot {
            target: InspectorTargetSummary {
                gdb_running,
                target_state: target_state.to_string(),
                connected,
                pc: Some("0x08001000".to_string()),
                current_function: Some("main".to_string()),
                current_file: Some("main.c".to_string()),
                current_line: Some(42),
                stop_reason: Some("breakpoint-hit".to_string()),
                elf_path: Some("/path/to/elf".to_string()),
            },
            breakpoints: Vec::new(),
            variables: Vec::new(),
            timeline,
            current_source_location: if has_source_location {
                Some(InspectorSourceLocation {
                    file: "main.c".to_string(),
                    line: 42,
                    function: Some("main".to_string()),
                    pc: Some("0x08001000".to_string()),
                    updated_at_ms: 1000,
                })
            } else {
                None
            },
            generated_at_ms: 2000,
        }
    }

    #[test]
    fn recommendations_gdb_not_running() {
        let snapshot = make_snapshot(false, "unknown", false, false, vec![]);
        let rec = build_recommendations(&snapshot, "GDB not running");
        assert_eq!(rec["mcpReady"], false);
        assert_eq!(rec["gdbRunning"], false);
        assert_eq!(rec["recommendedTool"], "get_gdb_status");
        assert!(rec["recommendedAction"]
            .as_str()
            .unwrap()
            .contains("not running"));
    }

    #[test]
    fn recommendations_not_connected() {
        let snapshot = make_snapshot(true, "unknown", false, false, vec![]);
        let rec = build_recommendations(&snapshot, "stopped");
        assert_eq!(rec["mcpReady"], false);
        assert_eq!(rec["gdbRunning"], true);
        assert_eq!(rec["recommendedTool"], "get_openocd_status");
        assert!(rec["recommendedAction"]
            .as_str()
            .unwrap()
            .contains("not connected"));
    }

    #[test]
    fn recommendations_target_running() {
        let snapshot = make_snapshot(true, "running", true, false, vec![]);
        let rec = build_recommendations(&snapshot, "target running");
        assert_eq!(rec["mcpReady"], true);
        assert_eq!(rec["targetState"], "running");
        assert_eq!(rec["recommendedTool"], "telemetry_find_series");
        assert_eq!(rec["considerTargetInterrupt"], true);
        assert!(rec["recommendedAction"]
            .as_str()
            .unwrap()
            .contains("async event"));
    }

    #[test]
    fn recommendations_target_stopped_with_source() {
        let snapshot = make_snapshot(true, "stopped", true, true, vec![]);
        let rec = build_recommendations(&snapshot, "stopped at main:42");
        assert_eq!(rec["mcpReady"], true);
        assert_eq!(rec["targetState"], "stopped");
        assert_eq!(rec["recommendedTool"], "gdb_evaluate_expressions");
        assert!(rec["recommendedAction"]
            .as_str()
            .unwrap()
            .contains("stopped"));
    }

    #[test]
    fn recommendations_target_stopped_no_source() {
        let snapshot = make_snapshot(true, "stopped", true, false, vec![]);
        let rec = build_recommendations(&snapshot, "stopped at 0x08001000");
        assert_eq!(rec["recommendedTool"], "debug_get_source_context");
    }

    #[test]
    fn recommendations_with_recent_errors() {
        let errors = vec![
            (
                "gdb_evaluate_expression".to_string(),
                "FAIL gdb_evaluate_expression foo: timeout".to_string(),
            ),
            (
                "target_interrupt".to_string(),
                "FAIL target_interrupt: no response".to_string(),
            ),
        ];
        let snapshot = make_snapshot(true, "stopped", true, true, errors);
        let rec = build_recommendations(&snapshot, "stopped at main:42");
        let recent_errors = rec["recentErrors"].as_array().unwrap();
        assert_eq!(recent_errors.len(), 2);
        // Timeline is iterated in reverse (most recent first)
        assert_eq!(recent_errors[0]["toolName"], "target_interrupt");
        assert_eq!(recent_errors[1]["toolName"], "gdb_evaluate_expression");
    }

    #[test]
    fn recommendations_errors_limited_to_five() {
        let errors: Vec<(String, String)> = (0..10)
            .map(|i| (format!("tool_{}", i), format!("error {}", i)))
            .collect();
        let snapshot = make_snapshot(true, "stopped", true, true, errors);
        let rec = build_recommendations(&snapshot, "stopped at main:42");
        let recent_errors = rec["recentErrors"].as_array().unwrap();
        assert_eq!(recent_errors.len(), 5);
    }

    #[test]
    fn debug_position_summary_prefers_function_and_line() {
        let snapshot = make_snapshot(true, "stopped", true, true, vec![]);
        assert_eq!(debug_position_summary(&snapshot), "stopped at main:42");
    }

    #[test]
    fn debug_session_report_contains_core_sections() {
        let mut snapshot = make_snapshot(true, "stopped", true, true, vec![]);
        snapshot.breakpoints.push(InspectorBreakpointInfo {
            id: "1".to_string(),
            bp_type: "breakpoint".to_string(),
            enabled: true,
            address: Some("0x08001000".to_string()),
            function: Some("main".to_string()),
            file: Some("main.c".to_string()),
            line: Some(42),
            condition: None,
            hit_count: 3,
        });
        snapshot.variables.push(InspectorVariableInfo {
            expression: "uwTick".to_string(),
            value: Some("123".to_string()),
            error: None,
            last_update_ms: 3000,
            history: vec![InspectorVariableSample {
                timestamp_ms: 3000,
                value: Some("123".to_string()),
                error: None,
            }],
        });

        let report = debug_session_report_markdown(&snapshot);
        assert!(report.contains("# OctoLink Debug Session Report"));
        assert!(report.contains("## Breakpoints"));
        assert!(report.contains("main.c:42"));
        assert!(report.contains("uwTick"));
        assert!(report.contains("## Timeline"));
    }

    #[test]
    fn debug_inspector_variable_history_is_capped() {
        let inspector = crate::state::init_debug_inspector_state();
        for i in 0..130 {
            inspector.upsert_variable("counter", Some(i.to_string()), None);
        }

        let snapshot = inspector.snapshot();
        let variable = snapshot
            .variables
            .iter()
            .find(|v| v.expression == "counter")
            .expect("counter variable should be present");
        assert_eq!(variable.history.len(), 120);
        assert_eq!(variable.value.as_deref(), Some("129"));
        assert_eq!(
            variable.history.first().unwrap().value.as_deref(),
            Some("10")
        );
        assert_eq!(
            variable.history.last().unwrap().value.as_deref(),
            Some("129")
        );
    }

    #[test]
    fn debug_authorization_covers_state_changing_tools() {
        let no_args = json!({});
        assert_eq!(
            required_debug_authorization("firmware_flash", &no_args),
            Some("allow_flash")
        );
        assert_eq!(
            required_debug_authorization("debug_recover_stack", &no_args),
            Some("allow_reset")
        );
        assert_eq!(
            required_debug_authorization("target_continue", &no_args),
            Some("allow_halt")
        );
        assert_eq!(
            required_debug_authorization("gdb_read_expressions_safe", &no_args),
            Some("allow_halt")
        );
        assert_eq!(
            required_debug_authorization(
                "gdb_read_expressions_safe",
                &json!({ "haltIfRunning": false })
            ),
            None
        );
        assert_eq!(
            required_debug_authorization("debug_preflight", &no_args),
            None
        );
    }

    #[test]
    fn raw_mi_is_a_positive_read_only_allowlist() {
        assert!(is_mi_command_safe("-stack-info-frame").is_ok());
        assert!(is_mi_command_safe("-thread-info").is_ok());
        for command in [
            "-exec-continue",
            "-exec-interrupt",
            "-data-write-memory-bytes 0x20000000 00",
            "-interpreter-exec console \"set var x=1\"",
            "-data-evaluate-expression \"x=1\"",
            "-stack-info-frame\n-exec-continue",
        ] {
            assert!(is_mi_command_safe(command).is_err(), "{command}");
        }
    }

    #[test]
    fn raw_mi_schema_examples_match_the_allowlist() {
        let tool = tool_definitions()
            .into_iter()
            .find(|tool| tool.name == "gdb_send_mi_command")
            .expect("raw MI tool should be advertised");
        let description = tool.input_schema["properties"]["command"]["description"]
            .as_str()
            .expect("command description should be text");
        assert!(description.contains("-thread-info"));
        assert!(!description.contains("-data-evaluate-expression"));
        assert!(!description.contains("-interpreter-exec"));
    }

    #[test]
    fn tuning_numeric_evidence_gate_rejects_empty_or_text_only_windows() {
        assert!(!telemetry_window_has_numeric_samples(&[]));
        let text_only = TelemetrySample {
            timestamp_ms: 1,
            source: "stream".to_string(),
            key: "status".to_string(),
            label: None,
            value: None,
            text: Some("ok".to_string()),
            raw: Some("ok".to_string()),
        };
        assert!(!telemetry_window_has_numeric_samples(&[text_only]));
        let numeric = TelemetrySample {
            timestamp_ms: 2,
            source: "stream".to_string(),
            key: "speed".to_string(),
            label: None,
            value: Some(12.0),
            text: Some("12".to_string()),
            raw: None,
        };
        assert!(telemetry_window_has_numeric_samples(&[numeric]));
    }

    #[test]
    fn expected_confirm_rejection_is_not_a_runtime_error() {
        let event = InspectorTimelineEntry {
            id: 1,
            timestamp_ms: 1,
            event_type: "mcp_tool_call".to_string(),
            tool_name: "target_continue".to_string(),
            summary: "FAIL target_continue".to_string(),
            detail: Some("This operation requires \"confirm\": true in arguments.".to_string()),
            success: false,
            file: None,
            line: None,
        };
        assert!(is_expected_confirmation_rejection(&event));
    }

    #[test]
    fn gdb_channel_classification_covers_raw_and_target_tools() {
        assert!(uses_gdb_state_channel("gdb_send_mi_command"));
        assert!(uses_gdb_state_channel("target_continue"));
        assert!(uses_gdb_state_channel("read_memory_bytes"));
        assert!(!uses_gdb_state_channel("serial_write"));
    }

    #[test]
    fn control_plane_tools_are_advertised() {
        let names: std::collections::HashSet<String> = tool_definitions()
            .into_iter()
            .map(|tool| tool.name)
            .collect();
        for expected in [
            "workspace_get_active_config",
            "debug_preflight",
            "debug_session_takeover",
            "release_debug_lease",
            "debug_recover_stack",
            "firmware_flash",
            "debug_job_get",
            "telemetry_configure_watch_set",
            "telemetry_watch_set_status",
            "telemetry_capture_export",
        ] {
            assert!(names.contains(expected), "missing MCP tool {expected}");
        }
    }
}
