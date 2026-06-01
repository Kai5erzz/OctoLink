import { useState } from "react";

export type DebugSnapshotTab = "json" | "prompt" | "errors" | "watch";

export function useDebugSnapshot() {
  const [debugSnapshotOpen, setDebugSnapshotOpen] = useState(false);
  const [debugSnapshotTab, setDebugSnapshotTab] = useState<DebugSnapshotTab>("json");

  return { debugSnapshotOpen, setDebugSnapshotOpen, debugSnapshotTab, setDebugSnapshotTab };
}
