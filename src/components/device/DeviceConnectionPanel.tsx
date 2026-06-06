import { useState } from "react";
import type { I18nDict } from "../../app/i18n";
import type { AppLanguage, DeviceProfileEntry } from "../settings/SettingsModal";
import type { OpenOcdCfgFileLists, OpenOcdStatus, GdbStatus } from "../../types/gdb";

export interface DeviceConnectionPanelProps {
  language: AppLanguage;
  t: I18nDict;
  elfPath: string;
  onElfPathChange: (v: string) => void;
  deviceProfile: string;
  deviceProfiles: Record<string, DeviceProfileEntry>;
  onDeviceProfileSelect: (key: string) => void;
  ocdStatus: OpenOcdStatus;
  gdbStatus: GdbStatus;
  isDeviceConnected: boolean;
  connectLoading: boolean;
  connectStep: string;
  connectError: string | null;
  disconnectLoading: boolean;
  ocdMode: "custom" | "split";
  ocdCfgFile: string;
  onOcdCfgFileChange: (v: string) => void;
  interfaceCfg: string;
  targetCfg: string;
  adapterSpeed: string;
  onInterfaceCfgChange: (v: string) => void;
  onTargetCfgChange: (v: string) => void;
  onAdapterSpeedChange: (v: string) => void;
  openOcdCfgFiles: OpenOcdCfgFileLists;
  ocdLoading: boolean;
  ocdError: string | null;
  gdbLoading: boolean;
  gdbError: string | null;
  onPickFile: (setter: (v: string) => void, filters?: { name: string; extensions: string[] }[]) => void;
  onPreviewCommand: () => string;
  onConnectToDevice: () => void;
  onDisconnectDevice: () => void;
  onStartOpenOcd: () => void;
  onStopOpenOcd: () => void;
  onKillAllOpenOcd: () => void;
  onStartGdb: () => void;
  onStopGdb: () => void;
  onConnectToOpenOcd: () => void;
  onContinueTarget: () => void;
  onInterruptTarget: () => void;
  onResetHaltTarget: () => void;
  onResetRunTarget: () => void;
}

