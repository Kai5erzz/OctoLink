import { buildAgentPromptFromSnapshot } from "../../app/agentSnapshot";
import type { AgentSnapshot } from "../../app/agentSnapshot";
import type { I18nDict } from "../../app/i18n";
import { DebugSnapshotModal } from "./DebugSnapshotModal";
import type { DebugSnapshotTab } from "./DebugSnapshotModal";

interface DebugSnapshotHostProps {
  debugSnapshotOpen: boolean;
  debugSnapshotTab: DebugSnapshotTab;
  buildAgentSnapshot: () => AgentSnapshot;
  t: I18nDict;
  onClose: () => void;
  onSnapshotTabChange: (tab: DebugSnapshotTab) => void;
  onSetProfileMessage: (msg: { type: "info" | "error" | "success"; text: string }) => void;
}

export function DebugSnapshotHost({
  debugSnapshotOpen,
  debugSnapshotTab,
  buildAgentSnapshot,
  t,
  onClose,
  onSnapshotTabChange,
  onSetProfileMessage,
}: DebugSnapshotHostProps) {
  if (!debugSnapshotOpen) return null;

  const snapshot = buildAgentSnapshot();
  const prompt = buildAgentPromptFromSnapshot(snapshot);

  return (
    <DebugSnapshotModal
      debugSnapshotTab={debugSnapshotTab}
      snapshot={snapshot}
      prompt={prompt}
      t={t}
      onClose={onClose}
      onSnapshotTabChange={onSnapshotTabChange}
      onSetProfileMessage={onSetProfileMessage}
    />
  );
}
