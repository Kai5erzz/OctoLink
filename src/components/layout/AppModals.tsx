import type { I18nDict } from "../../app/i18n";
import type { AgentSnapshot } from "../../app/agentSnapshot";
import type { PidAgentApiSettings } from "../../app/pidAgent";
import type { McpDebugLogApi } from "../../app/useMcpDebugLog";
import type { AppLanguage, AppTheme, SettingsTab } from "../settings/SettingsModal";
import type {
  BackendStatus,
  ToolStatus,
  GdbStatus,
  EvaluateExpressionResult,
  ReadMemoryBytesResult,
  OpenOcdMonitorResult,
  WatchVariable,
  DashboardWidgetType,
  DashboardCanvas,
  AppToast,
  ElfSymbol,
  GdbTypeInfo,
  VariableTreeNode,
  SourceFileTreeNode,
} from "../../types";
import type { CommandAction } from "../command/CommandPaletteModal";
import type { DebugSnapshotTab } from "../debug/DebugSnapshotModal";

import { DevToolsHost } from "../devtools/DevToolsHost";
import { SymbolBrowserHost } from "../symbols/SymbolBrowserHost";
import { VariablePickerHost } from "../variables/VariablePickerHost";
import { CommandPaletteHost } from "../command/CommandPaletteHost";
import { DebugSnapshotHost } from "../debug/DebugSnapshotHost";
import { AgentBridgeHost } from "../agent/AgentBridgeHost";
import { ClaudeProjectSetupModal } from "../claude/ClaudeProjectSetupModal";
import { WorkspaceRenameModal } from "../workspace/WorkspaceRenameModal";
import { SettingsModal } from "../settings/SettingsModal";
import { DashboardContextMenu } from "../dashboard/DashboardContextMenu";
import { ExpressionDragGhost, PaletteDragGhost } from "../ui/DragGhosts";
import { ToastStack } from "../ui/ToastStack";
import { WIDGET_CATALOG } from "../dashboard/WidgetGalleryPanel";
import { getWidgetTitle } from "../../app/dashboardUtils";
import { DEVICE_PROFILES } from "../../app/constants";
import { normalizeSourceKey } from "../../app/variableUtils";
import { pickFile, pickDirectory } from "../../app/filePickerHelpers";

interface AppModalsProps {
  // DevTools
  devToolsOpen: boolean;
  status: BackendStatus | null;
  tools: ToolStatus[];
  gdbStatus: GdbStatus;
  expression: string;
  evalLoading: boolean;
  evalResult: EvaluateExpressionResult | null;
  memBytesResult: ReadMemoryBytesResult | null;
  monitorResult: OpenOcdMonitorResult | null;
  evalError: string;
  miCommand: string;
  t: I18nDict;
  setDevToolsOpen: (v: boolean) => void;
  setExpression: (v: string) => void;
  setMiCommand: (v: string) => void;
  checkStatus: () => void;
  checkToolchain: () => void;
  evaluateExpr: () => void;
  readCpuid: () => void;
  readCpuidByBytes: () => void;
  readCpuidByMdw: () => void;
  sendCustomMiCommand: () => void;

  // Symbol Browser
  symbolBrowserOpen: boolean;
  elfPath: string;
  symbolSearch: string;
  symbols: ElfSymbol[];
  symbolsLoading: boolean;
  symbolsError: string | null;
  includeFunctions: boolean;
  symbolTypeFilter: "all" | "variables" | "functions";
  symbolTypeCache: Record<string, GdbTypeInfo>;
  symbolTypeLoading: Record<string, boolean>;
  watchVars: WatchVariable[];
  setSymbolBrowserOpen: (v: boolean) => void;
  setSymbolSearch: (v: string) => void;
  setIncludeFunctions: (v: boolean) => void;
  setSymbolTypeFilter: (v: "all" | "variables" | "functions") => void;
  loadElfSymbols: () => void;
  resolveSymbolType: (symbol: ElfSymbol) => Promise<void>;
  addWatchFromSymbol: (symbol: ElfSymbol) => void;

