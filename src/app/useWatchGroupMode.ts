import { useState, useEffect } from "react";
import type { WatchGroupMode } from "../components/variables/WatchSidebarPanel";

export type { WatchGroupMode };

export function useWatchGroupMode() {
  const [watchGroupMode, setWatchGroupMode] = useState<WatchGroupMode>(() => {
    return (localStorage.getItem("octolink.watchGroupMode") as WatchGroupMode) || "prefix";
  });
  useEffect(() => { localStorage.setItem("octolink.watchGroupMode", watchGroupMode); }, [watchGroupMode]);

  return { watchGroupMode, setWatchGroupMode };
}
