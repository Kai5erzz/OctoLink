/**
 * Pure helpers for dashboard widget binding, expression inference,
 * drag payload serialization, geometry, and binding status.
 * No React state, no Tauri calls, no side effects.
 */
import type { WatchVariable } from "../types/gdb";
import type { WidgetBinding, DashboardWidget } from "../types/dashboard";
import { parseWatchNumericValue } from "./workspaceUtils";

// ── Value type inference ─────────────────────────────────────────────────

export function inferValueTypeFromExpression(
  expr: string,
  watchVars: WatchVariable[],
): WatchVariable["value_type"] {
  const existing = watchVars.find((v) => v.expression === expr);
  if (existing) return existing.value_type;
  const lower = expr.toLowerCase();
  if (lower.includes("yaw") || lower.includes("roll") || lower.includes("pitch") || lower.includes("angle") || lower.includes("float") || lower.includes("gyro") || lower.includes("acc")) return "float";
  if (lower.includes("tick") || lower.includes("time") || lower.includes("flag") || lower.includes("state") || lower.includes("count")) return "u32";
  return "u32";
}

// ── Widget binding factory ───────────────────────────────────────────────

export function makeWidgetBinding(
  expression: string,
  valueType: WatchVariable["value_type"] | undefined,
  inferFn: (expr: string) => WatchVariable["value_type"],
  opts?: { source?: WidgetBinding["source"]; label?: string; shape?: number[]; scale?: number; offset?: number },
): WidgetBinding {
  const expr = expression.trim();
  const vt = valueType || inferFn(expr);
  const defaultSource: WidgetBinding["source"] = expr.startsWith("stream:") ? "stream" : "watch";
  return {
    expression: expr,
    valueType: vt,
    source: opts?.source || defaultSource,
    label: opts?.label || expr,
    shape: opts?.shape,
    scale: opts?.scale ?? 1,
    offset: opts?.offset ?? 0,
  };
}

// ── Widget binding normalization ─────────────────────────────────────────

export function normalizeWidgetBindings(
  bindings: WidgetBinding[],
  inferFn: (expr: string) => WatchVariable["value_type"],
): WidgetBinding[] {
  const seen = new Set<string>();
  return (bindings || [])
    .map((b) => ({
      expression: (b.expression || "").trim(),
      valueType: b.valueType || inferFn(b.expression || ""),
      source: b.source || "watch",
      shape: b.shape,
      addressExpression: b.addressExpression,
      label: b.label || b.expression,
      scale: typeof b.scale === "number" ? b.scale : 1,
      offset: typeof b.offset === "number" ? b.offset : 0,
    }))
    .filter((b) => {
      if (!b.expression || seen.has(b.expression)) return false;
      seen.add(b.expression);
      return true;
    });
}

// ── Watch value lookup ───────────────────────────────────────────────────

export interface LatestWatchValueResult {
  found: boolean;
  valueRaw: string | null;
  numericValue: number | null;
  valueType?: WatchVariable["value_type"];
  status: "ok" | "error" | "stale" | "missing";
  lastUpdateMs?: number | null;
}

export function getLatestWatchValue(
  expression: string,
  watchVars: WatchVariable[],
): LatestWatchValueResult {
  const v = watchVars.find((w) => w.expression === expression);
  if (!v) return { found: false, valueRaw: null, numericValue: null, status: "missing" };
  const raw = v.value ?? null;
  const numeric = parseWatchNumericValue(raw);
  if (v.error || v.last_error) return { found: true, valueRaw: raw, numericValue: numeric, valueType: v.value_type, status: "error", lastUpdateMs: v.last_update_ms ?? null };
  if (v.stale) return { found: true, valueRaw: raw, numericValue: numeric, valueType: v.value_type, status: "stale", lastUpdateMs: v.last_update_ms ?? null };
  return { found: true, valueRaw: raw, numericValue: numeric, valueType: v.value_type, status: raw == null ? "missing" : "ok", lastUpdateMs: v.last_update_ms ?? null };
}

// ── Expression drag payload ──────────────────────────────────────────────

export interface ExpressionDragPayload {
  expression: string;
  valueType?: WatchVariable["value_type"];
  source: "watch" | "symbol" | "recent" | "quickTemplate" | "manual" | "stream";
  label?: string;
  typeName?: string | null;
}

export function makeExpressionDragPayload(p: Omit<ExpressionDragPayload, "kind">): string {
  return JSON.stringify({ kind: "octolink.expression" as const, ...p });
}

export function parseExpressionDragPayload(
  raw: string,
  inferFn: (expr: string) => WatchVariable["value_type"],
): ExpressionDragPayload | null {
  try {
    if (!raw?.trim()) return null;
    if (raw.trim().startsWith("{")) {
      const p = JSON.parse(raw);
      if (p?.kind !== "octolink.expression" || !p.expression?.trim()) return null;
      return {
        expression: p.expression.trim(),
        valueType: p.valueType,
        source: p.source || "manual",
        label: p.label,
        typeName: p.typeName,
      };
    }
    const expr = raw.trim();
    if (!expr) return null;
    return {
      expression: expr,
      valueType: inferFn(expr),
      source: "manual",
      label: expr.split(".").pop() || expr,
      typeName: null,
    };
  } catch {
    return null;
  }
}

// ── Geometry ─────────────────────────────────────────────────────────────

export function rectsIntersect(
  a: { left: number; top: number; right: number; bottom: number },
  b: DOMRect,
): boolean {
  return !(a.right < b.left || a.left > b.right || a.bottom < b.top || a.top > b.bottom);
}

// ── Binding status ───────────────────────────────────────────────────────

export type BindingStatusKind = "no_binding" | "missing" | "no_data" | "ok" | "error" | "stale";

export function getBindingStatus(
  b: WidgetBinding | undefined,
  vars: WatchVariable[],
  getRuntimeValue: (binding: WidgetBinding) => { found: boolean; valueRaw: string | null; status: string },
): BindingStatusKind {
  if (!b || !b.expression) return "no_binding";
  if (b.source === "stream" || b.expression.startsWith("stream:")) {
    const r = getRuntimeValue(b);
    return r.status === "error" ? "error" : r.status === "stale" ? "stale" : !r.found ? "missing" : r.valueRaw == null ? "no_data" : "ok";
  }
  const wv = vars.find((v) => v.expression === b.expression);
  if (!wv) return "missing";
  if (wv.stale) return "stale";
  if (wv.error || wv.last_error) return "error";
  if (wv.value == null || String(wv.value).trim() === "") return "no_data";
  return "ok";
}

export interface WidgetBindingSummary {
  status: string;
  label: string;
}

export function getWidgetBindingSummary(
  widget: DashboardWidget,
  vars: WatchVariable[],
  t: { noBinding?: string; bindingError?: string; bindingStale?: string; missingWatch?: string; noData?: string; bindingOk?: string },
  getRuntimeValue: (binding: WidgetBinding) => { found: boolean; valueRaw: string | null; status: string },
): WidgetBindingSummary {
  if (!widget.bindings || widget.bindings.length === 0) return { status: "no_binding", label: t.noBinding || "No Binding" };
  const ss = widget.bindings.map((b) => getBindingStatus(b, vars, getRuntimeValue));
  if (ss.includes("error")) return { status: "error", label: t.bindingError || "Error" };
  if (ss.includes("stale")) return { status: "stale", label: t.bindingStale || "Stale" };
  if (ss.includes("missing")) return { status: "missing", label: t.missingWatch || "Missing" };
  if (ss.includes("no_data")) return { status: "no_data", label: t.noData || "No Data" };
  return { status: "ok", label: t.bindingOk || "OK" };
}
