import type { I18nDict } from "../../app/i18n";

interface DeviceToolsPanelProps {
  t: I18nDict;
  onOpenDebugSnapshot: () => void;
  onOpenAgentBridge: () => void;
  onOpenDevTools: () => void;
  onOpenCommandPalette: () => void;
  onExportCsv: () => void;
}

export function DeviceToolsPanel({ t, onOpenDebugSnapshot, onOpenAgentBridge, onOpenDevTools, onOpenCommandPalette, onExportCsv }: DeviceToolsPanelProps) {
  return (
    <div className="panel"><h3 className="panel-title">{t.toolsTab}</h3>
      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <button className="btn-sm btn-secondary" onClick={onOpenDebugSnapshot}>{t.debugSnapshot}</button>
        <button className="btn-sm btn-secondary" onClick={onOpenAgentBridge}>{t.agentBridge}</button>
        <button className="btn-sm btn-secondary" onClick={onOpenDevTools}>{t.developerTools}</button>
        <button className="btn-sm btn-secondary" onClick={onOpenCommandPalette}>{t.commandPalette}</button>
        <button className="btn-sm btn-secondary" onClick={onExportCsv}>{t.exportWatchDataCsv}</button>
      </div>
    </div>
  );
}
