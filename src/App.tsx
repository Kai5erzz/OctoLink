import { useState, useEffect, useRef, useMemo, useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open, save } from "@tauri-apps/plugin-dialog";
import { getCurrentWindow } from "@tauri-apps/api/window";
import "./App.css";

// ── Types ───────────────────────────────────────────────────────────────────

interface BackendStatus {
  app_name: string;
  backend: string;
  status: string;
  version: string;
  message: string;
}

interface ToolStatus {
  name: string;
  command: string;
  available: boolean;
  version?: string | null;
  error?: string | null;
}

interface OpenOcdConfig {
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

interface DisplayWatchItem {
  index: number;
  expression: string;
}

interface DisplayWatchConfigResult {
  success: boolean;
  displayMap: DisplayWatchItem[];
  rawResponse: string;
  error?: string | null;
}

interface DisplayPollValue {
  index: number;
  expression: string;
  success: boolean;
  value?: string | null;
  rawLine: string;
  error?: string | null;
  timestampMs: number;
}

interface DisplayPollResult {
  success: boolean;
  values: DisplayPollValue[];
  rawResponse: string;
  elapsedMs: number;
  error?: string | null;
}

interface OpenOcdPreset {
  name: string;
  interface_cfg: string;
  target_cfg: string;
  adapter_speed: number;
  description: string;
}

interface OpenOcdStatus {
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

interface OpenOcdLogEvent {
  stream: string;
  line: string;
  timestamp_ms: number;
}

interface GdbStatus {
  running: boolean;
  pid?: number | null;
  elf_path?: string | null;
  connected_to_target: boolean;
  target_state: string;
  last_stop_reason?: string | null;
  last_exit_code?: number | null;
  message: string;
}

interface GdbLogEvent {
  stream: string;
  line: string;
  timestamp_ms: number;
}

interface GdbCommandResult {
  sent: boolean;
  command: string;
  message: string;
}

interface ConnectGdbResult {
  sent: boolean;
  command: string;
  success: boolean;
  status: GdbStatus;
  message: string;
  raw_response?: string | null;
}

interface EvaluateExpressionResult {
  expression: string;
  success: boolean;
  value?: string | null;
  raw_response: string;
  error?: string | null;
}

interface ReadMemoryBytesResult {
  address: string;
  length: number;
  success: boolean;
  raw_response: string;
  contents_hex?: string | null;
  bytes?: number[] | null;
  u32_le?: number | null;
  error?: string | null;
}

interface OpenOcdMonitorResult {
  command: string;
  success: boolean;
  raw_response: string;
  parsed_value?: string | null;
  error?: string | null;
}

interface ResolvedWatchExpression {
  expression: string;
  address: number;
  size: number;
  valueType: string;
  addressRaw: string;
  sizeRaw: string;
}

interface WatchExpressionResult {
  expression: string;
  success: boolean;
  value?: string | null;
  error?: string | null;
  raw_response: string;
  timestamp_ms: number;
}

interface BatchEvaluateResult {
  results: WatchExpressionResult[];
  success_count: number;
  error_count: number;
  elapsed_ms: number;
}

interface WatchVariable {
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

interface WatchPollResult {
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

type WatchMode = "gdb_display_poll" | "halted_snapshot" | "sample_running" | "halt_read_resume" | "running_read" | "openocd_memory_sample";

// ── Chart / History types ─────────────────────────────────────────────────

interface WatchSamplePoint {
  t: number;
  value: number;
  raw: string;
  sessionId?: number;
}

type WatchHistoryMap = Record<string, WatchSamplePoint[]>;

interface SessionMarker { id: string; t: number; label: string; sessionId?: number; }

type CsvExportMode = "wide" | "long";

// ── Stream / Serial types ──────────────────────────────────────────────────

type StreamDecoderMode = "raw" | "line_kv" | "json_lines" | "octolink_binary";
type LogTab = "gdb" | "openocd" | "serial";

interface SerialPortInfo { portName: string; portType: string; manufacturer?: string | null; product?: string | null; serialNumber?: string | null; vid?: number | null; pid?: number | null; }
interface SerialStatus { open: boolean; portName?: string | null; baudRate?: number | null; rxBytes: number; txBytes: number; lastError?: string | null; message: string; }
interface SerialRxEvent { portName: string; bytes: number[]; textLossy: string; timestampMs: number; }
interface SerialTerminalLine { id: string; t: number; direction: "rx"|"tx"|"system"; text: string; hex: string; bytes: number[]; }
interface StreamVariable { key: string; varId?: number; name: string; displayName?: string; valueType: WatchVariable["value_type"]; source: "serial"; unit?: string; shape?: number[]; lastRaw?: string | null; lastValue?: number | string | number[] | null; lastDisplayValue?: string; lastUpdateMs?: number | null; sampleCount: number; stale?: boolean; }
interface StreamSamplePoint { t: number; value: number; raw: string; source: "serial"; }

// ── Dashboard Canvas types ───────────────────────────────────────────────

type DashboardWidgetType = "live_plot" | "numeric_card" | "bitfield" | "bar_array" | "matrix" | "status_led" | "raw_text";

interface DashboardWidget {
  id: string;
  type: DashboardWidgetType;
  title: string;
  layout: { x: number; y: number; w: number; h: number };
  bindings: WidgetBinding[];
  config: Record<string, unknown>;
}

interface WidgetBinding {
  expression: string;
  valueType: WatchVariable["value_type"];
  source?: "watch" | "memory" | "stream";
  shape?: number[];
  addressExpression?: string;
  label?: string;
  scale?: number;
  offset?: number;
}

interface DashboardCanvas {
  schemaVersion: 1;
  kind: "octolink.dashboard";
  name: string;
  createdAt: string;
  updatedAt: string;
  layout: { cols: number; rowHeight: number };
  widgets: DashboardWidget[];
}

interface WorkspaceSymbolsState {
  elfPath?: string;
  loadSource?: "none"|"cache"|"offline-gdb"|"offline-gdb+nm"|"runtime-gdb"|"fallback-runtime"|"nm-fallback"|"error"|"workspace";
  loadMessage?: string;
  cacheStats?: { variables: number; typeInfo: number; expanded: number };

  variables?: GdbVariableSymbol[];
  sourceFiles?: string[];
  typeInfoByExpression?: Record<string, GdbTypeInfo>;
  expandedByExpression?: Record<string, GdbExpandExpressionResult>;

  ui?: {
    selectedSourceFile?: string;
    variableSearch?: string;
    expandedVariableIds?: Record<string, boolean>;
    selectedVariableNodeId?: string | null;
    collapsedVariableFileGroups?: Record<string, boolean>;
    collapsedSourceDirs?: Record<string, boolean>;
    symbolSearch?: string;
    includeFunctions?: boolean;
    symbolTypeFilter?: "all" | "variables" | "functions";
  };

  recent?: {
    recentWatchExpressions?: string[];
    recentAddedExpressions?: string[];
  };
}

interface OctoLinkWorkspace {
  kind: "octolink.workspace"; schemaVersion: 1; name: string; createdAt: string; updatedAt: string;
  paths: { elfPath: string; gdbExePath: string; toolchainBinDir: string; openocdExePath: string; openocdScriptsDir: string };
  openocd: { mode: string; cfgFile: string; interfaceCfg: string; targetCfg: string; adapterSpeed: string; extraCommands: string; disableTelnetTcl: boolean; deviceProfile: string };
  watch: { mode: string; intervalMs: number; variables: Array<{ expression: string; valueType: string; enabled: boolean; plotVisible: boolean; color?: string; lineWidth?: number; yMode?: string; yMin?: number; yMax?: number; yScale?: number }> };
  plot: { windowSec: number; yZoom: number; autoScaleY: boolean; yScaleMode: string; xMode: string; xZoom?: number; xPan?: number };
  dashboard: DashboardCanvas;
  stream?: { serial: { portName: string; baudRate: number; dataBits: number; stopBits: number; parity: string; flowControl: string; decoderMode: StreamDecoderMode; terminalViewMode?: "text"|"hex"|"mixed"; appendNewline?: "none"|"lf"|"crlf" }; variables: Array<{ key: string; varId?: number; name: string; displayName?: string; valueType: WatchVariable["value_type"]; unit?: string; shape?: number[] }> };
  symbols?: WorkspaceSymbolsState;
  ui: { language: "zh"|"en"; showLogs: boolean; logTab: string; activeLeftTab?: string; dashboardMode?: string; leftPanelWidth?: number; rightPanelWidth?: number; consoleHeight?: number };
}

// ── ELF Symbol Browser types ─────────────────────────────────────────────

interface ElfSymbol {
  name: string;
  address: string;
  size?: number | null;
  symbolType: string;
  sectionHint: string;
  isFunction: boolean;
  isVariable: boolean;
}

interface ListElfSymbolsResult {
  success: boolean;
  symbols: ElfSymbol[];
  rawCount: number;
  elapsedMs: number;
  command: string;
  error?: string | null;
}

interface GdbTypeInfo {
  expression: string;
  success: boolean;
  typeName?: string | null;
  rawWhatis: string;
  rawPtype?: string | null;
  valueTypeHint?: string | null;
  drawable: boolean;
  expandable: boolean;
  error?: string | null;
}

interface GdbVariableSymbol {
  name: string;
  sourceFile: string;
  sourcePath?: string | null;
  declaration: string;
  typeText?: string | null;
  expression: string;
  isStatic: boolean;
  isFunction: boolean;
}

interface GdbListVariablesResult {
  success: boolean;
  variables: GdbVariableSymbol[];
  sourceFiles: string[];
  rawResponse: string;
  elapsedMs: number;
  error?: string | null;
  diagnostics?: unknown;
}

interface GdbExpressionChild {
  name: string;
  expression: string;
  typeName?: string | null;
  valueTypeHint?: string | null;
  drawable: boolean;
  expandable: boolean;
  childKind: "field" | "array_item";
}

interface GdbExpandExpressionResult {
  success: boolean;
  expression: string;
  typeName?: string | null;
  children: GdbExpressionChild[];
  rawPtype: string;
  error?: string | null;
}

interface SourceFileTreeNode {
  id: string;
  name: string;
  fullPath?: string;
  displayPath?: string;
  isFile: boolean;
  count: number;
  children: SourceFileTreeNode[];
}

interface VariableTreeNode {
  id: string;
  name: string;
  expression: string;
  sourceFile: string;
  sourcePath?: string | null;
  typeName?: string | null;
  valueTypeHint?: string | null;
  drawable: boolean;
  expandable: boolean;
  loadedChildren: boolean;
  loadingChildren: boolean;
  children?: VariableTreeNode[];
  raw?: unknown;
}

const CHART_COLORS = ["#d97706", "#2563eb", "#16a34a", "#9333ea", "#dc2626", "#0891b2"];

// ── Profile System ─────────────────────────────────────────────────────────

type PlotYScaleMode = "global" | "per_channel" | "stacked";
type PlotXMode = "auto_fit" | "rolling" | "full_history";

interface PlotChannelConfig {
  visible: boolean;
  color: string;
  lineWidth: number;
  yMode: "auto" | "manual";
  yMin?: number;
  yMax?: number;
  yScale: number;
}

// ── Classic Plot Source Mode ─────────────────────────────────────────────

type ClassicPlotSourceMode = "gdb" | "stream" | "mixed";

// ── Toast system types ───────────────────────────────────────────────────

interface AppToast {
  id: string;
  type: "info" | "success" | "warning" | "error";
  title: string;
  message?: string;
  createdAt: number;
  timeoutMs?: number;
}

interface OctoLinkProfile {
  schemaVersion: 1;
  name: string;
  createdAt: string;
  updatedAt: string;
  paths: {
    elfPath: string;
    gdbExePath: string;
    toolchainBinDir: string;
  };
  openocd: {
    mode: "custom" | "split";
    executablePath: string;
    scriptsDir: string;
    cfgFile: string;
    interfaceCfg: string;
    targetCfg: string;
    adapterSpeed: string;
    extraCommands: string;
    disableTelnetTcl: boolean;
    deviceProfile: string;
  };
  watch: {
    mode: WatchMode;
    intervalMs: number;
    variables: Array<{
      expression: string;
      valueType: WatchVariable["value_type"];
      plotVisible: boolean;
      color?: string;
      lineWidth?: number;
      yMode?: "auto" | "manual";
      yMin?: number;
      yMax?: number;
      yScale?: number;
    }>;
  };
  plot: {
    windowSec: number;
    yZoom: number;
    autoScaleY: boolean;
    yScaleMode: PlotYScaleMode;
    xMode: PlotXMode;
    xZoom?: number;
    xPan?: number; // kept for backward compat, not shown in UI
  };
  ui: {
    language: "zh" | "en";
    showLogs: boolean;
    logTab: "gdb" | "openocd";
  };
}

interface RecentProfile {
  path: string;
  name: string;
  updatedAt: string;
}

// ── App Component ───────────────────────────────────────────────────────────

const DEFAULT_ELF_PATH = String.raw`D:\User\Project\Nyquist-car\code_ver_003\nyquist_car\nyquist_car_ver_00\build\car_chassis.elf`;
const MAX_LOG_LINES = 800;

// ── Live Plot Canvas Component ──────────────────────────────────────────

function LivePlotCanvas({
  watchVars,
  historyRef,
  visibleIds,
  plotChannelCfg,
  windowSec,
  version,
  autoScale,
  emptyMessage,
  yZoom,
  yScaleMode,
  plotXMode,
  xZoom = 1,
  xPan: _xPan = 1,
  selectedWatchId,
  lang,
  markers,
}: {
  watchVars: WatchVariable[];
  historyRef: React.RefObject<WatchHistoryMap>;
  visibleIds: Record<string, boolean>;
  plotChannelCfg: Record<string, PlotChannelConfig>;
  windowSec: number;
  version: number;
  autoScale: boolean;
  emptyMessage: string;
  yZoom: number;
  yScaleMode: PlotYScaleMode;
  plotXMode: PlotXMode;
  xZoom?: number;
  xPan?: number;
  selectedWatchId: string | null;
  lang: string;
  markers: SessionMarker[];
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [resizeVersion, setResizeVersion] = useState(0);
  const [plotHover, setPlotHover] = useState<{ x: number; y: number; t: number; points: { expr: string; value: number; color: string; sessionId?: number }[] } | null>(null);
  const timeRangeRef = useRef({ tStart: 0, tEnd: 0, padLeft: 72, padTop: 20, plotW: 0, plotH: 0 });
  const lockedYRangeRef = useRef<{ min: number; max: number } | null>(null);
  const prevAutoScaleRef = useRef(autoScale);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setResizeVersion((v) => v + 1));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;
    const ctx = canvas.getContext("2d")!;
    if (!canvas.getContext("2d")) return;

    const rect = container.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.floor(rect.width * dpr);
    canvas.height = Math.floor(rect.height * dpr);
    canvas.style.width = `${rect.width}px`;
    canvas.style.height = `${rect.height}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const W = rect.width;
    const H = rect.height;

    // Read theme-aware plot colors from CSS variables
    const cs = getComputedStyle(document.documentElement);
    const cv = (name: string, fb: string) => cs.getPropertyValue(name).trim() || fb;
    const plotBg = cv("--plot-bg", "#fdf8f0");
    const plotGrid = cv("--plot-grid", "#e8e0d4");
    const plotBorder = cv("--plot-border", "#d0c8b8");
    const plotMuted = cv("--plot-muted", "#817566");

    ctx.fillStyle = plotBg;
    ctx.fillRect(0, 0, W, H);

    const PAD = { top: 20, right: 18, bottom: 28, left: 72 };
    const plotW = W - PAD.left - PAD.right;
    const plotH = H - PAD.top - PAD.bottom;

    const visible = watchVars.filter((v) => {
      const cfg = plotChannelCfg[v.id];
      return cfg ? cfg.visible : visibleIds[v.id] === true;
    });

    // ── Tick helpers ─────────────────────────────────────────────────
    function niceNum(range: number, round: boolean): number {
      if (range <= 0) return 1;
      const exponent = Math.floor(Math.log10(range));
      const fraction = range / Math.pow(10, exponent);
      let nice: number;
      if (round) {
        if (fraction < 1.5) nice = 1;
        else if (fraction < 3) nice = 2;
        else if (fraction < 7) nice = 5;
        else nice = 10;
      } else {
        if (fraction <= 1) nice = 1;
        else if (fraction <= 2) nice = 2;
        else if (fraction <= 5) nice = 5;
        else nice = 10;
      }
      return nice * Math.pow(10, exponent);
    }

    function computeNiceTicks(min: number, max: number, maxTicks = 5): number[] {
      if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return [min ?? 0, max ?? 1];
      const range = niceNum(max - min, false);
      const step = niceNum(range / Math.max(1, maxTicks - 1), true);
      const niceMin = Math.floor(min / step) * step;
      const niceMax = Math.ceil(max / step) * step;
      const ticks: number[] = [];
      for (let v = niceMin; v <= niceMax + step * 0.5; v += step) {
        ticks.push(parseFloat(v.toPrecision(12)));
      }
      return ticks.slice(0, maxTicks + 2);
    }

    function formatTickValue(value: number): string {
      const abs = Math.abs(value);
      if (!Number.isFinite(value)) return "";
      if (abs >= 1000000) return value.toExponential(2);
      if (abs >= 10000) return value.toFixed(0);
      if (abs >= 100) return value.toFixed(1).replace(/\.0$/, "");
      if (abs >= 1) return value.toFixed(2).replace(/\.?0+$/, "");
      return value.toFixed(4).replace(/\.?0+$/, "");
    }

    function computeTimeTicks(ts: number, te: number, maxTicks = 6): number[] {
      const span = Math.max(1, te - ts);
      const step = niceNum(span / Math.max(1, maxTicks - 1), true);
      const first = Math.ceil(ts / step) * step;
      const ticks: number[] = [];
      for (let t = first; t <= te + step * 0.5; t += step) {
        ticks.push(parseFloat(t.toPrecision(12)));
      }
      return ticks.slice(0, maxTicks + 2);
    }

    function formatTimeTick(t: number, ts: number, te: number): string {
      const span = te - ts;
      if (span <= 10000) return `+${((t - ts) / 1000).toFixed(2)}s`;
      if (span <= 120000) return `+${((t - ts) / 1000).toFixed(1)}s`;
      return new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    }

    // ── Helper functions ─────────────────────────────────────────────
    function clampNum(v: number, lo: number, hi: number): number {
      if (!Number.isFinite(v)) return lo;
      return Math.max(lo, Math.min(hi, v));
    }

    function getFiniteTimeBounds(pts: { t: number }[]): { tMin: number; tMax: number; dataSpan: number } | null {
      let tMin = Infinity;
      let tMax = -Infinity;
      for (const p of pts) {
        if (!Number.isFinite(p.t)) continue;
        if (p.t < tMin) tMin = p.t;
        if (p.t > tMax) tMax = p.t;
      }
      if (!Number.isFinite(tMin) || !Number.isFinite(tMax)) return null;
      return { tMin, tMax, dataSpan: Math.max(0, tMax - tMin) };
    }

    // ── Compute time range ───────────────────────────────────────────
    function computePlotTimeRange(
      allPts: { t: number }[],
      wSec: number,
      mode: PlotXMode,
      xZoomArg: number = 1,
    ): { tStart: number; tEnd: number; debugDataSpan: number } {
      const now = Date.now();
      const baseWindowMs = Math.max(1000, wSec * 1000);
      const zoom = clampNum(xZoomArg, 0.2, 10);
      const bounds = getFiniteTimeBounds(allPts);

      // No valid data: show a default window ending at now
      if (!bounds) {
        return { tStart: now - baseWindowMs, tEnd: now, debugDataSpan: 0 };
      }

      const { tMin, tMax, dataSpan } = bounds;

      // ── rolling ────────────────────────────────────────────────────
      if (mode === "rolling") {
        const visibleSpan = baseWindowMs / zoom;
        if (dataSpan < visibleSpan) {
          // Warm-up: anchor LEFT at first data point, curve铺开 from left to right
          return { tStart: tMin, tEnd: tMin + visibleSpan, debugDataSpan: dataSpan };
        }
        // Normal scrolling: right edge = latest data point, old data scrolls left
        return { tStart: tMax - visibleSpan, tEnd: tMax, debugDataSpan: dataSpan };
      }

      // ── full_history ───────────────────────────────────────────────
      if (mode === "full_history") {
        const minSpan = 1000;
        const rawSpan = Math.max(dataSpan, minSpan);
        const pad = Math.max(rawSpan * 0.03, 80);
        const fullStart = tMin - pad;
        const fullEnd = tMax + pad;
        const fullSpan = Math.max(minSpan, fullEnd - fullStart);

        if (zoom <= 1.001) {
          // Show entire history, completely ignoring windowSec
          return { tStart: fullStart, tEnd: fullEnd, debugDataSpan: dataSpan };
        }

        // xZoom > 1: zoom into recent portion of full history, right-aligned
        const visibleSpan = Math.max(minSpan, fullSpan / zoom);
        return { tStart: fullEnd - visibleSpan, tEnd: fullEnd, debugDataSpan: dataSpan };
      }

      // ── auto_fit ───────────────────────────────────────────────────
      // Compact fit to current data, with padding. Distinct from full_history
      // because it doesn't preserve "history" semantics — it just fits.
      const minSpan = 1000;
      const rawSpan = Math.max(dataSpan, minSpan);
      const pad = Math.max(rawSpan * 0.08, 250);
      const center = (tMin + tMax) / 2;
      const half = rawSpan / 2 + pad;
      return { tStart: center - half, tEnd: center + half, debugDataSpan: dataSpan };
    }

    // Gather all visible points from FULL history (no windowing)
    const allVisiblePoints: { t: number }[] = [];
    for (const v of visible) {
      const history = historyRef.current[v.id] ?? [];
      for (const p of history) {
        if (Number.isFinite(p.t)) allVisiblePoints.push({ t: p.t });
      }
    }

    const { tStart, tEnd, debugDataSpan } = computePlotTimeRange(allVisiblePoints, windowSec, plotXMode, xZoom);
    const safeTimeSpan = Math.max(1, tEnd - tStart);
    const toX = (t: number) => PAD.left + ((t - tStart) / safeTimeSpan) * plotW;
    // Store time range for crosshair
    timeRangeRef.current = { tStart, tEnd, padLeft: PAD.left, padTop: PAD.top, plotW, plotH };

    // Build series data within time range
    const seriesData: { id: string; expr: string; points: { t: number; v: number }[] }[] = [];
    for (const v of visible) {
      const history = historyRef.current[v.id] ?? [];
      const windowed = history.filter((p) => p.t >= tStart && p.t <= tEnd);
      seriesData.push({ id: v.id, expr: v.expression, points: windowed.map((p) => ({ t: p.t, v: p.value })) });
    }

    // Empty state
    if (visible.length === 0 || seriesData.every((s) => s.points.length === 0)) {
      ctx.strokeStyle = plotGrid; ctx.lineWidth = 0.5;
      const xTicks = computeTimeTicks(tStart, tEnd, 5);
      for (const _ of xTicks) { const x = PAD.left + ((_ - tStart) / safeTimeSpan) * plotW; ctx.beginPath(); ctx.moveTo(x, PAD.top); ctx.lineTo(x, PAD.top + plotH); ctx.stroke(); }
      const yTicks = computeNiceTicks(0, 1, 4);
      for (const tick of yTicks) { const y = PAD.top + plotH - (tick * plotH); ctx.beginPath(); ctx.moveTo(PAD.left, y); ctx.lineTo(PAD.left + plotW, y); ctx.stroke(); }
      ctx.strokeStyle = plotBorder; ctx.lineWidth = 1;
      ctx.strokeRect(PAD.left, PAD.top, plotW, plotH);
      ctx.fillStyle = plotMuted; ctx.font = "13px sans-serif"; ctx.textAlign = "center";
      ctx.fillText(emptyMessage, W / 2, H / 2); ctx.textAlign = "start";
      return;
    }

    // ── Auto-scale Y lock: capture range when user disables auto-scale ──
    if (prevAutoScaleRef.current && !autoScale) {
      // Transitioning from auto to locked: capture current auto range
      let captureLo = Infinity, captureHi = -Infinity;
      for (const s of seriesData) {
        if (s.points.length === 0) continue;
        for (const p of s.points) { if (p.v < captureLo) captureLo = p.v; if (p.v > captureHi) captureHi = p.v; }
      }
      if (Number.isFinite(captureLo) && Number.isFinite(captureHi)) {
        const margin = (captureHi - captureLo) * 0.1 || 1;
        lockedYRangeRef.current = { min: captureLo - margin, max: captureHi + margin };
      }
    }
    if (autoScale) lockedYRangeRef.current = null;
    prevAutoScaleRef.current = autoScale;

    // ── Range / draw helpers ─────────────────────────────────────────
    function computeRange(points: { v: number }[], cfg: PlotChannelConfig | undefined): { min: number; max: number } {
      // Manual per-channel Y takes priority
      if (cfg?.yMode === "manual" && Number.isFinite(cfg.yMin) && Number.isFinite(cfg.yMax) && cfg.yMax! > cfg.yMin!) {
        const scale = cfg?.yScale ?? 1;
        const center = (cfg.yMin! + cfg.yMax!) / 2;
        const half = ((cfg.yMax! - cfg.yMin!) / 2) / Math.max(scale * yZoom, 0.01);
        return { min: center - half, max: center + half };
      }
      // When autoScale is off, use locked range (yZoom still applies to locked range)
      if (!autoScale && lockedYRangeRef.current) {
        const lr = lockedYRangeRef.current;
        const center = (lr.min + lr.max) / 2;
        const half = ((lr.max - lr.min) / 2) / Math.max(yZoom, 0.01);
        const lo = center - half;
        const hi = center + half;
        if (hi - lo < 1e-6) return { min: center - 0.5, max: center + 0.5 };
        return { min: lo, max: hi };
      }
      // Auto range from data
      let lo = Infinity, hi = -Infinity;
      for (const p of points) { if (p.v < lo) lo = p.v; if (p.v > hi) hi = p.v; }
      if (!Number.isFinite(lo) || !Number.isFinite(hi)) return { min: 0, max: 1 };
      const margin = (hi - lo) * 0.1 || 1;
      lo -= margin; hi += margin;
      const scale = cfg?.yScale ?? 1;
      const center = (lo + hi) / 2;
      const half = ((hi - lo) / 2) / Math.max(scale * yZoom, 0.01);
      lo = center - half; hi = center + half;
      if (hi - lo < 1e-6) { lo = center - 0.5; hi = center + 0.5; }
      return { min: lo, max: hi };
    }

    function drawSeriesLine(points: { t: number; v: number; sessionId?: number }[], toY: (v: number) => number, color: string, lineWidth: number) {
      if (points.length === 0) return;
      const safeTimeSpan = Math.max(1, tEnd - tStart);
      const maxGapMs = Math.max(3000, safeTimeSpan / 4);
      ctx.strokeStyle = color; ctx.lineWidth = lineWidth; ctx.beginPath();
      const maxPts = Math.max(2, Math.floor(plotW * 2));
      const step = Math.max(1, Math.ceil(points.length / maxPts));
      const sampledPoints: typeof points = [];
      for (let i = 0; i < points.length; i += step) {
        sampledPoints.push(points[i]);
      }
      const last = points[points.length - 1];
      if (last && sampledPoints[sampledPoints.length - 1] !== last) {
        sampledPoints.push(last);
      }
      let started = false;
      let lastPoint: { t: number; sessionId?: number } | null = null;
      for (const p of sampledPoints) {
        const x = toX(p.t), y = toY(p.v);
        const shouldBreak = !lastPoint
          || (p.sessionId !== undefined && lastPoint.sessionId !== undefined && p.sessionId !== lastPoint.sessionId)
          || (p.t - lastPoint.t > maxGapMs);
        if (!started || shouldBreak) { ctx.moveTo(x, y); started = true; } else { ctx.lineTo(x, y); }
        lastPoint = p;
      }
      ctx.stroke();
    }

    function drawMarkers(points: { t: number; v: number }[], toY: (v: number) => number, color: string) {
      if (points.length === 0) return;
      ctx.fillStyle = color;
      const drawPt = (p: { t: number; v: number }) => {
        ctx.beginPath(); ctx.arc(toX(p.t), toY(p.v), 2.5, 0, Math.PI * 2); ctx.fill();
      };
      if (points.length <= 3) { points.forEach(drawPt); } else { drawPt(points[points.length - 1]); }
    }

    function drawYAxisTicks(
      top: number,
      height: number,
      yMin: number,
      yMax: number,
      options: {
        labelX: number;
        gridLeft: number;
        gridRight: number;
        maxTicks?: number;
        color?: string;
        align?: "left" | "right";
        showGrid?: boolean;
        subtle?: boolean;
      }
    ) {
      const {
        labelX,
        gridLeft,
        gridRight,
        maxTicks = 5,
        color = "#817566",
        align = "right",
        showGrid = true,
        subtle = false,
      } = options;

      const yTicks = computeNiceTicks(yMin, yMax, maxTicks);
      const gridColor = subtle ? "#f0ebe3" : "#e8e0d4";

      // Draw grid lines
      if (showGrid) {
        ctx.strokeStyle = gridColor;
        ctx.lineWidth = 0.5;
        for (const tick of yTicks) {
          const y = top + height - ((tick - yMin) / (yMax - yMin)) * height;
          if (y < top - 1 || y > top + height + 1) continue;
          ctx.beginPath();
          ctx.moveTo(gridLeft, y);
          ctx.lineTo(gridRight, y);
          ctx.stroke();
        }
      }

      // Draw tick labels
      ctx.fillStyle = color;
      ctx.font = "10px monospace";
      ctx.textAlign = align === "right" ? "right" : "left";
      ctx.textBaseline = "middle";
      for (const tick of yTicks) {
        const y = top + height - ((tick - yMin) / (yMax - yMin)) * height;
        if (y < top - 4 || y > top + height + 4) continue;
        ctx.fillText(formatTickValue(tick), labelX, y);
      }
      ctx.textAlign = "start";
      ctx.textBaseline = "alphabetic";
    }

    function drawXGridAndLabels() {
      const xTicks = computeTimeTicks(tStart, tEnd, 6);
      ctx.strokeStyle = plotGrid; ctx.lineWidth = 0.5;
      for (const tick of xTicks) {
        const x = PAD.left + ((tick - tStart) / safeTimeSpan) * plotW;
        ctx.beginPath(); ctx.moveTo(x, PAD.top); ctx.lineTo(x, PAD.top + plotH); ctx.stroke();
      }
      ctx.fillStyle = plotMuted; ctx.font = "10px monospace"; ctx.textAlign = "center";
      for (const tick of xTicks) {
        const x = PAD.left + ((tick - tStart) / safeTimeSpan) * plotW;
        ctx.fillText(formatTimeTick(tick, tStart, tEnd), x, H - 6);
      }
      ctx.textAlign = "start";
    }

    // ── Global mode ───────────────────────────────────────────────────
    if (yScaleMode === "global") {
      let yMin = Infinity, yMax = -Infinity;
      for (const s of seriesData) {
        for (const p of s.points) { if (p.v < yMin) yMin = p.v; if (p.v > yMax) yMax = p.v; }
      }
      const singleCfg = visible.length === 1 ? plotChannelCfg[visible[0].id] : undefined;
      if (singleCfg?.yMode === "manual" && Number.isFinite(singleCfg.yMin) && Number.isFinite(singleCfg.yMax) && singleCfg.yMax! > singleCfg.yMin!) {
        yMin = singleCfg.yMin!; yMax = singleCfg.yMax!;
      } else if (autoScale) {
        const margin = (yMax - yMin) * 0.1 || 1;
        yMin -= margin; yMax += margin;
      } else {
        // autoScale off: use locked range if available
        if (lockedYRangeRef.current) {
          yMin = lockedYRangeRef.current.min;
          yMax = lockedYRangeRef.current.max;
        } else {
          if (!Number.isFinite(yMin) || !Number.isFinite(yMax)) { yMin = 0; yMax = 1; }
          const margin = (yMax - yMin) * 0.1 || 1;
          yMin -= margin; yMax += margin;
        }
      }
      const effectiveYZoom = autoScale ? yZoom : 1;
      const center = (yMin + yMax) / 2;
      const half = ((yMax - yMin) / 2) / Math.max(effectiveYZoom, 0.01);
      yMin = center - half; yMax = center + half;
      if (yMax - yMin < 1e-6) { yMin = center - 0.5; yMax = center + 0.5; }

      // Draw plot area border
      ctx.strokeStyle = plotBorder; ctx.lineWidth = 1;
      ctx.strokeRect(PAD.left, PAD.top, plotW, plotH);

      // Draw Y axis ticks with smart labels
      drawYAxisTicks(PAD.top, plotH, yMin, yMax, {
        labelX: PAD.left - 8,
        gridLeft: PAD.left,
        gridRight: PAD.left + plotW,
        maxTicks: plotH > 120 ? 6 : 4,
        color: "#817566",
        align: "right",
        showGrid: true,
      });

      drawXGridAndLabels();
      const toY = (v: number) => PAD.top + plotH - ((v - yMin) / (yMax - yMin)) * plotH;
      for (let si = 0; si < seriesData.length; si++) {
        const s = seriesData[si];
        const cfg = plotChannelCfg[s.id];
        drawSeriesLine(s.points, toY, cfg?.color ?? CHART_COLORS[si % CHART_COLORS.length], cfg?.lineWidth ?? 1.5);
      }
      // Scale difference warning
      if (seriesData.length > 1) {
        const ranges = seriesData.map((s) => {
          let lo = Infinity, hi = -Infinity;
          for (const p of s.points) { if (p.v < lo) lo = p.v; if (p.v > hi) hi = p.v; }
          return hi - lo;
        }).filter((r) => r > 0);
        if (ranges.length >= 2) {
          const maxR = Math.max(...ranges), minR = Math.min(...ranges);
          if (maxR / minR > 100) {
            ctx.fillStyle = plotMuted; ctx.font = "9px sans-serif"; ctx.textAlign = "left";
            ctx.fillText(lang === "zh" ? "⚠ 变量量级差异较大，建议使用独立缩放或分轨显示" : "⚠ Large scale difference; use Per Channel or Stacked", PAD.left + 4, PAD.top + 12);
            ctx.textAlign = "start";
          }
        }
      }
      // Legend
      ctx.font = "11px sans-serif"; let legendX = PAD.left + 8;
      for (let si = 0; si < seriesData.length; si++) {
        const s = seriesData[si]; const cfg = plotChannelCfg[s.id];
        const color = cfg?.color ?? CHART_COLORS[si % CHART_COLORS.length];
        ctx.fillStyle = color; ctx.fillRect(legendX, PAD.top + 6, 10, 10);
        ctx.fillStyle = "#555"; ctx.fillText(s.expr, legendX + 14, PAD.top + 15);
        legendX += ctx.measureText(s.expr).width + 28;
      }
    }

    // ── Per Channel mode ──────────────────────────────────────────────
    if (yScaleMode === "per_channel") {
      // Find selected series for Y axis labels
      const selectedSeries = selectedWatchId ? seriesData.find((s) => s.id === selectedWatchId) : null;
      const axisSeries = selectedSeries ?? seriesData[0];
      const axisCfg = axisSeries ? plotChannelCfg[axisSeries.id] : undefined;
      const axisRange = axisSeries ? computeRange(axisSeries.points, axisCfg) : { min: 0, max: 1 };

      // Draw plot area border
      ctx.strokeStyle = plotBorder; ctx.lineWidth = 1;
      ctx.strokeRect(PAD.left, PAD.top, plotW, plotH);

      // Draw Y axis ticks for the selected variable
      if (axisSeries) {
        drawYAxisTicks(PAD.top, plotH, axisRange.min, axisRange.max, {
          labelX: PAD.left - 8,
          gridLeft: PAD.left,
          gridRight: PAD.left + plotW,
          maxTicks: plotH > 120 ? 6 : 4,
          color: plotChannelCfg[axisSeries.id]?.color ?? "#817566",
          align: "right",
          showGrid: true,
        });

        // Show selected variable name near Y axis
        ctx.fillStyle = plotChannelCfg[axisSeries.id]?.color ?? "#817566";
        ctx.font = "bold 10px sans-serif"; ctx.textAlign = "left";
        ctx.fillText(axisSeries.expr, PAD.left + 4, PAD.top + 14);
        ctx.textAlign = "start";

        // Show hint that axis follows selected variable
        ctx.fillStyle = plotMuted; ctx.font = "9px sans-serif"; ctx.textAlign = "left";
        ctx.fillText(lang === "zh" ? "左侧刻度对应当前选中变量" : "Left axis follows selected variable", PAD.left + 4, PAD.top + 26);
        ctx.textAlign = "start";
      }

      drawXGridAndLabels();

      for (let si = 0; si < seriesData.length; si++) {
        const s = seriesData[si];
        const cfg = plotChannelCfg[s.id];
        const range = computeRange(s.points, cfg);
        const toY = (v: number) => PAD.top + plotH - ((v - range.min) / (range.max - range.min)) * plotH;
        drawSeriesLine(s.points, toY, cfg?.color ?? CHART_COLORS[si % CHART_COLORS.length], cfg?.lineWidth ?? 1.5);
        drawMarkers(s.points, toY, cfg?.color ?? CHART_COLORS[si % CHART_COLORS.length]);
      }

      // Legend with ranges
      ctx.font = "10px sans-serif"; let legendX = PAD.left + 8; let legendY = PAD.top + 38;
      for (let si = 0; si < seriesData.length; si++) {
        const s = seriesData[si]; const cfg = plotChannelCfg[s.id];
        const color = cfg?.color ?? CHART_COLORS[si % CHART_COLORS.length];
        const range = computeRange(s.points, cfg);
        const label = `${s.expr} [${formatTickValue(range.min)} ~ ${formatTickValue(range.max)}]`;
        const labelW = ctx.measureText(label).width + 24;
        if (legendX + labelW > PAD.left + plotW - 8) { legendX = PAD.left + 8; legendY += 14; }
        ctx.fillStyle = color; ctx.fillRect(legendX, legendY - 7, 8, 8);
        ctx.fillStyle = "#555"; ctx.fillText(label, legendX + 12, legendY);
        legendX += labelW + 8;
      }
    }

    // ── Stacked mode ──────────────────────────────────────────────────
    if (yScaleMode === "stacked") {
      const n = seriesData.length;
      const laneGap = 8;
      const laneH = Math.max(32, (plotH - laneGap * (n - 1)) / n);

      // Draw X grid lines across all lanes
      const xTicks = computeTimeTicks(tStart, tEnd, 6);
      ctx.strokeStyle = plotGrid; ctx.lineWidth = 0.5;
      for (const tick of xTicks) {
        const x = PAD.left + ((tick - tStart) / safeTimeSpan) * plotW;
        ctx.beginPath(); ctx.moveTo(x, PAD.top); ctx.lineTo(x, PAD.top + plotH); ctx.stroke();
      }

      for (let si = 0; si < n; si++) {
        const s = seriesData[si];
        const cfg = plotChannelCfg[s.id];
        const color = cfg?.color ?? CHART_COLORS[si % CHART_COLORS.length];
        const laneTop = PAD.top + si * (laneH + laneGap);
        const range = computeRange(s.points, cfg);

        // Lane background
        ctx.fillStyle = si % 2 === 0 ? "rgba(248,244,238,0.5)" : "rgba(253,244,229,0.3)";
        ctx.fillRect(PAD.left, laneTop, plotW, laneH);

        // Lane border
        ctx.strokeStyle = plotGrid; ctx.lineWidth = 0.5;
        ctx.strokeRect(PAD.left, laneTop, plotW, laneH);

        // Draw Y axis ticks for this lane
        const maxTicksForLane = laneH >= 70 ? 4 : laneH >= 45 ? 3 : 2;
        drawYAxisTicks(laneTop, laneH, range.min, range.max, {
          labelX: PAD.left - 8,
          gridLeft: PAD.left,
          gridRight: PAD.left + plotW,
          maxTicks: maxTicksForLane,
          color: "#9a8f80",
          align: "right",
          showGrid: true,
          subtle: true,
        });

        // Lane label (variable name) - top left
        ctx.fillStyle = color; ctx.font = "bold 10px sans-serif"; ctx.textAlign = "left";
        const labelY = laneTop + (laneH >= 45 ? 14 : 10);
        ctx.fillText(s.expr, PAD.left + 4, labelY);

        // Current value - top right
        const last = s.points.length > 0 ? s.points[s.points.length - 1] : null;
        if (last) {
          ctx.fillStyle = color; ctx.font = "bold 11px monospace"; ctx.textAlign = "right";
          ctx.fillText(formatTickValue(last.v), PAD.left + plotW - 6, labelY);
        }

        // Range info - below current value if enough space
        if (laneH >= 55) {
          ctx.fillStyle = plotMuted; ctx.font = "9px monospace"; ctx.textAlign = "right";
          const rangeStr = `${formatTickValue(range.min)} ~ ${formatTickValue(range.max)}`;
          ctx.fillText(rangeStr, PAD.left + plotW - 6, labelY + 13);
        }
        ctx.textAlign = "start";

        const toY = (v: number) => laneTop + laneH - ((v - range.min) / (range.max - range.min)) * laneH;
        drawSeriesLine(s.points, toY, color, cfg?.lineWidth ?? 1.5);
        drawMarkers(s.points, toY, color);
      }

      // X axis labels at bottom
      ctx.fillStyle = plotMuted; ctx.font = "10px monospace"; ctx.textAlign = "center";
      for (const tick of xTicks) {
        const x = PAD.left + ((tick - tStart) / safeTimeSpan) * plotW;
        ctx.fillText(formatTimeTick(tick, tStart, tEnd), x, H - 6);
      }
      ctx.textAlign = "start";
    }

    // ── Draw session markers (shared across all modes) ───────────
    function drawMarkersOnPlot() {
      if (markers.length === 0) return;
      const visibleMarkers = markers.filter((m) => m.t >= tStart && m.t <= tEnd);
      if (visibleMarkers.length === 0) return;
      ctx.save();
      for (const mk of visibleMarkers) {
        const x = PAD.left + ((mk.t - tStart) / safeTimeSpan) * plotW;
        // Dashed vertical line
        ctx.strokeStyle = "rgba(180,140,100,0.55)";
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(x, PAD.top);
        ctx.lineTo(x, PAD.top + plotH);
        ctx.stroke();
        ctx.setLineDash([]);
        // Label at top
        ctx.fillStyle = plotMuted;
        ctx.font = "9px sans-serif";
        ctx.textAlign = "center";
        const labelY = PAD.top - 4;
        ctx.fillText(mk.label, x, labelY > 8 ? labelY : PAD.top + 10);
        ctx.textAlign = "start";
      }
      ctx.restore();
    }

    // ── Debug: X axis mode info ──────────────────────────────────────
    ctx.fillStyle = plotMuted;
    ctx.font = "10px monospace";
    ctx.textAlign = "left";
    ctx.fillText(
      `${plotXMode} span=${((tEnd - tStart) / 1000).toFixed(2)}s data=${(debugDataSpan / 1000).toFixed(2)}s zoom=${xZoom.toFixed(1)}x pts=${allVisiblePoints.length}`,
      PAD.left + 6,
      PAD.top + 26,
    );

    drawMarkersOnPlot();
  }, [version, resizeVersion, watchVars, visibleIds, plotChannelCfg, windowSec, autoScale, yZoom, yScaleMode, plotXMode, xZoom, selectedWatchId, historyRef, lang, markers]);

  // ── Crosshair mouse handlers ─────────────────────────────────────────
  const handlePlotPointerMove = useCallback((e: React.PointerEvent) => {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const { tStart, tEnd, padLeft, plotW, plotH } = timeRangeRef.current;
    if (plotW <= 0 || plotH <= 0) { setPlotHover(null); return; }
    const safeSpan = Math.max(1, tEnd - tStart);
    const hoverT = tStart + ((x - padLeft) / plotW) * safeSpan;
    // Find nearest point for each visible series
    const hPoints: { expr: string; value: number; color: string; sessionId?: number }[] = [];
    const visible = watchVars.filter((v) => {
      const cfg = plotChannelCfg[v.id];
      return cfg ? cfg.visible : visibleIds[v.id] === true;
    });
    for (let si = 0; si < visible.length; si++) {
      const v = visible[si];
      const history = historyRef.current[v.id];
      if (!history || history.length === 0) continue;
      let best = history[0];
      let bestDist = Math.abs(best.t - hoverT);
      for (let i = 1; i < history.length; i++) {
        const dist = Math.abs(history[i].t - hoverT);
        if (dist < bestDist) { best = history[i]; bestDist = dist; }
      }
      const cfg = plotChannelCfg[v.id];
      hPoints.push({ expr: v.expression, value: best.value, color: cfg?.color ?? CHART_COLORS[si % CHART_COLORS.length], sessionId: best.sessionId });
    }
    if (hPoints.length === 0) { setPlotHover(null); return; }
    // Sort: selected watch first
    if (selectedWatchId) {
      hPoints.sort((a, b) => {
        const aSel = watchVars.find(w => w.id === selectedWatchId && w.expression === a.expr) ? -1 : 0;
        const bSel = watchVars.find(w => w.id === selectedWatchId && w.expression === b.expr) ? -1 : 0;
        return aSel - bSel;
      });
    }
    setPlotHover({ x, y, t: hoverT, points: hPoints.slice(0, 8) });
  }, [watchVars, visibleIds, plotChannelCfg, historyRef, selectedWatchId]);

  const handlePlotPointerLeave = useCallback(() => setPlotHover(null), []);

  const handlePlotDoubleClick = useCallback(() => {
    if (plotXMode !== "auto_fit") {
      // Trigger via parent — we don't have setPlotXMode, so dispatch custom event
      window.dispatchEvent(new CustomEvent("octolink-plot-autofit"));
    }
  }, [plotXMode]);

  return (
    <div ref={containerRef} className="live-plot-canvas-fill"
      onPointerMove={handlePlotPointerMove}
      onPointerLeave={handlePlotPointerLeave}
      onDoubleClick={handlePlotDoubleClick}
    >
      <canvas ref={canvasRef} className="live-plot-canvas" />
      {plotHover && (
        <div className="plot-crosshair" style={{ left: plotHover.x, top: 0 }}>
          <div className="plot-crosshair-line" />
          <div className="plot-crosshair-tooltip" style={{ left: plotHover.x > (timeRangeRef.current.padLeft + timeRangeRef.current.plotW / 2) ? 'auto' : '100%', right: plotHover.x > (timeRangeRef.current.padLeft + timeRangeRef.current.plotW / 2) ? 'calc(100% + 8px)' : 'auto', top: Math.max(0, plotHover.y - 80) }}>
            <div className="plot-crosshair-time">{new Date(plotHover.t).toLocaleTimeString()}.{(plotHover.t % 1000).toString().padStart(3, '0')}</div>
            {plotHover.points.map((pt, i) => (
              <div key={i} className="plot-crosshair-row">
                <span className="plot-crosshair-dot" style={{ background: pt.color }} />
                <span className="plot-crosshair-expr">{pt.expr}</span>
                <span className="plot-crosshair-val">{Number.isFinite(pt.value) ? (Math.abs(pt.value) < 0.001 ? pt.value.toExponential(3) : pt.value.toFixed(4)) : '—'}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ── Dashboard Widget Components ──────────────────────────────────────────

function NumericCardWidget({ widget }: { widget: DashboardWidget }) {
  const binding = widget.bindings[0];
  const prec = (widget.config.precision as number) ?? 3;
  const unit = (widget.config.unit as string) || "";
  if (!binding || !binding.expression) return <div className="numeric-card-empty">No binding</div>;
  const r = resolveBinding(binding);
  if (!r.found) return <div className="numeric-card-empty">Missing Source</div>;
  if (r.valueRaw == null && r.numericValue == null) return <div className="numeric-card-empty">No Data</div>;
  const displayNum = r.numericValue;
  const sClass = r.status === "stale" ? "badge-stale" : r.status === "error" ? "badge-missing" : "badge-ok";
  return (
    <div className="numeric-card-widget">
      <div className="numeric-card-value">{displayNum != null ? displayNum.toFixed(prec) : (r.displayValue ?? r.valueRaw ?? "—")}{unit}</div>
      <div className="numeric-card-meta" title={binding.expression}>{binding.label || binding.expression}</div>
      <span className={`badge ${sClass}`} style={{fontSize:"0.7em"}}>{r.status === "stale" ? "STALE" : r.status === "error" ? "ERR" : "OK"}</span>
    </div>
  );
}

function BitfieldWidget({ widget }: { widget: DashboardWidget }) {
  const binding = widget.bindings[0];
  const bits = (widget.config.bits as number) || 32;
  const layout = (widget.config.layout as string) || "row";
  const cols = (widget.config.cols as number) || bits;
  const msbFirst = (widget.config.msbFirst as boolean) ?? true;
  const labels = (widget.config.labels as Record<string, string>) || {};
  const activeColor = (widget.config.activeColor as string) || "#d97706";
  const inactiveColor = (widget.config.inactiveColor as string) || "#eee7da";
  if (!binding || !binding.expression) return <div className="numeric-card-empty">No binding</div>;
  const r = resolveBinding(binding);
  let val = 0;
  if (r.numericValue != null) { val = Math.abs(Math.round(r.numericValue)); }
  else if (!r.found) return <div className="numeric-card-empty">Missing Source</div>;
  else return <div className="numeric-card-empty">No Data</div>;

  const bitIndices: number[] = [];
  for (let i = 0; i < bits; i++) bitIndices.push(msbFirst ? bits - 1 - i : i);
  const gridStyle = layout === "grid" ? { display: "grid", gridTemplateColumns: `repeat(${cols}, 1fr)`, gap: 2 } : { display: "flex", gap: 2, flexWrap: "wrap" as const };

  return (
    <div className="bitfield-widget" style={gridStyle}>
      {bitIndices.map((bi) => {
        const isSet = ((val >> bi) & 1) === 1;
        const label = labels[String(bi)] || `bit ${bi}`;
        return (
          <div key={bi} className={`bitfield-cell${isSet ? " active" : ""}`}
            style={{ background: isSet ? activeColor : inactiveColor }}
            title={`${label}: ${isSet ? 1 : 0}`}
          >
            {cols <= 16 && <span className="bitfield-cell-label">{bi}</span>}
          </div>
        );
      })}
    </div>
  );
}

function BarArrayWidget({ widget }: { widget: DashboardWidget }) {
  const min = (widget.config.min as number) ?? 0;
  const max = (widget.config.max as number) ?? 4095;
  const showValues = (widget.config.showValues as boolean) ?? true;
  const range = max - min || 1;
  return (
    <div className="bar-array-widget">
      {widget.bindings.map((b, i) => {
        const val = resolveNumeric(b);
        const pct = Number.isFinite(val) ? Math.max(0, Math.min(100, ((val - min) / range) * 100)) : 0;
        return (
          <div key={i} className="bar-array-item">
            <div className="bar-array-label" title={b.expression}>{b.label || b.expression.split(".").pop() || b.expression}</div>
            <div className="bar-array-track">
              <div className="bar-array-fill" style={{ width: `${pct}%` }} />
            </div>
            {showValues && <span className="bar-array-val">{Number.isFinite(val) ? val.toFixed(1) : "—"}</span>}
          </div>
        );
      })}
      {widget.bindings.length === 0 && <div className="numeric-card-empty">No bindings</div>}
    </div>
  );
}

function MatrixWidget({ widget }: { widget: DashboardWidget }) {
  const rows = (widget.config.rows as number) || 8;
  const cols = (widget.config.cols as number) || 8;
  const min = (widget.config.min as number) ?? 0;
  const max = (widget.config.max as number) ?? 255;
  const colorMode = (widget.config.colorMode as string) || "grayscale";
  const threshold = (widget.config.threshold as number) ?? 128;
  const showValues = (widget.config.showValues as boolean) ?? false;
  const range = max - min || 1;

  const cells: { r: number; c: number; val: number; expr: string }[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      const b = widget.bindings[idx];
      if (b) {
        const val = resolveNumeric(b);
        cells.push({ r, c, val, expr: b.expression });
      }
    }
  }
  if (cells.length === 0) return <div className="numeric-card-empty">No bindings</div>;

  function cellColor(v: number): string {
    if (!Number.isFinite(v)) return "#ddd";
    if (colorMode === "threshold") return v >= threshold ? "#d97706" : "#eee7da";
    // grayscale or heatmap
    const t = Math.max(0, Math.min(1, (v - min) / range));
    if (colorMode === "heatmap") {
      const r = Math.round(t * 217); const g = Math.round((1 - t) * 140); const b = Math.round((1 - t) * 60);
      return `rgb(${r},${g},${b})`;
    }
    const g = Math.round(240 - t * 180);
    return `rgb(${g},${g},${g})`;
  }

  return (
    <div className="matrix-widget" style={{ display: "grid", gridTemplateColumns: `repeat(${cols}, 1fr)`, gap: 1 }}>
      {cells.map((cell, i) => (
        <div key={i} className="matrix-cell" style={{ background: cellColor(cell.val) }} title={`${cell.expr}: ${Number.isFinite(cell.val) ? cell.val.toFixed(1) : "—"}`}>
          {showValues && <span className="matrix-cell-val">{Number.isFinite(cell.val) ? Math.round(cell.val) : ""}</span>}
        </div>
      ))}
    </div>
  );
}

function buildWidgetPlotChannelConfig(widget: DashboardWidget, globalCfg: Record<string, PlotChannelConfig>, runtimeVars: WatchVariable[]): Record<string, PlotChannelConfig> {
  const override = (widget.config?.plotChannels as Record<string, Partial<PlotChannelConfig>>) || {};
  const next: Record<string, PlotChannelConfig> = { ...globalCfg };
  let idx = Object.keys(next).length;
  for (const v of runtimeVars) {
    const binding = widget.bindings.find(b => b.expression === v.id || b.expression === v.expression);
    if (!binding) continue;
    const key = binding.expression;
    const base = next[v.id] ?? { visible: true, color: CHART_COLORS[idx % CHART_COLORS.length], lineWidth: 1.5, yMode: "auto" as const, yScale: 1 };
    next[v.id] = { ...base, ...override[key], visible: override[key]?.visible ?? base.visible ?? true };
    idx++;
  }
  return next;
}

function renderDashboardWidget(widget: DashboardWidget, watchVars: WatchVariable[], historyRef: React.RefObject<WatchHistoryMap>, visibleIds: Record<string, boolean>, plotChannelCfg: Record<string, PlotChannelConfig>, windowSec: number, chartVersion: number, autoScaleY: boolean, chartYZoom: number, plotYScaleMode: PlotYScaleMode, plotXMode: PlotXMode, plotXZoom: number, selectedWatchId: string | null, lang: string, markers: SessionMarker[]) {
  const _gcn = (k: string, f: number) => { const v = widget.config?.[k]; return (typeof v === "number" && Number.isFinite(v)) ? v : f; };
  const _gcs = (k: string, f: string) => { const v = widget.config?.[k]; return typeof v === "string" ? v : f; };
  const _gcb = (k: string, f: boolean) => { const v = widget.config?.[k]; return typeof v === "boolean" ? v : f; };
  switch (widget.type) {
    case "live_plot": {
      const filteredVars = watchVars.filter(v => widget.bindings.length === 0 || widget.bindings.some(b => b.expression === v.expression));
      const livePlotCfg = buildWidgetPlotChannelConfig(widget, plotChannelCfg, filteredVars);
      return <LivePlotCanvas watchVars={filteredVars} historyRef={historyRef} visibleIds={visibleIds} plotChannelCfg={livePlotCfg} windowSec={_gcn("windowSec", windowSec)} version={chartVersion} autoScale={_gcb("autoScale", autoScaleY)} yZoom={_gcn("yZoom", chartYZoom)} yScaleMode={_gcs("yScaleMode", plotYScaleMode) as PlotYScaleMode} plotXMode={_gcs("xMode", plotXMode) as PlotXMode} xZoom={_gcn("xZoom", plotXZoom)} xPan={_gcn("xPan", 1)} selectedWatchId={selectedWatchId} lang={lang} markers={markers} emptyMessage="No data" />;
    }
    case "numeric_card":
      return <NumericCardWidget widget={widget} />;
    case "bitfield":
      return <BitfieldWidget widget={widget} />;
    case "bar_array":
      return <BarArrayWidget widget={widget} />;
    case "matrix":
      return <MatrixWidget widget={widget} />;
    case "status_led":
      return <StatusLedWidget widget={widget} />;
    case "raw_text":
      return <RawTextWidget widget={widget} />;
    default:
      return <div className="numeric-card-empty">Unknown widget: {widget.type}</div>;
  }
}

// ── Status LED Widget ──────────────────────────────────────────────────
function StatusLedWidget({ widget }: { widget: DashboardWidget }) {
  const binding = widget.bindings[0];
  if (!binding || !binding.expression) return <div className="numeric-card-empty">No binding</div>;
  const r = resolveBinding(binding);
  if (!r.found) return <div className="numeric-card-empty">Missing Source</div>;
  const val = r.numericValue ?? NaN;
  const onTh = (widget.config.onThreshold as number) ?? 1;
  const invert = (widget.config.invert as boolean) ?? false;
  const onLabel = (widget.config.onLabel as string) || "ON";
  const offLabel = (widget.config.offLabel as string) || "OFF";
  const onColor = (widget.config.onColor as string) || "#52c41a";
  const offColor = (widget.config.offColor as string) || "#d9d9d9";
  let isOn = Number.isFinite(val) ? val >= onTh : false;
  if (invert) isOn = !isOn;
  const blink = r.status === "stale" && ((widget.config.blinkOnStale as boolean) ?? false);
  return (
    <div className="status-led-widget" style={{display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",height:"100%",gap:6}}>
      <span className={`status-led-dot${isOn ? " on" : ""}${blink ? " blink" : ""}`} style={{background:isOn?onColor:offColor,boxShadow:isOn?`0 0 8px ${onColor}`:"none"}} />
      <span style={{fontSize:"0.85em",fontWeight:600}}>{isOn ? onLabel : offLabel}</span>
      {r.status === "stale" && <span className="badge badge-stale" style={{fontSize:"0.6em"}}>STALE</span>}
    </div>
  );
}

// ── Raw Text Widget ────────────────────────────────────────────────────
function RawTextWidget({ widget }: { widget: DashboardWidget }) {
  const mono = (widget.config.monospace as boolean) ?? true;
  const showTs = (widget.config.showTimestamp as boolean) ?? false;
  const maxLines = (widget.config.maxLines as number) || 10;
  const wrap = (widget.config.wrap as boolean) ?? true;
  const lines: string[] = [];
  if (widget.bindings.length === 0) return <div className="numeric-card-empty">No bindings</div>;
  widget.bindings.forEach(b => {
    const r = resolveBinding(b);
    if (!r.found) { lines.push(`${b.label || b.expression}: missing source`); return; }
    const ts = showTs && r.lastUpdateMs ? `[${new Date(r.lastUpdateMs).toLocaleTimeString()}] ` : "";
    const status = r.status === "stale" ? " STALE" : r.status === "error" ? " ERR" : "";
    const val = r.displayValue ?? r.valueRaw ?? "—";
    lines.push(`${ts}${b.label || b.expression} = ${val}${status}`);
  });
  return (
    <div className="raw-text-widget" style={{fontFamily:mono?"monospace":"inherit",fontSize:"0.72em",whiteSpace:wrap?"pre-wrap":"pre",overflow:"hidden",height:"100%",padding:4,lineHeight:1.4}}>
      {lines.slice(0, maxLines).map((l,i) => <div key={i}>{l}</div>)}
    </div>
  );
}

// ── Module-level binding resolver (set by App component each render) ──
type BindingResolver = (binding: WidgetBinding) => { found: boolean; valueRaw: string | null; numericValue: number | null; arrayValue?: number[] | null; displayValue?: string; valueType?: WatchVariable["value_type"]; status: "ok"|"missing"|"stale"|"error"|"no_data"; lastUpdateMs?: number | null };
const _bindingResolverRef: { current: BindingResolver | null } = { current: null };
function resolveBinding(b: WidgetBinding) { return _bindingResolverRef.current?.(b) ?? { found: false, valueRaw: null, numericValue: null, status: "missing" as const, lastUpdateMs: null }; }
function resolveNumeric(b: WidgetBinding): number { const r = resolveBinding(b); if (r.numericValue != null) return r.numericValue; if (Array.isArray(r.arrayValue) && r.arrayValue.length > 0) return r.arrayValue[0]; return NaN; }

// ── Expression Drag Source ──────────────────────────────────────────────
function ExpressionDragSource({ expression, valueType, source, label, typeName, shape, className, children, onClick, onBeginDrag }: { expression: string; valueType?: WatchVariable["value_type"]; source: "watch"|"symbol"|"recent"|"quickTemplate"|"manual"|"stream"; label?: string; typeName?: string|null; shape?: number[]; className?: string; children: React.ReactNode; onClick?: () => void; onBeginDrag: (e: React.PointerEvent, payload: {expression:string;valueType?:WatchVariable["value_type"];source:string;label:string;typeName?:string|null;shape?:number[]}) => void; }) {
  const payload = { expression, valueType, source, label: label || expression.split(".").pop() || expression, typeName, shape };
  const start = (e: React.PointerEvent) => { if (e.button !== 0) return; const t = e.target as HTMLElement; if (t.closest("button,input,select,textarea,a,[contenteditable],.allow-text-select")) return; e.preventDefault(); e.stopPropagation(); window.getSelection()?.removeAllRanges(); try { (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId); } catch {} document.body.classList.add("octolink-expr-dragging"); document.documentElement.classList.add("octolink-no-select"); onBeginDrag(e, payload); };
  return (
    <span className={`expression-drag-source no-text-select ${className ?? ""}`}
      draggable={false}
      onDragStart={(e) => e.preventDefault()}
      onPointerDown={start}
      onClick={onClick}
      title="Drag to bind"
    >
      <span className="expression-drag-handle">⋮⋮</span>
      <span className="expression-drag-label">{children}</span>
    </span>
  );
}

// ── Widget Catalog Preview (static mock examples) ────────────────────────
function WidgetCatalogPreview({ type }: { type: DashboardWidgetType }) {
  switch (type) {
    case "live_plot":
      return <div className="widget-preview-plot"><svg width="80" height="72" viewBox="0 0 80 72"><polyline points="0,60 12,50 24,30 36,45 48,20 60,35 72,15 80,25" fill="none" stroke="#d97706" strokeWidth="2"/><polyline points="0,50 12,55 24,40 36,35 48,25 60,20 72,30 80,22" fill="none" stroke="#b85f00" strokeWidth="1.5" opacity="0.6"/></svg></div>;
    case "numeric_card":
      return <div className="widget-preview-numeric"><span className="preview-num">42.37</span><span className="preview-unit">rpm</span><span className="badge badge-ok" style={{fontSize:"0.55em"}}>OK</span></div>;
    case "bitfield":
      return <div className="widget-preview-bitfield">{[...Array(8)].map((_,i)=><span key={i} className="preview-bit" style={{background:(i%3===0||i===5)?"#d97706":"#eee7da"}}/>)}</div>;
    case "bar_array":
      return <div className="widget-preview-bars">{[{w:90},{w:55},{w:75},{w:40}].map((b,i)=><div key={i} className="preview-bar-track"><div className="preview-bar-fill" style={{width:`${b.w}%`}}/></div>)}</div>;
    case "matrix":
      return <div className="widget-preview-matrix">{[...Array(16)].map((_,i)=><span key={i} className="preview-matrix-cell" style={{background:i%5===0?"#d97706":i%3===0?"#ccc":"#eee7da"}}/>)}</div>;
    case "status_led":
      return <div className="widget-preview-led"><span className="preview-led on"/> <span style={{fontSize:"0.7em",fontWeight:600}}>READY</span></div>;
    case "raw_text":
      return <div className="widget-preview-raw"><span className="preview-raw-line">uwTick = 123456</span><span className="preview-raw-line">yaw = 3.14</span></div>;
    default:
      return <div className="widget-preview-empty">?</div>;
  }
}

// ── Source File Tree Item Component ──────────────────────────────────────

function SourceFileTreeItem({
  node,
  depth,
  selectedKey,
  collapsedDirs,
  onToggleDir,
  onSelectFile,
  normalizeKey,
}: {
  node: SourceFileTreeNode;
  depth: number;
  selectedKey: string;
  collapsedDirs: Record<string, boolean>;
  onToggleDir: (id: string) => void;
  onSelectFile: (sourceKey: string) => void;
  normalizeKey: (key: string | null | undefined) => string;
}) {
  const collapsed = collapsedDirs[node.id] === true;

  if (node.isFile) {
    const active = normalizeKey(node.fullPath) === selectedKey;
    return (
      <button
        className={`variable-source-tree-item file${active ? " active" : ""}`}
        style={{ paddingLeft: 10 + Math.max(0, depth - 1) * 14 }}
        onClick={() => node.fullPath && onSelectFile(node.fullPath)}
        title={node.fullPath}
      >
        <span className="source-tree-spacer">•</span>
        <span className="source-tree-name">{node.name}</span>
        <span className="source-tree-count">{node.count}</span>
      </button>
    );
  }

  return (
    <div className="variable-source-tree-dir">
      <button
        className="variable-source-tree-item dir"
        style={{ paddingLeft: 10 + Math.max(0, depth - 1) * 14 }}
        onClick={() => onToggleDir(node.id)}
        title={node.name}
      >
        <span className="source-tree-toggle">{collapsed ? "▸" : "▾"}</span>
        <span className="source-tree-name">{node.name}</span>
        <span className="source-tree-count">{node.count}</span>
      </button>
      {!collapsed && node.children.map((child: SourceFileTreeNode) => (
        <SourceFileTreeItem
          key={child.id}
          node={child}
          depth={depth + 1}
          selectedKey={selectedKey}
          collapsedDirs={collapsedDirs}
          onToggleDir={onToggleDir}
          onSelectFile={onSelectFile}
          normalizeKey={normalizeKey}
        />
      ))}
    </div>
  );
}

// ── Variable Tree Item Component ─────────────────────────────────────────

function VariableTreeItem({
  node, depth, expandedIds, selectedId, onSelect, onExpand, onAdd, onDoubleClick,
  onBeginExpressionDrag,
}: {
  node: VariableTreeNode; depth: number; expandedIds: Record<string, boolean>; selectedId: string | null;
  onSelect: (id: string) => void; onExpand: (id: string) => void; onAdd: (node: VariableTreeNode) => void; onDoubleClick: (node: VariableTreeNode) => void;
  onBeginExpressionDrag?: (e: React.PointerEvent, payload: {expression:string;valueType?:WatchVariable["value_type"];source:string;label:string;typeName?:string|null}) => void;
}) {
  const isExpanded = expandedIds[node.id] === true;
  const isSelected = selectedId === node.id;
  const hasChildren = node.expandable;
  const isLeaf = node.drawable && !node.expandable;

  return (
    <>
      <div
        className={`variable-tree-node${isSelected ? " active" : ""}`}
        style={{ paddingLeft: 8 + depth * 16 }}
        onClick={() => onSelect(node.id)}
        onDoubleClick={() => { if (isLeaf) onDoubleClick(node); }}
      >
        <div className="variable-tree-node-main">
          <span className="variable-tree-toggle" onClick={(e) => { e.stopPropagation(); if (hasChildren) onExpand(node.id); }}>
            {hasChildren ? (isExpanded ? "▾" : "▸") : "•"}
          </span>
          {isLeaf && onBeginExpressionDrag ? (
            <ExpressionDragSource expression={node.expression} valueType={(node.valueTypeHint as WatchVariable["value_type"]) || "raw"} source="symbol" label={node.name} typeName={node.typeName} className="variable-tree-expression-drag" onClick={() => onSelect(node.id)} onBeginDrag={onBeginExpressionDrag}>
              <span className="variable-tree-name">{node.name}</span>
            </ExpressionDragSource>
          ) : (
            <span className="variable-tree-name">{node.name}</span>
          )}
          {node.typeName && (
            <span className="variable-tree-type">{node.typeName}</span>
          )}
          {node.valueTypeHint && (
            <span className="variable-type-badge">{node.valueTypeHint}</span>
          )}
        </div>
        <div className="variable-tree-actions">
          {node.loadingChildren && <span style={{ fontSize: "0.7em", color: "var(--muted)" }}>...</span>}
          {isLeaf && (
            <>
              <button className="btn-sm btn-accent" style={{ fontSize: "0.68em", height: "20px", padding: "0 5px" }} onClick={(e) => { e.stopPropagation(); onAdd(node); }}>Add</button>
              <button className="btn-sm btn-secondary bind-to-selected-btn" onClick={(e) => { e.stopPropagation(); window.dispatchEvent(new CustomEvent("octolink-bind-expression", { detail: { expression: node.expression, valueType: (node.valueTypeHint as WatchVariable["value_type"]) || "raw", label: node.name } })); }} title="Bind to selected widget">Bind</button>
            </>
          )}
          {hasChildren && !node.loadedChildren && !node.loadingChildren && (
            <button
              className="btn-sm btn-secondary"
              style={{ fontSize: "0.68em", height: "20px", padding: "0 5px" }}
              onClick={(e) => { e.stopPropagation(); onExpand(node.id); }}
            >
              Expand
            </button>
          )}
          {hasChildren && node.loadedChildren && (
            <button
              className="btn-sm btn-secondary"
              style={{ fontSize: "0.68em", height: "20px", padding: "0 5px" }}
              onClick={(e) => { e.stopPropagation(); onExpand(node.id); }}
            >
              {isExpanded ? "▾" : "▸"}
            </button>
          )}
        </div>
      </div>
      {isExpanded && node.children && node.children.map((child) => (
        <VariableTreeItem
          key={child.id}
          node={child}
          depth={depth + 1}
          expandedIds={expandedIds}
          selectedId={selectedId}
          onSelect={onSelect}
          onExpand={onExpand}
          onAdd={onAdd}
          onDoubleClick={onDoubleClick}
        />
      ))}
    </>
  );
}

// ── App Component ───────────────────────────────────────────────────────────

function App() {
  // ── Language ──────────────────────────────────────────────────────────────
  type AppLanguage = "zh" | "en";
  const [language, setLanguage] = useState<AppLanguage>(() => {
    return (localStorage.getItem("octolink.language") as AppLanguage) || "zh";
  });
  useEffect(() => { localStorage.setItem("octolink.language", language); }, [language]);

  // ── Theme ──────────────────────────────────────────────────────────────
  type AppTheme = "light" | "dark";
  const [appTheme, setAppTheme] = useState<AppTheme>(() => {
    const saved = localStorage.getItem("octolink.appTheme");
    return saved === "dark" ? "dark" : "light";
  });
  useEffect(() => {
    localStorage.setItem("octolink.appTheme", appTheme);
    document.documentElement.dataset.theme = appTheme;
    document.body.dataset.theme = appTheme;
  }, [appTheme]);

  const i18n = {
    zh: {
      connection: "连接", addWatch: "添加变量", watchVariables: "监视变量",
      livePlot: "实时曲线", logs: "日志", developerTools: "开发者工具",
      settings: "设置", language: "语言", file: "文件", view: "视图",
      startWatch: "开始监视", stopWatch: "停止监视", pause: "暂停", resume: "继续",
      clear: "清空", clearHistory: "清空历史", timeWindow: "时间窗口",
      autoScaleY: "自动 Y 轴", selectVariablesToPlot: "选择变量以显示曲线",
      waitingForSamples: "等待采样数据...", noDataYet: "暂无数据",
      openocd: "OpenOCD", gdb: "GDB", startOpenOcd: "启动 OpenOCD",
      stopOpenOcd: "停止", killAll: "强制终止", startGdb: "启动 GDB",
      connect: "连接", advancedConnection: "高级连接", elfPath: "ELF 路径",
      mode: "模式", extraCommands: "额外命令", continue_: "继续运行",
      interrupt: "中断", resetHalt: "复位暂停", resetRun: "复位运行",
      watchMode: "监视模式", interval: "间隔", runBeforeHalt: "暂停前运行时间",
      selectedVariable: "变量详情", watchSummary: "监视总览", variables: "变量数",
      enabled: "已启用", pollStatus: "轮询状态", elapsed: "耗时",
      address: "地址", success: "成功", errors: "错误", lastError: "最近错误",
      raw: "原始", history: "历史", noVariablesAdded: "尚未添加变量。",
      eval: "求值", cpuID: "CPUID", send: "发送", console: "控制台",
      autoScroll: "自动滚动", verbose: "详细",
      general: "通用", toolchain: "工具链", device: "设备",
      connectToDevice: "连接设备", browse: "浏览", manualControls: "手动控制",
      startingOcd: "正在启动 OpenOCD...", startingGdb: "正在启动 GDB...",
      connectingGdb: "正在连接 GDB...", connected: "已连接",
      yZoom: "Y 缩放", wheelHint: "滚轮: X 缩放 | Shift+滚轮: Y 缩放",
      toggleConsole: "切换控制台", toggleDevTools: "切换开发者工具",
      newProfile: "新建配置", openProfile: "打开配置", saveProfile: "保存配置",
      armToolchainBinDir: "ARM 工具链目录", gdbExecutablePath: "GDB 可执行文件路径",
      openocdExecutablePath: "OpenOCD 可执行文件路径", openocdScriptsDir: "OpenOCD 脚本目录",
      openocdCfgFile: "OpenOCD CFG 文件", disableTclTelnet: "禁用 TCL/Telnet",
      deviceProfile: "设备配置", stopGdb: "停止 GDB",
      ready: "就绪", starting: "启动中", stopped: "已停止", error: "错误",
      target: "目标", running: "运行中", unknown: "未知",
      selectFromRight: "从右侧监视列表中选择变量", plotted: "已绘图",
      samples: "采样", disconnect: "断开连接", ocdCfgFile: "OpenOCD CFG 文件",
      interfaceCfg: "接口 CFG", targetCfg: "目标 CFG", adapterSpeed: "适配器速度",
      saveProfileAs: "另存为...", recentProfiles: "最近配置", clearRecentProfiles: "清除最近记录",
      noRecentProfiles: "暂无最近配置", profileLoaded: "配置已加载", profileSaved: "配置已保存",
      profileLoadError: "加载配置失败", disconnecting: "断开中...", profile: "配置",
      untitledProfile: "未命名配置",
      exportWatchDataCsv: "导出监视数据 CSV...", csvExported: "CSV 已导出",
      noHistoryToExport: "暂无监视历史数据可导出",
      exportCsvWide: "导出 CSV (宽表)", exportCsvLong: "导出 CSV (长表)",
      plotSettings: "曲线设置", visibleInPlot: "显示曲线", color: "颜色",
      lineWidth: "线宽", yMode: "Y 轴模式", auto: "自动", manual: "手动",
      yMin: "Y 最小值", yMax: "Y 最大值", yScale: "Y 缩放",
      resetStyle: "重置样式", manualYHint: "手动 Y 轴建议单变量显示时使用",
      yScaleMode: "Y 轴模式", globalScale: "全局", perChannelScale: "独立缩放", stackedScale: "分轨显示",
      perChannelHint: "独立缩放：每个变量使用自己的 Y 轴范围",
      stackedHint: "分轨显示：每个变量独占一个轨道",
      profileName: "配置名称", renameProfile: "重命名配置", edit: "编辑", saveName: "保存名称",
      workspaceLabel: "工作区", workspaceTitlePrefix: "工作区", renameWorkspace: "重命名工作区...",
      renameWorkspaceTitle: "重命名工作区", workspaceName: "工作区名称", workspaceNameEmpty: "工作区名称不能为空",
      cancel: "取消", dashboardOnly: "仅仪表盘",
      importDashboardOnly: "仅导入仪表盘...", exportDashboardOnly: "仅导出仪表盘...",
      workspacePrimaryHint: "工作区 JSON 是主配置，仪表盘 JSON 仅用于画布迁移。",
      xMode: "X 轴模式", autoFit: "智能适配", rollingWindow: "滚动窗口", fullHistory: "保留历史",
      autoFitHint: "智能适配：历史较短时自动填满视野，历史较长时滚动显示",
      rollingHint: "滚动窗口：始终显示最近 N 秒",
      fullHistoryHint: "保留历史：显示全部保留的采样历史",
      timeWindowOnlyRolling: "仅滚动窗口模式有效",
      xAutoFitDisabledHint: "智能适配模式下由数据范围自动决定 X 轴",
      yAutoDisabledHint: "自动 Y 轴开启时由数据范围自动决定 Y 轴",
      scaleDiffWarning: "变量量级差异较大，建议使用独立缩放或分轨显示",
      searchVariables: "搜索变量",
      showAll: "全部显示",
      hideAll: "全部隐藏",
      clearValues: "清空数据",
      copy: "复制",
      copied: "已复制",
      selectedAxis: "当前刻度",
      axisFollowsSelected: "左侧刻度对应当前选中变量",
      currentValue: "当前值",
      browseSymbols: "浏览符号",
      symbolBrowser: "符号浏览器",
      reloadSymbols: "重新加载符号",
      includeFunctions: "包含函数",
      searchSymbols: "搜索符号",
      symbolName: "符号名",
      symbolSize: "大小",
      section: "段",
      guessType: "推测类型",
      gdbType: "GDB 类型",
      addType: "添加类型",
      addToWatch: "加入监视",
      alreadyAdded: "已添加",
      recentExpressions: "最近变量",
      quickTemplates: "常用模板",
      resolveType: "查询类型",
      resolveVisible: "查询可见类型",
      expand: "展开",
      complex: "复合类型",
      addRaw: "添加 Raw",
      typeResolved: "类型已查询",
      typeQueryFailed: "类型查询失败",
      noDebugInfo: "无调试类型信息。使用 -g 编译以获取准确类型。",
      startGdbForTypes: "启动 GDB 或连接设备以解析 C 类型",
      showingCount: "显示 {0} / {1}",
      variablePicker: "选择变量",
      sourceFiles: "代码文件",
      allFiles: "全部文件",
      variableTree: "变量树",
      reloadVariables: "重新加载变量",
      collapse: "折叠",
      addVariable: "添加变量",
      addSelectedVariable: "添加选中变量",
      copyExpression: "复制表达式",
      complexTypeHint: "这是复合类型，请展开后选择成员变量",
      doubleClickToAdd: "双击叶子变量可添加到监视栏",
      requiresGdb: "变量选择器需要先启动 GDB 并加载 ELF 调试信息",
      sourceFile: "代码文件",
      expression: "表达式",
      type: "类型",
      drawable: "可绘图",
      expandable: "可展开",
      leafVariable: "叶子变量",
      commandPalette: "命令面板",
      searchCommands: "搜索命令",
      agentBridge: "Agent 桥接",
      enableAgentBridge: "启用 Agent 桥接",
      snapshotPath: "快照路径",
      snapshotInterval: "快照间隔 (ms)",
      writeOnce: "写入一次",
      lastWrite: "上次写入",
      copyAgentPrompt: "复制 Agent Prompt",
      agentPromptCopied: "Agent Prompt 已复制",
      agentSnapshotWritten: "Agent 快照已写入",
      debugSnapshot: "调试快照",
      copyJson: "复制 JSON",
      saveJson: "保存 JSON",
      refresh: "刷新",
      noErrors: "暂无错误",
      sessionMarker: "会话标记",
      addMarker: "添加标记",
      markerLabel: "标记名称",
      recentMarkers: "最近标记",
      watchStopped: "监视已停止",
      sampleInterval: "采样间隔",
      lastSample: "上次采样",
      session: "会话",
      addDrawableChildren: "添加可绘图成员",
      addAllVisibleLeaves: "添加当前可见叶子",
      recentAdded: "最近添加",
      addedNVariables: "已添加 {n} 个变量",
      resetLayout: "重置布局",
      addWidget: "添加组件",
      deleteWidget: "删除组件",
      duplicateWidget: "复制组件",
      widgetConfig: "组件配置",
      numericCard: "数值卡片",
      bitfield: "位域显示",
      barArray: "数组柱状图",
      matrixHeatmap: "矩阵/热力图",
      statusLed: "状态灯",
      rawText: "原始文本",
      bindings: "数据绑定",
      configJson: "配置 JSON",
      noWidgetSelected: "未选择组件",
      addToDashboard: "添加到仪表盘",
      asNumericCard: "作为数值卡片",
      asBitfield: "作为位域",
      asLivePlot: "作为曲线",
      noWidgetData: "无组件数据",
      symbolProvider: "符号提供器",
      offlineGdbPlanned: "离线 GDB 符号索引将在后续版本支持",
      deviceTab: "设备", variablesTab: "变量", widgetsTab: "组件", watchTab: "监视", canvasTab: "画布", logsTab: "日志", toolsTab: "工具", settingsTab: "设置",
      dashboardCanvas: "仪表画布",
      bindVariable: "绑定变量", bindToSelectedWidget: "绑定到选中组件", missingWatchVariable: "Watch 中不存在该变量", fromWatch: "从 Watch 选择", manualExpression: "手动表达式", addBinding: "添加绑定",
      widgetPalette: "组件栏",
      newDashboard: "新建仪表盘",
      saveDashboard: "保存仪表盘",
      saveDashboardAs: "仪表盘另存为...",
      openDashboard: "打开仪表盘",
      workspaceLayout: "工作台布局",
      crosshair: "十字光标",
      plotHint: "滚轮缩放 X 轴，Shift+滚轮缩放 Y 轴，双击自动适配",
      layoutPreset: "布局预设",
      balanced: "均衡",
      plotFocus: "曲线优先",
      watchFocus: "监视优先",
      consoleFocus: "控制台优先",
      variableWork: "变量工作",
      newSession: "新建会话",
      saveSession: "保存会话",
      openSession: "打开会话",
      sessionNotes: "会话笔记",
      copyVisibleLogs: "复制可见日志",
      saveLogs: "保存日志",
      typeFilter: "类型筛选",
      drawableOnly: "仅可绘图",
      integer: "整数",
      complexFilter: "复合类型",
      addSearchResults: "添加搜索结果",
      watchStats: "变量统计",
      min_: "最小值",
      max_: "最大值",
      slope: "斜率",
      mean: "均值",
      delta: "变化量",
      widgetGallery: "组件库",
      widgetGalleryHint: "拖拽组件到画布",
      widgetDescLivePlot: "多通道实时曲线图，支持缩放、标记和多种显示模式",
      widgetDescNumericCard: "单变量数值大卡片，适合关键指标监控",
      widgetDescBitfield: "按位显示寄存器值，支持 8/16/32 bit 和自定义标签",
      widgetDescBarArray: "多通道数组柱状图，适合 ADC 采样、电流监控",
      widgetDescMatrix: "二维矩阵热力图，适合循迹传感器、图像数据",
      widgetDescStatusLed: "布尔状态指示灯，支持阈值比较和闪烁",
      widgetDescRawText: "显示变量原始数值，适合日志和调试输出",
      widgetUseCaseLivePlot: "姿态角、电机转速、温度曲线",
      widgetUseCaseNumericCard: "Tick 计数、电压、角度",
      widgetUseCaseBitfield: "寄存器标志位、故障码",
      widgetUseCaseBarArray: "8 路灰度、4 路电流",
      widgetUseCaseMatrix: "循迹阵列、温度矩阵",
      widgetUseCaseStatusLed: "使能状态、报警指示",
      widgetUseCaseRawText: "调试输出、变量快照",
      basic: "基本信息",
      layout_: "布局",
      typeSettings: "组件设置",
      actions: "操作",
      advanced: "高级",
      copyWidgetJson: "复制组件 JSON",
      copyBindingExpressions: "复制绑定表达式",
      layoutX: "X 列",
      layoutY: "Y 行",
      layoutW: "宽度",
      layoutH: "高度",
      numericSettings: "数值设置",
      bitfieldSettings: "位域设置",
      barArraySettings: "柱状图设置",
      matrixSettings: "矩阵设置",
      livePlotSettings: "曲线设置",
      statusLedSettings: "状态灯设置",
      rawTextSettings: "文本设置",
      precision: "精度",
      unit: "单位",
      displayMode: "显示模式",
      minimum: "最小值",
      maximum: "最大值",
      warnBelow: "警告下限",
      warnAbove: "警告上限",
      windowSec: "窗口秒数", autoScale: "自动缩放",
      showGrid: "显示网格", showLegend: "显示图例", showCrosshair: "十字光标",
      channelStyle: "通道样式", manualRange: "手动范围",
      activeColor: "激活颜色", inactiveColor: "未激活颜色", showValues: "显示数值",
      onThreshold: "点亮阈值", invert: "反相", onLabel: "开启标签", offLabel: "关闭标签",
      blinkOnStale: "过期闪烁", monospace: "等宽字体", wrap: "自动换行", maxLines: "最大行数",
      rows: "行数",
      columns: "列数",
      colorMode: "颜色模式",
      widgetInspector: "组件检查器",
      dashboardInspector: "仪表盘检查器",
      workspace: "工作区",
      newWorkspace: "新建工作区",
      openWorkspace: "打开工作区...",
      saveWorkspace: "保存工作区",
      saveWorkspaceAs: "工作区另存为...",
      exportDashboard: "导出仪表盘...",
      importDashboard: "导入仪表盘...",
      recentWorkspaces: "最近工作区",
      selectWidgetHint: "从左侧组件库拖拽组件到画布。选中组件后可在这里配置布局、绑定和显示选项。",
      dragToCanvasHint: "拖拽到画布",
      tidyArrange: "规范排布",
      tidyArrangeAll: "排布全部",
      alignLeft: "左对齐",
      alignRight: "右对齐",
      alignTop: "顶对齐",
      alignBottom: "底对齐",
      distributeHorizontal: "水平等距",
      distributeVertical: "垂直等距",
      equalizeWidth: "统一宽度",
      equalizeHeight: "统一高度",
      equalizeBoth: "统一尺寸",
      deleteSelectedWidgets: "删除选中",
      duplicateSelectedWidgets: "复制选中",
      selectAllWidgets: "全选组件",
      clearSelection: "清除选择",
      openInspector: "打开检查器",
      dragVariableToBind: "拖拽变量到组件以绑定",
      noBinding: "未绑定",
      noData: "无数据",
      bindingOk: "正常",
      bindingError: "错误",
      bindingStale: "过期",
      missingWatch: "缺失",
      offlineSymbols: "离线符号",
      loadFromElf: "从 ELF 加载",
      loadedFromCache: "已从缓存加载",
      loadedByOfflineGdb: "离线 GDB",
      groupMode: "分组",
      flat: "平铺",
      prefix: "前缀",
      globalGroup: "全局",
      includeSystemFiles: "包含系统库",
      sourcePath: "源文件路径",
      rawDeclaration: "原始声明",
      rawPtype: "原始 ptype",
      noWatchVariables: "暂无监视变量",
      commandPaletteHint: "输入命令或功能名称",
      commandPaletteFooter: "↑↓ 导航 · Enter 执行 · Esc 关闭",
      showGroup: "显示",
      hideGroup: "隐藏",
      unknownSource: "未知文件",
      variablesInFile: "个变量",
      projectRoot: "工程根目录",
      streamTab: "数据流",
      serialConnection: "串口连接",
      serialPort: "串口",
      refreshPorts: "刷新",
      baudRate: "波特率",
      dataBits: "数据位",
      parity: "校验",
      stopBits: "停止位",
      flowControl: "流控",
      openSerial: "打开串口",
      closeSerial: "关闭串口",
      serialOpen: "已打开",
      serialClosed: "已关闭",
      rxBytes: "接收",
      txBytes: "发送",
      decoder: "解码器",
      decoderRaw: "原始流",
      decoderRawHint: "仅显示终端原始数据",
      decoderLineKv: "键值行",
      decoderJsonLines: "JSON 行",
      decoderOctolinkBinary: "OctoLink 二进制",
      injectDemoData: "注入演示数据",
      openFullConsole: "打开完整控制台",
      orViewBelow: "也可以直接在下方查看",
      rawTerminal: "原始终端",
      terminalView: "显示",
      terminalText: "文本",
      terminalHex: "十六进制",
      terminalMixed: "混合",
      timestamp: "时间戳",
      noSerialData: "暂无数据。请打开串口或注入演示数据。",
      saveFile: "保存",
      txPlaceholder: "输入要发送的数据...",
      newline: "换行",
      noNewline: "不追加",
      streamVariables: "数据流变量",
      streamVarCount: "数据流变量",
      clearStreamVariables: "清空数据流变量",
      clearStreamAndTerminal: "清空数据流和终端",
      streamCleared: "已清空数据流变量",
      streamValuesCleared: "已清空数据流数值与历史",
      streamClearConfirm: "确定清空当前所有数据流变量和历史数据吗？这不会关闭串口，也不会删除仪表盘组件。",
      bind: "绑定",
      createCard: "卡片",
      createPlot: "曲线",
      createText: "文本",
      selectWidgetFirst: "请先选择组件",
      noStreamVars: "暂无数据流变量。切换到 Line KV / JSON Lines / OctoLink Binary 后接收数据。",
      streamSubtitle: "串口原始流、文本协议和 OctoLink Binary 调试",
      serialStatLine: "接收",
      dataSources: "数据源",
      allSources: "全部",
      gdbSource: "GDB",
      streamSource: "数据流",
      sourceName: "名称",
      sourceValue: "值",
      sourceType: "类型",
      sourceStatus: "状态",
      sourceSamples: "样本",
      rename: "重命名",
      noDataSources: "暂无数据源",
      missingSource: "数据源缺失",
      noStreamData: "暂无数据",
      restoreWorkspaceCache: "已恢复上次工作区缓存",
      openDataSources: "打开数据源",
      streamVarsSummary: "个数据流变量，右侧数据源栏可绑定/拖拽/改名",
      theme: "主题", themeLight: "浅色", themeDark: "深色", appearance: "外观",
    },
    en: {
      connection: "Connection", addWatch: "Add Watch", watchVariables: "Watch Variables",
      livePlot: "Live Plot", logs: "Logs", developerTools: "Developer Tools",
      settings: "Settings", language: "Language", file: "File", view: "View",
      startWatch: "Start Watch", stopWatch: "Stop Watch", pause: "Pause", resume: "Resume",
      clear: "Clear", clearHistory: "Clear History", timeWindow: "Time Window",
      autoScaleY: "Auto Y", selectVariablesToPlot: "Select variables to plot",
      waitingForSamples: "Waiting for samples...", noDataYet: "No data yet",
      openocd: "OpenOCD", gdb: "GDB", startOpenOcd: "Start OpenOCD",
      stopOpenOcd: "Stop", killAll: "Kill", startGdb: "Start GDB",
      connect: "Connect", advancedConnection: "Advanced", elfPath: "ELF Path",
      mode: "Mode", extraCommands: "Extra Commands", continue_: "Continue",
      interrupt: "Interrupt", resetHalt: "Reset Halt", resetRun: "Reset Run",
      watchMode: "Watch Mode", interval: "Interval", runBeforeHalt: "Run before halt",
      selectedVariable: "Variable Detail", watchSummary: "Watch Summary", variables: "Variables",
      enabled: "Enabled", pollStatus: "Poll Status", elapsed: "Elapsed",
      address: "Address", success: "Success", errors: "Errors", lastError: "Last Error",
      raw: "Raw", history: "History", noVariablesAdded: "No variables added.",
      eval: "Eval", cpuID: "CPUID", send: "Send", console: "Console",
      autoScroll: "Auto-scroll", verbose: "Verbose",
      general: "General", toolchain: "Toolchain", device: "Device",
      connectToDevice: "Connect to Device", browse: "Browse", manualControls: "Manual Controls",
      startingOcd: "Starting OpenOCD...", startingGdb: "Starting GDB...",
      connectingGdb: "Connecting GDB...", connected: "Connected",
      yZoom: "Y Zoom", wheelHint: "Wheel: X zoom | Shift+Wheel: Y zoom",
      toggleConsole: "Toggle Console", toggleDevTools: "Toggle Developer Tools",
      newProfile: "New Profile", openProfile: "Open Profile", saveProfile: "Save Profile",
      armToolchainBinDir: "ARM Toolchain Bin Dir", gdbExecutablePath: "GDB Executable Path",
      openocdExecutablePath: "OpenOCD Executable Path", openocdScriptsDir: "OpenOCD Scripts Dir",
      openocdCfgFile: "OpenOCD CFG File", disableTclTelnet: "Disable TCL/Telnet",
      deviceProfile: "Device Profile", stopGdb: "Stop GDB",
      ready: "Ready", starting: "Starting", stopped: "Stopped", error: "Error",
      target: "Target", running: "Running", unknown: "Unknown",
      selectFromRight: "Select a variable from the watch list on the right", plotted: "plotted",
      samples: "samples", disconnect: "Disconnect", ocdCfgFile: "OpenOCD CFG File",
      interfaceCfg: "Interface CFG", targetCfg: "Target CFG", adapterSpeed: "Adapter Speed",
      saveProfileAs: "Save Profile As...", recentProfiles: "Recent Profiles", clearRecentProfiles: "Clear Recent Profiles",
      noRecentProfiles: "No recent profiles", profileLoaded: "Profile loaded", profileSaved: "Profile saved",
      profileLoadError: "Failed to load profile", disconnecting: "Disconnecting...", profile: "Profile",
      untitledProfile: "Untitled Profile",
      exportWatchDataCsv: "Export Watch Data CSV...", csvExported: "CSV exported",
      noHistoryToExport: "No watch history to export",
      exportCsvWide: "Export CSV (Wide)", exportCsvLong: "Export CSV (Long)",
      plotSettings: "Plot Settings", visibleInPlot: "Visible in Plot", color: "Color",
      lineWidth: "Line Width", yMode: "Y Mode", auto: "Auto", manual: "Manual",
      yMin: "Y Min", yMax: "Y Max", yScale: "Y Scale",
      resetStyle: "Reset Style", manualYHint: "Manual Y works best with one visible channel",
      yScaleMode: "Y Scale Mode", globalScale: "Global", perChannelScale: "Per Channel", stackedScale: "Stacked",
      perChannelHint: "Per Channel: each variable uses its own Y range",
      stackedHint: "Stacked: each variable gets its own lane",
      profileName: "Profile Name", renameProfile: "Rename Profile", edit: "Edit", saveName: "Save Name",
      workspaceLabel: "Workspace", workspaceTitlePrefix: "Workspace", renameWorkspace: "Rename Workspace...",
      renameWorkspaceTitle: "Rename Workspace", workspaceName: "Workspace Name", workspaceNameEmpty: "Workspace name cannot be empty",
      cancel: "Cancel", dashboardOnly: "Dashboard Only",
      importDashboardOnly: "Import Dashboard Only...", exportDashboardOnly: "Export Dashboard Only...",
      workspacePrimaryHint: "Workspace JSON is the primary config; Dashboard JSON is canvas-only.",
      xMode: "X Mode", autoFit: "Auto Fit", rollingWindow: "Rolling", fullHistory: "Retained History",
      autoFitHint: "Auto Fit: fit short history, roll when history exceeds window",
      rollingHint: "Rolling: always show latest N seconds",
      fullHistoryHint: "Retained History: show all retained samples",
      timeWindowOnlyRolling: "Rolling mode only",
      xAutoFitDisabledHint: "Auto Fit: X axis determined by data range",
      yAutoDisabledHint: "Auto Y: Y axis determined by data range",
      scaleDiffWarning: "Large scale difference; use Per Channel or Stacked",
      searchVariables: "Search variables",
      showAll: "Show All",
      hideAll: "Hide All",
      clearValues: "Clear Values",
      copy: "Copy",
      copied: "Copied",
      selectedAxis: "Selected Axis",
      axisFollowsSelected: "Left axis follows selected variable",
      currentValue: "Current",
      browseSymbols: "Browse Symbols",
      symbolBrowser: "Symbol Browser",
      reloadSymbols: "Reload Symbols",
      includeFunctions: "Include Functions",
      searchSymbols: "Search symbols",
      symbolName: "Symbol",
      symbolSize: "Size",
      section: "Section",
      guessType: "Guess Type",
      gdbType: "GDB Type",
      addType: "Add Type",
      addToWatch: "Add to Watch",
      alreadyAdded: "Already added",
      recentExpressions: "Recent Expressions",
      quickTemplates: "Quick Templates",
      resolveType: "Type",
      resolveVisible: "Resolve Visible",
      expand: "Expand",
      complex: "Complex",
      addRaw: "Add Raw",
      typeResolved: "Type resolved",
      typeQueryFailed: "Type query failed",
      noDebugInfo: "No debug type info. Compile with -g for accurate types.",
      startGdbForTypes: "Start GDB or Connect to Device to resolve C types",
      showingCount: "Showing {0} of {1}",
      variablePicker: "Variables",
      sourceFiles: "Source Files",
      allFiles: "All Files",
      variableTree: "Variable Tree",
      reloadVariables: "Reload Variables",
      collapse: "Collapse",
      addVariable: "Add Variable",
      addSelectedVariable: "Add Selected",
      copyExpression: "Copy Expression",
      complexTypeHint: "Complex type. Expand it and select a member.",
      doubleClickToAdd: "Double-click a leaf variable to add it to Watch",
      requiresGdb: "Variable picker requires GDB to be started with ELF debug info",
      sourceFile: "Source File",
      expression: "Expression",
      type: "Type",
      drawable: "Drawable",
      expandable: "Expandable",
      leafVariable: "Leaf Variable",
      commandPalette: "Command Palette",
      searchCommands: "Search commands",
      agentBridge: "Agent Bridge",
      enableAgentBridge: "Enable Agent Bridge",
      snapshotPath: "Snapshot Path",
      snapshotInterval: "Snapshot Interval (ms)",
      writeOnce: "Write Once",
      lastWrite: "Last Write",
      copyAgentPrompt: "Copy Agent Prompt",
      agentPromptCopied: "Agent Prompt copied",
      agentSnapshotWritten: "Agent snapshot written",
      debugSnapshot: "Debug Snapshot",
      copyJson: "Copy JSON",
      saveJson: "Save JSON",
      refresh: "Refresh",
      noErrors: "No errors",
      sessionMarker: "Session Marker",
      addMarker: "Add Marker",
      markerLabel: "Marker Label",
      recentMarkers: "Recent Markers",
      watchStopped: "Watch Stopped",
      sampleInterval: "Sample Interval",
      lastSample: "Last Sample",
      session: "Session",
      addDrawableChildren: "Add Drawable Children",
      addAllVisibleLeaves: "Add Visible Leaves",
      recentAdded: "Recent Added",
      addedNVariables: "Added {n} variables",
      resetLayout: "Reset Layout",
      addWidget: "Add Widget",
      deleteWidget: "Delete Widget",
      duplicateWidget: "Duplicate Widget",
      widgetConfig: "Widget Config",
      numericCard: "Numeric Card",
      bitfield: "Bitfield",
      barArray: "Bar Array",
      matrixHeatmap: "Matrix / Heatmap",
      statusLed: "Status LED",
      rawText: "Raw Text",
      bindings: "Bindings",
      configJson: "Config JSON",
      noWidgetSelected: "No widget selected",
      addToDashboard: "Add to Dashboard",
      asNumericCard: "As Numeric Card",
      asBitfield: "As Bitfield",
      asLivePlot: "As Live Plot",
      noWidgetData: "No widget data",
      symbolProvider: "Symbol Provider",
      offlineGdbPlanned: "Offline GDB symbol indexing will be supported in a future version",
      deviceTab: "Device", variablesTab: "Variables", widgetsTab: "Widgets", watchTab: "Watch", canvasTab: "Canvas", logsTab: "Logs", toolsTab: "Tools", settingsTab: "Settings",
      dashboardCanvas: "Dashboard Canvas",
      bindVariable: "Bind Variable", bindToSelectedWidget: "Bind to Selected Widget", missingWatchVariable: "Missing Watch variable", fromWatch: "From Watch", manualExpression: "Manual Expression", addBinding: "Add Binding",
      widgetPalette: "Widget Palette",
      newDashboard: "New Dashboard",
      saveDashboard: "Save Dashboard",
      saveDashboardAs: "Save Dashboard As...",
      openDashboard: "Open Dashboard",
      workspaceLayout: "Workspace Layout",
      crosshair: "Crosshair",
      plotHint: "Wheel zooms X, Shift+Wheel zooms Y, double-click to auto-fit",
      layoutPreset: "Layout Preset",
      balanced: "Balanced",
      plotFocus: "Plot Focus",
      watchFocus: "Watch Focus",
      consoleFocus: "Console Focus",
      variableWork: "Variable Work",
      newSession: "New Session",
      saveSession: "Save Session",
      openSession: "Open Session",
      sessionNotes: "Session Notes",
      copyVisibleLogs: "Copy Visible Logs",
      saveLogs: "Save Logs",
      typeFilter: "Type Filter",
      drawableOnly: "Drawable Only",
      integer: "Integer",
      complexFilter: "Complex",
      addSearchResults: "Add Search Results",
      watchStats: "Watch Stats",
      min_: "Min",
      max_: "Max",
      slope: "Slope",
      mean: "Mean",
      delta: "Delta",
      widgetGallery: "Widget Gallery",
      widgetGalleryHint: "Drag a component to the canvas",
      widgetDescLivePlot: "Multi-channel real-time plot with zoom, markers and display modes",
      widgetDescNumericCard: "Large numeric card for a single variable, ideal for key metrics",
      widgetDescBitfield: "Bit-level register display, supports 8/16/32 bit and custom labels",
      widgetDescBarArray: "Multi-channel bar chart, suitable for ADC sampling and current monitoring",
      widgetDescMatrix: "2D matrix heatmap, ideal for line tracking sensors and image data",
      widgetDescStatusLed: "Boolean status indicator with threshold comparison and blink",
      widgetDescRawText: "Raw variable value display, suitable for logs and debug output",
      widgetUseCaseLivePlot: "Attitude angles, motor speed, temperature curves",
      widgetUseCaseNumericCard: "Tick count, voltage, angle",
      widgetUseCaseBitfield: "Register flags, fault codes",
      widgetUseCaseBarArray: "8-channel grayscale, 4-channel current",
      widgetUseCaseMatrix: "Line tracking array, temperature matrix",
      widgetUseCaseStatusLed: "Enable status, alarm indicator",
      widgetUseCaseRawText: "Debug output, variable snapshot",
      basic: "Basic",
      layout_: "Layout",
      typeSettings: "Type Settings",
      actions: "Actions",
      advanced: "Advanced",
      copyWidgetJson: "Copy Widget JSON",
      copyBindingExpressions: "Copy Binding Expressions",
      layoutX: "X Col",
      layoutY: "Y Row",
      layoutW: "Width",
      layoutH: "Height",
      numericSettings: "Numeric Settings",
      bitfieldSettings: "Bitfield Settings",
      barArraySettings: "Bar Settings",
      matrixSettings: "Matrix Settings",
      livePlotSettings: "Plot Settings",
      statusLedSettings: "Status LED Settings",
      rawTextSettings: "Raw Text Settings",
      precision: "Precision",
      unit: "Unit",
      displayMode: "Display Mode",
      minimum: "Min",
      maximum: "Max",
      warnBelow: "Warn Below",
      warnAbove: "Warn Above",
      windowSec: "Window Sec", autoScale: "Auto Scale",
      showGrid: "Show Grid", showLegend: "Show Legend", showCrosshair: "Crosshair",
      channelStyle: "Channel Style", manualRange: "Manual Range",
      activeColor: "Active Color", inactiveColor: "Inactive Color", showValues: "Show Values",
      onThreshold: "On Threshold", invert: "Invert", onLabel: "On Label", offLabel: "Off Label",
      blinkOnStale: "Blink on Stale", monospace: "Monospace", wrap: "Wrap", maxLines: "Max Lines",
      rows: "Rows",
      columns: "Columns",
      colorMode: "Color Mode",
      widgetInspector: "Widget Inspector",
      dashboardInspector: "Dashboard Inspector",
      workspace: "Workspace",
      newWorkspace: "New Workspace",
      openWorkspace: "Open Workspace...",
      saveWorkspace: "Save Workspace",
      saveWorkspaceAs: "Save Workspace As...",
      exportDashboard: "Export Dashboard...",
      importDashboard: "Import Dashboard...",
      recentWorkspaces: "Recent Workspaces",
      selectWidgetHint: "Drag a component from the Widget Gallery to the canvas. Select a widget to configure layout, bindings, and display options.",
      dragToCanvasHint: "Drag to Canvas",
      tidyArrange: "Tidy Arrange",
      tidyArrangeAll: "Tidy All",
      alignLeft: "Align Left",
      alignRight: "Align Right",
      alignTop: "Align Top",
      alignBottom: "Align Bottom",
      distributeHorizontal: "Distribute H",
      distributeVertical: "Distribute V",
      equalizeWidth: "Equalize Width",
      equalizeHeight: "Equalize Height",
      equalizeBoth: "Equalize Both",
      deleteSelectedWidgets: "Delete Selected",
      duplicateSelectedWidgets: "Duplicate Selected",
      selectAllWidgets: "Select All",
      clearSelection: "Clear Selection",
      openInspector: "Open Inspector",
      dragVariableToBind: "Drag to widget to bind",
      noBinding: "No Binding",
      noData: "No Data",
      bindingOk: "OK",
      bindingError: "Error",
      bindingStale: "Stale",
      missingWatch: "Missing",
      offlineSymbols: "Offline Symbols",
      loadFromElf: "Load from ELF",
      loadedFromCache: "Loaded from Cache",
      loadedByOfflineGdb: "Offline GDB",
      groupMode: "Group",
      flat: "Flat",
      prefix: "Prefix",
      globalGroup: "Global",
      includeSystemFiles: "Include system files",
      sourcePath: "Source Path",
      rawDeclaration: "Raw Declaration",
      rawPtype: "Raw ptype",
      noWatchVariables: "No watch variables",
      commandPaletteHint: "Type a command or feature name",
      commandPaletteFooter: "↑↓ Navigate · Enter Run · Esc Close",
      showGroup: "Show",
      hideGroup: "Hide",
      unknownSource: "Unknown",
      variablesInFile: "vars",
      projectRoot: "Project Root",
      streamTab: "Stream",
      serialConnection: "Serial Connection",
      serialPort: "Port",
      refreshPorts: "Refresh",
      baudRate: "Baud",
      dataBits: "Data",
      parity: "Parity",
      stopBits: "Stop",
      flowControl: "Flow",
      openSerial: "Open",
      closeSerial: "Close",
      serialOpen: "Open",
      serialClosed: "Closed",
      rxBytes: "RX",
      txBytes: "TX",
      decoder: "Decoder",
      decoderRaw: "Raw",
      decoderRawHint: "terminal only",
      decoderLineKv: "Line KV",
      decoderJsonLines: "JSON Lines",
      decoderOctolinkBinary: "OctoLink Binary",
      injectDemoData: "Inject Demo Data",
      openFullConsole: "Open Full Console",
      orViewBelow: "or view below",
      rawTerminal: "Raw Terminal",
      terminalView: "View",
      terminalText: "Text",
      terminalHex: "Hex",
      terminalMixed: "Mixed",
      timestamp: "TS",
      noSerialData: "No data. Open a serial port or inject demo data.",
      saveFile: "Save",
      txPlaceholder: "TX...",
      newline: "NL",
      noNewline: "No NL",
      streamVariables: "Stream Variables",
      streamVarCount: "Stream vars",
      clearStreamVariables: "Clear Stream Variables",
      clearStreamAndTerminal: "Clear Stream + Terminal",
      streamCleared: "Stream variables cleared",
      streamValuesCleared: "Stream values and history cleared",
      streamClearConfirm: "Clear all current stream variables and history? This will not close the serial port or delete dashboard widgets.",
      bind: "Bind",
      createCard: "Card",
      createPlot: "Plot",
      createText: "Text",
      selectWidgetFirst: "Select a widget first",
      noStreamVars: "No stream variables yet. Use Line KV, JSON Lines, or OctoLink Binary and receive data.",
      streamSubtitle: "Serial raw stream, text protocols, and OctoLink Binary debugging",
      serialStatLine: "RX",
      dataSources: "Data Sources",
      allSources: "All",
      gdbSource: "GDB",
      streamSource: "Stream",
      sourceName: "Name",
      sourceValue: "Value",
      sourceType: "Type",
      sourceStatus: "Status",
      sourceSamples: "Samples",
      rename: "Rename",
      noDataSources: "No data sources",
      missingSource: "Missing Source",
      noStreamData: "No Data",
      restoreWorkspaceCache: "Restored last workspace cache",
      openDataSources: "Open Data Sources",
      streamVarsSummary: "stream variables. Right-side Data Sources panel for bind/drag/rename.",
      theme: "Theme", themeLight: "Light", themeDark: "Dark", appearance: "Appearance",
    },
  };
  const t = i18n[language];

  type TopMenu = "file" | "view" | "variables" | "tools" | "settings" | null;
  const [activeMenu, setActiveMenu] = useState<TopMenu>(null);
  function toggleMenu(menu: TopMenu, e: React.MouseEvent) {
    e.stopPropagation();
    if (menu === "settings") { setSettingsOpen(true); return; }
    setActiveMenu((prev) => (prev === menu ? null : menu));
  }
  useEffect(() => {
    const close = () => setActiveMenu(null);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, []);

  // ── Window controls (custom titlebar) ────────────────────────────────────
  const appWindow = useMemo(() => getCurrentWindow(), []);

  const stopWindowButtonEvent = (e: React.SyntheticEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };

  const handleWindowMinimize = useCallback(async () => {
    console.log("[window] minimize clicked");
    try {
      await appWindow.minimize();
      console.log("[window] minimize ok via js api");
    } catch (err) {
      console.warn("[window] minimize js api failed, fallback to rust", err);
      try {
        await invoke("octolink_window_minimize");
        console.log("[window] minimize ok via rust");
      } catch (fallbackErr) {
        console.error("[window] minimize failed", fallbackErr);
      }
    }
  }, [appWindow]);

  const handleWindowMaximize = useCallback(async () => {
    console.log("[window] toggle maximize clicked");
    try {
      await appWindow.toggleMaximize();
      console.log("[window] toggle maximize ok via js api");
    } catch (err) {
      console.warn("[window] toggle maximize js api failed, fallback to rust", err);
      try {
        await invoke("octolink_window_toggle_maximize");
        console.log("[window] toggle maximize ok via rust");
      } catch (fallbackErr) {
        console.error("[window] toggle maximize failed", fallbackErr);
      }
    }
  }, [appWindow]);

  const handleWindowClose = useCallback(async () => {
    console.log("[window] close clicked");
    try {
      await appWindow.close();
      console.log("[window] close ok via js api");
    } catch (err) {
      console.warn("[window] close js api failed, fallback to rust", err);
      try {
        await invoke("octolink_window_close");
        console.log("[window] close ok via rust");
      } catch (fallbackErr) {
        console.error("[window] close failed", fallbackErr);
      }
    }
  }, [appWindow]);

  // ── Settings modal ───────────────────────────────────────────────────────
  type SettingsTab = "general" | "toolchain" | "openocd";
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("general");
  useEffect(() => {
    if (!settingsOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setSettingsOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [settingsOpen]);

  // ── Connect to Device ────────────────────────────────────────────────────
  const [connectLoading, setConnectLoading] = useState(false);
  const [connectStep, setConnectStep] = useState("");
  const [connectError, setConnectError] = useState("");
  const [deviceProfile, setDeviceProfile] = useState(() => localStorage.getItem("octolink.deviceProfile") || "horco_cmsis_dap_wireless");
  const [showManualControls, setShowManualControls] = useState(false);

  const DEVICE_PROFILES: Record<string, { label: string; ocdMode: "custom" | "split"; interfaceCfg?: string; targetCfg?: string; adapterSpeed?: string; cfgFile?: string }> = {
    horco_cmsis_dap_wireless: { label: "Horco CMSIS-DAP Wireless / STM32H7", ocdMode: "custom", cfgFile: "rm_dap_wireless.cfg" },
    cmsis_dap: { label: "CMSIS-DAP / STM32H7", ocdMode: "split", interfaceCfg: "cmsis-dap.cfg", targetCfg: "stm32h7x.cfg", adapterSpeed: "10000" },
    stlink: { label: "ST-Link / STM32H7", ocdMode: "split", interfaceCfg: "stlink.cfg", targetCfg: "stm32h7x.cfg", adapterSpeed: "8000" },
    jlink: { label: "J-Link / STM32H7", ocdMode: "split", interfaceCfg: "jlink.cfg", targetCfg: "stm32h7x.cfg", adapterSpeed: "12000" },
  };

  // ── Profile state ─────────────────────────────────────────────────────────
  const [currentProfilePath, setCurrentProfilePath] = useState<string | null>(() => localStorage.getItem("octolink.currentProfilePath"));
  const [currentProfileName, setCurrentProfileName] = useState<string>(() => localStorage.getItem("octolink.currentProfileName") ?? "Untitled Profile");
  const [profileDirty, setProfileDirty] = useState(false);
  const [recentProfiles, setRecentProfiles] = useState<RecentProfile[]>(() => {
    try { return JSON.parse(localStorage.getItem("octolink.recentProfiles") || "[]"); } catch { return []; }
  });
  const [profileMessage, setProfileMessage] = useState<{ type: "info" | "error" | "success"; text: string } | null>(null);
  const [disconnectLoading, setDisconnectLoading] = useState(false);
  const applyingProfileRef = useRef(false);
  const applyingWorkspaceRef = useRef(false);
  const workspaceLoadedRef = useRef(false);
  const elfPathRef = useRef("");
  const profileInitializedRef = useRef(false);

  // Auto-dismiss profile messages
  useEffect(() => {
    if (!profileMessage) return;
    const timer = setTimeout(() => setProfileMessage(null), 4000);
    return () => clearTimeout(timer);
  }, [profileMessage]);

  // Persist recent profiles
  useEffect(() => { localStorage.setItem("octolink.recentProfiles", JSON.stringify(recentProfiles)); }, [recentProfiles]);
  useEffect(() => { localStorage.setItem("octolink.currentProfilePath", currentProfilePath ?? ""); }, [currentProfilePath]);
  useEffect(() => { localStorage.setItem("octolink.currentProfileName", currentProfileName); }, [currentProfileName]);

  // ── Profile helpers ─────────────────────────────────────────────────────

  function buildProfileFromCurrentState(name?: string): OctoLinkProfile {
    return {
      schemaVersion: 1,
      name: name ?? currentProfileName,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      paths: { elfPath, gdbExePath, toolchainBinDir },
      openocd: {
        mode: ocdMode, executablePath: ocdExePath, scriptsDir: ocdScriptsDir,
        cfgFile: ocdCfgFile, interfaceCfg, targetCfg, adapterSpeed,
        extraCommands: ocdExtraCommands, disableTelnetTcl, deviceProfile,
      },
      watch: {
        mode: watchMode, intervalMs: watchInterval,
        variables: watchVars.map((v, i) => {
          const cfg = getPlotConfigForVar(v, i);
          return {
            expression: v.expression, valueType: v.value_type,
            plotVisible: cfg.visible,
            color: cfg.color, lineWidth: cfg.lineWidth,
            yMode: cfg.yMode, yMin: cfg.yMin, yMax: cfg.yMax, yScale: cfg.yScale,
          };
        }),
      },
      plot: { windowSec: chartWindowSec, yZoom: chartYZoom, autoScaleY, yScaleMode: plotYScaleMode, xMode: plotXMode, xZoom: plotXZoom },
      ui: { language, showLogs, logTab: logTab as "gdb"|"openocd" },
    };
  }

  function sanitizeFileName(name: string): string {
    return name.replace(/[\\/:*?"<>|]/g, "_").replace(/\s+/g, " ").trim();
  }

  function ensureProfileExtension(path: string): string {
    const lower = path.toLowerCase();
    if (lower.endsWith(".octolink.json") || lower.endsWith(".json")) return path;
    return `${path}.octolink.json`;
  }

  function escapeCsvCell(value: unknown): string {
    const s = String(value ?? "");
    if (/[",\n\r]/.test(s)) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  }

  function buildWatchHistoryCsv(mode: CsvExportMode = "wide"): string {
    const markerList = sessionMarkers;
    function markerAt(ts: number): string {
      const hits = markerList.filter((m) => Math.abs(m.t - ts) < 1000);
      return hits.map((m) => m.label).join(";");
    }

    if (mode === "long") {
      const points: { t: number; expr: string; value: number; source: string; raw: string; sessionId?: number }[] = [];
      for (const v of watchVars) {
        for (const p of watchHistoryRef.current[v.id] ?? []) {
          if (Number.isFinite(p.value)) points.push({ t: p.t, expr: v.expression, value: p.value, source: "gdb", raw: p.raw, sessionId: p.sessionId });
        }
      }
      const sVars = Object.values(streamVariables);
      for (const sv of sVars) {
        for (const p of streamHistoryRef.current[sv.key] ?? []) {
          if (Number.isFinite(p.value)) points.push({ t: p.t, expr: sv.displayName ?? sv.name, value: p.value, source: p.source, raw: p.raw });
        }
      }
      points.sort((a, b) => a.t - b.t);
      if (points.length === 0) return "";
      const t0 = points[0].t;
      const header = ["timestamp_ms", "relative_time_s", "expression", "value", "source", "raw", "sessionId", "marker"];
      const lines = [header.join(",")];
      for (const p of points) {
        lines.push([
          String(p.t), ((p.t - t0) / 1000).toFixed(6),
          escapeCsvCell(p.expr), String(p.value),
          p.source, escapeCsvCell(p.raw),
          p.sessionId != null ? String(p.sessionId) : "",
          escapeCsvCell(markerAt(p.t)),
        ].join(","));
      }
      return lines.join("\n");
    }

    // wide mode
    const activeWatches = watchVars.filter((v) => (watchHistoryRef.current[v.id] ?? []).length > 0);
    const sVars = Object.values(streamVariables).filter((sv) => (streamHistoryRef.current[sv.key] ?? []).length > 0);
    if (activeWatches.length === 0 && sVars.length === 0) return "";

    const CSV_BUCKET_MS = 10;
    const rowsByBucket = new Map<number, { timestamp: number; wVals: Record<string, number>; wRaw: Record<string, string>; sVals: Record<string, number>; sRaw: Record<string, string> }>();

    for (const v of activeWatches) {
      for (const p of watchHistoryRef.current[v.id] ?? []) {
        if (!Number.isFinite(p.value)) continue;
        const bucket = Math.round(p.t / CSV_BUCKET_MS) * CSV_BUCKET_MS;
        let row = rowsByBucket.get(bucket);
        if (!row) { row = { timestamp: p.t, wVals: {}, wRaw: {}, sVals: {}, sRaw: {} }; rowsByBucket.set(bucket, row); }
        row.timestamp = Math.min(row.timestamp, p.t);
        row.wVals[v.id] = p.value;
        row.wRaw[v.id] = p.raw;
      }
    }
    for (const sv of sVars) {
      for (const p of streamHistoryRef.current[sv.key] ?? []) {
        if (!Number.isFinite(p.value)) continue;
        const bucket = Math.round(p.t / CSV_BUCKET_MS) * CSV_BUCKET_MS;
        let row = rowsByBucket.get(bucket);
        if (!row) { row = { timestamp: p.t, wVals: {}, wRaw: {}, sVals: {}, sRaw: {} }; rowsByBucket.set(bucket, row); }
        row.timestamp = Math.min(row.timestamp, p.t);
        row.sVals[sv.key] = p.value;
        row.sRaw[sv.key] = p.raw;
      }
    }

    const rows = Array.from(rowsByBucket.values()).sort((a, b) => a.timestamp - b.timestamp);
    if (rows.length === 0) return "";
    const t0 = rows[0].timestamp;
    const header = ["timestamp_ms", "relative_time_s", "marker"];
    for (const v of activeWatches) { header.push(escapeCsvCell(v.expression), "raw"); }
    for (const sv of sVars) { header.push(escapeCsvCell(sv.displayName ?? sv.name), "raw"); }
    const lines = [header.join(",")];
    for (const row of rows) {
      const cols = [String(row.timestamp), ((row.timestamp - t0) / 1000).toFixed(6), escapeCsvCell(markerAt(row.timestamp))];
      for (const v of activeWatches) {
        const val = row.wVals[v.id];
        cols.push(Number.isFinite(val) ? String(val) : "", escapeCsvCell(row.wRaw[v.id] ?? ""));
      }
      for (const sv of sVars) {
        const val = row.sVals[sv.key];
        cols.push(Number.isFinite(val) ? String(val) : "", escapeCsvCell(row.sRaw[sv.key] ?? ""));
      }
      lines.push(cols.join(","));
    }
    return lines.join("\n");
  }

  function applyProfile(profile: OctoLinkProfile) {
    if (workspaceLoadedRef.current || applyingWorkspaceRef.current) return;
    applyingProfileRef.current = true;
    // Paths
    setElfPath(profile.paths.elfPath);
    setGdbExePath(profile.paths.gdbExePath);
    setToolchainBinDir(profile.paths.toolchainBinDir);
    // OpenOCD
    setOcdMode(profile.openocd.mode);
    setOcdExePath(profile.openocd.executablePath);
    setOcdScriptsDir(profile.openocd.scriptsDir);
    setOcdCfgFile(profile.openocd.cfgFile);
    setInterfaceCfg(profile.openocd.interfaceCfg);
    setTargetCfg(profile.openocd.targetCfg);
    setAdapterSpeed(profile.openocd.adapterSpeed);
    setOcdExtraCommands(profile.openocd.extraCommands);
    setDisableTelnetTcl(profile.openocd.disableTelnetTcl);
    setDeviceProfile(profile.openocd.deviceProfile);
    // Watch mode
    setWatchMode(profile.watch.mode);
    setWatchInterval(profile.watch.intervalMs);
    // Rebuild watch vars
    const newVars: WatchVariable[] = profile.watch.variables.map((v) => ({
      id: crypto.randomUUID(), expression: v.expression, enabled: true,
      value_type: v.valueType, resolved: null, value: null, error: null,
      raw_response: "", last_update_ms: null, success_count: 0, error_count: 0,
      stale: false, last_error: null,
    }));
    const visible: Record<string, boolean> = {};
    const channelCfg: Record<string, PlotChannelConfig> = {};
    newVars.forEach((item, idx) => {
      const pv = profile.watch.variables[idx];
      visible[item.id] = pv?.plotVisible ?? true;
      channelCfg[item.id] = {
        visible: pv?.plotVisible ?? true,
        color: pv?.color ?? CHART_COLORS[idx % CHART_COLORS.length],
        lineWidth: pv?.lineWidth ?? 1.5,
        yMode: pv?.yMode ?? "auto",
        yMin: pv?.yMin,
        yMax: pv?.yMax,
        yScale: pv?.yScale ?? 1,
      };
    });
    setWatchVars(newVars);
    setChartVisibleIds(visible);
    setPlotChannelConfig(channelCfg);
    watchHistoryRef.current = {};
    setSelectedWatchId(newVars.length > 0 ? newVars[0].id : null);
    // Plot
    setChartWindowSec(profile.plot.windowSec);
    setChartYZoom(profile.plot.yZoom);
    setAutoScaleY(profile.plot.autoScaleY);
    setPlotYScaleMode(profile.plot.yScaleMode ?? "stacked");
    setPlotXMode(profile.plot.xMode ?? "auto_fit");
    if (typeof profile.plot.xZoom === "number") setPlotXZoom(profile.plot.xZoom);
    setChartVersion((v) => v + 1);
    // UI
    setLanguage(profile.ui.language);
    setShowLogs(profile.ui.showLogs);
    setLogTab(profile.ui.logTab);
    // Clear running state
    setWatchRunning(false);
    setConnectStep("");
    setConnectError("");
    // Done
    setTimeout(() => { applyingProfileRef.current = false; }, 0);
  }

  function validateProfile(input: unknown): OctoLinkProfile {
    if (typeof input !== "object" || input === null) throw new Error("Not a valid profile file");
    const p = input as Record<string, unknown>;
    if (p.schemaVersion !== undefined && typeof p.schemaVersion !== "number") throw new Error("Invalid schemaVersion");
    const sv = (p.schemaVersion as number) ?? 1;
    if (sv > 1) throw new Error(`Profile schema version ${sv} is not supported`);
    const name = typeof p.name === "string" ? p.name : "Imported Profile";
    const now = new Date().toISOString();
    const paths = (p.paths as Record<string, unknown>) || {};
    const openocd = (p.openocd as Record<string, unknown>) || {};
    const watch = (p.watch as Record<string, unknown>) || {};
    const plot = (p.plot as Record<string, unknown>) || {};
    const ui = (p.ui as Record<string, unknown>) || {};
    const vars = Array.isArray(watch.variables) ? watch.variables : [];
    return {
      schemaVersion: 1, name,
      createdAt: typeof p.createdAt === "string" ? p.createdAt : now,
      updatedAt: typeof p.updatedAt === "string" ? p.updatedAt : now,
      paths: {
        elfPath: typeof paths.elfPath === "string" ? paths.elfPath : "",
        gdbExePath: typeof paths.gdbExePath === "string" ? paths.gdbExePath : "arm-none-eabi-gdb",
        toolchainBinDir: typeof paths.toolchainBinDir === "string" ? paths.toolchainBinDir : "",
      },
      openocd: {
        mode: openocd.mode === "split" ? "split" : "custom",
        executablePath: typeof openocd.executablePath === "string" ? openocd.executablePath : "",
        scriptsDir: typeof openocd.scriptsDir === "string" ? openocd.scriptsDir : "",
        cfgFile: typeof openocd.cfgFile === "string" ? openocd.cfgFile : "",
        interfaceCfg: typeof openocd.interfaceCfg === "string" ? openocd.interfaceCfg : "cmsis-dap.cfg",
        targetCfg: typeof openocd.targetCfg === "string" ? openocd.targetCfg : "stm32h7x.cfg",
        adapterSpeed: typeof openocd.adapterSpeed === "string" ? openocd.adapterSpeed : "10000",
        extraCommands: typeof openocd.extraCommands === "string" ? openocd.extraCommands : "",
        disableTelnetTcl: typeof openocd.disableTelnetTcl === "boolean" ? openocd.disableTelnetTcl : true,
        deviceProfile: typeof openocd.deviceProfile === "string" ? openocd.deviceProfile : "horco_cmsis_dap_wireless",
      },
      watch: {
        mode: typeof watch.mode === "string" ? watch.mode as WatchMode : "gdb_display_poll",
        intervalMs: typeof watch.intervalMs === "number" ? watch.intervalMs : 500,
        variables: vars.map((v: unknown) => {
          const vv = v as Record<string, unknown>;
          return {
            expression: typeof vv.expression === "string" ? vv.expression : "",
            valueType: typeof vv.valueType === "string" ? vv.valueType as WatchVariable["value_type"] : "u32",
            plotVisible: typeof vv.plotVisible === "boolean" ? vv.plotVisible : true,
          };
        }).filter((v: { expression: string }) => v.expression),
      },
      plot: {
        windowSec: typeof plot.windowSec === "number" ? plot.windowSec : 10,
        yZoom: typeof plot.yZoom === "number" ? plot.yZoom : 1,
        autoScaleY: typeof plot.autoScaleY === "boolean" ? plot.autoScaleY : true,
        yScaleMode: (["global", "per_channel", "stacked"] as PlotYScaleMode[]).includes(plot.yScaleMode as PlotYScaleMode) ? plot.yScaleMode as PlotYScaleMode : "stacked",
        xMode: (["auto_fit", "rolling", "full_history"] as PlotXMode[]).includes(plot.xMode as PlotXMode) ? plot.xMode as PlotXMode : "auto_fit",
        xZoom: typeof plot.xZoom === "number" ? plot.xZoom : 1,
        xPan: typeof plot.xPan === "number" ? plot.xPan : 1,
      },
      ui: {
        language: ui.language === "en" ? "en" : "zh",
        showLogs: typeof ui.showLogs === "boolean" ? ui.showLogs : false,
        logTab: ui.logTab === "openocd" ? "openocd" : "gdb",
      },
    };
  }

  // ── File menu actions ──────────────────────────────────────────────────

  function addRecentProfile(path: string, name: string) {
    setRecentProfiles((prev) => {
      const filtered = prev.filter((r) => r.path !== path);
      return [{ path, name, updatedAt: new Date().toISOString() }, ...filtered].slice(0, 5);
    });
  }

  async function newProfile() {
    setWatchVars([]);
    setChartVisibleIds({});
    watchHistoryRef.current = {};
    setSelectedWatchId(null);
    setChartVersion((v) => v + 1);
    setCurrentProfilePath(null);
    setCurrentProfileName(t.untitledProfile);
    setProfileDirty(false);
    setConnectStep("");
    setConnectError("");
    setActiveMenu(null);
  }

  async function openProfile() {
    setActiveMenu(null);
    try {
      const selected = await open({
        multiple: false,
        filters: [{ name: "OctoLink Profile", extensions: ["json"] }],
      }) as string | string[] | null;
      const filePath = typeof selected === "string" ? selected : Array.isArray(selected) ? selected[0] : null;
      if (!filePath) return;
      const contents = await invoke<string>("read_text_file", { path: filePath });
      const parsed = JSON.parse(contents);
      const profile = validateProfile(parsed);
      applyProfile(profile);
      setCurrentProfilePath(filePath);
      setCurrentProfileName(profile.name);
      addRecentProfile(filePath, profile.name);
      setProfileDirty(false);
      setProfileMessage({ type: "success", text: t.profileLoaded });
    } catch (e) {
      setProfileMessage({ type: "error", text: `${t.profileLoadError}: ${String(e)}` });
    }
  }

  async function saveProfile() {
    if (currentProfilePath) {
      try {
        const profile = buildProfileFromCurrentState();
        await invoke("write_text_file", { path: currentProfilePath, contents: JSON.stringify(profile, null, 2) });
        setProfileDirty(false);
        addRecentProfile(currentProfilePath, profile.name);
        setProfileMessage({ type: "success", text: t.profileSaved });
      } catch (e) {
        setProfileMessage({ type: "error", text: String(e) });
      }
    } else {
      await saveProfileAs();
    }
    setActiveMenu(null);
  }

  async function saveProfileAs() {
    setActiveMenu(null);
    try {
      const defaultName = sanitizeFileName(currentProfileName || t.untitledProfile);
      const selectedPath = await save({
        title: "Save OctoLink Profile",
        defaultPath: `${defaultName}.octolink.json`,
        filters: [{ name: "OctoLink Profile", extensions: ["json"] }],
      });
      if (!selectedPath) return;
      const finalPath = ensureProfileExtension(selectedPath);
      const profile = buildProfileFromCurrentState();
      await invoke("write_text_file", { path: finalPath, contents: JSON.stringify(profile, null, 2) });
      setCurrentProfilePath(finalPath);
      setCurrentProfileName(profile.name);
      addRecentProfile(finalPath, profile.name);
      setProfileDirty(false);
      setProfileMessage({ type: "success", text: t.profileSaved });
    } catch (e) {
      setProfileMessage({ type: "error", text: String(e) });
    }
  }

  async function exportWatchDataCsv(mode: CsvExportMode = "wide") {
    setActiveMenu(null);
    const csv = buildWatchHistoryCsv(mode);
    if (!csv.trim()) {
      setProfileMessage({ type: "error", text: t.noHistoryToExport });
      return;
    }
    try {
      const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
      const baseName = sanitizeFileName(workspaceName || sessionName || "octolink");
      const defaultName = `${baseName}_${mode}_${ts}.csv`;
      const selectedPath = await save({
        title: language === "zh" ? "导出数据 CSV" : "Export Data CSV",
        defaultPath: defaultName,
        filters: [{ name: "CSV", extensions: ["csv"] }],
      });
      if (!selectedPath) return;
      const finalPath = selectedPath.toLowerCase().endsWith(".csv") ? selectedPath : `${selectedPath}.csv`;
      await invoke("write_text_file", { path: finalPath, contents: csv });
      setProfileMessage({ type: "success", text: t.csvExported });
      pushToast("success", t.csvExported, finalPath);
    } catch (e) {
      setProfileMessage({ type: "error", text: String(e) });
      pushToast("error", language === "zh" ? "CSV 导出失败" : "CSV export failed", String(e));
    }
  }

  // ── Chart zoom ───────────────────────────────────────────────────────────
  const [chartYZoom, setChartYZoom] = useState(1);
  const [plotYScaleMode, setPlotYScaleMode] = useState<PlotYScaleMode>(() => {
    return (localStorage.getItem("octolink.plotYScaleMode") as PlotYScaleMode) || "stacked";
  });
  useEffect(() => { localStorage.setItem("octolink.plotYScaleMode", plotYScaleMode); }, [plotYScaleMode]);
  const [plotXMode, setPlotXMode] = useState<PlotXMode>(() => {
    return (localStorage.getItem("octolink.plotXMode") as PlotXMode) || "auto_fit";
  });
  useEffect(() => { localStorage.setItem("octolink.plotXMode", plotXMode); }, [plotXMode]);
  const [plotXZoom, setPlotXZoom] = useState(() => {
    const saved = localStorage.getItem("octolink.plotXZoom");
    return saved ? Math.max(0.2, Math.min(10, Number(saved) || 1)) : 1;
  });
  useEffect(() => { localStorage.setItem("octolink.plotXZoom", String(plotXZoom)); }, [plotXZoom]);
  const [plotXPan, setPlotXPan] = useState(1); // kept for compat, not used in UI

  // ── Classic Plot Source Mode ─────────────────────────────────────────────
  const [classicPlotSourceMode, setClassicPlotSourceMode] = useState<ClassicPlotSourceMode>(() => {
    const saved = localStorage.getItem("octolink.classicPlotSourceMode");
    return saved === "stream" || saved === "mixed" ? saved : "gdb";
  });
  useEffect(() => { localStorage.setItem("octolink.classicPlotSourceMode", classicPlotSourceMode); }, [classicPlotSourceMode]);

  // ── Cursor measurement (PID tuning) ─────────────────────────────────────
  const [cursorA, setCursorA] = useState<{ t: number; y: number } | null>(null);
  const [cursorB, setCursorB] = useState<{ t: number; y: number } | null>(null);
  const [cursorPhase, setCursorPhase] = useState<"none" | "a" | "b">("none");
  const [freezeViewport, setFreezeViewport] = useState(false);

  // ── Toast notification system ────────────────────────────────────────────
  const [toasts, setToasts] = useState<AppToast[]>([]);
  const toastCounterRef = useRef(0);
  function pushToast(type: AppToast["type"], title: string, message?: string, timeoutMs?: number) {
    const id = `toast-${++toastCounterRef.current}-${Date.now()}`;
    const defaults: Record<AppToast["type"], number> = { info: 4500, success: 4000, warning: 6000, error: 8000 };
    const toast: AppToast = { id, type, title, message, createdAt: Date.now(), timeoutMs: timeoutMs ?? defaults[type] };
    setToasts((prev) => [...prev.slice(-3), toast]);
    setTimeout(() => dismissToast(id), toast.timeoutMs);
    return id;
  }
  function dismissToast(id: string) { setToasts((prev) => prev.filter((t) => t.id !== id)); }

  // ── Developer Tools modal ────────────────────────────────────────────────
  const [devToolsOpen, setDevToolsOpen] = useState(false);
  useEffect(() => {
    if (!devToolsOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setDevToolsOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [devToolsOpen]);

  // ── Toolchain paths ──────────────────────────────────────────────────────
  const [gdbExePath, setGdbExePath] = useState(() => localStorage.getItem("octolink.gdbExePath") || "arm-none-eabi-gdb");
  const [toolchainBinDir, setToolchainBinDir] = useState(() => localStorage.getItem("octolink.toolchainBinDir") || "");
  useEffect(() => { localStorage.setItem("octolink.gdbExePath", gdbExePath); }, [gdbExePath]);
  useEffect(() => { localStorage.setItem("octolink.toolchainBinDir", toolchainBinDir); }, [toolchainBinDir]);
  useEffect(() => { localStorage.setItem("octolink.deviceProfile", deviceProfile); }, [deviceProfile]);

  // ── Offline toolchain path resolution ──────────────────────────────
  function isExplicitToolPath(p: string): boolean { const s = p.trim(); if (!s) return false; if (s.includes("\\") || s.includes("/")) return true; if (/^[A-Za-z]:/.test(s)) return true; return false; }
  function joinToolPath(dir: string, exeName: string): string { const d = dir.trim(); if (!d) return exeName; const sep = d.includes("\\") ? "\\" : "/"; return `${d.replace(/[\\/]+$/, "")}${sep}${exeName}`; }
  function platformExeName(base: string): string { const isWin = typeof navigator !== "undefined" && /win/i.test(navigator.platform || navigator.userAgent || ""); if (isWin && !base.endsWith(".exe")) return `${base}.exe`; return base; }
  function resolveOfflineGdbPath(): string | null {
    const gdb = gdbExePath.trim();
    if (gdb && isExplicitToolPath(gdb)) return gdb;
    if (toolchainBinDir.trim()) return joinToolPath(toolchainBinDir, platformExeName("arm-none-eabi-gdb"));
    return gdb || "arm-none-eabi-gdb";
  }
  function resolveOfflineNmPath(): string | null {
    if (toolchainBinDir.trim()) return joinToolPath(toolchainBinDir, platformExeName("arm-none-eabi-nm"));
    const gdb = gdbExePath.trim();
    if (gdb && isExplicitToolPath(gdb)) {
      const idx = Math.max(gdb.lastIndexOf("\\"), gdb.lastIndexOf("/"));
      if (idx >= 0) return `${gdb.slice(0, idx + 1)}${platformExeName("arm-none-eabi-nm")}`;
    }
    return "arm-none-eabi-nm";
  }

  // ── File picker helpers ──────────────────────────────────────────────────
  async function pickFile(setter: (v: string) => void, filters?: { name: string; extensions: string[] }[]) {
    try {
      const result = await open({ multiple: false, filters }) as string | string[] | null;
      if (typeof result === "string") setter(result);
      else if (Array.isArray(result) && result.length > 0) setter(result[0]);
    } catch { /* user cancelled */ }
  }
  async function pickDirectory(setter: (v: string) => void) {
    try {
      const result = await open({ directory: true }) as string | null;
      if (typeof result === "string") setter(result);
    } catch { /* user cancelled */ }
  }

  // ── OpenOCD config ──────────────────────────────────────────────────────
  const [ocdMode, setOcdMode] = useState<"custom" | "split">(() => {
    return (localStorage.getItem("octolink.ocdMode") as "custom" | "split") || "custom";
  });
  const [ocdExePath, setOcdExePath] = useState(() => {
    return localStorage.getItem("octolink.ocdExePath") || String.raw`D:\application_restore\openocd\openocd-20260302\OpenOCD-20260302-0.12.0\bin\openocd.exe`;
  });
  const [ocdScriptsDir, setOcdScriptsDir] = useState(() => {
    return localStorage.getItem("octolink.ocdScriptsDir") || String.raw`D:\application_restore\openocd\openocd-20260302\OpenOCD-20260302-0.12.0\share\openocd\scripts`;
  });
  const [ocdCfgFile, setOcdCfgFile] = useState(() => {
    return localStorage.getItem("octolink.ocdCfgFile") || String.raw`D:\User\Project\CLION+CUBEMX\cfj\rm_dap_wireless.cfg`;
  });
  const [ocdExtraCommands, setOcdExtraCommands] = useState("");
  const [disableTelnetTcl, setDisableTelnetTcl] = useState(true);
  useEffect(() => { localStorage.setItem("octolink.ocdExePath", ocdExePath); }, [ocdExePath]);
  useEffect(() => { localStorage.setItem("octolink.ocdScriptsDir", ocdScriptsDir); }, [ocdScriptsDir]);
  useEffect(() => { localStorage.setItem("octolink.ocdCfgFile", ocdCfgFile); }, [ocdCfgFile]);
  useEffect(() => { localStorage.setItem("octolink.ocdMode", ocdMode); }, [ocdMode]);
  const [interfaceCfg, setInterfaceCfg] = useState("cmsis-dap.cfg");
  const [targetCfg, setTargetCfg] = useState("stm32h7x.cfg");
  const [adapterSpeed, setAdapterSpeed] = useState("10000");
  const [, setPresets] = useState<OpenOcdPreset[]>([]);

  // ── OpenOCD state ───────────────────────────────────────────────────────
  const [ocdStatus, setOcdStatus] = useState<OpenOcdStatus>({
    running: false, pid: null,
    gdb_port_occupied: false, telnet_port_occupied: false, tcl_port_occupied: false,
    gdb_server_ready: false, telnet_server_ready: false, tcl_server_ready: false,
    target_ready: false, target_info: null, last_error: null, last_exit_code: null,
    message: "OpenOCD is not running",
  });
  const [ocdLoading, setOcdLoading] = useState(false);
  const [ocdError, setOcdError] = useState("");
  const [ocdLogs, setOcdLogs] = useState<string[]>([]);
  const ocdLogEndRef = useRef<HTMLDivElement>(null);

  // ── GDB state ───────────────────────────────────────────────────────────
  const [elfPath, setElfPath] = useState(() => {
    return localStorage.getItem("octolink.elfPath") ?? DEFAULT_ELF_PATH;
  });
  useEffect(() => { elfPathRef.current = elfPath; }, [elfPath]);
  const [gdbStatus, setGdbStatus] = useState<GdbStatus>({
    running: false, pid: null, elf_path: null,
    connected_to_target: false, target_state: "unknown",
    last_stop_reason: null, last_exit_code: null,
    message: "GDB is not running",
  });
  const [gdbLoading, setGdbLoading] = useState(false);
  const [gdbError, setGdbError] = useState("");
  const [gdbLogs, setGdbLogs] = useState<string[]>([]);
  const gdbLogEndRef = useRef<HTMLDivElement>(null);

  // ── Watch state ─────────────────────────────────────────────────────────
  const [watchVars, setWatchVars] = useState<WatchVariable[]>([]);
  const [watchInput, setWatchInput] = useState("uwTick");
  const [valueType, setValueType] = useState<WatchVariable["value_type"] | "auto">("auto");
  const [watchRunning, setWatchRunning] = useState(false);
  const [watchInterval, setWatchInterval] = useState(500);
  const [watchError, setWatchError] = useState("");
  const [watchMode, setWatchMode] = useState<WatchMode>("gdb_display_poll");
  const [watchPollInfo, setWatchPollInfo] = useState<{
    targetBefore: string; targetAfter: string; resumed: boolean;
    warning: string | null; error: string | null; steps: string[];
  } | null>(null);
  const [lastPollStatus, setLastPollStatus] = useState("");
  const [lastPollElapsed, setLastPollElapsed] = useState<number | null>(null);
  const pollingRef = useRef(false);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const displayMapRef = useRef<DisplayWatchItem[]>([]);

  // ── Watch filter state ───────────────────────────────────────────────────
  const [watchFilter, setWatchFilter] = useState("");

  // ── Symbol Browser state ─────────────────────────────────────────────────
  const [symbolBrowserOpen, setSymbolBrowserOpen] = useState(false);
  const [symbols, setSymbols] = useState<ElfSymbol[]>([]);
  const [symbolsLoading, setSymbolsLoading] = useState(false);
  const [symbolsError, setSymbolsError] = useState("");
  const [symbolSearch, setSymbolSearch] = useState("");
  const [includeFunctions, setIncludeFunctions] = useState(false);
  const [symbolTypeFilter, setSymbolTypeFilter] = useState<"all" | "variables" | "functions">("variables");
  const [symbolTypeCache, setSymbolTypeCache] = useState<Record<string, GdbTypeInfo>>({});
  const [symbolTypeLoading, setSymbolTypeLoading] = useState<Record<string, boolean>>({});
  const [recentWatchExpressions, setRecentWatchExpressions] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem("octolink.recentWatchExpressions") || "[]"); } catch { return []; }
  });
  useEffect(() => { localStorage.setItem("octolink.recentWatchExpressions", JSON.stringify(recentWatchExpressions)); }, [recentWatchExpressions]);

  const [recentAddedExpressions, setRecentAddedExpressions] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem("octolink.recentAddedExpressions") || "[]"); } catch { return []; }
  });
  useEffect(() => { localStorage.setItem("octolink.recentAddedExpressions", JSON.stringify(recentAddedExpressions)); }, [recentAddedExpressions]);

  function addToRecentAdded(expr: string) {
    setRecentAddedExpressions((prev) => {
      const filtered = prev.filter((e) => e !== expr);
      return [expr, ...filtered].slice(0, 20);
    });
  }

  // ── Dashboard Canvas state ─────────────────────────────────────────────
  const [dashboardMode, setDashboardMode] = useState<"classic" | "dashboard">(() => {
    const saved = localStorage.getItem("octolink.dashboardMode");
    return saved === "classic" || saved === "dashboard" ? saved : "dashboard";
  });
  useEffect(() => { localStorage.setItem("octolink.dashboardMode", dashboardMode); }, [dashboardMode]);
  const [dashboardCanvas, setDashboardCanvas] = useState<DashboardCanvas>(() => createDefaultDashboard());
  const [selectedWidgetId, setSelectedWidgetId] = useState<string | null>(null);
  const [currentDashboardPath, setCurrentDashboardPath] = useState<string | null>(null);
  const [dashboardDirty, setDashboardDirty] = useState(false);

  // ── Workspace state ────────────────────────────────────────────────────
  const [workspaceName, setWorkspaceName] = useState(() => localStorage.getItem("octolink.workspaceName") || "Untitled Workspace");
  useEffect(() => { localStorage.setItem("octolink.workspaceName", workspaceName); }, [workspaceName]);
  const [currentWorkspacePath, setCurrentWorkspacePath] = useState<string|null>(() => localStorage.getItem("octolink.currentWorkspacePath") || null);
  const [workspaceDirty, setWorkspaceDirty] = useState(false);
  const [recentWorkspaces, setRecentWorkspaces] = useState<Array<{path:string;name:string;updatedAt:string}>>(() => { try { return JSON.parse(localStorage.getItem("octolink.recentWorkspaces")||"[]"); } catch { return []; } });
  function buildWorkspaceFromState(): OctoLinkWorkspace { return { kind:"octolink.workspace",schemaVersion:1,name:workspaceName,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),paths:{elfPath,gdbExePath,toolchainBinDir,openocdExePath:ocdExePath,openocdScriptsDir:ocdScriptsDir},openocd:{mode:ocdMode,cfgFile:ocdCfgFile,interfaceCfg,targetCfg,adapterSpeed,extraCommands:ocdExtraCommands,disableTelnetTcl,deviceProfile},watch:{mode:watchMode,intervalMs:watchInterval,variables:watchVars.map(v=>({expression:v.expression,valueType:v.value_type,enabled:v.enabled,plotVisible:chartVisibleIds[v.id]===true,color:plotChannelConfig[v.id]?.color,lineWidth:plotChannelConfig[v.id]?.lineWidth,yMode:plotChannelConfig[v.id]?.yMode,yMin:plotChannelConfig[v.id]?.yMin,yMax:plotChannelConfig[v.id]?.yMax,yScale:plotChannelConfig[v.id]?.yScale}))},plot:{windowSec:chartWindowSec,yZoom:chartYZoom,autoScaleY,yScaleMode:plotYScaleMode,xMode:plotXMode,xZoom:plotXZoom,xPan:plotXPan},dashboard:dashboardCanvas,stream:{serial:{portName:serialPortName,baudRate:serialBaudRate,dataBits:serialDataBits,stopBits:serialStopBits,parity:serialParity,flowControl:serialFlowControl,decoderMode:serialDecoderMode,terminalViewMode:serialTerminalViewMode,appendNewline:serialAppendNewline},variables:Object.values(streamLatestRef.current).map(sv=>({key:sv.key,varId:sv.varId,name:sv.name,displayName:sv.displayName,valueType:sv.valueType,unit:sv.unit,shape:sv.shape}))},symbols:{elfPath,loadSource:symbolLoadSource,loadMessage:symbolLoadMessage,cacheStats:symbolCacheStats,variables:symbolCacheRef.current?.variables,sourceFiles:symbolCacheRef.current?.sourceFiles,typeInfoByExpression:symbolCacheRef.current?.typeInfoByExpression,expandedByExpression:symbolCacheRef.current?.expandedByExpression,ui:{selectedSourceFile,variableSearch,expandedVariableIds,selectedVariableNodeId,collapsedVariableFileGroups,collapsedSourceDirs,symbolSearch,includeFunctions,symbolTypeFilter},recent:{recentWatchExpressions,recentAddedExpressions}},ui:{language,showLogs,logTab,activeLeftTab,dashboardMode,leftPanelWidth:workspaceLayout.leftWidth,rightPanelWidth:workspaceLayout.rightWidth,consoleHeight:workspaceLayout.consoleHeight} }; }
  async function writeWorkspaceToPath(path:string,ws:OctoLinkWorkspace){await invoke("write_text_file",{path,contents:JSON.stringify(ws,null,2)});setWorkspaceDirty(false);addRecentWorkspace(path,ws.name);}
  function createDefaultWorkspace():OctoLinkWorkspace{return{kind:"octolink.workspace",schemaVersion:1,name:"Untitled Workspace",createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),paths:{elfPath:"",gdbExePath:"",toolchainBinDir:"",openocdExePath:"",openocdScriptsDir:""},openocd:{mode:"split",cfgFile:"",interfaceCfg:"cmsis-dap.cfg",targetCfg:"stm32h7x.cfg",adapterSpeed:"10000",extraCommands:"",disableTelnetTcl:false,deviceProfile:"stm32h743"},watch:{mode:"gdb_display_poll",intervalMs:500,variables:[]},plot:{windowSec:10,yZoom:1,autoScaleY:true,yScaleMode:"stacked",xMode:"auto_fit",xZoom:1},dashboard:createDefaultDashboard(),ui:{language:"zh",showLogs:true,logTab:"gdb"}};}
  async function saveWorkspace(){if(!currentWorkspacePath){await saveWorkspaceAs();return;}const ws=buildWorkspaceFromState();await writeWorkspaceToPath(currentWorkspacePath,ws);setProfileMessage({type:"success",text:language==="zh"?"工作区已保存":"Workspace saved"});pushToast("success",language==="zh"?"工作区已保存":"Workspace saved",ws.name);}
  async function saveWorkspaceAs(){try{const ws=buildWorkspaceFromState();const dn=`${sanitizeFileName(ws.name)}.octolink.json`;const sp=await save({title:language==="zh"?"工作区另存为":"Save Workspace As",defaultPath:dn,filters:[{name:"OctoLink Workspace",extensions:["octolink.json"]}]})as string|null;if(!sp)return;await writeWorkspaceToPath(sp,ws);setCurrentWorkspacePath(sp);localStorage.setItem("octolink.currentWorkspacePath",sp);setProfileMessage({type:"success",text:language==="zh"?"工作区已保存":"Workspace saved"});}catch(e){setProfileMessage({type:"error",text:String(e)});}}
  async function openWorkspace(){try{const sp=await open({title:language==="zh"?"打开工作区":"Open Workspace",filters:[{name:"OctoLink Workspace",extensions:["octolink.json","json"]}]})as string|null;if(!sp)return;const text=await invoke<string>("read_text_file",{path:sp});const parsed=JSON.parse(text);if(parsed?.kind==="octolink.workspace"){applyingWorkspaceRef.current=true;const ws=parsed as OctoLinkWorkspace;setWorkspaceName(ws.name||"Imported");if(ws.paths){setElfPath(ws.paths.elfPath||"");setGdbExePath(ws.paths.gdbExePath||"");setToolchainBinDir(ws.paths.toolchainBinDir||"");setOcdExePath(ws.paths.openocdExePath||"");setOcdScriptsDir(ws.paths.openocdScriptsDir||"");}if(ws.openocd){const o=ws.openocd;setOcdMode((o.mode as "custom"|"split")||"split");setOcdCfgFile(o.cfgFile||"");setInterfaceCfg(o.interfaceCfg||"cmsis-dap.cfg");setTargetCfg(o.targetCfg||"stm32h7x.cfg");setAdapterSpeed(o.adapterSpeed||"10000");setOcdExtraCommands(o.extraCommands||"");setDisableTelnetTcl(o.disableTelnetTcl||false);setDeviceProfile(o.deviceProfile||"");}if(ws.watch){setWatchMode(ws.watch.mode as WatchMode||"gdb_display_poll");setWatchInterval(ws.watch.intervalMs||500);if(ws.watch.variables&&ws.watch.variables.length>0){const newVars:WatchVariable[]=[];const newVis:Record<string,boolean>={};const newConf:Record<string,PlotChannelConfig>={};ws.watch.variables.forEach((vw:any,i:number)=>{const nid=Date.now().toString(36)+Math.random().toString(36).slice(2,6)+i;newVars.push({id:nid,expression:vw.expression,value_type:(vw.valueType as WatchVariable["value_type"])||"u32",enabled:vw.enabled!==false,success_count:0,error_count:0});newVis[nid]=vw.plotVisible!==false;newConf[nid]={visible:vw.plotVisible!==false,color:vw.color||CHART_COLORS[i%CHART_COLORS.length],lineWidth:vw.lineWidth||1.5,yMode:vw.yMode||"auto",yMin:vw.yMin,yMax:vw.yMax,yScale:vw.yScale||1};});setWatchVars(newVars);setChartVisibleIds(newVis);setPlotChannelConfig(newConf);}}if(ws.plot){setChartWindowSec(ws.plot.windowSec||10);setChartYZoom(ws.plot.yZoom||1);setAutoScaleY(ws.plot.autoScaleY!==false);if(ws.plot.yScaleMode)setPlotYScaleMode(ws.plot.yScaleMode as PlotYScaleMode);if(ws.plot.xMode)setPlotXMode(ws.plot.xMode as PlotXMode);if(typeof ws.plot.xZoom==="number")setPlotXZoom(ws.plot.xZoom);setChartVersion(v=>v+1);}if(ws.dashboard){setDashboardCanvas(ws.dashboard);setDashboardUndoStack([]);setDashboardRedoStack([]);}if(ws.ui){if(ws.ui.language)setLanguage(ws.ui.language);if(typeof ws.ui.showLogs==="boolean")setShowLogs(ws.ui.showLogs);if(ws.ui.logTab)setLogTab(ws.ui.logTab as "gdb"|"openocd");if(ws.ui.activeLeftTab)setActiveLeftTab(coerceLeftTab(ws.ui.activeLeftTab));if(ws.ui.dashboardMode)setDashboardMode(ws.ui.dashboardMode as "classic"|"dashboard");if(typeof ws.ui.leftPanelWidth==="number"&&typeof ws.ui.rightPanelWidth==="number"&&typeof ws.ui.consoleHeight==="number"){setWorkspaceLayout({leftWidth:ws.ui.leftPanelWidth,rightWidth:ws.ui.rightPanelWidth,consoleHeight:ws.ui.consoleHeight});}}if(ws.symbols){const sy=ws.symbols;if(sy.loadSource)setSymbolLoadSource(sy.loadSource as SymbolLoadSource);if(sy.loadMessage)setSymbolLoadMessage(sy.loadMessage);if(sy.cacheStats)setSymbolCacheStats(sy.cacheStats);if(sy.variables||sy.sourceFiles||sy.typeInfoByExpression||sy.expandedByExpression){symbolCacheRef.current={kind:"octolink.symbol-cache",schemaVersion:1,elfPath:sy.elfPath||ws.paths?.elfPath||"",elfFingerprint:{size:0,modifiedMs:0},createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),source:"workspace",variables:sy.variables||[],sourceFiles:sy.sourceFiles||[],typeInfoByExpression:sy.typeInfoByExpression,expandedByExpression:sy.expandedByExpression};if(sy.variables)setSymbolCacheStats(prev=>({...prev,variables:sy.variables!.length}));if(sy.typeInfoByExpression)setSymbolCacheStats(prev=>({...prev,typeInfo:Object.keys(sy.typeInfoByExpression!).length}));if(sy.expandedByExpression)setSymbolCacheStats(prev=>({...prev,expanded:Object.keys(sy.expandedByExpression!).length}));}if(sy.typeInfoByExpression)setSymbolTypeCache(sy.typeInfoByExpression);if(sy.ui){if(sy.ui.selectedSourceFile)setSelectedSourceFile(sy.ui.selectedSourceFile);if(typeof sy.ui.variableSearch==="string")setVariableSearch(sy.ui.variableSearch);if(sy.ui.expandedVariableIds)setExpandedVariableIds(sy.ui.expandedVariableIds);if(sy.ui.selectedVariableNodeId!==undefined)setSelectedVariableNodeId(sy.ui.selectedVariableNodeId);if(sy.ui.collapsedVariableFileGroups)setCollapsedVariableFileGroups(sy.ui.collapsedVariableFileGroups);if(sy.ui.collapsedSourceDirs)setCollapsedSourceDirs(sy.ui.collapsedSourceDirs);if(typeof sy.ui.symbolSearch==="string")setSymbolSearch(sy.ui.symbolSearch);if(typeof sy.ui.includeFunctions==="boolean")setIncludeFunctions(sy.ui.includeFunctions);if(sy.ui.symbolTypeFilter)setSymbolTypeFilter(sy.ui.symbolTypeFilter);}if(sy.recent){if(sy.recent.recentWatchExpressions)setRecentWatchExpressions(sy.recent.recentWatchExpressions);if(sy.recent.recentAddedExpressions)setRecentAddedExpressions(sy.recent.recentAddedExpressions);}}if(ws.stream){if(ws.stream.serial){const s=ws.stream.serial;if(s.portName)setSerialPortName(s.portName);if(s.baudRate)setSerialBaudRate(s.baudRate);if(s.dataBits)setSerialDataBits(s.dataBits);if(s.stopBits)setSerialStopBits(s.stopBits);if(s.parity)setSerialParity(s.parity);if(s.flowControl)setSerialFlowControl(s.flowControl);if(s.decoderMode)setSerialDecoderMode(s.decoderMode);if(s.terminalViewMode)setSerialTerminalViewMode(s.terminalViewMode);if(s.appendNewline)setSerialAppendNewline(s.appendNewline);}if(ws.stream.variables){const restored:Record<string,StreamVariable>={};ws.stream.variables.forEach(v=>{restored[v.key]={key:v.key,varId:v.varId,name:v.name,displayName:v.displayName??v.name,valueType:v.valueType||"float",source:"serial",unit:v.unit,shape:v.shape,lastRaw:null,lastValue:null,lastDisplayValue:"—",lastUpdateMs:null,sampleCount:0};});streamLatestRef.current=restored;setStreamVariables(restored);}}setCurrentWorkspacePath(sp);localStorage.setItem("octolink.currentWorkspacePath",sp);setWorkspaceDirty(false);setDashboardUndoStack([]);setDashboardRedoStack([]);setSelectedWidgetId(null);setSelectedWidgetIds([]);addRecentWorkspace(sp,ws.name||"Imported");workspaceLoadedRef.current=true;applyingWorkspaceRef.current=false;setProfileMessage({type:"success",text:language==="zh"?"工作区已加载":"Workspace loaded"});pushToast("success",language==="zh"?"工作区已加载":"Workspace loaded",ws.name||"");}else if(parsed?.kind==="octolink.dashboard"){setDashboardCanvas(parsed as DashboardCanvas);setWorkspaceDirty(true);setProfileMessage({type:"info",text:language==="zh"?"已导入旧仪表盘，请另存为工作区":"Legacy dashboard imported. Save as Workspace."});}else{setProfileMessage({type:"error",text:"Unknown file format"});}}catch(e){setProfileMessage({type:"error",text:String(e)});}}
  function newWorkspace(){const ws=createDefaultWorkspace();setWorkspaceName(ws.name);setCurrentWorkspacePath(null);localStorage.removeItem("octolink.currentWorkspacePath");localStorage.removeItem("octolink.lastWorkspaceSnapshot");workspaceLoadedRef.current=false;setWorkspaceDirty(false);setElfPath("");setGdbExePath("");setToolchainBinDir("");setOcdExePath("");setOcdScriptsDir("");setOcdMode("split");setWatchVars([]);watchHistoryRef.current={};setChartVersion(v=>v+1);setDashboardCanvas(createDefaultDashboard());setDashboardUndoStack([]);setDashboardRedoStack([]);setSelectedWidgetId(null);setSelectedWidgetIds([]);}
  function addRecentWorkspace(path:string,name:string){const rw={path,name,updatedAt:new Date().toISOString()};setRecentWorkspaces(prev=>{const filtered=prev.filter(r=>r.path!==path);const next=[rw,...filtered].slice(0,10);localStorage.setItem("octolink.recentWorkspaces",JSON.stringify(next));return next;});}

  // ── Workspace rename ────────────────────────────────────────────────
  const [workspaceRenameOpen, setWorkspaceRenameOpen] = useState(false);
  const [workspaceRenameDraft, setWorkspaceRenameDraft] = useState("");
  function openRenameWorkspaceDialog() { setWorkspaceRenameDraft(workspaceName || ""); setWorkspaceRenameOpen(true); }
  useEffect(() => {
    if (!workspaceRenameOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setWorkspaceRenameOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [workspaceRenameOpen]);
  function applyWorkspaceRename() {
    const name = workspaceRenameDraft.trim();
    if (!name) { setProfileMessage({ type: "error", text: language === "zh" ? "工作区名称不能为空" : "Workspace name cannot be empty" }); return; }
    setWorkspaceName(name);
    localStorage.setItem("octolink.workspaceName", name);
    setWorkspaceDirty(true);
    if (currentWorkspacePath) addRecentWorkspace(currentWorkspacePath, name);
    setWorkspaceRenameOpen(false);
    setProfileMessage({ type: "success", text: language === "zh" ? "工作区已重命名" : "Workspace renamed" });
  }

  const watchVarsRef=useRef(watchVars);useEffect(()=>{watchVarsRef.current=watchVars;},[watchVars]);

  // ── Config cache: auto-save workspace snapshot to localStorage ──

  // ── Startup bootstrap: workspace file > snapshot > profile ──────────────
  useEffect(() => {
    void (async () => {
      // 1. Try loading the last workspace file
      const savedPath = localStorage.getItem("octolink.currentWorkspacePath");
      if (savedPath) {
        try {
          const contents = await invoke<string>("read_text_file", { path: savedPath });
          const parsed = JSON.parse(contents);
          if (parsed?.kind === "octolink.workspace") {
            const ws = parsed as OctoLinkWorkspace;
            applyingWorkspaceRef.current = true;
            if (ws.paths) { setElfPath(ws.paths.elfPath||""); setGdbExePath(ws.paths.gdbExePath||""); setToolchainBinDir(ws.paths.toolchainBinDir||""); setOcdExePath(ws.paths.openocdExePath||""); setOcdScriptsDir(ws.paths.openocdScriptsDir||""); }
            if (ws.openocd) { const o=ws.openocd; setOcdMode((o.mode as "custom"|"split")||"split"); setOcdCfgFile(o.cfgFile||""); setInterfaceCfg(o.interfaceCfg||"cmsis-dap.cfg"); setTargetCfg(o.targetCfg||"stm32h7x.cfg"); setAdapterSpeed(o.adapterSpeed||"10000"); setOcdExtraCommands(o.extraCommands||""); setDisableTelnetTcl(o.disableTelnetTcl||false); setDeviceProfile(o.deviceProfile||""); }
            if (ws.watch) { setWatchMode(ws.watch.mode as WatchMode||"gdb_display_poll"); setWatchInterval(ws.watch.intervalMs||500); if(ws.watch.variables&&ws.watch.variables.length>0){const nv:WatchVariable[]=[];const nvis:Record<string,boolean>={};const nconf:Record<string,PlotChannelConfig>={};ws.watch.variables.forEach((vw:any,i:number)=>{const nid=Date.now().toString(36)+Math.random().toString(36).slice(2,6)+i;nv.push({id:nid,expression:vw.expression,value_type:(vw.valueType as WatchVariable["value_type"])||"u32",enabled:vw.enabled!==false,success_count:0,error_count:0});nvis[nid]=vw.plotVisible!==false;nconf[nid]={visible:vw.plotVisible!==false,color:vw.color||CHART_COLORS[i%CHART_COLORS.length],lineWidth:vw.lineWidth||1.5,yMode:vw.yMode||"auto",yMin:vw.yMin,yMax:vw.yMax,yScale:vw.yScale||1};});setWatchVars(nv);setChartVisibleIds(nvis);setPlotChannelConfig(nconf);} }
            if (ws.plot) { setChartWindowSec(ws.plot.windowSec||10); setChartYZoom(ws.plot.yZoom||1); setAutoScaleY(ws.plot.autoScaleY!==false); if(ws.plot.yScaleMode)setPlotYScaleMode(ws.plot.yScaleMode as PlotYScaleMode); if(ws.plot.xMode)setPlotXMode(ws.plot.xMode as PlotXMode); if(typeof ws.plot.xZoom==="number")setPlotXZoom(ws.plot.xZoom); if(typeof ws.plot.xPan==="number")setPlotXPan(ws.plot.xPan); setChartVersion((v)=>v+1); }
            if (ws.dashboard) { setDashboardCanvas(ws.dashboard); }
            if (ws.stream) { if(ws.stream.serial){const s=ws.stream.serial;if(s.portName)setSerialPortName(s.portName);if(s.baudRate)setSerialBaudRate(s.baudRate);if(s.dataBits)setSerialDataBits(s.dataBits);if(s.stopBits)setSerialStopBits(s.stopBits);if(s.parity)setSerialParity(s.parity);if(s.flowControl)setSerialFlowControl(s.flowControl);if(s.decoderMode)setSerialDecoderMode(s.decoderMode);if(s.terminalViewMode)setSerialTerminalViewMode(s.terminalViewMode);if(s.appendNewline)setSerialAppendNewline(s.appendNewline);} if(ws.stream.variables){const restored:Record<string,StreamVariable>={};ws.stream.variables.forEach(v=>{restored[v.key]={key:v.key,varId:v.varId,name:v.name,displayName:v.displayName??v.name,valueType:v.valueType||"float",source:"serial",unit:v.unit,shape:v.shape,lastRaw:null,lastValue:null,lastDisplayValue:"—",lastUpdateMs:null,sampleCount:0};});streamLatestRef.current=restored;setStreamVariables(restored);} }
            if (ws.ui) { if(ws.ui.language)setLanguage(ws.ui.language); if(typeof ws.ui.showLogs==="boolean")setShowLogs(ws.ui.showLogs); if(ws.ui.logTab)setLogTab(ws.ui.logTab as "gdb"|"openocd"); if(ws.ui.activeLeftTab)setActiveLeftTab(coerceLeftTab(ws.ui.activeLeftTab)); if(ws.ui.dashboardMode)setDashboardMode(ws.ui.dashboardMode as "classic"|"dashboard"); if(typeof ws.ui.leftPanelWidth==="number"&&typeof ws.ui.rightPanelWidth==="number"&&typeof ws.ui.consoleHeight==="number"){setWorkspaceLayout({leftWidth:ws.ui.leftPanelWidth,rightWidth:ws.ui.rightPanelWidth,consoleHeight:ws.ui.consoleHeight});} }
            if (ws.symbols) { const sy=ws.symbols; if(sy.loadSource)setSymbolLoadSource(sy.loadSource as SymbolLoadSource); if(sy.loadMessage)setSymbolLoadMessage(sy.loadMessage); if(sy.cacheStats)setSymbolCacheStats(sy.cacheStats); if(sy.variables||sy.sourceFiles||sy.typeInfoByExpression||sy.expandedByExpression){symbolCacheRef.current={kind:"octolink.symbol-cache",schemaVersion:1,elfPath:sy.elfPath||ws.paths?.elfPath||"",elfFingerprint:{size:0,modifiedMs:0},createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),source:"workspace",variables:sy.variables||[],sourceFiles:sy.sourceFiles||[],typeInfoByExpression:sy.typeInfoByExpression,expandedByExpression:sy.expandedByExpression};} if(sy.typeInfoByExpression)setSymbolTypeCache(sy.typeInfoByExpression); if(sy.ui){if(sy.ui.selectedSourceFile)setSelectedSourceFile(sy.ui.selectedSourceFile);if(typeof sy.ui.variableSearch==="string")setVariableSearch(sy.ui.variableSearch);if(sy.ui.expandedVariableIds)setExpandedVariableIds(sy.ui.expandedVariableIds);if(sy.ui.selectedVariableNodeId!==undefined)setSelectedVariableNodeId(sy.ui.selectedVariableNodeId);if(sy.ui.collapsedVariableFileGroups)setCollapsedVariableFileGroups(sy.ui.collapsedVariableFileGroups);if(sy.ui.collapsedSourceDirs)setCollapsedSourceDirs(sy.ui.collapsedSourceDirs);if(typeof sy.ui.symbolSearch==="string")setSymbolSearch(sy.ui.symbolSearch);if(typeof sy.ui.includeFunctions==="boolean")setIncludeFunctions(sy.ui.includeFunctions);if(sy.ui.symbolTypeFilter)setSymbolTypeFilter(sy.ui.symbolTypeFilter);} if(sy.recent){if(sy.recent.recentWatchExpressions)setRecentWatchExpressions(sy.recent.recentWatchExpressions);if(sy.recent.recentAddedExpressions)setRecentAddedExpressions(sy.recent.recentAddedExpressions);} }
            if (ws.name) setWorkspaceName(ws.name);
            workspaceLoadedRef.current = true;
            applyingWorkspaceRef.current = false;
            setWorkspaceDirty(false);
            setProfileMessage({ type: "success", text: language === "zh" ? `已自动加载工作区：${ws.name || savedPath}` : `Loaded workspace: ${ws.name || savedPath}` });
            return;
          }
        } catch (e) {
          console.warn("[workspace startup] failed to load workspace file", savedPath, e);
          localStorage.removeItem("octolink.currentWorkspacePath");
        }
      }

      // 2. Fallback: try the localStorage snapshot
      try {
        const raw = localStorage.getItem("octolink.lastWorkspaceSnapshot");
        if (!raw) return;
        const { ws } = JSON.parse(raw) as { ws: OctoLinkWorkspace; path: string | null; updatedAt: string };
        if (!ws || ws.kind !== "octolink.workspace") return;
        applyingWorkspaceRef.current = true;
        if (ws.paths) { setElfPath(ws.paths.elfPath||""); setGdbExePath(ws.paths.gdbExePath||""); setToolchainBinDir(ws.paths.toolchainBinDir||""); setOcdExePath(ws.paths.openocdExePath||""); setOcdScriptsDir(ws.paths.openocdScriptsDir||""); }
        if (ws.openocd) { const o=ws.openocd; setOcdMode((o.mode as "custom"|"split")||"split"); setOcdCfgFile(o.cfgFile||""); setInterfaceCfg(o.interfaceCfg||"cmsis-dap.cfg"); setTargetCfg(o.targetCfg||"stm32h7x.cfg"); setAdapterSpeed(o.adapterSpeed||"10000"); setOcdExtraCommands(o.extraCommands||""); setDisableTelnetTcl(o.disableTelnetTcl||false); setDeviceProfile(o.deviceProfile||""); }
        if (ws.watch) { setWatchMode(ws.watch.mode as WatchMode||"gdb_display_poll"); setWatchInterval(ws.watch.intervalMs||500); if(ws.watch.variables&&ws.watch.variables.length>0){const nv:WatchVariable[]=[];const nvis:Record<string,boolean>={};const nconf:Record<string,PlotChannelConfig>={};ws.watch.variables.forEach((vw:any,i:number)=>{const nid=Date.now().toString(36)+Math.random().toString(36).slice(2,6)+i;nv.push({id:nid,expression:vw.expression,value_type:(vw.valueType as WatchVariable["value_type"])||"u32",enabled:vw.enabled!==false,success_count:0,error_count:0});nvis[nid]=vw.plotVisible!==false;nconf[nid]={visible:vw.plotVisible!==false,color:vw.color||CHART_COLORS[i%CHART_COLORS.length],lineWidth:vw.lineWidth||1.5,yMode:vw.yMode||"auto",yMin:vw.yMin,yMax:vw.yMax,yScale:vw.yScale||1};});setWatchVars(nv);setChartVisibleIds(nvis);setPlotChannelConfig(nconf);} }
        if (ws.plot) { setChartWindowSec(ws.plot.windowSec||10); setChartYZoom(ws.plot.yZoom||1); setAutoScaleY(ws.plot.autoScaleY!==false); if(ws.plot.yScaleMode)setPlotYScaleMode(ws.plot.yScaleMode as PlotYScaleMode); if(ws.plot.xMode)setPlotXMode(ws.plot.xMode as PlotXMode); if(typeof ws.plot.xZoom==="number")setPlotXZoom(ws.plot.xZoom); if(typeof ws.plot.xPan==="number")setPlotXPan(ws.plot.xPan); }
        if (ws.dashboard) { setDashboardCanvas(ws.dashboard); }
        if (ws.stream) { if(ws.stream.serial){const s=ws.stream.serial;if(s.portName)setSerialPortName(s.portName);if(s.baudRate)setSerialBaudRate(s.baudRate);if(s.dataBits)setSerialDataBits(s.dataBits);if(s.stopBits)setSerialStopBits(s.stopBits);if(s.parity)setSerialParity(s.parity);if(s.flowControl)setSerialFlowControl(s.flowControl);if(s.decoderMode)setSerialDecoderMode(s.decoderMode);if(s.terminalViewMode)setSerialTerminalViewMode(s.terminalViewMode);if(s.appendNewline)setSerialAppendNewline(s.appendNewline);} if(ws.stream.variables){const restored:Record<string,StreamVariable>={};ws.stream.variables.forEach(v=>{restored[v.key]={key:v.key,varId:v.varId,name:v.name,displayName:v.displayName??v.name,valueType:v.valueType||"float",source:"serial",unit:v.unit,shape:v.shape,lastRaw:null,lastValue:null,lastDisplayValue:"—",lastUpdateMs:null,sampleCount:0};});streamLatestRef.current=restored;setStreamVariables(restored);} }
        if (ws.ui) { if(ws.ui.language)setLanguage(ws.ui.language); if(typeof ws.ui.showLogs==="boolean")setShowLogs(ws.ui.showLogs); if(ws.ui.logTab)setLogTab(ws.ui.logTab as "gdb"|"openocd"); if(ws.ui.activeLeftTab)setActiveLeftTab(coerceLeftTab(ws.ui.activeLeftTab)); if(ws.ui.dashboardMode)setDashboardMode(ws.ui.dashboardMode as "classic"|"dashboard"); if(typeof ws.ui.leftPanelWidth==="number"&&typeof ws.ui.rightPanelWidth==="number"&&typeof ws.ui.consoleHeight==="number"){setWorkspaceLayout({leftWidth:ws.ui.leftPanelWidth,rightWidth:ws.ui.rightPanelWidth,consoleHeight:ws.ui.consoleHeight});} }
        if (ws.symbols) { const sy=ws.symbols; if(sy.loadSource)setSymbolLoadSource(sy.loadSource as SymbolLoadSource); if(sy.loadMessage)setSymbolLoadMessage(sy.loadMessage); if(sy.cacheStats)setSymbolCacheStats(sy.cacheStats); if(sy.variables||sy.sourceFiles||sy.typeInfoByExpression||sy.expandedByExpression){symbolCacheRef.current={kind:"octolink.symbol-cache",schemaVersion:1,elfPath:sy.elfPath||ws.paths?.elfPath||"",elfFingerprint:{size:0,modifiedMs:0},createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),source:"workspace",variables:sy.variables||[],sourceFiles:sy.sourceFiles||[],typeInfoByExpression:sy.typeInfoByExpression,expandedByExpression:sy.expandedByExpression};} if(sy.typeInfoByExpression)setSymbolTypeCache(sy.typeInfoByExpression); if(sy.ui){if(sy.ui.selectedSourceFile)setSelectedSourceFile(sy.ui.selectedSourceFile);if(typeof sy.ui.variableSearch==="string")setVariableSearch(sy.ui.variableSearch);if(sy.ui.expandedVariableIds)setExpandedVariableIds(sy.ui.expandedVariableIds);if(sy.ui.selectedVariableNodeId!==undefined)setSelectedVariableNodeId(sy.ui.selectedVariableNodeId);if(sy.ui.collapsedVariableFileGroups)setCollapsedVariableFileGroups(sy.ui.collapsedVariableFileGroups);if(sy.ui.collapsedSourceDirs)setCollapsedSourceDirs(sy.ui.collapsedSourceDirs);if(typeof sy.ui.symbolSearch==="string")setSymbolSearch(sy.ui.symbolSearch);if(typeof sy.ui.includeFunctions==="boolean")setIncludeFunctions(sy.ui.includeFunctions);if(sy.ui.symbolTypeFilter)setSymbolTypeFilter(sy.ui.symbolTypeFilter);} if(sy.recent){if(sy.recent.recentWatchExpressions)setRecentWatchExpressions(sy.recent.recentWatchExpressions);if(sy.recent.recentAddedExpressions)setRecentAddedExpressions(sy.recent.recentAddedExpressions);} }
        if (ws.name) setWorkspaceName(ws.name);
        workspaceLoadedRef.current = true;
        applyingWorkspaceRef.current = false;
        setProfileMessage({ type: "info", text: t.restoreWorkspaceCache });
      } catch {}
    })();
  }, []); // only on mount

  function createDefaultDashboard(): DashboardCanvas {
    return {
      schemaVersion: 1,
      kind: "octolink.dashboard",
      name: `Dashboard ${new Date().toLocaleDateString()}`,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      layout: { cols: 12, rowHeight: 32 },
      widgets: [],
    };
  }

  // ── Left Tab Rail ─────────────────────────────────────────────────────
  type LeftWorkbenchTab = "device" | "variables" | "watch" | "widgets" | "stream";
  function coerceLeftTab(tab: unknown): LeftWorkbenchTab {
    if (tab === "device" || tab === "variables" || tab === "watch" || tab === "widgets" || tab === "stream") return tab;
    if (tab === "canvas") return "widgets";
    if (tab === "logs" || tab === "tools" || tab === "settings") return "device";
    return "device";
  }
  const [activeLeftTab, setActiveLeftTab] = useState<LeftWorkbenchTab>(() => coerceLeftTab(localStorage.getItem("octolink.activeLeftTab")));
  useEffect(() => { localStorage.setItem("octolink.activeLeftTab", activeLeftTab); }, [activeLeftTab]);

  function updateDashboardWidget(id: string, patch: Partial<DashboardWidget>) {
    setDashboardCanvas((prev) => ({
      ...prev, updatedAt: new Date().toISOString(),
      widgets: prev.widgets.map((w) => (w.id === id ? { ...w, ...patch } : w)),
    }));
  }

  function deleteDashboardWidget(id: string) {
    setDashboardCanvas((prev) => ({ ...prev, updatedAt: new Date().toISOString(), widgets: prev.widgets.filter((w) => w.id !== id) }));
    if (selectedWidgetId === id) setSelectedWidgetId(null);
  }

  // ── Undo/Redo ─────────────────────────────────────────────────────────
  const dashboardCanvasRef = useRef(dashboardCanvas);
  useEffect(() => { dashboardCanvasRef.current = dashboardCanvas; }, [dashboardCanvas]);
  const [dashboardUndoStack, setDashboardUndoStack] = useState<DashboardCanvas[]>([]);
  const [dashboardRedoStack, setDashboardRedoStack] = useState<DashboardCanvas[]>([]);
  function cloneCanvas(c: DashboardCanvas): DashboardCanvas { return JSON.parse(JSON.stringify(c)); }
  function commitCanvasChange(updater: (prev: DashboardCanvas) => DashboardCanvas, opts?: { replaceHistory?: boolean }) {
    setDashboardCanvas(prev => {
      const before = cloneCanvas(prev); const next = updater(prev);
      if (!opts?.replaceHistory) { setDashboardUndoStack(s => [...s, before].slice(-80)); setDashboardRedoStack([]); }
      setDashboardDirty(true);
      return next;
    });
  }
  function undoCanvasChange() {
    setDashboardUndoStack(stack => { if (stack.length === 0) return stack;
      const prev = stack[stack.length - 1]; const rest = stack.slice(0, -1);
      setDashboardCanvas(current => { setDashboardRedoStack(r => [...r, cloneCanvas(current)].slice(-80)); return cloneCanvas(prev); });
      setSelectedWidgetIds(ids => ids.filter(id => prev.widgets.some(w => w.id === id)));
      setSelectedWidgetId(id => id && prev.widgets.some(w => w.id === id) ? id : null);
      return rest;
    });
  }
  function redoCanvasChange() {
    setDashboardRedoStack(stack => { if (stack.length === 0) return stack;
      const next = stack[stack.length - 1]; const rest = stack.slice(0, -1);
      setDashboardCanvas(current => { setDashboardUndoStack(u => [...u, cloneCanvas(current)].slice(-80)); return cloneCanvas(next); });
      return rest;
    });
  }
  function commitUpdateWidgetLayout(id: string, patch: Partial<{x:number;y:number;w:number;h:number}>) { commitCanvasChange(prev => ({ ...prev, updatedAt: new Date().toISOString(), widgets: prev.widgets.map(w => w.id !== id ? w : { ...w, layout: clampWidgetLayout({ ...w.layout, ...patch }, w.type) }) })); }

  // ── Widget Clipboard ───────────────────────────────────────────────────
  const [widgetClipboard, setWidgetClipboard] = useState<DashboardWidget[]>([]);
  function copySelectedWidgets() { const ws = dashboardCanvas.widgets.filter(w => selectedWidgetIds.includes(w.id)); if (ws.length === 0) return; setWidgetClipboard(ws.map(w => cloneCanvas(w as unknown as DashboardCanvas) as unknown as DashboardWidget)); try { navigator.clipboard.writeText(JSON.stringify({ kind: "octolink.widgets", schemaVersion: 1, widgets: ws }, null, 2)); } catch {} setProfileMessage({ type: "success", text: language === "zh" ? `已复制 ${ws.length} 个组件` : `Copied ${ws.length} widgets` }); }
  function pasteWidgets() { const src = widgetClipboard; if (src.length === 0) return; const newIds: string[] = []; commitCanvasChange(prev => { const nw = { ...prev, updatedAt: new Date().toISOString(), widgets: [...prev.widgets] }; src.forEach(w => { const nid = `${w.type}-${Date.now()}-${Math.random().toString(36).slice(2,6)}`; newIds.push(nid); nw.widgets.push({ ...w, id: nid, title: `${w.title}`, layout: { x: w.layout.x + 1, y: w.layout.y + 1, w: w.layout.w, h: w.layout.h } }); }); return nw; }); setMultiWidgetSelection(newIds); }

  // ── Widget drag/resize ─────────────────────────────────────────────────
  const dashboardGridRef = useRef<HTMLDivElement>(null);
  const widgetDragRef = useRef<{ mode: "move" | "resize"; widgetId: string; startClientX: number; startClientY: number; startLayout: { x: number; y: number; w: number; h: number } } | null>(null);
  const [draggingWidgetId, setDraggingWidgetId] = useState<string | null>(null);

  // ── Multi-select & marquee ────────────────────────────────────────────
  const [selectedWidgetIds, setSelectedWidgetIds] = useState<string[]>([]);
  const [marqueeSelection, setMarqueeSelection] = useState<{ startX: number; startY: number; currentX: number; currentY: number; active: boolean } | null>(null);
  const marqueeRef = useRef<{ startX: number; startY: number; currentX: number; currentY: number; active: boolean } | null>(null);
  function clearWidgetSelection() { setSelectedWidgetIds([]); setSelectedWidgetId(null); }
  function setSingleWidgetSelection(id: string) { setSelectedWidgetIds([id]); setSelectedWidgetId(id); }
  function setMultiWidgetSelection(ids: string[]) { setSelectedWidgetIds(ids); setSelectedWidgetId(ids[0] ?? null); }
  function toggleWidgetSelection(id: string) { setSelectedWidgetIds(prev => { if (prev.includes(id)) { const next = prev.filter(x => x !== id); setSelectedWidgetId(next[0] ?? null); return next; } setSelectedWidgetId(id); return [...prev, id]; }); }
  function isWidgetSelected(id: string) { return selectedWidgetIds.includes(id); }
  function isPrimaryWidget(id: string) { return selectedWidgetId === id; }
  function getWidgetDomRect(id: string): DOMRect | null { const el = document.querySelector(`[data-dashboard-widget-id="${id}"]`); return el ? el.getBoundingClientRect() : null; }
  function rectsIntersect(a: { left: number; top: number; right: number; bottom: number }, b: DOMRect): boolean { return !(a.right < b.left || a.left > b.right || a.bottom < b.top || a.top > b.bottom); }
  function getWidgetIdsInRect(r: { left: number; top: number; right: number; bottom: number }): string[] { return dashboardCanvas.widgets.filter(w => { const d = getWidgetDomRect(w.id); return d ? rectsIntersect(r, d) : false; }).map(w => w.id); }
  function beginCanvasMarquee(e: React.PointerEvent) { if (e.button !== 0) return; const t = e.target as HTMLElement; if (t.closest("[data-dashboard-widget-id],button,input,select,textarea,.dashboard-widget-resize-handle,.widget-drag-ghost,.dashboard-context-menu")) return; e.preventDefault(); const m = { startX: e.clientX, startY: e.clientY, currentX: e.clientX, currentY: e.clientY, active: false }; marqueeRef.current = m; setMarqueeSelection(m); window.addEventListener("pointermove", handleMarqueeMove); window.addEventListener("pointerup", endMarquee, { once: true }); }
  function handleMarqueeMove(ev: PointerEvent) { const m = marqueeRef.current; if (!m) return; const dx = ev.clientX - m.startX; const dy = ev.clientY - m.startY; const active = m.active || Math.hypot(dx, dy) > 4; const next = { ...m, currentX: ev.clientX, currentY: ev.clientY, active }; marqueeRef.current = next; setMarqueeSelection(next); if (active) { const r = { left: Math.min(m.startX, ev.clientX), top: Math.min(m.startY, ev.clientY), right: Math.max(m.startX, ev.clientX), bottom: Math.max(m.startY, ev.clientY) }; const ids = getWidgetIdsInRect(r); setMultiWidgetSelection(ids); } }
  function endMarquee() { const m = marqueeRef.current; marqueeRef.current = null; setMarqueeSelection(null); window.removeEventListener("pointermove", handleMarqueeMove); if (!m?.active) clearWidgetSelection(); }
  function selectAllWidgets() { const ids = dashboardCanvas.widgets.map(w => w.id); setMultiWidgetSelection(ids); }

  // ── Context menu ─────────────────────────────────────────────────────
  type DashboardContextMenuKind = "canvas" | "widget" | "selection";
  const [dashboardContextMenu, setDashboardContextMenu] = useState<{ kind: DashboardContextMenuKind; x: number; y: number; widgetId?: string } | null>(null);
  function openContextMenu(e: React.MouseEvent, _kind: DashboardContextMenuKind, widgetId?: string) { e.preventDefault(); e.stopPropagation(); if (widgetId && !selectedWidgetIds.includes(widgetId)) setSingleWidgetSelection(widgetId); setDashboardContextMenu({ kind: widgetId ? (selectedWidgetIds.length > 1 ? "selection" : "widget") : (selectedWidgetIds.length > 1 ? "selection" : "canvas"), x: e.clientX, y: e.clientY, widgetId }); }
  function closeContextMenu() { setDashboardContextMenu(null); }
  function onDashboardWidgetContext(e: React.MouseEvent, widgetId: string) { openContextMenu(e, "widget", widgetId); }
  function onCanvasContext(e: React.MouseEvent) { openContextMenu(e, "canvas"); }
  useEffect(() => { const h = () => closeContextMenu(); window.addEventListener("scroll", h, true); window.addEventListener("keydown", (ev) => { if (ev.key === "Escape") { closeContextMenu(); if (!dashboardContextMenu) clearWidgetSelection(); } }); return () => { window.removeEventListener("scroll", h, true); }; }, [dashboardContextMenu]);

  // ── Arrange helpers ──────────────────────────────────────────────────
  function alignSelected(mode: string) {
    if (selectedWidgetIds.length < 2) return;
    const ws = dashboardCanvas.widgets.filter(w => selectedWidgetIds.includes(w.id));
    if (mode === "left") { const mx = Math.min(...ws.map(w => w.layout.x)); ws.forEach(w => updateWidgetLayout(w.id, { x: mx })); }
    else if (mode === "top") { const my = Math.min(...ws.map(w => w.layout.y)); ws.forEach(w => updateWidgetLayout(w.id, { y: my })); }
    else if (mode === "right") { ws.forEach(w => updateWidgetLayout(w.id, { x: Math.max(...ws.map(x => x.layout.x + x.layout.w)) - w.layout.w })); }
    else if (mode === "bottom") { ws.forEach(w => updateWidgetLayout(w.id, { y: Math.max(...ws.map(x => x.layout.y + x.layout.h)) - w.layout.h })); }
  }
  function equalizeSelected(mode: string) {
    if (selectedWidgetIds.length < 2 || !selectedWidgetId) return;
    const pw = dashboardCanvas.widgets.find(w => w.id === selectedWidgetId); if (!pw) return;
    dashboardCanvas.widgets.filter(w => selectedWidgetIds.includes(w.id)).forEach(w => { if (mode === "width") updateWidgetLayout(w.id, { w: pw.layout.w }); else if (mode === "height") updateWidgetLayout(w.id, { h: pw.layout.h }); else if (mode === "both") updateWidgetLayout(w.id, { w: pw.layout.w, h: pw.layout.h }); });
  }
  function distributeSelected(axis: string) {
    const ws = dashboardCanvas.widgets.filter(w => selectedWidgetIds.includes(w.id)); if (ws.length < 3) return;
    if (axis === "horizontal") { ws.sort((a, b) => a.layout.x - b.layout.x); const first = ws[0], last = ws[ws.length - 1]; const span = last.layout.x - (first.layout.x + first.layout.w); const step = span / (ws.length - 1); for (let i = 1; i < ws.length - 1; i++) updateWidgetLayout(ws[i].id, { x: Math.round(first.layout.x + first.layout.w + step * i) }); }
    else { ws.sort((a, b) => a.layout.y - b.layout.y); const first = ws[0], last = ws[ws.length - 1]; const span = last.layout.y - (first.layout.y + first.layout.h); const step = span / (ws.length - 1); for (let i = 1; i < ws.length - 1; i++) updateWidgetLayout(ws[i].id, { y: Math.round(first.layout.y + first.layout.h + step * i) }); }
  }
  function tidyArrangeSelected() {
    const ws = dashboardCanvas.widgets.filter(w => selectedWidgetIds.includes(w.id)); if (ws.length === 0) return;
    const cols = dashboardCanvas.layout.cols || 12; ws.sort((a, b) => a.layout.y - b.layout.y || a.layout.x - b.layout.x);
    const minX = Math.min(...ws.map(w => w.layout.x)); let cx = minX, cy = Math.min(...ws.map(w => w.layout.y)); let rowH = 0;
    ws.forEach(w => { if (cx + w.layout.w > cols) { cx = minX; cy += rowH + 1; rowH = 0; } updateWidgetLayout(w.id, { x: cx, y: cy }); cx += w.layout.w + 1; rowH = Math.max(rowH, w.layout.h); });
  }
  function deleteSelectedWidgets() { selectedWidgetIds.forEach(id => deleteDashboardWidget(id)); clearWidgetSelection(); }
  function duplicateSelectedWidgets() { const ws = dashboardCanvas.widgets.filter(w => selectedWidgetIds.includes(w.id)); const newIds: string[] = []; ws.forEach(w => { const nid = `${w.type}-${Date.now()}-${Math.random().toString(36).slice(2,6)}`; const copy: DashboardWidget = { ...w, id: nid, title: `${w.title} (copy)`, layout: { ...w.layout, x: w.layout.x + 1, y: w.layout.y + 1 } }; newIds.push(nid); setDashboardCanvas(prev => ({ ...prev, updatedAt: new Date().toISOString(), widgets: [...prev.widgets, copy] })); }); setMultiWidgetSelection(newIds); }

  // ── Palette pointer drag ──────────────────────────────────────────────
  const [paletteDrag, setPaletteDrag] = useState<{ type: DashboardWidgetType; startX: number; startY: number; x: number; y: number; active: boolean } | null>(null);
  const [paletteDropPreview, setPaletteDropPreview] = useState<{ type: DashboardWidgetType; x: number; y: number; w: number; h: number } | null>(null);
  const paletteDragRef = useRef<{ type: DashboardWidgetType; startX: number; startY: number; x: number; y: number; active: boolean } | null>(null);
  const paletteDropPreviewRef = useRef<{ type: DashboardWidgetType; x: number; y: number; w: number; h: number } | null>(null);

  // ── Expression pointer drag ────────────────────────────────────────────
  const [expressionDrag, setExpressionDrag] = useState<{ payload: { expression: string; valueType?: WatchVariable["value_type"]; source: string; label?: string; typeName?: string|null; shape?: number[] }; startX: number; startY: number; x: number; y: number; active: boolean } | null>(null);
  const exprDragRef = useRef<typeof expressionDrag>(null);
  function beginExpressionPointerDrag(e: React.PointerEvent, payload: {expression:string;valueType?:WatchVariable["value_type"];source:string;label:string;typeName?:string|null;shape?:number[]}) {
    const d = { payload, startX: e.clientX, startY: e.clientY, x: e.clientX, y: e.clientY, active: false };
    exprDragRef.current = d; setExpressionDrag(d);
    window.getSelection()?.removeAllRanges();
    document.body.classList.add("octolink-expr-dragging");
    document.documentElement.classList.add("octolink-no-select");
    const onMove = (ev: PointerEvent) => {
      const dr = exprDragRef.current; if (!dr) return;
      const dx = ev.clientX - dr.startX, dy = ev.clientY - dr.startY;
      const active = dr.active || Math.hypot(dx, dy) > 4;
      exprDragRef.current = { ...dr, x: ev.clientX, y: ev.clientY, active };
      setExpressionDrag(exprDragRef.current);
      ev.preventDefault?.();
      window.getSelection()?.removeAllRanges();
      if (!active) return;
      const wid = (document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement)?.closest("[data-dashboard-widget-id]")?.getAttribute("data-dashboard-widget-id");
      setBindingDropTargetId(wid || null);
    };
    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointercancel", cleanup);
      window.removeEventListener("blur", cleanup);
      document.body.classList.remove("octolink-expr-dragging");
      document.documentElement.classList.remove("octolink-no-select");
      window.getSelection()?.removeAllRanges();
    };
    const onUp = (ev: PointerEvent) => {
      cleanup();
      const dr = exprDragRef.current; exprDragRef.current = null;
      setExpressionDrag(null); setBindingDropTargetId(null);
      if (!dr?.active) return;
      const isStreamSrc = dr.payload.source === "stream" || dr.payload.expression.startsWith("stream:");
      const wid2 = (document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement)?.closest("[data-dashboard-widget-id]")?.getAttribute("data-dashboard-widget-id");
      if (wid2) {
        bindExpressionToWidget(wid2, dr.payload.expression, { valueType: dr.payload.valueType || inferValueTypeFromExpression(dr.payload.expression), label: dr.payload.label, source: isStreamSrc ? "stream" : dr.payload.source, addMissingToWatch: !isStreamSrc });
        setSingleWidgetSelection(wid2); return;
      }
      const grid = dashboardGridRef.current;
      if (!grid) return;
      const rect = grid.getBoundingClientRect();
      if (!(ev.clientX >= rect.left && ev.clientX <= rect.right && ev.clientY >= rect.top && ev.clientY <= rect.bottom)) return;
      const pos = clientPointToGrid(ev.clientX, ev.clientY);
      const vt = dr.payload.valueType || inferValueTypeFromExpression(dr.payload.expression);
      const size = getDefaultWidgetSize("numeric_card");
      const id = `nc-${Date.now()}`;
      const bindingSource = isStreamSrc ? "stream" as const : "watch" as const;
      const w: DashboardWidget = { id, type:"numeric_card", title:dr.payload.label||dr.payload.expression, layout:{x:pos.x,y:pos.y,w:size.w,h:size.h}, bindings:[makeWidgetBinding(dr.payload.expression, vt, { source: bindingSource, shape: dr.payload.shape })], config:{} };
      if (!isStreamSrc && !watchVars.some(v=>v.expression===dr.payload.expression)) addWatchExpression(dr.payload.expression, vt, {plotVisible:false});
      commitCanvasChange(prev=>({...prev,updatedAt:new Date().toISOString(),widgets:[...prev.widgets,w]}));
      setSelectedWidgetId(id); setDashboardMode("dashboard");
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp, { once: true });
    window.addEventListener("pointercancel", cleanup, { once: true });
    window.addEventListener("blur", cleanup, { once: true });
  }
  useEffect(() => { const bh = (e: Event) => { const { expression, valueType, label } = (e as CustomEvent).detail; if (!selectedWidgetId) { setProfileMessage({ type: "info", text: language === "zh" ? "请先选择一个组件" : "Select a widget first" }); setDashboardMode("dashboard"); return; } bindExpressionToWidget(selectedWidgetId, expression, { valueType: valueType || "u32", label: label || expression, addMissingToWatch: true }); }; window.addEventListener("octolink-bind-expression", bh); return () => window.removeEventListener("octolink-bind-expression", bh); }, [selectedWidgetId]);

  function getWidgetMinSize(type: DashboardWidgetType): { w: number; h: number } {
    const s: Record<string,{w:number;h:number}> = { live_plot:{w:4,h:5}, numeric_card:{w:2,h:3}, bitfield:{w:3,h:3}, bar_array:{w:3,h:4}, matrix:{w:4,h:4}, status_led:{w:3,h:2}, raw_text:{w:3,h:3} };
    return s[type] || {w:3,h:3};
  }
  function clampWidgetLayout(layout: { x: number; y: number; w: number; h: number }, type: DashboardWidgetType) {
    const cols = dashboardCanvasRef.current?.layout.cols || 12; const min = getWidgetMinSize(type);
    const w = Math.max(min.w, Math.min(cols, Math.round(layout.w))); const h = Math.max(min.h, Math.round(layout.h));
    const x = Math.max(0, Math.min(cols - w, Math.round(layout.x))); const y = Math.max(0, Math.round(layout.y));
    return { x, y, w, h };
  }
  function updateWidgetLayout(id: string, patch: Partial<{ x: number; y: number; w: number; h: number }>) {
    setDashboardCanvas(prev => ({ ...prev, updatedAt: new Date().toISOString(), widgets: prev.widgets.map(w => w.id !== id ? w : { ...w, layout: clampWidgetLayout({ ...w.layout, ...patch }, w.type) }) }));
  }
  function beginWidgetMove(e: React.PointerEvent, widget: DashboardWidget) {
    if ((e.target as HTMLElement).closest("button,input,select,textarea,.dashboard-widget-resize-handle")) return;
    e.preventDefault(); e.stopPropagation();
    window.getSelection()?.removeAllRanges();
    document.documentElement.classList.add("octolink-no-select");
    widgetDragRef.current = { mode: "move", widgetId: widget.id, startClientX: e.clientX, startClientY: e.clientY, startLayout: { ...widget.layout } };
    setDraggingWidgetId(widget.id); setSelectedWidgetId(widget.id);
    document.body.classList.add("octolink-widget-dragging");
    window.addEventListener("pointermove", handleDragMove); window.addEventListener("pointerup", endDrag, { once: true });
  }
  function beginWidgetResize(e: React.PointerEvent, widget: DashboardWidget) {
    e.preventDefault(); e.stopPropagation();
    window.getSelection()?.removeAllRanges();
    document.documentElement.classList.add("octolink-no-select");
    widgetDragRef.current = { mode: "resize", widgetId: widget.id, startClientX: e.clientX, startClientY: e.clientY, startLayout: { ...widget.layout } };
    setDraggingWidgetId(widget.id); setSelectedWidgetId(widget.id);
    document.body.classList.add("octolink-widget-dragging");
    window.addEventListener("pointermove", handleDragMove); window.addEventListener("pointerup", endDrag, { once: true });
  }
  function handleDragMove(ev: PointerEvent) { const drag = widgetDragRef.current; const grid = dashboardGridRef.current; if (!drag || !grid) return; const rect = grid.getBoundingClientRect(); const cols = dashboardCanvasRef.current.layout.cols || 12; const rowH = dashboardCanvasRef.current.layout.rowHeight || 32; const gap = 10; const colW = (rect.width - gap * (cols - 1)) / cols; const dx = ev.clientX - drag.startClientX; const dy = ev.clientY - drag.startClientY; const dCol = Math.round(dx / (colW + gap)); const dRow = Math.round(dy / (rowH + gap)); if (drag.mode === "move") updateWidgetLayout(drag.widgetId, { x: drag.startLayout.x + dCol, y: drag.startLayout.y + dRow }); else updateWidgetLayout(drag.widgetId, { w: drag.startLayout.w + dCol, h: drag.startLayout.h + dRow }); }
  function endDrag() { widgetDragRef.current = null; setDraggingWidgetId(null); document.body.classList.remove("octolink-widget-dragging"); document.documentElement.classList.remove("octolink-no-select"); window.getSelection()?.removeAllRanges(); window.removeEventListener("pointermove", handleDragMove); }

  // ── Palette pointer drag ──────────────────────────────────────────────
  function beginPalettePointerDrag(e: React.PointerEvent, type: DashboardWidgetType) {
    if (e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    window.getSelection()?.removeAllRanges();
    document.documentElement.classList.add("octolink-no-select");
    const drag = { type, startX: e.clientX, startY: e.clientY, x: e.clientX, y: e.clientY, active: false };
    paletteDragRef.current = drag; setPaletteDrag(drag);
    document.body.classList.add("octolink-palette-dragging");
    window.addEventListener("pointermove", handlePalettePointerMove);
    window.addEventListener("pointerup", endPalettePointerDrag, { once: true });
  }
  function handlePalettePointerMove(ev: PointerEvent) {
    const drag = paletteDragRef.current; if (!drag) return;
    const dx = ev.clientX - drag.startX; const dy = ev.clientY - drag.startY;
    const active = drag.active || Math.hypot(dx, dy) > 4;
    const next = { ...drag, x: ev.clientX, y: ev.clientY, active };
    paletteDragRef.current = next; setPaletteDrag(next);
    if (!active) return;
    const grid = dashboardGridRef.current;
    if (!grid) { paletteDropPreviewRef.current = null; setPaletteDropPreview(null); return; }
    const rect = grid.getBoundingClientRect();
    const inside = ev.clientX >= rect.left && ev.clientX <= rect.right && ev.clientY >= rect.top && ev.clientY <= rect.bottom;
    if (!inside) { paletteDropPreviewRef.current = null; setPaletteDropPreview(null); return; }
    const pos = clientPointToGrid(ev.clientX, ev.clientY, drag.type);
    const size = getDefaultWidgetSize(drag.type);
    const preview = { type: drag.type, x: pos.x, y: pos.y, w: size.w, h: size.h };
    paletteDropPreviewRef.current = preview; setPaletteDropPreview(preview);
  }
  function endPalettePointerDrag(ev: PointerEvent) {
    const drag = paletteDragRef.current;
    window.removeEventListener("pointermove", handlePalettePointerMove);
    document.body.classList.remove("octolink-palette-dragging");
    document.documentElement.classList.remove("octolink-no-select");
    window.getSelection()?.removeAllRanges();
    if (!drag) return;
    const dx = ev.clientX - drag.startX; const dy = ev.clientY - drag.startY;
    const active = drag.active || Math.hypot(dx, dy) > 4;
    const preview = paletteDropPreviewRef.current;
    paletteDragRef.current = null; paletteDropPreviewRef.current = null;
    setPaletteDrag(null); setPaletteDropPreview(null);
    if (active && preview) addWidgetAt(drag.type, { x: preview.x, y: preview.y });
  }
  function getWidgetTitle(type: DashboardWidgetType): string {
    const item = WIDGET_CATALOG.find(x => x.type === type);
    if (!item) return type;
    return (t as Record<string, string>)[item.titleKey] || type;
  }

  // ── Widget config helpers ──────────────────────────────────────────────
  function getWidgetConfigNumber(widget: DashboardWidget, key: string, fallback: number): number {
    const v = widget.config?.[key]; return (typeof v === "number" && Number.isFinite(v)) ? v : fallback;
  }
  function getWidgetConfigString(widget: DashboardWidget, key: string, fallback: string): string {
    const v = widget.config?.[key]; return typeof v === "string" ? v : fallback;
  }
  function getWidgetConfigBoolean(widget: DashboardWidget, key: string, fallback: boolean): boolean {
    const v = widget.config?.[key]; return typeof v === "boolean" ? v : fallback;
  }
  function updateWidgetConfig(id: string, patch: Record<string, unknown>) {
    setDashboardCanvas(prev => ({ ...prev, updatedAt: new Date().toISOString(), widgets: prev.widgets.map(w => w.id !== id ? w : { ...w, config: { ...w.config, ...patch } }) }));
  }
  function parseFiniteNumberInput(value: string): number | null { if (value.trim() === "") return null; const n = Number(value); return Number.isFinite(n) ? n : null; }

  // ── Widget Catalog ────────────────────────────────────────────────────
  const WIDGET_CATALOG: Array<{ type: DashboardWidgetType; titleKey: string; descKey: string; useCaseKey: string; defaultSize: { w: number; h: number }; tags: string[]; icon: string }> = [
    { type: "live_plot", titleKey: "livePlot", descKey: "widgetDescLivePlot", useCaseKey: "widgetUseCaseLivePlot", defaultSize: { w: 8, h: 8 }, tags: ["signal", "multi-channel"], icon: "📈" },
    { type: "numeric_card", titleKey: "numericCard", descKey: "widgetDescNumericCard", useCaseKey: "widgetUseCaseNumericCard", defaultSize: { w: 3, h: 3 }, tags: ["scalar"], icon: "🔢" },
    { type: "bitfield", titleKey: "bitfield", descKey: "widgetDescBitfield", useCaseKey: "widgetUseCaseBitfield", defaultSize: { w: 4, h: 4 }, tags: ["register"], icon: "🔲" },
    { type: "bar_array", titleKey: "barArray", descKey: "widgetDescBarArray", useCaseKey: "widgetUseCaseBarArray", defaultSize: { w: 4, h: 5 }, tags: ["array","scalar"], icon: "📊" },
    { type: "matrix", titleKey: "matrixHeatmap", descKey: "widgetDescMatrix", useCaseKey: "widgetUseCaseMatrix", defaultSize: { w: 5, h: 6 }, tags: ["array","image"], icon: "🧊" },
    { type: "status_led", titleKey: "statusLed", descKey: "widgetDescStatusLed", useCaseKey: "widgetUseCaseStatusLed", defaultSize: { w: 3, h: 3 }, tags: ["status"], icon: "💡" },
    { type: "raw_text", titleKey: "rawText", descKey: "widgetDescRawText", useCaseKey: "widgetUseCaseRawText", defaultSize: { w: 4, h: 4 }, tags: ["text"], icon: "📝" },
  ];

  // ── Palette drag-to-canvas ────────────────────────────────────────────
  function clientPointToGrid(clientX: number, clientY: number, type?: DashboardWidgetType): { x: number; y: number } {
    const el = dashboardGridRef.current; if (!el) return { x: 0, y: 0 };
    const rect = el.getBoundingClientRect(); const cols = dashboardCanvasRef.current.layout.cols || 12; const rowH = dashboardCanvasRef.current.layout.rowHeight || 32; const gap = 10;
    const colW = (rect.width - gap * (cols - 1)) / cols;
    const size = type ? getDefaultWidgetSize(type) : { w: 1, h: 1 };
    const rawX = Math.floor((clientX - rect.left) / (colW + gap));
    const rawY = Math.floor((clientY - rect.top + el.scrollTop) / (rowH + gap));
    return { x: Math.max(0, Math.min(cols - size.w, rawX)), y: Math.max(0, rawY) };
  }
  function getDefaultWidgetSize(type: DashboardWidgetType): { w: number; h: number } {
    const s: Record<string,{w:number;h:number}> = { live_plot:{w:8,h:8}, numeric_card:{w:3,h:3}, bitfield:{w:4,h:4}, bar_array:{w:4,h:5}, matrix:{w:5,h:6}, status_led:{w:3,h:3}, raw_text:{w:4,h:4} };
    return s[type] || {w:4,h:4};
  }
  function addWidgetAt(type: DashboardWidgetType, at?: { x: number; y: number }) {
    const size = getDefaultWidgetSize(type); const id = `${type}-${Date.now()}`;
    const widget: DashboardWidget = { id, type, title: type.replace(/_/g," "), layout: { x: at?.x ?? 0, y: at?.y ?? 0, w: size.w, h: size.h }, bindings: [], config: type==="bitfield"?{bits:32,layout:"row"}:{} };
    commitCanvasChange(prev => ({ ...prev, updatedAt: new Date().toISOString(), widgets: [...prev.widgets, widget] }));
    setSelectedWidgetId(id); setDashboardMode("dashboard");
  }

  function duplicateDashboardWidget(id: string) {
    setDashboardCanvas((prev) => {
      const src = prev.widgets.find((w) => w.id === id);
      if (!src) return prev;
      const copy: DashboardWidget = { ...src, id: `${src.type}-${Date.now()}`, title: `${src.title} (copy)`, layout: { ...src.layout, y: src.layout.y + src.layout.h } };
      return { ...prev, updatedAt: new Date().toISOString(), widgets: [...prev.widgets, copy] };
    });
  }

  // ── Binding helpers ─────────────────────────────────────────────────
  function inferValueTypeFromExpression(expr: string): WatchVariable["value_type"] {
    const existing = watchVars.find((v) => v.expression === expr);
    if (existing) return existing.value_type;
    const lower = expr.toLowerCase();
    if (lower.includes("yaw") || lower.includes("roll") || lower.includes("pitch") || lower.includes("angle") || lower.includes("float") || lower.includes("gyro") || lower.includes("acc")) return "float";
    if (lower.includes("tick") || lower.includes("time") || lower.includes("flag") || lower.includes("state") || lower.includes("count")) return "u32";
    return "u32";
  }
  function makeWidgetBinding(expression: string, valueType?: WatchVariable["value_type"], opts?: { source?: WidgetBinding["source"]; label?: string; shape?: number[]; scale?: number; offset?: number }): WidgetBinding {
    const expr = expression.trim();
    const vt = valueType || inferValueTypeFromExpression(expr);
    const defaultSource: WidgetBinding["source"] = expr.startsWith("stream:") ? "stream" : "watch";
    return { expression: expr, valueType: vt, source: opts?.source || defaultSource, label: opts?.label || expr, shape: opts?.shape, scale: opts?.scale ?? 1, offset: opts?.offset ?? 0 };
  }
  function normalizeWidgetBindings(bindings: WidgetBinding[]): WidgetBinding[] {
    const seen = new Set<string>();
    return (bindings || []).map((b) => ({ expression: (b.expression || "").trim(), valueType: b.valueType || inferValueTypeFromExpression(b.expression || ""), source: b.source || "watch", shape: b.shape, addressExpression: b.addressExpression, label: b.label || b.expression, scale: typeof b.scale === "number" ? b.scale : 1, offset: typeof b.offset === "number" ? b.offset : 0 })).filter((b) => { if (!b.expression || seen.has(b.expression)) return false; seen.add(b.expression); return true; });
  }
  function getLatestWatchValue(expression: string): { found: boolean; valueRaw: string | null; numericValue: number | null; valueType?: WatchVariable["value_type"]; status: "ok" | "error" | "stale" | "missing"; lastUpdateMs?: number | null } {
    const v = watchVars.find((w) => w.expression === expression);
    if (!v) return { found: false, valueRaw: null, numericValue: null, status: "missing" };
    const raw = v.value ?? null;
    const numeric = parseWatchNumericValue(raw);
    if (v.error || v.last_error) return { found: true, valueRaw: raw, numericValue: numeric, valueType: v.value_type, status: "error", lastUpdateMs: v.last_update_ms ?? null };
    if (v.stale) return { found: true, valueRaw: raw, numericValue: numeric, valueType: v.value_type, status: "stale", lastUpdateMs: v.last_update_ms ?? null };
    return { found: true, valueRaw: raw, numericValue: numeric, valueType: v.value_type, status: raw == null ? "missing" : "ok", lastUpdateMs: v.last_update_ms ?? null };
  }
  // ── Expression drag payload ────────────────────────────────────────────
  interface ExpressionDragPayload { expression: string; valueType?: WatchVariable["value_type"]; source: "watch"|"symbol"|"recent"|"quickTemplate"|"manual"|"stream"; label?: string; typeName?: string|null; }
  function makeExpressionDragPayload(p: Omit<ExpressionDragPayload, "kind">): string { return JSON.stringify({ kind: "octolink.expression" as const, ...p }); }
  function parseExpressionDragPayload(raw: string): ExpressionDragPayload|null {
    try { if (!raw?.trim()) return null; if (raw.trim().startsWith("{")) { const p=JSON.parse(raw); if (p?.kind!=="octolink.expression"||!p.expression?.trim()) return null; return { expression:p.expression.trim(), valueType:p.valueType, source:p.source||"manual", label:p.label, typeName:p.typeName }; } const expr=raw.trim(); if(!expr)return null; return { expression:expr, valueType:inferValueTypeFromExpression(expr), source:"manual", label:expr.split(".").pop()||expr, typeName:null }; } catch { return null; }
  }
  function handleWidgetExpressionDragOver(e: React.DragEvent, widgetId: string) { const has=Array.from(e.dataTransfer.types).some(t=>t==="application/octolink-expression"||t==="text/plain"); if(!has)return; e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect="copy"; setBindingDropTargetId(widgetId); }
  function handleWidgetExpressionDrop(e: React.DragEvent, widgetId: string) { e.preventDefault(); e.stopPropagation(); setBindingDropTargetId(null); const raw=e.dataTransfer.getData("application/octolink-expression")||e.dataTransfer.getData("text/plain"); const p=parseExpressionDragPayload(raw); if(!p)return; bindExpressionToWidget(widgetId, p.expression, { valueType: p.valueType??inferValueTypeFromExpression(p.expression), label: p.label??p.expression.split(".").pop()??p.expression, source:"watch", addMissingToWatch:true }); setSingleWidgetSelection(widgetId); }
  function handleCanvasExpressionDrop(e: React.DragEvent) { const raw=e.dataTransfer.getData("application/octolink-expression"); const p=parseExpressionDragPayload(raw); if(!p)return; const pos=clientPointToGrid(e.clientX,e.clientY); const size=getDefaultWidgetSize("numeric_card"); const id=`numeric_card-${Date.now()}`; const w: DashboardWidget={id,type:"numeric_card",title:p.expression,layout:{x:pos.x,y:pos.y,w:size.w,h:size.h},bindings:[makeWidgetBinding(p.expression,p.valueType)],config:{}}; commitCanvasChange(prev=>({...prev,updatedAt:new Date().toISOString(),widgets:[...prev.widgets,w]})); setSelectedWidgetId(id); setDashboardMode("dashboard"); }

  const [bindingDropTargetId, setBindingDropTargetId] = useState<string|null>(null);

  // ── Widget binding status ──────────────────────────────────────────────
  function getBindingStatus(b: WidgetBinding|undefined, wvs: WatchVariable[]): "no_binding"|"missing"|"no_data"|"ok"|"error"|"stale" { if(!b||!b.expression)return"no_binding"; if(b.source==="stream"||b.expression.startsWith("stream:")){const r=getBindingRuntimeValue(b);return r.status==="error"?"error":r.status==="stale"?"stale":!r.found?"missing":r.valueRaw==null?"no_data":"ok";} const wv=wvs.find(v=>v.expression===b.expression);if(!wv)return"missing";if(wv.stale)return"stale";if(wv.error||wv.last_error)return"error";if(wv.value==null||String(wv.value).trim()==="")return"no_data";return"ok"; }
  function getWidgetBindingSummary(widget:DashboardWidget,wvs:WatchVariable[]):{status:string;label:string} { if(!widget.bindings||widget.bindings.length===0)return{status:"no_binding",label:t.noBinding||"No Binding"};const ss=widget.bindings.map(b=>getBindingStatus(b,wvs));if(ss.includes("error"))return{status:"error",label:t.bindingError||"Error"};if(ss.includes("stale"))return{status:"stale",label:t.bindingStale||"Stale"};if(ss.includes("missing"))return{status:"missing",label:t.missingWatch||"Missing"};if(ss.includes("no_data"))return{status:"no_data",label:t.noData||"No Data"};return{status:"ok",label:t.bindingOk||"OK"}; }
  function getWatchExpressionUsage(expression:string):DashboardWidget[]{return dashboardCanvas.widgets.filter(w=>w.bindings?.some(b=>b.expression===expression));}

  function bindExpressionToWidget(widgetId: string, expression: string, opts?: { valueType?: WatchVariable["value_type"]; label?: string; source?: string; addMissingToWatch?: boolean }) {
    const expr = expression.trim();
    if (!expr) return;
    const vt = opts?.valueType || inferValueTypeFromExpression(expr);
    const isStream = opts?.source === "stream" || expr.startsWith("stream:");
    if (!isStream && opts?.addMissingToWatch !== false && !watchVars.some((v) => v.expression === expr)) {
      addWatchExpression(expr, vt, { plotVisible: false });
    }
    const existing = dashboardCanvas.widgets.find(w => w.id === widgetId);
    if (!existing) return;
    if (existing.bindings?.some(b => b.expression === expr)) { setProfileMessage({ type: "info", text: language === "zh" ? `${expr} 已绑定` : `${expr} already bound` }); return; }
    const bindingSource = isStream ? "stream" as const : (opts?.source as WidgetBinding["source"]) || "watch";
    const nextBindings = normalizeWidgetBindings([...(existing.bindings || []), makeWidgetBinding(expr, vt, { source: bindingSource, label: opts?.label })]);
    commitCanvasChange(prev => ({ ...prev, updatedAt: new Date().toISOString(), widgets: prev.widgets.map(w => w.id !== widgetId ? w : { ...w, bindings: nextBindings }) }));
    setProfileMessage({ type: "success", text: language === "zh" ? `已绑定 ${expr}` : `Bound ${expr}` });
  }
  function newDashboard() {
    const next = createDefaultDashboard();
    setDashboardCanvas(next);
    setCurrentDashboardPath(null);
    setDashboardDirty(false);
    setSelectedWidgetId(null);
    setSelectedWidgetIds([]);
    setDashboardUndoStack([]);
    setDashboardRedoStack([]);
    setDashboardMode("dashboard");
  }
  async function saveDashboard() {
    try {
      const path = currentDashboardPath;
      if (!path) { await saveDashboardAs(); return; }
      const canvas = { ...dashboardCanvasRef.current, updatedAt: new Date().toISOString() };
      await invoke("write_text_file", { path, contents: JSON.stringify(canvas, null, 2) });
      setDashboardCanvas(canvas);
      setDashboardDirty(false);
      setProfileMessage({ type: "success", text: language === "zh" ? "仪表盘已保存" : "Dashboard saved" });
    } catch (e) { setProfileMessage({ type: "error", text: `${language === "zh" ? "保存失败" : "Save failed"}: ${String(e)}` }); }
  }
  async function saveDashboardAs() {
    try {
      const canvas = { ...dashboardCanvasRef.current, updatedAt: new Date().toISOString() };
      const defaultName = `${sanitizeFileName(canvas.name)}.octolink.dashboard.json`;
      const selectedPath = await save({ title: language === "zh" ? "仪表盘另存为" : "Save Dashboard As", defaultPath: defaultName, filters: [{ name: "OctoLink Dashboard", extensions: ["octolink.dashboard.json"] }] }) as string | null;
      if (!selectedPath) return;
      await invoke("write_text_file", { path: selectedPath, contents: JSON.stringify(canvas, null, 2) });
      setDashboardCanvas(canvas);
      setCurrentDashboardPath(selectedPath);
      setDashboardDirty(false);
      setProfileMessage({ type: "success", text: language === "zh" ? "仪表盘已保存" : "Dashboard saved" });
    } catch (e) { setProfileMessage({ type: "error", text: `${language === "zh" ? "保存失败" : "Save failed"}: ${String(e)}` }); }
  }
  async function openDashboard() {
    try {
      const selectedPath = await open({ title: language === "zh" ? "打开仪表盘" : "Open Dashboard", filters: [{ name: "OctoLink Dashboard", extensions: ["octolink.dashboard.json"] }] }) as string | null;
      if (!selectedPath) return;
      const contents = await invoke<string>("read_text_file", { path: selectedPath });
      const parsed = JSON.parse(contents);
      if (parsed.schemaVersion !== 1) { setProfileMessage({ type: "error", text: "Unsupported dashboard version" }); return; }
      setDashboardCanvas(parsed as DashboardCanvas);
      setCurrentDashboardPath(selectedPath);
      setDashboardDirty(false);
      setSelectedWidgetId(null); setSelectedWidgetIds([]);
      setDashboardUndoStack([]); setDashboardRedoStack([]);
      setDashboardMode("dashboard");
      setProfileMessage({ type: "success", text: language === "zh" ? "仪表盘已加载" : "Dashboard loaded" });
    } catch (e) { setProfileMessage({ type: "error", text: String(e) }); }
  }

  // ── Keyboard shortcuts ─────────────────────────────────────────────────
  useEffect(() => {
    function isTyping(t: EventTarget | null): boolean { return !!(t as HTMLElement)?.closest("input,textarea,select,[contenteditable]"); }
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target)) return;
      const ctrl = e.ctrlKey || e.metaKey;
      if (dashboardMode === "dashboard") {
        if (ctrl && e.key === "z" && !e.shiftKey) { e.preventDefault(); undoCanvasChange(); }
        else if (ctrl && e.key === "y" || (ctrl && e.key === "z" && e.shiftKey)) { e.preventDefault(); redoCanvasChange(); }
        else if (ctrl && e.key === "c") { e.preventDefault(); copySelectedWidgets(); }
        else if (ctrl && e.key === "v") { e.preventDefault(); pasteWidgets(); }
        else if (ctrl && e.key === "s") { e.preventDefault(); saveWorkspace(); }
        else if (ctrl && e.key === "d") { e.preventDefault(); duplicateSelectedWidgets(); }
        else if (ctrl && e.key === "a") { e.preventDefault(); selectAllWidgets(); }
        else if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); deleteSelectedWidgets(); }
        else if (e.key === "ArrowLeft") { e.preventDefault(); dashboardCanvas.widgets.filter(w => selectedWidgetIds.includes(w.id)).forEach(w => commitUpdateWidgetLayout(w.id, { x: w.layout.x - (e.shiftKey ? 4 : 1) })); }
        else if (e.key === "ArrowRight") { e.preventDefault(); dashboardCanvas.widgets.filter(w => selectedWidgetIds.includes(w.id)).forEach(w => commitUpdateWidgetLayout(w.id, { x: w.layout.x + (e.shiftKey ? 4 : 1) })); }
        else if (e.key === "ArrowUp") { e.preventDefault(); dashboardCanvas.widgets.filter(w => selectedWidgetIds.includes(w.id)).forEach(w => commitUpdateWidgetLayout(w.id, { y: w.layout.y - (e.shiftKey ? 4 : 1) })); }
        else if (e.key === "ArrowDown") { e.preventDefault(); dashboardCanvas.widgets.filter(w => selectedWidgetIds.includes(w.id)).forEach(w => commitUpdateWidgetLayout(w.id, { y: w.layout.y + (e.shiftKey ? 4 : 1) })); }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dashboardMode, selectedWidgetIds, dashboardCanvas, dashboardUndoStack, dashboardRedoStack]);

  // ── Symbol Cache ──────────────────────────────────────────────────────
  interface SymbolCacheFile { kind: "octolink.symbol-cache"; schemaVersion: 1; elfPath: string; elfFingerprint: { size: number; modifiedMs: number }; createdAt: string; updatedAt: string; source: "offline-gdb"|"offline-gdb+nm"|"runtime-gdb"|"nm-fallback"|"workspace"; variables: GdbVariableSymbol[]; sourceFiles: string[]; typeInfoByExpression?: Record<string, GdbTypeInfo>; expandedByExpression?: Record<string, GdbExpandExpressionResult>; }
  type SymbolLoadSource = "none"|"cache"|"offline-gdb"|"offline-gdb+nm"|"runtime-gdb"|"fallback-runtime"|"nm-fallback"|"error"|"workspace";
  const [symbolLoadSource, setSymbolLoadSource] = useState<SymbolLoadSource>("none");
  const [symbolLoadMessage, setSymbolLoadMessage] = useState("");
  const symbolCacheRef = useRef<SymbolCacheFile | null>(null);
  const lastSymbolListRef = useRef<GdbListVariablesResult | null>(null);
  const [symbolCacheStats, setSymbolCacheStats] = useState({ variables: 0, typeInfo: 0, expanded: 0 });
  function getSymbolCachePath(elf: string): string { return elf + ".octolink.symbol-cache.json"; }
  function isSymbolCacheValid(cache: SymbolCacheFile, fp: { size: number; modifiedMs: number }): boolean { return cache?.schemaVersion === 1 && cache?.kind === "octolink.symbol-cache" && cache?.elfFingerprint?.size === fp.size && cache?.elfFingerprint?.modifiedMs === fp.modifiedMs; }
  async function readSymbolCache(elfPath: string): Promise<SymbolCacheFile|null> { try { const path = getSymbolCachePath(elfPath); const raw = await invoke<string>("read_text_file", { path }); const parsed = JSON.parse(raw); if (parsed?.kind === "octolink.symbol-cache" && parsed?.schemaVersion === 1) return parsed as SymbolCacheFile; return null; } catch { return null; } }
  async function writeSymbolCache(cache: SymbolCacheFile): Promise<void> { try { const path = getSymbolCachePath(cache.elfPath); await invoke("write_text_file", { path, contents: JSON.stringify(cache, null, 2) }); } catch {} }
  async function getValidSymbolCache(elfPath: string): Promise<SymbolCacheFile | null> {
    try {
      const fp = await invoke<{size:number;modifiedMs:number}>("get_file_fingerprint",{path:elfPath});
      const cache = await readSymbolCache(elfPath);
      if (cache && isSymbolCacheValid(cache, fp)) return cache;
      return null;
    } catch { return null; }
  }
  async function updateSymbolCache(mutator: (cache: SymbolCacheFile) => void): Promise<void> {
    if (!elfPath) return;
    try {
      let cache = symbolCacheRef.current;
      if (!cache) {
        const fp = await invoke<{size:number;modifiedMs:number}>("get_file_fingerprint",{path:elfPath}).catch(()=>null);
        if (!fp) return;
        cache = await readSymbolCache(elfPath);
        if (!cache || !isSymbolCacheValid(cache, fp)) {
          const lr = lastSymbolListRef.current;
          if (!lr || !lr.variables) return;
          cache = { kind:"octolink.symbol-cache", schemaVersion:1, elfPath, elfFingerprint:fp, createdAt:new Date().toISOString(), updatedAt:new Date().toISOString(), source:"offline-gdb", variables:lr.variables, sourceFiles:lr.sourceFiles||[], typeInfoByExpression:{}, expandedByExpression:{} };
        }
      }
      mutator(cache);
      cache.updatedAt = new Date().toISOString();
      await writeSymbolCache(cache);
      symbolCacheRef.current = cache;
      setSymbolCacheStats({ variables:cache.variables?.length||0, typeInfo:Object.keys(cache.typeInfoByExpression||{}).length, expanded:Object.keys(cache.expandedByExpression||{}).length });
    } catch {}
  }

  function mergeVariableResults(
    primary: GdbListVariablesResult | null,
    secondary: GdbListVariablesResult | null
  ): GdbListVariablesResult | null {
    const vars = new Map<string, GdbVariableSymbol>();
    const sourceFiles = new Set<string>();

    const addResult = (r: GdbListVariablesResult | null, preferExisting: boolean) => {
      if (!r?.variables) return;
      for (const sf of r.sourceFiles || []) {
        if (sf) sourceFiles.add(sf);
      }
      for (const v of r.variables) {
        if (!v || !v.name || !v.expression) continue;
        if (v.expression.startsWith("/") || v.expression.startsWith("\\")) continue;
        const key = v.expression || v.name;
        if (preferExisting && vars.has(key)) continue;
        const existing = vars.get(key);
        if (existing) {
          vars.set(key, {
            ...v,
            sourceFile: existing.sourceFile || v.sourceFile,
            sourcePath: existing.sourcePath || v.sourcePath,
            declaration: existing.declaration || v.declaration,
            typeText: existing.typeText || v.typeText,
          });
        } else {
          vars.set(key, v);
        }
      }
    };

    addResult(primary, true);
    addResult(secondary, true);

    const mergedVars = Array.from(vars.values()).sort((a, b) =>
      (a.expression || a.name).localeCompare(b.expression || b.name)
    );

    if (mergedVars.length === 0) return null;

    return {
      success: true,
      variables: mergedVars,
      sourceFiles: Array.from(sourceFiles),
      rawResponse: [
        primary?.rawResponse || "",
        secondary?.rawResponse || "",
      ].filter(Boolean).join("\n\n--- merged with nm ---\n\n"),
      elapsedMs: (primary?.elapsedMs || 0) + (secondary?.elapsedMs || 0),
      error: null,
      diagnostics: {
        gdbCount: primary?.variables?.length || 0,
        nmCount: secondary?.variables?.length || 0,
        mergedCount: mergedVars.length,
        gdbError: primary?.error || null,
        nmError: secondary?.error || null,
      } as unknown,
    };
  }

  async function loadVariablesWithCache(forceReload: boolean) {
    setVariableTreeLoading(true); setVariableTreeError(""); setSymbolLoadSource("none"); setSymbolLoadMessage("");
    const offlineGdbPath = resolveOfflineGdbPath();
    const offlineNmPath = resolveOfflineNmPath();
    const loadErrors: string[] = [];
    try {
      if (!elfPath) { setSymbolLoadSource("error"); setSymbolLoadMessage(language==="zh"?"请先选择 ELF":"Select ELF first"); setVariableTreeLoading(false); return; }
      if (forceReload) {
        symbolCacheRef.current = null;
        setVariableTree([]); setVariableSourceFiles([]); setSelectedSourceFile("all"); setExpandedVariableIds({}); setSelectedVariableNodeId(null);
      }
      if (!forceReload) {
        const cache = await getValidSymbolCache(elfPath);
        if (cache) {
          symbolCacheRef.current = cache;
          setVariableTreeFromResult({success:true,variables:cache.variables,sourceFiles:cache.sourceFiles,rawResponse:"",elapsedMs:0});
          if (cache.typeInfoByExpression) setSymbolTypeCache(cache.typeInfoByExpression);
          setSymbolLoadSource("cache");
          setSymbolLoadMessage(language==="zh"?"已从缓存加载":"Loaded from cache");
          setSymbolCacheStats({variables:cache.variables?.length||0,typeInfo:Object.keys(cache.typeInfoByExpression||{}).length,expanded:Object.keys(cache.expandedByExpression||{}).length});
          setVariableTreeLoading(false); return;
        }
      }
      // Always try both GDB and NM, then merge
      let gdbResult: GdbListVariablesResult | null = null;
      let nmResult: GdbListVariablesResult | null = null;

      if (variableProviderMode !== "nm") {
        try {
          gdbResult = await invoke<GdbListVariablesResult>("offline_gdb_list_variables",{req:{elfPath,gdbPath:offlineGdbPath}});
        } catch (e) { loadErrors.push(`offline-gdb: ${String(e)}`); }
        if (gdbResult && !gdbResult.success) { loadErrors.push(`offline-gdb: ${gdbResult.error || "no variables"}`); }
      }

      if (variableProviderMode !== "gdb") {
        try {
          nmResult = await invoke<GdbListVariablesResult>("offline_nm_list_variables",{req:{elfPath,nmPath:offlineNmPath,gdbPath:offlineGdbPath}});
        } catch (e) { loadErrors.push(`nm: ${String(e)}`); }
        if (nmResult && !nmResult.success) { loadErrors.push(`nm: ${nmResult.error || "no variables"}`); }
      }

      const mergedResult = variableProviderMode === "gdb"
        ? (gdbResult?.success ? gdbResult : null)
        : variableProviderMode === "nm"
          ? (nmResult?.success ? nmResult : null)
          : mergeVariableResults(
              gdbResult?.success ? gdbResult : null,
              nmResult?.success ? nmResult : null
            );

      if (mergedResult && mergedResult.variables.length > 0) {
        lastSymbolListRef.current = mergedResult;
        setVariableTreeFromResult(mergedResult);

        const gdbCount = gdbResult?.variables?.length || 0;
        const nmCount = nmResult?.variables?.length || 0;
        const mergedCount = mergedResult.variables.length;

        const src: SymbolLoadSource = variableProviderMode === "gdb" ? "offline-gdb"
          : variableProviderMode === "nm" ? "nm-fallback"
          : gdbCount > 0 && nmCount > 0 ? "offline-gdb+nm"
          : gdbCount > 0 ? "offline-gdb" : "nm-fallback";
        setSymbolLoadSource(src);

        if (variableProviderMode === "merged") {
          setSymbolLoadMessage(
            language === "zh"
              ? `已加载 ${mergedCount} 个变量（GDB ${gdbCount}，NM ${nmCount}）`
              : `Loaded ${mergedCount} variables (GDB ${gdbCount}, NM ${nmCount})`
          );
        } else {
          setSymbolLoadMessage(
            language === "zh"
              ? `已加载 ${mergedCount} 个变量（${variableProviderMode.toUpperCase()}）`
              : `Loaded ${mergedCount} variables (${variableProviderMode.toUpperCase()})`
          );
        }

        const fp2 = await invoke<{size:number;modifiedMs:number}>("get_file_fingerprint",{path:elfPath}).catch(()=>null);
        if (fp2) {
          const prevCache = symbolCacheRef.current;
          await writeSymbolCache({
            kind:"octolink.symbol-cache",schemaVersion:1,elfPath,elfFingerprint:fp2,
            createdAt:(prevCache?.elfFingerprint?.size===fp2.size&&prevCache?.elfFingerprint?.modifiedMs===fp2.modifiedMs&&prevCache?.createdAt)?prevCache.createdAt:new Date().toISOString(),
            updatedAt:new Date().toISOString(),source: variableProviderMode === "merged" ? "offline-gdb+nm" : variableProviderMode === "gdb" ? "offline-gdb" : "nm-fallback",
            variables:mergedResult.variables,sourceFiles:mergedResult.sourceFiles,
            typeInfoByExpression:prevCache?.typeInfoByExpression??{},
            expandedByExpression:prevCache?.expandedByExpression??{},
          });
          symbolCacheRef.current = await readSymbolCache(elfPath);
          setSymbolCacheStats({variables:mergedCount,typeInfo:Object.keys(prevCache?.typeInfoByExpression??{}).length,expanded:Object.keys(prevCache?.expandedByExpression??{}).length});
        }
        setVariableTreeLoading(false); return;
      }
      // Runtime GDB fallback
      if (gdbStatus.running) {
        loadGlobalVariables?.();
        setSymbolLoadSource("fallback-runtime");
        setSymbolLoadMessage(language==="zh"?"离线失败，回退在线":"Offline failed, using Runtime");
      } else {
        const details = loadErrors.join("\n");
        setSymbolLoadSource("error");
        setSymbolLoadMessage(language==="zh"?`离线解析失败：${loadErrors[loadErrors.length-1]||"未知错误"}`:`Offline load failed: ${loadErrors[loadErrors.length-1]||"unknown error"}`);
        setVariableTreeError(language==="zh"?`变量加载失败。\n${details}`:`Variable load failed.\n${details}`);
        console.warn("[VariablePicker] loadVariablesWithCache failed", { elfPath, offlineGdbPath, offlineNmPath, loadErrors });
      }
    } catch(e) {
      const msg = String(e);
      if (msg.includes("missing required key")) setVariableTreeError(language==="zh"?"离线 GDB 参数错误：缺少 req":"Offline GDB arg error: missing req");
      else if (msg.includes("timeout")||msg.includes("timed out")) setVariableTreeError(language==="zh"?"离线 GDB 超时，请检查 GDB 路径和 ELF 调试信息":"Offline GDB timeout");
      else if (msg.includes("spawn")||msg.includes("not found")) setVariableTreeError(language==="zh"?"无法启动 arm-none-eabi-gdb，请检查 GDB 路径":"Cannot start arm-none-eabi-gdb");
      else setVariableTreeError(msg);
      setSymbolLoadSource("error"); setSymbolLoadMessage(String(e));
    } finally { setVariableTreeLoading(false); }
  }
  function setVariableTreeFromResult(result: GdbListVariablesResult) {
    const seen = new Set<string>();
    const nodes: VariableTreeNode[] = [];
    for (const v of result.variables || []) {
      if (!v?.name || !v?.expression) continue;
      if (v.expression.startsWith("/") || v.expression.startsWith("\\")) continue;
      const sourceKey = getVariableSymbolSourceKey(v);
      const id = `var:${sourceKey}:${v.expression}`;
      if (seen.has(id)) continue;
      seen.add(id);
      nodes.push({
        id, name: v.name, expression: v.expression,
        sourceFile: v.sourceFile || "unknown", sourcePath: v.sourcePath || null,
        typeName: v.typeText || null, valueTypeHint: null,
        drawable: true, expandable: true,
        loadedChildren: false, loadingChildren: false,
        children: [], raw: v,
      });
    }
    setVariableTree(nodes);
    setVariableSourceFiles(result.sourceFiles || []);
  }

  // ── Variable Picker state ───────────────────────────────────────────────
  const [variablePickerOpen, setVariablePickerOpen] = useState(false);
  const [_variableSourceFiles, setVariableSourceFiles] = useState<string[]>([]);
  const [selectedSourceFile, setSelectedSourceFile] = useState<string>("all");
  const [variableTree, setVariableTree] = useState<VariableTreeNode[]>([]);
  const [variableTreeLoading, setVariableTreeLoading] = useState(false);
  const [variableTreeError, setVariableTreeError] = useState("");
  const [variableSearch, setVariableSearch] = useState("");
  const [expandedVariableIds, setExpandedVariableIds] = useState<Record<string, boolean>>({});
  const [selectedVariableNodeId, setSelectedVariableNodeId] = useState<string | null>(null);
  const [collapsedVariableFileGroups, setCollapsedVariableFileGroups] = useState<Record<string, boolean>>({});
  const [collapsedSourceDirs, setCollapsedSourceDirs] = useState<Record<string, boolean>>({});
  type VariableProviderMode = "merged" | "gdb" | "nm";
  const [variableProviderMode, setVariableProviderMode] = useState<VariableProviderMode>("merged");

  // ── Variable Picker auto-load (useEffect instead of render IIFE) ────
  const variablePickerAutoLoadKeyRef = useRef<string>("");
  useEffect(() => {
    if (!variablePickerOpen) { variablePickerAutoLoadKeyRef.current = ""; return; }
    if (!elfPath || variableTreeLoading || variableTree.length > 0) return;
    if (symbolLoadSource !== "none") return;
    const key = `${elfPath}|${gdbExePath}|${toolchainBinDir}`;
    if (variablePickerAutoLoadKeyRef.current === key) return;
    variablePickerAutoLoadKeyRef.current = key;
    void loadVariablesWithCache(false);
  }, [variablePickerOpen, elfPath, gdbExePath, toolchainBinDir, variableTreeLoading, variableTree.length, symbolLoadSource]);

  // ── ELF path change: clear stale variable tree ──────────────────────
  const lastElfPathForVariableTreeRef = useRef("");
  useEffect(() => {
    if (lastElfPathForVariableTreeRef.current === elfPath) return;
    lastElfPathForVariableTreeRef.current = elfPath;
    setVariableTree([]); setVariableSourceFiles([]); setSelectedSourceFile("all");
    setExpandedVariableIds({}); setSelectedVariableNodeId(null);
    setVariableTreeError(""); setSymbolLoadSource("none"); setSymbolLoadMessage("");
  }, [elfPath]);

  // ── Plot autofit listener ─────────────────────────────────────────────
  useEffect(() => {
    const handler = () => {
      setPlotXMode("auto_fit");
      setAutoScaleY(true);
      setChartYZoom(1);
      setChartVersion((v) => v + 1);
    };
    window.addEventListener("octolink-plot-autofit", handler);
    return () => window.removeEventListener("octolink-plot-autofit", handler);
  }, []);

  // ── Watch session tracking (for session-aware plot line breaks) ────────
  const [watchSessionId, setWatchSessionId] = useState(0);
  const watchSessionIdRef = useRef(0);
  useEffect(() => { watchSessionIdRef.current = watchSessionId; }, [watchSessionId]);
  function beginNewWatchSession() {
    setWatchSessionId((prev) => {
      const next = prev + 1;
      watchSessionIdRef.current = next;
      return next;
    });
  }

  // ── Watch Analytics helper ────────────────────────────────────────────
  interface WatchStats { count: number; min: number | null; max: number | null; mean: number | null; latest: number | null; delta: number | null; slopePerSec: number | null; ageMs: number | null; }
  function computeWatchStats(points: WatchSamplePoint[], windowMs?: number): WatchStats {
    const now = Date.now();
    const cutoff = windowMs ? now - windowMs : 0;
    const windowed = windowMs ? points.filter(p => p.t >= cutoff) : points;
    const count = windowed.length;
    if (count === 0) return { count: 0, min: null, max: null, mean: null, latest: null, delta: null, slopePerSec: null, ageMs: null };
    let min = Infinity, max = -Infinity, sum = 0;
    for (const p of windowed) {
      if (p.value < min) min = p.value;
      if (p.value > max) max = p.value;
      sum += p.value;
    }
    const latest = windowed[count - 1].value;
    const mean = sum / count;
    const delta = count >= 2 ? latest - windowed[0].value : null;
    const dt = count >= 2 ? (windowed[count - 1].t - windowed[0].t) / 1000 : 0;
    const slopePerSec = dt > 0 && delta !== null ? delta / dt : null;
    const ageMs = now - windowed[count - 1].t;
    return { count, min: min === Infinity ? null : min, max: max === -Infinity ? null : max, mean, latest, delta, slopePerSec, ageMs };
  }

  // ── Session System ────────────────────────────────────────────────────
  interface OctoLinkSession { schemaVersion: 1; name: string; startedAt: string; updatedAt: string; profileName: string; elfPath: string; markers: SessionMarker[]; watchVariables: { expression: string; valueType: string; visible: boolean }[]; layout: WorkspaceLayout; notes: string; }
  const [sessionName, setSessionName] = useState(() => `Session ${new Date().toLocaleDateString()}`);
  const [sessionNotes, setSessionNotes] = useState("");
  const [sessionStartedAt, setSessionStartedAt] = useState(() => new Date().toISOString());
  function buildSession(): OctoLinkSession {
    return { schemaVersion: 1, name: sessionName, startedAt: sessionStartedAt, updatedAt: new Date().toISOString(), profileName: currentProfileName, elfPath, markers: sessionMarkers, watchVariables: watchVars.map(v => ({ expression: v.expression, valueType: v.value_type, visible: chartVisibleIds[v.id] === true })), layout: workspaceLayout, notes: sessionNotes };
  }
  async function saveSession() {
    try {
      const session = buildSession();
      const defaultName = `${sanitizeFileName(sessionName)}.octosession.json`;
      const selectedPath = await save({ title: "Save Session", defaultPath: defaultName, filters: [{ name: "OctoLink Session", extensions: ["octosession.json"] }] }) as string | null;
      if (!selectedPath) return;
      await invoke("write_text_file", { path: selectedPath, contents: JSON.stringify(session, null, 2) });
      setProfileMessage({ type: "success", text: language === "zh" ? "会话已保存" : "Session saved" });
    } catch (e) { setProfileMessage({ type: "error", text: String(e) }); }
  }
  async function openSession() {
    try {
      const selectedPath = await open({ title: "Open Session", filters: [{ name: "OctoLink Session", extensions: ["octosession.json"] }] }) as string | null;
      if (!selectedPath) return;
      const contents = await invoke<string>("read_text_file", { path: selectedPath });
      const session = JSON.parse(contents) as OctoLinkSession;
      if (session.schemaVersion !== 1) { setProfileMessage({ type: "error", text: "Unsupported session version" }); return; }
      setSessionName(session.name);
      setSessionNotes(session.notes || "");
      setSessionStartedAt(session.startedAt);
      if (session.markers) setSessionMarkers(session.markers);
      if (session.layout) { setWorkspaceLayout(session.layout); wsLayoutRef.current = session.layout; }
      setProfileMessage({ type: "success", text: language === "zh" ? "会话已加载" : "Session loaded" });
    } catch (e) { setProfileMessage({ type: "error", text: String(e) }); }
  }
  function newSession() {
    const yn = window.confirm(language === "zh" ? "新建会话将清空 markers 和历史数据，继续？" : "New session will clear markers and history. Continue?");
    if (!yn) return;
    setSessionMarkers([]);
    watchHistoryRef.current = {};
    setChartVersion(v => v + 1);
    setSessionName(`Session ${new Date().toLocaleDateString()}`);
    setSessionNotes("");
    setSessionStartedAt(new Date().toISOString());
  }

  // ── Session Markers ────────────────────────────────────────────────────
  const [sessionMarkers, setSessionMarkers] = useState<SessionMarker[]>([]);

  function addSessionMarker(label: string) {
    const marker: SessionMarker = {
      id: `marker-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      t: Date.now(),
      label,
      sessionId: watchSessionIdRef.current,
    };
    setSessionMarkers((prev) => [...prev, marker]);
  }

  // ── Variable Picker resizable pane widths ───────────────────────────────
  const [pickerLeftWidth, setPickerLeftWidth] = useState<number>(() => {
    try { return Number(localStorage.getItem("octolink.pickerLeftWidth")) || 280; } catch { return 280; }
  });
  const [pickerRightWidth, setPickerRightWidth] = useState<number>(() => {
    try { return Number(localStorage.getItem("octolink.pickerRightWidth")) || 300; } catch { return 300; }
  });
  const pickerLeftRef = useRef(pickerLeftWidth);
  const pickerRightRef = useRef(pickerRightWidth);
  useEffect(() => { pickerLeftRef.current = pickerLeftWidth; }, [pickerLeftWidth]);
  useEffect(() => { pickerRightRef.current = pickerRightWidth; }, [pickerRightWidth]);

  const handlePickerResizerDown = useCallback((side: "left" | "right") => (e: React.PointerEvent) => {
    const resizer = e.currentTarget as HTMLElement;
    resizer.setPointerCapture(e.pointerId);
    resizer.classList.add("active");
    const startX = e.clientX;
    const startWidth = side === "left" ? pickerLeftRef.current : pickerRightRef.current;
    const minW = side === "left" ? 220 : 260;
    const maxW = 500;

    const onMove = (ev: PointerEvent) => {
      const delta = ev.clientX - startX;
      const newWidth = side === "left" ? startWidth + delta : startWidth - delta;
      const clamped = Math.max(minW, Math.min(maxW, Math.round(newWidth)));
      if (side === "left") {
        pickerLeftRef.current = clamped;
        setPickerLeftWidth(clamped);
      } else {
        pickerRightRef.current = clamped;
        setPickerRightWidth(clamped);
      }
    };

    const onUp = () => {
      resizer.classList.remove("active");
      resizer.removeEventListener("pointermove", onMove);
      resizer.removeEventListener("pointerup", onUp);
      resizer.removeEventListener("pointercancel", onUp);
      localStorage.setItem("octolink.pickerLeftWidth", String(pickerLeftRef.current));
      localStorage.setItem("octolink.pickerRightWidth", String(pickerRightRef.current));
    };

    resizer.addEventListener("pointermove", onMove);
    resizer.addEventListener("pointerup", onUp);
    resizer.addEventListener("pointercancel", onUp);
  }, []);

  // ── Workspace resizable layout ──────────────────────────────────────────
  interface WorkspaceLayout { leftWidth: number; rightWidth: number; consoleHeight: number; }
  const DEFAULT_WORKSPACE_LAYOUT: WorkspaceLayout = { leftWidth: 300, rightWidth: 320, consoleHeight: 180 };
  const [workspaceLayout, setWorkspaceLayout] = useState<WorkspaceLayout>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("octolink.workspaceLayout") || "");
      if (saved && typeof saved.leftWidth === "number" && typeof saved.rightWidth === "number" && typeof saved.consoleHeight === "number") return saved;
    } catch {}
    return DEFAULT_WORKSPACE_LAYOUT;
  });
  const wsLayoutRef = useRef(workspaceLayout);
  useEffect(() => { wsLayoutRef.current = workspaceLayout; }, [workspaceLayout]);
  useEffect(() => {
    localStorage.setItem("octolink.workspaceLayout", JSON.stringify(workspaceLayout));
  }, [workspaceLayout]);
  function resetWorkspaceLayout() {
    setWorkspaceLayout(DEFAULT_WORKSPACE_LAYOUT);
    wsLayoutRef.current = DEFAULT_WORKSPACE_LAYOUT;
  }

  // ── Layout Presets ─────────────────────────────────────────────────────
  const LAYOUT_PRESETS: Record<string, WorkspaceLayout> = {
    balanced: { leftWidth: 300, rightWidth: 320, consoleHeight: 180 },
    plot_focus: { leftWidth: 260, rightWidth: 280, consoleHeight: 90 },
    watch_focus: { leftWidth: 260, rightWidth: 430, consoleHeight: 140 },
    console_focus: { leftWidth: 300, rightWidth: 300, consoleHeight: 320 },
    variable_work: { leftWidth: 360, rightWidth: 380, consoleHeight: 120 },
  };
  type LayoutPreset = keyof typeof LAYOUT_PRESETS;
  function applyLayoutPreset(preset: LayoutPreset) {
    const layout = LAYOUT_PRESETS[preset];
    if (layout) {
      setWorkspaceLayout(layout);
      wsLayoutRef.current = layout;
    }
  }

  const handleWsResizerDown = useCallback((target: "left" | "right" | "console") => (e: React.PointerEvent) => {
    const resizer = e.currentTarget as HTMLElement;
    resizer.setPointerCapture(e.pointerId);
    resizer.classList.add("active");
    document.body.classList.add("octolink-resizing");
    const startX = e.clientX;
    const startY = e.clientY;
    const startLayout = { ...wsLayoutRef.current };

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      const next = { ...wsLayoutRef.current };
      if (target === "left") {
        next.leftWidth = Math.max(240, Math.min(460, Math.round(startLayout.leftWidth + dx)));
      } else if (target === "right") {
        next.rightWidth = Math.max(260, Math.min(520, Math.round(startLayout.rightWidth - dx)));
      } else if (target === "console") {
        next.consoleHeight = Math.max(80, Math.min(360, Math.round(startLayout.consoleHeight - dy)));
      }
      wsLayoutRef.current = next;
      setWorkspaceLayout(next);
    };

    const onUp = () => {
      resizer.classList.remove("active");
      document.body.classList.remove("octolink-resizing");
      resizer.removeEventListener("pointermove", onMove);
      resizer.removeEventListener("pointerup", onUp);
      resizer.removeEventListener("pointercancel", onUp);
      localStorage.setItem("octolink.workspaceLayout", JSON.stringify(wsLayoutRef.current));
    };

    resizer.addEventListener("pointermove", onMove);
    resizer.addEventListener("pointerup", onUp);
    resizer.addEventListener("pointercancel", onUp);
  }, []);

  // ── Command Palette state ────────────────────────────────────────────────
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [commandQuery, setCommandQuery] = useState("");
  const [commandSelectedIdx, setCommandSelectedIdx] = useState(0);

  // ── Agent Bridge state ───────────────────────────────────────────────────
  const [agentBridgeOpen, setAgentBridgeOpen] = useState(false);
  const [agentBridgeEnabled, setAgentBridgeEnabled] = useState(() => {
    return localStorage.getItem("octolink.agentBridgeEnabled") === "true";
  });
  const [agentSnapshotPath, setAgentSnapshotPath] = useState(() => {
    return localStorage.getItem("octolink.agentSnapshotPath") || "";
  });
  const [agentSnapshotIntervalMs, setAgentSnapshotIntervalMs] = useState(() => {
    return Number(localStorage.getItem("octolink.agentSnapshotIntervalMs") || "1000");
  });
  const [agentLastWriteMs, setAgentLastWriteMs] = useState<number | null>(null);
  const [agentBridgeError, setAgentBridgeError] = useState("");
  useEffect(() => { localStorage.setItem("octolink.agentBridgeEnabled", String(agentBridgeEnabled)); }, [agentBridgeEnabled]);
  useEffect(() => { localStorage.setItem("octolink.agentSnapshotPath", agentSnapshotPath); }, [agentSnapshotPath]);
  useEffect(() => { localStorage.setItem("octolink.agentSnapshotIntervalMs", String(agentSnapshotIntervalMs)); }, [agentSnapshotIntervalMs]);

  // ── Debug Snapshot state ─────────────────────────────────────────────────
  const [debugSnapshotOpen, setDebugSnapshotOpen] = useState(false);
  const [debugSnapshotTab, setDebugSnapshotTab] = useState<"json" | "prompt" | "errors" | "watch">("json");

  // ── Watch Group state ────────────────────────────────────────────────────
  type WatchGroupMode = "flat" | "prefix";
  const [watchGroupMode, setWatchGroupMode] = useState<WatchGroupMode>(() => {
    return (localStorage.getItem("octolink.watchGroupMode") as WatchGroupMode) || "prefix";
  });
  const [collapsedWatchGroups, setCollapsedWatchGroups] = useState<Record<string, boolean>>({});
  useEffect(() => { localStorage.setItem("octolink.watchGroupMode", watchGroupMode); }, [watchGroupMode]);

  // ── UI collapse state ───────────────────────────────────────────────────
  const [showLogs, setShowLogs] = useState(false);
  const [logTab, setLogTab] = useState<LogTab>("gdb");
  const [autoScrollLogs, setAutoScrollLogs] = useState(false);
  const [showVerboseLogs, setShowVerboseLogs] = useState(false);
  const [selectedWatchId, setSelectedWatchId] = useState<string | null>(null);

  // ── Serial / Stream state ─────────────────────────────────────────────
  const [serialPorts, setSerialPorts] = useState<SerialPortInfo[]>([]);
  const [serialStatus, setSerialStatus] = useState<SerialStatus>({ open: false, rxBytes: 0, txBytes: 0, message: "Serial closed" });
  const [serialPortName, setSerialPortName] = useState("");
  const [serialBaudRate, setSerialBaudRate] = useState(921600);
  const [serialDataBits, setSerialDataBits] = useState(8);
  const [serialStopBits, setSerialStopBits] = useState(1);
  const [serialParity, setSerialParity] = useState("none");
  const [serialFlowControl, setSerialFlowControl] = useState("none");
  const [serialDecoderMode, setSerialDecoderMode] = useState<StreamDecoderMode>("raw");
  const [serialTerminalLines, setSerialTerminalLines] = useState<SerialTerminalLine[]>([]);
  const [serialTerminalPaused, setSerialTerminalPaused] = useState(false);
  const [serialTerminalAutoScroll, setSerialTerminalAutoScroll] = useState(true);
  const [serialTerminalViewMode, setSerialTerminalViewMode] = useState<"text"|"hex"|"mixed">("text");
  const [serialShowTimestamp, setSerialShowTimestamp] = useState(false);
  const [serialTxInput, setSerialTxInput] = useState("");
  const [serialTxMode, setSerialTxMode] = useState<"text"|"hex">("text");
  const [serialAppendNewline, setSerialAppendNewline] = useState<"none"|"lf"|"crlf">("crlf");
  const [streamVariables, setStreamVariables] = useState<Record<string, StreamVariable>>({});
  const streamLatestRef = useRef<Record<string, StreamVariable>>({});
  const [_streamDataVersion, setStreamDataVersion] = useState(0);
  // Auto-save workspace snapshot to localStorage
  const cacheSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!workspaceDirty) return;
    if (cacheSaveTimerRef.current) clearTimeout(cacheSaveTimerRef.current);
    cacheSaveTimerRef.current = setTimeout(() => {
      try {
        const ws = buildWorkspaceFromState();
        localStorage.setItem("octolink.lastWorkspaceSnapshot", JSON.stringify({ ws, path: currentWorkspacePath, updatedAt: new Date().toISOString() }));
      } catch {}
    }, 500);
    return () => { if (cacheSaveTimerRef.current) clearTimeout(cacheSaveTimerRef.current); };
  }, [workspaceDirty, dashboardCanvas, watchVars, streamVariables, _streamDataVersion, symbolLoadSource, symbolLoadMessage, symbolCacheStats, symbolTypeCache, selectedSourceFile, variableSearch, expandedVariableIds, selectedVariableNodeId, collapsedVariableFileGroups, collapsedSourceDirs, symbolSearch, includeFunctions, symbolTypeFilter, recentWatchExpressions, recentAddedExpressions, plotXZoom]);
  const serialDecodeBufferRef = useRef<number[]>([]);
  const serialLineBufferRef = useRef<string>("");
  const serialAutoOpenedRef = useRef(false);
  const serialDecoderModeRef = useRef<StreamDecoderMode>("raw");
  serialDecoderModeRef.current = serialDecoderMode;
  const serialTerminalPausedRef = useRef(false);
  serialTerminalPausedRef.current = serialTerminalPaused;
  const streamHistoryRef = useRef<Record<string, StreamSamplePoint[]>>({});
  const MAX_TERMINAL_LINES = 2000;
  // Serial RX UI batching refs (v0.9 performance patch)
  const serialTerminalQueueRef = useRef<SerialTerminalLine[]>([]);
  const serialRxBytesPendingRef = useRef(0);
  const streamDirtyRef = useRef(false);
  const serialUiFlushTimerRef = useRef<number | null>(null);
  const lastSerialUiFlushRef = useRef(0);
  const SERIAL_UI_FLUSH_MS = 50; // 20 FPS
  const MAX_TERMINAL_APPEND_PER_FLUSH = 60;
  // Data Sources panel
  type DataSourceFilter = "all" | "gdb" | "stream";
  const [dataSourceFilter, setDataSourceFilter] = useState<DataSourceFilter>("all");
  const [dataSourceSearch, setDataSourceSearch] = useState("");
  const [editingStreamNameKey, setEditingStreamNameKey] = useState<string | null>(null);
  function renameStreamVariable(key: string, displayName: string) {
    const name = displayName.trim();
    if (!name) return;
    const existing = streamLatestRef.current[key];
    if (!existing) return;
    streamLatestRef.current = { ...streamLatestRef.current, [key]: { ...existing, displayName: name } };
    setStreamVariables(streamLatestRef.current);
    setWorkspaceDirty(true);
  }
  const DEFAULT_MAX_RETAINED_PLOT_POINTS = 50000;
  const [chartMaxPoints, setChartMaxPoints] = useState(() => {
    const saved = Number(localStorage.getItem("octolink.chartMaxPoints"));
    return Number.isFinite(saved) && saved >= 1000 ? saved : DEFAULT_MAX_RETAINED_PLOT_POINTS;
  });
  useEffect(() => { localStorage.setItem("octolink.chartMaxPoints", String(chartMaxPoints)); }, [chartMaxPoints]);
  const MAX_STREAM_HISTORY = chartMaxPoints;

  // ── Chart / History state ─────────────────────────────────────────────
  const watchHistoryRef = useRef<WatchHistoryMap>({});
  const [chartVisibleIds, setChartVisibleIds] = useState<Record<string, boolean>>({});
  const [plotChannelConfig, setPlotChannelConfig] = useState<Record<string, PlotChannelConfig>>({});
  const chartVisibleIdsRef=useRef<Record<string,boolean>>({});useEffect(()=>{chartVisibleIdsRef.current=chartVisibleIds;},[chartVisibleIds]);
  const plotChannelConfigRef=useRef<Record<string,PlotChannelConfig>>({});useEffect(()=>{plotChannelConfigRef.current=plotChannelConfig;},[plotChannelConfig]);
  const [chartWindowSec, setChartWindowSec] = useState(10);
  const [chartVersion, setChartVersion] = useState(0);
  useEffect(() => { setChartVersion((v) => v + 1); }, [appTheme]);
  const [autoScaleY, setAutoScaleY] = useState(true);
  const lastChartUpdateRef = useRef(0);
  const chartPendingRef = useRef(false);

  // ── Dirty tracking ─────────────────────────────────────────────────────
  useEffect(() => {
    if (!profileInitializedRef.current) return;
    if (applyingProfileRef.current || applyingWorkspaceRef.current) return;
    setProfileDirty(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [elfPath, gdbExePath, toolchainBinDir, ocdMode, ocdExePath, ocdScriptsDir, ocdCfgFile,
    interfaceCfg, targetCfg, adapterSpeed, ocdExtraCommands, disableTelnetTcl, deviceProfile,
    watchMode, watchInterval, chartWindowSec, chartYZoom, autoScaleY, plotYScaleMode, plotXMode, language, showLogs, logTab]);

  useEffect(() => {
    if (!profileInitializedRef.current) return;
    if (applyingProfileRef.current || applyingWorkspaceRef.current) return;
    setProfileDirty(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watchVars.length, chartVisibleIds, plotChannelConfig]);

  useEffect(() => {
    profileInitializedRef.current = true;
  }, []);

  // ── Startup restore (profile) ──────────────────────────────────────────
  useEffect(() => {
    async function restoreProfile() {
      if (workspaceLoadedRef.current) return; // workspace already loaded, skip profile
      const savedPath = localStorage.getItem("octolink.currentProfilePath");
      if (savedPath) {
        try {
          const contents = await invoke<string>("read_text_file", { path: savedPath });
          const parsed = JSON.parse(contents);
          const profile = validateProfile(parsed);
          applyProfile(profile);
          setCurrentProfilePath(savedPath);
          setCurrentProfileName(profile.name);
          addRecentProfile(savedPath, profile.name);
          setProfileDirty(false);
        } catch {
          setProfileMessage({ type: "error", text: `${t.profileLoadError}: ${savedPath}` });
          setCurrentProfilePath(null);
        }
      }
    }
    restoreProfile();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── DevTools state ──────────────────────────────────────────────────────
  const [status, setStatus] = useState<BackendStatus | null>(null);
  const [tools, setTools] = useState<ToolStatus[]>([]);
  const [miCommand, setMiCommand] = useState('-interpreter-exec console "info registers"');
  const [expression, setExpression] = useState("uwTick");
  const [evalLoading, setEvalLoading] = useState(false);
  const [evalResult, setEvalResult] = useState<EvaluateExpressionResult | null>(null);
  const [memBytesResult, setMemBytesResult] = useState<ReadMemoryBytesResult | null>(null);
  const [monitorResult, setMonitorResult] = useState<OpenOcdMonitorResult | null>(null);
  const [evalError, setEvalError] = useState("");
  const [runBeforeHaltMs, setRunBeforeHaltMs] = useState(100);
  const [skippedPolls, setSkippedPolls] = useState(0);

  const OCD_NOISE_PATTERNS = [
    "accepting 'telnet' connection", "dropped 'telnet' connection",
    "error during read: Bad file descriptor", "accepting 'tcl' connection",
    "dropped 'tcl' connection", "attempted 'gdb' connection rejected",
    "rejected 'gdb' connection",
  ];

  // ── Effects ─────────────────────────────────────────────────────────────

  useEffect(() => {
    if (applyingWorkspaceRef.current) return;
    localStorage.setItem("octolink.elfPath", elfPath);
  }, [elfPath]);

  useEffect(() => {
    invoke<OpenOcdPreset[]>("get_openocd_presets").then(setPresets).catch(() => {});
  }, []);

  useEffect(() => {
    const unlisten = listen<OpenOcdLogEvent>("openocd-log", (event) => {
      const { stream, line } = event.payload;
      if (!showVerboseLogs) {
        const lower = line.toLowerCase();
        if (OCD_NOISE_PATTERNS.some((p) => lower.includes(p))) return;
      }
      setOcdLogs((prev) => [...prev, `[${stream}] ${line}`].slice(-MAX_LOG_LINES));
    });
    return () => { unlisten.then((fn) => fn()); };
  }, [showVerboseLogs]);

  const lastOcdRefresh = useRef(0);
  useEffect(() => {
    const unlisten = listen("openocd-status-updated", () => {
      const now = Date.now();
      if (now - lastOcdRefresh.current < 500) return;
      lastOcdRefresh.current = now;
      invoke<OpenOcdStatus>("get_openocd_status").then(setOcdStatus).catch(() => {});
    });
    return () => { unlisten.then((fn) => fn()); };
  }, []);

  useEffect(() => {
    const unlisten = listen<GdbLogEvent>("gdb-log", (event) => {
      const { stream, line } = event.payload;
      setGdbLogs((prev) => [...prev, `[${stream}] ${line}`].slice(-MAX_LOG_LINES));
    });
    return () => { unlisten.then((fn) => fn()); };
  }, []);

  useEffect(() => {
    if (autoScrollLogs) ocdLogEndRef.current?.scrollIntoView({ behavior: "auto" });
  }, [ocdLogs, autoScrollLogs]);

  useEffect(() => {
    if (autoScrollLogs) gdbLogEndRef.current?.scrollIntoView({ behavior: "auto" });
  }, [gdbLogs, autoScrollLogs]);

  useEffect(() => {
    return () => { if (intervalRef.current) clearInterval(intervalRef.current); };
  }, []);

  // ── Helpers ─────────────────────────────────────────────────────────────

  function buildOpenOcdConfig(): OpenOcdConfig {
    if (ocdMode === "custom") {
      return {
        mode: "custom",
        executablePath: ocdExePath || null,
        scriptsDir: ocdScriptsDir || null,
        cfgFiles: ocdCfgFile.trim() ? [ocdCfgFile.trim()] : null,
        commands: ocdExtraCommands.trim()
          ? ocdExtraCommands.split("\n").map((l) => l.trim()).filter(Boolean)
          : null,
        disableTelnetTcl,
      };
    }
    return {
      mode: "split",
      interfaceCfg: interfaceCfg || null,
      targetCfg: targetCfg || null,
      adapterSpeed: parseInt(adapterSpeed, 10) || 10000,
      disableTelnetTcl,
    };
  }

  function previewCommand(): string {
    const cfg = buildOpenOcdConfig();
    const exe = cfg.executablePath || "openocd";
    const parts: string[] = [exe];
    if (cfg.scriptsDir) parts.push(`-s ${cfg.scriptsDir}`);
    if (cfg.mode === "custom" && cfg.cfgFiles) {
      cfg.cfgFiles.forEach((f) => parts.push(`-f ${f}`));
    } else {
      if (cfg.interfaceCfg) parts.push(`-f interface/${cfg.interfaceCfg}`);
      if (cfg.targetCfg) parts.push(`-f target/${cfg.targetCfg}`);
    }
    if (cfg.adapterSpeed) parts.push(`-c "adapter speed ${cfg.adapterSpeed}"`);
    if (cfg.commands) cfg.commands.forEach((c) => parts.push(`-c "${c}"`));
    if (cfg.disableTelnetTcl) parts.push(`-c "tcl_port disabled; telnet_port disabled"`);
    return parts.join(" ");
  }

  function toHex(value: string | null | undefined): string | null {
    if (!value) return null;
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0) return null;
    return "0x" + Math.floor(n).toString(16).toUpperCase();
  }

  function parseWatchNumericValue(value: string | null | undefined): number | null {
    if (value == null) return null;
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (trimmed.startsWith("0x") || trimmed.startsWith("0X")) {
      const n = parseInt(trimmed, 16);
      return Number.isFinite(n) ? n : null;
    }
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }

  function scheduleChartUpdate() {
    if (chartPendingRef.current) return;
    const now = Date.now();
    const elapsed = now - lastChartUpdateRef.current;
    if (elapsed >= 100) {
      lastChartUpdateRef.current = now;
      setChartVersion((v) => v + 1);
    } else {
      chartPendingRef.current = true;
      setTimeout(() => {
        chartPendingRef.current = false;
        lastChartUpdateRef.current = Date.now();
        setChartVersion((v) => v + 1);
      }, 100 - elapsed);
    }
  }

  function appendWatchSample(id: string, rawValue: string) {
    const n = parseWatchNumericValue(rawValue);
    if (n == null) return;
    const now = Date.now();
    const list = watchHistoryRef.current[id] ?? [];
    list.push({ t: now, value: n, raw: rawValue, sessionId: watchSessionIdRef.current });
    // Trim by max points only (no time-based trimming)
    if (list.length > chartMaxPoints) {
      list.splice(0, list.length - chartMaxPoints);
    }
    watchHistoryRef.current[id] = list;
    scheduleChartUpdate();
  }

  // ── OpenOCD handlers ────────────────────────────────────────────────────

  async function startOpenOcd() {
    setOcdLoading(true);
    setOcdError("");
    try {
      const result = await startOpenOcdInner();
      setOcdStatus(result);
    } catch (e) { setOcdError(String(e)); } finally { setOcdLoading(false); }
  }

  async function stopOpenOcd() {
    setOcdLoading(true);
    setOcdError("");
    try {
      const result = await invoke<OpenOcdStatus>("stop_openocd");
      setOcdStatus(result);
    } catch (e) { setOcdError(String(e)); } finally { setOcdLoading(false); }
  }

  async function killAllOpenOcd() {
    if (!window.confirm("Kill ALL openocd.exe processes on this computer?")) return;
    setOcdLoading(true);
    try {
      await invoke<string>("kill_all_openocd_processes");
      const r = await invoke<OpenOcdStatus>("get_openocd_status");
      setOcdStatus(r);
    } catch (e) { setOcdError(String(e)); } finally { setOcdLoading(false); }
  }

  // ── Inner helpers (no UI state) ───────────────────────────────────────────

  async function startOpenOcdInner(): Promise<OpenOcdStatus> {
    return await invoke<OpenOcdStatus>("start_openocd", { config: buildOpenOcdConfig() });
  }
  async function startGdbInner(): Promise<GdbStatus> {
    return await invoke<GdbStatus>("start_gdb", { config: { elf_path: elfPath || null, gdb_path: gdbExePath || null } });
  }
  async function connectGdbInner(): Promise<ConnectGdbResult> {
    return await invoke<ConnectGdbResult>("connect_gdb_to_openocd");
  }
  async function waitForOpenOcdReady(maxWaitMs = 6000): Promise<OpenOcdStatus> {
    const deadline = Date.now() + maxWaitMs;
    let status = await invoke<OpenOcdStatus>("get_openocd_status");
    while (!status.gdb_server_ready && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 400));
      status = await invoke<OpenOcdStatus>("get_openocd_status");
    }
    return status;
  }

  // ── Connect to Device ────────────────────────────────────────────────────

  async function connectToDevice() {
    setConnectLoading(true);
    setConnectError("");
    try {
      // Step 1: OpenOCD
      setConnectStep(t.startingOcd);
      let ocd = ocdStatus;
      if (!ocd.running || !ocd.gdb_server_ready) {
        ocd = await startOpenOcdInner();
        setOcdStatus(ocd);
        ocd = await waitForOpenOcdReady();
        setOcdStatus(ocd);
      }
      if (!ocd.gdb_server_ready) throw new Error("OpenOCD GDB server is not ready");

      // Step 2: GDB
      setConnectStep(t.startingGdb);
      let gdb = gdbStatus;
      if (!gdb.running) {
        gdb = await startGdbInner();
        setGdbStatus(gdb);
      }

      // Step 3: Connect
      setConnectStep(t.connectingGdb);
      if (!gdb.connected_to_target) {
        const result = await connectGdbInner();
        setGdbStatus(result.status);
        if (!result.success) throw new Error(result.message);
      }

      setConnectStep(t.connected);
    } catch (e) {
      setConnectError(String(e));
    } finally {
      setConnectLoading(false);
    }
  }

  // ── Disconnect ───────────────────────────────────────────────────────────

  async function disconnectDevice() {
    setDisconnectLoading(true);
    setConnectError("");
    setConnectStep("");
    stopWatchPolling();
    try { await invoke<GdbStatus>("stop_gdb"); } catch { /* ignore */ }
    try { await invoke<OpenOcdStatus>("stop_openocd"); } catch { /* ignore */ }
    setGdbStatus({ running: false, pid: null, elf_path: null, connected_to_target: false, target_state: "unknown", last_stop_reason: null, last_exit_code: null, message: "GDB is not running" });
    setOcdStatus((prev) => ({ ...prev, running: false, gdb_server_ready: false, target_ready: false }));
    setDisconnectLoading(false);
  }

  // ── GDB handlers ────────────────────────────────────────────────────────

  async function startGdb() {
    setGdbLoading(true);
    setGdbError("");
    try {
      const result = await startGdbInner();
      setGdbStatus(result);
    } catch (e) { setGdbError(String(e)); } finally { setGdbLoading(false); }
  }

  async function stopGdb() {
    setGdbLoading(true);
    setGdbError("");
    try {
      const result = await invoke<GdbStatus>("stop_gdb");
      setGdbStatus(result);
    } catch (e) { setGdbError(String(e)); } finally { setGdbLoading(false); }
  }

  async function connectToOpenOcd() {
    setGdbError("");
    if (!ocdStatus.gdb_server_ready) {
      if (!window.confirm("OpenOCD has not reported GDB server ready. Continue?")) return;
    }
    try {
      const result = await connectGdbInner();
      setGdbStatus(result.status);
      if (!result.success) setGdbError(result.message);
    } catch (e) {
      setGdbStatus((prev) => ({ ...prev, connected_to_target: false }));
      setGdbError(String(e));
    }
  }

  async function refreshGdbStatus() {
    try { setGdbStatus(await invoke<GdbStatus>("get_gdb_status")); } catch (e) { setGdbError(String(e)); }
  }

  // ── Target controls ─────────────────────────────────────────────────────

  async function continueTarget() {
    setGdbError("");
    try { await invoke<GdbCommandResult>("continue_target"); setGdbStatus((p) => ({ ...p, target_state: "running" })); }
    catch (e) { setGdbError(String(e)); }
  }

  async function interruptTarget() {
    setGdbError("");
    try { await invoke<GdbCommandResult>("interrupt_target"); refreshGdbStatus(); }
    catch (e) { setGdbError(String(e)); }
  }

  async function resetHaltTarget() {
    setGdbError("");
    try { await invoke<GdbCommandResult>("reset_halt_target"); setGdbStatus((p) => ({ ...p, target_state: "stopped" })); }
    catch (e) { setGdbError(String(e)); }
  }

  async function resetRunTarget() {
    setGdbError("");
    try { await invoke<GdbCommandResult>("reset_run_target"); setGdbStatus((p) => ({ ...p, target_state: "running" })); }
    catch (e) { setGdbError(String(e)); }
  }

  // ── Display Poll watch ──────────────────────────────────────────────────

  async function configureDisplayWatch() {
    const enabled = watchVars.filter((v) => v.enabled);
    if (enabled.length === 0) { setWatchError("No enabled watches to configure."); return; }
    setWatchError("");
    try {
      const result = await invoke<DisplayWatchConfigResult>("configure_gdb_display_watch", {
        request: { expressions: enabled.map((v) => v.expression) },
      });
      if (result.success) displayMapRef.current = result.displayMap;
      else setWatchError(result.error ?? "Failed to configure display watch");
    } catch (e) { setWatchError(String(e)); }
  }

  async function doGdbDisplayPoll() {
    if (pollingRef.current) return;
    pollingRef.current = true;
    const pollStart = Date.now();
    try {
      const result = await invoke<DisplayPollResult>("poll_gdb_display", { request: { timeoutMs: 500 } });
      if (result.values.length > 0) {
        // Append to history for each successful numeric value
        for (const pv of result.values) {
          if (pv.success && pv.value != null) {
            const wv = watchVars.find((v) => v.expression === pv.expression);
            if (wv) appendWatchSample(wv.id, pv.value);
          }
        }
        setWatchVars((prev) =>
          prev.map((v) => {
            const pv = result.values.find((p) => p.expression === v.expression);
            if (!pv) return v;
            return {
              ...v,
              value: pv.success ? (pv.value ?? null) : v.value,
              error: pv.success ? null : (pv.error ?? null),
              last_error: pv.success ? null : (pv.error ?? null),
              raw_response: pv.rawLine,
              last_update_ms: pv.timestampMs,
              success_count: v.success_count + (pv.success ? 1 : 0),
              error_count: v.error_count + (pv.success ? 0 : 1),
              stale: false,
            };
          })
        );
      }
      setLastPollStatus(result.error ? "error" : "ok");
      setLastPollElapsed(result.elapsedMs);
    } catch {
      setLastPollStatus("error");
      setLastPollElapsed(Date.now() - pollStart);
    } finally {
      pollingRef.current = false;
    }
  }

  // ── Generic watch poll (for old modes) ──────────────────────────────────

  async function doWatchPoll() {
    if (watchMode === "gdb_display_poll") return doGdbDisplayPoll();
    if (pollingRef.current) { setSkippedPolls((c) => c + 1); return; }
    pollingRef.current = true;
    const pollStart = Date.now();
    try {
      const enabled = watchVars.filter((v) => v.enabled);
      if (enabled.length === 0) return;
      const result = await invoke<WatchPollResult>("watch_poll", {
        request: {
          expressions: enabled.map((v) => v.expression),
          timeout_ms: 500,
          mode: watchMode,
          run_before_halt_ms: runBeforeHaltMs,
        },
      });
      if (result.batch && !result.error) {
        setWatchVars((prev) =>
          prev.map((v) => {
            const r = result.batch!.results.find((r) => r.expression === v.expression);
            if (!r) return v;
            return {
              ...v,
              value: r.success ? r.value : v.value,
              error: r.success ? null : r.error,
              last_error: r.success ? null : r.error,
              raw_response: r.raw_response,
              last_update_ms: r.timestamp_ms,
              success_count: v.success_count + (r.success ? 1 : 0),
              error_count: v.error_count + (r.success ? 0 : 1),
              stale: false,
            };
          })
        );
      } else if (result.error) {
        setWatchVars((prev) =>
          prev.map((v) => (v.enabled ? { ...v, stale: true, last_error: result.error ?? v.last_error } : v))
        );
      }
      setWatchPollInfo({
        targetBefore: result.target_state_before,
        targetAfter: result.target_state_after,
        resumed: result.resumed,
        warning: result.warning ?? null,
        error: result.error ?? null,
        steps: result.steps,
      });
      setLastPollStatus(result.error ? "error" : result.warning ? "warn" : "ok");
      setLastPollElapsed(result.elapsed_ms);
      refreshGdbStatus();
    } catch (e) {
      const msg = String(e);
      if (msg.includes("Watch poll is already running")) {
        setSkippedPolls((c) => c + 1);
        setLastPollStatus("skipped");
      } else { setLastPollStatus("error"); }
      setLastPollElapsed(Date.now() - pollStart);
    } finally { pollingRef.current = false; }
  }

  async function startWatchPolling() {
    if (intervalRef.current) return;
    let effectiveInterval = watchInterval;
    if (watchMode === "gdb_display_poll" && watchInterval < 100) {
      effectiveInterval = 100; setWatchInterval(100);
    }
    if ((watchMode === "sample_running" || watchMode === "openocd_memory_sample") && watchInterval < 3000) {
      effectiveInterval = 3000; setWatchInterval(3000);
    }
    if (watchMode === "gdb_display_poll") await configureDisplayWatch();
    beginNewWatchSession();
    setWatchRunning(true);
    setSkippedPolls(0);
    setLastPollStatus("");
    setLastPollElapsed(null);
    intervalRef.current = setInterval(doWatchPoll, effectiveInterval);
  }

  function stopWatchPolling() {
    if (intervalRef.current) { clearInterval(intervalRef.current); intervalRef.current = null; }
    setWatchRunning(false);
  }

  // ── Plot channel config helpers ─────────────────────────────────────────

  function getPlotConfigForVar(v: WatchVariable, index: number): PlotChannelConfig {
    const cfg = plotChannelConfig[v.id];
    if (cfg) return cfg;
    return {
      visible: chartVisibleIds[v.id] === true,
      color: CHART_COLORS[index % CHART_COLORS.length],
      lineWidth: 1.5,
      yMode: "auto",
      yScale: 1,
    };
  }

  function updatePlotChannelConfig(id: string, patch: Partial<PlotChannelConfig>) {
    setPlotChannelConfig((prev) => {
      const existing = prev[id] ?? {
        visible: chartVisibleIds[id] === true,
        color: CHART_COLORS[0],
        lineWidth: 1.5,
        yMode: "auto" as const,
        yScale: 1,
      };
      return { ...prev, [id]: { ...existing, ...patch } };
    });
    if (patch.visible !== undefined) {
      setChartVisibleIds((prev) => ({ ...prev, [id]: patch.visible! }));
    }
    setChartVersion((v) => v + 1);
  }

  function resetPlotChannelConfig(id: string, index: number) {
    const defaults: PlotChannelConfig = {
      visible: true,
      color: CHART_COLORS[index % CHART_COLORS.length],
      lineWidth: 1.5,
      yMode: "auto",
      yScale: 1,
    };
    setPlotChannelConfig((prev) => ({ ...prev, [id]: defaults }));
    setChartVisibleIds((prev) => ({ ...prev, [id]: true }));
    setChartVersion((v) => v + 1);
  }

  function setVariablesPlotVisible(ids: string[], visible: boolean) {
    if (ids.length === 0) return;
    setChartVisibleIds((prev) => {
      const next = { ...prev };
      for (const id of ids) next[id] = visible;
      return next;
    });
    setPlotChannelConfig((prev) => {
      const next = { ...prev };
      for (const id of ids) {
        const idx = watchVars.findIndex((v) => v.id === id);
        const existing = next[id];
        next[id] = {
          visible,
          color: existing?.color ?? CHART_COLORS[Math.max(0, idx) % CHART_COLORS.length],
          lineWidth: existing?.lineWidth ?? 1.5,
          yMode: existing?.yMode ?? "auto",
          yMin: existing?.yMin,
          yMax: existing?.yMax,
          yScale: existing?.yScale ?? 1,
        };
      }
      return next;
    });
    setChartVersion((v) => v + 1);
  }

  function setGroupPlotVisible(vars: WatchVariable[], visible: boolean) {
    setVariablesPlotVisible(vars.map((v) => v.id), visible);
  }

  function setAllVariablesVisible(visible: boolean) {
    setVariablesPlotVisible(watchVars.map((v) => v.id), visible);
  }

  function clearAllWatchValues() {
    watchHistoryRef.current = {};
    setWatchVars((prev) =>
      prev.map((v) => ({
        ...v,
        value: null,
        error: null,
        raw_response: "",
        last_update_ms: null,
        success_count: 0,
        error_count: 0,
        stale: false,
        last_error: null,
      }))
    );
    setChartVersion((v) => v + 1);
  }

  async function copyVariableName(expression: string) {
    try {
      await navigator.clipboard.writeText(expression);
      setProfileMessage({ type: "success", text: `${t.copied}: ${expression}` });
    } catch {
      setProfileMessage({ type: "error", text: "Failed to copy" });
    }
  }

  // ── Watch CRUD ──────────────────────────────────────────────────────────

  function addWatchExpression(expression: string, valueTypeOverride?: WatchVariable["value_type"], options?: { plotVisible?: boolean }) {
    const expr = expression.trim();
    if (!expr) return;
    if (watchVars.some((v) => v.expression === expr)) {
      // Already exists, select it
      const existing = watchVars.find((v) => v.expression === expr);
      if (existing) setSelectedWatchId(existing.id);
      setProfileMessage({ type: "info", text: `${t.alreadyAdded}: ${expr}` });
      return;
    }
    const newId = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const idx = watchVars.length;
    const rawType = valueTypeOverride || valueType;
    // Resolve "auto" to u32 as fallback (caller should resolve auto before calling)
    const vType: WatchVariable["value_type"] = rawType === "auto" ? "u32" : rawType;
    const plotVisible = options?.plotVisible ?? true;
    setWatchVars((prev) => [
      ...prev,
      {
        id: newId,
        expression: expr, enabled: true, value_type: vType,
        success_count: 0, error_count: 0,
      },
    ]);
    setChartVisibleIds((prev) => ({ ...prev, [newId]: plotVisible }));
    setPlotChannelConfig((prev) => ({
      ...prev,
      [newId]: {
        visible: plotVisible,
        color: CHART_COLORS[idx % CHART_COLORS.length],
        lineWidth: 1.5,
        yMode: "auto",
        yScale: 1,
      },
    }));
    setSelectedWatchId(newId);
    addRecentWatchExpression(expr);
    setProfileDirty(true);
  }

  async function addWatch() {
    const expr = watchInput.trim();
    if (!expr) return;

    if (valueType === "auto") {
      // Try unified type query (cache → offline → runtime)
      const info = await querySymbolType(expr, false, { silent: true });
      if (info && info.success && info.valueTypeHint) {
        const vType = info.valueTypeHint as WatchVariable["value_type"];
        if (info.expandable && !info.drawable) {
          addWatchExpression(expr, "raw", { plotVisible: false });
          setProfileMessage({ type: "info", text: `${expr}: ${t.complex}. ${t.addRaw}` });
        } else {
          addWatchExpression(expr, vType);
        }
        setWatchInput("");
        return;
      }
      // Fallback to guess based on name
      const guessed = guessValueTypeFromSymbol({ name: expr, address: "0x0", symbolType: "D", sectionHint: ".data", isFunction: false, isVariable: true });
      addWatchExpression(expr, guessed);
    } else {
      addWatchExpression(expr, valueType);
    }
    setWatchInput("");
  }

  function addRecentWatchExpression(expr: string) {
    setRecentWatchExpressions((prev) => {
      const filtered = prev.filter((e) => e !== expr);
      return [expr, ...filtered].slice(0, 10);
    });
  }

  // ── Symbol Browser helpers ──────────────────────────────────────────────

  async function loadElfSymbols() {
    if (!elfPath.trim()) {
      setSymbolsError(language === "zh" ? "请先选择 ELF 文件" : "Please select an ELF file first");
      return;
    }
    setSymbolsLoading(true);
    setSymbolsError("");
    try {
      const result = await invoke<ListElfSymbolsResult>("list_elf_symbols", {
        request: {
          elfPath,
          toolchainBinDir: toolchainBinDir || null,
          nmPath: null,
          includeFunctions,
          maxSymbols: 8000,
        },
      });
      if (!result.success) {
        setSymbolsError(result.error || "Failed to load symbols");
        return;
      }
      setSymbols(result.symbols);
    } catch (e) {
      setSymbolsError(String(e));
    } finally {
      setSymbolsLoading(false);
    }
  }

  async function queryGdbType(expression: string, includePtype = false): Promise<GdbTypeInfo | null> {
    try {
      return await invoke<GdbTypeInfo>("gdb_query_type", {
        request: { expression, includePtype },
      });
    } catch (e) {
      setProfileMessage({ type: "error", text: String(e) });
      return null;
    }
  }

  async function querySymbolType(
    expression: string,
    includePtype = false,
    options?: { force?: boolean; silent?: boolean }
  ): Promise<GdbTypeInfo | null> {
    const expr = expression.trim();
    if (!expr) return null;
    // Check cache first
    if (!options?.force) {
      const cached = symbolTypeCache[expr];
      if (cached) return cached;
      const cacheEntry = symbolCacheRef.current?.typeInfoByExpression?.[expr];
      if (cacheEntry) {
        setSymbolTypeCache((prev) => ({ ...prev, [expr]: cacheEntry }));
        return cacheEntry;
      }
    }
    // Try offline GDB query
    if (elfPath) {
      try {
        const info = await invoke<GdbTypeInfo>("offline_gdb_query_type", {
          req: { elfPath, gdbPath: gdbExePath || null, expression: expr },
        });
        if (info) {
          setSymbolTypeCache((prev) => ({ ...prev, [expr]: info }));
          // Write to cache
          await updateSymbolCache((c) => {
            if (!c.typeInfoByExpression) c.typeInfoByExpression = {};
            c.typeInfoByExpression[expr] = info;
          });
          return info;
        }
      } catch {}
    }
    // Fallback to runtime GDB
    if (gdbStatus.running) {
      const info = await queryGdbType(expr, includePtype);
      if (info) {
        setSymbolTypeCache((prev) => ({ ...prev, [expr]: info }));
        return info;
      }
    }
    if (!options?.silent) {
      setProfileMessage({ type: "info", text: language === "zh" ? `无法查询类型: ${expr}` : `Cannot query type: ${expr}` });
    }
    return null;
  }

  async function resolveSymbolType(symbol: ElfSymbol) {
    setSymbolTypeLoading((prev) => ({ ...prev, [symbol.name]: true }));
    const info = await querySymbolType(symbol.name, false, { force: true });
    setSymbolTypeLoading((prev) => ({ ...prev, [symbol.name]: false }));
    if (info) {
      setSymbolTypeCache((prev) => ({ ...prev, [symbol.name]: info }));
      if (!info.success) {
        setProfileMessage({ type: "info", text: `${t.typeQueryFailed}: ${info.error || "unknown"}` });
      }
    }
  }

  function guessValueTypeFromSymbol(symbol: ElfSymbol): WatchVariable["value_type"] {
    const name = symbol.name.toLowerCase();

    if (name.includes("yaw") || name.includes("roll") || name.includes("pitch") ||
        name.includes("angle") || name.includes("gyro") || name.includes("acc") ||
        name.includes("temp") || name.includes("float")) return "float";

    if (name.includes("tick") || name.includes("count") || name.includes("cnt") ||
        name.includes("time") || name.includes("timestamp")) return "u32";

    if (symbol.size === 4) return "u32";
    if (symbol.size === 2) return "u16";
    if (symbol.size === 1) return "u8";

    return "u32";
  }

  function addWatchFromSymbol(symbol: ElfSymbol) {
    const cached = symbolTypeCache[symbol.name];
    if (cached && cached.success) {
      if (cached.expandable && !cached.drawable) {
        // Complex type - add as raw, not visible in plot
        addWatchExpression(symbol.name, "raw", { plotVisible: false });
        setProfileMessage({ type: "info", text: `${symbol.name}: ${t.complex}. ${t.addRaw}` });
      } else if (cached.valueTypeHint) {
        addWatchExpression(symbol.name, cached.valueTypeHint as WatchVariable["value_type"]);
      } else {
        addWatchExpression(symbol.name, guessValueTypeFromSymbol(symbol));
      }
    } else {
      // No cache - use guess
      const guessed = guessValueTypeFromSymbol(symbol);
      addWatchExpression(symbol.name, guessed);
      if (!gdbStatus.running) {
        setProfileMessage({ type: "info", text: `${t.startGdbForTypes}. ${t.guessType}: ${guessed}` });
      }
    }
  }

  // ── Variable Picker helpers ─────────────────────────────────────────────

  function isInvalidVariableNode(node: VariableTreeNode): boolean {
    const name = node.name.trim();
    const expr = node.expression.trim();
    if (!name || !expr) return true;
    if (name === "File" || expr === "File") return true;
    if (name.endsWith("variables:") || expr.endsWith("variables:")) return true;
    if (expr.startsWith("/") || expr.startsWith("\\")) return true;
    if (expr.includes("gnu-tools") || expr.includes("newlib") || expr.includes("arm-none-eabi")) return true;
    return false;
  }

  async function loadGlobalVariables() {
    setVariableTreeLoading(true);
    setVariableTreeError("");
    try {
      const result = await invoke<GdbListVariablesResult>("gdb_list_global_variables", {
        request: { includeStatic: true, includeFunctions: false, maxVariables: 50000, includeSystemFiles: false },
      });
      if (!result.success) {
        setVariableTreeError(result.error || "Failed to list variables");
        return;
      }
      const backendSourceFiles = uniqueSourceKeys(result.sourceFiles);
      setVariableSourceFiles(backendSourceFiles);
      const nodes: VariableTreeNode[] = result.variables
        .filter((v) => {
          if (!v.name || !v.expression) return false;
          if (v.expression.startsWith("/") || v.expression.startsWith("\\")) return false;
          if (v.expression.includes("gnu-tools") || v.expression.includes("newlib")) return false;
          return true;
        })
        .map((v) => {
          const sourceKey = getVariableSymbolSourceKey(v);
          return {
            id: `var:${sourceKey}:${v.expression}`,
            name: v.name,
            expression: v.expression,
            sourceFile: v.sourceFile || "unknown",
            sourcePath: v.sourcePath || null,
            typeName: v.typeText || null,
            valueTypeHint: null,
            drawable: true,
            expandable: true,
            loadedChildren: false,
            loadingChildren: false,
            children: [],
            raw: v,
          };
        });
      setVariableTree(nodes);
    } catch (e) {
      setVariableTreeError(String(e));
    } finally {
      setVariableTreeLoading(false);
    }
  }

  function findNodeById(nodes: VariableTreeNode[], id: string): VariableTreeNode | null {
    for (const n of nodes) {
      if (n.id === id) return n;
      if (n.children) {
        const found = findNodeById(n.children, id);
        if (found) return found;
      }
    }
    return null;
  }

  function updateNodeInTree(nodes: VariableTreeNode[], id: string, updater: (n: VariableTreeNode) => VariableTreeNode): VariableTreeNode[] {
    return nodes.map((n) => {
      if (n.id === id) return updater(n);
      if (n.children) return { ...n, children: updateNodeInTree(n.children, id, updater) };
      return n;
    });
  }

  async function expandSymbolExpression(
    expression: string,
    maxArrayItems = 16,
    options?: { force?: boolean; silent?: boolean }
  ): Promise<GdbExpandExpressionResult | null> {
    const expr = expression.trim();
    if (!expr) return null;
    // Check cache first
    if (!options?.force) {
      const cached = symbolCacheRef.current?.expandedByExpression?.[expr];
      if (cached) return cached;
    }
    // Try offline GDB expand
    if (elfPath) {
      try {
        const result = await invoke<GdbExpandExpressionResult>("offline_gdb_expand_expression", {
          req: { elfPath, gdbPath: gdbExePath || null, expression: expr, maxArrayItems },
        });
        if (result?.success) {
          await updateSymbolCache((c) => {
            if (!c.expandedByExpression) c.expandedByExpression = {};
            c.expandedByExpression[expr] = result;
          });
          return result;
        }
      } catch {}
    }
    // Fallback to runtime GDB
    if (gdbStatus.running) {
      try {
        const result = await invoke<GdbExpandExpressionResult>("gdb_expand_expression", {
          request: { expression: expr, maxArrayItems },
        });
        if (result?.success) return result;
      } catch {}
    }
    if (!options?.silent) {
      setProfileMessage({ type: "info", text: language === "zh" ? `无法展开: ${expr}` : `Cannot expand: ${expr}` });
    }
    return null;
  }

  async function expandVariableNode(nodeId: string) {
    const node = findNodeById(variableTree, nodeId);
    if (!node) return;

    // Toggle collapse if already loaded
    if (node.loadedChildren) {
      setExpandedVariableIds((prev) => ({ ...prev, [nodeId]: !prev[nodeId] }));
      return;
    }

    // Load children
    setVariableTree((prev) => updateNodeInTree(prev, nodeId, (n) => ({ ...n, loadingChildren: true })));
    try {
      const result = await expandSymbolExpression(node.expression, 16);
      if (!result) {
        setProfileMessage({ type: "error", text: "Failed to expand" });
        setVariableTree((prev) => updateNodeInTree(prev, nodeId, (n) => ({ ...n, loadingChildren: false })));
        return;
      }
      if (!result.success) {
        setProfileMessage({ type: "error", text: result.error || "Failed to expand" });
        setVariableTree((prev) => updateNodeInTree(prev, nodeId, (n) => ({ ...n, loadingChildren: false })));
        return;
      }
      if (result.children.length === 0) {
        setProfileMessage({ type: "info", text: language === "zh" ? "未解析到子字段，可查看 raw ptype" : "No child fields parsed; check raw ptype" });
        setVariableTree((prev) => updateNodeInTree(prev, nodeId, (n) => ({ ...n, loadingChildren: false })));
        return;
      }
      const parentNodeSourceKey = getVariableNodeSourceKey(node);
      const childNodes: VariableTreeNode[] = result.children.map((c) => ({
        id: `var:${parentNodeSourceKey}:${c.expression}`,
        name: c.name,
        expression: c.expression,
        sourceFile: node.sourceFile,
        sourcePath: node.sourcePath || null,
        typeName: c.typeName || null,
        valueTypeHint: c.valueTypeHint || null,
        drawable: c.drawable,
        expandable: c.expandable,
        loadedChildren: false,
        loadingChildren: false,
        children: [],
      }));
      setVariableTree((prev) => updateNodeInTree(prev, nodeId, (n) => ({
        ...n,
        children: childNodes,
        loadedChildren: true,
        loadingChildren: false,
        typeName: result.typeName || n.typeName,
      })));
      setExpandedVariableIds((prev) => ({ ...prev, [nodeId]: true }));
    } catch (e) {
      setProfileMessage({ type: "error", text: String(e) });
      setVariableTree((prev) => updateNodeInTree(prev, nodeId, (n) => ({ ...n, loadingChildren: false })));
    }
  }

  function addVariableNodeToWatch(node: VariableTreeNode) {
    const expr = node.expression;
    const existing = watchVars.find((v) => v.expression === expr);
    if (existing) {
      setSelectedWatchId(existing.id);
      setProfileMessage({ type: "info", text: `${t.alreadyAdded}: ${expr}` });
      return;
    }
    if (!node.drawable && node.expandable) {
      setProfileMessage({ type: "info", text: t.complexTypeHint });
      return;
    }
    const vt = (node.valueTypeHint as WatchVariable["value_type"]) || "raw";
    addWatchExpression(expr, vt, { plotVisible: node.drawable });
    addToRecentAdded(expr);
  }

  function collectDrawableLeaves(node: VariableTreeNode): VariableTreeNode[] {
    const result: VariableTreeNode[] = [];
    function walk(n: VariableTreeNode) {
      if (n.drawable && !n.expandable) result.push(n);
      for (const c of n.children ?? []) walk(c);
    }
    walk(node);
    return result;
  }

  function batchAddDrawableChildren(parentNode: VariableTreeNode) {
    if (!parentNode.loadedChildren || !parentNode.children || parentNode.children.length === 0) {
      setProfileMessage({ type: "info", text: language === "zh" ? "请先展开节点" : "Expand the node first" });
      return;
    }
    const leaves = collectDrawableLeaves(parentNode);
    if (leaves.length === 0) {
      setProfileMessage({ type: "info", text: language === "zh" ? "没有可绘图的叶子成员" : "No drawable leaf members" });
      return;
    }
    let added = 0;
    for (const leaf of leaves) {
      const existing = watchVars.find((v) => v.expression === leaf.expression);
      if (!existing) {
        const vt = (leaf.valueTypeHint as WatchVariable["value_type"]) || "raw";
        addWatchExpression(leaf.expression, vt, { plotVisible: true });
        addToRecentAdded(leaf.expression);
        added++;
      }
    }
    const msg = t.addedNVariables.replace("{n}", String(added));
    setProfileMessage({ type: "success", text: msg });
  }

  function getFilteredVariableTree(): VariableTreeNode[] {
    let filtered = variableTree.filter((n) => !isInvalidVariableNode(n));
    const selectedKey = normalizeSourceKey(selectedSourceFile);
    if (selectedKey !== "all") {
      filtered = filtered.filter((n) => normalizeSourceKey(getVariableNodeSourceKey(n)) === selectedKey);
    }
    if (variableSearch.trim()) {
      const q = variableSearch.toLowerCase();
      filtered = filtered.filter((n) =>
        n.name.toLowerCase().includes(q)
        || n.expression.toLowerCase().includes(q)
        || (n.sourceFile || "").toLowerCase().includes(q)
        || (n.sourcePath || "").toLowerCase().includes(q)
      );
    }
    return filtered;
  }

  function normalizeSourceKey(key: string | null | undefined): string {
    if (!key) return "unknown";
    const trimmed = key.trim();
    if (!trimmed) return "unknown";
    if (trimmed === "all" || trimmed === t.allFiles) return "all";
    return trimmed;
  }

  function getVariableNodeSourceKey(node: VariableTreeNode): string {
    return node.sourcePath || node.sourceFile || "unknown";
  }

  function getVariableSymbolSourceKey(v: GdbVariableSymbol): string {
    return v.sourcePath || v.sourceFile || "unknown";
  }

  // getNodeSourceKey alias removed — use getVariableNodeSourceKey directly

  function displaySourceFileName(pathOrName: string): string {
    const key = normalizeSourceKey(pathOrName);
    if (key === "all") return t.allFiles;
    if (key === "unknown") return t.unknownSource;
    const normalized = key.replace(/\\/g, "/");
    const parts = normalized.split("/").filter(Boolean);
    if (parts.length === 0) return key;
    if (parts.length >= 3) return `${parts[parts.length - 3]}/${parts[parts.length - 2]}/${parts[parts.length - 1]}`;
    if (parts.length >= 2) return `${parts[parts.length - 2]}/${parts[parts.length - 1]}`;
    return parts[0];
  }

  function uniqueSourceKeys(keys: string[]): string[] {
    const seen = new Set<string>();
    const result: string[] = [];
    for (const raw of keys) {
      const key = normalizeSourceKey(raw);
      if (key === "unknown" || key === "all") continue;
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(key);
    }
    return result;
  }

  // ── Path normalization & project root inference ─────────────────────────

  function normalizeFsPath(path: string): string {
    return path.replace(/\\/g, "/").replace(/\/+/g, "/");
  }

  function splitPath(path: string): string[] {
    return normalizeFsPath(path).split("/").filter(Boolean);
  }

  function longestCommonPrefix(partsList: string[][]): string[] {
    if (partsList.length === 0) return [];
    const prefix: string[] = [];
    for (let i = 0; ; i++) {
      const first = partsList[0][i];
      if (!first) break;
      if (partsList.every((parts) => parts[i] === first)) {
        prefix.push(first);
      } else {
        break;
      }
    }
    return prefix;
  }

  function inferProjectRootFromSourceKeys(sourceKeys: string[]): string {
    const valid = sourceKeys
      .filter((k) => k !== "all" && k !== "unknown")
      .map(normalizeFsPath)
      .filter((p) => p.includes("/"));

    if (valid.length === 0) return "";

    const partsList = valid.map(splitPath);
    let prefix = longestCommonPrefix(partsList);

    // Don't eat meaningful project directories
    const rootMarkers = new Set([
      "Core", "User", "Drivers", "Middlewares", "USB_DEVICE",
      "CommonTables", "Src", "task", "bsp", "components",
      "application", "Application",
    ]);

    while (prefix.length > 0 && rootMarkers.has(prefix[prefix.length - 1])) {
      prefix = prefix.slice(0, -1);
    }

    return prefix.join("/");
  }

  function getSourceDisplayPath(sourceKey: string, projectRoot: string): string {
    const key = normalizeFsPath(normalizeSourceKey(sourceKey));
    const root = normalizeFsPath(projectRoot);

    if (key === "all") return t.allFiles;
    if (key === "unknown") return t.unknownSource;

    let relative = key;

    if (root && key.toLowerCase().startsWith(root.toLowerCase() + "/")) {
      relative = key.slice(root.length + 1);
    }

    // If no common root, try truncating from known project markers
    const markers = [
      "/Core/", "/User/", "/Drivers/", "/Middlewares/",
      "/USB_DEVICE/", "/CommonTables/", "/Src/", "/task/",
      "/bsp/", "/components/", "/application/", "/Application/",
    ];

    for (const marker of markers) {
      const idx = relative.indexOf(marker);
      if (idx >= 0) {
        relative = relative.slice(idx + 1);
        break;
      }
    }

    // If still too long, keep only last 5 segments
    const parts = relative.split("/").filter(Boolean);
    if (parts.length > 5) {
      relative = parts.slice(-5).join("/");
    }

    return relative || key;
  }

  function basenamePath(path: string): string {
    const parts = normalizeFsPath(path).split("/").filter(Boolean);
    return parts[parts.length - 1] || path;
  }

  // (stripProjectPrefix removed — all call sites now use getSourceDisplayPath with explicit projectRoot)

  // ── Source File Tree builder ───────────────────────────────────────────

  // (SourceFileTreeNode interface is defined at the top level near VariableTreeNode)

  function buildSourceFileTree(sourceKeys: string[], nodes: VariableTreeNode[], projectRoot: string): SourceFileTreeNode[] {
    const root: SourceFileTreeNode = { id: "root", name: "root", isFile: false, count: 0, children: [] };
    const countByKey = new Map<string, number>();
    for (const node of nodes) {
      const key = getVariableNodeSourceKey(node);
      countByKey.set(key, (countByKey.get(key) || 0) + 1);
    }

    for (const sourceKey of sourceKeys) {
      if (sourceKey === "all" || sourceKey === "unknown") continue;
      const displayPath = getSourceDisplayPath(sourceKey, projectRoot);
      const parts = displayPath.split("/").filter(Boolean);
      if (parts.length === 0) continue;

      let cur = root;
      let currentDisplayId = "";
      for (let i = 0; i < parts.length; i++) {
        const part = parts[i];
        const isFile = i === parts.length - 1;
        currentDisplayId = currentDisplayId ? `${currentDisplayId}/${part}` : part;
        const childId = isFile
          ? `file:${sourceKey}`
          : `dir:${currentDisplayId}`;
        let child = cur.children.find((c) => c.id === childId);
        if (!child) {
          child = {
            id: childId,
            name: part,
            fullPath: isFile ? sourceKey : undefined,
            displayPath: isFile ? displayPath : currentDisplayId,
            isFile,
            count: isFile ? (countByKey.get(sourceKey) || 0) : 0,
            children: [],
          };
          cur.children.push(child);
        }
        cur = child;
      }
    }

    function sortTree(node: SourceFileTreeNode) {
      node.children.sort((a, b) => {
        if (a.isFile !== b.isFile) return a.isFile ? 1 : -1;
        return a.name.localeCompare(b.name);
      });
      node.children.forEach(sortTree);
    }
    function accumulateCount(node: SourceFileTreeNode): number {
      if (node.isFile) return node.count;
      node.count = node.children.reduce((sum, child) => sum + accumulateCount(child), 0);
      return node.count;
    }

    sortTree(root);
    accumulateCount(root);
    return root.children;
  }

  function getGroupedVariableTree(projectRoot: string): Record<string, VariableTreeNode[]> {
    const nodes = getFilteredVariableTree();
    const groups: Record<string, VariableTreeNode[]> = {};
    for (const node of nodes) {
      const key = normalizeSourceKey(getVariableNodeSourceKey(node));
      if (key === "unknown") continue;
      if (!groups[key]) groups[key] = [];
      groups[key].push(node);
    }
    return Object.fromEntries(
      Object.entries(groups).sort(([a], [b]) => getSourceDisplayPath(a, projectRoot).localeCompare(getSourceDisplayPath(b, projectRoot)))
    );
  }

  const sourceFilesForSidebar: string[] = (() => {
    const fromNodes = variableTree
      .filter((n) => !isInvalidVariableNode(n))
      .map(getVariableNodeSourceKey)
      .map(normalizeSourceKey)
      .filter((sf) => sf !== "unknown" && sf !== "all");
    const cleaned = Array.from(new Set(fromNodes)).sort((a, b) => a.localeCompare(b));
    return ["all", ...cleaned];
  })();

  const projectRootForVariablePicker = useMemo(() => {
    return inferProjectRootFromSourceKeys(sourceFilesForSidebar.filter((k) => k !== "all"));
  }, [sourceFilesForSidebar]);

  const sourceFileTree = buildSourceFileTree(
    sourceFilesForSidebar.filter((k) => k !== "all"),
    variableTree.filter((n) => !isInvalidVariableNode(n)),
    projectRootForVariablePicker
  );

  // Reset selectedSourceFile if it's no longer in the sidebar list
  useEffect(() => {
    const keys = new Set(sourceFilesForSidebar.map(normalizeSourceKey));
    if (!keys.has(normalizeSourceKey(selectedSourceFile))) {
      setSelectedSourceFile("all");
    }
  }, [sourceFilesForSidebar, selectedSourceFile]);

  // ── Command Palette helpers ──────────────────────────────────────────────

  const GROUP_ICONS: Record<string, string> = {
    Device: "◉", Watch: "◇", Variables: "⧉", Plot: "⌁", Profile: "◆", Tools: "⚙",
  };

  function getFilteredCommandActions() {
    const actions = getCommandActions();
    if (!commandQuery.trim()) return actions;
    const q = commandQuery.toLowerCase();
    return actions.filter((a) =>
      a.title.toLowerCase().includes(q)
      || (a.subtitle || "").toLowerCase().includes(q)
      || a.group.toLowerCase().includes(q)
      || a.keywords.some((k) => k.includes(q))
    );
  }

  function groupCommandActions(actions: CommandAction[]): Record<string, CommandAction[]> {
    const groups: Record<string, CommandAction[]> = {};
    for (const a of actions) {
      if (!groups[a.group]) groups[a.group] = [];
      groups[a.group].push(a);
    }
    return groups;
  }

  // ── Watch Group helpers ──────────────────────────────────────────────────

  function getWatchGroupName(expr: string): string {
    // ins_data.yaw -> ins_data
    if (expr.includes(".")) return expr.split(".")[0];
    // motor[0].speed -> motor[0]
    const arrMatch = expr.match(/^(\w+\[\d+\])/);
    if (arrMatch) return arrMatch[1];
    return language === "zh" ? "全局" : "Global";
  }

  function getGroupedWatchVars() {
    if (watchGroupMode === "flat") return null;
    const groups: Record<string, typeof watchVars> = {};
    const filtered = watchVars.filter((v) => !watchFilter || v.expression.toLowerCase().includes(watchFilter.toLowerCase()));
    for (const v of filtered) {
      const g = getWatchGroupName(v.expression);
      if (!groups[g]) groups[g] = [];
      groups[g].push(v);
    }
    return groups;
  }

  // ── Agent Bridge / Snapshot helpers ──────────────────────────────────────

  function buildAgentSnapshot() {
    const errors: string[] = [];
    if (connectError) errors.push(`connect: ${connectError}`);
    if (watchError) errors.push(`watch: ${watchError}`);
    if (gdbError) errors.push(`gdb: ${gdbError}`);
    if (ocdError) errors.push(`ocd: ${ocdError}`);
    if (variableTreeError) errors.push(`variables: ${variableTreeError}`);
    if (symbolsError) errors.push(`symbols: ${symbolsError}`);
    if (agentBridgeError) errors.push(`agent: ${agentBridgeError}`);
    for (const v of watchVars) {
      if (v.error) errors.push(`${v.expression}: ${v.error}`);
      if (v.last_error) errors.push(`${v.expression}: ${v.last_error}`);
    }

    const okCount = watchVars.filter((v) => !v.stale && !v.error && v.last_update_ms != null).length;
    const staleCount = watchVars.filter((v) => v.stale).length;
    const latestValues = watchVars.slice(0, 5).map((v) => {
      const val = v.value ?? "?";
      return `${v.expression}=${val}`;
    }).join(", ");

    return {
      schemaVersion: 1 as const,
      kind: "octolink.agentSnapshot" as const,
      generatedAt: new Date().toISOString(),
      profile: {
        name: currentProfileName,
        path: currentProfilePath,
        dirty: profileDirty,
      },
      project: {
        elfPath,
        deviceProfile,
        openocdCfgFile: ocdCfgFile,
      },
      target: {
        openocdRunning: ocdStatus.running,
        gdbRunning: gdbStatus.running,
        gdbConnected: gdbStatus.connected_to_target,
        targetState: gdbStatus.target_state,
        targetReady: ocdStatus.target_ready,
      },
      watch: {
        running: watchRunning,
        mode: watchMode,
        intervalMs: watchInterval,
        variables: watchVars.map((v) => ({
          expression: v.expression,
          group: getWatchGroupName(v.expression),
          valueType: v.value_type,
          value: v.value ?? null,
          numericValue: parseWatchNumericValue(v.value),
          status: (v.stale ? "stale" : v.error ? "error" : v.last_update_ms != null ? "ok" : "unknown") as "ok" | "error" | "stale" | "unknown",
          plotVisible: plotChannelConfig[v.id]?.visible ?? chartVisibleIds[v.id] === true,
          successCount: v.success_count,
          errorCount: v.error_count,
          lastUpdateMs: v.last_update_ms ?? null,
          lastError: v.last_error ?? null,
        })),
      },
      plot: {
        xMode: plotXMode,
        yScaleMode: plotYScaleMode,
        windowSec: chartWindowSec,
        visibleCount: watchVars.filter((v) => chartVisibleIds[v.id] === true).length,
      },
      markers: sessionMarkers.slice(-20),
      dashboard: {
        name: dashboardCanvas.name,
        mode: dashboardMode,
        widgetCount: dashboardCanvas.widgets.length,
        widgets: dashboardCanvas.widgets.map(w => ({ id: w.id, type: w.type, title: w.title, bindings: w.bindings.map(b => b.expression) })),
      },
      variablePicker: {
        loadedVariables: variableTree.length,
        selectedSourceFile,
        search: variableSearch,
      },
      logs: {
        recentGdb: gdbLogs.slice(-50),
        recentOpenOcd: ocdLogs.slice(-50),
      },
      errors,
      summary: `Target ${gdbStatus.running ? "running" : "stopped"}. GDB ${gdbStatus.connected_to_target ? "connected" : "disconnected"}. ${watchVars.length} watch variables. ${okCount} OK, ${staleCount} stale. ${latestValues}`,
    };
  }

  function buildAgentPromptFromSnapshot(snapshot: ReturnType<typeof buildAgentSnapshot>): string {
    const lines = [
      "# OctoLink Debug Snapshot",
      "",
      `**Profile:** ${snapshot.profile.name}${snapshot.profile.dirty ? " (modified)" : ""}`,
      `**ELF:** ${snapshot.project.elfPath}`,
      `**Target:** ${snapshot.target.targetState} | OpenOCD ${snapshot.target.openocdRunning ? "running" : "stopped"} | GDB ${snapshot.target.gdbConnected ? "connected" : "disconnected"}`,
      "",
      "## Watch Variables",
      ...snapshot.watch.variables.map((v) => `- ${v.expression} = ${v.value ?? "?"} [${v.status}] (${v.group})`),
      "",
      "## Summary",
      snapshot.summary,
    ];
    if (snapshot.errors.length > 0) {
      lines.push("", "## Errors", ...snapshot.errors.map((e) => `- ${e}`));
    }
    return lines.join("\n");
  }

  async function writeAgentSnapshot() {
    if (!agentSnapshotPath) {
      setAgentBridgeError("No snapshot path set");
      return;
    }
    try {
      const snapshot = buildAgentSnapshot();
      await invoke("write_text_file", { path: agentSnapshotPath, contents: JSON.stringify(snapshot, null, 2) });
      setAgentLastWriteMs(Date.now());
      setAgentBridgeError("");
    } catch (e) {
      setAgentBridgeError(String(e));
    }
  }

  // Agent Bridge auto-write interval
  useEffect(() => {
    if (!agentBridgeEnabled || !agentSnapshotPath) return;
    const id = setInterval(writeAgentSnapshot, Math.max(250, agentSnapshotIntervalMs));
    return () => clearInterval(id);
  }, [agentBridgeEnabled, agentSnapshotPath, agentSnapshotIntervalMs, watchVars, gdbStatus, ocdStatus]);

  // ── Command Palette ──────────────────────────────────────────────────────

  interface CommandAction {
    id: string;
    title: string;
    subtitle?: string;
    group: string;
    keywords: string[];
    enabled: boolean;
    run: () => void | Promise<void>;
    shortcut?: string;
    preventInInput?: boolean;
  }

  function isEditableTarget(target: EventTarget | null): boolean {
    const el = target as HTMLElement | null;
    if (!el) return false;
    const tag = el.tagName?.toLowerCase();
    return tag === "input" || tag === "textarea" || tag === "select" || el.isContentEditable;
  }

  function normalizeKeyCombo(e: KeyboardEvent): string {
    const parts: string[] = [];
    if (e.ctrlKey || e.metaKey) parts.push("Ctrl");
    if (e.altKey) parts.push("Alt");
    if (e.shiftKey) parts.push("Shift");
    let key = e.key;
    if (key === " ") key = "Space";
    else if (key.length === 1) key = key.toUpperCase();
    else if (key.startsWith("Arrow")) key = key.replace("Arrow", "");
    else key = key[0].toUpperCase() + key.slice(1);
    parts.push(key);
    return parts.join("+");
  }

  function formatShortcut(shortcut: string): string {
    const isMac = navigator.platform.toLowerCase().includes("mac");
    return shortcut
      .replace(/Ctrl/g, isMac ? "⌘" : "Ctrl")
      .replace(/Shift/g, isMac ? "⇧" : "Shift")
      .replace(/Alt/g, isMac ? "⌥" : "Alt")
      .replace(/\+/g, " ");
  }

  function runCommandAction(action: CommandAction) {
    if (!action.enabled) return;
    void Promise.resolve(action.run()).catch((e) => {
      console.error("[command action failed]", action.id, e);
      setProfileMessage({ type: "error", text: String(e) });
    });
  }

  function getCommandActions(): CommandAction[] {
    return [
      { id: "connect", title: t.connectToDevice, group: "Device", keywords: ["connect", "device", "openocd", "gdb"], enabled: true, run: connectToDevice },
      { id: "disconnect", title: t.disconnect, group: "Device", keywords: ["disconnect", "stop"], enabled: ocdStatus.running || gdbStatus.running, run: disconnectDevice },
      { id: "start-ocd", title: t.startOpenOcd, group: "Device", keywords: ["openocd", "start"], enabled: !ocdStatus.running, run: startOpenOcd },
      { id: "stop-ocd", title: t.stopOpenOcd, group: "Device", keywords: ["openocd", "stop"], enabled: ocdStatus.running, run: stopOpenOcd },
      { id: "start-gdb", title: t.startGdb, group: "Device", keywords: ["gdb", "start"], enabled: !gdbStatus.running, run: startGdb },
      { id: "connect-gdb", title: t.connect, group: "Device", keywords: ["gdb", "connect"], enabled: gdbStatus.running && !gdbStatus.connected_to_target, run: connectToOpenOcd },
      { id: "start-watch", title: t.startWatch, group: "Watch", keywords: ["watch", "start", "poll"], enabled: watchVars.length > 0 && !watchRunning && gdbStatus.connected_to_target, run: startWatchPolling },
      { id: "stop-watch", title: t.stopWatch, group: "Watch", keywords: ["watch", "stop"], enabled: watchRunning, run: stopWatchPolling },
      { id: "clear-history", title: t.clearHistory, group: "Watch", keywords: ["clear", "history"], enabled: true, run: clearChartHistory },
      { id: "add-watch", title: t.addWatch, group: "Watch", keywords: ["add", "watch", "variable"], enabled: true, run: () => { const el = document.querySelector(".watch-input") as HTMLInputElement | null; if (el) el.focus(); } },
      { id: "show-all", title: t.showAll, group: "Watch", keywords: ["show", "all", "visible"], enabled: true, run: () => setAllVariablesVisible(true) },
      { id: "hide-all", title: t.hideAll, group: "Watch", keywords: ["hide", "all", "visible"], enabled: true, run: () => setAllVariablesVisible(false) },
      { id: "var-picker", title: t.variablePicker, group: "Variables", keywords: ["variable", "picker", "browse", "global"], enabled: true, run: () => { setVariablePickerOpen(true); if (variableTree.length === 0 && gdbStatus.running) loadGlobalVariables(); } },
      { id: "reload-vars", title: t.reloadVariables, group: "Variables", keywords: ["reload", "variables"], enabled: gdbStatus.running, run: loadGlobalVariables },
      { id: "symbol-browser", title: t.symbolBrowser, group: "Variables", keywords: ["symbol", "browser", "nm"], enabled: true, run: () => { setSymbolBrowserOpen(true); if (symbols.length === 0) loadElfSymbols(); } },
      { id: "export-csv", title: t.exportWatchDataCsv, group: "Plot", keywords: ["export", "csv", "data"], enabled: true, run: exportWatchDataCsv },
      { id: "x-auto", title: `${t.xMode}: ${t.autoFit}`, group: "Plot", keywords: ["x", "mode", "auto", "fit"], enabled: true, run: () => { setPlotXMode("auto_fit"); setChartVersion((v) => v + 1); } },
      { id: "x-rolling", title: `${t.xMode}: ${t.rollingWindow}`, group: "Plot", keywords: ["x", "mode", "rolling"], enabled: true, run: () => { setPlotXMode("rolling"); setChartVersion((v) => v + 1); } },
      { id: "x-full", title: `${t.xMode}: ${t.fullHistory}`, group: "Plot", keywords: ["x", "mode", "full", "history"], enabled: true, run: () => { setPlotXMode("full_history"); setChartVersion((v) => v + 1); } },
      { id: "y-global", title: `${t.yScaleMode}: ${t.globalScale}`, group: "Plot", keywords: ["y", "mode", "global"], enabled: true, run: () => setPlotYScaleMode("global") },
      { id: "y-perchannel", title: `${t.yScaleMode}: ${t.perChannelScale}`, group: "Plot", keywords: ["y", "mode", "per", "channel"], enabled: true, run: () => setPlotYScaleMode("per_channel") },
      { id: "y-stacked", title: `${t.yScaleMode}: ${t.stackedScale}`, group: "Plot", keywords: ["y", "mode", "stacked"], enabled: true, run: () => setPlotYScaleMode("stacked") },
      { id: "new-profile", title: t.newProfile, group: "Profile", keywords: ["new", "profile"], enabled: true, run: newProfile },
      { id: "open-profile", title: t.openProfile, group: "Profile", keywords: ["open", "profile"], enabled: true, run: openProfile },
      { id: "save-profile", title: t.saveProfile, group: "Profile", keywords: ["save", "profile"], enabled: true, run: saveProfile },
      { id: "save-profile-as", title: t.saveProfileAs, group: "Profile", keywords: ["save", "profile", "as"], enabled: true, run: saveProfileAs },
      { id: "settings", title: t.settings, group: "Tools", keywords: ["settings", "config"], enabled: true, run: () => setSettingsOpen(true) },
      { id: "dev-tools", title: t.developerTools, group: "Tools", keywords: ["dev", "tools", "debug"], enabled: true, run: () => setDevToolsOpen(true) },
      { id: "debug-snapshot", title: t.debugSnapshot, group: "Tools", keywords: ["debug", "snapshot", "json"], enabled: true, run: () => setDebugSnapshotOpen(true) },
      { id: "agent-bridge", title: t.agentBridge, group: "Tools", keywords: ["agent", "bridge", "snapshot"], enabled: true, run: () => setAgentBridgeOpen(true) },
      { id: "reset-layout", title: t.resetLayout, group: "View", keywords: ["reset", "layout", "workspace"], enabled: true, run: resetWorkspaceLayout },
      { id: "layout-balanced", title: `${t.layoutPreset}: ${t.balanced}`, group: "View", keywords: ["layout", "balanced"], enabled: true, run: () => applyLayoutPreset("balanced") },
      { id: "layout-plot", title: `${t.layoutPreset}: ${t.plotFocus}`, group: "View", keywords: ["layout", "plot"], enabled: true, run: () => applyLayoutPreset("plot_focus") },
      { id: "layout-watch", title: `${t.layoutPreset}: ${t.watchFocus}`, group: "View", keywords: ["layout", "watch"], enabled: true, run: () => applyLayoutPreset("watch_focus") },
      { id: "layout-console", title: `${t.layoutPreset}: ${t.consoleFocus}`, group: "View", keywords: ["layout", "console"], enabled: true, run: () => applyLayoutPreset("console_focus") },
      { id: "layout-varwork", title: `${t.layoutPreset}: ${t.variableWork}`, group: "View", keywords: ["layout", "variable"], enabled: true, run: () => applyLayoutPreset("variable_work") },
      { id: "new-session", title: t.newSession, group: "Session", keywords: ["new", "session"], enabled: true, run: newSession },
      { id: "save-session", title: t.saveSession, group: "Session", keywords: ["save", "session"], enabled: true, run: saveSession },
      { id: "open-session", title: t.openSession, group: "Session", keywords: ["open", "session"], enabled: true, run: openSession },
      { id: "dashboard-classic", title: language === "zh" ? "经典工作台" : "Classic Workspace", group: "Dashboard", keywords: ["classic", "workspace"], enabled: true, run: () => setDashboardMode("classic") },
      { id: "dashboard-canvas", title: t.dashboardCanvas, group: "Dashboard", keywords: ["dashboard", "canvas"], enabled: true, run: () => setDashboardMode("dashboard") },
      { id: "widget-palette", title: t.widgetPalette, group: "Dashboard", keywords: ["widget", "palette", "add"], enabled: true, run: () => setActiveLeftTab("widgets") },
      { id: "save-dashboard", title: t.saveDashboard, group: "Dashboard", keywords: ["save", "dashboard"], enabled: true, run: saveDashboard },
      { id: "open-dashboard", title: t.openDashboard, group: "Dashboard", keywords: ["open", "dashboard"], enabled: true, run: openDashboard },
      { id: "new-dashboard", title: t.newDashboard, group: "Dashboard", keywords: ["new", "dashboard"], enabled: true, run: newDashboard },
      // ── Edit commands ──
      { id: "edit.undo", title: language === "zh" ? "撤销" : "Undo", group: "Edit", keywords: ["undo", "撤销"], enabled: dashboardUndoStack.length > 0, shortcut: "Ctrl+Z", run: undoCanvasChange },
      { id: "edit.redo", title: language === "zh" ? "重做" : "Redo", group: "Edit", keywords: ["redo", "重做"], enabled: dashboardRedoStack.length > 0, shortcut: "Ctrl+Y", run: redoCanvasChange },
      { id: "edit.copy", title: language === "zh" ? "复制组件" : "Copy Widget", group: "Edit", keywords: ["copy", "widget", "复制"], enabled: selectedWidgetIds.length > 0, shortcut: "Ctrl+C", run: copySelectedWidgets },
      { id: "edit.paste", title: language === "zh" ? "粘贴组件" : "Paste Widget", group: "Edit", keywords: ["paste", "widget", "粘贴"], enabled: widgetClipboard.length > 0, shortcut: "Ctrl+V", run: pasteWidgets },
      { id: "edit.cut", title: language === "zh" ? "剪切组件" : "Cut Widget", group: "Edit", keywords: ["cut", "widget", "剪切"], enabled: selectedWidgetIds.length > 0, shortcut: "Ctrl+X", run: () => { copySelectedWidgets(); deleteSelectedWidgets(); } },
      { id: "edit.delete", title: language === "zh" ? "删除组件" : "Delete Widget", group: "Edit", keywords: ["delete", "remove", "删除"], enabled: selectedWidgetIds.length > 0, shortcut: "Delete", run: deleteSelectedWidgets },
      { id: "edit.select-all", title: language === "zh" ? "全选组件" : "Select All Widgets", group: "Edit", keywords: ["select all", "全选"], enabled: dashboardCanvas.widgets.length > 0, shortcut: "Ctrl+A", run: selectAllWidgets },
      { id: "edit.duplicate", title: language === "zh" ? "复制一份" : "Duplicate Widget", group: "Edit", keywords: ["duplicate", "copy", "复制一份"], enabled: selectedWidgetIds.length > 0, shortcut: "Ctrl+D", run: duplicateSelectedWidgets },
      // ── Workspace commands ──
      { id: "workspace.save", title: language === "zh" ? "保存工作区" : "Save Workspace", group: "Workspace", keywords: ["save", "workspace", "保存"], enabled: true, shortcut: "Ctrl+S", run: saveWorkspace },
      { id: "workspace.open", title: language === "zh" ? "打开工作区" : "Open Workspace", group: "Workspace", keywords: ["open", "workspace", "打开"], enabled: true, shortcut: "Ctrl+O", run: openWorkspace },
      // ── Tab commands ──
      { id: "tab.device", title: language === "zh" ? "设备面板" : "Device Panel", group: "View", keywords: ["device", "tab", "设备"], enabled: true, shortcut: "Ctrl+1", run: () => setActiveLeftTab("device") },
      { id: "tab.variables", title: language === "zh" ? "变量面板" : "Variables Panel", group: "View", keywords: ["variables", "tab", "变量"], enabled: true, shortcut: "Ctrl+2", run: () => setActiveLeftTab("variables") },
      { id: "tab.watch", title: language === "zh" ? "监视面板" : "Watch Panel", group: "View", keywords: ["watch", "tab", "监视"], enabled: true, shortcut: "Ctrl+3", run: () => setActiveLeftTab("watch") },
      { id: "tab.widgets", title: language === "zh" ? "组件面板" : "Widgets Panel", group: "View", keywords: ["widgets", "tab", "组件"], enabled: true, shortcut: "Ctrl+4", run: () => setActiveLeftTab("widgets") },
      { id: "tab.stream", title: language === "zh" ? "串口面板" : "Stream Panel", group: "View", keywords: ["stream", "tab", "串口"], enabled: true, shortcut: "Ctrl+5", run: () => setActiveLeftTab("stream") },
    ];
  }

  // ── Unified keyboard shortcut handler ───────────────────────────────
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const combo = normalizeKeyCombo(e);
      const editable = isEditableTarget(e.target);

      // Command Palette: always available
      if (combo === "Ctrl+K" || combo === "Ctrl+Shift+P") {
        e.preventDefault(); e.stopPropagation();
        setCommandPaletteOpen((v) => combo === "Ctrl+K" ? !v : true);
        setCommandQuery(""); setCommandSelectedIdx(0);
        return;
      }

      // Command Palette open: Escape closes
      if (commandPaletteOpen && combo === "Escape") {
        e.preventDefault(); setCommandPaletteOpen(false); return;
      }

      // Ctrl+S: save workspace (always, even in input)
      if (combo === "Ctrl+S") {
        e.preventDefault(); e.stopPropagation();
        void saveWorkspace(); return;
      }

      // Ctrl+O: open workspace (always, even in input)
      if (combo === "Ctrl+O") {
        e.preventDefault(); e.stopPropagation();
        void openWorkspace(); return;
      }

      // In editable fields, let browser handle Ctrl+Z/C/V/X/Y/A/D
      if (editable) return;

      // Backspace -> Delete for widget deletion
      const normalized = combo === "Backspace" ? "Delete" : combo;

      // Ctrl+Shift+Z -> redo
      let action = getCommandActions().find((a) => a.shortcut === normalized && a.enabled);
      if (!action && combo === "Ctrl+Shift+Z") {
        action = getCommandActions().find((a) => a.id === "edit.redo" && a.enabled);
      }
      if (!action) return;

      e.preventDefault(); e.stopPropagation();
      runCommandAction(action);
    };

    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [commandPaletteOpen, dashboardCanvas, selectedWidgetId, selectedWidgetIds,
      watchRunning, watchVars, activeLeftTab, ocdStatus, gdbStatus,
      workspaceDirty, dashboardUndoStack, dashboardRedoStack, widgetClipboard]);

  function removeWatch(id: string) {
    setWatchVars((prev) => prev.filter((v) => v.id !== id));
    delete watchHistoryRef.current[id];
    setChartVisibleIds((prev) => { const n = { ...prev }; delete n[id]; return n; });
    setPlotChannelConfig((prev) => { const n = { ...prev }; delete n[id]; return n; });
    if (selectedWatchId === id) setSelectedWatchId(null);
    setChartVersion((v) => v + 1);
  }
  function clearWatch() {
    stopWatchPolling();
    setWatchVars([]);
    watchHistoryRef.current = {};
    setChartVisibleIds({});
    setPlotChannelConfig({});
    setSelectedWatchId(null);
    setChartVersion((v) => v + 1);
  }
  function clearChartHistory() {
    watchHistoryRef.current = {};
    streamHistoryRef.current = {};
    setSessionMarkers([]);
    setChartVersion((v) => v + 1);
  }

  // ── DevTools handlers ───────────────────────────────────────────────────

  async function checkStatus() {
    try { setStatus(await invoke<BackendStatus>("get_backend_status")); } catch { setStatus(null); }
  }

  async function checkToolchain() {
    try { setTools(await invoke<ToolStatus[]>("check_toolchain")); } catch { setTools([]); }
  }

  async function evaluateExpr() {
    setEvalLoading(true); setEvalError(""); setEvalResult(null);
    try {
      setEvalResult(await invoke<EvaluateExpressionResult>("evaluate_expression", {
        request: { expression, timeout_ms: 2000 },
      }));
    } catch (e) { setEvalError(String(e)); } finally { setEvalLoading(false); }
  }

  async function readCpuid() {
    setEvalLoading(true); setEvalError(""); setEvalResult(null); setMemBytesResult(null); setMonitorResult(null);
    try { setEvalResult(await invoke<EvaluateExpressionResult>("read_memory_u32", { address: "0xE000ED00" })); }
    catch (e) { setEvalError(String(e)); } finally { setEvalLoading(false); }
  }

  async function readCpuidByBytes() {
    setEvalLoading(true); setEvalError(""); setEvalResult(null); setMemBytesResult(null); setMonitorResult(null);
    try { setMemBytesResult(await invoke<ReadMemoryBytesResult>("read_memory_bytes", { address: "0xE000ED00", length: 4 })); }
    catch (e) { setEvalError(String(e)); } finally { setEvalLoading(false); }
  }

  async function readCpuidByMdw() {
    setEvalLoading(true); setEvalError(""); setEvalResult(null); setMemBytesResult(null); setMonitorResult(null);
    try { setMonitorResult(await invoke<OpenOcdMonitorResult>("monitor_mdw", { address: "0xE000ED00", count: 1 })); }
    catch (e) { setEvalError(String(e)); } finally { setEvalLoading(false); }
  }

  async function sendCustomMiCommand() {
    setGdbError("");
    try { await invoke<GdbCommandResult>("send_gdb_mi_command", { command: miCommand }); }
    catch (e) { setGdbError(String(e)); }
  }

  // ── Render ──────────────────────────────────────────────────────────────

  const ocdOk = ocdStatus.running && ocdStatus.gdb_server_ready;
  const gdbOk = gdbStatus.running && gdbStatus.connected_to_target;
  const isDeviceConnected = ocdStatus.running && gdbStatus.running && gdbStatus.connected_to_target;

  // ── Serial Commands ───────────────────────────────────────────────────
  async function refreshSerialPorts() {
    try { const ports = await invoke<SerialPortInfo[]>("list_serial_ports"); setSerialPorts(ports); if (ports.length > 0 && !serialPortName) setSerialPortName(ports[0].portName); } catch (e) { setProfileMessage({ type: "error", text: String(e) }); }
  }
  async function openSerial() {
    if (!serialPortName) { pushToast("error", language === "zh" ? "未选择串口" : "No port selected"); return; }
    try {
      const status = await invoke<SerialStatus>("open_serial", { request: { portName: serialPortName, baudRate: Number(serialBaudRate), dataBits: Number(serialDataBits), stopBits: Number(serialStopBits), parity: serialParity, flowControl: serialFlowControl, timeoutMs: 50 } });
      setSerialStatus(status);
      if (status.lastError) { pushToast("error", language === "zh" ? "串口打开失败" : "Serial open failed", status.lastError); return; }
      pushToast("success", language === "zh" ? "串口已打开" : "Serial opened", `${serialPortName} @ ${serialBaudRate}`);
      setLogTab("serial");
      setShowLogs(true);
    } catch (e) { pushToast("error", language === "zh" ? "串口打开失败" : "Serial open failed", String(e)); }
  }
  async function closeSerial() {
    try { const status = await invoke<SerialStatus>("close_serial"); setSerialStatus(status); serialAutoOpenedRef.current = false; pushToast("info", language === "zh" ? "串口已关闭" : "Serial closed"); } catch (e) { pushToast("error", language === "zh" ? "串口关闭失败" : "Serial close failed", String(e)); }
  }
  async function refreshSerialStatus() {
    try { const status = await invoke<SerialStatus>("get_serial_status"); setSerialStatus(status); } catch {}
  }
  async function sendSerial() {
    if (!serialTxInput.trim()) return;
    try {
      let bytes: number[];
      if (serialTxMode === "hex") {
        const hex = serialTxInput.replace(/0x/gi, "").replace(/\s+/g, " ").trim();
        bytes = hex.split(" ").filter(s => s.length > 0).map(s => parseInt(s, 16)).filter(n => !isNaN(n));
      } else {
        const text = serialTxInput;
        const withNewline = serialAppendNewline === "lf" ? text + "\n" : serialAppendNewline === "crlf" ? text + "\r\n" : text;
        bytes = Array.from(new TextEncoder().encode(withNewline));
      }
      if (bytes.length === 0) return;
      const status = await invoke<SerialStatus>("write_serial", { request: { data: bytes } });
      setSerialStatus(status);
      const hex = bytes.map(b => b.toString(16).padStart(2, "0").toUpperCase()).join(" ");
      const text = new TextDecoder().decode(new Uint8Array(bytes));
      appendTerminalLine("tx", text, hex, bytes);
      setSerialTxInput("");
    } catch (e) { appendTerminalLine("system", `TX Error: ${e}`, "", []); }
  }
  function appendTerminalLine(direction: "rx"|"tx"|"system", text: string, hex: string, bytes: number[]) {
    const line: SerialTerminalLine = { id: `sl-${Date.now()}-${Math.random().toString(36).slice(2,6)}`, t: Date.now(), direction, text, hex, bytes };
    serialTerminalQueueRef.current.push(line);
    if (serialTerminalQueueRef.current.length > 2000) {
      serialTerminalQueueRef.current = serialTerminalQueueRef.current.slice(-1000);
    }
    scheduleSerialUiFlush();
  }
  function scheduleSerialUiFlush() {
    if (serialUiFlushTimerRef.current != null) return;
    const now = performance.now();
    const elapsed = now - lastSerialUiFlushRef.current;
    const delay = Math.max(0, SERIAL_UI_FLUSH_MS - elapsed);
    serialUiFlushTimerRef.current = window.setTimeout(() => {
      serialUiFlushTimerRef.current = null;
      flushSerialUi();
    }, delay);
  }
  function flushSerialUi() {
    lastSerialUiFlushRef.current = performance.now();
    const queuedLines = serialTerminalQueueRef.current;
    serialTerminalQueueRef.current = [];
    const pendingBytes = serialRxBytesPendingRef.current;
    serialRxBytesPendingRef.current = 0;
    if (queuedLines.length > 0) {
      const linesToAppend = queuedLines.length > MAX_TERMINAL_APPEND_PER_FLUSH ? queuedLines.slice(-MAX_TERMINAL_APPEND_PER_FLUSH) : queuedLines;
      setSerialTerminalLines(prev => {
        const next = prev.concat(linesToAppend);
        return next.length > MAX_TERMINAL_LINES ? next.slice(-MAX_TERMINAL_LINES) : next;
      });
    }
    if (pendingBytes > 0) {
      setSerialStatus(prev => ({ ...prev, rxBytes: prev.rxBytes + pendingBytes }));
    }
    if (streamDirtyRef.current) {
      streamDirtyRef.current = false;
      setStreamVariables({ ...streamLatestRef.current });
      setStreamDataVersion(v => v + 1);
    }
    if (serialTerminalQueueRef.current.length > 0 || serialRxBytesPendingRef.current > 0 || streamDirtyRef.current) {
      scheduleSerialUiFlush();
    }
  }
  function clearSerialTerminal() { setSerialTerminalLines([]); }
  async function copySerialTerminal() {
    const text = serialTerminalLines.map(l => `[${l.direction.toUpperCase()}] ${l.text}`).join("\n");
    try { await navigator.clipboard.writeText(text); setProfileMessage({ type: "success", text: language === "zh" ? "已复制" : "Copied" }); } catch {}
  }
  async function saveSerialTerminal() {
    try {
      const text = serialTerminalLines.map(l => `[${new Date(l.t).toISOString()}] [${l.direction.toUpperCase()}] ${l.text}\t${l.hex}`).join("\n");
      const path = await save({ title: "Save Terminal Log", defaultPath: `serial_${new Date().toISOString().slice(0,10)}.log`, filters: [{ name: "Log", extensions: ["log", "txt"] }] }) as string | null;
      if (path) { await invoke("write_text_file", { path, contents: text }); setProfileMessage({ type: "success", text: language === "zh" ? "已保存" : "Saved" }); }
    } catch {}
  }


  // ── Serial RX Handler ──────────────────────────────────────────────────
  function isLikelyBinary(bytes: number[]): boolean {
    if (bytes.length === 0) return false;
    const sample = bytes.slice(0, Math.min(bytes.length, 128));
    let bad = 0;
    for (const b of sample) {
      const printable = b === 9 || b === 10 || b === 13 || (b >= 32 && b <= 126);
      if (!printable) bad++;
    }
    return bad / sample.length > 0.25;
  }
  function formatSerialRxForTerminal(event: SerialRxEvent): { text: string; hex: string; bytes: number[] } {
    const bytes = event.bytes;
    const maxPreview = 160;
    const preview = bytes.slice(0, maxPreview);
    const truncated = bytes.length > maxPreview;
    const hex = preview.map(b => b.toString(16).padStart(2, "0").toUpperCase()).join(" ") + (truncated ? ` … +${bytes.length - maxPreview}B` : "");
    let text: string;
    if (isLikelyBinary(bytes)) {
      text = `[binary ${bytes.length}B]`;
    } else {
      text = event.textLossy;
      if (text.length > 300) text = text.slice(0, 300) + ` … +${text.length - 300} chars`;
    }
    return { text, hex, bytes: preview };
  }
  function handleSerialRx(event: SerialRxEvent) {
    const formatted = formatSerialRxForTerminal(event);
    appendTerminalLine("rx", formatted.text, formatted.hex, formatted.bytes);
    serialRxBytesPendingRef.current += event.bytes.length;
    // Auto-open serial console on first data
    if (!serialAutoOpenedRef.current) {
      serialAutoOpenedRef.current = true;
      setLogTab("serial");
      setShowLogs(true);
    }
    // Decode
    const mode = serialDecoderModeRef.current;
    serialDecodeBufferRef.current = [...serialDecodeBufferRef.current, ...event.bytes];
    if (mode === "line_kv") decodeLineKV(event.textLossy);
    else if (mode === "json_lines") decodeJsonLines(event.textLossy);
    else if (mode === "octolink_binary") decodeOctolinkBinary();
  }

  function decodeLineKV(text: string) {
    serialLineBufferRef.current += text;
    if (serialLineBufferRef.current.length > 8192) {
      appendTerminalLine("system", "Line buffer overflow, clearing", "", []);
      serialLineBufferRef.current = serialLineBufferRef.current.slice(-4096);
    }
    const parts = serialLineBufferRef.current.split(/[\r\n]+/);
    serialLineBufferRef.current = parts.pop() || "";
    for (const line of parts) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const match = trimmed.match(/^(\w[\w.]*)\s*[:=,\s]\s*(-?[\d.]+(?:[eE][+-]?\d+)?)\s*$/);
      if (match) {
        const key = `stream:${match[1]}`;
        const name = match[1];
        const val = parseFloat(match[2]);
        const vt: WatchVariable["value_type"] = Number.isInteger(val) ? (val >= 0 ? "u32" : "i32") : "float";
        updateStreamVariable(key, name, vt, val, trimmed);
      }
    }
  }

  function decodeJsonLines(text: string) {
    serialLineBufferRef.current += text;
    if (serialLineBufferRef.current.length > 8192) {
      appendTerminalLine("system", "Line buffer overflow, clearing", "", []);
      serialLineBufferRef.current = serialLineBufferRef.current.slice(-4096);
    }
    const parts = serialLineBufferRef.current.split(/[\r\n]+/);
    serialLineBufferRef.current = parts.pop() || "";
    for (const line of parts) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const obj = JSON.parse(trimmed);
        if (typeof obj !== "object" || !obj) continue;
        const key = obj.id != null ? `stream:${obj.id}` : obj.name ? `stream:${obj.name}` : null;
        if (!key) continue;
        const name = obj.name || String(obj.id || key);
        const vt = mapJsonTypeToValueType(obj.type);
        const val = obj.value;
        const shape = obj.shape;
        updateStreamVariable(key, name, vt, val, trimmed, shape);
      } catch {}
    }
  }

  function mapJsonTypeToValueType(t?: string): WatchVariable["value_type"] {
    if (!t) return "float";
    const tl = t.toLowerCase();
    if (tl.includes("float")) return "float";
    if (tl.includes("u32") || tl.includes("uint32")) return "u32";
    if (tl.includes("i32") || tl.includes("int32")) return "i32";
    if (tl.includes("u16") || tl.includes("uint16")) return "u16";
    if (tl.includes("i16") || tl.includes("int16")) return "i16";
    if (tl.includes("u8") || tl.includes("uint8")) return "u8";
    if (tl.includes("i8") || tl.includes("int8")) return "i8";
    return "raw";
  }

  function decodeOctolinkBinary() {
    let buf = serialDecodeBufferRef.current;
    while (buf.length >= 10) {
      // Find SOF
      const sof = buf.indexOf(0xA5);
      if (sof < 0) { serialDecodeBufferRef.current = []; return; }
      if (sof > 0) { buf = buf.slice(sof); }
      if (buf.length < 10) break;
      if (buf[1] !== 0x5A) { buf = buf.slice(1); continue; }
      // Header: [0]=0xA5 [1]=0x5A [2]=version [3]=varIdLo [4]=varIdHi [5]=valueType [6]=shapeLen
      const version = buf[2];
      if (version !== 1) {
        appendTerminalLine("system", `Unsupported OctoLink binary version: ${version}`, "", []);
        buf = buf.slice(2);
        continue;
      }
      const varId = buf[3] | (buf[4] << 8);
      const valueType = buf[5];
      const shapeLen = buf[6];
      const shapeStart = 7;
      const payloadLenIndex = shapeStart + shapeLen;
      if (buf.length < payloadLenIndex + 2) break;
      const payloadLen = buf[payloadLenIndex] | (buf[payloadLenIndex + 1] << 8);
      const payloadStart = payloadLenIndex + 2;
      const crcIndex = payloadStart + payloadLen;
      const totalLen = crcIndex + 1;
      if (buf.length < totalLen) break;
      const shape = shapeLen > 0 ? Array.from(buf.slice(shapeStart, shapeStart + shapeLen)) : [];
      const payload = buf.slice(payloadStart, payloadStart + payloadLen);
      // CRC: XOR from index 2 (version) to last payload byte
      let crc = 0;
      for (let i = 2; i < crcIndex; i++) crc ^= buf[i];
      const expectedCrc = buf[crcIndex];
      if (crc !== expectedCrc) {
        appendTerminalLine("system", `CRC mismatch varId=${varId}, drop 1 byte`, "", []);
        buf = buf.slice(1);
        continue;
      }
      const parsed = parseOctolinkPayload(valueType, payload, shape);
      updateStreamVariable(`stream:${varId}`, `var_${varId}`, parsed.vt, parsed.value, `bin:${varId}`, shape.length > 0 ? shape : undefined);
      buf = buf.slice(totalLen);
    }
    serialDecodeBufferRef.current = buf;
  }

  function parseOctolinkPayload(valueType: number, payload: number[], _shape: number[]): { vt: WatchVariable["value_type"]; value: number | number[] | null } {
    const dv = new DataView(new Uint8Array(payload).buffer);
    const pl = payload.length;
    switch (valueType) {
      case 1: return { vt: "i32", value: pl >= 4 ? dv.getInt32(0, true) : null };
      case 2: return { vt: "u32", value: pl >= 4 ? dv.getUint32(0, true) : null };
      case 3: return { vt: "float", value: pl >= 4 ? dv.getFloat32(0, true) : null };
      case 4: return { vt: "i16", value: pl >= 2 ? dv.getInt16(0, true) : null };
      case 5: return { vt: "u16", value: pl >= 2 ? dv.getUint16(0, true) : null };
      case 6: return { vt: "i8", value: pl >= 1 ? dv.getInt8(0) : null };
      case 7: return { vt: "u8", value: pl >= 1 ? dv.getUint8(0) : null };
      case 9: { // float32 array
        const arr: number[] = [];
        for (let i = 0; i + 3 < pl; i += 4) arr.push(dv.getFloat32(i, true));
        return { vt: "float", value: arr };
      }
      case 10: { // u16 array
        const arr: number[] = [];
        for (let i = 0; i + 1 < pl; i += 2) arr.push(dv.getUint16(i, true));
        return { vt: "u16", value: arr };
      }
      case 11: { // u8 matrix
        const arr: number[] = [];
        for (let i = 0; i < pl; i++) arr.push(dv.getUint8(i));
        return { vt: "u8", value: arr };
      }
      default: return { vt: "raw", value: null };
    }
  }


  function formatStreamDisplayValue(value: unknown): string {
    if (typeof value === "number") return Number.isFinite(value) ? value.toFixed(3) : String(value);
    if (Array.isArray(value)) return `[${value.slice(0, 8).join(", ")}${value.length > 8 ? ", ..." : ""}]`;
    if (value == null) return "—";
    return String(value);
  }

  function updateStreamVariable(key: string, name: string, valueType: WatchVariable["value_type"], value: unknown, raw: string, shape?: number[]) {
    const now = Date.now();
    const existing = streamLatestRef.current[key];
    let lastValue: number | string | number[] | null = null;
    if (typeof value === "number" && Number.isFinite(value)) {
      lastValue = value;
      const point: StreamSamplePoint = { t: now, value, raw, source: "serial" };
      if (!streamHistoryRef.current[key]) streamHistoryRef.current[key] = [];
      streamHistoryRef.current[key].push(point);
      if (streamHistoryRef.current[key].length > MAX_STREAM_HISTORY) streamHistoryRef.current[key] = streamHistoryRef.current[key].slice(-MAX_STREAM_HISTORY);
    } else if (Array.isArray(value)) {
      lastValue = value;
      for (let i = 0; i < value.length; i++) {
        if (typeof value[i] === "number") {
          const ak = `${key}[${i}]`;
          if (!streamHistoryRef.current[ak]) streamHistoryRef.current[ak] = [];
          streamHistoryRef.current[ak].push({ t: now, value: value[i], raw: `${raw}[${i}]`, source: "serial" });
          if (streamHistoryRef.current[ak].length > MAX_STREAM_HISTORY) streamHistoryRef.current[ak] = streamHistoryRef.current[ak].slice(-MAX_STREAM_HISTORY);
        }
      }
      const firstNumber = value.find((x) => typeof x === "number" && Number.isFinite(x)) as number | undefined;
      if (firstNumber !== undefined) {
        if (!streamHistoryRef.current[key]) streamHistoryRef.current[key] = [];
        streamHistoryRef.current[key].push({ t: now, value: firstNumber, raw, source: "serial" });
        if (streamHistoryRef.current[key].length > MAX_STREAM_HISTORY) streamHistoryRef.current[key] = streamHistoryRef.current[key].slice(-MAX_STREAM_HISTORY);
      }
    } else {
      lastValue = raw;
    }
    const nextVar: StreamVariable = {
      key,
      name: existing?.name ?? name,
      displayName: existing?.displayName ?? name,
      varId: existing?.varId,
      valueType: valueType || existing?.valueType || "float",
      source: "serial",
      unit: existing?.unit,
      shape: shape ?? existing?.shape,
      lastRaw: raw,
      lastValue,
      lastDisplayValue: formatStreamDisplayValue(lastValue),
      lastUpdateMs: now,
      sampleCount: (existing?.sampleCount ?? 0) + 1,
    };
    streamLatestRef.current = { ...streamLatestRef.current, [key]: nextVar };
    streamDirtyRef.current = true;
    scheduleSerialUiFlush();
  }

  function clearStreamData(options?: { clearTerminal?: boolean; keepMetadata?: boolean }) {
    const keepMetadata = options?.keepMetadata === true;
    if (keepMetadata) {
      const metadataOnly: Record<string, StreamVariable> = {};
      for (const sv of Object.values(streamLatestRef.current)) {
        metadataOnly[sv.key] = { ...sv, lastRaw: null, lastValue: null, lastDisplayValue: "—", lastUpdateMs: null, sampleCount: 0, stale: true };
      }
      streamLatestRef.current = metadataOnly;
      setStreamVariables({ ...metadataOnly });
    } else {
      streamLatestRef.current = {};
      setStreamVariables({});
    }
    streamHistoryRef.current = {};
    serialDecodeBufferRef.current = [];
    serialLineBufferRef.current = "";
    setStreamDataVersion(v => v + 1);
    setWorkspaceDirty(true);
    if (options?.clearTerminal) {
      setSerialTerminalLines([]);
    }
    setProfileMessage({
      type: "success",
      text: language === "zh"
        ? (keepMetadata ? "已清空数据流数值与历史" : "已清空数据流变量")
        : (keepMetadata ? "Stream values and history cleared" : "Stream variables cleared"),
    });
  }
  function confirmAndClearStreamData(clearTerminal = false) {
    const ok = window.confirm(
      language === "zh"
        ? "确定清空当前所有数据流变量和历史数据吗？这不会关闭串口，也不会删除仪表盘组件。"
        : "Clear all current stream variables and history? This will not close the serial port or delete dashboard widgets."
    );
    if (!ok) return;
    clearStreamData({ clearTerminal });
  }

  function injectDemoSerialData() {
    const demos = [
      "yaw=12.34", "roll=-1.23", "pitch=0.05", "uwTick=1234567",
      '{"id":1,"name":"yaw","type":"float","value":12.34}', '{"id":2,"name":"roll","type":"float","value":-1.23}',
    ];
    for (const demo of demos) {
      const bytes = Array.from(new TextEncoder().encode(demo + "\r\n"));
      handleSerialRx({ portName: "demo", bytes, textLossy: demo + "\r\n", timestampMs: Date.now() });
    }
    setProfileMessage({ type: "success", text: language === "zh" ? "已注入演示数据" : "Demo data injected" });
  }

  // ── Stream binding resolver ────────────────────────────────────────────
  type BindingResult = { found: boolean; valueRaw: string | null; numericValue: number | null; arrayValue?: number[] | null; displayValue?: string; valueType?: WatchVariable["value_type"]; status: "ok"|"missing"|"stale"|"error"|"no_data"; lastUpdateMs?: number | null; sourceName?: string; shape?: number[] };

  function getStreamValueByExpression(expression: string): BindingResult {
    const sv = streamLatestRef.current[expression];
    if (!sv) return { found: false, valueRaw: null, numericValue: null, status: "missing" };
    const displayValue = sv.lastDisplayValue ?? formatStreamDisplayValue(sv.lastValue);
    const sourceName = sv.displayName ?? sv.name;
    if (sv.stale) {
      const num = typeof sv.lastValue === "number" ? sv.lastValue : null;
      const arr = Array.isArray(sv.lastValue) ? sv.lastValue : undefined;
      return { found: true, valueRaw: displayValue, numericValue: num, arrayValue: arr, displayValue, valueType: sv.valueType, status: "stale", lastUpdateMs: sv.lastUpdateMs, sourceName, shape: sv.shape };
    }
    if (typeof sv.lastValue === "number") {
      return { found: true, valueRaw: displayValue, numericValue: sv.lastValue, displayValue, valueType: sv.valueType, status: "ok", lastUpdateMs: sv.lastUpdateMs, sourceName, shape: sv.shape };
    }
    if (Array.isArray(sv.lastValue)) {
      const first = sv.lastValue.length > 0 && typeof sv.lastValue[0] === "number" ? sv.lastValue[0] : null;
      return { found: true, valueRaw: displayValue, numericValue: first, arrayValue: sv.lastValue, displayValue, valueType: sv.valueType, status: "ok", lastUpdateMs: sv.lastUpdateMs, sourceName, shape: sv.shape };
    }
    return { found: true, valueRaw: displayValue, numericValue: null, displayValue, valueType: sv.valueType, status: sv.lastValue != null ? "ok" : "no_data", lastUpdateMs: sv.lastUpdateMs, sourceName, shape: sv.shape };
  }

  function getBindingRuntimeValue(binding: WidgetBinding): BindingResult {
    if (binding.source === "stream" || binding.expression.startsWith("stream:")) {
      return getStreamValueByExpression(binding.expression);
    }
    const v = watchVars.find(w => w.expression === binding.expression);
    if (!v) return { found: false, valueRaw: null, numericValue: null, status: "missing" };
    const raw = v.value ?? null;
    const numeric = parseWatchNumericValue(raw);
    if (v.error || v.last_error) return { found: true, valueRaw: raw, numericValue: numeric, displayValue: raw ?? undefined, valueType: v.value_type, status: "error", lastUpdateMs: v.last_update_ms ?? null };
    if (v.stale) return { found: true, valueRaw: raw, numericValue: numeric, displayValue: raw ?? undefined, valueType: v.value_type, status: "stale", lastUpdateMs: v.last_update_ms ?? null };
    return { found: true, valueRaw: raw, numericValue: numeric, displayValue: raw ?? undefined, valueType: v.value_type, status: raw == null ? "no_data" : "ok", lastUpdateMs: v.last_update_ms ?? null };
  }
  _bindingResolverRef.current = getBindingRuntimeValue;

  // ── Dashboard runtime vars (merge stream + GDB watch for widgets) ────
  const streamVirtualWatchVars = useMemo(() => {
    return Object.values(streamVariables).map((sv) => ({
      id: sv.key,
      expression: sv.key,
      enabled: true,
      value_type: sv.valueType,
      value: sv.lastDisplayValue ?? formatStreamDisplayValue(sv.lastValue),
      last_update_ms: sv.lastUpdateMs ?? null,
      success_count: sv.sampleCount ?? 0,
      error_count: 0,
      stale: sv.stale,
    } satisfies WatchVariable));
  }, [streamVariables, _streamDataVersion]);

  const dashboardRuntimeVars = useMemo(() => {
    return [...watchVars, ...streamVirtualWatchVars];
  }, [watchVars, streamVirtualWatchVars]);

  const dashboardRuntimeHistoryRef = useRef<WatchHistoryMap>({});
  dashboardRuntimeHistoryRef.current = {
    ...watchHistoryRef.current,
    ...streamHistoryRef.current,
  };

  const dashboardRuntimeVisibleIds = useMemo(() => {
    const next: Record<string, boolean> = { ...chartVisibleIds };
    for (const sv of Object.values(streamVariables)) {
      if (next[sv.key] === undefined) next[sv.key] = true;
    }
    return next;
  }, [chartVisibleIds, streamVariables, _streamDataVersion]);

  const dashboardRuntimePlotConfig = useMemo(() => {
    const next: Record<string, PlotChannelConfig> = { ...plotChannelConfig };
    let idx = 0;
    for (const sv of Object.values(streamVariables)) {
      if (!next[sv.key]) {
        next[sv.key] = { visible: true, color: CHART_COLORS[idx % CHART_COLORS.length], lineWidth: 1.5, yMode: "auto", yScale: 1 };
      }
      idx++;
    }
    return next;
  }, [plotChannelConfig, streamVariables, _streamDataVersion]);

  // ── Classic Plot merged data (source-aware) ──────────────────────────────
  const classicPlotVars = useMemo(() => {
    if (classicPlotSourceMode === "gdb") return watchVars;
    if (classicPlotSourceMode === "stream") return streamVirtualWatchVars;
    return [...watchVars, ...streamVirtualWatchVars];
  }, [classicPlotSourceMode, watchVars, streamVirtualWatchVars]);

  const classicPlotHistoryRef = useRef<WatchHistoryMap>({});
  classicPlotHistoryRef.current = classicPlotSourceMode === "gdb"
    ? watchHistoryRef.current
    : classicPlotSourceMode === "stream"
      ? streamHistoryRef.current
      : { ...watchHistoryRef.current, ...streamHistoryRef.current };

  const classicPlotVisibleIds = useMemo(() => {
    const next: Record<string, boolean> = { ...chartVisibleIds };
    if (classicPlotSourceMode !== "gdb") {
      for (const sv of Object.values(streamVariables)) {
        const key = `stream:${sv.key}`;
        if (next[key] === undefined) next[key] = true;
      }
    }
    return next;
  }, [chartVisibleIds, streamVariables, classicPlotSourceMode, _streamDataVersion]);

  const classicPlotPlotConfig = useMemo(() => {
    const next: Record<string, PlotChannelConfig> = { ...plotChannelConfig };
    if (classicPlotSourceMode !== "gdb") {
      let idx = watchVars.length;
      for (const sv of Object.values(streamVariables)) {
        const key = `stream:${sv.key}`;
        if (!next[key]) {
          next[key] = { visible: true, color: CHART_COLORS[idx % CHART_COLORS.length], lineWidth: 1.5, yMode: "auto", yScale: 1 };
        }
        idx++;
      }
    }
    return next;
  }, [plotChannelConfig, streamVariables, classicPlotSourceMode, watchVars.length, _streamDataVersion]);

  // Serial event listeners
  useEffect(() => {
    let unlistenRx: (() => void) | undefined;
    let unlistenStatus: (() => void) | undefined;
    listen<SerialRxEvent>("serial-rx", (e) => { handleSerialRx(e.payload); }).then(fn => { unlistenRx = fn; });
    listen("serial-status-updated", () => refreshSerialStatus()).then(fn => { unlistenStatus = fn; });
    return () => { unlistenRx?.(); unlistenStatus?.(); };
  }, []);
  // Cleanup flush timer on unmount
  useEffect(() => {
    return () => {
      if (serialUiFlushTimerRef.current != null) {
        clearTimeout(serialUiFlushTimerRef.current);
        serialUiFlushTimerRef.current = null;
      }
    };
  }, []);

  function renderSerialTerminalPanel(opts?: { compact?: boolean }) {
    const isCompact = opts?.compact;
    const SERIAL_TERMINAL_RENDER_LIMIT = 300;
    const recentLines = isCompact ? serialTerminalLines.slice(-60) : serialTerminalLines.slice(-SERIAL_TERMINAL_RENDER_LIMIT);
    return (
      <div className={`serial-terminal${isCompact ? " serial-terminal-compact" : ""}`}>
        <div className="serial-terminal-header">
          <span className="serial-terminal-header-stats">{t.rxBytes}: {serialStatus.rxBytes} · {t.txBytes}: {serialStatus.txBytes}</span>
        </div>
        <div className="serial-terminal-toolbar">
          <div className="serial-terminal-toolbar-group">
            <select className="serial-terminal-select" value={serialTerminalViewMode} onChange={e => setSerialTerminalViewMode(e.target.value as "text"|"hex"|"mixed")}>
              <option value="text">{t.terminalText}</option><option value="hex">{t.terminalHex}</option><option value="mixed">{t.terminalMixed}</option>
            </select>
            <label className="watch-interval-label"><input type="checkbox" checked={serialShowTimestamp} onChange={e => setSerialShowTimestamp(e.target.checked)}/><span>{t.timestamp}</span></label>
            <label className="watch-interval-label"><input type="checkbox" checked={serialTerminalPaused} onChange={e => setSerialTerminalPaused(e.target.checked)}/><span>{t.pause}</span></label>
            <label className="watch-interval-label"><input type="checkbox" checked={serialTerminalAutoScroll} onChange={e => setSerialTerminalAutoScroll(e.target.checked)}/><span>{t.autoScroll}</span></label>
          </div>
          <div className="serial-terminal-toolbar-group">
            <button className="serial-terminal-action" onClick={clearSerialTerminal}>{t.clear}</button>
            {!isCompact && <button className="serial-terminal-action" onClick={copySerialTerminal}>{t.copy}</button>}
            {!isCompact && <button className="serial-terminal-action" onClick={saveSerialTerminal}>{t.saveFile}</button>}
          </div>
        </div>
        <div className="serial-terminal-body" ref={(el) => { if (el && serialTerminalAutoScroll && !serialTerminalPaused) el.scrollTop = el.scrollHeight; }}>
          {recentLines.length === 0 && <div className="serial-terminal-line system"><span>{t.noSerialData}</span></div>}
          {recentLines.map(line => (
            <div key={line.id} className={`serial-terminal-line ${line.direction}`}>
              <span className={`serial-terminal-badge ${line.direction}`}>{line.direction === "rx" ? "RX" : line.direction === "tx" ? "TX" : "SYS"}</span>
              {serialShowTimestamp && <span className="serial-terminal-ts">{new Date(line.t).toLocaleTimeString()}</span>}
              {serialTerminalViewMode === "text" && <span className="serial-terminal-text">{line.text}</span>}
              {serialTerminalViewMode === "hex" && <span className="serial-terminal-hex">{line.hex}</span>}
              {serialTerminalViewMode === "mixed" && <><span className="serial-terminal-hex">{line.hex}</span> <span className="serial-terminal-text">{line.text}</span></>}
            </div>
          ))}
        </div>
        <div className="serial-tx-row">
          <select className="serial-terminal-select" style={{width:92}} value={serialTxMode} onChange={e => setSerialTxMode(e.target.value as "text"|"hex")}>
            <option value="text">{t.terminalText}</option><option value="hex">{t.terminalHex}</option>
          </select>
          <select className="serial-terminal-select" style={{width:110}} value={serialAppendNewline} onChange={e => setSerialAppendNewline(e.target.value as "none"|"lf"|"crlf")}>
            <option value="none">{t.noNewline}</option><option value="lf">LF</option><option value="crlf">CRLF</option>
          </select>
          <input type="text" className="serial-tx-input" value={serialTxInput} onChange={e => setSerialTxInput(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendSerial(); } }}
            placeholder={t.txPlaceholder} />
          <button className="serial-send-button" onClick={sendSerial}>{t.send}</button>
        </div>
      </div>
    );
  }

  return (
    <div className="app-shell">
      <header className="topbar" onDoubleClick={(e) => {
        const target = e.target as HTMLElement;
        if (target.closest("button") || target.closest("input") || target.closest("select") || target.closest("textarea") || target.closest(".menu-bar") || target.closest(".window-controls")) return;
        handleWindowMaximize();
      }}>
        <div className="brand" data-tauri-drag-region>
          <img className="app-title-icon" src="/icon.png" alt="" aria-hidden="true" draggable={false} />
          <span className="brand-title">OctoLink</span>
          <span className="brand-subtitle">Embedded Debugging Bridge</span>
        </div>

        <nav className="menu-bar">
          <div className="menu-root">
            <button className={`menu-button${activeMenu === "file" ? " active" : ""}`} onClick={(e) => toggleMenu("file", e)}>{t.file}</button>
            {activeMenu === "file" && (
              <div className="menu-dropdown" onClick={(e) => e.stopPropagation()}>
                <div className="menu-dropdown-label">{t.workspaceLabel||"Workspace"}</div>
                <button className="menu-dropdown-item" onClick={() => { newWorkspace(); setActiveMenu(null); }}>{t.newWorkspace||"New Workspace"}</button>
                <button className="menu-dropdown-item" onClick={() => { openWorkspace(); setActiveMenu(null); }}>{t.openWorkspace||"Open Workspace..."}</button>
                <button className="menu-dropdown-item" onClick={() => { saveWorkspace(); setActiveMenu(null); }}>{t.saveWorkspace||"Save Workspace"}{workspaceDirty ? " *" : ""}<span className="menu-shortcut">Ctrl+S</span></button>
                <button className="menu-dropdown-item" onClick={() => { saveWorkspaceAs(); setActiveMenu(null); }}>{t.saveWorkspaceAs||"Save As..."}<span className="menu-shortcut">Ctrl+Shift+S</span></button>
                <button className="menu-dropdown-item" onClick={() => { openRenameWorkspaceDialog(); setActiveMenu(null); }}>{t.renameWorkspace||"Rename Workspace..."}</button>
                <div className="menu-dropdown-divider" />
                <div className="menu-dropdown-label">{t.dashboardOnly||"Dashboard Only"}</div>
                <button className="menu-dropdown-item" onClick={() => { openDashboard(); setActiveMenu(null); }}>{t.importDashboardOnly||"Import Dashboard Only..."}</button>
                <button className="menu-dropdown-item" onClick={() => { saveDashboardAs(); setActiveMenu(null); }}>{t.exportDashboardOnly||"Export Dashboard Only..."}</button>
                <div className="menu-dropdown-divider" />
                <button className="menu-dropdown-item" onClick={() => exportWatchDataCsv()}>{t.exportWatchDataCsv}</button>
                {recentWorkspaces.length > 0 && <div className="menu-dropdown-divider" />}
                {recentWorkspaces.length > 0 && <div className="menu-dropdown-label">{t.recentWorkspaces||"Recent Workspaces"}</div>}
                {recentWorkspaces.slice(0,5).map((rw) => (
                  <button key={rw.path} className="menu-dropdown-item" onClick={() => { setActiveMenu(null); openWorkspace(); }} title={rw.path}>{rw.name}</button>
                ))}
                <div className="menu-dropdown-divider" />
                <div className="menu-dropdown-hint" style={{fontSize:11,color:"var(--muted)",padding:"4px 12px"}}>{t.workspacePrimaryHint}</div>
              </div>
            )}
          </div>
          <div className="menu-root">
            <button className={`menu-button${activeMenu === "view" ? " active" : ""}`} onClick={(e) => toggleMenu("view", e)}>{t.view}</button>
            {activeMenu === "view" && (
              <div className="menu-dropdown" onClick={(e) => e.stopPropagation()}>
                <button className="menu-dropdown-item" onClick={() => { setDashboardMode("classic"); setActiveMenu(null); }}>{language === "zh" ? "经典工作台" : "Classic Workspace"}</button>
                <button className="menu-dropdown-item" onClick={() => { setDashboardMode("dashboard"); setActiveMenu(null); }}>{t.dashboardCanvas}</button>
                <button className="menu-dropdown-item" onClick={() => { setActiveLeftTab("widgets"); setActiveMenu(null); }}>{t.widgetPalette}</button>
                <div className="menu-dropdown-divider" />
                <button className="menu-dropdown-item" onClick={() => { setShowLogs((v) => !v); setActiveMenu(null); }}>{t.toggleConsole}</button>
                <button className="menu-dropdown-item" onClick={() => { setLogTab("gdb"); setShowLogs(true); setActiveMenu(null); }}>GDB Console</button>
                <button className="menu-dropdown-item" onClick={() => { setLogTab("openocd"); setShowLogs(true); setActiveMenu(null); }}>OpenOCD Console</button>
                <button className="menu-dropdown-item" onClick={() => { setLogTab("serial"); setShowLogs(true); setActiveMenu(null); }}>Serial Console</button>
                <div className="menu-dropdown-divider" />
                <button className="menu-dropdown-item" onClick={() => { resetWorkspaceLayout(); setActiveMenu(null); }}>{t.resetLayout}</button>
                <div className="menu-dropdown-label">{t.layoutPreset}</div>
                {Object.entries(LAYOUT_PRESETS).map(([key]) => (
                  <button key={key} className="menu-dropdown-item" onClick={() => { applyLayoutPreset(key as LayoutPreset); setActiveMenu(null); }}>
                    {t[key as keyof typeof t] || key}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="menu-root">
            <button className={`menu-button${activeMenu === "variables" ? " active" : ""}`} onClick={(e) => toggleMenu("variables", e)}>{language === "zh" ? "选择变量" : "Variables"}</button>
            {activeMenu === "variables" && (
              <div className="menu-dropdown" onClick={(e) => e.stopPropagation()}>
                <button className="menu-dropdown-item" onClick={() => { setVariablePickerOpen(true); setActiveMenu(null); if (variableTree.length === 0 && gdbStatus.running) loadGlobalVariables(); }}>{t.variablePicker}</button>
                <button className="menu-dropdown-item" onClick={() => { setSymbolBrowserOpen(true); setActiveMenu(null); if (symbols.length === 0) loadElfSymbols(); }}>{t.symbolBrowser}</button>
                <div className="menu-dropdown-divider" />
                <button className="menu-dropdown-item" onClick={() => { startWatchPolling(); setActiveMenu(null); }}>{t.startWatch}</button>
                <button className="menu-dropdown-item" onClick={() => { stopWatchPolling(); setActiveMenu(null); }}>{t.stopWatch}</button>
                <button className="menu-dropdown-item" onClick={() => { clearWatch(); setActiveMenu(null); }}>{language === "zh" ? "清空监视" : "Clear Watch"}</button>
              </div>
            )}
          </div>
          <div className="menu-root">
            <button className={`menu-button${activeMenu === "tools" ? " active" : ""}`} onClick={(e) => toggleMenu("tools", e)}>{language === "zh" ? "工具" : "Tools"}</button>
            {activeMenu === "tools" && (
              <div className="menu-dropdown" onClick={(e) => e.stopPropagation()}>
                <button className="menu-dropdown-item" onClick={() => { setCommandPaletteOpen(true); setActiveMenu(null); }}>{t.commandPalette}<span className="menu-shortcut">Ctrl+K</span></button>
                <div className="menu-dropdown-divider" />
                <button className="menu-dropdown-item" onClick={() => { setDebugSnapshotOpen(true); setActiveMenu(null); }}>{t.debugSnapshot}</button>
                <button className="menu-dropdown-item" onClick={() => { setAgentBridgeOpen(true); setActiveMenu(null); }}>{t.agentBridge}</button>
                <button className="menu-dropdown-item" onClick={() => { setDevToolsOpen(true); setActiveMenu(null); }}>{t.toggleDevTools}</button>
                <div className="menu-dropdown-divider" />
                <button className="menu-dropdown-item" onClick={() => exportWatchDataCsv()}>{t.exportWatchDataCsv}</button>
              </div>
            )}
          </div>
          <div className="menu-root">
            <button className="menu-button" onClick={(e) => { e.stopPropagation(); setSettingsOpen(true); }}>{t.settings}</button>
          </div>
        </nav>

        <div className="topbar-drag-spacer" data-tauri-drag-region />

        <div className="profile-display">
          <span className="profile-name workspace-title-chip" onClick={openRenameWorkspaceDialog} title={currentWorkspacePath || workspaceName}>
            <span className="workspace-title-prefix">{t.workspaceTitlePrefix}:</span>
            <span className="workspace-title-name">{workspaceName || "Untitled Workspace"}</span>
            {workspaceDirty && <span className="workspace-title-dirty"> *</span>}
            <span className="profile-edit-icon">&#9998;</span>
          </span>
        </div>

        <div className="top-status">
          <span><span className={ocdOk ? "badge badge-ok" : ocdStatus.running ? "badge badge-stale" : "badge badge-neutral"}>
            {t.openocd}: {ocdOk ? "Ready" : ocdStatus.running ? "Starting" : "Stopped"}
          </span></span>
          <span><span className={gdbOk ? "badge badge-ok" : gdbStatus.running ? "badge badge-stale" : "badge badge-neutral"}>
            {t.gdb}: {gdbOk ? "Connected" : gdbStatus.running ? "Running" : "Stopped"}
          </span></span>
          <span><span className={ocdOk ? "debug-status-chip ready" : ocdStatus.running ? "debug-status-chip warning" : "debug-status-chip stopped"}>{t.openocd}: {ocdOk ? "Ready" : ocdStatus.running ? "Starting" : "Stopped"}</span></span>
          <span><span className={gdbOk ? "debug-status-chip ready" : gdbStatus.running ? "debug-status-chip warning" : "debug-status-chip stopped"}>{t.gdb}: {gdbOk ? "Connected" : gdbStatus.running ? "Running" : "Stopped"}</span></span>
          <span><span className={gdbStatus.target_state === "running" ? "debug-status-chip ready" : "debug-status-chip stopped"}>{t.target}: {gdbStatus.target_state === "running" ? t.running : t.stopped}</span></span>
          {watchRunning ? (
            <span className="debug-status-chip ready">Watch: {watchInterval}ms · S#{watchSessionId}</span>
          ) : (
            <span className="debug-status-chip stopped">{t.watchStopped}</span>
          )}
        </div>

        <div className="window-controls">
          <button
            className="window-control-button" type="button" title="Minimize" aria-label="Minimize"
            onPointerDown={stopWindowButtonEvent} onMouseDown={stopWindowButtonEvent} onDoubleClick={stopWindowButtonEvent}
            onClick={stopWindowButtonEvent}
            onPointerUp={(e) => { stopWindowButtonEvent(e); void handleWindowMinimize(); }}
          >─</button>
          <button
            className="window-control-button" type="button" title="Maximize / Restore" aria-label="Maximize / Restore"
            onPointerDown={stopWindowButtonEvent} onMouseDown={stopWindowButtonEvent} onDoubleClick={stopWindowButtonEvent}
            onClick={stopWindowButtonEvent}
            onPointerUp={(e) => { stopWindowButtonEvent(e); void handleWindowMaximize(); }}
          >□</button>
          <button
            className="window-control-button window-control-close" type="button" title="Close" aria-label="Close"
            onPointerDown={stopWindowButtonEvent} onMouseDown={stopWindowButtonEvent} onDoubleClick={stopWindowButtonEvent}
            onClick={stopWindowButtonEvent}
            onPointerUp={(e) => { stopWindowButtonEvent(e); void handleWindowClose(); }}
          >×</button>
        </div>
      </header>

      {/* ── Watch Quick Controls ──────────────────────────────────── */}
      <div className="watch-quickbar">
        <div className="watch-quickbar-left">
          <span className="watch-quickbar-title">{t.watchVariables || "Watch"}</span>
          <span className={`watch-status-pill ${watchRunning ? "running" : "stopped"}`}>
            {watchRunning ? t.running : t.watchStopped}
          </span>
          <span className="watch-quickbar-stat">
            {watchVars.filter(v => v.enabled).length}/{watchVars.length}
          </span>
        </div>
        <div className="watch-quickbar-actions">
          <input className="watch-quick-add-input" value={watchInput} onChange={(e) => setWatchInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") addWatch(); }}
            placeholder={language === "zh" ? "添加监视表达式..." : "Add watch expression..."} />
          <select className="watch-quick-type-select" value={valueType} onChange={(e) => setValueType(e.target.value as WatchVariable["value_type"] | "auto")}>
            <option value="auto">auto</option><option value="float">float</option><option value="u32">u32</option><option value="i32">i32</option>
            <option value="u16">u16</option><option value="i16">i16</option><option value="u8">u8</option><option value="i8">i8</option><option value="raw">raw</option>
          </select>
          <button onClick={addWatch} disabled={!watchInput.trim()}>{t.addWatch}</button>
          <button className="btn-accent" onClick={startWatchPolling} disabled={watchRunning || watchVars.length === 0}>{t.startWatch}</button>
          <button onClick={stopWatchPolling} disabled={!watchRunning}>{t.stopWatch}</button>
          <button onClick={clearWatch} disabled={watchVars.length === 0}>{language === "zh" ? "清空监视" : "Clear Watch"}</button>
          <label className="watch-quick-interval">
            {t.interval}
            <input type="number" value={watchInterval} onChange={(e) => setWatchInterval(Number(e.target.value) || 500)} min={50} max={10000} />
          </label>
        </div>
      </div>

      {profileMessage && (
        <div className={`profile-toast profile-toast-${profileMessage.type}`}>
          {profileMessage.text}
        </div>
      )}

      <div className="workbench" style={{ gridTemplateColumns: `56px ${workspaceLayout.leftWidth}px 6px minmax(0, 1fr) 6px ${workspaceLayout.rightWidth}px` }}>

        {/* ════════════ LEFT TAB RAIL ════════════ */}
        <div className="left-tab-rail">
          {([
            { id: "device" as LeftWorkbenchTab, icon: "🔌", label: language === "zh" ? "设备" : "Device", shortcut: "Ctrl+1" },
            { id: "variables" as LeftWorkbenchTab, icon: "𝑥", label: language === "zh" ? "变量" : "Variables", shortcut: "Ctrl+2" },
            { id: "watch" as LeftWorkbenchTab, icon: "👁", label: language === "zh" ? "监视" : "Watch", shortcut: "Ctrl+3" },
            { id: "widgets" as LeftWorkbenchTab, icon: "▦", label: language === "zh" ? "组件" : "Widgets", shortcut: "Ctrl+4" },
            { id: "stream" as LeftWorkbenchTab, icon: "⇄", label: language === "zh" ? "串口" : "Stream", shortcut: "Ctrl+5" },
          ]).map(tab => (
            <button key={tab.id} className={`left-tab-button${activeLeftTab === tab.id ? " active" : ""}`}
              onClick={() => setActiveLeftTab(tab.id)} title={`${tab.label} (${formatShortcut(tab.shortcut)})`}>
              <span className="left-tab-icon">{tab.icon}</span>
            </button>
          ))}
        </div>

        {/* ════════════ ACTIVE SIDE PANEL ════════════ */}
        <aside className="active-side-panel">
          <div className="side-panel-header">
            <span className="side-panel-title">{({device:t.deviceTab,variables:language==="zh"?"变量":"Variables",watch:language==="zh"?"监视":"Watch",widgets:t.widgetsTab,stream:t.streamTab})[activeLeftTab]}</span>
            <span className="side-panel-subtitle">{({device:language==="zh"?"连接、路径、状态":"Connect, Paths, Status",variables:language==="zh"?"ELF 变量树与符号":"ELF Variable Tree & Symbols",watch:language==="zh"?"监视表达式与采样":"Watch Expressions & Sampling",widgets:language==="zh"?"仪表盘组件配置":"Dashboard Widget Config",stream:language==="zh"?"串口数据流":"Serial Data Stream"})[activeLeftTab]}</span>
          </div>
          <div className="side-panel-body">

          {activeLeftTab === "device" && (<>

          {/* ── Connect to Device ──────────────────────────────── */}
          <div className="panel device-card">
            <h3 className="panel-title">{t.connectToDevice}</h3>

            {/* ELF File */}
            <label className="panel-label"><span>{t.elfPath}</span></label>
            <div className="path-input-row">
              <input type="text" value={elfPath} onChange={(e) => setElfPath(e.target.value)} placeholder="path/to/file.elf" />
              <button className="browse-button" onClick={() => pickFile(setElfPath, [{ name: "ELF", extensions: ["elf", "axf", "out"] }])}>{t.browse}</button>
            </div>

            {/* Device Profile */}
            <label className="panel-label"><span>{t.deviceProfile}</span></label>
            <select value={deviceProfile} onChange={(e) => {
              setDeviceProfile(e.target.value);
              const p = DEVICE_PROFILES[e.target.value];
              if (p) { setOcdMode(p.ocdMode); if (p.interfaceCfg) setInterfaceCfg(p.interfaceCfg); if (p.targetCfg) setTargetCfg(p.targetCfg); if (p.adapterSpeed) setAdapterSpeed(p.adapterSpeed); if (p.cfgFile) setOcdCfgFile(p.cfgFile); }
            }}>
              {Object.entries(DEVICE_PROFILES).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
            </select>

            {/* Status chips */}
            <div className="status-chips">
              <span className={ocdStatus.running ? (ocdStatus.gdb_server_ready ? "badge badge-ok" : "badge badge-stale") : "badge badge-neutral"}>
                OCD: {ocdStatus.running ? (ocdStatus.gdb_server_ready ? t.ready : t.starting) : t.stopped}
              </span>
              <span className={gdbStatus.running ? (gdbStatus.connected_to_target ? "badge badge-ok" : "badge badge-stale") : "badge badge-neutral"}>
                GDB: {gdbStatus.running ? (gdbStatus.connected_to_target ? t.connected : t.running) : t.stopped}
              </span>
              <span className={gdbStatus.target_state === "running" ? "badge badge-accent" : gdbStatus.target_state === "stopped" ? "badge badge-ok" : "badge badge-neutral"}>
                {gdbStatus.target_state === "running" ? t.running : gdbStatus.target_state === "stopped" ? t.stopped : "—"}
              </span>
            </div>

            {/* Connect / Disconnect */}
            <button
              className={isDeviceConnected ? "disconnect-device-button" : "connect-button"}
              disabled={connectLoading || disconnectLoading}
              onClick={isDeviceConnected ? disconnectDevice : connectToDevice}
            >
              {connectLoading ? connectStep || "..." : disconnectLoading ? t.disconnecting : isDeviceConnected ? t.disconnect : t.connectToDevice}
            </button>
            {connectError && <p className="error">{connectError}</p>}

            {/* Advanced: OpenOCD config + Manual Controls */}
            <div className="panel-divider" />
            <div className="collapsible-header" onClick={() => setShowManualControls(!showManualControls)}>
              <span className="arrow">{showManualControls ? "▼" : "▶"}</span> {language === "zh" ? "高级配置与手动控制" : "Advanced Config & Manual Controls"}
            </div>
            {showManualControls && (<>
              {ocdMode === "custom" ? (
                <>
                  <label className="panel-label"><span>{t.ocdCfgFile}</span></label>
                  <div className="path-input-row compact">
                    <input type="text" value={ocdCfgFile} onChange={(e) => setOcdCfgFile(e.target.value)} className="path-preview" />
                    <button className="browse-button" onClick={() => pickFile(setOcdCfgFile, [{ name: "OpenOCD Config", extensions: ["cfg"] }])}>{t.browse}</button>
                  </div>
                </>
              ) : (
                <div className="split-summary">
                  <span className="mono" style={{ fontSize: "0.72em", color: "var(--muted)" }}>{interfaceCfg} · {targetCfg} · {adapterSpeed}</span>
                </div>
              )}
              <div className="preview-box">{previewCommand()}</div>
              <div className="button-row" style={{ marginTop: 6 }}>
                <button onClick={startOpenOcd} disabled={ocdLoading || ocdStatus.running} className="btn-sm">{t.startOpenOcd}</button>
                <button onClick={stopOpenOcd} disabled={ocdLoading || !ocdStatus.running} className="btn-sm btn-secondary">{t.stopOpenOcd}</button>
                <button onClick={killAllOpenOcd} className="btn-sm btn-danger">{t.killAll}</button>
              </div>
              <div className="button-row">
                <button onClick={startGdb} disabled={gdbLoading || gdbStatus.running} className="btn-sm">{t.startGdb}</button>
                <button onClick={stopGdb} disabled={gdbLoading || !gdbStatus.running} className="btn-sm btn-secondary">{t.stopGdb}</button>
                <button onClick={connectToOpenOcd} disabled={!gdbStatus.running} className="btn-sm btn-accent">{t.connect}</button>
              </div>
              <div className="button-row">
                <button onClick={continueTarget} disabled={!gdbStatus.running} className="btn-sm">{t.continue_}</button>
                <button onClick={interruptTarget} disabled={!gdbStatus.running} className="btn-sm">{t.interrupt}</button>
                <button onClick={resetHaltTarget} disabled={!gdbStatus.running} className="btn-sm">{t.resetHalt}</button>
                <button onClick={resetRunTarget} disabled={!gdbStatus.running} className="btn-sm">{t.resetRun}</button>
              </div>
              {ocdError && <p className="error" style={{ fontSize: "0.75em" }}>{ocdError}</p>}
              {gdbError && <p className="error" style={{ fontSize: "0.75em" }}>{gdbError}</p>}
            </>)}
          </div>
          </>)}
          {activeLeftTab === "watch" && (<>

          {/* ── Add Watch ───────────────────────────────────── */}
          <div className="panel">
            <h3 className="panel-title">{t.addWatch}</h3>
            <div className="panel-row">
              <input
                type="text" value={watchInput}
                onChange={(e) => setWatchInput(e.target.value)}
                placeholder="uwTick or ins_data.yaw"
                className="watch-input"
                onKeyDown={(e) => { if (e.key === "Enter") addWatch(); }}
              />
            </div>
            <div className="panel-row" style={{ gap: "6px" }}>
              <select value={valueType} onChange={(e) => setValueType(e.target.value as WatchVariable["value_type"] | "auto")} className="watch-mode-select" style={{ flex: 1 }}>
                <option value="auto">Auto</option>
                <option value="u32">u32</option>
                <option value="i32">i32</option>
                <option value="float">float</option>
                <option value="u16">u16</option>
                <option value="i16">i16</option>
                <option value="u8">u8</option>
                <option value="i8">i8</option>
                <option value="raw">raw</option>
              </select>
              <button onClick={addWatch} disabled={!watchInput.trim()} className="btn-sm">Add</button>
            </div>

            {/* Browse Symbols button */}
            <div className="panel-row" style={{ marginTop: "4px" }}>
              <button className="btn-sm btn-secondary" style={{ flex: 1 }} onClick={() => {
                setSymbolBrowserOpen(true);
                if (symbols.length === 0) loadElfSymbols();
              }}>{t.browseSymbols}</button>
            </div>

            {/* Quick Templates */}
            {watchVars.length === 0 && (
              <>
                <div className="panel-divider" />
                <div className="panel-label"><span>{t.quickTemplates}</span></div>
                <div className="template-chips">
                  {["uwTick", "ins_data.yaw", "ins_data.roll", "ins_data.pitch"].map((tpl) => { const autoType = (tpl.includes("yaw") || tpl.includes("roll") || tpl.includes("pitch") ? "float" : "u32") as WatchVariable["value_type"]; return (
                    <ExpressionDragSource key={tpl} expression={tpl} valueType={autoType} source="quickTemplate" className="template-chip" onClick={()=>{setWatchInput(tpl);setValueType(autoType);}} onBeginDrag={beginExpressionPointerDrag}>{tpl}</ExpressionDragSource>
                  );})}
                </div>
              </>
            )}

            {/* Recent Expressions */}
            {recentWatchExpressions.length > 0 && (
              <>
                <div className="panel-divider" />
                <div className="panel-label"><span>{t.recentExpressions}</span></div>
                <div className="recent-expressions">
                  {recentWatchExpressions.slice(0, 5).map((expr) => (
                    <span key={expr} className="recent-expr-chip expression-draggable" draggable onDragStart={(ev)=>{const p=makeExpressionDragPayload({expression:expr,valueType:inferValueTypeFromExpression(expr),source:"recent",label:expr});ev.dataTransfer.setData("application/octolink-expression",p);ev.dataTransfer.setData("text/plain",expr);ev.dataTransfer.effectAllowed="copy";}} onClick={() => setWatchInput(expr)}>{expr}</span>
                  ))}
                </div>
              </>
            )}

            {/* Watch Mode */}
            <div className="panel-divider" />
            <label className="panel-label">
              <span>{t.watchMode}</span>
              <select value={watchMode} onChange={(e) => setWatchMode(e.target.value as WatchMode)} className="watch-mode-select">
                <option value="gdb_display_poll">GDB Display Poll (recommended)</option>
                <option value="openocd_memory_sample">OpenOCD Memory Sample</option>
                <option value="halted_snapshot">Halted Snapshot</option>
                <option value="sample_running">GDB Sample Running</option>
                <option value="halt_read_resume">Halt → Read → Resume</option>
                <option value="running_read">Running Read (Exp.)</option>
              </select>
            </label>
            {(watchMode === "sample_running" || watchMode === "openocd_memory_sample") && (
              <label className="panel-label">
                <span>{t.runBeforeHalt} (ms)</span>
                <input type="number" value={runBeforeHaltMs} min={50} max={1000}
                  onChange={(e) => setRunBeforeHaltMs(Math.max(50, Math.min(1000, Number(e.target.value) || 100)))}
                  className="watch-interval-input" />
              </label>
            )}

            {/* Watch controls */}
            <div className="panel-divider" />
            <div className="panel-row">
              {!watchRunning ? (
                <button onClick={startWatchPolling} disabled={watchVars.length === 0 || !gdbStatus.connected_to_target} className="btn-sm btn-accent">
                  {t.startWatch}
                </button>
              ) : (
                <button onClick={stopWatchPolling} className="btn-sm btn-danger">{t.stopWatch}</button>
              )}
              <button onClick={clearWatch} disabled={watchVars.length === 0} className="btn-sm btn-secondary">{t.clear}</button>
            </div>
            <label className="watch-interval-label">
              <span>{t.interval}</span>
              <input type="number" value={watchInterval} min={100} max={10000}
                onChange={(e) => setWatchInterval(Math.max(100, Math.min(10000, Number(e.target.value) || 500)))}
                className="watch-interval-input" />
              <span>ms</span>
            </label>
            {watchPollInfo && (
              <div className="watch-poll-info" style={{ marginTop: "0.3em" }}>
                <span>Target: <strong>{watchPollInfo.targetBefore}</strong>→<strong>{watchPollInfo.targetAfter}</strong></span>
                {lastPollStatus && <span className={lastPollStatus === "ok" ? "status-ok" : lastPollStatus === "error" ? "status-error" : "status-warn"}>{lastPollStatus}</span>}
                {lastPollElapsed != null && <span>{lastPollElapsed}ms</span>}
                {skippedPolls > 0 && <span className="badge badge-neutral">Skip:{skippedPolls}</span>}
              </div>
            )}
            {watchPollInfo?.error && <p className="error" style={{ fontSize: "0.75em" }}>{watchPollInfo.error}</p>}
            {watchPollInfo?.warning && <p className="watch-warning" style={{ fontSize: "0.72em" }}>{watchPollInfo.warning}</p>}
            {watchPollInfo?.steps && watchPollInfo.steps.length > 0 && (
              <span className="watch-steps">{watchPollInfo.steps.join(" → ")}</span>
            )}
            {watchError && <p className="error">{watchError}</p>}
          </div>

          {/* ── Selected Variable ─────────────────────────────── */}
          <div className="panel selected-variable-panel">
            <h3 className="panel-title">{t.selectedVariable}</h3>
            {selectedWatchId && watchVars.find((v) => v.id === selectedWatchId) ? (() => {
              const v = watchVars.find((w) => w.id === selectedWatchId)!;
              const varIndex = watchVars.indexOf(v);
              const cfg = getPlotConfigForVar(v, varIndex);
              return (
                <>
                  <div className="inspector-row"><span className="label">Expr</span><ExpressionDragSource expression={v.expression} valueType={v.value_type} source="watch" label={v.expression} className="mono" onBeginDrag={beginExpressionPointerDrag}><span style={{fontSize:"0.82em"}}>{v.expression}</span></ExpressionDragSource></div>
                  <div className="inspector-row"><span className="label">Type</span><span>{v.value_type}</span></div>
                  <div className="inspector-row"><span className="label">Value</span><span className="watch-value">{v.value ?? "—"}</span></div>
                  <div className="inspector-row"><span className="label">Status</span>
                    {v.stale ? <span className="badge badge-stale">Stale</span>
                      : v.last_update_ms == null ? <span className="badge badge-neutral">—</span>
                      : v.error ? <span className="badge badge-missing">Error</span>
                      : <span className="badge badge-ok">OK</span>}
                  </div>
                  {v.resolved && <div className="inspector-row"><span className="label">{t.address}</span><span className="mono">{v.resolved.addressRaw}</span></div>}
                  <div className="inspector-row"><span className="label">{t.success}</span><span>{v.success_count}</span></div>
                  <div className="inspector-row"><span className="label">{t.errors}</span><span>{v.error_count}</span></div>
                  {v.last_error && <div className="inspector-row"><span className="label">{t.lastError}</span><span className="eval-error-text">{v.last_error}</span></div>}
                  {v.raw_response && <div className="inspector-row full-width"><span className="label">{t.raw}</span><span className="mono eval-raw selected-variable-raw">{v.raw_response}</span></div>}
                  {watchHistoryRef.current[v.id] && (() => {
                    const stats = computeWatchStats(watchHistoryRef.current[v.id], chartWindowSec * 1000);
                    return (
                      <>
                        <div className="inspector-row"><span className="label">{t.history}</span><span>{stats.count} pts</span></div>
                        {stats.min !== null && <div className="inspector-row"><span className="label">{t.min_}</span><span className="mono" style={{fontSize:"0.78em"}}>{Number.isFinite(stats.min) ? stats.min.toFixed(4) : '—'}</span></div>}
                        {stats.max !== null && <div className="inspector-row"><span className="label">{t.max_}</span><span className="mono" style={{fontSize:"0.78em"}}>{Number.isFinite(stats.max) ? stats.max.toFixed(4) : '—'}</span></div>}
                        {stats.mean !== null && <div className="inspector-row"><span className="label">{t.mean}</span><span className="mono" style={{fontSize:"0.78em"}}>{stats.mean.toFixed(4)}</span></div>}
                        {stats.delta !== null && <div className="inspector-row"><span className="label">{t.delta}</span><span className={`mono ${(stats.delta ?? 0) > 0 ? 'trend-up' : (stats.delta ?? 0) < 0 ? 'trend-down' : ''}`} style={{fontSize:"0.78em"}}>{(stats.delta >= 0 ? '+' : '')}{stats.delta.toFixed(4)}</span></div>}
                        {stats.slopePerSec !== null && <div className="inspector-row"><span className="label">{t.slope}</span><span className="mono" style={{fontSize:"0.78em"}}>{stats.slopePerSec.toFixed(4)}/s</span></div>}
                      </>
                    );
                  })()}

                  {/* ── Plot Settings ────────────────────────────── */}
                  <div className="panel-divider" />
                  <h4 className="plot-settings-title">{t.plotSettings}</h4>
                  <div className="plot-settings">
                    <label className="plot-settings-row">
                      <span className="plot-settings-label">{t.visibleInPlot}</span>
                      <input type="checkbox" checked={cfg.visible}
                        onChange={(e) => updatePlotChannelConfig(v.id, { visible: e.target.checked })} />
                    </label>
                    <div className="plot-settings-row">
                      <span className="plot-settings-label">{t.color}</span>
                      <input type="color" className="color-input" value={cfg.color}
                        onChange={(e) => updatePlotChannelConfig(v.id, { color: e.target.value })} />
                    </div>
                    <div className="plot-settings-row">
                      <span className="plot-settings-label">{t.lineWidth}</span>
                      <div className="range-row">
                        <input type="range" min={0.5} max={5} step={0.5} value={cfg.lineWidth}
                          onChange={(e) => updatePlotChannelConfig(v.id, { lineWidth: Number(e.target.value) })} />
                        <span className="plot-settings-value">{cfg.lineWidth}</span>
                      </div>
                    </div>
                    <div className="plot-settings-row">
                      <span className="plot-settings-label">{t.yMode}</span>
                      <select value={cfg.yMode}
                        onChange={(e) => updatePlotChannelConfig(v.id, { yMode: e.target.value as "auto" | "manual" })}>
                        <option value="auto">{t.auto}</option>
                        <option value="manual">{t.manual}</option>
                      </select>
                    </div>
                    {cfg.yMode === "manual" && (
                      <>
                        <div className="plot-settings-row">
                          <span className="plot-settings-label">{t.yMin}</span>
                          <input type="number" value={cfg.yMin ?? ""} placeholder="auto"
                            onChange={(e) => updatePlotChannelConfig(v.id, { yMin: e.target.value ? Number(e.target.value) : undefined })} />
                        </div>
                        <div className="plot-settings-row">
                          <span className="plot-settings-label">{t.yMax}</span>
                          <input type="number" value={cfg.yMax ?? ""} placeholder="auto"
                            onChange={(e) => updatePlotChannelConfig(v.id, { yMax: e.target.value ? Number(e.target.value) : undefined })} />
                        </div>
                        <div className="mini-hint">{t.manualYHint}</div>
                      </>
                    )}
                    <div className="plot-settings-row">
                      <span className="plot-settings-label">{t.yScale}</span>
                      <div className="range-row">
                        <input type="range" min={0.25} max={8} step={0.25} value={cfg.yScale}
                          onChange={(e) => updatePlotChannelConfig(v.id, { yScale: Number(e.target.value) })} />
                        <span className="plot-settings-value">{cfg.yScale}x</span>
                      </div>
                    </div>
                    <button className="btn-sm btn-secondary style-reset-button" onClick={() => resetPlotChannelConfig(v.id, varIndex)}>
                      {t.resetStyle}
                    </button>
                  </div>
                </>
              );
            })() : (
              <p className="watch-hint">{t.selectFromRight}</p>
            )}
          </div>

          {/* ── Watch Summary ─────────────────────────────────── */}
          <div className="panel" style={{ flexShrink: 0 }}>
            <h3 className="panel-title">{t.watchSummary}</h3>
            <div className="inspector-row"><span className="label">{t.variables}</span><span>{watchVars.length}</span></div>
            <div className="inspector-row"><span className="label">{t.enabled}</span><span>{watchVars.filter((v) => v.enabled).length}</span></div>
            <div className="inspector-row"><span className="label">{t.mode}</span><span style={{ fontSize: "0.78em" }}>{watchMode}</span></div>
            <div className="inspector-row"><span className="label">{t.pollStatus}</span><span>{lastPollStatus || "—"}</span></div>
            {lastPollElapsed != null && <div className="inspector-row"><span className="label">{t.elapsed}</span><span>{lastPollElapsed}ms</span></div>}
          </div>
          </>)}
          {activeLeftTab === "variables" && (<>
            <div className="panel"><h3 className="panel-title">{t.variablesTab}</h3>
              <div className="panel-row"><button className="btn-sm btn-accent" style={{flex:1}} onClick={() => { setVariablePickerOpen(true); if (variableTree.length === 0 && gdbStatus.running) loadGlobalVariables(); }}>{t.variablePicker}</button></div>
              <div className="panel-row"><button className="btn-sm btn-secondary" style={{flex:1}} onClick={() => { setSymbolBrowserOpen(true); if (symbols.length === 0) loadElfSymbols(); }}>{t.symbolBrowser}</button></div>
              {recentAddedExpressions.length > 0 && <div className="panel"><div className="panel-label"><span>{t.recentAdded}</span></div><div style={{display:"flex",gap:4,flexWrap:"wrap"}}>{recentAddedExpressions.slice(0,8).map(e=><span key={e} className="recent-expression-chip expression-draggable" title={e} draggable onDragStart={(ev)=>{const p=makeExpressionDragPayload({expression:e,valueType:inferValueTypeFromExpression(e),source:"recent",label:e});ev.dataTransfer.setData("application/octolink-expression",p);ev.dataTransfer.setData("text/plain",e);ev.dataTransfer.effectAllowed="copy";}}>{e}</span>)}</div></div>}
              <div className="panel"><div className="panel-label"><span>{t.quickTemplates}</span></div><div className="template-chips">{["uwTick","ins_data.yaw","ins_data.roll","ins_data.pitch"].map(tpl=>{const vt=(tpl.includes("yaw")||tpl.includes("roll")||tpl.includes("pitch")?"float":"u32") as WatchVariable["value_type"];return <span key={tpl} className="template-chip expression-draggable" draggable onDragStart={(ev)=>{const p=makeExpressionDragPayload({expression:tpl,valueType:vt,source:"quickTemplate",label:tpl});ev.dataTransfer.setData("application/octolink-expression",p);ev.dataTransfer.setData("text/plain",tpl);ev.dataTransfer.effectAllowed="copy";}} onClick={()=>{setWatchInput(tpl);setValueType(vt);addWatch();}}>{tpl}</span>})}</div></div>
            </div>
          </>)}
          {activeLeftTab === "widgets" && (<>
            <div className="panel"><h3 className="panel-title">{t.widgetGallery || t.widgetsTab}</h3>
              <p style={{fontSize:"0.75em",color:"var(--muted)",marginBottom:8}}>{t.widgetGalleryHint || (language==="zh"?"拖拽组件到画布":"Drag a component to the canvas")}</p>
              <div className="widget-catalog-grid">
                {WIDGET_CATALOG.map(item => {
                  const tk = t as Record<string,string>;
                  return (
                    <div key={item.type} className={`widget-catalog-card${paletteDrag?.type === item.type && paletteDrag.active ? " dragging" : ""}`}
                      draggable
                      onDragStart={e => { e.dataTransfer.setData("application/octolink-widget-type", item.type); e.dataTransfer.setData("text/plain", item.type); e.dataTransfer.effectAllowed = "copy"; }}
                      onPointerDown={(e) => beginPalettePointerDrag(e, item.type)}
                      onDoubleClick={() => addWidgetAt(item.type)}
                    >
                      <div className="widget-catalog-preview">
                        <WidgetCatalogPreview type={item.type} />
                      </div>
                      <div className="widget-catalog-info">
                        <div className="widget-catalog-title">{tk[item.titleKey] || item.type}</div>
                        <div className="widget-catalog-desc">{tk[item.descKey] || ""}</div>
                        <div className="widget-catalog-meta">
                          <span className="widget-catalog-size">{item.defaultSize.w}×{item.defaultSize.h}</span>
                          {item.tags.map(tag => <span key={tag} className="widget-catalog-tag">{tag}</span>)}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </>)}
          {activeLeftTab === "widgets" && (<>
            <div className="panel"><h3 className="panel-title">{t.canvasTab}</h3>
              <div style={{marginBottom:8}}>
                <button className="btn-sm btn-secondary" onClick={()=>setDashboardMode(dashboardMode==="dashboard"?"classic":"dashboard")}>{dashboardMode==="dashboard"?(language==="zh"?"经典":"Classic"):(language==="zh"?"仪表盘":"Dashboard")}</button>
              </div>
              <div style={{fontSize:"0.72em",color:"var(--muted)",marginBottom:4}}>{currentDashboardPath ? (currentDashboardPath.split(/[\\/]/).pop() || currentDashboardPath) : (language==="zh"?"未保存":"Unsaved")}{dashboardDirty ? " *" : ""}</div>
              <div style={{fontSize:"0.72em",color:"var(--muted)",marginBottom:8}}>{dashboardCanvas.widgets.length} widgets · {dashboardCanvas.layout.cols}×{dashboardCanvas.layout.rowHeight}px</div>
              {selectedWidgetId && (()=>{const w=dashboardCanvas.widgets.find(x=>x.id===selectedWidgetId);if(!w)return null;return <div><h4 style={{fontSize:"0.82em",margin:"0 0 4px"}}>{w.title} <span className="dashboard-widget-type-badge">{w.type}</span></h4><div style={{fontSize:"0.72em",color:"var(--muted)"}}>Layout: x={w.layout.x} y={w.layout.y} w={w.layout.w} h={w.layout.h}</div></div>;})()}
              {!selectedWidgetId && <div style={{color:"var(--muted)",fontSize:"0.82em"}}>{t.selectWidgetHint}</div>}
            </div>
          </>)}
          {activeLeftTab === "stream" && (<>
            <div className="panel">
              <h3 className="panel-title">{t.streamTab}</h3>
              <div style={{fontSize:12,color:"var(--muted)",marginBottom:8}}>{t.streamSubtitle}</div>
            </div>
            <div className="panel"><h3 className="panel-title">{t.serialConnection}</h3>
              <div className="panel-row" style={{display:"flex",gap:6}}>
                <div className="serial-field-label" style={{flex:1}}>
                  <span>{t.serialPort}</span>
                  <select className="serial-control" value={serialPortName} onChange={e => setSerialPortName(e.target.value)}>
                    {serialPorts.length === 0 && <option value="">—</option>}
                    {serialPorts.map(p => <option key={p.portName} value={p.portName}>{p.portName}{p.product ? ` (${p.product})` : ""}</option>)}
                  </select>
                </div>
                <button className="serial-small-button" onClick={refreshSerialPorts} title={t.refreshPorts} style={{alignSelf:"flex-end",width:44}}>{t.refreshPorts}</button>
              </div>
              <div className="panel-row">
                <div className="serial-field-label">
                  <span>{t.baudRate}</span>
                  <select className="serial-control" value={serialBaudRate} onChange={e => setSerialBaudRate(Number(e.target.value))}>
                    {[115200,460800,921600,1000000,2000000].map(b => <option key={b} value={b}>{b}</option>)}
                  </select>
                </div>
              </div>
              <div className="panel-row" style={{display:"flex",gap:6}}>
                <div className="serial-field-label"><span>{t.dataBits}</span><select className="serial-control" value={serialDataBits} onChange={e=>setSerialDataBits(Number(e.target.value))}>{[5,6,7,8].map(d=><option key={d} value={d}>{d}</option>)}</select></div>
                <div className="serial-field-label"><span>{t.parity}</span><select className="serial-control" value={serialParity} onChange={e=>setSerialParity(e.target.value)}>{["none","even","odd"].map(p=><option key={p} value={p}>{p}</option>)}</select></div>
                <div className="serial-field-label"><span>{t.stopBits}</span><select className="serial-control" value={serialStopBits} onChange={e=>setSerialStopBits(Number(e.target.value))}>{[1,2].map(s=><option key={s} value={s}>{s}</option>)}</select></div>
                <div className="serial-field-label"><span>{t.flowControl}</span><select className="serial-control" value={serialFlowControl} onChange={e=>setSerialFlowControl(e.target.value)}>{["none","software","hardware"].map(f=><option key={f} value={f}>{f}</option>)}</select></div>
              </div>
              <div className="panel-row" style={{display:"flex",gap:8,alignItems:"center"}}>
                {serialStatus.open ? (
                  <button className="serial-primary-button btn-danger" onClick={closeSerial}>{t.closeSerial}</button>
                ) : (
                  <button className="serial-primary-button btn-accent" onClick={openSerial}>{t.openSerial}</button>
                )}
                <span className={`serial-status-badge ${serialStatus.open?"badge-ok":"badge-neutral"}`}>{serialStatus.open ? t.serialOpen : t.serialClosed}</span>
              </div>
              {serialStatus.lastError && <p className="error" style={{fontSize:12,marginTop:4}}>{serialStatus.lastError}</p>}
              <div className="serial-status-row">
                <span className="serial-stat">{t.rxBytes}: {serialStatus.rxBytes}</span>
                <span className="serial-stat">{t.txBytes}: {serialStatus.txBytes}</span>
              </div>
            </div>
            <div className="panel serial-decoder-panel"><h3 className="panel-title">{t.decoder}</h3>
              <label className="serial-field-label full">
                <span>{t.decoder}</span>
                <select className="serial-control full" value={serialDecoderMode} onChange={e => { const m = e.target.value as StreamDecoderMode; setSerialDecoderMode(m); if (m === "raw") { setLogTab("serial"); setShowLogs(true); }}}>
                  <option value="raw">{t.decoderRaw}（{t.decoderRawHint}）</option>
                  <option value="line_kv">{t.decoderLineKv}（key=value）</option>
                  <option value="json_lines">{t.decoderJsonLines}</option>
                  <option value="octolink_binary">{t.decoderOctolinkBinary}</option>
                </select>
              </label>
              <div className="serial-action-grid">
                <button className="btn-sm btn-secondary" onClick={injectDemoSerialData}>{t.injectDemoData}</button>
                <button className="btn-sm btn-secondary" onClick={() => confirmAndClearStreamData(false)}>{t.clearStreamVariables}</button>
                <button className="btn-sm btn-secondary" onClick={() => confirmAndClearStreamData(true)}>{t.clearStreamAndTerminal}</button>
              </div>
              <div className="serial-console-hint">
                <span>{language === "zh" ? "原始终端也显示在下方，可打开底部完整控制台。" : "Raw terminal is shown below. You can also open the full bottom console."}</span>
                <button className="btn-link-inline" onClick={()=>{setLogTab("serial");setShowLogs(true);}}>{t.openFullConsole}</button>
              </div>
            </div>
            <div className="panel serial-terminal-hint-panel">
              <h3 className="panel-title">{t.rawTerminal}</h3>
              <p className="panel-hint" style={{fontSize:12,color:"var(--muted)",margin:"4px 0 8px"}}>
                {language === "zh"
                  ? "原始串口数据仅在底部控制台显示，避免重复渲染导致卡顿。"
                  : "Raw serial data is shown only in the bottom console to avoid duplicate rendering."}
              </p>
              <div className="panel-status-row" style={{fontSize:12,color:"var(--muted)",display:"flex",gap:12,marginBottom:8}}>
                <span>{t.rxBytes}: {serialStatus.rxBytes}</span>
                <span>{t.txBytes}: {serialStatus.txBytes}</span>
                <span>{t.decoder}: {serialDecoderMode}</span>
              </div>
              <button className="serial-primary-button" onClick={() => { setLogTab("serial"); setShowLogs(true); }}>{t.openFullConsole}</button>
            </div>
            <div className="panel">
              {Object.keys(streamVariables).length === 0 ? (
                <><h3 className="panel-title">{t.streamVariables}</h3><div style={{fontSize:12,color:"var(--muted)",padding:"8px 0"}}>{t.noStreamVars}</div></>
              ) : (
                <><h3 className="panel-title">{t.streamVariables} ({Object.keys(streamVariables).length})</h3>
                <div style={{fontSize:12,color:"var(--muted)",padding:"4px 0"}}>
                  {Object.keys(streamVariables).length} {t.streamVarsSummary}
                </div>
                <div className="stream-variable-list" style={{maxHeight:160}}>
                  {Object.values(streamVariables).slice(0, 8).map(sv => (
                    <div key={sv.key} className="stream-variable-item" style={{padding:"4px 8px"}}>
                      <div style={{display:"flex",alignItems:"center",gap:6}}>
                        <span className="stream-variable-name" title={sv.key} style={{flex:1}}>{sv.displayName ?? sv.name}</span>
                        <span className="stream-value-preview" style={{fontSize:12}}>{sv.lastDisplayValue ?? sv.lastRaw ?? "—"}</span>
                      </div>
                    </div>
                  ))}
                  {Object.keys(streamVariables).length > 8 && <div style={{fontSize:11,color:"var(--muted)",padding:"4px 0"}}>+{Object.keys(streamVariables).length - 8} more...</div>}
                </div></>
              )}
            </div>
            <div className="panel">
              <div style={{fontSize:12,color:"var(--muted)",display:"flex",alignItems:"center",gap:8}}>
                <span>{t.decoder}: {serialDecoderMode} · {t.streamVarCount}: {Object.keys(streamVariables).length}</span>
                {Object.keys(streamVariables).length > 0 && (
                  <button className="serial-small-button btn-secondary" onClick={() => confirmAndClearStreamData(false)}>{t.clearStreamVariables}</button>
                )}
              </div>
            </div>
          </>)}
          {activeLeftTab === "device" && (<>
            <div className="panel"><h3 className="panel-title">{t.toolsTab}</h3>
              <div style={{display:"flex",flexDirection:"column",gap:4}}>
                <button className="btn-sm btn-secondary" onClick={()=>setDebugSnapshotOpen(true)}>{t.debugSnapshot}</button>
                <button className="btn-sm btn-secondary" onClick={()=>setAgentBridgeOpen(true)}>{t.agentBridge}</button>
                <button className="btn-sm btn-secondary" onClick={()=>setDevToolsOpen(true)}>{t.developerTools}</button>
                <button className="btn-sm btn-secondary" onClick={()=>setCommandPaletteOpen(true)}>{t.commandPalette}</button>
                <button className="btn-sm btn-secondary" onClick={() => exportWatchDataCsv()}>{t.exportWatchDataCsv}</button>
              </div>
            </div>
          </>)}
          </div>{/* side-panel-body */}
        </aside>{/* active-side-panel */}

        {/* Resizer: side panel | main */}
        <div className="workspace-resizer vertical" onPointerDown={handleWsResizerDown("left")} />

        {/* ═══════════════════ CENTER STAGE ═══════════════════ */}
        <main className="center-stage" style={{ gridTemplateRows: `minmax(0, 1fr) 6px ${showLogs ? Math.max(120, workspaceLayout.consoleHeight) : 38}px` }}>

          {dashboardMode === "dashboard" ? (<>
            <div className="dashboard-canvas">
              <div className="dashboard-canvas-header">
                <h2>{t.dashboardCanvas}</h2>
                <span style={{fontSize:"0.75em",color:"var(--muted)"}}>{dashboardCanvas.widgets.length} widgets</span>
              </div>
              <div className="dashboard-canvas-grid" ref={dashboardGridRef} style={{ gridAutoRows: dashboardCanvas.layout.rowHeight }}
                onPointerDown={beginCanvasMarquee}
                onContextMenu={onCanvasContext}
                onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = "copy"; }}
                onDrop={(e) => { e.preventDefault(); e.stopPropagation(); const rawWidget = e.dataTransfer.getData("application/octolink-widget-type") || e.dataTransfer.getData("text/plain"); const type = WIDGET_CATALOG.some(c => c.type === rawWidget) ? rawWidget as DashboardWidgetType : null; if (type) { const pos = clientPointToGrid(e.clientX, e.clientY, type); addWidgetAt(type, pos); return; } const rawExpr = e.dataTransfer.getData("application/octolink-expression"); if (rawExpr) { handleCanvasExpressionDrop(e); } }}
              >
                {paletteDropPreview && (
                  <div className="dashboard-drop-preview" style={{ gridColumn: `${paletteDropPreview.x + 1} / span ${paletteDropPreview.w}`, gridRow: `${paletteDropPreview.y + 1} / span ${paletteDropPreview.h}` }} />
                )}
                {dashboardCanvas.widgets.map((widget) => (
                  <div key={widget.id}
                    data-dashboard-widget-id={widget.id}
                    className={`dashboard-widget${isPrimaryWidget(widget.id) ? " primary-selected" : ""}${isWidgetSelected(widget.id) && !isPrimaryWidget(widget.id) ? " multi-selected" : ""}${draggingWidgetId === widget.id ? " dragging" : ""}${bindingDropTargetId === widget.id ? " binding-drop-target" : ""}`}
                    style={{ gridColumn: `${widget.layout.x + 1} / span ${widget.layout.w}`, gridRow: `${widget.layout.y + 1} / span ${widget.layout.h}` }}
                    onClick={(e) => { e.stopPropagation(); if (e.ctrlKey || e.metaKey) toggleWidgetSelection(widget.id); else setSingleWidgetSelection(widget.id); }}
                    onContextMenu={(e) => onDashboardWidgetContext(e, widget.id)}
                    onDragOver={(e) => handleWidgetExpressionDragOver(e, widget.id)}
                    onDragLeave={() => setBindingDropTargetId(null)}
                    onDrop={(e) => handleWidgetExpressionDrop(e, widget.id)}
                  >
                    <div className="dashboard-widget-header" onPointerDown={(e) => beginWidgetMove(e, widget)}>
                      <span className="dashboard-widget-title">{widget.title}</span>
                      {(() => { const s = getWidgetBindingSummary(widget, dashboardRuntimeVars); return <span className={`widget-binding-status ${s.status}`} title={s.label}>{s.label}</span>; })()}
                      <span className="dashboard-widget-type-badge">{widget.type}</span>
                    </div>
                    <div className="dashboard-widget-body">
                      {renderDashboardWidget(widget, dashboardRuntimeVars, dashboardRuntimeHistoryRef, dashboardRuntimeVisibleIds, dashboardRuntimePlotConfig, chartWindowSec, chartVersion + _streamDataVersion, autoScaleY, chartYZoom, plotYScaleMode, plotXMode, plotXZoom, selectedWatchId, language, sessionMarkers)}
                    </div>
                    <div className="dashboard-widget-resize-handle" onPointerDown={(e) => beginWidgetResize(e, widget)} />
                  </div>
                ))}
                {dashboardCanvas.widgets.length === 0 && (
                  <div style={{ gridColumn: "1 / -1", padding: 40, textAlign: "center", color: "var(--muted)" }}>{t.noWidgetData}</div>
                )}
                {/* Marquee overlay */}
                {marqueeSelection?.active && (() => { const r = { left: Math.min(marqueeSelection.startX, marqueeSelection.currentX), top: Math.min(marqueeSelection.startY, marqueeSelection.currentY), width: Math.abs(marqueeSelection.currentX - marqueeSelection.startX), height: Math.abs(marqueeSelection.currentY - marqueeSelection.startY) }; return <div className="dashboard-marquee" style={{ left: r.left, top: r.top, width: r.width, height: r.height }} />; })()}
              </div>
            </div>
          {/* Resizer: plot | console */}
          <div className="workspace-resizer horizontal" onPointerDown={handleWsResizerDown("console")} />
          {/* ── Console (Logs) ─────────────────────────────────── */}
          <section className="console-panel">
            <div className="console-header" onClick={() => setShowLogs(!showLogs)}>
              <span className="arrow">{showLogs ? "▼" : "▶"}</span>
              <span>{t.console}</span>
              <div className="console-tabs">
                <button className={`log-tab ${logTab === "gdb" ? "active" : ""}`} onClick={(e) => { e.stopPropagation(); setLogTab("gdb"); }}>GDB</button>
                <button className={`log-tab ${logTab === "openocd" ? "active" : ""}`} onClick={(e) => { e.stopPropagation(); setLogTab("openocd"); }}>OpenOCD</button>
                <button className={`log-tab ${logTab === "serial" ? "active" : ""}`} onClick={(e) => { e.stopPropagation(); setLogTab("serial"); }}>Serial</button>
              </div>
              {showLogs && logTab !== "serial" && (
                <div className="console-controls" onClick={(e) => e.stopPropagation()}>
                  <label className="watch-interval-label" onClick={(e) => e.stopPropagation()}>
                    <input type="checkbox" checked={autoScrollLogs} onChange={(e) => setAutoScrollLogs(e.target.checked)} />
                    <span>{t.autoScroll}</span>
                  </label>
                  <label className="watch-interval-label" onClick={(e) => e.stopPropagation()}>
                    <input type="checkbox" checked={showVerboseLogs} onChange={(e) => setShowVerboseLogs(e.target.checked)} />
                    <span>{t.verbose}</span>
                  </label>
                </div>
              )}
            </div>
            {showLogs && logTab !== "serial" && (
              <div className="console-body">
                {(logTab === "gdb" ? gdbLogs : ocdLogs).length === 0 && (
                  <div className="log-empty">No {logTab.toUpperCase()} logs yet.</div>
                )}
                {(logTab === "gdb" ? gdbLogs : ocdLogs).map((line, i) => (
                  <div key={i} className={`log-line ${line.includes("[octolink]") ? "log-octolink" : line.includes("[stderr]") ? "log-stderr" : "log-stdout"}`}>
                    {line}
                  </div>
                ))}
                <div ref={logTab === "gdb" ? gdbLogEndRef : ocdLogEndRef} />
              </div>
            )}
            {showLogs && logTab === "serial" && (
              <div className="console-body console-body-serial">
                {renderSerialTerminalPanel()}
              </div>
            )}
          </section>
          </>) : (<>
          {/* ── Live Plot ──────────────────────────────────────── */}
          <section className="plot-panel">
            <div className="panel-header">
              <div>
                <h2>{t.livePlot}</h2>
                <p>{watchMode === "gdb_display_poll" ? "GDB Display Poll" : watchMode}</p>
              </div>
              <div className="plot-actions">
                {/* Source mode selector */}
                <label className="watch-interval-label">
                  <span>{language === "zh" ? "数据源" : "Source"}</span>
                  <select className="plot-mode-select" value={classicPlotSourceMode} onChange={(e) => { setClassicPlotSourceMode(e.target.value as ClassicPlotSourceMode); setChartVersion((v) => v + 1); }}>
                    <option value="gdb">GDB Watch</option>
                    <option value="stream">{language === "zh" ? "串口数据流" : "Serial Stream"}</option>
                    <option value="mixed">{language === "zh" ? "混合" : "Mixed"}</option>
                  </select>
                </label>
                {/* GDB watch controls */}
                {classicPlotSourceMode !== "stream" && (
                  !watchRunning ? (
                    <button onClick={startWatchPolling} disabled={watchVars.length === 0 || !gdbStatus.connected_to_target} className="btn-sm btn-accent">
                      {t.startWatch}
                    </button>
                  ) : (
                    <button onClick={stopWatchPolling} className="btn-sm btn-danger">{t.stopWatch}</button>
                  )
                )}
                {/* Serial stream controls */}
                {classicPlotSourceMode !== "gdb" && (
                  serialStatus.open ? (
                    <span className="badge badge-ok" style={{fontSize:"0.72em",padding:"2px 8px"}}>Serial Live</span>
                  ) : (
                    <button onClick={openSerial} className="btn-sm btn-accent">{language === "zh" ? "打开串口" : "Open Serial"}</button>
                  )
                )}
                <button onClick={clearChartHistory} className="btn-sm btn-secondary">{t.clearHistory}</button>
                <button onClick={() => exportWatchDataCsv("wide")} className="btn-sm btn-secondary">{t.exportCsvWide}</button>
                <button onClick={() => exportWatchDataCsv("long")} className="btn-sm btn-secondary">{t.exportCsvLong}</button>
              </div>
            </div>

            <div className="plot-toolbar">
              <label className="watch-interval-label">
                <span>{t.timeWindow}</span>
                <input type="number" value={chartWindowSec} min={1} max={300}
                  onChange={(e) => setChartWindowSec(Math.max(1, Math.min(300, Number(e.target.value) || 10)))}
                  className="watch-interval-input"
                  disabled={plotXMode !== "rolling"} />
                <span>s</span>
                {plotXMode !== "rolling" && <span style={{ fontSize: "0.72em", color: "var(--muted)", fontStyle: "italic" }}>{t.timeWindowOnlyRolling}</span>}
              </label>
              <label className="watch-interval-label">
                <span>{t.xMode}</span>
                <select className="plot-mode-select" value={plotXMode} onChange={(e) => { setPlotXMode(e.target.value as PlotXMode); setChartVersion((v) => v + 1); }}>
                  <option value="auto_fit">{t.autoFit}</option>
                  <option value="rolling">{t.rollingWindow}</option>
                  <option value="full_history">{t.fullHistory}</option>
                </select>
              </label>
              <label className="watch-interval-label">
                <input type="checkbox" checked={autoScaleY} onChange={(e) => setAutoScaleY(e.target.checked)} />
                <span>{t.autoScaleY}</span>
              </label>
              <label className="watch-interval-label">
                <span>{t.yScaleMode}</span>
                <select className="plot-mode-select" value={plotYScaleMode} onChange={(e) => setPlotYScaleMode(e.target.value as PlotYScaleMode)}>
                  <option value="global">{t.globalScale}</option>
                  <option value="per_channel">{t.perChannelScale}</option>
                  <option value="stacked">{t.stackedScale}</option>
                </select>
              </label>
              <span className="zoom-hint">{plotXMode === "auto_fit" ? t.autoFitHint : plotXMode === "rolling" ? t.rollingHint : t.fullHistoryHint}</span>
              <span className="zoom-hint" style={{ marginLeft: 8 }}>{t.plotHint}</span>
              <span style={{ fontSize: "0.78em", color: "var(--muted)", marginLeft: "auto" }}>
                {watchVars.filter((v) => chartVisibleIds[v.id] === true).length} / {watchVars.length}
              </span>
            </div>

            {/* Marker & PID tools strip */}
            <div className="plot-marker-strip">
              <button className="btn-sm btn-secondary" onClick={() => {
                const label = window.prompt(t.markerLabel || "Marker label");
                if (label && label.trim()) addSessionMarker(label.trim());
              }}>{t.addMarker}</button>
              <button className="btn-sm btn-secondary" onClick={() => addSessionMarker(language === "zh" ? "调参标记" : "PID step")}>PID Mark</button>
              {/* Cursor measurement */}
              <button className={`btn-sm ${cursorPhase !== "none" ? "btn-accent" : "btn-secondary"}`}
                onClick={() => {
                  if (cursorPhase === "none") { setCursorA(null); setCursorB(null); setCursorPhase("a"); }
                  else { setCursorA(null); setCursorB(null); setCursorPhase("none"); }
                }}>
                {cursorPhase !== "none" ? (language === "zh" ? "取消光标" : "Clear Cursor") : (language === "zh" ? "光标测量" : "Cursor AB")}
              </button>
              {cursorA && cursorB && (
                <span className="marker-chip" style={{fontSize:"0.72em"}}>
                  dt={((cursorB.t - cursorA.t) / 1000).toFixed(3)}s dy={(cursorB.y - cursorA.y).toFixed(4)}
                </span>
              )}
              {/* Freeze / Follow */}
              <button className={`btn-sm ${freezeViewport ? "btn-accent" : "btn-secondary"}`}
                onClick={() => setFreezeViewport(!freezeViewport)}>
                {freezeViewport ? (language === "zh" ? "解冻跟随" : "Follow") : (language === "zh" ? "冻结视口" : "Freeze")}
              </button>
              {/* PID quick view */}
              <button className="btn-sm btn-secondary" onClick={() => {
                setPlotYScaleMode("per_channel"); setAutoScaleY(true); setPlotXMode("rolling"); setChartWindowSec(10); setChartVersion((v) => v + 1);
              }}>PID View</button>
              {sessionMarkers.length > 0 && (
                <>
                  {sessionMarkers.slice(-3).reverse().map((mk) => (
                    <span key={mk.id} className="marker-chip" title={`${mk.label} @ ${new Date(mk.t).toLocaleTimeString()}`}>
                      {mk.label}
                    </span>
                  ))}
                  {sessionMarkers.length > 3 && (
                    <span className="marker-chip-more">+{sessionMarkers.length - 3}</span>
                  )}
                </>
              )}
            </div>

            <div className="plot-variable-strip">
              {classicPlotSourceMode !== "stream" && watchVars.map((v) => (
                <label key={v.id} className="watch-interval-label">
                  <input
                    type="checkbox"
                    checked={chartVisibleIds[v.id] === true}
                    onChange={(e) => {
                      setChartVisibleIds((prev) => ({ ...prev, [v.id]: e.target.checked }));
                      setChartVersion((ver) => ver + 1);
                    }}
                  />
                  <span>{v.expression}</span>
                </label>
              ))}
              {classicPlotSourceMode !== "gdb" && Object.values(streamVariables).map((sv) => (
                <label key={`stream:${sv.key}`} className="watch-interval-label" style={{opacity: sv.stale ? 0.5 : 1}}>
                  <input
                    type="checkbox"
                    checked={chartVisibleIds[`stream:${sv.key}`] !== false}
                    onChange={(e) => {
                      setChartVisibleIds((prev) => ({ ...prev, [`stream:${sv.key}`]: e.target.checked }));
                      setChartVersion((ver) => ver + 1);
                    }}
                  />
                  <span style={{fontSize:"0.82em"}}>{sv.displayName ?? sv.name}</span>
                </label>
              ))}
              {classicPlotSourceMode !== "stream" && watchVars.length === 0 && classicPlotSourceMode === "gdb" && (
                <span style={{ color: "var(--muted)", fontSize: "0.78em" }}>{t.noVariablesAdded}</span>
              )}
            </div>

            <div className="plot-canvas-wrap" onClick={(e) => {
              if (cursorPhase === "none") return;
              const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
              const x = e.clientX - rect.left;
              const y = e.clientY - rect.top;
              // Convert to data coordinates (approximate)
              const timeRange = (LivePlotCanvas as any).__lastTimeRange;
              if (!timeRange) return;
              const { tStart, tEnd, padLeft, plotW } = timeRange;
              const safeSpan = Math.max(1, tEnd - tStart);
              const t = tStart + ((x - padLeft) / plotW) * safeSpan;
              if (cursorPhase === "a") { setCursorA({ t, y }); setCursorPhase("b"); }
              else { setCursorB({ t, y }); setCursorPhase("none"); }
            }} onWheel={(e) => {
              e.preventDefault();
              const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
              if (e.shiftKey) {
                // Shift+wheel: adjust Y zoom (only when autoScaleY is off)
                if (!autoScaleY) {
                  setChartYZoom((z) => Math.min(20, Math.max(0.1, z * factor)));
                  setChartVersion((v) => v + 1);
                }
              } else if (e.altKey) {
                // Alt+wheel: horizontal pan
                const panDelta = e.deltaY < 0 ? 0.1 : -0.1;
                setPlotXPan((p) => Math.max(0, Math.min(2, p + panDelta)));
                setChartVersion((v) => v + 1);
              } else {
                // Normal wheel: X zoom (auto-switch from auto_fit to full_history)
                if (plotXMode === "auto_fit") {
                  setPlotXMode("full_history");
                }
                setPlotXZoom((z) => Math.min(50, Math.max(0.2, z * factor)));
                setChartVersion((v) => v + 1);
              }
            }}>
              <LivePlotCanvas
                watchVars={classicPlotVars}
                historyRef={classicPlotHistoryRef}
                visibleIds={classicPlotVisibleIds}
                plotChannelCfg={classicPlotPlotConfig}
                windowSec={chartWindowSec}
                version={chartVersion}
                autoScale={autoScaleY}
                yZoom={chartYZoom}
                yScaleMode={plotYScaleMode}
                plotXMode={freezeViewport ? "full_history" : plotXMode}
                xZoom={plotXZoom}
                xPan={plotXPan}
                selectedWatchId={selectedWatchId}
                lang={language}
                markers={sessionMarkers}
                emptyMessage={
                  classicPlotVars.filter((v) => {
                    const cfg = classicPlotPlotConfig[v.id];
                    return cfg ? cfg.visible : classicPlotVisibleIds[v.id] === true;
                  }).length === 0
                    ? t.selectVariablesToPlot
                    : t.waitingForSamples
                }
              />
            </div>
            {/* Interaction hint */}
            <div className="plot-interaction-hint" style={{fontSize:"0.68em",color:"var(--muted)",textAlign:"center",padding:"2px 0",opacity:0.7}}>
              {language === "zh"
                ? "滚轮: X缩放 · Shift+滚轮: Y缩放 · Alt+滚轮: 平移 · 双击: 自适应"
                : "Wheel: X Zoom · Shift+Wheel: Y Zoom · Alt+Wheel: Pan · Double-click: Auto Fit"}
            </div>
            {/* X/Y Zoom Strip */}
            <div className="plot-zoom-strip">
              <label title={plotXMode === "auto_fit" ? t.xAutoFitDisabledHint : undefined}>
                <span>X</span>
                <input type="range" min={0.2} max={50} step={0.05} value={plotXZoom}
                  onChange={(e) => { setPlotXZoom(Number(e.target.value)); setChartVersion((v) => v + 1); }}
                  disabled={plotXMode === "auto_fit"} />
                <strong>{plotXMode === "auto_fit" ? (language === "zh" ? "智能" : "Auto") : `${plotXZoom.toFixed(1)}x`}</strong>
              </label>
              <label title={autoScaleY ? t.yAutoDisabledHint : undefined}>
                <span>Y</span>
                <input type="range" min={0.1} max={10} step={0.05} value={chartYZoom}
                  onChange={(e) => setChartYZoom(Number(e.target.value))}
                  disabled={autoScaleY} />
                <strong>{autoScaleY ? (language === "zh" ? "自动" : "Auto") : `${chartYZoom.toFixed(1)}x`}</strong>
              </label>
            </div>
          </section>

          {/* Resizer: plot | console */}
          <div className="workspace-resizer horizontal" onPointerDown={handleWsResizerDown("console")} />

          {/* ── Console (Logs) ─────────────────────────────────── */}
          <section className="console-panel">
            <div className="console-header" onClick={() => setShowLogs(!showLogs)}>
              <span className="arrow">{showLogs ? "▼" : "▶"}</span>
              <span>{t.console}</span>
              <div className="console-tabs">
                <button className={`log-tab ${logTab === "gdb" ? "active" : ""}`} onClick={(e) => { e.stopPropagation(); setLogTab("gdb"); }}>GDB</button>
                <button className={`log-tab ${logTab === "openocd" ? "active" : ""}`} onClick={(e) => { e.stopPropagation(); setLogTab("openocd"); }}>OpenOCD</button>
                <button className={`log-tab ${logTab === "serial" ? "active" : ""}`} onClick={(e) => { e.stopPropagation(); setLogTab("serial"); }}>Serial</button>
              </div>
              {showLogs && logTab !== "serial" && (
                <div className="console-controls" onClick={(e) => e.stopPropagation()}>
                  <label className="watch-interval-label" onClick={(e) => e.stopPropagation()}>
                    <input type="checkbox" checked={autoScrollLogs} onChange={(e) => setAutoScrollLogs(e.target.checked)} />
                    <span>{t.autoScroll}</span>
                  </label>
                  <label className="watch-interval-label" onClick={(e) => e.stopPropagation()}>
                    <input type="checkbox" checked={showVerboseLogs} onChange={(e) => setShowVerboseLogs(e.target.checked)} />
                    <span>{t.verbose}</span>
                  </label>
                </div>
              )}
            </div>
            {showLogs && logTab !== "serial" && (
              <div className="console-body">
                {(logTab === "gdb" ? gdbLogs : ocdLogs).length === 0 && (
                  <div className="log-empty">No {logTab.toUpperCase()} logs yet.</div>
                )}
                {(logTab === "gdb" ? gdbLogs : ocdLogs).map((line, i) => (
                  <div key={i} className={`log-line ${line.includes("[octolink]") ? "log-octolink" : line.includes("[stderr]") ? "log-stderr" : "log-stdout"}`}>
                    {line}
                  </div>
                ))}
                <div ref={logTab === "gdb" ? gdbLogEndRef : ocdLogEndRef} />
              </div>
            )}
            {showLogs && logTab === "serial" && (
              <div className="console-body console-body-serial">
                {renderSerialTerminalPanel()}
              </div>
            )}
          </section>
            </>)}
        </main>

        {/* Resizer: center | right */}
        <div className="workspace-resizer vertical" onPointerDown={handleWsResizerDown("right")} />

        {/* ═══════════════════ RIGHT RAIL ═══════════════════ */}
        <aside className="right-rail">

          {/* ── Multi-Selection Inspector ──────────────────────────── */}
          {dashboardMode === "dashboard" && selectedWidgetIds.length > 1 && (
            <div className="panel multi-selection-inspector">
              <h3 className="panel-title">{selectedWidgetIds.length} widgets selected</h3>
              <div className="multi-selection-actions" style={{display:"flex",flexDirection:"column",gap:4}}>
                <button className="btn-sm btn-secondary" onClick={tidyArrangeSelected}>{t.tidyArrange||"Tidy Arrange"}</button>
                <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:4}}>
                  <button className="btn-sm btn-secondary" onClick={()=>alignSelected("left")}>{t.alignLeft||"Align L"}</button>
                  <button className="btn-sm btn-secondary" onClick={()=>alignSelected("top")}>{t.alignTop||"Align T"}</button>
                  <button className="btn-sm btn-secondary" onClick={()=>alignSelected("right")}>{t.alignRight||"Align R"}</button>
                  <button className="btn-sm btn-secondary" onClick={()=>alignSelected("bottom")}>{t.alignBottom||"Align B"}</button>
                </div>
                <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:4}}>
                  <button className="btn-sm btn-secondary" onClick={()=>distributeSelected("horizontal")}>{t.distributeHorizontal||"Distribute H"}</button>
                  <button className="btn-sm btn-secondary" onClick={()=>distributeSelected("vertical")}>{t.distributeVertical||"Distribute V"}</button>
                </div>
                <div style={{display:"grid",gridTemplateColumns:"1fr 1fr 1fr",gap:4}}>
                  <button className="btn-sm btn-secondary" onClick={()=>equalizeSelected("width")}>{t.equalizeWidth||"=W"}</button>
                  <button className="btn-sm btn-secondary" onClick={()=>equalizeSelected("height")}>{t.equalizeHeight||"=H"}</button>
                  <button className="btn-sm btn-secondary" onClick={()=>equalizeSelected("both")}>{t.equalizeBoth||"=Both"}</button>
                </div>
                <div style={{display:"flex",gap:4}}>
                  <button className="btn-sm btn-secondary" style={{flex:1}} onClick={duplicateSelectedWidgets}>{t.duplicateSelectedWidgets||"Duplicate"}</button>
                  <button className="btn-sm btn-danger" style={{flex:1}} onClick={deleteSelectedWidgets}>{t.deleteSelectedWidgets||"Delete"}</button>
                </div>
              </div>
            </div>
          )}

          {/* ── Data Sources Panel ──────────────────────────────────── */}
          <div className="panel" style={{marginBottom:4}}>
            <h3 className="panel-title">{t.dataSources}</h3>
            <div style={{display:"flex",gap:4,marginBottom:6}}>
              {(["all","gdb","stream"] as DataSourceFilter[]).map(f => (
                <button key={f} className={`serial-small-button${dataSourceFilter===f?" btn-accent":""}`} onClick={()=>setDataSourceFilter(f)}>{f==="all"?t.allSources:f==="gdb"?t.gdbSource:t.streamSource}</button>
              ))}
            </div>
            <input type="text" className="serial-control" style={{width:"100%",height:30,marginBottom:6,fontSize:12}} placeholder={`${t.sourceName}...`} value={dataSourceSearch} onChange={e=>setDataSourceSearch(e.target.value)} />
            <div style={{maxHeight:260,overflowY:"auto",display:"flex",flexDirection:"column",gap:4}}>
              {(() => {
                const items: { id:string; source:"gdb"|"stream"; expression:string; name:string; displayName:string; valueType:string; displayValue:string; status:string; sampleCount:number; shape?:number[] }[] = [];
                if (dataSourceFilter !== "stream") {
                  watchVars.forEach(v => {
                    const s = v.stale ? "stale" : v.error ? "error" : v.value != null ? "ok" : "no_data";
                    items.push({ id:`gdb:${v.id}`, source:"gdb", expression:v.expression, name:v.expression, displayName:v.expression, valueType:v.value_type, displayValue:v.value ?? "—", status:s, sampleCount:v.success_count });
                  });
                }
                if (dataSourceFilter !== "gdb") {
                  Object.values(streamVariables).forEach(sv => {
                    items.push({ id:`stream:${sv.key}`, source:"stream", expression:sv.key, name:sv.name, displayName:sv.displayName ?? sv.name, valueType:sv.valueType, displayValue:sv.lastDisplayValue ?? "—", status:sv.lastUpdateMs ? "ok" : "no_data", sampleCount:sv.sampleCount, shape:sv.shape });
                  });
                }
                const filtered = dataSourceSearch ? items.filter(i => i.name.toLowerCase().includes(dataSourceSearch.toLowerCase()) || i.displayName.toLowerCase().includes(dataSourceSearch.toLowerCase())) : items;
                if (filtered.length === 0) return <div style={{fontSize:12,color:"var(--muted)",padding:"8px 0"}}>{t.noDataSources}</div>;
                return filtered.map(item => (
                  <div key={item.id} className="stream-variable-item" style={{padding:"6px 8px"}}>
                    <div style={{display:"flex",alignItems:"center",gap:6}}>
                      <span className={`serial-terminal-badge ${item.source==="stream"?"tx":"rx"}`} style={{fontSize:9,minWidth:28}}>{item.source==="stream"?"STR":"GDB"}</span>
                      {item.source === "stream" && editingStreamNameKey === item.expression ? (
                        <input type="text" className="serial-control" style={{height:22,fontSize:12,flex:1}} defaultValue={item.displayName} autoFocus onBlur={e => { renameStreamVariable(item.expression, e.target.value); setEditingStreamNameKey(null); }} onKeyDown={e => { if (e.key === "Enter") { renameStreamVariable(item.expression, (e.target as HTMLInputElement).value); setEditingStreamNameKey(null); } }} />
                      ) : (
                        <span className="stream-variable-name" style={{flex:1,cursor:item.source==="stream"?"pointer":"default"}} onClick={() => item.source==="stream" && setEditingStreamNameKey(item.expression)} title={item.source==="stream" ? t.rename : item.expression}>{item.displayName}</span>
                      )}
                      <span className={`badge ${item.status==="ok"?"badge-ok":item.status==="stale"?"badge-stale":"badge-neutral"}`} style={{fontSize:10}}>{item.status==="ok"?"OK":item.status==="stale"?"STALE":item.status==="error"?"ERR":"—"}</span>
                    </div>
                    <div style={{fontSize:12,color:"var(--accent)",fontFamily:"monospace",marginTop:2}}>{item.displayValue}</div>
                    <div style={{display:"flex",gap:4,marginTop:4}}>
                      <ExpressionDragSource expression={item.expression} valueType={item.valueType as WatchVariable["value_type"]} source={item.source==="stream"?"stream":"watch"} label={item.displayName} shape={item.shape} className="" onClick={() => { if (selectedWidgetId) bindExpressionToWidget(selectedWidgetId, item.expression, { valueType: item.valueType as WatchVariable["value_type"], label: item.displayName, source: item.source }); else setProfileMessage({ type: "info", text: t.selectWidgetFirst }); }} onBeginDrag={beginExpressionPointerDrag}>
                        <button className="serial-small-button" style={{height:22,fontSize:10,padding:"0 6px"}}>{t.bind}</button>
                      </ExpressionDragSource>
                      <button className="serial-small-button" style={{height:22,fontSize:10,padding:"0 6px",background:"var(--accent)",color:"#fff",borderColor:"var(--accent)"}} onClick={() => { const w={id:`nc-${Date.now()}`,type:"numeric_card" as DashboardWidgetType,title:item.displayName,layout:{x:0,y:0,w:3,h:3},bindings:[makeWidgetBinding(item.expression, item.valueType as WatchVariable["value_type"], {source:item.source==="stream"?"stream":"watch",label:item.displayName,shape:item.shape})],config:{}}; commitCanvasChange(prev=>({...prev,updatedAt:new Date().toISOString(),widgets:[...prev.widgets,w]})); setSelectedWidgetId(w.id); setDashboardMode("dashboard"); }}>{t.createCard}</button>
                      <button className="serial-small-button" style={{height:22,fontSize:10,padding:"0 6px",background:"var(--accent)",color:"#fff",borderColor:"var(--accent)"}} onClick={() => { const w={id:`lp-${Date.now()}`,type:"live_plot" as DashboardWidgetType,title:item.displayName,layout:{x:0,y:0,w:8,h:8},bindings:[makeWidgetBinding(item.expression, item.valueType as WatchVariable["value_type"], {source:item.source==="stream"?"stream":"watch",label:item.displayName,shape:item.shape})],config:{}}; commitCanvasChange(prev=>({...prev,updatedAt:new Date().toISOString(),widgets:[...prev.widgets,w]})); setSelectedWidgetId(w.id); setDashboardMode("dashboard"); }}>{t.createPlot}</button>
                    </div>
                  </div>
                ));
              })()}
            </div>
          </div>

          {/* ── Watch Variables ──────────────────────────────────── */}
          <div className="watch-sidebar-panel">
            <div className="panel-header">
              <h2>{t.watchVariables}</h2>
              <span style={{ fontSize: "0.75em", color: "var(--muted)" }}>
                {watchVars.filter((v) => chartVisibleIds[v.id] === true).length} {t.plotted}
              </span>
            </div>

            {/* Search, group mode, and bulk actions */}
            <div className="watch-sidebar-toolbar">
              <input
                type="text"
                className="watch-filter-input"
                placeholder={t.searchVariables}
                value={watchFilter}
                onChange={(e) => setWatchFilter(e.target.value)}
              />
              <div className="watch-bulk-actions">
                <select className="watch-group-select" value={watchGroupMode} onChange={(e) => setWatchGroupMode(e.target.value as WatchGroupMode)}>
                  <option value="flat">{t.flat}</option>
                  <option value="prefix">{t.prefix}</option>
                </select>
                <button className="btn-sm btn-secondary" onClick={() => setAllVariablesVisible(true)} title={t.showAll}>{t.showAll}</button>
                <button className="btn-sm btn-secondary" onClick={() => setAllVariablesVisible(false)} title={t.hideAll}>{t.hideAll}</button>
                <button className="btn-sm btn-secondary" onClick={clearAllWatchValues} title={t.clearValues}>{t.clearValues}</button>
              </div>
            </div>

            <div className="watch-sidebar-list">
              {watchVars.length === 0 && <p className="watch-hint" style={{ padding: "12px 16px" }}>{t.noWatchVariables}</p>}
              {watchGroupMode === "flat" ? (
                /* Flat mode */
                watchVars
                  .filter((v) => !watchFilter || v.expression.toLowerCase().includes(watchFilter.toLowerCase()))
                  .map((v) => {
                    const isPlotted = plotChannelConfig[v.id]?.visible ?? chartVisibleIds[v.id] === true;
                    const statusBadge = v.stale ? "badge-stale" : v.last_update_ms == null ? "badge-neutral" : v.error ? "badge-missing" : "badge-ok";
                    const statusLabel = v.stale ? "Stale" : v.last_update_ms == null ? "—" : v.error ? "ERR" : "OK";
                    return (
                      <div key={v.id} className={`watch-sidebar-item${selectedWatchId === v.id ? " active" : ""}`} onClick={() => setSelectedWatchId(v.id)}>
                        <input type="checkbox" checked={isPlotted} onClick={(e) => e.stopPropagation()} onChange={(e) => { updatePlotChannelConfig(v.id, { visible: e.target.checked }); }} />
                        <div className="watch-sidebar-main">
                          <ExpressionDragSource expression={v.expression} valueType={v.value_type} source="watch" label={v.expression} className="watch-sidebar-expression-drag" onClick={() => setSelectedWatchId(v.id)} onBeginDrag={beginExpressionPointerDrag}>
                            <span className="watch-sidebar-expr">{v.expression}</span>
                          </ExpressionDragSource>
                          <div className="watch-sidebar-meta">{v.value_type} · <span className={`badge ${statusBadge}`} style={{ fontSize: "0.85em" }}>{statusLabel}</span> · {v.success_count} {t.samples}{(() => { const usage = getWatchExpressionUsage(v.expression); return usage.length > 0 ? <span className="watch-usage-badge" title={usage.map(w => w.title).join("\n")} onClick={(e) => { e.stopPropagation(); setMultiWidgetSelection(usage.map(w => w.id)); setDashboardMode("dashboard"); }}>{usage.length} widgets</span> : null; })()}</div>
                        </div>
                        <div className="watch-sidebar-value">{v.value ?? "—"}</div>
                        <button className="icon-action-button" onClick={(e) => { e.stopPropagation(); copyVariableName(v.expression); }} title={t.copy}>
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>
                        </button>
                        <button className="icon-danger-button" onClick={(e) => { e.stopPropagation(); removeWatch(v.id); }}>&times;</button>
                        <button className="btn-sm btn-secondary" style={{ fontSize: "0.6em", height: 18, padding: "0 4px", marginLeft: 2 }} onClick={(e) => { e.stopPropagation(); if (!selectedWidgetId) { setProfileMessage({ type: "info", text: language === "zh" ? "请先选择一个组件" : "Select a widget first" }); setDashboardMode("dashboard"); return; } bindExpressionToWidget(selectedWidgetId, v.expression, { valueType: v.value_type }); }} title={t.bindToSelectedWidget || "Bind"}>Bind</button>
                      </div>
                    );
                  })
              ) : (
                /* Prefix group mode */
                (() => {
                  const groups = getGroupedWatchVars();
                  if (!groups) return null;
                  return Object.entries(groups).map(([groupName, vars]) => {
                    const isCollapsed = collapsedWatchGroups[groupName] === true;
                    return (
                      <div key={groupName} className="watch-group">
                        <div className="watch-group-header" onClick={() => setCollapsedWatchGroups((prev) => ({ ...prev, [groupName]: !prev[groupName] }))}>
                          <span className="watch-group-toggle">{isCollapsed ? "▸" : "▾"}</span>
                          <span className="watch-group-name">{groupName}</span>
                          <span className="watch-group-count">{vars.length}</span>
                          <div className="watch-group-actions" onClick={(e) => e.stopPropagation()}>
                            <button className="watch-group-action-button" onClick={(e) => { e.stopPropagation(); setGroupPlotVisible(vars, true); }}>{t.showGroup}</button>
                            <button className="watch-group-action-button" onClick={(e) => { e.stopPropagation(); setGroupPlotVisible(vars, false); }}>{t.hideGroup}</button>
                          </div>
                        </div>
                        {!isCollapsed && vars.map((v) => {
                          const isPlotted = plotChannelConfig[v.id]?.visible ?? chartVisibleIds[v.id] === true;
                          const statusBadge = v.stale ? "badge-stale" : v.last_update_ms == null ? "badge-neutral" : v.error ? "badge-missing" : "badge-ok";
                          const statusLabel = v.stale ? "Stale" : v.last_update_ms == null ? "—" : v.error ? "ERR" : "OK";
                          return (
                            <div key={v.id} className={`watch-sidebar-item watch-sidebar-item-grouped${selectedWatchId === v.id ? " active" : ""}`} onClick={() => setSelectedWatchId(v.id)}>
                              <input type="checkbox" checked={isPlotted} onClick={(e) => e.stopPropagation()} onChange={(e) => { updatePlotChannelConfig(v.id, { visible: e.target.checked }); }} />
                              <div className="watch-sidebar-main">
                                <ExpressionDragSource expression={v.expression} valueType={v.value_type} source="watch" label={v.expression} className="watch-sidebar-expression-drag" onClick={() => setSelectedWatchId(v.id)} onBeginDrag={beginExpressionPointerDrag}>
                                  <span className="watch-sidebar-expr">{v.expression.includes(".") ? v.expression.split(".").slice(1).join(".") : v.expression}</span>
                                </ExpressionDragSource>
                                <div className="watch-sidebar-meta">{v.value_type} · <span className={`badge ${statusBadge}`} style={{ fontSize: "0.85em" }}>{statusLabel}</span>{(() => { const usage = getWatchExpressionUsage(v.expression); return usage.length > 0 ? <span className="watch-usage-badge" title={usage.map(w => w.title).join("\n")} onClick={(e) => { e.stopPropagation(); setMultiWidgetSelection(usage.map(w => w.id)); setDashboardMode("dashboard"); }}>{usage.length} widgets</span> : null; })()}</div>
                              </div>
                              <div className="watch-sidebar-value">{v.value ?? "—"}</div>
                              <button className="icon-action-button" onClick={(e) => { e.stopPropagation(); copyVariableName(v.expression); }} title={t.copy}>
                                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>
                              </button>
                              <button className="icon-danger-button" onClick={(e) => { e.stopPropagation(); removeWatch(v.id); }}>&times;</button>
                            </div>
                          );
                        })}
                      </div>
                    );
                  });
                })()
              )}
            </div>
          </div>

          {/* ── Widget Config Panel (dashboard mode) ───────────── */}
          {dashboardMode === "dashboard" && selectedWidgetId && (() => {
            const widget = dashboardCanvas.widgets.find(w => w.id === selectedWidgetId);
            if (!widget) return null;
            const _gcn = (k: string, f: number) => getWidgetConfigNumber(widget, k, f);
            const _gcs = (k: string, f: string) => getWidgetConfigString(widget, k, f);
            const _gcb = (k: string, f: boolean) => getWidgetConfigBoolean(widget, k, f);
            const _uc = (patch: Record<string, unknown>) => updateWidgetConfig(widget.id, patch);
            return (
              <div className="widget-inspector-panel">
                <div className="widget-inspector-header">
                  <div style={{display:"flex",alignItems:"center",gap:8}}>
                    <strong style={{fontSize:13}}>{widget.title || widget.type}</strong>
                    <span className="dashboard-widget-type-badge">{widget.type}</span>
                  </div>
                </div>
                <div className="widget-inspector-scroll">
                  {/* Basic */}
                  <div className="inspector-section"><div className="inspector-section-title">{t.basic}</div>
                    <div className="widget-config-grid">
                      <div className="widget-config-field" style={{gridColumn:"1/-1"}}><label>Title</label><input type="text" value={widget.title} onChange={e => updateDashboardWidget(widget.id, { title: e.target.value })} /></div>
                    </div>
                  </div>
                  {/* Layout */}
                  <div className="inspector-section"><div className="inspector-section-title">{t.layout_}</div>
                    <div className="widget-config-grid">
                      <div className="widget-config-field"><label>X</label><input type="number" value={widget.layout.x} onChange={e => { const v = parseFiniteNumberInput(e.target.value); if (v !== null) updateWidgetLayout(widget.id, { x: v }); }} /></div>
                      <div className="widget-config-field"><label>Y</label><input type="number" value={widget.layout.y} onChange={e => { const v = parseFiniteNumberInput(e.target.value); if (v !== null) updateWidgetLayout(widget.id, { y: v }); }} /></div>
                      <div className="widget-config-field"><label>W</label><input type="number" value={widget.layout.w} onChange={e => { const v = parseFiniteNumberInput(e.target.value); if (v !== null) updateWidgetLayout(widget.id, { w: v }); }} /></div>
                      <div className="widget-config-field"><label>H</label><input type="number" value={widget.layout.h} onChange={e => { const v = parseFiniteNumberInput(e.target.value); if (v !== null) updateWidgetLayout(widget.id, { h: v }); }} /></div>
                    </div>
                  </div>
                  {/* Bindings */}
                  <div className="inspector-section"><div className="inspector-section-title">{t.bindings} ({widget.bindings.length})</div>
                    <div style={{padding:"4px 10px 8px"}}>
                      <select className="plot-mode-select" value="" onChange={e => { const v = e.target.value; if (v) { const sv = Object.values(streamLatestRef.current).find(s => s.key === v); bindExpressionToWidget(widget.id, v, sv ? { source: "stream", label: sv.displayName || sv.name } : undefined); } e.target.value = ""; }} style={{ fontSize: "0.7em", width: "100%", marginBottom: 4 }}>
                        <option value="">+ {t.addWatch || "Add binding"}</option>
                        {watchVars.length > 0 && <optgroup label={language === "zh" ? "GDB 监视" : "GDB Watch"}>{watchVars.map(v => <option key={v.expression} value={v.expression}>{v.expression}</option>)}</optgroup>}
                        {Object.values(streamLatestRef.current).length > 0 && <optgroup label={language === "zh" ? "串口数据流" : "Stream"}>{Object.values(streamLatestRef.current).map(sv => <option key={sv.key} value={sv.key}>{sv.displayName || sv.name} ({sv.key})</option>)}</optgroup>}
                      </select>
                      {widget.bindings.map((b, i) => {
                        const stat = getLatestWatchValue(b.expression);
                        return (<div key={i} style={{ display: "flex", gap: 4, alignItems: "center", marginBottom: 3, fontSize: "0.72em" }}><input type="text" value={b.expression} onChange={e => { const next = [...widget.bindings]; next[i] = { ...next[i], expression: e.target.value }; updateDashboardWidget(widget.id, { bindings: normalizeWidgetBindings(next) }); }} style={{ flex: 1, fontSize: "0.85em", minWidth: 0 }} /><span className={`badge ${stat.status === "ok" ? "badge-ok" : stat.status === "error" ? "badge-missing" : stat.status === "stale" ? "badge-stale" : "badge-neutral"}`} style={{ fontSize: "0.6em", flexShrink: 0 }}>{stat.status}</span><button style={{ fontSize: "0.6em", height: 18, padding: "0 3px", flexShrink: 0, border: "none", background: "var(--surface-3)", borderRadius: 4, cursor: "pointer" }} onClick={() => { const next = widget.bindings.filter((_, j) => j !== i); updateDashboardWidget(widget.id, { bindings: next }); }}>×</button></div>);
                      })}
                      <div style={{ display: "flex", gap: 4 }}><input type="text" placeholder="expression" style={{ flex: 1, fontSize: "0.75em", height: 24 }} onKeyDown={e => { if (e.key === "Enter") { bindExpressionToWidget(widget.id, (e.target as HTMLInputElement).value); (e.target as HTMLInputElement).value = ""; } }} /><button className="btn-sm btn-accent" style={{ fontSize: "0.7em", height: 24 }} onClick={() => { const inp = document.querySelector(".widget-inspector-panel input[placeholder]") as HTMLInputElement; if (inp) { bindExpressionToWidget(widget.id, inp.value); inp.value = ""; } }}>+Bind</button></div>
                    </div>
                  </div>
                  {/* ── Live Plot Settings ── */}
                  {widget.type === "live_plot" && (<div className="inspector-section"><div className="inspector-section-title">{t.livePlotSettings}</div>
                    <div className="widget-config-grid">
                      <div className="widget-config-field"><label>{t.windowSec}</label><input type="number" value={_gcn("windowSec", chartWindowSec)} onChange={e=>{const v=parseFiniteNumberInput(e.target.value);if(v!==null&&v>0)_uc({windowSec:v});}} min={1} max={300} /></div>
                      <div className="widget-config-field"><label>{t.xMode}</label><select value={_gcs("xMode", plotXMode)} onChange={e=>_uc({xMode:e.target.value})}><option value="auto_fit">{t.autoFit}</option><option value="rolling">{t.rollingWindow}</option><option value="full_history">{t.fullHistory}</option></select></div>
                      <div className="widget-config-field"><label>X Zoom</label><input type="number" value={_gcn("xZoom", plotXZoom)} onChange={e=>{const v=parseFiniteNumberInput(e.target.value);if(v!==null&&v>0)_uc({xZoom:Math.max(0.2,Math.min(10,v))});}} min={0.2} max={10} step={0.1} /></div>
                      <div className="widget-config-field"><label>{t.yZoom}</label><input type="number" value={_gcn("yZoom", chartYZoom)} onChange={e=>{const v=parseFiniteNumberInput(e.target.value);if(v!==null&&v>0)_uc({yZoom:v});}} min={0.1} max={100} step={0.1} /></div>
                      <div className="widget-config-field"><label>{t.yScaleMode}</label><select value={_gcs("yScaleMode", plotYScaleMode)} onChange={e=>_uc({yScaleMode:e.target.value})}><option value="global">{t.globalScale}</option><option value="per_channel">{t.perChannelScale}</option><option value="stacked">{t.stackedScale}</option></select></div>
                      <label className="widget-config-check"><input type="checkbox" checked={_gcb("autoScale", autoScaleY)} onChange={e=>_uc({autoScale:e.target.checked})} /><span>{t.autoScale}</span></label>
                      <label className="widget-config-check"><input type="checkbox" checked={_gcb("showGrid", true)} onChange={e=>_uc({showGrid:e.target.checked})} /><span>{t.showGrid}</span></label>
                      <label className="widget-config-check"><input type="checkbox" checked={_gcb("showLegend", true)} onChange={e=>_uc({showLegend:e.target.checked})} /><span>{t.showLegend}</span></label>
                      <label className="widget-config-check"><input type="checkbox" checked={_gcb("showCrosshair", true)} onChange={e=>_uc({showCrosshair:e.target.checked})} /><span>{t.showCrosshair}</span></label>
                    </div>
                  </div>)}
                  {/* ── Numeric Card Settings ── */}
                  {widget.type === "numeric_card" && (<div className="inspector-section"><div className="inspector-section-title">{t.numericSettings}</div>
                    <div className="widget-config-grid">
                      <div className="widget-config-field"><label>{t.precision}</label><input type="number" value={_gcn("precision",3)} onChange={e=>{const v=parseInt(e.target.value);if(Number.isFinite(v))_uc({precision:Math.max(0,Math.min(8,v))});}} min={0} max={8} /></div>
                      <div className="widget-config-field"><label>{t.unit}</label><input type="text" value={_gcs("unit","")} onChange={e=>_uc({unit:e.target.value})} /></div>
                      <div className="widget-config-field"><label>{t.warnBelow}</label><input type="number" value={_gcn("warnBelow",0)} onChange={e=>{const v=parseFloat(e.target.value);if(Number.isFinite(v))_uc({warnBelow:v});}} /></div>
                      <div className="widget-config-field"><label>{t.warnAbove}</label><input type="number" value={_gcn("warnAbove",0)} onChange={e=>{const v=parseFloat(e.target.value);if(Number.isFinite(v))_uc({warnAbove:v});}} /></div>
                      <div className="widget-config-field"><label>{t.minimum}</label><input type="number" value={_gcn("min",0)} onChange={e=>{const v=parseFloat(e.target.value);if(Number.isFinite(v))_uc({min:v});}} /></div>
                      <div className="widget-config-field"><label>{t.maximum}</label><input type="number" value={_gcn("max",100)} onChange={e=>{const v=parseFloat(e.target.value);if(Number.isFinite(v))_uc({max:v});}} /></div>
                    </div>
                  </div>)}
                  {/* ── Bitfield Settings ── */}
                  {widget.type === "bitfield" && (<div className="inspector-section"><div className="inspector-section-title">{t.bitfieldSettings}</div>
                    <div className="widget-config-grid">
                      <div className="widget-config-field"><label>Bits</label><select value={String(_gcn("bits",32))} onChange={e=>_uc({bits:parseInt(e.target.value)})}><option value="8">8</option><option value="16">16</option><option value="32">32</option></select></div>
                      <div className="widget-config-field"><label>Layout</label><select value={_gcs("layout","row")} onChange={e=>_uc({layout:e.target.value})}><option value="row">Row</option><option value="grid">Grid</option></select></div>
                      <div className="widget-config-field"><label>Cols</label><input type="number" value={_gcn("cols",8)} onChange={e=>{const v=parseInt(e.target.value);if(Number.isFinite(v))_uc({cols:v});}} /></div>
                      <div className="widget-config-field"><label>MSB First</label><input type="checkbox" checked={_gcb("msbFirst",true)} onChange={e=>_uc({msbFirst:e.target.checked})} /></div>
                      <div className="widget-config-field"><label>{t.activeColor}</label><input type="color" value={_gcs("activeColor","#d97706")} onChange={e=>_uc({activeColor:e.target.value})} /></div>
                      <div className="widget-config-field"><label>{t.inactiveColor}</label><input type="color" value={_gcs("inactiveColor","#eee7da")} onChange={e=>_uc({inactiveColor:e.target.value})} /></div>
                    </div>
                  </div>)}
                  {/* ── Bar Array Settings ── */}
                  {widget.type === "bar_array" && (<div className="inspector-section"><div className="inspector-section-title">{t.barArraySettings}</div>
                    <div className="widget-config-grid">
                      <div className="widget-config-field"><label>{t.minimum}</label><input type="number" value={_gcn("min",0)} onChange={e=>{const v=parseFloat(e.target.value);if(Number.isFinite(v))_uc({min:v});}} /></div>
                      <div className="widget-config-field"><label>{t.maximum}</label><input type="number" value={_gcn("max",4095)} onChange={e=>{const v=parseFloat(e.target.value);if(Number.isFinite(v))_uc({max:v});}} /></div>
                      <div className="widget-config-field"><label>{t.showValues}</label><input type="checkbox" checked={_gcb("showValues",true)} onChange={e=>_uc({showValues:e.target.checked})} /></div>
                      <div className="widget-config-field"><label>{t.precision}</label><input type="number" value={_gcn("valuePrecision",0)} onChange={e=>{const v=parseInt(e.target.value);if(Number.isFinite(v))_uc({valuePrecision:Math.max(0,Math.min(8,v))});}} min={0} max={8} /></div>
                      <div className="widget-config-field"><label>Bar Color</label><input type="color" value={_gcs("barColor","#d97706")} onChange={e=>_uc({barColor:e.target.value})} /></div>
                    </div>
                  </div>)}
                  {/* ── Matrix Settings ── */}
                  {widget.type === "matrix" && (<div className="inspector-section"><div className="inspector-section-title">{t.matrixSettings}</div>
                    <div className="widget-config-grid">
                      <div className="widget-config-field"><label>{t.rows}</label><input type="number" value={_gcn("rows",8)} onChange={e=>{const v=parseInt(e.target.value);if(Number.isFinite(v))_uc({rows:v});}} /></div>
                      <div className="widget-config-field"><label>{t.columns}</label><input type="number" value={_gcn("cols",8)} onChange={e=>{const v=parseInt(e.target.value);if(Number.isFinite(v))_uc({cols:v});}} /></div>
                      <div className="widget-config-field"><label>{t.minimum}</label><input type="number" value={_gcn("min",0)} onChange={e=>{const v=parseFloat(e.target.value);if(Number.isFinite(v))_uc({min:v});}} /></div>
                      <div className="widget-config-field"><label>{t.maximum}</label><input type="number" value={_gcn("max",255)} onChange={e=>{const v=parseFloat(e.target.value);if(Number.isFinite(v))_uc({max:v});}} /></div>
                      <div className="widget-config-field"><label>{t.colorMode}</label><select value={_gcs("colorMode","grayscale")} onChange={e=>_uc({colorMode:e.target.value})}><option value="grayscale">Grayscale</option><option value="threshold">Threshold</option><option value="heatmap">Heatmap</option></select></div>
                      <div className="widget-config-field"><label>{t.showValues}</label><input type="checkbox" checked={_gcb("showValues",false)} onChange={e=>_uc({showValues:e.target.checked})} /></div>
                      <div className="widget-config-field"><label>Threshold</label><input type="number" value={_gcn("threshold",128)} onChange={e=>{const v=parseFloat(e.target.value);if(Number.isFinite(v))_uc({threshold:v});}} /></div>
                    </div>
                  </div>)}
                  {/* ── Status LED Settings ── */}
                  {widget.type === "status_led" && (<div className="inspector-section"><div className="inspector-section-title">{t.statusLedSettings}</div>
                    <div className="widget-config-grid">
                      <div className="widget-config-field"><label>{t.onThreshold}</label><input type="number" value={_gcn("onThreshold",1)} onChange={e=>{const v=parseFloat(e.target.value);if(Number.isFinite(v))_uc({onThreshold:v});}} /></div>
                      <div className="widget-config-field"><label>{t.invert}</label><input type="checkbox" checked={_gcb("invert",false)} onChange={e=>_uc({invert:e.target.checked})} /></div>
                      <div className="widget-config-field"><label>{t.onLabel}</label><input type="text" value={_gcs("onLabel","ON")} onChange={e=>_uc({onLabel:e.target.value})} /></div>
                      <div className="widget-config-field"><label>{t.offLabel}</label><input type="text" value={_gcs("offLabel","OFF")} onChange={e=>_uc({offLabel:e.target.value})} /></div>
                      <div className="widget-config-field"><label>{t.activeColor}</label><input type="color" value={_gcs("onColor","#16a34a")} onChange={e=>_uc({onColor:e.target.value})} /></div>
                      <div className="widget-config-field"><label>{t.inactiveColor}</label><input type="color" value={_gcs("offColor","#6b7280")} onChange={e=>_uc({offColor:e.target.value})} /></div>
                      <div className="widget-config-field"><label>{t.blinkOnStale}</label><input type="checkbox" checked={_gcb("blinkOnStale",true)} onChange={e=>_uc({blinkOnStale:e.target.checked})} /></div>
                    </div>
                  </div>)}
                  {/* ── Raw Text Settings ── */}
                  {widget.type === "raw_text" && (<div className="inspector-section"><div className="inspector-section-title">{t.rawTextSettings}</div>
                    <div className="widget-config-grid">
                      <div className="widget-config-field"><label>{t.monospace}</label><input type="checkbox" checked={_gcb("monospace",true)} onChange={e=>_uc({monospace:e.target.checked})} /></div>
                      <div className="widget-config-field"><label>{t.timestamp || "Timestamp"}</label><input type="checkbox" checked={_gcb("showTimestamp",false)} onChange={e=>_uc({showTimestamp:e.target.checked})} /></div>
                      <div className="widget-config-field"><label>{t.maxLines}</label><input type="number" value={_gcn("maxLines",100)} onChange={e=>{const v=parseInt(e.target.value);if(Number.isFinite(v))_uc({maxLines:Math.max(1,Math.min(10000,v))});}} min={1} max={10000} /></div>
                      <div className="widget-config-field"><label>{t.wrap}</label><input type="checkbox" checked={_gcb("wrap",true)} onChange={e=>_uc({wrap:e.target.checked})} /></div>
                    </div>
                  </div>)}
                  {/* Advanced JSON */}
                  <details className="inspector-section" style={{marginTop:6}}><summary className="inspector-section-title" style={{cursor:"pointer"}}>{t.advanced} JSON</summary>
                    <textarea className="widget-config-textarea" rows={3} value={JSON.stringify(widget.config, null, 2)} onChange={e => { try { updateDashboardWidget(widget.id, { config: JSON.parse(e.target.value) }); } catch(e) { /* show error */ } }} style={{marginTop:4}} />
                  </details>
                  {/* Actions */}
                  <div style={{ display: "flex", gap: 6, padding: "8px 10px" }}>
                    <button className="btn-sm btn-secondary" onClick={() => duplicateDashboardWidget(widget.id)}>{t.duplicateWidget}</button>
                    <button className="btn-sm btn-danger" onClick={() => deleteDashboardWidget(widget.id)}>{t.deleteWidget}</button>
                  </div>
                </div>
              </div>
            );
          })()}
        </aside>
      </div>

      {/* ── Developer Tools Modal ───────────────────────────────── */}
      {devToolsOpen && (
        <div className="settings-backdrop" onClick={() => setDevToolsOpen(false)}>
          <div className="settings-modal devtools-modal" onClick={(e) => e.stopPropagation()}>
            <div className="settings-header">
              <h2>{t.developerTools}</h2>
              <button className="settings-close" onClick={() => setDevToolsOpen(false)}>&times;</button>
            </div>
            <div className="devtools-content">
              <div className="devtools-section">
                <div className="panel-row button-row">
                  <button onClick={checkStatus} className="btn-sm btn-secondary">Backend</button>
                  <button onClick={checkToolchain} className="btn-sm btn-secondary">Toolchain</button>
                </div>
                {status && <div className="panel-status-row"><span>{status.app_name} v{status.version}</span></div>}
                {tools.length > 0 && (
                  <table className="watch-table" style={{ fontSize: "0.75em", marginBottom: "0.5em" }}>
                    <thead><tr><th>Tool</th><th>OK</th><th>Detail</th></tr></thead>
                    <tbody>
                      {tools.map((t) => (
                        <tr key={t.name}>
                          <td>{t.name}</td>
                          <td><span className={t.available ? "badge badge-ok" : "badge badge-missing"}>{t.available ? "OK" : "—"}</span></td>
                          <td style={{ fontSize: "0.8em", color: "var(--muted)" }}>{t.available ? t.version : t.error}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
              <div className="panel-divider" />
              <div className="devtools-section">
                <h3>{t.eval}</h3>
                <div className="panel-row">
                  <input type="text" value={expression} onChange={(e) => setExpression(e.target.value)} placeholder="uwTick" style={{ flex: 1 }} />
                  <button onClick={evaluateExpr} disabled={evalLoading || !gdbStatus.running} className="btn-sm">
                    {evalLoading ? "..." : t.eval}
                  </button>
                </div>
                <div className="panel-row button-row">
                  <button onClick={readCpuid} disabled={evalLoading || !gdbStatus.running} className="btn-sm btn-accent">CPUID</button>
                  <button onClick={readCpuidByBytes} disabled={evalLoading || !gdbStatus.running} className="btn-sm btn-accent">Bytes</button>
                  <button onClick={readCpuidByMdw} disabled={evalLoading || !gdbStatus.running} className="btn-sm btn-accent">mdw</button>
                </div>
                {evalError && <p className="error" style={{ fontSize: "0.8em" }}>{evalError}</p>}
                {evalResult && (
                  <div className="eval-result-card" style={{ marginTop: "0.4em" }}>
                    <div className="card-row"><span className="label">Expr</span><span className="value mono">{evalResult.expression}</span></div>
                    <div className="card-row"><span className="label">OK</span><span className={evalResult.success ? "badge badge-ok" : "badge badge-missing"}>{evalResult.success ? "Yes" : "No"}</span></div>
                    {evalResult.success && <div className="card-row"><span className="label">Value</span><span className="value mono eval-value">{evalResult.value ?? "—"}</span></div>}
                    {evalResult.success && toHex(evalResult.value) && <div className="card-row"><span className="label">Hex</span><span className="value mono eval-hex">{toHex(evalResult.value)}</span></div>}
                    {!evalResult.success && evalResult.error && <div className="card-row"><span className="label">Error</span><span className="value eval-error-text">{evalResult.error}</span></div>}
                    <div className="card-row full-width"><span className="label">Raw</span><span className="value mono eval-raw">{evalResult.raw_response}</span></div>
                  </div>
                )}
                {memBytesResult && (
                  <div className="eval-result-card" style={{ marginTop: "0.4em" }}>
                    <div className="card-row"><span className="label">Addr</span><span className="value mono">{memBytesResult.address}</span></div>
                    <div className="card-row"><span className="label">OK</span><span className={memBytesResult.success ? "badge badge-ok" : "badge badge-missing"}>{memBytesResult.success ? "Yes" : "No"}</span></div>
                    {memBytesResult.contents_hex && <div className="card-row"><span className="label">Hex</span><span className="value mono eval-value">{memBytesResult.contents_hex}</span></div>}
                    {memBytesResult.u32_le != null && <div className="card-row"><span className="label">u32 LE</span><span className="value mono eval-value">{memBytesResult.u32_le}</span></div>}
                    {memBytesResult.bytes && <div className="card-row"><span className="label">Bytes</span><span className="value mono eval-raw">[{memBytesResult.bytes.join(", ")}]</span></div>}
                    {memBytesResult.error && <div className="card-row"><span className="label">Error</span><span className="value eval-error-text">{memBytesResult.error}</span></div>}
                    <div className="card-row full-width"><span className="label">Raw</span><span className="value mono eval-raw">{memBytesResult.raw_response}</span></div>
                  </div>
                )}
                {monitorResult && (
                  <div className="eval-result-card" style={{ marginTop: "0.4em" }}>
                    <div className="card-row"><span className="label">Cmd</span><span className="value mono">{monitorResult.command}</span></div>
                    <div className="card-row"><span className="label">OK</span><span className={monitorResult.success ? "badge badge-ok" : "badge badge-missing"}>{monitorResult.success ? "Yes" : "No"}</span></div>
                    {monitorResult.parsed_value && <div className="card-row"><span className="label">Value</span><span className="value mono eval-value">{monitorResult.parsed_value}</span></div>}
                    {monitorResult.error && <div className="card-row"><span className="label">Error</span><span className="value eval-error-text">{monitorResult.error}</span></div>}
                    <div className="card-row full-width"><span className="label">Raw</span><span className="value mono eval-raw">{monitorResult.raw_response}</span></div>
                  </div>
                )}
              </div>
              <div className="panel-divider" />
              <div className="devtools-section">
                <h3>MI Command</h3>
                <div className="panel-row">
                  <input type="text" value={miCommand} onChange={(e) => setMiCommand(e.target.value)} placeholder="MI command..." style={{ flex: 1, fontFamily: "monospace", fontSize: "0.8em" }} />
                  <button onClick={sendCustomMiCommand} disabled={!gdbStatus.running} className="btn-sm">{t.send}</button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── Symbol Browser Modal ──────────────────────────────────── */}
      {symbolBrowserOpen && (
        <div className="settings-backdrop" onClick={() => setSymbolBrowserOpen(false)}>
          <div className="settings-modal symbol-modal" onClick={(e) => e.stopPropagation()}>
            <div className="settings-header">
              <div>
                <h2>{t.symbolBrowser}</h2>
                <p style={{ margin: 0, fontSize: "0.75em", color: "var(--muted)", maxWidth: "400px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{elfPath}</p>
              </div>
              <button className="settings-close" onClick={() => setSymbolBrowserOpen(false)}>&times;</button>
            </div>
            <div className="symbol-toolbar">
              <input
                type="text"
                className="symbol-search-input"
                placeholder={t.searchSymbols}
                value={symbolSearch}
                onChange={(e) => setSymbolSearch(e.target.value)}
              />
              <button className="btn-sm btn-secondary" onClick={loadElfSymbols} disabled={symbolsLoading}>
                {symbolsLoading ? "..." : t.reloadSymbols}
              </button>
              <label className="watch-interval-label">
                <input type="checkbox" checked={includeFunctions} onChange={(e) => setIncludeFunctions(e.target.checked)} />
                <span>{t.includeFunctions}</span>
              </label>
              <select className="symbol-filter-select" value={symbolTypeFilter} onChange={(e) => setSymbolTypeFilter(e.target.value as "all" | "variables" | "functions")}>
                <option value="variables">{t.variables || "Variables"}</option>
                <option value="functions">Functions</option>
                <option value="all">All</option>
              </select>
            </div>
            {symbolsError && <div className="symbol-error">{symbolsError}</div>}
            <div className="symbol-table-container">
              {symbolsLoading && symbols.length === 0 ? (
                <div className="symbol-empty">Loading symbols...</div>
              ) : symbols.length === 0 ? (
                <div className="symbol-empty">{symbolsError ? "" : "No symbols loaded. Click Reload Symbols."}</div>
              ) : (() => {
                const filtered = symbols.filter((s) => {
                  if (symbolSearch && !s.name.toLowerCase().includes(symbolSearch.toLowerCase())) return false;
                  if (symbolTypeFilter === "variables" && !s.isVariable) return false;
                  if (symbolTypeFilter === "functions" && !s.isFunction) return false;
                  return true;
                });
                const displayLimit = 500;
                const displayed = filtered.slice(0, displayLimit);
                return (
                  <>
                    {filtered.length > displayLimit && (
                      <div className="symbol-count-info">{t.showingCount.replace("{0}", String(displayLimit)).replace("{1}", String(filtered.length))}</div>
                    )}
                    <table className="symbol-table">
                      <thead>
                        <tr>
                          <th>{t.symbolName}</th>
                          <th>{t.address}</th>
                          <th>{t.symbolSize}</th>
                          <th>{t.section}</th>
                          <th>{t.gdbType}</th>
                          <th>{t.addType}</th>
                          <th>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {displayed.map((sym) => {
                          const cached = symbolTypeCache[sym.name];
                          const isLoadingType = symbolTypeLoading[sym.name];
                          const gdbTypeName = cached?.typeName || "—";
                          const addType = cached?.valueTypeHint || guessValueTypeFromSymbol(sym);
                          const isComplex = cached?.expandable && !cached?.drawable;
                          const alreadyAdded = watchVars.some((v) => v.expression === sym.name);
                          return (
                            <tr key={sym.name} className="symbol-row">
                              <td className="symbol-name">{sym.name}</td>
                              <td className="symbol-address">{sym.address}</td>
                              <td>{sym.size !== null && sym.size !== undefined ? `0x${sym.size.toString(16)}` : "—"}</td>
                              <td>{sym.sectionHint}</td>
                              <td>
                                {isLoadingType ? (
                                  <span style={{ color: "var(--muted)" }}>...</span>
                                ) : cached ? (
                                  <span className={isComplex ? "badge badge-stale" : "badge badge-ok"}>{gdbTypeName}</span>
                                ) : (
                                  <button className="btn-sm btn-secondary" style={{ fontSize: "0.7em", height: "22px", padding: "0 6px" }} onClick={() => resolveSymbolType(sym)} disabled={!gdbStatus.running} title={!gdbStatus.running ? t.startGdbForTypes : ""}>{t.resolveType}</button>
                                )}
                              </td>
                              <td>
                                <span className={isComplex ? "badge badge-stale" : "badge badge-ok"}>
                                  {isComplex ? t.complex : addType}
                                </span>
                              </td>
                              <td>
                                {alreadyAdded ? (
                                  <span className="badge badge-neutral">{t.alreadyAdded}</span>
                                ) : (
                                  <button className="btn-sm btn-accent" style={{ fontSize: "0.7em", height: "22px", padding: "0 6px" }} onClick={() => addWatchFromSymbol(sym)}>
                                    {isComplex ? t.addRaw : t.addToWatch}
                                  </button>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </>
                );
              })()}
            </div>
          </div>
        </div>
      )}

      {/* ── Variable Picker Modal ───────────────────────────────── */}
      {variablePickerOpen && (
        <div className="settings-backdrop" onClick={() => setVariablePickerOpen(false)}>
          <div className="variable-picker-modal" onClick={(e) => e.stopPropagation()}>
            <div className="settings-header">
              <div>
                <h2>{t.variablePicker}</h2>
                <p style={{ margin: 0, fontSize: "0.8em", color: "var(--muted)", maxWidth: "600px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{elfPath}</p>
              </div>
              <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                {symbolLoadSource !== "none" && <span className={`badge ${symbolLoadSource === "cache" ? "badge-ok" : symbolLoadSource === "error" ? "badge-missing" : "badge-accent"}`} style={{fontSize:"0.68em"}} title={symbolLoadMessage}>{symbolLoadSource === "cache" ? (language==="zh"?"缓存":"Cache") : symbolLoadSource === "offline-gdb" ? "Offline GDB" : symbolLoadSource === "offline-gdb+nm" ? "GDB+NM" : symbolLoadSource === "nm-fallback" ? "NM" : symbolLoadSource === "fallback-runtime" ? "Runtime" : symbolLoadSource === "error" ? "Error" : symbolLoadSource}</span>}
                {variableTree.length > 0 && <span style={{fontSize:"0.68em",color:"var(--muted)",whiteSpace:"nowrap"}} title={`GDB: ${symbolCacheStats.variables}, Files: ${sourceFilesForSidebar.length - 1}`}>{language==="zh"?`变量: ${variableTree.length} | 文件: ${Math.max(0,sourceFilesForSidebar.length-1)}`:`Vars: ${variableTree.length} | Files: ${Math.max(0,sourceFilesForSidebar.length-1)}`}</span>}
                <select value={variableProviderMode} onChange={(e) => setVariableProviderMode(e.target.value as VariableProviderMode)} style={{fontSize:"0.68em",padding:"2px 4px",borderRadius:4,border:"1px solid var(--border)",background:"var(--bg)",color:"var(--text)"}} title={language==="zh"?"变量数据源":"Variable data source"}>
                  <option value="merged">{language==="zh"?"合并 (GDB+NM)":"Merged (GDB+NM)"}</option>
                  <option value="gdb">{language==="zh"?"仅 GDB":"GDB Only"}</option>
                  <option value="nm">{language==="zh"?"仅 NM":"NM Only"}</option>
                </select>
                {elfPath && <button className="btn-sm btn-accent" onClick={() => loadVariablesWithCache(true)} disabled={variableTreeLoading} title={language==="zh"?"从 ELF 离线加载变量":"Load variables from ELF offline"}>{variableTreeLoading ? "..." : (language==="zh"?"从 ELF 加载":"Load from ELF")}</button>}
                {elfPath && <button className="btn-sm btn-secondary" onClick={() => loadVariablesWithCache(true)} disabled={variableTreeLoading}>{t.reloadVariables}</button>}
                <button className="settings-close" onClick={() => setVariablePickerOpen(false)}>&times;</button>
              </div>
            </div>

            {variableTree.length === 0 && !variableTreeLoading ? (
              <div className="variable-picker-empty">
                {symbolLoadSource === "error" ? <p style={{color:"var(--danger)"}}>{symbolLoadMessage || (language==="zh"?"加载失败":"Load failed")}</p>
                : elfPath ? <p>{language==="zh" ? '尚未加载变量。点击右上角「从 ELF 加载」' : 'Variables not loaded yet. Click "Load from ELF" above.'}</p>
                : !gdbStatus.running ? <p>{t.requiresGdb}</p>
                : <p>{language==="zh" ? '点击「重新加载变量」' : 'Click "Reload Variables"'}</p>}
              </div>
            ) : (
              <div className="variable-picker-layout" style={{ gridTemplateColumns: `${pickerLeftWidth}px 6px 1fr 6px ${pickerRightWidth}px` }}>
                {/* Left: Source Files */}
                <div className="variable-picker-sidebar">
                  <div className="variable-source-list">
                    {projectRootForVariablePicker && (
                      <div className="variable-source-root">
                        <span>{t.projectRoot}</span>
                        <strong title={projectRootForVariablePicker}>
                          {basenamePath(projectRootForVariablePicker) || "-"}
                        </strong>
                      </div>
                    )}
                    <button
                      className={`variable-source-item all${normalizeSourceKey(selectedSourceFile) === "all" ? " active" : ""}`}
                      onClick={() => setSelectedSourceFile("all")}
                    >
                      <span>{t.allFiles}</span>
                      <span className="source-tree-count">{variableTree.filter(n => !isInvalidVariableNode(n)).length}</span>
                    </button>
                    {sourceFileTree.map((node) => (
                      <SourceFileTreeItem
                        key={node.id}
                        node={node}
                        depth={1}
                        selectedKey={normalizeSourceKey(selectedSourceFile)}
                        collapsedDirs={collapsedSourceDirs}
                        onToggleDir={(id) => setCollapsedSourceDirs((prev) => ({ ...prev, [id]: !prev[id] }))}
                        normalizeKey={normalizeSourceKey}
                        onSelectFile={(sourceKey) => setSelectedSourceFile(normalizeSourceKey(sourceKey))}
                      />
                    ))}
                    {sourceFilesForSidebar.length <= 1 && !variableTreeLoading && (
                      <div style={{ padding: 8, fontSize: "0.78em", color: "var(--muted)" }}>—</div>
                    )}
                  </div>
                </div>

                {/* Resizer: left | center */}
                <div
                  className="variable-picker-resizer"
                  onPointerDown={handlePickerResizerDown("left")}
                />

                {/* Center: Variable Tree */}
                <div className="variable-tree-panel">
                  <div className="variable-tree-toolbar">
                    <input
                      type="text"
                      className="variable-tree-search"
                      placeholder={t.searchVariables}
                      value={variableSearch}
                      onChange={(e) => setVariableSearch(e.target.value)}
                    />
                  </div>
                  <div className="variable-tree-list">
                    {variableTreeLoading && variableTree.length === 0 ? (
                      <div className="variable-tree-empty">Loading...</div>
                    ) : variableTreeError ? (
                      <div className="variable-tree-error">{variableTreeError}</div>
                    ) : getFilteredVariableTree().length === 0 ? (
                      <div className="variable-tree-empty">{variableTree.length === 0 ? t.requiresGdb : "No matching variables"}</div>
                    ) : normalizeSourceKey(selectedSourceFile) !== "all" ? (
                      getFilteredVariableTree().map((node) => (
                        <VariableTreeItem
                          key={node.id}
                          node={node}
                          depth={0}
                          expandedIds={expandedVariableIds}
                          selectedId={selectedVariableNodeId}
                          onSelect={setSelectedVariableNodeId}
                          onExpand={expandVariableNode}
                          onAdd={addVariableNodeToWatch}
                          onDoubleClick={addVariableNodeToWatch}
                        />
                      ))
                    ) : (
                      Object.entries(getGroupedVariableTree(projectRootForVariablePicker)).map(([sourceFile, nodes]) => {
                        const isCollapsed = collapsedVariableFileGroups[sourceFile] === true;
                        return (
                          <div key={sourceFile} className="variable-file-group">
                            <div className="variable-file-group-header" onClick={() => setCollapsedVariableFileGroups((prev) => ({ ...prev, [sourceFile]: !prev[sourceFile] }))}>
                              <span className="variable-file-group-toggle">{isCollapsed ? "▸" : "▾"}</span>
                              <span className="variable-file-group-name" title={sourceFile}>{getSourceDisplayPath(sourceFile, projectRootForVariablePicker)}</span>
                              <span className="variable-file-group-count">{nodes.length} {t.variablesInFile}</span>
                            </div>
                            {!isCollapsed && nodes.map((node) => (
                              <VariableTreeItem
                                key={node.id}
                                node={node}
                                depth={0}
                                expandedIds={expandedVariableIds}
                                selectedId={selectedVariableNodeId}
                                onSelect={setSelectedVariableNodeId}
                                onExpand={expandVariableNode}
                                onAdd={addVariableNodeToWatch}
                                onDoubleClick={addVariableNodeToWatch}
                              />
                            ))}
                          </div>
                        );
                      })
                    )}
                  </div>
                  <div className="variable-picker-footer">
                    <span style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap"}}>
                      <span style={{fontSize:"0.72em",color:"var(--muted)"}}>
                        {symbolLoadSource === "cache" ? "💾" : symbolLoadSource === "offline-gdb" ? "🔌" : symbolLoadSource === "offline-gdb+nm" ? "🔌📦" : symbolLoadSource === "nm-fallback" ? "📦" : symbolLoadSource === "runtime-gdb" || symbolLoadSource === "fallback-runtime" ? "⚡" : symbolLoadSource === "error" ? "❌" : "·"} {t.doubleClickToAdd}
                      </span>
                      <span style={{fontSize:"0.68em",color:"var(--muted)"}}>
                        {symbolCacheStats.variables > 0 && <>{symbolCacheStats.variables} vars</>}
                        {symbolCacheStats.typeInfo > 0 && <> · {symbolCacheStats.typeInfo} types</>}
                        {symbolCacheStats.expanded > 0 && <> · {symbolCacheStats.expanded} expanded</>}
                      </span>
                      {elfPath && <button className="btn-sm btn-secondary" style={{fontSize:"0.68em",padding:"2px 6px"}} onClick={() => loadVariablesWithCache(true)} disabled={variableTreeLoading} title={language==="zh"?"重建缓存":"Rebuild Cache"}>{language==="zh"?"重建":"Rebuild"}</button>}
                    </span>
                  </div>
                </div>

                {/* Resizer: center | right */}
                <div
                  className="variable-picker-resizer"
                  onPointerDown={handlePickerResizerDown("right")}
                />

                {/* Right: Detail */}
                <div className="variable-detail-panel">
                  {(() => {
                    const selNode = selectedVariableNodeId ? findNodeById(variableTree, selectedVariableNodeId) : null;
                    if (!selNode) {
                      return <div className="variable-detail-empty">{t.selectFromRight}</div>;
                    }
                    return (
                      <>
                        <div className="variable-detail-row"><span className="label">{t.expression}</span><span className="mono">{selNode.expression}</span></div>
                        {selNode.typeName && <div className="variable-detail-row"><span className="label">{t.type}</span><span className="mono">{selNode.typeName}</span></div>}
                        <div className="variable-detail-row"><span className="label">{t.sourceFile}</span><span title={getVariableNodeSourceKey(selNode)}>{displaySourceFileName(getVariableNodeSourceKey(selNode))}</span></div>
                        {selNode.raw && (selNode.raw as GdbVariableSymbol).sourcePath && (
                          <div className="variable-detail-row"><span className="label">{t.sourcePath}</span><span className="mono variable-detail-mono-path" title={(selNode.raw as GdbVariableSymbol).sourcePath || ""}>{(selNode.raw as GdbVariableSymbol).sourcePath}</span></div>
                        )}
                        <div className="variable-detail-row"><span className="label">{t.drawable}</span><span className={`badge ${selNode.drawable ? "badge-ok" : "badge-neutral"}`}>{selNode.drawable ? "Yes" : "No"}</span></div>
                        <div className="variable-detail-row"><span className="label">{t.expandable}</span><span className={`badge ${selNode.expandable ? "badge-ok" : "badge-neutral"}`}>{selNode.expandable ? "Yes" : "No"}</span></div>
                        {selNode.valueTypeHint && <div className="variable-detail-row"><span className="label">{t.addType}</span><span className="badge badge-accent">{selNode.valueTypeHint}</span></div>}
                        {selNode.raw && (selNode.raw as GdbVariableSymbol).declaration && (
                          <details style={{ marginTop: 6 }}>
                            <summary style={{ fontSize: "0.72em", color: "var(--muted)", cursor: "pointer" }}>{t.rawDeclaration}</summary>
                            <pre className="snapshot-json" style={{ maxHeight: 80, marginTop: 4, fontSize: "0.68em" }}>{(selNode.raw as GdbVariableSymbol).declaration}</pre>
                          </details>
                        )}
                        <div style={{ marginTop: 12, display: "flex", gap: 6, flexWrap: "wrap" }}>
                          {selNode.expandable && (
                            <button className="btn-sm btn-secondary" onClick={() => expandVariableNode(selNode.id)}>
                              {expandedVariableIds[selNode.id] ? t.collapse : t.expand}
                            </button>
                          )}
                          <button className="btn-sm btn-accent" onClick={() => addVariableNodeToWatch(selNode)}>
                            {t.addVariable}
                          </button>
                          <button className="btn-sm btn-secondary" onClick={() => { navigator.clipboard.writeText(selNode.expression); setProfileMessage({ type: "success", text: t.copied }); }}>
                            {t.copyExpression}
                          </button>
                          {selNode.drawable && !selNode.expandable && (
                            <button className="btn-sm btn-accent" onClick={() => { if (!selectedWidgetId) { setProfileMessage({ type: "info", text: language === "zh" ? "请先在画布中选择一个组件" : "Select a widget first" }); setDashboardMode("dashboard"); return; } bindExpressionToWidget(selectedWidgetId, selNode.expression, { valueType: (selNode.valueTypeHint as WatchVariable["value_type"]) || "u32" }); }}>{t.bindToSelectedWidget || "Bind"}</button>
                          )}
                        </div>
                        {selNode.expandable && selNode.loadedChildren && selNode.children && selNode.children.length > 0 && (
                          <div className="variable-detail-action-group">
                            <button className="btn-sm btn-accent" onClick={() => batchAddDrawableChildren(selNode)}>
                              {t.addDrawableChildren}
                            </button>
                          </div>
                        )}
                        {recentAddedExpressions.length > 0 && (
                          <div style={{ marginTop: 10 }}>
                            <div style={{ fontSize: "0.75em", color: "var(--muted)", marginBottom: 4 }}>{t.recentAdded}</div>
                            <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                              {recentAddedExpressions.slice(0, 8).map((expr) => (
                                <span key={expr} className="recent-expression-chip" onClick={() => {
                                  const node = findNodeById(variableTree, `var:${normalizeSourceKey(getVariableNodeSourceKey(variableTree.find(n => n.expression === expr) || variableTree[0]))}:${expr}`);
                                  if (node) addVariableNodeToWatch(node);
                                  else {
                                    const vt = "raw" as WatchVariable["value_type"];
                                    addWatchExpression(expr, vt, { plotVisible: true });
                                  }
                                }} title={expr}>{expr}</span>
                              ))}
                            </div>
                          </div>
                        )}
                      </>
                    );
                  })()}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── Command Palette ────────────────────────────────────────── */}
      {commandPaletteOpen && (() => {
        const filtered = getFilteredCommandActions();
        const clampedIdx = Math.min(commandSelectedIdx, Math.max(0, filtered.length - 1));
        const grouped = groupCommandActions(filtered);
        // Build flat index mapping for keyboard navigation
        let globalIdx = 0;
        return (
          <div className="settings-backdrop" onClick={() => setCommandPaletteOpen(false)}>
            <div className="command-palette-modal" onClick={(e) => e.stopPropagation()}>
              <div className="command-palette-header">
                <div>
                  <h2>{t.commandPalette}</h2>
                  <p>Ctrl+K / Ctrl+Shift+P</p>
                </div>
                <button className="settings-close" onClick={() => setCommandPaletteOpen(false)}>&times;</button>
              </div>
              <div className="command-palette-search-row">
                <span className="command-palette-search-icon">⌘</span>
                <input
                  className="command-palette-input"
                  type="text"
                  placeholder={t.commandPaletteHint}
                  value={commandQuery}
                  onChange={(e) => { setCommandQuery(e.target.value); setCommandSelectedIdx(0); }}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") { setCommandPaletteOpen(false); return; }
                    if (e.key === "ArrowDown") { e.preventDefault(); setCommandSelectedIdx((i) => Math.min(i + 1, filtered.length - 1)); }
                    if (e.key === "ArrowUp") { e.preventDefault(); setCommandSelectedIdx((i) => Math.max(i - 1, 0)); }
                    if (e.key === "Enter" && filtered[clampedIdx]?.enabled) {
                      filtered[clampedIdx].run();
                      setCommandPaletteOpen(false);
                    }
                  }}
                  autoFocus
                />
              </div>
              <div className="command-palette-list">
                {filtered.length === 0 && <div className="command-palette-empty">No matching commands</div>}
                {Object.entries(grouped).map(([group, actions]) => (
                  <div key={group} className="command-palette-section">
                    <div className="command-palette-section-title">{group}</div>
                    {actions.map((a) => {
                      const idx = globalIdx++;
                      return (
                        <div
                          key={a.id}
                          className={`command-palette-item${idx === clampedIdx ? " active" : ""}${!a.enabled ? " disabled" : ""}`}
                          onClick={() => { if (a.enabled) { a.run(); setCommandPaletteOpen(false); } }}
                        >
                          <span className="command-palette-icon">{GROUP_ICONS[group] || "●"}</span>
                          <div className="command-palette-text">
                            <span className="command-palette-title">{a.title}</span>
                            {a.subtitle && <span className="command-palette-subtitle">{a.subtitle}</span>}
                          </div>
                          <div className="command-palette-meta">
                            {a.shortcut && <span className="command-shortcut">{formatShortcut(a.shortcut)}</span>}
                            <span className="command-palette-tag">{group}</span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
              <div className="command-palette-footer">{t.commandPaletteFooter}</div>
            </div>
          </div>
        );
      })()}

      {/* ── Debug Snapshot Modal ────────────────────────────────────── */}
      {debugSnapshotOpen && (() => {
        const snapshot = buildAgentSnapshot();
        const prompt = buildAgentPromptFromSnapshot(snapshot);
        return (
          <div className="settings-backdrop" onClick={() => setDebugSnapshotOpen(false)}>
            <div className="settings-modal snapshot-modal" onClick={(e) => e.stopPropagation()}>
              <div className="settings-header">
                <h2>{t.debugSnapshot}</h2>
                <div style={{ display: "flex", gap: 8 }}>
                  <button className="btn-sm btn-secondary" onClick={() => { navigator.clipboard.writeText(JSON.stringify(snapshot, null, 2)); setProfileMessage({ type: "success", text: t.copied }); }}>{t.copyJson}</button>
                  <button className="btn-sm btn-secondary" onClick={async () => { try { const p = await save({ filters: [{ name: "JSON", extensions: ["json"] }] }) as string | null; if (p) await invoke("write_text_file", { path: p, contents: JSON.stringify(snapshot, null, 2) }); setProfileMessage({ type: "success", text: t.profileSaved }); } catch (e) { setProfileMessage({ type: "error", text: String(e) }); } }}>{t.saveJson}</button>
                  <button className="settings-close" onClick={() => setDebugSnapshotOpen(false)}>&times;</button>
                </div>
              </div>
              <div className="snapshot-tabs">
                <button className={`snapshot-tab${debugSnapshotTab === "json" ? " active" : ""}`} onClick={() => setDebugSnapshotTab("json")}>JSON</button>
                <button className={`snapshot-tab${debugSnapshotTab === "prompt" ? " active" : ""}`} onClick={() => setDebugSnapshotTab("prompt")}>Agent Prompt</button>
                <button className={`snapshot-tab${debugSnapshotTab === "errors" ? " active" : ""}`} onClick={() => setDebugSnapshotTab("errors")}>{t.errors}</button>
                <button className={`snapshot-tab${debugSnapshotTab === "watch" ? " active" : ""}`} onClick={() => setDebugSnapshotTab("watch")}>{t.watchVariables}</button>
              </div>
              <div className="snapshot-content">
                {debugSnapshotTab === "json" && (
                  <pre className="snapshot-json">{JSON.stringify(snapshot, null, 2)}</pre>
                )}
                {debugSnapshotTab === "prompt" && (
                  <>
                    <pre className="snapshot-json">{prompt}</pre>
                    <div className="snapshot-actions">
                      <button className="btn-sm btn-accent" onClick={() => { navigator.clipboard.writeText(prompt); setProfileMessage({ type: "success", text: t.agentPromptCopied }); }}>{t.copyAgentPrompt}</button>
                    </div>
                  </>
                )}
                {debugSnapshotTab === "errors" && (
                  <div className="snapshot-error-list">
                    {snapshot.errors.length === 0 ? <p className="watch-hint">{t.noErrors}</p> : snapshot.errors.map((e, i) => <div key={i} className="error" style={{ marginBottom: 4 }}>{e}</div>)}
                  </div>
                )}
                {debugSnapshotTab === "watch" && (
                  <table className="snapshot-table">
                    <thead><tr><th>{t.expression}</th><th>Value</th><th>Status</th><th>{t.groupMode}</th></tr></thead>
                    <tbody>
                      {snapshot.watch.variables.map((v, i) => (
                        <tr key={i}>
                          <td className="mono">{v.expression}</td>
                          <td className="mono">{v.value ?? "—"}</td>
                          <td><span className={`badge ${v.status === "ok" ? "badge-ok" : v.status === "error" ? "badge-missing" : v.status === "stale" ? "badge-stale" : "badge-neutral"}`}>{v.status}</span></td>
                          <td>{v.group}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          </div>
        );
      })()}

      {/* ── Agent Bridge Modal ─────────────────────────────────────── */}
      {agentBridgeOpen && (
        <div className="settings-backdrop" onClick={() => setAgentBridgeOpen(false)}>
          <div className="settings-modal agent-bridge-modal" onClick={(e) => e.stopPropagation()}>
            <div className="settings-header">
              <h2>{t.agentBridge}</h2>
              <button className="settings-close" onClick={() => setAgentBridgeOpen(false)}>&times;</button>
            </div>
            <div className="settings-body" style={{ padding: 20, gap: 16, flexDirection: "column" }}>
              <label className="settings-checkbox">
                <input type="checkbox" checked={agentBridgeEnabled} onChange={(e) => setAgentBridgeEnabled(e.target.checked)} />
                <span>{t.enableAgentBridge}</span>
              </label>
              <div>
                <h3 style={{ fontSize: "0.85em", fontWeight: 600, color: "var(--muted)", marginBottom: 6 }}>{t.snapshotPath}</h3>
                <div className="path-input-row">
                  <input type="text" value={agentSnapshotPath} onChange={(e) => setAgentSnapshotPath(e.target.value)} placeholder="/path/to/snapshot.json" />
                  <button className="browse-button" onClick={async () => { try { const p = await save({ filters: [{ name: "JSON", extensions: ["json"] }] }) as string | null; if (p) setAgentSnapshotPath(p); } catch {} }}>{t.browse}</button>
                </div>
              </div>
              <div>
                <h3 style={{ fontSize: "0.85em", fontWeight: 600, color: "var(--muted)", marginBottom: 6 }}>{t.snapshotInterval}</h3>
                <input type="number" value={agentSnapshotIntervalMs} onChange={(e) => setAgentSnapshotIntervalMs(Math.max(250, Number(e.target.value) || 1000))} style={{ width: 120 }} />
              </div>
              {agentLastWriteMs && <div style={{ fontSize: "0.78em", color: "var(--muted)" }}>{t.lastWrite}: {new Date(agentLastWriteMs).toLocaleTimeString()}</div>}
              {agentBridgeError && <div className="error">{agentBridgeError}</div>}
              <div className="panel-divider" />
              <div className="snapshot-actions">
                <button className="btn-sm btn-accent" onClick={writeAgentSnapshot}>{t.writeOnce}</button>
                <button className="btn-sm btn-secondary" onClick={() => { const s = buildAgentSnapshot(); navigator.clipboard.writeText(JSON.stringify(s, null, 2)); setProfileMessage({ type: "success", text: t.copied }); }}>{t.copyJson}</button>
                <button className="btn-sm btn-secondary" onClick={() => { const s = buildAgentSnapshot(); const p = buildAgentPromptFromSnapshot(s); navigator.clipboard.writeText(p); setProfileMessage({ type: "success", text: t.agentPromptCopied }); }}>{t.copyAgentPrompt}</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── Workspace Rename Modal ─────────────────────────────── */}
      {workspaceRenameOpen && (
        <div className="settings-backdrop compact-modal-backdrop" onClick={() => setWorkspaceRenameOpen(false)}>
          <form className="rename-workspace-modal" onClick={(e) => e.stopPropagation()} onSubmit={(e) => { e.preventDefault(); applyWorkspaceRename(); }}>
            <div className="rename-workspace-header">
              <h2>{t.renameWorkspaceTitle}</h2>
              <button type="button" className="modal-close-button" onClick={() => setWorkspaceRenameOpen(false)} aria-label="Close">&times;</button>
            </div>
            <label className="rename-workspace-field">
              <span>{t.workspaceName}</span>
              <input className="rename-workspace-input" value={workspaceRenameDraft} onChange={(e) => setWorkspaceRenameDraft(e.target.value)}
                autoFocus onFocus={(e) => e.currentTarget.select()}
                placeholder={language === "zh" ? "输入工作区名称" : "Enter workspace name"} />
            </label>
            <div className="rename-workspace-hint">
              {language === "zh" ? "仅修改工作区显示名称，不会重命名文件。保存工作区后会写入 JSON。" : "This changes the workspace display name only. It does not rename the file. Save the workspace to write it to JSON."}
            </div>
            <div className="rename-workspace-actions">
              <button type="button" className="btn-secondary" onClick={() => setWorkspaceRenameOpen(false)}>{t.cancel}</button>
              <button type="submit" className="btn-accent" disabled={!workspaceRenameDraft.trim()}>{t.rename}</button>
            </div>
          </form>
        </div>
      )}

      {/* ── Settings Modal ─────────────────────────────────────── */}
      {settingsOpen && (
        <div className="settings-backdrop" onClick={() => setSettingsOpen(false)}>
          <div className="settings-modal" onClick={(e) => e.stopPropagation()}>
            <div className="settings-header">
              <h2>{t.settings}</h2>
              <button className="settings-close" onClick={() => setSettingsOpen(false)}>&times;</button>
            </div>
            <div className="settings-body">
              <div className="settings-sidebar">
                <button className={`settings-sidebar-item${settingsTab === "general" ? " active" : ""}`} onClick={() => setSettingsTab("general")}>{t.general}</button>
                <button className={`settings-sidebar-item${settingsTab === "toolchain" ? " active" : ""}`} onClick={() => setSettingsTab("toolchain")}>{t.toolchain}</button>
                <button className={`settings-sidebar-item${settingsTab === "openocd" ? " active" : ""}`} onClick={() => setSettingsTab("openocd")}>{t.openocd}</button>
              </div>
              <div className="settings-content">
                {settingsTab === "general" && (
                  <div className="settings-section">
                    <h3>{t.language}</h3>
                    <div className="settings-row">
                      <select value={language} onChange={(e) => setLanguage(e.target.value as AppLanguage)}>
                        <option value="zh">中文</option>
                        <option value="en">English</option>
                      </select>
                    </div>
                    <h3>{t.appearance}</h3>
                    <div className="settings-row">
                      <select value={appTheme} onChange={(e) => setAppTheme(e.target.value as AppTheme)}>
                        <option value="light">{t.themeLight}</option>
                        <option value="dark">{t.themeDark}</option>
                      </select>
                    </div>
                    <h3>{t.deviceProfile}</h3>
                    <div className="settings-row">
                      <select value={deviceProfile} onChange={(e) => { setDeviceProfile(e.target.value); const p = DEVICE_PROFILES[e.target.value]; if (p) { setOcdMode(p.ocdMode); if (p.interfaceCfg) setInterfaceCfg(p.interfaceCfg); if (p.targetCfg) setTargetCfg(p.targetCfg); if (p.adapterSpeed) setAdapterSpeed(p.adapterSpeed); if (p.cfgFile) setOcdCfgFile(p.cfgFile); } }}>
                        {Object.entries(DEVICE_PROFILES).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
                      </select>
                    </div>
                    <h3>{language === "zh" ? "最大保留点数" : "Max Retained Points"}</h3>
                    <div className="settings-row">
                      <input type="number" value={chartMaxPoints} min={1000} max={200000} step={1000}
                        onChange={(e) => setChartMaxPoints(Math.max(1000, Math.min(200000, Number(e.target.value) || 50000)))} />
                      <span style={{fontSize:"0.78em",color:"var(--muted)"}}>1000 ~ 200000</span>
                    </div>
                  </div>
                )}
                {settingsTab === "toolchain" && (
                  <div className="settings-section">
                    <h3>{t.armToolchainBinDir}</h3>
                    <div className="path-input-row">
                      <input type="text" value={toolchainBinDir} onChange={(e) => setToolchainBinDir(e.target.value)} placeholder="C:\arm-gnu-toolchain\bin" />
                      <button className="browse-button" onClick={() => pickDirectory(setToolchainBinDir)}>{t.browse}</button>
                    </div>
                    <h3>{t.gdbExecutablePath}</h3>
                    <div className="path-input-row">
                      <input type="text" value={gdbExePath} onChange={(e) => setGdbExePath(e.target.value)} placeholder="arm-none-eabi-gdb" />
                      <button className="browse-button" onClick={() => pickFile(setGdbExePath, [{ name: "Executable", extensions: ["exe"] }])}>{t.browse}</button>
                    </div>
                  </div>
                )}
                {settingsTab === "openocd" && (
                  <div className="settings-section">
                    <h3>{t.openocdExecutablePath}</h3>
                    <div className="path-input-row">
                      <input type="text" value={ocdExePath} onChange={(e) => setOcdExePath(e.target.value)} />
                      <button className="browse-button" onClick={() => pickFile(setOcdExePath, [{ name: "Executable", extensions: ["exe"] }])}>{t.browse}</button>
                    </div>
                    <h3>{t.openocdScriptsDir}</h3>
                    <div className="path-input-row">
                      <input type="text" value={ocdScriptsDir} onChange={(e) => setOcdScriptsDir(e.target.value)} />
                      <button className="browse-button" onClick={() => pickDirectory(setOcdScriptsDir)}>{t.browse}</button>
                    </div>
                    <h3>{t.openocdCfgFile}</h3>
                    <div className="path-input-row">
                      <input type="text" value={ocdCfgFile} onChange={(e) => setOcdCfgFile(e.target.value)} />
                      <button className="browse-button" onClick={() => pickFile(setOcdCfgFile, [{ name: "OpenOCD Config", extensions: ["cfg"] }])}>{t.browse}</button>
                    </div>
                    <h3>{t.extraCommands}</h3>
                    <textarea value={ocdExtraCommands} onChange={(e) => setOcdExtraCommands(e.target.value)} rows={3} placeholder="-c &quot;command&quot;" />
                    <label className="settings-checkbox">
                      <input type="checkbox" checked={disableTelnetTcl} onChange={(e) => setDisableTelnetTcl(e.target.checked)} />
                      <span>{t.disableTclTelnet}</span>
                    </label>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── Widget Palette Modal ────────────────────────────────────── */}
      {/* ── Context Menu ─────────────────────────────────────────── */}
      {dashboardContextMenu && (() => {
        const cm = dashboardContextMenu;
        const menuX = Math.min(cm.x, window.innerWidth - 220);
        const menuY = Math.min(cm.y, window.innerHeight - 320);
        return (
          <div className="dashboard-context-menu-backdrop" onClick={closeContextMenu} onContextMenu={e => e.preventDefault()}>
            <div className="dashboard-context-menu" style={{ left: menuX, top: menuY }}>
              {cm.kind === "widget" && cm.widgetId && (<>
                <div className="dashboard-context-menu-title">{language==="zh"?"组件":"Widget"}</div>
                <button className="dashboard-context-menu-item" onClick={()=>{closeContextMenu();}}>{t.openInspector||"Open Inspector"}</button>
                <button className="dashboard-context-menu-item" onClick={()=>{duplicateDashboardWidget(cm.widgetId!);closeContextMenu();}}>{t.duplicateWidget}</button>
                <button className="dashboard-context-menu-item" onClick={()=>{navigator.clipboard.writeText(JSON.stringify(dashboardCanvas.widgets.find(w=>w.id===cm.widgetId),null,2));closeContextMenu();}}>{t.copyWidgetJson||"Copy JSON"}</button>
                <div className="dashboard-context-menu-divider" />
                <button className="dashboard-context-menu-item danger" onClick={()=>{deleteDashboardWidget(cm.widgetId!);closeContextMenu();}}>{t.deleteWidget||"Delete"}</button>
              </>)}
              {cm.kind === "selection" && (<>
                <div className="dashboard-context-menu-title">{selectedWidgetIds.length} {language==="zh"?"个组件":"widgets"}</div>
                <button className="dashboard-context-menu-item" onClick={()=>{tidyArrangeSelected();closeContextMenu();}}>{t.tidyArrange||"Tidy Arrange"}</button>
                <button className="dashboard-context-menu-item" onClick={()=>{alignSelected("left");closeContextMenu();}}>{t.alignLeft||"Align Left"}</button>
                <button className="dashboard-context-menu-item" onClick={()=>{alignSelected("top");closeContextMenu();}}>{t.alignTop||"Align Top"}</button>
                <button className="dashboard-context-menu-item" onClick={()=>{equalizeSelected("both");closeContextMenu();}}>{t.equalizeBoth||"Equalize Size"}</button>
                <button className="dashboard-context-menu-item" onClick={()=>{distributeSelected("horizontal");closeContextMenu();}}>{t.distributeHorizontal||"Distribute H"}</button>
                <div className="dashboard-context-menu-divider" />
                <button className="dashboard-context-menu-item" onClick={()=>{duplicateSelectedWidgets();closeContextMenu();}}>{t.duplicateSelectedWidgets||"Duplicate"}</button>
                <button className="dashboard-context-menu-item danger" onClick={()=>{deleteSelectedWidgets();closeContextMenu();}}>{t.deleteSelectedWidgets||"Delete All"}</button>
              </>)}
              {cm.kind === "canvas" && (<>
                <div className="dashboard-context-menu-title">{language==="zh"?"画布":"Canvas"}</div>
                <button className="dashboard-context-menu-item" onClick={()=>{selectAllWidgets();closeContextMenu();}}>{t.selectAllWidgets||"Select All"}</button>
                <button className="dashboard-context-menu-item" onClick={()=>{const ws=dashboardCanvas.widgets;if(ws.length){setMultiWidgetSelection(ws.map(w=>w.id));tidyArrangeSelected();}closeContextMenu();}}>{t.tidyArrangeAll||"Tidy All"}</button>
                <button className="dashboard-context-menu-item" onClick={()=>{clearWidgetSelection();closeContextMenu();}}>{t.clearSelection||"Clear Selection"}</button>
              </>)}
            </div>
          </div>
        );
      })()}

      {/* ── Expression Drag Ghost ────────────────────────────────── */}
      {expressionDrag?.active && (
        <div className="expression-drag-ghost" style={{ left: expressionDrag.x + 12, top: expressionDrag.y + 12 }}>
          {expressionDrag.payload.label || expressionDrag.payload.expression}
        </div>
      )}

      {/* ── Palette Drag Ghost ────────────────────────────────────── */}
      {paletteDrag?.active && (
        <div className="widget-drag-ghost" style={{ left: paletteDrag.x + 12, top: paletteDrag.y + 12 }}>
          <div className="widget-drag-ghost-preview">
            <WidgetCatalogPreview type={paletteDrag.type} />
          </div>
          <div className="widget-drag-ghost-title">{getWidgetTitle(paletteDrag.type)}</div>
        </div>
      )}

      {/* ── Toast Stack (bottom-right) ──────────────────────────────── */}
      {toasts.length > 0 && (
        <div className="toast-stack">
          {toasts.map((toast) => (
            <div key={toast.id} className={`toast-card toast-${toast.type}`} onClick={() => dismissToast(toast.id)}>
              <div className="toast-icon">
                {toast.type === "success" ? "✓" : toast.type === "error" ? "✕" : toast.type === "warning" ? "⚠" : "ℹ"}
              </div>
              <div className="toast-body">
                <div className="toast-title">{toast.title}</div>
                {toast.message && <div className="toast-message">{toast.message}</div>}
              </div>
              <button className="toast-close" onClick={(e) => { e.stopPropagation(); dismissToast(toast.id); }}>&times;</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default App;
