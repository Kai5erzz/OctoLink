import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import type { I18nDict } from "../../app/i18n";

export type DebugSnapshotTab = "json" | "prompt" | "errors" | "watch";

interface DebugSnapshotModalProps {
  debugSnapshotTab: DebugSnapshotTab;
  snapshot: {
    errors: string[];
    watch: { variables: Array<{ expression: string; value: string | null; status: string; group: string }> };
  };
  prompt: string;
  t: I18nDict;
  onClose: () => void;
  onSnapshotTabChange: (tab: DebugSnapshotTab) => void;
  onSetProfileMessage: (msg: { type: "info" | "error" | "success"; text: string }) => void;
}

export function DebugSnapshotModal({
  debugSnapshotTab,
  snapshot,
  prompt,
  t,
  onClose,
  onSnapshotTabChange,
  onSetProfileMessage,
}: DebugSnapshotModalProps) {
  return (
    <div className="settings-backdrop" onClick={onClose}>
      <div className="settings-modal snapshot-modal" onClick={(e) => e.stopPropagation()}>
        <div className="settings-header">
          <h2>{t.debugSnapshot}</h2>
          <div style={{ display: "flex", gap: 8 }}>
            <button className="btn-sm btn-secondary" onClick={() => { navigator.clipboard.writeText(JSON.stringify(snapshot, null, 2)); onSetProfileMessage({ type: "success", text: t.copied }); }}>{t.copyJson}</button>
            <button className="btn-sm btn-secondary" onClick={async () => { try { const p = await save({ filters: [{ name: "JSON", extensions: ["json"] }] }) as string | null; if (p) await invoke("write_text_file", { path: p, contents: JSON.stringify(snapshot, null, 2) }); onSetProfileMessage({ type: "success", text: t.profileSaved }); } catch (e) { onSetProfileMessage({ type: "error", text: String(e) }); } }}>{t.saveJson}</button>
            <button className="settings-close" onClick={onClose}>&times;</button>
          </div>
        </div>
        <div className="snapshot-tabs">
          <button className={`snapshot-tab${debugSnapshotTab === "json" ? " active" : ""}`} onClick={() => onSnapshotTabChange("json")}>JSON</button>
          <button className={`snapshot-tab${debugSnapshotTab === "prompt" ? " active" : ""}`} onClick={() => onSnapshotTabChange("prompt")}>Agent Prompt</button>
          <button className={`snapshot-tab${debugSnapshotTab === "errors" ? " active" : ""}`} onClick={() => onSnapshotTabChange("errors")}>{t.errors}</button>
          <button className={`snapshot-tab${debugSnapshotTab === "watch" ? " active" : ""}`} onClick={() => onSnapshotTabChange("watch")}>{t.watchVariables}</button>
        </div>
        <div className="snapshot-content">
          {debugSnapshotTab === "json" && (
            <pre className="snapshot-json">{JSON.stringify(snapshot, null, 2)}</pre>
          )}
          {debugSnapshotTab === "prompt" && (
            <>
              <pre className="snapshot-json">{prompt}</pre>
              <div className="snapshot-actions">
                <button className="btn-sm btn-accent" onClick={() => { navigator.clipboard.writeText(prompt); onSetProfileMessage({ type: "success", text: t.agentPromptCopied }); }}>{t.copyAgentPrompt}</button>
              </div>
            </>
          )}
          {debugSnapshotTab === "errors" && (
            <div className="snapshot-error-list">
              {snapshot.errors.length === 0 ? <p className="watch-hint">{t.noErrors}</p> : snapshot.errors.map((e, i) => <div key={i} className="error" style={{ marginBottom: 4 }}>{e}</div>)}
            </div>
          )}
          {debugSnapshotTab === "watch" && (
            <table className="snapshot-table">
              <thead><tr><th>{t.expression}</th><th>Value</th><th>Status</th><th>{t.groupMode}</th></tr></thead>
              <tbody>
                {snapshot.watch.variables.map((v, i) => (
                  <tr key={i}>
                    <td className="mono">{v.expression}</td>
                    <td className="mono">{v.value ?? "—"}</td>
                    <td><span className={`badge ${v.status === "ok" ? "badge-ok" : v.status === "error" ? "badge-missing" : v.status === "stale" ? "badge-stale" : "badge-neutral"}`}>{v.status}</span></td>
                    <td>{v.group}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
