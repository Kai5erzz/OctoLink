import { useState } from "react";
import { open, save } from "@tauri-apps/plugin-dialog";
import { readTextFile, writeTextFile } from "./tauriApi";
import { sanitizeFileName } from "./workspaceUtils";
import { buildSessionFromParams, type OctoLinkSession } from "./sessionHelpers";
import type { SessionMarker } from "../types/plot";
import type { WatchVariable } from "../types/gdb";
import type { WorkspaceLayout } from "./workspaceUtils";

export function useSession(deps: {
  watchHistoryRef: React.MutableRefObject<Record<string, import("../types/plot").WatchSamplePoint[]>>;
  watchSessionIdRef: React.MutableRefObject<number>;
  setChartVersion: React.Dispatch<React.SetStateAction<number>>;
  setWorkspaceLayout: React.Dispatch<React.SetStateAction<WorkspaceLayout>>;
  wsLayoutRef: React.MutableRefObject<WorkspaceLayout>;
  currentProfileName: string;
  elfPath: string;
  watchVars: WatchVariable[];
  chartVisibleIds: Record<string, boolean>;
  language: string;
  setProfileMessage: React.Dispatch<React.SetStateAction<{ type: "info" | "error" | "success"; text: string } | null>>;
  t: Record<string, string>;
}) {
  const [sessionName, setSessionName] = useState(() => `Session ${new Date().toLocaleDateString()}`);
  const [sessionNotes, setSessionNotes] = useState("");
  const [sessionStartedAt, setSessionStartedAt] = useState(() => new Date().toISOString());
  const [sessionMarkers, setSessionMarkers] = useState<SessionMarker[]>([]);

  function buildSession(): OctoLinkSession {
    return buildSessionFromParams({
      name: sessionName,
      startedAt: sessionStartedAt,
      profileName: deps.currentProfileName,
      elfPath: deps.elfPath,
      markers: sessionMarkers,
      watchVars: deps.watchVars,
      chartVisibleIds: deps.chartVisibleIds,
      layout: deps.wsLayoutRef.current,
      notes: sessionNotes,
    });
  }

  async function saveSession() {
    try {
      const session = buildSession();
      const defaultName = `${sanitizeFileName(sessionName)}.octosession.json`;
      const selectedPath = await save({ title: "Save Session", defaultPath: defaultName, filters: [{ name: "OctoLink Session", extensions: ["octosession.json"] }] }) as string | null;
      if (!selectedPath) return;
      await writeTextFile(selectedPath, JSON.stringify(session, null, 2));
      deps.setProfileMessage({ type: "success", text: deps.language === "zh" ? "会话已保存" : "Session saved" });
    } catch (e) { deps.setProfileMessage({ type: "error", text: String(e) }); }
  }

  async function openSession() {
    try {
      const selectedPath = await open({ title: "Open Session", filters: [{ name: "OctoLink Session", extensions: ["octosession.json"] }] }) as string | null;
      if (!selectedPath) return;
      const contents = await readTextFile(selectedPath);
      const session = JSON.parse(contents) as OctoLinkSession;
      if (session.schemaVersion !== 1) { deps.setProfileMessage({ type: "error", text: "Unsupported session version" }); return; }
      setSessionName(session.name);
      setSessionNotes(session.notes || "");
      setSessionStartedAt(session.startedAt);
      if (session.markers) setSessionMarkers(session.markers);
      if (session.layout) { deps.setWorkspaceLayout(session.layout); deps.wsLayoutRef.current = session.layout; }
      deps.setProfileMessage({ type: "success", text: deps.language === "zh" ? "会话已加载" : "Session loaded" });
    } catch (e) { deps.setProfileMessage({ type: "error", text: String(e) }); }
  }

  function newSession() {
    const yn = window.confirm(deps.language === "zh" ? "新建会话将清空 markers 和历史数据，继续？" : "New session will clear markers and history. Continue?");
    if (!yn) return;
    setSessionMarkers([]);
    deps.watchHistoryRef.current = {};
    deps.setChartVersion(v => v + 1);
    setSessionName(`Session ${new Date().toLocaleDateString()}`);
    setSessionNotes("");
    setSessionStartedAt(new Date().toISOString());
  }

  function addSessionMarker(label: string) {
    const marker: SessionMarker = {
      id: `marker-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      t: Date.now(),
      label,
      sessionId: deps.watchSessionIdRef.current,
    };
    setSessionMarkers((prev) => [...prev, marker]);
  }

  return {
    sessionName, setSessionName,
    sessionNotes, setSessionNotes,
    sessionStartedAt, setSessionStartedAt,
    sessionMarkers, setSessionMarkers,
    buildSession,
    saveSession,
    openSession,
    newSession,
    addSessionMarker,
  };
}
