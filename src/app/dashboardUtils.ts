/**
 * Pure helpers for dashboard widget sizing, layout clamping, and defaults.
 * No React state, no Tauri calls, no side effects.
 */
import type { DashboardCanvas, DashboardWidget, DashboardWidgetType, WidgetBinding } from "../types/dashboard";

// ── Widget minimum sizes ────────────────────────────────────────────────

export function getWidgetMinSize(type: DashboardWidgetType): { w: number; h: number } {
  const s: Record<string, { w: number; h: number }> = {
    live_plot: { w: 4, h: 5 },
    numeric_card: { w: 2, h: 3 },
    bitfield: { w: 3, h: 3 },
    bar_array: { w: 3, h: 4 },
    matrix: { w: 4, h: 4 },
    status_led: { w: 3, h: 2 },
    raw_text: { w: 3, h: 3 },
    variable_writer: { w: 3, h: 3 },
  };
  return s[type] || { w: 3, h: 3 };
}

// ── Widget default sizes ────────────────────────────────────────────────

export function getDefaultWidgetSize(type: DashboardWidgetType): { w: number; h: number } {
  const s: Record<string, { w: number; h: number }> = {
    live_plot: { w: 8, h: 8 },
    numeric_card: { w: 3, h: 3 },
    bitfield: { w: 4, h: 4 },
    bar_array: { w: 4, h: 5 },
    matrix: { w: 5, h: 6 },
    status_led: { w: 3, h: 3 },
    raw_text: { w: 4, h: 4 },
    variable_writer: { w: 4, h: 4 },
  };
  return s[type] || { w: 4, h: 4 };
}

// ── Layout clamping ─────────────────────────────────────────────────────

export function clampWidgetLayout(
  layout: { x: number; y: number; w: number; h: number },
  type: DashboardWidgetType,
  cols: number,
): { x: number; y: number; w: number; h: number } {
  const min = getWidgetMinSize(type);
  const w = Math.max(min.w, Math.min(cols, Math.round(layout.w)));
  const h = Math.max(min.h, Math.round(layout.h));
  const x = Math.max(0, Math.min(cols - w, Math.round(layout.x)));
  const y = Math.max(0, Math.round(layout.y));
  return { x, y, w, h };
}

// ── Default dashboard factory ───────────────────────────────────────────

