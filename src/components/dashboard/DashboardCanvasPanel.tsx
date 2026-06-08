import type { RefObject } from "react";
import type {
  DashboardWidgetType,
  DashboardWidget,
  DashboardCanvas,
} from "../../types/dashboard";
import type { WatchVariable } from "../../types/gdb";
import type {
  WatchHistoryMap,
  PlotChannelConfig,
  PlotYScaleMode,
  PlotXMode,
  SessionMarker,
} from "../../types/plot";
import { renderDashboardWidget, type VariableWriterSubmit } from "./widgets";
import { WIDGET_CATALOG } from "./WidgetGalleryPanel";

export interface DashboardCanvasPanelProps {
  dashboardCanvas: DashboardCanvas;
  dashboardGridRef: RefObject<HTMLDivElement | null>;
  paletteDropPreview: { type: DashboardWidgetType; x: number; y: number; w: number; h: number } | null;
  draggingWidgetId: string | null;
  bindingDropTargetId: string | null;
  marqueeSelection: { startX: number; startY: number; currentX: number; currentY: number; active: boolean } | null;
  t: Record<string, string>;
  language: string;
  selectedWatchId: string | null;
  chartWindowSec: number;
  chartVersion: number;
  streamDataVersion: number;
  autoScaleY: boolean;
  chartYZoom: number;
  plotYScaleMode: PlotYScaleMode;
  plotXMode: PlotXMode;
  plotXZoom: number;
  sessionMarkers: SessionMarker[];
  dashboardRuntimeVars: WatchVariable[];
  dashboardRuntimeHistoryRef: RefObject<WatchHistoryMap>;
  dashboardRuntimeVisibleIds: Record<string, boolean>;
  dashboardRuntimePlotConfig: Record<string, PlotChannelConfig>;
  isPrimaryWidget: (id: string) => boolean;
  isWidgetSelected: (id: string) => boolean;
  getWidgetBindingSummary: (widget: DashboardWidget, vars: WatchVariable[]) => { status: string; label: string };
  beginCanvasMarquee: (e: React.PointerEvent) => void;
  onCanvasContext: (e: React.MouseEvent) => void;
  handleWidgetExpressionDragOver: (e: React.DragEvent, widgetId: string) => void;
  handleWidgetExpressionDrop: (e: React.DragEvent, widgetId: string) => void;
  handleCanvasExpressionDrop: (e: React.DragEvent) => void;
  clientPointToGrid: (clientX: number, clientY: number, type?: DashboardWidgetType) => { x: number; y: number };
  addWidgetAt: (type: DashboardWidgetType, at?: { x: number; y: number }) => void;
  beginWidgetMove: (e: React.PointerEvent, widget: DashboardWidget) => void;
  beginWidgetResize: (e: React.PointerEvent, widget: DashboardWidget) => void;
  setSingleWidgetSelection: (id: string) => void;
  toggleWidgetSelection: (id: string) => void;
  setBindingDropTargetId: (id: string | null) => void;
  onDashboardWidgetContext: (e: React.MouseEvent, widgetId: string) => void;
  onWidgetConfigPatch: (wid: string, patch: Record<string, unknown>) => void;
  onVariableWrite?: VariableWriterSubmit;
}

