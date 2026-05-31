import { useState, useEffect } from "react";

export function useWorkspaceRename(deps: {
  workspaceName: string;
  onRename: (name: string) => void;
  setProfileMessage: React.Dispatch<React.SetStateAction<{ type: "info" | "error" | "success"; text: string } | null>>;
  language: string;
}) {
  const { workspaceName, onRename, setProfileMessage, language } = deps;

  const [workspaceRenameOpen, setWorkspaceRenameOpen] = useState(false);
  const [workspaceRenameDraft, setWorkspaceRenameDraft] = useState("");

  function openRenameWorkspaceDialog() {
    setWorkspaceRenameDraft(workspaceName || "");
    setWorkspaceRenameOpen(true);
  }

  useEffect(() => {
    if (!workspaceRenameOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setWorkspaceRenameOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [workspaceRenameOpen]);

  function applyWorkspaceRename() {
    const name = workspaceRenameDraft.trim();
    if (!name) { setProfileMessage({ type: "error", text: language === "zh" ? "工作区名称不能为空" : "Workspace name cannot be empty" }); return; }
    onRename(name);
    setWorkspaceRenameOpen(false);
  }

  return {
    workspaceRenameOpen, setWorkspaceRenameOpen,
    workspaceRenameDraft, setWorkspaceRenameDraft,
    openRenameWorkspaceDialog, applyWorkspaceRename,
  };
}
