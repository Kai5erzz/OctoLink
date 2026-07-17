import { useState, useRef, useEffect } from "react";
import type { StreamDecoderMode, SerialRxEvent, SerialTerminalLine, StreamVariable, StreamSamplePoint, SerialStatus } from "../types/serial";
import type { WatchVariable } from "../types/gdb";
import {
  formatSerialRxForTerminal,
  decodeOctolinkFrames, throttleCrcLog, decodeLineKVPairs, decodeJsonLinesPairs,
  DEFAULT_DECODER_METRICS, type DecoderMetrics,
} from "./serialDecoders";
import {
  buildSerialTxBytes, createTerminalLine,
  copySerialTerminalText, saveSerialTerminalText,
  buildDemoSerialEvents, getStreamValueByExpression as getStreamValueByExpr,
  computeStreamLastValue, buildStreamHistoryPatches, estimateStreamHz,
  buildNextStreamVariable, buildClearedStreamMetadata, defaultStreamBindingForKey,
} from "./serialHandlers";
import {
  listSerialPorts, openSerial as openSerialApi, closeSerial as closeSerialApi,
  getSerialStatus, writeSerial, safeListen, recordTelemetrySamples,
  type TelemetryRecordInput,
} from "./tauriApi";

export type BindingResult = { found: boolean; valueRaw: string | null; numericValue: number | null; arrayValue?: number[] | null; displayValue?: string; valueType?: WatchVariable["value_type"]; status: "ok"|"missing"|"stale"|"error"|"no_data"; lastUpdateMs?: number | null; sourceName?: string; shape?: number[] };

const MAX_TERMINAL_LINES = 12000;
const MAX_TERMINAL_QUEUE_LINES = 5000;
const SERIAL_UI_FLUSH_MS = 80;
const SERIAL_UI_HIDDEN_FLUSH_MS = 250;
const MAX_PENDING_TELEMETRY_SAMPLES = 4096;
const TELEMETRY_BATCH_SIZE = 512;

