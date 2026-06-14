import { useCallback, useEffect, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import type { I18nDict } from "../../app/i18n";
import type { McpServerStatus } from "../../types/gdb";
import {
  checkWorkspaceHealth,
  getDefaultMcpProxyPath,
  getMcpPermissionPolicySnapshot,
  getMcpSessionHealthSnapshot,
  getMcpStatus,
  startMcpServer,
  stopMcpServer,
  openAgentDebugInspector,
  type McpPermissionPolicy,
  type McpSessionHealth,
  type WorkspaceHealthItem,
} from "../../app/tauriApi";
import type { McpDebugLogApi } from "../../app/useMcpDebugLog";

export interface AgentWorkspaceHealthInput {
  elfPath: string;
  gdbExePath: string;
  ocdExePath: string;
  ocdScriptsDir: string;
  interfaceCfg: string;
  targetCfg: string;
  serialPortName: string;
}

interface AgentBridgeSidePanelProps {
  enabled: boolean;
  onEnabledChange: (v: boolean) => void;
  snapshotPath: string;
  onSnapshotPathChange: (v: string) => void;
  snapshotIntervalMs: number;
  onSnapshotIntervalMsChange: (v: number) => void;
  lastWriteMs: number | null;
  error: string;
  t: I18nDict;
  onOpenModal: () => void;
  onWriteOnce: () => void;
  onCopyJson: () => void;
  onCopyAgentPrompt: () => void;
  mcpLog: McpDebugLogApi;
  autoOpenInspector: boolean;
  onAutoOpenInspectorChange: (v: boolean) => void;
  workspaceHealth: AgentWorkspaceHealthInput;
}

export function AgentBridgeSidePanel({
  enabled,
  onEnabledChange,
  snapshotPath,
  onSnapshotPathChange,
  snapshotIntervalMs,
  onSnapshotIntervalMsChange,
  lastWriteMs,
  error,
  t,
  onOpenModal,
  onWriteOnce,
  onCopyJson,
  onCopyAgentPrompt,
  mcpLog,
  autoOpenInspector,
  onAutoOpenInspectorChange,
  workspaceHealth,
}: AgentBridgeSidePanelProps) {
  const [mcpStatus, setMcpStatus] = useState<McpServerStatus | null>(null);
  const [mcpPort, setMcpPort] = useState(48731);
  const [defaultProxyPath, setDefaultProxyPath] = useState("");
  const [sessionHealth, setSessionHealth] = useState<McpSessionHealth | null>(null);
  const [permissionPolicy, setPermissionPolicy] = useState<McpPermissionPolicy | null>(null);
  const [workspaceHealthItems, setWorkspaceHealthItems] = useState<WorkspaceHealthItem[]>([]);
  const { logOk, logWarn, logErr, logInfo } = mcpLog;

  const proxyCommand = `${defaultProxyPath || "octolink-mcp-proxy.exe"} --port ${mcpPort}`;
  const smokeCommand = "powershell scripts/mcp-proxy-smoke.ps1 -Build";

  const refreshSessionHealth = useCallback(async () => {
    try {
      const [health, policy, workspaceItems] = await Promise.all([
        getMcpSessionHealthSnapshot(),
        getMcpPermissionPolicySnapshot(),
        checkWorkspaceHealth({
          ...workspaceHealth,
          mcpProxyPath: defaultProxyPath,
        }),
      ]);
      setSessionHealth(health);
      setPermissionPolicy(policy);
      setWorkspaceHealthItems(workspaceItems);
    } catch (err) {
      logWarn("Health refresh failed", String(err));
    }
  }, [
    workspaceHealth.elfPath,
    workspaceHealth.gdbExePath,
    workspaceHealth.ocdExePath,
    workspaceHealth.ocdScriptsDir,
    workspaceHealth.interfaceCfg,
    workspaceHealth.targetCfg,
    workspaceHealth.serialPortName,
    defaultProxyPath,
    logWarn,
  ]);

  const refreshMcpStatus = useCallback(async () => {
    try {
      const status = await getMcpStatus();
      setMcpStatus(status);
      if (status.port) setMcpPort(status.port);
      logOk("MCP status refreshed", `running=${status.running}, port=${status.port ?? mcpPort}`);
      void refreshSessionHealth();
    } catch (err) {
      logErr("MCP status refresh failed", String(err));
    }
  }, [logOk, logErr, mcpPort, refreshSessionHealth]);

  useEffect(() => {
    refreshMcpStatus();
    const id = window.setInterval(refreshMcpStatus, 5000);
    return () => window.clearInterval(id);
  }, [refreshMcpStatus]);

  useEffect(() => {
    getDefaultMcpProxyPath()
      .then(setDefaultProxyPath)
      .catch(() => setDefaultProxyPath(""));
  }, []);

  useEffect(() => {
    void refreshSessionHealth();
  }, [refreshSessionHealth]);

  const copyDebugReport = useCallback(async () => {
    const health = sessionHealth ?? {};
    const recentLog = mcpLog.entries.slice(-20).map((entry) => {
      const time = new Date(entry.time).toLocaleTimeString();
      return `- ${time} [${entry.level.toUpperCase()}] ${entry.action}${entry.detail ? ` - ${entry.detail}` : ""}`;
    }).join("\n");
    const workspaceLines = workspaceHealthItems.map((item) => `- ${item.label}: ${item.status} - ${item.message}`).join("\n");
    const policyLines = (permissionPolicy?.tools ?? []).slice(0, 16).map((tool) => `- ${tool.name}: ${tool.level}${tool.confirmRequired ? " (confirm)" : ""}`).join("\n");
    const report = `# OctoLink Agent Bridge Report

Generated: ${new Date().toLocaleString()}

## MCP Health

- Health: ${String(health.health ?? "-")}
- Target: ${String(health.targetState ?? "-")}
- Safe read: ${String(health.safeReadVariables ?? "-")}
- Safe write: ${String(health.safeWriteVariables ?? "-")}
- Recommended tool: ${String(health.recommendedTool ?? "-")}
- Suggested workflow: ${String(health.suggestedWorkflow ?? "-")}
- Next tool: ${String(health.nextTool ?? health.recommendedTool ?? "-")}
- Action: ${String(health.recommendedAction ?? "-")}

## Workspace Health

${workspaceLines || "- No workspace health data"}

## Permission Policy

${policyLines || "- No permission policy data"}

## Recent MCP Log

${recentLog || "- No recent log"}
`;
    await navigator.clipboard.writeText(report);
    logOk("Copied Agent Bridge report");
  }, [mcpLog.entries, logOk, permissionPolicy, sessionHealth, workspaceHealthItems]);

  const handleMcpStart = useCallback(async () => {
    logInfo("MCP start", `port ${mcpPort}`);
    try {
      const s = await startMcpServer(mcpPort);
      setMcpStatus(s);
      logOk("MCP started", `port ${s.port ?? mcpPort}`);
      // MCP 启动成功后，根据设置自动打开 Inspector
      if (autoOpenInspector) {
        try {
          await openAgentDebugInspector();
          logOk("Inspector opened", "auto-open on MCP start");
        } catch (inspErr) {
          logErr("Inspector auto-open failed", String(inspErr));
        }
      }
    } catch (err) {
      logErr("MCP start failed", String(err));
    }
  }, [mcpPort, logInfo, logOk, logErr, autoOpenInspector]);

  const handleMcpStop = useCallback(async () => {
    logInfo("MCP stop");
    try {
      const s = await stopMcpServer();
      setMcpStatus(s);
      logOk("MCP stopped");
    } catch (err) {
      logErr("MCP stop failed", String(err));
    }
  }, [logInfo, logOk, logErr]);

  const healthName = String(sessionHealth?.health ?? (mcpStatus?.running ? "degraded" : "needs_mcp"));
  const suggestedWorkflow = String(sessionHealth?.suggestedWorkflow ?? "-");
  const workflowLabel = suggestedWorkflow.includes("telemetry")
    ? "Telemetry"
    : suggestedWorkflow.includes("recover")
      ? "Recovery needed"
      : suggestedWorkflow.includes("gdb_stopped")
        ? "GDB stopped"
        : suggestedWorkflow;
  const policyTools = permissionPolicy?.tools ?? [];
  const riskyToolCount = policyTools.filter((tool) => tool.confirmRequired).length;
  const workspaceOk = workspaceHealthItems.filter((item) => item.status === "ok").length;

  return (
    <div className="agent-side-panel">
      <section className="agent-side-section agent-side-hero">
        <div className="agent-side-title-row">
          <span className="agent-side-title">{t.agentBridge}</span>
          <span className={"agent-side-pill" + (enabled ? " active" : "")}>
            {enabled ? t.enabled : t.disabled}
          </span>
        </div>
        <p className="agent-side-desc">
          {t.mcpHint}
        </p>
        <label className="agent-side-toggle">
          <input type="checkbox" checked={enabled} onChange={(e) => onEnabledChange(e.target.checked)} />
          <span>{t.enableAgentBridge}</span>
        </label>
      </section>

      <section className="agent-side-section">
        <div className="agent-side-section-title">MCP Health</div>
        <div className={`agent-health-card ${healthName}`}>
          <div>
            <strong>{healthName}</strong>
            <span>{String(sessionHealth?.recommendedAction ?? "Start MCP and refresh health before Agent debug operations.")}</span>
          </div>
          <button className="btn-sm btn-secondary" onClick={refreshSessionHealth}>Refresh</button>
        </div>
        <div className="agent-health-grid">
          <span>GDB <strong>{sessionHealth?.gdbRunning ? "OK" : "-"}</strong></span>
          <span>OpenOCD <strong>{sessionHealth?.openocdRunning ? "OK" : "-"}</strong></span>
          <span>Target <strong>{String(sessionHealth?.targetState ?? "-")}</strong></span>
          <span>Timeout <strong>{String(sessionHealth?.recentTimeouts ?? 0)}</strong></span>
          <span>Mode <strong>{workflowLabel}</strong></span>
          <span>Next <strong>{String(sessionHealth?.nextTool ?? sessionHealth?.recommendedTool ?? "-")}</strong></span>
        </div>
        {sessionHealth?.suggestRecovery && (
          <div className="agent-health-warning">Recovery suggested: {String(sessionHealth.recommendedTool ?? "gdb_recover_session")}</div>
        )}
      </section>

      <section className="agent-side-section">
        <div className="agent-side-section-title">Snapshot</div>
        <div className="agent-side-field">
          <label>{t.snapshotPath}</label>
          <div className="agent-side-path-row path-input-row">
            <input type="text" value={snapshotPath} onChange={(e) => onSnapshotPathChange(e.target.value)} placeholder="/path/to/snapshot.json" />
            <button className="browse-button" onClick={async () => {
              try {
                const path = await save({ filters: [{ name: "JSON", extensions: ["json"] }] }) as string | null;
                if (path) onSnapshotPathChange(path);
              } catch {}
            }}>{t.browse}</button>
          </div>
        </div>
        <div className="agent-side-snapshot-meta">
          <label className="agent-side-field">
            <span>{t.snapshotInterval}</span>
            <input
              type="number"
              value={snapshotIntervalMs}
              onChange={(e) => onSnapshotIntervalMsChange(Math.max(250, Number(e.target.value) || 1000))}
            />
          </label>
          <div className="agent-side-meta">
            <span>{t.lastWrite}</span>
            <strong>{lastWriteMs ? new Date(lastWriteMs).toLocaleTimeString() : "-"}</strong>
          </div>
        </div>
        {error && <div className="error">{error}</div>}
        <div className="agent-side-actions">
          <button className="btn-sm btn-accent" onClick={onWriteOnce}>{t.writeOnce}</button>
          <button className="btn-sm btn-secondary" onClick={onCopyJson}>{t.copyJson}</button>
          <button className="btn-sm btn-secondary" onClick={onCopyAgentPrompt}>{t.copyAgentPrompt}</button>
        </div>
      </section>

      <section className="agent-side-section">
        <div className="agent-side-section-title">MCP</div>
        <div className={"agent-side-mcp-status" + (mcpStatus?.running ? " running" : "")}>
          <span className="agent-side-mcp-dot" />
          <span>{mcpStatus?.running ? t.mcpRunning : t.mcpStopped}</span>
          <code>{mcpStatus?.running ? `127.0.0.1:${mcpStatus.port ?? mcpPort}` : `:${mcpPort}`}</code>
        </div>
        <div className="agent-side-mcp-controls">
          <label>
            <span>{t.mcpPort}</span>
            <input
              type="number"
              value={mcpPort}
              disabled={mcpStatus?.running}
              onChange={(e) => setMcpPort(Math.max(1, Math.min(65535, Number(e.target.value) || 48731)))}
            />
          </label>
          <div className="agent-side-mcp-buttons">
            <button className="btn-sm btn-accent" onClick={handleMcpStart} disabled={mcpStatus?.running}>{t.mcpStart}</button>
            <button className="btn-sm btn-secondary" onClick={handleMcpStop} disabled={!mcpStatus?.running}>{t.mcpStop}</button>
            <button className="btn-sm btn-secondary" onClick={refreshMcpStatus}>{t.mcpRefresh}</button>
          </div>
        </div>
        <div className="agent-side-tool-tags">
          <span>Backend</span>
          <span>OpenOCD</span>
          <span>GDB</span>
          <span>Serial</span>
          <span>Symbols</span>
        </div>
        <div className="agent-side-command">
          <span className="agent-side-command-label">Proxy</span>
          <code>{proxyCommand}</code>
          <button className="btn-sm btn-secondary" onClick={() => { navigator.clipboard.writeText(proxyCommand); mcpLog.logOk("Copied proxy command", proxyCommand); }}>Copy</button>
        </div>
        <div className="agent-side-command">
          <span className="agent-side-command-label">Smoke</span>
          <code>{smokeCommand}</code>
          <button className="btn-sm btn-secondary" onClick={() => { navigator.clipboard.writeText(smokeCommand); mcpLog.logOk("Copied smoke command", smokeCommand); }}>Copy</button>
        </div>
      </section>

      <section className="agent-side-section">
        <div className="agent-side-section-title">Permission Policy</div>
        <div className="agent-policy-summary">
          <span>{policyTools.length || 0} tools</span>
          <span>{riskyToolCount} confirm-required</span>
        </div>
        <div className="agent-policy-list">
          {policyTools.slice(0, 8).map((tool) => (
            <div key={tool.name} className="agent-policy-row">
              <span>{tool.name}</span>
              <code>{tool.level}{tool.confirmRequired ? " + confirm" : ""}</code>
            </div>
          ))}
        </div>
      </section>

      <section className="agent-side-section">
        <div className="agent-side-section-title">Workspace Health</div>
        <div className="agent-policy-summary">
          <span>{workspaceOk}/{workspaceHealthItems.length || 0} OK</span>
          <button className="btn-sm btn-secondary" onClick={refreshSessionHealth}>Check</button>
          <button className="btn-sm btn-secondary" onClick={copyDebugReport}>Copy Report</button>
        </div>
        <div className="agent-workspace-health-list">
          {workspaceHealthItems.map((item) => (
            <div key={item.id} className={`agent-workspace-health-row ${item.status}`}>
              <span>{item.label}</span>
              <strong>{item.status}</strong>
              <small title={item.message}>{item.message}</small>
            </div>
          ))}
          {workspaceHealthItems.length === 0 && <div className="agent-health-warning">Click Check to inspect current workspace paths.</div>}
        </div>
      </section>

      <section className="agent-side-section">
        <div className="agent-side-section-title">{t.agentDebugInspector || "Agent Debug Inspector"}</div>
        <button
          className="btn-sm btn-accent agent-side-inspector-btn"
          onClick={() => { void openAgentDebugInspector(); }}
          style={{ width: "100%", marginBottom: 8 }}
        >
          {t.openInspectorWindow || "打开调试窗口"}
        </button>
        <label className="agent-side-toggle">
          <input
            type="checkbox"
            checked={autoOpenInspector}
            onChange={(e) => onAutoOpenInspectorChange(e.target.checked)}
          />
          <span>{t.autoOpenInspector || "启动 MCP 时自动打开调试窗口"}</span>
        </label>
      </section>

      <button className="btn-sm btn-secondary agent-side-open-modal" onClick={onOpenModal}>
        {t.agentBridge}
      </button>
    </div>
  );
}
