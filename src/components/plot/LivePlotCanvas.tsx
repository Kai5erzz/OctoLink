import React, { useCallback, useEffect, useRef, useState } from "react";

import { CHART_COLORS } from "../../app/constants";

import type { WatchVariable } from "../../types/gdb";
import type {
  WatchHistoryMap,
  SessionMarker,
  PlotYScaleMode,
  PlotXMode,
  PlotChannelConfig,
} from "../../types/plot";

export interface LivePlotCanvasProps {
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
  onViewportChange?: (patch: {
    xZoom?: number;
    xPan?: number;
    xMode?: PlotXMode;
    yZoom?: number;
    autoScale?: boolean;
  }) => void;
  enableWheelZoom?: boolean;
  wheelZoomActive?: boolean;
}

export function LivePlotCanvas({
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
  onViewportChange,
  enableWheelZoom = true,
  wheelZoomActive,
}: LivePlotCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [resizeVersion, setResizeVersion] = useState(0);
  const [plotHover, setPlotHover] = useState<{ x: number; y: number; t: number; points: { expr: string; value: number; color: string; sessionId?: number }[] } | null>(null);
  const timeRangeRef = useRef({ tStart: 0, tEnd: 0, padLeft: 72, padTop: 20, plotW: 0, plotH: 0 });
  const lockedYRangeRef = useRef<{ min: number; max: number } | null>(null);
  const prevAutoScaleRef = useRef(autoScale);
  const currentYRangeRef = useRef<{ min: number; max: number } | null>(null);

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
    const plotRect = { x: PAD.left, y: PAD.top, width: plotW, height: plotH };

    // ── Stable Y coordinate mapping ────────────────────────────────────
    function yToPx(value: number, rangeMin: number, rangeMax: number, rectY: number, rectH: number): number {
      const span = rangeMax - rangeMin;
      if (!Number.isFinite(value) || !Number.isFinite(span) || Math.abs(span) < 1e-12) {
        return rectY + rectH / 2;
      }
      return rectY + rectH - ((value - rangeMin) / span) * rectH;
    }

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
      xPanArg: number = 1,
    ): { tStart: number; tEnd: number; debugDataSpan: number } {
      const now = Date.now();
      const baseWindowMs = Math.max(1000, wSec * 1000);
      const zoom = clampNum(xZoomArg, 0.2, 50);
      const pan = clampNum(xPanArg, 0, 1);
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

        // xZoom > 1: zoom into a portion of full history, shifted by xPan
        const visibleSpan = Math.max(minSpan, fullSpan / zoom);
        const maxShift = Math.max(0, fullSpan - visibleSpan);
        const tStart = fullStart + maxShift * pan;
        return { tStart, tEnd: tStart + visibleSpan, debugDataSpan: dataSpan };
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

    const { tStart, tEnd, debugDataSpan } = computePlotTimeRange(allVisiblePoints, windowSec, plotXMode, xZoom, _xPan);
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
      const safeYZoom = Math.max(yZoom, 0.01);

      // Manual per-channel Y takes priority
      if (cfg?.yMode === "manual" && Number.isFinite(cfg.yMin) && Number.isFinite(cfg.yMax) && cfg.yMax! > cfg.yMin!) {
        const scale = (cfg?.yScale ?? 1) * safeYZoom;
        const center = (cfg.yMin! + cfg.yMax!) / 2;
        const half = ((cfg.yMax! - cfg.yMin!) / 2) / Math.max(scale, 0.01);
        const lo = center - half, hi = center + half;
        return { min: lo, max: hi };
      }
      // When autoScale is off, use locked range (yZoom still applies to locked range)
      if (!autoScale && lockedYRangeRef.current) {
        const lr = lockedYRangeRef.current;
        const center = (lr.min + lr.max) / 2;
        const half = ((lr.max - lr.min) / 2) / Math.max(safeYZoom, 0.01);
        const lo = center - half;
        const hi = center + half;
        if (hi - lo < 1e-6) return { min: center - 0.5, max: center + 0.5 };
        return { min: lo, max: hi };
      }
      // Auto range from data — filter NaN/Infinity
      let lo = Infinity, hi = -Infinity;
      for (const p of points) {
        if (!Number.isFinite(p.v)) continue;
        if (p.v < lo) lo = p.v;
        if (p.v > hi) hi = p.v;
      }
      if (!Number.isFinite(lo) || !Number.isFinite(hi)) return { min: -1, max: 1 };
      // min == max: expand to avoid division by zero
      if (Math.abs(hi - lo) < 1e-12) {
        const abs = Math.abs(lo);
        const expand = abs > 1 ? abs * 0.05 : 1;
        lo -= expand; hi += expand;
      }
      // 8% padding
      const pad = (hi - lo) * 0.08;
      lo -= pad; hi += pad;
      // Apply yScale * yZoom centered
      const scale = (cfg?.yScale ?? 1) * safeYZoom;
      const center = (lo + hi) / 2;
      const half = ((hi - lo) / 2) / Math.max(scale, 0.01);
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
        // Break path on non-finite values
        if (!Number.isFinite(p.v)) {
          started = false; lastPoint = null; continue;
        }
        const x = toX(p.t);
        const yRaw = toY(p.v);
        // Soft pixel clamp to prevent extreme canvas path coordinates
        const y = Math.max(plotRect.y - 10000, Math.min(plotRect.y + plotRect.height + 10000, yRaw));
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
        if (!Number.isFinite(p.v)) return;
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
          const y = yToPx(tick, yMin, yMax, top, height);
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
        const y = yToPx(tick, yMin, yMax, top, height);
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
        for (const p of s.points) {
          if (!Number.isFinite(p.v)) continue;
          if (p.v < yMin) yMin = p.v;
          if (p.v > yMax) yMax = p.v;
        }
      }
      const singleCfg = visible.length === 1 ? plotChannelCfg[visible[0].id] : undefined;
      if (singleCfg?.yMode === "manual" && Number.isFinite(singleCfg.yMin) && Number.isFinite(singleCfg.yMax) && singleCfg.yMax! > singleCfg.yMin!) {
        yMin = singleCfg.yMin!; yMax = singleCfg.yMax!;
      } else if (autoScale) {
        if (Math.abs(yMax - yMin) < 1e-12) {
          const abs = Math.abs(yMin);
          const expand = abs > 1 ? abs * 0.05 : 1;
          yMin -= expand; yMax += expand;
        }
        const margin = (yMax - yMin) * 0.08;
        yMin -= margin; yMax += margin;
      } else {
        // autoScale off: use locked range if available
        if (lockedYRangeRef.current) {
          yMin = lockedYRangeRef.current.min;
          yMax = lockedYRangeRef.current.max;
        } else {
          if (!Number.isFinite(yMin) || !Number.isFinite(yMax)) { yMin = 0; yMax = 1; }
          if (Math.abs(yMax - yMin) < 1e-12) {
            const abs = Math.abs(yMin);
            const expand = abs > 1 ? abs * 0.05 : 1;
            yMin -= expand; yMax += expand;
          }
          const margin = (yMax - yMin) * 0.08;
          yMin -= margin; yMax += margin;
        }
      }
      const effectiveYZoom = autoScale ? yZoom : 1;
      const center = (yMin + yMax) / 2;
      const half = ((yMax - yMin) / 2) / Math.max(effectiveYZoom, 0.01);
      yMin = center - half; yMax = center + half;
      if (yMax - yMin < 1e-6) { yMin = center - 0.5; yMax = center + 0.5; }
      currentYRangeRef.current = { min: yMin, max: yMax };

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
      const toY = (v: number) => yToPx(v, yMin, yMax, PAD.top, plotH);
      // Clip to plot area before drawing curves
      ctx.save();
      ctx.beginPath();
      ctx.rect(plotRect.x, plotRect.y, plotRect.width, plotRect.height);
      ctx.clip();
      for (let si = 0; si < seriesData.length; si++) {
        const s = seriesData[si];
        const cfg = plotChannelCfg[s.id];
        drawSeriesLine(s.points, toY, cfg?.color ?? CHART_COLORS[si % CHART_COLORS.length], cfg?.lineWidth ?? 1.5);
      }
      ctx.restore();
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

      // Clip to plot area before drawing curves
      ctx.save();
      ctx.beginPath();
      ctx.rect(plotRect.x, plotRect.y, plotRect.width, plotRect.height);
      ctx.clip();
      for (let si = 0; si < seriesData.length; si++) {
        const s = seriesData[si];
        const cfg = plotChannelCfg[s.id];
        const range = computeRange(s.points, cfg);
        const toY = (v: number) => yToPx(v, range.min, range.max, PAD.top, plotH);
        drawSeriesLine(s.points, toY, cfg?.color ?? CHART_COLORS[si % CHART_COLORS.length], cfg?.lineWidth ?? 1.5);
        drawMarkers(s.points, toY, cfg?.color ?? CHART_COLORS[si % CHART_COLORS.length]);
      }
      ctx.restore();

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

        // Clip to lane area before drawing curves
        ctx.save();
        ctx.beginPath();
        ctx.rect(PAD.left, laneTop, plotW, laneH);
        ctx.clip();
        const toY = (v: number) => yToPx(v, range.min, range.max, laneTop, laneH);
        drawSeriesLine(s.points, toY, color, cfg?.lineWidth ?? 1.5);
        drawMarkers(s.points, toY, color);
        ctx.restore();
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

  const clampNum = useCallback((v: number, lo: number, hi: number) => {
    if (!Number.isFinite(v)) return lo;
    return Math.max(lo, Math.min(hi, v));
  }, []);

  const pxToY = useCallback((px: number, rangeMin: number, rangeMax: number, rectY: number, rectH: number): number => {
    if (rectH <= 0) return (rangeMin + rangeMax) / 2;
    const span = rangeMax - rangeMin;
    return rangeMin + (1 - (px - rectY) / rectH) * span;
  }, []);

  const handlePlotDoubleClick = useCallback(() => {
    if (onViewportChange) {
      onViewportChange({ xMode: "auto_fit", xZoom: 1, xPan: 1, yZoom: 1, autoScale: true });
    } else if (plotXMode !== "auto_fit") {
      window.dispatchEvent(new CustomEvent("octolink-plot-autofit"));
    }
  }, [plotXMode, onViewportChange]);

  const effectiveWheelZoomActive = wheelZoomActive ?? enableWheelZoom;

  const processPlotWheel = useCallback((e: WheelEvent, el: HTMLElement) => {
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    if (e.shiftKey) {
      if (onViewportChange) {
        const rect = el.getBoundingClientRect();
        const mouseY = e.clientY - rect.top;
        const yRange = currentYRangeRef.current;
        if (yRange && timeRangeRef.current.plotH > 0) {
          const anchorValue = pxToY(mouseY, yRange.min, yRange.max, timeRangeRef.current.padTop, timeRangeRef.current.plotH);
          const oldSpan = yRange.max - yRange.min;
          const newSpan = oldSpan * (1 / factor);
          const clampedSpan = clampNum(newSpan, 1e-6, 1e12);
          const ratioAbove = (yRange.max - anchorValue) / oldSpan;
          const ratioBelow = (anchorValue - yRange.min) / oldSpan;
          const newMax = anchorValue + ratioAbove * clampedSpan;
          const newMin = anchorValue - ratioBelow * clampedSpan;
          const newZoom = clampNum(yZoom * factor, 0.1, 20);
          lockedYRangeRef.current = { min: newMin, max: newMax };
          onViewportChange({ yZoom: newZoom, autoScale: false });
        } else {
          onViewportChange({ yZoom: clampNum(yZoom * factor, 0.1, 20), autoScale: false });
        }
      }
    } else if (e.altKey) {
      const panDelta = e.deltaY < 0 ? 0.08 : -0.08;
      if (onViewportChange) {
        const patch: { xPan?: number; xMode?: PlotXMode } = { xPan: clampNum(_xPan + panDelta, 0, 1) };
        if (plotXMode === "auto_fit") patch.xMode = "full_history";
        onViewportChange(patch);
      }
    } else {
      if (onViewportChange) {
        const patch: { xZoom?: number; xMode?: PlotXMode } = { xZoom: clampNum(xZoom * factor, 0.2, 50) };
        if (plotXMode === "auto_fit") patch.xMode = "full_history";
        onViewportChange(patch);
      }
    }
  }, [onViewportChange, yZoom, xZoom, _xPan, plotXMode]);

  // Native wheel listener — HMR-safe, cleaned up on unmount/deps change.
  // When effectiveWheelZoomActive is true, prevents default scroll and zooms the plot.
  // When false, returns early — event bubbles normally and page scrolls.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (ev: WheelEvent) => {
      if (!enableWheelZoom || !effectiveWheelZoomActive) return;
      // Block scroll chaining to parent containers
      if (ev.cancelable) ev.preventDefault();
      ev.stopPropagation();
      processPlotWheel(ev, el);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => { el.removeEventListener("wheel", onWheel); };
  }, [enableWheelZoom, effectiveWheelZoomActive, processPlotWheel]);

  return (
    <div ref={containerRef} className="live-plot-canvas-fill"
      data-wheel-zoom-active={effectiveWheelZoomActive ? "true" : "false"}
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
