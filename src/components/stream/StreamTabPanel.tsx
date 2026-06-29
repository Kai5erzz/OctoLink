import { useState } from "react";
import type { I18nDict } from "../../app/i18n";
import type { AppLanguage } from "../settings/SettingsModal";
import type { StreamDecoderMode, SerialPortInfo, SerialStatus, StreamVariable, DecoderMetrics } from "../../types/serial";
import { OctoLiteSnippetPanel } from "../serial/OctoLiteSnippetPanel";

export interface StreamTabPanelProps {
  language: AppLanguage;
  t: I18nDict;
  serialPortName: string;
  onSerialPortNameChange: (v: string) => void;
  serialBaudRate: number;
  onSerialBaudRateChange: (v: number) => void;
  serialDataBits: number;
  onDataBitsChange: (v: number) => void;
  serialParity: string;
  onParityChange: (v: string) => void;
  serialStopBits: number;
  onStopBitsChange: (v: number) => void;
  serialFlowControl: string;
  onFlowControlChange: (v: string) => void;
  serialDecoderMode: StreamDecoderMode;
  onDecoderModeChange: (m: StreamDecoderMode) => void;
  serialStatus: SerialStatus;
  serialPorts: SerialPortInfo[];
  streamVariables: Record<string, StreamVariable>;
  decoderMetrics: DecoderMetrics;
  onRefreshSerialPorts: () => void;
  onOpenSerial: () => void;
  onCloseSerial: () => void;
  onClearStreamData: (clearTerminal: boolean) => void;
  onInjectDemoData: () => void;
  onOpenSerialConsole: () => void;
  onBindStreamVariable: (key: string, patch: { displayName?: string; unit?: string }) => void;
}

const BAUD_RATES = [115200, 460800, 921600, 1000000, 2000000];
const DATA_BITS = [5, 6, 7, 8];
const PARITY_OPTIONS = ["none", "even", "odd"];
const STOP_BITS = [1, 2];
const FLOW_CONTROL_OPTIONS = ["none", "software", "hardware"];

