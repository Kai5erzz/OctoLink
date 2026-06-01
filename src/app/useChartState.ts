import { useState, useEffect, useRef } from "react";
import type { WatchHistoryMap, PlotChannelConfig } from "../types/plot";

export function useChartState(appTheme: string) {
  const watchHistoryRef = useRef<WatchHistoryMap>({});

  const [chartVisibleIds, setChartVisibleIds] = useState<Record<string, boolean>>({});
  const [plotChannelConfig, setPlotChannelConfig] = useState<Record<string, PlotChannelConfig>>({});
  const [chartVersion, setChartVersion] = useState(0);

  const chartVisibleIdsRef = useRef<Record<string, boolean>>({});
  useEffect(() => { chartVisibleIdsRef.current = chartVisibleIds; }, [chartVisibleIds]);
  const plotChannelConfigRef = useRef<Record<string, PlotChannelConfig>>({});
  useEffect(() => { plotChannelConfigRef.current = plotChannelConfig; }, [plotChannelConfig]);

  useEffect(() => { setChartVersion((v) => v + 1); }, [appTheme]);

  return {
    watchHistoryRef,
    chartVisibleIds, setChartVisibleIds,
    plotChannelConfig, setPlotChannelConfig,
    chartVisibleIdsRef,
    plotChannelConfigRef,
    chartVersion, setChartVersion,
  };
}
