// ── GDB / OpenOCD / Watch types ─────────────────────────────────────────────

export interface BackendStatus {
  app_name: string;
  backend: string;
  status: string;
  version: string;
  message: string;
}

export interface ToolStatus {
  name: string;
  command: string;
  available: boolean;
  version?: string | null;
  error?: string | null;
}

export interface OpenOcdConfig {
  mode: string;
  executablePath?: string | null;
  scriptsDir?: string | null;
  interfaceCfg?: string | null;
  targetCfg?: string | null;
  adapterSpeed?: number | null;
  cfgFiles?: string[] | null;
  commands?: string[] | null;
  disableTelnetTcl?: boolean;
}

export interface DisplayWatchItem {
  index: number;
  expression: string;
}

export interface DisplayWatchConfigResult {
  success: boolean;
  displayMap: DisplayWatchItem[];
  rawResponse: string;
  error?: string | null;
}

export interface DisplayPollValue {
  index: number;
  expression: string;
  success: boolean;
  value?: string | null;
  rawLine: string;
  error?: string | null;
  timestampMs: number;
}

export interface DisplayPollResult {
  success: boolean;
  values: DisplayPollValue[];
  rawResponse: string;
  elapsedMs: number;
  error?: string | null;
}

export interface OpenOcdPreset {
  name: string;
  interface_cfg: string;
  target_cfg: string;
  adapter_speed: number;
  description: string;
}

export interface OpenOcdCfgFileLists {
  interfaces: string[];
  targets: string[];
  error?: string | null;
}

export interface OpenOcdStatus {
  running: boolean;
  pid?: number | null;
  gdb_port_occupied: boolean;
  telnet_port_occupied: boolean;
  tcl_port_occupied: boolean;
  gdb_server_ready: boolean;
  telnet_server_ready: boolean;
  tcl_server_ready: boolean;
  target_ready: boolean;
  target_info?: string | null;
  last_error?: string | null;
  last_exit_code?: number | null;
  message: string;
}

export interface OpenOcdLogEvent {
  stream: string;
  line: string;
  timestamp_ms: number;
}

export interface GdbStatus {
  running: boolean;
  pid?: number | null;
  elf_path?: string | null;
  connected_to_target: boolean;
  target_state: string;
  last_stop_reason?: string | null;
  last_exit_code?: number | null;
  message: string;
}

export interface GdbLogEvent {
  stream: string;
  line: string;
  timestamp_ms: number;
}

export interface GdbCommandResult {
  sent: boolean;
  command: string;
  message: string;
}

export interface ConnectGdbResult {
  sent: boolean;
  command: string;
  success: boolean;
  status: GdbStatus;
  message: string;
  raw_response?: string | null;
}

export interface EvaluateExpressionResult {
  expression: string;
  success: boolean;
  value?: string | null;
  raw_response: string;
  error?: string | null;
}

export interface WriteGdbVariableResult {
  expression: string;
  requestedValue: string;
  success: boolean;
  verified: boolean;
  readBackValue?: string | null;
  writeRawResponse: string;
  readRawResponse: string;
  error?: string | null;
}

export interface PidWriteTransactionEntry {
  expression: string;
  requestedValue: string;
  previousValue?: string | null;
  readBackValue?: string | null;
  success: boolean;
  verified: boolean;
  rolledBack: boolean;
  rollbackReadBackValue?: string | null;
  error?: string | null;
}

export interface PidWriteTransactionResult {
  success: boolean;
  rolledBack: boolean;
  targetStateBefore: string;
  targetStateAfter: string;
  resumed: boolean;
  elapsedMs: number;
  writes: PidWriteTransactionEntry[];
  error?: string | null;
}

export interface ReadMemoryBytesResult {
  address: string;
  length: number;
  success: boolean;
  raw_response: string;
  contents_hex?: string | null;
  bytes?: number[] | null;
  u32_le?: number | null;
  error?: string | null;
}

export interface OpenOcdMonitorResult {
  command: string;
  success: boolean;
  raw_response: string;
  parsed_value?: string | null;
  error?: string | null;
}

export interface ResolvedWatchExpression {
  expression: string;
  address: number;
  size: number;
  valueType: string;
  addressRaw: string;
  sizeRaw: string;
}

export interface WatchExpressionResult {
  expression: string;
  success: boolean;
  value?: string | null;
  error?: string | null;
  raw_response: string;
  timestamp_ms: number;
}

export interface BatchEvaluateResult {
  results: WatchExpressionResult[];
  success_count: number;
  error_count: number;
  elapsed_ms: number;
}

export interface WatchVariable {
  id: string;
  expression: string;
  enabled: boolean;
  value_type: "u32" | "i32" | "float" | "u16" | "i16" | "u8" | "i8" | "raw";
  resolved?: ResolvedWatchExpression | null;
  value?: string | null;
  error?: string | null;
  raw_response?: string;
  last_update_ms?: number | null;
  success_count: number;
  error_count: number;
  stale?: boolean;
  last_error?: string | null;
}

export interface WatchPollResult {
  mode: string;
  target_state_before: string;
  target_state_after: string;
  resumed: boolean;
  batch?: BatchEvaluateResult | null;
  warning?: string | null;
  error?: string | null;
  elapsed_ms: number;
  steps: string[];
  running_seq_before: number;
  running_seq_after: number;
  stopped_seq_before: number;
  stopped_seq_after: number;
}

export type WatchMode = "gdb_display_poll" | "halted_snapshot" | "sample_running" | "halt_read_resume" | "running_read" | "openocd_memory_sample";

// ── MCP Server ─────────────────────────────────────────────────────────────

export interface McpServerStatus {
  running: boolean;
  message: string;
  port?: number | null;
}

export interface SetupClaudeProjectRequest {
  projectPath: string;
  port?: number;
  mcpHost?: string;
  proxyPath?: string;
  installSkill?: boolean;
  configName?: string;
}

export interface SetupClaudeProjectResult {
  success: boolean;
  projectPath: string;
  proxyPath: string;
  mcpHost: string;
  port: number;
  configName: string;
  filesGenerated: string[];
  error?: string | null;
}
