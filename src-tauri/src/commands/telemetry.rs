use tauri::State;

use crate::state::{TelemetryHistoryState, TelemetrySample};
use crate::types::{TelemetryRecordInput, TelemetryRecordResult};
use crate::utils::time::timestamp_ms;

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
