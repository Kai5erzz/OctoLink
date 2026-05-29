// ── Chart / Plot types ──────────────────────────────────────────────────────

export interface WatchSamplePoint {
  t: number;
  value: number;
  raw: string;
  sessionId?: number;
}

export type WatchHistoryMap = Record<string, WatchSamplePoint[]>;

export interface SessionMarker {
  id: string;
  t: number;
  label: string;
  sessionId?: number;
}

export type CsvExportMode = "wide" | "long";

export type PlotYScaleMode = "global" | "per_channel" | "stacked";
export type PlotXMode = "auto_fit" | "rolling" | "full_history";

export interface PlotChannelConfig {
  visible: boolean;
  color: string;
  lineWidth: number;
  yMode: "auto" | "manual";
  yMin?: number;
  yMax?: number;
  yScale: number;
}

export type ClassicPlotSourceMode = "gdb" | "stream" | "mixed";
