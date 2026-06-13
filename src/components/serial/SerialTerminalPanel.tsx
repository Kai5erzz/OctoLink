import { useEffect, useMemo, useRef, useState } from "react";
import type { I18nDict } from "../../app/i18n";
import type {
  SerialTerminalLine,
  SerialStatus,
  StreamDecoderMode,
  DecoderMetrics,
} from "../../types";

const ROW_HEIGHT = 28;
const OVERSCAN_ROWS = 8;

export function SerialTerminalPanel({
  lines,
  totalReceivedLines,
  status,
  decoderMode,
  decoderMetrics,
  compact,
  paused,
  autoScroll,
  showTimestamp,
  viewMode,
  txMode,
  txInput,
  appendNewline,
  t,
  language,
  onSend,
  onClear,
  onCopy,
  onSave,
  onPausedChange,
  onAutoScrollChange,
  onShowTimestampChange,
  onViewModeChange,
  onTxModeChange,
  onTxInputChange,
  onAppendNewlineChange,
}: {
  lines: SerialTerminalLine[];
  totalReceivedLines: number;
  status: SerialStatus;
  decoderMode: StreamDecoderMode;
  decoderMetrics: DecoderMetrics;
  compact?: boolean;
  paused: boolean;
  autoScroll: boolean;
  showTimestamp: boolean;
  viewMode: "text" | "hex" | "mixed";
  txMode: "text" | "hex";
  txInput: string;
  appendNewline: "none" | "lf" | "crlf";
  t: I18nDict;
  language: string;
  onSend: (data: { text: string; mode: "text" | "hex"; newline: "none" | "lf" | "crlf" }) => void;
  onClear: () => void;
  onCopy: () => void;
  onSave: () => void;
  onPausedChange: (v: boolean) => void;
  onAutoScrollChange: (v: boolean) => void;
  onShowTimestampChange: (v: boolean) => void;
  onViewModeChange: (v: "text" | "hex" | "mixed") => void;
  onTxModeChange: (v: "text" | "hex") => void;
  onTxInputChange: (v: string) => void;
  onAppendNewlineChange: (v: "none" | "lf" | "crlf") => void;
}) {
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(240);
  const hiddenCount = Math.max(0, totalReceivedLines - lines.length);

  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const update = () => setViewportHeight(el.clientHeight || 240);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const el = bodyRef.current;
    if (el && autoScroll && !paused && stickToBottomRef.current) {
      window.requestAnimationFrame(() => {
        el.scrollTop = el.scrollHeight;
      });
    }
  }, [autoScroll, paused, lines.length]);

  useEffect(() => {
    if (autoScroll) {
      stickToBottomRef.current = true;
    }
  }, [autoScroll]);

  const visibleRange = useMemo(() => {
    const start = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN_ROWS);
    const end = Math.min(lines.length, Math.ceil((scrollTop + viewportHeight) / ROW_HEIGHT) + OVERSCAN_ROWS);
    return { start, end };
  }, [lines.length, scrollTop, viewportHeight]);

  const visibleLines = useMemo(
    () => lines.slice(visibleRange.start, visibleRange.end),
    [lines, visibleRange.start, visibleRange.end],
  );

  function handleSend() {
    if (!txInput.trim()) return;
    onSend({ text: txInput, mode: txMode, newline: appendNewline });
    onTxInputChange("");
  }

  return (
    <div className={`serial-terminal${compact ? " serial-terminal-compact" : ""}`}>
      <div className="serial-terminal-header">
        <span className="serial-terminal-header-stats">{t.rxBytes}: {status.rxBytes} / {t.txBytes}: {status.txBytes}</span>
        {decoderMode === "octolink_binary" && (() => {
          const m = decoderMetrics;
          return <span className="serial-terminal-header-stats" style={{ marginLeft: 8, opacity: 0.7 }}>OK:{m.framesOk} CRC:{m.crcError} Inv:{m.invalidHeader + m.invalidLength} Sync:{m.resyncDropBytes}B Buf:{m.decodeBufferLen}</span>;
        })()}
      </div>
      <div className="serial-terminal-toolbar">
        <div className="serial-terminal-toolbar-group">
          <select className="serial-terminal-select" value={viewMode} onChange={(e) => onViewModeChange(e.target.value as "text" | "hex" | "mixed")}>
            <option value="text">{t.terminalText}</option>
            <option value="hex">{t.terminalHex}</option>
            <option value="mixed">{t.terminalMixed}</option>
          </select>
          <label className="watch-interval-label"><input type="checkbox" checked={showTimestamp} onChange={(e) => onShowTimestampChange(e.target.checked)} /><span>{t.timestamp}</span></label>
          <label className="watch-interval-label"><input type="checkbox" checked={paused} onChange={(e) => onPausedChange(e.target.checked)} /><span>{t.pause}</span></label>
          <label className="watch-interval-label"><input type="checkbox" checked={autoScroll} onChange={(e) => onAutoScrollChange(e.target.checked)} /><span>{t.autoScroll}</span></label>
        </div>
        <div className="serial-terminal-toolbar-group">
          <button className="serial-terminal-action" onClick={onClear}>{t.clear}</button>
          {!compact && <button className="serial-terminal-action" onClick={onCopy}>{t.copy}</button>}
          {!compact && <button className="serial-terminal-action" onClick={onSave}>{t.saveFile}</button>}
        </div>
      </div>
      <div
        className="serial-terminal-body serial-terminal-virtual"
        ref={bodyRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
          stickToBottomRef.current = distanceToBottom < ROW_HEIGHT * 4;
          setScrollTop(el.scrollTop);
        }}
      >
        {lines.length === 0 && <div className="serial-terminal-line system"><span>{t.noSerialData}</span></div>}
        {hiddenCount > 0 && (
          <div className="serial-terminal-hidden-summary">
            {language === "zh"
              ? `已折叠 ${hiddenCount.toLocaleString()} 条早期日志，复制/保存会使用内存中的最近 ${lines.length.toLocaleString()} 条`
              : `${hiddenCount.toLocaleString()} older lines folded; copy/save uses the latest ${lines.length.toLocaleString()} lines in memory`}
          </div>
        )}
        <div className="serial-terminal-spacer" style={{ height: lines.length * ROW_HEIGHT }}>
          {visibleLines.map((line, idx) => (
            <div
              key={line.id}
              className={`serial-terminal-line ${line.direction}`}
              style={{ transform: `translateY(${(visibleRange.start + idx) * ROW_HEIGHT}px)` }}
            >
              <span className={`serial-terminal-badge ${line.direction}`}>{line.direction === "rx" ? "RX" : line.direction === "tx" ? "TX" : "SYS"}</span>
              {showTimestamp && <span className="serial-terminal-ts">{new Date(line.t).toLocaleTimeString()}</span>}
              {viewMode === "text" && <span className="serial-terminal-text">{line.text}</span>}
              {viewMode === "hex" && <span className="serial-terminal-hex">{line.hex}</span>}
              {viewMode === "mixed" && <>
                <span className="serial-terminal-hex">{line.hex}</span>
                <span className="serial-terminal-text">{line.text}</span>
              </>}
            </div>
          ))}
        </div>
      </div>
      <div className="serial-tx-row">
        <select className="serial-terminal-select" style={{ width: 92 }} value={txMode} onChange={(e) => onTxModeChange(e.target.value as "text" | "hex")}>
          <option value="text">{t.terminalText}</option>
          <option value="hex">{t.terminalHex}</option>
        </select>
        <select className="serial-terminal-select" style={{ width: 110 }} value={appendNewline} onChange={(e) => onAppendNewlineChange(e.target.value as "none" | "lf" | "crlf")}>
          <option value="none">{t.noNewline}</option>
          <option value="lf">LF</option>
          <option value="crlf">CRLF</option>
        </select>
        <input
          type="text"
          className="serial-tx-input"
          value={txInput}
          onChange={(e) => onTxInputChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              handleSend();
            }
          }}
          placeholder={t.txPlaceholder}
        />
        <button className="serial-send-button" onClick={handleSend}>{t.send}</button>
      </div>
    </div>
  );
}
