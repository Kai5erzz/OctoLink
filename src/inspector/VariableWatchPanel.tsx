import { useState, useCallback } from "react";
import type { InspectorVariable } from "./types";

interface VariableWatchPanelProps {
  t: Record<string, string>;
  variables: InspectorVariable[];
  /** Called when user wants to evaluate an expression */
  onEvaluate?: (expression: string) => void;
  /** Called when user wants to write a variable */
  onWrite?: (expression: string, value: string) => void;
}

function copyToClipboard(text: string) {
  navigator.clipboard.writeText(text).catch(() => {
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

export function VariableWatchPanel({ t, variables, onEvaluate, onWrite }: VariableWatchPanelProps) {
  const [exprInput, setExprInput] = useState("");
  const [writeValue, setWriteValue] = useState("");
  const [showWrite, setShowWrite] = useState(false);

  const handleCopyExpr = useCallback((expr: string) => {
    copyToClipboard(expr);
  }, []);

  const handleCopyValue = useCallback((value: string) => {
    copyToClipboard(value);
  }, []);

  const handleEvaluate = useCallback(() => {
    const expr = exprInput.trim();
    if (expr && onEvaluate) {
      onEvaluate(expr);
      setExprInput("");
    }
  }, [exprInput, onEvaluate]);

  const handleWrite = useCallback(() => {
    const expr = exprInput.trim();
    const val = writeValue.trim();
    if (expr && val && onWrite) {
      onWrite(expr, val);
      setExprInput("");
      setWriteValue("");
      setShowWrite(false);
    }
  }, [exprInput, writeValue, onWrite]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Enter") {
        e.preventDefault();
        if (showWrite) {
          handleWrite();
        } else {
          handleEvaluate();
        }
      }
    },
    [showWrite, handleWrite, handleEvaluate]
  );

  return (
    <div className="inspector-variable-panel">
      {/* Expression input bar */}
      <div className="inspector-variable-input-bar">
        <input
          className="inspector-variable-expr-input"
          type="text"
          value={exprInput}
          onChange={(e) => setExprInput(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={t.expressionPlaceholder ?? "Expression (e.g. myVar)"}
          spellCheck={false}
        />
        {showWrite ? (
          <>
            <input
              className="inspector-variable-val-input"
              type="text"
              value={writeValue}
              onChange={(e) => setWriteValue(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={t.valuePlaceholder ?? "Value"}
              spellCheck={false}
            />
            <button
              className="btn-sm btn-accent"
              onClick={handleWrite}
              title={t.write ?? "Write"}
            >
              {t.write ?? "写入"}
            </button>
            <button
              className="btn-sm btn-secondary"
              onClick={() => setShowWrite(false)}
              title={t.cancel ?? "Cancel"}
            >
              ✕
            </button>
          </>
        ) : (
          <>
            <button
              className="btn-sm btn-accent"
              onClick={handleEvaluate}
              title={t.read ?? "Read"}
            >
              {t.read ?? "读取"}
            </button>
            {onWrite && (
              <button
                className="btn-sm btn-secondary"
                onClick={() => setShowWrite(true)}
                title={t.writeMode ?? "Write mode"}
              >
                ✎
              </button>
            )}
          </>
        )}
      </div>

      {/* Variable list */}
      {variables.length === 0 ? (
        <div className="inspector-empty-panel">
          <span className="inspector-empty-icon">∅</span>
          <span>{t.noVariables}</span>
        </div>
      ) : (
        <>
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
                  title={t.copyExpr ?? "Copy expression"}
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
                    title={t.copyValue ?? "Copy value"}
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
        </>
      )}
    </div>
  );
}
