import type { I18nDict } from "../../app/i18n";
import type {
  GdbStatus,
  WatchVariable,
  WatchMode,
} from "../../types/gdb";
import type {
  WatchHistoryMap,
  PlotChannelConfig,
} from "../../types/plot";
import type { DashboardWidgetType, DashboardCanvas } from "../../types/dashboard";
import type { LeftWorkbenchTab } from "../../app/workspaceUtils";
import type { AppLanguage } from "../settings/SettingsModal";
import type { DeviceConnectionPanelProps } from "../device/DeviceConnectionPanel";
import type { VariablesTabPanelProps } from "../variables/VariablesTabPanel";
import type { StreamTabPanelProps } from "../stream/StreamTabPanel";
import type { McpDebugLogApi } from "../../app/useMcpDebugLog";
import SidePanelHeader from "./SidePanelHeader";
import { WatchTabPanel } from "../watch/WatchTabPanel";
import { VariablesTabPanel } from "../variables/VariablesTabPanel";
import { WidgetGalleryPanel } from "../dashboard/WidgetGalleryPanel";
import { AgentBridgeSidePanel, type AgentWorkspaceHealthInput } from "../agent/AgentBridgeSidePanel";

import { DeviceConnectionPanel } from "../device/DeviceConnectionPanel";
import { StreamTabPanel } from "../stream/StreamTabPanel";
import { computeWatchStats } from "../../app/watchHelpers";

type DragSource = "watch" | "symbol" | "recent" | "quickTemplate" | "manual" | "stream";

interface WatchPanelProps {
  watchInput: string;
  onWatchInputChange: (v: string) => void;
  valueType: WatchVariable["value_type"] | "auto";
  onValueTypeChange: (v: WatchVariable["value_type"] | "auto") => void;
  onAddWatch: () => void;
  watchVars: WatchVariable[];
  recentWatchExpressions: string[];
  symbols: unknown[];
  onLoadElfSymbols: () => void;
  onSetSymbolBrowserOpen: (open: boolean) => void;
  onBeginExpressionPointerDrag: (e: React.PointerEvent, payload: { expression: string; valueType?: WatchVariable["value_type"]; source: string; label: string; typeName?: string | null; shape?: number[] }) => void;
  onMakeExpressionDragPayload: (p: { expression: string; valueType?: WatchVariable["value_type"]; source: DragSource; label?: string; typeName?: string | null }) => string;
  onInferValueType: (expr: string) => WatchVariable["value_type"];
  watchMode: WatchMode;
  onWatchModeChange: (mode: WatchMode) => void;
  runBeforeHaltMs: number;
  onRunBeforeHaltMsChange: (ms: number) => void;
  watchRunning: boolean;
  onStartWatch: () => void;
  onStopWatch: () => void;
  onClearWatch: () => void;
  gdbConnectedToTarget: boolean;
  watchInterval: number;
  onWatchIntervalChange: (ms: number) => void;
  watchPollInfo: { targetBefore: string; targetAfter: string; resumed: boolean; warning: string | null; error: string | null; steps: string[] } | null;
  lastPollStatus: string;
  lastPollElapsed: number | null;
  skippedPolls: number;
  watchError: string;
  selectedWatchId: string | null;
  watchHistoryRef: React.RefObject<WatchHistoryMap>;
  chartWindowSec: number;
  getPlotConfigForVar: (v: WatchVariable, index: number) => PlotChannelConfig;
  onUpdatePlotChannelConfig: (id: string, patch: Partial<PlotChannelConfig>) => void;
  onResetPlotChannelConfig: (id: string, index: number) => void;
}

interface WidgetPanelProps {
  paletteDrag: { type: DashboardWidgetType; active: boolean } | null;
  onBeginPalettePointerDrag: (e: React.PointerEvent, type: DashboardWidgetType) => void;
  onAddWidgetAt: (type: DashboardWidgetType) => void;
  dashboardMode: "classic" | "dashboard";
  onSetDashboardMode: (m: "classic" | "dashboard") => void;
  currentDashboardPath: string | null;
  dashboardDirty: boolean;
  dashboardCanvas: DashboardCanvas;
  selectedWidgetId: string | null;
}

export interface AgentPanelProps {
  enabled: boolean;
  onEnabledChange: (v: boolean) => void;
  snapshotPath: string;
  onSnapshotPathChange: (v: string) => void;
  snapshotIntervalMs: number;
  onSnapshotIntervalMsChange: (v: number) => void;
  lastWriteMs: number | null;
  error: string;
  onOpenModal: () => void;
  onWriteOnce: () => void;
  onCopyJson: () => void;
  onCopyAgentPrompt: () => void;
  mcpLog: McpDebugLogApi;
  autoOpenInspector: boolean;
  onAutoOpenInspectorChange: (v: boolean) => void;
  workspaceHealth: AgentWorkspaceHealthInput;
}

export interface SidePanelContentProps {
  activeLeftTab: LeftWorkbenchTab;
  language: AppLanguage;
  t: I18nDict;
  device: Omit<DeviceConnectionPanelProps, "language" | "t">;
  watch: WatchPanelProps;
  variables: Pick<VariablesTabPanelProps, "recentAddedExpressions" | "onOpenVariablePicker" | "onOpenSymbolBrowser" | "onInferValueType" | "onMakeDragPayload" | "onAddWatchFromTemplate">;
  widgets: WidgetPanelProps;
  stream: Omit<StreamTabPanelProps, "language" | "t">;
  agent: AgentPanelProps;
}

export function SidePanelContent({ activeLeftTab, language, t, device, watch, variables, widgets, stream, agent }: SidePanelContentProps) {
  return (
    <aside className="active-side-panel">
      <SidePanelHeader activeLeftTab={activeLeftTab} language={language} t={t} />
      <div className="side-panel-body">

      {activeLeftTab === "device" && (
        <DeviceConnectionPanel language={language} t={t} {...device} />
      )}

      {activeLeftTab === "agent" && (
        <AgentBridgeSidePanel
          enabled={agent.enabled}
          onEnabledChange={agent.onEnabledChange}
          snapshotPath={agent.snapshotPath}
          onSnapshotPathChange={agent.onSnapshotPathChange}
          snapshotIntervalMs={agent.snapshotIntervalMs}
          onSnapshotIntervalMsChange={agent.onSnapshotIntervalMsChange}
          lastWriteMs={agent.lastWriteMs}
          error={agent.error}
          t={t}
          onOpenModal={agent.onOpenModal}
          onWriteOnce={agent.onWriteOnce}
          onCopyJson={agent.onCopyJson}
          onCopyAgentPrompt={agent.onCopyAgentPrompt}
          mcpLog={agent.mcpLog}
          autoOpenInspector={agent.autoOpenInspector}
          onAutoOpenInspectorChange={agent.onAutoOpenInspectorChange}
          workspaceHealth={agent.workspaceHealth}
        />
      )}
      {activeLeftTab === "watch" && (
        <WatchTabPanel
          {...watch}
          computeWatchStats={computeWatchStats}
          t={t as Record<string, string>}
        />
      )}
      {activeLeftTab === "variables" && (
        <VariablesTabPanel t={t} language={language} {...variables} />
      )}
      {activeLeftTab === "widgets" && (
        <WidgetGalleryPanel language={language} t={t as Record<string, string>} {...widgets} />
      )}
      {activeLeftTab === "stream" && (
        <StreamTabPanel language={language} t={t} {...stream} />
      )}
      {activeLeftTab === "octolab" && (
        <div id="octolab-control-sidebar-host" className="octolab-control-sidebar-host" />
      )}
      </div>
    </aside>
  );
}
