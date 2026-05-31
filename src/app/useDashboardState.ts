import { useState, useEffect } from "react";
import type { DashboardCanvas } from "../types/dashboard";
import { createDefaultDashboard } from "./dashboardUtils";

export function useDashboardState() {
  const [dashboardMode, setDashboardMode] = useState<"classic" | "dashboard">(() => {
    const saved = localStorage.getItem("octolink.dashboardMode");
    return saved === "classic" || saved === "dashboard" ? saved : "dashboard";
  });
  useEffect(() => { localStorage.setItem("octolink.dashboardMode", dashboardMode); }, [dashboardMode]);

  const [dashboardCanvas, setDashboardCanvas] = useState<DashboardCanvas>(() => createDefaultDashboard());
  const [selectedWidgetId, setSelectedWidgetId] = useState<string | null>(null);
  const [currentDashboardPath, setCurrentDashboardPath] = useState<string | null>(null);
  const [dashboardDirty, setDashboardDirty] = useState(false);

  return {
    dashboardMode, setDashboardMode,
    dashboardCanvas, setDashboardCanvas,
    selectedWidgetId, setSelectedWidgetId,
    currentDashboardPath, setCurrentDashboardPath,
    dashboardDirty, setDashboardDirty,
  };
}
