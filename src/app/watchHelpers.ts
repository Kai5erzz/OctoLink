/**
 * Pure helpers for watch variable analytics, CSV export, and grouping.
 * No React state, no Tauri calls, no side effects.
 */
import type { WatchSamplePoint, PlotChannelConfig } from "../types/plot";
import type { WatchVariable } from "../types/gdb";
import type { StreamVariable, StreamSamplePoint } from "../types/serial";
import { escapeCsvCell } from "./workspaceUtils";

// ── Watch stats ─────────────────────────────────────────────────────────

export interface WatchStats {
  count: number;
  min: number | null;
  max: number | null;
  mean: number | null;
  latest: number | null;
  delta: number | null;
  slopePerSec: number | null;
  ageMs: number | null;
}

export function computeWatchStats(points: WatchSamplePoint[], windowMs?: number): WatchStats {
  const now = Date.now();
  const cutoff = windowMs ? now - windowMs : 0;
  const windowed = windowMs ? points.filter((p) => p.t >= cutoff) : points;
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

// ── Watch group name ────────────────────────────────────────────────────

export function getWatchGroupName(expr: string, fallback: string): string {
  if (expr.includes(".")) return expr.split(".")[0];
  const arrMatch = expr.match(/^(\w+\[\d+\])/);
  if (arrMatch) return arrMatch[1];
  return fallback;
}

// ── Plot channel config defaults ────────────────────────────────────────

export function buildDefaultPlotChannelConfig(color: string, visible: boolean): PlotChannelConfig {
  return { visible, color, lineWidth: 1.5, yMode: "auto", yScale: 1 };
}

// ── CSV export ──────────────────────────────────────────────────────────

export interface WatchHistoryCsvRow {
  watchVars: WatchVariable[];
  watchHistory: Record<string, WatchSamplePoint[]>;
  streamVariables: Record<string, StreamVariable>;
  streamHistory: Record<string, StreamSamplePoint[]>;
  sessionMarkers: { t: number; label: string }[];
  mode: "wide" | "long";
}

export function buildWatchHistoryCsv(params: WatchHistoryCsvRow): string {
  const { watchVars, watchHistory, streamVariables, streamHistory, sessionMarkers, mode } = params;

  function markerAt(ts: number): string {
    const hits = sessionMarkers.filter((m) => Math.abs(m.t - ts) < 1000);
    return hits.map((m) => m.label).join(";");
  }

  function streamLabel(sv: StreamVariable): string {
    return sv.displayName ?? sv.name;
  }

  function getStreamElementKeys(sv: StreamVariable): string[] {
    const prefix = `${sv.key}[`;
    return Object.keys(streamHistory)
      .filter((key) => key.startsWith(prefix) && key.endsWith("]") && (streamHistory[key] ?? []).length > 0)
      .sort((a, b) => {
        const ai = Number.parseInt(a.slice(prefix.length, -1), 10);
        const bi = Number.parseInt(b.slice(prefix.length, -1), 10);
        return (Number.isFinite(ai) ? ai : 0) - (Number.isFinite(bi) ? bi : 0);
      });
  }

  function streamElementLabel(sv: StreamVariable, key: string): string {
    return `${streamLabel(sv)}${key.slice(sv.key.length)}`;
  }

  if (mode === "long") {
    const points: { t: number; expr: string; value: number; source: string; raw: string; sessionId?: number }[] = [];
    for (const v of watchVars) {
      for (const p of watchHistory[v.id] ?? []) {
        if (Number.isFinite(p.value)) points.push({ t: p.t, expr: v.expression, value: p.value, source: "gdb", raw: p.raw, sessionId: p.sessionId });
      }
    }
    const sVars = Object.values(streamVariables);
    for (const sv of sVars) {
      for (const p of streamHistory[sv.key] ?? []) {
        if (Number.isFinite(p.value)) points.push({ t: p.t, expr: streamLabel(sv), value: p.value, source: p.source, raw: p.raw });
      }
      for (const key of getStreamElementKeys(sv)) {
        for (const p of streamHistory[key] ?? []) {
          if (Number.isFinite(p.value)) points.push({ t: p.t, expr: streamElementLabel(sv, key), value: p.value, source: p.source, raw: p.raw });
        }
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
  const activeWatches = watchVars.filter((v) => (watchHistory[v.id] ?? []).length > 0);
  const sVars = Object.values(streamVariables).filter((sv) => (streamHistory[sv.key] ?? []).length > 0);
  const streamSeries = Object.values(streamVariables).flatMap((sv) => {
    const own = (streamHistory[sv.key] ?? []).length > 0
      ? [{ key: sv.key, label: streamLabel(sv) }]
      : [];
    const elements = getStreamElementKeys(sv).map((key) => ({ key, label: streamElementLabel(sv, key) }));
    return [...own, ...elements];
  });
  if (activeWatches.length === 0 && streamSeries.length === 0) return "";

  const CSV_BUCKET_MS = 10;
  const rowsByBucket = new Map<number, { timestamp: number; wVals: Record<string, number>; wRaw: Record<string, string>; sVals: Record<string, number>; sRaw: Record<string, string> }>();

  for (const v of activeWatches) {
    for (const p of watchHistory[v.id] ?? []) {
      if (!Number.isFinite(p.value)) continue;
      const bucket = Math.round(p.t / CSV_BUCKET_MS) * CSV_BUCKET_MS;
      let row = rowsByBucket.get(bucket);
      if (!row) { row = { timestamp: p.t, wVals: {}, wRaw: {}, sVals: {}, sRaw: {} }; rowsByBucket.set(bucket, row); }
      row.timestamp = Math.min(row.timestamp, p.t);
      row.wVals[v.id] = p.value;
      row.wRaw[v.id] = p.raw;
    }
  }
  for (const series of streamSeries) {
    for (const p of streamHistory[series.key] ?? []) {
      if (!Number.isFinite(p.value)) continue;
      const bucket = Math.round(p.t / CSV_BUCKET_MS) * CSV_BUCKET_MS;
      let row = rowsByBucket.get(bucket);
      if (!row) { row = { timestamp: p.t, wVals: {}, wRaw: {}, sVals: {}, sRaw: {} }; rowsByBucket.set(bucket, row); }
      row.timestamp = Math.min(row.timestamp, p.t);
      row.sVals[series.key] = p.value;
      row.sRaw[series.key] = p.raw;
    }
  }

  const rows = Array.from(rowsByBucket.values()).sort((a, b) => a.timestamp - b.timestamp);
  if (rows.length === 0) return "";
  const t0 = rows[0].timestamp;
  const header = ["timestamp_ms", "relative_time_s", "marker"];
  const usedHeaders = new Set(header);
  const claimHeader = (requested: string) => {
    const base = requested.trim() || "value";
    let candidate = base;
    let suffix = 2;
    while (usedHeaders.has(candidate)) candidate = `${base}_${suffix++}`;
    usedHeaders.add(candidate);
    return candidate;
  };
  for (const v of activeWatches) {
    const valueHeader = claimHeader(v.expression);
    header.push(escapeCsvCell(valueHeader), escapeCsvCell(claimHeader(`${valueHeader}__raw`)));
  }
  for (const series of streamSeries) {
    const valueHeader = claimHeader(series.label);
    header.push(escapeCsvCell(valueHeader), escapeCsvCell(claimHeader(`${valueHeader}__raw`)));
  }
  const lines = [header.join(",")];
  for (const row of rows) {
    const cols = [String(row.timestamp), ((row.timestamp - t0) / 1000).toFixed(6), escapeCsvCell(markerAt(row.timestamp))];
    for (const v of activeWatches) {
      const val = row.wVals[v.id];
      cols.push(Number.isFinite(val) ? String(val) : "", escapeCsvCell(row.wRaw[v.id] ?? ""));
    }
    for (const series of streamSeries) {
      const val = row.sVals[series.key];
      cols.push(Number.isFinite(val) ? String(val) : "", escapeCsvCell(row.sRaw[series.key] ?? ""));
    }
    lines.push(cols.join(","));
  }
  return lines.join("\n");
}
