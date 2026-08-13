/**
 * Thin wrappers around Tauri invoke calls.
 * No React state, no side effects — pure backend API calls.
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type {
  BackendStatus, ToolStatus, OpenOcdCfgFileLists, OpenOcdConfig, OpenOcdPreset, OpenOcdStatus,
  GdbStatus, GdbCommandResult, ConnectGdbResult,
  DisplayWatchConfigResult, DisplayPollResult, WatchPollResult,
  EvaluateExpressionResult, WriteGdbVariableResult, PidWriteTransactionResult,
  ReadMemoryBytesResult, OpenOcdMonitorResult, McpServerStatus,
  SetupClaudeProjectRequest, SetupClaudeProjectResult,
} from "../types/gdb";
import type {
  ListElfSymbolsResult, GdbTypeInfo, GdbListVariablesResult,
  GdbExpandExpressionResult,
} from "../types/symbols";
import type {
  SerialExperimentListItem,
  SerialExperimentStatus,
  SerialPortInfo,
  SerialStatus,
} from "../types/serial";

export type TauriUnlistenFn = () => void;

export async function safeListen<T>(
  event: string,
  handler: (event: { payload: T }) => void,
): Promise<TauriUnlistenFn> {
  if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) {
    return () => {};
  }
  try {
    return await listen<T>(event, handler as Parameters<typeof listen<T>>[1]);
  } catch (err) {
    console.warn(`[tauri] listen unavailable for ${event}`, err);
    return () => {};
  }
}

// ── File I/O ──────────────────────────────────────────────────────────────

export async function readTextFile(path: string): Promise<string> {
  return invoke<string>("read_text_file", { path });
}

export async function writeTextFile(path: string, contents: string): Promise<void> {
  return invoke("write_text_file", { path, contents });
}

// ── Symbol / ELF ──────────────────────────────────────────────────────────

export interface FileFingerprint { size: number; modifiedMs: number }

export async function getFileFingerprint(path: string): Promise<FileFingerprint> {
  return invoke<FileFingerprint>("get_file_fingerprint", { path });
}

export async function listElfSymbols(request: {
  elfPath: string; toolchainBinDir: string | null; nmPath: null;
  includeFunctions: boolean; maxSymbols: number;
}): Promise<ListElfSymbolsResult> {
  return invoke<ListElfSymbolsResult>("list_elf_symbols", { request });
}

export async function offlineGdbListVariables(req: {
  elfPath: string; gdbPath: string;
}): Promise<GdbListVariablesResult> {
  return invoke<GdbListVariablesResult>("offline_gdb_list_variables", { req });
}

export async function offlineNmListVariables(req: {
  elfPath: string; nmPath: string; gdbPath: string;
}): Promise<GdbListVariablesResult> {
  return invoke<GdbListVariablesResult>("offline_nm_list_variables", { req });
}

export async function offlineGdbQueryType(req: {
  elfPath: string; gdbPath: string | null; expression: string;
}): Promise<GdbTypeInfo> {
  return invoke<GdbTypeInfo>("offline_gdb_query_type", { req });
}

export async function gdbQueryType(request: {
  expression: string; includePtype: boolean;
}): Promise<GdbTypeInfo> {
  return invoke<GdbTypeInfo>("gdb_query_type", { request });
}

export async function gdbListGlobalVariables(request: {
  includeStatic: boolean; includeFunctions: boolean;
  maxVariables: number; includeSystemFiles: boolean;
}): Promise<GdbListVariablesResult> {
  return invoke<GdbListVariablesResult>("gdb_list_global_variables", { request });
}

export async function offlineGdbExpandExpression(req: {
  elfPath: string; gdbPath: string | null;
  expression: string; maxArrayItems: number;
}): Promise<GdbExpandExpressionResult> {
  return invoke<GdbExpandExpressionResult>("offline_gdb_expand_expression", { req });
}

export async function gdbExpandExpression(request: {
  expression: string; maxArrayItems: number;
}): Promise<GdbExpandExpressionResult> {
  return invoke<GdbExpandExpressionResult>("gdb_expand_expression", { request });
}

// ── OpenOCD ───────────────────────────────────────────────────────────────

export async function getOpenOcdPresets(): Promise<OpenOcdPreset[]> {
  return invoke<OpenOcdPreset[]>("get_openocd_presets");
}

export async function listOpenOcdCfgFiles(scriptsDir: string): Promise<OpenOcdCfgFileLists> {
  return invoke<OpenOcdCfgFileLists>("list_openocd_cfg_files", { scriptsDir });
}

export async function getOpenOcdStatus(): Promise<OpenOcdStatus> {
  return invoke<OpenOcdStatus>("get_openocd_status");
}

export async function startOpenOcd(config: OpenOcdConfig): Promise<OpenOcdStatus> {
  return invoke<OpenOcdStatus>("start_openocd", { config });
}

export async function stopOpenOcd(): Promise<OpenOcdStatus> {
  return invoke<OpenOcdStatus>("stop_openocd");
}

export interface ActiveWorkspaceConfigInput {
  workspaceName: string | null;
  workspacePath: string | null;
  workspaceDirty: boolean;
  deviceProfile: string | null;
  expectedOpenocdMode: "custom" | "split" | null;
  elfPath: string | null;
  gdbPath: string | null;
  openocd: OpenOcdConfig;
  customCfgFile: string | null;
  expectedDpidr: string | null;
  fieldSources: Record<string, string>;
  updatedAtMs?: number;
}

export async function setActiveWorkspaceConfig(
  config: ActiveWorkspaceConfigInput,
): Promise<ActiveWorkspaceConfigInput> {
  return invoke<ActiveWorkspaceConfigInput>("set_active_workspace_config", { config });
}

export async function getActiveWorkspaceConfig(): Promise<ActiveWorkspaceConfigInput | null> {
  return invoke<ActiveWorkspaceConfigInput | null>("get_active_workspace_config");
}

export interface TelemetryWatchSetReceipt {
  requestId: string;
  sets: string[];
  added: string[];
  alreadySubscribed: string[];
  rejected: Array<{ expression: string; reason: string }>;
  connected: boolean;
  polling: boolean;
  timestampMs: number;
}

export async function setTelemetryWatchSetReceipt(
  receipt: TelemetryWatchSetReceipt,
): Promise<TelemetryWatchSetReceipt> {
  return invoke<TelemetryWatchSetReceipt>("set_telemetry_watch_set_receipt", { receipt });
}

export async function killAllOpenOcdProcesses(): Promise<string> {
  return invoke<string>("kill_all_openocd_processes");
}

// ── GDB ───────────────────────────────────────────────────────────────────

export async function startGdb(config: {
  elf_path: string | null; gdb_path: string | null;
}): Promise<GdbStatus> {
  return invoke<GdbStatus>("start_gdb", { config });
}

export async function connectGdbToOpenOcd(): Promise<ConnectGdbResult> {
  return invoke<ConnectGdbResult>("connect_gdb_to_openocd");
}

export async function getGdbStatus(): Promise<GdbStatus> {
  return invoke<GdbStatus>("get_gdb_status");
}

export async function stopGdb(): Promise<GdbStatus> {
  return invoke<GdbStatus>("stop_gdb");
}

export async function continueTarget(): Promise<GdbCommandResult> {
  return invoke<GdbCommandResult>("continue_target");
}

export async function interruptTarget(): Promise<GdbCommandResult> {
  return invoke<GdbCommandResult>("interrupt_target");
}

export async function resetHaltTarget(): Promise<GdbCommandResult> {
  return invoke<GdbCommandResult>("reset_halt_target");
}

export async function resetRunTarget(): Promise<GdbCommandResult> {
  return invoke<GdbCommandResult>("reset_run_target");
}

export async function configureGdbDisplayWatch(request: {
  expressions: string[];
}): Promise<DisplayWatchConfigResult> {
  return invoke<DisplayWatchConfigResult>("configure_gdb_display_watch", { request });
}

export async function pollGdbDisplay(request: {
  timeoutMs: number;
}): Promise<DisplayPollResult> {
  return invoke<DisplayPollResult>("poll_gdb_display", { request });
}

export async function watchPoll(request: {
  expressions: string[]; timeout_ms: number;
  mode: string; run_before_halt_ms: number;
}): Promise<WatchPollResult> {
  return invoke<WatchPollResult>("watch_poll", { request });
}

export interface TelemetryRecordInput {
  source: "gdb" | "stream" | string;
  key: string;
  label?: string | null;
  value?: number | null;
  text?: string | null;
  raw?: string | null;
  timestampMs?: number | null;
}

export async function recordTelemetrySamples(samples: TelemetryRecordInput[]): Promise<{ recorded: number }> {
  return invoke<{ recorded: number }>("record_telemetry_samples", { samples });
}

export async function writeGdbVariable(request: {
  expression: string; value: string; timeoutMs: number;
}): Promise<WriteGdbVariableResult> {
  return invoke<WriteGdbVariableResult>("write_gdb_variable", { request });
}

export async function writePidTransaction(request: {
  writes: Array<{ expression: string; value: string }>;
  timeoutMs?: number;
}): Promise<PidWriteTransactionResult> {
  return invoke<PidWriteTransactionResult>("pid_write_transaction", { request });
}

export async function evaluateExpression(request: {
  expression: string; timeout_ms: number;
}): Promise<EvaluateExpressionResult> {
  return invoke<EvaluateExpressionResult>("evaluate_expression", { request });
}

export async function readMemoryU32(address: string): Promise<EvaluateExpressionResult> {
  return invoke<EvaluateExpressionResult>("read_memory_u32", { address });
}

export async function readMemoryBytes(address: string, length: number): Promise<ReadMemoryBytesResult> {
  return invoke<ReadMemoryBytesResult>("read_memory_bytes", { address, length });
}

export async function monitorMdw(address: string, count: number): Promise<OpenOcdMonitorResult> {
  return invoke<OpenOcdMonitorResult>("monitor_mdw", { address, count });
}

export async function sendGdbMiCommand(command: string): Promise<GdbCommandResult> {
  return invoke<GdbCommandResult>("send_gdb_mi_command", { command });
}

export async function queryGdbMiCommand(command: string, timeoutMs = 2500): Promise<string> {
  return invoke<string>("query_gdb_mi_command", { command, timeoutMs });
}

// ── Serial ────────────────────────────────────────────────────────────────

export async function listSerialPorts(): Promise<SerialPortInfo[]> {
  return invoke<SerialPortInfo[]>("list_serial_ports");
}

export async function openSerial(request: {
  portName: string; baudRate: number; dataBits: number;
  stopBits: number; parity: string; flowControl: string; timeoutMs: number;
}): Promise<SerialStatus> {
  return invoke<SerialStatus>("open_serial", { request });
}

export async function closeSerial(): Promise<SerialStatus> {
  return invoke<SerialStatus>("close_serial");
}

export async function getSerialStatus(): Promise<SerialStatus> {
  return invoke<SerialStatus>("get_serial_status");
}

export async function getSerialExperimentStatus(): Promise<SerialExperimentStatus> {
  return invoke<SerialExperimentStatus>("serial_experiment_status");
}

export async function armSerialExperiment(request: {
  workspacePath?: string;
  portName: string;
  experimentName?: string;
  experimentRole: "identification-training" | "independent-validation";
  safetyAcknowledged: boolean;
  pcDisconnectNotSafetyAcknowledged: boolean;
}): Promise<SerialExperimentStatus> {
  return invoke<SerialExperimentStatus>("serial_experiment_arm", { request });
}

export async function listSerialExperiments(request: {
  workspacePath?: string;
} = {}): Promise<SerialExperimentListItem[]> {
  return invoke<SerialExperimentListItem[]>("serial_experiment_list", { request });
}

export async function startSerialExperiment(request: {
  confirmed: boolean;
  pcDisconnectNotSafetyAcknowledged: boolean;
}): Promise<SerialExperimentStatus> {
  return invoke<SerialExperimentStatus>("serial_experiment_start", { request });
}

export async function finishSerialExperiment(): Promise<SerialExperimentStatus> {
  return invoke<SerialExperimentStatus>("serial_experiment_finish", { request: { confirmed: true } });
}

export async function abortSerialExperiment(reason: string): Promise<SerialExperimentStatus> {
  return invoke<SerialExperimentStatus>("serial_experiment_abort", { request: { confirmed: true, reason } });
}

export async function writeSerial(request: { data: number[] }): Promise<SerialStatus> {
  return invoke<SerialStatus>("write_serial", { request });
}

// Virtual MCU / serial fixture. These commands use the same telemetry framing as a
// target device, so Control Lab can be exercised without physical hardware.
export interface VirtualMcuStatus {
  running: boolean;
  seed?: number | null;
  samplePeriodMs?: number | null;
  portName?: string | null;
  sessionId?: string | null;
  emittedSamples?: number;
  lastError?: string | null;
  message?: string | null;
  [key: string]: unknown;
}

export interface VirtualMcuRunBundles {
  runId: string;
  runDir: string;
  trainingSamples: number;
  validationSamples: number;
  trainingBundleDir: string;
  validationBundleDir: string;
}

export async function virtualMcuStart(options: { seed?: number; samplePeriodMs?: number } = {}): Promise<VirtualMcuStatus> {
  return invoke<VirtualMcuStatus>("virtual_mcu_start", {
    request: {
      seed: options.seed ?? null,
      samplePeriodMs: options.samplePeriodMs ?? null,
    },
  });
}

export async function virtualMcuStop(): Promise<VirtualMcuStatus> {
  return invoke<VirtualMcuStatus>("virtual_mcu_stop");
}

export async function virtualMcuStatus(): Promise<VirtualMcuStatus> {
  return invoke<VirtualMcuStatus>("virtual_mcu_status");
}

export async function virtualMcuGenerateRunBundles(options: {
  workspacePath?: string;
  seed?: number;
  trainingDurationMs?: number;
  validationDurationMs?: number;
  samplePeriodMs?: number;
} = {}): Promise<VirtualMcuRunBundles> {
  return invoke<VirtualMcuRunBundles>("virtual_mcu_generate_run_bundles", {
    request: {
      workspacePath: options.workspacePath ?? null,
      seed: options.seed ?? null,
      trainingDurationMs: options.trainingDurationMs ?? null,
      validationDurationMs: options.validationDurationMs ?? null,
      samplePeriodMs: options.samplePeriodMs ?? null,
    },
  });
}

// ── MCP Server ───────────────────────────────────────────────────────────

export async function startMcpServer(port?: number): Promise<McpServerStatus> {
  return invoke<McpServerStatus>("start_mcp_server", { port: port ?? null });
}

export async function stopMcpServer(): Promise<McpServerStatus> {
  return invoke<McpServerStatus>("stop_mcp_server");
}

export async function getMcpStatus(): Promise<McpServerStatus> {
  return invoke<McpServerStatus>("get_mcp_status");
}

export type McpSessionHealth = {
  health?: string;
  targetState?: string;
  gdbRunning?: boolean;
  openocdRunning?: boolean;
  mcpRunning?: boolean;
  safeReadVariables?: boolean;
  safeWriteVariables?: boolean;
  suggestRecovery?: boolean;
  gdbLikelyWedged?: boolean;
  safeTelemetryOnly?: boolean;
  suggestedWorkflow?: string;
  recommendedTool?: string;
  nextTool?: string;
  nextArgs?: unknown;
  recommendedAction?: string;
  recentTimeouts?: number;
  recentErrors?: Array<{ toolName?: string; summary?: string; detail?: string; timestampMs?: number }>;
  [key: string]: unknown;
};

export type McpPermissionPolicy = {
  levels?: string[];
  tools?: Array<{ name: string; level: string; confirmRequired: boolean; note?: string }>;
  [key: string]: unknown;
};

export async function getMcpSessionHealthSnapshot(): Promise<McpSessionHealth> {
  return invoke<McpSessionHealth>("get_mcp_session_health_snapshot");
}

export async function getMcpPermissionPolicySnapshot(): Promise<McpPermissionPolicy> {
  return invoke<McpPermissionPolicy>("get_mcp_permission_policy_snapshot");
}

// ── Claude Project Setup ─────────────────────────────────────────────────

export async function getDefaultMcpProxyPath(): Promise<string> {
  return invoke<string>("get_default_mcp_proxy_path");
}

export async function setupClaudeOctolinkProject(
  request: SetupClaudeProjectRequest,
): Promise<SetupClaudeProjectResult> {
  return invoke<SetupClaudeProjectResult>("setup_claude_octolink_project", { request });
}

// ── Backend ───────────────────────────────────────────────────────────────

export async function getBackendStatus(): Promise<BackendStatus> {
  return invoke<BackendStatus>("get_backend_status");
}

export async function checkToolchain(): Promise<ToolStatus[]> {
  return invoke<ToolStatus[]>("check_toolchain");
}

export interface WorkspaceHealthRequest {
  elfPath?: string | null;
  gdbExePath?: string | null;
  ocdExePath?: string | null;
  ocdScriptsDir?: string | null;
  interfaceCfg?: string | null;
  targetCfg?: string | null;
  serialPortName?: string | null;
  mcpProxyPath?: string | null;
}

export interface WorkspaceHealthItem {
  id: string;
  label: string;
  status: "ok" | "warn" | "fail" | string;
  message: string;
  fixHint: string;
}

export async function checkWorkspaceHealth(request: WorkspaceHealthRequest): Promise<WorkspaceHealthItem[]> {
  return invoke<WorkspaceHealthItem[]>("check_workspace_health", { request });
}

// ── Window (fallback) ─────────────────────────────────────────────────────

export async function agentChatCompletion(request: {
  endpoint: string;
  apiKey: string;
  body: unknown;
  timeoutMs?: number;
  requestId?: string;
}): Promise<unknown> {
  return invoke<unknown>("agent_chat_completion", { request });
}

export async function cancelAgentRequest(requestId: string): Promise<boolean> {
  return invoke<boolean>("cancel_agent_request", { requestId });
}

export interface TelemetrySampleSnapshot {
  timestampMs: number;
  source: string;
  key: string;
  label: string | null;
  value: number | null;
  text: string | null;
  raw: string | null;
}

export interface TelemetrySeriesSnapshot {
  source: string;
  key: string;
  label: string | null;
  count: number;
  samples: TelemetrySampleSnapshot[];
}

export interface TelemetryHistorySnapshotResult {
  generatedAtMs: number;
  series: TelemetrySeriesSnapshot[];
}

export async function getTelemetryHistorySnapshot(request: {
  source?: string | null;
  key?: string | null;
  timeWindowMs?: number;
  sinceMs?: number;
  limitPerSeries?: number;
  maxSeries?: number;
}): Promise<TelemetryHistorySnapshotResult> {
  return invoke<TelemetryHistorySnapshotResult>("get_telemetry_history_snapshot", { request });
}

export async function windowMinimize(): Promise<void> {
  return invoke("octolink_window_minimize");
}

export async function windowToggleMaximize(): Promise<void> {
  return invoke("octolink_window_toggle_maximize");
}

export async function windowClose(): Promise<void> {
  return invoke("octolink_window_close");
}

// ── Generic window commands (any label) ──────────────────────────────────

export async function windowMinimizeLabel(label: string): Promise<void> {
  return invoke("window_minimize", { label });
}

export async function windowToggleMaximizeLabel(label: string): Promise<void> {
  return invoke("window_toggle_maximize", { label });
}

export async function windowCloseLabel(label: string): Promise<void> {
  return invoke("window_close", { label });
}

// ── Agent Debug Inspector ─────────────────────────────────────────────────

export async function openAgentDebugInspector(): Promise<void> {
  return invoke("open_agent_debug_inspector");
}

export async function openPidTunerWindow(): Promise<void> {
  return invoke("open_pid_tuner_window");
}

export async function openOctoPet(): Promise<void> {
  return invoke("open_octo_pet");
}

export async function moveOctoPetByDelta(dx: number, dy: number): Promise<void> {
  return invoke("move_octo_pet_by_delta", {
    dx: Math.round(dx),
    dy: Math.round(dy),
  });
}

export async function octopetGetPosition(): Promise<[number, number]> {
  return invoke<[number, number]>("octopet_get_position");
}

export async function octopetSetPosition(x: number, y: number): Promise<void> {
  return invoke("octopet_set_position", { x, y });
}

export interface InspectorTargetSummary {
  gdbRunning: boolean;
  targetState: string;
  connected: boolean;
  pc: string | null;
  currentFunction: string | null;
  currentFile: string | null;
  currentLine: number | null;
  stopReason: string | null;
  elfPath: string | null;
}

export interface InspectorBreakpointInfo {
  id: string;
  type: string;
  enabled: boolean;
  address: string | null;
  function: string | null;
  file: string | null;
  line: number | null;
  condition: string | null;
  hitCount: number;
}

export interface InspectorVariableInfo {
  expression: string;
  value: string | null;
  error: string | null;
  lastUpdateMs: number;
  history?: Array<{
    timestampMs: number;
    value: string | null;
    error: string | null;
  }>;
}

export interface InspectorTimelineEntry {
  id: number;
  timestampMs: number;
  eventType: string;
  toolName: string;
  summary: string;
  detail: string | null;
  success: boolean;
  file: string | null;
  line: number | null;
}

export interface InspectorSourceLocationInfo {
  file: string;
  line: number;
  function: string | null;
  pc: string | null;
  updatedAtMs: number;
}

export interface DebugInspectorStateSnapshot {
  target: InspectorTargetSummary;
  breakpoints: InspectorBreakpointInfo[];
  variables: InspectorVariableInfo[];
  timeline: InspectorTimelineEntry[];
  currentSourceLocation: InspectorSourceLocationInfo | null;
  generatedAtMs: number;
}

export async function getAgentDebugInspectorState(): Promise<DebugInspectorStateSnapshot> {
  return invoke<DebugInspectorStateSnapshot>("get_agent_debug_inspector_state");
}

export async function clearAgentDebugInspectorTimeline(): Promise<void> {
  return invoke("clear_agent_debug_inspector_timeline");
}

export interface InspectorSourceReadResult {
  normalizedPath: string;
  exists: boolean;
  content: string | null;
  error: string | null;
}

export async function getAgentDebugSource(
  file: string,
  sourceRoot?: string | null,
): Promise<InspectorSourceReadResult> {
  return invoke<InspectorSourceReadResult>("get_agent_debug_source", {
    file,
    sourceRoot: sourceRoot ?? null,
  });
}

export interface SourceFileEntry {
  name: string;
  path: string;
  isDir: boolean;
}

export async function listSourceFiles(
  dir: string,
  maxDepth?: number,
): Promise<SourceFileEntry[]> {
  return invoke<SourceFileEntry[]>("list_source_files", {
    dir,
    maxDepth: maxDepth ?? null,
  });
}

// ── Breakpoint / Step wrappers (via sendGdbMiCommand — legacy) ───────────

export async function gdbSetBreakpoint(location: string): Promise<GdbCommandResult> {
  return sendGdbMiCommand(`-break-insert "${escapeGdbMiArgument(location)}"`);
}

export async function gdbDeleteBreakpoint(id: string): Promise<GdbCommandResult> {
  return sendGdbMiCommand(`-break-delete ${id}`);
}

export async function gdbListBreakpoints(): Promise<GdbCommandResult> {
  return sendGdbMiCommand("-break-list");
}

export async function targetStep(): Promise<GdbCommandResult> {
  return sendGdbMiCommand("-exec-step");
}

export async function targetNext(): Promise<GdbCommandResult> {
  return sendGdbMiCommand("-exec-next");
}

function escapeGdbMiArgument(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, "\\\"");
}

// ── Inspector Debug Commands (dedicated Tauri commands) ─────────────────

export interface InspectorBpResult {
  success: boolean;
  breakpointId: string | null;
  file: string | null;
  line: number | null;
  message: string;
}

export interface InspectorStepResult {
  success: boolean;
  file: string | null;
  line: number | null;
  function: string | null;
  message: string;
}

export interface InspectorInterruptResult {
  success: boolean;
  file: string | null;
  line: number | null;
  function: string | null;
  message: string;
}

export interface InspectorContinueResult {
  success: boolean;
  message: string;
}

export async function inspectorSetBreakpoint(location: string): Promise<InspectorBpResult> {
  return invoke<InspectorBpResult>("inspector_set_breakpoint", { location });
}

export async function inspectorDeleteBreakpoint(id: string): Promise<InspectorBpResult> {
  return invoke<InspectorBpResult>("inspector_delete_breakpoint", { id });
}

export async function inspectorListBreakpoints(): Promise<InspectorBreakpointInfo[]> {
  return invoke<InspectorBreakpointInfo[]>("inspector_list_breakpoints");
}

export async function inspectorStepInto(): Promise<InspectorStepResult> {
  return invoke<InspectorStepResult>("inspector_step_into");
}

export async function inspectorStepOver(): Promise<InspectorStepResult> {
  return invoke<InspectorStepResult>("inspector_step_over");
}

export async function inspectorStepOut(): Promise<InspectorStepResult> {
  return invoke<InspectorStepResult>("inspector_step_out");
}

export async function inspectorInterruptTarget(): Promise<InspectorInterruptResult> {
  return invoke<InspectorInterruptResult>("inspector_interrupt_target");
}

export async function inspectorContinueTarget(): Promise<InspectorContinueResult> {
  return invoke<InspectorContinueResult>("inspector_continue_target");
}
