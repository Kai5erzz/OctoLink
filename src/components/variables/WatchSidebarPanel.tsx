import React, { useDeferredValue, useMemo, useState } from "react";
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
  const deferredFilter = useDeferredValue(watchFilter.trim().toLowerCase());

  function getWatchGroupName(expr: string): string {
    if (expr.includes(".")) return expr.split(".")[0];
    const arrMatch = expr.match(/^(\w+\[\d+\])/);
    if (arrMatch) return arrMatch[1];
    return language === "zh" ? "Global" : "Global";
  }

  const filteredVars = useMemo(
    () => watchVars.filter((v) => !deferredFilter || v.expression.toLowerCase().includes(deferredFilter)),
    [deferredFilter, watchVars],
  );
  const groups = useMemo(() => {
    if (watchGroupMode === "flat") return null;
    const next: Record<string, WatchVariable[]> = {};
    for (const watch of filteredVars) {
      const group = getWatchGroupName(watch.expression);
      if (!next[group]) next[group] = [];
      next[group].push(watch);
    }
    return next;
  }, [filteredVars, language, watchGroupMode]);
  const usageByExpression = useMemo(() => {
    const next = new Map<string, DashboardWidget[]>();
    for (const widget of dashboardWidgets) {
      for (const binding of widget.bindings ?? []) {
        const widgets = next.get(binding.expression);
        if (widgets) widgets.push(widget);
        else next.set(binding.expression, [widget]);
      }
    }
    return next;
  }, [dashboardWidgets]);

  function renderWriteControl(v: WatchVariable) {
    const status = watchWriteStatus[v.id];
    const isWriting = status?.state === "writing";
    return (
      <div className="watch-compact-write" onClick={(e) => e.stopPropagation()}>
        <input
          type="text"
          value={watchWriteDrafts[v.id] ?? ""}
          disabled={isWriting || !gdbStatus.running}
          placeholder={language === "zh" ? "write..." : "set..."}
          onChange={(e) => onSetWatchWriteDrafts((prev) => ({ ...prev, [v.id]: e.target.value }))}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              onWriteWatchVariable(v);
            }
          }}
        />
        <button disabled={isWriting || !gdbStatus.running} onClick={() => onWriteWatchVariable(v)}>
          {status?.state === "writing" ? "..." : language === "zh" ? "Write" : "Write"}
        </button>
      </div>
    );
  }

  function renderWatchItem(v: WatchVariable, isGrouped: boolean) {
    const isPlotted = plotChannelConfig[v.id]?.visible ?? chartVisibleIds[v.id] === true;
    const statusClass = v.stale ? "stale" : v.last_update_ms == null ? "no-data" : v.error ? "error" : "ok";
    const statusLabel = v.stale ? "stale" : v.last_update_ms == null ? "-" : v.error ? "err" : "ok";
    const usage = usageByExpression.get(v.expression) ?? [];
    const displayExpression = isGrouped && v.expression.includes(".") ? v.expression.split(".").slice(1).join(".") : v.expression;

    return (
      <div key={v.id} className={`watch-compact-item${selectedWatchId === v.id ? " active" : ""}`} onClick={() => onSetSelectedWatchId(v.id)}>
        <div className="watch-compact-main">
          <input
            type="checkbox"
            checked={isPlotted}
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => onUpdatePlotChannelConfig(v.id, { visible: e.target.checked })}
          />
          <ExpressionDragSource
            expression={v.expression}
            valueType={v.value_type}
            source="watch"
            label={v.expression}
            className="watch-sidebar-expression-drag"
            onClick={() => onSetSelectedWatchId(v.id)}
            onBeginDrag={onBeginExpressionPointerDrag}
          >
            <span className="watch-sidebar-expr">{displayExpression}</span>
          </ExpressionDragSource>
          <span className={`watch-compact-status ${statusClass}`}>{statusLabel}</span>
        </div>

        <div className="watch-compact-value-row">
          <span className="watch-sidebar-value">{v.value ?? "-"}</span>
          <span className="watch-sidebar-meta">
            {v.value_type} / {v.success_count} {t.samples}
          </span>
        </div>

        {renderWriteControl(v)}

        <div className="watch-compact-actions">
          <button onClick={(e) => { e.stopPropagation(); onBindToWidget(v.expression, v.value_type); }} title={t.bindToSelectedWidget || "Bind"}>Bind</button>
          <button onClick={(e) => { e.stopPropagation(); onCopyVariableName(v.expression); }} title={t.copy}>Copy</button>
          <button onClick={(e) => { e.stopPropagation(); onRemoveWatch(v.id); }} title="Remove">x</button>
          {usage.length > 0 && (
            <button
              className="watch-usage-badge"
              title={usage.map((w) => w.title).join("\n")}
              onClick={(e) => {
                e.stopPropagation();
                onSetMultiWidgetSelection(usage.map((w) => w.id));
                onSetDashboardMode("dashboard");
              }}
            >
              {usage.length} widgets
            </button>
          )}
        </div>
      </div>
    );
  }

  const plottedCount = useMemo(
    () => watchVars.filter((v) => plotChannelConfig[v.id]?.visible ?? chartVisibleIds[v.id] === true).length,
    [chartVisibleIds, plotChannelConfig, watchVars],
  );

  return (
    <section className="right-dock-section watch-sidebar-panel">
      <div className="right-section-header">
        <h3>{t.watchVariables}</h3>
        <span className="right-section-count">{plottedCount} {t.plotted}</span>
      </div>

      <div className="watch-sidebar-toolbar">
        <input
          type="text"
          className="watch-filter-input"
          placeholder={t.searchVariables}
          value={watchFilter}
          onChange={(e) => onSetWatchFilter(e.target.value)}
        />
        <select className="watch-group-select" value={watchGroupMode} onChange={(e) => onSetWatchGroupMode(e.target.value as WatchGroupMode)}>
          <option value="flat">{t.flat}</option>
          <option value="prefix">{t.prefix}</option>
        </select>
      </div>

      <div className="watch-bulk-actions">
        <button onClick={() => onSetGroupPlotVisible(watchVars, true)} title={t.showAll}>{t.showAll}</button>
        <button onClick={() => onSetGroupPlotVisible(watchVars, false)} title={t.hideAll}>{t.hideAll}</button>
        <button onClick={onClearAllValues} title={t.clearValues}>{t.clearValues}</button>
      </div>

      <div className="watch-sidebar-list">
        {watchVars.length === 0 && <p className="right-empty-state">{t.noWatchVariables}</p>}
        {watchGroupMode === "flat" ? (
          filteredVars.map((v) => renderWatchItem(v, false))
        ) : (
          groups ? Object.entries(groups).map(([groupName, vars]) => {
            const isCollapsed = collapsedWatchGroups[groupName] === true;
            return (
              <div key={groupName} className="watch-group">
                <div className="watch-group-header" onClick={() => setCollapsedWatchGroups((prev) => ({ ...prev, [groupName]: !prev[groupName] }))}>
                  <span className="watch-group-toggle">{isCollapsed ? ">" : "v"}</span>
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
    </section>
  );
}
