import { useEffect, useRef } from "react";
import type { WatchVariable, WatchMode, GdbStatus, OpenOcdStatus } from "../types/gdb";
import type { SessionMarker, PlotYScaleMode, PlotXMode, PlotChannelConfig } from "../types/plot";
import type { DashboardCanvas } from "../types/dashboard";
import { buildAgentSnapshot as buildAgentSnapshotPure } from "./agentSnapshot";
import type { AgentSnapshot } from "./agentSnapshot";
import { getWatchGroupName as getWatchGroupNameHelper } from "./watchHelpers";
import { writeTextFile } from "./tauriApi";

const MIN_AUTOMATIC_SNAPSHOT_INTERVAL_MS = 1000;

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
  const writeInFlightRef = useRef(false);
  writeAgentSnapshotRef.current = async () => {
    if (writeInFlightRef.current) return;
    if (!agentSnapshotPath) {
      setAgentBridgeError("No snapshot path set");
      return;
    }
    writeInFlightRef.current = true;
    try {
      const snapshot = buildAgentSnapshot();
      await writeTextFile(agentSnapshotPath, JSON.stringify(snapshot, null, 2));
      setAgentLastWriteMs(Date.now());
      setAgentBridgeError("");
    } catch (e) {
      setAgentBridgeError(String(e));
    } finally {
      writeInFlightRef.current = false;
    }
  };

  useEffect(() => {
    if (!agentBridgeEnabled || !agentSnapshotPath) return;
    let disposed = false;
    let timer: number | null = null;
    const intervalMs = Math.max(MIN_AUTOMATIC_SNAPSHOT_INTERVAL_MS, agentSnapshotIntervalMs);
    const scheduleNext = () => {
      if (disposed) return;
      timer = window.setTimeout(async () => {
        if (document.visibilityState !== "hidden") {
          await writeAgentSnapshotRef.current();
        }
        scheduleNext();
      }, intervalMs);
    };
    scheduleNext();
    return () => {
      disposed = true;
      if (timer != null) window.clearTimeout(timer);
    };
  }, [agentBridgeEnabled, agentSnapshotPath, agentSnapshotIntervalMs]);

  return { buildAgentSnapshot, writeAgentSnapshot: () => writeAgentSnapshotRef.current() };
}
