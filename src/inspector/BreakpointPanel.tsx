import type { InspectorBreakpoint } from "./types";

interface BreakpointPanelProps {
  t: Record<string, string>;
  breakpoints: InspectorBreakpoint[];
}

export function BreakpointPanel({ t, breakpoints }: BreakpointPanelProps) {
  if (breakpoints.length === 0) {
    return (
      <div className="inspector-empty-panel">
        <span className="inspector-empty-icon">⊘</span>
        <span>{t.noBreakpoints}</span>
      </div>
    );
  }

  return (
    <div className="inspector-breakpoint-panel">
      {breakpoints.map((bp) => (
        <div
          key={bp.id}
          className={
            "inspector-breakpoint-row" + (bp.enabled ? "" : " disabled")
          }
        >
          <div className="inspector-breakpoint-header">
            <span className="inspector-breakpoint-id">#{bp.id}</span>
            <span className="inspector-breakpoint-type">{bp.type}</span>
            <span
              className={
                "inspector-breakpoint-dot" + (bp.enabled ? " on" : " off")
              }
            />
          </div>
          <div className="inspector-breakpoint-detail">
            {bp.file && bp.line ? (
              <span className="inspector-breakpoint-loc">
                {bp.file}:{bp.line}
              </span>
            ) : bp.function ? (
              <span className="inspector-breakpoint-loc">{bp.function}</span>
            ) : bp.address ? (
              <span className="inspector-breakpoint-loc">{bp.address}</span>
            ) : (
              <span className="inspector-breakpoint-loc">—</span>
            )}
          </div>
          {bp.condition && (
            <div className="inspector-breakpoint-condition">
              cond: {bp.condition}
            </div>
          )}
          <div className="inspector-breakpoint-meta">
            hits: {bp.hitCount}
          </div>
        </div>
      ))}
    </div>
  );
}
