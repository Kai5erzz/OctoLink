/**
 * Hook for dashboard interaction logic: expression pointer drag, widget
 * move/resize, palette pointer drag/drop, binding helpers, grid helpers.
 * Extracted from src/App.tsx to reduce component size.
 */
import { useState, useRef } from "react";
import type { WatchVariable } from "../types/gdb";
import type {
  DashboardWidgetType, DashboardWidget, WidgetBinding, DashboardCanvas,
} from "../types/dashboard";
import { buildNewWidget, cloneCanvas, getDefaultWidgetSize } from "./dashboardUtils";
import {
  inferValueTypeFromExpression as inferPure,
  makeWidgetBinding as makePure,
  normalizeWidgetBindings as normalizePure,
  getLatestWatchValue as latestPure,
  makeExpressionDragPayload as makePayloadPure,
  parseExpressionDragPayload as parsePayloadPure,
  getWidgetBindingSummary as summaryPure,
  type ExpressionDragPayload,
} from "./dashboardBindingHelpers";

export type { ExpressionDragPayload };

type BindingResult = {
  found: boolean;
  valueRaw: string | null;
  numericValue: number | null;
  displayValue?: string;
  valueType?: WatchVariable["value_type"];
  status: "ok" | "missing" | "stale" | "error" | "no_data";
  lastUpdateMs?: number | null;
};

