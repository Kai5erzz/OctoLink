// ── Agent snapshot / prompt pure helpers ─────────────────────────────────────

import type { WatchVariable, WatchMode, GdbStatus, OpenOcdStatus } from "../types/gdb";
import type { SessionMarker, PlotYScaleMode, PlotXMode, PlotChannelConfig } from "../types/plot";
import type { DashboardCanvas } from "../types/dashboard";
import { parseWatchNumericValue } from "./workspaceUtils";

// ── Input contract ──────────────────────────────────────────────────────────

export interface AgentSnapshotInput {
  profileName: string;
  profilePath: string | null;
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
  getWatchGroupName: (expr: string) => string;
  // error sources
  connectError: string;
  watchError: string;
  gdbError: string;
  ocdError: string;
  variableTreeError: string;
  symbolsError: string;
  agentBridgeError: string;
}

// ── Output type ─────────────────────────────────────────────────────────────

export interface AgentSnapshot {
  schemaVersion: 1;
  kind: "octolink.agentSnapshot";
  generatedAt: string;
  profile: { name: string; path: string | null; dirty: boolean };
  project: { elfPath: string; deviceProfile: string; openocdCfgFile: string };
  target: {
    openocdRunning: boolean;
    gdbRunning: boolean;
    gdbConnected: boolean;
    targetState: string;
    targetReady: boolean;
  };
  watch: {
    running: boolean;
    mode: WatchMode;
    intervalMs: number;
    variables: Array<{
      expression: string;
      group: string;
      valueType: WatchVariable["value_type"];
      value: string | null;
      numericValue: number | null;
      status: "ok" | "error" | "stale" | "unknown";
      plotVisible: boolean;
      successCount: number;
      errorCount: number;
      lastUpdateMs: number | null;
      lastError: string | null;
    }>;
  };
  plot: { xMode: PlotXMode; yScaleMode: PlotYScaleMode; windowSec: number; visibleCount: number };
  markers: SessionMarker[];
  dashboard: {
    name: string;
    mode: "classic" | "dashboard";
    widgetCount: number;
    widgets: Array<{ id: string; type: string; title: string; bindings: string[] }>;
  };
  variablePicker: { loadedVariables: number; selectedSourceFile: string; search: string };
  logs: { recentGdb: string[]; recentOpenOcd: string[] };
  errors: string[];
  summary: string;
}

// ── Pure builders ───────────────────────────────────────────────────────────

export function buildAgentSnapshot(input: AgentSnapshotInput): AgentSnapshot {
  const {
    profileName, profilePath, profileDirty,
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
  } = input;

  const errors: string[] = [];
  if (connectError) errors.push(`connect: ${connectError}`);
  if (watchError) errors.push(`watch: ${watchError}`);
  if (gdbError) errors.push(`gdb: ${gdbError}`);
  if (ocdError) errors.push(`ocd: ${ocdError}`);
  if (variableTreeError) errors.push(`variables: ${variableTreeError}`);
  if (symbolsError) errors.push(`symbols: ${symbolsError}`);
  if (agentBridgeError) errors.push(`agent: ${agentBridgeError}`);
  for (const v of watchVars) {
    if (v.error) errors.push(`${v.expression}: ${v.error}`);
    if (v.last_error) errors.push(`${v.expression}: ${v.last_error}`);
  }

  const okCount = watchVars.filter((v) => !v.stale && !v.error && v.last_update_ms != null).length;
  const staleCount = watchVars.filter((v) => v.stale).length;
  const latestValues = watchVars.slice(0, 5).map((v) => {
    const val = v.value ?? "?";
    return `${v.expression}=${val}`;
  }).join(", ");

  return {
    schemaVersion: 1,
    kind: "octolink.agentSnapshot",
    generatedAt: new Date().toISOString(),
    profile: { name: profileName, path: profilePath, dirty: profileDirty },
    project: { elfPath, deviceProfile, openocdCfgFile: ocdCfgFile },
    target: {
      openocdRunning: ocdStatus.running,
      gdbRunning: gdbStatus.running,
      gdbConnected: gdbStatus.connected_to_target,
      targetState: gdbStatus.target_state,
      targetReady: ocdStatus.target_ready,
    },
    watch: {
      running: watchRunning,
      mode: watchMode,
      intervalMs: watchInterval,
      variables: watchVars.map((v) => ({
        expression: v.expression,
        group: getWatchGroupName(v.expression),
        valueType: v.value_type,
        value: v.value ?? null,
        numericValue: parseWatchNumericValue(v.value),
        status: (v.stale ? "stale" : v.error ? "error" : v.last_update_ms != null ? "ok" : "unknown") as "ok" | "error" | "stale" | "unknown",
        plotVisible: plotChannelConfig[v.id]?.visible ?? chartVisibleIds[v.id] === true,
        successCount: v.success_count,
        errorCount: v.error_count,
        lastUpdateMs: v.last_update_ms ?? null,
        lastError: v.last_error ?? null,
      })),
    },
    plot: {
      xMode: plotXMode,
      yScaleMode: plotYScaleMode,
      windowSec: chartWindowSec,
      visibleCount: watchVars.filter((v) => chartVisibleIds[v.id] === true).length,
    },
    markers: sessionMarkers.slice(-20),
    dashboard: {
      name: dashboardCanvas.name,
      mode: dashboardMode,
      widgetCount: dashboardCanvas.widgets.length,
      widgets: dashboardCanvas.widgets.map((w) => ({
        id: w.id, type: w.type, title: w.title,
        bindings: w.bindings.map((b) => b.expression),
      })),
    },
    variablePicker: {
      loadedVariables: variableTree.length,
      selectedSourceFile,
      search: variableSearch,
    },
    logs: { recentGdb: gdbLogs.slice(-50), recentOpenOcd: ocdLogs.slice(-50) },
    errors,
    summary: `Target ${gdbStatus.running ? "running" : "stopped"}. GDB ${gdbStatus.connected_to_target ? "connected" : "disconnected"}. ${watchVars.length} watch variables. ${okCount} OK, ${staleCount} stale. ${latestValues}`,
  };
}

export function buildAgentPromptFromSnapshot(snapshot: AgentSnapshot): string {
  const lines = [
    "# OctoLink Debug Snapshot",
    "",
    `**Profile:** ${snapshot.profile.name}${snapshot.profile.dirty ? " (modified)" : ""}`,
    `**ELF:** ${snapshot.project.elfPath}`,
    `**Target:** ${snapshot.target.targetState} | OpenOCD ${snapshot.target.openocdRunning ? "running" : "stopped"} | GDB ${snapshot.target.gdbConnected ? "connected" : "disconnected"}`,
    "",
    "## Watch Variables",
    ...snapshot.watch.variables.map((v) => `- ${v.expression} = ${v.value ?? "?"} [${v.status}] (${v.group})`),
    "",
    "## Summary",
    snapshot.summary,
  ];
  if (snapshot.errors.length > 0) {
    lines.push("", "## Errors", ...snapshot.errors.map((e) => `- ${e}`));
  }
  return lines.join("\n");
}
