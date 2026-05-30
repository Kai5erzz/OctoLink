import type { DashboardCanvas } from "../../types";

interface DashboardContextMenuProps {
  language: string;
  t: Record<string, string>;
  contextMenu: { kind: "widget" | "selection" | "canvas"; x: number; y: number; widgetId?: string };
  selectedWidgetIds: string[];
  dashboardCanvas: DashboardCanvas;
  onClose: () => void;
  onDuplicateWidget: (id: string) => void;
  onDeleteWidget: (id: string) => void;
  onTidyArrange: () => void;
  onAlignSelected: (side: "left" | "top") => void;
  onEqualizeSelected: (axis: "both") => void;
  onDistributeSelected: (dir: "horizontal") => void;
  onDuplicateSelected: () => void;
  onDeleteSelected: () => void;
  onSelectAll: () => void;
  onTidyArrangeAll: () => void;
  onClearSelection: () => void;
  onSetMultiWidgetSelection: (ids: string[]) => void;
}

export function DashboardContextMenu({
  language,
  t,
  contextMenu: cm,
  selectedWidgetIds,
  dashboardCanvas,
  onClose,
  onDuplicateWidget,
  onDeleteWidget,
  onTidyArrange,
  onAlignSelected,
  onEqualizeSelected,
  onDistributeSelected,
  onDuplicateSelected,
  onDeleteSelected,
  onSelectAll,
  onTidyArrangeAll,
  onClearSelection,
  onSetMultiWidgetSelection,
}: DashboardContextMenuProps) {
  const menuX = Math.min(cm.x, window.innerWidth - 220);
  const menuY = Math.min(cm.y, window.innerHeight - 320);

  return (
    <div className="dashboard-context-menu-backdrop" onClick={onClose} onContextMenu={e => e.preventDefault()}>
      <div className="dashboard-context-menu" style={{ left: menuX, top: menuY }}>
        {cm.kind === "widget" && cm.widgetId && (<>
          <div className="dashboard-context-menu-title">{language==="zh"?"组件":"Widget"}</div>
          <button className="dashboard-context-menu-item" onClick={()=>{onClose();}}>{t.openInspector||"Open Inspector"}</button>
          <button className="dashboard-context-menu-item" onClick={()=>{onDuplicateWidget(cm.widgetId!);onClose();}}>{t.duplicateWidget}</button>
          <button className="dashboard-context-menu-item" onClick={()=>{navigator.clipboard.writeText(JSON.stringify(dashboardCanvas.widgets.find(w=>w.id===cm.widgetId),null,2));onClose();}}>{t.copyWidgetJson||"Copy JSON"}</button>
          <div className="dashboard-context-menu-divider" />
          <button className="dashboard-context-menu-item danger" onClick={()=>{onDeleteWidget(cm.widgetId!);onClose();}}>{t.deleteWidget||"Delete"}</button>
        </>)}
        {cm.kind === "selection" && (<>
          <div className="dashboard-context-menu-title">{selectedWidgetIds.length} {language==="zh"?"个组件":"widgets"}</div>
          <button className="dashboard-context-menu-item" onClick={()=>{onTidyArrange();onClose();}}>{t.tidyArrange||"Tidy Arrange"}</button>
          <button className="dashboard-context-menu-item" onClick={()=>{onAlignSelected("left");onClose();}}>{t.alignLeft||"Align Left"}</button>
          <button className="dashboard-context-menu-item" onClick={()=>{onAlignSelected("top");onClose();}}>{t.alignTop||"Align Top"}</button>
          <button className="dashboard-context-menu-item" onClick={()=>{onEqualizeSelected("both");onClose();}}>{t.equalizeBoth||"Equalize Size"}</button>
          <button className="dashboard-context-menu-item" onClick={()=>{onDistributeSelected("horizontal");onClose();}}>{t.distributeHorizontal||"Distribute H"}</button>
          <div className="dashboard-context-menu-divider" />
          <button className="dashboard-context-menu-item" onClick={()=>{onDuplicateSelected();onClose();}}>{t.duplicateSelectedWidgets||"Duplicate"}</button>
          <button className="dashboard-context-menu-item danger" onClick={()=>{onDeleteSelected();onClose();}}>{t.deleteSelectedWidgets||"Delete All"}</button>
        </>)}
        {cm.kind === "canvas" && (<>
          <div className="dashboard-context-menu-title">{language==="zh"?"画布":"Canvas"}</div>
          <button className="dashboard-context-menu-item" onClick={()=>{onSelectAll();onClose();}}>{t.selectAllWidgets||"Select All"}</button>
          <button className="dashboard-context-menu-item" onClick={()=>{onSetMultiWidgetSelection(dashboardCanvas.widgets.map(w=>w.id));onTidyArrangeAll();onClose();}}>{t.tidyArrangeAll||"Tidy All"}</button>
          <button className="dashboard-context-menu-item" onClick={()=>{onClearSelection();onClose();}}>{t.clearSelection||"Clear Selection"}</button>
        </>)}
      </div>
    </div>
  );
}
