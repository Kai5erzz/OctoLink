import React from "react";
import type { DashboardWidgetType, DashboardCanvas } from "../../types";
import { WidgetCatalogPreview } from "./WidgetPalette";

export interface WidgetCatalogItem {
  type: DashboardWidgetType;
  titleKey: string;
  descKey: string;
  useCaseKey: string;
  defaultSize: { w: number; h: number };
  tags: string[];
  icon: string;
}

export const WIDGET_CATALOG: WidgetCatalogItem[] = [
  { type: "live_plot", titleKey: "livePlot", descKey: "widgetDescLivePlot", useCaseKey: "widgetUseCaseLivePlot", defaultSize: { w: 8, h: 8 }, tags: ["signal", "multi-channel"], icon: "📈" },
  { type: "numeric_card", titleKey: "numericCard", descKey: "widgetDescNumericCard", useCaseKey: "widgetUseCaseNumericCard", defaultSize: { w: 3, h: 3 }, tags: ["scalar"], icon: "🔢" },
  { type: "bitfield", titleKey: "bitfield", descKey: "widgetDescBitfield", useCaseKey: "widgetUseCaseBitfield", defaultSize: { w: 4, h: 4 }, tags: ["register"], icon: "🔲" },
  { type: "bar_array", titleKey: "barArray", descKey: "widgetDescBarArray", useCaseKey: "widgetUseCaseBarArray", defaultSize: { w: 4, h: 5 }, tags: ["array","scalar"], icon: "📊" },
  { type: "matrix", titleKey: "matrixHeatmap", descKey: "widgetDescMatrix", useCaseKey: "widgetUseCaseMatrix", defaultSize: { w: 5, h: 6 }, tags: ["array","image"], icon: "🧊" },
  { type: "status_led", titleKey: "statusLed", descKey: "widgetDescStatusLed", useCaseKey: "widgetUseCaseStatusLed", defaultSize: { w: 3, h: 3 }, tags: ["status"], icon: "💡" },
  { type: "variable_writer", titleKey: "variableWriter", descKey: "widgetDescVariableWriter", useCaseKey: "widgetUseCaseVariableWriter", defaultSize: { w: 4, h: 4 }, tags: ["write","gdb"], icon: "✍" },
  { type: "raw_text", titleKey: "rawText", descKey: "widgetDescRawText", useCaseKey: "widgetUseCaseRawText", defaultSize: { w: 4, h: 4 }, tags: ["text"], icon: "📝" },
];

interface WidgetGalleryPanelProps {
  language: string;
  t: Record<string, string>;
  paletteDrag: { type: DashboardWidgetType; active: boolean } | null;
  onBeginPalettePointerDrag: (e: React.PointerEvent, type: DashboardWidgetType) => void;
  onAddWidgetAt: (type: DashboardWidgetType) => void;
  dashboardMode: "dashboard" | "classic";
  onSetDashboardMode: (mode: "dashboard" | "classic") => void;
  currentDashboardPath: string | null;
  dashboardDirty: boolean;
  dashboardCanvas: DashboardCanvas;
  selectedWidgetId: string | null;
}

export function WidgetGalleryPanel({
  language,
  t,
  paletteDrag,
  onBeginPalettePointerDrag,
  onAddWidgetAt,
  dashboardMode,
  onSetDashboardMode,
  currentDashboardPath,
  dashboardDirty,
  dashboardCanvas,
  selectedWidgetId,
}: WidgetGalleryPanelProps) {
  return (
    <>
      <div className="panel"><h3 className="panel-title">{t.widgetGallery || "Widgets"}</h3>
        <p style={{fontSize:"0.75em",color:"var(--muted)",marginBottom:8}}>{t.widgetGalleryHint || (language==="zh"?"拖拽组件到画布":"Drag a component to the canvas")}</p>
        <div className="widget-catalog-grid">
          {WIDGET_CATALOG.map(item => {
            const tk = t as Record<string,string>;
            return (
              <div key={item.type} className={`widget-catalog-card${paletteDrag?.type === item.type && paletteDrag.active ? " dragging" : ""}`}
                draggable
                onDragStart={e => { e.dataTransfer.setData("application/octolink-widget-type", item.type); e.dataTransfer.setData("text/plain", item.type); e.dataTransfer.effectAllowed = "copy"; }}
                onPointerDown={(e) => onBeginPalettePointerDrag(e, item.type)}
                onDoubleClick={() => onAddWidgetAt(item.type)}
              >
                <div className="widget-catalog-preview">
                  <WidgetCatalogPreview type={item.type} />
                </div>
                <div className="widget-catalog-info">
                  <div className="widget-catalog-title">{tk[item.titleKey] || item.type}</div>
                  <div className="widget-catalog-desc">{tk[item.descKey] || ""}</div>
                  <div className="widget-catalog-meta">
                    <span className="widget-catalog-size">{item.defaultSize.w}×{item.defaultSize.h}</span>
                    {item.tags.map(tag => <span key={tag} className="widget-catalog-tag">{tag}</span>)}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
      <div className="panel"><h3 className="panel-title">{t.canvasTab}</h3>
        <div style={{marginBottom:8}}>
          <button className="btn-sm btn-secondary" onClick={()=>onSetDashboardMode(dashboardMode==="dashboard"?"classic":"dashboard")}>{dashboardMode==="dashboard"?(language==="zh"?"经典":"Classic"):(language==="zh"?"仪表盘":"Dashboard")}</button>
        </div>
        <div style={{fontSize:"0.72em",color:"var(--muted)",marginBottom:4}}>{currentDashboardPath ? (currentDashboardPath.split(/[\\/]/).pop() || currentDashboardPath) : (language==="zh"?"未保存":"Unsaved")}{dashboardDirty ? " *" : ""}</div>
        <div style={{fontSize:"0.72em",color:"var(--muted)",marginBottom:8}}>{dashboardCanvas.widgets.length} widgets · {dashboardCanvas.layout.cols}×{dashboardCanvas.layout.rowHeight}px</div>
        {selectedWidgetId && (()=>{const w=dashboardCanvas.widgets.find(x=>x.id===selectedWidgetId);if(!w)return null;return <div><h4 style={{fontSize:"0.82em",margin:"0 0 4px"}}>{w.title} <span className="dashboard-widget-type-badge">{w.type}</span></h4><div style={{fontSize:"0.72em",color:"var(--muted)"}}>Layout: x={w.layout.x} y={w.layout.y} w={w.layout.w} h={w.layout.h}</div></div>;})()}
        {!selectedWidgetId && <div style={{color:"var(--muted)",fontSize:"0.82em"}}>{t.selectWidgetHint}</div>}
      </div>
    </>
  );
}
