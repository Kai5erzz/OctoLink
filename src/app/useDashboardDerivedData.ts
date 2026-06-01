import { useMemo, useRef } from "react";
import { CHART_COLORS } from "./constants";
import { formatStreamDisplayValue } from "./serialDecoders";
import { buildDefaultPlotChannelConfig } from "./watchHelpers";
import type { WatchVariable, WatchHistoryMap, PlotChannelConfig, ClassicPlotSourceMode } from "../types";
import type { StreamVariable, StreamSamplePoint } from "../types/serial";

export interface UseDashboardDerivedDataParams {
  streamVariables: Record<string, StreamVariable>;
  streamDataVersion: number;
  watchVars: WatchVariable[];
  watchHistoryRef: React.MutableRefObject<WatchHistoryMap>;
  streamHistoryRef: React.MutableRefObject<Record<string, StreamSamplePoint[]>>;
  chartVisibleIds: Record<string, boolean>;
  plotChannelConfig: Record<string, PlotChannelConfig>;
  classicPlotSourceMode: ClassicPlotSourceMode;
}

export function useDashboardDerivedData({
  streamVariables,
  streamDataVersion,
  watchVars,
  watchHistoryRef,
  streamHistoryRef,
  chartVisibleIds,
  plotChannelConfig,
  classicPlotSourceMode,
}: UseDashboardDerivedDataParams) {
  const streamVirtualWatchVars = useMemo(() => {
    return Object.values(streamVariables).map((sv) => ({
      id: sv.key,
      expression: sv.key,
      enabled: true,
      value_type: sv.valueType,
      value: sv.lastDisplayValue ?? formatStreamDisplayValue(sv.lastValue),
      last_update_ms: sv.lastUpdateMs ?? null,
      success_count: sv.sampleCount ?? 0,
      error_count: 0,
      stale: sv.stale,
    } satisfies WatchVariable));
  }, [streamVariables, streamDataVersion]);

  const dashboardRuntimeVars = useMemo(() => {
    return [...watchVars, ...streamVirtualWatchVars];
  }, [watchVars, streamVirtualWatchVars]);

  const dashboardRuntimeHistoryRef = useRef<WatchHistoryMap>({});
  dashboardRuntimeHistoryRef.current = {
    ...watchHistoryRef.current,
    ...streamHistoryRef.current,
  };

  const dashboardRuntimeVisibleIds = useMemo(() => {
    const next: Record<string, boolean> = { ...chartVisibleIds };
    for (const sv of Object.values(streamVariables)) {
      if (next[sv.key] === undefined) next[sv.key] = true;
    }
    return next;
  }, [chartVisibleIds, streamVariables, streamDataVersion]);

  const dashboardRuntimePlotConfig = useMemo(() => {
    const next: Record<string, PlotChannelConfig> = { ...plotChannelConfig };
    let idx = 0;
    for (const sv of Object.values(streamVariables)) {
      if (!next[sv.key]) {
        next[sv.key] = buildDefaultPlotChannelConfig(CHART_COLORS[idx % CHART_COLORS.length], true);
      }
      idx++;
    }
    return next;
  }, [plotChannelConfig, streamVariables, streamDataVersion]);

  const classicPlotVars = useMemo(() => {
    if (classicPlotSourceMode === "gdb") return watchVars;
    if (classicPlotSourceMode === "stream") return streamVirtualWatchVars;
    return [...watchVars, ...streamVirtualWatchVars];
  }, [classicPlotSourceMode, watchVars, streamVirtualWatchVars]);

  const classicPlotHistoryRef = useRef<WatchHistoryMap>({});
  classicPlotHistoryRef.current = classicPlotSourceMode === "gdb"
    ? watchHistoryRef.current
    : classicPlotSourceMode === "stream"
      ? streamHistoryRef.current
      : { ...watchHistoryRef.current, ...streamHistoryRef.current };

  const classicPlotVisibleIds = useMemo(() => {
    const next: Record<string, boolean> = { ...chartVisibleIds };
    if (classicPlotSourceMode !== "gdb") {
      for (const sv of Object.values(streamVariables)) {
        const key = `stream:${sv.key}`;
        if (next[key] === undefined) next[key] = true;
      }
    }
    return next;
  }, [chartVisibleIds, streamVariables, classicPlotSourceMode, streamDataVersion]);

  const classicPlotPlotConfig = useMemo(() => {
    const next: Record<string, PlotChannelConfig> = { ...plotChannelConfig };
    if (classicPlotSourceMode !== "gdb") {
      let idx = watchVars.length;
      for (const sv of Object.values(streamVariables)) {
        const key = `stream:${sv.key}`;
        if (!next[key]) {
          next[key] = buildDefaultPlotChannelConfig(CHART_COLORS[idx % CHART_COLORS.length], true);
        }
        idx++;
      }
    }
    return next;
  }, [plotChannelConfig, streamVariables, classicPlotSourceMode, watchVars.length, streamDataVersion]);

  return {
    streamVirtualWatchVars,
    dashboardRuntimeVars,
    dashboardRuntimeHistoryRef,
    dashboardRuntimeVisibleIds,
    dashboardRuntimePlotConfig,
    classicPlotVars,
    classicPlotHistoryRef,
    classicPlotVisibleIds,
    classicPlotPlotConfig,
  };
}