  // Variable Picker
  variablePickerOpen: boolean;
  symbolLoadSource: string;
  symbolLoadMessage: string;
  variableTree: VariableTreeNode[];
  variableTreeLoading: boolean;
  variableTreeError: string;
  variableProviderMode: "merged" | "gdb" | "nm";
  selectedSourceFile: string;
  variableSearch: string;
  expandedVariableIds: Record<string, boolean>;
  selectedVariableNodeId: string | null;
  collapsedVariableFileGroups: Record<string, boolean>;
  collapsedSourceDirs: Record<string, boolean>;
  pickerLeftWidth: number;
  pickerRightWidth: number;
  projectRootForVariablePicker: string;
  sourceFileTree: SourceFileTreeNode[];
  sourceFilesForSidebar: string[];
  symbolCacheStats: { variables: number; typeInfo: number; expanded: number };
  recentAddedExpressions: string[];
  selectedWidgetId: string | null;
  language: AppLanguage;
  setVariablePickerOpen: (v: boolean) => void;
  setSelectedSourceFile: (v: string) => void;
  setVariableSearch: (v: string) => void;
  setCollapsedSourceDirs: (updater: (prev: Record<string, boolean>) => Record<string, boolean>) => void;
  setCollapsedVariableFileGroups: (updater: (prev: Record<string, boolean>) => Record<string, boolean>) => void;
  setSelectedVariableNodeId: (v: string | null) => void;
  setVariableProviderMode: (mode: "merged" | "gdb" | "nm") => void;
  loadVariablesWithCache: (forceReload: boolean) => void;
  expandVariableNode: (id: string) => void;
  addVariableNodeToWatch: (node: VariableTreeNode) => void;
  batchAddDrawableChildren: (node: VariableTreeNode) => void;
  getFilteredVariableTree: () => VariableTreeNode[];
  getGroupedVariableTree: (projectRoot: string) => Record<string, VariableTreeNode[]>;
  hasVariablePickerViewFilter: () => boolean;
  getValidVariableCount: () => number;
  resetVariablePickerViewState: () => void;
  onBindExpressionToWidget: (widgetId: string, expression: string, opts?: { valueType?: WatchVariable["value_type"] }) => void;
  setProfileMessage: (msg: { type: "error" | "info" | "success"; text: string } | null) => void;
  setDashboardMode: (mode: "classic" | "dashboard") => void;
  addWatchExpression: (expression: string, valueType?: WatchVariable["value_type"], options?: { plotVisible?: boolean }) => void;
  handlePickerResizerDown: (side: "left" | "right") => (e: React.PointerEvent) => void;

  // Command Palette
  commandPaletteOpen: boolean;
  commandQuery: string;
  commandSelectedIdx: number;
  getCommandActions: () => CommandAction[];
  getFilteredCommandActions: (getActions: () => CommandAction[]) => CommandAction[];
  setCommandPaletteOpen: (v: boolean) => void;
  setCommandQuery: (v: string) => void;
  setCommandSelectedIdx: (v: number) => void;

  // Debug Snapshot
  debugSnapshotOpen: boolean;
  debugSnapshotTab: DebugSnapshotTab;
  buildAgentSnapshot: () => AgentSnapshot;
  setDebugSnapshotOpen: (v: boolean) => void;
  setDebugSnapshotTab: (tab: DebugSnapshotTab) => void;

  // Agent Bridge
  agentBridgeOpen: boolean;
  agentBridgeEnabled: boolean;
  agentSnapshotPath: string;
  agentSnapshotIntervalMs: number;
  agentLastWriteMs: number | null;
  agentBridgeError: string;
  writeAgentSnapshot: () => void;
  setAgentBridgeOpen: (v: boolean) => void;
  setAgentBridgeEnabled: (v: boolean) => void;
  setAgentSnapshotPath: (v: string) => void;
  setAgentSnapshotIntervalMs: (v: number) => void;
  mcpLog: McpDebugLogApi;
  autoOpenInspector?: boolean;

  // Claude Project Setup
  claudeProjectSetupOpen: boolean;
  setClaudeProjectSetupOpen: (v: boolean) => void;

  // Workspace Rename
  workspaceRenameOpen: boolean;
  workspaceRenameDraft: string;
  setWorkspaceRenameOpen: (v: boolean) => void;
  setWorkspaceRenameDraft: (v: string) => void;
  applyWorkspaceRename: () => void;

