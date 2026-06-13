import React, { useState } from "react";
import type {
  WatchVariable,
  GdbStatus,
  PlotChannelConfig,
  DashboardWidget,
} from "../../types";
import type { I18nDict } from "../../app/i18n";
import { ExpressionDragSource } from "../dashboard/WidgetPalette";

export type WatchGroupMode = "flat" | "prefix";
export type WatchWriteStatusMap = Record<string, { state: "writing" | "ok" | "error"; message: string }>;

export function WatchSidebarPanel({
  watchVars,
  selectedWatchId,
  watchFilter,
  watchGroupMode,
  watchWriteDrafts,
  watchWriteStatus,
  gdbStatus,
  language,
  chartVisibleIds,
  plotChannelConfig,
  dashboardWidgets,
  t,
  onSetSelectedWatchId,
  onSetWatchFilter,
  onSetWatchGroupMode,
  onSetWatchWriteDrafts,
  onUpdatePlotChannelConfig,
  onRemoveWatch,
  onBindToWidget,
  onCopyVariableName,
  onWriteWatchVariable,
  onBeginExpressionPointerDrag,
  onSetMultiWidgetSelection,
  onSetDashboardMode,
  onSetGroupPlotVisible,
  onClearAllValues,
}: {
  watchVars: WatchVariable[];
  selectedWatchId: string | null;
  watchFilter: string;
  watchGroupMode: WatchGroupMode;
  watchWriteDrafts: Record<string, string>;
  watchWriteStatus: WatchWriteStatusMap;
  gdbStatus: GdbStatus;
  language: "zh" | "en";
  chartVisibleIds: Record<string, boolean>;
  plotChannelConfig: Record<string, PlotChannelConfig>;
  dashboardWidgets: DashboardWidget[];
  t: I18nDict;
  onSetSelectedWatchId: (id: string | null) => void;
  onSetWatchFilter: (value: string) => void;
  onSetWatchGroupMode: (mode: WatchGroupMode) => void;
  onSetWatchWriteDrafts: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  onUpdatePlotChannelConfig: (id: string, patch: Partial<PlotChannelConfig>) => void;
  onRemoveWatch: (id: string) => void;
  onBindToWidget: (expression: string, valueType: WatchVariable["value_type"]) => void;
  onCopyVariableName: (expression: string) => void;
  onWriteWatchVariable: (v: WatchVariable) => void;
  onBeginExpressionPointerDrag: (e: React.PointerEvent, payload: { expression: string; valueType?: WatchVariable["value_type"]; source: string; label: string; typeName?: string | null; shape?: number[] }) => void;
  onSetMultiWidgetSelection: (ids: string[]) => void;
  onSetDashboardMode: (mode: "classic" | "dashboard") => void;
  onSetGroupPlotVisible: (vars: WatchVariable[], visible: boolean) => void;
  onClearAllValues: () => void;
}) {
  const [collapsedWatchGroups, setCollapsedWatchGroups] = useState<Record<string, boolean>>({});

  function getWatchGroupName(expr: string): string {
    if (expr.includes(".")) return expr.split(".")[0];
    const arrMatch = expr.match(/^(\w+\[\d+\])/);
    if (arrMatch) return arrMatch[1];
    return language === "zh" ? "全局" : "Global";
  }

  function getGroupedWatchVars(): Record<string, WatchVariable[]> | null {
    if (watchGroupMode === "flat") return null;
    const groups: Record<string, WatchVariable[]> = {};
    const filtered = watchVars.filter((v) => !watchFilter || v.expression.toLowerCase().includes(watchFilter.toLowerCase()));
    for (const v of filtered) {
      const g = getWatchGroupName(v.expression);
      if (!groups[g]) groups[g] = [];
      groups[g].push(v);
    }
    return groups;
  }

  function getWatchExpressionUsage(expression: string): DashboardWidget[] {
    return dashboardWidgets.filter((w) => w.bindings?.some((b) => b.expression === expression));
  }

  function renderWatchWriteControl(v: WatchVariable) {
    const status = watchWriteStatus[v.id];
    const isWriting = status?.state === "writing";
    return (
      <div className="watch-write-control" onClick={(e) => e.stopPropagation()}>
        <input
          className="watch-write-input"
          type="text"
          value={watchWriteDrafts[v.id] ?? ""}
          disabled={isWriting || !gdbStatus.running}
          placeholder={language === "zh" ? "写值" : "set"}
          title={language === "zh" ? "输入后按回车写入变量、回读校验并自动继续运行" : "Press Enter to write, read back, and resume"}
          onChange={(e) => onSetWatchWriteDrafts((prev) => ({ ...prev, [v.id]: e.target.value }))}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              onWriteWatchVariable(v);
            }
          }}
        />
        {status && (
          <span className={`watch-write-status ${status.state}`} title={status.message}>
            {status.state === "writing" ? "..." : status.state === "ok" ? "OK" : "ERR"}
          </span>
        )}
      </div>
    );
  }

  function renderWatchItem(v: WatchVariable, isGrouped: boolean) {
    const isPlotted = plotChannelConfig[v.id]?.visible ?? chartVisibleIds[v.id] === true;
    const statusBadge = v.stale ? "badge-stale" : v.last_update_ms == null ? "badge-neutral" : v.error ? "badge-missing" : "badge-ok";
    const statusLabel = v.stale ? "Stale" : v.last_update_ms == null ? "—" : v.error ? "ERR" : "OK";
    return (
      <div key={v.id} className={`watch-sidebar-item${isGrouped ? " watch-sidebar-item-grouped" : ""}${selectedWatchId === v.id ? " active" : ""}`} onClick={() => onSetSelectedWatchId(v.id)}>
        <div className="watch-sidebar-top">
          <input type="checkbox" checked={isPlotted} onClick={(e) => e.stopPropagation()} onChange={(e) => { onUpdatePlotChannelConfig(v.id, { visible: e.target.checked }); }} />
          <div className="watch-sidebar-main">
            <ExpressionDragSource expression={v.expression} valueType={v.value_type} source="watch" label={v.expression} className="watch-sidebar-expression-drag" onClick={() => onSetSelectedWatchId(v.id)} onBeginDrag={onBeginExpressionPointerDrag}>
              <span className="watch-sidebar-expr">{isGrouped && v.expression.includes(".") ? v.expression.split(".").slice(1).join(".") : v.expression}</span>
            </ExpressionDragSource>
          </div>
          <div className="watch-sidebar-actions">
            <button className="icon-action-button" onClick={(e) => { e.stopPropagation(); onCopyVariableName(v.expression); }} title={t.copy}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>
            </button>
            <button className="icon-danger-button" onClick={(e) => { e.stopPropagation(); onRemoveWatch(v.id); }}>&times;</button>
            {!isGrouped && (
              <button className="btn-sm btn-secondary" style={{ fontSize: "0.6em", height: 18, padding: "0 4px" }} onClick={(e) => { e.stopPropagation(); onBindToWidget(v.expression, v.value_type); }} title={t.bindToSelectedWidget || "Bind"}>Bind</button>
            )}
          </div>
        </div>
        <div className="watch-sidebar-bottom">
          <div className="watch-sidebar-meta">
            {v.value_type} · <span className={`badge ${statusBadge}`} style={{ fontSize: "0.85em" }}>{statusLabel}</span>
            {!isGrouped && <> · {v.success_count} {t.samples}</>}
            {(() => { const usage = getWatchExpressionUsage(v.expression); return usage.length > 0 ? <span className="watch-usage-badge" title={usage.map((w) => w.title).join("\n")} onClick={(e) => { e.stopPropagation(); onSetMultiWidgetSelection(usage.map((w) => w.id)); onSetDashboardMode("dashboard"); }}>{usage.length} widgets</span> : null; })()}
          </div>
          <div className="watch-sidebar-value">{v.value ?? "—"}</div>
          {renderWatchWriteControl(v)}
        </div>
      </div>
    );
  }

  const filteredVars = watchVars.filter((v) => !watchFilter || v.expression.toLowerCase().includes(watchFilter.toLowerCase()));
  const groups = getGroupedWatchVars();

  return (
    <div className="watch-sidebar-panel">
      <div className="panel-header">
        <h2>{t.watchVariables}</h2>
        <span style={{ fontSize: "0.75em", color: "var(--muted)" }}>
          {watchVars.filter((v) => chartVisibleIds[v.id] === true).length} {t.plotted}
        </span>
      </div>

      <div className="watch-sidebar-toolbar">
        <input
          type="text"
          className="watch-filter-input"
          placeholder={t.searchVariables}
          value={watchFilter}
          onChange={(e) => onSetWatchFilter(e.target.value)}
        />
        <div className="watch-bulk-actions">
          <select className="watch-group-select" value={watchGroupMode} onChange={(e) => onSetWatchGroupMode(e.target.value as WatchGroupMode)}>
            <option value="flat">{t.flat}</option>
            <option value="prefix">{t.prefix}</option>
          </select>
          <button className="btn-sm btn-secondary" onClick={() => onSetGroupPlotVisible(watchVars, true)} title={t.showAll}>{t.showAll}</button>
          <button className="btn-sm btn-secondary" onClick={() => onSetGroupPlotVisible(watchVars, false)} title={t.hideAll}>{t.hideAll}</button>
          <button className="btn-sm btn-secondary" onClick={onClearAllValues} title={t.clearValues}>{t.clearValues}</button>
        </div>
      </div>

      <div className="watch-sidebar-list">
        {watchVars.length === 0 && <p className="watch-hint" style={{ padding: "12px 16px" }}>{t.noWatchVariables}</p>}
        {watchGroupMode === "flat" ? (
          filteredVars.map((v) => renderWatchItem(v, false))
        ) : (
          groups ? Object.entries(groups).map(([groupName, vars]) => {
            const isCollapsed = collapsedWatchGroups[groupName] === true;
            return (
              <div key={groupName} className="watch-group">
                <div className="watch-group-header" onClick={() => setCollapsedWatchGroups((prev) => ({ ...prev, [groupName]: !prev[groupName] }))}>
                  <span className="watch-group-toggle">{isCollapsed ? "▸" : "▾"}</span>
                  <span className="watch-group-name">{groupName}</span>
                  <span className="watch-group-count">{vars.length}</span>
                  <div className="watch-group-actions" onClick={(e) => e.stopPropagation()}>
                    <button className="watch-group-action-button" onClick={(e) => { e.stopPropagation(); onSetGroupPlotVisible(vars, true); }}>{t.showGroup}</button>
                    <button className="watch-group-action-button" onClick={(e) => { e.stopPropagation(); onSetGroupPlotVisible(vars, false); }}>{t.hideGroup}</button>
                  </div>
                </div>
                {!isCollapsed && vars.map((v) => renderWatchItem(v, true))}
              </div>
            );
          }) : null
        )}
      </div>
    </div>
  );
}
