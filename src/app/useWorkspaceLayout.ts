import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { DEFAULT_WORKSPACE_LAYOUT, LAYOUT_PRESETS } from "./workspaceUtils";
import type { WorkspaceLayout, LayoutPreset } from "./workspaceUtils";

const ACTIVITY_RAIL_WIDTH = 52;
const MIN_CENTER_WIDTH = 360;
const MIN_LEFT_WIDTH = 220;
const MAX_LEFT_WIDTH = 460;
const MIN_RIGHT_WIDTH = 300;
const MAX_RIGHT_WIDTH = 560;

function normalizeWorkspaceLayout(layout: WorkspaceLayout): WorkspaceLayout {
  return {
    leftWidth: Math.max(MIN_LEFT_WIDTH, Math.min(MAX_LEFT_WIDTH, Math.round(layout.leftWidth))),
    rightWidth: Math.max(MIN_RIGHT_WIDTH, Math.min(MAX_RIGHT_WIDTH, Math.round(layout.rightWidth))),
    consoleHeight: Math.max(80, Math.min(360, Math.round(layout.consoleHeight))),
  };
}

export function fitWorkspaceLayout(layout: WorkspaceLayout, viewportWidth: number): WorkspaceLayout {
  const next = normalizeWorkspaceLayout(layout);
  const minimumSideWidth = MIN_LEFT_WIDTH + MIN_RIGHT_WIDTH;
  const availableForSides = Math.max(
    minimumSideWidth,
    Math.floor(viewportWidth - ACTIVITY_RAIL_WIDTH - MIN_CENTER_WIDTH),
  );
  const currentSideWidth = next.leftWidth + next.rightWidth;
  if (currentSideWidth <= availableForSides) return next;

  let overflow = currentSideWidth - availableForSides;
  const leftRoom = next.leftWidth - MIN_LEFT_WIDTH;
  const rightRoom = next.rightWidth - MIN_RIGHT_WIDTH;
  const totalRoom = leftRoom + rightRoom;
  if (totalRoom > 0) {
    const leftReduction = Math.min(leftRoom, Math.round(overflow * (leftRoom / totalRoom)));
    next.leftWidth -= leftReduction;
    overflow -= leftReduction;
  }
  if (overflow > 0) {
    const rightReduction = Math.min(next.rightWidth - MIN_RIGHT_WIDTH, overflow);
    next.rightWidth -= rightReduction;
    overflow -= rightReduction;
  }
  if (overflow > 0) {
    next.leftWidth = Math.max(MIN_LEFT_WIDTH, next.leftWidth - overflow);
  }
  return next;
}

export function useWorkspaceLayout() {
  const [workspaceLayout, setWorkspaceLayout] = useState<WorkspaceLayout>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("octolink.workspaceLayout") || "");
      if (saved && typeof saved.leftWidth === "number" && typeof saved.rightWidth === "number" && typeof saved.consoleHeight === "number") {
        return normalizeWorkspaceLayout(saved);
      }
    } catch {}
    return DEFAULT_WORKSPACE_LAYOUT;
  });
  const [viewportWidth, setViewportWidth] = useState(() =>
    typeof window === "undefined" ? 1600 : window.innerWidth,
  );
  const wsLayoutRef = useRef(workspaceLayout);
  useEffect(() => { wsLayoutRef.current = workspaceLayout; }, [workspaceLayout]);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      localStorage.setItem("octolink.workspaceLayout", JSON.stringify(workspaceLayout));
    }, 250);
    return () => window.clearTimeout(timer);
  }, [workspaceLayout]);
  useEffect(() => {
    let frame: number | null = null;
    const onResize = () => {
      if (frame != null) return;
      frame = window.requestAnimationFrame(() => {
        frame = null;
        setViewportWidth(window.innerWidth);
      });
    };
    window.addEventListener("resize", onResize, { passive: true });
    return () => {
      window.removeEventListener("resize", onResize);
      if (frame != null) window.cancelAnimationFrame(frame);
    };
  }, []);
  const renderedWorkspaceLayout = useMemo(
    () => fitWorkspaceLayout(workspaceLayout, viewportWidth),
    [workspaceLayout, viewportWidth],
  );
  function resetWorkspaceLayout() {
    const layout = normalizeWorkspaceLayout(DEFAULT_WORKSPACE_LAYOUT);
    setWorkspaceLayout(layout);
    wsLayoutRef.current = layout;
  }

  function applyLayoutPreset(preset: LayoutPreset) {
    const layout = LAYOUT_PRESETS[preset] ? normalizeWorkspaceLayout(LAYOUT_PRESETS[preset]) : null;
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
    const startLayout = fitWorkspaceLayout(wsLayoutRef.current, window.innerWidth);
    let frame: number | null = null;
    let latestX = startX;
    let latestY = startY;

    const applyMove = () => {
      frame = null;
      const dx = latestX - startX;
      const dy = latestY - startY;
      const next = { ...startLayout };
      if (target === "left") {
        next.leftWidth = Math.max(MIN_LEFT_WIDTH, Math.min(MAX_LEFT_WIDTH, Math.round(startLayout.leftWidth + dx)));
      } else if (target === "right") {
        next.rightWidth = Math.max(MIN_RIGHT_WIDTH, Math.min(MAX_RIGHT_WIDTH, Math.round(startLayout.rightWidth - dx)));
      } else if (target === "console") {
        next.consoleHeight = Math.max(80, Math.min(360, Math.round(startLayout.consoleHeight - dy)));
      }
      const fitted = fitWorkspaceLayout(next, window.innerWidth);
      wsLayoutRef.current = fitted;
      setWorkspaceLayout(fitted);
    };

    const onMove = (ev: PointerEvent) => {
      latestX = ev.clientX;
      latestY = ev.clientY;
      if (frame == null) frame = window.requestAnimationFrame(applyMove);
    };

    const onUp = () => {
      if (frame != null) {
        window.cancelAnimationFrame(frame);
        applyMove();
      }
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
    renderedWorkspaceLayout,
    setWorkspaceLayout,
    wsLayoutRef,
    resetWorkspaceLayout,
    applyLayoutPreset,
    handleWsResizerDown,
  };
}
