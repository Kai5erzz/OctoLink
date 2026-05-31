/**
 * Hook for workspace file actions: save, save-as, open, open-recent, new,
 * and startup workspace/snapshot restore.
 * Extracted from src/App.tsx to reduce component size.
 */
import { useState, useEffect, useRef, useCallback } from "react";
import { open, save } from "@tauri-apps/plugin-dialog";
import { readTextFile, writeTextFile } from "./tauriApi";
import { sanitizeFileName, createDefaultWorkspace } from "./workspaceUtils";
import { createDefaultDashboard } from "./dashboardUtils";
import { buildWorkspaceFromParams, applyWorkspaceToState, type SymbolLoadSource } from "./workspaceHelpers";
import type { OctoLinkWorkspace } from "../types/workspace";
import type { WatchVariable, WatchMode } from "../types/gdb";
import type { PlotYScaleMode, PlotXMode, PlotChannelConfig } from "../types/plot";
import type { StreamDecoderMode, StreamVariable, LogTab } from "../types/serial";
import type { DashboardCanvas } from "../types/dashboard";
import type { GdbTypeInfo } from "../types/symbols";
import type { SymbolCacheFile } from "./variableUtils";
import type { LeftWorkbenchTab, WorkspaceLayout } from "./workspaceUtils";

export interface WorkspaceRestoreCallbacks {
  setWorkspaceName: (name: string) => void;
  setElfPath: (v: string) => void;
  setGdbExePath: (v: string) => void;
  setToolchainBinDir: (v: string) => void;
  setOcdExePath: (v: string) => void;
  setOcdScriptsDir: (v: string) => void;
  setOcdMode: (v: "custom" | "split") => void;
  setOcdCfgFile: (v: string) => void;
  setInterfaceCfg: (v: string) => void;
  setTargetCfg: (v: string) => void;
  setAdapterSpeed: (v: string) => void;
  setOcdExtraCommands: (v: string) => void;
  setDisableTelnetTcl: (v: boolean) => void;
  setDeviceProfile: (v: string) => void;
  setWatchMode: (v: WatchMode) => void;
  setWatchInterval: (v: number) => void;
  setWatchVars: (vars: WatchVariable[]) => void;
  setChartVisibleIds: (v: Record<string, boolean>) => void;
  setPlotChannelConfig: (v: Record<string, PlotChannelConfig>) => void;
  setChartWindowSec: (v: number) => void;
  setChartYZoom: (v: number) => void;
  setAutoScaleY: (v: boolean) => void;
  setPlotYScaleMode: (v: PlotYScaleMode) => void;
  setPlotXMode: (v: PlotXMode) => void;
  setPlotXZoom: (v: number) => void;
  setPlotXPan: (v: number) => void;
  setChartVersion: (fn: (v: number) => number) => void;
  setDashboardCanvas: (v: DashboardCanvas) => void;
  setSerialPortName: (v: string) => void;
  setSerialBaudRate: (v: number) => void;
  setSerialDataBits: (v: number) => void;
  setSerialStopBits: (v: number) => void;
  setSerialParity: (v: string) => void;
  setSerialFlowControl: (v: string) => void;
  setSerialDecoderMode: (v: StreamDecoderMode) => void;
  setSerialTerminalViewMode: (v: "text" | "hex" | "mixed") => void;
  setSerialAppendNewline: (v: "none" | "lf" | "crlf") => void;
  setStreamVariables: (v: Record<string, StreamVariable>) => void;
  setStreamLatestRef: (v: Record<string, StreamVariable>) => void;
  setSymbolLoadSource: (v: SymbolLoadSource) => void;
  setSymbolLoadMessage: (v: string) => void;
  setSymbolCacheStats: (fn: (prev: { variables: number; typeInfo: number; expanded: number }) => { variables: number; typeInfo: number; expanded: number }) => void;
  setSymbolCacheRef: (v: SymbolCacheFile | null) => void;
  setSymbolTypeCache: (v: Record<string, GdbTypeInfo>) => void;
  resetVariablePickerViewState: () => void;
  setExpandedVariableIds: (v: Record<string, boolean>) => void;
  setSelectedVariableNodeId: (v: string | null) => void;
  setSymbolSearch: (v: string) => void;
  setIncludeFunctions: (v: boolean) => void;
  setSymbolTypeFilter: (v: "all" | "variables" | "functions") => void;
  setRecentWatchExpressions: (v: string[]) => void;
  setRecentAddedExpressions: (v: string[]) => void;
  setLanguage: (v: "zh" | "en") => void;
  setShowLogs: (v: boolean) => void;
  setLogTab: (v: LogTab) => void;
  setActiveLeftTab: (v: LeftWorkbenchTab) => void;
  setDashboardMode: (v: "classic" | "dashboard") => void;
  setWorkspaceLayout: (v: WorkspaceLayout) => void;
}

