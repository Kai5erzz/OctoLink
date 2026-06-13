import type { I18nDict } from "../../app/i18n";
import type { DashboardWidget, WidgetBinding } from "../../types/dashboard";
import type { WatchVariable } from "../../types/gdb";
import type { StreamVariable } from "../../types/serial";

// ── Pure config helpers ─────────────────────────────────────────────────

function getWidgetConfigNumber(widget: DashboardWidget, key: string, fallback: number): number {
  const v = widget.config?.[key]; return (typeof v === "number" && Number.isFinite(v)) ? v : fallback;
}
function getWidgetConfigString(widget: DashboardWidget, key: string, fallback: string): string {
  const v = widget.config?.[key]; return typeof v === "string" ? v : fallback;
}
function getWidgetConfigBoolean(widget: DashboardWidget, key: string, fallback: boolean): boolean {
  const v = widget.config?.[key]; return typeof v === "boolean" ? v : fallback;
}
function parseFiniteNumberInput(value: string): number | null {
  if (value.trim() === "") return null; const n = Number(value); return Number.isFinite(n) ? n : null;
}

// ── Component ───────────────────────────────────────────────────────────

export function WidgetInspectorPanel({
  widget,
  t,
  language,
  watchVars,
  streamVars,
  chartWindowSec,
  plotXMode,
  plotXZoom,
  chartYZoom,
  plotYScaleMode,
  autoScaleY,
  onUpdateWidgetLayout,
  onUpdateDashboardWidget,
  onUpdateWidgetConfig,
  onBindExpressionToWidget,
  onNormalizeWidgetBindings,
  onGetLatestWatchValue,
  onDuplicateWidget,
  onDeleteWidget,
}: {
  widget: DashboardWidget;
  t: I18nDict;
  language: "zh" | "en";
  watchVars: WatchVariable[];
  streamVars: StreamVariable[];
  chartWindowSec: number;
  plotXMode: string;
  plotXZoom: number;
  chartYZoom: number;
  plotYScaleMode: string;
  autoScaleY: boolean;
  onUpdateWidgetLayout: (id: string, patch: { x?: number; y?: number; w?: number; h?: number }) => void;
  onUpdateDashboardWidget: (id: string, patch: Partial<DashboardWidget>) => void;
  onUpdateWidgetConfig: (id: string, patch: Record<string, unknown>) => void;
  onBindExpressionToWidget: (widgetId: string, expression: string, opts?: { source?: WidgetBinding["source"]; label?: string }) => void;
  onNormalizeWidgetBindings: (bindings: WidgetBinding[]) => WidgetBinding[];
  onGetLatestWatchValue: (expression: string) => { found: boolean; valueRaw: string | null; numericValue: number | null; valueType?: WatchVariable["value_type"]; status: "ok" | "error" | "stale" | "missing"; lastUpdateMs?: number | null };
  onDuplicateWidget: (id: string) => void;
  onDeleteWidget: (id: string) => void;
}) {
  const _gcn = (k: string, f: number) => getWidgetConfigNumber(widget, k, f);
  const _gcs = (k: string, f: string) => getWidgetConfigString(widget, k, f);
  const _gcb = (k: string, f: boolean) => getWidgetConfigBoolean(widget, k, f);
  const _uc = (patch: Record<string, unknown>) => onUpdateWidgetConfig(widget.id, patch);

  return (
    <div className="widget-inspector-panel">
      <div className="widget-inspector-header">
        <div style={{display:"flex",alignItems:"center",gap:8}}>
          <strong style={{fontSize:13}}>{widget.title || widget.type}</strong>
          <span className="dashboard-widget-type-badge">{widget.type}</span>
        </div>
      </div>
      <div className="widget-inspector-scroll">
        {/* Basic */}
        <div className="inspector-section"><div className="inspector-section-title">{t.basic}</div>
          <div className="widget-config-grid">
            <div className="widget-config-field" style={{gridColumn:"1/-1"}}><label>Title</label><input type="text" value={widget.title} onChange={e => onUpdateDashboardWidget(widget.id, { title: e.target.value })} /></div>
          </div>
        </div>
        {/* Layout */}
        <div className="inspector-section"><div className="inspector-section-title">{t.layout_}</div>
          <div className="widget-config-grid">
            <div className="widget-config-field"><label>X</label><input type="number" value={widget.layout.x} onChange={e => { const v = parseFiniteNumberInput(e.target.value); if (v !== null) onUpdateWidgetLayout(widget.id, { x: v }); }} /></div>
            <div className="widget-config-field"><label>Y</label><input type="number" value={widget.layout.y} onChange={e => { const v = parseFiniteNumberInput(e.target.value); if (v !== null) onUpdateWidgetLayout(widget.id, { y: v }); }} /></div>
            <div className="widget-config-field"><label>W</label><input type="number" value={widget.layout.w} onChange={e => { const v = parseFiniteNumberInput(e.target.value); if (v !== null) onUpdateWidgetLayout(widget.id, { w: v }); }} /></div>
            <div className="widget-config-field"><label>H</label><input type="number" value={widget.layout.h} onChange={e => { const v = parseFiniteNumberInput(e.target.value); if (v !== null) onUpdateWidgetLayout(widget.id, { h: v }); }} /></div>
          </div>
        </div>
        {/* Bindings */}
        <div className="inspector-section"><div className="inspector-section-title">{t.bindings} ({widget.bindings.length})</div>
          <div style={{padding:"4px 10px 8px"}}>
            <select className="plot-mode-select" value="" onChange={e => { const v = e.target.value; if (v) { const sv = streamVars.find(s => s.key === v); onBindExpressionToWidget(widget.id, v, sv ? { source: "stream", label: sv.displayName || sv.name } : undefined); } e.target.value = ""; }} style={{ fontSize: "0.7em", width: "100%", marginBottom: 4 }}>
              <option value="">+ {t.addWatch || "Add binding"}</option>
              {watchVars.length > 0 && <optgroup label={language === "zh" ? "GDB 监视" : "GDB Watch"}>{watchVars.map(v => <option key={v.expression} value={v.expression}>{v.expression}</option>)}</optgroup>}
              {streamVars.length > 0 && <optgroup label={language === "zh" ? "串口数据流" : "Stream"}>{streamVars.map(sv => <option key={sv.key} value={sv.key}>{sv.displayName || sv.name} ({sv.key})</option>)}</optgroup>}
            </select>
            {widget.bindings.map((b, i) => {
              const stat = onGetLatestWatchValue(b.expression);
              return (<div key={i} style={{ display: "flex", gap: 4, alignItems: "center", marginBottom: 3, fontSize: "0.72em" }}><input type="text" value={b.expression} onChange={e => { const next = [...widget.bindings]; next[i] = { ...next[i], expression: e.target.value }; onUpdateDashboardWidget(widget.id, { bindings: onNormalizeWidgetBindings(next) }); }} style={{ flex: 1, fontSize: "0.85em", minWidth: 0 }} /><span className={`badge ${stat.status === "ok" ? "badge-ok" : stat.status === "error" ? "badge-missing" : stat.status === "stale" ? "badge-stale" : "badge-neutral"}`} style={{ fontSize: "0.6em", flexShrink: 0 }}>{stat.status}</span><button style={{ fontSize: "0.6em", height: 18, padding: "0 3px", flexShrink: 0, border: "none", background: "var(--surface-3)", borderRadius: 4, cursor: "pointer" }} onClick={() => { const next = widget.bindings.filter((_, j) => j !== i); onUpdateDashboardWidget(widget.id, { bindings: next }); }}>×</button></div>);
            })}
            <div style={{ display: "flex", gap: 4 }}><input type="text" placeholder="expression" style={{ flex: 1, fontSize: "0.75em", height: 24 }} onKeyDown={e => { if (e.key === "Enter") { onBindExpressionToWidget(widget.id, (e.target as HTMLInputElement).value); (e.target as HTMLInputElement).value = ""; } }} /><button className="btn-sm btn-accent" style={{ fontSize: "0.7em", height: 24 }} onClick={() => { const inp = document.querySelector(".widget-inspector-panel input[placeholder]") as HTMLInputElement; if (inp) { onBindExpressionToWidget(widget.id, inp.value); inp.value = ""; } }}>+Bind</button></div>
          </div>
        </div>
        {/* ── Live Plot Settings ── */}
        {widget.type === "live_plot" && (<div className="inspector-section"><div className="inspector-section-title">{t.livePlotSettings}</div>
          <div className="widget-config-grid">
            <div className="widget-config-field"><label>{t.windowSec}</label><input type="number" value={_gcn("windowSec", chartWindowSec)} onChange={e=>{const v=parseFiniteNumberInput(e.target.value);if(v!==null&&v>0)_uc({windowSec:v});}} min={1} max={300} /></div>
            <div className="widget-config-field"><label>{t.xMode}</label><select value={_gcs("xMode", plotXMode)} onChange={e=>_uc({xMode:e.target.value})}><option value="auto_fit">{t.autoFit}</option><option value="rolling">{t.rollingWindow}</option><option value="full_history">{t.fullHistory}</option></select></div>
            <div className="widget-config-field"><label>X Zoom</label><input type="number" value={_gcn("xZoom", plotXZoom)} onChange={e=>{const v=parseFiniteNumberInput(e.target.value);if(v!==null&&v>0)_uc({xZoom:Math.max(0.2,Math.min(50,v))});}} min={0.2} max={50} step={0.1} /></div>
            <div className="widget-config-field"><label>{t.yZoom}</label><input type="number" value={_gcn("yZoom", chartYZoom)} onChange={e=>{const v=parseFiniteNumberInput(e.target.value);if(v!==null&&v>0)_uc({yZoom:v});}} min={0.1} max={100} step={0.1} /></div>
            <div className="widget-config-field"><label>{t.yScaleMode}</label><select value={_gcs("yScaleMode", plotYScaleMode)} onChange={e=>_uc({yScaleMode:e.target.value})}><option value="global">{t.globalScale}</option><option value="per_channel">{t.perChannelScale}</option><option value="stacked">{t.stackedScale}</option></select></div>
            <label className="widget-config-check"><input type="checkbox" checked={_gcb("autoScale", autoScaleY)} onChange={e=>_uc({autoScale:e.target.checked})} /><span>{t.autoScale}</span></label>
            <label className="widget-config-check"><input type="checkbox" checked={_gcb("showGrid", true)} onChange={e=>_uc({showGrid:e.target.checked})} /><span>{t.showGrid}</span></label>
            <label className="widget-config-check"><input type="checkbox" checked={_gcb("showLegend", true)} onChange={e=>_uc({showLegend:e.target.checked})} /><span>{t.showLegend}</span></label>
            <label className="widget-config-check"><input type="checkbox" checked={_gcb("showCrosshair", true)} onChange={e=>_uc({showCrosshair:e.target.checked})} /><span>{t.showCrosshair}</span></label>
          </div>
        </div>)}
        {/* ── Numeric Card Settings ── */}
        {widget.type === "numeric_card" && (<div className="inspector-section"><div className="inspector-section-title">{t.numericSettings}</div>
          <div className="widget-config-grid">
            <div className="widget-config-field"><label>{t.precision}</label><input type="number" value={_gcn("precision",3)} onChange={e=>{const v=parseInt(e.target.value);if(Number.isFinite(v))_uc({precision:Math.max(0,Math.min(8,v))});}} min={0} max={8} /></div>
            <div className="widget-config-field"><label>{t.unit}</label><input type="text" value={_gcs("unit","")} onChange={e=>_uc({unit:e.target.value})} /></div>
            <div className="widget-config-field"><label>{t.warnBelow}</label><input type="number" value={_gcn("warnBelow",0)} onChange={e=>{const v=parseFloat(e.target.value);if(Number.isFinite(v))_uc({warnBelow:v});}} /></div>
            <div className="widget-config-field"><label>{t.warnAbove}</label><input type="number" value={_gcn("warnAbove",0)} onChange={e=>{const v=parseFloat(e.target.value);if(Number.isFinite(v))_uc({warnAbove:v});}} /></div>
            <div className="widget-config-field"><label>{t.minimum}</label><input type="number" value={_gcn("min",0)} onChange={e=>{const v=parseFloat(e.target.value);if(Number.isFinite(v))_uc({min:v});}} /></div>
            <div className="widget-config-field"><label>{t.maximum}</label><input type="number" value={_gcn("max",100)} onChange={e=>{const v=parseFloat(e.target.value);if(Number.isFinite(v))_uc({max:v});}} /></div>
          </div>
        </div>)}
        {/* ── Variable Writer Settings ── */}
        {widget.type === "variable_writer" && (<div className="inspector-section"><div className="inspector-section-title">{t.variableWriterSettings}</div>
          <div className="widget-config-grid">
            <div className="widget-config-field"><label>{t.placeholder}</label><input type="text" value={_gcs("placeholder","value")} onChange={e=>_uc({placeholder:e.target.value})} /></div>
            <div className="widget-config-field"><label>{t.buttonLabel}</label><input type="text" value={_gcs("buttonLabel","Write")} onChange={e=>_uc({buttonLabel:e.target.value})} /></div>
            <div className="widget-config-field" style={{gridColumn:"1/-1"}}><label>{t.confirmText}</label><input type="text" value={_gcs("haltHint",language==="zh"?"写入后会自动继续运行":"Writes resume the target automatically")} onChange={e=>_uc({haltHint:e.target.value})} /></div>
          </div>
        </div>)}
        {/* ── Bitfield Settings ── */}
        {widget.type === "bitfield" && (<div className="inspector-section"><div className="inspector-section-title">{t.bitfieldSettings}</div>
          <div className="widget-config-grid">
            <div className="widget-config-field"><label>Bits</label><select value={String(_gcn("bits",32))} onChange={e=>_uc({bits:parseInt(e.target.value)})}><option value="8">8</option><option value="16">16</option><option value="32">32</option></select></div>
            <div className="widget-config-field"><label>Layout</label><select value={_gcs("layout","row")} onChange={e=>_uc({layout:e.target.value})}><option value="row">Row</option><option value="grid">Grid</option></select></div>
            <div className="widget-config-field"><label>Cols</label><input type="number" value={_gcn("cols",8)} onChange={e=>{const v=parseInt(e.target.value);if(Number.isFinite(v))_uc({cols:v});}} /></div>
            <div className="widget-config-field"><label>MSB First</label><input type="checkbox" checked={_gcb("msbFirst",true)} onChange={e=>_uc({msbFirst:e.target.checked})} /></div>
            <div className="widget-config-field"><label>{t.activeColor}</label><input type="color" value={_gcs("activeColor","#d97706")} onChange={e=>_uc({activeColor:e.target.value})} /></div>
            <div className="widget-config-field"><label>{t.inactiveColor}</label><input type="color" value={_gcs("inactiveColor","#eee7da")} onChange={e=>_uc({inactiveColor:e.target.value})} /></div>
          </div>
        </div>)}
        {/* ── Bar Array Settings ── */}
        {widget.type === "bar_array" && (<div className="inspector-section"><div className="inspector-section-title">{t.barArraySettings}</div>
          <div className="widget-config-grid">
            <div className="widget-config-field"><label>{t.minimum}</label><input type="number" value={_gcn("min",0)} onChange={e=>{const v=parseFloat(e.target.value);if(Number.isFinite(v))_uc({min:v});}} /></div>
            <div className="widget-config-field"><label>{t.maximum}</label><input type="number" value={_gcn("max",4095)} onChange={e=>{const v=parseFloat(e.target.value);if(Number.isFinite(v))_uc({max:v});}} /></div>
            <div className="widget-config-field"><label>{t.showValues}</label><input type="checkbox" checked={_gcb("showValues",true)} onChange={e=>_uc({showValues:e.target.checked})} /></div>
            <div className="widget-config-field"><label>{t.precision}</label><input type="number" value={_gcn("valuePrecision",0)} onChange={e=>{const v=parseInt(e.target.value);if(Number.isFinite(v))_uc({valuePrecision:Math.max(0,Math.min(8,v))});}} min={0} max={8} /></div>
            <div className="widget-config-field"><label>Bar Color</label><input type="color" value={_gcs("barColor","#d97706")} onChange={e=>_uc({barColor:e.target.value})} /></div>
          </div>
        </div>)}
        {/* ── Matrix Settings ── */}
        {widget.type === "matrix" && (<div className="inspector-section"><div className="inspector-section-title">{t.matrixSettings}</div>
          <div className="widget-config-grid">
            <div className="widget-config-field"><label>{t.rows}</label><input type="number" min={1} max={256} value={_gcn("rows",8)} onChange={e=>{const v=parseInt(e.target.value);if(Number.isFinite(v))_uc({rows:Math.max(1,Math.min(256,v))});}} /></div>
            <div className="widget-config-field"><label>{t.columns}</label><input type="number" min={1} max={256} value={_gcn("cols",8)} onChange={e=>{const v=parseInt(e.target.value);if(Number.isFinite(v))_uc({cols:Math.max(1,Math.min(256,v))});}} /></div>
            <div className="widget-config-field"><label>{t.minimum}</label><input type="number" value={_gcn("min",0)} onChange={e=>{const v=parseFloat(e.target.value);if(Number.isFinite(v))_uc({min:v});}} /></div>
            <div className="widget-config-field"><label>{t.maximum}</label><input type="number" value={_gcn("max",255)} onChange={e=>{const v=parseFloat(e.target.value);if(Number.isFinite(v))_uc({max:v});}} /></div>
            <div className="widget-config-field"><label>{t.colorMode}</label><select value={_gcs("colorMode","grayscale")} onChange={e=>_uc({colorMode:e.target.value})}><option value="grayscale">Grayscale</option><option value="threshold">Threshold</option><option value="heatmap">Heatmap</option></select></div>
            <div className="widget-config-field"><label>{t.showValues}</label><input type="checkbox" checked={_gcb("showValues",false)} onChange={e=>_uc({showValues:e.target.checked})} /></div>
            <div className="widget-config-field"><label>Threshold</label><input type="number" value={_gcn("threshold",128)} onChange={e=>{const v=parseFloat(e.target.value);if(Number.isFinite(v))_uc({threshold:v});}} /></div>
          </div>
        </div>)}
        {/* ── Status LED Settings ── */}
        {widget.type === "status_led" && (<div className="inspector-section"><div className="inspector-section-title">{t.statusLedSettings}</div>
          <div className="widget-config-grid">
            <div className="widget-config-field"><label>{t.onThreshold}</label><input type="number" value={_gcn("onThreshold",1)} onChange={e=>{const v=parseFloat(e.target.value);if(Number.isFinite(v))_uc({onThreshold:v});}} /></div>
            <div className="widget-config-field"><label>{t.invert}</label><input type="checkbox" checked={_gcb("invert",false)} onChange={e=>_uc({invert:e.target.checked})} /></div>
            <div className="widget-config-field"><label>{t.onLabel}</label><input type="text" value={_gcs("onLabel","ON")} onChange={e=>_uc({onLabel:e.target.value})} /></div>
            <div className="widget-config-field"><label>{t.offLabel}</label><input type="text" value={_gcs("offLabel","OFF")} onChange={e=>_uc({offLabel:e.target.value})} /></div>
            <div className="widget-config-field"><label>{t.activeColor}</label><input type="color" value={_gcs("onColor","#16a34a")} onChange={e=>_uc({onColor:e.target.value})} /></div>
            <div className="widget-config-field"><label>{t.inactiveColor}</label><input type="color" value={_gcs("offColor","#6b7280")} onChange={e=>_uc({offColor:e.target.value})} /></div>
            <div className="widget-config-field"><label>{t.blinkOnStale}</label><input type="checkbox" checked={_gcb("blinkOnStale",true)} onChange={e=>_uc({blinkOnStale:e.target.checked})} /></div>
          </div>
        </div>)}
        {/* ── Raw Text Settings ── */}
        {widget.type === "raw_text" && (<div className="inspector-section"><div className="inspector-section-title">{t.rawTextSettings}</div>
          <div className="widget-config-grid">
            <div className="widget-config-field"><label>{t.monospace}</label><input type="checkbox" checked={_gcb("monospace",true)} onChange={e=>_uc({monospace:e.target.checked})} /></div>
            <div className="widget-config-field"><label>{t.timestamp || "Timestamp"}</label><input type="checkbox" checked={_gcb("showTimestamp",false)} onChange={e=>_uc({showTimestamp:e.target.checked})} /></div>
            <div className="widget-config-field"><label>{t.maxLines}</label><input type="number" value={_gcn("maxLines",100)} onChange={e=>{const v=parseInt(e.target.value);if(Number.isFinite(v))_uc({maxLines:Math.max(1,Math.min(10000,v))});}} min={1} max={10000} /></div>
            <div className="widget-config-field"><label>{t.wrap}</label><input type="checkbox" checked={_gcb("wrap",true)} onChange={e=>_uc({wrap:e.target.checked})} /></div>
          </div>
        </div>)}
        {/* Advanced JSON */}
        <details className="inspector-section" style={{marginTop:6}}><summary className="inspector-section-title" style={{cursor:"pointer"}}>{t.advanced} JSON</summary>
          <textarea className="widget-config-textarea" rows={3} value={JSON.stringify(widget.config, null, 2)} onChange={e => { try { onUpdateDashboardWidget(widget.id, { config: JSON.parse(e.target.value) }); } catch(e) { /* show error */ } }} style={{marginTop:4}} />
        </details>
        {/* Actions */}
        <div style={{ display: "flex", gap: 6, padding: "8px 10px" }}>
          <button className="btn-sm btn-secondary" onClick={() => onDuplicateWidget(widget.id)}>{t.duplicateWidget}</button>
          <button className="btn-sm btn-danger" onClick={() => onDeleteWidget(widget.id)}>{t.deleteWidget}</button>
        </div>
      </div>
    </div>
  );
}
