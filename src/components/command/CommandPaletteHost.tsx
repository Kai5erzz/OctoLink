import type { CommandAction } from "./CommandPaletteModal";
import { CommandPaletteModal } from "./CommandPaletteModal";
import { groupCommandActions, GROUP_ICONS } from "../../app/workspaceUtils";
import { formatShortcut } from "../../app/keyboardHelpers";

interface CommandPaletteHostProps {
  commandPaletteOpen: boolean;
  commandQuery: string;
  commandSelectedIdx: number;
  getCommandActions: () => CommandAction[];
  getFilteredCommandActions: (getActions: () => CommandAction[]) => CommandAction[];
  t: Record<string, string>;
  setCommandPaletteOpen: (open: boolean) => void;
  setCommandQuery: (query: string) => void;
  setCommandSelectedIdx: (idx: number) => void;
}

export function CommandPaletteHost({
  commandPaletteOpen,
  commandQuery,
  commandSelectedIdx,
  getCommandActions,
  getFilteredCommandActions,
  t,
  setCommandPaletteOpen,
  setCommandQuery,
  setCommandSelectedIdx,
}: CommandPaletteHostProps) {
  if (!commandPaletteOpen) return null;

  const filtered = getFilteredCommandActions(getCommandActions);
  const grouped = groupCommandActions(filtered);

  return (
    <CommandPaletteModal
      t={t}
      commandQuery={commandQuery}
      commandSelectedIdx={commandSelectedIdx}
      filtered={filtered}
      grouped={grouped}
      groupIcons={GROUP_ICONS}
      formatShortcut={formatShortcut}
      onClose={() => setCommandPaletteOpen(false)}
      onQueryChange={(q) => { setCommandQuery(q); setCommandSelectedIdx(0); }}
      onSelectedIdxChange={setCommandSelectedIdx}
      onSelectAction={(a) => { a.run(); setCommandPaletteOpen(false); }}
    />
  );
}
