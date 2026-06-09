import { useCallback } from "react";
import type { InspectorVariable } from "./types";

interface VariableWatchPanelProps {
  t: Record<string, string>;
  variables: InspectorVariable[];
}

function copyToClipboard(text: string) {
  navigator.clipboard.writeText(text).catch(() => {
    // Fallback for older browsers
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    document.body.removeChild(ta);
  });
}

export function VariableWatchPanel({ t, variables }: VariableWatchPanelProps) {
  const handleCopyExpr = useCallback((expr: string) => {
    copyToClipboard(expr);
  }, []);

  const handleCopyValue = useCallback((value: string) => {
    copyToClipboard(value);
  }, []);

  if (variables.length === 0) {
    return (
      <div className="inspector-empty-panel">
        <span className="inspector-empty-icon">∅</span>
        <span>{t.noVariables}</span>
      </div>
    );
  }

  return (
    <div className="inspector-variable-panel">
      <div className="inspector-variable-header">
        <span>{t.expression}</span>
        <span>{t.value}</span>
        <span style={{ width: 44 }} />
      </div>
      {variables.map((v) => (
        <div
          key={v.expression}
          className={
            "inspector-variable-row" + (v.error ? " error" : "")
          }
        >
          <span className="inspector-variable-expr" title={v.expression}>
            {v.expression}
          </span>
          <span className="inspector-variable-value" title={v.value ?? v.error ?? "—"}>
            {v.error ? `⚠ ${v.error}` : v.value ?? "—"}
          </span>
          <span className="inspector-variable-actions">
            <button
              className="inspector-copy-btn"
              title="Copy expression"
              onClick={() => handleCopyExpr(v.expression)}
            >
              <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor">
                <path d="M0 6.75C0 5.784.784 5 1.75 5h1.5a.75.75 0 0 1 0 1.5h-1.5a.25.25 0 0 0-.25.25v7.5c0 .138.112.25.25.25h7.5a.25.25 0 0 0 .25-.25v-1.5a.75.75 0 0 1 1.5 0v1.5A1.75 1.75 0 0 1 9.25 16h-7.5A1.75 1.75 0 0 1 0 14.25Z"/>
                <path d="M5 1.75C5 .784 5.784 0 6.75 0h7.5C15.216 0 16 .784 16 1.75v7.5A1.75 1.75 0 0 1 14.25 11h-7.5A1.75 1.75 0 0 1 5 9.25Zm1.75-.25a.25.25 0 0 0-.25.25v7.5c0 .138.112.25.25.25h7.5a.25.25 0 0 0 .25-.25v-7.5a.25.25 0 0 0-.25-.25Z"/>
              </svg>
            </button>
            {!v.error && v.value && (
              <button
                className="inspector-copy-btn"
                title="Copy value"
                onClick={() => handleCopyValue(v.value!)}
              >
                <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" opacity="0.7">
                  <path d="M8.75 1.75a.75.75 0 0 0-1.5 0V5H4a.75.75 0 0 0 0 1.5h3.25v3.25a.75.75 0 0 0 1.5 0V6.5H12A.75.75 0 0 0 12 5H8.75Z"/>
                  <path d="M0 8a8 8 0 1 1 16 0A8 8 0 0 1 0 8m8-6.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13"/>
                </svg>
              </button>
            )}
          </span>
        </div>
      ))}
    </div>
  );
}
