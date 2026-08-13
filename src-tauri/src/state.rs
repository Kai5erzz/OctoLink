use std::collections::{HashMap, VecDeque};
use std::fs::File;
use std::path::PathBuf;
use std::process::{Child, ChildStdin};
use std::sync::atomic::{AtomicBool, AtomicU64};
use std::sync::{Arc, Mutex};

use serde::Serialize;

use crate::session_control::EffectiveOpenOcdConfig;
use crate::types::{GdbConfig, OfflineSymbolIndexerStatus, OpenOcdConfig};

// ── Debug Inspector State ─────────────────────────────────────────────────

const MAX_TIMELINE_EVENTS: usize = 100;
const MAX_VARIABLES: usize = 100;
const MAX_VARIABLE_HISTORY: usize = 120;
const MAX_TELEMETRY_SERIES: usize = 512;
const MAX_TELEMETRY_SAMPLES_PER_SERIES: usize = 5000;
const MAX_TELEMETRY_CAPTURE_SAMPLES: usize = 20000;
const MAX_TELEMETRY_CAPTURES: usize = 100;
const TELEMETRY_CAPTURE_PRUNE_CHUNK: usize = 1024;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectorTargetSummary {
    pub gdb_running: bool,
    pub target_state: String,
    pub connected: bool,
    pub pc: Option<String>,
    pub current_function: Option<String>,
    pub current_file: Option<String>,
    pub current_line: Option<u32>,
    pub stop_reason: Option<String>,
    pub elf_path: Option<String>,
}

