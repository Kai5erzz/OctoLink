import type { I18nDict } from "./i18n";
import type { OpenOcdStatus, GdbStatus, WatchVariable, DashboardCanvas, DashboardWidget } from "../types";
import type { CommandAction } from "../components/command/CommandPaletteModal";
import type { PlotXMode, PlotYScaleMode } from "../types/plot";
import type { LeftWorkbenchTab, LayoutPreset } from "./workspaceUtils";
import { normalizeKeyCombo, isEditableTarget, formatShortcut } from "./keyboardHelpers";
import { groupCommandActions, GROUP_ICONS } from "./workspaceUtils";

// ── State snapshot required by the command builder ───────────────────────────

export interface CommandActionsState {
  ocdStatus: Pick<OpenOcdStatus, "running">;
  gdbStatus: Pick<GdbStatus, "running" | "connected_to_target">;
  watchRunning: boolean;
  watchVars: WatchVariable[];
  selectedWidgetIds: string[];
  widgetClipboard: DashboardWidget[];
  dashboardCanvas: DashboardCanvas;
  dashboardUndoStack: unknown[];
  dashboardRedoStack: unknown[];
  language: string;
  variableTree: unknown[];
  symbols: unknown[];
  gdbConnected: boolean;
}

// ── Callbacks the command actions can invoke ─────────────────────────────────

export interface CommandActionsCallbacks {
  connectToDevice: () => void;
  disconnectDevice: () => void;
  startOpenOcd: () => void;
  stopOpenOcd: () => void;
  startGdb: () => void;
  connectToOpenOcd: () => void;
  startWatchPolling: () => void;
  stopWatchPolling: () => void;
  clearChartHistory: () => void;
  clearWatch: () => void;
  setAllVariablesVisible: (v: boolean) => void;
  setVariablePickerOpen: (v: boolean) => void;
  loadGlobalVariables: () => void;
  setSymbolBrowserOpen: (v: boolean) => void;
  loadElfSymbols: () => void;
  exportWatchDataCsv: () => void;
  setPlotXMode: (m: PlotXMode) => void;
  setPlotYScaleMode: (m: PlotYScaleMode) => void;
  setChartVersion: (u: (v: number) => number) => void;
  newProfile: () => void;
  openProfile: () => void;
  saveProfile: () => void;
  saveProfileAs: () => void;
  setSettingsOpen: (v: boolean) => void;
  setDevToolsOpen: (v: boolean) => void;
  setDebugSnapshotOpen: (v: boolean) => void;
  setAgentBridgeOpen: (v: boolean) => void;
  setClaudeProjectSetupOpen: (v: boolean) => void;
  resetWorkspaceLayout: () => void;
  applyLayoutPreset: (p: LayoutPreset) => void;
  newSession: () => void;
  saveSession: () => void;
  openSession: () => void;
  setDashboardMode: (m: "classic" | "dashboard") => void;
  setActiveLeftTab: (t: LeftWorkbenchTab) => void;
  saveDashboard: () => void;
  openDashboard: () => void;
  newDashboard: () => void;
  undoCanvasChange: () => void;
  redoCanvasChange: () => void;
  copySelectedWidgets: () => void;
  pasteWidgets: () => void;
  deleteSelectedWidgets: () => void;
  selectAllWidgets: () => void;
  duplicateSelectedWidgets: () => void;
  saveWorkspace: () => void;
  openWorkspace: () => void;
}

// ── Build the full command list ──────────────────────────────────────────────

