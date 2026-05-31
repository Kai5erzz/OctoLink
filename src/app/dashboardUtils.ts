/**
 * Pure helpers for dashboard widget sizing, layout clamping, and defaults.
 * No React state, no Tauri calls, no side effects.
 */
import type { DashboardCanvas, DashboardWidgetType } from "../types/dashboard";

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
