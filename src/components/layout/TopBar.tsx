import type { OpenOcdStatus, GdbStatus } from "../../types/gdb";
import type { LogTab } from "../../types/serial";

type TopMenu = "file" | "view" | "variables" | "tools" | "settings" | null;
type LeftWorkbenchTab = "device" | "agent" | "variables" | "watch" | "widgets" | "stream";
type LayoutPreset = string;

interface TopBarProps {
  activeMenu: TopMenu;
  onToggleMenu: (menu: TopMenu, e: React.MouseEvent) => void;
  onSetActiveMenu: (menu: TopMenu) => void;
  language: "zh" | "en";
  t: Record<string, string>;
  workspaceName: string;
  workspaceDirty: boolean;
  currentWorkspacePath: string | null;
  ocdOk: boolean;
  ocdStatus: OpenOcdStatus;
  gdbOk: boolean;
  gdbStatus: GdbStatus;
  watchRunning: boolean;
  watchInterval: number;
  watchSessionId: number;
  onWindowMinimize: () => void;
  onWindowMaximize: () => void;
  onWindowClose: () => void;
  onStopWindowButtonEvent: (e: React.SyntheticEvent) => void;
  onOpenRenameWorkspaceDialog: () => void;
  onNewWorkspace: () => void;
  onOpenWorkspace: () => void;
  onOpenRecentWorkspace: (path: string) => void;
  onSaveWorkspace: () => void;
  onSaveWorkspaceAs: () => void;
  onOpenDashboard: () => void;
  onSaveDashboardAs: () => void;
  onExportWatchDataCsv: () => void;
  recentWorkspaces: Array<{ path: string; name: string; updatedAt: string }>;
  onSetDashboardMode: (mode: "classic" | "dashboard") => void;
  onSetActiveLeftTab: (tab: LeftWorkbenchTab) => void;
  onToggleLogs: () => void;
  onShowLogs: () => void;
  onSetLogTab: (tab: LogTab) => void;
  onResetWorkspaceLayout: () => void;
  onApplyLayoutPreset: (preset: LayoutPreset) => void;
  layoutPresets: Record<string, unknown>;
  onOpenVariablePicker: () => void;
  onOpenSymbolBrowser: () => void;
  onStartWatch: () => void;
  onStopWatch: () => void;
  onClearWatch: () => void;
  onOpenCommandPalette: () => void;
  onOpenDebugSnapshot: () => void;
  onOpenAgentBridge: () => void;
  onOpenAgentDebugInspector: () => void;
  onOpenDevTools: () => void;
  onOpenClaudeProjectSetup: () => void;
  onOpenSettings: () => void;
}

