import { useState, useEffect, useMemo, useRef } from "react";
import { emit, emitTo } from "@tauri-apps/api/event";
import "./App.css";
import "./styles/topbar.css";
import "./styles/console.css";
import "./styles/watch.css";
import "./styles/variables.css";
import "./styles/dashboard.css";
import "./styles/serial.css";
import "./styles/modals.css";
import "./styles/plot.css";
import "./styles/layout.css";
import { TopBarHost } from "./components/layout/TopBarHost";
import LeftTabRail from "./components/layout/LeftTabRail";

// ── Extracted modules ────────────────────────────────────────────────────────

import { i18n } from "./app/i18n";
import type { I18nDict } from "./app/i18n";
import { useSerialHandlers } from "./app/useSerialHandlers";
import { useSerialState } from "./app/useSerialState";
import { useDashboardState } from "./app/useDashboardState";
import {
  LAYOUT_PRESETS,
} from "./app/workspaceUtils";


import type { CommandActionsState, CommandActionsCallbacks } from "./app/commandActions";
import { useWindowControls } from "./app/useWindowControls";
import { useChartState } from "./app/useChartState";
import { usePlotChannelConfig } from "./app/usePlotChannelConfig";
import { useDashboardDerivedData } from "./app/useDashboardDerivedData";
import { useToastStack } from "./app/useToastStack";
import { useLanguageTheme } from "./app/useLanguageTheme";
import { useVariablePickerLayout } from "./app/useVariablePickerLayout";
import { useWorkspaceLayout } from "./app/useWorkspaceLayout";
import { useTopMenu } from "./app/useTopMenu";
import { pickFile } from "./app/filePickerHelpers";
import { useDebugSnapshot } from "./app/useDebugSnapshot";
import { useCommandPalette } from "./app/useCommandPalette";
import { useDevTools } from "./app/useDevTools";
import { useAgentBridge } from "./app/useAgentBridge";
import { buildAgentPromptFromSnapshot } from "./app/agentSnapshot";
import { useSession } from "./app/useSession";
import { useWatchGroupMode } from "./app/useWatchGroupMode";
import { usePlotDisplayConfig } from "./app/usePlotDisplayConfig";
import { useDashboardEditor } from "./app/useDashboardEditor";
import { useRecentAddedExpressions } from "./app/useRecentAddedExpressions";
import { useProfileUI } from "./app/useProfileUI";
import { useWorkspaceRename } from "./app/useWorkspaceRename";
import { useWorkspaceFileActions } from "./app/useWorkspaceFileActions";
import { useDashboardFileActions } from "./app/useDashboardFileActions";
import { useDashboardInteractions } from "./app/useDashboardInteractions";
import { useProfileFileActions } from "./app/useProfileFileActions";
import { useDeviceDebugActions } from "./app/useDeviceDebugActions";
import { useWatchState } from "./app/useWatchState";
import { useWatchActions } from "./app/useWatchActions";
import { useSymbolActions } from "./app/useSymbolActions";
import { useVariablePickerActions } from "./app/useVariablePickerActions";
import { useAgentSnapshotWriter } from "./app/useAgentSnapshotWriter";
import { useMcpDebugLog } from "./app/useMcpDebugLog";
import { useCommandActionsBridge } from "./app/useCommandActionsBridge";
import { useDeviceConfigState } from "./app/useDeviceConfigState";
import { useBackendLogEffects } from "./app/useBackendLogEffects";
import { useStartupProfileRestore } from "./app/useStartupProfileRestore";
import { useDashboardKeyboardShortcuts } from "./app/useDashboardKeyboardShortcuts";
import { useDebugRuntimeState } from "./app/useDebugRuntimeState";
import { useLogUiState } from "./app/useLogUiState";
import { usePlotAutofitListener } from "./app/usePlotAutofitListener";
import { AppModals } from "./components/layout/AppModals";
import { SidePanelContent } from "./components/layout/SidePanelContent";

// ── Types (extracted to src/types/) ──────────────────────────────────────────

import type {
  WatchVariable,
} from "./types/gdb";
import type {
  DashboardWidgetType,
  WidgetBinding,
} from "./types/dashboard";
import { writeGdbVariable, openAgentDebugInspector, openPidTunerWindow, safeListen, setActiveWorkspaceConfig, setTelemetryWatchSetReceipt } from "./app/tauriApi";
// ── Extracted components ────────────────────────────────────────────────────

import { setBindingResolver } from "./components/dashboard/widgets";
import { WatchSidebarPanel } from "./components/variables/WatchSidebarPanel";
import { ConsolePanelHost } from "./components/console/ConsolePanelHost";
import { DataSourcePanel } from "./components/data/DataSourcePanel";
import { MultiSelectionInspector } from "./components/dashboard/MultiSelectionInspector";
import { DashboardCanvasPanel } from "./components/dashboard/DashboardCanvasPanel";
import { WidgetInspectorPanel } from "./components/dashboard/WidgetInspectorPanel";
import { ClassicPlotPanel } from "./components/plot/ClassicPlotPanel";
import { WatchQuickBar } from "./components/variables/WatchQuickBar";
import { openOctoPet } from "./app/tauriApi";

// ── App Component ───────────────────────────────────────────────────────────

