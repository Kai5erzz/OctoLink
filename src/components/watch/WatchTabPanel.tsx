import type { WatchVariable, WatchMode } from "../../types/gdb";
import type { WatchSamplePoint, WatchHistoryMap, PlotChannelConfig } from "../../types/plot";
import { ExpressionDragSource } from "../dashboard/WidgetPalette";

export interface WatchStats {
  count: number;
  min: number | null;
  max: number | null;
  mean: number | null;
  latest: number | null;
  delta: number | null;
  slopePerSec: number | null;
  ageMs: number | null;
}

interface WatchPollInfo {
  targetBefore: string;
  targetAfter: string;
  resumed: boolean;
  warning: string | null;
  error: string | null;
  steps: string[];
}

interface WatchTabPanelProps {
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
  onMakeExpressionDragPayload: (p: { expression: string; valueType?: WatchVariable["value_type"]; source: "watch"|"symbol"|"recent"|"quickTemplate"|"manual"|"stream"; label?: string; typeName?: string | null }) => string;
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
  watchPollInfo: WatchPollInfo | null;
  lastPollStatus: string;
  lastPollElapsed: number | null;
  skippedPolls: number;
  watchError: string;
  selectedWatchId: string | null;
  watchHistoryRef: React.RefObject<WatchHistoryMap>;
  computeWatchStats: (points: WatchSamplePoint[], windowMs?: number) => WatchStats;
  chartWindowSec: number;
  getPlotConfigForVar: (v: WatchVariable, index: number) => PlotChannelConfig;
  onUpdatePlotChannelConfig: (id: string, patch: Partial<PlotChannelConfig>) => void;
  onResetPlotChannelConfig: (id: string, index: number) => void;
  t: Record<string, string>;
}

