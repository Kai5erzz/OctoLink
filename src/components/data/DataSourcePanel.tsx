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
    <section className="right-dock-section data-source-panel">
      <div className="right-section-header">
        <h3>{t.dataSources}</h3>
        <div className="right-filter-tabs">
          {(["all", "gdb", "stream"] as DataSourceFilter[]).map((f) => (
            <button key={f} className={dataSourceFilter === f ? "active" : ""} onClick={() => setDataSourceFilter(f)}>
              {f === "all" ? t.allSources : f === "gdb" ? t.gdbSource : t.streamSource}
            </button>
          ))}
        </div>
      </div>

      <input
        type="text"
        className="right-search-input"
        placeholder={`${t.sourceName}...`}
        value={dataSourceSearch}
        onChange={(e) => setDataSourceSearch(e.target.value)}
      />

      <div className="data-source-list">
        {filtered.length === 0 ? (
          <div className="right-empty-state">{t.noDataSources}</div>
        ) : (
          filtered.map((item) => (
            <div key={item.id} className="data-source-card">
              <div className="data-source-card-top">
                <span className={`data-source-dot ${item.source}`} />
                {item.source === "stream" && editingStreamNameKey === item.expression ? (
                  <input
                    type="text"
                    className="data-source-name-input"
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
                  <button
                    className="data-source-name"
                    onClick={() => item.source === "stream" && setEditingStreamNameKey(item.expression)}
                    title={item.source === "stream" ? t.rename : item.expression}
                  >
                    {item.displayName}
                  </button>
                )}
                <span className={`data-source-status ${item.status}`}>{item.status === "ok" ? "OK" : item.status === "stale" ? "STALE" : item.status === "error" ? "ERR" : "-"}</span>
              </div>

              <div className="data-source-meta">
                <span>{item.source.toUpperCase()}</span>
                <span>{item.valueType}</span>
                <span>{item.sampleCount}</span>
                {item.unit && <span>{item.unit}</span>}
                {item.shape && item.shape.length > 0 && <span>{item.shape.join("x")}</span>}
                <strong>{item.displayValue}</strong>
              </div>

              <div className="data-source-bottom-row">
                {item.source === "stream" ? (
                  <div className="data-source-edit-row">
                    <input
                      value={item.unit ?? ""}
                      onChange={(e) => onRenameStreamVariable(item.expression, { unit: e.target.value })}
                      placeholder="unit"
                    />
                    <span title={item.expression}>{item.expression}</span>
                  </div>
                ) : (
                  <div className="data-source-expression" title={item.expression}>{item.expression}</div>
                )}

                <div className="data-source-actions">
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
                    <button>{t.bind}</button>
                  </ExpressionDragSource>
                  <button onClick={() => onCreateWidget("numeric_card", item.expression, item.valueType as WatchVariable["value_type"], item.source === "stream" ? "stream" : "watch", item.displayName, item.shape)}>
                    {t.createCard}
                  </button>
                  <button onClick={() => onCreateWidget("live_plot", item.expression, item.valueType as WatchVariable["value_type"], item.source === "stream" ? "stream" : "watch", item.displayName, item.shape)}>
                    {t.createPlot}
                  </button>
                  <button onClick={() => copyForAgent(item)}>Agent</button>
                </div>
              </div>
            </div>
          ))
        )}
      </div>
    </section>
  );
}
