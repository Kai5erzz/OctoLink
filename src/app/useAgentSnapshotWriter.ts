import { useEffect, useRef } from "react";
import type { WatchVariable, WatchMode, GdbStatus, OpenOcdStatus } from "../types/gdb";
import type { SessionMarker, PlotYScaleMode, PlotXMode, PlotChannelConfig } from "../types/plot";
import type { DashboardCanvas } from "../types/dashboard";
import { buildAgentSnapshot as buildAgentSnapshotPure } from "./agentSnapshot";
import type { AgentSnapshot } from "./agentSnapshot";
import { getWatchGroupName as getWatchGroupNameHelper } from "./watchHelpers";
import { writeTextFile } from "./tauriApi";

export interface UseAgentSnapshotWriterOptions {
  language: string;
  agentBridgeEnabled: boolean;
  agentSnapshotPath: string;
  agentSnapshotIntervalMs: number;
  currentProfileName: string;
  currentProfilePath: string | null;
  profileDirty: boolean;
  elfPath: string;
  deviceProfile: string;
  ocdCfgFile: string;
  ocdStatus: OpenOcdStatus;
  gdbStatus: GdbStatus;
  watchRunning: boolean;
  watchMode: WatchMode;
  watchInterval: number;
  watchVars: WatchVariable[];
  plotChannelConfig: Record<string, PlotChannelConfig>;
  chartVisibleIds: Record<string, boolean>;
  plotXMode: PlotXMode;
  plotYScaleMode: PlotYScaleMode;
  chartWindowSec: number;
  sessionMarkers: SessionMarker[];
  dashboardCanvas: DashboardCanvas;
  dashboardMode: "classic" | "dashboard";
  variableTree: unknown[];
  selectedSourceFile: string;
  variableSearch: string;
  gdbLogs: string[];
  ocdLogs: string[];
  connectError: string;
  watchError: string;
  gdbError: string;
  ocdError: string;
  variableTreeError: string;
  symbolsError: string;
  agentBridgeError: string;
  setAgentBridgeError: (e: string) => void;
  setAgentLastWriteMs: (ms: number) => void;
}

export function useAgentSnapshotWriter(options: UseAgentSnapshotWriterOptions) {
  const {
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
  } = options;

  function getWatchGroupName(expr: string): string {
    return getWatchGroupNameHelper(expr, language === "zh" ? "全局" : "Global");
  }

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

  const writeAgentSnapshotRef = useRef<() => Promise<void>>(async () => {});
  writeAgentSnapshotRef.current = async () => {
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
  };

  useEffect(() => {
    if (!agentBridgeEnabled || !agentSnapshotPath) return;
    const id = setInterval(() => { void writeAgentSnapshotRef.current(); }, Math.max(250, agentSnapshotIntervalMs));
    return () => clearInterval(id);
  }, [agentBridgeEnabled, agentSnapshotPath, agentSnapshotIntervalMs, watchVars, gdbStatus, ocdStatus]);

  return { buildAgentSnapshot, writeAgentSnapshot: () => writeAgentSnapshotRef.current() };
}
