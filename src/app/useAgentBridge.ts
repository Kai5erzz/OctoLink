import { useEffect, useState } from "react";

/**
 * Agent Bridge modal state + localStorage persistence.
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
  const [autoOpenInspector, setAutoOpenInspector] = useState(() => {
    return localStorage.getItem("octolink.autoOpenInspector.v2") === "true";
  });

  useEffect(() => { localStorage.setItem("octolink.agentBridgeEnabled", String(agentBridgeEnabled)); }, [agentBridgeEnabled]);
  useEffect(() => { localStorage.setItem("octolink.agentSnapshotPath", agentSnapshotPath); }, [agentSnapshotPath]);
  useEffect(() => { localStorage.setItem("octolink.agentSnapshotIntervalMs", String(agentSnapshotIntervalMs)); }, [agentSnapshotIntervalMs]);
  useEffect(() => { localStorage.setItem("octolink.autoOpenInspector.v2", String(autoOpenInspector)); }, [autoOpenInspector]);

  return {
    agentBridgeOpen, setAgentBridgeOpen,
    agentBridgeEnabled, setAgentBridgeEnabled,
    agentSnapshotPath, setAgentSnapshotPath,
    agentSnapshotIntervalMs, setAgentSnapshotIntervalMs,
    agentLastWriteMs, setAgentLastWriteMs,
    agentBridgeError, setAgentBridgeError,
    autoOpenInspector, setAutoOpenInspector,
  };
}
