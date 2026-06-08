import type { RefObject } from "react";
import type { I18nDict } from "../../app/i18n";
import type {
  LogTab,
  SerialTerminalLine,
  SerialStatus,
  StreamDecoderMode,
  DecoderMetrics,
} from "../../types";
import { SerialTerminalPanel } from "../serial/SerialTerminalPanel";
import type { McpDebugLogApi } from "../../app/useMcpDebugLog";
import { McpDebugLog } from "../agent/McpDebugLog";

export function ConsolePanel({
  showLogs,
  logTab,
  autoScrollLogs,
  showVerboseLogs,
  gdbLogs,
  ocdLogs,
  gdbLogEndRef,
  ocdLogEndRef,
  serialTerminalLines,
  totalReceivedLines,
  serialStatus,
  serialDecoderMode,
  decoderMetrics,
  mcpLog,
  serialTerminalPaused,
  serialTerminalAutoScroll,
  serialShowTimestamp,
  serialTerminalViewMode,
  serialTxMode,
  serialTxInput,
  serialAppendNewline,
  t,
  language,
  onToggleLogs,
  onLogTabChange,
  onAutoScrollLogsChange,
  onShowVerboseLogsChange,
  onTerminalSend,
  onTerminalClear,
  onTerminalCopy,
  onTerminalSave,
  onTerminalPausedChange,
  onTerminalAutoScrollChange,
  onTerminalShowTimestampChange,
  onTerminalViewModeChange,
  onTerminalTxModeChange,
  onTerminalTxInputChange,
  onTerminalAppendNewlineChange,
}: {
  showLogs: boolean;
  logTab: LogTab;
  autoScrollLogs: boolean;
  showVerboseLogs: boolean;
  gdbLogs: string[];
  ocdLogs: string[];
  gdbLogEndRef: RefObject<HTMLDivElement | null>;
  ocdLogEndRef: RefObject<HTMLDivElement | null>;
  serialTerminalLines: SerialTerminalLine[];
  totalReceivedLines: number;
  serialStatus: SerialStatus;
  serialDecoderMode: StreamDecoderMode;
  decoderMetrics: DecoderMetrics;
  mcpLog: McpDebugLogApi;
  serialTerminalPaused: boolean;
  serialTerminalAutoScroll: boolean;
  serialShowTimestamp: boolean;
  serialTerminalViewMode: "text" | "hex" | "mixed";
  serialTxMode: "text" | "hex";
  serialTxInput: string;
  serialAppendNewline: "none" | "lf" | "crlf";
  t: I18nDict;
  language: string;
  onToggleLogs: () => void;
  onLogTabChange: (tab: LogTab) => void;
  onAutoScrollLogsChange: (v: boolean) => void;
  onShowVerboseLogsChange: (v: boolean) => void;
  onTerminalSend: (data: { text: string; mode: "text" | "hex"; newline: "none" | "lf" | "crlf" }) => void;
  onTerminalClear: () => void;
  onTerminalCopy: () => void;
  onTerminalSave: () => void;
  onTerminalPausedChange: (v: boolean) => void;
  onTerminalAutoScrollChange: (v: boolean) => void;
  onTerminalShowTimestampChange: (v: boolean) => void;
  onTerminalViewModeChange: (v: "text" | "hex" | "mixed") => void;
  onTerminalTxModeChange: (v: "text" | "hex") => void;
  onTerminalTxInputChange: (v: string) => void;
  onTerminalAppendNewlineChange: (v: "none" | "lf" | "crlf") => void;
}) {
  return (
    <section className="console-panel">
      <div className="console-header" onClick={onToggleLogs}>
        <span className="arrow">{showLogs ? "▼" : "▶"}</span>
        <span>{t.console}</span>
        <div className="console-tabs">
          <button className={`log-tab ${logTab === "gdb" ? "active" : ""}`} onClick={(e) => { e.stopPropagation(); onLogTabChange("gdb"); }}>GDB</button>
          <button className={`log-tab ${logTab === "openocd" ? "active" : ""}`} onClick={(e) => { e.stopPropagation(); onLogTabChange("openocd"); }}>OpenOCD</button>
          <button className={`log-tab ${logTab === "serial" ? "active" : ""}`} onClick={(e) => { e.stopPropagation(); onLogTabChange("serial"); }}>Serial</button>
          <button className={`log-tab ${logTab === "mcp" ? "active" : ""}`} onClick={(e) => { e.stopPropagation(); onLogTabChange("mcp"); }}>MCP</button>
        </div>
        {showLogs && (logTab === "gdb" || logTab === "openocd") && (
          <div className="console-controls" onClick={(e) => e.stopPropagation()}>
            <label className="watch-interval-label" onClick={(e) => e.stopPropagation()}>
              <input type="checkbox" checked={autoScrollLogs} onChange={(e) => onAutoScrollLogsChange(e.target.checked)} />
              <span>{t.autoScroll}</span>
            </label>
            <label className="watch-interval-label" onClick={(e) => e.stopPropagation()}>
              <input type="checkbox" checked={showVerboseLogs} onChange={(e) => onShowVerboseLogsChange(e.target.checked)} />
              <span>{t.verbose}</span>
            </label>
          </div>
        )}
      </div>
      {showLogs && (logTab === "gdb" || logTab === "openocd") && (
        <div className="console-body">
          {(logTab === "gdb" ? gdbLogs : ocdLogs).length === 0 && (
            <div className="log-empty">No {logTab.toUpperCase()} logs yet.</div>
          )}
          {(logTab === "gdb" ? gdbLogs : ocdLogs).map((line, i) => (
            <div key={i} className={`log-line ${line.includes("[octolink]") ? "log-octolink" : line.includes("[stderr]") ? "log-stderr" : "log-stdout"}`}>
              {line}
            </div>
          ))}
          <div ref={logTab === "gdb" ? gdbLogEndRef : ocdLogEndRef} />
        </div>
      )}
      {showLogs && logTab === "mcp" && (
        <div className="console-body console-body-mcp">
          <McpDebugLog log={mcpLog} />
        </div>
      )}
      {showLogs && logTab === "serial" && (
        <div className="console-body console-body-serial">
          <SerialTerminalPanel
            lines={serialTerminalLines}
            totalReceivedLines={totalReceivedLines}
            status={serialStatus}
            decoderMode={serialDecoderMode}
            decoderMetrics={decoderMetrics}
            paused={serialTerminalPaused}
            autoScroll={serialTerminalAutoScroll}
            showTimestamp={serialShowTimestamp}
            viewMode={serialTerminalViewMode}
            txMode={serialTxMode}
            txInput={serialTxInput}
            appendNewline={serialAppendNewline}
            t={t}
            language={language}
            onSend={onTerminalSend}
            onClear={onTerminalClear}
            onCopy={onTerminalCopy}
            onSave={onTerminalSave}
            onPausedChange={onTerminalPausedChange}
            onAutoScrollChange={onTerminalAutoScrollChange}
            onShowTimestampChange={onTerminalShowTimestampChange}
            onViewModeChange={onTerminalViewModeChange}
            onTxModeChange={onTerminalTxModeChange}
            onTxInputChange={onTerminalTxInputChange}
            onAppendNewlineChange={onTerminalAppendNewlineChange}
          />
        </div>
      )}
    </section>
  );
}
