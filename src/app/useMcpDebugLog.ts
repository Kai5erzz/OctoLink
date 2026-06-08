import { useCallback, useMemo, useRef, useState } from "react";

export type McpLogLevel = "info" | "warn" | "error" | "ok";

export interface McpLogEntry {
  id: number;
  time: number;     // Date.now()
  level: McpLogLevel;
  action: string;
  detail?: string;
}

const MAX_LOG = 100;

export interface McpDebugLogApi {
  log: (level: McpLogLevel, action: string, detail?: string) => void;
  logOk: (action: string, detail?: string) => void;
  logWarn: (action: string, detail?: string) => void;
  logErr: (action: string, detail?: string) => void;
  logInfo: (action: string, detail?: string) => void;
  clear: () => void;
  entries: McpLogEntry[];
}

export function useMcpDebugLog(): McpDebugLogApi {
  const [entries, setEntries] = useState<McpLogEntry[]>([]);
  const nextId = useRef(1);

  const log = useCallback((level: McpLogLevel, action: string, detail?: string) => {
    const entry: McpLogEntry = { id: nextId.current++, time: Date.now(), level, action, detail };
    setEntries((prev) => {
      const next = [...prev, entry];
      return next.length > MAX_LOG ? next.slice(next.length - MAX_LOG) : next;
    });
  }, []);

  const logOk = useCallback((action: string, detail?: string) => { log("ok", action, detail); }, [log]);
  const logWarn = useCallback((action: string, detail?: string) => { log("warn", action, detail); }, [log]);
  const logErr = useCallback((action: string, detail?: string) => { log("error", action, detail); }, [log]);
  const logInfo = useCallback((action: string, detail?: string) => { log("info", action, detail); }, [log]);
  const clear = useCallback(() => { setEntries([]); }, []);

  return useMemo(
    () => ({ log, logOk, logWarn, logErr, logInfo, clear, entries }),
    [log, logOk, logWarn, logErr, logInfo, clear, entries],
  );
}