function App() {
  const [startupIntroActive, setStartupIntroActive] = useState(true);
  const [octoPetOpenSignal, setOctoPetOpenSignal] = useState(0);

  useEffect(() => {
    const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false;
    const id = window.setTimeout(() => setStartupIntroActive(false), reduceMotion ? 120 : 1450);
    return () => window.clearTimeout(id);
  }, []);

  useEffect(() => {
    const id = window.setTimeout(() => {
      void openOctoPet()
        .then(() => setOctoPetOpenSignal(Date.now()))
        .catch((err) => console.warn("[OctoPet] open failed", err));
    }, 900);
    return () => window.clearTimeout(id);
  }, []);
  // ── Language & Theme ────────────────────────────────────────────────────
  const { language, setLanguage, appTheme, setAppTheme } = useLanguageTheme();

  const t = i18n[language];

  // ── Settings & DevTools (extracted to src/app/useDevTools.ts) ──────────
  const {
    settingsOpen, setSettingsOpen, settingsTab, setSettingsTab,
    devToolsOpen, setDevToolsOpen,
    status, tools,
    miCommand, setMiCommand, expression, setExpression,
    evalLoading, evalResult, memBytesResult, monitorResult, evalError,
    checkStatus, checkToolchain, evaluateExpr,
    readCpuid, readCpuidByBytes, readCpuidByMdw, sendCustomMiCommand,
  } = useDevTools((msg) => setGdbError(msg));

  // ── Top Menu ─────────────────────────────────────────────────────────────
  const { activeMenu, setActiveMenu, toggleMenu } = useTopMenu(() => setSettingsOpen(true));

  // ── Window controls (custom titlebar) ────────────────────────────────────
  const { handleWindowMinimize, handleWindowMaximize, handleWindowClose, stopWindowButtonEvent } = useWindowControls();

  // ── Debug runtime state (extracted to src/app/useDebugRuntimeState.ts) ──
  const {
    connectLoading, setConnectLoading,
    connectStep, setConnectStep,
    connectError, setConnectError,
    disconnectLoading, setDisconnectLoading,
    ocdStatus, setOcdStatus,
    ocdLoading, setOcdLoading,
    ocdError, setOcdError,
    ocdLogs, setOcdLogs,
    ocdLogEndRef,
    elfPath, setElfPath,
    gdbStatus, setGdbStatus,
    gdbLoading, setGdbLoading,
    gdbError, setGdbError,
    gdbLogs, setGdbLogs,
    gdbLogEndRef,
    runBeforeHaltMs, setRunBeforeHaltMs,
    skippedPolls, setSkippedPolls,
  } = useDebugRuntimeState();

  // ── Profile state (extracted to src/app/useProfileUI.ts) ────────────────
  const {
    currentProfilePath, setCurrentProfilePath,
    currentProfileName, setCurrentProfileName,
    profileDirty, setProfileDirty,
    profileMessage, setProfileMessage,
    addRecentProfile,
  } = useProfileUI();

  // ── Plot display config (extracted to src/app/usePlotDisplayConfig.ts) ──
  const {
    chartYZoom, setChartYZoom,
    plotYScaleMode, setPlotYScaleMode,
    plotXMode, setPlotXMode,
    plotXZoom, setPlotXZoom,
    plotXPan, setPlotXPan,
    classicPlotSourceMode, setClassicPlotSourceMode,
    cursorA, setCursorA,
    cursorB, setCursorB,
    cursorPhase, setCursorPhase,
    freezeViewport, setFreezeViewport,
    chartWindowSec, setChartWindowSec,
    autoScaleY, setAutoScaleY,
    chartMaxPoints, setChartMaxPoints,
  } = usePlotDisplayConfig();

  // ── Toast notification system ────────────────────────────────────────────
  const { toasts, pushToast, dismissToast } = useToastStack();

  // ── Device / toolchain / OpenOCD config (extracted to src/app/useDeviceConfigState.ts) ──
  const {
    hadPersistedDeviceConfig,
    gdbExePath, setGdbExePath,
    toolchainBinDir, setToolchainBinDir,
    deviceProfile, setDeviceProfile,
    ocdMode, setOcdMode,
    ocdExePath, setOcdExePath,
    ocdScriptsDir, setOcdScriptsDir,
    ocdCfgFile, setOcdCfgFile,
    ocdExtraCommands, setOcdExtraCommands,
    disableTelnetTcl, setDisableTelnetTcl,
    interfaceCfg, setInterfaceCfg,
    targetCfg, setTargetCfg,
    adapterSpeed, setAdapterSpeed,
  } = useDeviceConfigState();



  // ── Watch state (extracted to src/app/useWatchState.ts) ──────────────────
  const {
    watchVars, setWatchVars,
    watchWriteDrafts, setWatchWriteDrafts,
    watchWriteStatus, setWatchWriteStatus,
    watchInput, setWatchInput,
    valueType, setValueType,
    watchRunning, setWatchRunning,
    watchInterval, setWatchInterval,
    watchError, setWatchError,
    watchMode, setWatchMode,
    watchPollInfo, setWatchPollInfo,
    lastPollStatus, setLastPollStatus,
    lastPollElapsed, setLastPollElapsed,
    displayMapRef,
    watchFilter, setWatchFilter,
    recentWatchExpressions, setRecentWatchExpressions,
    selectedWatchId, setSelectedWatchId,
    watchSessionId, setWatchSessionId,
    watchSessionIdRef,
  } = useWatchState();

  const { recentAddedExpressions, setRecentAddedExpressions, addToRecentAdded } = useRecentAddedExpressions();

  // ── Chart / History state (extracted to src/app/useChartState.ts) ────────
  const {
    watchHistoryRef,
    chartVisibleIds, setChartVisibleIds,
    plotChannelConfig, setPlotChannelConfig,
    chartVersion, setChartVersion,
  } = useChartState(appTheme);

  // ── Dashboard Canvas state (extracted to src/app/useDashboardState.ts) ──
  const {
    dashboardMode, setDashboardMode,
    dashboardCanvas, setDashboardCanvas,
    selectedWidgetId, setSelectedWidgetId,
    currentDashboardPath, setCurrentDashboardPath,
    dashboardDirty, setDashboardDirty,
  } = useDashboardState();

  // ── Dashboard editor (undo/redo, selection, arrange, clipboard) ──
  const {
    dashboardCanvasRef, dashboardUndoStack, setDashboardUndoStack, dashboardRedoStack, setDashboardRedoStack,
    commitCanvasChange, undoCanvasChange, redoCanvasChange, commitUpdateWidgetLayout,
    updateDashboardWidget, deleteDashboardWidget, updateWidgetLayout, duplicateDashboardWidget,
    widgetClipboard, copySelectedWidgets, pasteWidgets,
    selectedWidgetIds, setSelectedWidgetIds,
    clearWidgetSelection, setSingleWidgetSelection, setMultiWidgetSelection, toggleWidgetSelection,
    isWidgetSelected, isPrimaryWidget, selectAllWidgets,
    marqueeSelection, beginCanvasMarquee,
    dashboardContextMenu, closeContextMenu,
    onDashboardWidgetContext, onCanvasContext,
    alignSelected, equalizeSelected, distributeSelected, tidyArrangeSelected,
    deleteSelectedWidgets, duplicateSelectedWidgets,
  } = useDashboardEditor({
    dashboardCanvas, setDashboardCanvas, selectedWidgetId, setSelectedWidgetId,
    setDashboardDirty, setProfileMessage, language,
  });

  // ── Workspace state (workspaceDirty kept here to avoid circular dep with useSerialHandlers) ──
  const [workspaceDirty, setWorkspaceDirty] = useState(false);
  const [pidWatchAutoStartSignal, setPidWatchAutoStartSignal] = useState(0);

  const watchVarsRef=useRef(watchVars);useEffect(()=>{watchVarsRef.current=watchVars;},[watchVars]);
  const watchRunningRef = useRef(watchRunning);useEffect(()=>{watchRunningRef.current=watchRunning;},[watchRunning]);
  const gdbStatusRef = useRef(gdbStatus);useEffect(()=>{gdbStatusRef.current=gdbStatus;},[gdbStatus]);
  const startWatchPollingRef = useRef<() => void>(() => {});

  // ── Left Tab Rail (extracted to src/app/useLogUiState.ts) ─────────────
  const {
    showLogs, setShowLogs,
    logTab, setLogTab,
    autoScrollLogs, setAutoScrollLogs,
    showVerboseLogs, setShowVerboseLogs,
    activeLeftTab, setActiveLeftTab,
  } = useLogUiState();

  // ── Dashboard file actions (extracted to src/app/useDashboardFileActions.ts) ──
  const { newDashboard, saveDashboard, saveDashboardAs, openDashboard } = useDashboardFileActions({
    language, currentDashboardPath, dashboardCanvasRef,
    setDashboardCanvas, setCurrentDashboardPath, setDashboardDirty,
    setSelectedWidgetId, setSelectedWidgetIds,
    setDashboardUndoStack, setDashboardRedoStack,
    setDashboardMode, setProfileMessage,
  });

  // ── Symbol Actions (extracted to src/app/useSymbolActions.ts) ───────────
  const addWatchExpressionRef = useRef<(expression: string, valueTypeOverride?: WatchVariable["value_type"], options?: { plotVisible?: boolean }) => void>(() => {});
  const {
    symbolBrowserOpen, setSymbolBrowserOpen,
    symbols,
    symbolsLoading,
    symbolsError,
    symbolSearch, setSymbolSearch,
    includeFunctions, setIncludeFunctions,
    symbolTypeFilter, setSymbolTypeFilter,
    symbolTypeCache, setSymbolTypeCache,
    symbolTypeLoading,
    symbolLoadSource, setSymbolLoadSource,
    symbolLoadMessage, setSymbolLoadMessage,
    symbolCacheRef, lastSymbolListRef,
    symbolCacheStats, setSymbolCacheStats,
    querySymbolType,
    loadElfSymbols, resolveSymbolType, addWatchFromSymbol,
  } = useSymbolActions({
    elfPath, gdbExePath, toolchainBinDir,
    language, t,
    gdbStatus,
    setProfileMessage,
    addWatchExpressionRef,
  });

  // ── Variable Picker actions (extracted to src/app/useVariablePickerActions.ts) ──
  const {
    variablePickerOpen, setVariablePickerOpen,
    selectedSourceFile, setSelectedSourceFile,
    variableTree,
    variableTreeLoading,
    variableTreeError,
    variableSearch, setVariableSearch,
    expandedVariableIds, setExpandedVariableIds,
    selectedVariableNodeId, setSelectedVariableNodeId,
    collapsedVariableFileGroups, setCollapsedVariableFileGroups,
    collapsedSourceDirs, setCollapsedSourceDirs,
    variableProviderMode, setVariableProviderMode,
    resetVariablePickerViewState,
    getValidVariableCount,
    hasVariablePickerViewFilter,
    loadVariablesWithCache,
    loadGlobalVariables,
    expandVariableNode,
    addVariableNodeToWatch,
    batchAddDrawableChildren,
    getFilteredVariableTree,
    getGroupedVariableTree,
    sourceFilesForSidebar,
    projectRootForVariablePicker,
    sourceFileTree,
  } = useVariablePickerActions({
    elfPath, gdbExePath, toolchainBinDir,
    gdbStatus, language, t,
    setProfileMessage,
    watchVars, setSelectedWatchId,
    addWatchExpressionRef,
    addToRecentAdded,
    symbolLoadSource, setSymbolLoadSource,
    symbolLoadMessage, setSymbolLoadMessage,
    symbolCacheRef, lastSymbolListRef,
    symbolCacheStats, setSymbolCacheStats,
    symbolTypeCache, setSymbolTypeCache,
  });

  // ── Plot autofit listener ─────────────────────────────────────────────
  usePlotAutofitListener(setPlotXMode, setAutoScaleY, setChartYZoom, setChartVersion);

  // ── Variable Picker resizable pane widths ───────────────────────────────
  const { pickerLeftWidth, pickerRightWidth, handlePickerResizerDown } = useVariablePickerLayout();

  // ── Workspace resizable layout ──────────────────────────────────────────
  const {
    workspaceLayout, renderedWorkspaceLayout, setWorkspaceLayout, wsLayoutRef,
    resetWorkspaceLayout, applyLayoutPreset, handleWsResizerDown,
  } = useWorkspaceLayout();

  // ── Command Palette state ────────────────────────────────────────────────
  const {
    commandPaletteOpen, setCommandPaletteOpen,
    commandQuery, setCommandQuery,
    commandSelectedIdx, setCommandSelectedIdx,
    getFilteredCommandActions,
  } = useCommandPalette();

  // ── Agent Bridge state (extracted to src/app/useAgentBridge.ts) ────────
  const {
    agentBridgeOpen, setAgentBridgeOpen,
    agentBridgeEnabled, setAgentBridgeEnabled,
    agentSnapshotPath, setAgentSnapshotPath,
    agentSnapshotIntervalMs, setAgentSnapshotIntervalMs,
    agentLastWriteMs, setAgentLastWriteMs,
    agentBridgeError, setAgentBridgeError,
    autoOpenInspector, setAutoOpenInspector,
    agentApiSettings, updateAgentApiSettings,
  } = useAgentBridge();

  // ── MCP Debug Log (shared across console, side panel, modal) ─────────────
  const mcpLog = useMcpDebugLog();

  // ── Claude Project Setup modal ──────────────────────────────────────────
  const [claudeProjectSetupOpen, setClaudeProjectSetupOpen] = useState(false);

  // ── Debug Snapshot state ─────────────────────────────────────────────────
  const { debugSnapshotOpen, setDebugSnapshotOpen, debugSnapshotTab, setDebugSnapshotTab } = useDebugSnapshot();

  // ── Watch Group state (extracted to src/app/useWatchGroupMode.ts) ────────
  const { watchGroupMode, setWatchGroupMode } = useWatchGroupMode();

  // ── Serial / Stream state (extracted to src/app/useSerialState.ts) ──────
  const {
    serialPorts, setSerialPorts,
    serialStatus, setSerialStatus,
    serialPortName, setSerialPortName,
    serialBaudRate, setSerialBaudRate,
    serialDataBits, setSerialDataBits,
    serialStopBits, setSerialStopBits,
    serialParity, setSerialParity,
    serialFlowControl, setSerialFlowControl,
    serialDecoderMode, setSerialDecoderMode,
    serialTerminalPaused, setSerialTerminalPaused,
    serialTerminalAutoScroll, setSerialTerminalAutoScroll,
    serialTerminalViewMode, setSerialTerminalViewMode,
    serialShowTimestamp, setSerialShowTimestamp,
    serialTxInput, setSerialTxInput,
    serialTxMode, setSerialTxMode,
    serialAppendNewline, setSerialAppendNewline,
  } = useSerialState();
  // ── Serial / Stream handlers (extracted to src/app/useSerialHandlers.ts) ──
  const {
    streamHistoryRef, streamLatestRef, decoderMetricsRef,
    serialTerminalLines, totalReceivedLines,
    streamVariables, setStreamVariables,
    _streamDataVersion,
    refreshSerialPorts, openSerial, closeSerial,
    handleTerminalSend, copySerialTerminal, saveSerialTerminal, clearSerialTerminal,
    confirmAndClearStreamData, injectDemoSerialData,
    getStreamValueByExpression,
  } = useSerialHandlers({
    serialPortName, serialBaudRate, serialDataBits, serialStopBits,
    serialParity, serialFlowControl, serialDecoderMode,
    showLogs, logTab, serialTerminalPaused,
    language, maxStreamHistory: chartMaxPoints,
    setSerialStatus, pushToast, setLogTab, setShowLogs,
    setWorkspaceDirty, setProfileMessage,
  });

  // ── Workspace file actions (extracted to src/app/useWorkspaceFileActions.ts) ──
  const {
    workspaceName, setWorkspaceName,
    currentWorkspacePath,
    recentWorkspaces,
    applyingWorkspaceRef, workspaceLoadedRef,
    saveWorkspace, saveWorkspaceAs,
    openWorkspace, openRecentWorkspace, newWorkspace, addRecentWorkspace,
  } = useWorkspaceFileActions({
    language, t, setProfileMessage, pushToast,
    workspaceDirty, setWorkspaceDirty,
    elfPath, gdbExePath, toolchainBinDir,
    ocdExePath, ocdScriptsDir, ocdMode, ocdCfgFile,
    interfaceCfg, targetCfg, adapterSpeed,
    ocdExtraCommands, disableTelnetTcl, deviceProfile,
    watchMode, watchInterval, watchVars,
    chartVisibleIds, plotChannelConfig,
    chartWindowSec, chartYZoom, autoScaleY, plotYScaleMode,
    plotXMode, plotXZoom, plotXPan,
    dashboardCanvas,
    serialPortName, serialBaudRate, serialDataBits, serialStopBits,
    serialParity, serialFlowControl, serialDecoderMode,
    serialTerminalViewMode, serialAppendNewline,
    streamLatestRef,
    symbolLoadSource, symbolLoadMessage, symbolCacheStats, symbolCacheRef,
    symbolTypeCache,
    selectedSourceFile, variableSearch, expandedVariableIds, selectedVariableNodeId,
    collapsedVariableFileGroups, collapsedSourceDirs,
    symbolSearch, includeFunctions, symbolTypeFilter,
    recentWatchExpressions, recentAddedExpressions,
    showLogs, logTab, activeLeftTab, dashboardMode, workspaceLayout,
    setDashboardUndoStack, setDashboardRedoStack,
    setSelectedWidgetId, setSelectedWidgetIds,
    setElfPath, setGdbExePath, setToolchainBinDir,
    setOcdExePath, setOcdScriptsDir, setOcdMode, setOcdCfgFile,
    setInterfaceCfg, setTargetCfg, setAdapterSpeed, setOcdExtraCommands,
    setDisableTelnetTcl, setDeviceProfile,
    setWatchMode, setWatchInterval, setWatchVars,
    setChartVisibleIds, setPlotChannelConfig,
    setChartWindowSec, setChartYZoom, setAutoScaleY, setPlotYScaleMode,
    setPlotXMode, setPlotXZoom, setPlotXPan, setChartVersion,
    setDashboardCanvas,
    setSerialPortName, setSerialBaudRate, setSerialDataBits, setSerialStopBits,
    setSerialParity, setSerialFlowControl, setSerialDecoderMode,
    setSerialTerminalViewMode, setSerialAppendNewline,
    setStreamVariables,
    setSymbolLoadSource, setSymbolLoadMessage, setSymbolCacheStats,
    setSymbolCacheRef: (v) => { symbolCacheRef.current = v; }, setSymbolTypeCache,
    resetVariablePickerViewState, setExpandedVariableIds, setSelectedVariableNodeId,
    setSymbolSearch, setIncludeFunctions, setSymbolTypeFilter,
    setRecentWatchExpressions, setRecentAddedExpressions,
    setLanguage, setShowLogs, setLogTab, setActiveLeftTab, setDashboardMode, setWorkspaceLayout,
  });

  // ── Keyboard shortcuts (extracted to src/app/useDashboardKeyboardShortcuts.ts) ──
  const octoPetSerialCountersRef = useRef({ rxBytes: 0, txBytes: 0 });

  // Derive a primitive boolean so the effect below only re-runs when the
  // actual "writing" state changes, not on every watchWriteStatus reference bump.
  const isAnyWriting = useMemo(
    () => Object.values(watchWriteStatus).some((v) => v?.state === "writing"),
    [watchWriteStatus],
  );
  const activeWritingExpression = useMemo(() => {
    const entry = Object.entries(watchWriteStatus).find(([, v]) => v?.state === "writing");
    if (!entry) return "";
    return watchVars.find((v) => v.id === entry[0])?.expression ?? "";
  }, [watchVars, watchWriteStatus]);
  const activeWatchLabel = useMemo(() => {
    const names = watchVars.map((v) => v.expression.toLowerCase());
    const preferred = ["yaw", "pitch", "roll", "kp", "ki", "kd"].find((name) => names.some((expr) => expr.includes(name)));
    return preferred ? `watching ${preferred}` : "watching vars";
  }, [watchVars]);

  useEffect(() => {
    let mood: "wandering" | "debugging" | "breakpoint" | "error" | "writing" | "receiving" | "mcp" | "reading" | "serial" = "wandering";
    let label: string | undefined;
    let ttlMs: number | undefined;
    const prevCounters = octoPetSerialCountersRef.current;
    const rxChanged = serialStatus.open && serialStatus.rxBytes > prevCounters.rxBytes;
    const txChanged = serialStatus.open && serialStatus.txBytes > prevCounters.txBytes;
    octoPetSerialCountersRef.current = {
      rxBytes: serialStatus.rxBytes,
      txBytes: serialStatus.txBytes,
    };

    if (gdbError || ocdError || serialStatus.lastError || agentBridgeError) {
      mood = "error";
    } else if (isAnyWriting) {
      mood = "writing";
      const expr = activeWritingExpression.toLowerCase();
      if (expr.includes("kp")) label = "writing kp";
      else if (expr.includes("ki")) label = "writing ki";
      else if (expr.includes("kd")) label = "writing kd";
      else if (activeWritingExpression) label = `writing ${activeWritingExpression.slice(0, 18)}`;
      ttlMs = 1600;
    } else if (rxChanged) {
      mood = "receiving";
      label = "reading stream";
      ttlMs = 1300;
    } else if (txChanged) {
      mood = "writing";
      label = "sending packet";
      ttlMs = 1200;
    } else if (watchRunning) {
      mood = "reading";
      label = activeWatchLabel;
    } else if (gdbStatus.connected_to_target || gdbStatus.running) {
      mood = "debugging";
      label = gdbStatus.target_state === "running" ? "debugging" : "target stopped";
    } else if (agentBridgeEnabled) {
      mood = "mcp";
      label = "bridge ready";
    }

    const id = window.setTimeout(() => {
      const payload = { mood, label, ttlMs };
      void emitTo("octopet", "octopet-status", payload)
        .catch(() => emit("octopet-status", payload))
        .catch(() => {});
    }, 40);
    return () => window.clearTimeout(id);
  }, [
    agentBridgeEnabled,
    agentBridgeError,
    gdbError,
    gdbStatus.connected_to_target,
    gdbStatus.running,
    gdbStatus.target_state,
    activeWatchLabel,
    activeWritingExpression,
    isAnyWriting,
    ocdError,
    serialStatus.lastError,
    serialStatus.open,
    serialStatus.rxBytes,
    serialStatus.txBytes,
    watchRunning,
    octoPetOpenSignal,
  ]);

  useDashboardKeyboardShortcuts({
    dashboardMode, selectedWidgetIds, dashboardCanvas,
    dashboardUndoStack, dashboardRedoStack,
    saveWorkspace, undoCanvasChange, redoCanvasChange,
    copySelectedWidgets, pasteWidgets, duplicateSelectedWidgets,
    selectAllWidgets, deleteSelectedWidgets, commitUpdateWidgetLayout,
  });

  // ── Workspace rename (extracted to src/app/useWorkspaceRename.ts) ──────
  const {
    workspaceRenameOpen, setWorkspaceRenameOpen,
    workspaceRenameDraft, setWorkspaceRenameDraft,
    openRenameWorkspaceDialog, applyWorkspaceRename,
  } = useWorkspaceRename({
    workspaceName,
    language,
    setProfileMessage,
    onRename(name) {
      setWorkspaceName(name);
      localStorage.setItem("octolink.workspaceName", name);
      setWorkspaceDirty(true);
      if (currentWorkspacePath) addRecentWorkspace(currentWorkspacePath, name);
      setProfileMessage({ type: "success", text: language === "zh" ? "工作区已重命名" : "Workspace renamed" });
    },
  });

  function updateStreamVariableBinding(key: string, patch: { displayName?: string; unit?: string }) {
    const existing = streamLatestRef.current[key];
    if (!existing) return;
    const displayName = patch.displayName !== undefined ? (patch.displayName.trim() || existing.name) : existing.displayName;
    const unit = patch.unit !== undefined ? (patch.unit.trim() || undefined) : existing.unit;
    streamLatestRef.current = {
      ...streamLatestRef.current,
      [key]: { ...existing, displayName, unit },
    };
    setStreamVariables(streamLatestRef.current);
    setWorkspaceDirty(true);
  }

  // ── Plot channel config (depends on chart state from useChartState) ──
  const { getPlotConfigForVar, updatePlotChannelConfig, resetPlotChannelConfig, setGroupPlotVisible, setAllVariablesVisible } = usePlotChannelConfig({
    chartVisibleIds, setChartVisibleIds, plotChannelConfig, setPlotChannelConfig, setChartVersion, watchVars,
  });

  // ── Session System (extracted to src/app/useSession.ts) ────────────────
  const {
    sessionName,
    sessionMarkers, setSessionMarkers,
    saveSession, openSession, newSession, addSessionMarker,
  } = useSession({
    watchHistoryRef, watchSessionIdRef, setChartVersion,
    setWorkspaceLayout, wsLayoutRef,
    currentProfileName, elfPath, watchVars, chartVisibleIds,
    language, setProfileMessage, t,
  });

  // ── Profile file actions (extracted to src/app/useProfileFileActions.ts) ──
  const {
    applyingProfileRef,
    applyProfile,
    newProfile,
    openProfile,
    saveProfile,
    saveProfileAs,
    exportWatchDataCsv,
  } = useProfileFileActions({
    language, t,
    currentProfilePath, currentProfileName,
    setCurrentProfilePath, setCurrentProfileName,
    setProfileDirty, setProfileMessage, addRecentProfile,
    pushToast,
    setActiveMenu: setActiveMenu as (v: string | null) => void,
    workspaceLoadedRef, applyingWorkspaceRef,
    watchHistoryRef, streamHistoryRef, streamLatestRef,
    setConnectStep, setConnectError,
    sessionMarkers,
    workspaceName, sessionName,
    elfPath, gdbExePath, toolchainBinDir,
    ocdMode, ocdExePath, ocdScriptsDir, ocdCfgFile,
    interfaceCfg, targetCfg, adapterSpeed,
    ocdExtraCommands, disableTelnetTcl, deviceProfile,
    watchMode, watchInterval, watchVars,
    chartVisibleIds, plotChannelConfig,
    chartWindowSec, chartYZoom, autoScaleY, plotYScaleMode,
    plotXMode, plotXZoom,
    showLogs, logTab,
    setElfPath, setGdbExePath, setToolchainBinDir,
    setOcdMode, setOcdExePath, setOcdScriptsDir, setOcdCfgFile,
    setInterfaceCfg, setTargetCfg, setAdapterSpeed,
    setOcdExtraCommands, setDisableTelnetTcl, setDeviceProfile,
    setWatchMode, setWatchInterval, setWatchVars,
    setChartVisibleIds, setPlotChannelConfig,
    setChartWindowSec, setChartYZoom, setAutoScaleY, setPlotYScaleMode,
    setPlotXMode, setPlotXZoom, setChartVersion,
    setSelectedWatchId, setWatchRunning,
    setLanguage, setShowLogs, setLogTab,
  });

  // ── Startup / Profile restore (extracted to src/app/useStartupProfileRestore.ts) ──
  useStartupProfileRestore({
    applyingProfileRef, applyingWorkspaceRef, workspaceLoadedRef,
    applyProfile, setCurrentProfilePath, setCurrentProfileName,
    addRecentProfile, setProfileDirty, setProfileMessage,
    elfPath, gdbExePath, toolchainBinDir,
    ocdMode, ocdExePath, ocdScriptsDir, ocdCfgFile,
    interfaceCfg, targetCfg, adapterSpeed,
    ocdExtraCommands, disableTelnetTcl, deviceProfile,
    watchMode, watchInterval, chartWindowSec, chartYZoom, autoScaleY,
    plotYScaleMode, plotXMode, language, showLogs, logTab,
    watchVarsLength: watchVars.length, chartVisibleIds, plotChannelConfig,
    t,
  });

  // ── Backend log/status effects (extracted to src/app/useBackendLogEffects.ts) ──
  useBackendLogEffects({
    showVerboseLogs,
    setOcdLogs, setOcdStatus, setGdbLogs,
    ocdLogEndRef, gdbLogEndRef,
    autoScrollLogs,
  });

  // ── Watch actions (extracted to src/app/useWatchActions.ts) ─────────────
  // Refs to break circular dependency between useWatchActions and useDeviceDebugActions
  const refreshGdbStatusRef = useRef<() => void>(() => {});
  const stopWatchPollingRef = useRef<() => void>(() => {});
  const {
    startWatchPolling, stopWatchPolling,
    clearAllWatchValues, copyVariableName,
    writeWatchVariable, addWatchExpression, addWatch,
    removeWatch, clearWatch, clearChartHistory,
  } = useWatchActions({
    watchVars, watchWriteDrafts, watchInput, valueType,
    watchRunning, watchInterval, watchMode, runBeforeHaltMs,
    selectedWatchId, chartMaxPoints,
    gdbStatus, language, t,
    setWatchVars, setWatchWriteDrafts, setWatchWriteStatus,
    setWatchInput, setWatchRunning, setWatchInterval,
    setWatchError, setWatchPollInfo, setLastPollStatus, setLastPollElapsed,
    setSkippedPolls, setSelectedWatchId, setChartVisibleIds,
    setPlotChannelConfig, setChartVersion, setRecentWatchExpressions,
    setProfileDirty, setProfileMessage, setSessionMarkers, setWatchSessionId,
    watchHistoryRef, watchSessionIdRef, displayMapRef, streamHistoryRef,
    querySymbolType,
    refreshGdbStatus: () => refreshGdbStatusRef.current(),
  });
  stopWatchPollingRef.current = stopWatchPolling;
  startWatchPollingRef.current = startWatchPolling;
  addWatchExpressionRef.current = addWatchExpression;

  useEffect(() => {
    let disposed = false;
    let cleanup: (() => void) | undefined;
    void safeListen<{
      expressions?: Array<{ expression?: string; valueType?: WatchVariable["value_type"] }>;
      reason?: string;
      requestId?: string;
    }>("octolink-pid-watch-subscribe", (event) => {
      const expressions = event.payload?.expressions ?? [];
      const existing = new Set(watchVarsRef.current.map((item) => item.expression));
      const added: string[] = [];
      const alreadySubscribed: string[] = [];
      const streamExpressions: string[] = [];
      const rejected: Array<{ expression: string; reason: string }> = [];
      for (const item of expressions) {
        const expression = item.expression?.trim();
        if (!expression) {
          rejected.push({ expression: "", reason: "empty_expression" });
          continue;
        }
        if (expression.startsWith("stream:")) {
          streamExpressions.push(expression);
          continue;
        }
        if (existing.has(expression)) {
          alreadySubscribed.push(expression);
          continue;
        }
        existing.add(expression);
        added.push(expression);
        addWatchExpressionRef.current(expression, item.valueType, { plotVisible: true });
      }
      if (added.length > 0) {
        setWorkspaceDirty(true);
        setProfileMessage({
          type: "success",
          text: language === "zh"
            ? `PID 已自动加入 ${added.length} 个 Watch 变量`
            : `PID added ${added.length} watch variable${added.length === 1 ? "" : "s"}`,
        });
      }
      const connected = gdbStatusRef.current.connected_to_target;
      const hasGdbSubscription = added.length > 0 || alreadySubscribed.length > 0;
      const willPoll = watchRunningRef.current || (connected && hasGdbSubscription);
      if (connected && hasGdbSubscription && !watchRunningRef.current) {
        setPidWatchAutoStartSignal((value) => value + 1);
      }
      void emit("octolink-pid-watch-subscribe-result", {
        requestId: event.payload?.requestId ?? null,
        reason: event.payload?.reason ?? "pid_tuner",
        accepted: [...added, ...alreadySubscribed, ...streamExpressions],
        added,
        alreadySubscribed,
        streamExpressions,
        rejected,
        connected,
        polling: willPoll,
        status: rejected.length === expressions.length
          ? "rejected"
          : connected || streamExpressions.length > 0
            ? "subscribed"
            : "queued",
        timestampMs: Date.now(),
      });
    }).then((unlisten) => {
      if (disposed) unlisten();
      else cleanup = unlisten;
    });
    return () => {
      disposed = true;
      cleanup?.();
    };
  }, [language, setProfileMessage]);

  useEffect(() => {
    if (pidWatchAutoStartSignal <= 0) return;
    if (!gdbStatus.connected_to_target || watchRunning || watchVars.length === 0) return;
    startWatchPollingRef.current();
  }, [pidWatchAutoStartSignal, gdbStatus.connected_to_target, watchRunning, watchVars.length]);

  async function writeDashboardVariable(binding: WidgetBinding, value: string) {
    const expression = binding.expression.trim();
    if (!expression) {
      return { success: false, error: language === "zh" ? "变量表达式为空" : "Expression is empty" };
    }
    if (binding.source === "stream" || expression.startsWith("stream:")) {
      return { success: false, error: language === "zh" ? "串口流不能写入 GDB，请绑定 GDB 变量。" : "Stream bindings cannot be written to GDB." };
    }
    if (!gdbStatus.running) {
      return { success: false, error: language === "zh" ? "GDB 未运行" : "GDB is not running" };
    }

    const result = await writeGdbVariable({ expression, value, timeoutMs: 3000 });
    if (result.success && result.readBackValue != null) {
      const now = Date.now();
      setWatchVars((prev) => {
        const existing = prev.find((v) => v.expression === expression);
        if (existing) {
          return prev.map((item) => item.expression === expression ? {
            ...item,
            value: result.readBackValue ?? null,
            error: null,
            raw_response: result.readRawResponse,
            last_update_ms: now,
            success_count: item.success_count + 1,
            stale: false,
            last_error: null,
          } : item);
        }
        return [...prev, {
          id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
          expression,
          enabled: true,
          value_type: binding.valueType || "u32",
          value: result.readBackValue ?? null,
          raw_response: result.readRawResponse,
          last_update_ms: now,
          success_count: 1,
          error_count: 0,
          stale: false,
          last_error: null,
        }];
      });
      setProfileDirty(true);
      setProfileMessage({ type: "success", text: `${language === "zh" ? "已写入并回读" : "Written and read back"}: ${expression} = ${result.readBackValue}` });
      return { success: true, readBackValue: result.readBackValue };
    }

    if (result.success) {
      const msg = language === "zh" ? "已发送，运行中未回读" : "Sent, read-back skipped";
      setProfileMessage({ type: "success", text: `${msg}: ${expression}` });
      return { success: true };
    }

    const error = result.error || (language === "zh" ? "写入失败" : "Write failed");
    setProfileMessage({ type: "error", text: error });
    return { success: false, error };
  }

  // ── Dashboard interactions (extracted to src/app/useDashboardInteractions.ts) ──
  const {
    dashboardGridRef, expressionDrag, paletteDrag, paletteDropPreview,
    bindingDropTargetId, setBindingDropTargetId, draggingWidgetId,
    clientPointToGrid, addWidgetAt, updateWidgetConfig,
    inferValueTypeFromExpression, makeWidgetBinding, normalizeWidgetBindings,
    getLatestWatchValue, makeExpressionDragPayload,
    getWidgetBindingSummary, bindExpressionToWidget, getBindingRuntimeValue,
    beginExpressionPointerDrag, beginWidgetMove, beginWidgetResize,
    beginPalettePointerDrag,
    handleWidgetExpressionDragOver, handleWidgetExpressionDrop, handleCanvasExpressionDrop,
  } = useDashboardInteractions({
    watchVars, dashboardCanvas, dashboardCanvasRef,
    selectedWidgetIds, language, t,
    addWatchExpression, setDashboardMode, setSelectedWidgetId,
    setDashboardDirty, setProfileMessage, setDashboardCanvas,
    commitCanvasChange, setDashboardUndoStack, setDashboardRedoStack,
    updateWidgetLayout, setSingleWidgetSelection, getStreamValueByExpression,
  });

  // ── Device debug actions (extracted to src/app/useDeviceDebugActions.ts) ──
  const {
    buildOpenOcdConfig,
    previewCommand,
    startOpenOcd, stopOpenOcd, killAllOpenOcd,
    connectToDevice, disconnectDevice,
    startGdb, stopGdb, connectToOpenOcd, refreshGdbStatus,
    continueTarget, interruptTarget, resetHaltTarget, resetRunTarget,
  } = useDeviceDebugActions({
    ocdExePath, ocdScriptsDir, ocdCfgFile,
    ocdExtraCommands, disableTelnetTcl,
    elfPath, gdbExePath,
    ocdStatus, gdbStatus,
    setOcdStatus, setOcdLoading, setOcdError,
    setGdbStatus, setGdbLoading, setGdbError,
    setConnectLoading, setConnectStep, setConnectError,
    setDisconnectLoading,
    stopWatchPolling: () => stopWatchPollingRef.current(),
    language, t,
  });
  refreshGdbStatusRef.current = refreshGdbStatus;

  useEffect(() => {
    const source = currentWorkspacePath
      ? workspaceDirty ? "workspace_modified_in_ui" : "workspace"
      : hadPersistedDeviceConfig ? "ui" : "default";
    const fieldSources = {
      workspace: currentWorkspacePath ? "workspace" : "ui",
      elfPath: source,
      gdbPath: source,
      deviceProfile: "not_applicable",
      openocd: source,
      customCfgFile: source,
    };
    const timer = window.setTimeout(() => {
      void setActiveWorkspaceConfig({
        workspaceName: workspaceName.trim() || null,
        workspacePath: currentWorkspacePath,
        workspaceDirty,
        deviceProfile: null,
        expectedOpenocdMode: "custom",
        elfPath: elfPath.trim() || null,
        gdbPath: gdbExePath.trim() || null,
        openocd: buildOpenOcdConfig(),
        customCfgFile: ocdCfgFile.trim() || null,
        expectedDpidr: null,
        fieldSources,
      }).catch((error) => {
        console.warn("[debug-control] failed to synchronize active workspace", error);
      });
    }, 120);
    return () => window.clearTimeout(timer);
  }, [
    workspaceName, currentWorkspacePath, workspaceDirty, hadPersistedDeviceConfig,
    elfPath, gdbExePath,
    ocdExePath, ocdScriptsDir, ocdCfgFile,
    ocdExtraCommands, disableTelnetTcl,
  ]);

  useEffect(() => {
    let disposed = false;
    let cleanup: (() => void) | undefined;
    void safeListen<{
      requestId?: string;
      sets?: string[];
      expressions?: Array<{ expression?: string; label?: string }>;
    }>("octolink-telemetry-watch-set-request", (event) => {
      const expressions = event.payload?.expressions ?? [];
      const existing = new Set(watchVarsRef.current.map((item) => item.expression));
      const added: string[] = [];
      const alreadySubscribed: string[] = [];
      const rejected: Array<{ expression: string; reason: string }> = [];
      for (const item of expressions) {
        const expression = item.expression?.trim();
        if (!expression) {
          rejected.push({ expression: "", reason: "empty_expression" });
          continue;
        }
        if (existing.has(expression)) {
          alreadySubscribed.push(expression);
          continue;
        }
        existing.add(expression);
        added.push(expression);
        addWatchExpressionRef.current(expression, undefined, { plotVisible: true });
      }
      const connected = gdbStatusRef.current.connected_to_target;
      const hasWatch = added.length > 0 || alreadySubscribed.length > 0;
      if (connected && hasWatch && !watchRunningRef.current) {
        setPidWatchAutoStartSignal((value) => value + 1);
      }
      if (added.length > 0) {
        setWorkspaceDirty(true);
        setProfileMessage({
          type: "success",
          text: language === "zh"
            ? `诊断包已加入 ${added.length} 个 Watch 变量`
            : `Diagnostic pack added ${added.length} watch variable${added.length === 1 ? "" : "s"}`,
        });
      }
      const requestId = event.payload?.requestId?.trim();
      if (!requestId) return;
      void setTelemetryWatchSetReceipt({
        requestId,
        sets: event.payload?.sets ?? [],
        added,
        alreadySubscribed,
        rejected,
        connected,
        polling: watchRunningRef.current || (connected && hasWatch),
        timestampMs: Date.now(),
      }).catch((error) => {
        console.warn("[debug-control] failed to acknowledge diagnostic watch set", error);
      });
    }).then((unlisten) => {
      if (disposed) unlisten();
      else cleanup = unlisten;
    });
    return () => {
      disposed = true;
      cleanup?.();
    };
  }, [language, setProfileMessage]);

  // ── Agent Snapshot Writer (extracted to src/app/useAgentSnapshotWriter.ts) ──
  const { buildAgentSnapshot, writeAgentSnapshot } = useAgentSnapshotWriter({
    language,
    agentBridgeEnabled, agentSnapshotPath, agentSnapshotIntervalMs,
    currentProfileName, currentProfilePath, profileDirty,
    elfPath, deviceProfile, ocdCfgFile,
    ocdStatus, gdbStatus,
    watchRunning, watchMode, watchInterval, watchVars,
    plotChannelConfig, chartVisibleIds,
    plotXMode, plotYScaleMode, chartWindowSec,
    sessionMarkers, dashboardCanvas, dashboardMode,
    variableTree, selectedSourceFile, variableSearch,
    gdbLogs, ocdLogs,
    connectError, watchError, gdbError, ocdError,
    variableTreeError, symbolsError, agentBridgeError,
    setAgentBridgeError, setAgentLastWriteMs,
  });

  // ── Command Actions Bridge (extracted to src/app/useCommandActionsBridge.ts) ──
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
    setSettingsOpen, setDevToolsOpen, setDebugSnapshotOpen, setAgentBridgeOpen, setClaudeProjectSetupOpen,
    resetWorkspaceLayout, applyLayoutPreset,
    newSession, saveSession, openSession,
    setDashboardMode, setActiveLeftTab, saveDashboard: () => { void saveDashboard(); }, openDashboard, newDashboard,
    undoCanvasChange, redoCanvasChange, copySelectedWidgets, pasteWidgets,
    deleteSelectedWidgets, selectAllWidgets, duplicateSelectedWidgets,
    saveWorkspace, openWorkspace,
  };

  const { getCommandActions } = useCommandActionsBridge({
    t,
    commandPaletteOpen, setCommandPaletteOpen,
    setCommandQuery, setCommandSelectedIdx,
    commandActionsState, commandActionsCallbacks,
    setProfileMessage,
    saveWorkspace, openWorkspace,
  });

  // ── Render ──────────────────────────────────────────────────────────────

  const ocdOk = ocdStatus.running && ocdStatus.gdb_server_ready;
  const gdbOk = gdbStatus.running && gdbStatus.connected_to_target;
  const isDeviceConnected = ocdStatus.running && gdbStatus.running && gdbStatus.connected_to_target;

  // ── Stream binding resolver ────────────────────────────────────────────
  setBindingResolver(getBindingRuntimeValue);

  // ── Dashboard derived data (stream + GDB watch merge for widgets & plot) ──
  const {
    dashboardRuntimeVars,
    dashboardRuntimeHistoryRef,
    dashboardRuntimeVisibleIds,
    dashboardRuntimePlotConfig,
    classicPlotVars,
    classicPlotHistoryRef,
    classicPlotVisibleIds,
    classicPlotPlotConfig,
  } = useDashboardDerivedData({
    streamVariables,
    streamDataVersion: _streamDataVersion,
    watchVars,
    watchHistoryRef,
    streamHistoryRef,
    chartVisibleIds,
    plotChannelConfig,
    classicPlotSourceMode,
  });



  const consolePanel = (
    <ConsolePanelHost
      onResizerPointerDown={handleWsResizerDown("console")}
      showLogs={showLogs}
      logTab={logTab}
      autoScrollLogs={autoScrollLogs}
      showVerboseLogs={showVerboseLogs}
      gdbLogs={gdbLogs}
      ocdLogs={ocdLogs}
      gdbLogEndRef={gdbLogEndRef}
      ocdLogEndRef={ocdLogEndRef}
      serialTerminalLines={serialTerminalLines}
      totalReceivedLines={totalReceivedLines}
      serialStatus={serialStatus}
      serialDecoderMode={serialDecoderMode}
      decoderMetrics={decoderMetricsRef.current}
      mcpLog={mcpLog}
      serialTerminalPaused={serialTerminalPaused}
      serialTerminalAutoScroll={serialTerminalAutoScroll}
      serialShowTimestamp={serialShowTimestamp}
      serialTerminalViewMode={serialTerminalViewMode}
      serialTxMode={serialTxMode}
      serialTxInput={serialTxInput}
      serialAppendNewline={serialAppendNewline}
      t={t as I18nDict}
      language={language}
      onToggleLogs={() => setShowLogs(!showLogs)}
      onLogTabChange={setLogTab}
      onAutoScrollLogsChange={setAutoScrollLogs}
      onShowVerboseLogsChange={setShowVerboseLogs}
      onTerminalSend={handleTerminalSend}
      onTerminalClear={clearSerialTerminal}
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
  );

  return (
    <div className="app-shell">
      <TopBarHost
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
        onOpenRecentWorkspace={openRecentWorkspace}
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
        onOpenAgentDebugInspector={() => { void openAgentDebugInspector(); }}
        onOpenPidTuner={() => { void openPidTunerWindow(); }}
        onOpenDevTools={() => setDevToolsOpen(true)}
        onOpenClaudeProjectSetup={() => setClaudeProjectSetupOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      {startupIntroActive && (
        <div className="startup-octo-stage" aria-hidden="true">
          <div className="startup-octo-orbit">
            <img className="startup-octo-icon" src="/icon.png" alt="" draggable={false} />
          </div>
          <div className="startup-octo-text">OctoLink</div>
        </div>
      )}

      <div className={`startup-content ${startupIntroActive ? "startup-content-hidden" : "startup-content-ready"}`}>

      {/* ── Watch Quick Controls ──────────────────────────────────── */}
      <WatchQuickBar
        language={language}
        t={t as Record<string, string>}
        watchRunning={watchRunning}
        watchVars={watchVars}
        watchInput={watchInput}
        valueType={valueType}
        watchMode={watchMode}
        watchInterval={watchInterval}
        watchError={watchError}
        lastPollStatus={lastPollStatus}
        lastPollElapsed={lastPollElapsed}
        onWatchInputChange={setWatchInput}
        onValueTypeChange={setValueType}
        onWatchModeChange={setWatchMode}
        onWatchIntervalChange={setWatchInterval}
        onBrowseSymbols={() => { setSymbolBrowserOpen(true); if (symbols.length === 0) loadElfSymbols(); }}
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

      <div className="workbench" style={{ gridTemplateColumns: `52px ${renderedWorkspaceLayout.leftWidth}px 0 minmax(0, 1fr) 0 ${renderedWorkspaceLayout.rightWidth}px` }}>

        {/* ════════════ LEFT TAB RAIL ════════════ */}
        <LeftTabRail activeLeftTab={activeLeftTab} onTabChange={setActiveLeftTab} language={language} />

        {/* ════════════ ACTIVE SIDE PANEL ════════════ */}
        <SidePanelContent
          activeLeftTab={activeLeftTab}
          language={language}
          t={t as I18nDict}
          device={{
            elfPath,
            onElfPathChange: setElfPath,
            ocdStatus,
            gdbStatus,
            isDeviceConnected,
            connectLoading,
            connectStep,
            connectError,
            disconnectLoading,
            ocdCfgFile,
            onOcdCfgFileChange: setOcdCfgFile,
            ocdLoading,
            ocdError,
            gdbLoading,
            gdbError,
            onPickFile: pickFile,
            onPreviewCommand: previewCommand,
            onConnectToDevice: connectToDevice,
            onDisconnectDevice: disconnectDevice,
            onStartOpenOcd: startOpenOcd,
            onStopOpenOcd: stopOpenOcd,
            onKillAllOpenOcd: killAllOpenOcd,
            onStartGdb: startGdb,
            onStopGdb: stopGdb,
            onConnectToOpenOcd: connectToOpenOcd,
            onContinueTarget: continueTarget,
            onInterruptTarget: interruptTarget,
            onResetHaltTarget: resetHaltTarget,
            onResetRunTarget: resetRunTarget,
          }}
          watch={{
            watchInput,
            onWatchInputChange: setWatchInput,
            valueType,
            onValueTypeChange: setValueType,
            onAddWatch: addWatch,
            watchVars,
            recentWatchExpressions,
            symbols,
            onLoadElfSymbols: loadElfSymbols,
            onSetSymbolBrowserOpen: setSymbolBrowserOpen,
            onBeginExpressionPointerDrag: beginExpressionPointerDrag,
            onMakeExpressionDragPayload: makeExpressionDragPayload,
            onInferValueType: inferValueTypeFromExpression,
            watchMode,
            onWatchModeChange: setWatchMode,
            runBeforeHaltMs,
            onRunBeforeHaltMsChange: setRunBeforeHaltMs,
            watchRunning,
            onStartWatch: startWatchPolling,
            onStopWatch: stopWatchPolling,
            onClearWatch: clearWatch,
            gdbConnectedToTarget: gdbStatus.connected_to_target,
            watchInterval,
            onWatchIntervalChange: setWatchInterval,
            watchPollInfo,
            lastPollStatus,
            lastPollElapsed,
            skippedPolls,
            watchError,
            selectedWatchId,
            watchHistoryRef,
            chartWindowSec,
            getPlotConfigForVar,
            onUpdatePlotChannelConfig: updatePlotChannelConfig,
            onResetPlotChannelConfig: resetPlotChannelConfig,
          }}
          variables={{
            recentAddedExpressions,
            onOpenVariablePicker: () => { setVariablePickerOpen(true); if (variableTree.length === 0 && gdbStatus.running) loadGlobalVariables(); },
            onOpenSymbolBrowser: () => { setSymbolBrowserOpen(true); if (symbols.length === 0) loadElfSymbols(); },
            onInferValueType: inferValueTypeFromExpression,
            onMakeDragPayload: makeExpressionDragPayload,
            onAddWatchFromTemplate: (expr, vt) => { setWatchInput(expr); setValueType(vt); addWatch(); },
          }}
          widgets={{
            paletteDrag,
            onBeginPalettePointerDrag: beginPalettePointerDrag,
            onAddWidgetAt: addWidgetAt,
            dashboardMode,
            onSetDashboardMode: setDashboardMode,
            currentDashboardPath,
            dashboardDirty,
            dashboardCanvas,
            selectedWidgetId,
          }}
          stream={{
            serialPortName,
            onSerialPortNameChange: setSerialPortName,
            serialBaudRate,
            onSerialBaudRateChange: setSerialBaudRate,
            serialDataBits,
            onDataBitsChange: setSerialDataBits,
            serialParity,
            onParityChange: setSerialParity,
            serialStopBits,
            onStopBitsChange: setSerialStopBits,
            serialFlowControl,
            onFlowControlChange: setSerialFlowControl,
            serialDecoderMode,
            onDecoderModeChange: (m) => { setSerialDecoderMode(m); if (m === "raw") { setLogTab("serial"); setShowLogs(true); } },
            serialStatus,
            serialPorts,
            streamVariables,
            decoderMetrics: decoderMetricsRef.current,
            onRefreshSerialPorts: async () => { const ports = await refreshSerialPorts(); setSerialPorts(ports); if (ports.length > 0 && !serialPortName) setSerialPortName(ports[0].portName); },
            onOpenSerial: openSerial,
            onCloseSerial: closeSerial,
            onClearStreamData: confirmAndClearStreamData,
            onInjectDemoData: injectDemoSerialData,
            onOpenSerialConsole: () => { setLogTab("serial"); setShowLogs(true); },
            onBindStreamVariable: updateStreamVariableBinding,
          }}
          agent={{
            enabled: agentBridgeEnabled,
            onEnabledChange: setAgentBridgeEnabled,
            snapshotPath: agentSnapshotPath,
            onSnapshotPathChange: setAgentSnapshotPath,
            snapshotIntervalMs: agentSnapshotIntervalMs,
            onSnapshotIntervalMsChange: setAgentSnapshotIntervalMs,
            lastWriteMs: agentLastWriteMs,
            error: agentBridgeError,
            onOpenModal: () => setAgentBridgeOpen(true),
            onWriteOnce: writeAgentSnapshot,
            onCopyJson: () => {
              const s = buildAgentSnapshot();
              navigator.clipboard.writeText(JSON.stringify(s, null, 2));
              setProfileMessage({ type: "success", text: t.copied });
            },
            onCopyAgentPrompt: () => {
              const s = buildAgentSnapshot();
              const p = buildAgentPromptFromSnapshot(s);
              navigator.clipboard.writeText(p);
              setProfileMessage({ type: "success", text: t.agentPromptCopied });
            },
            mcpLog,
            autoOpenInspector,
            onAutoOpenInspectorChange: setAutoOpenInspector,
            workspaceHealth: {
              elfPath,
              gdbExePath,
              ocdExePath,
              ocdScriptsDir,
              interfaceCfg,
              targetCfg,
              serialPortName,
            },
          }}
        />

        {/* Resizer: side panel | main */}
        <div className="workspace-resizer vertical" onPointerDown={handleWsResizerDown("left")} />

        {/* ═══════════════════ CENTER STAGE ═══════════════════ */}
        <main className="center-stage" style={{ gridTemplateRows: `minmax(0, 1fr) 0 ${showLogs ? Math.max(120, renderedWorkspaceLayout.consoleHeight) : 38}px` }}>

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
              onVariableWrite={writeDashboardVariable}
            />
          {consolePanel}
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

          {consolePanel}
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
            onRenameStreamVariable={updateStreamVariableBinding}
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

      {/* ── All modals, overlays, and floating UI ──────────────── */}
      </div>

      <AppModals
        devToolsOpen={devToolsOpen}
        setDevToolsOpen={setDevToolsOpen}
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
        setExpression={setExpression}
        setMiCommand={setMiCommand}
        checkStatus={checkStatus}
        checkToolchain={checkToolchain}
        evaluateExpr={evaluateExpr}
        readCpuid={readCpuid}
        readCpuidByBytes={readCpuidByBytes}
        readCpuidByMdw={readCpuidByMdw}
        sendCustomMiCommand={sendCustomMiCommand}
        t={t as I18nDict}
        symbolBrowserOpen={symbolBrowserOpen}
        setSymbolBrowserOpen={setSymbolBrowserOpen}
        elfPath={elfPath}
        symbolSearch={symbolSearch}
        setSymbolSearch={setSymbolSearch}
        symbols={symbols}
        symbolsLoading={symbolsLoading}
        symbolsError={symbolsError}
        includeFunctions={includeFunctions}
        setIncludeFunctions={setIncludeFunctions}
        symbolTypeFilter={symbolTypeFilter}
        setSymbolTypeFilter={setSymbolTypeFilter}
        symbolTypeCache={symbolTypeCache}
        symbolTypeLoading={symbolTypeLoading}
        watchVars={watchVars}
        loadElfSymbols={loadElfSymbols}
        resolveSymbolType={resolveSymbolType}
        addWatchFromSymbol={addWatchFromSymbol}
        variablePickerOpen={variablePickerOpen}
        setVariablePickerOpen={setVariablePickerOpen}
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
        selectedWidgetId={selectedWidgetId}
        language={language}
        setSelectedSourceFile={setSelectedSourceFile}
        setVariableSearch={setVariableSearch}
        setCollapsedSourceDirs={setCollapsedSourceDirs}
        setCollapsedVariableFileGroups={setCollapsedVariableFileGroups}
        setSelectedVariableNodeId={setSelectedVariableNodeId}
        setVariableProviderMode={setVariableProviderMode}
        loadVariablesWithCache={loadVariablesWithCache}
        expandVariableNode={expandVariableNode}
        addVariableNodeToWatch={addVariableNodeToWatch}
        batchAddDrawableChildren={batchAddDrawableChildren}
        getFilteredVariableTree={getFilteredVariableTree}
        getGroupedVariableTree={getGroupedVariableTree}
        hasVariablePickerViewFilter={hasVariablePickerViewFilter}
        getValidVariableCount={getValidVariableCount}
        resetVariablePickerViewState={resetVariablePickerViewState}
        onBindExpressionToWidget={bindExpressionToWidget}
        setProfileMessage={setProfileMessage}
        setDashboardMode={setDashboardMode}
        addWatchExpression={addWatchExpression}
        handlePickerResizerDown={handlePickerResizerDown}
        commandPaletteOpen={commandPaletteOpen}
        commandQuery={commandQuery}
        commandSelectedIdx={commandSelectedIdx}
        getCommandActions={getCommandActions}
        getFilteredCommandActions={getFilteredCommandActions}
        setCommandPaletteOpen={setCommandPaletteOpen}
        setCommandQuery={setCommandQuery}
        setCommandSelectedIdx={setCommandSelectedIdx}
        debugSnapshotOpen={debugSnapshotOpen}
        debugSnapshotTab={debugSnapshotTab}
        buildAgentSnapshot={buildAgentSnapshot}
        setDebugSnapshotOpen={setDebugSnapshotOpen}
        setDebugSnapshotTab={setDebugSnapshotTab}
        agentBridgeOpen={agentBridgeOpen}
        agentBridgeEnabled={agentBridgeEnabled}
        agentSnapshotPath={agentSnapshotPath}
        agentSnapshotIntervalMs={agentSnapshotIntervalMs}
        agentLastWriteMs={agentLastWriteMs}
        agentBridgeError={agentBridgeError}
        writeAgentSnapshot={writeAgentSnapshot}
        setAgentBridgeOpen={setAgentBridgeOpen}
        setAgentBridgeEnabled={setAgentBridgeEnabled}
        setAgentSnapshotPath={setAgentSnapshotPath}
        setAgentSnapshotIntervalMs={setAgentSnapshotIntervalMs}
        mcpLog={mcpLog}
        autoOpenInspector={autoOpenInspector}
        claudeProjectSetupOpen={claudeProjectSetupOpen}
        setClaudeProjectSetupOpen={setClaudeProjectSetupOpen}
        workspaceRenameOpen={workspaceRenameOpen}
        workspaceRenameDraft={workspaceRenameDraft}
        setWorkspaceRenameOpen={setWorkspaceRenameOpen}
        setWorkspaceRenameDraft={setWorkspaceRenameDraft}
        applyWorkspaceRename={applyWorkspaceRename}
        settingsOpen={settingsOpen}
        settingsTab={settingsTab}
        appTheme={appTheme}
        chartMaxPoints={chartMaxPoints}
        toolchainBinDir={toolchainBinDir}
        gdbExePath={gdbExePath}
        ocdExePath={ocdExePath}
        ocdScriptsDir={ocdScriptsDir}
        ocdCfgFile={ocdCfgFile}
        ocdExtraCommands={ocdExtraCommands}
        disableTelnetTcl={disableTelnetTcl}
        agentApiSettings={agentApiSettings}
        onAgentApiSettingsChange={updateAgentApiSettings}
        setSettingsOpen={setSettingsOpen}
        setSettingsTab={setSettingsTab}
        setLanguage={setLanguage}
        setAppTheme={setAppTheme}
        setChartMaxPoints={setChartMaxPoints}
        setToolchainBinDir={setToolchainBinDir}
        setGdbExePath={setGdbExePath}
        setOcdExePath={setOcdExePath}
        setOcdScriptsDir={setOcdScriptsDir}
        setOcdCfgFile={setOcdCfgFile}
        setOcdExtraCommands={setOcdExtraCommands}
        setDisableTelnetTcl={setDisableTelnetTcl}
        dashboardContextMenu={dashboardContextMenu}
        selectedWidgetIds={selectedWidgetIds}
        dashboardCanvas={dashboardCanvas}
        closeContextMenu={closeContextMenu}
        duplicateDashboardWidget={duplicateDashboardWidget}
        deleteDashboardWidget={deleteDashboardWidget}
        tidyArrangeSelected={tidyArrangeSelected}
        alignSelected={alignSelected}
        equalizeSelected={equalizeSelected}
        distributeSelected={distributeSelected}
        duplicateSelectedWidgets={duplicateSelectedWidgets}
        deleteSelectedWidgets={deleteSelectedWidgets}
        selectAllWidgets={selectAllWidgets}
        clearWidgetSelection={clearWidgetSelection}
        setMultiWidgetSelection={setMultiWidgetSelection}
        expressionDrag={expressionDrag}
        paletteDrag={paletteDrag}
        toasts={toasts}
        dismissToast={dismissToast}
      />
    </div>
  );
}

export default App;
