import { useState, useEffect, useRef, useMemo, useCallback } from "react";
import { open, save } from "@tauri-apps/plugin-dialog";
import { getCurrentWindow } from "@tauri-apps/api/window";
import "./App.css";
import { TopBar } from "./components/layout/TopBar";
import { WatchTabPanel } from "./components/watch/WatchTabPanel";

// ── Extracted modules ────────────────────────────────────────────────────────

import { CHART_COLORS, DEFAULT_ELF_PATH, MAX_LOG_LINES, OCD_NOISE_PATTERNS, DEVICE_PROFILES } from "./app/constants";
import { i18n } from "./app/i18n";
import type { I18nDict } from "./app/i18n";
import {
  formatSerialRxForTerminal, formatStreamDisplayValue,
  decodeOctolinkFrames, throttleCrcLog, decodeLineKVPairs, decodeJsonLinesPairs,
  DEFAULT_DECODER_METRICS, type DecoderMetrics,
} from "./app/serialDecoders";
import {
  buildSerialTxBytes, createTerminalLine,
  copySerialTerminalText, saveSerialTerminalText,
  buildDemoSerialEvents, getStreamValueByExpression as getStreamValueByExpr,
  computeStreamLastValue, buildStreamHistoryPatches, estimateStreamHz,
  buildNextStreamVariable, buildClearedStreamMetadata,
} from "./app/serialHandlers";
import {
  getDefaultWidgetSize, clampWidgetLayout,
  createDefaultDashboard, cloneCanvas, getWidgetTitle,
} from "./app/dashboardUtils";
import {
  inferValueTypeFromExpression as inferValueTypeFromExprPure,
  makeWidgetBinding as makeWidgetBindingPure,
  normalizeWidgetBindings as normalizeWidgetBindingsPure,
  getLatestWatchValue as getLatestWatchValuePure,
  makeExpressionDragPayload as makeExpressionDragPayloadPure,
  parseExpressionDragPayload as parseExpressionDragPayloadPure,
  rectsIntersect,
  getWidgetBindingSummary as getWidgetBindingSummaryPure,
  type ExpressionDragPayload,
} from "./app/dashboardBindingHelpers";
import {
  sanitizeFileName, ensureProfileExtension, validateProfile,
  createDefaultWorkspace, coerceLeftTab, parseWatchNumericValue,
  DEFAULT_WORKSPACE_LAYOUT, LAYOUT_PRESETS,
  GROUP_ICONS, groupCommandActions,
} from "./app/workspaceUtils";
import type { LeftWorkbenchTab, WorkspaceLayout, LayoutPreset } from "./app/workspaceUtils";
import {
  isInvalidVariableNode, findNodeById, getVariableNodeSourceKey,
  updateNodeInTree, collectDrawableLeaves,
  inferProjectRootFromSourceKeys, buildSourceFileTree, mergeVariableResults,
  guessValueTypeFromSymbol, getVariableSymbolSourceKey,
  normalizeSourceKey, uniqueSourceKeys, filterVariableTree,
  groupVariableTreeBySource, buildSourceFilesList,
} from "./app/variableUtils";
import type { SymbolCacheFile } from "./app/variableUtils";
import { buildOpenOcdConfig as buildOpenOcdConfigHelper, previewCommand as previewCommandHelper } from "./app/openocdHelpers";
import { computeWatchStats, getWatchGroupName as getWatchGroupNameHelper, buildWatchHistoryCsv as buildWatchHistoryCsvHelper } from "./app/watchHelpers";
import { buildAgentSnapshot as buildAgentSnapshotPure, buildAgentPromptFromSnapshot } from "./app/agentSnapshot";
import type { AgentSnapshot } from "./app/agentSnapshot";
import { isEditableTarget, normalizeKeyCombo, formatShortcut } from "./app/keyboardHelpers";
import { buildCommandActions, type CommandActionsState, type CommandActionsCallbacks } from "./app/commandActions";
import { resolveOfflineGdbPath, resolveOfflineNmPath } from "./app/toolPathHelpers";
import { buildProfileFromParams } from "./app/profileHelpers";
import { buildWorkspaceFromParams, applyWorkspaceToState, type SymbolLoadSource } from "./app/workspaceHelpers";
import { buildSessionFromParams, type OctoLinkSession } from "./app/sessionHelpers";
import { readSymbolCache, writeSymbolCache, getValidSymbolCache, updateSymbolCache } from "./app/symbolCacheHelpers";
import {
  readTextFile, writeTextFile, getFileFingerprint,
  listElfSymbols, offlineGdbListVariables, offlineNmListVariables,
  offlineGdbQueryType, gdbQueryType, gdbListGlobalVariables,
  offlineGdbExpandExpression, gdbExpandExpression,
  getOpenOcdPresets, getOpenOcdStatus, startOpenOcd as startOpenOcdApi, stopOpenOcd as stopOpenOcdApi, killAllOpenOcdProcesses,
  startGdb as startGdbApi, connectGdbToOpenOcd, getGdbStatus, stopGdb as stopGdbApi,
  continueTarget as continueTargetApi, interruptTarget as interruptTargetApi,
  resetHaltTarget as resetHaltTargetApi, resetRunTarget as resetRunTargetApi,
  configureGdbDisplayWatch, pollGdbDisplay, watchPoll,
  writeGdbVariable, evaluateExpression, readMemoryU32, readMemoryBytes,
  monitorMdw, sendGdbMiCommand,
  listSerialPorts, openSerial as openSerialApi, closeSerial as closeSerialApi,
  getSerialStatus, writeSerial,
  getBackendStatus, checkToolchain as checkToolchainApi,
  windowMinimize, windowToggleMaximize, windowClose, safeListen,
} from "./app/tauriApi";

// ── Types (extracted to src/types/) ──────────────────────────────────────────

import type {
  BackendStatus,
  ToolStatus,
  OpenOcdConfig,
  DisplayWatchItem,
  OpenOcdPreset,
  OpenOcdStatus,
  OpenOcdLogEvent,
  GdbStatus,
  GdbLogEvent,
  ConnectGdbResult,
  EvaluateExpressionResult,
  ReadMemoryBytesResult,
  OpenOcdMonitorResult,
  WatchVariable,
  WatchMode,
} from "./types/gdb";
import type {
  StreamDecoderMode,
  LogTab,
  SerialPortInfo,
  SerialStatus,
  SerialRxEvent,
  SerialTerminalLine,
  StreamVariable,
  StreamSamplePoint,
} from "./types/serial";
import type {
  WatchHistoryMap,
  SessionMarker,
  CsvExportMode,
  PlotYScaleMode,
  PlotXMode,
  PlotChannelConfig,
  ClassicPlotSourceMode,
} from "./types/plot";
import type {
  DashboardWidgetType,
  DashboardWidget,
  WidgetBinding,
  DashboardCanvas,
} from "./types/dashboard";
import type {
  OctoLinkWorkspace,
  AppToast,
  OctoLinkProfile,
  RecentProfile,
} from "./types/workspace";
import type {
  ElfSymbol,
  GdbTypeInfo,
  GdbListVariablesResult,
  GdbExpandExpressionResult,
  VariableTreeNode,
} from "./types/symbols";

// ── Extracted components ────────────────────────────────────────────────────

import { setBindingResolver } from "./components/dashboard/widgets";
import { WatchSidebarPanel } from "./components/variables/WatchSidebarPanel";
import type { WatchGroupMode } from "./components/variables/WatchSidebarPanel";
import { VariablesTabPanel } from "./components/variables/VariablesTabPanel";
import { ConsolePanel } from "./components/console/ConsolePanel";
import { WorkspaceRenameModal } from "./components/workspace/WorkspaceRenameModal";
import { DataSourcePanel } from "./components/data/DataSourcePanel";
import { AgentBridgeModal } from "./components/agent/AgentBridgeModal";
import { SettingsModal } from "./components/settings/SettingsModal";
import type { AppLanguage, AppTheme, SettingsTab } from "./components/settings/SettingsModal";
import { DevToolsModal } from "./components/devtools/DevToolsModal";
import { SymbolBrowserModal } from "./components/symbols/SymbolBrowserModal";
import { CommandPaletteModal, type CommandAction } from "./components/command/CommandPaletteModal";
import { DebugSnapshotModal } from "./components/debug/DebugSnapshotModal";
import { DashboardContextMenu } from "./components/dashboard/DashboardContextMenu";
import { MultiSelectionInspector } from "./components/dashboard/MultiSelectionInspector";
import { DashboardCanvasPanel } from "./components/dashboard/DashboardCanvasPanel";
import { WidgetGalleryPanel, WIDGET_CATALOG } from "./components/dashboard/WidgetGalleryPanel";
import { CanvasInfoPanel } from "./components/dashboard/CanvasInfoPanel";
import { WidgetInspectorPanel } from "./components/dashboard/WidgetInspectorPanel";
import { DeviceConnectionPanel } from "./components/device/DeviceConnectionPanel";
import { DeviceToolsPanel } from "./components/device/DeviceToolsPanel";
import { StreamTabPanel } from "./components/stream/StreamTabPanel";
import { ClassicPlotPanel } from "./components/plot/ClassicPlotPanel";
import { WatchQuickBar } from "./components/variables/WatchQuickBar";
import { VariablePickerModal } from "./components/variables/VariablePickerModal";
import { ExpressionDragGhost, PaletteDragGhost } from "./components/ui/DragGhosts";
import { ToastStack } from "./components/ui/ToastStack";

// ── App Component ───────────────────────────────────────────────────────────

