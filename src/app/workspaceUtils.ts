/**
 * Pure helpers for profile/workspace validation, migration, and serialization.
 * No React state, no Tauri calls, no side effects.
 */
import type { OctoLinkProfile, OctoLinkWorkspace } from "../types/workspace";
import type { WatchVariable } from "../types/gdb";
import type { PlotYScaleMode, PlotXMode } from "../types/plot";
import type { WatchMode } from "../types/gdb";
import { createDefaultDashboard } from "./dashboardUtils";

// ── File name helpers ───────────────────────────────────────────────────

export function sanitizeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, "_").replace(/\s+/g, " ").trim();
}

export function ensureProfileExtension(path: string): string {
  const lower = path.toLowerCase();
  if (lower.endsWith(".octolink.json") || lower.endsWith(".json")) return path;
  return `${path}.octolink.json`;
}

// ── CSV escaping ────────────────────────────────────────────────────────

export function escapeCsvCell(value: unknown): string {
  const s = String(value ?? "");
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

// ── Profile validation & migration ──────────────────────────────────────

export function validateProfile(input: unknown): OctoLinkProfile {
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
      xZoom: typeof plot.xZoom === "number" ? plot.xZoom : 1,
      xPan: typeof plot.xPan === "number" ? plot.xPan : 1,
    },
    ui: {
      language: ui.language === "en" ? "en" : "zh",
      showLogs: typeof ui.showLogs === "boolean" ? ui.showLogs : false,
      logTab: ui.logTab === "openocd" ? "openocd" : "gdb",
    },
  };
}

// ── Default workspace factory ───────────────────────────────────────────

export function createDefaultWorkspace(): OctoLinkWorkspace {
  return {
    kind: "octolink.workspace",
    schemaVersion: 1,
    name: "Untitled Workspace",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    paths: { elfPath: "", gdbExePath: "", toolchainBinDir: "", openocdExePath: "", openocdScriptsDir: "" },
    openocd: { mode: "split", cfgFile: "", interfaceCfg: "cmsis-dap.cfg", targetCfg: "stm32h7x.cfg", adapterSpeed: "10000", extraCommands: "", disableTelnetTcl: false, deviceProfile: "stm32h743" },
    watch: { mode: "gdb_display_poll", intervalMs: 500, variables: [] },
    plot: { windowSec: 10, yZoom: 1, autoScaleY: true, yScaleMode: "stacked", xMode: "auto_fit", xZoom: 1 },
    dashboard: createDefaultDashboard(),
    ui: { language: "zh", showLogs: true, logTab: "gdb" },
  };
}

// ── Tab migration ───────────────────────────────────────────────────────

export type LeftWorkbenchTab = "device" | "agent" | "variables" | "watch" | "widgets" | "stream" | "octolab";

export function coerceLeftTab(tab: unknown): LeftWorkbenchTab {
  if (tab === "device" || tab === "agent" || tab === "variables" || tab === "watch" || tab === "widgets" || tab === "stream") return tab;
  // OctoLab remains in the source tree and workspace schema, but is temporarily
  // unavailable while its product workflow is being redesigned.
  if (tab === "octolab") return "device";
  if (tab === "canvas") return "widgets";
  if (tab === "logs" || tab === "tools" || tab === "settings") return "device";
  return "device";
}

// ── Numeric parsing ─────────────────────────────────────────────────────

export function parseWatchNumericValue(value: string | null | undefined): number | null {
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

// ── Workspace layout presets ─────────────────────────────────────────────

export interface WorkspaceLayout {
  leftWidth: number;
  rightWidth: number;
  consoleHeight: number;
}

export const DEFAULT_WORKSPACE_LAYOUT: WorkspaceLayout = { leftWidth: 316, rightWidth: 380, consoleHeight: 180 };

export const LAYOUT_PRESETS: Record<string, WorkspaceLayout> = {
  balanced: { leftWidth: 316, rightWidth: 380, consoleHeight: 180 },
  plot_focus: { leftWidth: 260, rightWidth: 340, consoleHeight: 90 },
  watch_focus: { leftWidth: 260, rightWidth: 460, consoleHeight: 140 },
  console_focus: { leftWidth: 316, rightWidth: 360, consoleHeight: 320 },
  variable_work: { leftWidth: 360, rightWidth: 420, consoleHeight: 120 },
};

export type LayoutPreset = keyof typeof LAYOUT_PRESETS;

// ── Command palette helpers ──────────────────────────────────────────────

export const GROUP_ICONS: Record<string, string> = {
  Device: "◉", Watch: "◇", Variables: "⧉", Plot: "⌁", Profile: "◆", Tools: "⚙",
};

export function groupCommandActions<T extends { group: string }>(actions: T[]): Record<string, T[]> {
  const groups: Record<string, T[]> = {};
  for (const a of actions) {
    if (!groups[a.group]) groups[a.group] = [];
    groups[a.group].push(a);
  }
  return groups;
}
