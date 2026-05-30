import { WidgetCatalogPreview } from "../dashboard/WidgetPalette";
import type { DashboardWidgetType } from "../../types";

interface ExpressionDragGhostProps {
  active: boolean;
  x: number;
  y: number;
  label: string;
}

export function ExpressionDragGhost({ active, x, y, label }: ExpressionDragGhostProps) {
  if (!active) return null;
  return (
    <div className="expression-drag-ghost" style={{ left: x + 12, top: y + 12 }}>
      {label}
    </div>
  );
}

interface PaletteDragGhostProps {
  active: boolean;
  x: number;
  y: number;
  type: DashboardWidgetType;
  title: string;
}

export function PaletteDragGhost({ active, x, y, type, title }: PaletteDragGhostProps) {
  if (!active) return null;
  return (
    <div className="widget-drag-ghost" style={{ left: x + 12, top: y + 12 }}>
      <div className="widget-drag-ghost-preview">
        <WidgetCatalogPreview type={type} />
      </div>
      <div className="widget-drag-ghost-title">{title}</div>
    </div>
  );
}
