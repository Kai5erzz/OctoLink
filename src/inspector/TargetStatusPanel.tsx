import type { InspectorTargetState } from "./types";

interface TargetStatusPanelProps {
  t: Record<string, string>;
  target: InspectorTargetState;
}

export function TargetStatusPanel({ t, target }: TargetStatusPanelProps) {
  // Show a prominent stopped banner when target is halted and we have frame info
  const isStopped = target.gdbRunning && !target.targetRunning;
  const hasFrame = isStopped && (target.currentFunction || target.currentFile || target.pc);

  const rows: Array<{ label: string; value: string; ok?: boolean }> = [
    {
      label: t.gdbStatus,
      value: target.gdbRunning ? t.running : t.stopped,
      ok: target.gdbRunning,
    },
    {
      label: t.targetState,
      value: target.gdbRunning
        ? target.targetRunning
          ? t.running
          : t.stopped
        : t.idle,
      ok: target.gdbRunning && !target.targetRunning,
    },
    { label: t.pc, value: target.pc ?? t.none },
    { label: t.function, value: target.currentFunction ?? t.none },
    { label: t.file, value: target.currentFile ?? t.none },
    {
      label: t.line,
      value: target.currentLine != null ? String(target.currentLine) : t.none,
    },
    { label: t.stopReason, value: target.stopReason ?? t.none },
    { label: t.elf, value: target.elfPath ?? t.none },
  ];

  // Build file:line display from basename
  const fileBaseName = target.currentFile?.split("/").pop() ?? target.currentFile;
  const position = target.currentFunction
    ? `${target.currentFunction}()${target.currentLine ? ` :${target.currentLine}` : ""}`
    : fileBaseName
      ? `${fileBaseName}${target.currentLine ? `:${target.currentLine}` : ""}`
      : target.pc ?? "";

  return (
    <div className="inspector-target-panel">
      {/* Stopped banner — prominent but not overwhelming */}
      {hasFrame && (
        <div className="inspector-target-stopped-banner">
          <div className="inspector-target-stopped-header">
            <span className="inspector-target-stopped-icon">⏸</span>
            <span className="inspector-target-stopped-label">{t.stopped}</span>
            {position && <span className="inspector-target-stopped-pos">{position}</span>}
          </div>
          {target.stopReason && (
            <div className="inspector-target-stopped-reason">{target.stopReason}</div>
          )}
        </div>
      )}

      {rows.map((row) => (
        <div key={row.label} className="inspector-target-row">
          <span className="inspector-target-label">{row.label}</span>
          <span
            className={
              "inspector-target-value" +
              (row.ok != null ? (row.ok ? " ok" : " warn") : "")
            }
            title={row.value}
          >
            {row.value}
          </span>
        </div>
      ))}
    </div>
  );
}
