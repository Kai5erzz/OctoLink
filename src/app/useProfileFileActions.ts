/**
 * Hook for profile file actions: new, open, save, save-as, export CSV,
 * applyProfile, and profile build helpers.
 * Extracted from src/App.tsx to reduce component size.
 */
import { useRef } from "react";
import { open, save } from "@tauri-apps/plugin-dialog";
import { readTextFile, writeTextFile } from "./tauriApi";
import { sanitizeFileName, ensureProfileExtension, validateProfile } from "./workspaceUtils";
import { buildProfileFromParams } from "./profileHelpers";
import { buildWatchHistoryCsv as buildWatchHistoryCsvHelper } from "./watchHelpers";
import { CHART_COLORS } from "./constants";
import type { OctoLinkProfile } from "../types/workspace";
import type { WatchVariable, WatchMode } from "../types/gdb";
import type { PlotYScaleMode, PlotXMode, PlotChannelConfig, CsvExportMode, SessionMarker } from "../types/plot";
import type { LogTab, StreamVariable } from "../types/serial";

export interface ProfileFileActionsDeps {
  // i18n
  language: "zh" | "en";
  t: Record<string, string>;

  // Profile UI state (from useProfileUI)
  currentProfilePath: string | null;
  currentProfileName: string;
  setCurrentProfilePath: (v: string | null) => void;
  setCurrentProfileName: (v: string) => void;
  setProfileDirty: (v: boolean) => void;
  setProfileMessage: React.Dispatch<React.SetStateAction<{ type: "info" | "error" | "success"; text: string } | null>>;
  addRecentProfile: (path: string, name: string) => void;

  // Toast
  pushToast: (type: "error" | "info" | "success" | "warning", title: string, message?: string, timeoutMs?: number) => string;

  // Top menu
  setActiveMenu: (v: string | null) => void;

  // Refs from useWorkspaceFileActions
  workspaceLoadedRef: React.MutableRefObject<boolean>;
  applyingWorkspaceRef: React.MutableRefObject<boolean>;

  // Refs kept in App.tsx
  watchHistoryRef: React.MutableRefObject<Record<string, import("../types/plot").WatchSamplePoint[]>>;
  streamHistoryRef: React.MutableRefObject<Record<string, import("../types/serial").StreamSamplePoint[]>>;
  streamLatestRef: React.MutableRefObject<Record<string, StreamVariable>>;

  // Connect state (kept in App.tsx for connectToDevice)
  setConnectStep: React.Dispatch<React.SetStateAction<string>>;
  setConnectError: React.Dispatch<React.SetStateAction<string>>;

  // Session state
  sessionMarkers: SessionMarker[];

  // Workspace name (from useWorkspaceFileActions)
  workspaceName: string;
  sessionName: string;

  // Path/option state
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

  // Watch state
  watchMode: WatchMode;
  watchInterval: number;
  watchVars: WatchVariable[];

  // Plot state
  chartVisibleIds: Record<string, boolean>;
  plotChannelConfig: Record<string, PlotChannelConfig>;
  chartWindowSec: number;
  chartYZoom: number;
  autoScaleY: boolean;
  plotYScaleMode: PlotYScaleMode;
  plotXMode: PlotXMode;
  plotXZoom: number;

  // UI state
  showLogs: boolean;
  logTab: LogTab;

  // State setters
  setElfPath: (v: string) => void;
  setGdbExePath: (v: string) => void;
  setToolchainBinDir: (v: string) => void;
  setOcdMode: (v: "custom" | "split") => void;
  setOcdExePath: (v: string) => void;
  setOcdScriptsDir: (v: string) => void;
  setOcdCfgFile: (v: string) => void;
  setInterfaceCfg: (v: string) => void;
  setTargetCfg: (v: string) => void;
  setAdapterSpeed: (v: string) => void;
  setOcdExtraCommands: (v: string) => void;
  setDisableTelnetTcl: (v: boolean) => void;
  setDeviceProfile: (v: string) => void;
  setWatchMode: (v: WatchMode) => void;
  setWatchInterval: (v: number) => void;
  setWatchVars: (v: WatchVariable[]) => void;
  setChartVisibleIds: React.Dispatch<React.SetStateAction<Record<string, boolean>>>;
  setPlotChannelConfig: React.Dispatch<React.SetStateAction<Record<string, PlotChannelConfig>>>;
  setChartWindowSec: (v: number) => void;
  setChartYZoom: (v: number) => void;
  setAutoScaleY: (v: boolean) => void;
  setPlotYScaleMode: (v: PlotYScaleMode) => void;
  setPlotXMode: (v: PlotXMode) => void;
  setPlotXZoom: (v: number) => void;
  setChartVersion: (fn: (v: number) => number) => void;
  setSelectedWatchId: (v: string | null) => void;
  setWatchRunning: (v: boolean) => void;
  setLanguage: (v: "zh" | "en") => void;
  setShowLogs: (v: boolean) => void;
  setLogTab: (v: LogTab) => void;
}

