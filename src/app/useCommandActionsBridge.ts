import { useEffect } from "react";
import type { CommandAction } from "../components/command/CommandPaletteModal";
import type { I18nDict } from "./i18n";
import { isEditableTarget, normalizeKeyCombo } from "./keyboardHelpers";
import { buildCommandActions, type CommandActionsState, type CommandActionsCallbacks } from "./commandActions";

export interface UseCommandActionsBridgeOptions {
  t: I18nDict;
  commandPaletteOpen: boolean;
  setCommandPaletteOpen: (v: boolean | ((prev: boolean) => boolean)) => void;
  setCommandQuery: (q: string) => void;
  setCommandSelectedIdx: (i: number) => void;
  commandActionsState: CommandActionsState;
  commandActionsCallbacks: CommandActionsCallbacks;
  setProfileMessage: (msg: { type: "error" | "info" | "success"; text: string } | null) => void;
  saveWorkspace: () => void;
  openWorkspace: () => void;
}

export function useCommandActionsBridge(options: UseCommandActionsBridgeOptions) {
  const {
    t,
    commandPaletteOpen, setCommandPaletteOpen,
    setCommandQuery, setCommandSelectedIdx,
    commandActionsState, commandActionsCallbacks,
    setProfileMessage,
    saveWorkspace, openWorkspace,
  } = options;

  function getCommandActions(): CommandAction[] {
    return buildCommandActions(t, commandActionsState, commandActionsCallbacks);
  }

  function runCommandAction(action: CommandAction) {
    if (!action.enabled) return;
    void Promise.resolve(action.run()).catch((e) => {
      console.error("[command action failed]", action.id, e);
      setProfileMessage({ type: "error", text: String(e) });
    });
  }

  // ── Unified keyboard shortcut handler ───────────────────────────────
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const combo = normalizeKeyCombo(e);
      const editable = isEditableTarget(e.target);

      // Command Palette: always available
      if (combo === "Ctrl+K" || combo === "Ctrl+Shift+P") {
        e.preventDefault(); e.stopPropagation();
        setCommandPaletteOpen((v) => combo === "Ctrl+K" ? !v : true);
        setCommandQuery(""); setCommandSelectedIdx(0);
        return;
      }

      // Command Palette open: Escape closes
      if (commandPaletteOpen && combo === "Escape") {
        e.preventDefault(); setCommandPaletteOpen(false); return;
      }

      // Ctrl+S: save workspace (always, even in input)
      if (combo === "Ctrl+S") {
        e.preventDefault(); e.stopPropagation();
        void saveWorkspace(); return;
      }

      // Ctrl+O: open workspace (always, even in input)
      if (combo === "Ctrl+O") {
        e.preventDefault(); e.stopPropagation();
        void openWorkspace(); return;
      }

      // In editable fields, let browser handle Ctrl+Z/C/V/X/Y/A/D
      if (editable) return;

      // Backspace -> Delete for widget deletion
      const normalized = combo === "Backspace" ? "Delete" : combo;

      // Ctrl+Shift+Z -> redo
      let action = getCommandActions().find((a) => a.shortcut === normalized && a.enabled);
      if (!action && combo === "Ctrl+Shift+Z") {
        action = getCommandActions().find((a) => a.id === "edit.redo" && a.enabled);
      }
      if (!action) return;

      e.preventDefault(); e.stopPropagation();
      runCommandAction(action);
    };

    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [commandPaletteOpen, commandActionsState, commandActionsCallbacks, saveWorkspace, openWorkspace, setCommandPaletteOpen, setCommandQuery, setCommandSelectedIdx]);

  return { getCommandActions, runCommandAction };
}
