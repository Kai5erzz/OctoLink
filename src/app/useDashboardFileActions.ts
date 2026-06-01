/**
 * Hook for dashboard file actions: new, save, save-as, open.
 * Extracted from src/App.tsx to reduce component size.
 */
import { open, save } from "@tauri-apps/plugin-dialog";
import { readTextFile, writeTextFile } from "./tauriApi";
import { createDefaultDashboard } from "./dashboardUtils";
import { sanitizeFileName } from "./workspaceUtils";
import type { DashboardCanvas } from "../types/dashboard";

export function useDashboardFileActions(deps: {
  language: "zh" | "en";
  currentDashboardPath: string | null;
  dashboardCanvasRef: React.MutableRefObject<DashboardCanvas>;
  setDashboardCanvas: React.Dispatch<React.SetStateAction<DashboardCanvas>>;
  setCurrentDashboardPath: React.Dispatch<React.SetStateAction<string | null>>;
  setDashboardDirty: React.Dispatch<React.SetStateAction<boolean>>;
  setSelectedWidgetId: React.Dispatch<React.SetStateAction<string | null>>;
  setSelectedWidgetIds: React.Dispatch<React.SetStateAction<string[]>>;
  setDashboardUndoStack: React.Dispatch<React.SetStateAction<DashboardCanvas[]>>;
  setDashboardRedoStack: React.Dispatch<React.SetStateAction<DashboardCanvas[]>>;
  setDashboardMode: React.Dispatch<React.SetStateAction<"classic" | "dashboard">>;
  setProfileMessage: React.Dispatch<React.SetStateAction<{ type: "info" | "error" | "success"; text: string } | null>>;
}) {
  const {
    language, currentDashboardPath,
    dashboardCanvasRef,
    setDashboardCanvas, setCurrentDashboardPath, setDashboardDirty,
    setSelectedWidgetId, setSelectedWidgetIds,
    setDashboardUndoStack, setDashboardRedoStack,
    setDashboardMode, setProfileMessage,
  } = deps;

  function newDashboard() {
    const next = createDefaultDashboard();
    setDashboardCanvas(next);
    setCurrentDashboardPath(null);
    setDashboardDirty(false);
    setSelectedWidgetId(null);
    setSelectedWidgetIds([]);
    setDashboardUndoStack([]);
    setDashboardRedoStack([]);
    setDashboardMode("dashboard");
  }

  async function saveDashboard() {
    try {
      const path = currentDashboardPath;
      if (!path) { await saveDashboardAs(); return; }
      const canvas = { ...dashboardCanvasRef.current, updatedAt: new Date().toISOString() };
      await writeTextFile(path, JSON.stringify(canvas, null, 2));
      setDashboardCanvas(canvas);
      setDashboardDirty(false);
      setProfileMessage({ type: "success", text: language === "zh" ? "仪表盘已保存" : "Dashboard saved" });
    } catch (e) { setProfileMessage({ type: "error", text: `${language === "zh" ? "保存失败" : "Save failed"}: ${String(e)}` }); }
  }

  async function saveDashboardAs() {
    try {
      const canvas = { ...dashboardCanvasRef.current, updatedAt: new Date().toISOString() };
      const defaultName = `${sanitizeFileName(canvas.name)}.octolink.dashboard.json`;
      const selectedPath = await save({ title: language === "zh" ? "仪表盘另存为" : "Save Dashboard As", defaultPath: defaultName, filters: [{ name: "OctoLink Dashboard", extensions: ["octolink.dashboard.json"] }] }) as string | null;
      if (!selectedPath) return;
      await writeTextFile(selectedPath, JSON.stringify(canvas, null, 2));
      setDashboardCanvas(canvas);
      setCurrentDashboardPath(selectedPath);
      setDashboardDirty(false);
      setProfileMessage({ type: "success", text: language === "zh" ? "仪表盘已保存" : "Dashboard saved" });
    } catch (e) { setProfileMessage({ type: "error", text: `${language === "zh" ? "保存失败" : "Save failed"}: ${String(e)}` }); }
  }

  async function openDashboard() {
    try {
      const selectedPath = await open({ title: language === "zh" ? "打开仪表盘" : "Open Dashboard", filters: [{ name: "OctoLink Dashboard", extensions: ["octolink.dashboard.json"] }] }) as string | null;
      if (!selectedPath) return;
      const contents = await readTextFile(selectedPath);
      const parsed = JSON.parse(contents);
      if (parsed.schemaVersion !== 1) { setProfileMessage({ type: "error", text: "Unsupported dashboard version" }); return; }
      setDashboardCanvas(parsed as DashboardCanvas);
      setCurrentDashboardPath(selectedPath);
      setDashboardDirty(false);
      setSelectedWidgetId(null); setSelectedWidgetIds([]);
      setDashboardUndoStack([]); setDashboardRedoStack([]);
      setDashboardMode("dashboard");
      setProfileMessage({ type: "success", text: language === "zh" ? "仪表盘已加载" : "Dashboard loaded" });
    } catch (e) { setProfileMessage({ type: "error", text: String(e) }); }
  }

  return { newDashboard, saveDashboard, saveDashboardAs, openDashboard };
}
