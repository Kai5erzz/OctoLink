import type { I18nDict } from "../../app/i18n";

export type AppLanguage = "zh" | "en";
export type AppTheme = "light" | "dark";
export type SettingsTab = "general" | "toolchain" | "openocd";

export interface DeviceProfileEntry {
  label: string;
  ocdMode: "custom" | "split";
  interfaceCfg?: string;
  targetCfg?: string;
  adapterSpeed?: string;
  cfgFile?: string;
}

interface SettingsModalProps {
  settingsTab: SettingsTab;
  language: AppLanguage;
  appTheme: AppTheme;
  deviceProfile: string;
  deviceProfiles: Record<string, DeviceProfileEntry>;
  chartMaxPoints: number;
  toolchainBinDir: string;
  gdbExePath: string;
  ocdExePath: string;
  ocdScriptsDir: string;
  ocdCfgFile: string;
  ocdExtraCommands: string;
  disableTelnetTcl: boolean;
  t: I18nDict;
  onClose: () => void;
  onSettingsTabChange: (tab: SettingsTab) => void;
  onLanguageChange: (lang: AppLanguage) => void;
  onAppThemeChange: (theme: AppTheme) => void;
  onDeviceProfileSelect: (profileKey: string) => void;
  onChartMaxPointsChange: (v: number) => void;
  onToolchainBinDirChange: (v: string) => void;
  onGdbExePathChange: (v: string) => void;
  onOcdExePathChange: (v: string) => void;
  onOcdScriptsDirChange: (v: string) => void;
  onOcdCfgFileChange: (v: string) => void;
  onOcdExtraCommandsChange: (v: string) => void;
  onDisableTelnetTclChange: (v: boolean) => void;
  onPickFile: (setter: (v: string) => void, filters?: { name: string; extensions: string[] }[]) => void;
  onPickDirectory: (setter: (v: string) => void) => void;
}

export function SettingsModal({
  settingsTab,
  language,
  appTheme,
  deviceProfile,
  deviceProfiles,
  chartMaxPoints,
  toolchainBinDir,
  gdbExePath,
  ocdExePath,
  ocdScriptsDir,
  ocdCfgFile,
  ocdExtraCommands,
  disableTelnetTcl,
  t,
  onClose,
  onSettingsTabChange,
  onLanguageChange,
  onAppThemeChange,
  onDeviceProfileSelect,
  onChartMaxPointsChange,
  onToolchainBinDirChange,
  onGdbExePathChange,
  onOcdExePathChange,
  onOcdScriptsDirChange,
  onOcdCfgFileChange,
  onOcdExtraCommandsChange,
  onDisableTelnetTclChange,
  onPickFile,
  onPickDirectory,
}: SettingsModalProps) {
  return (
    <div className="settings-backdrop" onClick={onClose}>
      <div className="settings-modal" onClick={(e) => e.stopPropagation()}>
        <div className="settings-header">
          <h2>{t.settings}</h2>
          <button className="settings-close" onClick={onClose}>&times;</button>
        </div>
        <div className="settings-body">
          <div className="settings-sidebar">
            <button className={`settings-sidebar-item${settingsTab === "general" ? " active" : ""}`} onClick={() => onSettingsTabChange("general")}>{t.general}</button>
            <button className={`settings-sidebar-item${settingsTab === "toolchain" ? " active" : ""}`} onClick={() => onSettingsTabChange("toolchain")}>{t.toolchain}</button>
            <button className={`settings-sidebar-item${settingsTab === "openocd" ? " active" : ""}`} onClick={() => onSettingsTabChange("openocd")}>{t.openocd}</button>
          </div>
          <div className="settings-content">
            {settingsTab === "general" && (
              <div className="settings-section">
                <h3>{t.language}</h3>
                <div className="settings-row">
                  <select value={language} onChange={(e) => onLanguageChange(e.target.value as AppLanguage)}>
                    <option value="zh">中文</option>
                    <option value="en">English</option>
                  </select>
                </div>
                <h3>{t.appearance}</h3>
                <div className="settings-row">
                  <select value={appTheme} onChange={(e) => onAppThemeChange(e.target.value as AppTheme)}>
                    <option value="light">{t.themeLight}</option>
                    <option value="dark">{t.themeDark}</option>
                  </select>
                </div>
                <h3>{t.deviceProfile}</h3>
                <div className="settings-row">
                  <select value={deviceProfile} onChange={(e) => onDeviceProfileSelect(e.target.value)}>
                    {Object.entries(deviceProfiles).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
                  </select>
                </div>
                <h3>{language === "zh" ? "最大保留点数" : "Max Retained Points"}</h3>
                <div className="settings-row">
                  <input type="number" value={chartMaxPoints} min={1000} max={200000} step={1000}
                    onChange={(e) => onChartMaxPointsChange(Math.max(1000, Math.min(200000, Number(e.target.value) || 50000)))} />
                  <span style={{fontSize:"0.78em",color:"var(--muted)"}}>1000 ~ 200000</span>
                </div>
              </div>
            )}
            {settingsTab === "toolchain" && (
              <div className="settings-section">
                <h3>{t.armToolchainBinDir}</h3>
                <div className="path-input-row">
                  <input type="text" value={toolchainBinDir} onChange={(e) => onToolchainBinDirChange(e.target.value)} placeholder="C:\arm-gnu-toolchain\bin" />
                  <button className="browse-button" onClick={() => onPickDirectory(onToolchainBinDirChange)}>{t.browse}</button>
                </div>
                <h3>{t.gdbExecutablePath}</h3>
                <div className="path-input-row">
                  <input type="text" value={gdbExePath} onChange={(e) => onGdbExePathChange(e.target.value)} placeholder="arm-none-eabi-gdb" />
                  <button className="browse-button" onClick={() => onPickFile(onGdbExePathChange, [{ name: "Executable", extensions: ["exe"] }])}>{t.browse}</button>
                </div>
              </div>
            )}
            {settingsTab === "openocd" && (
              <div className="settings-section">
                <h3>{t.openocdExecutablePath}</h3>
                <div className="path-input-row">
                  <input type="text" value={ocdExePath} onChange={(e) => onOcdExePathChange(e.target.value)} />
                  <button className="browse-button" onClick={() => onPickFile(onOcdExePathChange, [{ name: "Executable", extensions: ["exe"] }])}>{t.browse}</button>
                </div>
                <h3>{t.openocdScriptsDir}</h3>
                <div className="path-input-row">
                  <input type="text" value={ocdScriptsDir} onChange={(e) => onOcdScriptsDirChange(e.target.value)} />
                  <button className="browse-button" onClick={() => onPickDirectory(onOcdScriptsDirChange)}>{t.browse}</button>
                </div>
                <h3>{t.openocdCfgFile}</h3>
                <div className="path-input-row">
                  <input type="text" value={ocdCfgFile} onChange={(e) => onOcdCfgFileChange(e.target.value)} />
                  <button className="browse-button" onClick={() => onPickFile(onOcdCfgFileChange, [{ name: "OpenOCD Config", extensions: ["cfg"] }])}>{t.browse}</button>
                </div>
                <h3>{t.extraCommands}</h3>
                <textarea value={ocdExtraCommands} onChange={(e) => onOcdExtraCommandsChange(e.target.value)} rows={3} placeholder="-c &quot;command&quot;" />
                <label className="settings-checkbox">
                  <input type="checkbox" checked={disableTelnetTcl} onChange={(e) => onDisableTelnetTclChange(e.target.checked)} />
                  <span>{t.disableTclTelnet}</span>
                </label>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