export function useProfileFileActions(deps: ProfileFileActionsDeps) {
  const applyingProfileRef = useRef(false);

  // ── Profile builder ──────────────────────────────────────────────────

  function buildProfileFromCurrentState(name?: string): OctoLinkProfile {
    return buildProfileFromParams({
      name: name ?? deps.currentProfileName,
      elfPath: deps.elfPath, gdbExePath: deps.gdbExePath, toolchainBinDir: deps.toolchainBinDir,
      ocdMode: deps.ocdMode, ocdExePath: deps.ocdExePath, ocdScriptsDir: deps.ocdScriptsDir,
      ocdCfgFile: deps.ocdCfgFile, interfaceCfg: deps.interfaceCfg, targetCfg: deps.targetCfg,
      adapterSpeed: deps.adapterSpeed,
      ocdExtraCommands: deps.ocdExtraCommands, disableTelnetTcl: deps.disableTelnetTcl, deviceProfile: deps.deviceProfile,
      watchMode: deps.watchMode, watchInterval: deps.watchInterval, watchVars: deps.watchVars,
      plotChannelConfig: deps.plotChannelConfig, chartVisibleIds: deps.chartVisibleIds,
      chartWindowSec: deps.chartWindowSec, chartYZoom: deps.chartYZoom,
      autoScaleY: deps.autoScaleY, plotYScaleMode: deps.plotYScaleMode,
      plotXMode: deps.plotXMode, plotXZoom: deps.plotXZoom,
      language: deps.language, showLogs: deps.showLogs, logTab: deps.logTab as "gdb" | "openocd",
    });
  }

  // ── Watch history CSV builder ────────────────────────────────────────

  function buildWatchHistoryCsv(mode: CsvExportMode = "wide"): string {
    return buildWatchHistoryCsvHelper({
      watchVars: deps.watchVars, watchHistory: deps.watchHistoryRef.current,
      streamVariables: deps.streamLatestRef.current, streamHistory: deps.streamHistoryRef.current,
      sessionMarkers: deps.sessionMarkers, mode,
    });
  }

  // ── Apply profile to state ───────────────────────────────────────────

  function applyProfile(profile: OctoLinkProfile) {
    if (deps.workspaceLoadedRef.current || deps.applyingWorkspaceRef.current) return;
    applyingProfileRef.current = true;
    // Paths
    deps.setElfPath(profile.paths.elfPath);
    deps.setGdbExePath(profile.paths.gdbExePath);
    deps.setToolchainBinDir(profile.paths.toolchainBinDir);
    // OpenOCD
    deps.setOcdMode(profile.openocd.mode);
    deps.setOcdExePath(profile.openocd.executablePath);
    deps.setOcdScriptsDir(profile.openocd.scriptsDir);
    deps.setOcdCfgFile(profile.openocd.cfgFile);
    deps.setInterfaceCfg(profile.openocd.interfaceCfg);
    deps.setTargetCfg(profile.openocd.targetCfg);
    deps.setAdapterSpeed(profile.openocd.adapterSpeed);
    deps.setOcdExtraCommands(profile.openocd.extraCommands);
    deps.setDisableTelnetTcl(profile.openocd.disableTelnetTcl);
    deps.setDeviceProfile(profile.openocd.deviceProfile);
    // Watch mode
    deps.setWatchMode(profile.watch.mode);
    deps.setWatchInterval(profile.watch.intervalMs);
    // Rebuild watch vars
    const newVars: WatchVariable[] = profile.watch.variables.map((v) => ({
      id: crypto.randomUUID(), expression: v.expression, enabled: true,
      value_type: v.valueType, resolved: null, value: null, error: null,
      raw_response: "", last_update_ms: null, success_count: 0, error_count: 0,
      stale: false, last_error: null,
    }));
    const visible: Record<string, boolean> = {};
    const channelCfg: Record<string, PlotChannelConfig> = {};
    newVars.forEach((item, idx) => {
      const pv = profile.watch.variables[idx];
      visible[item.id] = pv?.plotVisible ?? true;
      channelCfg[item.id] = {
        visible: pv?.plotVisible ?? true,
        color: pv?.color ?? CHART_COLORS[idx % CHART_COLORS.length],
        lineWidth: pv?.lineWidth ?? 1.5,
        yMode: pv?.yMode ?? "auto",
        yMin: pv?.yMin,
        yMax: pv?.yMax,
        yScale: pv?.yScale ?? 1,
      };
    });
    deps.setWatchVars(newVars);
    deps.setChartVisibleIds(visible);
    deps.setPlotChannelConfig(channelCfg);
    deps.watchHistoryRef.current = {};
    deps.setSelectedWatchId(newVars.length > 0 ? newVars[0].id : null);
    // Plot
    deps.setChartWindowSec(profile.plot.windowSec);
    deps.setChartYZoom(profile.plot.yZoom);
    deps.setAutoScaleY(profile.plot.autoScaleY);
    deps.setPlotYScaleMode(profile.plot.yScaleMode ?? "stacked");
    deps.setPlotXMode(profile.plot.xMode ?? "auto_fit");
    if (typeof profile.plot.xZoom === "number") deps.setPlotXZoom(profile.plot.xZoom);
    deps.setChartVersion((v) => v + 1);
    // UI
    deps.setLanguage(profile.ui.language);
    deps.setShowLogs(profile.ui.showLogs);
    deps.setLogTab(profile.ui.logTab);
    // Clear running state
    deps.setWatchRunning(false);
    deps.setConnectStep("");
    deps.setConnectError("");
    // Done
    setTimeout(() => { applyingProfileRef.current = false; }, 0);
  }

  // ── File menu actions ──────────────────────────────────────────────

  async function newProfile() {
    deps.setWatchVars([]);
    deps.setChartVisibleIds({});
    deps.watchHistoryRef.current = {};
    deps.setSelectedWatchId(null);
    deps.setChartVersion((v) => v + 1);
    deps.setCurrentProfilePath(null);
    deps.setCurrentProfileName(deps.t.untitledProfile);
    deps.setProfileDirty(false);
    deps.setConnectStep("");
    deps.setConnectError("");
    deps.setActiveMenu(null);
  }

  async function openProfile() {
    deps.setActiveMenu(null);
    try {
      const selected = await open({
        multiple: false,
        filters: [{ name: "OctoLink Profile", extensions: ["json"] }],
      }) as string | string[] | null;
      const filePath = typeof selected === "string" ? selected : Array.isArray(selected) ? selected[0] : null;
      if (!filePath) return;
      const contents = await readTextFile(filePath);
      const parsed = JSON.parse(contents);
      const profile = validateProfile(parsed);
      applyProfile(profile);
      deps.setCurrentProfilePath(filePath);
      deps.setCurrentProfileName(profile.name);
      deps.addRecentProfile(filePath, profile.name);
      deps.setProfileDirty(false);
      deps.setProfileMessage({ type: "success", text: deps.t.profileLoaded });
    } catch (e) {
      deps.setProfileMessage({ type: "error", text: `${deps.t.profileLoadError}: ${String(e)}` });
    }
  }

  async function saveProfile() {
    if (deps.currentProfilePath) {
      try {
        const profile = buildProfileFromCurrentState();
        await writeTextFile(deps.currentProfilePath, JSON.stringify(profile, null, 2));
        deps.setProfileDirty(false);
        deps.addRecentProfile(deps.currentProfilePath, profile.name);
        deps.setProfileMessage({ type: "success", text: deps.t.profileSaved });
      } catch (e) {
        deps.setProfileMessage({ type: "error", text: String(e) });
      }
    } else {
      await saveProfileAs();
    }
    deps.setActiveMenu(null);
  }

  async function saveProfileAs() {
    deps.setActiveMenu(null);
    try {
      const defaultName = sanitizeFileName(deps.currentProfileName || deps.t.untitledProfile);
      const selectedPath = await save({
        title: "Save OctoLink Profile",
        defaultPath: `${defaultName}.octolink.json`,
        filters: [{ name: "OctoLink Profile", extensions: ["json"] }],
      });
      if (!selectedPath) return;
      const finalPath = ensureProfileExtension(selectedPath);
      const profile = buildProfileFromCurrentState();
      await writeTextFile(finalPath, JSON.stringify(profile, null, 2));
      deps.setCurrentProfilePath(finalPath);
      deps.setCurrentProfileName(profile.name);
      deps.addRecentProfile(finalPath, profile.name);
      deps.setProfileDirty(false);
      deps.setProfileMessage({ type: "success", text: deps.t.profileSaved });
    } catch (e) {
      deps.setProfileMessage({ type: "error", text: String(e) });
    }
  }

  async function exportWatchDataCsv(mode: CsvExportMode = "wide") {
    deps.setActiveMenu(null);
    const csv = buildWatchHistoryCsv(mode);
    if (!csv.trim()) {
      deps.setProfileMessage({ type: "error", text: deps.t.noHistoryToExport });
      return;
    }
    try {
      const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
      const baseName = sanitizeFileName(deps.workspaceName || deps.sessionName || "octolink");
      const defaultName = `${baseName}_${mode}_${ts}.csv`;
      const selectedPath = await save({
        title: deps.language === "zh" ? "导出数据 CSV" : "Export Data CSV",
        defaultPath: defaultName,
        filters: [{ name: "CSV", extensions: ["csv"] }],
      });
      if (!selectedPath) return;
      const finalPath = selectedPath.toLowerCase().endsWith(".csv") ? selectedPath : `${selectedPath}.csv`;
      await writeTextFile(finalPath, csv);
      deps.setProfileMessage({ type: "success", text: deps.t.csvExported });
      deps.pushToast("success", deps.t.csvExported, finalPath);
    } catch (e) {
      deps.setProfileMessage({ type: "error", text: String(e) });
      deps.pushToast("error", deps.language === "zh" ? "CSV 导出失败" : "CSV export failed", String(e));
    }
  }

  return {
    applyingProfileRef,
    buildProfileFromCurrentState,
    buildWatchHistoryCsv,
    applyProfile,
    newProfile,
    openProfile,
    saveProfile,
    saveProfileAs,
    exportWatchDataCsv,
  };
}
