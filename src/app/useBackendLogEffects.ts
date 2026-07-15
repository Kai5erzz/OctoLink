import { useEffect, useRef } from "react";
import type { OpenOcdStatus, OpenOcdLogEvent, GdbLogEvent } from "../types/gdb";
import { MAX_LOG_LINES, OCD_NOISE_PATTERNS } from "./constants";
import { safeListen, getOpenOcdStatus } from "./tauriApi";

export function useBackendLogEffects(opts: {
  showVerboseLogs: boolean;
  setOcdLogs: React.Dispatch<React.SetStateAction<string[]>>;
  setOcdStatus: React.Dispatch<React.SetStateAction<OpenOcdStatus>>;
  setGdbLogs: React.Dispatch<React.SetStateAction<string[]>>;
  ocdLogEndRef: React.RefObject<HTMLDivElement | null>;
  gdbLogEndRef: React.RefObject<HTMLDivElement | null>;
  autoScrollLogs: boolean;
}) {
  const {
    showVerboseLogs,
    setOcdLogs, setOcdStatus,
    setGdbLogs,
    ocdLogEndRef, gdbLogEndRef,
    autoScrollLogs,
  } = opts;

  useEffect(() => {
    const unlisten = safeListen<OpenOcdLogEvent>("openocd-log", (event) => {
      const { stream, line } = event.payload;
      if (!showVerboseLogs) {
        const lower = line.toLowerCase();
        if (OCD_NOISE_PATTERNS.some((p) => lower.includes(p))) return;
      }
      setOcdLogs((prev) => [...prev, `[${stream}] ${line}`].slice(-MAX_LOG_LINES));
    });
    return () => { unlisten.then((fn) => fn()); };
  }, [showVerboseLogs, setOcdLogs]);

  const lastOcdRefresh = useRef(0);
  useEffect(() => {
    const unlisten = safeListen("openocd-status-updated", () => {
      const now = Date.now();
      if (now - lastOcdRefresh.current < 500) return;
      lastOcdRefresh.current = now;
      getOpenOcdStatus().then(setOcdStatus).catch(() => {});
    });
    return () => { unlisten.then((fn) => fn()); };
  }, [setOcdStatus]);

  useEffect(() => {
    const unlisten = safeListen<GdbLogEvent[]>("gdb-log-batch", (event) => {
      const batch = event.payload;
      const entries = batch.map(({ stream, line }) => `[${stream}] ${line}`);
      setGdbLogs((prev) => [...prev, ...entries].slice(-MAX_LOG_LINES));
    });
    return () => { unlisten.then((fn) => fn()); };
  }, [setGdbLogs]);

  useEffect(() => {
    if (autoScrollLogs) ocdLogEndRef.current?.scrollIntoView({ behavior: "auto" });
  }, [autoScrollLogs, ocdLogEndRef]);

  useEffect(() => {
    if (autoScrollLogs) gdbLogEndRef.current?.scrollIntoView({ behavior: "auto" });
  }, [autoScrollLogs, gdbLogEndRef]);
}