export function createDefaultDashboard(): DashboardCanvas {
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

// ── Canvas deep clone ───────────────────────────────────────────────────

export function cloneCanvas(c: DashboardCanvas): DashboardCanvas {
  return JSON.parse(JSON.stringify(c));
}

// ── Widget title lookup ──────────────────────────────────────────────────

export function getWidgetTitle(
  type: DashboardWidgetType,
  catalog: ReadonlyArray<{ type: DashboardWidgetType; titleKey: string }>,
  t: Record<string, string>,
): string {
  const item = catalog.find(x => x.type === type);
  if (!item) return type;
  return t[item.titleKey] || type;
}

// ── Widget copy / create helpers ────────────────────────────────────────

export function buildCopiedWidgets(
  src: DashboardWidget[],
  titleSuffix: string,
  offset: { dx: number; dy: number },
  makeId: (widget: DashboardWidget) => string = (widget) =>
    `${widget.type}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
): { canvas: (prev: DashboardCanvas) => DashboardCanvas; newIds: string[] } {
  const newIds = src.map((w) => makeId(w));
  const applyToCanvas = (prev: DashboardCanvas): DashboardCanvas => {
    const added: DashboardWidget[] = src.map((w, i) => ({
      ...w,
      id: newIds[i],
      title: `${w.title}${titleSuffix}`,
      layout: { x: w.layout.x + offset.dx, y: w.layout.y + offset.dy, w: w.layout.w, h: w.layout.h },
    }));
    return { ...prev, updatedAt: new Date().toISOString(), widgets: [...prev.widgets, ...added] };
  };
  return { canvas: applyToCanvas, newIds };
}

export function buildNewWidget(
  type: DashboardWidgetType,
  at: { x: number; y: number },
  opts?: { title?: string; bindings?: WidgetBinding[]; config?: Record<string, unknown>; id?: string },
): DashboardWidget {
  const size = getDefaultWidgetSize(type);
  const id = opts?.id ?? `${type}-${Date.now()}`;
  return {
    id,
    type,
    title: opts?.title ?? type.replace(/_/g, " "),
    layout: { x: at.x, y: at.y, w: size.w, h: size.h },
    bindings: opts?.bindings ?? [],
    config: opts?.config ?? (type === "bitfield" ? { bits: 32, layout: "row" } : {}),
  };
}

// ── Arrange computation helpers ─────────────────────────────────────────
// Pure functions: take widget layouts in, return layout patches out.
// No React state, no side effects.

type WidgetLayout = { x: number; y: number; w: number; h: number };
type WidgetWithLayout = { id: string; layout: WidgetLayout };

/** Align selected widgets along a given edge. */
export function computeAlignPatches(
  widgets: WidgetWithLayout[],
  mode: "left" | "top" | "right" | "bottom",
): { id: string; patch: Partial<WidgetLayout> }[] {
  if (widgets.length < 2) return [];
  if (mode === "left") {
    const minX = Math.min(...widgets.map(w => w.layout.x));
    return widgets.map(w => ({ id: w.id, patch: { x: minX } }));
  }
  if (mode === "top") {
    const minY = Math.min(...widgets.map(w => w.layout.y));
    return widgets.map(w => ({ id: w.id, patch: { y: minY } }));
  }
  if (mode === "right") {
    const maxRight = Math.max(...widgets.map(w => w.layout.x + w.layout.w));
    return widgets.map(w => ({ id: w.id, patch: { x: maxRight - w.layout.w } }));
  }
  // "bottom"
  const maxBottom = Math.max(...widgets.map(w => w.layout.y + w.layout.h));
  return widgets.map(w => ({ id: w.id, patch: { y: maxBottom - w.layout.h } }));
}

/** Equalize selected widgets to match the primary widget's size. */
export function computeEqualizePatches(
  widgets: WidgetWithLayout[],
  primaryId: string,
  mode: "width" | "height" | "both",
): { id: string; patch: Partial<WidgetLayout> }[] {
  if (widgets.length < 2) return [];
  const primary = widgets.find(w => w.id === primaryId);
  if (!primary) return [];
  return widgets.map(w => {
    const patch: Partial<WidgetLayout> = {};
    if (mode === "width" || mode === "both") patch.w = primary.layout.w;
    if (mode === "height" || mode === "both") patch.h = primary.layout.h;
    return { id: w.id, patch };
  });
}

/** Distribute intermediate widgets evenly between first and last along an axis. */
export function computeDistributePatches(
  widgets: WidgetWithLayout[],
  axis: "horizontal" | "vertical",
): { id: string; patch: Partial<WidgetLayout> }[] {
  if (widgets.length < 3) return [];
  const sorted = [...widgets].sort((a, b) =>
    axis === "horizontal" ? a.layout.x - b.layout.x : a.layout.y - b.layout.y,
  );
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  if (axis === "horizontal") {
    const span = last.layout.x - (first.layout.x + first.layout.w);
    const step = span / (sorted.length - 1);
    return sorted.slice(1, -1).map((w, i) => ({
      id: w.id,
      patch: { x: Math.round(first.layout.x + first.layout.w + step * (i + 1)) },
    }));
  }
  // vertical
  const span = last.layout.y - (first.layout.y + first.layout.h);
  const step = span / (sorted.length - 1);
  return sorted.slice(1, -1).map((w, i) => ({
    id: w.id,
    patch: { y: Math.round(first.layout.y + first.layout.h + step * (i + 1)) },
  }));
}

/** Tidy: pack widgets in reading order, wrapping at column limit. */
export function computeTidyPatches(
  widgets: WidgetWithLayout[],
  cols: number,
): { id: string; patch: Partial<WidgetLayout> }[] {
  if (widgets.length === 0) return [];
  const sorted = [...widgets].sort((a, b) =>
    a.layout.y - b.layout.y || a.layout.x - b.layout.x,
  );
  const minX = Math.min(...sorted.map(w => w.layout.x));
  let cx = minX;
  let cy = Math.min(...sorted.map(w => w.layout.y));
  let rowH = 0;
  const patches: { id: string; patch: Partial<WidgetLayout> }[] = [];
  for (const w of sorted) {
    if (cx + w.layout.w > cols) {
      cx = minX;
      cy += rowH + 1;
      rowH = 0;
    }
    patches.push({ id: w.id, patch: { x: cx, y: cy } });
    cx += w.layout.w + 1;
    rowH = Math.max(rowH, w.layout.h);
  }
  return patches;
}
