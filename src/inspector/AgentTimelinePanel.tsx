import { useState } from "react";
import type { InspectorTimelineEvent, InspectorEventType } from "./types";

interface AgentTimelinePanelProps {
  t: Record<string, string>;
  events: InspectorTimelineEvent[];
  onClear?: () => void;
  onEventClick?: (event: InspectorTimelineEvent) => void;
}

const EVENT_ICON: Record<InspectorEventType, string> = {
  mcp_start: "▶",
  mcp_stop: "■",
  mcp_tool_call: "⚡",
  target_continue: "⏵",
  target_interrupt: "⏸",
  target_step: "⏭",
  target_reset: "↺",
  breakpoint_set: "●",
  breakpoint_hit: "◉",
  breakpoint_delete: "○",
  expression_eval: "ƒ",
  memory_read: "⊞",
  variable_write: "✎",
  error: "✗",
  info: "ℹ",
};

const EVENT_COLOR: Record<InspectorEventType, string> = {
  mcp_start: "var(--success)",
  mcp_stop: "var(--muted)",
  mcp_tool_call: "var(--accent)",
  target_continue: "var(--success)",
  target_interrupt: "var(--warning)",
  target_step: "var(--accent)",
  target_reset: "var(--warning)",
  breakpoint_set: "var(--accent)",
  breakpoint_hit: "var(--danger)",
  breakpoint_delete: "var(--muted)",
  expression_eval: "var(--accent)",
  memory_read: "var(--accent)",
  variable_write: "var(--warning)",
  error: "var(--danger)",
  info: "var(--muted)",
};

const MAX_TIMELINE_RENDER = 100;

export function AgentTimelinePanel({ t, events, onClear, onEventClick }: AgentTimelinePanelProps) {
  const [filter, setFilter] = useState<InspectorEventType | "all">("all");

  const filtered = filter === "all" ? events : events.filter((e) => e.type === filter);
  // Limit rendering to last N events to avoid DOM lag
  const displayed = filtered.length > MAX_TIMELINE_RENDER
    ? filtered.slice(filtered.length - MAX_TIMELINE_RENDER)
    : filtered;

  return (
    <div className="inspector-timeline-panel">
      <div className="inspector-timeline-header">
        <span className="inspector-timeline-title">{t.timeline}</span>
        <div className="inspector-timeline-controls">
          <select
            className="inspector-timeline-filter"
            value={filter}
            onChange={(e) => setFilter(e.target.value as InspectorEventType | "all")}
          >
            <option value="all">{t.allEvents ?? "All"}</option>
            <option value="mcp_tool_call">{t.mcpTool ?? "MCP Tool"}</option>
            <option value="target_continue">{t.continueAction ?? "Continue"}</option>
            <option value="target_interrupt">{t.interruptAction ?? "Interrupt"}</option>
            <option value="target_step">{t.stepAction ?? "Step"}</option>
            <option value="breakpoint_set">{t.breakpointSet ?? "Breakpoint Set"}</option>
            <option value="breakpoint_delete">{t.breakpointDelete ?? "Breakpoint Delete"}</option>
            <option value="breakpoint_hit">{t.breakpointHit ?? "Breakpoint Hit"}</option>
            <option value="expression_eval">{t.evalAction ?? "Eval"}</option>
            <option value="memory_read">{t.memoryRead ?? "Memory Read"}</option>
            <option value="variable_write">{t.variableWrite ?? "Variable Write"}</option>
            <option value="error">{t.error ?? "Error"}</option>
            <option value="info">{t.info ?? "Info"}</option>
          </select>
          {onClear && (
            <button
              className="inspector-timeline-clear-btn"
              onClick={onClear}
              title={t.clearTimeline ?? "Clear Log"}
            >
              🗑
            </button>
          )}
        </div>
      </div>
      <div className="inspector-timeline-body">
        {displayed.length === 0 ? (
          <div className="inspector-empty-panel">
            <span className="inspector-empty-icon">⏳</span>
            <span>{t.noTimeline}</span>
          </div>
        ) : (
          <>
            {filtered.length > MAX_TIMELINE_RENDER && (
              <div className="inspector-timeline-truncated">
                {filtered.length - MAX_TIMELINE_RENDER} older events hidden
              </div>
            )}
          {displayed.map((evt) => (
            <div
              key={evt.id}
              className={
                "inspector-timeline-event" +
                (evt.file && evt.line ? " clickable" : "") +
                (evt.type === "breakpoint_hit" ? " breakpoint-hit" : "")
              }
              onClick={() => {
                if (evt.file && evt.line && onEventClick) {
                  onEventClick(evt);
                }
              }}
              title={evt.file && evt.line ? `${evt.file}:${evt.line}` : undefined}
            >
              <div className="inspector-timeline-event-left">
                <span
                  className="inspector-timeline-event-icon"
                  style={{ color: EVENT_COLOR[evt.type] }}
                  title={evt.type}
                >
                  {EVENT_ICON[evt.type]}
                </span>
                <div className="inspector-timeline-event-line" />
              </div>
              <div className="inspector-timeline-event-content">
                <div className="inspector-timeline-event-header">
                  <span className="inspector-timeline-event-title">
                    {evt.title}
                  </span>
                  {evt.toolName && (
                    <span className="inspector-timeline-event-tool">
                      {evt.toolName}
                    </span>
                  )}
                  {evt.success != null && (
                    <span
                      className={
                        "inspector-timeline-event-status " +
                        (evt.success ? "ok" : "fail")
                      }
                    >
                      {evt.success ? "✓" : "✗"}
                    </span>
                  )}
                </div>
                {evt.detail && (
                  <div className="inspector-timeline-event-detail">
                    {evt.detail}
                  </div>
                )}
                {evt.file && evt.line && (
                  <div className="inspector-timeline-event-location">
                    📍 {evt.file}:{evt.line}
                  </div>
                )}
                <div className="inspector-timeline-event-time">
                  {new Date(evt.timestamp).toLocaleTimeString()}
                </div>
              </div>
            </div>
          ))}
          </>
        )}
      </div>
    </div>
  );
}
