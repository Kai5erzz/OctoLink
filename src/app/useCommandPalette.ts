import { useState } from "react";
import type { CommandAction } from "../components/command/CommandPaletteModal";

export function useCommandPalette() {
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [commandQuery, setCommandQuery] = useState("");
  const [commandSelectedIdx, setCommandSelectedIdx] = useState(0);

  function getFilteredCommandActions(getCommandActions: () => CommandAction[]): CommandAction[] {
    const actions = getCommandActions();
    if (!commandQuery.trim()) return actions;
    const q = commandQuery.toLowerCase();
    return actions.filter((a) =>
      a.title.toLowerCase().includes(q)
      || (a.subtitle || "").toLowerCase().includes(q)
      || a.group.toLowerCase().includes(q)
      || a.keywords.some((k) => k.includes(q))
    );
  }

  return {
    commandPaletteOpen,
    setCommandPaletteOpen,
    commandQuery,
    setCommandQuery,
    commandSelectedIdx,
    setCommandSelectedIdx,
    getFilteredCommandActions,
  };
}
