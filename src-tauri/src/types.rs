use serde::{Deserialize, Serialize};

// 鈹€鈹€ Backend Status 鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€

#[derive(Serialize)]
pub struct BackendStatus {
    pub app_name: String,
    pub backend: String,
    pub status: String,
    pub version: String,
    pub message: String,
}

// 鈹€鈹€ Toolchain 鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€

#[derive(Serialize)]
pub struct ToolStatus {
    pub name: String,
    pub command: String,
    pub available: bool,
    pub version: Option<String>,
    pub error: Option<String>,
}

// 鈹€鈹€ OpenOCD 鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OpenOcdConfig {
    pub mode: String,
    pub executable_path: Option<String>,
    pub scripts_dir: Option<String>,
    pub interface_cfg: Option<String>,
    pub target_cfg: Option<String>,
    pub adapter_speed: Option<u32>,
    pub cfg_files: Option<Vec<String>>,
    pub commands: Option<Vec<String>>,
    #[serde(default = "crate::default_true")]
    pub disable_telnet_tcl: bool,
}

#[derive(Clone, Serialize)]
pub struct OpenOcdStatus {
    pub running: bool,
    pub pid: Option<u32>,
    pub gdb_port_occupied: bool,
    pub telnet_port_occupied: bool,
    pub tcl_port_occupied: bool,
    pub gdb_server_ready: bool,
    pub telnet_server_ready: bool,
    pub tcl_server_ready: bool,
    pub target_ready: bool,
    pub target_info: Option<String>,
    pub last_error: Option<String>,
    pub last_exit_code: Option<i32>,
    pub message: String,
}

#[derive(Clone, Serialize)]
pub struct OpenOcdLogEvent {
    pub stream: String,
    pub line: String,
    pub timestamp_ms: u128,
}

#[derive(Clone, Serialize)]
pub struct OpenOcdPreset {
    pub name: String,
    pub interface_cfg: String,
    pub target_cfg: String,
    pub adapter_speed: u32,
    pub description: String,
}

#[derive(Clone, Serialize)]
pub struct OpenOcdCfgFileLists {
    pub interfaces: Vec<String>,
    pub targets: Vec<String>,
    pub error: Option<String>,
}

// 鈹€鈹€ GDB 鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€

#[derive(Clone, Serialize, Deserialize)]
pub struct GdbConfig {
    pub elf_path: Option<String>,
    pub gdb_path: Option<String>,
}

#[derive(Clone, Serialize)]
pub struct GdbStatus {
    pub running: bool,
    pub pid: Option<u32>,
    pub elf_path: Option<String>,
    pub connected_to_target: bool,
    pub target_state: String,
    pub last_stop_reason: Option<String>,
    pub last_exit_code: Option<i32>,
    pub message: String,
}

#[derive(Clone, Serialize)]
pub struct GdbLogEvent {
    pub stream: String,
    pub line: String,
    pub timestamp_ms: u128,
}

#[derive(Clone, Serialize)]
pub struct GdbCommandResult {
    pub sent: bool,
    pub command: String,
    pub message: String,
}

#[derive(Clone, Serialize)]
pub struct ConnectGdbResult {
    pub sent: bool,
    pub command: String,
    pub success: bool,
    pub status: GdbStatus,
    pub message: String,
    pub raw_response: Option<String>,
}

// 鈹€鈹€ Evaluate / Watch 鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€

#[derive(Clone, Serialize, Deserialize)]
pub struct EvaluateExpressionRequest {
    pub expression: String,
    pub timeout_ms: Option<u64>,
}