  // Settings
  settingsOpen: boolean;
  settingsTab: SettingsTab;
  appTheme: AppTheme;
  deviceProfile: string;
  chartMaxPoints: number;
  toolchainBinDir: string;
  gdbExePath: string;
  ocdExePath: string;
  ocdScriptsDir: string;
  ocdCfgFile: string;
  ocdExtraCommands: string;
  disableTelnetTcl: boolean;
  agentApiSettings: PidAgentApiSettings;
  setSettingsOpen: (v: boolean) => void;
  setSettingsTab: (tab: SettingsTab) => void;
  setLanguage: (lang: AppLanguage) => void;
  setAppTheme: (theme: AppTheme) => void;
  handleDeviceProfileSelect: (profileKey: string) => void;
  setChartMaxPoints: (v: number) => void;
  setToolchainBinDir: (v: string) => void;
  setGdbExePath: (v: string) => void;
  setOcdExePath: (v: string) => void;
  setOcdScriptsDir: (v: string) => void;
  setOcdCfgFile: (v: string) => void;
  setOcdExtraCommands: (v: string) => void;
  setDisableTelnetTcl: (v: boolean) => void;
  onAgentApiSettingsChange: (patch: Partial<PidAgentApiSettings>) => void;

  // Dashboard Context Menu
  dashboardContextMenu: { kind: "widget" | "selection" | "canvas"; x: number; y: number; widgetId?: string } | null;
  selectedWidgetIds: string[];
  dashboardCanvas: DashboardCanvas;
  closeContextMenu: () => void;
  duplicateDashboardWidget: (id: string) => void;
  deleteDashboardWidget: (id: string) => void;
  tidyArrangeSelected: () => void;
  alignSelected: (side: "left" | "top") => void;
  equalizeSelected: (axis: "both") => void;
  distributeSelected: (dir: "horizontal") => void;
  duplicateSelectedWidgets: () => void;
  deleteSelectedWidgets: () => void;
  selectAllWidgets: () => void;
  clearWidgetSelection: () => void;
  setMultiWidgetSelection: (ids: string[]) => void;

  // Drag Ghosts
  expressionDrag: { active: boolean; x: number; y: number; payload: { label?: string; expression?: string } } | null;
  paletteDrag: { active: boolean; x: number; y: number; type: DashboardWidgetType } | null;

  // Toast
  toasts: AppToast[];
  dismissToast: (id: string) => void;
}

