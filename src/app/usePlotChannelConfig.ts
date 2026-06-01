import type { WatchVariable } from "../types/gdb";
import type { PlotChannelConfig } from "../types/plot";
import { CHART_COLORS } from "./constants";
import { buildDefaultPlotChannelConfig } from "./watchHelpers";

export function usePlotChannelConfig(opts: {
  chartVisibleIds: Record<string, boolean>;
  setChartVisibleIds: React.Dispatch<React.SetStateAction<Record<string, boolean>>>;
  plotChannelConfig: Record<string, PlotChannelConfig>;
  setPlotChannelConfig: React.Dispatch<React.SetStateAction<Record<string, PlotChannelConfig>>>;
  setChartVersion: React.Dispatch<React.SetStateAction<number>>;
  watchVars: WatchVariable[];
}) {
  const { chartVisibleIds, setChartVisibleIds, plotChannelConfig, setPlotChannelConfig, setChartVersion, watchVars } = opts;

  function getPlotConfigForVar(v: WatchVariable, index: number): PlotChannelConfig {
    const cfg = plotChannelConfig[v.id];
    if (cfg) return cfg;
    return buildDefaultPlotChannelConfig(CHART_COLORS[index % CHART_COLORS.length], chartVisibleIds[v.id] === true);
  }

  function updatePlotChannelConfig(id: string, patch: Partial<PlotChannelConfig>) {
    setPlotChannelConfig((prev) => {
      const existing = prev[id] ?? buildDefaultPlotChannelConfig(CHART_COLORS[0], chartVisibleIds[id] === true);
      return { ...prev, [id]: { ...existing, ...patch } };
    });
    if (patch.visible !== undefined) {
      setChartVisibleIds((prev) => ({ ...prev, [id]: patch.visible! }));
    }
    setChartVersion((v) => v + 1);
  }

  function resetPlotChannelConfig(id: string, index: number) {
    setPlotChannelConfig((prev) => ({ ...prev, [id]: buildDefaultPlotChannelConfig(CHART_COLORS[index % CHART_COLORS.length], true) }));
    setChartVisibleIds((prev) => ({ ...prev, [id]: true }));
    setChartVersion((v) => v + 1);
  }

  function setVariablesPlotVisible(ids: string[], visible: boolean) {
    if (ids.length === 0) return;
    setChartVisibleIds((prev) => {
      const next = { ...prev };
      for (const id of ids) next[id] = visible;
      return next;
    });
    setPlotChannelConfig((prev) => {
      const next = { ...prev };
      for (const id of ids) {
        const idx = watchVars.findIndex((v) => v.id === id);
        const existing = next[id];
        next[id] = {
          visible,
          color: existing?.color ?? CHART_COLORS[Math.max(0, idx) % CHART_COLORS.length],
          lineWidth: existing?.lineWidth ?? 1.5,
          yMode: existing?.yMode ?? "auto",
          yMin: existing?.yMin,
          yMax: existing?.yMax,
          yScale: existing?.yScale ?? 1,
        };
      }
      return next;
    });
    setChartVersion((v) => v + 1);
  }

  function setGroupPlotVisible(vars: WatchVariable[], visible: boolean) {
    setVariablesPlotVisible(vars.map((v) => v.id), visible);
  }

  function setAllVariablesVisible(visible: boolean) {
    setVariablesPlotVisible(watchVars.map((v) => v.id), visible);
  }

  return { getPlotConfigForVar, updatePlotChannelConfig, resetPlotChannelConfig, setVariablesPlotVisible, setGroupPlotVisible, setAllVariablesVisible };
}
