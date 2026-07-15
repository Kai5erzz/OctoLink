use tauri::State;

use crate::state::{TelemetryHistoryState, TelemetrySample, TelemetrySeriesSnapshot};
use crate::types::{TelemetryRecordInput, TelemetryRecordResult};
use crate::utils::time::timestamp_ms;

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TelemetryHistorySnapshotRequest {
    pub source: Option<String>,
    pub key: Option<String>,
    pub time_window_ms: Option<u64>,
    pub since_ms: Option<u128>,
    pub limit_per_series: Option<usize>,
    pub max_series: Option<usize>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TelemetryHistorySnapshotResult {
    pub generated_at_ms: u128,
    pub series: Vec<TelemetrySeriesSnapshot>,
}

#[tauri::command]
pub fn record_telemetry_samples(
    samples: Vec<TelemetryRecordInput>,
    state: State<'_, TelemetryHistoryState>,
) -> Result<TelemetryRecordResult, String> {
    if samples.len() > 1024 {
        return Err("Too many telemetry samples in one batch (max 1024)".to_string());
    }

    let mut normalized = Vec::with_capacity(samples.len());
    for sample in samples {
        let source = sample.source.trim();
        let key = sample.key.trim();
        if source.is_empty() || key.is_empty() {
            continue;
        }
        if source.len() > 32 || key.len() > 256 {
            continue;
        }
        normalized.push(TelemetrySample {
            timestamp_ms: sample.timestamp_ms.unwrap_or_else(timestamp_ms),
            source: source.to_string(),
            key: key.to_string(),
            label: sample.label.filter(|s| !s.is_empty()),
            value: sample.value.filter(|v| v.is_finite()),
            text: sample.text.filter(|s| !s.is_empty()),
            raw: sample.raw.filter(|s| !s.is_empty()),
        });
    }

    let recorded = state.record_samples(normalized);
    Ok(TelemetryRecordResult { recorded })
}

#[tauri::command]
pub fn get_telemetry_history_snapshot(
    request: TelemetryHistorySnapshotRequest,
    state: State<'_, TelemetryHistoryState>,
) -> Result<TelemetryHistorySnapshotResult, String> {
    let generated_at_ms = timestamp_ms();
    let since_ms = request.since_ms.or_else(|| {
        request
            .time_window_ms
            .map(|window| generated_at_ms.saturating_sub(window as u128))
    });
    let limit_per_series = request.limit_per_series.unwrap_or(600).clamp(1, 5000);
    let max_series = request.max_series.unwrap_or(160).clamp(1, 512);
    let mut series = state.get_history(
        request.source.as_deref().filter(|s| !s.trim().is_empty()),
        request.key.as_deref().filter(|s| !s.trim().is_empty()),
        since_ms,
        limit_per_series,
    );
    series.sort_by(|a, b| {
        let at = a.samples.last().map(|s| s.timestamp_ms).unwrap_or(0);
        let bt = b.samples.last().map(|s| s.timestamp_ms).unwrap_or(0);
        bt.cmp(&at)
            .then(a.source.cmp(&b.source))
            .then(a.key.cmp(&b.key))
    });
    series.truncate(max_series);
    Ok(TelemetryHistorySnapshotResult {
        generated_at_ms,
        series,
    })
}
