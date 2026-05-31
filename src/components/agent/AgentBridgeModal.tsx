import { save } from "@tauri-apps/plugin-dialog";
import type { I18nDict } from "../../app/i18n";
import type { McpServerStatus } from "../../types/gdb";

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
}) {
  return (
    <div className="settings-backdrop" onClick={onClose}>
      <div className="settings-modal agent-bridge-modal" onClick={(e) => e.stopPropagation()}>
        <div className="settings-header">
          <h2>{t.agentBridge}</h2>
          <button className="settings-close" onClick={onClose}>&times;</button>
        </div>
        <div className="settings-body" style={{ padding: 20, gap: 16, flexDirection: "column" }}>
          <label className="settings-checkbox">
            <input type="checkbox" checked={enabled} onChange={(e) => onEnabledChange(e.target.checked)} />
            <span>{t.enableAgentBridge}</span>
          </label>
          <div>
            <h3 style={{ fontSize: "0.85em", fontWeight: 600, color: "var(--muted)", marginBottom: 6 }}>{t.snapshotPath}</h3>
            <div className="path-input-row">
              <input type="text" value={snapshotPath} onChange={(e) => onSnapshotPathChange(e.target.value)} placeholder="/path/to/snapshot.json" />
              <button className="browse-button" onClick={async () => { try { const p = await save({ filters: [{ name: "JSON", extensions: ["json"] }] }) as string | null; if (p) onSnapshotPathChange(p); } catch {} }}>{t.browse}</button>
            </div>
          </div>
          <div>
            <h3 style={{ fontSize: "0.85em", fontWeight: 600, color: "var(--muted)", marginBottom: 6 }}>{t.snapshotInterval}</h3>
            <input type="number" value={snapshotIntervalMs} onChange={(e) => onSnapshotIntervalMsChange(Math.max(250, Number(e.target.value) || 1000))} style={{ width: 120 }} />
          </div>
          {lastWriteMs && <div style={{ fontSize: "0.78em", color: "var(--muted)" }}>{t.lastWrite}: {new Date(lastWriteMs).toLocaleTimeString()}</div>}
          {error && <div className="error">{error}</div>}
          <div className="panel-divider" />
          <div className="snapshot-actions">
            <button className="btn-sm btn-accent" onClick={onWriteOnce}>{t.writeOnce}</button>
            <button className="btn-sm btn-secondary" onClick={onCopyJson}>{t.copyJson}</button>
            <button className="btn-sm btn-secondary" onClick={onCopyAgentPrompt}>{t.copyAgentPrompt}</button>
          </div>
        </div>
      </div>
    </div>
  );
}
