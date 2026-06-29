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
  { type: "live_plot", titleKey: "livePlot", descKey: "widgetDescLivePlot", useCaseKey: "widgetUseCaseLivePlot", defaultSize: { w: 8, h: 8 }, tags: ["signal", "multi-channel"], icon: "P" },
  { type: "numeric_card", titleKey: "numericCard", descKey: "widgetDescNumericCard", useCaseKey: "widgetUseCaseNumericCard", defaultSize: { w: 3, h: 3 }, tags: ["scalar"], icon: "#" },
  { type: "bitfield", titleKey: "bitfield", descKey: "widgetDescBitfield", useCaseKey: "widgetUseCaseBitfield", defaultSize: { w: 4, h: 4 }, tags: ["register"], icon: "B" },
  { type: "bar_array", titleKey: "barArray", descKey: "widgetDescBarArray", useCaseKey: "widgetUseCaseBarArray", defaultSize: { w: 4, h: 5 }, tags: ["array", "scalar"], icon: "=" },
  { type: "matrix", titleKey: "matrixHeatmap", descKey: "widgetDescMatrix", useCaseKey: "widgetUseCaseMatrix", defaultSize: { w: 5, h: 6 }, tags: ["array", "image"], icon: "M" },
  { type: "status_led", titleKey: "statusLed", descKey: "widgetDescStatusLed", useCaseKey: "widgetUseCaseStatusLed", defaultSize: { w: 3, h: 3 }, tags: ["status"], icon: "L" },
  { type: "variable_writer", titleKey: "variableWriter", descKey: "widgetDescVariableWriter", useCaseKey: "widgetUseCaseVariableWriter", defaultSize: { w: 4, h: 4 }, tags: ["write", "gdb"], icon: "W" },
  { type: "raw_text", titleKey: "rawText", descKey: "widgetDescRawText", useCaseKey: "widgetUseCaseRawText", defaultSize: { w: 4, h: 4 }, tags: ["text"], icon: "T" },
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
  t,
  paletteDrag,
  onBeginPalettePointerDrag,
  onAddWidgetAt,
}: WidgetGalleryPanelProps) {
  return (
    <div className="widget-side-grid">
      {WIDGET_CATALOG.map((item) => {
        const tk = t as Record<string, string>;
        return (
          <div
            key={item.type}
            className={`widget-side-card${paletteDrag?.type === item.type && paletteDrag.active ? " dragging" : ""}`}
            draggable
            onDragStart={(e) => {
              e.dataTransfer.setData("application/octolink-widget-type", item.type);
              e.dataTransfer.setData("text/plain", item.type);
              e.dataTransfer.effectAllowed = "copy";
            }}
            onPointerDown={(e) => onBeginPalettePointerDrag(e, item.type)}
            onDoubleClick={() => onAddWidgetAt(item.type)}
          >
            <div className="widget-side-card-top">
              <span>{item.icon}</span>
              <small>{item.defaultSize.w}x{item.defaultSize.h}</small>
            </div>
            <strong>{tk[item.titleKey] || item.type}</strong>
            <em>{item.tags[0]}</em>
            <div className="widget-side-preview" aria-hidden="true">
              <WidgetCatalogPreview type={item.type} />
            </div>
          </div>
        );
      })}
    </div>
  );
}
