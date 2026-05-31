import { useState, useEffect, useRef, useCallback } from "react";
import { DEFAULT_WORKSPACE_LAYOUT, LAYOUT_PRESETS } from "./workspaceUtils";
import type { WorkspaceLayout, LayoutPreset } from "./workspaceUtils";

export function useWorkspaceLayout() {
  const [workspaceLayout, setWorkspaceLayout] = useState<WorkspaceLayout>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("octolink.workspaceLayout") || "");
      if (saved && typeof saved.leftWidth === "number" && typeof saved.rightWidth === "number" && typeof saved.consoleHeight === "number") return saved;
    } catch {}
    return DEFAULT_WORKSPACE_LAYOUT;
  });
  const wsLayoutRef = useRef(workspaceLayout);
  useEffect(() => { wsLayoutRef.current = workspaceLayout; }, [workspaceLayout]);
  useEffect(() => {
    localStorage.setItem("octolink.workspaceLayout", JSON.stringify(workspaceLayout));
  }, [workspaceLayout]);
  function resetWorkspaceLayout() {
    setWorkspaceLayout(DEFAULT_WORKSPACE_LAYOUT);
    wsLayoutRef.current = DEFAULT_WORKSPACE_LAYOUT;
  }

  function applyLayoutPreset(preset: LayoutPreset) {
    const layout = LAYOUT_PRESETS[preset];
    if (layout) {
      setWorkspaceLayout(layout);
      wsLayoutRef.current = layout;
    }
  }

  const handleWsResizerDown = useCallback((target: "left" | "right" | "console") => (e: React.PointerEvent) => {
    const resizer = e.currentTarget as HTMLElement;
    resizer.setPointerCapture(e.pointerId);
    resizer.classList.add("active");
    document.body.classList.add("octolink-resizing");
    const startX = e.clientX;
    const startY = e.clientY;
    const startLayout = { ...wsLayoutRef.current };

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      const next = { ...wsLayoutRef.current };
      if (target === "left") {
        next.leftWidth = Math.max(240, Math.min(460, Math.round(startLayout.leftWidth + dx)));
      } else if (target === "right") {
        next.rightWidth = Math.max(260, Math.min(520, Math.round(startLayout.rightWidth - dx)));
      } else if (target === "console") {
        next.consoleHeight = Math.max(80, Math.min(360, Math.round(startLayout.consoleHeight - dy)));
      }
      wsLayoutRef.current = next;
      setWorkspaceLayout(next);
    };

    const onUp = () => {
      resizer.classList.remove("active");
      document.body.classList.remove("octolink-resizing");
      resizer.removeEventListener("pointermove", onMove);
      resizer.removeEventListener("pointerup", onUp);
      resizer.removeEventListener("pointercancel", onUp);
      localStorage.setItem("octolink.workspaceLayout", JSON.stringify(wsLayoutRef.current));
    };

    resizer.addEventListener("pointermove", onMove);
    resizer.addEventListener("pointerup", onUp);
    resizer.addEventListener("pointercancel", onUp);
  }, []);

  return {
    workspaceLayout,
    setWorkspaceLayout,
    wsLayoutRef,
    resetWorkspaceLayout,
    applyLayoutPreset,
    handleWsResizerDown,
  };
}
