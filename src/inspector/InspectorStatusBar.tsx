interface InspectorStatusBarProps {
  t: Record<string, string>;
  mcpRunning: boolean;
  mcpPort: number | null;
  gdbRunning: boolean;
  targetRunning: boolean;
  currentFunction?: string | null;
  currentFile?: string | null;
  currentLine?: number | null;
  stopReason?: string | null;
  autoRefresh: boolean;
  refreshInterval: number;
  onToggleAutoRefresh: () => void;
  onIntervalChange: (ms: number) => void;
  onRefresh: () => void;
  lastRefreshMs: number | null;
  fetchError?: string | null;
}

export function InspectorStatusBar({
  t,
  mcpRunning,
  mcpPort,
  gdbRunning,
  targetRunning,
  currentFunction,
  currentFile,
  currentLine,
  stopReason,
  autoRefresh,
  refreshInterval,
  onToggleAutoRefresh,
  onIntervalChange,
  onRefresh,
  lastRefreshMs,
  fetchError,
}: InspectorStatusBarProps) {
  return (
    <div className="inspector-status-bar">
      <span className={`inspector-status-chip ${mcpRunning ? "ok" : "neutral"}`}>
        {t.mcpStatus}: {mcpRunning ? t.mcpRunning : t.mcpStopped}
        {mcpRunning && mcpPort ? ` :${mcpPort}` : ""}
      </span>
      <span className={`inspector-status-chip ${gdbRunning ? "ok" : "neutral"}`}>
        {t.gdbStatus}: {gdbRunning ? t.connected : t.disconnected}
      </span>
      <span className={`inspector-status-chip ${targetRunning ? "ok" : gdbRunning ? "warn" : "neutral"}`}>
        {t.targetState}: {gdbRunning ? (targetRunning ? t.running : t.stopped) : t.idle}
      </span>
      {gdbRunning && !targetRunning && (currentFunction || currentFile) && (
        <span className="inspector-status-chip stopped-summary" title={stopReason ?? undefined}>
          {currentFunction ?? currentFile?.split("/").pop() ?? ""}
          {currentLine ? `:${currentLine}` : ""}
          {stopReason ? ` · ${stopReason}` : ""}
        </span>
      )}
      {fetchError && (
        <span className="inspector-status-chip warn" title={fetchError}>
          ⚠ {t.errorFetch}
        </span>
      )}

      <div className="inspector-status-spacer" />

      <label className="inspector-auto-refresh">
        <input type="checkbox" checked={autoRefresh} onChange={onToggleAutoRefresh} />
        <span>{t.autoRefresh}</span>
      </label>
      {autoRefresh && (
        <select
          className="inspector-interval-select"
          value={refreshInterval}
          onChange={(e) => onIntervalChange(Number(e.target.value))}
        >
          <option value={1000}>1s</option>
          <option value={2000}>2s</option>
          <option value={5000}>5s</option>
          <option value={10000}>10s</option>
        </select>
      )}
      <button className="btn-sm inspector-refresh-btn" onClick={onRefresh}>{t.refresh}</button>

      {lastRefreshMs && (
        <span className="inspector-last-refresh">
          {new Date(lastRefreshMs).toLocaleTimeString()}
        </span>
      )}
    </div>
  );
}