impl Default for InspectorTargetSummary {
    fn default() -> Self {
        Self {
            gdb_running: false,
            target_state: "unknown".to_string(),
            connected: false,
            pc: None,
            current_function: None,
            current_file: None,
            current_line: None,
            stop_reason: None,
            elf_path: None,
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectorBreakpointInfo {
    pub id: String,
    #[serde(rename = "type")]
    pub bp_type: String,
    pub enabled: bool,
    pub address: Option<String>,
    pub function: Option<String>,
    pub file: Option<String>,
    pub line: Option<u32>,
    pub condition: Option<String>,
    pub hit_count: u32,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectorVariableSample {
    pub timestamp_ms: u128,
    pub value: Option<String>,
    pub error: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectorVariableInfo {
    pub expression: String,
    pub value: Option<String>,
    pub error: Option<String>,
    pub last_update_ms: u128,
    #[serde(skip_serializing)]
    pub history: Vec<InspectorVariableSample>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectorTimelineEntry {
    pub id: u64,
    pub timestamp_ms: u128,
    pub event_type: String,
    pub tool_name: String,
    pub summary: String,
    pub detail: Option<String>,
    pub success: bool,
    pub file: Option<String>,
    pub line: Option<u32>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectorSourceLocation {
    pub file: String,
    pub line: u32,
    pub function: Option<String>,
    pub pc: Option<String>,
    pub updated_at_ms: u128,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DebugInspectorStateSnapshot {
    pub target: InspectorTargetSummary,
    pub breakpoints: Vec<InspectorBreakpointInfo>,
    pub variables: Vec<InspectorVariableInfo>,
    pub timeline: Vec<InspectorTimelineEntry>,
    pub current_source_location: Option<InspectorSourceLocation>,
    pub generated_at_ms: u128,
}

pub struct DebugInspectorState {
    pub timeline: Mutex<Vec<InspectorTimelineEntry>>,
    pub breakpoints: Mutex<Vec<InspectorBreakpointInfo>>,
    pub variables: Mutex<Vec<InspectorVariableInfo>>,
    pub target_summary: Mutex<InspectorTargetSummary>,
    pub current_source_location: Mutex<Option<InspectorSourceLocation>>,
    pub next_event_id: Mutex<u64>,
    /// Tracks the last stop reason that was already recorded as a timeline event.
    /// Used to detect new breakpoint-hit events from async *stopped records.
    pub last_recorded_stop_reason: Mutex<Option<String>>,
}

impl DebugInspectorState {
    pub fn record_event(
        &self,
        event_type: &str,
        tool_name: &str,
        summary: &str,
        detail: Option<String>,
        success: bool,
        file: Option<String>,
        line: Option<u32>,
    ) {
        let id = {
            let mut nid = self.next_event_id.lock().unwrap_or_else(|e| e.into_inner());
            let id = *nid;
            *nid += 1;
            id
        };
        let entry = InspectorTimelineEntry {
            id,
            timestamp_ms: crate::utils::time::timestamp_ms(),
            event_type: event_type.to_string(),
            tool_name: tool_name.to_string(),
            summary: summary.to_string(),
            detail,
            success,
            file,
            line,
        };
        let mut timeline = self.timeline.lock().unwrap_or_else(|e| e.into_inner());
        timeline.push(entry);
        // Enforce cap: drop oldest events
        if timeline.len() > MAX_TIMELINE_EVENTS {
            let drain_count = timeline.len() - MAX_TIMELINE_EVENTS;
            timeline.drain(0..drain_count);
        }
    }

    pub fn update_breakpoints(&self, bps: Vec<InspectorBreakpointInfo>) {
        let mut bp = self.breakpoints.lock().unwrap_or_else(|e| e.into_inner());
        *bp = bps;
    }

    pub fn upsert_variable(&self, expression: &str, value: Option<String>, error: Option<String>) {
        let mut vars = self.variables.lock().unwrap_or_else(|e| e.into_inner());
        let now = crate::utils::time::timestamp_ms();
        if let Some(existing) = vars.iter_mut().find(|v| v.expression == expression) {
            existing.value = value;
            existing.error = error;
            existing.last_update_ms = now;
            existing.history.push(InspectorVariableSample {
                timestamp_ms: now,
                value: existing.value.clone(),
                error: existing.error.clone(),
            });
            if existing.history.len() > MAX_VARIABLE_HISTORY {
                let drain_count = existing.history.len() - MAX_VARIABLE_HISTORY;
                existing.history.drain(0..drain_count);
            }
        } else {
            if vars.len() >= MAX_VARIABLES {
                vars.remove(0);
            }
            let history = vec![InspectorVariableSample {
                timestamp_ms: now,
                value: value.clone(),
                error: error.clone(),
            }];
            vars.push(InspectorVariableInfo {
                expression: expression.to_string(),
                value,
                error,
                last_update_ms: now,
                history,
            });
        }
    }

    pub fn update_target_summary(&self, summary: InspectorTargetSummary) {
        let mut ts = self
            .target_summary
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        *ts = summary;
    }

    pub fn update_source_location(
        &self,
        file: &str,
        line: u32,
        function: Option<String>,
        pc: Option<String>,
    ) {
        let mut loc = self
            .current_source_location
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        *loc = Some(InspectorSourceLocation {
            file: file.to_string(),
            line,
            function,
            pc,
            updated_at_ms: crate::utils::time::timestamp_ms(),
        });
    }

    pub fn snapshot(&self) -> DebugInspectorStateSnapshot {
        let target = self
            .target_summary
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let breakpoints = self
            .breakpoints
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let variables = self
            .variables
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let timeline = self
            .timeline
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let current_source_location = self
            .current_source_location
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        DebugInspectorStateSnapshot {
            target,
            breakpoints,
            variables,
            timeline,
            current_source_location,
            generated_at_ms: crate::utils::time::timestamp_ms(),
        }
    }

    pub fn clear_timeline(&self) {
        let mut timeline = self.timeline.lock().unwrap_or_else(|e| e.into_inner());
        timeline.clear();
    }
}

pub fn init_debug_inspector_state() -> DebugInspectorState {
    DebugInspectorState {
        timeline: Mutex::new(Vec::new()),
        breakpoints: Mutex::new(Vec::new()),
        variables: Mutex::new(Vec::new()),
        target_summary: Mutex::new(InspectorTargetSummary::default()),
        current_source_location: Mutex::new(None),
        next_event_id: Mutex::new(1),
        last_recorded_stop_reason: Mutex::new(None),
    }
}

// ── Agent telemetry history ────────────────────────────────────────────────

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TelemetrySample {
    pub timestamp_ms: u128,
    pub source: String,
    pub key: String,
    pub label: Option<String>,
    pub value: Option<f64>,
    pub text: Option<String>,
    pub raw: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TelemetrySeriesSnapshot {
    pub source: String,
    pub key: String,
    pub label: Option<String>,
    pub count: usize,
    pub samples: Vec<TelemetrySample>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TelemetryCaptureSession {
    pub id: String,
    pub name: Option<String>,
    pub source: Option<String>,
    pub key: Option<String>,
    pub start_condition: Option<String>,
    pub stop_condition: Option<String>,
    pub max_duration_ms: Option<u64>,
    pub status: String,
    pub created_at_ms: u128,
    pub started_at_ms: Option<u128>,
    pub stopped_at_ms: Option<u128>,
    pub stop_reason: Option<String>,
    pub sample_count: usize,
    pub samples: Vec<TelemetrySample>,
}

#[derive(Clone)]
pub struct TelemetryHistoryState {
    pub series: Arc<Mutex<HashMap<String, VecDeque<TelemetrySample>>>>,
    pub captures: Arc<Mutex<HashMap<String, TelemetryCaptureSession>>>,
    pub next_capture_id: Arc<Mutex<u64>>,
}

fn telemetry_series_id(source: &str, key: &str) -> String {
    format!("{}:{}", source, key)
}

fn telemetry_sample_matches(
    sample: &TelemetrySample,
    source: Option<&str>,
    key: Option<&str>,
) -> bool {
    source.map(|s| sample.source == s).unwrap_or(true)
        && key.map(|k| sample.key == k).unwrap_or(true)
}

fn telemetry_condition_matches(sample: &TelemetrySample, condition: &str) -> bool {
    let Some(value) = sample.value else {
        return false;
    };
    let condition = condition.trim();
    if condition.is_empty() {
        return true;
    }
    for op in [">=", "<=", "==", "!=", ">", "<"] {
        if let Some((left, right)) = condition.split_once(op) {
            let left = left.trim();
            if left != "value" && left != "v" {
                return false;
            }
            let Ok(target) = right.trim().parse::<f64>() else {
                return false;
            };
            return match op {
                ">=" => value >= target,
                "<=" => value <= target,
                "==" => {
                    let diff = (value - target).abs();
                    diff < 1e-6 || diff < 1e-4 * target.abs()
                }
                "!=" => {
                    let diff = (value - target).abs();
                    !(diff < 1e-6 || diff < 1e-4 * target.abs())
                }
                ">" => value > target,
                "<" => value < target,
                _ => false,
            };
        }
    }
    false
}

fn telemetry_samples_equal(a: &TelemetrySample, b: &TelemetrySample) -> bool {
    a.timestamp_ms == b.timestamp_ms
        && a.source == b.source
        && a.key == b.key
        && a.label == b.label
        && a.value == b.value
        && a.text == b.text
        && a.raw == b.raw
}

impl TelemetryHistoryState {
    pub fn record_samples(&self, samples: Vec<TelemetrySample>) -> usize {
        let mut recorded = 0usize;
        let mut accepted_samples: Vec<TelemetrySample> = Vec::new();
        {
            let mut series = self.series.lock().unwrap_or_else(|e| e.into_inner());
            for sample in samples {
                let id = telemetry_series_id(&sample.source, &sample.key);
                if !series.contains_key(&id) && series.len() >= MAX_TELEMETRY_SERIES {
                    if let Some(first_key) = series.keys().next().cloned() {
                        series.remove(&first_key);
                    }
                }
                let bucket = series.entry(id).or_default();
                if bucket
                    .back()
                    .map(|last| telemetry_samples_equal(last, &sample))
                    .unwrap_or(false)
                {
                    continue;
                }
                bucket.push_back(sample.clone());
                while bucket.len() > MAX_TELEMETRY_SAMPLES_PER_SERIES {
                    bucket.pop_front();
                }
                accepted_samples.push(sample);
                recorded += 1;
            }
        }

        let mut captures = self.captures.lock().unwrap_or_else(|e| e.into_inner());
        for sample in accepted_samples {
            for capture in captures.values_mut() {
                if capture.status == "stopped" {
                    continue;
                }
                if !telemetry_sample_matches(
                    &sample,
                    capture.source.as_deref(),
                    capture.key.as_deref(),
                ) {
                    continue;
                }
                if capture.status == "waiting" {
                    let should_start = capture
                        .start_condition
                        .as_deref()
                        .map(|cond| telemetry_condition_matches(&sample, cond))
                        .unwrap_or(true);
                    if !should_start {
                        continue;
                    }
                    capture.status = "recording".to_string();
                    capture.started_at_ms = Some(sample.timestamp_ms);
                }
                if capture.status == "recording" {
                    capture.samples.push(sample.clone());
                    if capture.samples.len() > MAX_TELEMETRY_CAPTURE_SAMPLES {
                        let prune_count = TELEMETRY_CAPTURE_PRUNE_CHUNK
                            .min(capture.samples.len().saturating_sub(1));
                        capture.samples.drain(..prune_count);
                    }
                    capture.sample_count = capture.samples.len();
                    if capture
                        .stop_condition
                        .as_deref()
                        .map(|cond| telemetry_condition_matches(&sample, cond))
                        .unwrap_or(false)
                    {
                        capture.status = "stopped".to_string();
                        capture.stopped_at_ms = Some(sample.timestamp_ms);
                        capture.stop_reason = Some("stopCondition".to_string());
                    } else if capture
                        .max_duration_ms
                        .zip(capture.started_at_ms)
                        .map(|(max_duration_ms, started_at_ms)| {
                            sample.timestamp_ms.saturating_sub(started_at_ms)
                                >= max_duration_ms as u128
                        })
                        .unwrap_or(false)
                    {
                        capture.status = "stopped".to_string();
                        capture.stopped_at_ms = Some(sample.timestamp_ms);
                        capture.stop_reason = Some("maxDurationMs".to_string());
                    }
                }
            }
        }
        recorded
    }

    pub fn get_history(
        &self,
        source: Option<&str>,
        key: Option<&str>,
        since_ms: Option<u128>,
        limit_per_series: usize,
    ) -> Vec<TelemetrySeriesSnapshot> {
        let series = self.series.lock().unwrap_or_else(|e| e.into_inner());
        let mut out = Vec::new();
        for bucket in series.values() {
            let Some(first) = bucket.front() else {
                continue;
            };
            if !telemetry_sample_matches(first, source, key) {
                continue;
            }
            let mut samples: Vec<TelemetrySample> = bucket
                .iter()
                .filter(|sample| {
                    since_ms
                        .map(|since| sample.timestamp_ms >= since)
                        .unwrap_or(true)
                })
                .rev()
                .take(limit_per_series)
                .cloned()
                .collect();
            samples.reverse();
            if samples.is_empty() {
                continue;
            }
            out.push(TelemetrySeriesSnapshot {
                source: first.source.clone(),
                key: first.key.clone(),
                label: first.label.clone(),
                count: samples.len(),
                samples,
            });
        }
        out.sort_by(|a, b| a.source.cmp(&b.source).then(a.key.cmp(&b.key)));
        out
    }

    pub fn start_capture(
        &self,
        name: Option<String>,
        source: Option<String>,
        key: Option<String>,
        start_condition: Option<String>,
        stop_condition: Option<String>,
        max_duration_ms: Option<u64>,
    ) -> Result<TelemetryCaptureSession, String> {
        let id = {
            let mut next = self
                .next_capture_id
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let id = format!("cap-{}", *next);
            *next += 1;
            id
        };
        let session = TelemetryCaptureSession {
            id: id.clone(),
            name,
            source,
            key,
            start_condition,
            stop_condition,
            max_duration_ms,
            status: "waiting".to_string(),
            created_at_ms: crate::utils::time::timestamp_ms(),
            started_at_ms: None,
            stopped_at_ms: None,
            stop_reason: None,
            sample_count: 0,
            samples: Vec::new(),
        };
        let mut captures = self.captures.lock().unwrap_or_else(|e| e.into_inner());
        if captures.len() >= MAX_TELEMETRY_CAPTURES {
            let mut stopped: Vec<(u128, String)> = captures
                .values()
                .filter(|capture| capture.status == "stopped")
                .map(|capture| {
                    (
                        capture.stopped_at_ms.unwrap_or(capture.created_at_ms),
                        capture.id.clone(),
                    )
                })
                .collect();
            stopped.sort_by_key(|(stopped_at_ms, _)| *stopped_at_ms);
            let remove_count = captures.len() + 1 - MAX_TELEMETRY_CAPTURES;
            for (_, capture_id) in stopped.into_iter().take(remove_count) {
                captures.remove(&capture_id);
            }
        }
        if captures.len() >= MAX_TELEMETRY_CAPTURES {
            return Err(format!(
                "Telemetry capture limit ({MAX_TELEMETRY_CAPTURES}) reached with no stopped session available to prune. Stop an active capture before creating another."
            ));
        }
        captures.insert(id, session.clone());
        Ok(session)
    }

    pub fn get_capture(&self, id: &str) -> Option<TelemetryCaptureSession> {
        self.captures
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(id)
            .cloned()
    }

    pub fn list_captures(&self) -> Vec<TelemetryCaptureSession> {
        let mut captures: Vec<TelemetryCaptureSession> = self
            .captures
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .values()
            .cloned()
            .collect();
        captures.sort_by_key(|capture| capture.created_at_ms);
        captures
    }

    pub fn stop_capture(&self, id: &str, reason: &str) -> Option<TelemetryCaptureSession> {
        let mut captures = self.captures.lock().unwrap_or_else(|e| e.into_inner());
        let capture = captures.get_mut(id)?;
        if capture.status != "stopped" {
            capture.status = "stopped".to_string();
            capture.stopped_at_ms = Some(crate::utils::time::timestamp_ms());
            capture.stop_reason = Some(reason.to_string());
        }
        Some(capture.clone())
    }
}

pub fn init_telemetry_history_state() -> TelemetryHistoryState {
    TelemetryHistoryState {
        series: Arc::new(Mutex::new(HashMap::new())),
        captures: Arc::new(Mutex::new(HashMap::new())),
        next_capture_id: Arc::new(Mutex::new(1)),
    }
}

pub struct OpenOcdProcessState {
    pub child: Mutex<Option<Child>>,
    pub last_exit_code: Mutex<Option<i32>>,
    pub last_config: Mutex<Option<OpenOcdConfig>>,
    pub last_executable: Mutex<Option<String>>,
    pub last_args: Mutex<Vec<String>>,
    pub last_effective_config: Mutex<Option<EffectiveOpenOcdConfig>>,
    pub last_started_at_ms: Mutex<Option<u128>>,
    pub gdb_server_ready: Arc<Mutex<bool>>,
    pub telnet_server_ready: Arc<Mutex<bool>>,
    pub tcl_server_ready: Arc<Mutex<bool>>,
    pub target_ready: Arc<Mutex<bool>>,
    pub target_info: Arc<Mutex<Option<String>>>,
    pub dpidr: Arc<Mutex<Option<String>>>,
    pub last_error: Arc<Mutex<Option<String>>>,
}

pub type PendingResponses = Arc<Mutex<HashMap<u64, String>>>;
pub type PendingAccumulators = Arc<Mutex<HashMap<u64, Vec<String>>>>;

pub struct GdbProcessState {
    pub child: Mutex<Option<Child>>,
    pub stdin: Mutex<Option<ChildStdin>>,
    pub elf_path: Mutex<Option<String>>,
    pub last_config: Mutex<Option<GdbConfig>>,
    pub connected_to_target: Arc<Mutex<bool>>,
    pub target_state: Arc<Mutex<String>>,
    /// Provenance for `target_state`. Only `gdb_async_running` and
    /// `gdb_async_stopped` are confirmations from GDB; command-pending and
    /// lifecycle values must not be used as proof that a stopped-only read is
    /// safe.
    pub target_state_source: Arc<Mutex<String>>,
    pub target_state_updated_at_ms: Arc<Mutex<Option<u128>>>,
    pub last_stop_reason: Arc<Mutex<Option<String>>>,
    pub last_exit_code: Mutex<Option<i32>>,
    pub next_token: Mutex<u64>,
    pub pending_responses: PendingResponses,
    pub pending_accumulators: PendingAccumulators,
    pub mi_queue_lock: Mutex<()>,
    pub command_lock: Mutex<()>,
    pub watch_poll_lock: Mutex<()>,
    pub target_running_seq: Arc<Mutex<u64>>,
    pub target_stopped_seq: Arc<Mutex<u64>>,
    pub display_watch_map: Mutex<HashMap<u32, String>>,
}

pub struct OfflineSymbolIndexerState {
    pub child: Arc<Mutex<Option<Child>>>,
    pub stdin: Arc<Mutex<Option<ChildStdin>>>,
    pub elf_path: Arc<Mutex<Option<String>>>,
    pub status: Arc<Mutex<OfflineSymbolIndexerStatus>>,
    pub pending: Arc<Mutex<HashMap<u64, String>>>,
    pub next_token: Arc<Mutex<u64>>,
    pub command_lock: Arc<Mutex<()>>,
    pub source_count: Arc<Mutex<usize>>,
    pub variable_count: Arc<Mutex<usize>>,
}

pub struct SerialPortState {
    pub writer: Mutex<Option<Box<dyn serialport::SerialPort>>>,
    pub running: Arc<AtomicBool>,
    pub port_name: Mutex<Option<String>>,
    pub baud_rate: Mutex<Option<u32>>,
    pub rx_bytes: Arc<Mutex<u64>>,
    pub tx_bytes: Arc<Mutex<u64>>,
    pub last_error: Arc<Mutex<Option<String>>>,
}

/// Lifecycle state for the opt-in virtual MCU source.  It is deliberately
/// independent from `SerialPortState`: starting a simulator must never claim
/// or close a real serial device.
pub struct VirtualMcuState {
    pub running: Arc<AtomicBool>,
    pub generation: Arc<AtomicU64>,
    pub session_id: Mutex<Option<String>>,
    pub seed: Mutex<Option<u64>>,
    pub sample_period_ms: Mutex<u64>,
    pub emitted_samples: Arc<Mutex<u64>>,
    pub last_error: Arc<Mutex<Option<String>>>,
}

/// Capture-only lifecycle for a physical serial experiment.  This state never
/// owns a serial writer, so it cannot issue hardware commands or be confused
/// with the virtual MCU source.
pub struct SerialExperimentState {
    pub session: Mutex<Option<SerialExperimentSession>>,
    pub raw_file: Mutex<Option<File>>,
    pub capture_file: Mutex<Option<File>>,
    /// Incomplete OctoLink frames retained across arbitrary serial read chunk
    /// boundaries so binary MCU sequence/timestamp metadata is observable.
    pub binary_frame_buffer: Mutex<Vec<u8>>,
}

pub struct SerialExperimentSession {
    pub phase: String,
    pub run_id: String,
    pub run_dir: PathBuf,
    pub port_name: String,
    pub experiment_name: Option<String>,
    pub experiment_role: String,
    pub armed_at_ms: u128,
    pub started_at_ms: Option<u128>,
    pub finished_at_ms: Option<u128>,
    pub abort_reason: Option<String>,
    pub received_chunks: u64,
    pub received_bytes: u64,
    pub mcu_timestamp_count: u64,
    pub first_mcu_timestamp_ms: Option<u64>,
    pub last_mcu_timestamp_ms: Option<u64>,
    pub mcu_sequence_count: u64,
    pub first_mcu_sequence: Option<u64>,
    pub last_mcu_sequence: Option<u64>,
    pub dropped_sequence_count: u64,
    pub out_of_order_sequence_count: u64,
    pub last_error: Option<String>,
}

pub fn init_openocd_state() -> OpenOcdProcessState {
    OpenOcdProcessState {
        child: Mutex::new(None),
        last_exit_code: Mutex::new(None),
        last_config: Mutex::new(None),
        last_executable: Mutex::new(None),
        last_args: Mutex::new(Vec::new()),
        last_effective_config: Mutex::new(None),
        last_started_at_ms: Mutex::new(None),
        gdb_server_ready: Arc::new(Mutex::new(false)),
        telnet_server_ready: Arc::new(Mutex::new(false)),
        tcl_server_ready: Arc::new(Mutex::new(false)),
        target_ready: Arc::new(Mutex::new(false)),
        target_info: Arc::new(Mutex::new(None)),
        dpidr: Arc::new(Mutex::new(None)),
        last_error: Arc::new(Mutex::new(None)),
    }
}

pub fn init_gdb_state() -> GdbProcessState {
    GdbProcessState {
        child: Mutex::new(None),
        stdin: Mutex::new(None),
        elf_path: Mutex::new(None),
        last_config: Mutex::new(None),
        connected_to_target: Arc::new(Mutex::new(false)),
        target_state: Arc::new(Mutex::new("unknown".to_string())),
        target_state_source: Arc::new(Mutex::new("lifecycle".to_string())),
        target_state_updated_at_ms: Arc::new(Mutex::new(None)),
        last_stop_reason: Arc::new(Mutex::new(None)),
        last_exit_code: Mutex::new(None),
        next_token: Mutex::new(1001),
        pending_responses: Arc::new(Mutex::new(HashMap::new())),
        pending_accumulators: Arc::new(Mutex::new(HashMap::new())),
        mi_queue_lock: Mutex::new(()),
        command_lock: Mutex::new(()),
        watch_poll_lock: Mutex::new(()),
        target_running_seq: Arc::new(Mutex::new(0)),
        target_stopped_seq: Arc::new(Mutex::new(0)),
        display_watch_map: Mutex::new(HashMap::new()),
    }
}

pub fn init_offline_symbol_indexer_state() -> OfflineSymbolIndexerState {
    OfflineSymbolIndexerState {
        child: Arc::new(Mutex::new(None)),
        stdin: Arc::new(Mutex::new(None)),
        elf_path: Arc::new(Mutex::new(None)),
        status: Arc::new(Mutex::new(OfflineSymbolIndexerStatus {
            running: false,
            ready: false,
            elf_path: None,
            source_count: 0,
            variable_count: 0,
            last_error: None,
            message: "Not started".to_string(),
        })),
        pending: Arc::new(Mutex::new(HashMap::new())),
        next_token: Arc::new(Mutex::new(1)),
        command_lock: Arc::new(Mutex::new(())),
        source_count: Arc::new(Mutex::new(0)),
        variable_count: Arc::new(Mutex::new(0)),
    }
}

pub fn init_serial_port_state() -> SerialPortState {
    SerialPortState {
        writer: Mutex::new(None),
        running: Arc::new(AtomicBool::new(false)),
        port_name: Mutex::new(None),
        baud_rate: Mutex::new(None),
        rx_bytes: Arc::new(Mutex::new(0)),
        tx_bytes: Arc::new(Mutex::new(0)),
        last_error: Arc::new(Mutex::new(None)),
    }
}

pub fn init_virtual_mcu_state() -> VirtualMcuState {
    VirtualMcuState {
        running: Arc::new(AtomicBool::new(false)),
        generation: Arc::new(AtomicU64::new(0)),
        session_id: Mutex::new(None),
        seed: Mutex::new(None),
        sample_period_ms: Mutex::new(20),
        emitted_samples: Arc::new(Mutex::new(0)),
        last_error: Arc::new(Mutex::new(None)),
    }
}

pub fn init_serial_experiment_state() -> SerialExperimentState {
    SerialExperimentState {
        session: Mutex::new(None),
        raw_file: Mutex::new(None),
        capture_file: Mutex::new(None),
        binary_frame_buffer: Mutex::new(Vec::new()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(source: &str, key: &str, timestamp_ms: u128, value: f64) -> TelemetrySample {
        TelemetrySample {
            timestamp_ms,
            source: source.to_string(),
            key: key.to_string(),
            label: Some(key.to_string()),
            value: Some(value),
            text: Some(value.to_string()),
            raw: None,
        }
    }

    #[test]
    fn telemetry_history_filters_by_source_key_and_time() {
        let state = init_telemetry_history_state();
        state.record_samples(vec![
            sample("stream", "motor", 100, 1.0),
            sample("stream", "motor", 200, 2.0),
            sample("gdb", "motor", 300, 3.0),
        ]);

        let history = state.get_history(Some("stream"), Some("motor"), Some(150), 10);

        assert_eq!(history.len(), 1);
        assert_eq!(history[0].source, "stream");
        assert_eq!(history[0].key, "motor");
        assert_eq!(history[0].samples.len(), 1);
        assert_eq!(history[0].samples[0].timestamp_ms, 200);
        assert_eq!(history[0].samples[0].value, Some(2.0));
    }

    #[test]
    fn telemetry_capture_starts_and_stops_on_conditions() {
        let state = init_telemetry_history_state();
        let capture = state
            .start_capture(
                Some("threshold".to_string()),
                Some("stream".to_string()),
                Some("motor".to_string()),
                Some("value >= 10".to_string()),
                Some("value >= 20".to_string()),
                None,
            )
            .unwrap();

        state.record_samples(vec![sample("stream", "motor", 100, 5.0)]);
        assert_eq!(state.get_capture(&capture.id).unwrap().status, "waiting");

        state.record_samples(vec![
            sample("stream", "motor", 200, 10.0),
            sample("stream", "motor", 300, 20.0),
        ]);
        let capture = state.get_capture(&capture.id).unwrap();

        assert_eq!(capture.status, "stopped");
        assert_eq!(capture.started_at_ms, Some(200));
        assert_eq!(capture.stopped_at_ms, Some(300));
        assert_eq!(capture.sample_count, 2);
        assert_eq!(capture.stop_reason.as_deref(), Some("stopCondition"));
    }

    #[test]
    fn telemetry_capture_stops_on_max_duration() {
        let state = init_telemetry_history_state();
        let capture = state
            .start_capture(
                Some("duration".to_string()),
                Some("stream".to_string()),
                Some("motor".to_string()),
                None,
                None,
                Some(100),
            )
            .unwrap();

        state.record_samples(vec![
            sample("stream", "motor", 100, 1.0),
            sample("stream", "motor", 150, 2.0),
            sample("stream", "motor", 201, 3.0),
            sample("stream", "motor", 250, 4.0),
        ]);

        let capture = state.get_capture(&capture.id).unwrap();
        assert_eq!(capture.status, "stopped");
        assert_eq!(capture.started_at_ms, Some(100));
        assert_eq!(capture.stopped_at_ms, Some(201));
        assert_eq!(capture.sample_count, 3);
        assert_eq!(capture.stop_reason.as_deref(), Some("maxDurationMs"));
    }

    #[test]
    fn telemetry_capture_limit_prunes_only_stopped_sessions() {
        let state = init_telemetry_history_state();
        let mut first_id = String::new();
        for index in 0..MAX_TELEMETRY_CAPTURES {
            let capture = state
                .start_capture(
                    Some(format!("capture-{index}")),
                    None,
                    None,
                    None,
                    None,
                    None,
                )
                .unwrap();
            if index == 0 {
                first_id = capture.id;
            }
        }
        assert!(state
            .start_capture(None, None, None, None, None, None)
            .is_err());
        state.stop_capture(&first_id, "test").unwrap();
        assert!(state
            .start_capture(None, None, None, None, None, None)
            .is_ok());
        assert_eq!(state.list_captures().len(), MAX_TELEMETRY_CAPTURES);
        assert!(state.get_capture(&first_id).is_none());
    }
}
