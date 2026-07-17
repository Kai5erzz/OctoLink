import { useEffect, useState } from "react";
import { defaultPidApiSettings, type PidAgentApiSettings } from "./pidAgent";

const PID_API_KEY = "octolink.pidAgent.api.v1";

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
    const stored = Number(localStorage.getItem("octolink.agentSnapshotIntervalMs") || "1000");
    return Number.isFinite(stored) ? Math.max(1000, stored) : 1000;
  });
  const [agentLastWriteMs, setAgentLastWriteMs] = useState<number | null>(null);
  const [agentBridgeError, setAgentBridgeError] = useState("");
  const [autoOpenInspector, setAutoOpenInspector] = useState(() => {
    return localStorage.getItem("octolink.autoOpenInspector.v2") === "true";
  });
  const [agentApiSettings, setAgentApiSettings] = useState<PidAgentApiSettings>(() => {
    const fallback = defaultPidApiSettings();
    try {
      const raw = localStorage.getItem(PID_API_KEY);
      return raw ? { ...fallback, ...JSON.parse(raw) } : fallback;
    } catch {
      return fallback;
    }
  });

  useEffect(() => { localStorage.setItem("octolink.agentBridgeEnabled", String(agentBridgeEnabled)); }, [agentBridgeEnabled]);
  useEffect(() => { localStorage.setItem("octolink.agentSnapshotPath", agentSnapshotPath); }, [agentSnapshotPath]);
  useEffect(() => { localStorage.setItem("octolink.agentSnapshotIntervalMs", String(agentSnapshotIntervalMs)); }, [agentSnapshotIntervalMs]);
  useEffect(() => { localStorage.setItem("octolink.autoOpenInspector.v2", String(autoOpenInspector)); }, [autoOpenInspector]);
  useEffect(() => { localStorage.setItem(PID_API_KEY, JSON.stringify(agentApiSettings)); }, [agentApiSettings]);

  const updateAgentApiSettings = (patch: Partial<PidAgentApiSettings>) => {
    setAgentApiSettings((prev) => ({ ...prev, ...patch }));
  };

  return {
    agentBridgeOpen, setAgentBridgeOpen,
    agentBridgeEnabled, setAgentBridgeEnabled,
    agentSnapshotPath, setAgentSnapshotPath,
    agentSnapshotIntervalMs, setAgentSnapshotIntervalMs,
    agentLastWriteMs, setAgentLastWriteMs,
    agentBridgeError, setAgentBridgeError,
    autoOpenInspector, setAutoOpenInspector,
    agentApiSettings, setAgentApiSettings, updateAgentApiSettings,
  };
}
