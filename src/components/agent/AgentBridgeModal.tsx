import { useEffect, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { getDefaultMcpProxyPath } from "../../app/tauriApi";
import type { I18nDict } from "../../app/i18n";
import type { McpServerStatus } from "../../types/gdb";
import type { McpDebugLogApi } from "../../app/useMcpDebugLog";
import { McpDebugLog } from "./McpDebugLog";

export function AgentBridgeModal({
  enabled,
  onEnabledChange,
  snapshotPath,
  onSnapshotPathChange,
  snapshotIntervalMs,
  onSnapshotIntervalMsChange,
  lastWriteMs,
  error,
  t,
  onClose,
  onWriteOnce,
  onCopyJson,
  onCopyAgentPrompt,
  mcpStatus,
  mcpPort,
  onMcpPortChange,
  onMcpStart,
  onMcpStop,
  onMcpRefresh,
  mcpLog,
}: {
  enabled: boolean;
  onEnabledChange: (v: boolean) => void;
  snapshotPath: string;
  onSnapshotPathChange: (v: string) => void;
  snapshotIntervalMs: number;
  onSnapshotIntervalMsChange: (v: number) => void;
  lastWriteMs: number | null;
  error: string;
  t: I18nDict;
  onClose: () => void;
  onWriteOnce: () => void;
  onCopyJson: () => void;
  onCopyAgentPrompt: () => void;
  mcpStatus: McpServerStatus | null;
  mcpPort: number;
  onMcpPortChange: (v: number) => void;
  onMcpStart: () => void;
  onMcpStop: () => void;
  onMcpRefresh: () => void;
  mcpLog: McpDebugLogApi;
}) {
  const [defaultProxyPath, setDefaultProxyPath] = useState("");
  const proxyCommand = `${defaultProxyPath || "octolink-mcp-proxy.exe"} --port ${mcpPort}`;
  const smokeCommand = `powershell scripts/mcp-proxy-smoke.ps1 -Build`;

  useEffect(() => {
    getDefaultMcpProxyPath()
      .then(setDefaultProxyPath)
      .catch(() => setDefaultProxyPath(""));
  }, []);

  return (
    <div className="settings-backdrop" onClick={onClose}>
      <div className="settings-modal agent-bridge-modal" onClick={(e) => e.stopPropagation()}>
        <div className="settings-header">
          <h2>{t.agentBridge}</h2>
          <button className="settings-close" onClick={onClose}>&times;</button>
        </div>
        <div className="agent-bridge-body">
          {/* -- enable / status strip -- */}
          <div className="ab-enable-strip">
            <label className="settings-checkbox">
              <input type="checkbox" checked={enabled} onChange={(e) => onEnabledChange(e.target.checked)} />
              <span>{t.enableAgentBridge}</span>
            </label>
          </div>

          {/* -- snapshot export section -- */}
          <section className="ab-section">
            <div className="ab-section-title">Snapshot</div>
            <div className="ab-meta-row">
              <span className="ab-meta-item">
                <span className="ab-meta-label">Path</span>
                <span className={"ab-meta-value" + (!snapshotPath ? " ab-meta-muted" : "")}>{snapshotPath || "-"}</span>
              </span>
              <span className="ab-meta-item">
                <span className="ab-meta-label">Interval</span>
                <span className="ab-meta-value">{snapshotIntervalMs} ms</span>
              </span>
              {lastWriteMs && (
                <span className="ab-meta-item">
                  <span className="ab-meta-label">{t.lastWrite}</span>
                  <span className="ab-meta-value">{new Date(lastWriteMs).toLocaleTimeString()}</span>
                </span>
              )}
            </div>
            <div className="ab-field-grid">
              <div className="ab-field">
                <label className="ab-field-label">Path</label>
                <div className="path-input-row">
                  <input type="text" value={snapshotPath} onChange={(e) => onSnapshotPathChange(e.target.value)} placeholder="/path/to/snapshot.json" />
                  <button className="browse-button" onClick={async () => { try { const p = await save({ filters: [{ name: "JSON", extensions: ["json"] }] }) as string | null; if (p) onSnapshotPathChange(p); } catch {} }}>{t.browse}</button>
                </div>
              </div>
              <div className="ab-field">
                <label className="ab-field-label">Interval</label>
                <input type="number" value={snapshotIntervalMs} onChange={(e) => onSnapshotIntervalMsChange(Math.max(250, Number(e.target.value) || 1000))} className="ab-input-short" />
              </div>
            </div>
            {error && <div className="error">{error}</div>}
          </section>

          {/* -- mcp server section -- */}
          <section className="ab-section">
            <div className="ab-section-title">MCP</div>
            <div className={"ab-status-row" + (mcpStatus?.running ? " ab-status-running" : " ab-status-stopped")}>
              <span className="ab-status-dot" />
              <span className="ab-status-text">
                {mcpStatus?.running ? t.mcpRunning : t.mcpStopped}
                {mcpStatus?.running && mcpStatus.port ? ` · :${mcpStatus.port}` : ""}
              </span>
            </div>
            <div className="ab-meta-row">
              <span className="ab-meta-item">
                <span className="ab-meta-label">TCP</span>
                <span className="ab-meta-value ab-meta-mono">
                  {mcpStatus?.running
                    ? `127.0.0.1:${mcpStatus.port ?? mcpPort}`
                    : `:${mcpPort}`}
                </span>
              </span>
            </div>
            <div className="ab-mcp-controls">
              <label className="ab-field-label">Port</label>
              <input
                type="number"
                value={mcpPort}
                onChange={(e) => onMcpPortChange(Math.max(1, Math.min(65535, Number(e.target.value) || 48731)))}
                className="ab-input-port"
                disabled={mcpStatus?.running}
              />
              <div className="ab-mcp-actions">
                <button className="btn-sm btn-accent" onClick={onMcpStart} disabled={mcpStatus?.running}>{t.mcpStart}</button>
                <button className="btn-sm btn-secondary" onClick={onMcpStop} disabled={!mcpStatus?.running}>{t.mcpStop}</button>
                <button className="btn-sm btn-secondary" onClick={onMcpRefresh}>{t.mcpRefresh}</button>
              </div>
            </div>
            <div className="ab-hint-line">
              <span className="ab-hint-label">Tools</span>
              <span className="ab-hint-family">Backend</span>
              <span className="ab-hint-family">OpenOCD</span>
              <span className="ab-hint-family">GDB</span>
              <span className="ab-hint-family">Serial</span>
              <span className="ab-hint-family">Symbols</span>
            </div>
            <div className="ab-cmd-rows">
              <div className="ab-cmd-row">
                <span className="ab-cmd-label">Proxy</span>
                <span className="ab-cmd-text">{proxyCommand}</span>
                <button className="btn-sm btn-secondary ab-cmd-copy" onClick={() => navigator.clipboard.writeText(proxyCommand)}>Copy</button>
              </div>
              <div className="ab-cmd-row">
                <span className="ab-cmd-label">Smoke</span>
                <span className="ab-cmd-text">{smokeCommand}</span>
                <button className="btn-sm btn-secondary ab-cmd-copy" onClick={() => navigator.clipboard.writeText(smokeCommand)}>Copy</button>
              </div>
            </div>
          </section>

          {/* -- debug log -- */}
          <section className="ab-section">
            <McpDebugLog log={mcpLog} />
          </section>

          {/* -- footer action row -- */}
          <div className="ab-footer">
            <div className="ab-footer-actions">
              <button className="btn-sm btn-accent" onClick={onWriteOnce}>{t.writeOnce}</button>
              <button className="btn-sm btn-secondary" onClick={onCopyJson}>{t.copyJson}</button>
              <button className="btn-sm btn-secondary" onClick={onCopyAgentPrompt}>{t.copyAgentPrompt}</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