#[derive(Clone, Serialize)]
pub struct EvaluateExpressionResult {
    pub expression: String,
    pub success: bool,
    pub value: Option<String>,
    pub raw_response: String,
    pub error: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WriteGdbVariableRequest {
    pub expression: String,
    pub value: String,
    pub timeout_ms: Option<u64>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WriteGdbVariableResult {
    pub expression: String,
    pub requested_value: String,
    pub success: bool,
    pub verified: bool,
    pub read_back_value: Option<String>,
    pub write_raw_response: String,
    pub read_raw_response: String,
    pub error: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct WatchExpressionRequest {
    pub expressions: Vec<String>,
    pub timeout_ms: Option<u64>,
}

#[derive(Clone, Serialize)]
pub struct WatchExpressionResult {
    pub expression: String,
    pub success: bool,
    pub value: Option<String>,
    pub error: Option<String>,
    pub raw_response: String,
    pub timestamp_ms: u128,
}

#[derive(Clone, Serialize)]
pub struct BatchEvaluateResult {
    pub results: Vec<WatchExpressionResult>,
    pub success_count: usize,
    pub error_count: usize,
    pub elapsed_ms: u128,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GdbReadSafeResult {
    pub target_state_before: String,
    pub target_state_after: String,
    pub halted: bool,
    pub resumed: bool,
    pub success: bool,
    pub read_attempted: bool,
    pub halt_succeeded: bool,
    pub count: usize,
    pub chunk_count: usize,
    pub results: Vec<WatchExpressionResult>,
    pub warnings: Vec<String>,
    pub recommended_next_tool: Option<String>,
    pub recommended_next_args: Option<serde_json::Value>,
    pub next_tool: Option<String>,
    pub next_args: Option<serde_json::Value>,
    pub next_reason: Option<String>,
    pub workflow_hint: Option<String>,
    pub elapsed_ms: u128,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct WatchPollRequest {
    pub expressions: Vec<String>,
    pub timeout_ms: Option<u64>,
    pub mode: String,
    pub run_before_halt_ms: Option<u64>,
}

#[derive(Clone, Serialize)]
pub struct WatchPollResult {
    pub mode: String,
    pub target_state_before: String,
    pub target_state_after: String,
    pub resumed: bool,
    pub batch: Option<BatchEvaluateResult>,
    pub warning: Option<String>,
    pub error: Option<String>,
    pub elapsed_ms: u128,
    pub steps: Vec<String>,
    pub running_seq_before: u64,
    pub running_seq_after: u64,
    pub stopped_seq_before: u64,
    pub stopped_seq_after: u64,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TelemetryRecordInput {
    pub source: String,
    pub key: String,
    pub label: Option<String>,
    pub value: Option<f64>,
    pub text: Option<String>,
    pub raw: Option<String>,
    pub timestamp_ms: Option<u128>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TelemetryRecordResult {
    pub recorded: usize,
}

// 鈹€鈹€ GDB Variable Overwrite 鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetGdbVariableRequest {
    pub expression: String,
    pub value: String,
    pub timeout_ms: Option<u64>,
    pub halt_if_running: Option<bool>,
    pub verify: Option<bool>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SetGdbVariableResult {
    pub expression: String,
    pub requested_value: String,
    pub success: bool,
    pub write_raw_response: String,
    pub readback_value: Option<String>,
    pub readback_raw_response: String,
    pub verified: bool,
    pub target_state_before: String,
    pub target_state_after: String,
    pub resumed: bool,
    pub error: Option<String>,
    pub elapsed_ms: u128,
}

// 鈹€鈹€ Memory 鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€

#[derive(Clone, Serialize)]
pub struct ReadMemoryBytesResult {
    pub address: String,
    pub length: u32,
    pub success: bool,
    pub raw_response: String,
    pub contents_hex: Option<String>,
    pub bytes: Option<Vec<u8>>,
    pub u32_le: Option<u32>,
    pub error: Option<String>,
}

#[derive(Clone, Serialize)]
pub struct OpenOcdMonitorResult {
    pub command: String,
    pub success: bool,
    pub raw_response: String,
    pub parsed_value: Option<String>,
    pub error: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedWatchExpression {
    pub expression: String,
    pub address: u64,
    pub size: u32,
    pub value_type: String,
    pub address_raw: String,
    pub size_raw: String,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolveWatchRequest {
    pub expression: String,
    pub value_type: String,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenOcdSampleRequest {
    pub watches: Vec<ResolvedWatchExpression>,
    pub run_before_halt_ms: Option<u64>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenOcdSampleValue {
    pub expression: String,
    pub address: u64,
    pub size: u32,
    pub value_type: String,
    pub success: bool,
    pub value: Option<String>,
    pub raw_bytes_hex: Option<String>,
    pub raw_response: String,
    pub error: Option<String>,
    pub timestamp_ms: u128,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenOcdSampleResult {
    pub success: bool,
    pub values: Vec<OpenOcdSampleValue>,
    pub warning: Option<String>,
    pub error: Option<String>,
    pub elapsed_ms: u128,
    pub steps: Vec<String>,
}

// 鈹€鈹€ Display Watch 鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplayWatchConfigRequest {
    pub expressions: Vec<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplayWatchItem {
    pub index: u32,
    pub expression: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplayWatchConfigResult {
    pub success: bool,
    pub display_map: Vec<DisplayWatchItem>,
    pub raw_response: String,
    pub error: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplayPollRequest {
    pub timeout_ms: Option<u64>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplayPollValue {
    pub index: u32,
    pub expression: String,
    pub success: bool,
    pub value: Option<String>,
    pub raw_line: String,
    pub error: Option<String>,
    pub timestamp_ms: u128,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplayPollResult {
    pub success: bool,
    pub values: Vec<DisplayPollValue>,
    pub raw_response: String,
    pub elapsed_ms: u128,
    pub error: Option<String>,
}

// 鈹€鈹€ ELF Symbols 鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListElfSymbolsRequest {
    #[serde(alias = "elf_path")]
    pub elf_path: String,
    #[serde(alias = "toolchain_bin_dir")]
    pub toolchain_bin_dir: Option<String>,
    #[serde(alias = "nm_path")]
    pub nm_path: Option<String>,
    #[serde(alias = "include_functions")]
    pub include_functions: Option<bool>,
    #[serde(alias = "max_symbols")]
    pub max_symbols: Option<usize>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ElfSymbol {
    pub name: String,
    pub address: String,
    pub size: Option<u64>,
    pub symbol_type: String,
    pub section_hint: String,
    pub is_function: bool,
    pub is_variable: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ListElfSymbolsResult {
    pub success: bool,
    pub symbols: Vec<ElfSymbol>,
    pub raw_count: usize,
    pub elapsed_ms: u128,
    pub command: String,
    pub error: Option<String>,
}

// 鈹€鈹€ GDB Type Query 鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GdbQueryTypeRequest {
    pub expression: String,
    #[serde(alias = "include_ptype")]
    pub include_ptype: Option<bool>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GdbTypeInfo {
    pub expression: String,
    pub success: bool,
    pub type_name: Option<String>,
    pub raw_whatis: String,
    pub raw_ptype: Option<String>,
    pub value_type_hint: Option<String>,
    pub drawable: bool,
    pub expandable: bool,
    pub error: Option<String>,
}

// 鈹€鈹€ GDB Variables 鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GdbListVariablesRequest {
    pub include_static: Option<bool>,
    pub include_functions: Option<bool>,
    pub filter: Option<String>,
    #[serde(alias = "max_variables")]
    pub max_variables: Option<usize>,
    #[serde(alias = "include_system_files")]
    pub include_system_files: Option<bool>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GdbVariableSymbol {
    pub name: String,
    pub source_file: String,
    pub source_path: Option<String>,
    pub declaration: String,
    pub type_text: Option<String>,
    pub expression: String,
    pub is_static: bool,
    pub is_function: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GdbListVariablesResult {
    pub success: bool,
    pub variables: Vec<GdbVariableSymbol>,
    pub source_files: Vec<String>,
    pub raw_response: String,
    pub elapsed_ms: u128,
    pub error: Option<String>,
    pub diagnostics: Option<OfflineGdbDiagnostics>,
}

// 鈹€鈹€ GDB Expand Expression 鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GdbExpandExpressionRequest {
    pub expression: String,
    #[serde(alias = "max_array_items")]
    pub max_array_items: Option<usize>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GdbExpressionChild {
    pub name: String,
    pub expression: String,
    pub type_name: Option<String>,
    pub value_type_hint: Option<String>,
    pub drawable: bool,
    pub expandable: bool,
    pub child_kind: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GdbExpandExpressionResult {
    pub success: bool,
    pub expression: String,
    pub type_name: Option<String>,
    pub children: Vec<GdbExpressionChild>,
    pub raw_ptype: String,
    pub error: Option<String>,
}

// 鈹€鈹€ File I/O 鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€

#[derive(Serialize)]
pub struct FileFingerprint {
    pub size: u64,
    pub modified_ms: u128,
}

// 鈹€鈹€ Offline GDB 鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineListRequest {
    pub elf_path: String,
    pub gdb_path: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineQueryRequest {
    pub elf_path: String,
    pub gdb_path: Option<String>,
    pub expression: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineExpandRequest {
    pub elf_path: String,
    pub gdb_path: Option<String>,
    pub expression: String,
    pub max_array_items: Option<usize>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineGdbDiagnostics {
    pub command_display: String,
    pub gdb_path: String,
    pub elf_path: String,
    pub exit_code: Option<i32>,
    pub timed_out: bool,
    pub stdout_head: String,
    pub stderr_head: String,
    pub stdout_len: usize,
    pub stderr_len: usize,
}

// 鈹€鈹€ NM Fallback 鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineNmListRequest {
    pub elf_path: String,
    pub nm_path: Option<String>,
    pub gdb_path: Option<String>,
}

// 鈹€鈹€ Offline Symbol Indexer 鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineSymbolIndexerStatus {
    pub running: bool,
    pub ready: bool,
    pub elf_path: Option<String>,
    pub source_count: usize,
    pub variable_count: usize,
    pub last_error: Option<String>,
    pub message: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartOfflineSymbolIndexerRequest {
    pub elf_path: String,
    pub gdb_path: Option<String>,
}

// 鈹€鈹€ MCP Server 鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€

#[derive(Clone, Serialize)]
pub struct McpServerStatus {
    pub running: bool,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub port: Option<u16>,
}

// 鈹€鈹€ Claude Project Setup 鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupClaudeProjectRequest {
    pub project_path: String,
    #[serde(default)]
    pub port: Option<u16>,
    #[serde(default)]
    pub mcp_host: Option<String>,
    #[serde(default)]
    pub proxy_path: Option<String>,
    #[serde(default)]
    pub install_skill: Option<bool>,
    #[serde(default)]
    pub config_name: Option<String>,
    #[serde(default)]
    pub build_proxy: Option<bool>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupClaudeProjectResult {
    pub success: bool,
    pub project_path: String,
    pub proxy_path: String,
    pub mcp_host: String,
    pub port: u16,
    pub config_name: String,
    pub files_generated: Vec<String>,
    pub error: Option<String>,
}

// 鈹€鈹€ Serial Port 鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€鈹€

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SerialPortInfoDto {
    pub port_name: String,
    pub port_type: String,
    pub manufacturer: Option<String>,
    pub product: Option<String>,
    pub serial_number: Option<String>,
    pub vid: Option<u16>,
    pub pid: Option<u16>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SerialOpenRequest {
    pub port_name: String,
    pub baud_rate: u32,
    pub data_bits: Option<u8>,
    pub stop_bits: Option<u8>,
    pub parity: Option<String>,
    pub flow_control: Option<String>,
    pub timeout_ms: Option<u64>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SerialWriteRequest {
    pub data: Vec<u8>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SerialStatus {
    pub open: bool,
    pub port_name: Option<String>,
    pub baud_rate: Option<u32>,
    pub rx_bytes: u64,
    pub tx_bytes: u64,
    pub last_error: Option<String>,
    pub message: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SerialRxEvent {
    pub port_name: String,
    pub bytes: Vec<u8>,
    pub text_lossy: String,
    pub timestamp_ms: u128,
}

// ── Virtual MCU serial source ────────────────────────────────────────────

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VirtualMcuStartRequest {
    pub seed: Option<u64>,
    pub sample_period_ms: Option<u64>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VirtualMcuGenerateRequest {
    pub workspace_path: Option<String>,
    pub seed: Option<u64>,
    pub training_duration_ms: Option<u64>,
    pub validation_duration_ms: Option<u64>,
    pub sample_period_ms: Option<u64>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VirtualMcuStatus {
    pub running: bool,
    pub port_name: String,
    pub session_id: Option<String>,
    pub seed: Option<u64>,
    pub sample_period_ms: u64,
    pub emitted_samples: u64,
    pub last_error: Option<String>,
    pub message: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VirtualMcuBundleResult {
    pub run_id: String,
    pub run_dir: String,
    pub training_samples: usize,
    pub validation_samples: usize,
    pub training_bundle_dir: String,
    pub validation_bundle_dir: String,
}

// ── Physical serial experiment capture ───────────────────────────────────

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SerialExperimentArmRequest {
    pub workspace_path: Option<String>,
    pub port_name: String,
    pub experiment_name: Option<String>,
    /// Omitted by legacy callers only: defaults conservatively to an
    /// identification-training capture. New callers should always state it.
    pub experiment_role: Option<String>,
    pub safety_acknowledged: bool,
    pub pc_disconnect_not_safety_acknowledged: bool,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SerialExperimentStartRequest {
    pub confirmed: bool,
    pub pc_disconnect_not_safety_acknowledged: bool,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SerialExperimentAbortRequest {
    pub confirmed: bool,
    pub reason: String,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SerialExperimentFinishRequest {
    pub confirmed: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SerialExperimentStatus {
    pub phase: String,
    pub run_id: Option<String>,
    pub run_dir: Option<String>,
    pub port_name: Option<String>,
    pub experiment_name: Option<String>,
    pub experiment_role: Option<String>,
    pub armed_at_ms: Option<u128>,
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
    pub hardware_closed_loop_tested: bool,
    pub pc_disconnect_is_safety_control: bool,
    pub last_error: Option<String>,
    pub message: String,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SerialExperimentListRequest {
    pub workspace_path: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SerialExperimentListItem {
    pub run_id: String,
    pub run_dir: String,
    /// UI-friendly role aliases: `training` or `validation`.
    pub experiment_role: String,
    pub experiment_name: Option<String>,
    pub port_name: String,
    pub status: String,
    pub received_bytes: u64,
    pub received_chunks: u64,
    pub mcu_timestamp_count: u64,
    pub mcu_sequence_count: u64,
    pub dropped_sequence_count: u64,
    pub out_of_order_sequence_count: u64,
    pub finished_at_ms: u128,
    pub hardware_closed_loop_tested: bool,
}
