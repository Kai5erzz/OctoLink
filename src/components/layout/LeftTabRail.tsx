import type { LeftWorkbenchTab } from "../../app/workspaceUtils";
import { formatShortcut } from "../../app/keyboardHelpers";

interface LeftTabRailProps {
  activeLeftTab: LeftWorkbenchTab;
  onTabChange: (tab: LeftWorkbenchTab) => void;
  language: "zh" | "en";
}

const PRIMARY_TABS: Array<{ id: LeftWorkbenchTab; icon: string; labelZh: string; labelEn: string; shortcut: string }> = [
  { id: "device",    icon: "◉", labelZh: "设备", labelEn: "Device",    shortcut: "Ctrl+1" },
  { id: "variables", icon: "ƒ", labelZh: "变量", labelEn: "Variables", shortcut: "Ctrl+2" },
  { id: "watch",     icon: "◇", labelZh: "监视", labelEn: "Watch",     shortcut: "Ctrl+3" },
  { id: "widgets",   icon: "▦", labelZh: "组件", labelEn: "Widgets",   shortcut: "Ctrl+4" },
  { id: "stream",    icon: "≋", labelZh: "串口", labelEn: "Stream",    shortcut: "Ctrl+5" },
  { id: "agent",     icon: "◎", labelZh: "代理", labelEn: "Agent",     shortcut: "Ctrl+6" },
];

export default function LeftTabRail({ activeLeftTab, onTabChange, language }: LeftTabRailProps) {
  return (
    <div className="left-tab-rail">
      {PRIMARY_TABS.map(tab => (
        <button key={tab.id} className={`left-tab-button${activeLeftTab === tab.id ? " active" : ""}`}
          onClick={() => onTabChange(tab.id)} aria-label={language === "zh" ? tab.labelZh : tab.labelEn} title={`${language === "zh" ? tab.labelZh : tab.labelEn} (${formatShortcut(tab.shortcut)})`}>
          <span className="left-tab-icon">{tab.icon}</span>
          <span className="left-tab-label">{language === "zh" ? tab.labelZh : tab.labelEn}</span>
        </button>
      ))}
    </div>
  );
}
