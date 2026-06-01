import { useState, useEffect } from "react";

/**
 * Agent Bridge modal state + localStorage persistence.
 * Safe extraction: self-contained UI state with no refs, no Tauri API calls,
 * and no coupling to startup restore, profile/workspace apply, GDB/OpenOCD
 * connection, watch polling, serial batching, or variable tree loading.
 */
export function useAgentBridge() {
  const [agentBridgeOpen, setAgentBridgeOpen] = useState(false);
  const [agentBridgeEnabled, setAgentBridgeEnabled] = useState(() => {
    return localStorage.getItem("octolink.agentBridgeEnabled") === "true";
  });
  const [agentSnapshotPath, setAgentSnapshotPath] = useState(() => {
    return localStorage.getItem("octolink.agentSnapshotPath") || "";
  });
  const [agentSnapshotIntervalMs, setAgentSnapshotIntervalMs] = useState(() => {
    return Number(localStorage.getItem("octolink.agentSnapshotIntervalMs") || "1000");
  });
  const [agentLastWriteMs, setAgentLastWriteMs] = useState<number | null>(null);
  const [agentBridgeError, setAgentBridgeError] = useState("");

  useEffect(() => { localStorage.setItem("octolink.agentBridgeEnabled", String(agentBridgeEnabled)); }, [agentBridgeEnabled]);
  useEffect(() => { localStorage.setItem("octolink.agentSnapshotPath", agentSnapshotPath); }, [agentSnapshotPath]);
  useEffect(() => { localStorage.setItem("octolink.agentSnapshotIntervalMs", String(agentSnapshotIntervalMs)); }, [agentSnapshotIntervalMs]);

  return {
    agentBridgeOpen, setAgentBridgeOpen,
    agentBridgeEnabled, setAgentBridgeEnabled,
    agentSnapshotPath, setAgentSnapshotPath,
    agentSnapshotIntervalMs, setAgentSnapshotIntervalMs,
    agentLastWriteMs, setAgentLastWriteMs,
    agentBridgeError, setAgentBridgeError,
  };
}
