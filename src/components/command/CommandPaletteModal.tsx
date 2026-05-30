
export interface CommandAction {
  id: string;
  title: string;
  subtitle?: string;
  group: string;
  keywords: string[];
  enabled: boolean;
  run: () => void | Promise<void>;
  shortcut?: string;
  preventInInput?: boolean;
}

interface CommandPaletteModalProps {
  t: Record<string, string>;
  commandQuery: string;
  commandSelectedIdx: number;
  filtered: CommandAction[];
  grouped: Record<string, CommandAction[]>;
  groupIcons: Record<string, string>;
  formatShortcut: (shortcut: string) => string;
  onClose: () => void;
  onQueryChange: (query: string) => void;
  onSelectedIdxChange: (idx: number) => void;
  onSelectAction: (action: CommandAction) => void;
}

export function CommandPaletteModal({
  t,
  commandQuery,
  commandSelectedIdx,
  filtered,
  grouped,
  groupIcons,
  formatShortcut,
  onClose,
  onQueryChange,
  onSelectedIdxChange,
  onSelectAction,
}: CommandPaletteModalProps) {
  const clampedIdx = Math.min(commandSelectedIdx, Math.max(0, filtered.length - 1));
  let globalIdx = 0;

  return (
    <div className="settings-backdrop" onClick={onClose}>
      <div className="command-palette-modal" onClick={(e) => e.stopPropagation()}>
        <div className="command-palette-header">
          <div>
            <h2>{t.commandPalette}</h2>
            <p>Ctrl+K / Ctrl+Shift+P</p>
          </div>
          <button className="settings-close" onClick={onClose}>&times;</button>
        </div>
        <div className="command-palette-search-row">
          <span className="command-palette-search-icon">⌘</span>
          <input
            className="command-palette-input"
            type="text"
            placeholder={t.commandPaletteHint}
            value={commandQuery}
            onChange={(e) => { onQueryChange(e.target.value); onSelectedIdxChange(0); }}
            onKeyDown={(e) => {
              if (e.key === "Escape") { onClose(); return; }
              if (e.key === "ArrowDown") { e.preventDefault(); onSelectedIdxChange(Math.min(commandSelectedIdx + 1, filtered.length - 1)); }
              if (e.key === "ArrowUp") { e.preventDefault(); onSelectedIdxChange(Math.max(commandSelectedIdx - 1, 0)); }
              if (e.key === "Enter" && filtered[clampedIdx]?.enabled) {
                onSelectAction(filtered[clampedIdx]);
              }
            }}
            autoFocus
          />
        </div>
        <div className="command-palette-list">
          {filtered.length === 0 && <div className="command-palette-empty">No matching commands</div>}
          {Object.entries(grouped).map(([group, actions]) => (
            <div key={group} className="command-palette-section">
              <div className="command-palette-section-title">{group}</div>
              {actions.map((a) => {
                const idx = globalIdx++;
                return (
                  <div
                    key={a.id}
                    className={`command-palette-item${idx === clampedIdx ? " active" : ""}${!a.enabled ? " disabled" : ""}`}
                    onClick={() => { if (a.enabled) { onSelectAction(a); } }}
                  >
                    <span className="command-palette-icon">{groupIcons[group] || "●"}</span>
                    <div className="command-palette-text">
                      <span className="command-palette-title">{a.title}</span>
                      {a.subtitle && <span className="command-palette-subtitle">{a.subtitle}</span>}
                    </div>
                    <div className="command-palette-meta">
                      {a.shortcut && <span className="command-shortcut">{formatShortcut(a.shortcut)}</span>}
                      <span className="command-palette-tag">{group}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
        <div className="command-palette-footer">{t.commandPaletteFooter}</div>
      </div>
    </div>
  );
}