export function TopBar({
  activeMenu,
  onToggleMenu,
  onSetActiveMenu,
  language,
  t,
  workspaceName,
  workspaceDirty,
  currentWorkspacePath,
  ocdOk,
  ocdStatus,
  gdbOk,
  gdbStatus,
  watchRunning,
  watchInterval,
  watchSessionId,
  onWindowMinimize,
  onWindowMaximize,
  onWindowClose,
  onStopWindowButtonEvent,
  onOpenRenameWorkspaceDialog,
  onNewWorkspace,
  onOpenWorkspace,
  onOpenRecentWorkspace,
  onSaveWorkspace,
  onSaveWorkspaceAs,
  onOpenDashboard,
  onSaveDashboardAs,
  onExportWatchDataCsv,
  recentWorkspaces,
  onSetDashboardMode,
  onSetActiveLeftTab,
  onToggleLogs,
  onShowLogs,
  onSetLogTab,
  onResetWorkspaceLayout,
  onApplyLayoutPreset,
  layoutPresets,
  onOpenVariablePicker,
  onOpenSymbolBrowser,
  onStartWatch,
  onStopWatch,
  onClearWatch,
  onOpenCommandPalette,
  onOpenDebugSnapshot,
  onOpenAgentBridge,
  onOpenAgentDebugInspector,
  onOpenDevTools,
  onOpenClaudeProjectSetup,
  onOpenSettings,
}: TopBarProps) {
  return (
    <header className="topbar" onDoubleClick={(e) => {
      const target = e.target as HTMLElement;
      if (target.closest("button") || target.closest("input") || target.closest("select") || target.closest("textarea") || target.closest(".menu-bar") || target.closest(".window-controls")) return;
      onWindowMaximize();
    }}>
      <div className="brand" data-tauri-drag-region>
        <span className="octo-pet" aria-hidden="true">
          <img className="app-title-icon" src="/icon.png" alt="" draggable={false} />
          <span className="octo-pet-bubble">ready</span>
        </span>
        <span className="brand-title">OctoLink</span>
        <span className="brand-subtitle">Embedded Debugging Bridge</span>
      </div>

      <nav className="menu-bar">
        <div className="menu-root">
          <button className={`menu-button${activeMenu === "file" ? " active" : ""}`} onClick={(e) => onToggleMenu("file", e)}>{t.file}</button>
          {activeMenu === "file" && (
            <div className="menu-dropdown" onClick={(e) => e.stopPropagation()} onMouseDown={(e) => e.stopPropagation()}>
              <div className="menu-dropdown-label">{t.workspaceLabel||"Workspace"}</div>
              <button className="menu-dropdown-item" onClick={() => { onNewWorkspace(); onSetActiveMenu(null); }}>{t.newWorkspace||"New Workspace"}</button>
              <button className="menu-dropdown-item" onClick={() => { onOpenWorkspace(); onSetActiveMenu(null); }}>{t.openWorkspace||"Open Workspace..."}</button>
              <button className="menu-dropdown-item" onClick={() => { onSaveWorkspace(); onSetActiveMenu(null); }}>{t.saveWorkspace||"Save Workspace"}{workspaceDirty ? " *" : ""}<span className="menu-shortcut">Ctrl+S</span></button>
              <button className="menu-dropdown-item" onClick={() => { onSaveWorkspaceAs(); onSetActiveMenu(null); }}>{t.saveWorkspaceAs||"Save As..."}<span className="menu-shortcut">Ctrl+Shift+S</span></button>
              <button className="menu-dropdown-item" onClick={() => { onOpenRenameWorkspaceDialog(); onSetActiveMenu(null); }}>{t.renameWorkspace||"Rename Workspace..."}</button>
              <div className="menu-dropdown-divider" />
              <div className="menu-dropdown-label">{t.dashboardOnly||"Dashboard Only"}</div>
              <button className="menu-dropdown-item" onClick={() => { onOpenDashboard(); onSetActiveMenu(null); }}>{t.importDashboardOnly||"Import Dashboard Only..."}</button>
              <button className="menu-dropdown-item" onClick={() => { onSaveDashboardAs(); onSetActiveMenu(null); }}>{t.exportDashboardOnly||"Export Dashboard Only..."}</button>
              <div className="menu-dropdown-divider" />
              <button className="menu-dropdown-item" onClick={() => onExportWatchDataCsv()}>{t.exportWatchDataCsv}</button>
              {recentWorkspaces.length > 0 && <div className="menu-dropdown-divider" />}
              {recentWorkspaces.length > 0 && <div className="menu-dropdown-label">{t.recentWorkspaces||"Recent Workspaces"}</div>}
              {recentWorkspaces.slice(0,5).map((rw) => (
                <button key={rw.path} className="menu-dropdown-item" onClick={() => { onSetActiveMenu(null); onOpenRecentWorkspace(rw.path); }} title={rw.path}>{rw.name}</button>
              ))}
              <div className="menu-dropdown-divider" />
              <div className="menu-dropdown-hint" style={{fontSize:11,color:"var(--muted)",padding:"4px 12px"}}>{t.workspacePrimaryHint}</div>
            </div>
          )}
        </div>
        <div className="menu-root">
          <button className={`menu-button${activeMenu === "view" ? " active" : ""}`} onClick={(e) => onToggleMenu("view", e)}>{t.view}</button>
          {activeMenu === "view" && (
            <div className="menu-dropdown" onClick={(e) => e.stopPropagation()} onMouseDown={(e) => e.stopPropagation()}>
              <button className="menu-dropdown-item" onClick={() => { onSetDashboardMode("classic"); onSetActiveMenu(null); }}>{language === "zh" ? "经典工作台" : "Classic Workspace"}</button>
              <button className="menu-dropdown-item" onClick={() => { onSetDashboardMode("dashboard"); onSetActiveMenu(null); }}>{t.dashboardCanvas}</button>
              <button className="menu-dropdown-item" onClick={() => { onSetActiveLeftTab("widgets"); onSetActiveMenu(null); }}>{t.widgetPalette}<span className="menu-shortcut">Ctrl+4</span></button>
              <button className="menu-dropdown-item" onClick={() => { onSetActiveLeftTab("stream"); onSetActiveMenu(null); }}>{language === "zh" ? "串口面板" : "Stream Panel"}<span className="menu-shortcut">Ctrl+5</span></button>
              <div className="menu-dropdown-divider" />
              <button className="menu-dropdown-item" onClick={() => { onToggleLogs(); onSetActiveMenu(null); }}>{t.toggleConsole}</button>
              <button className="menu-dropdown-item" onClick={() => { onSetLogTab("gdb"); onShowLogs(); onSetActiveMenu(null); }}>GDB Console</button>
              <button className="menu-dropdown-item" onClick={() => { onSetLogTab("openocd"); onShowLogs(); onSetActiveMenu(null); }}>OpenOCD Console</button>
              <button className="menu-dropdown-item" onClick={() => { onSetLogTab("serial"); onShowLogs(); onSetActiveMenu(null); }}>Serial Console</button>
              <div className="menu-dropdown-divider" />
              <button className="menu-dropdown-item" onClick={() => { onResetWorkspaceLayout(); onSetActiveMenu(null); }}>{t.resetLayout}</button>
              <div className="menu-dropdown-label">{t.layoutPreset}</div>
              {Object.entries(layoutPresets).map(([key]) => (
                <button key={key} className="menu-dropdown-item" onClick={() => { onApplyLayoutPreset(key); onSetActiveMenu(null); }}>
                  {t[key as keyof typeof t] || key}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="menu-root">
          <button className={`menu-button${activeMenu === "variables" ? " active" : ""}`} onClick={(e) => onToggleMenu("variables", e)}>{t.variableMenu}</button>
          {activeMenu === "variables" && (
            <div className="menu-dropdown" onClick={(e) => e.stopPropagation()} onMouseDown={(e) => e.stopPropagation()}>
              <button className="menu-dropdown-item" onClick={() => { onOpenVariablePicker(); onSetActiveMenu(null); }}>{t.variablePicker}</button>
              <button className="menu-dropdown-item" onClick={() => { onOpenSymbolBrowser(); onSetActiveMenu(null); }}>{t.symbolBrowser}</button>
              <div className="menu-dropdown-divider" />
              <button className="menu-dropdown-item" onClick={() => { onStartWatch(); onSetActiveMenu(null); }}>{t.startWatch}</button>
              <button className="menu-dropdown-item" onClick={() => { onStopWatch(); onSetActiveMenu(null); }}>{t.stopWatch}</button>
              <button className="menu-dropdown-item" onClick={() => { onClearWatch(); onSetActiveMenu(null); }}>{language === "zh" ? "清空监视" : "Clear Watch"}</button>
            </div>
          )}
        </div>
        <div className="menu-root">
          <button className={`menu-button${activeMenu === "tools" ? " active" : ""}`} onClick={(e) => onToggleMenu("tools", e)}>{t.tools}</button>
          {activeMenu === "tools" && (
            <div className="menu-dropdown" onClick={(e) => e.stopPropagation()} onMouseDown={(e) => e.stopPropagation()}>
              <button className="menu-dropdown-item" onClick={() => { onOpenCommandPalette(); onSetActiveMenu(null); }}>{t.commandPalette}<span className="menu-shortcut">Ctrl+K</span></button>
              <div className="menu-dropdown-divider" />
              <button className="menu-dropdown-item" onClick={() => { onOpenDebugSnapshot(); onSetActiveMenu(null); }}>{t.debugSnapshot}</button>
              <button className="menu-dropdown-item" onClick={() => { onOpenAgentBridge(); onSetActiveMenu(null); }}>{t.agentBridge}</button>
              <button className="menu-dropdown-item" onClick={() => { onOpenAgentDebugInspector(); onSetActiveMenu(null); }}>{t.agentDebugInspector || "Agent Debug Inspector"}</button>
              <button className="menu-dropdown-item" onClick={() => { onOpenClaudeProjectSetup(); onSetActiveMenu(null); }}>{t.claudeProjectSetup||"Claude Project Setup"}</button>
              <button className="menu-dropdown-item" onClick={() => { onOpenDevTools(); onSetActiveMenu(null); }}>{t.toggleDevTools}</button>
              <div className="menu-dropdown-divider" />
              <button className="menu-dropdown-item" onClick={() => onExportWatchDataCsv()}>{t.exportWatchDataCsv}</button>
            </div>
          )}
        </div>
        <div className="menu-root">
          <button className="menu-button" onClick={(e) => { e.stopPropagation(); onOpenSettings(); }}>{t.settings}</button>
        </div>
      </nav>

      <div className="topbar-drag-spacer" data-tauri-drag-region />

      <div className="profile-display">
        <span className="profile-name workspace-title-chip" onClick={onOpenRenameWorkspaceDialog} title={currentWorkspacePath || workspaceName}>
          <span className="workspace-title-prefix">{t.workspaceTitlePrefix}:</span>
          <span className="workspace-title-name">{workspaceName || "Untitled Workspace"}</span>
          {workspaceDirty && <span className="workspace-title-dirty"> *</span>}
          <span className="profile-edit-icon">&#9998;</span>
        </span>
      </div>

      <div className="top-status">
        <span><span className={ocdOk ? "badge badge-ok" : ocdStatus.running ? "badge badge-stale" : "badge badge-neutral"}>
          {t.openocd}: {ocdOk ? "Ready" : ocdStatus.running ? "Starting" : "Stopped"}
        </span></span>
        <span><span className={gdbOk ? "badge badge-ok" : gdbStatus.running ? "badge badge-stale" : "badge badge-neutral"}>
          {t.gdb}: {gdbOk ? "Connected" : gdbStatus.running ? "Running" : "Stopped"}
        </span></span>
        <span><span className={ocdOk ? "debug-status-chip ready" : ocdStatus.running ? "debug-status-chip warning" : "debug-status-chip stopped"}>{t.openocd}: {ocdOk ? "Ready" : ocdStatus.running ? "Starting" : "Stopped"}</span></span>
        <span><span className={gdbOk ? "debug-status-chip ready" : gdbStatus.running ? "debug-status-chip warning" : "debug-status-chip stopped"}>{t.gdb}: {gdbOk ? "Connected" : gdbStatus.running ? "Running" : "Stopped"}</span></span>
        <span><span className={gdbStatus.target_state === "running" ? "debug-status-chip ready" : "debug-status-chip stopped"}>{t.target}: {gdbStatus.target_state === "running" ? t.running : t.stopped}</span></span>
        {watchRunning ? (
          <span className="debug-status-chip ready">Watch: {watchInterval}ms · S#{watchSessionId}</span>
        ) : (
          <span className="debug-status-chip stopped">{t.watchStopped}</span>
        )}
      </div>

      <div className="window-controls">
        <button
          className="window-control-button" type="button" title="Minimize" aria-label="Minimize"
          onPointerDown={onStopWindowButtonEvent} onMouseDown={onStopWindowButtonEvent} onDoubleClick={onStopWindowButtonEvent}
          onClick={(e) => { onStopWindowButtonEvent(e); void onWindowMinimize(); }}
        >─</button>
        <button
          className="window-control-button" type="button" title="Maximize / Restore" aria-label="Maximize / Restore"
          onPointerDown={onStopWindowButtonEvent} onMouseDown={onStopWindowButtonEvent} onDoubleClick={onStopWindowButtonEvent}
          onClick={(e) => { onStopWindowButtonEvent(e); void onWindowMaximize(); }}
        >□</button>
        <button
          className="window-control-button window-control-close" type="button" title="Close" aria-label="Close"
          onPointerDown={onStopWindowButtonEvent} onMouseDown={onStopWindowButtonEvent} onDoubleClick={onStopWindowButtonEvent}
          onClick={(e) => { onStopWindowButtonEvent(e); void onWindowClose(); }}
        >×</button>
      </div>
    </header>
  );
}