function App() {
  // ── Language ──────────────────────────────────────────────────────────────
  const [language, setLanguage] = useState<AppLanguage>(() => {
    return (localStorage.getItem("octolink.language") as AppLanguage) || "zh";
  });
  useEffect(() => { localStorage.setItem("octolink.language", language); }, [language]);

  // ── Theme ──────────────────────────────────────────────────────────────
  const [appTheme, setAppTheme] = useState<AppTheme>(() => {
    const saved = localStorage.getItem("octolink.appTheme");
    return saved === "dark" ? "dark" : "light";
  });
  useEffect(() => {
    localStorage.setItem("octolink.appTheme", appTheme);
    document.documentElement.dataset.theme = appTheme;
    document.body.dataset.theme = appTheme;
  }, [appTheme]);

  const t = i18n[language];

  type TopMenu = "file" | "view" | "variables" | "tools" | "settings" | null;
  const [activeMenu, setActiveMenu] = useState<TopMenu>(null);
  function toggleMenu(menu: TopMenu, e: React.MouseEvent) {
    e.stopPropagation();
    if (menu === "settings") { setSettingsOpen(true); return; }
    setActiveMenu((prev) => (prev === menu ? null : menu));
  }
  useEffect(() => {
    const close = () => setActiveMenu(null);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, []);

  // ── Window controls (custom titlebar) ────────────────────────────────────
  const appWindow = useMemo(() => {
    try {
      return getCurrentWindow();
    } catch (err) {
      console.warn("[window] tauri window api unavailable", err);
      return null;
    }
  }, []);

  const stopWindowButtonEvent = (e: React.SyntheticEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };

  const handleWindowMinimize = useCallback(async () => {
    console.log("[window] minimize clicked");
    try {
      if (!appWindow) throw new Error("tauri window unavailable");
      await appWindow.minimize();
      console.log("[window] minimize ok via js api");
    } catch (err) {
      console.warn("[window] minimize js api failed, fallback to rust", err);
      try {
        await windowMinimize();
        console.log("[window] minimize ok via rust");
      } catch (fallbackErr) {
        console.error("[window] minimize failed", fallbackErr);
      }
    }
  }, [appWindow]);

  const handleWindowMaximize = useCallback(async () => {
    console.log("[window] toggle maximize clicked");
    try {
      if (!appWindow) throw new Error("tauri window unavailable");
      await appWindow.toggleMaximize();
      console.log("[window] toggle maximize ok via js api");
    } catch (err) {
      console.warn("[window] toggle maximize js api failed, fallback to rust", err);
      try {
        await windowToggleMaximize();
        console.log("[window] toggle maximize ok via rust");
      } catch (fallbackErr) {
        console.error("[window] toggle maximize failed", fallbackErr);
      }
    }
  }, [appWindow]);

  const handleWindowClose = useCallback(async () => {
    console.log("[window] close clicked");
    try {
      if (!appWindow) throw new Error("tauri window unavailable");
      await appWindow.close();
      console.log("[window] close ok via js api");
    } catch (err) {
      console.warn("[window] close js api failed, fallback to rust", err);
      try {
        await windowClose();
        console.log("[window] close ok via rust");
      } catch (fallbackErr) {
        console.error("[window] close failed", fallbackErr);
      }
    }
  }, [appWindow]);

  // ── Settings modal ───────────────────────────────────────────────────────
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("general");
  useEffect(() => {
    if (!settingsOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setSettingsOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [settingsOpen]);

  // ── Connect to Device ────────────────────────────────────────────────────
  const [connectLoading, setConnectLoading] = useState(false);
  const [connectStep, setConnectStep] = useState("");
  const [connectError, setConnectError] = useState("");
  const [deviceProfile, setDeviceProfile] = useState(() => localStorage.getItem("octolink.deviceProfile") || "horco_cmsis_dap_wireless");

  // ── Profile state ─────────────────────────────────────────────────────────
  const [currentProfilePath, setCurrentProfilePath] = useState<string | null>(() => localStorage.getItem("octolink.currentProfilePath"));
  const [currentProfileName, setCurrentProfileName] = useState<string>(() => localStorage.getItem("octolink.currentProfileName") ?? "Untitled Profile");
  const [profileDirty, setProfileDirty] = useState(false);
  const [recentProfiles, setRecentProfiles] = useState<RecentProfile[]>(() => {
    try { return JSON.parse(localStorage.getItem("octolink.recentProfiles") || "[]"); } catch { return []; }
  });
  const [profileMessage, setProfileMessage] = useState<{ type: "info" | "error" | "success"; text: string } | null>(null);
  const [disconnectLoading, setDisconnectLoading] = useState(false);
  const applyingProfileRef = useRef(false);
  const applyingWorkspaceRef = useRef(false);
  const workspaceLoadedRef = useRef(false);
  const elfPathRef = useRef("");
  const profileInitializedRef = useRef(false);

  // Auto-dismiss profile messages
  useEffect(() => {
    if (!profileMessage) return;
    const timer = setTimeout(() => setProfileMessage(null), 4000);
    return () => clearTimeout(timer);
  }, [profileMessage]);

  // Persist recent profiles
  useEffect(() => { localStorage.setItem("octolink.recentProfiles", JSON.stringify(recentProfiles)); }, [recentProfiles]);
  useEffect(() => { localStorage.setItem("octolink.currentProfilePath", currentProfilePath ?? ""); }, [currentProfilePath]);
  useEffect(() => { localStorage.setItem("octolink.currentProfileName", currentProfileName); }, [currentProfileName]);

  // ── Profile helpers ─────────────────────────────────────────────────────

  function buildProfileFromCurrentState(name?: string): OctoLinkProfile {
    return buildProfileFromParams({
      name: name ?? currentProfileName,
      elfPath, gdbExePath, toolchainBinDir,
      ocdMode, ocdExePath, ocdScriptsDir, ocdCfgFile, interfaceCfg, targetCfg, adapterSpeed,
      ocdExtraCommands, disableTelnetTcl, deviceProfile,
      watchMode, watchInterval, watchVars,
      plotChannelConfig, chartVisibleIds,
      chartWindowSec, chartYZoom, autoScaleY, plotYScaleMode, plotXMode, plotXZoom,
      language, showLogs, logTab: logTab as "gdb"|"openocd",
    });
  }

  function buildWatchHistoryCsv(mode: CsvExportMode = "wide"): string {
    return buildWatchHistoryCsvHelper({
      watchVars, watchHistory: watchHistoryRef.current,
      streamVariables, streamHistory: streamHistoryRef.current,
      sessionMarkers, mode,
    });
  }

  function applyProfile(profile: OctoLinkProfile) {
    if (workspaceLoadedRef.current || applyingWorkspaceRef.current) return;
    applyingProfileRef.current = true;
    // Paths
    setElfPath(profile.paths.elfPath);
    setGdbExePath(profile.paths.gdbExePath);
    setToolchainBinDir(profile.paths.toolchainBinDir);
    // OpenOCD
    setOcdMode(profile.openocd.mode);
    setOcdExePath(profile.openocd.executablePath);
    setOcdScriptsDir(profile.openocd.scriptsDir);
    setOcdCfgFile(profile.openocd.cfgFile);
    setInterfaceCfg(profile.openocd.interfaceCfg);
    setTargetCfg(profile.openocd.targetCfg);
    setAdapterSpeed(profile.openocd.adapterSpeed);
    setOcdExtraCommands(profile.openocd.extraCommands);
    setDisableTelnetTcl(profile.openocd.disableTelnetTcl);
    setDeviceProfile(profile.openocd.deviceProfile);
    // Watch mode
    setWatchMode(profile.watch.mode);
    setWatchInterval(profile.watch.intervalMs);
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
    setWatchVars(newVars);
    setChartVisibleIds(visible);
    setPlotChannelConfig(channelCfg);
    watchHistoryRef.current = {};
    setSelectedWatchId(newVars.length > 0 ? newVars[0].id : null);
    // Plot
    setChartWindowSec(profile.plot.windowSec);
    setChartYZoom(profile.plot.yZoom);
    setAutoScaleY(profile.plot.autoScaleY);
    setPlotYScaleMode(profile.plot.yScaleMode ?? "stacked");
    setPlotXMode(profile.plot.xMode ?? "auto_fit");
    if (typeof profile.plot.xZoom === "number") setPlotXZoom(profile.plot.xZoom);
    setChartVersion((v) => v + 1);
    // UI
    setLanguage(profile.ui.language);
    setShowLogs(profile.ui.showLogs);
    setLogTab(profile.ui.logTab);
    // Clear running state
    setWatchRunning(false);
    setConnectStep("");
    setConnectError("");
    // Done
    setTimeout(() => { applyingProfileRef.current = false; }, 0);
  }

  // ── File menu actions ──────────────────────────────────────────────────

  function addRecentProfile(path: string, name: string) {
    setRecentProfiles((prev) => {
      const filtered = prev.filter((r) => r.path !== path);
      return [{ path, name, updatedAt: new Date().toISOString() }, ...filtered].slice(0, 5);
    });
  }

  async function newProfile() {
    setWatchVars([]);
    setChartVisibleIds({});
    watchHistoryRef.current = {};
    setSelectedWatchId(null);
    setChartVersion((v) => v + 1);
    setCurrentProfilePath(null);
    setCurrentProfileName(t.untitledProfile);
    setProfileDirty(false);
    setConnectStep("");
    setConnectError("");
    setActiveMenu(null);
  }

  async function openProfile() {
    setActiveMenu(null);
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
      setCurrentProfilePath(filePath);
      setCurrentProfileName(profile.name);
      addRecentProfile(filePath, profile.name);
      setProfileDirty(false);
      setProfileMessage({ type: "success", text: t.profileLoaded });
    } catch (e) {
      setProfileMessage({ type: "error", text: `${t.profileLoadError}: ${String(e)}` });
    }
  }

  async function saveProfile() {
    if (currentProfilePath) {
      try {
        const profile = buildProfileFromCurrentState();
        await writeTextFile(currentProfilePath, JSON.stringify(profile, null, 2));
        setProfileDirty(false);
        addRecentProfile(currentProfilePath, profile.name);
        setProfileMessage({ type: "success", text: t.profileSaved });
      } catch (e) {
        setProfileMessage({ type: "error", text: String(e) });
      }
    } else {
      await saveProfileAs();
    }
    setActiveMenu(null);
  }

  async function saveProfileAs() {
    setActiveMenu(null);
    try {
      const defaultName = sanitizeFileName(currentProfileName || t.untitledProfile);
      const selectedPath = await save({
        title: "Save OctoLink Profile",
        defaultPath: `${defaultName}.octolink.json`,
        filters: [{ name: "OctoLink Profile", extensions: ["json"] }],
      });
      if (!selectedPath) return;
      const finalPath = ensureProfileExtension(selectedPath);
      const profile = buildProfileFromCurrentState();
      await writeTextFile(finalPath, JSON.stringify(profile, null, 2));
      setCurrentProfilePath(finalPath);
      setCurrentProfileName(profile.name);
      addRecentProfile(finalPath, profile.name);
      setProfileDirty(false);
      setProfileMessage({ type: "success", text: t.profileSaved });
    } catch (e) {
      setProfileMessage({ type: "error", text: String(e) });
    }
  }

  async function exportWatchDataCsv(mode: CsvExportMode = "wide") {
    setActiveMenu(null);
    const csv = buildWatchHistoryCsv(mode);
    if (!csv.trim()) {
      setProfileMessage({ type: "error", text: t.noHistoryToExport });
      return;
    }
    try {
      const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
      const baseName = sanitizeFileName(workspaceName || sessionName || "octolink");
      const defaultName = `${baseName}_${mode}_${ts}.csv`;
      const selectedPath = await save({
        title: language === "zh" ? "导出数据 CSV" : "Export Data CSV",
        defaultPath: defaultName,
        filters: [{ name: "CSV", extensions: ["csv"] }],
      });
      if (!selectedPath) return;
      const finalPath = selectedPath.toLowerCase().endsWith(".csv") ? selectedPath : `${selectedPath}.csv`;
      await writeTextFile(finalPath, csv);
      setProfileMessage({ type: "success", text: t.csvExported });
      pushToast("success", t.csvExported, finalPath);
    } catch (e) {
      setProfileMessage({ type: "error", text: String(e) });
      pushToast("error", language === "zh" ? "CSV 导出失败" : "CSV export failed", String(e));
    }
  }

  // ── Chart zoom ───────────────────────────────────────────────────────────
  const [chartYZoom, setChartYZoom] = useState(1);
  const [plotYScaleMode, setPlotYScaleMode] = useState<PlotYScaleMode>(() => {
    return (localStorage.getItem("octolink.plotYScaleMode") as PlotYScaleMode) || "stacked";
  });
  useEffect(() => { localStorage.setItem("octolink.plotYScaleMode", plotYScaleMode); }, [plotYScaleMode]);
  const [plotXMode, setPlotXMode] = useState<PlotXMode>(() => {
    return (localStorage.getItem("octolink.plotXMode") as PlotXMode) || "auto_fit";
  });
  useEffect(() => { localStorage.setItem("octolink.plotXMode", plotXMode); }, [plotXMode]);
  const [plotXZoom, setPlotXZoom] = useState(() => {
    const saved = localStorage.getItem("octolink.plotXZoom");
    return saved ? Math.max(0.2, Math.min(10, Number(saved) || 1)) : 1;
  });
  useEffect(() => { localStorage.setItem("octolink.plotXZoom", String(plotXZoom)); }, [plotXZoom]);
  const [plotXPan, setPlotXPan] = useState(1); // kept for compat, not used in UI

  // ── Classic Plot Source Mode ─────────────────────────────────────────────
  const [classicPlotSourceMode, setClassicPlotSourceMode] = useState<ClassicPlotSourceMode>(() => {
    const saved = localStorage.getItem("octolink.classicPlotSourceMode");
    return saved === "stream" || saved === "mixed" ? saved : "gdb";
  });
  useEffect(() => { localStorage.setItem("octolink.classicPlotSourceMode", classicPlotSourceMode); }, [classicPlotSourceMode]);

  // ── Cursor measurement (PID tuning) ─────────────────────────────────────
  const [cursorA, setCursorA] = useState<{ t: number; y: number } | null>(null);
  const [cursorB, setCursorB] = useState<{ t: number; y: number } | null>(null);
  const [cursorPhase, setCursorPhase] = useState<"none" | "a" | "b">("none");
  const [freezeViewport, setFreezeViewport] = useState(false);

  // ── Toast notification system ────────────────────────────────────────────
  const [toasts, setToasts] = useState<AppToast[]>([]);
  const toastCounterRef = useRef(0);
  function pushToast(type: AppToast["type"], title: string, message?: string, timeoutMs?: number) {
    const id = `toast-${++toastCounterRef.current}-${Date.now()}`;
    const defaults: Record<AppToast["type"], number> = { info: 4500, success: 4000, warning: 6000, error: 8000 };
    const toast: AppToast = { id, type, title, message, createdAt: Date.now(), timeoutMs: timeoutMs ?? defaults[type] };
    setToasts((prev) => [...prev.slice(-3), toast]);
    setTimeout(() => dismissToast(id), toast.timeoutMs);
    return id;
  }
  function dismissToast(id: string) { setToasts((prev) => prev.filter((t) => t.id !== id)); }

  // ── Developer Tools modal ────────────────────────────────────────────────
  const [devToolsOpen, setDevToolsOpen] = useState(false);
  useEffect(() => {
    if (!devToolsOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setDevToolsOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [devToolsOpen]);

  // ── Toolchain paths ──────────────────────────────────────────────────────
  const [gdbExePath, setGdbExePath] = useState(() => localStorage.getItem("octolink.gdbExePath") || "arm-none-eabi-gdb");
  const [toolchainBinDir, setToolchainBinDir] = useState(() => localStorage.getItem("octolink.toolchainBinDir") || "");
  useEffect(() => { localStorage.setItem("octolink.gdbExePath", gdbExePath); }, [gdbExePath]);
  useEffect(() => { localStorage.setItem("octolink.toolchainBinDir", toolchainBinDir); }, [toolchainBinDir]);
  useEffect(() => { localStorage.setItem("octolink.deviceProfile", deviceProfile); }, [deviceProfile]);

  // ── Offline toolchain path resolution ──────────────────────────────
  // (isExplicitToolPath, joinToolPath, platformExeName, resolveOfflineGdbPath, resolveOfflineNmPath extracted to src/app/toolPathHelpers.ts)

  // ── File picker helpers ──────────────────────────────────────────────────
  async function pickFile(setter: (v: string) => void, filters?: { name: string; extensions: string[] }[]) {
    try {
      const result = await open({ multiple: false, filters }) as string | string[] | null;
      if (typeof result === "string") setter(result);
      else if (Array.isArray(result) && result.length > 0) setter(result[0]);
    } catch { /* user cancelled */ }
  }
  async function pickDirectory(setter: (v: string) => void) {
    try {
      const result = await open({ directory: true }) as string | null;
      if (typeof result === "string") setter(result);
    } catch { /* user cancelled */ }
  }

  // ── OpenOCD config ──────────────────────────────────────────────────────
  const [ocdMode, setOcdMode] = useState<"custom" | "split">(() => {
    return (localStorage.getItem("octolink.ocdMode") as "custom" | "split") || "custom";
  });
  const [ocdExePath, setOcdExePath] = useState(() => {
    return localStorage.getItem("octolink.ocdExePath") || String.raw`D:\application_restore\openocd\openocd-20260302\OpenOCD-20260302-0.12.0\bin\openocd.exe`;
  });
  const [ocdScriptsDir, setOcdScriptsDir] = useState(() => {
    return localStorage.getItem("octolink.ocdScriptsDir") || String.raw`D:\application_restore\openocd\openocd-20260302\OpenOCD-20260302-0.12.0\share\openocd\scripts`;
  });
  const [ocdCfgFile, setOcdCfgFile] = useState(() => {
    return localStorage.getItem("octolink.ocdCfgFile") || String.raw`D:\User\Project\CLION+CUBEMX\cfj\rm_dap_wireless.cfg`;
  });
  const [ocdExtraCommands, setOcdExtraCommands] = useState("");
  const [disableTelnetTcl, setDisableTelnetTcl] = useState(true);
  useEffect(() => { localStorage.setItem("octolink.ocdExePath", ocdExePath); }, [ocdExePath]);
  useEffect(() => { localStorage.setItem("octolink.ocdScriptsDir", ocdScriptsDir); }, [ocdScriptsDir]);
  useEffect(() => { localStorage.setItem("octolink.ocdCfgFile", ocdCfgFile); }, [ocdCfgFile]);
  useEffect(() => { localStorage.setItem("octolink.ocdMode", ocdMode); }, [ocdMode]);
  const [interfaceCfg, setInterfaceCfg] = useState("cmsis-dap.cfg");
  const [targetCfg, setTargetCfg] = useState("stm32h7x.cfg");
  const [adapterSpeed, setAdapterSpeed] = useState("10000");
  const [, setPresets] = useState<OpenOcdPreset[]>([]);

  // ── OpenOCD state ───────────────────────────────────────────────────────
  const [ocdStatus, setOcdStatus] = useState<OpenOcdStatus>({
    running: false, pid: null,
    gdb_port_occupied: false, telnet_port_occupied: false, tcl_port_occupied: false,
    gdb_server_ready: false, telnet_server_ready: false, tcl_server_ready: false,
    target_ready: false, target_info: null, last_error: null, last_exit_code: null,
    message: "OpenOCD is not running",
  });
  const [ocdLoading, setOcdLoading] = useState(false);
  const [ocdError, setOcdError] = useState("");
  const [ocdLogs, setOcdLogs] = useState<string[]>([]);
  const ocdLogEndRef = useRef<HTMLDivElement>(null);

  // ── GDB state ───────────────────────────────────────────────────────────
  const [elfPath, setElfPath] = useState(() => {
    return localStorage.getItem("octolink.elfPath") ?? DEFAULT_ELF_PATH;
  });
  useEffect(() => { elfPathRef.current = elfPath; }, [elfPath]);
  const [gdbStatus, setGdbStatus] = useState<GdbStatus>({
    running: false, pid: null, elf_path: null,
    connected_to_target: false, target_state: "unknown",
    last_stop_reason: null, last_exit_code: null,
    message: "GDB is not running",
  });
  const [gdbLoading, setGdbLoading] = useState(false);
  const [gdbError, setGdbError] = useState("");
  const [gdbLogs, setGdbLogs] = useState<string[]>([]);
  const gdbLogEndRef = useRef<HTMLDivElement>(null);

  // ── Watch state ─────────────────────────────────────────────────────────
  const [watchVars, setWatchVars] = useState<WatchVariable[]>([]);
  const [watchWriteDrafts, setWatchWriteDrafts] = useState<Record<string, string>>({});
  const [watchWriteStatus, setWatchWriteStatus] = useState<Record<string, { state: "writing" | "ok" | "error"; message: string }>>({});
  const [watchInput, setWatchInput] = useState("uwTick");
  const [valueType, setValueType] = useState<WatchVariable["value_type"] | "auto">("auto");
  const [watchRunning, setWatchRunning] = useState(false);
  const [watchInterval, setWatchInterval] = useState(500);
  const [watchError, setWatchError] = useState("");
  const [watchMode, setWatchMode] = useState<WatchMode>("gdb_display_poll");
  const [watchPollInfo, setWatchPollInfo] = useState<{
    targetBefore: string; targetAfter: string; resumed: boolean;
    warning: string | null; error: string | null; steps: string[];
  } | null>(null);
  const [lastPollStatus, setLastPollStatus] = useState("");
  const [lastPollElapsed, setLastPollElapsed] = useState<number | null>(null);
  const pollingRef = useRef(false);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const displayMapRef = useRef<DisplayWatchItem[]>([]);

  // ── Watch filter state ───────────────────────────────────────────────────
  const [watchFilter, setWatchFilter] = useState("");

  // ── Symbol Browser state ─────────────────────────────────────────────────
  const [symbolBrowserOpen, setSymbolBrowserOpen] = useState(false);
  const [symbols, setSymbols] = useState<ElfSymbol[]>([]);
  const [symbolsLoading, setSymbolsLoading] = useState(false);
  const [symbolsError, setSymbolsError] = useState("");
  const [symbolSearch, setSymbolSearch] = useState("");
  const [includeFunctions, setIncludeFunctions] = useState(false);
  const [symbolTypeFilter, setSymbolTypeFilter] = useState<"all" | "variables" | "functions">("variables");
  const [symbolTypeCache, setSymbolTypeCache] = useState<Record<string, GdbTypeInfo>>({});
  const [symbolTypeLoading, setSymbolTypeLoading] = useState<Record<string, boolean>>({});
  const [recentWatchExpressions, setRecentWatchExpressions] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem("octolink.recentWatchExpressions") || "[]"); } catch { return []; }
  });
  useEffect(() => { localStorage.setItem("octolink.recentWatchExpressions", JSON.stringify(recentWatchExpressions)); }, [recentWatchExpressions]);

  const [recentAddedExpressions, setRecentAddedExpressions] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem("octolink.recentAddedExpressions") || "[]"); } catch { return []; }
  });
  useEffect(() => { localStorage.setItem("octolink.recentAddedExpressions", JSON.stringify(recentAddedExpressions)); }, [recentAddedExpressions]);

  function addToRecentAdded(expr: string) {
    setRecentAddedExpressions((prev) => {
      const filtered = prev.filter((e) => e !== expr);
      return [expr, ...filtered].slice(0, 20);
    });
  }

  // ── Dashboard Canvas state ─────────────────────────────────────────────
  const [dashboardMode, setDashboardMode] = useState<"classic" | "dashboard">(() => {
    const saved = localStorage.getItem("octolink.dashboardMode");
    return saved === "classic" || saved === "dashboard" ? saved : "dashboard";
  });
  useEffect(() => { localStorage.setItem("octolink.dashboardMode", dashboardMode); }, [dashboardMode]);
  const [dashboardCanvas, setDashboardCanvas] = useState<DashboardCanvas>(() => createDefaultDashboard());
  const [selectedWidgetId, setSelectedWidgetId] = useState<string | null>(null);
  const [currentDashboardPath, setCurrentDashboardPath] = useState<string | null>(null);
  const [dashboardDirty, setDashboardDirty] = useState(false);

  // ── Workspace state ────────────────────────────────────────────────────
  const [workspaceName, setWorkspaceName] = useState(() => localStorage.getItem("octolink.workspaceName") || "Untitled Workspace");
  useEffect(() => { localStorage.setItem("octolink.workspaceName", workspaceName); }, [workspaceName]);
  const [currentWorkspacePath, setCurrentWorkspacePath] = useState<string|null>(() => localStorage.getItem("octolink.currentWorkspacePath") || null);
  const [workspaceDirty, setWorkspaceDirty] = useState(false);
  const [recentWorkspaces, setRecentWorkspaces] = useState<Array<{path:string;name:string;updatedAt:string}>>(() => { try { return JSON.parse(localStorage.getItem("octolink.recentWorkspaces")||"[]"); } catch { return []; } });
  function buildWorkspaceFromState(): OctoLinkWorkspace {
    return buildWorkspaceFromParams({
      name: workspaceName,
      elfPath, gdbExePath, toolchainBinDir,
      ocdExePath, ocdScriptsDir,
      ocdMode, ocdCfgFile, interfaceCfg, targetCfg, adapterSpeed,
      ocdExtraCommands, disableTelnetTcl, deviceProfile,
      watchMode, watchInterval, watchVars,
      chartVisibleIds, plotChannelConfig,
      chartWindowSec, chartYZoom, autoScaleY, plotYScaleMode, plotXMode, plotXZoom, plotXPan,
      dashboardCanvas,
      serialPortName, serialBaudRate, serialDataBits, serialStopBits, serialParity, serialFlowControl,
      serialDecoderMode, serialTerminalViewMode, serialAppendNewline,
      streamLatest: streamLatestRef.current,
      symbolLoadSource, symbolLoadMessage, symbolCacheStats,
      symbolCacheVariables: symbolCacheRef.current?.variables,
      symbolCacheSourceFiles: symbolCacheRef.current?.sourceFiles,
      symbolCacheTypeInfo: symbolCacheRef.current?.typeInfoByExpression,
      symbolCacheExpanded: symbolCacheRef.current?.expandedByExpression,
      selectedSourceFile, variableSearch, expandedVariableIds, selectedVariableNodeId,
      collapsedVariableFileGroups, collapsedSourceDirs,
      symbolSearch, includeFunctions, symbolTypeFilter,
      recentWatchExpressions, recentAddedExpressions,
      language, showLogs, logTab, activeLeftTab, dashboardMode, workspaceLayout,
    });
  }
  async function writeWorkspaceToPath(path:string,ws:OctoLinkWorkspace){await writeTextFile(path,JSON.stringify(ws,null,2));setWorkspaceDirty(false);addRecentWorkspace(path,ws.name);}
  async function saveWorkspace(){if(!currentWorkspacePath){await saveWorkspaceAs();return;}const ws=buildWorkspaceFromState();await writeWorkspaceToPath(currentWorkspacePath,ws);setProfileMessage({type:"success",text:language==="zh"?"工作区已保存":"Workspace saved"});pushToast("success",language==="zh"?"工作区已保存":"Workspace saved",ws.name);}
  async function saveWorkspaceAs(){try{const ws=buildWorkspaceFromState();const dn=`${sanitizeFileName(ws.name)}.octolink.json`;const sp=await save({title:language==="zh"?"工作区另存为":"Save Workspace As",defaultPath:dn,filters:[{name:"OctoLink Workspace",extensions:["octolink.json"]}]})as string|null;if(!sp)return;await writeWorkspaceToPath(sp,ws);setCurrentWorkspacePath(sp);localStorage.setItem("octolink.currentWorkspacePath",sp);setProfileMessage({type:"success",text:language==="zh"?"工作区已保存":"Workspace saved"});}catch(e){setProfileMessage({type:"error",text:String(e)});}}
  async function openWorkspace() {
    try {
      const sp = await open({ title: language === "zh" ? "打开工作区" : "Open Workspace", filters: [{ name: "OctoLink Workspace", extensions: ["octolink.json", "json"] }] }) as string | null;
      if (!sp) return;
      const text = await readTextFile(sp);
      const parsed = JSON.parse(text);
      if (parsed?.kind === "octolink.workspace") {
        applyingWorkspaceRef.current = true;
        const ws = parsed as OctoLinkWorkspace;
        applyWorkspaceToState(ws, {
          setWorkspaceName, setElfPath, setGdbExePath, setToolchainBinDir,
          setOcdExePath, setOcdScriptsDir, setOcdMode, setOcdCfgFile,
          setInterfaceCfg, setTargetCfg, setAdapterSpeed, setOcdExtraCommands,
          setDisableTelnetTcl, setDeviceProfile,
          setWatchMode, setWatchInterval, setWatchVars, setChartVisibleIds, setPlotChannelConfig,
          setChartWindowSec, setChartYZoom, setAutoScaleY, setPlotYScaleMode,
          setPlotXMode, setPlotXZoom, setPlotXPan, setChartVersion,
          setDashboardCanvas,
          setSerialPortName, setSerialBaudRate, setSerialDataBits, setSerialStopBits,
          setSerialParity, setSerialFlowControl, setSerialDecoderMode,
          setSerialTerminalViewMode, setSerialAppendNewline,
          setStreamVariables, setStreamLatestRef: (v) => { streamLatestRef.current = v; },
          setSymbolLoadSource, setSymbolLoadMessage, setSymbolCacheStats,
          setSymbolCacheRef: (v) => { symbolCacheRef.current = v; },
          setSymbolTypeCache,
          resetVariablePickerViewState, setExpandedVariableIds, setSelectedVariableNodeId,
          setSymbolSearch, setIncludeFunctions, setSymbolTypeFilter,
          setRecentWatchExpressions, setRecentAddedExpressions,
          setLanguage, setShowLogs, setLogTab, setActiveLeftTab, setDashboardMode, setWorkspaceLayout,
        });
        setDashboardUndoStack([]); setDashboardRedoStack([]);
        setCurrentWorkspacePath(sp);
        localStorage.setItem("octolink.currentWorkspacePath", sp);
        setWorkspaceDirty(false);
        setSelectedWidgetId(null); setSelectedWidgetIds([]);
        addRecentWorkspace(sp, ws.name || "Imported");
        workspaceLoadedRef.current = true;
        applyingWorkspaceRef.current = false;
        setProfileMessage({ type: "success", text: language === "zh" ? "工作区已加载" : "Workspace loaded" });
        pushToast("success", language === "zh" ? "工作区已加载" : "Workspace loaded", ws.name || "");
      } else if (parsed?.kind === "octolink.dashboard") {
        setDashboardCanvas(parsed as DashboardCanvas);
        setWorkspaceDirty(true);
        setProfileMessage({ type: "info", text: language === "zh" ? "已导入旧仪表盘，请另存为工作区" : "Legacy dashboard imported. Save as Workspace." });
      } else {
        setProfileMessage({ type: "error", text: "Unknown file format" });
      }
    } catch (e) { setProfileMessage({ type: "error", text: String(e) }); }
  }
  function newWorkspace(){const ws=createDefaultWorkspace();setWorkspaceName(ws.name);setCurrentWorkspacePath(null);localStorage.removeItem("octolink.currentWorkspacePath");localStorage.removeItem("octolink.lastWorkspaceSnapshot");workspaceLoadedRef.current=false;setWorkspaceDirty(false);setElfPath("");setGdbExePath("");setToolchainBinDir("");setOcdExePath("");setOcdScriptsDir("");setOcdMode("split");setWatchVars([]);watchHistoryRef.current={};setChartVersion(v=>v+1);setDashboardCanvas(createDefaultDashboard());setDashboardUndoStack([]);setDashboardRedoStack([]);setSelectedWidgetId(null);setSelectedWidgetIds([]);}
  function addRecentWorkspace(path:string,name:string){const rw={path,name,updatedAt:new Date().toISOString()};setRecentWorkspaces(prev=>{const filtered=prev.filter(r=>r.path!==path);const next=[rw,...filtered].slice(0,10);localStorage.setItem("octolink.recentWorkspaces",JSON.stringify(next));return next;});}

  // ── Workspace rename ────────────────────────────────────────────────
  const [workspaceRenameOpen, setWorkspaceRenameOpen] = useState(false);
  const [workspaceRenameDraft, setWorkspaceRenameDraft] = useState("");
  function openRenameWorkspaceDialog() { setWorkspaceRenameDraft(workspaceName || ""); setWorkspaceRenameOpen(true); }
  useEffect(() => {
    if (!workspaceRenameOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setWorkspaceRenameOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [workspaceRenameOpen]);
  function applyWorkspaceRename() {
    const name = workspaceRenameDraft.trim();
    if (!name) { setProfileMessage({ type: "error", text: language === "zh" ? "工作区名称不能为空" : "Workspace name cannot be empty" }); return; }
    setWorkspaceName(name);
    localStorage.setItem("octolink.workspaceName", name);
    setWorkspaceDirty(true);
    if (currentWorkspacePath) addRecentWorkspace(currentWorkspacePath, name);
    setWorkspaceRenameOpen(false);
    setProfileMessage({ type: "success", text: language === "zh" ? "工作区已重命名" : "Workspace renamed" });
  }

  const watchVarsRef=useRef(watchVars);useEffect(()=>{watchVarsRef.current=watchVars;},[watchVars]);

  // ── Config cache: auto-save workspace snapshot to localStorage ──

  // ── Startup bootstrap: workspace file > snapshot > profile ──────────────
  const getWsRestoreCbs = useCallback(() => ({
    setWorkspaceName, setElfPath, setGdbExePath, setToolchainBinDir,
    setOcdExePath, setOcdScriptsDir, setOcdMode, setOcdCfgFile,
    setInterfaceCfg, setTargetCfg, setAdapterSpeed, setOcdExtraCommands,
    setDisableTelnetTcl, setDeviceProfile,
    setWatchMode, setWatchInterval, setWatchVars, setChartVisibleIds, setPlotChannelConfig,
    setChartWindowSec, setChartYZoom, setAutoScaleY, setPlotYScaleMode,
    setPlotXMode, setPlotXZoom, setPlotXPan, setChartVersion,
    setDashboardCanvas,
    setSerialPortName, setSerialBaudRate, setSerialDataBits, setSerialStopBits,
    setSerialParity, setSerialFlowControl, setSerialDecoderMode,
    setSerialTerminalViewMode, setSerialAppendNewline,
    setStreamVariables, setStreamLatestRef: (v: Record<string, StreamVariable>) => { streamLatestRef.current = v; },
    setSymbolLoadSource, setSymbolLoadMessage, setSymbolCacheStats,
    setSymbolCacheRef: (v: any) => { symbolCacheRef.current = v; },
    setSymbolTypeCache,
    resetVariablePickerViewState, setExpandedVariableIds, setSelectedVariableNodeId,
    setSymbolSearch, setIncludeFunctions, setSymbolTypeFilter,
    setRecentWatchExpressions, setRecentAddedExpressions,
    setLanguage, setShowLogs, setLogTab, setActiveLeftTab, setDashboardMode, setWorkspaceLayout,
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), []);

  useEffect(() => {
    void (async () => {
      // 1. Try loading the last workspace file
      const savedPath = localStorage.getItem("octolink.currentWorkspacePath");
      if (savedPath) {
        try {
          const contents = await readTextFile(savedPath);
          const parsed = JSON.parse(contents);
          if (parsed?.kind === "octolink.workspace") {
            const ws = parsed as OctoLinkWorkspace;
            applyingWorkspaceRef.current = true;
            applyWorkspaceToState(ws, getWsRestoreCbs());
            workspaceLoadedRef.current = true;
            applyingWorkspaceRef.current = false;
            setWorkspaceDirty(false);
            setProfileMessage({ type: "success", text: language === "zh" ? `已自动加载工作区：${ws.name || savedPath}` : `Loaded workspace: ${ws.name || savedPath}` });
            return;
          }
        } catch (e) {
          console.warn("[workspace startup] failed to load workspace file", savedPath, e);
          localStorage.removeItem("octolink.currentWorkspacePath");
        }
      }

      // 2. Fallback: try the localStorage snapshot
      try {
        const raw = localStorage.getItem("octolink.lastWorkspaceSnapshot");
        if (!raw) return;
        const { ws } = JSON.parse(raw) as { ws: OctoLinkWorkspace; path: string | null; updatedAt: string };
        if (!ws || ws.kind !== "octolink.workspace") return;
        applyingWorkspaceRef.current = true;
        applyWorkspaceToState(ws, getWsRestoreCbs());
        workspaceLoadedRef.current = true;
        applyingWorkspaceRef.current = false;
        setProfileMessage({ type: "info", text: t.restoreWorkspaceCache });
      } catch {}
    })();
  }, []); // only on mount

  // ── Left Tab Rail ─────────────────────────────────────────────────────
  const [activeLeftTab, setActiveLeftTab] = useState<LeftWorkbenchTab>(() => coerceLeftTab(localStorage.getItem("octolink.activeLeftTab")));
  useEffect(() => { localStorage.setItem("octolink.activeLeftTab", activeLeftTab); }, [activeLeftTab]);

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

  // ── Undo/Redo ─────────────────────────────────────────────────────────
  const dashboardCanvasRef = useRef(dashboardCanvas);
  useEffect(() => { dashboardCanvasRef.current = dashboardCanvas; }, [dashboardCanvas]);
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
  function commitUpdateWidgetLayout(id: string, patch: Partial<{x:number;y:number;w:number;h:number}>) { const cols = dashboardCanvasRef.current?.layout.cols || 12; commitCanvasChange(prev => ({ ...prev, updatedAt: new Date().toISOString(), widgets: prev.widgets.map(w => w.id !== id ? w : { ...w, layout: clampWidgetLayout({ ...w.layout, ...patch }, w.type, cols) }) })); }

  // ── Widget Clipboard ───────────────────────────────────────────────────
  const [widgetClipboard, setWidgetClipboard] = useState<DashboardWidget[]>([]);
  function copySelectedWidgets() { const ws = dashboardCanvas.widgets.filter(w => selectedWidgetIds.includes(w.id)); if (ws.length === 0) return; setWidgetClipboard(ws.map(w => cloneCanvas(w as unknown as DashboardCanvas) as unknown as DashboardWidget)); try { navigator.clipboard.writeText(JSON.stringify({ kind: "octolink.widgets", schemaVersion: 1, widgets: ws }, null, 2)); } catch {} setProfileMessage({ type: "success", text: language === "zh" ? `已复制 ${ws.length} 个组件` : `Copied ${ws.length} widgets` }); }
  function pasteWidgets() { const src = widgetClipboard; if (src.length === 0) return; const newIds: string[] = []; commitCanvasChange(prev => { const nw = { ...prev, updatedAt: new Date().toISOString(), widgets: [...prev.widgets] }; src.forEach(w => { const nid = `${w.type}-${Date.now()}-${Math.random().toString(36).slice(2,6)}`; newIds.push(nid); nw.widgets.push({ ...w, id: nid, title: `${w.title}`, layout: { x: w.layout.x + 1, y: w.layout.y + 1, w: w.layout.w, h: w.layout.h } }); }); return nw; }); setMultiWidgetSelection(newIds); }

  // ── Widget drag/resize ─────────────────────────────────────────────────
  const dashboardGridRef = useRef<HTMLDivElement>(null);
  const widgetDragRef = useRef<{ mode: "move" | "resize"; widgetId: string; startClientX: number; startClientY: number; startLayout: { x: number; y: number; w: number; h: number } } | null>(null);
  const [draggingWidgetId, setDraggingWidgetId] = useState<string | null>(null);

  // ── Multi-select & marquee ────────────────────────────────────────────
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

  // ── Context menu ─────────────────────────────────────────────────────
  type DashboardContextMenuKind = "canvas" | "widget" | "selection";
  const [dashboardContextMenu, setDashboardContextMenu] = useState<{ kind: DashboardContextMenuKind; x: number; y: number; widgetId?: string } | null>(null);
  function openContextMenu(e: React.MouseEvent, _kind: DashboardContextMenuKind, widgetId?: string) { e.preventDefault(); e.stopPropagation(); if (widgetId && !selectedWidgetIds.includes(widgetId)) setSingleWidgetSelection(widgetId); setDashboardContextMenu({ kind: widgetId ? (selectedWidgetIds.length > 1 ? "selection" : "widget") : (selectedWidgetIds.length > 1 ? "selection" : "canvas"), x: e.clientX, y: e.clientY, widgetId }); }
  function closeContextMenu() { setDashboardContextMenu(null); }
  function onDashboardWidgetContext(e: React.MouseEvent, widgetId: string) { openContextMenu(e, "widget", widgetId); }
  function onCanvasContext(e: React.MouseEvent) { openContextMenu(e, "canvas"); }
  useEffect(() => { const h = () => closeContextMenu(); window.addEventListener("scroll", h, true); window.addEventListener("keydown", (ev) => { if (ev.key === "Escape") { closeContextMenu(); if (!dashboardContextMenu) clearWidgetSelection(); } }); return () => { window.removeEventListener("scroll", h, true); }; }, [dashboardContextMenu]);

  // ── Arrange helpers ──────────────────────────────────────────────────
  function alignSelected(mode: string) {
    if (selectedWidgetIds.length < 2) return;
    const ws = dashboardCanvas.widgets.filter(w => selectedWidgetIds.includes(w.id));
    if (mode === "left") { const mx = Math.min(...ws.map(w => w.layout.x)); ws.forEach(w => updateWidgetLayout(w.id, { x: mx })); }
    else if (mode === "top") { const my = Math.min(...ws.map(w => w.layout.y)); ws.forEach(w => updateWidgetLayout(w.id, { y: my })); }
    else if (mode === "right") { ws.forEach(w => updateWidgetLayout(w.id, { x: Math.max(...ws.map(x => x.layout.x + x.layout.w)) - w.layout.w })); }
    else if (mode === "bottom") { ws.forEach(w => updateWidgetLayout(w.id, { y: Math.max(...ws.map(x => x.layout.y + x.layout.h)) - w.layout.h })); }
  }
  function equalizeSelected(mode: string) {
    if (selectedWidgetIds.length < 2 || !selectedWidgetId) return;
    const pw = dashboardCanvas.widgets.find(w => w.id === selectedWidgetId); if (!pw) return;
    dashboardCanvas.widgets.filter(w => selectedWidgetIds.includes(w.id)).forEach(w => { if (mode === "width") updateWidgetLayout(w.id, { w: pw.layout.w }); else if (mode === "height") updateWidgetLayout(w.id, { h: pw.layout.h }); else if (mode === "both") updateWidgetLayout(w.id, { w: pw.layout.w, h: pw.layout.h }); });
  }
  function distributeSelected(axis: string) {
    const ws = dashboardCanvas.widgets.filter(w => selectedWidgetIds.includes(w.id)); if (ws.length < 3) return;
    if (axis === "horizontal") { ws.sort((a, b) => a.layout.x - b.layout.x); const first = ws[0], last = ws[ws.length - 1]; const span = last.layout.x - (first.layout.x + first.layout.w); const step = span / (ws.length - 1); for (let i = 1; i < ws.length - 1; i++) updateWidgetLayout(ws[i].id, { x: Math.round(first.layout.x + first.layout.w + step * i) }); }
    else { ws.sort((a, b) => a.layout.y - b.layout.y); const first = ws[0], last = ws[ws.length - 1]; const span = last.layout.y - (first.layout.y + first.layout.h); const step = span / (ws.length - 1); for (let i = 1; i < ws.length - 1; i++) updateWidgetLayout(ws[i].id, { y: Math.round(first.layout.y + first.layout.h + step * i) }); }
  }
  function tidyArrangeSelected() {
    const ws = dashboardCanvas.widgets.filter(w => selectedWidgetIds.includes(w.id)); if (ws.length === 0) return;
    const cols = dashboardCanvas.layout.cols || 12; ws.sort((a, b) => a.layout.y - b.layout.y || a.layout.x - b.layout.x);
    const minX = Math.min(...ws.map(w => w.layout.x)); let cx = minX, cy = Math.min(...ws.map(w => w.layout.y)); let rowH = 0;
    ws.forEach(w => { if (cx + w.layout.w > cols) { cx = minX; cy += rowH + 1; rowH = 0; } updateWidgetLayout(w.id, { x: cx, y: cy }); cx += w.layout.w + 1; rowH = Math.max(rowH, w.layout.h); });
  }
  function deleteSelectedWidgets() { selectedWidgetIds.forEach(id => deleteDashboardWidget(id)); clearWidgetSelection(); }
  function duplicateSelectedWidgets() { const ws = dashboardCanvas.widgets.filter(w => selectedWidgetIds.includes(w.id)); const newIds: string[] = []; ws.forEach(w => { const nid = `${w.type}-${Date.now()}-${Math.random().toString(36).slice(2,6)}`; const copy: DashboardWidget = { ...w, id: nid, title: `${w.title} (copy)`, layout: { ...w.layout, x: w.layout.x + 1, y: w.layout.y + 1 } }; newIds.push(nid); setDashboardCanvas(prev => ({ ...prev, updatedAt: new Date().toISOString(), widgets: [...prev.widgets, copy] })); }); setMultiWidgetSelection(newIds); }

  // ── Palette pointer drag ──────────────────────────────────────────────
  const [paletteDrag, setPaletteDrag] = useState<{ type: DashboardWidgetType; startX: number; startY: number; x: number; y: number; active: boolean } | null>(null);
  const [paletteDropPreview, setPaletteDropPreview] = useState<{ type: DashboardWidgetType; x: number; y: number; w: number; h: number } | null>(null);
  const paletteDragRef = useRef<{ type: DashboardWidgetType; startX: number; startY: number; x: number; y: number; active: boolean } | null>(null);
  const paletteDropPreviewRef = useRef<{ type: DashboardWidgetType; x: number; y: number; w: number; h: number } | null>(null);

  // ── Expression pointer drag ────────────────────────────────────────────
  const [expressionDrag, setExpressionDrag] = useState<{ payload: { expression: string; valueType?: WatchVariable["value_type"]; source: string; label?: string; typeName?: string|null; shape?: number[] }; startX: number; startY: number; x: number; y: number; active: boolean } | null>(null);
  const exprDragRef = useRef<typeof expressionDrag>(null);
  function beginExpressionPointerDrag(e: React.PointerEvent, payload: {expression:string;valueType?:WatchVariable["value_type"];source:string;label:string;typeName?:string|null;shape?:number[]}) {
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
      const size = getDefaultWidgetSize("numeric_card");
      const id = `nc-${Date.now()}`;
      const bindingSource = isStreamSrc ? "stream" as const : "watch" as const;
      const w: DashboardWidget = { id, type:"numeric_card", title:dr.payload.label||dr.payload.expression, layout:{x:pos.x,y:pos.y,w:size.w,h:size.h}, bindings:[makeWidgetBinding(dr.payload.expression, vt, { source: bindingSource, shape: dr.payload.shape })], config:{} };
      if (!isStreamSrc && !watchVars.some(v=>v.expression===dr.payload.expression)) addWatchExpression(dr.payload.expression, vt, {plotVisible:false});
      commitCanvasChange(prev=>({...prev,updatedAt:new Date().toISOString(),widgets:[...prev.widgets,w]}));
      setSelectedWidgetId(id); setDashboardMode("dashboard");
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp, { once: true });
    window.addEventListener("pointercancel", cleanup, { once: true });
    window.addEventListener("blur", cleanup, { once: true });
  }
  useEffect(() => { const bh = (e: Event) => { const { expression, valueType, label } = (e as CustomEvent).detail; if (!selectedWidgetId) { setProfileMessage({ type: "info", text: language === "zh" ? "请先选择一个组件" : "Select a widget first" }); setDashboardMode("dashboard"); return; } bindExpressionToWidget(selectedWidgetId, expression, { valueType: valueType || "u32", label: label || expression, addMissingToWatch: true }); }; window.addEventListener("octolink-bind-expression", bh); return () => window.removeEventListener("octolink-bind-expression", bh); }, [selectedWidgetId]);

  function updateWidgetLayout(id: string, patch: Partial<{ x: number; y: number; w: number; h: number }>) {
    const cols = dashboardCanvasRef.current?.layout.cols || 12;
    setDashboardCanvas(prev => ({ ...prev, updatedAt: new Date().toISOString(), widgets: prev.widgets.map(w => w.id !== id ? w : { ...w, layout: clampWidgetLayout({ ...w.layout, ...patch }, w.type, cols) }) }));
  }
  function beginWidgetMove(e: React.PointerEvent, widget: DashboardWidget) {
    if ((e.target as HTMLElement).closest("button,input,select,textarea,.dashboard-widget-resize-handle")) return;
    e.preventDefault(); e.stopPropagation();
    window.getSelection()?.removeAllRanges();
    document.documentElement.classList.add("octolink-no-select");
    widgetDragRef.current = { mode: "move", widgetId: widget.id, startClientX: e.clientX, startClientY: e.clientY, startLayout: { ...widget.layout } };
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
  function handleDragMove(ev: PointerEvent) { const drag = widgetDragRef.current; const grid = dashboardGridRef.current; if (!drag || !grid) return; const rect = grid.getBoundingClientRect(); const cols = dashboardCanvasRef.current.layout.cols || 12; const rowH = dashboardCanvasRef.current.layout.rowHeight || 32; const gap = 10; const colW = (rect.width - gap * (cols - 1)) / cols; const dx = ev.clientX - drag.startClientX; const dy = ev.clientY - drag.startClientY; const dCol = Math.round(dx / (colW + gap)); const dRow = Math.round(dy / (rowH + gap)); if (drag.mode === "move") updateWidgetLayout(drag.widgetId, { x: drag.startLayout.x + dCol, y: drag.startLayout.y + dRow }); else updateWidgetLayout(drag.widgetId, { w: drag.startLayout.w + dCol, h: drag.startLayout.h + dRow }); }
  function endDrag() { widgetDragRef.current = null; setDraggingWidgetId(null); document.body.classList.remove("octolink-widget-dragging"); document.documentElement.classList.remove("octolink-no-select"); window.getSelection()?.removeAllRanges(); window.removeEventListener("pointermove", handleDragMove); }

  // ── Palette pointer drag ──────────────────────────────────────────────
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

  // ── Widget config helpers ──────────────────────────────────────────────
  function updateWidgetConfig(id: string, patch: Record<string, unknown>) {
    setDashboardCanvas(prev => ({ ...prev, updatedAt: new Date().toISOString(), widgets: prev.widgets.map(w => w.id !== id ? w : { ...w, config: { ...w.config, ...patch } }) }));
  }
  // ── Palette drag-to-canvas ────────────────────────────────────────────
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
    const size = getDefaultWidgetSize(type); const id = `${type}-${Date.now()}`;
    const widget: DashboardWidget = { id, type, title: type.replace(/_/g," "), layout: { x: at?.x ?? 0, y: at?.y ?? 0, w: size.w, h: size.h }, bindings: [], config: type==="bitfield"?{bits:32,layout:"row"}:{} };
    commitCanvasChange(prev => ({ ...prev, updatedAt: new Date().toISOString(), widgets: [...prev.widgets, widget] }));
    setSelectedWidgetId(id); setDashboardMode("dashboard");
  }

  function duplicateDashboardWidget(id: string) {
    setDashboardCanvas((prev) => {
      const src = prev.widgets.find((w) => w.id === id);
      if (!src) return prev;
      const copy: DashboardWidget = { ...src, id: `${src.type}-${Date.now()}`, title: `${src.title} (copy)`, layout: { ...src.layout, y: src.layout.y + src.layout.h } };
      return { ...prev, updatedAt: new Date().toISOString(), widgets: [...prev.widgets, copy] };
    });
  }

  // ── Binding helpers (pure logic extracted to src/app/dashboardBindingHelpers.ts) ──
  function inferValueTypeFromExpression(expr: string): WatchVariable["value_type"] {
    return inferValueTypeFromExprPure(expr, watchVars);
  }
  function makeWidgetBinding(expression: string, valueType?: WatchVariable["value_type"], opts?: { source?: WidgetBinding["source"]; label?: string; shape?: number[]; scale?: number; offset?: number }): WidgetBinding {
    return makeWidgetBindingPure(expression, valueType, inferValueTypeFromExpression, opts);
  }
  function normalizeWidgetBindings(bindings: WidgetBinding[]): WidgetBinding[] {
    return normalizeWidgetBindingsPure(bindings, inferValueTypeFromExpression);
  }
  function getLatestWatchValue(expression: string) {
    return getLatestWatchValuePure(expression, watchVars);
  }
  function makeExpressionDragPayload(p: Omit<ExpressionDragPayload, "kind">): string {
    return makeExpressionDragPayloadPure(p);
  }
  function parseExpressionDragPayload(raw: string): ExpressionDragPayload | null {
    return parseExpressionDragPayloadPure(raw, inferValueTypeFromExpression);
  }
  function handleWidgetExpressionDragOver(e: React.DragEvent, widgetId: string) { const has=Array.from(e.dataTransfer.types).some(t=>t==="application/octolink-expression"||t==="text/plain"); if(!has)return; e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect="copy"; setBindingDropTargetId(widgetId); }
  function handleWidgetExpressionDrop(e: React.DragEvent, widgetId: string) { e.preventDefault(); e.stopPropagation(); setBindingDropTargetId(null); const raw=e.dataTransfer.getData("application/octolink-expression")||e.dataTransfer.getData("text/plain"); const p=parseExpressionDragPayload(raw); if(!p)return; bindExpressionToWidget(widgetId, p.expression, { valueType: p.valueType??inferValueTypeFromExpression(p.expression), label: p.label??p.expression.split(".").pop()??p.expression, source:"watch", addMissingToWatch:true }); setSingleWidgetSelection(widgetId); }
  function handleCanvasExpressionDrop(e: React.DragEvent) { const raw=e.dataTransfer.getData("application/octolink-expression"); const p=parseExpressionDragPayload(raw); if(!p)return; const pos=clientPointToGrid(e.clientX,e.clientY); const size=getDefaultWidgetSize("numeric_card"); const id=`numeric_card-${Date.now()}`; const w: DashboardWidget={id,type:"numeric_card",title:p.expression,layout:{x:pos.x,y:pos.y,w:size.w,h:size.h},bindings:[makeWidgetBinding(p.expression,p.valueType)],config:{}}; commitCanvasChange(prev=>({...prev,updatedAt:new Date().toISOString(),widgets:[...prev.widgets,w]})); setSelectedWidgetId(id); setDashboardMode("dashboard"); }

  const [bindingDropTargetId, setBindingDropTargetId] = useState<string|null>(null);

  // ── Widget binding status (pure logic in src/app/dashboardBindingHelpers.ts) ──
  function getWidgetBindingSummary(widget: DashboardWidget, wvs: WatchVariable[]) {
    return getWidgetBindingSummaryPure(widget, wvs, t, getBindingRuntimeValue);
  }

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
  function newDashboard() {
    const next = createDefaultDashboard();
    setDashboardCanvas(next);
    setCurrentDashboardPath(null);
    setDashboardDirty(false);
    setSelectedWidgetId(null);
    setSelectedWidgetIds([]);
    setDashboardUndoStack([]);
    setDashboardRedoStack([]);
    setDashboardMode("dashboard");
  }
  async function saveDashboard() {
    try {
      const path = currentDashboardPath;
      if (!path) { await saveDashboardAs(); return; }
      const canvas = { ...dashboardCanvasRef.current, updatedAt: new Date().toISOString() };
      await writeTextFile(path, JSON.stringify(canvas, null, 2));
      setDashboardCanvas(canvas);
      setDashboardDirty(false);
      setProfileMessage({ type: "success", text: language === "zh" ? "仪表盘已保存" : "Dashboard saved" });
    } catch (e) { setProfileMessage({ type: "error", text: `${language === "zh" ? "保存失败" : "Save failed"}: ${String(e)}` }); }
  }
  async function saveDashboardAs() {
    try {
      const canvas = { ...dashboardCanvasRef.current, updatedAt: new Date().toISOString() };
      const defaultName = `${sanitizeFileName(canvas.name)}.octolink.dashboard.json`;
      const selectedPath = await save({ title: language === "zh" ? "仪表盘另存为" : "Save Dashboard As", defaultPath: defaultName, filters: [{ name: "OctoLink Dashboard", extensions: ["octolink.dashboard.json"] }] }) as string | null;
      if (!selectedPath) return;
      await writeTextFile(selectedPath, JSON.stringify(canvas, null, 2));
      setDashboardCanvas(canvas);
      setCurrentDashboardPath(selectedPath);
      setDashboardDirty(false);
      setProfileMessage({ type: "success", text: language === "zh" ? "仪表盘已保存" : "Dashboard saved" });
    } catch (e) { setProfileMessage({ type: "error", text: `${language === "zh" ? "保存失败" : "Save failed"}: ${String(e)}` }); }
  }
  async function openDashboard() {
    try {
      const selectedPath = await open({ title: language === "zh" ? "打开仪表盘" : "Open Dashboard", filters: [{ name: "OctoLink Dashboard", extensions: ["octolink.dashboard.json"] }] }) as string | null;
      if (!selectedPath) return;
      const contents = await readTextFile(selectedPath);
      const parsed = JSON.parse(contents);
      if (parsed.schemaVersion !== 1) { setProfileMessage({ type: "error", text: "Unsupported dashboard version" }); return; }
      setDashboardCanvas(parsed as DashboardCanvas);
      setCurrentDashboardPath(selectedPath);
      setDashboardDirty(false);
      setSelectedWidgetId(null); setSelectedWidgetIds([]);
      setDashboardUndoStack([]); setDashboardRedoStack([]);
      setDashboardMode("dashboard");
      setProfileMessage({ type: "success", text: language === "zh" ? "仪表盘已加载" : "Dashboard loaded" });
    } catch (e) { setProfileMessage({ type: "error", text: String(e) }); }
  }

  // ── Keyboard shortcuts ─────────────────────────────────────────────────
  useEffect(() => {
    function isTyping(t: EventTarget | null): boolean { return !!(t as HTMLElement)?.closest("input,textarea,select,[contenteditable]"); }
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target)) return;
      const ctrl = e.ctrlKey || e.metaKey;
      if (dashboardMode === "dashboard") {
        if (ctrl && e.key === "z" && !e.shiftKey) { e.preventDefault(); undoCanvasChange(); }
        else if ((ctrl && e.key === "y") || (ctrl && e.key === "z" && e.shiftKey)) { e.preventDefault(); redoCanvasChange(); }
        else if (ctrl && e.key === "c") { e.preventDefault(); copySelectedWidgets(); }
        else if (ctrl && e.key === "v") { e.preventDefault(); pasteWidgets(); }
        else if (ctrl && e.key === "s") { e.preventDefault(); saveWorkspace(); }
        else if (ctrl && e.key === "d") { e.preventDefault(); duplicateSelectedWidgets(); }
        else if (ctrl && e.key === "a") { e.preventDefault(); selectAllWidgets(); }
        else if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); deleteSelectedWidgets(); }
        else if (e.key === "ArrowLeft") { e.preventDefault(); dashboardCanvas.widgets.filter(w => selectedWidgetIds.includes(w.id)).forEach(w => commitUpdateWidgetLayout(w.id, { x: w.layout.x - (e.shiftKey ? 4 : 1) })); }
        else if (e.key === "ArrowRight") { e.preventDefault(); dashboardCanvas.widgets.filter(w => selectedWidgetIds.includes(w.id)).forEach(w => commitUpdateWidgetLayout(w.id, { x: w.layout.x + (e.shiftKey ? 4 : 1) })); }
        else if (e.key === "ArrowUp") { e.preventDefault(); dashboardCanvas.widgets.filter(w => selectedWidgetIds.includes(w.id)).forEach(w => commitUpdateWidgetLayout(w.id, { y: w.layout.y - (e.shiftKey ? 4 : 1) })); }
        else if (e.key === "ArrowDown") { e.preventDefault(); dashboardCanvas.widgets.filter(w => selectedWidgetIds.includes(w.id)).forEach(w => commitUpdateWidgetLayout(w.id, { y: w.layout.y + (e.shiftKey ? 4 : 1) })); }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dashboardMode, selectedWidgetIds, dashboardCanvas, dashboardUndoStack, dashboardRedoStack]);

  // ── Symbol Cache ──────────────────────────────────────────────────────
  const [symbolLoadSource, setSymbolLoadSource] = useState<SymbolLoadSource>("none");
  const [symbolLoadMessage, setSymbolLoadMessage] = useState("");
  const symbolCacheRef = useRef<SymbolCacheFile | null>(null);
  const lastSymbolListRef = useRef<GdbListVariablesResult | null>(null);
  const [symbolCacheStats, setSymbolCacheStats] = useState({ variables: 0, typeInfo: 0, expanded: 0 });
  async function loadVariablesWithCache(forceReload: boolean) {
    setVariableTreeLoading(true); setVariableTreeError(""); setSymbolLoadSource("none"); setSymbolLoadMessage("");
    const offlineGdbPath = resolveOfflineGdbPath(gdbExePath, toolchainBinDir);
    const offlineNmPath = resolveOfflineNmPath(gdbExePath, toolchainBinDir);
    const loadErrors: string[] = [];

    // Reset picker view when loading a fresh dataset
    const shouldResetPickerView = forceReload || variableTree.length === 0;
    if (shouldResetPickerView) {
      resetVariablePickerViewState();
    }

    try {
      if (!elfPath) { setSymbolLoadSource("error"); setSymbolLoadMessage(language==="zh"?"请先选择 ELF":"Select ELF first"); setVariableTreeLoading(false); return; }
      if (forceReload) {
        symbolCacheRef.current = null;
        setVariableTree([]); setVariableSourceFiles([]);
        // resetVariablePickerViewState already called above
        setExpandedVariableIds({});
      }
      if (!forceReload) {
        const cache = await getValidSymbolCache(elfPath);
        if (cache) {
          symbolCacheRef.current = cache;
          setVariableTreeFromResult({success:true,variables:cache.variables,sourceFiles:cache.sourceFiles,rawResponse:"",elapsedMs:0});
          if (cache.typeInfoByExpression) setSymbolTypeCache(cache.typeInfoByExpression);
          setSymbolLoadSource("cache");
          setSymbolLoadMessage(language==="zh"?"已从缓存加载":"Loaded from cache");
          setSymbolCacheStats({variables:cache.variables?.length||0,typeInfo:Object.keys(cache.typeInfoByExpression||{}).length,expanded:Object.keys(cache.expandedByExpression||{}).length});
          setVariableTreeLoading(false); return;
        }
      }
      // Always try both GDB and NM, then merge
      let gdbResult: GdbListVariablesResult | null = null;
      let nmResult: GdbListVariablesResult | null = null;

      if (variableProviderMode !== "nm") {
        try {
          gdbResult = await offlineGdbListVariables({elfPath,gdbPath:offlineGdbPath});
        } catch (e) { loadErrors.push(`offline-gdb: ${String(e)}`); }
        if (gdbResult && !gdbResult.success) { loadErrors.push(`offline-gdb: ${gdbResult.error || "no variables"}`); }
      }

      if (variableProviderMode !== "gdb") {
        try {
          nmResult = await offlineNmListVariables({elfPath,nmPath:offlineNmPath,gdbPath:offlineGdbPath});
        } catch (e) { loadErrors.push(`nm: ${String(e)}`); }
        if (nmResult && !nmResult.success) { loadErrors.push(`nm: ${nmResult.error || "no variables"}`); }
      }

      const mergedResult = variableProviderMode === "gdb"
        ? (gdbResult?.success ? gdbResult : null)
        : variableProviderMode === "nm"
          ? (nmResult?.success ? nmResult : null)
          : mergeVariableResults(
              gdbResult?.success ? gdbResult : null,
              nmResult?.success ? nmResult : null
            );

      if (mergedResult && mergedResult.variables.length > 0) {
        lastSymbolListRef.current = mergedResult;
        setVariableTreeFromResult(mergedResult);

        const gdbCount = gdbResult?.variables?.length || 0;
        const nmCount = nmResult?.variables?.length || 0;
        const mergedCount = mergedResult.variables.length;

        const src: SymbolLoadSource = variableProviderMode === "gdb" ? "offline-gdb"
          : variableProviderMode === "nm" ? "nm-fallback"
          : gdbCount > 0 && nmCount > 0 ? "offline-gdb+nm"
          : gdbCount > 0 ? "offline-gdb" : "nm-fallback";
        setSymbolLoadSource(src);

        if (variableProviderMode === "merged") {
          setSymbolLoadMessage(
            language === "zh"
              ? `已加载 ${mergedCount} 个变量（GDB ${gdbCount}，NM ${nmCount}）`
              : `Loaded ${mergedCount} variables (GDB ${gdbCount}, NM ${nmCount})`
          );
        } else {
          setSymbolLoadMessage(
            language === "zh"
              ? `已加载 ${mergedCount} 个变量（${variableProviderMode.toUpperCase()}）`
              : `Loaded ${mergedCount} variables (${variableProviderMode.toUpperCase()})`
          );
        }

        const fp2 = await getFileFingerprint(elfPath).catch(()=>null);
        if (fp2) {
          const prevCache = symbolCacheRef.current;
          await writeSymbolCache({
            kind:"octolink.symbol-cache",schemaVersion:1,elfPath,elfFingerprint:fp2,
            createdAt:(prevCache?.elfFingerprint?.size===fp2.size&&prevCache?.elfFingerprint?.modifiedMs===fp2.modifiedMs&&prevCache?.createdAt)?prevCache.createdAt:new Date().toISOString(),
            updatedAt:new Date().toISOString(),source: variableProviderMode === "merged" ? "offline-gdb+nm" : variableProviderMode === "gdb" ? "offline-gdb" : "nm-fallback",
            variables:mergedResult.variables,sourceFiles:mergedResult.sourceFiles,
            typeInfoByExpression:prevCache?.typeInfoByExpression??{},
            expandedByExpression:prevCache?.expandedByExpression??{},
          });
          symbolCacheRef.current = await readSymbolCache(elfPath);
          setSymbolCacheStats({variables:mergedCount,typeInfo:Object.keys(prevCache?.typeInfoByExpression??{}).length,expanded:Object.keys(prevCache?.expandedByExpression??{}).length});
        }
        setVariableTreeLoading(false); return;
      }
      // Runtime GDB fallback
      if (gdbStatus.running) {
        loadGlobalVariables?.();
        setSymbolLoadSource("fallback-runtime");
        setSymbolLoadMessage(language==="zh"?"离线失败，回退在线":"Offline failed, using Runtime");
      } else {
        const details = loadErrors.join("\n");
        setSymbolLoadSource("error");
        setSymbolLoadMessage(language==="zh"?`离线解析失败：${loadErrors[loadErrors.length-1]||"未知错误"}`:`Offline load failed: ${loadErrors[loadErrors.length-1]||"unknown error"}`);
        setVariableTreeError(language==="zh"?`变量加载失败。\n${details}`:`Variable load failed.\n${details}`);
        console.warn("[VariablePicker] loadVariablesWithCache failed", { elfPath, offlineGdbPath, offlineNmPath, loadErrors });
      }
    } catch(e) {
      const msg = String(e);
      if (msg.includes("missing required key")) setVariableTreeError(language==="zh"?"离线 GDB 参数错误：缺少 req":"Offline GDB arg error: missing req");
      else if (msg.includes("timeout")||msg.includes("timed out")) setVariableTreeError(language==="zh"?"离线 GDB 超时，请检查 GDB 路径和 ELF 调试信息":"Offline GDB timeout");
      else if (msg.includes("spawn")||msg.includes("not found")) setVariableTreeError(language==="zh"?"无法启动 arm-none-eabi-gdb，请检查 GDB 路径":"Cannot start arm-none-eabi-gdb");
      else setVariableTreeError(msg);
      setSymbolLoadSource("error"); setSymbolLoadMessage(String(e));
    } finally { setVariableTreeLoading(false); }
  }
  function setVariableTreeFromResult(result: GdbListVariablesResult) {
    const seen = new Set<string>();
    const nodes: VariableTreeNode[] = [];
    for (const v of result.variables || []) {
      if (!v?.name || !v?.expression) continue;
      if (v.expression.startsWith("/") || v.expression.startsWith("\\")) continue;
      const sourceKey = getVariableSymbolSourceKey(v);
      const id = `var:${sourceKey}:${v.expression}`;
      if (seen.has(id)) continue;
      seen.add(id);
      nodes.push({
        id, name: v.name, expression: v.expression,
        sourceFile: v.sourceFile || "unknown", sourcePath: v.sourcePath || null,
        typeName: v.typeText || null, valueTypeHint: null,
        drawable: true, expandable: true,
        loadedChildren: false, loadingChildren: false,
        children: [], raw: v,
      });
    }
    console.debug("[VariablePicker] loaded variables", {
      total: nodes.length,
      files: Array.from(new Set(nodes.map(getVariableNodeSourceKey))).length,
      selectedSourceFile,
      variableSearch,
      collapsedGroups: Object.values(collapsedVariableFileGroups).filter(Boolean).length,
    });
    setVariableTree(nodes);
    setVariableSourceFiles(result.sourceFiles || []);
  }

  // ── Variable Picker state ───────────────────────────────────────────────
  const [variablePickerOpen, setVariablePickerOpen] = useState(false);
  const [_variableSourceFiles, setVariableSourceFiles] = useState<string[]>([]);
  const [selectedSourceFile, setSelectedSourceFile] = useState<string>("all");
  const [variableTree, setVariableTree] = useState<VariableTreeNode[]>([]);
  const [variableTreeLoading, setVariableTreeLoading] = useState(false);
  const [variableTreeError, setVariableTreeError] = useState("");
  const [variableSearch, setVariableSearch] = useState("");
  const [expandedVariableIds, setExpandedVariableIds] = useState<Record<string, boolean>>({});
  const [selectedVariableNodeId, setSelectedVariableNodeId] = useState<string | null>(null);
  const [collapsedVariableFileGroups, setCollapsedVariableFileGroups] = useState<Record<string, boolean>>({});
  const [collapsedSourceDirs, setCollapsedSourceDirs] = useState<Record<string, boolean>>({});
  type VariableProviderMode = "merged" | "gdb" | "nm";
  const [variableProviderMode, setVariableProviderMode] = useState<VariableProviderMode>("merged");

  // ── Variable Picker view reset helpers ──────────────────────────────
  function resetVariablePickerViewState() {
    setSelectedSourceFile("all");
    setVariableSearch("");
    setCollapsedVariableFileGroups({});
    setCollapsedSourceDirs({});
    setSelectedVariableNodeId(null);
  }

  function getValidVariableCount(): number {
    return variableTree.filter((n) => !isInvalidVariableNode(n)).length;
  }

  function hasVariablePickerViewFilter(): boolean {
    return normalizeSourceKey(selectedSourceFile, t.allFiles) !== "all"
      || variableSearch.trim().length > 0
      || Object.values(collapsedVariableFileGroups).some(Boolean);
  }

  // ── Variable Picker auto-load (useEffect instead of render IIFE) ────
  const variablePickerAutoLoadKeyRef = useRef<string>("");
  useEffect(() => {
    if (!variablePickerOpen) { variablePickerAutoLoadKeyRef.current = ""; return; }
    if (!elfPath || variableTreeLoading || variableTree.length > 0) return;
    if (symbolLoadSource !== "none") return;
    const key = `${elfPath}|${gdbExePath}|${toolchainBinDir}`;
    if (variablePickerAutoLoadKeyRef.current === key) return;
    variablePickerAutoLoadKeyRef.current = key;
    void loadVariablesWithCache(false);
  }, [variablePickerOpen, elfPath, gdbExePath, toolchainBinDir, variableTreeLoading, variableTree.length, symbolLoadSource]);

  // ── ELF path change: clear stale variable tree ──────────────────────
  const lastElfPathForVariableTreeRef = useRef("");
  useEffect(() => {
    if (lastElfPathForVariableTreeRef.current === elfPath) return;
    lastElfPathForVariableTreeRef.current = elfPath;
    setVariableTree([]); setVariableSourceFiles([]);
    resetVariablePickerViewState();
    setExpandedVariableIds({});
    setVariableTreeError(""); setSymbolLoadSource("none"); setSymbolLoadMessage("");
  }, [elfPath]);

  // ── Plot autofit listener ─────────────────────────────────────────────
  useEffect(() => {
    const handler = () => {
      setPlotXMode("auto_fit");
      setAutoScaleY(true);
      setChartYZoom(1);
      setChartVersion((v) => v + 1);
    };
    window.addEventListener("octolink-plot-autofit", handler);
    return () => window.removeEventListener("octolink-plot-autofit", handler);
  }, []);

  // ── Watch session tracking (for session-aware plot line breaks) ────────
  const [watchSessionId, setWatchSessionId] = useState(0);
  const watchSessionIdRef = useRef(0);
  useEffect(() => { watchSessionIdRef.current = watchSessionId; }, [watchSessionId]);
  function beginNewWatchSession() {
    setWatchSessionId((prev) => {
      const next = prev + 1;
      watchSessionIdRef.current = next;
      return next;
    });
  }

  // ── Session System ────────────────────────────────────────────────────
  const [sessionName, setSessionName] = useState(() => `Session ${new Date().toLocaleDateString()}`);
  const [sessionNotes, setSessionNotes] = useState("");
  const [sessionStartedAt, setSessionStartedAt] = useState(() => new Date().toISOString());
  function buildSession(): OctoLinkSession {
    return buildSessionFromParams({
      name: sessionName, startedAt: sessionStartedAt,
      profileName: currentProfileName, elfPath,
      markers: sessionMarkers, watchVars, chartVisibleIds,
      layout: workspaceLayout, notes: sessionNotes,
    });
  }
  async function saveSession() {
    try {
      const session = buildSession();
      const defaultName = `${sanitizeFileName(sessionName)}.octosession.json`;
      const selectedPath = await save({ title: "Save Session", defaultPath: defaultName, filters: [{ name: "OctoLink Session", extensions: ["octosession.json"] }] }) as string | null;
      if (!selectedPath) return;
      await writeTextFile(selectedPath, JSON.stringify(session, null, 2));
      setProfileMessage({ type: "success", text: language === "zh" ? "会话已保存" : "Session saved" });
    } catch (e) { setProfileMessage({ type: "error", text: String(e) }); }
  }
  async function openSession() {
    try {
      const selectedPath = await open({ title: "Open Session", filters: [{ name: "OctoLink Session", extensions: ["octosession.json"] }] }) as string | null;
      if (!selectedPath) return;
      const contents = await readTextFile(selectedPath);
      const session = JSON.parse(contents) as OctoLinkSession;
      if (session.schemaVersion !== 1) { setProfileMessage({ type: "error", text: "Unsupported session version" }); return; }
      setSessionName(session.name);
      setSessionNotes(session.notes || "");
      setSessionStartedAt(session.startedAt);
      if (session.markers) setSessionMarkers(session.markers);
      if (session.layout) { setWorkspaceLayout(session.layout); wsLayoutRef.current = session.layout; }
      setProfileMessage({ type: "success", text: language === "zh" ? "会话已加载" : "Session loaded" });
    } catch (e) { setProfileMessage({ type: "error", text: String(e) }); }
  }
  function newSession() {
    const yn = window.confirm(language === "zh" ? "新建会话将清空 markers 和历史数据，继续？" : "New session will clear markers and history. Continue?");
    if (!yn) return;
    setSessionMarkers([]);
    watchHistoryRef.current = {};
    setChartVersion(v => v + 1);
    setSessionName(`Session ${new Date().toLocaleDateString()}`);
    setSessionNotes("");
    setSessionStartedAt(new Date().toISOString());
  }

  // ── Session Markers ────────────────────────────────────────────────────
  const [sessionMarkers, setSessionMarkers] = useState<SessionMarker[]>([]);

  function addSessionMarker(label: string) {
    const marker: SessionMarker = {
      id: `marker-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      t: Date.now(),
      label,
      sessionId: watchSessionIdRef.current,
    };
    setSessionMarkers((prev) => [...prev, marker]);
  }

  // ── Variable Picker resizable pane widths ───────────────────────────────
  const [pickerLeftWidth, setPickerLeftWidth] = useState<number>(() => {
    try { return Number(localStorage.getItem("octolink.pickerLeftWidth")) || 280; } catch { return 280; }
  });
  const [pickerRightWidth, setPickerRightWidth] = useState<number>(() => {
    try { return Number(localStorage.getItem("octolink.pickerRightWidth")) || 300; } catch { return 300; }
  });
  const pickerLeftRef = useRef(pickerLeftWidth);
  const pickerRightRef = useRef(pickerRightWidth);
  useEffect(() => { pickerLeftRef.current = pickerLeftWidth; }, [pickerLeftWidth]);
  useEffect(() => { pickerRightRef.current = pickerRightWidth; }, [pickerRightWidth]);

  const handlePickerResizerDown = useCallback((side: "left" | "right") => (e: React.PointerEvent) => {
    const resizer = e.currentTarget as HTMLElement;
    resizer.setPointerCapture(e.pointerId);
    resizer.classList.add("active");
    const startX = e.clientX;
    const startWidth = side === "left" ? pickerLeftRef.current : pickerRightRef.current;
    const minW = side === "left" ? 220 : 260;
    const maxW = 500;

    const onMove = (ev: PointerEvent) => {
      const delta = ev.clientX - startX;
      const newWidth = side === "left" ? startWidth + delta : startWidth - delta;
      const clamped = Math.max(minW, Math.min(maxW, Math.round(newWidth)));
      if (side === "left") {
        pickerLeftRef.current = clamped;
        setPickerLeftWidth(clamped);
      } else {
        pickerRightRef.current = clamped;
        setPickerRightWidth(clamped);
      }
    };

    const onUp = () => {
      resizer.classList.remove("active");
      resizer.removeEventListener("pointermove", onMove);
      resizer.removeEventListener("pointerup", onUp);
      resizer.removeEventListener("pointercancel", onUp);
      localStorage.setItem("octolink.pickerLeftWidth", String(pickerLeftRef.current));
      localStorage.setItem("octolink.pickerRightWidth", String(pickerRightRef.current));
    };

    resizer.addEventListener("pointermove", onMove);
    resizer.addEventListener("pointerup", onUp);
    resizer.addEventListener("pointercancel", onUp);
  }, []);

  // ── Workspace resizable layout ──────────────────────────────────────────
  const [workspaceLayout, setWorkspaceLayout] = useState<WorkspaceLayout>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("octolink.workspaceLayout") || "");
      if (saved && typeof saved.leftWidth === "number" && typeof saved.rightWidth === "number" && typeof saved.consoleHeight === "number") return saved;
    } catch {}
    return DEFAULT_WORKSPACE_LAYOUT;
  });
  const wsLayoutRef = useRef(workspaceLayout);
  useEffect(() => { wsLayoutRef.current = workspaceLayout; }, [workspaceLayout]);
  useEffect(() => {
    localStorage.setItem("octolink.workspaceLayout", JSON.stringify(workspaceLayout));
  }, [workspaceLayout]);
  function resetWorkspaceLayout() {
    setWorkspaceLayout(DEFAULT_WORKSPACE_LAYOUT);
    wsLayoutRef.current = DEFAULT_WORKSPACE_LAYOUT;
  }

  // ── Layout Presets ─────────────────────────────────────────────────────
  function applyLayoutPreset(preset: LayoutPreset) {
    const layout = LAYOUT_PRESETS[preset];
    if (layout) {
      setWorkspaceLayout(layout);
      wsLayoutRef.current = layout;
    }
  }

  const handleWsResizerDown = useCallback((target: "left" | "right" | "console") => (e: React.PointerEvent) => {
    const resizer = e.currentTarget as HTMLElement;
    resizer.setPointerCapture(e.pointerId);
    resizer.classList.add("active");
    document.body.classList.add("octolink-resizing");
    const startX = e.clientX;
    const startY = e.clientY;
    const startLayout = { ...wsLayoutRef.current };

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      const next = { ...wsLayoutRef.current };
      if (target === "left") {
        next.leftWidth = Math.max(240, Math.min(460, Math.round(startLayout.leftWidth + dx)));
      } else if (target === "right") {
        next.rightWidth = Math.max(260, Math.min(520, Math.round(startLayout.rightWidth - dx)));
      } else if (target === "console") {
        next.consoleHeight = Math.max(80, Math.min(360, Math.round(startLayout.consoleHeight - dy)));
      }
      wsLayoutRef.current = next;
      setWorkspaceLayout(next);
    };

    const onUp = () => {
      resizer.classList.remove("active");
      document.body.classList.remove("octolink-resizing");
      resizer.removeEventListener("pointermove", onMove);
      resizer.removeEventListener("pointerup", onUp);
      resizer.removeEventListener("pointercancel", onUp);
      localStorage.setItem("octolink.workspaceLayout", JSON.stringify(wsLayoutRef.current));
    };

    resizer.addEventListener("pointermove", onMove);
    resizer.addEventListener("pointerup", onUp);
    resizer.addEventListener("pointercancel", onUp);
  }, []);

  // ── Command Palette state ────────────────────────────────────────────────
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [commandQuery, setCommandQuery] = useState("");
  const [commandSelectedIdx, setCommandSelectedIdx] = useState(0);

  // ── Agent Bridge state ───────────────────────────────────────────────────
  const [agentBridgeOpen, setAgentBridgeOpen] = useState(false);
  const [agentBridgeEnabled, setAgentBridgeEnabled] = useState(() => {
    return localStorage.getItem("octolink.agentBridgeEnabled") === "true";
  });
  const [agentSnapshotPath, setAgentSnapshotPath] = useState(() => {
    return localStorage.getItem("octolink.agentSnapshotPath") || "";
  });
  const [agentSnapshotIntervalMs, setAgentSnapshotIntervalMs] = useState(() => {
    return Number(localStorage.getItem("octolink.agentSnapshotIntervalMs") || "1000");
  });
  const [agentLastWriteMs, setAgentLastWriteMs] = useState<number | null>(null);
  const [agentBridgeError, setAgentBridgeError] = useState("");
  useEffect(() => { localStorage.setItem("octolink.agentBridgeEnabled", String(agentBridgeEnabled)); }, [agentBridgeEnabled]);
  useEffect(() => { localStorage.setItem("octolink.agentSnapshotPath", agentSnapshotPath); }, [agentSnapshotPath]);
  useEffect(() => { localStorage.setItem("octolink.agentSnapshotIntervalMs", String(agentSnapshotIntervalMs)); }, [agentSnapshotIntervalMs]);

  // ── Debug Snapshot state ─────────────────────────────────────────────────
  const [debugSnapshotOpen, setDebugSnapshotOpen] = useState(false);
  const [debugSnapshotTab, setDebugSnapshotTab] = useState<"json" | "prompt" | "errors" | "watch">("json");

  // ── Watch Group state ────────────────────────────────────────────────────
  const [watchGroupMode, setWatchGroupMode] = useState<WatchGroupMode>(() => {
    return (localStorage.getItem("octolink.watchGroupMode") as WatchGroupMode) || "prefix";
  });
  useEffect(() => { localStorage.setItem("octolink.watchGroupMode", watchGroupMode); }, [watchGroupMode]);

  // ── UI collapse state ───────────────────────────────────────────────────
  const [showLogs, setShowLogs] = useState(false);
  const [logTab, setLogTab] = useState<LogTab>("gdb");
  const showLogsRef = useRef(false);
  showLogsRef.current = showLogs;
  const logTabRef = useRef<LogTab>("gdb");
  logTabRef.current = logTab;
  const [autoScrollLogs, setAutoScrollLogs] = useState(false);
  const [showVerboseLogs, setShowVerboseLogs] = useState(false);
  const [selectedWatchId, setSelectedWatchId] = useState<string | null>(null);

  // ── Serial / Stream state ─────────────────────────────────────────────
  const [serialPorts, setSerialPorts] = useState<SerialPortInfo[]>([]);
  const [serialStatus, setSerialStatus] = useState<SerialStatus>({ open: false, rxBytes: 0, txBytes: 0, message: "Serial closed" });
  const [serialPortName, setSerialPortName] = useState("");
  const [serialBaudRate, setSerialBaudRate] = useState(921600);
  const [serialDataBits, setSerialDataBits] = useState(8);
  const [serialStopBits, setSerialStopBits] = useState(1);
  const [serialParity, setSerialParity] = useState("none");
  const [serialFlowControl, setSerialFlowControl] = useState("none");
  const [serialDecoderMode, setSerialDecoderMode] = useState<StreamDecoderMode>("raw");
  const [serialTerminalLines, setSerialTerminalLines] = useState<SerialTerminalLine[]>([]);
  const [serialTerminalPaused, setSerialTerminalPaused] = useState(false);
  const [serialTerminalAutoScroll, setSerialTerminalAutoScroll] = useState(true);
  const [serialTerminalViewMode, setSerialTerminalViewMode] = useState<"text"|"hex"|"mixed">("text");
  const [serialShowTimestamp, setSerialShowTimestamp] = useState(false);
  const [serialTxInput, setSerialTxInput] = useState("");
  const [serialTxMode, setSerialTxMode] = useState<"text"|"hex">("text");
  const [serialAppendNewline, setSerialAppendNewline] = useState<"none"|"lf"|"crlf">("crlf");
  const [streamVariables, setStreamVariables] = useState<Record<string, StreamVariable>>({});
  const streamLatestRef = useRef<Record<string, StreamVariable>>({});
  const [_streamDataVersion, setStreamDataVersion] = useState(0);
  // Auto-save workspace snapshot to localStorage
  const cacheSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!workspaceDirty) return;
    if (cacheSaveTimerRef.current) clearTimeout(cacheSaveTimerRef.current);
    cacheSaveTimerRef.current = setTimeout(() => {
      try {
        const ws = buildWorkspaceFromState();
        localStorage.setItem("octolink.lastWorkspaceSnapshot", JSON.stringify({ ws, path: currentWorkspacePath, updatedAt: new Date().toISOString() }));
      } catch {}
    }, 500);
    return () => { if (cacheSaveTimerRef.current) clearTimeout(cacheSaveTimerRef.current); };
  }, [workspaceDirty, dashboardCanvas, watchVars, streamVariables, _streamDataVersion, symbolLoadSource, symbolLoadMessage, symbolCacheStats, symbolTypeCache, selectedSourceFile, variableSearch, expandedVariableIds, selectedVariableNodeId, collapsedVariableFileGroups, collapsedSourceDirs, symbolSearch, includeFunctions, symbolTypeFilter, recentWatchExpressions, recentAddedExpressions, plotXZoom]);
  const serialDecodeBufferRef = useRef<number[]>([]);
  const serialLineBufferRef = useRef<string>("");
  const decoderMetricsRef = useRef<DecoderMetrics>({ ...DEFAULT_DECODER_METRICS });
  const streamHzTimestampsRef = useRef<Record<string, number[]>>({});
  const serialAutoOpenedRef = useRef(false);
  const serialDecoderModeRef = useRef<StreamDecoderMode>("raw");
  serialDecoderModeRef.current = serialDecoderMode;
  const serialTerminalPausedRef = useRef(false);
  serialTerminalPausedRef.current = serialTerminalPaused;
  const streamHistoryRef = useRef<Record<string, StreamSamplePoint[]>>({});
  const MAX_TERMINAL_LINES = 2000;
  // Serial RX UI batching refs (v0.9 performance patch)
  const serialTerminalQueueRef = useRef<SerialTerminalLine[]>([]);
  const serialRxBytesPendingRef = useRef(0);
  const streamDirtyRef = useRef(false);
  const serialUiFlushTimerRef = useRef<number | null>(null);
  const lastSerialUiFlushRef = useRef(0);
  const SERIAL_UI_FLUSH_MS = 50; // 20 FPS
  const MAX_TERMINAL_APPEND_PER_FLUSH = 60;
  // Data Sources panel
  function renameStreamVariable(key: string, displayName: string) {
    const name = displayName.trim();
    if (!name) return;
    const existing = streamLatestRef.current[key];
    if (!existing) return;
    streamLatestRef.current = { ...streamLatestRef.current, [key]: { ...existing, displayName: name } };
    setStreamVariables(streamLatestRef.current);
    setWorkspaceDirty(true);
  }
  const DEFAULT_MAX_RETAINED_PLOT_POINTS = 50000;
  const [chartMaxPoints, setChartMaxPoints] = useState(() => {
    const saved = Number(localStorage.getItem("octolink.chartMaxPoints"));
    return Number.isFinite(saved) && saved >= 1000 ? saved : DEFAULT_MAX_RETAINED_PLOT_POINTS;
  });
  useEffect(() => { localStorage.setItem("octolink.chartMaxPoints", String(chartMaxPoints)); }, [chartMaxPoints]);
  const MAX_STREAM_HISTORY = chartMaxPoints;

  // ── Chart / History state ─────────────────────────────────────────────
  const watchHistoryRef = useRef<WatchHistoryMap>({});
  const [chartVisibleIds, setChartVisibleIds] = useState<Record<string, boolean>>({});
  const [plotChannelConfig, setPlotChannelConfig] = useState<Record<string, PlotChannelConfig>>({});
  const chartVisibleIdsRef=useRef<Record<string,boolean>>({});useEffect(()=>{chartVisibleIdsRef.current=chartVisibleIds;},[chartVisibleIds]);
  const plotChannelConfigRef=useRef<Record<string,PlotChannelConfig>>({});useEffect(()=>{plotChannelConfigRef.current=plotChannelConfig;},[plotChannelConfig]);
  const [chartWindowSec, setChartWindowSec] = useState(10);
  const [chartVersion, setChartVersion] = useState(0);
  useEffect(() => { setChartVersion((v) => v + 1); }, [appTheme]);
  const [autoScaleY, setAutoScaleY] = useState(true);
  const lastChartUpdateRef = useRef(0);
  const chartPendingRef = useRef(false);

  // ── Dirty tracking ─────────────────────────────────────────────────────
  useEffect(() => {
    if (!profileInitializedRef.current) return;
    if (applyingProfileRef.current || applyingWorkspaceRef.current) return;
    setProfileDirty(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [elfPath, gdbExePath, toolchainBinDir, ocdMode, ocdExePath, ocdScriptsDir, ocdCfgFile,
    interfaceCfg, targetCfg, adapterSpeed, ocdExtraCommands, disableTelnetTcl, deviceProfile,
    watchMode, watchInterval, chartWindowSec, chartYZoom, autoScaleY, plotYScaleMode, plotXMode, language, showLogs, logTab]);

  useEffect(() => {
    if (!profileInitializedRef.current) return;
    if (applyingProfileRef.current || applyingWorkspaceRef.current) return;
    setProfileDirty(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watchVars.length, chartVisibleIds, plotChannelConfig]);

  useEffect(() => {
    profileInitializedRef.current = true;
  }, []);

  // ── Startup restore (profile) ──────────────────────────────────────────
  useEffect(() => {
    async function restoreProfile() {
      if (workspaceLoadedRef.current) return; // workspace already loaded, skip profile
      const savedPath = localStorage.getItem("octolink.currentProfilePath");
      if (savedPath) {
        try {
          const contents = await readTextFile(savedPath);
          const parsed = JSON.parse(contents);
          const profile = validateProfile(parsed);
          applyProfile(profile);
          setCurrentProfilePath(savedPath);
          setCurrentProfileName(profile.name);
          addRecentProfile(savedPath, profile.name);
          setProfileDirty(false);
        } catch {
          setProfileMessage({ type: "error", text: `${t.profileLoadError}: ${savedPath}` });
          setCurrentProfilePath(null);
        }
      }
    }
    restoreProfile();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── DevTools state ──────────────────────────────────────────────────────
  const [status, setStatus] = useState<BackendStatus | null>(null);
  const [tools, setTools] = useState<ToolStatus[]>([]);
  const [miCommand, setMiCommand] = useState('-interpreter-exec console "info registers"');
  const [expression, setExpression] = useState("uwTick");
  const [evalLoading, setEvalLoading] = useState(false);
  const [evalResult, setEvalResult] = useState<EvaluateExpressionResult | null>(null);
  const [memBytesResult, setMemBytesResult] = useState<ReadMemoryBytesResult | null>(null);
  const [monitorResult, setMonitorResult] = useState<OpenOcdMonitorResult | null>(null);
  const [evalError, setEvalError] = useState("");
  const [runBeforeHaltMs, setRunBeforeHaltMs] = useState(100);
  const [skippedPolls, setSkippedPolls] = useState(0);

  // ── Effects ─────────────────────────────────────────────────────────────

  useEffect(() => {
    if (applyingWorkspaceRef.current) return;
    localStorage.setItem("octolink.elfPath", elfPath);
  }, [elfPath]);

  useEffect(() => {
    getOpenOcdPresets().then(setPresets).catch(() => {});
  }, []);

  useEffect(() => {
    const unlisten = safeListen<OpenOcdLogEvent>("openocd-log", (event) => {
      const { stream, line } = event.payload;
      if (!showVerboseLogs) {
        const lower = line.toLowerCase();
        if (OCD_NOISE_PATTERNS.some((p) => lower.includes(p))) return;
      }
      setOcdLogs((prev) => [...prev, `[${stream}] ${line}`].slice(-MAX_LOG_LINES));
    });
    return () => { unlisten.then((fn) => fn()); };
  }, [showVerboseLogs]);

  const lastOcdRefresh = useRef(0);
  useEffect(() => {
    const unlisten = safeListen("openocd-status-updated", () => {
      const now = Date.now();
      if (now - lastOcdRefresh.current < 500) return;
      lastOcdRefresh.current = now;
      getOpenOcdStatus().then(setOcdStatus).catch(() => {});
    });
    return () => { unlisten.then((fn) => fn()); };
  }, []);

  useEffect(() => {
    const unlisten = safeListen<GdbLogEvent>("gdb-log", (event) => {
      const { stream, line } = event.payload;
      setGdbLogs((prev) => [...prev, `[${stream}] ${line}`].slice(-MAX_LOG_LINES));
    });
    return () => { unlisten.then((fn) => fn()); };
  }, []);

  useEffect(() => {
    if (autoScrollLogs) ocdLogEndRef.current?.scrollIntoView({ behavior: "auto" });
  }, [ocdLogs, autoScrollLogs]);

  useEffect(() => {
    if (autoScrollLogs) gdbLogEndRef.current?.scrollIntoView({ behavior: "auto" });
  }, [gdbLogs, autoScrollLogs]);

  useEffect(() => {
    return () => { if (intervalRef.current) clearInterval(intervalRef.current); };
  }, []);

  // ── Helpers ─────────────────────────────────────────────────────────────

  function buildOpenOcdConfig(): OpenOcdConfig {
    return buildOpenOcdConfigHelper({
      mode: ocdMode, executablePath: ocdExePath, scriptsDir: ocdScriptsDir,
      cfgFile: ocdCfgFile, interfaceCfg, targetCfg, adapterSpeed,
      extraCommands: ocdExtraCommands, disableTelnetTcl,
    });
  }

  function previewCommand(): string {
    return previewCommandHelper(buildOpenOcdConfig());
  }

  function scheduleChartUpdate() {
    if (chartPendingRef.current) return;
    const now = Date.now();
    const elapsed = now - lastChartUpdateRef.current;
    if (elapsed >= 100) {
      lastChartUpdateRef.current = now;
      setChartVersion((v) => v + 1);
    } else {
      chartPendingRef.current = true;
      setTimeout(() => {
        chartPendingRef.current = false;
        lastChartUpdateRef.current = Date.now();
        setChartVersion((v) => v + 1);
      }, 100 - elapsed);
    }
  }

  function appendWatchSample(id: string, rawValue: string) {
    const n = parseWatchNumericValue(rawValue);
    if (n == null) return;
    const now = Date.now();
    const list = watchHistoryRef.current[id] ?? [];
    list.push({ t: now, value: n, raw: rawValue, sessionId: watchSessionIdRef.current });
    // Trim by max points only (no time-based trimming)
    if (list.length > chartMaxPoints) {
      list.splice(0, list.length - chartMaxPoints);
    }
    watchHistoryRef.current[id] = list;
    scheduleChartUpdate();
  }

  // ── OpenOCD handlers ────────────────────────────────────────────────────

  async function startOpenOcd() {
    setOcdLoading(true);
    setOcdError("");
    try {
      const result = await startOpenOcdInner();
      setOcdStatus(result);
    } catch (e) { setOcdError(String(e)); } finally { setOcdLoading(false); }
  }

  async function stopOpenOcd() {
    setOcdLoading(true);
    setOcdError("");
    try {
      const result = await stopOpenOcdApi();
      setOcdStatus(result);
    } catch (e) { setOcdError(String(e)); } finally { setOcdLoading(false); }
  }

  async function killAllOpenOcd() {
    if (!window.confirm("Kill ALL openocd.exe processes on this computer?")) return;
    setOcdLoading(true);
    try {
      await killAllOpenOcdProcesses();
      const r = await getOpenOcdStatus();
      setOcdStatus(r);
    } catch (e) { setOcdError(String(e)); } finally { setOcdLoading(false); }
  }

  // ── Inner helpers (no UI state) ───────────────────────────────────────────

  async function startOpenOcdInner(): Promise<OpenOcdStatus> {
    return await startOpenOcdApi(buildOpenOcdConfig());
  }
  async function startGdbInner(): Promise<GdbStatus> {
    return await startGdbApi({ elf_path: elfPath || null, gdb_path: gdbExePath || null });
  }
  async function connectGdbInner(): Promise<ConnectGdbResult> {
    return await connectGdbToOpenOcd();
  }
  async function waitForOpenOcdReady(maxWaitMs = 6000): Promise<OpenOcdStatus> {
    const deadline = Date.now() + maxWaitMs;
    let status = await getOpenOcdStatus();
    while (!status.gdb_server_ready && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 400));
      status = await getOpenOcdStatus();
    }
    return status;
  }

  // ── Connect to Device ────────────────────────────────────────────────────

  async function connectToDevice() {
    setConnectLoading(true);
    setConnectError("");
    try {
      // Step 1: OpenOCD
      setConnectStep(t.startingOcd);
      let ocd = ocdStatus;
      if (!ocd.running || !ocd.gdb_server_ready) {
        ocd = await startOpenOcdInner();
        setOcdStatus(ocd);
        ocd = await waitForOpenOcdReady();
        setOcdStatus(ocd);
      }
      if (!ocd.gdb_server_ready) throw new Error("OpenOCD GDB server is not ready");

      // Step 2: GDB
      setConnectStep(t.startingGdb);
      let gdb = gdbStatus;
      if (!gdb.running) {
        gdb = await startGdbInner();
        setGdbStatus(gdb);
      }

      // Step 3: Connect
      setConnectStep(t.connectingGdb);
      if (!gdb.connected_to_target) {
        const result = await connectGdbInner();
        setGdbStatus(result.status);
        if (!result.success) throw new Error(result.message);
      }

      setConnectStep(t.connected);
    } catch (e) {
      setConnectError(String(e));
    } finally {
      setConnectLoading(false);
    }
  }

  // ── Disconnect ───────────────────────────────────────────────────────────

  async function disconnectDevice() {
    setDisconnectLoading(true);
    setConnectError("");
    setConnectStep("");
    stopWatchPolling();
    try { await stopGdbApi(); } catch { /* ignore */ }
    try { await stopOpenOcd(); } catch { /* ignore */ }
    setGdbStatus({ running: false, pid: null, elf_path: null, connected_to_target: false, target_state: "unknown", last_stop_reason: null, last_exit_code: null, message: "GDB is not running" });
    setOcdStatus((prev) => ({ ...prev, running: false, gdb_server_ready: false, target_ready: false }));
    setDisconnectLoading(false);
  }

  // ── GDB handlers ────────────────────────────────────────────────────────

  async function startGdb() {
    setGdbLoading(true);
    setGdbError("");
    try {
      const result = await startGdbInner();
      setGdbStatus(result);
    } catch (e) { setGdbError(String(e)); } finally { setGdbLoading(false); }
  }

  async function stopGdb() {
    setGdbLoading(true);
    setGdbError("");
    try {
      const result = await stopGdbApi();
      setGdbStatus(result);
    } catch (e) { setGdbError(String(e)); } finally { setGdbLoading(false); }
  }

  async function connectToOpenOcd() {
    setGdbError("");
    if (!ocdStatus.gdb_server_ready) {
      if (!window.confirm("OpenOCD has not reported GDB server ready. Continue?")) return;
    }
    try {
      const result = await connectGdbInner();
      setGdbStatus(result.status);
      if (!result.success) setGdbError(result.message);
    } catch (e) {
      setGdbStatus((prev) => ({ ...prev, connected_to_target: false }));
      setGdbError(String(e));
    }
  }

  async function refreshGdbStatus() {
    try { setGdbStatus(await getGdbStatus()); } catch (e) { setGdbError(String(e)); }
  }

  // ── Target controls ─────────────────────────────────────────────────────

  async function continueTarget() {
    setGdbError("");
    try { await continueTargetApi(); setGdbStatus((p) => ({ ...p, target_state: "running" })); }
    catch (e) { setGdbError(String(e)); }
  }

  async function interruptTarget() {
    setGdbError("");
    try { await interruptTargetApi(); refreshGdbStatus(); }
    catch (e) { setGdbError(String(e)); }
  }

  async function resetHaltTarget() {
    setGdbError("");
    try { await resetHaltTargetApi(); setGdbStatus((p) => ({ ...p, target_state: "stopped" })); }
    catch (e) { setGdbError(String(e)); }
  }

  async function resetRunTarget() {
    setGdbError("");
    try { await resetRunTargetApi(); setGdbStatus((p) => ({ ...p, target_state: "running" })); }
    catch (e) { setGdbError(String(e)); }
  }

  // ── Display Poll watch ──────────────────────────────────────────────────

  async function configureDisplayWatch() {
    const enabled = watchVars.filter((v) => v.enabled);
    if (enabled.length === 0) { setWatchError("No enabled watches to configure."); return; }
    setWatchError("");
    try {
      const result = await configureGdbDisplayWatch({
        expressions: enabled.map((v) => v.expression),
      });
      if (result.success) displayMapRef.current = result.displayMap;
      else setWatchError(result.error ?? "Failed to configure display watch");
    } catch (e) { setWatchError(String(e)); }
  }

  async function doGdbDisplayPoll() {
    if (pollingRef.current) return;
    pollingRef.current = true;
    const pollStart = Date.now();
    try {
      const result = await pollGdbDisplay({ timeoutMs: 500 });
      if (result.values.length > 0) {
        // Append to history for each successful numeric value
        for (const pv of result.values) {
          if (pv.success && pv.value != null) {
            const wv = watchVars.find((v) => v.expression === pv.expression);
            if (wv) appendWatchSample(wv.id, pv.value);
          }
        }
        setWatchVars((prev) =>
          prev.map((v) => {
            const pv = result.values.find((p) => p.expression === v.expression);
            if (!pv) return v;
            return {
              ...v,
              value: pv.success ? (pv.value ?? null) : v.value,
              error: pv.success ? null : (pv.error ?? null),
              last_error: pv.success ? null : (pv.error ?? null),
              raw_response: pv.rawLine,
              last_update_ms: pv.timestampMs,
              success_count: v.success_count + (pv.success ? 1 : 0),
              error_count: v.error_count + (pv.success ? 0 : 1),
              stale: false,
            };
          })
        );
      }
      setLastPollStatus(result.error ? "error" : "ok");
      setLastPollElapsed(result.elapsedMs);
    } catch {
      setLastPollStatus("error");
      setLastPollElapsed(Date.now() - pollStart);
    } finally {
      pollingRef.current = false;
    }
  }

  // ── Generic watch poll (for old modes) ──────────────────────────────────

  async function doWatchPoll() {
    if (watchMode === "gdb_display_poll") return doGdbDisplayPoll();
    if (pollingRef.current) { setSkippedPolls((c) => c + 1); return; }
    pollingRef.current = true;
    const pollStart = Date.now();
    try {
      const enabled = watchVars.filter((v) => v.enabled);
      if (enabled.length === 0) return;
      const result = await watchPoll({
        expressions: enabled.map((v) => v.expression),
        timeout_ms: 500,
        mode: watchMode,
        run_before_halt_ms: runBeforeHaltMs,
      });
      if (result.batch && !result.error) {
        setWatchVars((prev) =>
          prev.map((v) => {
            const r = result.batch!.results.find((r) => r.expression === v.expression);
            if (!r) return v;
            return {
              ...v,
              value: r.success ? r.value : v.value,
              error: r.success ? null : r.error,
              last_error: r.success ? null : r.error,
              raw_response: r.raw_response,
              last_update_ms: r.timestamp_ms,
              success_count: v.success_count + (r.success ? 1 : 0),
              error_count: v.error_count + (r.success ? 0 : 1),
              stale: false,
            };
          })
        );
      } else if (result.error) {
        setWatchVars((prev) =>
          prev.map((v) => (v.enabled ? { ...v, stale: true, last_error: result.error ?? v.last_error } : v))
        );
      }
      setWatchPollInfo({
        targetBefore: result.target_state_before,
        targetAfter: result.target_state_after,
        resumed: result.resumed,
        warning: result.warning ?? null,
        error: result.error ?? null,
        steps: result.steps,
      });
      setLastPollStatus(result.error ? "error" : result.warning ? "warn" : "ok");
      setLastPollElapsed(result.elapsed_ms);
      refreshGdbStatus();
    } catch (e) {
      const msg = String(e);
      if (msg.includes("Watch poll is already running")) {
        setSkippedPolls((c) => c + 1);
        setLastPollStatus("skipped");
      } else { setLastPollStatus("error"); }
      setLastPollElapsed(Date.now() - pollStart);
    } finally { pollingRef.current = false; }
  }

  async function startWatchPolling() {
    if (intervalRef.current) return;
    let effectiveInterval = watchInterval;
    if (watchMode === "gdb_display_poll" && watchInterval < 100) {
      effectiveInterval = 100; setWatchInterval(100);
    }
    if ((watchMode === "sample_running" || watchMode === "openocd_memory_sample") && watchInterval < 3000) {
      effectiveInterval = 3000; setWatchInterval(3000);
    }
    if (watchMode === "gdb_display_poll") await configureDisplayWatch();
    beginNewWatchSession();
    setWatchRunning(true);
    setSkippedPolls(0);
    setLastPollStatus("");
    setLastPollElapsed(null);
    intervalRef.current = setInterval(doWatchPoll, effectiveInterval);
  }

  function stopWatchPolling() {
    if (intervalRef.current) { clearInterval(intervalRef.current); intervalRef.current = null; }
    setWatchRunning(false);
  }

  // ── Plot channel config helpers ─────────────────────────────────────────

  function getPlotConfigForVar(v: WatchVariable, index: number): PlotChannelConfig {
    const cfg = plotChannelConfig[v.id];
    if (cfg) return cfg;
    return {
      visible: chartVisibleIds[v.id] === true,
      color: CHART_COLORS[index % CHART_COLORS.length],
      lineWidth: 1.5,
      yMode: "auto",
      yScale: 1,
    };
  }

  function updatePlotChannelConfig(id: string, patch: Partial<PlotChannelConfig>) {
    setPlotChannelConfig((prev) => {
      const existing = prev[id] ?? {
        visible: chartVisibleIds[id] === true,
        color: CHART_COLORS[0],
        lineWidth: 1.5,
        yMode: "auto" as const,
        yScale: 1,
      };
      return { ...prev, [id]: { ...existing, ...patch } };
    });
    if (patch.visible !== undefined) {
      setChartVisibleIds((prev) => ({ ...prev, [id]: patch.visible! }));
    }
    setChartVersion((v) => v + 1);
  }

  function resetPlotChannelConfig(id: string, index: number) {
    const defaults: PlotChannelConfig = {
      visible: true,
      color: CHART_COLORS[index % CHART_COLORS.length],
      lineWidth: 1.5,
      yMode: "auto",
      yScale: 1,
    };
    setPlotChannelConfig((prev) => ({ ...prev, [id]: defaults }));
    setChartVisibleIds((prev) => ({ ...prev, [id]: true }));
    setChartVersion((v) => v + 1);
  }

  function setVariablesPlotVisible(ids: string[], visible: boolean) {
    if (ids.length === 0) return;
    setChartVisibleIds((prev) => {
      const next = { ...prev };
      for (const id of ids) next[id] = visible;
      return next;
    });
    setPlotChannelConfig((prev) => {
      const next = { ...prev };
      for (const id of ids) {
        const idx = watchVars.findIndex((v) => v.id === id);
        const existing = next[id];
        next[id] = {
          visible,
          color: existing?.color ?? CHART_COLORS[Math.max(0, idx) % CHART_COLORS.length],
          lineWidth: existing?.lineWidth ?? 1.5,
          yMode: existing?.yMode ?? "auto",
          yMin: existing?.yMin,
          yMax: existing?.yMax,
          yScale: existing?.yScale ?? 1,
        };
      }
      return next;
    });
    setChartVersion((v) => v + 1);
  }

  function setGroupPlotVisible(vars: WatchVariable[], visible: boolean) {
    setVariablesPlotVisible(vars.map((v) => v.id), visible);
  }

  function setAllVariablesVisible(visible: boolean) {
    setVariablesPlotVisible(watchVars.map((v) => v.id), visible);
  }

  function clearAllWatchValues() {
    watchHistoryRef.current = {};
    setWatchVars((prev) =>
      prev.map((v) => ({
        ...v,
        value: null,
        error: null,
        raw_response: "",
        last_update_ms: null,
        success_count: 0,
        error_count: 0,
        stale: false,
        last_error: null,
      }))
    );
    setChartVersion((v) => v + 1);
  }

  async function copyVariableName(expression: string) {
    try {
      await navigator.clipboard.writeText(expression);
      setProfileMessage({ type: "success", text: `${t.copied}: ${expression}` });
    } catch {
      setProfileMessage({ type: "error", text: "Failed to copy" });
    }
  }

  // ── Watch CRUD ──────────────────────────────────────────────────────────

  async function writeWatchVariable(v: WatchVariable) {
    const draft = (watchWriteDrafts[v.id] ?? "").trim();
    if (!draft) return;
    if (!gdbStatus.running) {
      const msg = language === "zh" ? "GDB 未运行" : "GDB is not running";
      setWatchWriteStatus((prev) => ({ ...prev, [v.id]: { state: "error", message: msg } }));
      setProfileMessage({ type: "error", text: msg });
      return;
    }

    setWatchWriteStatus((prev) => ({ ...prev, [v.id]: { state: "writing", message: language === "zh" ? "写入中" : "Writing" } }));
    try {
      const result = await writeGdbVariable({
        expression: v.expression, value: draft, timeoutMs: 3000,
      });
      if (result.success && result.readBackValue != null) {
        setWatchVars((prev) => prev.map((item) => item.id === v.id ? {
          ...item,
          value: result.readBackValue ?? null,
          error: null,
          raw_response: result.readRawResponse,
          last_update_ms: Date.now(),
          success_count: item.success_count + 1,
          stale: false,
          last_error: null,
        } : item));
        setWatchWriteDrafts((prev) => ({ ...prev, [v.id]: "" }));
        setWatchWriteStatus((prev) => ({
          ...prev,
          [v.id]: { state: "ok", message: `${language === "zh" ? "回读" : "Read"}: ${result.readBackValue}` },
        }));
        setProfileMessage({ type: "success", text: `${language === "zh" ? "已写入并回读" : "Written and read back"}: ${v.expression} = ${result.readBackValue}` });
      } else {
        const msg = result.error || (language === "zh" ? "写入失败" : "Write failed");
        setWatchVars((prev) => prev.map((item) => item.id === v.id ? {
          ...item,
          error: msg,
          last_error: msg,
          error_count: item.error_count + 1,
          stale: false,
        } : item));
        setWatchWriteStatus((prev) => ({ ...prev, [v.id]: { state: "error", message: msg } }));
        setProfileMessage({ type: "error", text: msg });
      }
    } catch (e) {
      const msg = String(e);
      setWatchVars((prev) => prev.map((item) => item.id === v.id ? {
        ...item,
        error: msg,
        last_error: msg,
        error_count: item.error_count + 1,
      } : item));
      setWatchWriteStatus((prev) => ({ ...prev, [v.id]: { state: "error", message: msg } }));
      setProfileMessage({ type: "error", text: msg });
    }
  }

  function addWatchExpression(expression: string, valueTypeOverride?: WatchVariable["value_type"], options?: { plotVisible?: boolean }) {
    const expr = expression.trim();
    if (!expr) return;
    if (watchVars.some((v) => v.expression === expr)) {
      // Already exists, select it
      const existing = watchVars.find((v) => v.expression === expr);
      if (existing) setSelectedWatchId(existing.id);
      setProfileMessage({ type: "info", text: `${t.alreadyAdded}: ${expr}` });
      return;
    }
    const newId = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const idx = watchVars.length;
    const rawType = valueTypeOverride || valueType;
    // Resolve "auto" to u32 as fallback (caller should resolve auto before calling)
    const vType: WatchVariable["value_type"] = rawType === "auto" ? "u32" : rawType;
    const plotVisible = options?.plotVisible ?? true;
    setWatchVars((prev) => [
      ...prev,
      {
        id: newId,
        expression: expr, enabled: true, value_type: vType,
        success_count: 0, error_count: 0,
      },
    ]);
    setChartVisibleIds((prev) => ({ ...prev, [newId]: plotVisible }));
    setPlotChannelConfig((prev) => ({
      ...prev,
      [newId]: {
        visible: plotVisible,
        color: CHART_COLORS[idx % CHART_COLORS.length],
        lineWidth: 1.5,
        yMode: "auto",
        yScale: 1,
      },
    }));
    setSelectedWatchId(newId);
    addRecentWatchExpression(expr);
    setProfileDirty(true);
  }

  async function addWatch() {
    const expr = watchInput.trim();
    if (!expr) return;

    if (valueType === "auto") {
      // Try unified type query (cache → offline → runtime)
      const info = await querySymbolType(expr, false, { silent: true });
      if (info && info.success && info.valueTypeHint) {
        const vType = info.valueTypeHint as WatchVariable["value_type"];
        if (info.expandable && !info.drawable) {
          addWatchExpression(expr, "raw", { plotVisible: false });
          setProfileMessage({ type: "info", text: `${expr}: ${t.complex}. ${t.addRaw}` });
        } else {
          addWatchExpression(expr, vType);
        }
        setWatchInput("");
        return;
      }
      // Fallback to guess based on name
      const guessed = guessValueTypeFromSymbol({ name: expr, address: "0x0", symbolType: "D", sectionHint: ".data", isFunction: false, isVariable: true });
      addWatchExpression(expr, guessed);
    } else {
      addWatchExpression(expr, valueType);
    }
    setWatchInput("");
  }

  function addRecentWatchExpression(expr: string) {
    setRecentWatchExpressions((prev) => {
      const filtered = prev.filter((e) => e !== expr);
      return [expr, ...filtered].slice(0, 10);
    });
  }

  // ── Symbol Browser helpers ──────────────────────────────────────────────

  async function loadElfSymbols() {
    if (!elfPath.trim()) {
      setSymbolsError(language === "zh" ? "请先选择 ELF 文件" : "Please select an ELF file first");
      return;
    }
    setSymbolsLoading(true);
    setSymbolsError("");
    try {
      const result = await listElfSymbols({
        elfPath,
        toolchainBinDir: toolchainBinDir || null,
        nmPath: null,
        includeFunctions,
        maxSymbols: 8000,
      });
      if (!result.success) {
        setSymbolsError(result.error || "Failed to load symbols");
        return;
      }
      setSymbols(result.symbols);
    } catch (e) {
      setSymbolsError(String(e));
    } finally {
      setSymbolsLoading(false);
    }
  }

  async function queryGdbType(expression: string, includePtype = false): Promise<GdbTypeInfo | null> {
    try {
      return await gdbQueryType({ expression, includePtype });
    } catch (e) {
      setProfileMessage({ type: "error", text: String(e) });
      return null;
    }
  }

  async function querySymbolType(
    expression: string,
    includePtype = false,
    options?: { force?: boolean; silent?: boolean }
  ): Promise<GdbTypeInfo | null> {
    const expr = expression.trim();
    if (!expr) return null;
    // Check cache first
    if (!options?.force) {
      const cached = symbolTypeCache[expr];
      if (cached) return cached;
      const cacheEntry = symbolCacheRef.current?.typeInfoByExpression?.[expr];
      if (cacheEntry) {
        setSymbolTypeCache((prev) => ({ ...prev, [expr]: cacheEntry }));
        return cacheEntry;
      }
    }
    // Try offline GDB query
    if (elfPath) {
      try {
        const info = await offlineGdbQueryType({ elfPath, gdbPath: gdbExePath || null, expression: expr });
        if (info) {
          setSymbolTypeCache((prev) => ({ ...prev, [expr]: info }));
          // Write to cache
          await updateSymbolCache({elfPath, symbolCacheRef, lastSymbolListRef, setSymbolCacheStats}, (c) => {
            if (!c.typeInfoByExpression) c.typeInfoByExpression = {};
            c.typeInfoByExpression[expr] = info;
          });
          return info;
        }
      } catch {}
    }
    // Fallback to runtime GDB
    if (gdbStatus.running) {
      const info = await queryGdbType(expr, includePtype);
      if (info) {
        setSymbolTypeCache((prev) => ({ ...prev, [expr]: info }));
        return info;
      }
    }
    if (!options?.silent) {
      setProfileMessage({ type: "info", text: language === "zh" ? `无法查询类型: ${expr}` : `Cannot query type: ${expr}` });
    }
    return null;
  }

  async function resolveSymbolType(symbol: ElfSymbol) {
    setSymbolTypeLoading((prev) => ({ ...prev, [symbol.name]: true }));
    const info = await querySymbolType(symbol.name, false, { force: true });
    setSymbolTypeLoading((prev) => ({ ...prev, [symbol.name]: false }));
    if (info) {
      setSymbolTypeCache((prev) => ({ ...prev, [symbol.name]: info }));
      if (!info.success) {
        setProfileMessage({ type: "info", text: `${t.typeQueryFailed}: ${info.error || "unknown"}` });
      }
    }
  }

  function addWatchFromSymbol(symbol: ElfSymbol) {
    const cached = symbolTypeCache[symbol.name];
    if (cached && cached.success) {
      if (cached.expandable && !cached.drawable) {
        // Complex type - add as raw, not visible in plot
        addWatchExpression(symbol.name, "raw", { plotVisible: false });
        setProfileMessage({ type: "info", text: `${symbol.name}: ${t.complex}. ${t.addRaw}` });
      } else if (cached.valueTypeHint) {
        addWatchExpression(symbol.name, cached.valueTypeHint as WatchVariable["value_type"]);
      } else {
        addWatchExpression(symbol.name, guessValueTypeFromSymbol(symbol));
      }
    } else {
      // No cache - use guess
      const guessed = guessValueTypeFromSymbol(symbol);
      addWatchExpression(symbol.name, guessed);
      if (!gdbStatus.running) {
        setProfileMessage({ type: "info", text: `${t.startGdbForTypes}. ${t.guessType}: ${guessed}` });
      }
    }
  }

  // ── Variable Picker helpers ─────────────────────────────────────────────

  async function loadGlobalVariables() {
    setVariableTreeLoading(true);
    setVariableTreeError("");
    try {
      const result = await gdbListGlobalVariables({
        includeStatic: true, includeFunctions: false, maxVariables: 50000, includeSystemFiles: false,
      });
      if (!result.success) {
        setVariableTreeError(result.error || "Failed to list variables");
        return;
      }
      const backendSourceFiles = uniqueSourceKeys(result.sourceFiles, t.allFiles);
      setVariableSourceFiles(backendSourceFiles);
      const nodes: VariableTreeNode[] = result.variables
        .filter((v) => {
          if (!v.name || !v.expression) return false;
          if (v.expression.startsWith("/") || v.expression.startsWith("\\")) return false;
          if (v.expression.includes("gnu-tools") || v.expression.includes("newlib")) return false;
          return true;
        })
        .map((v) => {
          const sourceKey = getVariableSymbolSourceKey(v);
          return {
            id: `var:${sourceKey}:${v.expression}`,
            name: v.name,
            expression: v.expression,
            sourceFile: v.sourceFile || "unknown",
            sourcePath: v.sourcePath || null,
            typeName: v.typeText || null,
            valueTypeHint: null,
            drawable: true,
            expandable: true,
            loadedChildren: false,
            loadingChildren: false,
            children: [],
            raw: v,
          };
        });
      setVariableTree(nodes);
    } catch (e) {
      setVariableTreeError(String(e));
    } finally {
      setVariableTreeLoading(false);
    }
  }

  async function expandSymbolExpression(
    expression: string,
    maxArrayItems = 16,
    options?: { force?: boolean; silent?: boolean }
  ): Promise<GdbExpandExpressionResult | null> {
    const expr = expression.trim();
    if (!expr) return null;
    // Check cache first
    if (!options?.force) {
      const cached = symbolCacheRef.current?.expandedByExpression?.[expr];
      if (cached) return cached;
    }
    // Try offline GDB expand
    if (elfPath) {
      try {
        const result = await offlineGdbExpandExpression({
          elfPath, gdbPath: gdbExePath || null, expression: expr, maxArrayItems,
        });
        if (result?.success) {
          await updateSymbolCache({elfPath, symbolCacheRef, lastSymbolListRef, setSymbolCacheStats}, (c) => {
            if (!c.expandedByExpression) c.expandedByExpression = {};
            c.expandedByExpression[expr] = result;
          });
          return result;
        }
      } catch {}
    }
    // Fallback to runtime GDB
    if (gdbStatus.running) {
      try {
        const result = await gdbExpandExpression({
          expression: expr, maxArrayItems,
        });
        if (result?.success) return result;
      } catch {}
    }
    if (!options?.silent) {
      setProfileMessage({ type: "info", text: language === "zh" ? `无法展开: ${expr}` : `Cannot expand: ${expr}` });
    }
    return null;
  }

  async function expandVariableNode(nodeId: string) {
    const node = findNodeById(variableTree, nodeId);
    if (!node) return;

    // Toggle collapse if already loaded
    if (node.loadedChildren) {
      setExpandedVariableIds((prev) => ({ ...prev, [nodeId]: !prev[nodeId] }));
      return;
    }

    // Load children
    setVariableTree((prev) => updateNodeInTree(prev, nodeId, (n) => ({ ...n, loadingChildren: true })));
    try {
      const result = await expandSymbolExpression(node.expression, 16);
      if (!result) {
        setProfileMessage({ type: "error", text: "Failed to expand" });
        setVariableTree((prev) => updateNodeInTree(prev, nodeId, (n) => ({ ...n, loadingChildren: false })));
        return;
      }
      if (!result.success) {
        setProfileMessage({ type: "error", text: result.error || "Failed to expand" });
        setVariableTree((prev) => updateNodeInTree(prev, nodeId, (n) => ({ ...n, loadingChildren: false })));
        return;
      }
      if (result.children.length === 0) {
        setProfileMessage({ type: "info", text: language === "zh" ? "未解析到子字段，可查看 raw ptype" : "No child fields parsed; check raw ptype" });
        setVariableTree((prev) => updateNodeInTree(prev, nodeId, (n) => ({ ...n, loadingChildren: false })));
        return;
      }
      const parentNodeSourceKey = getVariableNodeSourceKey(node);
      const childNodes: VariableTreeNode[] = result.children.map((c) => ({
        id: `var:${parentNodeSourceKey}:${c.expression}`,
        name: c.name,
        expression: c.expression,
        sourceFile: node.sourceFile,
        sourcePath: node.sourcePath || null,
        typeName: c.typeName || null,
        valueTypeHint: c.valueTypeHint || null,
        drawable: c.drawable,
        expandable: c.expandable,
        loadedChildren: false,
        loadingChildren: false,
        children: [],
      }));
      setVariableTree((prev) => updateNodeInTree(prev, nodeId, (n) => ({
        ...n,
        children: childNodes,
        loadedChildren: true,
        loadingChildren: false,
        typeName: result.typeName || n.typeName,
      })));
      setExpandedVariableIds((prev) => ({ ...prev, [nodeId]: true }));
    } catch (e) {
      setProfileMessage({ type: "error", text: String(e) });
      setVariableTree((prev) => updateNodeInTree(prev, nodeId, (n) => ({ ...n, loadingChildren: false })));
    }
  }

  function addVariableNodeToWatch(node: VariableTreeNode) {
    const expr = node.expression;
    const existing = watchVars.find((v) => v.expression === expr);
    if (existing) {
      setSelectedWatchId(existing.id);
      setProfileMessage({ type: "info", text: `${t.alreadyAdded}: ${expr}` });
      return;
    }
    if (!node.drawable && node.expandable) {
      setProfileMessage({ type: "info", text: t.complexTypeHint });
      return;
    }
    const vt = (node.valueTypeHint as WatchVariable["value_type"]) || "raw";
    addWatchExpression(expr, vt, { plotVisible: node.drawable });
    addToRecentAdded(expr);
  }

  function batchAddDrawableChildren(parentNode: VariableTreeNode) {
    if (!parentNode.loadedChildren || !parentNode.children || parentNode.children.length === 0) {
      setProfileMessage({ type: "info", text: language === "zh" ? "请先展开节点" : "Expand the node first" });
      return;
    }
    const leaves = collectDrawableLeaves(parentNode);
    if (leaves.length === 0) {
      setProfileMessage({ type: "info", text: language === "zh" ? "没有可绘图的叶子成员" : "No drawable leaf members" });
      return;
    }
    let added = 0;
    for (const leaf of leaves) {
      const existing = watchVars.find((v) => v.expression === leaf.expression);
      if (!existing) {
        const vt = (leaf.valueTypeHint as WatchVariable["value_type"]) || "raw";
        addWatchExpression(leaf.expression, vt, { plotVisible: true });
        addToRecentAdded(leaf.expression);
        added++;
      }
    }
    const msg = t.addedNVariables.replace("{n}", String(added));
    setProfileMessage({ type: "success", text: msg });
  }

  function getFilteredVariableTree(): VariableTreeNode[] {
    return filterVariableTree(variableTree, selectedSourceFile, variableSearch, t.allFiles);
  }

  function getGroupedVariableTree(projectRoot: string): Record<string, VariableTreeNode[]> {
    return groupVariableTreeBySource(variableTree, selectedSourceFile, variableSearch, projectRoot, t.allFiles, t.unknownSource);
  }

  const sourceFilesForSidebar = buildSourceFilesList(variableTree, t.allFiles);

  const projectRootForVariablePicker = useMemo(() => {
    return inferProjectRootFromSourceKeys(sourceFilesForSidebar.filter((k) => k !== "all"));
  }, [sourceFilesForSidebar]);

  const sourceFileTree = buildSourceFileTree(
    sourceFilesForSidebar.filter((k) => k !== "all"),
    variableTree.filter((n) => !isInvalidVariableNode(n)),
    projectRootForVariablePicker,
    t.allFiles,
    t.unknownSource,
  );

  // Reset selectedSourceFile if it's no longer in the sidebar list
  useEffect(() => {
    const keys = new Set(sourceFilesForSidebar.map((k) => normalizeSourceKey(k, t.allFiles)));
    if (!keys.has(normalizeSourceKey(selectedSourceFile, t.allFiles))) {
      setSelectedSourceFile("all");
    }
  }, [sourceFilesForSidebar, selectedSourceFile]);

  // ── Command Palette helpers ──────────────────────────────────────────────
  // (getCommandActions + runCommandAction extracted to src/app/commandActions.ts)

  function getFilteredCommandActions() {
    const actions = getCommandActions();
    if (!commandQuery.trim()) return actions;
    const q = commandQuery.toLowerCase();
    return actions.filter((a) =>
      a.title.toLowerCase().includes(q)
      || (a.subtitle || "").toLowerCase().includes(q)
      || a.group.toLowerCase().includes(q)
      || a.keywords.some((k) => k.includes(q))
    );
  }

  // ── Watch Group helpers ──────────────────────────────────────────────────

  function getWatchGroupName(expr: string): string {
    return getWatchGroupNameHelper(expr, language === "zh" ? "全局" : "Global");
  }

  // ── Agent Bridge / Snapshot helpers ──────────────────────────────────────
  // (buildAgentSnapshot, buildAgentPromptFromSnapshot pure logic extracted to src/app/agentSnapshot.ts)

  function buildAgentSnapshot(): AgentSnapshot {
    return buildAgentSnapshotPure({
      profileName: currentProfileName, profilePath: currentProfilePath, profileDirty,
      elfPath, deviceProfile, ocdCfgFile,
      ocdStatus, gdbStatus,
      watchRunning, watchMode, watchInterval, watchVars,
      plotChannelConfig, chartVisibleIds,
      plotXMode, plotYScaleMode, chartWindowSec,
      sessionMarkers, dashboardCanvas, dashboardMode,
      variableTree, selectedSourceFile, variableSearch,
      gdbLogs, ocdLogs, getWatchGroupName,
      connectError, watchError, gdbError, ocdError,
      variableTreeError, symbolsError, agentBridgeError,
    });
  }

  async function writeAgentSnapshot() {
    if (!agentSnapshotPath) {
      setAgentBridgeError("No snapshot path set");
      return;
    }
    try {
      const snapshot = buildAgentSnapshot();
      await writeTextFile(agentSnapshotPath, JSON.stringify(snapshot, null, 2));
      setAgentLastWriteMs(Date.now());
      setAgentBridgeError("");
    } catch (e) {
      setAgentBridgeError(String(e));
    }
  }

  // Agent Bridge auto-write interval
  useEffect(() => {
    if (!agentBridgeEnabled || !agentSnapshotPath) return;
    const id = setInterval(writeAgentSnapshot, Math.max(250, agentSnapshotIntervalMs));
    return () => clearInterval(id);
  }, [agentBridgeEnabled, agentSnapshotPath, agentSnapshotIntervalMs, watchVars, gdbStatus, ocdStatus]);

  // ── Command Palette ──────────────────────────────────────────────────────
  // (isEditableTarget, normalizeKeyCombo, formatShortcut extracted to src/app/keyboardHelpers.ts)

  const commandActionsState: CommandActionsState = {
    ocdStatus, gdbStatus, watchRunning, watchVars,
    selectedWidgetIds, widgetClipboard, dashboardCanvas,
    dashboardUndoStack, dashboardRedoStack, language,
    variableTree, symbols, gdbConnected: gdbStatus.connected_to_target,
  };

  const commandActionsCallbacks: CommandActionsCallbacks = {
    connectToDevice, disconnectDevice, startOpenOcd, stopOpenOcd, startGdb, connectToOpenOcd,
    startWatchPolling, stopWatchPolling, clearChartHistory, clearWatch,
    setAllVariablesVisible, setVariablePickerOpen, loadGlobalVariables,
    setSymbolBrowserOpen, loadElfSymbols, exportWatchDataCsv,
    setPlotXMode, setPlotYScaleMode, setChartVersion,
    newProfile, openProfile, saveProfile, saveProfileAs,
    setSettingsOpen, setDevToolsOpen, setDebugSnapshotOpen, setAgentBridgeOpen,
    resetWorkspaceLayout, applyLayoutPreset,
    newSession, saveSession, openSession,
    setDashboardMode, setActiveLeftTab, saveDashboard, openDashboard, newDashboard,
    undoCanvasChange, redoCanvasChange, copySelectedWidgets, pasteWidgets,
    deleteSelectedWidgets, selectAllWidgets, duplicateSelectedWidgets,
    saveWorkspace, openWorkspace,
  };

  function getCommandActions(): CommandAction[] {
    return buildCommandActions(t, commandActionsState, commandActionsCallbacks);
  }

  function runCommandAction(action: CommandAction) {
    if (!action.enabled) return;
    void Promise.resolve(action.run()).catch((e) => {
      console.error("[command action failed]", action.id, e);
      setProfileMessage({ type: "error", text: String(e) });
    });
  }

  // ── Unified keyboard shortcut handler ───────────────────────────────
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const combo = normalizeKeyCombo(e);
      const editable = isEditableTarget(e.target);

      // Command Palette: always available
      if (combo === "Ctrl+K" || combo === "Ctrl+Shift+P") {
        e.preventDefault(); e.stopPropagation();
        setCommandPaletteOpen((v) => combo === "Ctrl+K" ? !v : true);
        setCommandQuery(""); setCommandSelectedIdx(0);
        return;
      }

      // Command Palette open: Escape closes
      if (commandPaletteOpen && combo === "Escape") {
        e.preventDefault(); setCommandPaletteOpen(false); return;
      }

      // Ctrl+S: save workspace (always, even in input)
      if (combo === "Ctrl+S") {
        e.preventDefault(); e.stopPropagation();
        void saveWorkspace(); return;
      }

      // Ctrl+O: open workspace (always, even in input)
      if (combo === "Ctrl+O") {
        e.preventDefault(); e.stopPropagation();
        void openWorkspace(); return;
      }

      // In editable fields, let browser handle Ctrl+Z/C/V/X/Y/A/D
      if (editable) return;

      // Backspace -> Delete for widget deletion
      const normalized = combo === "Backspace" ? "Delete" : combo;

      // Ctrl+Shift+Z -> redo
      let action = getCommandActions().find((a) => a.shortcut === normalized && a.enabled);
      if (!action && combo === "Ctrl+Shift+Z") {
        action = getCommandActions().find((a) => a.id === "edit.redo" && a.enabled);
      }
      if (!action) return;

      e.preventDefault(); e.stopPropagation();
      runCommandAction(action);
    };

    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [commandPaletteOpen, dashboardCanvas, selectedWidgetId, selectedWidgetIds,
      watchRunning, watchVars, activeLeftTab, ocdStatus, gdbStatus,
      workspaceDirty, dashboardUndoStack, dashboardRedoStack, widgetClipboard]);

  function removeWatch(id: string) {
    setWatchVars((prev) => prev.filter((v) => v.id !== id));
    delete watchHistoryRef.current[id];
    setChartVisibleIds((prev) => { const n = { ...prev }; delete n[id]; return n; });
    setPlotChannelConfig((prev) => { const n = { ...prev }; delete n[id]; return n; });
    if (selectedWatchId === id) setSelectedWatchId(null);
    setChartVersion((v) => v + 1);
  }
  function clearWatch() {
    stopWatchPolling();
    setWatchVars([]);
    watchHistoryRef.current = {};
    setChartVisibleIds({});
    setPlotChannelConfig({});
    setSelectedWatchId(null);
    setChartVersion((v) => v + 1);
  }
  function clearChartHistory() {
    watchHistoryRef.current = {};
    streamHistoryRef.current = {};
    setSessionMarkers([]);
    setChartVersion((v) => v + 1);
  }

  // ── DevTools handlers ───────────────────────────────────────────────────

  async function checkStatus() {
    try { setStatus(await getBackendStatus()); } catch { setStatus(null); }
  }

  async function checkToolchain() {
    try { setTools(await checkToolchainApi()); } catch { setTools([]); }
  }

  async function evaluateExpr() {
    setEvalLoading(true); setEvalError(""); setEvalResult(null);
    try {
      setEvalResult(await evaluateExpression({
        expression, timeout_ms: 2000,
      }));
    } catch (e) { setEvalError(String(e)); } finally { setEvalLoading(false); }
  }

  async function readCpuid() {
    setEvalLoading(true); setEvalError(""); setEvalResult(null); setMemBytesResult(null); setMonitorResult(null);
    try { setEvalResult(await readMemoryU32("0xE000ED00")); }
    catch (e) { setEvalError(String(e)); } finally { setEvalLoading(false); }
  }

  async function readCpuidByBytes() {
    setEvalLoading(true); setEvalError(""); setEvalResult(null); setMemBytesResult(null); setMonitorResult(null);
    try { setMemBytesResult(await readMemoryBytes("0xE000ED00", 4)); }
    catch (e) { setEvalError(String(e)); } finally { setEvalLoading(false); }
  }

  async function readCpuidByMdw() {
    setEvalLoading(true); setEvalError(""); setEvalResult(null); setMemBytesResult(null); setMonitorResult(null);
    try { setMonitorResult(await monitorMdw("0xE000ED00", 1)); }
    catch (e) { setEvalError(String(e)); } finally { setEvalLoading(false); }
  }

  async function sendCustomMiCommand() {
    setGdbError("");
    try { await sendGdbMiCommand(miCommand); }
    catch (e) { setGdbError(String(e)); }
  }

  // ── Render ──────────────────────────────────────────────────────────────

  const ocdOk = ocdStatus.running && ocdStatus.gdb_server_ready;
  const gdbOk = gdbStatus.running && gdbStatus.connected_to_target;
  const isDeviceConnected = ocdStatus.running && gdbStatus.running && gdbStatus.connected_to_target;

  // ── Serial Commands ───────────────────────────────────────────────────
  async function refreshSerialPorts() {
    try { const ports = await listSerialPorts(); setSerialPorts(ports); if (ports.length > 0 && !serialPortName) setSerialPortName(ports[0].portName); } catch (e) { setProfileMessage({ type: "error", text: String(e) }); }
  }
  async function openSerial() {
    if (!serialPortName) { pushToast("error", language === "zh" ? "未选择串口" : "No port selected"); return; }
    try {
      const status = await openSerialApi({ portName: serialPortName, baudRate: Number(serialBaudRate), dataBits: Number(serialDataBits), stopBits: Number(serialStopBits), parity: serialParity, flowControl: serialFlowControl, timeoutMs: 50 });
      setSerialStatus(status);
      if (status.lastError) { pushToast("error", language === "zh" ? "串口打开失败" : "Serial open failed", status.lastError); return; }
      pushToast("success", language === "zh" ? "串口已打开" : "Serial opened", `${serialPortName} @ ${serialBaudRate}`);
      setLogTab("serial");
      setShowLogs(true);
    } catch (e) { pushToast("error", language === "zh" ? "串口打开失败" : "Serial open failed", String(e)); }
  }
  async function closeSerial() {
    try { const status = await closeSerialApi(); setSerialStatus(status); serialAutoOpenedRef.current = false; pushToast("info", language === "zh" ? "串口已关闭" : "Serial closed"); } catch (e) { pushToast("error", language === "zh" ? "串口关闭失败" : "Serial close failed", String(e)); }
  }
  async function refreshSerialStatus() {
    try { const status = await getSerialStatus(); setSerialStatus(status); } catch {}
  }
  async function handleTerminalSend(data: { text: string; mode: "text"|"hex"; newline: "none"|"lf"|"crlf" }) {
    try {
      const encoded = buildSerialTxBytes(data.text, data.mode, data.newline);
      if (encoded.length === 0) return;
      const bytes = Array.from(encoded);
      const status = await writeSerial({ data: bytes });
      setSerialStatus(status);
      const hex = bytes.map(b => b.toString(16).padStart(2, "0").toUpperCase()).join(" ");
      const text = new TextDecoder().decode(encoded);
      appendTerminalLine("tx", text, hex, bytes);
    } catch (e) { appendTerminalLine("system", `TX Error: ${e}`, "", []); }
  }
  function appendTerminalLine(direction: "rx"|"tx"|"system", text: string, hex: string, bytes: number[]) {
    const line = createTerminalLine(direction, text, hex, bytes, `sl-${Date.now()}-${Math.random().toString(36).slice(2,6)}`, Date.now());
    serialTerminalQueueRef.current.push(line);
    if (serialTerminalQueueRef.current.length > 2000) {
      serialTerminalQueueRef.current = serialTerminalQueueRef.current.slice(-1000);
    }
    scheduleSerialUiFlush();
  }
  function scheduleSerialUiFlush() {
    if (serialUiFlushTimerRef.current != null) return;
    const now = performance.now();
    const elapsed = now - lastSerialUiFlushRef.current;
    const delay = Math.max(0, SERIAL_UI_FLUSH_MS - elapsed);
    serialUiFlushTimerRef.current = window.setTimeout(() => {
      serialUiFlushTimerRef.current = null;
      flushSerialUi();
    }, delay);
  }
  function flushSerialUi() {
    lastSerialUiFlushRef.current = performance.now();
    const queuedLines = serialTerminalQueueRef.current;
    serialTerminalQueueRef.current = [];
    const pendingBytes = serialRxBytesPendingRef.current;
    serialRxBytesPendingRef.current = 0;
    if (queuedLines.length > 0) {
      const linesToAppend = queuedLines.length > MAX_TERMINAL_APPEND_PER_FLUSH ? queuedLines.slice(-MAX_TERMINAL_APPEND_PER_FLUSH) : queuedLines;
      setSerialTerminalLines(prev => {
        const next = prev.concat(linesToAppend);
        return next.length > MAX_TERMINAL_LINES ? next.slice(-MAX_TERMINAL_LINES) : next;
      });
    }
    if (pendingBytes > 0) {
      setSerialStatus(prev => ({ ...prev, rxBytes: prev.rxBytes + pendingBytes }));
    }
    if (streamDirtyRef.current) {
      streamDirtyRef.current = false;
      setStreamVariables({ ...streamLatestRef.current });
      setStreamDataVersion(v => v + 1);
    }
    if (serialTerminalQueueRef.current.length > 0 || serialRxBytesPendingRef.current > 0 || streamDirtyRef.current) {
      scheduleSerialUiFlush();
    }
  }

  async function copySerialTerminal() {
    const text = copySerialTerminalText(serialTerminalLines);
    try { await navigator.clipboard.writeText(text); setProfileMessage({ type: "success", text: language === "zh" ? "已复制" : "Copied" }); } catch {}
  }
  async function saveSerialTerminal() {
    try {
      const path = await saveSerialTerminalText(serialTerminalLines);
      if (path) setProfileMessage({ type: "success", text: language === "zh" ? "已保存" : "Saved" });
    } catch {}
  }


  // ── Serial RX Handler ──────────────────────────────────────────────────
  function handleSerialRx(event: SerialRxEvent) {
    const mode = serialDecoderModeRef.current;
    // In binary mode, skip terminal line generation unless terminal is visible and not paused
    // This avoids creating expensive SerialTerminalLine objects for every chunk at high frequency
    const isBinaryMode = mode === "octolink_binary";
    const shouldShowTerminal = !isBinaryMode || (!serialTerminalPausedRef.current && showLogsRef.current && logTabRef.current === "serial");
    if (shouldShowTerminal) {
      const formatted = formatSerialRxForTerminal(event);
      appendTerminalLine("rx", formatted.text, formatted.hex, formatted.bytes);
    }
    serialRxBytesPendingRef.current += event.bytes.length;
    // Auto-open serial console on first data
    if (!serialAutoOpenedRef.current) {
      serialAutoOpenedRef.current = true;
      setLogTab("serial");
      setShowLogs(true);
    }
    // Decode — always accumulate bytes for binary mode regardless of terminal visibility
    if (isBinaryMode) {
      // Use push instead of spread for better performance on large buffers
      const buf = serialDecodeBufferRef.current;
      for (let i = 0; i < event.bytes.length; i++) buf.push(event.bytes[i]);
      decodeOctolinkBinary();
    } else {
      serialDecodeBufferRef.current = [...serialDecodeBufferRef.current, ...event.bytes];
      if (mode === "line_kv") decodeLineKV(event.textLossy);
      else if (mode === "json_lines") decodeJsonLines(event.textLossy);
    }
  }

  function decodeLineKV(text: string) {
    decodeLineKVPairs(text, serialLineBufferRef, (key, name, vt, val, raw) => {
      updateStreamVariable(key, name, vt, val, raw);
    }, appendSystemLine);
  }

  function decodeJsonLines(text: string) {
    decodeJsonLinesPairs(text, serialLineBufferRef, (key, name, vt, val, raw, shape) => {
      updateStreamVariable(key, name, vt, val, raw, shape);
    }, appendSystemLine);
  }

  // ── OctoLink Binary Decoder ────────────────────────────────────────────

  function appendSystemLine(msg: string) { appendTerminalLine("system", msg, "", []); }

  function decodeOctolinkBinary() {
    const m = decoderMetricsRef.current;
    const { frames, remaining } = decodeOctolinkFrames(serialDecodeBufferRef.current, m);
    for (const f of frames) {
      updateStreamVariable(`stream:${f.varId}`, `var_${f.varId}`, f.vt, f.value, `bin:${f.varId}`, f.shape);
    }
    serialDecodeBufferRef.current = remaining;
    throttleCrcLog(m, appendSystemLine);
  }

  function updateStreamVariable(key: string, name: string, valueType: WatchVariable["value_type"], value: unknown, raw: string, shape?: number[]) {
    const now = Date.now();
    const existing = streamLatestRef.current[key];
    const lastValue = computeStreamLastValue(value, raw);
    // Push history points
    const patches = buildStreamHistoryPatches(key, value, raw, now);
    for (const p of patches) {
      if (!streamHistoryRef.current[p.key]) streamHistoryRef.current[p.key] = [];
      streamHistoryRef.current[p.key].push(p.point);
      if (streamHistoryRef.current[p.key].length > MAX_STREAM_HISTORY) streamHistoryRef.current[p.key] = streamHistoryRef.current[p.key].slice(-MAX_STREAM_HISTORY);
    }
    // Hz estimation: track last 20 timestamps per variable
    if (!streamHzTimestampsRef.current[key]) streamHzTimestampsRef.current[key] = [];
    const tsArr = streamHzTimestampsRef.current[key];
    tsArr.push(now);
    if (tsArr.length > 20) tsArr.shift();
    const hz = estimateStreamHz(tsArr);
    const sampleCount = (existing?.sampleCount ?? 0) + 1;
    const nextVar = buildNextStreamVariable(existing, key, name, valueType, lastValue, raw, hz, sampleCount, now, shape);
    // In-place mutation instead of spread — flushSerialUi does the React state update
    streamLatestRef.current[key] = nextVar;
    streamDirtyRef.current = true;
    scheduleSerialUiFlush();
  }

  function clearStreamData(options?: { clearTerminal?: boolean; keepMetadata?: boolean }) {
    const keepMetadata = options?.keepMetadata === true;
    if (keepMetadata) {
      const metadataOnly = buildClearedStreamMetadata(streamLatestRef.current);
      streamLatestRef.current = metadataOnly;
      setStreamVariables({ ...metadataOnly });
    } else {
      streamLatestRef.current = {};
      setStreamVariables({});
    }
    streamHistoryRef.current = {};
    serialDecodeBufferRef.current = [];
    serialLineBufferRef.current = "";
    streamHzTimestampsRef.current = {};
    decoderMetricsRef.current = { ...DEFAULT_DECODER_METRICS };
    setStreamDataVersion(v => v + 1);
    setWorkspaceDirty(true);
    if (options?.clearTerminal) {
      setSerialTerminalLines([]);
    }
    setProfileMessage({
      type: "success",
      text: language === "zh"
        ? (keepMetadata ? "已清空数据流数值与历史" : "已清空数据流变量")
        : (keepMetadata ? "Stream values and history cleared" : "Stream variables cleared"),
    });
  }
  function confirmAndClearStreamData(clearTerminal = false) {
    const ok = window.confirm(
      language === "zh"
        ? "确定清空当前所有数据流变量和历史数据吗？这不会关闭串口，也不会删除仪表盘组件。"
        : "Clear all current stream variables and history? This will not close the serial port or delete dashboard widgets."
    );
    if (!ok) return;
    clearStreamData({ clearTerminal });
  }

  function injectDemoSerialData() {
    for (const evt of buildDemoSerialEvents()) {
      handleSerialRx(evt);
    }
    setProfileMessage({ type: "success", text: language === "zh" ? "已注入演示数据" : "Demo data injected" });
  }

  // ── Stream binding resolver ────────────────────────────────────────────
  type BindingResult = { found: boolean; valueRaw: string | null; numericValue: number | null; arrayValue?: number[] | null; displayValue?: string; valueType?: WatchVariable["value_type"]; status: "ok"|"missing"|"stale"|"error"|"no_data"; lastUpdateMs?: number | null; sourceName?: string; shape?: number[] };

  function getStreamValueByExpression(expression: string): BindingResult {
    return getStreamValueByExpr(expression, streamLatestRef.current);
  }

  function getBindingRuntimeValue(binding: WidgetBinding): BindingResult {
    if (binding.source === "stream" || binding.expression.startsWith("stream:")) {
      return getStreamValueByExpression(binding.expression);
    }
    const v = watchVars.find(w => w.expression === binding.expression);
    if (!v) return { found: false, valueRaw: null, numericValue: null, status: "missing" };
    const raw = v.value ?? null;
    const numeric = parseWatchNumericValue(raw);
    if (v.error || v.last_error) return { found: true, valueRaw: raw, numericValue: numeric, displayValue: raw ?? undefined, valueType: v.value_type, status: "error", lastUpdateMs: v.last_update_ms ?? null };
    if (v.stale) return { found: true, valueRaw: raw, numericValue: numeric, displayValue: raw ?? undefined, valueType: v.value_type, status: "stale", lastUpdateMs: v.last_update_ms ?? null };
    return { found: true, valueRaw: raw, numericValue: numeric, displayValue: raw ?? undefined, valueType: v.value_type, status: raw == null ? "no_data" : "ok", lastUpdateMs: v.last_update_ms ?? null };
  }
  setBindingResolver(getBindingRuntimeValue);

  // ── Dashboard runtime vars (merge stream + GDB watch for widgets) ────
  const streamVirtualWatchVars = useMemo(() => {
    return Object.values(streamVariables).map((sv) => ({
      id: sv.key,
      expression: sv.key,
      enabled: true,
      value_type: sv.valueType,
      value: sv.lastDisplayValue ?? formatStreamDisplayValue(sv.lastValue),
      last_update_ms: sv.lastUpdateMs ?? null,
      success_count: sv.sampleCount ?? 0,
      error_count: 0,
      stale: sv.stale,
    } satisfies WatchVariable));
  }, [streamVariables, _streamDataVersion]);

  const dashboardRuntimeVars = useMemo(() => {
    return [...watchVars, ...streamVirtualWatchVars];
  }, [watchVars, streamVirtualWatchVars]);

  const dashboardRuntimeHistoryRef = useRef<WatchHistoryMap>({});
  dashboardRuntimeHistoryRef.current = {
    ...watchHistoryRef.current,
    ...streamHistoryRef.current,
  };

  const dashboardRuntimeVisibleIds = useMemo(() => {
    const next: Record<string, boolean> = { ...chartVisibleIds };
    for (const sv of Object.values(streamVariables)) {
      if (next[sv.key] === undefined) next[sv.key] = true;
    }
    return next;
  }, [chartVisibleIds, streamVariables, _streamDataVersion]);

  const dashboardRuntimePlotConfig = useMemo(() => {
    const next: Record<string, PlotChannelConfig> = { ...plotChannelConfig };
    let idx = 0;
    for (const sv of Object.values(streamVariables)) {
      if (!next[sv.key]) {
        next[sv.key] = { visible: true, color: CHART_COLORS[idx % CHART_COLORS.length], lineWidth: 1.5, yMode: "auto", yScale: 1 };
      }
      idx++;
    }
    return next;
  }, [plotChannelConfig, streamVariables, _streamDataVersion]);

  // ── Classic Plot merged data (source-aware) ──────────────────────────────
  const classicPlotVars = useMemo(() => {
    if (classicPlotSourceMode === "gdb") return watchVars;
    if (classicPlotSourceMode === "stream") return streamVirtualWatchVars;
    return [...watchVars, ...streamVirtualWatchVars];
  }, [classicPlotSourceMode, watchVars, streamVirtualWatchVars]);

  const classicPlotHistoryRef = useRef<WatchHistoryMap>({});
  classicPlotHistoryRef.current = classicPlotSourceMode === "gdb"
    ? watchHistoryRef.current
    : classicPlotSourceMode === "stream"
      ? streamHistoryRef.current
      : { ...watchHistoryRef.current, ...streamHistoryRef.current };

  const classicPlotVisibleIds = useMemo(() => {
    const next: Record<string, boolean> = { ...chartVisibleIds };
    if (classicPlotSourceMode !== "gdb") {
      for (const sv of Object.values(streamVariables)) {
        const key = `stream:${sv.key}`;
        if (next[key] === undefined) next[key] = true;
      }
    }
    return next;
  }, [chartVisibleIds, streamVariables, classicPlotSourceMode, _streamDataVersion]);

  const classicPlotPlotConfig = useMemo(() => {
    const next: Record<string, PlotChannelConfig> = { ...plotChannelConfig };
    if (classicPlotSourceMode !== "gdb") {
      let idx = watchVars.length;
      for (const sv of Object.values(streamVariables)) {
        const key = `stream:${sv.key}`;
        if (!next[key]) {
          next[key] = { visible: true, color: CHART_COLORS[idx % CHART_COLORS.length], lineWidth: 1.5, yMode: "auto", yScale: 1 };
        }
        idx++;
      }
    }
    return next;
  }, [plotChannelConfig, streamVariables, classicPlotSourceMode, watchVars.length, _streamDataVersion]);

  // Serial event listeners
  useEffect(() => {
    let unlistenRx: (() => void) | undefined;
    let unlistenStatus: (() => void) | undefined;
    safeListen<SerialRxEvent>("serial-rx", (e) => { handleSerialRx(e.payload); }).then(fn => { unlistenRx = fn; });
    safeListen("serial-status-updated", () => refreshSerialStatus()).then(fn => { unlistenStatus = fn; });
    return () => { unlistenRx?.(); unlistenStatus?.(); };
  }, []);
  // Cleanup flush timer on unmount
  useEffect(() => {
    return () => {
      if (serialUiFlushTimerRef.current != null) {
        clearTimeout(serialUiFlushTimerRef.current);
        serialUiFlushTimerRef.current = null;
      }
    };
  }, []);

  return (
    <div className="app-shell">
      <TopBar
        activeMenu={activeMenu}
        onToggleMenu={toggleMenu}
        onSetActiveMenu={setActiveMenu}
        language={language}
        t={t}
        workspaceName={workspaceName}
        workspaceDirty={workspaceDirty}
        currentWorkspacePath={currentWorkspacePath}
        ocdOk={ocdOk}
        ocdStatus={ocdStatus}
        gdbOk={gdbOk}
        gdbStatus={gdbStatus}
        watchRunning={watchRunning}
        watchInterval={watchInterval}
        watchSessionId={watchSessionId}
        onWindowMinimize={handleWindowMinimize}
        onWindowMaximize={handleWindowMaximize}
        onWindowClose={handleWindowClose}
        onStopWindowButtonEvent={stopWindowButtonEvent}
        onOpenRenameWorkspaceDialog={openRenameWorkspaceDialog}
        onNewWorkspace={newWorkspace}
        onOpenWorkspace={openWorkspace}
        onSaveWorkspace={saveWorkspace}
        onSaveWorkspaceAs={saveWorkspaceAs}
        onOpenDashboard={openDashboard}
        onSaveDashboardAs={saveDashboardAs}
        onExportWatchDataCsv={() => exportWatchDataCsv()}
        recentWorkspaces={recentWorkspaces}
        onSetDashboardMode={setDashboardMode}
        onSetActiveLeftTab={setActiveLeftTab}
        onToggleLogs={() => setShowLogs((v) => !v)}
        onShowLogs={() => setShowLogs(true)}
        onSetLogTab={setLogTab}
        onResetWorkspaceLayout={resetWorkspaceLayout}
        onApplyLayoutPreset={applyLayoutPreset}
        layoutPresets={LAYOUT_PRESETS}
        onOpenVariablePicker={() => { setVariablePickerOpen(true); if (variableTree.length === 0 && gdbStatus.running) loadGlobalVariables(); }}
        onOpenSymbolBrowser={() => { setSymbolBrowserOpen(true); if (symbols.length === 0) loadElfSymbols(); }}
        onStartWatch={startWatchPolling}
        onStopWatch={stopWatchPolling}
        onClearWatch={clearWatch}
        onOpenCommandPalette={() => setCommandPaletteOpen(true)}
        onOpenDebugSnapshot={() => setDebugSnapshotOpen(true)}
        onOpenAgentBridge={() => setAgentBridgeOpen(true)}
        onOpenDevTools={() => setDevToolsOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      {/* ── Watch Quick Controls ──────────────────────────────────── */}
      <WatchQuickBar
        language={language}
        t={t as Record<string, string>}
        watchRunning={watchRunning}
        watchVars={watchVars}
        watchInput={watchInput}
        valueType={valueType}
        watchInterval={watchInterval}
        onWatchInputChange={setWatchInput}
        onValueTypeChange={setValueType}
        onWatchIntervalChange={setWatchInterval}
        onAddWatch={addWatch}
        onStartWatch={startWatchPolling}
        onStopWatch={stopWatchPolling}
        onClearWatch={clearWatch}
      />

      {profileMessage && (
        <div className={`profile-toast profile-toast-${profileMessage.type}`}>
          {profileMessage.text}
        </div>
      )}

      <div className="workbench" style={{ gridTemplateColumns: `56px ${workspaceLayout.leftWidth}px 6px minmax(0, 1fr) 6px ${workspaceLayout.rightWidth}px` }}>

        {/* ════════════ LEFT TAB RAIL ════════════ */}
        <div className="left-tab-rail">
          {([
            { id: "device" as LeftWorkbenchTab, icon: "🔌", label: language === "zh" ? "设备" : "Device", shortcut: "Ctrl+1" },
            { id: "variables" as LeftWorkbenchTab, icon: "𝑥", label: language === "zh" ? "变量" : "Variables", shortcut: "Ctrl+2" },
            { id: "watch" as LeftWorkbenchTab, icon: "👁", label: language === "zh" ? "监视" : "Watch", shortcut: "Ctrl+3" },
            { id: "widgets" as LeftWorkbenchTab, icon: "▦", label: language === "zh" ? "组件" : "Widgets", shortcut: "Ctrl+4" },
            { id: "stream" as LeftWorkbenchTab, icon: "⇄", label: language === "zh" ? "串口" : "Stream", shortcut: "Ctrl+5" },
          ]).map(tab => (
            <button key={tab.id} className={`left-tab-button${activeLeftTab === tab.id ? " active" : ""}`}
              onClick={() => setActiveLeftTab(tab.id)} title={`${tab.label} (${formatShortcut(tab.shortcut)})`}>
              <span className="left-tab-icon">{tab.icon}</span>
            </button>
          ))}
        </div>

        {/* ════════════ ACTIVE SIDE PANEL ════════════ */}
        <aside className="active-side-panel">
          <div className="side-panel-header">
            <span className="side-panel-title">{({device:t.deviceTab,variables:language==="zh"?"变量":"Variables",watch:language==="zh"?"监视":"Watch",widgets:t.widgetsTab,stream:t.streamTab})[activeLeftTab]}</span>
            <span className="side-panel-subtitle">{({device:language==="zh"?"连接、路径、状态":"Connect, Paths, Status",variables:language==="zh"?"ELF 变量树与符号":"ELF Variable Tree & Symbols",watch:language==="zh"?"监视表达式与采样":"Watch Expressions & Sampling",widgets:language==="zh"?"仪表盘组件配置":"Dashboard Widget Config",stream:language==="zh"?"串口数据流":"Serial Data Stream"})[activeLeftTab]}</span>
          </div>
          <div className="side-panel-body">

          {activeLeftTab === "device" && (<>
          <DeviceConnectionPanel
            language={language}
            t={t as I18nDict}
            elfPath={elfPath}
            onElfPathChange={setElfPath}
            deviceProfile={deviceProfile}
            deviceProfiles={DEVICE_PROFILES}
            onDeviceProfileSelect={(key) => {
              setDeviceProfile(key);
              const p = DEVICE_PROFILES[key];
              if (p) { setOcdMode(p.ocdMode); if (p.interfaceCfg) setInterfaceCfg(p.interfaceCfg); if (p.targetCfg) setTargetCfg(p.targetCfg); if (p.adapterSpeed) setAdapterSpeed(p.adapterSpeed); if (p.cfgFile) setOcdCfgFile(p.cfgFile); }
            }}
            ocdStatus={ocdStatus}
            gdbStatus={gdbStatus}
            isDeviceConnected={isDeviceConnected}
            connectLoading={connectLoading}
            connectStep={connectStep}
            connectError={connectError}
            disconnectLoading={disconnectLoading}
            ocdMode={ocdMode}
            ocdCfgFile={ocdCfgFile}
            onOcdCfgFileChange={setOcdCfgFile}
            interfaceCfg={interfaceCfg}
            targetCfg={targetCfg}
            adapterSpeed={adapterSpeed}
            ocdLoading={ocdLoading}
            ocdError={ocdError}
            gdbLoading={gdbLoading}
            gdbError={gdbError}
            onPickFile={pickFile}
            onPreviewCommand={previewCommand}
            onConnectToDevice={connectToDevice}
            onDisconnectDevice={disconnectDevice}
            onStartOpenOcd={startOpenOcd}
            onStopOpenOcd={stopOpenOcd}
            onKillAllOpenOcd={killAllOpenOcd}
            onStartGdb={startGdb}
            onStopGdb={stopGdb}
            onConnectToOpenOcd={connectToOpenOcd}
            onContinueTarget={continueTarget}
            onInterruptTarget={interruptTarget}
            onResetHaltTarget={resetHaltTarget}
            onResetRunTarget={resetRunTarget}
          />
          </>)}
          {activeLeftTab === "watch" && (<>
          <WatchTabPanel
            watchInput={watchInput}
            onWatchInputChange={setWatchInput}
            valueType={valueType}
            onValueTypeChange={setValueType}
            onAddWatch={addWatch}
            watchVars={watchVars}
            recentWatchExpressions={recentWatchExpressions}
            symbols={symbols}
            onLoadElfSymbols={loadElfSymbols}
            onSetSymbolBrowserOpen={setSymbolBrowserOpen}
            onBeginExpressionPointerDrag={beginExpressionPointerDrag}
            onMakeExpressionDragPayload={makeExpressionDragPayload}
            onInferValueType={inferValueTypeFromExpression}
            watchMode={watchMode}
            onWatchModeChange={setWatchMode}
            runBeforeHaltMs={runBeforeHaltMs}
            onRunBeforeHaltMsChange={setRunBeforeHaltMs}
            watchRunning={watchRunning}
            onStartWatch={startWatchPolling}
            onStopWatch={stopWatchPolling}
            onClearWatch={clearWatch}
            gdbConnectedToTarget={gdbStatus.connected_to_target}
            watchInterval={watchInterval}
            onWatchIntervalChange={setWatchInterval}
            watchPollInfo={watchPollInfo}
            lastPollStatus={lastPollStatus}
            lastPollElapsed={lastPollElapsed}
            skippedPolls={skippedPolls}
            watchError={watchError}
            selectedWatchId={selectedWatchId}
            watchHistoryRef={watchHistoryRef}
            computeWatchStats={computeWatchStats}
            chartWindowSec={chartWindowSec}
            getPlotConfigForVar={getPlotConfigForVar}
            onUpdatePlotChannelConfig={updatePlotChannelConfig}
            onResetPlotChannelConfig={resetPlotChannelConfig}
            t={t}
          />
          </>)}
          {activeLeftTab === "variables" && (<>
            <VariablesTabPanel
              t={t as I18nDict}
              language={language}
              recentAddedExpressions={recentAddedExpressions}
              onOpenVariablePicker={() => { setVariablePickerOpen(true); if (variableTree.length === 0 && gdbStatus.running) loadGlobalVariables(); }}
              onOpenSymbolBrowser={() => { setSymbolBrowserOpen(true); if (symbols.length === 0) loadElfSymbols(); }}
              onInferValueType={inferValueTypeFromExpression}
              onMakeDragPayload={makeExpressionDragPayload}
              onAddWatchFromTemplate={(expr, vt) => { setWatchInput(expr); setValueType(vt); addWatch(); }}
            />
          </>)}
          {activeLeftTab === "widgets" && (<>
            <WidgetGalleryPanel
              language={language}
              t={t as Record<string, string>}
              paletteDrag={paletteDrag}
              onBeginPalettePointerDrag={beginPalettePointerDrag}
              onAddWidgetAt={addWidgetAt}
              dashboardMode={dashboardMode}
              onSetDashboardMode={setDashboardMode}
              currentDashboardPath={currentDashboardPath}
              dashboardDirty={dashboardDirty}
              dashboardCanvas={dashboardCanvas}
              selectedWidgetId={selectedWidgetId}
            />
          </>)}
          {activeLeftTab === "widgets" && (<>
            <CanvasInfoPanel
              language={language}
              canvasTab={t.canvasTab}
              selectWidgetHint={t.selectWidgetHint}
              dashboardMode={dashboardMode}
              onToggleDashboardMode={() => setDashboardMode(dashboardMode === "dashboard" ? "classic" : "dashboard")}
              currentDashboardPath={currentDashboardPath}
              dashboardDirty={dashboardDirty}
              dashboardCanvas={dashboardCanvas}
              selectedWidgetId={selectedWidgetId}
            />
          </>)}
          {activeLeftTab === "stream" && (<>
            <StreamTabPanel
              language={language}
              t={t as I18nDict}
              serialPortName={serialPortName}
              onSerialPortNameChange={setSerialPortName}
              serialBaudRate={serialBaudRate}
              onSerialBaudRateChange={setSerialBaudRate}
              serialDataBits={serialDataBits}
              onDataBitsChange={setSerialDataBits}
              serialParity={serialParity}
              onParityChange={setSerialParity}
              serialStopBits={serialStopBits}
              onStopBitsChange={setSerialStopBits}
              serialFlowControl={serialFlowControl}
              onFlowControlChange={setSerialFlowControl}
              serialDecoderMode={serialDecoderMode}
              onDecoderModeChange={(m) => { setSerialDecoderMode(m); if (m === "raw") { setLogTab("serial"); setShowLogs(true); } }}
              serialStatus={serialStatus}
              serialPorts={serialPorts}
              streamVariables={streamVariables}
              decoderMetrics={decoderMetricsRef.current}
              onRefreshSerialPorts={refreshSerialPorts}
              onOpenSerial={openSerial}
              onCloseSerial={closeSerial}
              onClearStreamData={confirmAndClearStreamData}
              onInjectDemoData={injectDemoSerialData}
              onOpenSerialConsole={() => { setLogTab("serial"); setShowLogs(true); }}
            />
          </>)}
          {activeLeftTab === "device" && (<>
            <DeviceToolsPanel
              t={t as I18nDict}
              onOpenDebugSnapshot={() => setDebugSnapshotOpen(true)}
              onOpenAgentBridge={() => setAgentBridgeOpen(true)}
              onOpenDevTools={() => setDevToolsOpen(true)}
              onOpenCommandPalette={() => setCommandPaletteOpen(true)}
              onExportCsv={() => exportWatchDataCsv()}
            />
          </>)}
          </div>{/* side-panel-body */}
        </aside>{/* active-side-panel */}

        {/* Resizer: side panel | main */}
        <div className="workspace-resizer vertical" onPointerDown={handleWsResizerDown("left")} />

        {/* ═══════════════════ CENTER STAGE ═══════════════════ */}
        <main className="center-stage" style={{ gridTemplateRows: `minmax(0, 1fr) 6px ${showLogs ? Math.max(120, workspaceLayout.consoleHeight) : 38}px` }}>

          {dashboardMode === "dashboard" ? (<>
            <DashboardCanvasPanel
              dashboardCanvas={dashboardCanvas}
              dashboardGridRef={dashboardGridRef}
              paletteDropPreview={paletteDropPreview}
              draggingWidgetId={draggingWidgetId}
              bindingDropTargetId={bindingDropTargetId}
              marqueeSelection={marqueeSelection}
              t={t}
              language={language}
              selectedWatchId={selectedWatchId}
              chartWindowSec={chartWindowSec}
              chartVersion={chartVersion}
              streamDataVersion={_streamDataVersion}
              autoScaleY={autoScaleY}
              chartYZoom={chartYZoom}
              plotYScaleMode={plotYScaleMode}
              plotXMode={plotXMode}
              plotXZoom={plotXZoom}
              sessionMarkers={sessionMarkers}
              dashboardRuntimeVars={dashboardRuntimeVars}
              dashboardRuntimeHistoryRef={dashboardRuntimeHistoryRef}
              dashboardRuntimeVisibleIds={dashboardRuntimeVisibleIds}
              dashboardRuntimePlotConfig={dashboardRuntimePlotConfig}
              isPrimaryWidget={isPrimaryWidget}
              isWidgetSelected={isWidgetSelected}
              getWidgetBindingSummary={getWidgetBindingSummary}
              beginCanvasMarquee={beginCanvasMarquee}
              onCanvasContext={onCanvasContext}
              handleWidgetExpressionDragOver={handleWidgetExpressionDragOver}
              handleWidgetExpressionDrop={handleWidgetExpressionDrop}
              handleCanvasExpressionDrop={handleCanvasExpressionDrop}
              clientPointToGrid={clientPointToGrid}
              addWidgetAt={addWidgetAt}
              beginWidgetMove={beginWidgetMove}
              beginWidgetResize={beginWidgetResize}
              setSingleWidgetSelection={setSingleWidgetSelection}
              toggleWidgetSelection={toggleWidgetSelection}
              setBindingDropTargetId={setBindingDropTargetId}
              onDashboardWidgetContext={onDashboardWidgetContext}
              onWidgetConfigPatch={(wid, patch) => {
                setDashboardCanvas(prev => ({ ...prev, updatedAt: new Date().toISOString(), widgets: prev.widgets.map(w => w.id === wid ? { ...w, config: { ...w.config, ...patch } } : w) }));
                setWorkspaceDirty(true);
              }}
            />
          {/* Resizer: plot | console */}
          <div className="workspace-resizer horizontal" onPointerDown={handleWsResizerDown("console")} />
          {/* ── Console (Logs) ─────────────────────────────────── */}
          <ConsolePanel
            showLogs={showLogs}
            logTab={logTab}
            autoScrollLogs={autoScrollLogs}
            showVerboseLogs={showVerboseLogs}
            gdbLogs={gdbLogs}
            ocdLogs={ocdLogs}
            gdbLogEndRef={gdbLogEndRef}
            ocdLogEndRef={ocdLogEndRef}
            serialTerminalLines={serialTerminalLines}
            serialStatus={serialStatus}
            serialDecoderMode={serialDecoderMode}
            decoderMetrics={decoderMetricsRef.current}
            serialTerminalPaused={serialTerminalPaused}
            serialTerminalAutoScroll={serialTerminalAutoScroll}
            serialShowTimestamp={serialShowTimestamp}
            serialTerminalViewMode={serialTerminalViewMode}
            serialTxMode={serialTxMode}
            serialTxInput={serialTxInput}
            serialAppendNewline={serialAppendNewline}
            t={t as I18nDict}
            onToggleLogs={() => setShowLogs(!showLogs)}
            onLogTabChange={setLogTab}
            onAutoScrollLogsChange={setAutoScrollLogs}
            onShowVerboseLogsChange={setShowVerboseLogs}
            onTerminalSend={handleTerminalSend}
            onTerminalClear={() => setSerialTerminalLines([])}
            onTerminalCopy={copySerialTerminal}
            onTerminalSave={saveSerialTerminal}
            onTerminalPausedChange={setSerialTerminalPaused}
            onTerminalAutoScrollChange={setSerialTerminalAutoScroll}
            onTerminalShowTimestampChange={setSerialShowTimestamp}
            onTerminalViewModeChange={setSerialTerminalViewMode}
            onTerminalTxModeChange={setSerialTxMode}
            onTerminalTxInputChange={setSerialTxInput}
            onTerminalAppendNewlineChange={setSerialAppendNewline}
          />
          </>) : (<>
          {/* ── Live Plot ──────────────────────────────────────── */}
          <ClassicPlotPanel
            language={language}
            t={t as Record<string, string>}
            classicPlotSourceMode={classicPlotSourceMode}
            onClassicPlotSourceModeChange={(mode) => { setClassicPlotSourceMode(mode); setChartVersion((v) => v + 1); }}
            watchRunning={watchRunning}
            watchVars={watchVars}
            gdbConnectedToTarget={gdbStatus.connected_to_target}
            onStartWatch={startWatchPolling}
            onStopWatch={stopWatchPolling}
            serialStatus={serialStatus}
            onOpenSerial={openSerial}
            onClearChartHistory={clearChartHistory}
            onExportCsvWide={() => exportWatchDataCsv("wide")}
            onExportCsvLong={() => exportWatchDataCsv("long")}
            chartWindowSec={chartWindowSec}
            onChartWindowSecChange={setChartWindowSec}
            plotXMode={plotXMode}
            onPlotXModeChange={(mode) => { setPlotXMode(mode); setChartVersion((v) => v + 1); }}
            autoScaleY={autoScaleY}
            onAutoScaleYChange={setAutoScaleY}
            plotYScaleMode={plotYScaleMode}
            onPlotYScaleModeChange={setPlotYScaleMode}
            chartVisibleIds={chartVisibleIds}
            onChartVisibleIdsChange={setChartVisibleIds}
            chartVersion={chartVersion}
            onChartVersionChange={setChartVersion}
            cursorPhase={cursorPhase}
            onCursorPhaseChange={setCursorPhase}
            cursorA={cursorA}
            onCursorAChange={setCursorA}
            cursorB={cursorB}
            onCursorBChange={setCursorB}
            freezeViewport={freezeViewport}
            onFreezeViewportChange={setFreezeViewport}
            sessionMarkers={sessionMarkers}
            onAddSessionMarker={addSessionMarker}
            streamVariables={streamVariables}
            classicPlotVars={classicPlotVars}
            classicPlotHistoryRef={classicPlotHistoryRef}
            classicPlotVisibleIds={classicPlotVisibleIds}
            classicPlotPlotConfig={classicPlotPlotConfig}
            chartYZoom={chartYZoom}
            onChartYZoomChange={setChartYZoom}
            plotXZoom={plotXZoom}
            onPlotXZoomChange={setPlotXZoom}
            plotXPan={plotXPan}
            onPlotXPanChange={setPlotXPan}
            selectedWatchId={selectedWatchId}
            watchMode={watchMode}
          />

          {/* Resizer: plot | console */}
          <div className="workspace-resizer horizontal" onPointerDown={handleWsResizerDown("console")} />

          {/* ── Console (Logs) ─────────────────────────────────── */}
          <ConsolePanel
            showLogs={showLogs}
            logTab={logTab}
            autoScrollLogs={autoScrollLogs}
            showVerboseLogs={showVerboseLogs}
            gdbLogs={gdbLogs}
            ocdLogs={ocdLogs}
            gdbLogEndRef={gdbLogEndRef}
            ocdLogEndRef={ocdLogEndRef}
            serialTerminalLines={serialTerminalLines}
            serialStatus={serialStatus}
            serialDecoderMode={serialDecoderMode}
            decoderMetrics={decoderMetricsRef.current}
            serialTerminalPaused={serialTerminalPaused}
            serialTerminalAutoScroll={serialTerminalAutoScroll}
            serialShowTimestamp={serialShowTimestamp}
            serialTerminalViewMode={serialTerminalViewMode}
            serialTxMode={serialTxMode}
            serialTxInput={serialTxInput}
            serialAppendNewline={serialAppendNewline}
            t={t as I18nDict}
            onToggleLogs={() => setShowLogs(!showLogs)}
            onLogTabChange={setLogTab}
            onAutoScrollLogsChange={setAutoScrollLogs}
            onShowVerboseLogsChange={setShowVerboseLogs}
            onTerminalSend={handleTerminalSend}
            onTerminalClear={() => setSerialTerminalLines([])}
            onTerminalCopy={copySerialTerminal}
            onTerminalSave={saveSerialTerminal}
            onTerminalPausedChange={setSerialTerminalPaused}
            onTerminalAutoScrollChange={setSerialTerminalAutoScroll}
            onTerminalShowTimestampChange={setSerialShowTimestamp}
            onTerminalViewModeChange={setSerialTerminalViewMode}
            onTerminalTxModeChange={setSerialTxMode}
            onTerminalTxInputChange={setSerialTxInput}
            onTerminalAppendNewlineChange={setSerialAppendNewline}
          />
            </>)}
        </main>

        {/* Resizer: center | right */}
        <div className="workspace-resizer vertical" onPointerDown={handleWsResizerDown("right")} />

        {/* ═══════════════════ RIGHT RAIL ═══════════════════ */}
        <aside className="right-rail">

          {/* ── Multi-Selection Inspector ──────────────────────────── */}
          {dashboardMode === "dashboard" && selectedWidgetIds.length > 1 && (
            <MultiSelectionInspector
              t={t as Record<string, string>}
              selectedCount={selectedWidgetIds.length}
              onTidyArrange={tidyArrangeSelected}
              onAlignSelected={alignSelected}
              onDistributeSelected={distributeSelected}
              onEqualizeSelected={equalizeSelected}
              onDuplicateSelected={duplicateSelectedWidgets}
              onDeleteSelected={deleteSelectedWidgets}
            />
          )}

          {/* ── Data Sources Panel ──────────────────────────────────── */}
          <DataSourcePanel
            watchVars={watchVars}
            streamVariables={streamVariables}
            t={t}
            selectedWidgetId={selectedWidgetId}
            onBindToWidget={(expression, valueType, source, label) => {
              if (selectedWidgetId) bindExpressionToWidget(selectedWidgetId, expression, { valueType, label, source });
              else setProfileMessage({ type: "info", text: t.selectWidgetFirst });
            }}
            onCreateWidget={(type, expression, valueType, source, label, shape) => {
              const w = {
                id: `${type === "numeric_card" ? "nc" : "lp"}-${Date.now()}`,
                type: type as DashboardWidgetType,
                title: label,
                layout: { x: 0, y: 0, w: type === "numeric_card" ? 3 : 8, h: type === "numeric_card" ? 3 : 8 },
                bindings: [makeWidgetBinding(expression, valueType, { source: source, label, shape })],
                config: {},
              };
              commitCanvasChange(prev => ({ ...prev, updatedAt: new Date().toISOString(), widgets: [...prev.widgets, w] }));
              setSelectedWidgetId(w.id);
              setDashboardMode("dashboard");
            }}
            onSetProfileMessage={setProfileMessage}
            onBeginDrag={beginExpressionPointerDrag}
            onRenameStreamVariable={renameStreamVariable}
          />

          {/* ── Watch Variables ──────────────────────────────────── */}
          <WatchSidebarPanel
            watchVars={watchVars}
            selectedWatchId={selectedWatchId}
            watchFilter={watchFilter}
            watchGroupMode={watchGroupMode}
            watchWriteDrafts={watchWriteDrafts}
            watchWriteStatus={watchWriteStatus}
            gdbStatus={gdbStatus}
            language={language}
            chartVisibleIds={chartVisibleIds}
            plotChannelConfig={plotChannelConfig}
            dashboardWidgets={dashboardCanvas.widgets}
            t={t as I18nDict}
            onSetSelectedWatchId={setSelectedWatchId}
            onSetWatchFilter={setWatchFilter}
            onSetWatchGroupMode={(mode) => { setWatchGroupMode(mode); }}
            onSetWatchWriteDrafts={setWatchWriteDrafts}
            onUpdatePlotChannelConfig={updatePlotChannelConfig}
            onRemoveWatch={removeWatch}
            onBindToWidget={(expr, vt) => {
              if (!selectedWidgetId) {
                setProfileMessage({ type: "info", text: language === "zh" ? "请先选择一个组件" : "Select a widget first" });
                setDashboardMode("dashboard");
                return;
              }
              bindExpressionToWidget(selectedWidgetId, expr, { valueType: vt });
            }}
            onCopyVariableName={copyVariableName}
            onWriteWatchVariable={writeWatchVariable}
            onBeginExpressionPointerDrag={beginExpressionPointerDrag}
            onSetMultiWidgetSelection={setMultiWidgetSelection}
            onSetDashboardMode={setDashboardMode}
            onSetGroupPlotVisible={setGroupPlotVisible}
            onClearAllValues={clearAllWatchValues}
          />

          {/* ── Widget Config Panel (dashboard mode) ───────────── */}
          {dashboardMode === "dashboard" && selectedWidgetId && (() => {
            const widget = dashboardCanvas.widgets.find(w => w.id === selectedWidgetId);
            if (!widget) return null;
            return (
              <WidgetInspectorPanel
                widget={widget}
                t={t as I18nDict}
                language={language}
                watchVars={watchVars}
                streamVars={Object.values(streamLatestRef.current)}
                chartWindowSec={chartWindowSec}
                plotXMode={plotXMode}
                plotXZoom={plotXZoom}
                chartYZoom={chartYZoom}
                plotYScaleMode={plotYScaleMode}
                autoScaleY={autoScaleY}
                onUpdateWidgetLayout={updateWidgetLayout}
                onUpdateDashboardWidget={updateDashboardWidget}
                onUpdateWidgetConfig={updateWidgetConfig}
                onBindExpressionToWidget={bindExpressionToWidget}
                onNormalizeWidgetBindings={normalizeWidgetBindings}
                onGetLatestWatchValue={getLatestWatchValue}
                onDuplicateWidget={duplicateDashboardWidget}
                onDeleteWidget={deleteDashboardWidget}
              />
            );
          })()}
        </aside>
      </div>

      {/* ── Developer Tools Modal ───────────────────────────────── */}
      {devToolsOpen && (
        <DevToolsModal
          status={status}
          tools={tools}
          gdbStatus={gdbStatus}
          expression={expression}
          evalLoading={evalLoading}
          evalResult={evalResult}
          memBytesResult={memBytesResult}
          monitorResult={monitorResult}
          evalError={evalError}
          miCommand={miCommand}
          t={t as I18nDict}
          onClose={() => setDevToolsOpen(false)}
          onExpressionChange={setExpression}
          onMiCommandChange={setMiCommand}
          onCheckStatus={checkStatus}
          onCheckToolchain={checkToolchain}
          onEvaluate={evaluateExpr}
          onReadCpuid={readCpuid}
          onReadCpuidByBytes={readCpuidByBytes}
          onReadCpuidByMdw={readCpuidByMdw}
          onSendMiCommand={sendCustomMiCommand}
        />
      )}

      {/* ── Symbol Browser Modal ──────────────────────────────────── */}
      {symbolBrowserOpen && (
        <SymbolBrowserModal
          elfPath={elfPath}
          symbolSearch={symbolSearch}
          symbols={symbols}
          symbolsLoading={symbolsLoading}
          symbolsError={symbolsError}
          includeFunctions={includeFunctions}
          symbolTypeFilter={symbolTypeFilter}
          symbolTypeCache={symbolTypeCache}
          symbolTypeLoading={symbolTypeLoading}
          watchVars={watchVars}
          gdbStatus={gdbStatus}
          t={t as I18nDict}
          onClose={() => setSymbolBrowserOpen(false)}
          onSymbolSearchChange={setSymbolSearch}
          onIncludeFunctionsChange={setIncludeFunctions}
          onSymbolTypeFilterChange={setSymbolTypeFilter}
          onLoadElfSymbols={loadElfSymbols}
          onResolveSymbolType={resolveSymbolType}
          onAddWatchFromSymbol={addWatchFromSymbol}
        />
      )}

      {/* ── Variable Picker Modal ───────────────────────────────── */}
      {variablePickerOpen && (
        <VariablePickerModal
          elfPath={elfPath}
          symbolLoadSource={symbolLoadSource}
          symbolLoadMessage={symbolLoadMessage}
          variableTree={variableTree}
          variableTreeLoading={variableTreeLoading}
          variableTreeError={variableTreeError}
          variableProviderMode={variableProviderMode}
          selectedSourceFile={selectedSourceFile}
          variableSearch={variableSearch}
          expandedVariableIds={expandedVariableIds}
          selectedVariableNodeId={selectedVariableNodeId}
          collapsedVariableFileGroups={collapsedVariableFileGroups}
          collapsedSourceDirs={collapsedSourceDirs}
          pickerLeftWidth={pickerLeftWidth}
          pickerRightWidth={pickerRightWidth}
          projectRootForVariablePicker={projectRootForVariablePicker}
          sourceFileTree={sourceFileTree}
          sourceFilesForSidebar={sourceFilesForSidebar}
          symbolCacheStats={symbolCacheStats}
          recentAddedExpressions={recentAddedExpressions}
          gdbStatus={gdbStatus}
          selectedWidgetId={selectedWidgetId}
          language={language}
          t={t as I18nDict}
          onClose={() => setVariablePickerOpen(false)}
          onSetSelectedSourceFile={setSelectedSourceFile}
          onSetVariableSearch={setVariableSearch}
          onSetCollapsedSourceDirs={setCollapsedSourceDirs}
          onSetCollapsedVariableFileGroups={setCollapsedVariableFileGroups}
          onSetSelectedVariableNodeId={setSelectedVariableNodeId}
          onSetVariableProviderMode={setVariableProviderMode}
          onLoadVariablesWithCache={loadVariablesWithCache}
          onExpandVariableNode={expandVariableNode}
          onAddVariableNodeToWatch={addVariableNodeToWatch}
          onBatchAddDrawableChildren={batchAddDrawableChildren}
          onGetFilteredVariableTree={getFilteredVariableTree}
          onGetGroupedVariableTree={getGroupedVariableTree}
          onNormalizeSourceKey={(k) => normalizeSourceKey(k, t.allFiles)}
          onHasVariablePickerViewFilter={hasVariablePickerViewFilter}
          onGetValidVariableCount={getValidVariableCount}
          onResetVariablePickerViewState={resetVariablePickerViewState}
          onBindExpressionToWidget={bindExpressionToWidget}
          onSetProfileMessage={setProfileMessage}
          onSetDashboardMode={setDashboardMode}
          onAddWatchExpression={addWatchExpression}
          onHandlePickerResizerDown={handlePickerResizerDown}
        />
      )}

      {/* ── Command Palette ────────────────────────────────────────── */}
      {commandPaletteOpen && (() => {
        const filtered = getFilteredCommandActions();
        const grouped = groupCommandActions(filtered);
        return (
          <CommandPaletteModal
            t={t as Record<string, string>}
            commandQuery={commandQuery}
            commandSelectedIdx={commandSelectedIdx}
            filtered={filtered}
            grouped={grouped}
            groupIcons={GROUP_ICONS}
            formatShortcut={formatShortcut}
            onClose={() => setCommandPaletteOpen(false)}
            onQueryChange={(q) => { setCommandQuery(q); setCommandSelectedIdx(0); }}
            onSelectedIdxChange={setCommandSelectedIdx}
            onSelectAction={(a) => { a.run(); setCommandPaletteOpen(false); }}
          />
        );
      })()}

      {/* ── Debug Snapshot Modal ────────────────────────────────────── */}
      {debugSnapshotOpen && (() => {
        const snapshot = buildAgentSnapshot();
        const prompt = buildAgentPromptFromSnapshot(snapshot);
        return (
          <DebugSnapshotModal
            debugSnapshotTab={debugSnapshotTab}
            snapshot={snapshot}
            prompt={prompt}
            t={t as I18nDict}
            onClose={() => setDebugSnapshotOpen(false)}
            onSnapshotTabChange={setDebugSnapshotTab}
            onSetProfileMessage={setProfileMessage}
          />
        );
      })()}

      {/* ── Agent Bridge Modal ─────────────────────────────────────── */}
      {agentBridgeOpen && (
        <AgentBridgeModal
          enabled={agentBridgeEnabled}
          onEnabledChange={setAgentBridgeEnabled}
          snapshotPath={agentSnapshotPath}
          onSnapshotPathChange={setAgentSnapshotPath}
          snapshotIntervalMs={agentSnapshotIntervalMs}
          onSnapshotIntervalMsChange={setAgentSnapshotIntervalMs}
          lastWriteMs={agentLastWriteMs}
          error={agentBridgeError}
          t={t as I18nDict}
          onClose={() => setAgentBridgeOpen(false)}
          onWriteOnce={writeAgentSnapshot}
          onCopyJson={() => { const s = buildAgentSnapshot(); navigator.clipboard.writeText(JSON.stringify(s, null, 2)); setProfileMessage({ type: "success", text: t.copied }); }}
          onCopyAgentPrompt={() => { const s = buildAgentSnapshot(); const p = buildAgentPromptFromSnapshot(s); navigator.clipboard.writeText(p); setProfileMessage({ type: "success", text: t.agentPromptCopied }); }}
        />
      )}

      {/* ── Workspace Rename Modal ─────────────────────────────── */}
      {workspaceRenameOpen && (
        <WorkspaceRenameModal
          draft={workspaceRenameDraft}
          language={language}
          t={t as I18nDict}
          onDraftChange={setWorkspaceRenameDraft}
          onClose={() => setWorkspaceRenameOpen(false)}
          onSubmit={applyWorkspaceRename}
        />
      )}

      {/* ── Settings Modal ─────────────────────────────────────── */}
      {settingsOpen && (
        <SettingsModal
          settingsTab={settingsTab}
          language={language}
          appTheme={appTheme}
          deviceProfile={deviceProfile}
          deviceProfiles={DEVICE_PROFILES}
          chartMaxPoints={chartMaxPoints}
          toolchainBinDir={toolchainBinDir}
          gdbExePath={gdbExePath}
          ocdExePath={ocdExePath}
          ocdScriptsDir={ocdScriptsDir}
          ocdCfgFile={ocdCfgFile}
          ocdExtraCommands={ocdExtraCommands}
          disableTelnetTcl={disableTelnetTcl}
          t={t as I18nDict}
          onClose={() => setSettingsOpen(false)}
          onSettingsTabChange={setSettingsTab}
          onLanguageChange={setLanguage}
          onAppThemeChange={setAppTheme}
          onDeviceProfileSelect={(key) => {
            setDeviceProfile(key);
            const p = DEVICE_PROFILES[key];
            if (p) { setOcdMode(p.ocdMode); if (p.interfaceCfg) setInterfaceCfg(p.interfaceCfg); if (p.targetCfg) setTargetCfg(p.targetCfg); if (p.adapterSpeed) setAdapterSpeed(p.adapterSpeed); if (p.cfgFile) setOcdCfgFile(p.cfgFile); }
          }}
          onChartMaxPointsChange={setChartMaxPoints}
          onToolchainBinDirChange={setToolchainBinDir}
          onGdbExePathChange={setGdbExePath}
          onOcdExePathChange={setOcdExePath}
          onOcdScriptsDirChange={setOcdScriptsDir}
          onOcdCfgFileChange={setOcdCfgFile}
          onOcdExtraCommandsChange={setOcdExtraCommands}
          onDisableTelnetTclChange={setDisableTelnetTcl}
          onPickFile={pickFile}
          onPickDirectory={pickDirectory}
        />
      )}

      {/* ── Widget Palette Modal ────────────────────────────────────── */}
      {/* ── Context Menu ─────────────────────────────────────────── */}
      {dashboardContextMenu && (
        <DashboardContextMenu
          language={language}
          t={t as Record<string, string>}
          contextMenu={dashboardContextMenu}
          selectedWidgetIds={selectedWidgetIds}
          dashboardCanvas={dashboardCanvas}
          onClose={closeContextMenu}
          onDuplicateWidget={duplicateDashboardWidget}
          onDeleteWidget={deleteDashboardWidget}
          onTidyArrange={tidyArrangeSelected}
          onAlignSelected={alignSelected}
          onEqualizeSelected={equalizeSelected}
          onDistributeSelected={distributeSelected}
          onDuplicateSelected={duplicateSelectedWidgets}
          onDeleteSelected={deleteSelectedWidgets}
          onSelectAll={selectAllWidgets}
          onTidyArrangeAll={tidyArrangeSelected}
          onClearSelection={clearWidgetSelection}
          onSetMultiWidgetSelection={setMultiWidgetSelection}
        />
      )}

      {/* ── Expression Drag Ghost ────────────────────────────────── */}
      <ExpressionDragGhost
        active={!!expressionDrag?.active}
        x={expressionDrag?.x ?? 0}
        y={expressionDrag?.y ?? 0}
        label={expressionDrag?.payload.label || expressionDrag?.payload.expression || ""}
      />

      {/* ── Palette Drag Ghost ────────────────────────────────────── */}
      <PaletteDragGhost
        active={!!paletteDrag?.active}
        x={paletteDrag?.x ?? 0}
        y={paletteDrag?.y ?? 0}
        type={paletteDrag?.type ?? "numeric_card"}
        title={paletteDrag ? getWidgetTitle(paletteDrag.type, WIDGET_CATALOG, t as Record<string, string>) : ""}
      />

      {/* ── Toast Stack (bottom-right) ──────────────────────────────── */}
      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}

export default App;
