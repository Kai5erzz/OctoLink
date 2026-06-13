import React from "react";
import type { WatchVariable } from "../../types/gdb";
import type { WatchHistoryMap, PlotChannelConfig, PlotYScaleMode, PlotXMode, SessionMarker } from "../../types/plot";
import type { DashboardWidget, WidgetBinding } from "../../types/dashboard";
import { CHART_COLORS } from "../../app/constants";
import { LivePlotCanvas } from "../plot/LivePlotCanvas";

export type VariableWriterSubmit = (
  binding: WidgetBinding,
  value: string,
) => Promise<{ success: boolean; readBackValue?: string | null; error?: string | null }>;

export function formatWidgetValue(val: number, precision: number): string {
  if (!Number.isFinite(val)) return "—";
  if (val === 0) return "0";
  const abs = Math.abs(val);
  if (abs >= 1e6 || abs < 0.001) return val.toExponential(Math.min(precision, 6));
  return val.toFixed(precision);
}

export function NumericCardWidget({ widget }: { widget: DashboardWidget }) {
  const binding = widget.bindings[0];
  const prec = (widget.config.precision as number) ?? 3;
  const unit = (widget.config.unit as string) || "";
  if (!binding || !binding.expression) return <div className="widget-empty-hint">📦 Drag variable here</div>;
  const r = resolveBinding(binding);
  if (!r.found) return <div className="numeric-card-empty">Missing Source</div>;
  if (r.valueRaw == null && r.numericValue == null) return <div className="numeric-card-empty">No Data</div>;
  const displayNum = r.numericValue;
  const sClass = r.status === "stale" ? "badge-stale" : r.status === "error" ? "badge-missing" : "badge-ok";
  const titleText = `${binding.expression}\nraw: ${r.valueRaw ?? "—"}\nupdated: ${r.lastUpdateMs ? new Date(r.lastUpdateMs).toLocaleTimeString() : "—"}`;
  return (
    <div className="numeric-card-widget" title={titleText}>
      <div className="numeric-card-value">{displayNum != null ? formatWidgetValue(displayNum, prec) : (r.displayValue ?? r.valueRaw ?? "—")}{unit}</div>
      <div className="numeric-card-meta" title={binding.expression}>{binding.label || binding.expression}</div>
      <span className={`badge ${sClass}`} style={{fontSize:"0.7em"}}>{r.status === "stale" ? "STALE" : r.status === "error" ? "ERR" : "OK"}</span>
    </div>
  );
}

export function BitfieldWidget({ widget }: { widget: DashboardWidget }) {
  const binding = widget.bindings[0];
  const bits = Math.max(1, Math.min(53, (widget.config.bits as number) || 32));
  const layout = (widget.config.layout as string) || "row";
  const cols = Math.max(1, Math.min(bits, (widget.config.cols as number) || bits));
  const msbFirst = (widget.config.msbFirst as boolean) ?? true;
  const labels = (widget.config.labels as Record<string, string>) || {};
  const activeColor = (widget.config.activeColor as string) || "#d97706";
  const inactiveColor = (widget.config.inactiveColor as string) || "#eee7da";
  if (!binding || !binding.expression) return <div className="widget-empty-hint">📦 Drag variable here</div>;
  const r = resolveBinding(binding);
  let rawVal = 0;
  if (r.numericValue != null) { rawVal = Math.abs(Math.floor(r.numericValue)); }
  else if (r.valueRaw) { const parsed = Number(r.valueRaw); if (Number.isFinite(parsed)) rawVal = Math.abs(Math.floor(parsed)); }
  else if (!r.found) return <div className="numeric-card-empty">Missing Source</div>;
  else return <div className="numeric-card-empty">No Data</div>;

  const bitIndices: number[] = [];
  for (let i = 0; i < bits; i++) bitIndices.push(msbFirst ? bits - 1 - i : i);
  const gridStyle = layout === "grid" ? { display: "grid", gridTemplateColumns: `repeat(${cols}, 1fr)`, gap: 2 } : { display: "flex", gap: 2, flexWrap: "wrap" as const };

  return (
    <div className="bitfield-widget" style={gridStyle}>
      {bitIndices.map((bi) => {
        const isSet = (Math.floor(rawVal / (2 ** bi)) % 2) === 1;
        const label = labels[String(bi)] || `bit ${bi}`;
        return (
          <div key={bi} className={`bitfield-cell${isSet ? " active" : ""}`}
            style={{ background: isSet ? activeColor : inactiveColor }}
            title={`bit ${bi} (${label}): ${isSet ? 1 : 0}`}
          >
            {cols <= 16 && <span className="bitfield-cell-label">{bi}</span>}
          </div>
        );
      })}
    </div>
  );
}

