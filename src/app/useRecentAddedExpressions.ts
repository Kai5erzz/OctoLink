import { useState, useEffect } from "react";

const STORAGE_KEY = "octolink.recentAddedExpressions";
const MAX_ITEMS = 20;

export function useRecentAddedExpressions() {
  const [recentAddedExpressions, setRecentAddedExpressions] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]"); } catch { return []; }
  });

  useEffect(() => { localStorage.setItem(STORAGE_KEY, JSON.stringify(recentAddedExpressions)); }, [recentAddedExpressions]);

  function addToRecentAdded(expr: string) {
    setRecentAddedExpressions((prev) => {
      const filtered = prev.filter((e) => e !== expr);
      return [expr, ...filtered].slice(0, MAX_ITEMS);
    });
  }

  return { recentAddedExpressions, setRecentAddedExpressions, addToRecentAdded };
}
