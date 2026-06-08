import { useCallback, useEffect, useState } from "react";
import { save, open } from "@tauri-apps/plugin-dialog";
import type { I18nDict } from "../../app/i18n";
import type { McpServerStatus, SetupClaudeProjectResult } from "../../types/gdb";
import { getDefaultMcpProxyPath, getMcpStatus, startMcpServer, stopMcpServer, setupClaudeOctolinkProject } from "../../app/tauriApi";
import { useMcpDebugLog } from "../../app/useMcpDebugLog";
import { McpDebugLog } from "./McpDebugLog";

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
}: AgentBridgeSidePanelProps) {
  const mcpLog = useMcpDebugLog();
  const [mcpStatus, setMcpStatus] = useState<McpServerStatus | null>(null);
  const [mcpPort, setMcpPort] = useState(48731);

  const [setupProjectPath, setSetupProjectPath] = useState("");
  const [setupInstallSkill, setSetupInstallSkill] = useState(true);
  const [setupResult, setSetupResult] = useState<SetupClaudeProjectResult | null>(null);
  const [setupLoading, setSetupLoading] = useState(false);
  const [defaultProxyPath, setDefaultProxyPath] = useState("");

  const proxyCommand = `${defaultProxyPath || "octolink-mcp-proxy.exe"} --port ${mcpPort}`;
  const smokeCommand = "powershell scripts/mcp-proxy-smoke.ps1 -Build";

  const refreshMcpStatus = useCallback(async () => {
    try {
      const status = await getMcpStatus();
      setMcpStatus(status);
      if (status.port) setMcpPort(status.port);
      mcpLog.logOk("MCP status refreshed", `running=${status.running}, port=${status.port ?? mcpPort}`);
    } catch (err) {
      mcpLog.logErr("MCP status refresh failed", String(err));
    }
  }, [mcpLog, mcpPort]);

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

  const handleMcpStart = useCallback(async () => {
    mcpLog.logInfo("MCP start", `port ${mcpPort}`);
    try {
      const s = await startMcpServer(mcpPort);
      setMcpStatus(s);
      mcpLog.logOk("MCP started", `port ${s.port ?? mcpPort}`);
    } catch (err) {
      mcpLog.logErr("MCP start failed", String(err));
    }
  }, [mcpPort, mcpLog]);

  const handleMcpStop = useCallback(async () => {
    mcpLog.logInfo("MCP stop");
    try {
      const s = await stopMcpServer();
      setMcpStatus(s);
      mcpLog.logOk("MCP stopped");
    } catch (err) {
      mcpLog.logErr("MCP stop failed", String(err));
    }
  }, [mcpLog]);

  const handleSetupProject = useCallback(async () => {
    if (!setupProjectPath) return;
    setSetupLoading(true);
    setSetupResult(null);
    mcpLog.logInfo("Claude project setup", setupProjectPath);
    try {
      const result = await setupClaudeOctolinkProject({
        projectPath: setupProjectPath,
        port: mcpPort,
        installSkill: setupInstallSkill,
      });
      setSetupResult(result);
      if (result.success) {
        mcpLog.logOk("Claude project setup done", `${result.filesGenerated.length} files`);
      } else {
        mcpLog.logErr("Claude project setup failed", result.error ?? undefined);
      }
    } catch (err) {
      setSetupResult({
        success: false,
        projectPath: setupProjectPath,
        proxyPath: "",
        mcpHost: "",
        port: 0,
        configName: "",
        filesGenerated: [],
        error: String(err),
      });
      mcpLog.logErr("Claude project setup error", String(err));
    } finally {
      setSetupLoading(false);
    }
  }, [setupProjectPath, mcpPort, setupInstallSkill, mcpLog]);

  const handleBrowseProjectDir = useCallback(async () => {
    try {
      const result = await open({ directory: true }) as string | null;
      if (typeof result === "string") setSetupProjectPath(result);
    } catch { /* user cancelled */ }
  }, []);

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
        <div className="agent-side-section-title">{t.claudeProjectSetup}</div>
        <p className="agent-side-desc">
          {t.claudeProjectSetupHint}
        </p>
        <div className="agent-side-field">
          <label>{t.claudeProjectPath}</label>
          <div className="agent-side-path-row path-input-row">
            <input
              type="text"
              value={setupProjectPath}
              onChange={(e) => setSetupProjectPath(e.target.value)}
              placeholder={t.claudeProjectPathPlaceholder}
            />
            <button className="browse-button" onClick={handleBrowseProjectDir}>{t.browse}</button>
          </div>
        </div>
        <label className="agent-side-toggle">
          <input
            type="checkbox"
            checked={setupInstallSkill}
            onChange={(e) => setSetupInstallSkill(e.target.checked)}
          />
          <span>{t.claudeInstallSkill}</span>
        </label>
        <div className="agent-side-actions">
          <button
            className="btn-sm btn-accent"
            onClick={handleSetupProject}
            disabled={!setupProjectPath || setupLoading}
          >
            {setupLoading ? t.claudeConfiguring : t.claudeConfigureProject}
          </button>
        </div>
        {setupResult && (
          <div className={"agent-side-mcp-status" + (setupResult.success ? " running" : "")}>
            <span className="agent-side-mcp-dot" />
            <span>{setupResult.success ? t.claudeSetupSuccess : t.claudeSetupFailed}</span>
          </div>
        )}
        {setupResult?.success && (
          <div style={{ fontSize: "11px", opacity: 0.8, marginTop: 4 }}>
            <strong>{t.generatedFiles}</strong>
            {setupResult.filesGenerated.map((f) => (
              <div key={f}>{f}</div>
            ))}
          </div>
        )}
        {setupResult?.error && (
          <div className="error" style={{ marginTop: 4 }}>{setupResult.error}</div>
        )}
      </section>

      <section className="agent-side-section">
        <McpDebugLog log={mcpLog} />
      </section>

      <button className="btn-sm btn-secondary agent-side-open-modal" onClick={onOpenModal}>
        {t.agentBridge}
      </button>
    </div>
  );
}