export function WatchTabPanel({
  watchInput,
  onWatchInputChange,
  valueType,
  onValueTypeChange,
  onAddWatch,
  watchVars,
  recentWatchExpressions,
  symbols,
  onLoadElfSymbols,
  onSetSymbolBrowserOpen,
  onBeginExpressionPointerDrag,
  onMakeExpressionDragPayload,
  onInferValueType,
  watchMode,
  onWatchModeChange,
  runBeforeHaltMs,
  onRunBeforeHaltMsChange,
  watchRunning,
  onStartWatch,
  onStopWatch,
  onClearWatch,
  gdbConnectedToTarget,
  watchInterval,
  onWatchIntervalChange,
  watchPollInfo,
  lastPollStatus,
  lastPollElapsed,
  skippedPolls,
  watchError,
  selectedWatchId,
  watchHistoryRef,
  computeWatchStats,
  chartWindowSec,
  getPlotConfigForVar,
  onUpdatePlotChannelConfig,
  onResetPlotChannelConfig,
  t,
}: WatchTabPanelProps) {
  return (
    <>

      {/* ── Add Watch ───────────────────────────────────── */}
      <div className="panel">
        <h3 className="panel-title">{t.addWatch}</h3>
        <div className="panel-row">
          <input
            type="text" value={watchInput}
            onChange={(e) => onWatchInputChange(e.target.value)}
            placeholder="uwTick or ins_data.yaw"
            className="watch-input"
            onKeyDown={(e) => { if (e.key === "Enter") onAddWatch(); }}
          />
        </div>
        <div className="panel-row" style={{ gap: "6px" }}>
          <select value={valueType} onChange={(e) => onValueTypeChange(e.target.value as WatchVariable["value_type"] | "auto")} className="watch-mode-select" style={{ flex: 1 }}>
            <option value="auto">Auto</option>
            <option value="u32">u32</option>
            <option value="i32">i32</option>
            <option value="float">float</option>
            <option value="u16">u16</option>
            <option value="i16">i16</option>
            <option value="u8">u8</option>
            <option value="i8">i8</option>
            <option value="raw">raw</option>
          </select>
          <button onClick={onAddWatch} disabled={!watchInput.trim()} className="btn-sm">Add</button>
        </div>

        {/* Browse Symbols button */}
        <div className="panel-row" style={{ marginTop: "4px" }}>
          <button className="btn-sm btn-secondary" style={{ flex: 1 }} onClick={() => {
            onSetSymbolBrowserOpen(true);
            if (symbols.length === 0) onLoadElfSymbols();
          }}>{t.browseSymbols}</button>
        </div>

        {/* Quick Templates */}
        {watchVars.length === 0 && (
          <>
            <div className="panel-divider" />
            <div className="panel-label"><span>{t.quickTemplates}</span></div>
            <div className="template-chips">
              {["uwTick", "ins_data.yaw", "ins_data.roll", "ins_data.pitch"].map((tpl) => { const autoType = (tpl.includes("yaw") || tpl.includes("roll") || tpl.includes("pitch") ? "float" : "u32") as WatchVariable["value_type"]; return (
                <ExpressionDragSource key={tpl} expression={tpl} valueType={autoType} source="quickTemplate" className="template-chip" onClick={()=>{onWatchInputChange(tpl);onValueTypeChange(autoType);}} onBeginDrag={onBeginExpressionPointerDrag}>{tpl}</ExpressionDragSource>
              );})}
            </div>
          </>
        )}

        {/* Recent Expressions */}
        {recentWatchExpressions.length > 0 && (
          <>
            <div className="panel-divider" />
            <div className="panel-label"><span>{t.recentExpressions}</span></div>
            <div className="recent-expressions">
              {recentWatchExpressions.slice(0, 5).map((expr) => (
                <span key={expr} className="recent-expr-chip expression-draggable" draggable onDragStart={(ev)=>{const p=onMakeExpressionDragPayload({expression:expr,valueType:onInferValueType(expr),source:"recent",label:expr});ev.dataTransfer.setData("application/octolink-expression",p);ev.dataTransfer.setData("text/plain",expr);ev.dataTransfer.effectAllowed="copy";}} onClick={() => onWatchInputChange(expr)}>{expr}</span>
              ))}
            </div>
          </>
        )}

        {/* Watch Mode */}
        <div className="panel-divider" />
        <label className="panel-label">
          <span>{t.watchMode}</span>
          <select value={watchMode} onChange={(e) => onWatchModeChange(e.target.value as WatchMode)} className="watch-mode-select">
            <option value="gdb_display_poll">GDB Display Poll (recommended)</option>
            <option value="openocd_memory_sample">OpenOCD Memory Sample</option>
            <option value="halted_snapshot">Halted Snapshot</option>
            <option value="sample_running">GDB Sample Running</option>
            <option value="halt_read_resume">Halt → Read → Resume</option>
            <option value="running_read">Running Read (Exp.)</option>
          </select>
        </label>
        {(watchMode === "sample_running" || watchMode === "openocd_memory_sample") && (
          <label className="panel-label">
            <span>{t.runBeforeHalt} (ms)</span>
            <input type="number" value={runBeforeHaltMs} min={50} max={1000}
              onChange={(e) => onRunBeforeHaltMsChange(Math.max(50, Math.min(1000, Number(e.target.value) || 100)))}
              className="watch-interval-input" />
          </label>
        )}

        {/* Watch controls */}
        <div className="panel-divider" />
        <div className="panel-row">
          {!watchRunning ? (
            <button onClick={onStartWatch} disabled={watchVars.length === 0} className="btn-sm btn-accent" title={!gdbConnectedToTarget ? "GDB will report the connection error if it is not ready." : undefined}>
              {t.startWatch}
            </button>
          ) : (
            <button onClick={onStopWatch} className="btn-sm btn-danger">{t.stopWatch}</button>
          )}
          <button onClick={onClearWatch} disabled={watchVars.length === 0} className="btn-sm btn-secondary">{t.clear}</button>
        </div>
        <label className="watch-interval-label">
          <span>{t.interval}</span>
          <input type="number" value={watchInterval} min={100} max={10000}
            onChange={(e) => onWatchIntervalChange(Math.max(100, Math.min(10000, Number(e.target.value) || 500)))}
            className="watch-interval-input" />
          <span>ms</span>
        </label>
        {watchPollInfo && (
          <div className="watch-poll-info" style={{ marginTop: "0.3em" }}>
            <span>Target: <strong>{watchPollInfo.targetBefore}</strong>→<strong>{watchPollInfo.targetAfter}</strong></span>
            {lastPollStatus && <span className={lastPollStatus === "ok" ? "status-ok" : lastPollStatus === "error" ? "status-error" : "status-warn"}>{lastPollStatus}</span>}
            {lastPollElapsed != null && <span>{lastPollElapsed}ms</span>}
            {skippedPolls > 0 && <span className="badge badge-neutral">Skip:{skippedPolls}</span>}
          </div>
        )}
        {watchPollInfo?.error && <p className="error" style={{ fontSize: "0.75em" }}>{watchPollInfo.error}</p>}
        {watchPollInfo?.warning && <p className="watch-warning" style={{ fontSize: "0.72em" }}>{watchPollInfo.warning}</p>}
        {watchPollInfo?.steps && watchPollInfo.steps.length > 0 && (
          <span className="watch-steps">{watchPollInfo.steps.join(" → ")}</span>
        )}
        {watchError && <p className="error">{watchError}</p>}
      </div>

      {/* ── Selected Variable ─────────────────────────────── */}
      <div className="panel selected-variable-panel">
        <h3 className="panel-title">{t.selectedVariable}</h3>
        {selectedWatchId && watchVars.find((v) => v.id === selectedWatchId) ? (() => {
          const v = watchVars.find((w) => w.id === selectedWatchId)!;
          const varIndex = watchVars.indexOf(v);
          const cfg = getPlotConfigForVar(v, varIndex);
          return (
            <>
              <div className="inspector-row"><span className="label">Expr</span><ExpressionDragSource expression={v.expression} valueType={v.value_type} source="watch" label={v.expression} className="mono" onBeginDrag={onBeginExpressionPointerDrag}><span style={{fontSize:"0.82em"}}>{v.expression}</span></ExpressionDragSource></div>
              <div className="inspector-row"><span className="label">Type</span><span>{v.value_type}</span></div>
              <div className="inspector-row"><span className="label">Value</span><span className="watch-value">{v.value ?? "—"}</span></div>
              <div className="inspector-row"><span className="label">Status</span>
                {v.stale ? <span className="badge badge-stale">Stale</span>
                  : v.last_update_ms == null ? <span className="badge badge-neutral">—</span>
                  : v.error ? <span className="badge badge-missing">Error</span>
                  : <span className="badge badge-ok">OK</span>}
              </div>
              {v.resolved && <div className="inspector-row"><span className="label">{t.address}</span><span className="mono">{v.resolved.addressRaw}</span></div>}
              <div className="inspector-row"><span className="label">{t.success}</span><span>{v.success_count}</span></div>
              <div className="inspector-row"><span className="label">{t.errors}</span><span>{v.error_count}</span></div>
              {v.last_error && <div className="inspector-row"><span className="label">{t.lastError}</span><span className="eval-error-text">{v.last_error}</span></div>}
              {v.raw_response && <div className="inspector-row full-width"><span className="label">{t.raw}</span><span className="mono eval-raw selected-variable-raw">{v.raw_response}</span></div>}
              {watchHistoryRef.current[v.id] && (() => {
                const stats = computeWatchStats(watchHistoryRef.current[v.id], chartWindowSec * 1000);
                return (
                  <>
                    <div className="inspector-row"><span className="label">{t.history}</span><span>{stats.count} pts</span></div>
                    {stats.min !== null && <div className="inspector-row"><span className="label">{t.min_}</span><span className="mono" style={{fontSize:"0.78em"}}>{Number.isFinite(stats.min) ? stats.min.toFixed(4) : '—'}</span></div>}
                    {stats.max !== null && <div className="inspector-row"><span className="label">{t.max_}</span><span className="mono" style={{fontSize:"0.78em"}}>{Number.isFinite(stats.max) ? stats.max.toFixed(4) : '—'}</span></div>}
                    {stats.mean !== null && <div className="inspector-row"><span className="label">{t.mean}</span><span className="mono" style={{fontSize:"0.78em"}}>{stats.mean.toFixed(4)}</span></div>}
                    {stats.delta !== null && <div className="inspector-row"><span className="label">{t.delta}</span><span className={`mono ${(stats.delta ?? 0) > 0 ? 'trend-up' : (stats.delta ?? 0) < 0 ? 'trend-down' : ''}`} style={{fontSize:"0.78em"}}>{(stats.delta >= 0 ? '+' : '')}{stats.delta.toFixed(4)}</span></div>}
                    {stats.slopePerSec !== null && <div className="inspector-row"><span className="label">{t.slope}</span><span className="mono" style={{fontSize:"0.78em"}}>{stats.slopePerSec.toFixed(4)}/s</span></div>}
                  </>
                );
              })()}

              {/* ── Plot Settings ────────────────────────────── */}
              <div className="panel-divider" />
              <h4 className="plot-settings-title">{t.plotSettings}</h4>
              <div className="plot-settings">
                <label className="plot-settings-row">
                  <span className="plot-settings-label">{t.visibleInPlot}</span>
                  <input type="checkbox" checked={cfg.visible}
                    onChange={(e) => onUpdatePlotChannelConfig(v.id, { visible: e.target.checked })} />
                </label>
                <div className="plot-settings-row">
                  <span className="plot-settings-label">{t.color}</span>
                  <input type="color" className="color-input" value={cfg.color}
                    onChange={(e) => onUpdatePlotChannelConfig(v.id, { color: e.target.value })} />
                </div>
                <div className="plot-settings-row">
                  <span className="plot-settings-label">{t.lineWidth}</span>
                  <div className="range-row">
                    <input type="range" min={0.5} max={5} step={0.5} value={cfg.lineWidth}
                      onChange={(e) => onUpdatePlotChannelConfig(v.id, { lineWidth: Number(e.target.value) })} />
                    <span className="plot-settings-value">{cfg.lineWidth}</span>
                  </div>
                </div>
                <div className="plot-settings-row">
                  <span className="plot-settings-label">{t.yMode}</span>
                  <select value={cfg.yMode}
                    onChange={(e) => onUpdatePlotChannelConfig(v.id, { yMode: e.target.value as "auto" | "manual" })}>
                    <option value="auto">{t.auto}</option>
                    <option value="manual">{t.manual}</option>
                  </select>
                </div>
                {cfg.yMode === "manual" && (
                  <>
                    <div className="plot-settings-row">
                      <span className="plot-settings-label">{t.yMin}</span>
                      <input type="number" value={cfg.yMin ?? ""} placeholder="auto"
                        onChange={(e) => onUpdatePlotChannelConfig(v.id, { yMin: e.target.value ? Number(e.target.value) : undefined })} />
                    </div>
                    <div className="plot-settings-row">
                      <span className="plot-settings-label">{t.yMax}</span>
                      <input type="number" value={cfg.yMax ?? ""} placeholder="auto"
                        onChange={(e) => onUpdatePlotChannelConfig(v.id, { yMax: e.target.value ? Number(e.target.value) : undefined })} />
                    </div>
                    <div className="mini-hint">{t.manualYHint}</div>
                  </>
                )}
                <div className="plot-settings-row">
                  <span className="plot-settings-label">{t.yScale}</span>
                  <div className="range-row">
                    <input type="range" min={0.25} max={8} step={0.25} value={cfg.yScale}
                      onChange={(e) => onUpdatePlotChannelConfig(v.id, { yScale: Number(e.target.value) })} />
                    <span className="plot-settings-value">{cfg.yScale}x</span>
                  </div>
                </div>
                <button className="btn-sm btn-secondary style-reset-button" onClick={() => onResetPlotChannelConfig(v.id, varIndex)}>
                  {t.resetStyle}
                </button>
              </div>
            </>
          );
        })() : (
          <p className="watch-hint">{t.selectFromRight}</p>
        )}
      </div>

      {/* ── Watch Summary ─────────────────────────────────── */}
      <div className="panel" style={{ flexShrink: 0 }}>
        <h3 className="panel-title">{t.watchSummary}</h3>
        <div className="inspector-row"><span className="label">{t.variables}</span><span>{watchVars.length}</span></div>
        <div className="inspector-row"><span className="label">{t.enabled}</span><span>{watchVars.filter((v) => v.enabled).length}</span></div>
        <div className="inspector-row"><span className="label">{t.mode}</span><span style={{ fontSize: "0.78em" }}>{watchMode}</span></div>
        <div className="inspector-row"><span className="label">{t.pollStatus}</span><span>{lastPollStatus || "—"}</span></div>
        {lastPollElapsed != null && <div className="inspector-row"><span className="label">{t.elapsed}</span><span>{lastPollElapsed}ms</span></div>}
      </div>
    </>
  );
}
