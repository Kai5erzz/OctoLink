import { useState, useEffect, useCallback, useRef } from "react";
import type { I18nDict } from "../../app/i18n";
import type { AgentSnapshot } from "../../app/agentSnapshot";
import { buildAgentPromptFromSnapshot } from "../../app/agentSnapshot";
import type { McpServerStatus } from "../../types/gdb";
import { startMcpServer, stopMcpServer, getMcpStatus, openAgentDebugInspector } from "../../app/tauriApi";
import type { McpDebugLogApi } from "../../app/useMcpDebugLog";
import { AgentBridgeModal } from "./AgentBridgeModal";

export function AgentBridgeHost({
  agentBridgeOpen,
  agentBridgeEnabled,
  setAgentBridgeEnabled,
  agentSnapshotPath,
  setAgentSnapshotPath,
  agentSnapshotIntervalMs,
  setAgentSnapshotIntervalMs,
  agentLastWriteMs,
  agentBridgeError,
  buildAgentSnapshot,
  writeAgentSnapshot,
  t,
  setProfileMessage,
  mcpLog,
  onClose,
  autoOpenInspector,
}: {
  agentBridgeOpen: boolean;
  agentBridgeEnabled: boolean;
  setAgentBridgeEnabled: (v: boolean) => void;
  agentSnapshotPath: string;
  setAgentSnapshotPath: (v: string) => void;
  agentSnapshotIntervalMs: number;
  setAgentSnapshotIntervalMs: (v: number) => void;
  agentLastWriteMs: number | null;
  agentBridgeError: string;
  buildAgentSnapshot: () => AgentSnapshot;
  writeAgentSnapshot: () => void;
  t: I18nDict;
  setProfileMessage: (msg: { type: "error" | "info" | "success"; text: string } | null) => void;
  mcpLog: McpDebugLogApi;
  onClose: () => void;
  autoOpenInspector?: boolean;
}) {
  const [mcpStatus, setMcpStatus] = useState<McpServerStatus | null>(null);
  const [mcpPort, setMcpPort] = useState(48731);
  const refreshInFlightRef = useRef(false);
  const mcpPortRef = useRef(mcpPort);
  mcpPortRef.current = mcpPort;
  const { logOk, logErr, logInfo } = mcpLog;

  const refreshMcpStatus = useCallback(async (options?: { log?: boolean }) => {
    if (refreshInFlightRef.current) return;
    refreshInFlightRef.current = true;
    try {
      const s = await getMcpStatus();
      setMcpStatus(s);
      if (options?.log) {
        logOk("MCP status refreshed", `running=${s.running}, port=${s.port ?? mcpPortRef.current}`);
      }
    } catch (err) {
      if (options?.log) logErr("MCP status refresh failed", String(err));
    } finally {
      refreshInFlightRef.current = false;
    }
  }, [logOk, logErr]);

  // Poll MCP status every 5s while modal is open
  useEffect(() => {
    if (!agentBridgeOpen) return;
    refreshMcpStatus();
    const id = setInterval(refreshMcpStatus, 5000);
    return () => clearInterval(id);
  }, [agentBridgeOpen, refreshMcpStatus]);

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

  if (!agentBridgeOpen) return null;

  return (
    <AgentBridgeModal
      enabled={agentBridgeEnabled}
      onEnabledChange={setAgentBridgeEnabled}
      snapshotPath={agentSnapshotPath}
      onSnapshotPathChange={setAgentSnapshotPath}
      snapshotIntervalMs={agentSnapshotIntervalMs}
      onSnapshotIntervalMsChange={setAgentSnapshotIntervalMs}
      lastWriteMs={agentLastWriteMs}
      error={agentBridgeError}
      t={t}
      onClose={onClose}
      onWriteOnce={writeAgentSnapshot}
      onCopyJson={() => {
        const s = buildAgentSnapshot();
        navigator.clipboard.writeText(JSON.stringify(s, null, 2));
        mcpLog.logOk("Copied JSON snapshot");
        setProfileMessage({ type: "success", text: t.copied });
      }}
      onCopyAgentPrompt={() => {
        const s = buildAgentSnapshot();
        const p = buildAgentPromptFromSnapshot(s);
        navigator.clipboard.writeText(p);
        mcpLog.logOk("Copied agent prompt");
        setProfileMessage({ type: "success", text: t.agentPromptCopied });
      }}
      mcpStatus={mcpStatus}
      mcpPort={mcpPort}
      onMcpPortChange={setMcpPort}
      onMcpStart={handleMcpStart}
      onMcpStop={handleMcpStop}
      onMcpRefresh={() => refreshMcpStatus({ log: true })}
    />
  );
}
