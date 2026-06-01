import { useState, useEffect } from "react";
import type { PlotYScaleMode, PlotXMode, ClassicPlotSourceMode } from "../types/plot";

const DEFAULT_MAX_RETAINED_PLOT_POINTS = 50000;

export function usePlotDisplayConfig() {
  // ── Chart zoom / scale ──────────────────────────────────────────────────
  const [chartYZoom, setChartYZoom] = useState(1);
  const [plotYScaleMode, setPlotYScaleMode] = useState<PlotYScaleMode>(() => {
    return (localStorage.getItem("octolink.plotYScaleMode") as PlotYScaleMode) || "stacked";
  });
  useEffect(() => { localStorage.setItem("octolink.plotYScaleMode", plotYScaleMode); }, [plotYScaleMode]);

  const [plotXMode, setPlotXMode] = useState<PlotXMode>(() => {
    return (localStorage.getItem("octolink.plotXMode") as PlotXMode) || "auto_fit";
  });
  useEffect(() => { localStorage.setItem("octolink.plotXMode", plotXMode); }, [plotXMode]);

  const [plotXZoom, setPlotXZoom] = useState(() => {
    const saved = localStorage.getItem("octolink.plotXZoom");
    return saved ? Math.max(0.2, Math.min(10, Number(saved) || 1)) : 1;
  });
  useEffect(() => { localStorage.setItem("octolink.plotXZoom", String(plotXZoom)); }, [plotXZoom]);

  const [plotXPan, setPlotXPan] = useState(1); // kept for compat, not used in UI

  // ── Classic Plot source mode ────────────────────────────────────────────
  const [classicPlotSourceMode, setClassicPlotSourceMode] = useState<ClassicPlotSourceMode>(() => {
    const saved = localStorage.getItem("octolink.classicPlotSourceMode");
    return saved === "stream" || saved === "mixed" ? saved : "gdb";
  });
  useEffect(() => { localStorage.setItem("octolink.classicPlotSourceMode", classicPlotSourceMode); }, [classicPlotSourceMode]);

  // ── Cursor measurement (PID tuning) ─────────────────────────────────────
  const [cursorA, setCursorA] = useState<{ t: number; y: number } | null>(null);
  const [cursorB, setCursorB] = useState<{ t: number; y: number } | null>(null);
  const [cursorPhase, setCursorPhase] = useState<"none" | "a" | "b">("none");
  const [freezeViewport, setFreezeViewport] = useState(false);

  // ── Chart window & auto-scale ───────────────────────────────────────────
  const [chartWindowSec, setChartWindowSec] = useState(10);
  const [autoScaleY, setAutoScaleY] = useState(true);

  // ── Max retained plot points ────────────────────────────────────────────
  const [chartMaxPoints, setChartMaxPoints] = useState(() => {
    const saved = Number(localStorage.getItem("octolink.chartMaxPoints"));
    return Number.isFinite(saved) && saved >= 1000 ? saved : DEFAULT_MAX_RETAINED_PLOT_POINTS;
  });
  useEffect(() => { localStorage.setItem("octolink.chartMaxPoints", String(chartMaxPoints)); }, [chartMaxPoints]);

  return {
    chartYZoom, setChartYZoom,
    plotYScaleMode, setPlotYScaleMode,
    plotXMode, setPlotXMode,
    plotXZoom, setPlotXZoom,
    plotXPan, setPlotXPan,
    classicPlotSourceMode, setClassicPlotSourceMode,
    cursorA, setCursorA,
    cursorB, setCursorB,
    cursorPhase, setCursorPhase,
    freezeViewport, setFreezeViewport,
    chartWindowSec, setChartWindowSec,
    autoScaleY, setAutoScaleY,
    chartMaxPoints, setChartMaxPoints,
  } as const;
}
