// ── Dashboard Canvas types ─────────────────────────────────────────────────

import type { WatchVariable } from "./gdb";

export type DashboardWidgetType = "live_plot" | "numeric_card" | "bitfield" | "bar_array" | "matrix" | "status_led" | "raw_text" | "variable_writer";

export interface DashboardWidget {
  id: string;
  type: DashboardWidgetType;
  title: string;
  layout: { x: number; y: number; w: number; h: number };
  bindings: WidgetBinding[];
  config: Record<string, unknown>;
}

export interface WidgetBinding {
  expression: string;
  valueType: WatchVariable["value_type"];
  source?: "watch" | "memory" | "stream";
  shape?: number[];
  addressExpression?: string;
  label?: string;
  scale?: number;
  offset?: number;
}

export interface DashboardCanvas {
  schemaVersion: 1;
  kind: "octolink.dashboard";
  name: string;
  createdAt: string;
  updatedAt: string;
  layout: { cols: number; rowHeight: number };
  widgets: DashboardWidget[];
}
