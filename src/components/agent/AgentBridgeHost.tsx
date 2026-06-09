import { useState, useEffect, useCallback } from "react";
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

  const refreshMcpStatus = useCallback(async () => {
    try {
      const s = await getMcpStatus();
      setMcpStatus(s);
      mcpLog.logOk("MCP status refreshed", `running=${s.running}, port=${s.port ?? mcpPort}`);
    } catch (err) {
      mcpLog.logErr("MCP status refresh failed", String(err));
    }
  }, [mcpLog, mcpPort]);

  // Poll MCP status every 5s while modal is open
  useEffect(() => {
    if (!agentBridgeOpen) return;
    refreshMcpStatus();
    const id = setInterval(refreshMcpStatus, 5000);
    return () => clearInterval(id);
  }, [agentBridgeOpen, refreshMcpStatus]);

  const handleMcpStart = useCallback(async () => {
    mcpLog.logInfo("MCP start", `port ${mcpPort}`);
    try {
      const s = await startMcpServer(mcpPort);
      setMcpStatus(s);
      mcpLog.logOk("MCP started", `port ${s.port ?? mcpPort}`);
      // MCP 启动成功后，根据设置自动打开 Inspector
      if (autoOpenInspector) {
        try {
          await openAgentDebugInspector();
          mcpLog.logOk("Inspector opened", "auto-open on MCP start");
        } catch (inspErr) {
          mcpLog.logErr("Inspector auto-open failed", String(inspErr));
        }
      }
    } catch (err) {
      mcpLog.logErr("MCP start failed", String(err));
    }
  }, [mcpPort, mcpLog, autoOpenInspector]);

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
      onMcpRefresh={refreshMcpStatus}
    />
  );
}
