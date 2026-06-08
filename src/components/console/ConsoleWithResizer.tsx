import type { PointerEvent as ReactPointerEvent } from "react";
import { ConsolePanel } from "./ConsolePanel";
import type { I18nDict } from "../../app/i18n";
import type {
  LogTab,
  SerialTerminalLine,
  SerialStatus,
  StreamDecoderMode,
  DecoderMetrics,
} from "../../types";
import type { McpDebugLogApi } from "../../app/useMcpDebugLog";
import type { RefObject } from "react";

export function ConsoleWithResizer({
  onResizerPointerDown,
  ...panelProps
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
  onResizerPointerDown: (e: ReactPointerEvent) => void;
}) {
  return (
    <>
      <div className="workspace-resizer horizontal" onPointerDown={onResizerPointerDown} />
      <ConsolePanel {...panelProps} />
    </>
  );
}
