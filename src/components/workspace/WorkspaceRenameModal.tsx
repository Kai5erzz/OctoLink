import type { I18nDict } from "../../app/i18n";

export function WorkspaceRenameModal({
  draft,
  language,
  t,
  onDraftChange,
  onClose,
  onSubmit,
}: {
  draft: string;
  language: "zh" | "en";
  t: I18nDict;
  onDraftChange: (value: string) => void;
  onClose: () => void;
  onSubmit: () => void;
}) {
  return (
    <div className="settings-backdrop compact-modal-backdrop" onClick={onClose}>
      <form className="rename-workspace-modal" onClick={(e) => e.stopPropagation()} onSubmit={(e) => { e.preventDefault(); onSubmit(); }}>
        <div className="rename-workspace-header">
          <h2>{t.renameWorkspaceTitle}</h2>
          <button type="button" className="modal-close-button" onClick={onClose} aria-label="Close">&times;</button>
        </div>
        <label className="rename-workspace-field">
          <span>{t.workspaceName}</span>
          <input className="rename-workspace-input" value={draft} onChange={(e) => onDraftChange(e.target.value)}
            autoFocus onFocus={(e) => e.currentTarget.select()}
            placeholder={language === "zh" ? "输入工作区名称" : "Enter workspace name"} />
        </label>
        <div className="rename-workspace-hint">
          {language === "zh" ? "仅修改工作区显示名称，不会重命名文件。保存工作区后会写入 JSON。" : "This changes the workspace display name only. It does not rename the file. Save the workspace to write it to JSON."}
        </div>
        <div className="rename-workspace-actions">
          <button type="button" className="btn-secondary" onClick={onClose}>{t.cancel}</button>
          <button type="submit" className="btn-accent" disabled={!draft.trim()}>{t.rename}</button>
        </div>
      </form>
    </div>
  );
}
