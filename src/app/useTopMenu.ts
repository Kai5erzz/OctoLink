import { useState, useEffect } from "react";

export type TopMenu = "file" | "view" | "variables" | "tools" | "settings" | null;

export function useTopMenu(onOpenSettings: () => void) {
  const [activeMenu, setActiveMenu] = useState<TopMenu>(null);

  function toggleMenu(menu: TopMenu, e: React.MouseEvent) {
    e.stopPropagation();
    if (menu === "settings") { onOpenSettings(); return; }
    setActiveMenu((prev) => (prev === menu ? null : menu));
  }

  useEffect(() => {
    const close = () => setActiveMenu(null);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, []);

  return { activeMenu, setActiveMenu, toggleMenu };
}
