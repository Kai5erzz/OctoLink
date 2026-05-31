import type { I18nDict } from "../../app/i18n";
import type { AgentSnapshot } from "../../app/agentSnapshot";
import { buildAgentPromptFromSnapshot } from "../../app/agentSnapshot";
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
  onClose,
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
  onClose: () => void;
}) {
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
        setProfileMessage({ type: "success", text: t.copied });
      }}
      onCopyAgentPrompt={() => {
        const s = buildAgentSnapshot();
        const p = buildAgentPromptFromSnapshot(s);
        navigator.clipboard.writeText(p);
        setProfileMessage({ type: "success", text: t.agentPromptCopied });
      }}
    />
  );
}
