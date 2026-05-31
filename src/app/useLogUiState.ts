import { useState, useEffect } from "react";
import type { LogTab } from "../types/serial";
import { coerceLeftTab } from "./workspaceUtils";
import type { LeftWorkbenchTab } from "./workspaceUtils";

export function useLogUiState() {
  // ── UI collapse state ───────────────────────────────────────────────────
  const [showLogs, setShowLogs] = useState(false);
  const [logTab, setLogTab] = useState<LogTab>("gdb");
  const [autoScrollLogs, setAutoScrollLogs] = useState(false);
  const [showVerboseLogs, setShowVerboseLogs] = useState(false);

  // ── Left Tab Rail ─────────────────────────────────────────────────────
  const [activeLeftTab, setActiveLeftTab] = useState<LeftWorkbenchTab>(() =>
    coerceLeftTab(localStorage.getItem("octolink.activeLeftTab")),
  );
  useEffect(() => {
    localStorage.setItem("octolink.activeLeftTab", activeLeftTab);
  }, [activeLeftTab]);

  return {
    showLogs, setShowLogs,
    logTab, setLogTab,
    autoScrollLogs, setAutoScrollLogs,
    showVerboseLogs, setShowVerboseLogs,
    activeLeftTab, setActiveLeftTab,
  };
}