export function buildCommandActions(
  t: I18nDict,
  state: CommandActionsState,
  actions: CommandActionsCallbacks,
): CommandAction[] {
  const {
    ocdStatus, gdbStatus, watchRunning, watchVars,
    selectedWidgetIds, widgetClipboard, dashboardCanvas,
    dashboardUndoStack, dashboardRedoStack, language,
    variableTree, symbols, gdbConnected,
  } = state;

  return [
    // Device
    { id: "connect", title: t.connectToDevice, group: "Device", keywords: ["connect", "device", "openocd", "gdb"], enabled: true, run: actions.connectToDevice },
    { id: "disconnect", title: t.disconnect, group: "Device", keywords: ["disconnect", "stop"], enabled: ocdStatus.running || gdbStatus.running, run: actions.disconnectDevice },
    { id: "start-ocd", title: t.startOpenOcd, group: "Device", keywords: ["openocd", "start"], enabled: !ocdStatus.running, run: actions.startOpenOcd },
    { id: "stop-ocd", title: t.stopOpenOcd, group: "Device", keywords: ["openocd", "stop"], enabled: ocdStatus.running, run: actions.stopOpenOcd },
    { id: "start-gdb", title: t.startGdb, group: "Device", keywords: ["gdb", "start"], enabled: !gdbStatus.running, run: actions.startGdb },
    { id: "connect-gdb", title: t.connect, group: "Device", keywords: ["gdb", "connect"], enabled: gdbStatus.running && !gdbStatus.connected_to_target, run: actions.connectToOpenOcd },
    // Watch
    { id: "start-watch", title: t.startWatch, group: "Watch", keywords: ["watch", "start", "poll"], enabled: watchVars.length > 0 && !watchRunning && gdbConnected, run: actions.startWatchPolling },
    { id: "stop-watch", title: t.stopWatch, group: "Watch", keywords: ["watch", "stop"], enabled: watchRunning, run: actions.stopWatchPolling },
    { id: "clear-history", title: t.clearHistory, group: "Watch", keywords: ["clear", "history"], enabled: true, run: actions.clearChartHistory },
    { id: "add-watch", title: t.addWatch, group: "Watch", keywords: ["add", "watch", "variable"], enabled: true, run: () => { actions.setActiveLeftTab("watch"); window.requestAnimationFrame(() => { const el = document.querySelector(".watch-quick-add-input") as HTMLInputElement | null; el?.focus(); }); } },
    { id: "show-all", title: t.showAll, group: "Watch", keywords: ["show", "all", "visible"], enabled: true, run: () => actions.setAllVariablesVisible(true) },
    { id: "hide-all", title: t.hideAll, group: "Watch", keywords: ["hide", "all", "visible"], enabled: true, run: () => actions.setAllVariablesVisible(false) },
    // Variables
    { id: "var-picker", title: t.variablePicker, group: "Variables", keywords: ["variable", "picker", "browse", "global"], enabled: true, run: () => { actions.setVariablePickerOpen(true); if (variableTree.length === 0 && gdbStatus.running) actions.loadGlobalVariables(); } },
    { id: "reload-vars", title: t.reloadVariables, group: "Variables", keywords: ["reload", "variables"], enabled: gdbStatus.running, run: actions.loadGlobalVariables },
    { id: "symbol-browser", title: t.symbolBrowser, group: "Variables", keywords: ["symbol", "browser", "nm"], enabled: true, run: () => { actions.setSymbolBrowserOpen(true); if (symbols.length === 0) actions.loadElfSymbols(); } },
    // Plot
    { id: "export-csv", title: t.exportWatchDataCsv, group: "Plot", keywords: ["export", "csv", "data"], enabled: true, run: actions.exportWatchDataCsv },
    { id: "x-auto", title: `${t.xMode}: ${t.autoFit}`, group: "Plot", keywords: ["x", "mode", "auto", "fit"], enabled: true, run: () => { actions.setPlotXMode("auto_fit"); actions.setChartVersion((v) => v + 1); } },
    { id: "x-rolling", title: `${t.xMode}: ${t.rollingWindow}`, group: "Plot", keywords: ["x", "mode", "rolling"], enabled: true, run: () => { actions.setPlotXMode("rolling"); actions.setChartVersion((v) => v + 1); } },
    { id: "x-full", title: `${t.xMode}: ${t.fullHistory}`, group: "Plot", keywords: ["x", "mode", "full", "history"], enabled: true, run: () => { actions.setPlotXMode("full_history"); actions.setChartVersion((v) => v + 1); } },
    { id: "y-global", title: `${t.yScaleMode}: ${t.globalScale}`, group: "Plot", keywords: ["y", "mode", "global"], enabled: true, run: () => actions.setPlotYScaleMode("global") },
    { id: "y-perchannel", title: `${t.yScaleMode}: ${t.perChannelScale}`, group: "Plot", keywords: ["y", "mode", "per", "channel"], enabled: true, run: () => actions.setPlotYScaleMode("per_channel") },
    { id: "y-stacked", title: `${t.yScaleMode}: ${t.stackedScale}`, group: "Plot", keywords: ["y", "mode", "stacked"], enabled: true, run: () => actions.setPlotYScaleMode("stacked") },
    // Profile
    { id: "new-profile", title: t.newProfile, group: "Profile", keywords: ["new", "profile"], enabled: true, run: actions.newProfile },
    { id: "open-profile", title: t.openProfile, group: "Profile", keywords: ["open", "profile"], enabled: true, run: actions.openProfile },
    { id: "save-profile", title: t.saveProfile, group: "Profile", keywords: ["save", "profile"], enabled: true, run: actions.saveProfile },
    { id: "save-profile-as", title: t.saveProfileAs, group: "Profile", keywords: ["save", "profile", "as"], enabled: true, run: actions.saveProfileAs },
    // Tools
    { id: "settings", title: t.settings, group: "Tools", keywords: ["settings", "config"], enabled: true, run: () => actions.setSettingsOpen(true) },
    { id: "dev-tools", title: t.developerTools, group: "Tools", keywords: ["dev", "tools", "debug"], enabled: true, run: () => actions.setDevToolsOpen(true) },
    { id: "debug-snapshot", title: t.debugSnapshot, group: "Tools", keywords: ["debug", "snapshot", "json"], enabled: true, run: () => actions.setDebugSnapshotOpen(true) },
    { id: "agent-bridge", title: t.agentBridge, group: "Tools", keywords: ["agent", "bridge", "snapshot"], enabled: true, run: () => actions.setAgentBridgeOpen(true) },
    { id: "claude-project-setup", title: t.claudeProjectSetup||"Claude Project Setup", group: "Tools", keywords: ["claude", "project", "setup", "mcp", "config"], enabled: true, run: () => actions.setClaudeProjectSetupOpen(true) },
    // View
    { id: "reset-layout", title: t.resetLayout, group: "View", keywords: ["reset", "layout", "workspace"], enabled: true, run: actions.resetWorkspaceLayout },
    { id: "layout-balanced", title: `${t.layoutPreset}: ${t.balanced}`, group: "View", keywords: ["layout", "balanced"], enabled: true, run: () => actions.applyLayoutPreset("balanced") },
    { id: "layout-plot", title: `${t.layoutPreset}: ${t.plotFocus}`, group: "View", keywords: ["layout", "plot"], enabled: true, run: () => actions.applyLayoutPreset("plot_focus") },
    { id: "layout-watch", title: `${t.layoutPreset}: ${t.watchFocus}`, group: "View", keywords: ["layout", "watch"], enabled: true, run: () => actions.applyLayoutPreset("watch_focus") },
    { id: "layout-console", title: `${t.layoutPreset}: ${t.consoleFocus}`, group: "View", keywords: ["layout", "console"], enabled: true, run: () => actions.applyLayoutPreset("console_focus") },
    { id: "layout-varwork", title: `${t.layoutPreset}: ${t.variableWork}`, group: "View", keywords: ["layout", "variable"], enabled: true, run: () => actions.applyLayoutPreset("variable_work") },
    // Session
    { id: "new-session", title: t.newSession, group: "Session", keywords: ["new", "session"], enabled: true, run: actions.newSession },
    { id: "save-session", title: t.saveSession, group: "Session", keywords: ["save", "session"], enabled: true, run: actions.saveSession },
    { id: "open-session", title: t.openSession, group: "Session", keywords: ["open", "session"], enabled: true, run: actions.openSession },
    // Dashboard
    { id: "dashboard-classic", title: language === "zh" ? "经典工作台" : "Classic Workspace", group: "Dashboard", keywords: ["classic", "workspace"], enabled: true, run: () => actions.setDashboardMode("classic") },
    { id: "dashboard-canvas", title: t.dashboardCanvas, group: "Dashboard", keywords: ["dashboard", "canvas"], enabled: true, run: () => actions.setDashboardMode("dashboard") },
    { id: "widget-palette", title: t.widgetPalette, group: "Dashboard", keywords: ["widget", "palette", "add"], enabled: true, run: () => actions.setActiveLeftTab("widgets") },
    { id: "save-dashboard", title: t.saveDashboard, group: "Dashboard", keywords: ["save", "dashboard"], enabled: true, run: actions.saveDashboard },
    { id: "open-dashboard", title: t.openDashboard, group: "Dashboard", keywords: ["open", "dashboard"], enabled: true, run: actions.openDashboard },
    { id: "new-dashboard", title: t.newDashboard, group: "Dashboard", keywords: ["new", "dashboard"], enabled: true, run: actions.newDashboard },
    // Edit
    { id: "edit.undo", title: language === "zh" ? "撤销" : "Undo", group: "Edit", keywords: ["undo", "撤销"], enabled: dashboardUndoStack.length > 0, shortcut: "Ctrl+Z", run: actions.undoCanvasChange },
    { id: "edit.redo", title: language === "zh" ? "重做" : "Redo", group: "Edit", keywords: ["redo", "重做"], enabled: dashboardRedoStack.length > 0, shortcut: "Ctrl+Y", run: actions.redoCanvasChange },
    { id: "edit.copy", title: language === "zh" ? "复制组件" : "Copy Widget", group: "Edit", keywords: ["copy", "widget", "复制"], enabled: selectedWidgetIds.length > 0, shortcut: "Ctrl+C", run: actions.copySelectedWidgets },
    { id: "edit.paste", title: language === "zh" ? "粘贴组件" : "Paste Widget", group: "Edit", keywords: ["paste", "widget", "粘贴"], enabled: widgetClipboard.length > 0, shortcut: "Ctrl+V", run: actions.pasteWidgets },
    { id: "edit.cut", title: language === "zh" ? "剪切组件" : "Cut Widget", group: "Edit", keywords: ["cut", "widget", "剪切"], enabled: selectedWidgetIds.length > 0, shortcut: "Ctrl+X", run: () => { actions.copySelectedWidgets(); actions.deleteSelectedWidgets(); } },
    { id: "edit.delete", title: language === "zh" ? "删除组件" : "Delete Widget", group: "Edit", keywords: ["delete", "remove", "删除"], enabled: selectedWidgetIds.length > 0, shortcut: "Delete", run: actions.deleteSelectedWidgets },
    { id: "edit.select-all", title: language === "zh" ? "全选组件" : "Select All Widgets", group: "Edit", keywords: ["select all", "全选"], enabled: dashboardCanvas.widgets.length > 0, shortcut: "Ctrl+A", run: actions.selectAllWidgets },
    { id: "edit.duplicate", title: language === "zh" ? "复制一份" : "Duplicate Widget", group: "Edit", keywords: ["duplicate", "copy", "复制一份"], enabled: selectedWidgetIds.length > 0, shortcut: "Ctrl+D", run: actions.duplicateSelectedWidgets },
    // Workspace
    { id: "workspace.save", title: language === "zh" ? "保存工作区" : "Save Workspace", group: "Workspace", keywords: ["save", "workspace", "保存"], enabled: true, shortcut: "Ctrl+S", run: actions.saveWorkspace },
    { id: "workspace.open", title: language === "zh" ? "打开工作区" : "Open Workspace", group: "Workspace", keywords: ["open", "workspace", "打开"], enabled: true, shortcut: "Ctrl+O", run: actions.openWorkspace },
    // Tab
    { id: "tab.device", title: language === "zh" ? "设备面板" : "Device Panel", group: "View", keywords: ["device", "tab", "设备"], enabled: true, shortcut: "Ctrl+1", run: () => actions.setActiveLeftTab("device") },
    { id: "tab.agent", title: language === "zh" ? "代理面板" : "Agent Panel", group: "View", keywords: ["agent", "bridge", "mcp", "代理"], enabled: true, shortcut: "Ctrl+6", run: () => actions.setActiveLeftTab("agent") },
    { id: "tab.variables", title: language === "zh" ? "变量面板" : "Variables Panel", group: "View", keywords: ["variables", "tab", "变量"], enabled: true, shortcut: "Ctrl+2", run: () => actions.setActiveLeftTab("variables") },
    { id: "tab.watch", title: language === "zh" ? "监视面板" : "Watch Panel", group: "View", keywords: ["watch", "tab", "监视"], enabled: true, shortcut: "Ctrl+3", run: () => actions.setActiveLeftTab("watch") },
    { id: "tab.widgets", title: language === "zh" ? "组件面板" : "Widgets Panel", group: "View", keywords: ["widgets", "tab", "组件"], enabled: true, shortcut: "Ctrl+4", run: () => actions.setActiveLeftTab("widgets") },
    { id: "tab.stream", title: language === "zh" ? "串口面板" : "Stream Panel", group: "View", keywords: ["stream", "tab", "串口"], enabled: true, shortcut: "Ctrl+5", run: () => actions.setActiveLeftTab("stream") },
  ];
}

// ── Filter helpers (thin wrappers) ──────────────────────────────────────────

export { groupCommandActions, GROUP_ICONS, normalizeKeyCombo, isEditableTarget, formatShortcut };