export function useSerialHandlers(deps: {
  serialPortName: string;
  serialBaudRate: number;
  serialDataBits: number;
  serialStopBits: number;
  serialParity: string;
  serialFlowControl: string;
  serialDecoderMode: StreamDecoderMode;
  showLogs: boolean;
  logTab: string;
  serialTerminalPaused: boolean;
  language: string;
  maxStreamHistory: number;
  setSerialStatus: React.Dispatch<React.SetStateAction<SerialStatus>>;
  pushToast: (type: "error" | "info" | "success" | "warning", title: string, message?: string, timeoutMs?: number) => string;
  setLogTab: React.Dispatch<React.SetStateAction<any>>;
  setShowLogs: React.Dispatch<React.SetStateAction<boolean>>;
  setWorkspaceDirty: React.Dispatch<React.SetStateAction<boolean>>;
  setProfileMessage: React.Dispatch<React.SetStateAction<{ type: "info" | "error" | "success"; text: string } | null>>;
}) {
  const {
    serialPortName, serialBaudRate, serialDataBits, serialStopBits,
    serialParity, serialFlowControl, serialDecoderMode,
    showLogs, logTab, serialTerminalPaused,
    language, maxStreamHistory,
    setSerialStatus, pushToast, setLogTab, setShowLogs,
    setWorkspaceDirty, setProfileMessage,
  } = deps;

  const serialDecoderModeRef = useRef<StreamDecoderMode>(serialDecoderMode);
  serialDecoderModeRef.current = serialDecoderMode;
  const showLogsRef = useRef(showLogs);
  showLogsRef.current = showLogs;
  const logTabRef = useRef(logTab);
  logTabRef.current = logTab;
  const serialTerminalPausedRef = useRef(serialTerminalPaused);
  serialTerminalPausedRef.current = serialTerminalPaused;

  const [serialTerminalLines, setSerialTerminalLines] = useState<SerialTerminalLine[]>([]);
  const totalReceivedRef = useRef(0);
  const [totalReceivedLines, setTotalReceivedLines] = useState(0);
  const [streamVariables, setStreamVariables] = useState<Record<string, StreamVariable>>({});
  const [_streamDataVersion, setStreamDataVersion] = useState(0);

  const serialDecodeBufferRef = useRef<number[]>([]);
  const serialLineBufferRef = useRef<string>("");
  const decoderMetricsRef = useRef<DecoderMetrics>({ ...DEFAULT_DECODER_METRICS });
  const streamHzTimestampsRef = useRef<Record<string, number[]>>({});
  const serialAutoOpenedRef = useRef(false);
  const serialTerminalQueueRef = useRef<SerialTerminalLine[]>([]);
  const serialTerminalDroppedRef = useRef(0);
  const serialRxBytesPendingRef = useRef(0);
  const streamDirtyRef = useRef(false);
  const serialUiFlushTimerRef = useRef<number | null>(null);
  const lastSerialUiFlushRef = useRef(0);

  const streamHistoryRef = useRef<Record<string, StreamSamplePoint[]>>({});
  const streamLatestRef = useRef<Record<string, StreamVariable>>({});
  const telemetryQueueRef = useRef<TelemetryRecordInput[]>([]);
  const telemetryFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const telemetryInFlightRef = useRef(false);
  const disposedRef = useRef(false);

  async function refreshSerialPorts() {
    try { const ports = await listSerialPorts(); return ports; } catch (e) { setProfileMessage({ type: "error", text: String(e) }); return []; }
  }
  async function openSerial() {
    if (!serialPortName) { pushToast("error", language === "zh" ? "未选择串口" : "No port selected"); return; }
    try {
      const status = await openSerialApi({ portName: serialPortName, baudRate: Number(serialBaudRate), dataBits: Number(serialDataBits), stopBits: Number(serialStopBits), parity: serialParity, flowControl: serialFlowControl, timeoutMs: 50 });
      setSerialStatus(status);
      if (status.lastError) { pushToast("error", language === "zh" ? "串口打开失败" : "Serial open failed", status.lastError); return; }
      pushToast("success", language === "zh" ? "串口已打开" : "Serial opened", `${serialPortName} @ ${serialBaudRate}`);
      setLogTab("serial");
      setShowLogs(true);
    } catch (e) { pushToast("error", language === "zh" ? "串口打开失败" : "Serial open failed", String(e)); }
  }
  async function closeSerial() {
    try { const status = await closeSerialApi(); setSerialStatus(status); serialAutoOpenedRef.current = false; pushToast("info", language === "zh" ? "串口已关闭" : "Serial closed"); } catch (e) { pushToast("error", language === "zh" ? "串口关闭失败" : "Serial close failed", String(e)); }
  }
  async function refreshSerialStatus() {
    try { const status = await getSerialStatus(); setSerialStatus(status); } catch {}
  }
  async function handleTerminalSend(data: { text: string; mode: "text"|"hex"; newline: "none"|"lf"|"crlf" }) {
    try {
      const encoded = buildSerialTxBytes(data.text, data.mode, data.newline);
      if (encoded.length === 0) return;
      const bytes = Array.from(encoded);
      const status = await writeSerial({ data: bytes });
      setSerialStatus(status);
      const hex = bytes.map(b => b.toString(16).padStart(2, "0").toUpperCase()).join(" ");
      const text = new TextDecoder().decode(encoded);
      appendTerminalLine("tx", text, hex, bytes);
    } catch (e) { appendTerminalLine("system", `TX Error: ${e}`, "", []); }
  }
  function appendTerminalLine(direction: "rx"|"tx"|"system", text: string, hex: string, bytes: number[]) {
    const line = createTerminalLine(direction, text, hex, bytes, `sl-${Date.now()}-${Math.random().toString(36).slice(2,6)}`, Date.now());
    serialTerminalQueueRef.current.push(line);
    if (serialTerminalQueueRef.current.length > MAX_TERMINAL_QUEUE_LINES) {
      const dropped = serialTerminalQueueRef.current.length - MAX_TERMINAL_QUEUE_LINES;
      serialTerminalQueueRef.current.splice(0, dropped);
      serialTerminalDroppedRef.current += dropped;
    }
    scheduleSerialUiFlush();
  }
  function scheduleSerialUiFlush() {
    if (serialUiFlushTimerRef.current != null) return;
    const now = performance.now();
    const elapsed = now - lastSerialUiFlushRef.current;
    const flushInterval = document.visibilityState === "hidden" ? SERIAL_UI_HIDDEN_FLUSH_MS : SERIAL_UI_FLUSH_MS;
    const delay = Math.max(0, flushInterval - elapsed);
    serialUiFlushTimerRef.current = window.setTimeout(() => {
      serialUiFlushTimerRef.current = null;
      flushSerialUi();
    }, delay);
  }
  function flushSerialUi() {
    lastSerialUiFlushRef.current = performance.now();
    const queuedLines = serialTerminalQueueRef.current;
    serialTerminalQueueRef.current = [];
    const droppedLines = serialTerminalDroppedRef.current;
    serialTerminalDroppedRef.current = 0;
    const pendingBytes = serialRxBytesPendingRef.current;
    serialRxBytesPendingRef.current = 0;
    if (queuedLines.length > 0 || droppedLines > 0) {
      totalReceivedRef.current += queuedLines.length + droppedLines;
      setTotalReceivedLines(totalReceivedRef.current);
      if (droppedLines > 0) {
        queuedLines.unshift(createTerminalLine(
          "system",
          `RX summary: ${droppedLines.toLocaleString()} lines folded before UI flush`,
          "",
          [],
          `sl-${Date.now()}-folded`,
          Date.now(),
        ));
      }
      setSerialTerminalLines(prev => {
        const next = prev.concat(queuedLines);
        return next.length > MAX_TERMINAL_LINES ? next.slice(-MAX_TERMINAL_LINES) : next;
      });
    }
    if (pendingBytes > 0) {
      setSerialStatus((prev: SerialStatus) => ({ ...prev, rxBytes: prev.rxBytes + pendingBytes }));
    }
    if (streamDirtyRef.current) {
      streamDirtyRef.current = false;
      setStreamVariables({ ...streamLatestRef.current });
      setStreamDataVersion(v => v + 1);
    }
    if (serialTerminalQueueRef.current.length > 0 || serialRxBytesPendingRef.current > 0 || streamDirtyRef.current) {
      scheduleSerialUiFlush();
    }
  }

  function flushTelemetryQueue() {
    if (telemetryFlushTimerRef.current) {
      clearTimeout(telemetryFlushTimerRef.current);
      telemetryFlushTimerRef.current = null;
    }
    if (telemetryInFlightRef.current) return;
    const batch = telemetryQueueRef.current.splice(0, TELEMETRY_BATCH_SIZE);
    if (batch.length === 0) return;
    telemetryInFlightRef.current = true;
    void recordTelemetrySamples(batch)
      .catch(() => {})
      .finally(() => {
        telemetryInFlightRef.current = false;
        if (!disposedRef.current && telemetryQueueRef.current.length > 0) scheduleTelemetryFlush();
      });
  }

  function scheduleTelemetryFlush() {
    if (telemetryQueueRef.current.length >= TELEMETRY_BATCH_SIZE && !telemetryInFlightRef.current) {
      flushTelemetryQueue();
      return;
    }
    if (telemetryFlushTimerRef.current) return;
    telemetryFlushTimerRef.current = setTimeout(flushTelemetryQueue, 250);
  }

  function enqueueStreamTelemetry(key: string, name: string, point: StreamSamplePoint) {
    telemetryQueueRef.current.push({
      source: "stream",
      key,
      label: key === name ? name : `${name} ${key}`,
      value: point.value,
      text: String(point.value),
      raw: point.raw,
      timestampMs: point.t,
    });
    if (telemetryQueueRef.current.length > MAX_PENDING_TELEMETRY_SAMPLES) {
      telemetryQueueRef.current.splice(
        0,
        telemetryQueueRef.current.length - MAX_PENDING_TELEMETRY_SAMPLES,
      );
    }
    scheduleTelemetryFlush();
  }

  async function copySerialTerminal() {
    const text = copySerialTerminalText(serialTerminalLines);
    try { await navigator.clipboard.writeText(text); setProfileMessage({ type: "success", text: language === "zh" ? "已复制" : "Copied" }); } catch {}
  }
  async function saveSerialTerminal() {
    try {
      const path = await saveSerialTerminalText(serialTerminalLines);
      if (path) setProfileMessage({ type: "success", text: language === "zh" ? "已保存" : "Saved" });
    } catch {}
  }
  function clearSerialTerminal() {
    serialTerminalQueueRef.current = [];
    serialTerminalDroppedRef.current = 0;
    setSerialTerminalLines([]);
    totalReceivedRef.current = 0;
    setTotalReceivedLines(0);
  }

  function handleSerialRx(event: SerialRxEvent) {
    const mode = serialDecoderModeRef.current;
    const isBinaryMode = mode === "octolink_binary";
    const shouldShowTerminal = !serialTerminalPausedRef.current && showLogsRef.current && logTabRef.current === "serial";
    if (shouldShowTerminal) {
      const formatted = formatSerialRxForTerminal(event);
      appendTerminalLine("rx", formatted.text, formatted.hex, formatted.bytes);
    }
    serialRxBytesPendingRef.current += event.bytes.length;
    if (!serialAutoOpenedRef.current) {
      serialAutoOpenedRef.current = true;
      setLogTab("serial");
      setShowLogs(true);
    }
    if (isBinaryMode) {
      const buf = serialDecodeBufferRef.current;
      for (let i = 0; i < event.bytes.length; i++) buf.push(event.bytes[i]);
      decodeOctolinkBinary();
    } else {
      serialDecodeBufferRef.current = [...serialDecodeBufferRef.current, ...event.bytes];
      if (mode === "line_kv") decodeLineKV(event.textLossy);
      else if (mode === "json_lines") decodeJsonLines(event.textLossy);
    }
  }

  function decodeLineKV(text: string) {
    decodeLineKVPairs(text, serialLineBufferRef, (key, name, vt, val, raw) => {
      updateStreamVariable(key, name, vt, val, raw);
    }, appendSystemLine);
  }
  function decodeJsonLines(text: string) {
    decodeJsonLinesPairs(text, serialLineBufferRef, (key, name, vt, val, raw, shape) => {
      updateStreamVariable(key, name, vt, val, raw, shape);
    }, appendSystemLine);
  }
  function appendSystemLine(msg: string) { appendTerminalLine("system", msg, "", []); }
  function decodeOctolinkBinary() {
    const m = decoderMetricsRef.current;
    const { frames, remaining } = decodeOctolinkFrames(serialDecodeBufferRef.current, m);
    for (const f of frames) {
      updateStreamVariable(`stream:${f.varId}`, `var_${f.varId}`, f.vt, f.value, `bin:${f.varId}`, f.shape);
    }
    serialDecodeBufferRef.current = remaining;
    throttleCrcLog(m, appendSystemLine);
  }
  function updateStreamVariable(key: string, name: string, valueType: WatchVariable["value_type"], value: unknown, raw: string, shape?: number[]) {
    const now = Date.now();
    const existing = streamLatestRef.current[key];
    const defaults = defaultStreamBindingForKey(key);
    const telemetryName = existing?.displayName ?? defaults.displayName ?? name;
    const lastValue = computeStreamLastValue(value, raw);
    const patches = buildStreamHistoryPatches(key, value, raw, now);
    for (const p of patches) {
      if (!streamHistoryRef.current[p.key]) streamHistoryRef.current[p.key] = [];
      const history = streamHistoryRef.current[p.key];
      history.push(p.point);
      if (history.length > maxStreamHistory) {
        history.splice(0, history.length - maxStreamHistory);
      }
      enqueueStreamTelemetry(p.key, telemetryName, p.point);
    }
    if (!streamHzTimestampsRef.current[key]) streamHzTimestampsRef.current[key] = [];
    const tsArr = streamHzTimestampsRef.current[key];
    tsArr.push(now);
    if (tsArr.length > 20) tsArr.shift();
    const hz = estimateStreamHz(tsArr);
    const sampleCount = (existing?.sampleCount ?? 0) + 1;
    const nextVar = buildNextStreamVariable(existing, key, name, valueType, lastValue, raw, hz, sampleCount, now, shape);
    streamLatestRef.current[key] = nextVar;
    streamDirtyRef.current = true;
    scheduleSerialUiFlush();
  }
  function clearStreamData(options?: { clearTerminal?: boolean; keepMetadata?: boolean }) {
    const keepMetadata = options?.keepMetadata === true;
    if (keepMetadata) {
      const metadataOnly = buildClearedStreamMetadata(streamLatestRef.current);
      streamLatestRef.current = metadataOnly;
      setStreamVariables({ ...metadataOnly });
    } else {
      streamLatestRef.current = {};
      setStreamVariables({});
    }
    streamHistoryRef.current = {};
    serialDecodeBufferRef.current = [];
    serialLineBufferRef.current = "";
    serialTerminalDroppedRef.current = 0;
    streamHzTimestampsRef.current = {};
    decoderMetricsRef.current = { ...DEFAULT_DECODER_METRICS };
    setStreamDataVersion(v => v + 1);
    setWorkspaceDirty(true);
    if (options?.clearTerminal) {
      setSerialTerminalLines([]);
      totalReceivedRef.current = 0;
      setTotalReceivedLines(0);
    }
    setProfileMessage({
      type: "success",
      text: language === "zh"
        ? (keepMetadata ? "已清空数据流数值与历史" : "已清空数据流变量")
        : (keepMetadata ? "Stream values and history cleared" : "Stream variables cleared"),
    });
  }
  function confirmAndClearStreamData(clearTerminal = false) {
    const ok = window.confirm(
      language === "zh"
        ? "确定清空当前所有数据流变量和历史数据吗？这不会关闭串口，也不会删除仪表盘组件。"
        : "Clear all current stream variables and history? This will not close the serial port or delete dashboard widgets."
    );
    if (!ok) return;
    clearStreamData({ clearTerminal });
  }
  function injectDemoSerialData() {
    for (const evt of buildDemoSerialEvents()) {
      handleSerialRx(evt);
    }
    setProfileMessage({ type: "success", text: language === "zh" ? "已注入演示数据" : "Demo data injected" });
  }
  function getStreamValueByExpression(expression: string): BindingResult {
    return getStreamValueByExpr(expression, streamLatestRef.current);
  }

  useEffect(() => {
    let unlistenRx: (() => void) | undefined;
    let unlistenStatus: (() => void) | undefined;
    safeListen<SerialRxEvent>("serial-rx", (e) => { handleSerialRx(e.payload); }).then(fn => { unlistenRx = fn; });
    safeListen("serial-status-updated", () => refreshSerialStatus()).then(fn => { unlistenStatus = fn; });
    return () => { unlistenRx?.(); unlistenStatus?.(); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    disposedRef.current = false;
    return () => {
      disposedRef.current = true;
      if (serialUiFlushTimerRef.current != null) {
        clearTimeout(serialUiFlushTimerRef.current);
        serialUiFlushTimerRef.current = null;
      }
      if (telemetryFlushTimerRef.current) clearTimeout(telemetryFlushTimerRef.current);
      telemetryFlushTimerRef.current = null;
      telemetryQueueRef.current = [];
    };
  }, []);

  return {
    streamHistoryRef,
    streamLatestRef,
    decoderMetricsRef,
    serialTerminalLines, setSerialTerminalLines,
    totalReceivedLines,
    streamVariables, setStreamVariables,
    _streamDataVersion, setStreamDataVersion,
    handleSerialRx,
    appendTerminalLine,
    refreshSerialPorts, openSerial, closeSerial,
    handleTerminalSend,
    copySerialTerminal, saveSerialTerminal, clearSerialTerminal,
    clearStreamData, confirmAndClearStreamData,
    injectDemoSerialData, updateStreamVariable,
    getStreamValueByExpression,
  };
}
