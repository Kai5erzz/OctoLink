/**
 * Pure helpers for building and restoring workspace objects.
 * No React state, no Tauri calls, no side effects.
 */
import type { OctoLinkWorkspace } from "../types/workspace";
import type { WatchVariable, WatchMode } from "../types/gdb";
import type { PlotYScaleMode, PlotXMode, PlotChannelConfig } from "../types/plot";
import type { StreamDecoderMode, StreamVariable, LogTab } from "../types/serial";
import type { DashboardCanvas } from "../types/dashboard";
import type { GdbTypeInfo, GdbExpandExpressionResult, GdbVariableSymbol } from "../types/symbols";
import { SYMBOL_CACHE_PARSER_VERSION } from "./variableUtils";
import type { SymbolCacheFile } from "./variableUtils";
import type { LeftWorkbenchTab, WorkspaceLayout } from "./workspaceUtils";
import { coerceLeftTab } from "./workspaceUtils";
import { CHART_COLORS } from "./constants";
import { defaultStreamBindingForKey } from "./serialHandlers";

// ── Workspace builder ───────────────────────────────────────────────────

export type SymbolLoadSource = "none" | "cache" | "offline-gdb" | "offline-gdb+nm" | "runtime-gdb" | "fallback-runtime" | "nm-fallback" | "error" | "workspace";

export interface WorkspaceBuildParams {
  name: string;
  elfPath: string;
  gdbExePath: string;
  toolchainBinDir: string;
  ocdExePath: string;
  ocdScriptsDir: string;
  ocdMode: string;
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
  chartVisibleIds: Record<string, boolean>;
  plotChannelConfig: Record<string, PlotChannelConfig>;
  chartWindowSec: number;
  chartYZoom: number;
  autoScaleY: boolean;
  plotYScaleMode: PlotYScaleMode;
  plotXMode: PlotXMode;
  plotXZoom: number;
  plotXPan: number;
  dashboardCanvas: DashboardCanvas;
  serialPortName: string;
  serialBaudRate: number;
  serialDataBits: number;
  serialStopBits: number;
  serialParity: string;
  serialFlowControl: string;
  serialDecoderMode: StreamDecoderMode;
  serialTerminalViewMode: "text" | "hex" | "mixed";
  serialAppendNewline: "none" | "lf" | "crlf";
  streamLatest: Record<string, StreamVariable>;
  symbolLoadSource: SymbolLoadSource;
  symbolLoadMessage: string;
  symbolCacheStats: { variables: number; typeInfo: number; expanded: number };
  symbolCacheVariables: GdbVariableSymbol[] | undefined;
  symbolCacheSourceFiles: string[] | undefined;
  symbolCacheTypeInfo: Record<string, GdbTypeInfo> | undefined;
  symbolCacheExpanded: Record<string, GdbExpandExpressionResult> | undefined;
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
  language: "zh" | "en";
  showLogs: boolean;
  logTab: string;
  activeLeftTab: LeftWorkbenchTab;
  dashboardMode: "classic" | "dashboard";
  workspaceLayout: WorkspaceLayout;
}

