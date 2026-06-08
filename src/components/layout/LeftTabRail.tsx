import type { LeftWorkbenchTab } from "../../app/workspaceUtils";
import { formatShortcut } from "../../app/keyboardHelpers";

interface LeftTabRailProps {
  activeLeftTab: LeftWorkbenchTab;
  onTabChange: (tab: LeftWorkbenchTab) => void;
  language: "zh" | "en";
}

const PRIMARY_TABS: Array<{ id: LeftWorkbenchTab; icon: string; labelZh: string; labelEn: string; shortcut: string }> = [
  { id: "device",    icon: "\u{1F50C}", labelZh: "设备", labelEn: "Device",    shortcut: "Ctrl+1" },
  { id: "variables", icon: "\u{1D465}", labelZh: "变量", labelEn: "Variables", shortcut: "Ctrl+2" },
  { id: "watch",     icon: "\u{1F441}", labelZh: "监视", labelEn: "Watch",     shortcut: "Ctrl+3" },
  { id: "widgets",   icon: "\u{25A6}",  labelZh: "组件", labelEn: "Widgets",   shortcut: "Ctrl+4" },
  { id: "stream",    icon: "\u{21C4}",  labelZh: "串口", labelEn: "Stream",    shortcut: "Ctrl+5" },
  { id: "agent",     icon: "\u{1F916}", labelZh: "代理", labelEn: "Agent",     shortcut: "Ctrl+6" },
];

export default function LeftTabRail({ activeLeftTab, onTabChange, language }: LeftTabRailProps) {
  return (
    <div className="left-tab-rail">
      {PRIMARY_TABS.map(tab => (
        <button key={tab.id} className={`left-tab-button${activeLeftTab === tab.id ? " active" : ""}`}
          onClick={() => onTabChange(tab.id)} title={`${language === "zh" ? tab.labelZh : tab.labelEn} (${formatShortcut(tab.shortcut)})`}>
          <span className="left-tab-icon">{tab.icon}</span>
        </button>
      ))}
    </div>
  );
}
