import { useRef, useEffect } from "react";
import type { McpDebugLogApi } from "../../app/useMcpDebugLog";

interface McpDebugLogProps {
  log: McpDebugLogApi;
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  const h = String(d.getHours()).padStart(2, "0");
  const m = String(d.getMinutes()).padStart(2, "0");
  const s = String(d.getSeconds()).padStart(2, "0");
  const ms = String(d.getMilliseconds()).padStart(3, "0");
  return `${h}:${m}:${s}.${ms}`;
}

const LEVEL_CLASS: Record<string, string> = {
  info: "mcp-log-info",
  ok: "mcp-log-ok",
  warn: "mcp-log-warn",
  error: "mcp-log-error",
};

export function McpDebugLog({ log }: McpDebugLogProps) {
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [log.entries]);

  const handleCopy = () => {
    const text = log.entries
      .map((e) => `[${formatTime(e.time)}] [${e.level.toUpperCase()}] ${e.action}${e.detail ? " - " + e.detail : ""}`)
      .join("\n");
    navigator.clipboard.writeText(text);
  };

  return (
    <div className="mcp-debug-log">
      <div className="mcp-debug-log-header">
        <span className="mcp-debug-log-title">Debug Log</span>
        <span className="mcp-debug-log-count">{log.entries.length}</span>
        <button className="btn-sm btn-secondary mcp-debug-log-btn" onClick={log.clear}>Clear</button>
        <button className="btn-sm btn-secondary mcp-debug-log-btn" onClick={handleCopy}>Copy</button>
      </div>
      <div className="mcp-debug-log-body" ref={scrollRef}>
        {log.entries.length === 0 && (
          <div className="mcp-debug-log-empty">No log entries</div>
        )}
        {log.entries.map((e) => (
          <div key={e.id} className="mcp-debug-log-entry">
            <span className="mcp-debug-log-time">{formatTime(e.time)}</span>
            <span className={`mcp-debug-log-level ${LEVEL_CLASS[e.level] || ""}`}>
              {e.level.toUpperCase()}
            </span>
            <span className="mcp-debug-log-action">{e.action}</span>
            {e.detail && <span className="mcp-debug-log-detail">{e.detail}</span>}
          </div>
        ))}
      </div>
    </div>
  );
}