export function useDashboardInteractions(deps: {
  watchVars: WatchVariable[];
  dashboardCanvas: DashboardCanvas;
  dashboardCanvasRef: React.MutableRefObject<DashboardCanvas>;
  selectedWidgetIds: string[];
  language: string;
  t: Record<string, string>;
  addWatchExpression: (expression: string, valueTypeOverride?: WatchVariable["value_type"], options?: { plotVisible?: boolean }) => void;
  setDashboardMode: React.Dispatch<React.SetStateAction<"classic" | "dashboard">>;
  setSelectedWidgetId: React.Dispatch<React.SetStateAction<string | null>>;
  setDashboardDirty: React.Dispatch<React.SetStateAction<boolean>>;
  setProfileMessage: React.Dispatch<React.SetStateAction<{ type: "info" | "error" | "success"; text: string } | null>>;
  setDashboardCanvas: React.Dispatch<React.SetStateAction<DashboardCanvas>>;
  commitCanvasChange: (updater: (prev: DashboardCanvas) => DashboardCanvas) => void;
  setDashboardUndoStack: React.Dispatch<React.SetStateAction<DashboardCanvas[]>>;
  setDashboardRedoStack: React.Dispatch<React.SetStateAction<DashboardCanvas[]>>;
  updateWidgetLayout: (id: string, patch: Partial<{ x: number; y: number; w: number; h: number }>) => void;
  setSingleWidgetSelection: (id: string) => void;
  getStreamValueByExpression: (expression: string) => BindingResult;
}) {
  const {
    watchVars, dashboardCanvas, dashboardCanvasRef,
    selectedWidgetIds, language, t,
    addWatchExpression, setDashboardMode, setSelectedWidgetId,
    setDashboardDirty, setProfileMessage, setDashboardCanvas,
    commitCanvasChange, setDashboardUndoStack, setDashboardRedoStack,
    updateWidgetLayout, setSingleWidgetSelection, getStreamValueByExpression,
  } = deps;

  // ── Refs ────────────────────────────────────────────────────────────
  const dashboardGridRef = useRef<HTMLDivElement>(null);
  const widgetDragRef = useRef<{
    mode: "move" | "resize"; widgetId: string;
    startClientX: number; startClientY: number;
    startLayout: { x: number; y: number; w: number; h: number };
    groupStartLayouts?: { id: string; x: number; y: number; w: number; h: number }[];
    canvasBeforeDrag?: DashboardCanvas;
  } | null>(null);

  // ── Drag state ──────────────────────────────────────────────────────
  const [draggingWidgetId, setDraggingWidgetId] = useState<string | null>(null);

  // ── Expression pointer drag ─────────────────────────────────────────
  const [expressionDrag, setExpressionDrag] = useState<{
    payload: { expression: string; valueType?: WatchVariable["value_type"]; source: string; label?: string; typeName?: string | null; shape?: number[] };
    startX: number; startY: number; x: number; y: number; active: boolean;
  } | null>(null);
  const exprDragRef = useRef<typeof expressionDrag>(null);

  // ── Palette pointer drag ────────────────────────────────────────────
  const [paletteDrag, setPaletteDrag] = useState<{
    type: DashboardWidgetType; startX: number; startY: number; x: number; y: number; active: boolean;
  } | null>(null);
  const [paletteDropPreview, setPaletteDropPreview] = useState<{
    type: DashboardWidgetType; x: number; y: number; w: number; h: number;
  } | null>(null);
  const paletteDragRef = useRef<typeof paletteDrag>(null);
  const paletteDropPreviewRef = useRef<typeof paletteDropPreview>(null);

  // ── Binding drop target ─────────────────────────────────────────────
  const [bindingDropTargetId, setBindingDropTargetId] = useState<string | null>(null);

  // ── Grid helpers ────────────────────────────────────────────────────
  function clientPointToGrid(clientX: number, clientY: number, type?: DashboardWidgetType): { x: number; y: number } {
    const el = dashboardGridRef.current; if (!el) return { x: 0, y: 0 };
    const rect = el.getBoundingClientRect(); const cols = dashboardCanvasRef.current.layout.cols || 12; const rowH = dashboardCanvasRef.current.layout.rowHeight || 32; const gap = 10;
    const colW = (rect.width - gap * (cols - 1)) / cols;
    const size = type ? getDefaultWidgetSize(type) : { w: 1, h: 1 };
    const rawX = Math.floor((clientX - rect.left) / (colW + gap));
    const rawY = Math.floor((clientY - rect.top + el.scrollTop) / (rowH + gap));
    return { x: Math.max(0, Math.min(cols - size.w, rawX)), y: Math.max(0, rawY) };
  }

  function addWidgetAt(type: DashboardWidgetType, at?: { x: number; y: number }) {
    const widget = buildNewWidget(type, at ?? { x: 0, y: 0 });
    commitCanvasChange(prev => ({ ...prev, updatedAt: new Date().toISOString(), widgets: [...prev.widgets, widget] }));
    setSelectedWidgetId(widget.id); setDashboardMode("dashboard");
  }

  function updateWidgetConfig(id: string, patch: Record<string, unknown>) {
    setDashboardCanvas(prev => ({ ...prev, updatedAt: new Date().toISOString(), widgets: prev.widgets.map(w => w.id !== id ? w : { ...w, config: { ...w.config, ...patch } }) }));
  }

  // ── Binding helpers (thin wrappers over pure functions) ─────────────
  function inferValueTypeFromExpression(expr: string): WatchVariable["value_type"] {
    return inferPure(expr, watchVars);
  }
  function makeWidgetBinding(expression: string, valueType?: WatchVariable["value_type"], opts?: { source?: WidgetBinding["source"]; label?: string; shape?: number[]; scale?: number; offset?: number }): WidgetBinding {
    return makePure(expression, valueType, inferValueTypeFromExpression, opts);
  }
  function normalizeWidgetBindings(bindings: WidgetBinding[]): WidgetBinding[] {
    return normalizePure(bindings, inferValueTypeFromExpression);
  }
  function getLatestWatchValue(expression: string) {
    return latestPure(expression, watchVars);
  }
  function makeExpressionDragPayload(p: Omit<ExpressionDragPayload, "kind">): string {
    return makePayloadPure(p);
  }
  function parseExpressionDragPayload(raw: string): ExpressionDragPayload | null {
    return parsePayloadPure(raw, inferValueTypeFromExpression);
  }
  function getWidgetBindingSummary(widget: DashboardWidget, wvs: WatchVariable[]) {
    return summaryPure(widget, wvs, t, getBindingRuntimeValue);
  }

  // ── Stream binding resolver ─────────────────────────────────────────
  function getBindingRuntimeValue(binding: WidgetBinding): BindingResult {
    if (binding.source === "stream" || binding.expression.startsWith("stream:")) {
      return getStreamValueByExpression(binding.expression);
    }
    const v = watchVars.find(w => w.expression === binding.expression);
    if (!v) return { found: false, valueRaw: null, numericValue: null, status: "missing" };
    const raw = v.value ?? null;
    const numeric = raw != null ? parseFloat(raw) : null;
    if (v.error || v.last_error) return { found: true, valueRaw: raw, numericValue: numeric, displayValue: raw ?? undefined, valueType: v.value_type, status: "error", lastUpdateMs: v.last_update_ms ?? null };
    if (v.stale) return { found: true, valueRaw: raw, numericValue: numeric, displayValue: raw ?? undefined, valueType: v.value_type, status: "stale", lastUpdateMs: v.last_update_ms ?? null };
    return { found: true, valueRaw: raw, numericValue: numeric, displayValue: raw ?? undefined, valueType: v.value_type, status: raw == null ? "no_data" : "ok", lastUpdateMs: v.last_update_ms ?? null };
  }

  // ── Bind expression to widget ───────────────────────────────────────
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

  // ── Expression pointer drag ─────────────────────────────────────────
  function beginExpressionPointerDrag(e: React.PointerEvent, payload: { expression: string; valueType?: WatchVariable["value_type"]; source: string; label: string; typeName?: string | null; shape?: number[] }) {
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
      const bindingSource = isStreamSrc ? "stream" as const : "watch" as const;
      const w = buildNewWidget("numeric_card", pos, { id: `nc-${Date.now()}`, title: dr.payload.label || dr.payload.expression, bindings: [makeWidgetBinding(dr.payload.expression, vt, { source: bindingSource, shape: dr.payload.shape })] });
      if (!isStreamSrc && !watchVars.some(v => v.expression === dr.payload.expression)) addWatchExpression(dr.payload.expression, vt, { plotVisible: false });
      commitCanvasChange(prev => ({ ...prev, updatedAt: new Date().toISOString(), widgets: [...prev.widgets, w] }));
      setSelectedWidgetId(w.id); setDashboardMode("dashboard");
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp, { once: true });
    window.addEventListener("pointercancel", cleanup, { once: true });
    window.addEventListener("blur", cleanup, { once: true });
  }

  // ── Widget move/resize ──────────────────────────────────────────────
  function beginWidgetMove(e: React.PointerEvent, widget: DashboardWidget) {
    if ((e.target as HTMLElement).closest("button,input,select,textarea,.dashboard-widget-resize-handle")) return;
    e.preventDefault(); e.stopPropagation();
    window.getSelection()?.removeAllRanges();
    document.documentElement.classList.add("octolink-no-select");
    const isGroupMove = selectedWidgetIds.length > 1 && selectedWidgetIds.includes(widget.id);
    const groupStartLayouts = isGroupMove
      ? selectedWidgetIds.map(id => dashboardCanvas.widgets.find(w => w.id === id)).filter((w): w is DashboardWidget => !!w).map(w => ({ id: w.id, x: w.layout.x, y: w.layout.y, w: w.layout.w, h: w.layout.h }))
      : undefined;
    widgetDragRef.current = { mode: "move", widgetId: widget.id, startClientX: e.clientX, startClientY: e.clientY, startLayout: { ...widget.layout }, groupStartLayouts, canvasBeforeDrag: isGroupMove ? cloneCanvas(dashboardCanvas) : undefined };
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

  function handleDragMove(ev: PointerEvent) {
    const drag = widgetDragRef.current; const grid = dashboardGridRef.current; if (!drag || !grid) return;
    const rect = grid.getBoundingClientRect();
    const cols = dashboardCanvasRef.current.layout.cols || 12; const rowH = dashboardCanvasRef.current.layout.rowHeight || 32; const gap = 10;
    const colW = (rect.width - gap * (cols - 1)) / cols;
    const dx = ev.clientX - drag.startClientX; const dy = ev.clientY - drag.startClientY;
    const dCol = Math.round(dx / (colW + gap)); const dRow = Math.round(dy / (rowH + gap));
    if (drag.mode === "move") {
      if (drag.groupStartLayouts) { for (const g of drag.groupStartLayouts) updateWidgetLayout(g.id, { x: g.x + dCol, y: g.y + dRow }); }
      else { updateWidgetLayout(drag.widgetId, { x: drag.startLayout.x + dCol, y: drag.startLayout.y + dRow }); }
    } else { updateWidgetLayout(drag.widgetId, { w: drag.startLayout.w + dCol, h: drag.startLayout.h + dRow }); }
  }

  function endDrag() {
    const drag = widgetDragRef.current;
    if (drag?.mode === "move" && drag.groupStartLayouts && drag.canvasBeforeDrag) {
      setDashboardUndoStack(s => [...s, drag.canvasBeforeDrag!].slice(-80));
      setDashboardRedoStack([]); setDashboardDirty(true);
    }
    widgetDragRef.current = null; setDraggingWidgetId(null);
    document.body.classList.remove("octolink-widget-dragging");
    document.documentElement.classList.remove("octolink-no-select");
    window.getSelection()?.removeAllRanges();
    window.removeEventListener("pointermove", handleDragMove);
  }

  // ── Palette pointer drag ────────────────────────────────────────────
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

  // ── Drag/drop event handlers ────────────────────────────────────────
  function handleWidgetExpressionDragOver(e: React.DragEvent, widgetId: string) {
    const has = Array.from(e.dataTransfer.types).some(t => t === "application/octolink-expression" || t === "text/plain"); if (!has) return;
    e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = "copy"; setBindingDropTargetId(widgetId);
  }

  function handleWidgetExpressionDrop(e: React.DragEvent, widgetId: string) {
    e.preventDefault(); e.stopPropagation(); setBindingDropTargetId(null);
    const raw = e.dataTransfer.getData("application/octolink-expression") || e.dataTransfer.getData("text/plain");
    const p = parseExpressionDragPayload(raw); if (!p) return;
    bindExpressionToWidget(widgetId, p.expression, { valueType: p.valueType ?? inferValueTypeFromExpression(p.expression), label: p.label ?? p.expression.split(".").pop() ?? p.expression, source: "watch", addMissingToWatch: true });
    setSingleWidgetSelection(widgetId);
  }

  function handleCanvasExpressionDrop(e: React.DragEvent) {
    const raw = e.dataTransfer.getData("application/octolink-expression");
    const p = parseExpressionDragPayload(raw); if (!p) return;
    const pos = clientPointToGrid(e.clientX, e.clientY);
    const w = buildNewWidget("numeric_card", pos, { title: p.expression, bindings: [makeWidgetBinding(p.expression, p.valueType)] });
    commitCanvasChange(prev => ({ ...prev, updatedAt: new Date().toISOString(), widgets: [...prev.widgets, w] }));
    setSelectedWidgetId(w.id); setDashboardMode("dashboard");
  }

  return {
    // Refs
    dashboardGridRef,
    // State
    expressionDrag, paletteDrag, paletteDropPreview,
    bindingDropTargetId, setBindingDropTargetId,
    draggingWidgetId,
    // Grid / widget helpers
    clientPointToGrid, addWidgetAt, updateWidgetConfig,
    // Binding helpers
    inferValueTypeFromExpression, makeWidgetBinding, normalizeWidgetBindings,
    getLatestWatchValue, makeExpressionDragPayload, parseExpressionDragPayload,
    getWidgetBindingSummary, bindExpressionToWidget, getBindingRuntimeValue,
    // Pointer drag handlers
    beginExpressionPointerDrag, beginWidgetMove, beginWidgetResize,
    beginPalettePointerDrag,
    // Drag/drop event handlers
    handleWidgetExpressionDragOver, handleWidgetExpressionDrop, handleCanvasExpressionDrop,
  };
}
