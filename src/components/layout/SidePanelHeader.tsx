import type { LeftWorkbenchTab } from "../../app/workspaceUtils";
import type { I18nDict } from "../../app/i18n";

interface SidePanelHeaderProps {
  activeLeftTab: LeftWorkbenchTab;
  language: string;
  t: I18nDict;
}

const TITLE_MAP: Record<LeftWorkbenchTab, (lang: string, t: I18nDict) => string> = {
  device: (_lang, t) => t.deviceTab,
  agent: (_lang, t) => t.agentBridge,
  variables: (lang) => (lang === "zh" ? "变量" : "Variables"),
  watch: (lang) => (lang === "zh" ? "监视" : "Watch"),
  widgets: (_lang, t) => t.widgetsTab,
  stream: (_lang, t) => t.streamTab,
  octolab: (lang) => (lang === "zh" ? "系统辨识" : "Identification"),
};

const SUBTITLE_MAP: Record<LeftWorkbenchTab, (lang: string) => string> = {
  device: (lang) => (lang === "zh" ? "连接、路径、状态" : "Connect, Paths, Status"),
  agent: (lang) => (lang === "zh" ? "AI 代理桥接控制" : "Agent Bridge Control Hub"),
  variables: (lang) => (lang === "zh" ? "ELF 变量树与符号" : "ELF Variable Tree & Symbols"),
  watch: (lang) => (lang === "zh" ? "监视表达式与采样" : "Watch Expressions & Sampling"),
  widgets: (lang) => (lang === "zh" ? "仪表盘组件配置" : "Dashboard Widget Config"),
  stream: (lang) => (lang === "zh" ? "串口数据流" : "Serial Data Stream"),
  octolab: (lang) => (lang === "zh" ? "数据、传递函数与模型验证" : "Data, transfer function & validation"),
};

export default function SidePanelHeader({ activeLeftTab, language, t }: SidePanelHeaderProps) {
  return (
    <div className="side-panel-header">
      <span className="side-panel-title">{TITLE_MAP[activeLeftTab](language, t)}</span>
      <span className="side-panel-subtitle">{SUBTITLE_MAP[activeLeftTab](language)}</span>
    </div>
  );
}
