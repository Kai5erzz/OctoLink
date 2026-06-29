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

const TEMPLATES = ["uwTick", "ins_data.yaw", "ins_data.roll", "ins_data.pitch"];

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
    <div className="side-panel-stack variables-side-panel">
      <div className="side-action-row">
        <button className="btn-accent" onClick={onOpenVariablePicker}>{t.variablePicker}</button>
        <button className="btn-secondary" onClick={onOpenSymbolBrowser}>{t.symbolBrowser}</button>
      </div>

      <section className="side-section-flat">
        <div className="side-section-rule"><span>// {t.quickTemplates}</span></div>
        <div className="template-chips">
          {TEMPLATES.map((tpl) => {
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
                <span>+</span>{tpl}
              </span>
            );
          })}
        </div>
      </section>

      {recentAddedExpressions.length > 0 && (
        <section className="side-section-flat">
          <div className="side-section-rule"><span>// {t.recentAdded}</span></div>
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
        </section>
      )}
    </div>
  );
}
