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
  EvaluateExpressionResult, WriteGdbVariableResult,
  ReadMemoryBytesResult, OpenOcdMonitorResult, McpServerStatus,
  SetupClaudeProjectRequest, SetupClaudeProjectResult,
} from "../types/gdb";
import type {
  ListElfSymbolsResult, GdbTypeInfo, GdbListVariablesResult,
  GdbExpandExpressionResult,
} from "../types/symbols";
import type { SerialPortInfo, SerialStatus } from "../types/serial";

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

export async function writeGdbVariable(request: {
  expression: string; value: string; timeoutMs: number;
}): Promise<WriteGdbVariableResult> {
  return invoke<WriteGdbVariableResult>("write_gdb_variable", { request });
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

export async function writeSerial(request: { data: number[] }): Promise<SerialStatus> {
  return invoke<SerialStatus>("write_serial", { request });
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

// ── Window (fallback) ─────────────────────────────────────────────────────

export async function windowMinimize(): Promise<void> {
  return invoke("octolink_window_minimize");
}

export async function windowToggleMaximize(): Promise<void> {
  return invoke("octolink_window_toggle_maximize");
}

export async function windowClose(): Promise<void> {
  return invoke("octolink_window_close");
}
