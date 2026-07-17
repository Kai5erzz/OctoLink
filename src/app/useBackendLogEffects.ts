import { useEffect, useRef } from "react";
import type { OpenOcdStatus, OpenOcdLogEvent, GdbLogEvent } from "../types/gdb";
import { MAX_LOG_LINES, OCD_NOISE_PATTERNS } from "./constants";
import { safeListen, getOpenOcdStatus } from "./tauriApi";

const LOG_UI_FLUSH_MS = 50;
const MAX_PENDING_LOG_LINES = MAX_LOG_LINES * 2;

function appendCappedLogs(previous: string[], entries: string[]): string[] {
  if (entries.length === 0) return previous;
  const keepPrevious = Math.max(0, MAX_LOG_LINES - entries.length);
  return previous.slice(-keepPrevious).concat(entries.slice(-MAX_LOG_LINES));
}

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
    let pending: string[] = [];
    let flushTimer: number | null = null;
    const flush = () => {
      flushTimer = null;
      if (pending.length === 0) return;
      const batch = pending;
      pending = [];
      setOcdLogs((prev) => appendCappedLogs(prev, batch));
    };
    const scheduleFlush = () => {
      if (flushTimer != null) return;
      flushTimer = window.setTimeout(flush, LOG_UI_FLUSH_MS);
    };
    const unlisten = safeListen<OpenOcdLogEvent>("openocd-log", (event) => {
      const { stream, line } = event.payload;
      if (!showVerboseLogs) {
        const lower = line.toLowerCase();
        if (OCD_NOISE_PATTERNS.some((p) => lower.includes(p))) return;
      }
      pending.push(`[${stream}] ${line}`);
      if (pending.length > MAX_PENDING_LOG_LINES) {
        pending = pending.slice(-MAX_PENDING_LOG_LINES);
      }
      scheduleFlush();
    });
    return () => {
      if (flushTimer != null) window.clearTimeout(flushTimer);
      pending = [];
      unlisten.then((fn) => fn());
    };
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
    let pending: string[] = [];
    let flushTimer: number | null = null;
    const flush = () => {
      flushTimer = null;
      if (pending.length === 0) return;
      const batch = pending;
      pending = [];
      setGdbLogs((prev) => appendCappedLogs(prev, batch));
    };
    const unlisten = safeListen<GdbLogEvent[]>("gdb-log-batch", (event) => {
      const batch = event.payload;
      pending.push(...batch.map(({ stream, line }) => `[${stream}] ${line}`));
      if (pending.length > MAX_PENDING_LOG_LINES) {
        pending = pending.slice(-MAX_PENDING_LOG_LINES);
      }
      if (flushTimer == null) flushTimer = window.setTimeout(flush, LOG_UI_FLUSH_MS);
    });
    return () => {
      if (flushTimer != null) window.clearTimeout(flushTimer);
      pending = [];
      unlisten.then((fn) => fn());
    };
  }, [setGdbLogs]);

  useEffect(() => {
    if (autoScrollLogs) ocdLogEndRef.current?.scrollIntoView({ behavior: "auto" });
  }, [autoScrollLogs, ocdLogEndRef]);

  useEffect(() => {
    if (autoScrollLogs) gdbLogEndRef.current?.scrollIntoView({ behavior: "auto" });
  }, [autoScrollLogs, gdbLogEndRef]);
}
