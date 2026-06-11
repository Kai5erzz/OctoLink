use std::collections::HashMap;
use std::process::{Child, ChildStdin};
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};

use serde::Serialize;

use crate::types::{GdbConfig, OfflineSymbolIndexerStatus};

// ── Debug Inspector State ─────────────────────────────────────────────────

const MAX_TIMELINE_EVENTS: usize = 100;
const MAX_VARIABLES: usize = 100;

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
pub struct InspectorVariableInfo {
    pub expression: String,
    pub value: Option<String>,
    pub error: Option<String>,
    pub last_update_ms: u128,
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
        } else {
            if vars.len() >= MAX_VARIABLES {
                vars.remove(0);
            }
            vars.push(InspectorVariableInfo {
                expression: expression.to_string(),
                value,
                error,
                last_update_ms: now,
            });
        }
    }

    pub fn update_target_summary(&self, summary: InspectorTargetSummary) {
        let mut ts = self.target_summary.lock().unwrap_or_else(|e| e.into_inner());
        *ts = summary;
    }

    pub fn update_source_location(
        &self,
        file: &str,
        line: u32,
        function: Option<String>,
        pc: Option<String>,
    ) {
        let mut loc = self.current_source_location.lock().unwrap_or_else(|e| e.into_inner());
        *loc = Some(InspectorSourceLocation {
            file: file.to_string(),
            line,
            function,
            pc,
            updated_at_ms: crate::utils::time::timestamp_ms(),
        });
    }

    pub fn snapshot(&self) -> DebugInspectorStateSnapshot {
        let target = self.target_summary.lock().unwrap_or_else(|e| e.into_inner()).clone();
        let breakpoints = self.breakpoints.lock().unwrap_or_else(|e| e.into_inner()).clone();
        let variables = self.variables.lock().unwrap_or_else(|e| e.into_inner()).clone();
        let timeline = self.timeline.lock().unwrap_or_else(|e| e.into_inner()).clone();
        let current_source_location = self.current_source_location.lock().unwrap_or_else(|e| e.into_inner()).clone();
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

pub struct OpenOcdProcessState {
    pub child: Mutex<Option<Child>>,
    pub last_exit_code: Mutex<Option<i32>>,
    pub gdb_server_ready: Arc<Mutex<bool>>,
    pub telnet_server_ready: Arc<Mutex<bool>>,
    pub tcl_server_ready: Arc<Mutex<bool>>,
    pub target_ready: Arc<Mutex<bool>>,
    pub target_info: Arc<Mutex<Option<String>>>,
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
    pub last_stop_reason: Arc<Mutex<Option<String>>>,
    pub last_exit_code: Mutex<Option<i32>>,
    pub next_token: Mutex<u64>,
    pub pending_responses: PendingResponses,
    pub pending_accumulators: PendingAccumulators,
    pub command_lock: Mutex<()>,
    pub watch_poll_lock: Mutex<()>,
    pub target_running_seq: Arc<Mutex<u64>>,
    pub target_stopped_seq: Arc<Mutex<u64>>,
    pub display_watch_map: Mutex<HashMap<u32, String>>,
}

pub struct OfflineSymbolIndexerState {
    pub child: Mutex<Option<Child>>,
    pub stdin: Mutex<Option<ChildStdin>>,
    pub elf_path: Mutex<Option<String>>,
    pub status: Mutex<OfflineSymbolIndexerStatus>,
    pub pending: Mutex<HashMap<u64, String>>,
    pub next_token: Mutex<u64>,
    pub command_lock: Mutex<()>,
    pub source_count: Mutex<usize>,
    pub variable_count: Mutex<usize>,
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

pub fn init_openocd_state() -> OpenOcdProcessState {
    OpenOcdProcessState {
        child: Mutex::new(None),
        last_exit_code: Mutex::new(None),
        gdb_server_ready: Arc::new(Mutex::new(false)),
        telnet_server_ready: Arc::new(Mutex::new(false)),
        tcl_server_ready: Arc::new(Mutex::new(false)),
        target_ready: Arc::new(Mutex::new(false)),
        target_info: Arc::new(Mutex::new(None)),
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
        last_stop_reason: Arc::new(Mutex::new(None)),
        last_exit_code: Mutex::new(None),
        next_token: Mutex::new(1001),
        pending_responses: Arc::new(Mutex::new(HashMap::new())),
        pending_accumulators: Arc::new(Mutex::new(HashMap::new())),
        command_lock: Mutex::new(()),
        watch_poll_lock: Mutex::new(()),
        target_running_seq: Arc::new(Mutex::new(0)),
        target_stopped_seq: Arc::new(Mutex::new(0)),
        display_watch_map: Mutex::new(HashMap::new()),
    }
}

pub fn init_offline_symbol_indexer_state() -> OfflineSymbolIndexerState {
    OfflineSymbolIndexerState {
        child: Mutex::new(None),
        stdin: Mutex::new(None),
        elf_path: Mutex::new(None),
        status: Mutex::new(OfflineSymbolIndexerStatus {
            running: false,
            ready: false,
            elf_path: None,
            source_count: 0,
            variable_count: 0,
            last_error: None,
            message: "Not started".to_string(),
        }),
        pending: Mutex::new(HashMap::new()),
        next_token: Mutex::new(1),
        command_lock: Mutex::new(()),
        source_count: Mutex::new(0),
        variable_count: Mutex::new(0),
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
