import { useState, useEffect, useRef } from "react";
import type { DisplayWatchItem, WatchVariable, WatchMode } from "../types/gdb";

export function useWatchState() {
  const [watchVars, setWatchVars] = useState<WatchVariable[]>([]);
  const [watchWriteDrafts, setWatchWriteDrafts] = useState<Record<string, string>>({});
  const [watchWriteStatus, setWatchWriteStatus] = useState<Record<string, { state: "writing" | "ok" | "error"; message: string }>>({});
  const [watchInput, setWatchInput] = useState("uwTick");
  const [valueType, setValueType] = useState<WatchVariable["value_type"] | "auto">("auto");
  const [watchRunning, setWatchRunning] = useState(false);
  const [watchInterval, setWatchInterval] = useState(500);
  const [watchError, setWatchError] = useState("");
  const [watchMode, setWatchMode] = useState<WatchMode>("gdb_display_poll");
  const [watchPollInfo, setWatchPollInfo] = useState<{
    targetBefore: string; targetAfter: string; resumed: boolean;
    warning: string | null; error: string | null; steps: string[];
  } | null>(null);
  const [lastPollStatus, setLastPollStatus] = useState("");
  const [lastPollElapsed, setLastPollElapsed] = useState<number | null>(null);
  const displayMapRef = useRef<DisplayWatchItem[]>([]);

  const [watchFilter, setWatchFilter] = useState("");

  const [recentWatchExpressions, setRecentWatchExpressions] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem("octolink.recentWatchExpressions") || "[]"); } catch { return []; }
  });
  useEffect(() => { localStorage.setItem("octolink.recentWatchExpressions", JSON.stringify(recentWatchExpressions)); }, [recentWatchExpressions]);

  const [selectedWatchId, setSelectedWatchId] = useState<string | null>(null);

  const [watchSessionId, setWatchSessionId] = useState(0);
  const watchSessionIdRef = useRef(0);

  return {
    watchVars, setWatchVars,
    watchWriteDrafts, setWatchWriteDrafts,
    watchWriteStatus, setWatchWriteStatus,
    watchInput, setWatchInput,
    valueType, setValueType,
    watchRunning, setWatchRunning,
    watchInterval, setWatchInterval,
    watchError, setWatchError,
    watchMode, setWatchMode,
    watchPollInfo, setWatchPollInfo,
    lastPollStatus, setLastPollStatus,
    lastPollElapsed, setLastPollElapsed,
    displayMapRef,
    watchFilter, setWatchFilter,
    recentWatchExpressions, setRecentWatchExpressions,
    selectedWatchId, setSelectedWatchId,
    watchSessionId, setWatchSessionId,
    watchSessionIdRef,
  };
}
