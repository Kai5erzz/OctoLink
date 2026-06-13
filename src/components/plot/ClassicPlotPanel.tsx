import type {
  WatchVariable,
  WatchHistoryMap,
  SessionMarker,
  ClassicPlotSourceMode,
  PlotChannelConfig,
  PlotXMode,
  PlotYScaleMode,
  StreamVariable,
  SerialStatus,
} from "../../types";
import { LivePlotCanvas } from "./LivePlotCanvas";

interface ClassicPlotPanelProps {
  language: string;
  t: Record<string, string>;
  classicPlotSourceMode: ClassicPlotSourceMode;
  onClassicPlotSourceModeChange: (mode: ClassicPlotSourceMode) => void;
  watchRunning: boolean;
  watchVars: WatchVariable[];
  gdbConnectedToTarget: boolean;
  onStartWatch: () => void;
  onStopWatch: () => void;
  serialStatus: SerialStatus;
  onOpenSerial: () => void;
  onClearChartHistory: () => void;
  onExportCsvWide: () => void;
  onExportCsvLong: () => void;
  chartWindowSec: number;
  onChartWindowSecChange: (sec: number) => void;
  plotXMode: PlotXMode;
  onPlotXModeChange: (mode: PlotXMode) => void;
  autoScaleY: boolean;
  onAutoScaleYChange: (auto: boolean) => void;
  plotYScaleMode: PlotYScaleMode;
  onPlotYScaleModeChange: (mode: PlotYScaleMode) => void;
  chartVisibleIds: Record<string, boolean>;
  onChartVisibleIdsChange: (updater: (prev: Record<string, boolean>) => Record<string, boolean>) => void;
  chartVersion: number;
  onChartVersionChange: (updater: (v: number) => number) => void;
  cursorPhase: "none" | "a" | "b";
  onCursorPhaseChange: (phase: "none" | "a" | "b") => void;
  cursorA: { t: number; y: number } | null;
  onCursorAChange: (c: { t: number; y: number } | null) => void;
  cursorB: { t: number; y: number } | null;
  onCursorBChange: (c: { t: number; y: number } | null) => void;
  freezeViewport: boolean;
  onFreezeViewportChange: (freeze: boolean) => void;
  sessionMarkers: SessionMarker[];
  onAddSessionMarker: (label: string) => void;
  streamVariables: Record<string, StreamVariable>;
  classicPlotVars: WatchVariable[];
  classicPlotHistoryRef: React.MutableRefObject<WatchHistoryMap>;
  classicPlotVisibleIds: Record<string, boolean>;
  classicPlotPlotConfig: Record<string, PlotChannelConfig>;
  chartYZoom: number;
  onChartYZoomChange: (zoom: number) => void;
  plotXZoom: number;
  onPlotXZoomChange: (zoom: number) => void;
  plotXPan: number;
  onPlotXPanChange: (pan: number) => void;
  selectedWatchId: string | null;
  watchMode: string;
}

