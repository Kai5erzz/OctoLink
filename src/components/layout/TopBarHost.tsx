import type { OpenOcdStatus, GdbStatus } from "../../types/gdb";
import type { LogTab } from "../../types/serial";
import type { LeftWorkbenchTab } from "../../app/workspaceUtils";
import { TopBar } from "./TopBar";

type TopMenu = "file" | "view" | "variables" | "tools" | "settings" | null;
type LayoutPreset = string;

interface TopBarHostProps {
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
  onOpenPidTuner: () => void;
  onOpenDevTools: () => void;
  onOpenClaudeProjectSetup: () => void;
  onOpenSettings: () => void;
}

export function TopBarHost(props: TopBarHostProps) {
  return <TopBar {...props} />;
}
