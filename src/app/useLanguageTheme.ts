import { useState, useEffect } from "react";
import type { AppLanguage, AppTheme } from "../components/settings/SettingsModal";

export function useLanguageTheme() {
  const [language, setLanguage] = useState<AppLanguage>(() => {
    return (localStorage.getItem("octolink.language") as AppLanguage) || "zh";
  });
  useEffect(() => { localStorage.setItem("octolink.language", language); }, [language]);

  const [appTheme, setAppTheme] = useState<AppTheme>(() => {
    const saved = localStorage.getItem("octolink.appTheme");
    return saved === "dark" ? "dark" : "light";
  });
  useEffect(() => {
    localStorage.setItem("octolink.appTheme", appTheme);
    document.documentElement.dataset.theme = appTheme;
    document.body.dataset.theme = appTheme;
  }, [appTheme]);

  return { language, setLanguage, appTheme, setAppTheme } as const;
}
