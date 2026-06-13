import { useState, type PointerEvent } from "react";
import type { WatchVariable } from "../../types/gdb";
import type { StreamVariable } from "../../types/serial";
import type { DashboardWidgetType } from "../../types/dashboard";
import { ExpressionDragSource } from "../dashboard/WidgetPalette";

type DataSourceFilter = "all" | "gdb" | "stream";

interface DataSourceItem {
  id: string;
  source: "gdb" | "stream";
  expression: string;
  name: string;
  displayName: string;
  valueType: string;
  displayValue: string;
  status: string;
  sampleCount: number;
  shape?: number[];
  unit?: string;
}

interface I18nDict {
  dataSources: string;
  allSources: string;
  gdbSource: string;
  streamSource: string;
  sourceName: string;
  noDataSources: string;
  rename: string;
  bind: string;
  createCard: string;
  createPlot: string;
  selectWidgetFirst: string;
}

export interface DataSourcePanelProps {
  watchVars: WatchVariable[];
  streamVariables: Record<string, StreamVariable>;
  t: I18nDict;
  selectedWidgetId: string | null;
  onBindToWidget: (expression: string, valueType: WatchVariable["value_type"], source: "stream" | "watch", label: string, shape?: number[]) => void;
  onCreateWidget: (type: DashboardWidgetType, expression: string, valueType: WatchVariable["value_type"], source: "stream" | "watch", label: string, shape?: number[]) => void;
  onSetProfileMessage: (msg: { type: "info" | "error" | "success"; text: string }) => void;
  onBeginDrag: (e: PointerEvent, payload: { expression: string; valueType?: WatchVariable["value_type"]; source: string; label: string; typeName?: string | null; shape?: number[] }) => void;
  onRenameStreamVariable: (key: string, patch: { displayName?: string; unit?: string }) => void;
}