export function buildWorkspaceFromParams(p: WorkspaceBuildParams): OctoLinkWorkspace {
  return {
    kind: "octolink.workspace",
    schemaVersion: 1,
    name: p.name,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    paths: {
      elfPath: p.elfPath, gdbExePath: p.gdbExePath, toolchainBinDir: p.toolchainBinDir,
      openocdExePath: p.ocdExePath, openocdScriptsDir: p.ocdScriptsDir,
    },
    openocd: {
      mode: p.ocdMode, cfgFile: p.ocdCfgFile, interfaceCfg: p.interfaceCfg,
      targetCfg: p.targetCfg, adapterSpeed: p.adapterSpeed,
      extraCommands: p.ocdExtraCommands, disableTelnetTcl: p.disableTelnetTcl,
      deviceProfile: p.deviceProfile,
    },
    watch: {
      mode: p.watchMode,
      intervalMs: p.watchInterval,
      variables: p.watchVars.map(v => ({
        expression: v.expression,
        valueType: v.value_type,
        enabled: v.enabled,
        plotVisible: p.chartVisibleIds[v.id] === true,
        color: p.plotChannelConfig[v.id]?.color,
        lineWidth: p.plotChannelConfig[v.id]?.lineWidth,
        yMode: p.plotChannelConfig[v.id]?.yMode,
        yMin: p.plotChannelConfig[v.id]?.yMin,
        yMax: p.plotChannelConfig[v.id]?.yMax,
        yScale: p.plotChannelConfig[v.id]?.yScale,
      })),
    },
    plot: {
      windowSec: p.chartWindowSec, yZoom: p.chartYZoom, autoScaleY: p.autoScaleY,
      yScaleMode: p.plotYScaleMode, xMode: p.plotXMode,
      xZoom: p.plotXZoom, xPan: p.plotXPan,
    },
    dashboard: p.dashboardCanvas,
    stream: {
      serial: {
        portName: p.serialPortName, baudRate: p.serialBaudRate,
        dataBits: p.serialDataBits, stopBits: p.serialStopBits,
        parity: p.serialParity, flowControl: p.serialFlowControl,
        decoderMode: p.serialDecoderMode,
        terminalViewMode: p.serialTerminalViewMode,
        appendNewline: p.serialAppendNewline,
      },
      variables: Object.values(p.streamLatest).map(sv => ({
        key: sv.key, varId: sv.varId, name: sv.name,
        displayName: sv.displayName, valueType: sv.valueType,
        unit: sv.unit, shape: sv.shape,
      })),
    },
    symbols: {
      elfPath: p.elfPath,
      parserVersion: SYMBOL_CACHE_PARSER_VERSION,
      loadSource: p.symbolLoadSource,
      loadMessage: p.symbolLoadMessage,
      cacheStats: p.symbolCacheStats,
      variables: p.symbolCacheVariables,
      sourceFiles: p.symbolCacheSourceFiles,
      typeInfoByExpression: p.symbolCacheTypeInfo,
      expandedByExpression: p.symbolCacheExpanded,
      ui: {
        selectedSourceFile: p.selectedSourceFile,
        variableSearch: p.variableSearch,
        expandedVariableIds: p.expandedVariableIds,
        selectedVariableNodeId: p.selectedVariableNodeId,
        collapsedVariableFileGroups: p.collapsedVariableFileGroups,
        collapsedSourceDirs: p.collapsedSourceDirs,
        symbolSearch: p.symbolSearch,
        includeFunctions: p.includeFunctions,
        symbolTypeFilter: p.symbolTypeFilter,
      },
      recent: {
        recentWatchExpressions: p.recentWatchExpressions,
        recentAddedExpressions: p.recentAddedExpressions,
      },
    },
    ui: {
      language: p.language, showLogs: p.showLogs, logTab: p.logTab,
      activeLeftTab: p.activeLeftTab, dashboardMode: p.dashboardMode,
      leftPanelWidth: p.workspaceLayout.leftWidth,
      rightPanelWidth: p.workspaceLayout.rightWidth,
      consoleHeight: p.workspaceLayout.consoleHeight,
    },
  };
}

// ── Workspace state restoration ─────────────────────────────────────────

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

/**
 * Apply a parsed workspace object to component state via callbacks.
 * Shared by openWorkspace, startup bootstrap, and localStorage fallback.
 */