export function DashboardCanvasPanel(props: DashboardCanvasPanelProps) {
  const {
    dashboardCanvas,
    dashboardGridRef,
    paletteDropPreview,
    draggingWidgetId,
    bindingDropTargetId,
    marqueeSelection,
    t,
    language,
    selectedWatchId,
    chartWindowSec,
    chartVersion,
    streamDataVersion,
    autoScaleY,
    chartYZoom,
    plotYScaleMode,
    plotXMode,
    plotXZoom,
    sessionMarkers,
    dashboardRuntimeVars,
    dashboardRuntimeHistoryRef,
    dashboardRuntimeVisibleIds,
    dashboardRuntimePlotConfig,
    isPrimaryWidget,
    isWidgetSelected,
    getWidgetBindingSummary,
    beginCanvasMarquee,
    onCanvasContext,
    handleWidgetExpressionDragOver,
    handleWidgetExpressionDrop,
    handleCanvasExpressionDrop,
    clientPointToGrid,
    addWidgetAt,
    beginWidgetMove,
    beginWidgetResize,
    setSingleWidgetSelection,
    toggleWidgetSelection,
    setBindingDropTargetId,
    onDashboardWidgetContext,
    onWidgetConfigPatch,
    onVariableWrite,
  } = props;

  return (
    <div className="dashboard-canvas">
      <div className="dashboard-canvas-header">
        <h2>{t.dashboardCanvas}</h2>
        <span style={{ fontSize: "0.75em", color: "var(--muted)" }}>
          {dashboardCanvas.widgets.length} widgets
        </span>
      </div>
      <div
        className="dashboard-canvas-grid"
        ref={dashboardGridRef}
        style={{ gridAutoRows: dashboardCanvas.layout.rowHeight }}
        onPointerDown={beginCanvasMarquee}
        onContextMenu={onCanvasContext}
        onDragOver={(e) => {
          e.preventDefault();
          e.stopPropagation();
          e.dataTransfer.dropEffect = "copy";
        }}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          const rawWidget =
            e.dataTransfer.getData("application/octolink-widget-type") ||
            e.dataTransfer.getData("text/plain");
          const type = WIDGET_CATALOG.some((c) => c.type === rawWidget)
            ? (rawWidget as DashboardWidgetType)
            : null;
          if (type) {
            const pos = clientPointToGrid(e.clientX, e.clientY, type);
            addWidgetAt(type, pos);
            return;
          }
          const rawExpr = e.dataTransfer.getData(
            "application/octolink-expression"
          );
          if (rawExpr) {
            handleCanvasExpressionDrop(e);
          }
        }}
      >
        {paletteDropPreview && (
          <div
            className="dashboard-drop-preview"
            style={{
              gridColumn: `${paletteDropPreview.x + 1} / span ${paletteDropPreview.w}`,
              gridRow: `${paletteDropPreview.y + 1} / span ${paletteDropPreview.h}`,
            }}
          />
        )}
        {dashboardCanvas.widgets.map((widget) => (
          <div
            key={widget.id}
            data-dashboard-widget-id={widget.id}
            className={`dashboard-widget${
              isPrimaryWidget(widget.id) ? " primary-selected" : ""
            }${
              isWidgetSelected(widget.id) && !isPrimaryWidget(widget.id)
                ? " multi-selected"
                : ""
            }${draggingWidgetId === widget.id ? " dragging" : ""}${
              bindingDropTargetId === widget.id ? " binding-drop-target" : ""
            }`}
            style={{
              gridColumn: `${widget.layout.x + 1} / span ${widget.layout.w}`,
              gridRow: `${widget.layout.y + 1} / span ${widget.layout.h}`,
            }}
            onClick={(e) => {
              e.stopPropagation();
              if (e.ctrlKey || e.metaKey)
                toggleWidgetSelection(widget.id);
              else setSingleWidgetSelection(widget.id);
            }}
            onContextMenu={(e) => onDashboardWidgetContext(e, widget.id)}
            onDragOver={(e) =>
              handleWidgetExpressionDragOver(e, widget.id)
            }
            onDragLeave={() => setBindingDropTargetId(null)}
            onDrop={(e) => handleWidgetExpressionDrop(e, widget.id)}
          >
            <div
              className="dashboard-widget-header"
              onPointerDown={(e) => beginWidgetMove(e, widget)}
            >
              <span className="dashboard-widget-title">
                {widget.title}
              </span>
              {(() => {
                const s = getWidgetBindingSummary(
                  widget,
                  dashboardRuntimeVars
                );
                return (
                  <span
                    className={`widget-binding-status ${s.status}`}
                    title={s.label}
                  >
                    {s.label}
                  </span>
                );
              })()}
              <span className="dashboard-widget-type-badge">
                {widget.type}
              </span>
            </div>
            <div className="dashboard-widget-body">
              {renderDashboardWidget(
                widget,
                dashboardRuntimeVars,
                dashboardRuntimeHistoryRef,
                dashboardRuntimeVisibleIds,
                dashboardRuntimePlotConfig,
                chartWindowSec,
                chartVersion + streamDataVersion,
                autoScaleY,
                chartYZoom,
                plotYScaleMode,
                plotXMode,
                plotXZoom,
                selectedWatchId,
                language,
                sessionMarkers,
                onWidgetConfigPatch,
                onVariableWrite
              )}
            </div>
            <div
              className="dashboard-widget-resize-handle"
              onPointerDown={(e) => beginWidgetResize(e, widget)}
            />
          </div>
        ))}
        {dashboardCanvas.widgets.length === 0 && (
          <div
            style={{
              gridColumn: "1 / -1",
              padding: 40,
              textAlign: "center",
              color: "var(--muted)",
            }}
          >
            {t.noWidgetData}
          </div>
        )}
        {/* Marquee overlay */}
        {marqueeSelection?.active &&
          (() => {
            const r = {
              left: Math.min(
                marqueeSelection.startX,
                marqueeSelection.currentX
              ),
              top: Math.min(
                marqueeSelection.startY,
                marqueeSelection.currentY
              ),
              width: Math.abs(
                marqueeSelection.currentX - marqueeSelection.startX
              ),
              height: Math.abs(
                marqueeSelection.currentY - marqueeSelection.startY
              ),
            };
            return (
              <div
                className="dashboard-marquee"
                style={{
                  left: r.left,
                  top: r.top,
                  width: r.width,
                  height: r.height,
                }}
              />
            );
          })()}
      </div>
    </div>
  );
}
