import type { PointerEvent as ReactPointerEvent, RefObject } from "react";
import { ConsoleWithResizer } from "./ConsoleWithResizer";
import type { I18nDict } from "../../app/i18n";
import type {
  LogTab,
  SerialTerminalLine,
  SerialStatus,
  StreamDecoderMode,
  DecoderMetrics,
} from "../../types";
import type { McpDebugLogApi } from "../../app/useMcpDebugLog";

export function ConsolePanelHost({
  onResizerPointerDown,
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
  onResizerPointerDown: (e: ReactPointerEvent) => void;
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
    <ConsoleWithResizer
      onResizerPointerDown={onResizerPointerDown}
      showLogs={showLogs}
      logTab={logTab}
      autoScrollLogs={autoScrollLogs}
      showVerboseLogs={showVerboseLogs}
      gdbLogs={gdbLogs}
      ocdLogs={ocdLogs}
      gdbLogEndRef={gdbLogEndRef}
      ocdLogEndRef={ocdLogEndRef}
      serialTerminalLines={serialTerminalLines}
      totalReceivedLines={totalReceivedLines}
      serialStatus={serialStatus}
      serialDecoderMode={serialDecoderMode}
      decoderMetrics={decoderMetrics}
      mcpLog={mcpLog}
      serialTerminalPaused={serialTerminalPaused}
      serialTerminalAutoScroll={serialTerminalAutoScroll}
      serialShowTimestamp={serialShowTimestamp}
      serialTerminalViewMode={serialTerminalViewMode}
      serialTxMode={serialTxMode}
      serialTxInput={serialTxInput}
      serialAppendNewline={serialAppendNewline}
      t={t}
      language={language}
      onToggleLogs={onToggleLogs}
      onLogTabChange={onLogTabChange}
      onAutoScrollLogsChange={onAutoScrollLogsChange}
      onShowVerboseLogsChange={onShowVerboseLogsChange}
      onTerminalSend={onTerminalSend}
      onTerminalClear={onTerminalClear}
      onTerminalCopy={onTerminalCopy}
      onTerminalSave={onTerminalSave}
      onTerminalPausedChange={onTerminalPausedChange}
      onTerminalAutoScrollChange={onTerminalAutoScrollChange}
      onTerminalShowTimestampChange={onTerminalShowTimestampChange}
      onTerminalViewModeChange={onTerminalViewModeChange}
      onTerminalTxModeChange={onTerminalTxModeChange}
      onTerminalTxInputChange={onTerminalTxInputChange}
      onTerminalAppendNewlineChange={onTerminalAppendNewlineChange}
    />
  );
}
