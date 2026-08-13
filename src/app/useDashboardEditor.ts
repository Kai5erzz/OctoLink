import { useState, useRef, useEffect } from "react";
import type { DashboardCanvas, DashboardWidget } from "../types/dashboard";
import {
  cloneCanvas, clampWidgetLayout,
  computeAlignPatches, computeEqualizePatches,
  computeDistributePatches, computeTidyPatches,
  buildCopiedWidgets,
} from "./dashboardUtils";
import { rectsIntersect } from "./dashboardBindingHelpers";

type DashboardContextMenuKind = "canvas" | "widget" | "selection";

export function useDashboardEditor(deps: {
  dashboardCanvas: DashboardCanvas;
  setDashboardCanvas: React.Dispatch<React.SetStateAction<DashboardCanvas>>;
  selectedWidgetId: string | null;
  setSelectedWidgetId: React.Dispatch<React.SetStateAction<string | null>>;
  setDashboardDirty: React.Dispatch<React.SetStateAction<boolean>>;
  setProfileMessage: React.Dispatch<React.SetStateAction<{ type: "info" | "error" | "success"; text: string } | null>>;
  language: string;
}) {
  const {
    dashboardCanvas, setDashboardCanvas,
    selectedWidgetId, setSelectedWidgetId,
    setDashboardDirty, setProfileMessage, language,
  } = deps;

  // ── Canvas ref ──────────────────────────────────────────────────────
  const dashboardCanvasRef = useRef(dashboardCanvas);
  useEffect(() => { dashboardCanvasRef.current = dashboardCanvas; }, [dashboardCanvas]);

  // ── Undo/Redo ─────────────────────────────────────────────────────
  const [dashboardUndoStack, setDashboardUndoStack] = useState<DashboardCanvas[]>([]);
  const [dashboardRedoStack, setDashboardRedoStack] = useState<DashboardCanvas[]>([]);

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

  function resetUndoRedo() { setDashboardUndoStack([]); setDashboardRedoStack([]); }

  function commitUpdateWidgetLayout(id: string, patch: Partial<{x:number;y:number;w:number;h:number}>) { const cols = dashboardCanvasRef.current?.layout.cols || 12; commitCanvasChange(prev => ({ ...prev, updatedAt: new Date().toISOString(), widgets: prev.widgets.map(w => w.id !== id ? w : { ...w, layout: clampWidgetLayout({ ...w.layout, ...patch }, w.type, cols) }) })); }

  // ── Widget CRUD ───────────────────────────────────────────────────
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

  function updateWidgetLayout(id: string, patch: Partial<{ x: number; y: number; w: number; h: number }>) {
    const cols = dashboardCanvasRef.current?.layout.cols || 12;
    setDashboardCanvas(prev => ({ ...prev, updatedAt: new Date().toISOString(), widgets: prev.widgets.map(w => w.id !== id ? w : { ...w, layout: clampWidgetLayout({ ...w.layout, ...patch }, w.type, cols) }) }));
  }

  function duplicateDashboardWidget(id: string) {
    setDashboardCanvas((prev) => {
      const src = prev.widgets.find((w) => w.id === id);
      if (!src) return prev;
      const { canvas } = buildCopiedWidgets([src], " (copy)", { dx: 0, dy: src.layout.h });
      return canvas(prev);
    });
  }

  // ── Widget Clipboard ─────────────────────────────────────────────
  const [widgetClipboard, setWidgetClipboard] = useState<DashboardWidget[]>([]);
  function copySelectedWidgets() { const ws = dashboardCanvas.widgets.filter(w => selectedWidgetIds.includes(w.id)); if (ws.length === 0) return; setWidgetClipboard(ws.map(w => cloneCanvas(w as unknown as DashboardCanvas) as unknown as DashboardWidget)); try { navigator.clipboard.writeText(JSON.stringify({ kind: "octolink.widgets", schemaVersion: 1, widgets: ws }, null, 2)); } catch {} setProfileMessage({ type: "success", text: language === "zh" ? `已复制 ${ws.length} 个组件` : `Copied ${ws.length} widgets` }); }
  function pasteWidgets() { const src = widgetClipboard; if (src.length === 0) return; const { canvas, newIds } = buildCopiedWidgets(src, "", { dx: 1, dy: 1 }); commitCanvasChange(canvas); setMultiWidgetSelection(newIds); }

  // ── Multi-select & marquee ────────────────────────────────────────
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
  function getWidgetIdsInRect(r: { left: number; top: number; right: number; bottom: number }): string[] { return dashboardCanvas.widgets.filter(w => { const d = getWidgetDomRect(w.id); return d ? rectsIntersect(r, d) : false; }).map(w => w.id); }
  function beginCanvasMarquee(e: React.PointerEvent) { if (e.button !== 0) return; const t = e.target as HTMLElement; if (t.closest("[data-dashboard-widget-id],button,input,select,textarea,.dashboard-widget-resize-handle,.widget-drag-ghost,.dashboard-context-menu")) return; e.preventDefault(); const m = { startX: e.clientX, startY: e.clientY, currentX: e.clientX, currentY: e.clientY, active: false }; marqueeRef.current = m; setMarqueeSelection(m); window.addEventListener("pointermove", handleMarqueeMove); window.addEventListener("pointerup", endMarquee, { once: true }); }
  function handleMarqueeMove(ev: PointerEvent) { const m = marqueeRef.current; if (!m) return; const dx = ev.clientX - m.startX; const dy = ev.clientY - m.startY; const active = m.active || Math.hypot(dx, dy) > 4; const next = { ...m, currentX: ev.clientX, currentY: ev.clientY, active }; marqueeRef.current = next; setMarqueeSelection(next); if (active) { const r = { left: Math.min(m.startX, ev.clientX), top: Math.min(m.startY, ev.clientY), right: Math.max(m.startX, ev.clientX), bottom: Math.max(m.startY, ev.clientY) }; const ids = getWidgetIdsInRect(r); setMultiWidgetSelection(ids); } }
  function endMarquee() { const m = marqueeRef.current; marqueeRef.current = null; setMarqueeSelection(null); window.removeEventListener("pointermove", handleMarqueeMove); if (!m?.active) clearWidgetSelection(); }
  function selectAllWidgets() { const ids = dashboardCanvas.widgets.map(w => w.id); setMultiWidgetSelection(ids); }

  // ── Context menu ─────────────────────────────────────────────────
  const [dashboardContextMenu, setDashboardContextMenu] = useState<{ kind: DashboardContextMenuKind; x: number; y: number; widgetId?: string } | null>(null);
  function openContextMenu(e: React.MouseEvent, _kind: DashboardContextMenuKind, widgetId?: string) { e.preventDefault(); e.stopPropagation(); if (widgetId && !selectedWidgetIds.includes(widgetId)) setSingleWidgetSelection(widgetId); setDashboardContextMenu({ kind: widgetId ? (selectedWidgetIds.length > 1 ? "selection" : "widget") : (selectedWidgetIds.length > 1 ? "selection" : "canvas"), x: e.clientX, y: e.clientY, widgetId }); }
  function closeContextMenu() { setDashboardContextMenu(null); }
  function onDashboardWidgetContext(e: React.MouseEvent, widgetId: string) { openContextMenu(e, "widget", widgetId); }
  function onCanvasContext(e: React.MouseEvent) { openContextMenu(e, "canvas"); }
  useEffect(() => {
    const onScroll = () => closeContextMenu();
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        closeContextMenu();
        if (!dashboardContextMenu) clearWidgetSelection();
      }
    };
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [dashboardContextMenu]);

  // ── Arrange helpers ──────────────────────────────────────────────
  function alignSelected(mode: string) {
    const ws = dashboardCanvas.widgets.filter(w => selectedWidgetIds.includes(w.id));
    for (const { id, patch } of computeAlignPatches(ws, mode as "left"|"top"|"right"|"bottom")) updateWidgetLayout(id, patch);
  }
  function equalizeSelected(mode: string) {
    if (!selectedWidgetId) return;
    const ws = dashboardCanvas.widgets.filter(w => selectedWidgetIds.includes(w.id));
    for (const { id, patch } of computeEqualizePatches(ws, selectedWidgetId, mode as "width"|"height"|"both")) updateWidgetLayout(id, patch);
  }
  function distributeSelected(axis: string) {
    const ws = dashboardCanvas.widgets.filter(w => selectedWidgetIds.includes(w.id));
    for (const { id, patch } of computeDistributePatches(ws, axis as "horizontal"|"vertical")) updateWidgetLayout(id, patch);
  }
  function tidyArrangeSelected() {
    const ws = dashboardCanvas.widgets.filter(w => selectedWidgetIds.includes(w.id));
    const cols = dashboardCanvas.layout.cols || 12;
    for (const { id, patch } of computeTidyPatches(ws, cols)) updateWidgetLayout(id, patch);
  }
  function deleteSelectedWidgets() { selectedWidgetIds.forEach(id => deleteDashboardWidget(id)); clearWidgetSelection(); }
  function duplicateSelectedWidgets() { const ws = dashboardCanvas.widgets.filter(w => selectedWidgetIds.includes(w.id)); const { canvas, newIds } = buildCopiedWidgets(ws, " (copy)", { dx: 1, dy: 1 }); setDashboardCanvas(canvas); setMultiWidgetSelection(newIds); }

  return {
    dashboardCanvasRef,
    dashboardUndoStack, setDashboardUndoStack, dashboardRedoStack, setDashboardRedoStack,
    commitCanvasChange, undoCanvasChange, redoCanvasChange, commitUpdateWidgetLayout, resetUndoRedo,
    updateDashboardWidget, deleteDashboardWidget, updateWidgetLayout, duplicateDashboardWidget,
    widgetClipboard, copySelectedWidgets, pasteWidgets,
    selectedWidgetIds, setSelectedWidgetIds,
    clearWidgetSelection, setSingleWidgetSelection, setMultiWidgetSelection, toggleWidgetSelection,
    isWidgetSelected, isPrimaryWidget, selectAllWidgets,
    marqueeSelection, beginCanvasMarquee,
    dashboardContextMenu, openContextMenu, closeContextMenu,
    onDashboardWidgetContext, onCanvasContext,
    alignSelected, equalizeSelected, distributeSelected, tidyArrangeSelected,
    deleteSelectedWidgets, duplicateSelectedWidgets,
  };
}