export function applyWorkspaceToState(ws: OctoLinkWorkspace, cbs: WorkspaceRestoreCallbacks): void {
  if (ws.name) cbs.setWorkspaceName(ws.name);

  if (ws.paths) {
    cbs.setElfPath(ws.paths.elfPath || "");
    cbs.setGdbExePath(ws.paths.gdbExePath || "");
    cbs.setToolchainBinDir(ws.paths.toolchainBinDir || "");
    cbs.setOcdExePath(ws.paths.openocdExePath || "");
    cbs.setOcdScriptsDir(ws.paths.openocdScriptsDir || "");
  }

  if (ws.openocd) {
    const o = ws.openocd;
    cbs.setOcdMode((o.mode as "custom" | "split") || "split");
    cbs.setOcdCfgFile(o.cfgFile || "");
    cbs.setInterfaceCfg(o.interfaceCfg || "cmsis-dap.cfg");
    cbs.setTargetCfg(o.targetCfg || "stm32h7x.cfg");
    cbs.setAdapterSpeed(o.adapterSpeed || "10000");
    cbs.setOcdExtraCommands(o.extraCommands || "");
    cbs.setDisableTelnetTcl(o.disableTelnetTcl || false);
    cbs.setDeviceProfile(o.deviceProfile || "");
  }

  if (ws.watch) {
    cbs.setWatchMode(ws.watch.mode as WatchMode || "gdb_display_poll");
    cbs.setWatchInterval(ws.watch.intervalMs || 500);
    if (ws.watch.variables && ws.watch.variables.length > 0) {
      const newVars: WatchVariable[] = [];
      const newVis: Record<string, boolean> = {};
      const newConf: Record<string, PlotChannelConfig> = {};
      ws.watch.variables.forEach((vw, i) => {
        const nid = Date.now().toString(36) + Math.random().toString(36).slice(2, 6) + i;
        newVars.push({
          id: nid, expression: vw.expression,
          value_type: (vw.valueType as WatchVariable["value_type"]) || "u32",
          enabled: vw.enabled !== false,
          success_count: 0, error_count: 0,
        });
        newVis[nid] = vw.plotVisible !== false;
        newConf[nid] = {
          visible: vw.plotVisible !== false,
          color: vw.color || CHART_COLORS[i % CHART_COLORS.length],
          lineWidth: vw.lineWidth || 1.5,
          yMode: (vw.yMode as PlotChannelConfig["yMode"]) || "auto",
          yMin: vw.yMin, yMax: vw.yMax,
          yScale: vw.yScale || 1,
        };
      });
      cbs.setWatchVars(newVars);
      cbs.setChartVisibleIds(newVis);
      cbs.setPlotChannelConfig(newConf);
    }
  }

  if (ws.plot) {
    cbs.setChartWindowSec(ws.plot.windowSec || 10);
    cbs.setChartYZoom(ws.plot.yZoom || 1);
    cbs.setAutoScaleY(ws.plot.autoScaleY !== false);
    if (ws.plot.yScaleMode) cbs.setPlotYScaleMode(ws.plot.yScaleMode as PlotYScaleMode);
    if (ws.plot.xMode) cbs.setPlotXMode(ws.plot.xMode as PlotXMode);
    if (typeof ws.plot.xZoom === "number") cbs.setPlotXZoom(ws.plot.xZoom);
    if (typeof ws.plot.xPan === "number") cbs.setPlotXPan(ws.plot.xPan);
    cbs.setChartVersion(v => v + 1);
  }

  if (ws.dashboard) {
    cbs.setDashboardCanvas(ws.dashboard);
  }

  if (ws.stream) {
    if (ws.stream.serial) {
      const s = ws.stream.serial;
      if (s.portName) cbs.setSerialPortName(s.portName);
      if (s.baudRate) cbs.setSerialBaudRate(s.baudRate);
      if (s.dataBits) cbs.setSerialDataBits(s.dataBits);
      if (s.stopBits) cbs.setSerialStopBits(s.stopBits);
      if (s.parity) cbs.setSerialParity(s.parity);
      if (s.flowControl) cbs.setSerialFlowControl(s.flowControl);
      if (s.decoderMode) cbs.setSerialDecoderMode(s.decoderMode);
      if (s.terminalViewMode) cbs.setSerialTerminalViewMode(s.terminalViewMode);
      if (s.appendNewline) cbs.setSerialAppendNewline(s.appendNewline);
    }
    if (ws.stream.variables) {
      const restored: Record<string, StreamVariable> = {};
      ws.stream.variables.forEach(v => {
        const defaults = defaultStreamBindingForKey(v.key);
        restored[v.key] = {
          key: v.key, varId: v.varId, name: v.name,
          displayName: v.displayName ?? defaults.displayName ?? v.name,
          valueType: v.valueType || "float",
          source: "serial", unit: v.unit ?? defaults.unit, shape: v.shape,
          lastRaw: null, lastValue: null, lastDisplayValue: "—",
          lastUpdateMs: null, sampleCount: 0,
        };
      });
      cbs.setStreamLatestRef(restored);
      cbs.setStreamVariables(restored);
    }
  }

  if (ws.symbols) {
    const sy = ws.symbols;
    const symbolParserVersion = sy.parserVersion || 0;
    const canRestoreExpandedSymbols = symbolParserVersion >= SYMBOL_CACHE_PARSER_VERSION;
    if (sy.loadSource) cbs.setSymbolLoadSource(sy.loadSource as SymbolLoadSource);
    if (sy.loadMessage) cbs.setSymbolLoadMessage(sy.loadMessage);
    if (sy.cacheStats) cbs.setSymbolCacheStats(prev => ({ ...prev, ...sy.cacheStats }));
    if (sy.variables || sy.sourceFiles || sy.typeInfoByExpression || sy.expandedByExpression) {
      cbs.setSymbolCacheRef({
        kind: "octolink.symbol-cache" as const,
        schemaVersion: 1 as const,
        parserVersion: SYMBOL_CACHE_PARSER_VERSION,
        elfPath: sy.elfPath || ws.paths?.elfPath || "",
        elfFingerprint: { size: 0, modifiedMs: 0 },
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
        source: "workspace" as const,
        variables: sy.variables || [],
        sourceFiles: sy.sourceFiles || [],
        typeInfoByExpression: sy.typeInfoByExpression,
        expandedByExpression: canRestoreExpandedSymbols ? sy.expandedByExpression : {},
      });
      if (sy.variables) cbs.setSymbolCacheStats(prev => ({ ...prev, variables: sy.variables!.length }));
      if (sy.typeInfoByExpression) cbs.setSymbolCacheStats(prev => ({ ...prev, typeInfo: Object.keys(sy.typeInfoByExpression!).length }));
      if (canRestoreExpandedSymbols && sy.expandedByExpression) cbs.setSymbolCacheStats(prev => ({ ...prev, expanded: Object.keys(sy.expandedByExpression!).length }));
    }
    if (sy.typeInfoByExpression) cbs.setSymbolTypeCache(sy.typeInfoByExpression);
    if (sy.ui) {
      cbs.resetVariablePickerViewState();
      if (sy.ui.expandedVariableIds) cbs.setExpandedVariableIds(sy.ui.expandedVariableIds);
      if (sy.ui.selectedVariableNodeId !== undefined) cbs.setSelectedVariableNodeId(sy.ui.selectedVariableNodeId);
      if (typeof sy.ui.symbolSearch === "string") cbs.setSymbolSearch(sy.ui.symbolSearch);
      if (typeof sy.ui.includeFunctions === "boolean") cbs.setIncludeFunctions(sy.ui.includeFunctions);
      if (sy.ui.symbolTypeFilter) cbs.setSymbolTypeFilter(sy.ui.symbolTypeFilter);
    }
    if (sy.recent) {
      if (sy.recent.recentWatchExpressions) cbs.setRecentWatchExpressions(sy.recent.recentWatchExpressions);
      if (sy.recent.recentAddedExpressions) cbs.setRecentAddedExpressions(sy.recent.recentAddedExpressions);
    }
  }

  if (ws.ui) {
    if (ws.ui.language) cbs.setLanguage(ws.ui.language);
    if (typeof ws.ui.showLogs === "boolean") cbs.setShowLogs(ws.ui.showLogs);
    if (ws.ui.logTab) cbs.setLogTab(ws.ui.logTab as LogTab);
    if (ws.ui.activeLeftTab) cbs.setActiveLeftTab(coerceLeftTab(ws.ui.activeLeftTab));
    if (ws.ui.dashboardMode) cbs.setDashboardMode(ws.ui.dashboardMode as "classic" | "dashboard");
    if (typeof ws.ui.leftPanelWidth === "number" && typeof ws.ui.rightPanelWidth === "number" && typeof ws.ui.consoleHeight === "number") {
      cbs.setWorkspaceLayout({
        leftWidth: ws.ui.leftPanelWidth,
        rightWidth: ws.ui.rightPanelWidth,
        consoleHeight: ws.ui.consoleHeight,
      });
    }
  }
}
