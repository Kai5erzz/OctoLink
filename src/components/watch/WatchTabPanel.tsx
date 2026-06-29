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
  onMakeExpressionDragPayload: (p: { expression: string; valueType?: WatchVariable["value_type"]; source: "watch" | "symbol" | "recent" | "quickTemplate" | "manual" | "stream"; label?: string; typeName?: string | null }) => string;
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

const QUICK_TEMPLATES: Array<{ expr: string; type: WatchVariable["value_type"] }> = [
  { expr: "uwTick", type: "u32" },
  { expr: "ins_data.yaw", type: "float" },
  { expr: "ins_data.roll", type: "float" },
  { expr: "ins_data.pitch", type: "float" },
];

export function WatchTabPanel({
  onWatchInputChange,
  onValueTypeChange,
  watchVars,
  recentWatchExpressions,
  onBeginExpressionPointerDrag,
  onMakeExpressionDragPayload,
  onInferValueType,
  watchMode,
  lastPollStatus,
  lastPollElapsed,
  skippedPolls,
  watchError,
  selectedWatchId,
  watchHistoryRef,
  computeWatchStats,
  chartWindowSec,
  t,
}: WatchTabPanelProps) {
  const selected = selectedWatchId ? watchVars.find((v) => v.id === selectedWatchId) ?? null : null;

  return (
    <>
      <div className="panel watch-shortcuts-panel">
        <h3 className="panel-title">{t.quickTemplates}</h3>
        <div className="template-chips">
          {QUICK_TEMPLATES.map((tpl) => (
            <ExpressionDragSource
              key={tpl.expr}
              expression={tpl.expr}
              valueType={tpl.type}
              source="quickTemplate"
              className="template-chip"
              onClick={() => {
                onWatchInputChange(tpl.expr);
                onValueTypeChange(tpl.type);
              }}
              onBeginDrag={onBeginExpressionPointerDrag}
            >
              {tpl.expr}
            </ExpressionDragSource>
          ))}
        </div>

        {recentWatchExpressions.length > 0 && (
          <>
            <div className="panel-divider" />
            <div className="panel-label"><span>{t.recentExpressions}</span></div>
            <div className="recent-expressions">
              {recentWatchExpressions.slice(0, 6).map((expr) => (
                <span
                  key={expr}
                  className="recent-expr-chip expression-draggable"
                  draggable
                  onDragStart={(ev) => {
                    const payload = onMakeExpressionDragPayload({
                      expression: expr,
                      valueType: onInferValueType(expr),
                      source: "recent",
                      label: expr,
                    });
                    ev.dataTransfer.setData("application/octolink-expression", payload);
                    ev.dataTransfer.setData("text/plain", expr);
                    ev.dataTransfer.effectAllowed = "copy";
                  }}
                  onClick={() => onWatchInputChange(expr)}
                >
                  {expr}
                </span>
              ))}
            </div>
          </>
        )}

        {(lastPollStatus || skippedPolls > 0 || watchError) && (
          <>
            <div className="panel-divider" />
            <div className="watch-poll-info">
              {lastPollStatus && (
                <span className={lastPollStatus === "ok" ? "status-ok" : lastPollStatus === "error" ? "status-error" : "status-warn"}>
                  {lastPollStatus}
                </span>
              )}
              {lastPollElapsed != null && <span>{lastPollElapsed}ms</span>}
              {skippedPolls > 0 && <span className="badge badge-neutral">Skip:{skippedPolls}</span>}
            </div>
            {watchError && <p className="error">{watchError}</p>}
          </>
        )}
      </div>

      <div className="panel selected-variable-panel">
        <h3 className="panel-title">{t.selectedVariable}</h3>
        {selected ? (
          <>
            <div className="inspector-row">
              <span className="label">Expr</span>
              <ExpressionDragSource
                expression={selected.expression}
                valueType={selected.value_type}
                source="watch"
                label={selected.expression}
                className="mono"
                onBeginDrag={onBeginExpressionPointerDrag}
              >
                <span style={{ fontSize: "0.82em" }}>{selected.expression}</span>
              </ExpressionDragSource>
            </div>
            <div className="inspector-row"><span className="label">Type</span><span>{selected.value_type}</span></div>
            <div className="inspector-row"><span className="label">Value</span><span className="watch-value">{selected.value ?? "-"}</span></div>
            <div className="inspector-row">
              <span className="label">Status</span>
              {selected.stale ? <span className="badge badge-stale">Stale</span>
                : selected.last_update_ms == null ? <span className="badge badge-neutral">-</span>
                : selected.error ? <span className="badge badge-missing">Error</span>
                : <span className="badge badge-ok">OK</span>}
            </div>
            {selected.resolved && (
              <div className="inspector-row"><span className="label">{t.address}</span><span className="mono">{selected.resolved.addressRaw}</span></div>
            )}
            <div className="inspector-row"><span className="label">{t.success}</span><span>{selected.success_count}</span></div>
            <div className="inspector-row"><span className="label">{t.errors}</span><span>{selected.error_count}</span></div>
            {selected.last_error && <div className="inspector-row"><span className="label">{t.lastError}</span><span className="eval-error-text">{selected.last_error}</span></div>}

            {watchHistoryRef.current[selected.id] && (() => {
              const stats = computeWatchStats(watchHistoryRef.current[selected.id], chartWindowSec * 1000);
              return (
                <>
                  <div className="panel-divider" />
                  <div className="inspector-row"><span className="label">{t.history}</span><span>{stats.count} pts</span></div>
                  {stats.min !== null && <div className="inspector-row"><span className="label">{t.min_}</span><span className="mono">{Number.isFinite(stats.min) ? stats.min.toFixed(4) : "-"}</span></div>}
                  {stats.max !== null && <div className="inspector-row"><span className="label">{t.max_}</span><span className="mono">{Number.isFinite(stats.max) ? stats.max.toFixed(4) : "-"}</span></div>}
                  {stats.mean !== null && <div className="inspector-row"><span className="label">{t.mean}</span><span className="mono">{stats.mean.toFixed(4)}</span></div>}
                  {stats.delta !== null && <div className="inspector-row"><span className="label">{t.delta}</span><span className={`mono ${stats.delta > 0 ? "trend-up" : stats.delta < 0 ? "trend-down" : ""}`}>{(stats.delta >= 0 ? "+" : "")}{stats.delta.toFixed(4)}</span></div>}
                  {stats.slopePerSec !== null && <div className="inspector-row"><span className="label">{t.slope}</span><span className="mono">{stats.slopePerSec.toFixed(4)}/s</span></div>}
                </>
              );
            })()}
          </>
        ) : (
          <p className="watch-hint">{t.selectFromRight}</p>
        )}
      </div>

      <div className="panel" style={{ flexShrink: 0 }}>
        <h3 className="panel-title">{t.watchSummary}</h3>
        <div className="inspector-row"><span className="label">{t.variables}</span><span>{watchVars.length}</span></div>
        <div className="inspector-row"><span className="label">{t.enabled}</span><span>{watchVars.filter((v) => v.enabled).length}</span></div>
        <div className="inspector-row"><span className="label">{t.mode}</span><span style={{ fontSize: "0.78em" }}>{watchMode}</span></div>
        <div className="inspector-row"><span className="label">{t.pollStatus}</span><span>{lastPollStatus || "-"}</span></div>
        {lastPollElapsed != null && <div className="inspector-row"><span className="label">{t.elapsed}</span><span>{lastPollElapsed}ms</span></div>}
      </div>
    </>
  );
}
