import type { I18nDict } from "../../app/i18n";
import type { AppLanguage } from "../settings/SettingsModal";
import type {
  StreamDecoderMode,
  SerialPortInfo,
  SerialStatus,
  StreamVariable,
  DecoderMetrics,
} from "../../types/serial";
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
}

const BAUD_RATES = [115200, 460800, 921600, 1000000, 2000000];
const DATA_BITS = [5, 6, 7, 8];
const PARITY_OPTIONS = ["none", "even", "odd"];
const STOP_BITS = [1, 2];
const FLOW_CONTROL_OPTIONS = ["none", "software", "hardware"];
const STREAM_VAR_DISPLAY_LIMIT = 8;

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
  decoderMetrics,
  onRefreshSerialPorts,
  onOpenSerial,
  onCloseSerial,
  onClearStreamData,
  onInjectDemoData,
  onOpenSerialConsole,
}: StreamTabPanelProps) {
  return (<>
    <div className="panel">
      <h3 className="panel-title">{t.streamTab}</h3>
      <div style={{fontSize:12,color:"var(--muted)",marginBottom:8}}>{t.streamSubtitle}</div>
    </div>
    <div className="panel"><h3 className="panel-title">{t.serialConnection}</h3>
      <div className="panel-row" style={{display:"flex",gap:6}}>
        <div className="serial-field-label" style={{flex:1}}>
          <span>{t.serialPort}</span>
          <select className="serial-control" value={serialPortName} onChange={e => onSerialPortNameChange(e.target.value)}>
            {serialPorts.length === 0 && <option value="">—</option>}
            {serialPorts.map(p => <option key={p.portName} value={p.portName}>{p.portName}{p.product ? ` (${p.product})` : ""}</option>)}
          </select>
        </div>
        <button className="serial-small-button" onClick={onRefreshSerialPorts} title={t.refreshPorts} style={{alignSelf:"flex-end",width:44}}>{t.refreshPorts}</button>
      </div>
      <div className="panel-row">
        <div className="serial-field-label">
          <span>{t.baudRate}</span>
          <select className="serial-control" value={serialBaudRate} onChange={e => onSerialBaudRateChange(Number(e.target.value))}>
            {BAUD_RATES.map(b => <option key={b} value={b}>{b}</option>)}
          </select>
        </div>
      </div>
      <div className="panel-row" style={{display:"flex",gap:6}}>
        <div className="serial-field-label"><span>{t.dataBits}</span><select className="serial-control" value={serialDataBits} onChange={e=>onDataBitsChange(Number(e.target.value))}>{DATA_BITS.map(d=><option key={d} value={d}>{d}</option>)}</select></div>
        <div className="serial-field-label"><span>{t.parity}</span><select className="serial-control" value={serialParity} onChange={e=>onParityChange(e.target.value)}>{PARITY_OPTIONS.map(p=><option key={p} value={p}>{p}</option>)}</select></div>
        <div className="serial-field-label"><span>{t.stopBits}</span><select className="serial-control" value={serialStopBits} onChange={e=>onStopBitsChange(Number(e.target.value))}>{STOP_BITS.map(s=><option key={s} value={s}>{s}</option>)}</select></div>
        <div className="serial-field-label"><span>{t.flowControl}</span><select className="serial-control" value={serialFlowControl} onChange={e=>onFlowControlChange(e.target.value)}>{FLOW_CONTROL_OPTIONS.map(f=><option key={f} value={f}>{f}</option>)}</select></div>
      </div>
      <div className="panel-row" style={{display:"flex",gap:8,alignItems:"center"}}>
        {serialStatus.open ? (
          <button className="serial-primary-button btn-danger" onClick={onCloseSerial}>{t.closeSerial}</button>
        ) : (
          <button className="serial-primary-button btn-accent" onClick={onOpenSerial}>{t.openSerial}</button>
        )}
        <span className={`serial-status-badge ${serialStatus.open?"badge-ok":"badge-neutral"}`}>{serialStatus.open ? t.serialOpen : t.serialClosed}</span>
      </div>
      {serialStatus.lastError && <p className="error" style={{fontSize:12,marginTop:4}}>{serialStatus.lastError}</p>}
      <div className="serial-status-row">
        <span className="serial-stat">{t.rxBytes}: {serialStatus.rxBytes}</span>
        <span className="serial-stat">{t.txBytes}: {serialStatus.txBytes}</span>
      </div>
    </div>
    <div className="panel serial-decoder-panel"><h3 className="panel-title">{t.decoder}</h3>
      <label className="serial-field-label full">
        <span>{t.decoder}</span>
        <select className="serial-control full" value={serialDecoderMode} onChange={e => { const m = e.target.value as StreamDecoderMode; onDecoderModeChange(m); }}>
          <option value="raw">{t.decoderRaw}（{t.decoderRawHint}）</option>
          <option value="line_kv">{t.decoderLineKv}（key=value）</option>
          <option value="json_lines">{t.decoderJsonLines}</option>
          <option value="octolink_binary">{t.decoderOctolinkBinary}</option>
        </select>
      </label>
      <div className="serial-action-grid">
        <button className="btn-sm btn-secondary" onClick={onInjectDemoData}>{t.injectDemoData}</button>
        <button className="btn-sm btn-secondary" onClick={() => onClearStreamData(false)}>{t.clearStreamVariables}</button>
        <button className="btn-sm btn-secondary" onClick={() => onClearStreamData(true)}>{t.clearStreamAndTerminal}</button>
      </div>
      <div className="serial-console-hint">
        <span>{language === "zh" ? "原始终端也显示在下方，可打开底部完整控制台。" : "Raw terminal is shown below. You can also open the full bottom console."}</span>
        <button className="btn-link-inline" onClick={onOpenSerialConsole}>{t.openFullConsole}</button>
      </div>
      {serialDecoderMode === "octolink_binary" && <OctoLiteSnippetPanel language={language} />}
    </div>
    <div className="panel serial-terminal-hint-panel">
      <h3 className="panel-title">{t.rawTerminal}</h3>
      <p className="panel-hint" style={{fontSize:12,color:"var(--muted)",margin:"4px 0 8px"}}>
        {language === "zh"
          ? "原始串口数据仅在底部控制台显示，避免重复渲染导致卡顿。"
          : "Raw serial data is shown only in the bottom console to avoid duplicate rendering."}
      </p>
      <div className="panel-status-row" style={{fontSize:12,color:"var(--muted)",display:"flex",gap:12,marginBottom:8,flexWrap:"wrap"}}>
        <span>{t.rxBytes}: {serialStatus.rxBytes}</span>
        <span>{t.txBytes}: {serialStatus.txBytes}</span>
        <span>{t.decoder}: {serialDecoderMode}</span>
        {serialDecoderMode === "octolink_binary" && (
          <span title={`framesOk=${decoderMetrics.framesOk} crcError=${decoderMetrics.crcError} invalidHeader=${decoderMetrics.invalidHeader} invalidLength=${decoderMetrics.invalidLength} resyncDropBytes=${decoderMetrics.resyncDropBytes} decodeBufferLen=${decoderMetrics.decodeBufferLen}`}>OK:{decoderMetrics.framesOk} CRC:{decoderMetrics.crcError} Buf:{decoderMetrics.decodeBufferLen}</span>
        )}
      </div>
      <button className="serial-primary-button" onClick={onOpenSerialConsole}>{t.openFullConsole}</button>
    </div>
    <div className="panel">
      {Object.keys(streamVariables).length === 0 ? (
        <><h3 className="panel-title">{t.streamVariables}</h3><div style={{fontSize:12,color:"var(--muted)",padding:"8px 0"}}>{t.noStreamVars}</div></>
      ) : (
        <><h3 className="panel-title">{t.streamVariables} ({Object.keys(streamVariables).length})</h3>
        <div style={{fontSize:12,color:"var(--muted)",padding:"4px 0"}}>
          {Object.keys(streamVariables).length} {t.streamVarsSummary}
        </div>
        <div className="stream-variable-list" style={{maxHeight:160}}>
          {Object.values(streamVariables).slice(0, STREAM_VAR_DISPLAY_LIMIT).map(sv => (
            <div key={sv.key} className="stream-variable-item" style={{padding:"4px 8px"}}>
              <div style={{display:"flex",alignItems:"center",gap:6}}>
                <span className="stream-variable-name" title={sv.key} style={{flex:1}}>{sv.displayName ?? sv.name}</span>
                <span className="stream-value-preview" style={{fontSize:12}}>{sv.lastDisplayValue ?? sv.lastRaw ?? "—"}</span>
                {sv.hz !== undefined && sv.hz > 0 && <span style={{fontSize:10,color:"var(--muted)",minWidth:36,textAlign:"right"}}>{sv.hz}Hz</span>}
              </div>
            </div>
          ))}
          {Object.keys(streamVariables).length > STREAM_VAR_DISPLAY_LIMIT && <div style={{fontSize:11,color:"var(--muted)",padding:"4px 0"}}>+{Object.keys(streamVariables).length - STREAM_VAR_DISPLAY_LIMIT} more...</div>}
        </div></>
      )}
    </div>
    <div className="panel">
      <div style={{fontSize:12,color:"var(--muted)",display:"flex",alignItems:"center",gap:8}}>
        <span>{t.decoder}: {serialDecoderMode} · {t.streamVarCount}: {Object.keys(streamVariables).length}</span>
        {Object.keys(streamVariables).length > 0 && (
          <button className="serial-small-button btn-secondary" onClick={() => onClearStreamData(false)}>{t.clearStreamVariables}</button>
        )}
      </div>
    </div>
  </>);
}