export function BarArrayWidget({ widget }: { widget: DashboardWidget }) {
  const cfgMin = (widget.config.min as number) ?? 0;
  const cfgMax = (widget.config.max as number) ?? 4095;
  const showValues = (widget.config.showValues as boolean) ?? true;
  const valuePrecision = (widget.config.valuePrecision as number) ?? 1;
  const autoRange = (widget.config.autoRange as boolean) ?? false;

  // Collect all bar entries: expand arrayValue from single binding, or use multiple bindings
  const bars: { label: string; value: number; expression: string }[] = [];
  if (widget.bindings.length === 1) {
    const b = widget.bindings[0];
    const r = resolveBinding(b);
    if (r.found && Array.isArray(r.arrayValue) && r.arrayValue.length > 0) {
      r.arrayValue.forEach((v, i) => bars.push({ label: `[${i}]`, value: v, expression: `${b.expression}[${i}]` }));
    } else {
      const val = resolveNumeric(b);
      bars.push({ label: b.label || b.expression.split(".").pop() || b.expression, value: val, expression: b.expression });
    }
  } else {
    widget.bindings.forEach(b => {
      const val = resolveNumeric(b);
      bars.push({ label: b.label || b.expression.split(".").pop() || b.expression, value: val, expression: b.expression });
    });
  }

  if (bars.length === 0) return <div className="widget-empty-hint">📦 Drag variable here</div>;

  const min = autoRange ? Math.min(...bars.filter(b => Number.isFinite(b.value)).map(b => b.value), cfgMin) : cfgMin;
  const max = autoRange ? Math.max(...bars.filter(b => Number.isFinite(b.value)).map(b => b.value), cfgMax) : cfgMax;
  const range = max - min || 1;

  return (
    <div className="bar-array-widget">
      {bars.map((bar, i) => {
        const pct = Number.isFinite(bar.value) ? Math.max(0, Math.min(100, ((bar.value - min) / range) * 100)) : 0;
        return (
          <div key={i} className="bar-array-item">
            <div className="bar-array-label" title={bar.expression}>{bar.label}</div>
            <div className="bar-array-track">
              <div className="bar-array-fill" style={{ width: `${pct}%` }} />
            </div>
            {showValues && <span className="bar-array-val">{Number.isFinite(bar.value) ? bar.value.toFixed(valuePrecision) : "—"}</span>}
          </div>
        );
      })}
    </div>
  );
}