export function DeviceConnectionPanel({
  language,
  t,
  elfPath,
  onElfPathChange,
  deviceProfile,
  deviceProfiles,
  onDeviceProfileSelect,
  ocdStatus,
  gdbStatus,
  isDeviceConnected,
  connectLoading,
  connectStep,
  connectError,
  disconnectLoading,
  ocdMode,
  ocdCfgFile,
  onOcdCfgFileChange,
  interfaceCfg,
  targetCfg,
  adapterSpeed,
  onInterfaceCfgChange,
  onTargetCfgChange,
  onAdapterSpeedChange,
  openOcdCfgFiles,
  ocdLoading,
  ocdError,
  gdbLoading,
  gdbError,
  onPickFile,
  onPreviewCommand,
  onConnectToDevice,
  onDisconnectDevice,
  onStartOpenOcd,
  onStopOpenOcd,
  onKillAllOpenOcd,
  onStartGdb,
  onStopGdb,
  onConnectToOpenOcd,
  onContinueTarget,
  onInterruptTarget,
  onResetHaltTarget,
  onResetRunTarget,
}: DeviceConnectionPanelProps) {
  const [showManualControls, setShowManualControls] = useState(false);

  return (
    <div className="panel device-card">
      <h3 className="panel-title">{t.connectToDevice}</h3>

      {/* ELF File */}
      <label className="panel-label"><span>{t.elfPath}</span></label>
      <div className="path-input-row">
        <input type="text" value={elfPath} onChange={(e) => onElfPathChange(e.target.value)} placeholder="path/to/file.elf" />
        <button className="browse-button" onClick={() => onPickFile(onElfPathChange, [{ name: "ELF", extensions: ["elf", "axf", "out"] }])}>{t.browse}</button>
      </div>

      {/* OpenOCD CFG */}
      <label className="panel-label"><span>{t.ocdCfgFile}</span></label>
      {ocdMode === "custom" ? (
        <div className="path-input-row">
          <input type="text" value={ocdCfgFile} onChange={(e) => onOcdCfgFileChange(e.target.value)} placeholder="path/to/openocd.cfg" />
          <button className="browse-button" onClick={() => onPickFile(onOcdCfgFileChange, [{ name: "OpenOCD Config", extensions: ["cfg"] }])}>{t.browse}</button>
        </div>
      ) : (
        <div className="openocd-cfg-selectors">
          <label className="panel-label"><span>{t.interfaceCfg}</span></label>
          <select value={interfaceCfg} onChange={(e) => onInterfaceCfgChange(e.target.value)}>
            {interfaceCfg && !openOcdCfgFiles.interfaces.includes(interfaceCfg) && <option value={interfaceCfg}>{interfaceCfg}</option>}
            {openOcdCfgFiles.interfaces.map((cfg) => <option key={cfg} value={cfg}>{cfg}</option>)}
          </select>
          <label className="panel-label"><span>{t.targetCfg}</span></label>
          <select value={targetCfg} onChange={(e) => onTargetCfgChange(e.target.value)}>
            {targetCfg && !openOcdCfgFiles.targets.includes(targetCfg) && <option value={targetCfg}>{targetCfg}</option>}
            {openOcdCfgFiles.targets.map((cfg) => <option key={cfg} value={cfg}>{cfg}</option>)}
          </select>
          <div className="split-summary">
            <span className="mono" style={{ fontSize: "0.72em", color: "var(--muted)" }}>
              {language === "zh" ? "速度" : "Speed"}: {adapterSpeed}
            </span>
            {openOcdCfgFiles.error && (
              <span style={{ display: "block", marginTop: 3, fontSize: "0.68em", color: "var(--danger)" }}>{openOcdCfgFiles.error}</span>
            )}
          </div>
        </div>
      )}

      {/* Device Profile */}
      <label className="panel-label"><span>{t.deviceProfile}</span></label>
      <select value={deviceProfile} onChange={(e) => onDeviceProfileSelect(e.target.value)}>
        {Object.entries(deviceProfiles).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
      </select>

      {/* Status chips */}
      <div className="status-chips">
        <span className={ocdStatus.running ? (ocdStatus.gdb_server_ready ? "badge badge-ok" : "badge badge-stale") : "badge badge-neutral"}>
          OCD: {ocdStatus.running ? (ocdStatus.gdb_server_ready ? t.ready : t.starting) : t.stopped}
        </span>
        <span className={gdbStatus.running ? (gdbStatus.connected_to_target ? "badge badge-ok" : "badge badge-stale") : "badge badge-neutral"}>
          GDB: {gdbStatus.running ? (gdbStatus.connected_to_target ? t.connected : t.running) : t.stopped}
        </span>
        <span className={gdbStatus.target_state === "running" ? "badge badge-accent" : gdbStatus.target_state === "stopped" ? "badge badge-ok" : "badge badge-neutral"}>
          {gdbStatus.target_state === "running" ? t.running : gdbStatus.target_state === "stopped" ? t.stopped : "—"}
        </span>
      </div>

      {/* Connect / Disconnect */}
      <button
        className={isDeviceConnected ? "disconnect-device-button" : "connect-button"}
        disabled={connectLoading || disconnectLoading}
        onClick={isDeviceConnected ? onDisconnectDevice : onConnectToDevice}
      >
        {connectLoading ? connectStep || "..." : disconnectLoading ? t.disconnecting : isDeviceConnected ? t.disconnect : t.connectToDevice}
      </button>
      {connectError && <p className="error">{connectError}</p>}

      {/* Advanced: OpenOCD config + Manual Controls */}
      <div className="panel-divider" />
      <div className="collapsible-header" onClick={() => setShowManualControls(!showManualControls)}>
        <span className="arrow">{showManualControls ? "▼" : "▶"}</span> {language === "zh" ? "高级配置与手动控制" : "Advanced Config & Manual Controls"}
      </div>
      {showManualControls && (<div className="manual-controls-section">
        {ocdMode !== "custom" && (
          <>
            <label className="panel-label"><span>{t.interfaceCfg}</span></label>
            <div className="path-input-row compact">
              <input type="text" value={interfaceCfg} onChange={(e) => onInterfaceCfgChange(e.target.value)} className="path-preview" />
              <button className="browse-button" onClick={() => onPickFile(onInterfaceCfgChange, [{ name: "OpenOCD Config", extensions: ["cfg"] }])}>{t.browse}</button>
            </div>
            <label className="panel-label"><span>{t.targetCfg}</span></label>
            <div className="path-input-row compact">
              <input type="text" value={targetCfg} onChange={(e) => onTargetCfgChange(e.target.value)} className="path-preview" />
              <button className="browse-button" onClick={() => onPickFile(onTargetCfgChange, [{ name: "OpenOCD Config", extensions: ["cfg"] }])}>{t.browse}</button>
            </div>
            <label className="panel-label"><span>{t.adapterSpeed}</span></label>
            <div className="path-input-row compact">
              <input type="text" value={adapterSpeed} onChange={(e) => onAdapterSpeedChange(e.target.value)} className="path-preview" />
            </div>
          </>
        )}
        <div className="preview-box">{onPreviewCommand()}</div>
        <span className="manual-controls-group-label">OpenOCD</span>
        <div className="button-row">
          <button onClick={onStartOpenOcd} disabled={ocdLoading || ocdStatus.running} className="btn-sm">{t.startOpenOcd}</button>
          <button onClick={onStopOpenOcd} disabled={ocdLoading || !ocdStatus.running} className="btn-sm btn-secondary">{t.stopOpenOcd}</button>
          <button onClick={onKillAllOpenOcd} className="btn-sm btn-danger">{t.killAll}</button>
        </div>
        <span className="manual-controls-group-label">GDB</span>
        <div className="button-row">
          <button onClick={onStartGdb} disabled={gdbLoading || gdbStatus.running} className="btn-sm">{t.startGdb}</button>
          <button onClick={onStopGdb} disabled={gdbLoading || !gdbStatus.running} className="btn-sm btn-secondary">{t.stopGdb}</button>
          <button onClick={onConnectToOpenOcd} disabled={!gdbStatus.running} className="btn-sm btn-accent">{t.connect}</button>
        </div>
        <span className="manual-controls-group-label">{language === "zh" ? "目标控制" : "Target"}</span>
        <div className="button-row">
          <button onClick={onContinueTarget} disabled={!gdbStatus.running} className="btn-sm">{t.continue_}</button>
          <button onClick={onInterruptTarget} disabled={!gdbStatus.running} className="btn-sm">{t.interrupt}</button>
          <button onClick={onResetHaltTarget} disabled={!gdbStatus.running} className="btn-sm">{t.resetHalt}</button>
          <button onClick={onResetRunTarget} disabled={!gdbStatus.running} className="btn-sm">{t.resetRun}</button>
        </div>
        {ocdError && <p className="error" style={{ fontSize: "0.75em" }}>{ocdError}</p>}
        {gdbError && <p className="error" style={{ fontSize: "0.75em" }}>{gdbError}</p>}
      </div>)}
    </div>
  );
}