export function DataSourcePanel({
  watchVars,
  streamVariables,
  t,
  selectedWidgetId,
  onBindToWidget,
  onCreateWidget,
  onSetProfileMessage,
  onBeginDrag,
  onRenameStreamVariable,
}: DataSourcePanelProps) {
  const [dataSourceFilter, setDataSourceFilter] = useState<DataSourceFilter>("all");
  const [dataSourceSearch, setDataSourceSearch] = useState("");
  const [editingStreamNameKey, setEditingStreamNameKey] = useState<string | null>(null);

  const items: DataSourceItem[] = [];
  if (dataSourceFilter !== "stream") {
    watchVars.forEach((v) => {
      const status = v.stale ? "stale" : v.error ? "error" : v.value != null ? "ok" : "no_data";
      items.push({
        id: `gdb:${v.id}`,
        source: "gdb",
        expression: v.expression,
        name: v.expression,
        displayName: v.expression,
        valueType: v.value_type,
        displayValue: v.value ?? "-",
        status,
        sampleCount: v.success_count,
      });
    });
  }
  if (dataSourceFilter !== "gdb") {
    Object.values(streamVariables).forEach((sv) => {
      items.push({
        id: `stream:${sv.key}`,
        source: "stream",
        expression: sv.key,
        name: sv.name,
        displayName: sv.displayName ?? sv.name,
        valueType: sv.valueType,
        displayValue: sv.lastDisplayValue ?? "-",
        status: sv.lastUpdateMs ? "ok" : "no_data",
        sampleCount: sv.sampleCount,
        shape: sv.shape,
        unit: sv.unit,
      });
    });
  }

  const query = dataSourceSearch.toLowerCase();
  const filtered = query
    ? items.filter((i) =>
        i.name.toLowerCase().includes(query) ||
        i.displayName.toLowerCase().includes(query) ||
        i.expression.toLowerCase().includes(query) ||
        (i.unit ?? "").toLowerCase().includes(query)
      )
    : items;

  const copyForAgent = (item: DataSourceItem) => {
    const text = item.source === "stream" ? item.displayName || item.expression : item.expression;
    void navigator.clipboard.writeText(text).catch(() => {});
  };

  return (
    <div className="panel" style={{ marginBottom: 4 }}>
      <h3 className="panel-title">{t.dataSources}</h3>
      <div style={{ display: "flex", gap: 4, marginBottom: 6 }}>
        {(["all", "gdb", "stream"] as DataSourceFilter[]).map((f) => (
          <button key={f} className={`serial-small-button${dataSourceFilter === f ? " btn-accent" : ""}`} onClick={() => setDataSourceFilter(f)}>
            {f === "all" ? t.allSources : f === "gdb" ? t.gdbSource : t.streamSource}
          </button>
        ))}
      </div>
      <input
        type="text"
        className="serial-control"
        style={{ width: "100%", height: 30, marginBottom: 6, fontSize: 12 }}
        placeholder={`${t.sourceName}...`}
        value={dataSourceSearch}
        onChange={(e) => setDataSourceSearch(e.target.value)}
      />
      <div style={{ maxHeight: 300, overflowY: "auto", display: "flex", flexDirection: "column", gap: 4 }}>
        {filtered.length === 0 ? (
          <div style={{ fontSize: 12, color: "var(--muted)", padding: "8px 0" }}>{t.noDataSources}</div>
        ) : (
          filtered.map((item) => (
            <div key={item.id} className="stream-variable-item" style={{ padding: "6px 8px" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <span className={`serial-terminal-badge ${item.source === "stream" ? "tx" : "rx"}`} style={{ fontSize: 9, minWidth: 28 }}>
                  {item.source === "stream" ? "STR" : "GDB"}
                </span>
                {item.source === "stream" && editingStreamNameKey === item.expression ? (
                  <input
                    type="text"
                    className="serial-control"
                    style={{ height: 22, fontSize: 12, flex: 1 }}
                    defaultValue={item.displayName}
                    autoFocus
                    onBlur={(e) => {
                      onRenameStreamVariable(item.expression, { displayName: e.target.value });
                      setEditingStreamNameKey(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        onRenameStreamVariable(item.expression, { displayName: (e.target as HTMLInputElement).value });
                        setEditingStreamNameKey(null);
                      }
                    }}
                  />
                ) : (
                  <span
                    className="stream-variable-name"
                    style={{ flex: 1, cursor: item.source === "stream" ? "pointer" : "default" }}
                    onClick={() => item.source === "stream" && setEditingStreamNameKey(item.expression)}
                    title={item.source === "stream" ? t.rename : item.expression}
                  >
                    {item.displayName}
                  </span>
                )}
                <span className={`badge ${item.status === "ok" ? "badge-ok" : item.status === "stale" ? "badge-stale" : "badge-neutral"}`} style={{ fontSize: 10 }}>
                  {item.status === "ok" ? "OK" : item.status === "stale" ? "STALE" : item.status === "error" ? "ERR" : "-"}
                </span>
              </div>

              <div style={{ fontSize: 12, color: "var(--accent)", fontFamily: "monospace", marginTop: 2 }}>{item.displayValue}</div>

              {item.source === "stream" && (
                <>
                  <div className="stream-binding-meta" style={{ marginTop: 4 }}>
                    <span title={item.expression}>{item.expression}</span>
                    {item.unit && <span>{item.unit}</span>}
                    {item.shape && item.shape.length > 0 && <span>{item.shape.join("x")}</span>}
                  </div>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 72px", gap: 4, marginTop: 5 }}>
                    <input
                      className="serial-control"
                      style={{ height: 24, fontSize: 11 }}
                      value={item.displayName}
                      onChange={(e) => onRenameStreamVariable(item.expression, { displayName: e.target.value })}
                      placeholder="semantic name"
                    />
                    <input
                      className="serial-control"
                      style={{ height: 24, fontSize: 11 }}
                      value={item.unit ?? ""}
                      onChange={(e) => onRenameStreamVariable(item.expression, { unit: e.target.value })}
                      placeholder="unit"
                    />
                  </div>
                </>
              )}

              <div style={{ display: "flex", gap: 4, marginTop: 4 }}>
                <ExpressionDragSource
                  expression={item.expression}
                  valueType={item.valueType as WatchVariable["value_type"]}
                  source={item.source === "stream" ? "stream" : "watch"}
                  label={item.displayName}
                  shape={item.shape}
                  className=""
                  onClick={() => {
                    if (selectedWidgetId) onBindToWidget(item.expression, item.valueType as WatchVariable["value_type"], item.source === "stream" ? "stream" : "watch", item.displayName, item.shape);
                    else onSetProfileMessage({ type: "info", text: t.selectWidgetFirst });
                  }}
                  onBeginDrag={onBeginDrag}
                >
                  <button className="serial-small-button" style={{ height: 22, fontSize: 10, padding: "0 6px" }}>{t.bind}</button>
                </ExpressionDragSource>
                <button className="serial-small-button" style={{ height: 22, fontSize: 10, padding: "0 6px", background: "var(--accent)", color: "#fff", borderColor: "var(--accent)" }} onClick={() => onCreateWidget("numeric_card", item.expression, item.valueType as WatchVariable["value_type"], item.source === "stream" ? "stream" : "watch", item.displayName, item.shape)}>
                  {t.createCard}
                </button>
                <button className="serial-small-button" style={{ height: 22, fontSize: 10, padding: "0 6px", background: "var(--accent)", color: "#fff", borderColor: "var(--accent)" }} onClick={() => onCreateWidget("live_plot", item.expression, item.valueType as WatchVariable["value_type"], item.source === "stream" ? "stream" : "watch", item.displayName, item.shape)}>
                  {t.createPlot}
                </button>
                <button className="serial-small-button" style={{ height: 22, fontSize: 10, padding: "0 6px" }} onClick={() => copyForAgent(item)}>
                  Agent
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
