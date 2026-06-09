/**
 * Agent Debug Inspector type definitions
 * Interfaces reserved for GDB source listing, breakpoint management, variable tracking
 */

// ── Target State ────────────────────────────────────────────────────────────

export interface InspectorTargetState {
  /** GDB running state */
  gdbRunning: boolean;
  /** Target chip running/paused */
  targetRunning: boolean;
  /** Current PC address */
  pc?: string | null;
  /** Current function name */
  currentFunction?: string | null;
  /** Current source file */
  currentFile?: string | null;
  /** Current line number */
  currentLine?: number | null;
  /** Last stop reason */
  stopReason?: string | null;
  /** ELF path */
  elfPath?: string | null;
}

// ── Breakpoints ─────────────────────────────────────────────────────────────

export interface InspectorBreakpoint {
  id: string;
  type: string;
  enabled: boolean;
  address?: string | null;
  function?: string | null;
  file?: string | null;
  line?: number | null;
  condition?: string | null;
  hitCount: number;
}

// ── Variable Snapshot ───────────────────────────────────────────────────────

export interface InspectorVariable {
  expression: string;
  value: string | null;
  type?: string | null;
  error?: string | null;
  lastUpdateMs: number;
}

// ── Agent Debug Event (Timeline) ────────────────────────────────────────────

export type InspectorEventType =
  | "mcp_start"
  | "mcp_stop"
  | "mcp_tool_call"
  | "target_continue"
  | "target_interrupt"
  | "target_step"
  | "target_reset"
  | "breakpoint_set"
  | "breakpoint_hit"
  | "breakpoint_delete"
  | "expression_eval"
  | "memory_read"
  | "variable_write"
  | "error"
  | "info";

export interface InspectorTimelineEvent {
  id: string;
  timestamp: number;
  type: InspectorEventType;
  /** Event title */
  title: string;
  /** Event detail (optional) */
  detail?: string | null;
  /** Associated MCP tool name */
  toolName?: string | null;
  /** Whether succeeded */
  success?: boolean;
  /** Source file associated with this event */
  file?: string | null;
  /** Source line associated with this event */
  line?: number | null;
}

// ── Source Location ─────────────────────────────────────────────────────

export interface InspectorSourceLocation {
  file: string;
  line: number;
  function?: string | null;
  pc?: string | null;
  updatedAtMs: number;
}

// ── Inspector Global State ──────────────────────────────────────────────────

export interface InspectorState {
  /** MCP server status */
  mcpRunning: boolean;
  mcpPort: number | null;
  /** Target status */
  target: InspectorTargetState;
  /** Breakpoint list */
  breakpoints: InspectorBreakpoint[];
  /** Recent variables */
  variables: InspectorVariable[];
  /** Agent debug timeline */
  timeline: InspectorTimelineEvent[];
  /** Current source location set by debug_open_source_location or step/interrupt */
  currentSourceLocation?: InspectorSourceLocation | null;
  /** Last refresh time */
  lastRefreshMs: number | null;
}
