import type { WatchVariable } from "../../types";
import type { I18nDict } from "../../app/i18n";

type DragSource = "watch" | "symbol" | "recent" | "quickTemplate" | "manual" | "stream";

export interface VariablesTabPanelProps {
  t: I18nDict;
  language: string;
  recentAddedExpressions: string[];
  onOpenVariablePicker: () => void;
  onOpenSymbolBrowser: () => void;
  onInferValueType: (expr: string) => WatchVariable["value_type"];
  onMakeDragPayload: (p: { expression: string; valueType?: WatchVariable["value_type"]; source: DragSource; label: string }) => string;
  onAddWatchFromTemplate: (expression: string, valueType: WatchVariable["value_type"]) => void;
}

export function VariablesTabPanel({
  t,
  recentAddedExpressions,
  onOpenVariablePicker,
  onOpenSymbolBrowser,
  onInferValueType,
  onMakeDragPayload,
  onAddWatchFromTemplate,
}: VariablesTabPanelProps) {
  return (
    <div className="panel variables-panel-compact">
      <div className="variables-panel-section">
        <div className="panel-row">
          <button className="btn-sm btn-accent" style={{ flex: 1 }} onClick={onOpenVariablePicker}>
            {t.variablePicker}
          </button>
        </div>
        <div className="panel-row">
          <button className="btn-sm btn-secondary" style={{ flex: 1 }} onClick={onOpenSymbolBrowser}>
            {t.symbolBrowser}
          </button>
        </div>
      </div>
      {recentAddedExpressions.length > 0 && (
        <div className="variables-panel-section">
          <span className="variables-section-label">{t.recentAdded}</span>
          <div className="template-chips">
            {recentAddedExpressions.slice(0, 8).map((e) => (
              <span
                key={e}
                className="recent-expression-chip expression-draggable"
                title={e}
                draggable
                onDragStart={(ev) => {
                  const p = onMakeDragPayload({ expression: e, valueType: onInferValueType(e), source: "recent", label: e });
                  ev.dataTransfer.setData("application/octolink-expression", p);
                  ev.dataTransfer.setData("text/plain", e);
                  ev.dataTransfer.effectAllowed = "copy";
                }}
              >
                {e}
              </span>
            ))}
          </div>
        </div>
      )}
      <div className="variables-panel-section">
        <span className="variables-section-label">{t.quickTemplates}</span>
        <div className="template-chips">
          {["uwTick", "ins_data.yaw", "ins_data.roll", "ins_data.pitch"].map((tpl) => {
            const vt = (tpl.includes("yaw") || tpl.includes("roll") || tpl.includes("pitch") ? "float" : "u32") as WatchVariable["value_type"];
            return (
              <span
                key={tpl}
                className="template-chip expression-draggable"
                draggable
                onDragStart={(ev) => {
                  const p = onMakeDragPayload({ expression: tpl, valueType: vt, source: "quickTemplate", label: tpl });
                  ev.dataTransfer.setData("application/octolink-expression", p);
                  ev.dataTransfer.setData("text/plain", tpl);
                  ev.dataTransfer.effectAllowed = "copy";
                }}
                onClick={() => onAddWatchFromTemplate(tpl, vt)}
              >
                {tpl}
              </span>
            );
          })}
        </div>
      </div>
    </div>
  );
}
