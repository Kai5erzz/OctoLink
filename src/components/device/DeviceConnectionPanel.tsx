import { useState } from "react";
import type { I18nDict } from "../../app/i18n";
import type { AppLanguage } from "../settings/SettingsModal";
import type { OpenOcdStatus, GdbStatus } from "../../types/gdb";

export interface DeviceConnectionPanelProps {
  language: AppLanguage;
  t: I18nDict;
  elfPath: string;
  onElfPathChange: (v: string) => void;
  ocdStatus: OpenOcdStatus;
  gdbStatus: GdbStatus;
  isDeviceConnected: boolean;
  connectLoading: boolean;
  connectStep: string;
  connectError: string | null;
  disconnectLoading: boolean;
  ocdCfgFile: string;
  onOcdCfgFileChange: (v: string) => void;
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
  ocdStatus,
  gdbStatus,
  isDeviceConnected,
  connectLoading,
  connectStep,
  connectError,
  disconnectLoading,
  ocdCfgFile,
  onOcdCfgFileChange,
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

  const ocdText = ocdStatus.running ? (ocdStatus.gdb_server_ready ? t.ready : t.starting) : t.stopped;
  const gdbText = gdbStatus.running ? (gdbStatus.connected_to_target ? t.connected : t.running) : t.stopped;
  const targetText = gdbStatus.target_state === "running" ? t.running : gdbStatus.target_state === "stopped" ? t.stopped : "-";
  const hasElf = elfPath.trim().length > 0;
  const hasCfg = ocdCfgFile.trim().length > 0;
  const connectionReady = hasElf && hasCfg;
  const missingInputText = language === "zh"
    ? !hasElf && !hasCfg
      ? "请先选择 ELF 和 OpenOCD CFG 文件"
      : !hasElf
        ? "请先选择 ELF 文件"
        : "请先选择 OpenOCD CFG 文件"
    : !hasElf && !hasCfg
      ? "Select an ELF and OpenOCD CFG file"
      : !hasElf
        ? "Select an ELF file"
        : "Select an OpenOCD CFG file";

  return (
    <div className="side-panel-stack device-side-panel">
      <div className="device-status-grid">
        <div className="side-mini-stat">
          <span>OCD</span>
          <strong className={ocdStatus.gdb_server_ready ? "ok" : ocdStatus.running ? "warn" : ""}>{ocdText}</strong>
        </div>
        <div className="side-mini-stat">
          <span>GDB</span>
          <strong className={gdbStatus.connected_to_target ? "ok" : gdbStatus.running ? "warn" : ""}>{gdbText}</strong>
        </div>
        <div className="side-mini-stat">
          <span>{t.target}</span>
          <strong className={gdbStatus.target_state === "running" ? "warn" : gdbStatus.target_state === "stopped" ? "ok" : ""}>{targetText}</strong>
        </div>
      </div>

      <section className="side-section-flat">
        <div className="side-section-rule"><span>// {language === "zh" ? "连接" : "connection"}</span></div>

        <label className="side-field">
          <span>{t.elfPath}</span>
          <div className="side-input-row">
            <input type="text" value={elfPath} onChange={(e) => onElfPathChange(e.target.value)} placeholder="path/to/file.elf" aria-invalid={!hasElf} />
            <button className="side-inline-button" onClick={() => onPickFile(onElfPathChange, [{ name: "ELF", extensions: ["elf", "axf", "out"] }])}>{t.browse}</button>
          </div>
        </label>

        <label className="side-field">
          <span>{t.ocdCfgFile}</span>
          <div className="side-input-row">
            <input type="text" value={ocdCfgFile} onChange={(e) => onOcdCfgFileChange(e.target.value)} placeholder="path/to/openocd.cfg" aria-invalid={!hasCfg} />
            <button className="side-inline-button" onClick={() => onPickFile(onOcdCfgFileChange, [{ name: "OpenOCD Config", extensions: ["cfg"] }])}>{t.browse}</button>
          </div>
        </label>
      </section>

      {!connectionReady && <p className="side-connection-requirement">{missingInputText}</p>}

      <button
        className={isDeviceConnected ? "disconnect-device-button" : "connect-button"}
        disabled={connectLoading || disconnectLoading || (!isDeviceConnected && !connectionReady)}
        onClick={isDeviceConnected ? onDisconnectDevice : onConnectToDevice}
      >
        {connectLoading ? connectStep || "..." : disconnectLoading ? t.disconnecting : isDeviceConnected ? t.disconnect : t.connectToDevice}
      </button>
      {connectError && <p className="error">{connectError}</p>}

      <section className="side-collapse">
        <button className="side-collapse-trigger" onClick={() => setShowManualControls((v) => !v)}>
          <span>{language === "zh" ? "高级" : "Advanced"} · OpenOCD / GDB / {t.target}</span>
          <span className={showManualControls ? "open" : ""}>v</span>
        </button>
        {showManualControls && (
          <div className="side-collapse-body">
            <div className="side-command-preview">{onPreviewCommand()}</div>

            <div className="side-button-group">
              <span>OPENOCD</span>
              <div>
                <button onClick={onStartOpenOcd} disabled={ocdLoading || ocdStatus.running}>{t.startOpenOcd}</button>
                <button onClick={onStopOpenOcd} disabled={ocdLoading || !ocdStatus.running}>{t.stopOpenOcd}</button>
                <button onClick={onKillAllOpenOcd}>{t.killAll}</button>
              </div>
            </div>
            <div className="side-button-group">
              <span>GDB</span>
              <div>
                <button onClick={onStartGdb} disabled={gdbLoading || gdbStatus.running}>{t.startGdb}</button>
                <button onClick={onStopGdb} disabled={gdbLoading || !gdbStatus.running}>{t.stopGdb}</button>
                <button onClick={onConnectToOpenOcd} disabled={!gdbStatus.running}>{t.connect}</button>
              </div>
            </div>
            <div className="side-button-group">
              <span>{t.target}</span>
              <div className="side-target-grid">
                <button onClick={onContinueTarget} disabled={!gdbStatus.running}>{t.continue_}</button>
                <button onClick={onInterruptTarget} disabled={!gdbStatus.running}>{t.interrupt}</button>
                <button onClick={onResetHaltTarget} disabled={!gdbStatus.running}>{t.resetHalt}</button>
                <button onClick={onResetRunTarget} disabled={!gdbStatus.running}>{t.resetRun}</button>
              </div>
            </div>
            {ocdError && <p className="error">{ocdError}</p>}
            {gdbError && <p className="error">{gdbError}</p>}
          </div>
        )}
      </section>
    </div>
  );
}