export function useWorkspaceFileActions(deps: {
  // Dialog / message / toast
  language: "zh" | "en";
  t: Record<string, string>;
  setProfileMessage: React.Dispatch<React.SetStateAction<{ type: "info" | "error" | "success"; text: string } | null>>;
  pushToast: (type: "error" | "info" | "success" | "warning", title: string, message?: string, timeoutMs?: number) => string;

  // Workspace dirty state (kept in App.tsx to avoid circular dep with useSerialHandlers)
  workspaceDirty: boolean;
  setWorkspaceDirty: React.Dispatch<React.SetStateAction<boolean>>;

  // Path/option state
  elfPath: string;
  gdbExePath: string;
  toolchainBinDir: string;
  ocdExePath: string;
  ocdScriptsDir: string;
  ocdMode: "custom" | "split";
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
  chartVisibleIds: Record<string, boolean>;
  plotChannelConfig: Record<string, PlotChannelConfig>;

  // Plot state
  chartWindowSec: number;
  chartYZoom: number;
  autoScaleY: boolean;
  plotYScaleMode: PlotYScaleMode;
  plotXMode: PlotXMode;
  plotXZoom: number;
  plotXPan: number;

  // Dashboard
  dashboardCanvas: DashboardCanvas;

  // Serial state
  serialPortName: string;
  serialBaudRate: number;
  serialDataBits: number;
  serialStopBits: number;
  serialParity: string;
  serialFlowControl: string;
  serialDecoderMode: StreamDecoderMode;
  serialTerminalViewMode: "text" | "hex" | "mixed";
  serialAppendNewline: "none" | "lf" | "crlf";
  streamLatestRef: React.MutableRefObject<Record<string, StreamVariable>>;

  // Symbol cache
  symbolLoadSource: SymbolLoadSource;
  symbolLoadMessage: string;
  symbolCacheStats: { variables: number; typeInfo: number; expanded: number };
  symbolCacheRef: React.MutableRefObject<SymbolCacheFile | null>;
  symbolTypeCache: Record<string, GdbTypeInfo>;

  // Variable picker state
  selectedSourceFile: string;
  variableSearch: string;
  expandedVariableIds: Record<string, boolean>;
  selectedVariableNodeId: string | null;
  collapsedVariableFileGroups: Record<string, boolean>;
  collapsedSourceDirs: Record<string, boolean>;
  symbolSearch: string;
  includeFunctions: boolean;
  symbolTypeFilter: "all" | "variables" | "functions";
  recentWatchExpressions: string[];
  recentAddedExpressions: string[];

  // UI state
  showLogs: boolean;
  logTab: LogTab;
  activeLeftTab: LeftWorkbenchTab;
  dashboardMode: "classic" | "dashboard";
  workspaceLayout: WorkspaceLayout;

  // Dashboard editor
  setDashboardUndoStack: React.Dispatch<React.SetStateAction<DashboardCanvas[]>>;
  setDashboardRedoStack: React.Dispatch<React.SetStateAction<DashboardCanvas[]>>;
  setSelectedWidgetId: (v: string | null) => void;
  setSelectedWidgetIds: (v: string[]) => void;

  // Restore callbacks (partial — only those not already in deps)
  setElfPath: (v: string) => void;
  setGdbExePath: (v: string) => void;
  setToolchainBinDir: (v: string) => void;
  setOcdExePath: (v: string) => void;
  setOcdScriptsDir: (v: string) => void;
  setOcdMode: (v: "custom" | "split") => void;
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
  setChartVisibleIds: (v: Record<string, boolean>) => void;
  setPlotChannelConfig: (v: Record<string, PlotChannelConfig>) => void;
  setChartWindowSec: (v: number) => void;
  setChartYZoom: (v: number) => void;
  setAutoScaleY: (v: boolean) => void;
  setPlotYScaleMode: (v: PlotYScaleMode) => void;
  setPlotXMode: (v: PlotXMode) => void;
  setPlotXZoom: (v: number) => void;
  setPlotXPan: (v: number) => void;
  setChartVersion: (fn: (v: number) => number) => void;
  setDashboardCanvas: (v: DashboardCanvas) => void;
  setSerialPortName: (v: string) => void;
  setSerialBaudRate: (v: number) => void;
  setSerialDataBits: (v: number) => void;
  setSerialStopBits: (v: number) => void;
  setSerialParity: (v: string) => void;
  setSerialFlowControl: (v: string) => void;
  setSerialDecoderMode: (v: StreamDecoderMode) => void;
  setSerialTerminalViewMode: (v: "text" | "hex" | "mixed") => void;
  setSerialAppendNewline: (v: "none" | "lf" | "crlf") => void;
  setStreamVariables: (v: Record<string, StreamVariable>) => void;
  setSymbolLoadSource: (v: SymbolLoadSource) => void;
  setSymbolLoadMessage: (v: string) => void;
  setSymbolCacheStats: (fn: (prev: { variables: number; typeInfo: number; expanded: number }) => { variables: number; typeInfo: number; expanded: number }) => void;
  setSymbolCacheRef: (v: SymbolCacheFile | null) => void;
  setSymbolTypeCache: (v: Record<string, GdbTypeInfo>) => void;
  resetVariablePickerViewState: () => void;
  setExpandedVariableIds: (v: Record<string, boolean>) => void;
  setSelectedVariableNodeId: (v: string | null) => void;
  setSymbolSearch: (v: string) => void;
  setIncludeFunctions: (v: boolean) => void;
  setSymbolTypeFilter: (v: "all" | "variables" | "functions") => void;
  setRecentWatchExpressions: (v: string[]) => void;
  setRecentAddedExpressions: (v: string[]) => void;
  setLanguage: (v: "zh" | "en") => void;
  setShowLogs: (v: boolean) => void;
  setLogTab: (v: LogTab) => void;
  setActiveLeftTab: (v: LeftWorkbenchTab) => void;
  setDashboardMode: (v: "classic" | "dashboard") => void;
  setWorkspaceLayout: (v: WorkspaceLayout) => void;
}) {
  // ── Workspace state ────────────────────────────────────────────────────
  const [workspaceName, setWorkspaceName] = useState(() => localStorage.getItem("octolink.workspaceName") || "Untitled Workspace");
  useEffect(() => { localStorage.setItem("octolink.workspaceName", workspaceName); }, [workspaceName]);
  const [currentWorkspacePath, setCurrentWorkspacePath] = useState<string | null>(() => localStorage.getItem("octolink.currentWorkspacePath") || null);
  const [recentWorkspaces, setRecentWorkspaces] = useState<Array<{ path: string; name: string; updatedAt: string }>>(() => { try { return JSON.parse(localStorage.getItem("octolink.recentWorkspaces") || "[]"); } catch { return []; } });

  const applyingWorkspaceRef = useRef(false);
  const workspaceLoadedRef = useRef(false);

  // ── Build workspace from current state ────────────────────────────────

  function buildWorkspaceFromState(): OctoLinkWorkspace {
    return buildWorkspaceFromParams({
      name: workspaceName,
      elfPath: deps.elfPath, gdbExePath: deps.gdbExePath, toolchainBinDir: deps.toolchainBinDir,
      ocdExePath: deps.ocdExePath, ocdScriptsDir: deps.ocdScriptsDir,
      ocdMode: deps.ocdMode, ocdCfgFile: deps.ocdCfgFile, interfaceCfg: deps.interfaceCfg,
      targetCfg: deps.targetCfg, adapterSpeed: deps.adapterSpeed,
      ocdExtraCommands: deps.ocdExtraCommands, disableTelnetTcl: deps.disableTelnetTcl,
      deviceProfile: deps.deviceProfile,
      watchMode: deps.watchMode, watchInterval: deps.watchInterval, watchVars: deps.watchVars,
      chartVisibleIds: deps.chartVisibleIds, plotChannelConfig: deps.plotChannelConfig,
      chartWindowSec: deps.chartWindowSec, chartYZoom: deps.chartYZoom,
      autoScaleY: deps.autoScaleY, plotYScaleMode: deps.plotYScaleMode,
      plotXMode: deps.plotXMode, plotXZoom: deps.plotXZoom, plotXPan: deps.plotXPan,
      dashboardCanvas: deps.dashboardCanvas,
      serialPortName: deps.serialPortName, serialBaudRate: deps.serialBaudRate,
      serialDataBits: deps.serialDataBits, serialStopBits: deps.serialStopBits,
      serialParity: deps.serialParity, serialFlowControl: deps.serialFlowControl,
      serialDecoderMode: deps.serialDecoderMode, serialTerminalViewMode: deps.serialTerminalViewMode,
      serialAppendNewline: deps.serialAppendNewline,
      streamLatest: deps.streamLatestRef.current,
      symbolLoadSource: deps.symbolLoadSource, symbolLoadMessage: deps.symbolLoadMessage,
      symbolCacheStats: deps.symbolCacheStats,
      symbolCacheVariables: deps.symbolCacheRef.current?.variables,
      symbolCacheSourceFiles: deps.symbolCacheRef.current?.sourceFiles,
      symbolCacheTypeInfo: deps.symbolCacheRef.current?.typeInfoByExpression,
      symbolCacheExpanded: deps.symbolCacheRef.current?.expandedByExpression,
      selectedSourceFile: deps.selectedSourceFile, variableSearch: deps.variableSearch,
      expandedVariableIds: deps.expandedVariableIds, selectedVariableNodeId: deps.selectedVariableNodeId,
      collapsedVariableFileGroups: deps.collapsedVariableFileGroups, collapsedSourceDirs: deps.collapsedSourceDirs,
      symbolSearch: deps.symbolSearch, includeFunctions: deps.includeFunctions, symbolTypeFilter: deps.symbolTypeFilter,
      recentWatchExpressions: deps.recentWatchExpressions, recentAddedExpressions: deps.recentAddedExpressions,
      language: deps.language, showLogs: deps.showLogs, logTab: deps.logTab,
      activeLeftTab: deps.activeLeftTab, dashboardMode: deps.dashboardMode, workspaceLayout: deps.workspaceLayout,
    });
  }

  // ── Recent workspace helper ──────────────────────────────────────────

  function addRecentWorkspace(path: string, name: string) {
    const rw = { path, name, updatedAt: new Date().toISOString() };
    setRecentWorkspaces(prev => {
      const filtered = prev.filter(r => r.path !== path);
      const next = [rw, ...filtered].slice(0, 10);
      localStorage.setItem("octolink.recentWorkspaces", JSON.stringify(next));
      return next;
    });
  }

  // ── Workspace file actions ──────────────────────────────────────────

  async function writeWorkspaceToPath(path: string, ws: OctoLinkWorkspace) {
    await writeTextFile(path, JSON.stringify(ws, null, 2));
    deps.setWorkspaceDirty(false);
    addRecentWorkspace(path, ws.name);
  }

  async function saveWorkspace() {
    if (!currentWorkspacePath) { await saveWorkspaceAs(); return; }
    const ws = buildWorkspaceFromState();
    await writeWorkspaceToPath(currentWorkspacePath, ws);
    deps.setProfileMessage({ type: "success", text: deps.language === "zh" ? "工作区已保存" : "Workspace saved" });
    deps.pushToast("success", deps.language === "zh" ? "工作区已保存" : "Workspace saved", ws.name);
  }

  async function saveWorkspaceAs() {
    try {
      const ws = buildWorkspaceFromState();
      const defaultName = `${sanitizeFileName(ws.name)}.octolink.json`;
      const selectedPath = await save({ title: deps.language === "zh" ? "工作区另存为" : "Save Workspace As", defaultPath: defaultName, filters: [{ name: "OctoLink Workspace", extensions: ["octolink.json"] }] }) as string | null;
      if (!selectedPath) return;
      await writeWorkspaceToPath(selectedPath, ws);
      setCurrentWorkspacePath(selectedPath);
      localStorage.setItem("octolink.currentWorkspacePath", selectedPath);
      deps.setProfileMessage({ type: "success", text: deps.language === "zh" ? "工作区已保存" : "Workspace saved" });
    } catch (e) { deps.setProfileMessage({ type: "error", text: String(e) }); }
  }

  // Shared body for openWorkspace / openRecentWorkspace
  function applyLoadedWorkspace(ws: OctoLinkWorkspace, sp: string) {
    applyingWorkspaceRef.current = true;
    applyWorkspaceToState(ws, getRestoreCallbacks());
    deps.setDashboardUndoStack([]); deps.setDashboardRedoStack([]);
    setCurrentWorkspacePath(sp);
    localStorage.setItem("octolink.currentWorkspacePath", sp);
    deps.setWorkspaceDirty(false);
    deps.setSelectedWidgetId(null); deps.setSelectedWidgetIds([]);
    addRecentWorkspace(sp, ws.name || "Imported");
    workspaceLoadedRef.current = true;
    applyingWorkspaceRef.current = false;
    deps.setProfileMessage({ type: "success", text: deps.language === "zh" ? "工作区已加载" : "Workspace loaded" });
    deps.pushToast("success", deps.language === "zh" ? "工作区已加载" : "Workspace loaded", ws.name || "");
  }

  function handleWorkspaceFormat(parsed: unknown, sp: string) {
    if ((parsed as Record<string, unknown>)?.kind === "octolink.workspace") {
      applyLoadedWorkspace(parsed as OctoLinkWorkspace, sp);
    } else if ((parsed as Record<string, unknown>)?.kind === "octolink.dashboard") {
      deps.setDashboardCanvas(parsed as DashboardCanvas);
      deps.setWorkspaceDirty(true);
      deps.setProfileMessage({ type: "info", text: deps.language === "zh" ? "已导入旧仪表盘，请另存为工作区" : "Legacy dashboard imported. Save as Workspace." });
    } else {
      deps.setProfileMessage({ type: "error", text: "Unknown file format" });
    }
  }

  async function openWorkspace() {
    try {
      const sp = await open({ title: deps.language === "zh" ? "打开工作区" : "Open Workspace", filters: [{ name: "OctoLink Workspace", extensions: ["octolink.json", "json"] }] }) as string | null;
      if (!sp) return;
      const text = await readTextFile(sp);
      handleWorkspaceFormat(JSON.parse(text), sp);
    } catch (e) { deps.setProfileMessage({ type: "error", text: String(e) }); }
  }

  async function openRecentWorkspace(sp: string) {
    try {
      const text = await readTextFile(sp);
      handleWorkspaceFormat(JSON.parse(text), sp);
    } catch (e) {
      deps.setProfileMessage({ type: "error", text: deps.language === "zh" ? `无法打开工作区: ${sp}` : `Cannot open workspace: ${sp}` });
      setRecentWorkspaces(prev => { const next = prev.filter(r => r.path !== sp); localStorage.setItem("octolink.recentWorkspaces", JSON.stringify(next)); return next; });
    }
  }

  function newWorkspace() {
    const ws = createDefaultWorkspace();
    setWorkspaceName(ws.name);
    setCurrentWorkspacePath(null);
    localStorage.removeItem("octolink.currentWorkspacePath");
    localStorage.removeItem("octolink.lastWorkspaceSnapshot");
    workspaceLoadedRef.current = false;
    deps.setWorkspaceDirty(false);
    deps.setElfPath(""); deps.setGdbExePath(""); deps.setToolchainBinDir("");
    deps.setOcdExePath(""); deps.setOcdScriptsDir(""); deps.setOcdMode("split");
    deps.setWatchVars([]);
    deps.setChartVersion(v => v + 1);
    deps.setDashboardCanvas(createDefaultDashboard());
    deps.setDashboardUndoStack([]); deps.setDashboardRedoStack([]);
    deps.setSelectedWidgetId(null); deps.setSelectedWidgetIds([]);
  }

  // ── Restore callbacks for startup bootstrap ────────────────────────

  const getRestoreCallbacks = useCallback((): WorkspaceRestoreCallbacks => ({
    setWorkspaceName, setElfPath: deps.setElfPath, setGdbExePath: deps.setGdbExePath,
    setToolchainBinDir: deps.setToolchainBinDir,
    setOcdExePath: deps.setOcdExePath, setOcdScriptsDir: deps.setOcdScriptsDir,
    setOcdMode: deps.setOcdMode, setOcdCfgFile: deps.setOcdCfgFile,
    setInterfaceCfg: deps.setInterfaceCfg, setTargetCfg: deps.setTargetCfg,
    setAdapterSpeed: deps.setAdapterSpeed, setOcdExtraCommands: deps.setOcdExtraCommands,
    setDisableTelnetTcl: deps.setDisableTelnetTcl, setDeviceProfile: deps.setDeviceProfile,
    setWatchMode: deps.setWatchMode, setWatchInterval: deps.setWatchInterval,
    setWatchVars: deps.setWatchVars, setChartVisibleIds: deps.setChartVisibleIds,
    setPlotChannelConfig: deps.setPlotChannelConfig,
    setChartWindowSec: deps.setChartWindowSec, setChartYZoom: deps.setChartYZoom,
    setAutoScaleY: deps.setAutoScaleY, setPlotYScaleMode: deps.setPlotYScaleMode,
    setPlotXMode: deps.setPlotXMode, setPlotXZoom: deps.setPlotXZoom, setPlotXPan: deps.setPlotXPan,
    setChartVersion: deps.setChartVersion,
    setDashboardCanvas: deps.setDashboardCanvas,
    setSerialPortName: deps.setSerialPortName, setSerialBaudRate: deps.setSerialBaudRate,
    setSerialDataBits: deps.setSerialDataBits, setSerialStopBits: deps.setSerialStopBits,
    setSerialParity: deps.setSerialParity, setSerialFlowControl: deps.setSerialFlowControl,
    setSerialDecoderMode: deps.setSerialDecoderMode,
    setSerialTerminalViewMode: deps.setSerialTerminalViewMode,
    setSerialAppendNewline: deps.setSerialAppendNewline,
    setStreamVariables: deps.setStreamVariables,
    setStreamLatestRef: (v: Record<string, StreamVariable>) => { deps.streamLatestRef.current = v; },
    setSymbolLoadSource: deps.setSymbolLoadSource, setSymbolLoadMessage: deps.setSymbolLoadMessage,
    setSymbolCacheStats: deps.setSymbolCacheStats,
    setSymbolCacheRef: (v: SymbolCacheFile | null) => { deps.symbolCacheRef.current = v; },
    setSymbolTypeCache: deps.setSymbolTypeCache,
    resetVariablePickerViewState: deps.resetVariablePickerViewState,
    setExpandedVariableIds: deps.setExpandedVariableIds,
    setSelectedVariableNodeId: deps.setSelectedVariableNodeId,
    setSymbolSearch: deps.setSymbolSearch, setIncludeFunctions: deps.setIncludeFunctions,
    setSymbolTypeFilter: deps.setSymbolTypeFilter,
    setRecentWatchExpressions: deps.setRecentWatchExpressions,
    setRecentAddedExpressions: deps.setRecentAddedExpressions,
    setLanguage: deps.setLanguage, setShowLogs: deps.setShowLogs, setLogTab: deps.setLogTab,
    setActiveLeftTab: deps.setActiveLeftTab, setDashboardMode: deps.setDashboardMode,
    setWorkspaceLayout: deps.setWorkspaceLayout,
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), []);

  // ── Startup bootstrap: workspace file > snapshot > profile ──────────────
  useEffect(() => {
    void (async () => {
      const savedPath = localStorage.getItem("octolink.currentWorkspacePath");
      if (savedPath) {
        try {
          const contents = await readTextFile(savedPath);
          const parsed = JSON.parse(contents);
          if (parsed?.kind === "octolink.workspace") {
            const ws = parsed as OctoLinkWorkspace;
            applyingWorkspaceRef.current = true;
            applyWorkspaceToState(ws, getRestoreCallbacks());
            workspaceLoadedRef.current = true;
            applyingWorkspaceRef.current = false;
            deps.setWorkspaceDirty(false);
            deps.setProfileMessage({ type: "success", text: deps.language === "zh" ? `已自动加载工作区：${ws.name || savedPath}` : `Loaded workspace: ${ws.name || savedPath}` });
            return;
          }
        } catch (e) {
          console.warn("[workspace startup] failed to load workspace file", savedPath, e);
          localStorage.removeItem("octolink.currentWorkspacePath");
        }
      }

      // Fallback: try the localStorage snapshot
      try {
        const raw = localStorage.getItem("octolink.lastWorkspaceSnapshot");
        if (!raw) return;
        const { ws } = JSON.parse(raw) as { ws: OctoLinkWorkspace; path: string | null; updatedAt: string };
        if (!ws || ws.kind !== "octolink.workspace") return;
        applyingWorkspaceRef.current = true;
        applyWorkspaceToState(ws, getRestoreCallbacks());
        workspaceLoadedRef.current = true;
        applyingWorkspaceRef.current = false;
        deps.setProfileMessage({ type: "info", text: deps.t.restoreWorkspaceCache });
      } catch {}
    })();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Auto-save workspace snapshot to localStorage ──────────────────────
  const cacheSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!deps.workspaceDirty) return;
    if (cacheSaveTimerRef.current) clearTimeout(cacheSaveTimerRef.current);
    cacheSaveTimerRef.current = setTimeout(() => {
      try {
        const ws = buildWorkspaceFromState();
        localStorage.setItem("octolink.lastWorkspaceSnapshot", JSON.stringify({ ws, path: currentWorkspacePath, updatedAt: new Date().toISOString() }));
      } catch {}
    }, 500);
    return () => { if (cacheSaveTimerRef.current) clearTimeout(cacheSaveTimerRef.current); };
  }, [deps.workspaceDirty, deps.dashboardCanvas, deps.watchVars, deps.streamLatestRef, deps.symbolLoadSource, deps.symbolLoadMessage, deps.symbolCacheStats, deps.symbolTypeCache, deps.selectedSourceFile, deps.variableSearch, deps.expandedVariableIds, deps.selectedVariableNodeId, deps.collapsedVariableFileGroups, deps.collapsedSourceDirs, deps.symbolSearch, deps.includeFunctions, deps.symbolTypeFilter, deps.recentWatchExpressions, deps.recentAddedExpressions, deps.plotXZoom]);

  return {
    workspaceName, setWorkspaceName,
    currentWorkspacePath, setCurrentWorkspacePath,
    recentWorkspaces,
    applyingWorkspaceRef, workspaceLoadedRef,
    buildWorkspaceFromState, saveWorkspace, saveWorkspaceAs,
    openWorkspace, openRecentWorkspace, newWorkspace, addRecentWorkspace,
  };
}
