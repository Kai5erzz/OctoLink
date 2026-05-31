/**
 * Pure helpers for building profile objects from explicit parameters.
 * No React state, no Tauri calls, no side effects.
 */
import type { OctoLinkProfile } from "../types/workspace";
import type { WatchVariable, WatchMode } from "../types/gdb";
import type { PlotYScaleMode, PlotXMode, PlotChannelConfig } from "../types/plot";
import { CHART_COLORS } from "./constants";

// ── Profile builder ─────────────────────────────────────────────────────

export interface ProfileBuildParams {
  name: string;
  elfPath: string;
  gdbExePath: string;
  toolchainBinDir: string;
  ocdMode: "custom" | "split";
  ocdExePath: string;
  ocdScriptsDir: string;
  ocdCfgFile: string;
  interfaceCfg: string;
  targetCfg: string;
  adapterSpeed: string;
  ocdExtraCommands: string;
  disableTelnetTcl: boolean;
  deviceProfile: string;
  watchMode: WatchMode;
  watchInterval: number;
  watchVars: WatchVariable[];
  plotChannelConfig: Record<string, PlotChannelConfig>;
  chartVisibleIds: Record<string, boolean>;
  chartWindowSec: number;
  chartYZoom: number;
  autoScaleY: boolean;
  plotYScaleMode: PlotYScaleMode;
  plotXMode: PlotXMode;
  plotXZoom: number;
  language: "zh" | "en";
  showLogs: boolean;
  logTab: "gdb" | "openocd";
}

export function buildProfileFromParams(p: ProfileBuildParams): OctoLinkProfile {
  return {
    schemaVersion: 1,
    name: p.name,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    paths: { elfPath: p.elfPath, gdbExePath: p.gdbExePath, toolchainBinDir: p.toolchainBinDir },
    openocd: {
      mode: p.ocdMode, executablePath: p.ocdExePath, scriptsDir: p.ocdScriptsDir,
      cfgFile: p.ocdCfgFile, interfaceCfg: p.interfaceCfg, targetCfg: p.targetCfg,
      adapterSpeed: p.adapterSpeed, extraCommands: p.ocdExtraCommands,
      disableTelnetTcl: p.disableTelnetTcl, deviceProfile: p.deviceProfile,
    },
    watch: {
      mode: p.watchMode,
      intervalMs: p.watchInterval,
      variables: p.watchVars.map((v, i) => {
        const cfg = p.plotChannelConfig[v.id] ?? {
          visible: p.chartVisibleIds[v.id] === true,
          color: CHART_COLORS[i % CHART_COLORS.length],
          lineWidth: 1.5,
          yMode: "auto" as const,
          yScale: 1,
        };
        return {
          expression: v.expression,
          valueType: v.value_type,
          plotVisible: cfg.visible,
          color: cfg.color,
          lineWidth: cfg.lineWidth,
          yMode: cfg.yMode,
          yMin: cfg.yMin,
          yMax: cfg.yMax,
          yScale: cfg.yScale,
        };
      }),
    },
    plot: {
      windowSec: p.chartWindowSec, yZoom: p.chartYZoom, autoScaleY: p.autoScaleY,
      yScaleMode: p.plotYScaleMode, xMode: p.plotXMode, xZoom: p.plotXZoom,
    },
    ui: { language: p.language, showLogs: p.showLogs, logTab: p.logTab },
  };
}
