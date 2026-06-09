interface InspectorTitleBarProps {
  t: Record<string, string>;
  lang: "zh" | "en";
  onLangChange: (lang: "zh" | "en") => void;
  theme: "light" | "dark";
  onThemeChange: (theme: "light" | "dark") => void;
  onMinimize: () => void;
  onMaximize: () => void;
  onClose: () => void;
}

export function InspectorTitleBar({
  t,
  lang,
  onLangChange,
  theme,
  onThemeChange,
  onMinimize,
  onMaximize,
  onClose,
}: InspectorTitleBarProps) {
  return (
    <header className="inspector-titlebar" data-tauri-drag-region>
      <div className="inspector-titlebar-brand" data-tauri-drag-region>
        <img className="inspector-titlebar-icon" src="/icon.png" alt="" draggable={false} />
        <span className="inspector-titlebar-title">{t.title}</span>
      </div>

      <div className="inspector-titlebar-spacer" data-tauri-drag-region />

      <div className="inspector-titlebar-controls">
        <button
          className="inspector-lang-btn"
          onClick={() => onLangChange(lang === "zh" ? "en" : "zh")}
          title={lang === "zh" ? "Switch to English" : "Switch to Chinese"}
        >
          {lang === "zh" ? "EN" : "ZH"}
        </button>
        <button
          className="inspector-theme-btn"
          onClick={() => onThemeChange(theme === "dark" ? "light" : "dark")}
          title={theme === "dark" ? "Light theme" : "Dark theme"}
        >
          {theme === "dark" ? (lang === "zh" ? "浅" : "L") : (lang === "zh" ? "深" : "D")}
        </button>
        <button className="inspector-win-btn" onClick={onMinimize} title="Minimize">-</button>
        <button className="inspector-win-btn" onClick={onMaximize} title="Maximize">□</button>
        <button className="inspector-win-btn inspector-win-close" onClick={onClose} title="Close">×</button>
      </div>
    </header>
  );
}
