import { useEffect } from "react";
import type { DashboardCanvas } from "../types/dashboard";

interface DashboardKeyboardShortcutsOpts {
  dashboardMode: "classic" | "dashboard";
  selectedWidgetIds: string[];
  dashboardCanvas: DashboardCanvas;
  dashboardUndoStack: unknown[];
  dashboardRedoStack: unknown[];
  saveWorkspace: () => void;
  undoCanvasChange: () => void;
  redoCanvasChange: () => void;
  copySelectedWidgets: () => void;
  pasteWidgets: () => void;
  duplicateSelectedWidgets: () => void;
  selectAllWidgets: () => void;
  deleteSelectedWidgets: () => void;
  commitUpdateWidgetLayout: (id: string, patch: { x?: number; y?: number }) => void;
}

export function useDashboardKeyboardShortcuts(opts: DashboardKeyboardShortcutsOpts) {
  const {
    dashboardMode, selectedWidgetIds, dashboardCanvas,
    dashboardUndoStack, dashboardRedoStack,
    saveWorkspace, undoCanvasChange, redoCanvasChange,
    copySelectedWidgets, pasteWidgets, duplicateSelectedWidgets,
    selectAllWidgets, deleteSelectedWidgets, commitUpdateWidgetLayout,
  } = opts;

  useEffect(() => {
    function isTyping(t: EventTarget | null): boolean {
      return !!(t as HTMLElement)?.closest("input,textarea,select,[contenteditable]");
    }
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target)) return;
      const ctrl = e.ctrlKey || e.metaKey;
      if (dashboardMode === "dashboard") {
        if (ctrl && e.key === "z" && !e.shiftKey) { e.preventDefault(); undoCanvasChange(); }
        else if ((ctrl && e.key === "y") || (ctrl && e.key === "z" && e.shiftKey)) { e.preventDefault(); redoCanvasChange(); }
        else if (ctrl && e.key === "c") { e.preventDefault(); copySelectedWidgets(); }
        else if (ctrl && e.key === "v") { e.preventDefault(); pasteWidgets(); }
        else if (ctrl && e.key === "s") { e.preventDefault(); saveWorkspace(); }
        else if (ctrl && e.key === "d") { e.preventDefault(); duplicateSelectedWidgets(); }
        else if (ctrl && e.key === "a") { e.preventDefault(); selectAllWidgets(); }
        else if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); deleteSelectedWidgets(); }
        else if (e.key === "ArrowLeft") { e.preventDefault(); dashboardCanvas.widgets.filter(w => selectedWidgetIds.includes(w.id)).forEach(w => commitUpdateWidgetLayout(w.id, { x: w.layout.x - (e.shiftKey ? 4 : 1) })); }
        else if (e.key === "ArrowRight") { e.preventDefault(); dashboardCanvas.widgets.filter(w => selectedWidgetIds.includes(w.id)).forEach(w => commitUpdateWidgetLayout(w.id, { x: w.layout.x + (e.shiftKey ? 4 : 1) })); }
        else if (e.key === "ArrowUp") { e.preventDefault(); dashboardCanvas.widgets.filter(w => selectedWidgetIds.includes(w.id)).forEach(w => commitUpdateWidgetLayout(w.id, { y: w.layout.y - (e.shiftKey ? 4 : 1) })); }
        else if (e.key === "ArrowDown") { e.preventDefault(); dashboardCanvas.widgets.filter(w => selectedWidgetIds.includes(w.id)).forEach(w => commitUpdateWidgetLayout(w.id, { y: w.layout.y + (e.shiftKey ? 4 : 1) })); }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dashboardMode, selectedWidgetIds, dashboardCanvas, dashboardUndoStack, dashboardRedoStack,
      saveWorkspace, undoCanvasChange, redoCanvasChange, copySelectedWidgets, pasteWidgets,
      duplicateSelectedWidgets, selectAllWidgets, deleteSelectedWidgets, commitUpdateWidgetLayout]);
}