export function StreamTabPanel({
  language,
  t,
  serialPortName,
  onSerialPortNameChange,
  serialBaudRate,
  onSerialBaudRateChange,
  serialDataBits,
  onDataBitsChange,
  serialParity,
  onParityChange,
  serialStopBits,
  onStopBitsChange,
  serialFlowControl,
  onFlowControlChange,
  serialDecoderMode,
  onDecoderModeChange,
  serialStatus,
  serialPorts,
  streamVariables,
  onRefreshSerialPorts,
  onOpenSerial,
  onCloseSerial,
  onClearStreamData,
  onInjectDemoData,
  onOpenSerialConsole,
  onBindStreamVariable,
}: StreamTabPanelProps) {
  const [paramsOpen, setParamsOpen] = useState(false);
  const [generatorOpen, setGeneratorOpen] = useState(false);
  const [varsOpen, setVarsOpen] = useState(false);
  const streamVarList = Object.values(streamVariables);

  return (
    <div className="side-panel-stack stream-side-panel">
      <section className="side-card-primary">
        <div className="side-card-title-row">
          <span>{t.serialConnection}</span>
          <em>{serialStatus.open ? t.serialOpen : t.serialClosed}</em>
        </div>
        <div className="side-input-row">
          <select value={serialPortName} onChange={(e) => onSerialPortNameChange(e.target.value)}>
            {serialPorts.length === 0 && <option value="">-</option>}
            {serialPorts.map((p) => (
              <option key={p.portName} value={p.portName}>
                {p.portName}{p.product ? ` (${p.product})` : ""}
              </option>
            ))}
          </select>
          <button className="side-inline-button" onClick={onRefreshSerialPorts}>{t.refreshPorts}</button>
        </div>
        <label className="side-field">
          <span>{t.baudRate}</span>
          <select value={serialBaudRate} onChange={(e) => onSerialBaudRateChange(Number(e.target.value))}>
            {BAUD_RATES.map((b) => <option key={b} value={b}>{b}</option>)}
          </select>
        </label>
        <button className={serialStatus.open ? "serial-primary-button btn-danger" : "serial-primary-button btn-accent"} onClick={serialStatus.open ? onCloseSerial : onOpenSerial}>
          {serialStatus.open ? t.closeSerial : t.openSerial}
        </button>
        <div className="serial-status-row">
          <span className="serial-stat">RX {serialStatus.rxBytes}</span>
          <span className="serial-stat">TX {serialStatus.txBytes}</span>
        </div>
        {serialStatus.lastError && <p className="error">{serialStatus.lastError}</p>}
      </section>

      <section className="side-collapse">
        <button className="side-collapse-trigger" onClick={() => setParamsOpen((v) => !v)}>
          <span>{language === "zh" ? "参数" : "Params"} · data / parity / stop / flow</span>
          <span className={paramsOpen ? "open" : ""}>v</span>
        </button>
        {paramsOpen && (
          <div className="side-collapse-body side-param-grid">
            <label className="side-field"><span>{t.dataBits}</span><select value={serialDataBits} onChange={(e) => onDataBitsChange(Number(e.target.value))}>{DATA_BITS.map((d) => <option key={d} value={d}>{d}</option>)}</select></label>
            <label className="side-field"><span>{t.parity}</span><select value={serialParity} onChange={(e) => onParityChange(e.target.value)}>{PARITY_OPTIONS.map((p) => <option key={p} value={p}>{p}</option>)}</select></label>
            <label className="side-field"><span>{t.stopBits}</span><select value={serialStopBits} onChange={(e) => onStopBitsChange(Number(e.target.value))}>{STOP_BITS.map((s) => <option key={s} value={s}>{s}</option>)}</select></label>
            <label className="side-field"><span>{t.flowControl}</span><select value={serialFlowControl} onChange={(e) => onFlowControlChange(e.target.value)}>{FLOW_CONTROL_OPTIONS.map((f) => <option key={f} value={f}>{f}</option>)}</select></label>
          </div>
        )}
      </section>

      <section className="side-card-primary">
        <div className="side-card-title-row"><span>{t.decoder}</span></div>
        <select value={serialDecoderMode} onChange={(e) => onDecoderModeChange(e.target.value as StreamDecoderMode)}>
          <option value="raw">{t.decoderRaw}</option>
          <option value="line_kv">{t.decoderLineKv}</option>
          <option value="json_lines">{t.decoderJsonLines}</option>
          <option value="octolink_binary">{t.decoderOctolinkBinary}</option>
        </select>
        <div className="side-action-row">
          <button className="btn-secondary" onClick={onInjectDemoData}>{t.injectDemoData}</button>
          <button className="btn-secondary" onClick={() => onClearStreamData(false)}>{t.clearStreamVariables}</button>
        </div>
        <button className="btn-secondary side-full-button" onClick={onOpenSerialConsole}>{t.openFullConsole}</button>
      </section>

      <section className="side-collapse">
        <button className="side-collapse-trigger" onClick={() => setGeneratorOpen((v) => !v)}>
          <span>OctoLite Generator</span>
          <span className={generatorOpen ? "open" : ""}>v</span>
        </button>
        {generatorOpen && (
          <div className="side-collapse-body">
            <OctoLiteSnippetPanel language={language} />
          </div>
        )}
      </section>

      <section className="side-collapse">
        <button className="side-collapse-trigger" onClick={() => setVarsOpen((v) => !v)}>
          <span>{t.streamVariables} · {streamVarList.length}</span>
          <span className={varsOpen ? "open" : ""}>v</span>
        </button>
        {varsOpen && (
          <div className="side-collapse-body stream-variable-list">
            {streamVarList.slice(0, 8).map((sv) => (
              <div key={sv.key} className="stream-variable-item stream-binding-item">
                <div className="stream-side-var-row">
                  <strong title={sv.key}>{sv.displayName ?? sv.name}</strong>
                  <span>{sv.lastDisplayValue ?? sv.lastRaw ?? "-"}</span>
                </div>
                <div className="stream-binding-controls">
                  <input className="serial-control stream-binding-name" value={sv.displayName ?? sv.name} onChange={(e) => onBindStreamVariable(sv.key, { displayName: e.target.value })} />
                  <input className="serial-control stream-binding-unit" value={sv.unit ?? ""} onChange={(e) => onBindStreamVariable(sv.key, { unit: e.target.value })} placeholder="unit" />
                </div>
              </div>
            ))}
            {streamVarList.length === 0 && <div className="side-empty-text">{t.noStreamVars}</div>}
          </div>
        )}
      </section>
    </div>
  );
}