export function ClassicPlotPanel({
  language,
  t,
  classicPlotSourceMode,
  onClassicPlotSourceModeChange,
  watchRunning,
  watchVars,
  gdbConnectedToTarget,
  onStartWatch,
  onStopWatch,
  serialStatus,
  onOpenSerial,
  onClearChartHistory,
  onExportCsvWide,
  onExportCsvLong,
  chartWindowSec,
  onChartWindowSecChange,
  plotXMode,
  onPlotXModeChange,
  autoScaleY,
  onAutoScaleYChange,
  plotYScaleMode,
  onPlotYScaleModeChange,
  chartVisibleIds,
  onChartVisibleIdsChange,
  chartVersion,
  onChartVersionChange,
  cursorPhase,
  onCursorPhaseChange,
  cursorA,
  onCursorAChange,
  cursorB,
  onCursorBChange,
  freezeViewport,
  onFreezeViewportChange,
  sessionMarkers,
  onAddSessionMarker,
  streamVariables,
  classicPlotVars,
  classicPlotHistoryRef,
  classicPlotVisibleIds,
  classicPlotPlotConfig,
  chartYZoom,
  onChartYZoomChange,
  plotXZoom,
  onPlotXZoomChange,
  plotXPan,
  onPlotXPanChange,
  selectedWatchId,
  watchMode,
}: ClassicPlotPanelProps) {
  return (
    <section className="plot-panel">
      <div className="panel-header">
        <div>
          <h2>{t.livePlot}</h2>
          <p>{watchMode === "gdb_display_poll" ? "GDB Display Poll" : watchMode}</p>
        </div>
        <div className="plot-actions">
          {/* Source mode selector */}
          <label className="watch-interval-label">
            <span>{language === "zh" ? "数据源" : "Source"}</span>
            <select className="plot-mode-select" value={classicPlotSourceMode} onChange={(e) => { onClassicPlotSourceModeChange(e.target.value as ClassicPlotSourceMode); onChartVersionChange((v) => v + 1); }}>
              <option value="gdb">GDB Watch</option>
              <option value="stream">{language === "zh" ? "串口数据流" : "Serial Stream"}</option>
              <option value="mixed">{language === "zh" ? "混合" : "Mixed"}</option>
            </select>
          </label>
          {/* GDB watch controls */}
          {classicPlotSourceMode !== "stream" && (
            !watchRunning ? (
              <button onClick={onStartWatch} disabled={watchVars.length === 0} className="btn-sm btn-accent" title={!gdbConnectedToTarget ? "GDB will report the connection error if it is not ready." : undefined}>
                {t.startWatch}
              </button>
            ) : (
              <button onClick={onStopWatch} className="btn-sm btn-danger">{t.stopWatch}</button>
            )
          )}
          {/* Serial stream controls */}
          {classicPlotSourceMode !== "gdb" && (
            serialStatus.open ? (
              <span className="badge badge-ok" style={{fontSize:"0.72em",padding:"2px 8px"}}>Serial Live</span>
            ) : (
              <button onClick={onOpenSerial} className="btn-sm btn-accent">{language === "zh" ? "打开串口" : "Open Serial"}</button>
            )
          )}
          <button onClick={onClearChartHistory} className="btn-sm btn-secondary">{t.clearHistory}</button>
          <button onClick={onExportCsvWide} className="btn-sm btn-secondary">{t.exportCsvWide}</button>
          <button onClick={onExportCsvLong} className="btn-sm btn-secondary">{t.exportCsvLong}</button>
        </div>
      </div>

      <div className="plot-toolbar">
        <label className="watch-interval-label">
          <span>{t.timeWindow}</span>
          <input type="number" value={chartWindowSec} min={1} max={300}
            onChange={(e) => onChartWindowSecChange(Math.max(1, Math.min(300, Number(e.target.value) || 10)))}
            className="watch-interval-input"
            disabled={plotXMode !== "rolling"} />
          <span>s</span>
          {plotXMode !== "rolling" && <span style={{ fontSize: "0.72em", color: "var(--muted)", fontStyle: "italic" }}>{t.timeWindowOnlyRolling}</span>}
        </label>
        <label className="watch-interval-label">
          <span>{t.xMode}</span>
          <select className="plot-mode-select" value={plotXMode} onChange={(e) => { onPlotXModeChange(e.target.value as PlotXMode); onChartVersionChange((v) => v + 1); }}>
            <option value="auto_fit">{t.autoFit}</option>
            <option value="rolling">{t.rollingWindow}</option>
            <option value="full_history">{t.fullHistory}</option>
          </select>
        </label>
        <label className="watch-interval-label">
          <input type="checkbox" checked={autoScaleY} onChange={(e) => onAutoScaleYChange(e.target.checked)} />
          <span>{t.autoScaleY}</span>
        </label>
        <label className="watch-interval-label">
          <span>{t.yScaleMode}</span>
          <select className="plot-mode-select" value={plotYScaleMode} onChange={(e) => onPlotYScaleModeChange(e.target.value as PlotYScaleMode)}>
            <option value="global">{t.globalScale}</option>
            <option value="per_channel">{t.perChannelScale}</option>
            <option value="stacked">{t.stackedScale}</option>
          </select>
        </label>
        <span className="zoom-hint">{plotXMode === "auto_fit" ? t.autoFitHint : plotXMode === "rolling" ? t.rollingHint : t.fullHistoryHint}</span>
        <span className="zoom-hint" style={{ marginLeft: 8 }}>{t.plotHint}</span>
        <span style={{ fontSize: "0.78em", color: "var(--muted)", marginLeft: "auto" }}>
          {watchVars.filter((v) => chartVisibleIds[v.id] === true).length} / {watchVars.length}
        </span>
      </div>

      {/* Marker & PID tools strip */}
      <div className="plot-marker-strip">
        <button className="btn-sm btn-secondary" onClick={() => {
          const label = window.prompt(t.markerLabel || "Marker label");
          if (label && label.trim()) onAddSessionMarker(label.trim());
        }}>{t.addMarker}</button>
        <button className="btn-sm btn-secondary" onClick={() => onAddSessionMarker(language === "zh" ? "调参标记" : "PID step")}>PID Mark</button>
        {/* Cursor measurement */}
        <button className={`btn-sm ${cursorPhase !== "none" ? "btn-accent" : "btn-secondary"}`}
          onClick={() => {
            if (cursorPhase === "none") { onCursorAChange(null); onCursorBChange(null); onCursorPhaseChange("a"); }
            else { onCursorAChange(null); onCursorBChange(null); onCursorPhaseChange("none"); }
          }}>
          {cursorPhase !== "none" ? (language === "zh" ? "取消光标" : "Clear Cursor") : (language === "zh" ? "光标测量" : "Cursor AB")}
        </button>
        {cursorA && cursorB && (
          <span className="marker-chip" style={{fontSize:"0.72em"}}>
            dt={((cursorB.t - cursorA.t) / 1000).toFixed(3)}s dy={(cursorB.y - cursorA.y).toFixed(4)}
          </span>
        )}
        {/* Freeze / Follow */}
        <button className={`btn-sm ${freezeViewport ? "btn-accent" : "btn-secondary"}`}
          onClick={() => onFreezeViewportChange(!freezeViewport)}>
          {freezeViewport ? (language === "zh" ? "解冻跟随" : "Follow") : (language === "zh" ? "冻结视口" : "Freeze")}
        </button>
        {/* PID quick view */}
        <button className="btn-sm btn-secondary" onClick={() => {
          onPlotYScaleModeChange("per_channel"); onAutoScaleYChange(true); onPlotXModeChange("rolling"); onChartWindowSecChange(10); onChartVersionChange((v) => v + 1);
        }}>PID View</button>
        {sessionMarkers.length > 0 && (
          <>
            {sessionMarkers.slice(-3).reverse().map((mk) => (
              <span key={mk.id} className="marker-chip" title={`${mk.label} @ ${new Date(mk.t).toLocaleTimeString()}`}>
                {mk.label}
              </span>
            ))}
            {sessionMarkers.length > 3 && (
              <span className="marker-chip-more">+{sessionMarkers.length - 3}</span>
            )}
          </>
        )}
      </div>

      <div className="plot-variable-strip">
        {classicPlotSourceMode !== "stream" && watchVars.map((v) => (
          <label key={v.id} className="watch-interval-label">
            <input
              type="checkbox"
              checked={chartVisibleIds[v.id] === true}
              onChange={(e) => {
                onChartVisibleIdsChange((prev) => ({ ...prev, [v.id]: e.target.checked }));
                onChartVersionChange((ver) => ver + 1);
              }}
            />
            <span>{v.expression}</span>
          </label>
        ))}
        {classicPlotSourceMode !== "gdb" && Object.values(streamVariables).map((sv) => (
          <label key={`stream:${sv.key}`} className="watch-interval-label" style={{opacity: sv.stale ? 0.5 : 1}}>
            <input
              type="checkbox"
              checked={chartVisibleIds[`stream:${sv.key}`] !== false}
              onChange={(e) => {
                onChartVisibleIdsChange((prev) => ({ ...prev, [`stream:${sv.key}`]: e.target.checked }));
                onChartVersionChange((ver) => ver + 1);
              }}
            />
            <span style={{fontSize:"0.82em"}}>{sv.displayName ?? sv.name}</span>
          </label>
        ))}
        {classicPlotSourceMode !== "stream" && watchVars.length === 0 && classicPlotSourceMode === "gdb" && (
          <span style={{ color: "var(--muted)", fontSize: "0.78em" }}>{t.noVariablesAdded}</span>
        )}
      </div>

      <div className="plot-canvas-wrap" onClick={(e) => {
        if (cursorPhase === "none") return;
        const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        // Convert to data coordinates (approximate)
        const timeRange = (LivePlotCanvas as any).__lastTimeRange;
        if (!timeRange) return;
        const { tStart, tEnd, padLeft, plotW } = timeRange;
        const safeSpan = Math.max(1, tEnd - tStart);
        const t = tStart + ((x - padLeft) / plotW) * safeSpan;
        if (cursorPhase === "a") { onCursorAChange({ t, y }); onCursorPhaseChange("b"); }
        else { onCursorBChange({ t, y }); onCursorPhaseChange("none"); }
      }}>
        <LivePlotCanvas
          watchVars={classicPlotVars}
          historyRef={classicPlotHistoryRef}
          visibleIds={classicPlotVisibleIds}
          plotChannelCfg={classicPlotPlotConfig}
          windowSec={chartWindowSec}
          version={chartVersion}
          autoScale={autoScaleY}
          yZoom={chartYZoom}
          yScaleMode={plotYScaleMode}
          plotXMode={freezeViewport ? "full_history" : plotXMode}
          xZoom={plotXZoom}
          xPan={plotXPan}
          selectedWatchId={selectedWatchId}
          lang={language}
          markers={sessionMarkers}
          onViewportChange={(patch) => {
            if (patch.xZoom !== undefined) onPlotXZoomChange(patch.xZoom);
            if (patch.xPan !== undefined) onPlotXPanChange(patch.xPan);
            if (patch.xMode !== undefined) onPlotXModeChange(patch.xMode);
            if (patch.yZoom !== undefined) onChartYZoomChange(patch.yZoom);
            if (patch.autoScale !== undefined) onAutoScaleYChange(patch.autoScale);
            onChartVersionChange((v) => v + 1);
          }}
          emptyMessage={
            classicPlotVars.filter((v) => {
              const cfg = classicPlotPlotConfig[v.id];
              return cfg ? cfg.visible : classicPlotVisibleIds[v.id] === true;
            }).length === 0
              ? t.selectVariablesToPlot
              : t.waitingForSamples
          }
        />
      </div>
      {/* Interaction hint */}
      <div className="plot-interaction-hint" style={{fontSize:"0.68em",color:"var(--muted)",textAlign:"center",padding:"2px 0",opacity:0.7}}>
        {language === "zh"
          ? "滚轮: X缩放 · Shift+滚轮: Y缩放 · Alt+滚轮: 平移 · 双击: 自适应"
          : "Wheel: X Zoom · Shift+Wheel: Y Zoom · Alt+Wheel: Pan · Double-click: Auto Fit"}
      </div>
      {/* X/Y Zoom Strip */}
      <div className="plot-zoom-strip">
        <label title={plotXMode === "auto_fit" ? t.xAutoFitDisabledHint : undefined}>
          <span>X</span>
          <input type="range" min={0.2} max={50} step={0.05} value={plotXZoom}
            onChange={(e) => { onPlotXZoomChange(Number(e.target.value)); onChartVersionChange((v) => v + 1); }}
            disabled={plotXMode === "auto_fit"} />
          <strong>{plotXMode === "auto_fit" ? (language === "zh" ? "智能" : "Auto") : `${plotXZoom.toFixed(1)}x`}</strong>
        </label>
        <label title={autoScaleY ? t.yAutoDisabledHint : undefined}>
          <span>Y</span>
          <input type="range" min={0.1} max={10} step={0.05} value={chartYZoom}
            onChange={(e) => onChartYZoomChange(Number(e.target.value))}
            disabled={autoScaleY} />
          <strong>{autoScaleY ? (language === "zh" ? "自动" : "Auto") : `${chartYZoom.toFixed(1)}x`}</strong>
        </label>
      </div>
    </section>
  );
}