export function AppModals(p: AppModalsProps) {
  return (
    <>
      <DevToolsHost
        devToolsOpen={p.devToolsOpen}
        status={p.status}
        tools={p.tools}
        gdbStatus={p.gdbStatus}
        expression={p.expression}
        evalLoading={p.evalLoading}
        evalResult={p.evalResult}
        memBytesResult={p.memBytesResult}
        monitorResult={p.monitorResult}
        evalError={p.evalError}
        miCommand={p.miCommand}
        t={p.t}
        onClose={() => p.setDevToolsOpen(false)}
        onExpressionChange={p.setExpression}
        onMiCommandChange={p.setMiCommand}
        onCheckStatus={p.checkStatus}
        onCheckToolchain={p.checkToolchain}
        onEvaluate={p.evaluateExpr}
        onReadCpuid={p.readCpuid}
        onReadCpuidByBytes={p.readCpuidByBytes}
        onReadCpuidByMdw={p.readCpuidByMdw}
        onSendMiCommand={p.sendCustomMiCommand}
      />

      <SymbolBrowserHost
        symbolBrowserOpen={p.symbolBrowserOpen}
        elfPath={p.elfPath}
        symbolSearch={p.symbolSearch}
        symbols={p.symbols}
        symbolsLoading={p.symbolsLoading}
        symbolsError={p.symbolsError}
        includeFunctions={p.includeFunctions}
        symbolTypeFilter={p.symbolTypeFilter}
        symbolTypeCache={p.symbolTypeCache}
        symbolTypeLoading={p.symbolTypeLoading}
        watchVars={p.watchVars}
        gdbStatus={p.gdbStatus}
        t={p.t}
        onClose={() => p.setSymbolBrowserOpen(false)}
        onSymbolSearchChange={p.setSymbolSearch}
        onIncludeFunctionsChange={p.setIncludeFunctions}
        onSymbolTypeFilterChange={p.setSymbolTypeFilter}
        onLoadElfSymbols={p.loadElfSymbols}
        onResolveSymbolType={p.resolveSymbolType}
        onAddWatchFromSymbol={p.addWatchFromSymbol}
      />

      <VariablePickerHost
        variablePickerOpen={p.variablePickerOpen}
        elfPath={p.elfPath}
        symbolLoadSource={p.symbolLoadSource}
        symbolLoadMessage={p.symbolLoadMessage}
        variableTree={p.variableTree}
        variableTreeLoading={p.variableTreeLoading}
        variableTreeError={p.variableTreeError}
        variableProviderMode={p.variableProviderMode}
        selectedSourceFile={p.selectedSourceFile}
        variableSearch={p.variableSearch}
        expandedVariableIds={p.expandedVariableIds}
        selectedVariableNodeId={p.selectedVariableNodeId}
        collapsedVariableFileGroups={p.collapsedVariableFileGroups}
        collapsedSourceDirs={p.collapsedSourceDirs}
        pickerLeftWidth={p.pickerLeftWidth}
        pickerRightWidth={p.pickerRightWidth}
        projectRootForVariablePicker={p.projectRootForVariablePicker}
        sourceFileTree={p.sourceFileTree}
        sourceFilesForSidebar={p.sourceFilesForSidebar}
        symbolCacheStats={p.symbolCacheStats}
        recentAddedExpressions={p.recentAddedExpressions}
        gdbStatus={p.gdbStatus}
        selectedWidgetId={p.selectedWidgetId}
        language={p.language}
        t={p.t}
        onClose={() => p.setVariablePickerOpen(false)}
        onSetSelectedSourceFile={p.setSelectedSourceFile}
        onSetVariableSearch={p.setVariableSearch}
        onSetCollapsedSourceDirs={p.setCollapsedSourceDirs}
        onSetCollapsedVariableFileGroups={p.setCollapsedVariableFileGroups}
        onSetSelectedVariableNodeId={p.setSelectedVariableNodeId}
        onSetVariableProviderMode={p.setVariableProviderMode}
        onLoadVariablesWithCache={p.loadVariablesWithCache}
        onExpandVariableNode={p.expandVariableNode}
        onAddVariableNodeToWatch={p.addVariableNodeToWatch}
        onBatchAddDrawableChildren={p.batchAddDrawableChildren}
        onGetFilteredVariableTree={p.getFilteredVariableTree}
        onGetGroupedVariableTree={p.getGroupedVariableTree}
        onNormalizeSourceKey={(k) => normalizeSourceKey(k, p.t.allFiles)}
        onHasVariablePickerViewFilter={p.hasVariablePickerViewFilter}
        onGetValidVariableCount={p.getValidVariableCount}
        onResetVariablePickerViewState={p.resetVariablePickerViewState}
        onBindExpressionToWidget={p.onBindExpressionToWidget}
        onSetProfileMessage={p.setProfileMessage}
        onSetDashboardMode={p.setDashboardMode}
        onAddWatchExpression={p.addWatchExpression}
        onHandlePickerResizerDown={p.handlePickerResizerDown}
      />

      <CommandPaletteHost
        commandPaletteOpen={p.commandPaletteOpen}
        commandQuery={p.commandQuery}
        commandSelectedIdx={p.commandSelectedIdx}
        getCommandActions={p.getCommandActions}
        getFilteredCommandActions={p.getFilteredCommandActions}
        t={p.t}
        setCommandPaletteOpen={p.setCommandPaletteOpen}
        setCommandQuery={p.setCommandQuery}
        setCommandSelectedIdx={p.setCommandSelectedIdx}
      />

      <DebugSnapshotHost
        debugSnapshotOpen={p.debugSnapshotOpen}
        debugSnapshotTab={p.debugSnapshotTab}
        buildAgentSnapshot={p.buildAgentSnapshot}
        t={p.t}
        onClose={() => p.setDebugSnapshotOpen(false)}
        onSnapshotTabChange={p.setDebugSnapshotTab}
        onSetProfileMessage={p.setProfileMessage}
      />

      <AgentBridgeHost
        agentBridgeOpen={p.agentBridgeOpen}
        agentBridgeEnabled={p.agentBridgeEnabled}
        setAgentBridgeEnabled={p.setAgentBridgeEnabled}
        agentSnapshotPath={p.agentSnapshotPath}
        setAgentSnapshotPath={p.setAgentSnapshotPath}
        agentSnapshotIntervalMs={p.agentSnapshotIntervalMs}
        setAgentSnapshotIntervalMs={p.setAgentSnapshotIntervalMs}
        agentLastWriteMs={p.agentLastWriteMs}
        agentBridgeError={p.agentBridgeError}
        buildAgentSnapshot={p.buildAgentSnapshot}
        writeAgentSnapshot={p.writeAgentSnapshot}
        t={p.t}
        setProfileMessage={p.setProfileMessage}
        mcpLog={p.mcpLog}
        onClose={() => p.setAgentBridgeOpen(false)}
        autoOpenInspector={p.autoOpenInspector}
      />

      {p.claudeProjectSetupOpen && (
        <ClaudeProjectSetupModal
          t={p.t}
          onClose={() => p.setClaudeProjectSetupOpen(false)}
          setProfileMessage={p.setProfileMessage}
        />
      )}

      {p.workspaceRenameOpen && (
        <WorkspaceRenameModal
          draft={p.workspaceRenameDraft}
          language={p.language}
          t={p.t}
          onDraftChange={p.setWorkspaceRenameDraft}
          onClose={() => p.setWorkspaceRenameOpen(false)}
          onSubmit={p.applyWorkspaceRename}
        />
      )}

      {p.settingsOpen && (
        <SettingsModal
          settingsTab={p.settingsTab}
          language={p.language}
          appTheme={p.appTheme}
          deviceProfile={p.deviceProfile}
          deviceProfiles={DEVICE_PROFILES}
          chartMaxPoints={p.chartMaxPoints}
          toolchainBinDir={p.toolchainBinDir}
          gdbExePath={p.gdbExePath}
          ocdExePath={p.ocdExePath}
          ocdScriptsDir={p.ocdScriptsDir}
          ocdCfgFile={p.ocdCfgFile}
          ocdExtraCommands={p.ocdExtraCommands}
          disableTelnetTcl={p.disableTelnetTcl}
          agentApiSettings={p.agentApiSettings}
          t={p.t}
          onClose={() => p.setSettingsOpen(false)}
          onSettingsTabChange={p.setSettingsTab}
          onLanguageChange={p.setLanguage}
          onAppThemeChange={p.setAppTheme}
          onDeviceProfileSelect={p.handleDeviceProfileSelect}
          onChartMaxPointsChange={p.setChartMaxPoints}
          onToolchainBinDirChange={p.setToolchainBinDir}
          onGdbExePathChange={p.setGdbExePath}
          onOcdExePathChange={p.setOcdExePath}
          onOcdScriptsDirChange={p.setOcdScriptsDir}
          onOcdCfgFileChange={p.setOcdCfgFile}
          onOcdExtraCommandsChange={p.setOcdExtraCommands}
          onDisableTelnetTclChange={p.setDisableTelnetTcl}
          onAgentApiSettingsChange={p.onAgentApiSettingsChange}
          onPickFile={pickFile}
          onPickDirectory={pickDirectory}
        />
      )}

      {p.dashboardContextMenu && (
        <DashboardContextMenu
          language={p.language}
          t={p.t}
          contextMenu={p.dashboardContextMenu}
          selectedWidgetIds={p.selectedWidgetIds}
          dashboardCanvas={p.dashboardCanvas}
          onClose={p.closeContextMenu}
          onDuplicateWidget={p.duplicateDashboardWidget}
          onDeleteWidget={p.deleteDashboardWidget}
          onTidyArrange={p.tidyArrangeSelected}
          onAlignSelected={p.alignSelected}
          onEqualizeSelected={p.equalizeSelected}
          onDistributeSelected={p.distributeSelected}
          onDuplicateSelected={p.duplicateSelectedWidgets}
          onDeleteSelected={p.deleteSelectedWidgets}
          onSelectAll={p.selectAllWidgets}
          onTidyArrangeAll={p.tidyArrangeSelected}
          onClearSelection={p.clearWidgetSelection}
          onSetMultiWidgetSelection={p.setMultiWidgetSelection}
        />
      )}

      <ExpressionDragGhost
        active={!!p.expressionDrag?.active}
        x={p.expressionDrag?.x ?? 0}
        y={p.expressionDrag?.y ?? 0}
        label={p.expressionDrag?.payload.label || p.expressionDrag?.payload.expression || ""}
      />

      <PaletteDragGhost
        active={!!p.paletteDrag?.active}
        x={p.paletteDrag?.x ?? 0}
        y={p.paletteDrag?.y ?? 0}
        type={p.paletteDrag?.type ?? "numeric_card"}
        title={p.paletteDrag ? getWidgetTitle(p.paletteDrag.type, WIDGET_CATALOG, p.t) : ""}
      />

      <ToastStack toasts={p.toasts} onDismiss={p.dismissToast} />
    </>
  );
}
