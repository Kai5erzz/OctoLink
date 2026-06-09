import { useState, useEffect } from "react";

export type TopMenu = "file" | "view" | "variables" | "tools" | "settings" | null;

export function useTopMenu(onOpenSettings: () => void) {
  const [activeMenu, setActiveMenu] = useState<TopMenu>(null);

  function toggleMenu(menu: TopMenu, e: React.MouseEvent) {
    e.stopPropagation();
    if (menu === "settings") { onOpenSettings(); return; }
    setActiveMenu((prev) => (prev === menu ? null : menu));
  }

  // Use mousedown (not click) so the menu closes before native drag handlers
  // can interfere. Dropdown items call onMouseDown stopPropagation to prevent
  // this listener from firing when clicking inside the dropdown.
  useEffect(() => {
    const close = () => setActiveMenu(null);
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, []);

  return { activeMenu, setActiveMenu, toggleMenu };
}
