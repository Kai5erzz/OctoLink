import { useCallback, useEffect, useRef, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import type { I18nDict } from "../../app/i18n";
import type { McpServerStatus } from "../../types/gdb";
import {
  checkWorkspaceHealth,
  getDefaultMcpProxyPath,
  getMcpPermissionPolicySnapshot,
  getMcpSessionHealthSnapshot,
  getMcpStatus,
  openAgentDebugInspector,
  startMcpServer,
  stopMcpServer,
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
  const [snapshotOpen, setSnapshotOpen] = useState(false);
  const [mcpOpen, setMcpOpen] = useState(false);
  const { logOk, logWarn, logErr, logInfo } = mcpLog;
  const statusRefreshInFlightRef = useRef(false);
  const healthRefreshInFlightRef = useRef(false);
  const workspaceHealthRef = useRef(workspaceHealth);
  const defaultProxyPathRef = useRef(defaultProxyPath);
  const mcpPortRef = useRef(mcpPort);
  workspaceHealthRef.current = workspaceHealth;
  defaultProxyPathRef.current = defaultProxyPath;
  mcpPortRef.current = mcpPort;

  const policyTools = permissionPolicy?.tools ?? [];
  const workspaceOk = workspaceHealthItems.filter((item) => item.status === "ok").length;
  const healthName = String(sessionHealth?.health ?? (mcpStatus?.running ? "degraded" : "needs_mcp"));
  const proxyCommand = `${defaultProxyPath || "octolink-mcp-proxy.exe"} --port ${mcpPort}`;

  const refreshSessionHealth = useCallback(async (options?: { log?: boolean }) => {
    if (healthRefreshInFlightRef.current) return;
    healthRefreshInFlightRef.current = true;
    try {
      const [health, policy, workspaceItems] = await Promise.all([
        getMcpSessionHealthSnapshot(),
        getMcpPermissionPolicySnapshot(),
        checkWorkspaceHealth({
          ...workspaceHealthRef.current,
          mcpProxyPath: defaultProxyPathRef.current,
        }),
      ]);
      setSessionHealth(health);
      setPermissionPolicy(policy);
      setWorkspaceHealthItems(workspaceItems);
      if (options?.log) logOk("MCP health refreshed", `health=${health.health ?? "-"}`);
    } catch (err) {
      if (options?.log) logWarn("MCP health refresh failed", String(err));
    } finally {
      healthRefreshInFlightRef.current = false;
    }
  }, [logOk, logWarn]);

  const refreshMcpStatus = useCallback(async (options?: { log?: boolean; includeHealth?: boolean }) => {
    if (statusRefreshInFlightRef.current) return;
    statusRefreshInFlightRef.current = true;
    try {
      const status = await getMcpStatus();
      setMcpStatus(status);
      if (status.port) setMcpPort(status.port);
      if (options?.log) {
        logOk("MCP status refreshed", `running=${status.running}, port=${status.port ?? mcpPortRef.current}`);
      }
    } catch (err) {
      if (options?.log) logErr("MCP status refresh failed", String(err));
    } finally {
      statusRefreshInFlightRef.current = false;
    }
    if (options?.includeHealth) void refreshSessionHealth({ log: options.log });
  }, [logOk, logErr, refreshSessionHealth]);

  useEffect(() => {
    void refreshMcpStatus();
    const id = window.setInterval(refreshMcpStatus, 5000);
    return () => window.clearInterval(id);
  }, [refreshMcpStatus]);

  useEffect(() => {
    if (mcpOpen) void refreshSessionHealth();
  }, [mcpOpen, refreshSessionHealth]);

  useEffect(() => {
    getDefaultMcpProxyPath()
      .then(setDefaultProxyPath)
      .catch(() => setDefaultProxyPath(""));
  }, []);

  const handleMcpToggle = useCallback(async () => {
    try {
      if (mcpStatus?.running) {
        logInfo("MCP stop");
        const stopped = await stopMcpServer();
        setMcpStatus(stopped);
        setSessionHealth(null);
        logOk("MCP stopped");
        return;
      }
      logInfo("MCP start", `port ${mcpPort}`);
      const started = await startMcpServer(mcpPort);
      setMcpStatus(started);
      logOk("MCP started", `port ${started.port ?? mcpPort}`);
      if (mcpOpen) void refreshSessionHealth({ log: true });
      if (autoOpenInspector) {
        await openAgentDebugInspector();
        logOk("Inspector opened", "auto-open on MCP start");
      }
    } catch (err) {
      logErr("MCP toggle failed", String(err));
    }
  }, [autoOpenInspector, logErr, logInfo, logOk, mcpOpen, mcpPort, mcpStatus?.running, refreshSessionHealth]);

  return (
    <div className="side-panel-stack agent-compact-panel">
      <section className="side-card-primary agent-enable-card">
        <div className="agent-side-title-row">
          <span className="agent-side-title">{t.agentBridge}</span>
          <span className={"agent-side-pill" + (enabled ? " active" : "")}>{enabled ? t.enabled : t.disabled}</span>
        </div>
        <label className="agent-side-toggle">
          <input type="checkbox" checked={enabled} onChange={(e) => onEnabledChange(e.target.checked)} />
          <span>{t.enableAgentBridge}</span>
        </label>
      </section>

      <section className="side-section-flat">
        <div className="side-section-rule"><span>// health</span></div>
        <div className="agent-health-grid compact">
          <span>GDB <strong>{sessionHealth?.gdbRunning ? "OK" : "-"}</strong></span>
          <span>OpenOCD <strong>{sessionHealth?.openocdRunning ? "OK" : "-"}</strong></span>
          <span>Target <strong>{String(sessionHealth?.targetState ?? "-")}</strong></span>
          <span>MCP <strong>{mcpStatus?.running ? "OK" : "-"}</strong></span>
          <span>Tools <strong>{policyTools.length || 0}</strong></span>
          <span>Paths <strong>{workspaceOk}/{workspaceHealthItems.length || 0}</strong></span>
        </div>
      </section>

      <div className="side-action-row">
        <button className={mcpStatus?.running ? "btn-secondary" : "btn-accent"} onClick={handleMcpToggle}>
          {mcpStatus?.running ? t.mcpStop : t.mcpStart}
        </button>
        <button className="btn-secondary" onClick={() => { void refreshMcpStatus({ log: true, includeHealth: mcpOpen }); }}>{t.mcpRefresh}</button>
        <button className="btn-secondary" onClick={() => { void openAgentDebugInspector(); }}>
          {t.agentDebugInspector || "Inspector"}
        </button>
      </div>

      <section className="side-collapse">
        <button className="side-collapse-trigger" onClick={() => setSnapshotOpen((v) => !v)}>
          <span>Snapshot</span>
          <span className={snapshotOpen ? "open" : ""}>v</span>
        </button>
        {snapshotOpen && (
          <div className="side-collapse-body">
            <label className="side-field">
              <span>{t.snapshotPath}</span>
              <div className="side-input-row">
                <input type="text" value={snapshotPath} onChange={(e) => onSnapshotPathChange(e.target.value)} placeholder="snapshot.json" />
                <button
                  className="side-inline-button"
                  onClick={async () => {
                    try {
                      const path = await save({ filters: [{ name: "JSON", extensions: ["json"] }] }) as string | null;
                      if (path) onSnapshotPathChange(path);
                    } catch {}
                  }}
                >
                  {t.browse}
                </button>
              </div>
            </label>
            <label className="side-field">
              <span>{t.snapshotInterval}</span>
              <input
                type="number"
                min={1000}
                step={250}
                value={snapshotIntervalMs}
                onChange={(e) => onSnapshotIntervalMsChange(Math.max(1000, Number(e.target.value) || 1000))}
              />
            </label>
            <div className="side-action-row">
              <button className="btn-secondary" onClick={onWriteOnce}>{t.writeOnce}</button>
              <button className="btn-secondary" onClick={onCopyJson}>{t.copyJson}</button>
              <button className="btn-secondary" onClick={onCopyAgentPrompt}>{t.copyAgentPrompt}</button>
            </div>
            <div className="agent-side-meta">
              <span>{t.lastWrite}</span>
              <strong>{lastWriteMs ? new Date(lastWriteMs).toLocaleTimeString() : "-"}</strong>
            </div>
            {error && <div className="error">{error}</div>}
          </div>
        )}
      </section>

      <section className="side-collapse">
        <button className="side-collapse-trigger" onClick={() => setMcpOpen((v) => !v)}>
          <span>MCP</span>
          <span className={mcpOpen ? "open" : ""}>v</span>
        </button>
        {mcpOpen && (
          <div className="side-collapse-body">
            <label className="side-field">
              <span>{t.mcpPort}</span>
              <input
                type="number"
                value={mcpPort}
                disabled={mcpStatus?.running}
                onChange={(e) => setMcpPort(Math.max(1, Math.min(65535, Number(e.target.value) || 48731)))}
              />
            </label>
            <label className="agent-side-toggle">
              <input checked={autoOpenInspector} type="checkbox" onChange={(e) => onAutoOpenInspectorChange(e.target.checked)} />
              <span>{t.autoOpenInspector || "Auto open Inspector"}</span>
            </label>
            <div className="side-command-preview">
              <span>Proxy</span>
              <code>{proxyCommand}</code>
            </div>
            <div className="agent-side-meta">
              <span>Health</span>
              <strong>{healthName}</strong>
            </div>
          </div>
        )}
      </section>

      <button className="side-collapse-trigger agent-side-open-modal" onClick={onOpenModal}>
        <span>{t.agentBridge}</span>
        <span>...</span>
      </button>
    </div>
  );
}
