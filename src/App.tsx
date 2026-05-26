import { useState, useEffect, useRef, useMemo, useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open, save } from "@tauri-apps/plugin-dialog";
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
}

type WatchHistoryMap = Record<string, WatchSamplePoint[]>;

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
  selectedWatchId,
  lang,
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
  selectedWatchId: string | null;
  lang: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [resizeVersion, setResizeVersion] = useState(0);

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

    ctx.fillStyle = "#fdf8f0";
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

    // ── Compute time range ───────────────────────────────────────────
    function computePlotTimeRange(allPts: { t: number }[], wSec: number, mode: PlotXMode): { tStart: number; tEnd: number } {
      const now = Date.now();
      const wMs = Math.max(1000, wSec * 1000);
      if (allPts.length === 0) return { tStart: now - wMs, tEnd: now };

      let tMin = Infinity, tMax = -Infinity;
      for (const p of allPts) { if (p.t < tMin) tMin = p.t; if (p.t > tMax) tMax = p.t; }
      if (!Number.isFinite(tMin) || !Number.isFinite(tMax)) return { tStart: now - wMs, tEnd: now };

      const dataSpan = Math.max(0, tMax - tMin);

      if (mode === "rolling") {
        const te = Math.max(now, tMax);
        return { tStart: te - wMs, tEnd: te };
      }

      if (mode === "full_history") {
        const span = Math.max(dataSpan, 1000);
        const pad = Math.max(span * 0.06, 250);
        return { tStart: tMin - pad, tEnd: tMax + pad };
      }

      // auto_fit
      if (dataSpan < wMs * 0.7) {
        const span = Math.max(dataSpan, 1500);
        const center = (tMin + tMax) / 2;
        const pad = Math.max(span * 0.08, 250);
        return { tStart: center - span / 2 - pad, tEnd: center + span / 2 + pad };
      }

      const te = Math.max(now, tMax);
      return { tStart: te - wMs, tEnd: te };
    }

    // Gather all visible points for time range calculation
    const allVisiblePoints: { t: number }[] = [];
    for (const v of visible) {
      const history = historyRef.current[v.id] ?? [];
      for (const p of history) allVisiblePoints.push({ t: p.t });
    }

    const { tStart, tEnd } = computePlotTimeRange(allVisiblePoints, windowSec, plotXMode);
    const safeTimeSpan = Math.max(1, tEnd - tStart);
    const toX = (t: number) => PAD.left + ((t - tStart) / safeTimeSpan) * plotW;

    // Build series data within time range
    const seriesData: { id: string; expr: string; points: { t: number; v: number }[] }[] = [];
    for (const v of visible) {
      const history = historyRef.current[v.id] ?? [];
      const windowed = history.filter((p) => p.t >= tStart && p.t <= tEnd);
      seriesData.push({ id: v.id, expr: v.expression, points: windowed.map((p) => ({ t: p.t, v: p.value })) });
    }

    // Empty state
    if (visible.length === 0 || seriesData.every((s) => s.points.length === 0)) {
      ctx.strokeStyle = "#e8e0d4"; ctx.lineWidth = 0.5;
      const xTicks = computeTimeTicks(tStart, tEnd, 5);
      for (const _ of xTicks) { const x = PAD.left + ((_ - tStart) / safeTimeSpan) * plotW; ctx.beginPath(); ctx.moveTo(x, PAD.top); ctx.lineTo(x, PAD.top + plotH); ctx.stroke(); }
      const yTicks = computeNiceTicks(0, 1, 4);
      for (const tick of yTicks) { const y = PAD.top + plotH - (tick * plotH); ctx.beginPath(); ctx.moveTo(PAD.left, y); ctx.lineTo(PAD.left + plotW, y); ctx.stroke(); }
      ctx.strokeStyle = "#d0c8b8"; ctx.lineWidth = 1;
      ctx.strokeRect(PAD.left, PAD.top, plotW, plotH);
      ctx.fillStyle = "#b0a898"; ctx.font = "13px sans-serif"; ctx.textAlign = "center";
      ctx.fillText(emptyMessage, W / 2, H / 2); ctx.textAlign = "start";
      return;
    }

    // ── Range / draw helpers ─────────────────────────────────────────
    function computeRange(points: { v: number }[], cfg: PlotChannelConfig | undefined): { min: number; max: number } {
      let lo = Infinity, hi = -Infinity;
      for (const p of points) { if (p.v < lo) lo = p.v; if (p.v > hi) hi = p.v; }
      if (!Number.isFinite(lo) || !Number.isFinite(hi)) return { min: 0, max: 1 };
      if (cfg?.yMode === "manual" && Number.isFinite(cfg.yMin) && Number.isFinite(cfg.yMax) && cfg.yMax! > cfg.yMin!) {
        lo = cfg.yMin!; hi = cfg.yMax!;
      } else {
        const margin = (hi - lo) * 0.1 || 1;
        lo -= margin; hi += margin;
      }
      const scale = cfg?.yScale ?? 1;
      const center = (lo + hi) / 2;
      const half = ((hi - lo) / 2) / Math.max(scale * yZoom, 0.01);
      lo = center - half; hi = center + half;
      if (hi - lo < 1e-6) { lo = center - 0.5; hi = center + 0.5; }
      return { min: lo, max: hi };
    }

    function drawSeriesLine(points: { t: number; v: number }[], toY: (v: number) => number, color: string, lineWidth: number) {
      if (points.length === 0) return;
      ctx.strokeStyle = color; ctx.lineWidth = lineWidth; ctx.beginPath();
      const maxPts = Math.floor(plotW * 2);
      const step = Math.max(1, Math.ceil(points.length / maxPts));
      let started = false;
      for (let i = 0; i < points.length; i += step) {
        const x = toX(points[i].t), y = toY(points[i].v);
        if (!started) { ctx.moveTo(x, y); started = true; } else { ctx.lineTo(x, y); }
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
      ctx.strokeStyle = "#e8e0d4"; ctx.lineWidth = 0.5;
      for (const tick of xTicks) {
        const x = PAD.left + ((tick - tStart) / safeTimeSpan) * plotW;
        ctx.beginPath(); ctx.moveTo(x, PAD.top); ctx.lineTo(x, PAD.top + plotH); ctx.stroke();
      }
      ctx.fillStyle = "#817566"; ctx.font = "10px monospace"; ctx.textAlign = "center";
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
        if (yMin === yMax) { yMin -= 1; yMax += 1; }
      }
      const center = (yMin + yMax) / 2;
      const half = ((yMax - yMin) / 2) / Math.max(yZoom, 0.01);
      yMin = center - half; yMax = center + half;
      if (yMax - yMin < 1e-6) { yMin = center - 0.5; yMax = center + 0.5; }

      // Draw plot area border
      ctx.strokeStyle = "#d0c8b8"; ctx.lineWidth = 1;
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
            ctx.fillStyle = "#b0a898"; ctx.font = "9px sans-serif"; ctx.textAlign = "left";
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
      ctx.strokeStyle = "#d0c8b8"; ctx.lineWidth = 1;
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
        ctx.fillStyle = "#9a8f80"; ctx.font = "9px sans-serif"; ctx.textAlign = "left";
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
      ctx.strokeStyle = "#e8e0d4"; ctx.lineWidth = 0.5;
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
        ctx.strokeStyle = "#e8e0d4"; ctx.lineWidth = 0.5;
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
          ctx.fillStyle = "#9a8f80"; ctx.font = "9px monospace"; ctx.textAlign = "right";
          const rangeStr = `${formatTickValue(range.min)} ~ ${formatTickValue(range.max)}`;
          ctx.fillText(rangeStr, PAD.left + plotW - 6, labelY + 13);
        }
        ctx.textAlign = "start";

        const toY = (v: number) => laneTop + laneH - ((v - range.min) / (range.max - range.min)) * laneH;
        drawSeriesLine(s.points, toY, color, cfg?.lineWidth ?? 1.5);
        drawMarkers(s.points, toY, color);
      }

      // X axis labels at bottom
      ctx.fillStyle = "#817566"; ctx.font = "10px monospace"; ctx.textAlign = "center";
      for (const tick of xTicks) {
        const x = PAD.left + ((tick - tStart) / safeTimeSpan) * plotW;
        ctx.fillText(formatTimeTick(tick, tStart, tEnd), x, H - 6);
      }
      ctx.textAlign = "start";
    }
  }, [version, resizeVersion, watchVars, visibleIds, plotChannelCfg, windowSec, autoScale, yZoom, yScaleMode, plotXMode, selectedWatchId, historyRef, lang]);

  return (
    <div ref={containerRef} className="live-plot-canvas-fill">
      <canvas ref={canvasRef} className="live-plot-canvas" />
    </div>
  );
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
  node,
  depth,
  expandedIds,
  selectedId,
  onSelect,
  onExpand,
  onAdd,
  onDoubleClick,
}: {
  node: VariableTreeNode;
  depth: number;
  expandedIds: Record<string, boolean>;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onExpand: (id: string) => void;
  onAdd: (node: VariableTreeNode) => void;
  onDoubleClick: (node: VariableTreeNode) => void;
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
          <span
            className="variable-tree-toggle"
            onClick={(e) => { e.stopPropagation(); if (hasChildren) onExpand(node.id); }}
          >
            {hasChildren ? (isExpanded ? "▾" : "▸") : "•"}
          </span>
          <span className="variable-tree-name">{node.name}</span>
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
            <button
              className="btn-sm btn-accent"
              style={{ fontSize: "0.68em", height: "20px", padding: "0 5px" }}
              onClick={(e) => { e.stopPropagation(); onAdd(node); }}
            >
              Add
            </button>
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
      plotSettings: "曲线设置", visibleInPlot: "显示曲线", color: "颜色",
      lineWidth: "线宽", yMode: "Y 轴模式", auto: "自动", manual: "手动",
      yMin: "Y 最小值", yMax: "Y 最大值", yScale: "Y 缩放",
      resetStyle: "重置样式", manualYHint: "手动 Y 轴建议单变量显示时使用",
      yScaleMode: "Y 轴模式", globalScale: "全局", perChannelScale: "独立缩放", stackedScale: "分轨显示",
      perChannelHint: "独立缩放：每个变量使用自己的 Y 轴范围",
      stackedHint: "分轨显示：每个变量独占一个轨道",
      profileName: "配置名称", renameProfile: "重命名配置", edit: "编辑", saveName: "保存名称",
      xMode: "X 轴模式", autoFit: "智能适配", rollingWindow: "滚动窗口", fullHistory: "全部历史",
      autoFitHint: "智能适配：历史较短时自动填满视野，历史较长时滚动显示",
      rollingHint: "滚动窗口：始终显示最近 N 秒",
      fullHistoryHint: "全部历史：显示当前全部采样历史",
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
      plotSettings: "Plot Settings", visibleInPlot: "Visible in Plot", color: "Color",
      lineWidth: "Line Width", yMode: "Y Mode", auto: "Auto", manual: "Manual",
      yMin: "Y Min", yMax: "Y Max", yScale: "Y Scale",
      resetStyle: "Reset Style", manualYHint: "Manual Y works best with one visible channel",
      yScaleMode: "Y Scale Mode", globalScale: "Global", perChannelScale: "Per Channel", stackedScale: "Stacked",
      perChannelHint: "Per Channel: each variable uses its own Y range",
      stackedHint: "Stacked: each variable gets its own lane",
      profileName: "Profile Name", renameProfile: "Rename Profile", edit: "Edit", saveName: "Save Name",
      xMode: "X Mode", autoFit: "Auto Fit", rollingWindow: "Rolling", fullHistory: "Full History",
      autoFitHint: "Auto Fit: fit short history, roll when history exceeds window",
      rollingHint: "Rolling: always show latest N seconds",
      fullHistoryHint: "Full History: show all recorded samples",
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
    },
  };
  const t = i18n[language];

  type TopMenu = "file" | "view" | "settings" | null;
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
  const [editingProfileName, setEditingProfileName] = useState(false);
  const [profileNameDraft, setProfileNameDraft] = useState("");
  const [disconnectLoading, setDisconnectLoading] = useState(false);
  const applyingProfileRef = useRef(false);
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
      plot: { windowSec: chartWindowSec, yZoom: chartYZoom, autoScaleY, yScaleMode: plotYScaleMode, xMode: plotXMode },
      ui: { language, showLogs, logTab },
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

  function buildWatchHistoryCsv(): string {
    const activeVars = watchVars.filter((v) => (watchHistoryRef.current[v.id] ?? []).length > 0);
    if (activeVars.length === 0) return "";

    const CSV_BUCKET_MS = 10;
    const rowsByBucket = new Map<number, { timestamp: number; values: Record<string, number> }>();

    for (const v of activeVars) {
      const history = watchHistoryRef.current[v.id] ?? [];
      for (const p of history) {
        if (!Number.isFinite(p.value)) continue;
        const bucket = Math.round(p.t / CSV_BUCKET_MS) * CSV_BUCKET_MS;
        let row = rowsByBucket.get(bucket);
        if (!row) {
          row = { timestamp: p.t, values: {} };
          rowsByBucket.set(bucket, row);
        }
        row.timestamp = Math.min(row.timestamp, p.t);
        row.values[v.id] = p.value;
      }
    }

    const rows = Array.from(rowsByBucket.values()).sort((a, b) => a.timestamp - b.timestamp);
    if (rows.length === 0) return "";

    const t0 = rows[0].timestamp;
    const header = [
      "timestamp_ms", "relative_time_s",
      ...activeVars.map((v) => escapeCsvCell(v.expression)),
    ];
    const lines = [
      header.join(","),
      ...rows.map((row) => [
        String(row.timestamp),
        ((row.timestamp - t0) / 1000).toFixed(6),
        ...activeVars.map((v) => {
          const value = row.values[v.id];
          return Number.isFinite(value) ? String(value) : "";
        }),
      ].join(",")),
    ];
    return lines.join("\n");
  }

  function applyProfile(profile: OctoLinkProfile) {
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

  async function exportWatchDataCsv() {
    setActiveMenu(null);
    const csv = buildWatchHistoryCsv();
    if (!csv.trim()) {
      setProfileMessage({ type: "error", text: t.noHistoryToExport });
      return;
    }
    try {
      const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
      const defaultName = `${sanitizeFileName(currentProfileName || "octolink")}_watch_${ts}.csv`;
      const selectedPath = await save({
        title: "Export Watch Data CSV",
        defaultPath: defaultName,
        filters: [{ name: "CSV", extensions: ["csv"] }],
      });
      if (!selectedPath) return;
      const finalPath = selectedPath.toLowerCase().endsWith(".csv") ? selectedPath : `${selectedPath}.csv`;
      await invoke("write_text_file", { path: finalPath, contents: csv });
      setProfileMessage({ type: "success", text: t.csvExported });
    } catch (e) {
      setProfileMessage({ type: "error", text: String(e) });
    }
  }

  async function loadRecentProfile(rp: RecentProfile) {
    setActiveMenu(null);
    try {
      const contents = await invoke<string>("read_text_file", { path: rp.path });
      const parsed = JSON.parse(contents);
      const profile = validateProfile(parsed);
      applyProfile(profile);
      setCurrentProfilePath(rp.path);
      setCurrentProfileName(profile.name);
      addRecentProfile(rp.path, profile.name);
      setProfileDirty(false);
      setProfileMessage({ type: "success", text: t.profileLoaded });
    } catch {
      setProfileMessage({ type: "error", text: `${t.profileLoadError}: ${rp.path}` });
      setRecentProfiles((prev) => prev.filter((r) => r.path !== rp.path));
    }
  }

  function clearRecentProfiles() {
    setRecentProfiles([]);
    setActiveMenu(null);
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
  const [logTab, setLogTab] = useState<"gdb" | "openocd">("gdb");
  const [autoScrollLogs, setAutoScrollLogs] = useState(false);
  const [showVerboseLogs, setShowVerboseLogs] = useState(false);
  const [selectedWatchId, setSelectedWatchId] = useState<string | null>(null);

  // ── Chart / History state ─────────────────────────────────────────────
  const watchHistoryRef = useRef<WatchHistoryMap>({});
  const [chartVisibleIds, setChartVisibleIds] = useState<Record<string, boolean>>({});
  const [plotChannelConfig, setPlotChannelConfig] = useState<Record<string, PlotChannelConfig>>({});
  const [chartWindowSec, setChartWindowSec] = useState(10);
  const [chartMaxPoints] = useState(3000);
  const [chartVersion, setChartVersion] = useState(0);
  const [autoScaleY, setAutoScaleY] = useState(true);
  const lastChartUpdateRef = useRef(0);
  const chartPendingRef = useRef(false);

  // ── Dirty tracking ─────────────────────────────────────────────────────
  useEffect(() => {
    if (!profileInitializedRef.current) return;
    if (applyingProfileRef.current) return;
    setProfileDirty(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [elfPath, gdbExePath, toolchainBinDir, ocdMode, ocdExePath, ocdScriptsDir, ocdCfgFile,
    interfaceCfg, targetCfg, adapterSpeed, ocdExtraCommands, disableTelnetTcl, deviceProfile,
    watchMode, watchInterval, chartWindowSec, chartYZoom, autoScaleY, plotYScaleMode, plotXMode, language, showLogs, logTab]);

  useEffect(() => {
    if (!profileInitializedRef.current) return;
    if (applyingProfileRef.current) return;
    setProfileDirty(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watchVars.length, chartVisibleIds, plotChannelConfig]);

  useEffect(() => {
    profileInitializedRef.current = true;
  }, []);

  // ── Startup restore ────────────────────────────────────────────────────
  useEffect(() => {
    async function restoreProfile() {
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
    list.push({ t: now, value: n, raw: rawValue });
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
      // Try GDB type query first
      if (gdbStatus.running) {
        const info = await queryGdbType(expr, false);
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

  async function resolveSymbolType(symbol: ElfSymbol) {
    if (!gdbStatus.running) {
      setProfileMessage({ type: "info", text: t.startGdbForTypes });
      return;
    }
    setSymbolTypeLoading((prev) => ({ ...prev, [symbol.name]: true }));
    const info = await queryGdbType(symbol.name, false);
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
        request: { includeStatic: true, includeFunctions: false, maxVariables: 5000, includeSystemFiles: false },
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
      const result = await invoke<GdbExpandExpressionResult>("gdb_expand_expression", {
        request: { expression: node.expression, maxArrayItems: 16 },
      });
      if (!result.success) {
        setProfileMessage({ type: "error", text: result.error || "Failed to expand" });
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

  function getBaseName(path: string): string {
    const normalized = path.replace(/\\/g, "/");
    const parts = normalized.split("/").filter(Boolean);
    return parts[parts.length - 1] || path;
  }

  function hasPathSeparator(path: string): boolean {
    return path.includes("/") || path.includes("\\");
  }

  function dedupeAndDropBasenameDuplicates(keys: string[]): string[] {
    const normalized = keys
      .map(normalizeSourceKey)
      .filter((k) => k && k !== "unknown" && k !== "all");
    const unique = Array.from(new Set(normalized));
    const fullLikeKeys = unique.filter(hasPathSeparator);
    const fullBasenames = new Set(fullLikeKeys.map(getBaseName));
    return unique
      .filter((key) => {
        if (hasPathSeparator(key)) return true;
        return !fullBasenames.has(getBaseName(key));
      })
      .sort((a, b) => a.localeCompare(b));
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
    const cleaned = dedupeAndDropBasenameDuplicates(fromNodes);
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
      { id: "x-auto", title: `${t.xMode}: ${t.autoFit}`, group: "Plot", keywords: ["x", "mode", "auto", "fit"], enabled: true, run: () => setPlotXMode("auto_fit") },
      { id: "x-rolling", title: `${t.xMode}: ${t.rollingWindow}`, group: "Plot", keywords: ["x", "mode", "rolling"], enabled: true, run: () => setPlotXMode("rolling") },
      { id: "x-full", title: `${t.xMode}: ${t.fullHistory}`, group: "Plot", keywords: ["x", "mode", "full", "history"], enabled: true, run: () => setPlotXMode("full_history") },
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
    ];
  }

  // Keyboard shortcut for Command Palette
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "k") {
        e.preventDefault();
        setCommandPaletteOpen((v) => !v);
        setCommandQuery("");
        setCommandSelectedIdx(0);
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === "P") {
        e.preventDefault();
        setCommandPaletteOpen(true);
        setCommandQuery("");
        setCommandSelectedIdx(0);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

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

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-title">OctoLink</span>
          <span className="brand-subtitle">Embedded Debugging Bridge</span>
        </div>

        <nav className="menu-bar">
          <div className="menu-root">
            <button className={`menu-button${activeMenu === "file" ? " active" : ""}`} onClick={(e) => toggleMenu("file", e)}>{t.file}</button>
            {activeMenu === "file" && (
              <div className="menu-dropdown" onClick={(e) => e.stopPropagation()}>
                <button className="menu-dropdown-item" onClick={newProfile}>{t.newProfile}</button>
                <button className="menu-dropdown-item" onClick={openProfile}>{t.openProfile}...</button>
                <button className="menu-dropdown-item" onClick={saveProfile}>{t.saveProfile}{profileDirty ? " *" : ""}</button>
                <button className="menu-dropdown-item" onClick={saveProfileAs}>{t.saveProfileAs}</button>
                <div className="menu-dropdown-divider" />
                <button className="menu-dropdown-item" onClick={exportWatchDataCsv}>{t.exportWatchDataCsv}</button>
                <div className="menu-dropdown-divider" />
                <div className="menu-dropdown-label">{t.recentProfiles}</div>
                {recentProfiles.length === 0 && <div className="menu-dropdown-item disabled">{t.noRecentProfiles}</div>}
                {recentProfiles.map((rp) => (
                  <button key={rp.path} className="menu-dropdown-item" onClick={() => loadRecentProfile(rp)} title={rp.path}>{rp.name}</button>
                ))}
                {recentProfiles.length > 0 && (
                  <>
                    <div className="menu-dropdown-divider" />
                    <button className="menu-dropdown-item" onClick={clearRecentProfiles}>{t.clearRecentProfiles}</button>
                  </>
                )}
              </div>
            )}
          </div>
          <div className="menu-root">
            <button className={`menu-button${activeMenu === "view" ? " active" : ""}`} onClick={(e) => toggleMenu("view", e)}>{t.view}</button>
            {activeMenu === "view" && (
              <div className="menu-dropdown" onClick={(e) => e.stopPropagation()}>
                <button className="menu-dropdown-item" onClick={() => { setCommandPaletteOpen(true); setActiveMenu(null); }}>{t.commandPalette}<span className="menu-shortcut">Ctrl+K</span></button>
                <div className="menu-dropdown-divider" />
                <button className="menu-dropdown-item" onClick={() => { setShowLogs((v) => !v); setActiveMenu(null); }}>{t.toggleConsole}</button>
                <button className="menu-dropdown-item" onClick={() => { setDevToolsOpen(true); setActiveMenu(null); }}>{t.toggleDevTools}</button>
                <button className="menu-dropdown-item" onClick={() => { setSymbolBrowserOpen(true); setActiveMenu(null); if (symbols.length === 0) loadElfSymbols(); }}>{t.symbolBrowser}</button>
                <div className="menu-dropdown-divider" />
                <button className="menu-dropdown-item" onClick={() => { setDebugSnapshotOpen(true); setActiveMenu(null); }}>{t.debugSnapshot}</button>
                <button className="menu-dropdown-item" onClick={() => { setAgentBridgeOpen(true); setActiveMenu(null); }}>{t.agentBridge}</button>
              </div>
            )}
          </div>
          <div className="menu-root">
            <button className="menu-button" onClick={(e) => { e.stopPropagation(); setVariablePickerOpen(true); if (variableTree.length === 0 && gdbStatus.running) loadGlobalVariables(); }}>{t.variablePicker}</button>
          </div>
          <div className="menu-root">
            <button className="menu-button" onClick={(e) => { e.stopPropagation(); setSettingsOpen(true); }}>{t.settings}</button>
          </div>
        </nav>

        <div className="profile-display">
          {editingProfileName ? (
            <input
              className="profile-name-input"
              type="text"
              value={profileNameDraft}
              onChange={(e) => setProfileNameDraft(e.target.value)}
              onBlur={() => {
                const clean = profileNameDraft.trim() || t.untitledProfile;
                setCurrentProfileName(clean);
                setProfileDirty(true);
                setEditingProfileName(false);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") { (e.target as HTMLInputElement).blur(); }
                if (e.key === "Escape") { setEditingProfileName(false); }
              }}
              autoFocus
            />
          ) : (
            <span className="profile-name" onClick={() => { setProfileNameDraft(currentProfileName); setEditingProfileName(true); }} title={t.renameProfile}>
              {t.profile}: {currentProfileName}{profileDirty ? " *" : ""} <span className="profile-edit-icon">&#9998;</span>
            </span>
          )}
        </div>

        <div className="top-status">
          <span><span className={ocdOk ? "badge badge-ok" : ocdStatus.running ? "badge badge-stale" : "badge badge-neutral"}>
            {t.openocd}: {ocdOk ? "Ready" : ocdStatus.running ? "Starting" : "Stopped"}
          </span></span>
          <span><span className={gdbOk ? "badge badge-ok" : gdbStatus.running ? "badge badge-stale" : "badge badge-neutral"}>
            {t.gdb}: {gdbOk ? "Connected" : gdbStatus.running ? "Running" : "Stopped"}
          </span></span>
          {watchRunning && <span className="badge badge-accent">Watch: Active</span>}
        </div>
      </header>

      {profileMessage && (
        <div className={`profile-toast profile-toast-${profileMessage.type}`}>
          {profileMessage.text}
        </div>
      )}

      <div className="workbench">

        {/* ═══════════════════ LEFT RAIL ═══════════════════ */}
        <aside className="left-rail">

          {/* ── Connect to Device ──────────────────────────────── */}
          <div className="panel device-card">
            <h3 className="panel-title">{t.connectToDevice}</h3>

            {/* ELF File */}
            <label className="panel-label">
              <span>{t.elfPath}</span>
            </label>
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
            }} style={{ marginBottom: 8 }}>
              {Object.entries(DEVICE_PROFILES).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
            </select>

            {/* CFG File (custom mode) or split summary */}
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
                <span className="mono" style={{ fontSize: "0.72em", color: "var(--muted)" }}>{t.interfaceCfg}: {interfaceCfg} · {t.targetCfg}: {targetCfg} · {t.adapterSpeed}: {adapterSpeed}</span>
              </div>
            )}

            {/* CFG summary */}
            <div className="preview-box" style={{ marginBottom: 8 }}>{previewCommand()}</div>

            {/* Status chips */}
            <div className="status-chips">
              <span className={ocdStatus.running ? (ocdStatus.gdb_server_ready ? "badge badge-ok" : "badge badge-stale") : "badge badge-neutral"}>
                {t.openocd}: {ocdStatus.running ? (ocdStatus.gdb_server_ready ? t.ready : t.starting) : t.stopped}
              </span>
              <span className={gdbStatus.running ? (gdbStatus.connected_to_target ? "badge badge-ok" : "badge badge-stale") : "badge badge-neutral"}>
                {t.gdb}: {gdbStatus.running ? (gdbStatus.connected_to_target ? t.connected : t.running) : t.stopped}
              </span>
              <span className={gdbStatus.target_state === "running" ? "badge badge-accent" : gdbStatus.target_state === "stopped" ? "badge badge-ok" : "badge badge-neutral"}>
                {t.target}: {gdbStatus.target_state === "running" ? t.running : gdbStatus.target_state === "stopped" ? t.stopped : t.unknown}
              </span>
            </div>

            {/* Connect / Disconnect button */}
            <button
              className={isDeviceConnected ? "disconnect-device-button" : "connect-button"}
              disabled={connectLoading || disconnectLoading}
              onClick={isDeviceConnected ? disconnectDevice : connectToDevice}
            >
              {connectLoading ? connectStep || "..."
                : disconnectLoading ? t.disconnecting
                : isDeviceConnected ? t.disconnect
                : t.connectToDevice}
            </button>
            {connectError && <p className="error">{connectError}</p>}

            {/* Manual Controls */}
            <div className="panel-divider" />
            <div className="collapsible-header" onClick={() => setShowManualControls(!showManualControls)}>
              <span className="arrow">{showManualControls ? "▼" : "▶"}</span> {t.manualControls}
            </div>
            {showManualControls && (
              <>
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
              </>
            )}
          </div>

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
                  {["uwTick", "ins_data.yaw", "ins_data.roll", "ins_data.pitch"].map((tpl) => (
                    <button key={tpl} className="template-chip" onClick={() => {
                      const autoType = tpl.includes("yaw") || tpl.includes("roll") || tpl.includes("pitch") ? "float" : "u32";
                      setWatchInput(tpl);
                      setValueType(autoType as WatchVariable["value_type"]);
                    }}>{tpl}</button>
                  ))}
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
                    <button key={expr} className="recent-expr-chip" onClick={() => setWatchInput(expr)}>{expr}</button>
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
                  <div className="inspector-row"><span className="label">Expr</span><span className="mono" style={{ fontSize: "0.82em" }}>{v.expression}</span></div>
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
                  {watchHistoryRef.current[v.id] && (
                    <div className="inspector-row"><span className="label">{t.history}</span><span>{watchHistoryRef.current[v.id].length} pts</span></div>
                  )}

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
        </aside>

        {/* ═══════════════════ CENTER STAGE ═══════════════════ */}
        <main className="center-stage">

          {/* ── Live Plot ──────────────────────────────────────── */}
          <section className="plot-panel">
            <div className="panel-header">
              <div>
                <h2>{t.livePlot}</h2>
                <p>{watchMode === "gdb_display_poll" ? "GDB Display Poll" : watchMode}</p>
              </div>
              <div className="plot-actions">
                {!watchRunning ? (
                  <button onClick={startWatchPolling} disabled={watchVars.length === 0 || !gdbStatus.connected_to_target} className="btn-sm btn-accent">
                    {t.startWatch}
                  </button>
                ) : (
                  <button onClick={stopWatchPolling} className="btn-sm btn-danger">{t.stopWatch}</button>
                )}
                <button onClick={clearChartHistory} className="btn-sm btn-secondary">{t.clearHistory}</button>
              </div>
            </div>

            <div className="plot-toolbar">
              <label className="watch-interval-label">
                <span>{t.timeWindow}</span>
                <input type="number" value={chartWindowSec} min={1} max={300}
                  onChange={(e) => setChartWindowSec(Math.max(1, Math.min(300, Number(e.target.value) || 10)))}
                  className="watch-interval-input" />
                <span>s</span>
              </label>
              <label className="watch-interval-label">
                <span>{t.xMode}</span>
                <select className="plot-mode-select" value={plotXMode} onChange={(e) => setPlotXMode(e.target.value as PlotXMode)}>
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
              <label className="watch-interval-label">
                <span>{t.yZoom}</span>
                <input type="range" min={0.25} max={8} step={0.25} value={chartYZoom}
                  onChange={(e) => setChartYZoom(Number(e.target.value))}
                  style={{ width: 80 }} />
                <span>{chartYZoom.toFixed(1)}x</span>
              </label>
              <span className="zoom-hint">{plotXMode === "auto_fit" ? t.autoFitHint : plotXMode === "rolling" ? t.rollingHint : t.fullHistoryHint}</span>
              <span style={{ fontSize: "0.78em", color: "var(--muted)", marginLeft: "auto" }}>
                {watchVars.filter((v) => chartVisibleIds[v.id] === true).length} / {watchVars.length}
              </span>
            </div>

            <div className="plot-variable-strip">
              {watchVars.length === 0 && <span style={{ color: "var(--muted)", fontSize: "0.78em" }}>{t.noVariablesAdded}</span>}
              {watchVars.map((v) => (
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
            </div>

            <div className="plot-canvas-wrap" onWheel={(e) => {
              e.preventDefault();
              const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
              if (e.shiftKey) {
                setChartYZoom((z) => Math.min(8, Math.max(0.25, z * factor)));
              } else {
                setChartWindowSec((s) => Math.min(300, Math.max(1, Math.round(s * (e.deltaY > 0 ? 1.15 : 1 / 1.15)))));
              }
            }}>
              <LivePlotCanvas
                watchVars={watchVars}
                historyRef={watchHistoryRef}
                visibleIds={chartVisibleIds}
                plotChannelCfg={plotChannelConfig}
                windowSec={chartWindowSec}
                version={chartVersion}
                autoScale={autoScaleY}
                yZoom={chartYZoom}
                yScaleMode={plotYScaleMode}
                plotXMode={plotXMode}
                selectedWatchId={selectedWatchId}
                lang={language}
                emptyMessage={
                  watchVars.filter((v) => {
                    const cfg = plotChannelConfig[v.id];
                    return cfg ? cfg.visible : chartVisibleIds[v.id] === true;
                  }).length === 0
                    ? t.selectVariablesToPlot
                    : t.waitingForSamples
                }
              />
            </div>
          </section>

          {/* ── Console (Logs) ─────────────────────────────────── */}
          <section className="console-panel" style={{ height: showLogs ? 220 : 38 }}>
            <div className="console-header" onClick={() => setShowLogs(!showLogs)}>
              <span className="arrow">{showLogs ? "▼" : "▶"}</span>
              <span>{t.console}</span>
              <div className="console-tabs">
                <button className={`log-tab ${logTab === "gdb" ? "active" : ""}`} onClick={(e) => { e.stopPropagation(); setLogTab("gdb"); }}>GDB</button>
                <button className={`log-tab ${logTab === "openocd" ? "active" : ""}`} onClick={(e) => { e.stopPropagation(); setLogTab("openocd"); }}>OpenOCD</button>
              </div>
              {showLogs && (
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
            {showLogs && (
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
          </section>
        </main>

        {/* ═══════════════════ RIGHT RAIL ═══════════════════ */}
        <aside className="right-rail">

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
                          <div className="watch-sidebar-expr">{v.expression}</div>
                          <div className="watch-sidebar-meta">{v.value_type} · <span className={`badge ${statusBadge}`} style={{ fontSize: "0.85em" }}>{statusLabel}</span> · {v.success_count} {t.samples}</div>
                        </div>
                        <div className="watch-sidebar-value">{v.value ?? "—"}</div>
                        <button className="icon-action-button" onClick={(e) => { e.stopPropagation(); copyVariableName(v.expression); }} title={t.copy}>
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>
                        </button>
                        <button className="icon-danger-button" onClick={(e) => { e.stopPropagation(); removeWatch(v.id); }}>&times;</button>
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
                                <div className="watch-sidebar-expr">{v.expression.includes(".") ? v.expression.split(".").slice(1).join(".") : v.expression}</div>
                                <div className="watch-sidebar-meta">{v.value_type} · <span className={`badge ${statusBadge}`} style={{ fontSize: "0.85em" }}>{statusLabel}</span></div>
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
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <button className="btn-sm btn-secondary" onClick={() => { loadGlobalVariables(); }} disabled={variableTreeLoading || !gdbStatus.running}>
                  {variableTreeLoading ? "..." : t.reloadVariables}
                </button>
                <button className="settings-close" onClick={() => setVariablePickerOpen(false)}>&times;</button>
              </div>
            </div>

            {!gdbStatus.running ? (
              <div className="variable-picker-empty">
                <p>{t.requiresGdb}</p>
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
                    <span>{t.doubleClickToAdd}</span>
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
                        <div style={{ marginTop: 12, display: "flex", gap: 6 }}>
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
                        </div>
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
                          <span className="command-palette-tag">{group}</span>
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
                    <h3>{t.deviceProfile}</h3>
                    <div className="settings-row">
                      <select value={deviceProfile} onChange={(e) => { setDeviceProfile(e.target.value); const p = DEVICE_PROFILES[e.target.value]; if (p) { setOcdMode(p.ocdMode); if (p.interfaceCfg) setInterfaceCfg(p.interfaceCfg); if (p.targetCfg) setTargetCfg(p.targetCfg); if (p.adapterSpeed) setAdapterSpeed(p.adapterSpeed); if (p.cfgFile) setOcdCfgFile(p.cfgFile); } }}>
                        {Object.entries(DEVICE_PROFILES).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
                      </select>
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
    </div>
  );
}

export default App;
