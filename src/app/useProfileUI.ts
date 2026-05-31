import { useState, useEffect } from "react";
import type { RecentProfile } from "../types/workspace";

export function useProfileUI() {
  const [currentProfilePath, setCurrentProfilePath] = useState<string | null>(() => localStorage.getItem("octolink.currentProfilePath"));
  const [currentProfileName, setCurrentProfileName] = useState<string>(() => localStorage.getItem("octolink.currentProfileName") ?? "Untitled Profile");
  const [profileDirty, setProfileDirty] = useState(false);
  const [recentProfiles, setRecentProfiles] = useState<RecentProfile[]>(() => {
    try { return JSON.parse(localStorage.getItem("octolink.recentProfiles") || "[]"); } catch { return []; }
  });
  const [profileMessage, setProfileMessage] = useState<{ type: "info" | "error" | "success"; text: string } | null>(null);

  // Auto-dismiss profile messages
  useEffect(() => {
    if (!profileMessage) return;
    const timer = setTimeout(() => setProfileMessage(null), 4000);
    return () => clearTimeout(timer);
  }, [profileMessage]);

  // Persist to localStorage
  useEffect(() => { localStorage.setItem("octolink.recentProfiles", JSON.stringify(recentProfiles)); }, [recentProfiles]);
  useEffect(() => { localStorage.setItem("octolink.currentProfilePath", currentProfilePath ?? ""); }, [currentProfilePath]);
  useEffect(() => { localStorage.setItem("octolink.currentProfileName", currentProfileName); }, [currentProfileName]);

  function addRecentProfile(path: string, name: string) {
    setRecentProfiles((prev) => {
      const filtered = prev.filter((r) => r.path !== path);
      return [{ path, name, updatedAt: new Date().toISOString() }, ...filtered].slice(0, 5);
    });
  }

  return {
    currentProfilePath, setCurrentProfilePath,
    currentProfileName, setCurrentProfileName,
    profileDirty, setProfileDirty,
    recentProfiles, setRecentProfiles,
    profileMessage, setProfileMessage,
    addRecentProfile,
  };
}