export function MatrixWidget({ widget }: { widget: DashboardWidget }) {
  const rows = Math.max(1, Math.min(256, (widget.config.rows as number) || 8));
  const cols = Math.max(1, Math.min(256, (widget.config.cols as number) || 8));
  const min = (widget.config.min as number) ?? 0;
  const max = (widget.config.max as number) ?? 255;
  const colorMode = (widget.config.colorMode as string) || "grayscale";
  const threshold = (widget.config.threshold as number) ?? 128;
  const showValues = (widget.config.showValues as boolean) ?? false;
  const range = max - min || 1;
  const totalCells = rows * cols;
  const denseMatrix = totalCells > 256 || rows > 32 || cols > 32;
  const gap = totalCells > 4096 ? 0 : totalCells > 1024 ? 0.5 : 1;

  // Support single binding with arrayValue
  let cellValues: { val: number; expr: string }[] = [];
  if (widget.bindings.length === 1) {
    const b = widget.bindings[0];
    const r = resolveBinding(b);
    if (r.found && Array.isArray(r.arrayValue) && r.arrayValue.length > 0) {
      cellValues = r.arrayValue.slice(0, rows * cols).map((v, i) => ({ val: v, expr: `${b.expression}[${i}]` }));
    } else {
      const val = resolveNumeric(b);
      cellValues.push({ val, expr: b.expression });
    }
  } else {
    widget.bindings.forEach(b => {
      const val = resolveNumeric(b);
      cellValues.push({ val, expr: b.expression });
    });
  }

  if (cellValues.length === 0) return <div className="widget-empty-hint">📦 Drag variable here</div>;

  function cellColor(v: number): string {
    if (!Number.isFinite(v)) return "#ddd";
    if (colorMode === "threshold") return v >= threshold ? "#d97706" : "#eee7da";
    const t = Math.max(0, Math.min(1, (v - min) / range));
    if (colorMode === "heatmap") {
      const r = Math.round(t * 217); const g = Math.round((1 - t) * 140); const b = Math.round((1 - t) * 60);
      return `rgb(${r},${g},${b})`;
    }
    const g = Math.round(240 - t * 180);
    return `rgb(${g},${g},${g})`;
  }

  const cells = Array.from({ length: totalCells }, (_, i) => cellValues[i] ?? { val: NaN, expr: "" });

  return (
    <div
      className={`matrix-widget${denseMatrix ? " dense" : ""}`}
      style={{
        display: "grid",
        gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
        gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))`,
        gap,
      }}
    >
      {cells.map((cell, i) => (
        <div key={i} className="matrix-cell" style={{ background: cellColor(cell.val), opacity: Number.isFinite(cell.val) ? 1 : 0.3 }} title={cell.expr ? `${cell.expr}: ${Number.isFinite(cell.val) ? cell.val.toFixed(1) : "—"}` : "—"}>
          {showValues && !denseMatrix && Number.isFinite(cell.val) && <span className="matrix-cell-val">{Math.round(cell.val)}</span>}
        </div>
      ))}
    </div>
  );
}

export function buildWidgetPlotChannelConfig(widget: DashboardWidget, globalCfg: Record<string, PlotChannelConfig>, runtimeVars: WatchVariable[]): Record<string, PlotChannelConfig> {
  const override = (widget.config?.plotChannels as Record<string, Partial<PlotChannelConfig>>) || {};
  const next: Record<string, PlotChannelConfig> = { ...globalCfg };
  let idx = Object.keys(next).length;
  for (const v of runtimeVars) {
    const binding = widget.bindings.find(b => b.expression === v.id || b.expression === v.expression);
    if (!binding) continue;
    const key = binding.expression;
    const base = next[v.id] ?? { visible: true, color: CHART_COLORS[idx % CHART_COLORS.length], lineWidth: 1.5, yMode: "auto" as const, yScale: 1 };
    next[v.id] = { ...base, ...override[key], visible: override[key]?.visible ?? base.visible ?? true };
    idx++;
  }
  return next;
}

export function renderDashboardWidget(widget: DashboardWidget, watchVars: WatchVariable[], historyRef: React.RefObject<WatchHistoryMap>, visibleIds: Record<string, boolean>, plotChannelCfg: Record<string, PlotChannelConfig>, windowSec: number, chartVersion: number, autoScaleY: boolean, chartYZoom: number, plotYScaleMode: PlotYScaleMode, plotXMode: PlotXMode, plotXZoom: number, selectedWatchId: string | null, lang: string, markers: SessionMarker[], onWidgetConfigPatch?: (widgetId: string, patch: Record<string, unknown>) => void, onVariableWrite?: VariableWriterSubmit) {
  const _gcn = (k: string, f: number) => { const v = widget.config?.[k]; return (typeof v === "number" && Number.isFinite(v)) ? v : f; };
  const _gcs = (k: string, f: string) => { const v = widget.config?.[k]; return typeof v === "string" ? v : f; };
  const _gcb = (k: string, f: boolean) => { const v = widget.config?.[k]; return typeof v === "boolean" ? v : f; };
  switch (widget.type) {
    case "live_plot": {
      const filteredVars = watchVars.filter(v => widget.bindings.length === 0 || widget.bindings.some(b => b.expression === v.expression));
      const livePlotCfg = buildWidgetPlotChannelConfig(widget, plotChannelCfg, filteredVars);
      return <LivePlotCanvas watchVars={filteredVars} historyRef={historyRef} visibleIds={visibleIds} plotChannelCfg={livePlotCfg} windowSec={_gcn("windowSec", windowSec)} version={chartVersion} autoScale={_gcb("autoScale", autoScaleY)} yZoom={_gcn("yZoom", chartYZoom)} yScaleMode={_gcs("yScaleMode", plotYScaleMode) as PlotYScaleMode} plotXMode={_gcs("xMode", plotXMode) as PlotXMode} xZoom={_gcn("xZoom", plotXZoom)} xPan={_gcn("xPan", 1)} selectedWatchId={selectedWatchId} lang={lang} markers={markers} emptyMessage="No data" onViewportChange={onWidgetConfigPatch ? (patch) => onWidgetConfigPatch(widget.id, patch) : undefined} />;
    }
    case "numeric_card":
      return <NumericCardWidget widget={widget} />;
    case "bitfield":
      return <BitfieldWidget widget={widget} />;
    case "bar_array":
      return <BarArrayWidget widget={widget} />;
    case "matrix":
      return <MatrixWidget widget={widget} />;
    case "status_led":
      return <StatusLedWidget widget={widget} />;
    case "variable_writer":
      return <VariableWriterWidget widget={widget} onWrite={onVariableWrite} lang={lang} />;
    case "raw_text":
      return <RawTextWidget widget={widget} />;
    default:
      return <div className="numeric-card-empty">Unknown widget: {widget.type}</div>;
  }
}

// ── Variable Writer Widget ──────────────────────────────────────────────
export function VariableWriterWidget({ widget, onWrite, lang }: { widget: DashboardWidget; onWrite?: VariableWriterSubmit; lang?: string }) {
  const binding = widget.bindings[0];
  const placeholder = (widget.config.placeholder as string) || "value";
  const buttonLabel = (widget.config.buttonLabel as string) || "Write";
  const haltHint = (widget.config.haltHint as string) || (lang === "zh" ? "写入后会自动继续运行。" : "Writes resume the target automatically.");
  const [draft, setDraft] = React.useState("");
  const [status, setStatus] = React.useState<"idle" | "pending" | "ok" | "error">("idle");
  const [message, setMessage] = React.useState("");

  if (!binding || !binding.expression) return <div className="widget-empty-hint">Drag variable here</div>;
  const r = resolveBinding(binding);
  const current = r.displayValue ?? r.valueRaw ?? "—";
  const isWritableBinding = binding.source !== "stream" && !binding.expression.startsWith("stream:");
  const canWrite = status !== "pending" && draft.trim().length > 0 && isWritableBinding && !!onWrite;

  async function submit() {
    if (!canWrite) return;
    const value = draft.trim();
    setStatus("pending");
    setMessage("");
    try {
      const result = await onWrite(binding, value);
      if (result.success) {
        setStatus("ok");
        setMessage(result.readBackValue != null ? `OK: ${result.readBackValue}` : "OK");
        setDraft("");
      } else {
        setStatus("error");
        setMessage(result.error || "Write failed");
      }
    } catch (err) {
      setStatus("error");
      setMessage(String(err));
    }
  }

  return (
    <div className="variable-writer-widget">
      <div className="variable-writer-name" title={binding.expression}>{binding.label || binding.expression}</div>
      <div className="variable-writer-current" title={`raw: ${r.valueRaw ?? "—"}`}>{current}</div>
      <div className="variable-writer-row">
        <input
          value={draft}
          onChange={(e) => { setDraft(e.target.value); if (status !== "pending") setStatus("idle"); }}
          onKeyDown={(e) => { if (e.key === "Enter") void submit(); }}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          placeholder={placeholder}
          disabled={!isWritableBinding || !onWrite}
        />
        <button className="btn-sm btn-accent" disabled={!canWrite} onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); void submit(); }}>
          {status === "pending" ? "..." : buttonLabel}
        </button>
      </div>
      <div className={`variable-writer-status ${status}`}>{message || (!isWritableBinding ? (lang === "zh" ? "串口流不能写入 GDB，请绑定 GDB 变量。" : "Stream bindings cannot be written to GDB.") : haltHint)}</div>
    </div>
  );
}

// ── Status LED Widget ──────────────────────────────────────────────────
export function StatusLedWidget({ widget }: { widget: DashboardWidget }) {
  const binding = widget.bindings[0];
  if (!binding || !binding.expression) return <div className="widget-empty-hint">📦 Drag variable here</div>;
  const r = resolveBinding(binding);
  if (!r.found) return <div className="numeric-card-empty">Missing Source</div>;
  const val = r.numericValue ?? NaN;
  const onTh = (widget.config.onThreshold as number) ?? 1;
  const invert = (widget.config.invert as boolean) ?? false;
  const onLabel = (widget.config.onLabel as string) || "ON";
  const offLabel = (widget.config.offLabel as string) || "OFF";
  const onColor = (widget.config.onColor as string) || "#52c41a";
  const offColor = (widget.config.offColor as string) || "#d9d9d9";
  let isOn = Number.isFinite(val) ? val >= onTh : false;
  if (invert) isOn = !isOn;
  const blink = r.status === "stale" && ((widget.config.blinkOnStale as boolean) ?? false);
  const cmp = Number.isFinite(val) ? `${formatWidgetValue(val, 2)} ${invert ? (isOn ? "<" : "≥") : (isOn ? "≥" : "<")} ${onTh}` : "";
  return (
    <div className="status-led-widget">
      <span className={`status-led-dot${isOn ? " on" : ""}${blink ? " blink" : ""}`} style={{background:isOn?onColor:offColor,boxShadow:isOn?`0 0 8px ${onColor}`:"none"}} />
      <span style={{fontSize:"0.85em",fontWeight:600}}>{isOn ? onLabel : offLabel}</span>
      {cmp && <span className="status-led-threshold">{cmp}</span>}
      {r.status === "stale" && <span className="badge badge-stale" style={{fontSize:"0.6em"}}>STALE</span>}
    </div>
  );
}

// ── Raw Text Widget ────────────────────────────────────────────────────
export function RawTextWidget({ widget }: { widget: DashboardWidget }) {
  const mono = (widget.config.monospace as boolean) ?? true;
  const showTs = (widget.config.showTimestamp as boolean) ?? false;
  const maxLines = (widget.config.maxLines as number) || 10;
  const wrap = (widget.config.wrap as boolean) ?? true;
  if (widget.bindings.length === 0) return <div className="widget-empty-hint">📦 Drag variable here</div>;
  const lines: { text: string; tooltip: string }[] = [];
  widget.bindings.forEach(b => {
    const r = resolveBinding(b);
    if (!r.found) { lines.push({ text: `${b.label || b.expression}: missing source`, tooltip: b.expression }); return; }
    const ts = showTs && r.lastUpdateMs ? `[${new Date(r.lastUpdateMs).toLocaleTimeString()}] ` : "";
    const status = r.status === "stale" ? " STALE" : r.status === "error" ? " ERR" : "";
    const val = r.displayValue ?? r.valueRaw ?? "—";
    const text = `${ts}${b.label || b.expression} = ${val}${status}`;
    lines.push({ text, tooltip: `${b.expression}\nraw: ${r.valueRaw ?? "—"}\nstatus: ${r.status}` });
  });
  return (
    <div className="raw-text-widget" style={{fontFamily:mono?"monospace":"inherit",whiteSpace:wrap?"pre-wrap":"pre"}}>
      {lines.slice(0, maxLines).map((l,i) => <div key={i} title={l.tooltip}>{l.text}</div>)}
    </div>
  );
}

// ── Module-level binding resolver (set by App component each render) ──
export type BindingResolver = (binding: WidgetBinding) => { found: boolean; valueRaw: string | null; numericValue: number | null; arrayValue?: number[] | null; displayValue?: string; valueType?: WatchVariable["value_type"]; status: "ok"|"missing"|"stale"|"error"|"no_data"; lastUpdateMs?: number | null };
const _bindingResolverRef: { current: BindingResolver | null } = { current: null };
export function setBindingResolver(r: BindingResolver | null) { _bindingResolverRef.current = r; }
function resolveBinding(b: WidgetBinding) { return _bindingResolverRef.current?.(b) ?? { found: false, valueRaw: null, numericValue: null, status: "missing" as const, lastUpdateMs: null }; }
function resolveNumeric(b: WidgetBinding): number { const r = resolveBinding(b); if (r.numericValue != null) return r.numericValue; if (Array.isArray(r.arrayValue) && r.arrayValue.length > 0) return r.arrayValue[0]; return NaN; }
