import type { AppLanguage } from "../settings/SettingsModal";
import type { DashboardCanvas, DashboardWidget } from "../../types/dashboard";

interface CanvasInfoPanelProps {
  language: AppLanguage;
  canvasTab: string;
  selectWidgetHint: string;
  dashboardMode: "classic" | "dashboard";
  onToggleDashboardMode: () => void;
  currentDashboardPath: string | null;
  dashboardDirty: boolean;
  dashboardCanvas: DashboardCanvas;
  selectedWidgetId: string | null;
}

export function CanvasInfoPanel({ language, canvasTab, selectWidgetHint, dashboardMode, onToggleDashboardMode, currentDashboardPath, dashboardDirty, dashboardCanvas, selectedWidgetId }: CanvasInfoPanelProps) {
  const selectedWidget: DashboardWidget | undefined = selectedWidgetId
    ? dashboardCanvas.widgets.find((x) => x.id === selectedWidgetId)
    : undefined;

  return (
    <div className="panel"><h3 className="panel-title">{canvasTab}</h3>
      <div style={{ marginBottom: 8 }}>
        <button className="btn-sm btn-secondary" onClick={onToggleDashboardMode}>
          {dashboardMode === "dashboard" ? (language === "zh" ? "经典" : "Classic") : (language === "zh" ? "仪表盘" : "Dashboard")}
        </button>
      </div>
      <div style={{ fontSize: "0.72em", color: "var(--muted)", marginBottom: 4 }}>
        {currentDashboardPath ? (currentDashboardPath.split(/[\\/]/).pop() || currentDashboardPath) : (language === "zh" ? "未保存" : "Unsaved")}{dashboardDirty ? " *" : ""}
      </div>
      <div style={{ fontSize: "0.72em", color: "var(--muted)", marginBottom: 8 }}>
        {dashboardCanvas.widgets.length} widgets · {dashboardCanvas.layout.cols}×{dashboardCanvas.layout.rowHeight}px
      </div>
      {selectedWidget && (
        <div>
          <h4 style={{ fontSize: "0.82em", margin: "0 0 4px" }}>
            {selectedWidget.title} <span className="dashboard-widget-type-badge">{selectedWidget.type}</span>
          </h4>
          <div style={{ fontSize: "0.72em", color: "var(--muted)" }}>
            Layout: x={selectedWidget.layout.x} y={selectedWidget.layout.y} w={selectedWidget.layout.w} h={selectedWidget.layout.h}
          </div>
        </div>
      )}
      {!selectedWidgetId && <div style={{ color: "var(--muted)", fontSize: "0.82em" }}>{selectWidgetHint}</div>}
    </div>
  );
}
