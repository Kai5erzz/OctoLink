import type { I18nDict } from "../../app/i18n";
import type { BackendStatus, ToolStatus, GdbStatus, EvaluateExpressionResult, ReadMemoryBytesResult, OpenOcdMonitorResult } from "../../types/gdb";

interface DevToolsModalProps {
  status: BackendStatus | null;
  tools: ToolStatus[];
  gdbStatus: GdbStatus;
  expression: string;
  evalLoading: boolean;
  evalResult: EvaluateExpressionResult | null;
  memBytesResult: ReadMemoryBytesResult | null;
  monitorResult: OpenOcdMonitorResult | null;
  evalError: string;
  miCommand: string;
  t: I18nDict;
  onClose: () => void;
  onExpressionChange: (v: string) => void;
  onMiCommandChange: (v: string) => void;
  onCheckStatus: () => void;
  onCheckToolchain: () => void;
  onEvaluate: () => void;
  onReadCpuid: () => void;
  onReadCpuidByBytes: () => void;
  onReadCpuidByMdw: () => void;
  onSendMiCommand: () => void;
}

function toHex(value: string | null | undefined): string | null {
  if (!value) return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  return "0x" + Math.floor(n).toString(16).toUpperCase();
}

export function DevToolsModal({
  status,
  tools,
  gdbStatus,
  expression,
  evalLoading,
  evalResult,
  memBytesResult,
  monitorResult,
  evalError,
  miCommand,
  t,
  onClose,
  onExpressionChange,
  onMiCommandChange,
  onCheckStatus,
  onCheckToolchain,
  onEvaluate,
  onReadCpuid,
  onReadCpuidByBytes,
  onReadCpuidByMdw,
  onSendMiCommand,
}: DevToolsModalProps) {
  return (
    <div className="settings-backdrop" onClick={onClose}>
      <div className="settings-modal devtools-modal" onClick={(e) => e.stopPropagation()}>
        <div className="settings-header">
          <h2>{t.developerTools}</h2>
          <button className="settings-close" onClick={onClose}>&times;</button>
        </div>
        <div className="devtools-content">
          <div className="devtools-section">
            <div className="panel-row button-row">
              <button onClick={onCheckStatus} className="btn-sm btn-secondary">Backend</button>
              <button onClick={onCheckToolchain} className="btn-sm btn-secondary">Toolchain</button>
            </div>
            {status && <div className="panel-status-row"><span>{status.app_name} v{status.version}</span></div>}
            {tools.length > 0 && (
              <table className="watch-table" style={{ fontSize: "0.75em", marginBottom: "0.5em" }}>
                <thead><tr><th>Tool</th><th>OK</th><th>Detail</th></tr></thead>
                <tbody>
                  {tools.map((tool) => (
                    <tr key={tool.name}>
                      <td>{tool.name}</td>
                      <td><span className={tool.available ? "badge badge-ok" : "badge badge-missing"}>{tool.available ? "OK" : "—"}</span></td>
                      <td style={{ fontSize: "0.8em", color: "var(--muted)" }}>{tool.available ? tool.version : tool.error}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
          <div className="panel-divider" />
          <div className="devtools-section">
            <h3>{t.eval}</h3>
            <div className="panel-row">
              <input type="text" value={expression} onChange={(e) => onExpressionChange(e.target.value)} placeholder="uwTick" style={{ flex: 1 }} />
              <button onClick={onEvaluate} disabled={evalLoading || !gdbStatus.running} className="btn-sm">
                {evalLoading ? "..." : t.eval}
              </button>
            </div>
            <div className="panel-row button-row">
              <button onClick={onReadCpuid} disabled={evalLoading || !gdbStatus.running} className="btn-sm btn-accent">CPUID</button>
              <button onClick={onReadCpuidByBytes} disabled={evalLoading || !gdbStatus.running} className="btn-sm btn-accent">Bytes</button>
              <button onClick={onReadCpuidByMdw} disabled={evalLoading || !gdbStatus.running} className="btn-sm btn-accent">mdw</button>
            </div>
            {evalError && <p className="error" style={{ fontSize: "0.8em" }}>{evalError}</p>}
            {evalResult && (
              <div className="eval-result-card" style={{ marginTop: "0.4em" }}>
                <div className="card-row"><span className="label">Expr</span><span className="value mono">{evalResult.expression}</span></div>
                <div className="card-row"><span className="label">OK</span><span className={evalResult.success ? "badge badge-ok" : "badge badge-missing"}>{evalResult.success ? "Yes" : "No"}</span></div>
                {evalResult.success && <div className="card-row"><span className="label">Value</span><span className="value mono eval-value">{evalResult.value ?? "—"}</span></div>}
                {evalResult.success && toHex(evalResult.value) && <div className="card-row"><span className="label">Hex</span><span className="value mono eval-hex">{toHex(evalResult.value)}</span></div>}
                {!evalResult.success && evalResult.error && <div className="card-row"><span className="label">Error</span><span className="value eval-error-text">{evalResult.error}</span></div>}
                <div className="card-row full-width"><span className="label">Raw</span><span className="value mono eval-raw">{evalResult.raw_response}</span></div>
              </div>
            )}
            {memBytesResult && (
              <div className="eval-result-card" style={{ marginTop: "0.4em" }}>
                <div className="card-row"><span className="label">Addr</span><span className="value mono">{memBytesResult.address}</span></div>
                <div className="card-row"><span className="label">OK</span><span className={memBytesResult.success ? "badge badge-ok" : "badge badge-missing"}>{memBytesResult.success ? "Yes" : "No"}</span></div>
                {memBytesResult.contents_hex && <div className="card-row"><span className="label">Hex</span><span className="value mono eval-value">{memBytesResult.contents_hex}</span></div>}
                {memBytesResult.u32_le != null && <div className="card-row"><span className="label">u32 LE</span><span className="value mono eval-value">{memBytesResult.u32_le}</span></div>}
                {memBytesResult.bytes && <div className="card-row"><span className="label">Bytes</span><span className="value mono eval-raw">[{memBytesResult.bytes.join(", ")}]</span></div>}
                {memBytesResult.error && <div className="card-row"><span className="label">Error</span><span className="value eval-error-text">{memBytesResult.error}</span></div>}
                <div className="card-row full-width"><span className="label">Raw</span><span className="value mono eval-raw">{memBytesResult.raw_response}</span></div>
              </div>
            )}
            {monitorResult && (
              <div className="eval-result-card" style={{ marginTop: "0.4em" }}>
                <div className="card-row"><span className="label">Cmd</span><span className="value mono">{monitorResult.command}</span></div>
                <div className="card-row"><span className="label">OK</span><span className={monitorResult.success ? "badge badge-ok" : "badge badge-missing"}>{monitorResult.success ? "Yes" : "No"}</span></div>
                {monitorResult.parsed_value && <div className="card-row"><span className="label">Value</span><span className="value mono eval-value">{monitorResult.parsed_value}</span></div>}
                {monitorResult.error && <div className="card-row"><span className="label">Error</span><span className="value eval-error-text">{monitorResult.error}</span></div>}
                <div className="card-row full-width"><span className="label">Raw</span><span className="value mono eval-raw">{monitorResult.raw_response}</span></div>
              </div>
            )}
          </div>
          <div className="panel-divider" />
          <div className="devtools-section">
            <h3>MI Command</h3>
            <div className="panel-row">
              <input type="text" value={miCommand} onChange={(e) => onMiCommandChange(e.target.value)} placeholder="MI command..." style={{ flex: 1, fontFamily: "monospace", fontSize: "0.8em" }} />
              <button onClick={onSendMiCommand} disabled={!gdbStatus.running} className="btn-sm">{t.send}</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
