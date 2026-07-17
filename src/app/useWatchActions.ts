import { useRef, useEffect, type Dispatch, type SetStateAction } from "react";
import {
  configureGdbDisplayWatch,
  pollGdbDisplay,
  recordTelemetrySamples,
  watchPoll,
  writeGdbVariable,
  type TelemetryRecordInput,
} from "./tauriApi";
import { parseWatchNumericValue } from "./workspaceUtils";
import { guessValueTypeFromSymbol } from "./variableUtils";
import { buildDefaultPlotChannelConfig } from "./watchHelpers";
import { CHART_COLORS } from "./constants";
import type {
  WatchVariable,
  WatchMode,
  GdbStatus,
  DisplayWatchItem,
} from "../types/gdb";
import type {
  WatchHistoryMap,
  PlotChannelConfig,
  SessionMarker,
} from "../types/plot";
import type { GdbTypeInfo } from "../types/symbols";

const MAX_PENDING_TELEMETRY_SAMPLES = 4096;
const TELEMETRY_BATCH_SIZE = 512;

export interface WatchActionsDeps {
  // Watch state
  watchVars: WatchVariable[];
  watchWriteDrafts: Record<string, string>;
  watchInput: string;
  valueType: WatchVariable["value_type"] | "auto";
  watchRunning: boolean;
  watchInterval: number;
  watchMode: WatchMode;
  runBeforeHaltMs: number;
  selectedWatchId: string | null;
  chartMaxPoints: number;
  // GDB status
  gdbStatus: GdbStatus;
  // Language
  language: string;
  t: { alreadyAdded: string; copied: string; complex: string; addRaw: string };
  // Setters
  setWatchVars: Dispatch<SetStateAction<WatchVariable[]>>;
  setWatchWriteDrafts: Dispatch<SetStateAction<Record<string, string>>>;
  setWatchWriteStatus: Dispatch<SetStateAction<Record<string, { state: "writing" | "ok" | "error"; message: string }>>>;
  setWatchInput: Dispatch<SetStateAction<string>>;
  setWatchRunning: Dispatch<SetStateAction<boolean>>;
  setWatchInterval: Dispatch<SetStateAction<number>>;
  setWatchError: Dispatch<SetStateAction<string>>;
  setWatchPollInfo: Dispatch<SetStateAction<{ targetBefore: string; targetAfter: string; resumed: boolean; warning: string | null; error: string | null; steps: string[] } | null>>;
  setLastPollStatus: Dispatch<SetStateAction<string>>;
  setLastPollElapsed: Dispatch<SetStateAction<number | null>>;
  setSkippedPolls: Dispatch<SetStateAction<number>>;
  setSelectedWatchId: Dispatch<SetStateAction<string | null>>;
  setChartVisibleIds: Dispatch<SetStateAction<Record<string, boolean>>>;
  setPlotChannelConfig: Dispatch<SetStateAction<Record<string, PlotChannelConfig>>>;
  setChartVersion: Dispatch<SetStateAction<number>>;
  setRecentWatchExpressions: Dispatch<SetStateAction<string[]>>;
  setProfileDirty: Dispatch<SetStateAction<boolean>>;
  setProfileMessage: Dispatch<SetStateAction<{ type: "error" | "info" | "success"; text: string } | null>>;
  setSessionMarkers: Dispatch<SetStateAction<SessionMarker[]>>;
  setWatchSessionId: Dispatch<SetStateAction<number>>;
  // Refs
  watchHistoryRef: React.MutableRefObject<WatchHistoryMap>;
  watchSessionIdRef: React.MutableRefObject<number>;
  displayMapRef: React.MutableRefObject<DisplayWatchItem[]>;
  streamHistoryRef: React.MutableRefObject<Record<string, { t: number; value: number }[]>>;
  // Callbacks
  querySymbolType: (expression: string, includePtype?: boolean, options?: { force?: boolean; silent?: boolean }) => Promise<GdbTypeInfo | null>;
  refreshGdbStatus: () => void;
}

export function useWatchActions(d: WatchActionsDeps) {
  const pollingRef = useRef(false);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const lastChartUpdateRef = useRef(0);
  const chartPendingRef = useRef(false);
  const telemetryQueueRef = useRef<TelemetryRecordInput[]>([]);
  const telemetryFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const telemetryInFlightRef = useRef(false);
  const disposedRef = useRef(false);
  const watchStartSeqRef = useRef(0);

  // Cleanup interval on unmount
  useEffect(() => {
    disposedRef.current = false;
    return () => {
      disposedRef.current = true;
      if (intervalRef.current) clearInterval(intervalRef.current);
      if (telemetryFlushTimerRef.current) clearTimeout(telemetryFlushTimerRef.current);
      telemetryFlushTimerRef.current = null;
      telemetryQueueRef.current = [];
    };
  }, []);

  // ── Helpers ─────────────────────────────────────────────────────────────

  function scheduleChartUpdate() {
    if (chartPendingRef.current) return;
    const now = Date.now();
    const elapsed = now - lastChartUpdateRef.current;
    if (elapsed >= 100) {
      lastChartUpdateRef.current = now;
      d.setChartVersion((v) => v + 1);
    } else {
      chartPendingRef.current = true;
      setTimeout(() => {
        chartPendingRef.current = false;
        lastChartUpdateRef.current = Date.now();
        d.setChartVersion((v) => v + 1);
      }, 100 - elapsed);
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

  function enqueueGdbTelemetry(expression: string, value: number, rawValue: string, timestampMs: number) {
    telemetryQueueRef.current.push({
      source: "gdb",
      key: expression,
      label: expression,
      value,
      text: rawValue,
      raw: rawValue,
      timestampMs,
    });
    if (telemetryQueueRef.current.length > MAX_PENDING_TELEMETRY_SAMPLES) {
      telemetryQueueRef.current.splice(
        0,
        telemetryQueueRef.current.length - MAX_PENDING_TELEMETRY_SAMPLES,
      );
    }
    scheduleTelemetryFlush();
  }

  function appendWatchSample(watch: Pick<WatchVariable, "id" | "expression">, rawValue: string) {
    const n = parseWatchNumericValue(rawValue);
    if (n == null) return;
    const now = Date.now();
    const list = d.watchHistoryRef.current[watch.id] ?? [];
    list.push({ t: now, value: n, raw: rawValue, sessionId: d.watchSessionIdRef.current });
    if (list.length > d.chartMaxPoints) {
      list.splice(0, list.length - d.chartMaxPoints);
    }
    d.watchHistoryRef.current[watch.id] = list;
    enqueueGdbTelemetry(watch.expression, n, rawValue, now);
    scheduleChartUpdate();
  }

  // ── Watch session tracking ──────────────────────────────────────────────

  function beginNewWatchSession() {
    d.setWatchSessionId((prev: number) => {
      const next = prev + 1;
      d.watchSessionIdRef.current = next;
      return next;
    });
  }

  // ── Display Poll watch ──────────────────────────────────────────────────

  async function configureDisplayWatch(): Promise<boolean> {
    const enabled = d.watchVars.filter((v) => v.enabled);
    if (enabled.length === 0) {
      d.setWatchError("No enabled watches to configure.");
      return false;
    }
    d.setWatchError("");
    try {
      const result = await configureGdbDisplayWatch({
        expressions: enabled.map((v) => v.expression),
      });
      if (result.success) {
        d.displayMapRef.current = result.displayMap;
        return true;
      }
      d.setWatchError(result.error ?? "Failed to configure display watch");
      return false;
    } catch (e) {
      d.setWatchError(String(e));
      return false;
    }
  }

  async function doGdbDisplayPoll() {
    if (pollingRef.current) return;
    pollingRef.current = true;
    const pollStart = Date.now();
    try {
      const result = await pollGdbDisplay({ timeoutMs: 500 });
      if (result.values.length > 0) {
        const watchByExpression = new Map(d.watchVars.map((watch) => [watch.expression, watch]));
        const resultByExpression = new Map(result.values.map((value) => [value.expression, value]));
        for (const pv of result.values) {
          if (pv.success && pv.value != null) {
            const watch = watchByExpression.get(pv.expression);
            if (watch) appendWatchSample(watch, pv.value);
          }
        }
        d.setWatchVars((prev) =>
          prev.map((v) => {
            const pv = resultByExpression.get(v.expression);
            if (!pv) return v;
            return {
              ...v,
              value: pv.success ? (pv.value ?? null) : v.value,
              error: pv.success ? null : (pv.error ?? null),
              last_error: pv.success ? null : (pv.error ?? null),
              raw_response: pv.rawLine,
              last_update_ms: pv.timestampMs,
              success_count: v.success_count + (pv.success ? 1 : 0),
              error_count: v.error_count + (pv.success ? 0 : 1),
              stale: false,
            };
          })
        );
      }
      d.setWatchError(result.error ?? "");
      d.setLastPollStatus(result.error ? "error" : "ok");
      d.setLastPollElapsed(result.elapsedMs);
    } catch (e) {
      d.setWatchError(String(e));
      d.setLastPollStatus("error");
      d.setLastPollElapsed(Date.now() - pollStart);
    } finally {
      pollingRef.current = false;
    }
  }

  // ── Generic watch poll (for old modes) ──────────────────────────────────

  async function doWatchPoll() {
    if (d.watchMode === "gdb_display_poll") return doGdbDisplayPoll();
    if (pollingRef.current) { d.setSkippedPolls((c) => c + 1); return; }
    pollingRef.current = true;
    const pollStart = Date.now();
    try {
      const enabled = d.watchVars.filter((v) => v.enabled);
      if (enabled.length === 0) return;
      const result = await watchPoll({
        expressions: enabled.map((v) => v.expression),
        timeout_ms: 500,
        mode: d.watchMode,
        run_before_halt_ms: d.runBeforeHaltMs,
      });
      if (result.batch && !result.error) {
        const watchByExpression = new Map(d.watchVars.map((watch) => [watch.expression, watch]));
        const resultByExpression = new Map(result.batch.results.map((value) => [value.expression, value]));
        for (const r of result.batch.results) {
          if (r.success && r.value != null) {
            const watch = watchByExpression.get(r.expression);
            if (watch) appendWatchSample(watch, r.value);
          }
        }
        d.setWatchVars((prev) =>
          prev.map((v) => {
            const r = resultByExpression.get(v.expression);
            if (!r) return v;
            return {
              ...v,
              value: r.success ? r.value : v.value,
              error: r.success ? null : r.error,
              last_error: r.success ? null : r.error,
              raw_response: r.raw_response,
              last_update_ms: r.timestamp_ms,
              success_count: v.success_count + (r.success ? 1 : 0),
              error_count: v.error_count + (r.success ? 0 : 1),
              stale: false,
            };
          })
        );
        d.setWatchError("");
      } else if (result.error) {
        d.setWatchError(result.error);
        d.setWatchVars((prev) =>
          prev.map((v) => (v.enabled ? { ...v, stale: true, last_error: result.error ?? v.last_error } : v))
        );
      }
      d.setWatchPollInfo({
        targetBefore: result.target_state_before,
        targetAfter: result.target_state_after,
        resumed: result.resumed,
        warning: result.warning ?? null,
        error: result.error ?? null,
        steps: result.steps,
      });
      d.setLastPollStatus(result.error ? "error" : result.warning ? "warn" : "ok");
      d.setLastPollElapsed(result.elapsed_ms);
      d.refreshGdbStatus();
    } catch (e) {
      const msg = String(e);
      if (msg.includes("Watch poll is already running")) {
        d.setSkippedPolls((c) => c + 1);
        d.setLastPollStatus("skipped");
      } else { d.setLastPollStatus("error"); }
      d.setWatchError(msg);
      d.setLastPollElapsed(Date.now() - pollStart);
    } finally { pollingRef.current = false; }
  }

  async function startWatchPolling() {
    if (intervalRef.current) return;
    const startSeq = watchStartSeqRef.current + 1;
    watchStartSeqRef.current = startSeq;
    let effectiveInterval = d.watchInterval;
    if (d.watchMode === "gdb_display_poll" && d.watchInterval < 100) {
      effectiveInterval = 100; d.setWatchInterval(100);
    }
    if ((d.watchMode === "sample_running" || d.watchMode === "openocd_memory_sample") && d.watchInterval < 3000) {
      effectiveInterval = 3000; d.setWatchInterval(3000);
    }
    beginNewWatchSession();
    d.setWatchRunning(true);
    d.setSkippedPolls(0);
    d.setWatchError("");
    d.setLastPollStatus("starting");
    d.setLastPollElapsed(null);

    if (d.watchMode === "gdb_display_poll") {
      const configured = await configureDisplayWatch();
      if (watchStartSeqRef.current !== startSeq) return;
      if (!configured) {
        d.setWatchRunning(false);
        d.setLastPollStatus("error");
        return;
      }
    }
    if (watchStartSeqRef.current !== startSeq) return;
    intervalRef.current = setInterval(doWatchPoll, effectiveInterval);
    void doWatchPoll();
  }

  function stopWatchPolling() {
    watchStartSeqRef.current += 1;
    if (intervalRef.current) { clearInterval(intervalRef.current); intervalRef.current = null; }
    d.setWatchRunning(false);
  }

  // ── Watch value management ──────────────────────────────────────────────

  function clearAllWatchValues() {
    d.watchHistoryRef.current = {};
    d.setWatchVars((prev) =>
      prev.map((v) => ({
        ...v,
        value: null,
        error: null,
        raw_response: "",
        last_update_ms: null,
        success_count: 0,
        error_count: 0,
        stale: false,
        last_error: null,
      }))
    );
    d.setChartVersion((v) => v + 1);
  }

  async function copyVariableName(expression: string) {
    try {
      await navigator.clipboard.writeText(expression);
      d.setProfileMessage({ type: "success", text: `${d.t.copied}: ${expression}` });
    } catch {
      d.setProfileMessage({ type: "error", text: "Failed to copy" });
    }
  }

  // ── Watch CRUD ──────────────────────────────────────────────────────────

  async function writeWatchVariable(v: WatchVariable) {
    const draft = (d.watchWriteDrafts[v.id] ?? "").trim();
    if (!draft) return;
    if (!d.gdbStatus.running) {
      const msg = d.language === "zh" ? "GDB 未运行" : "GDB is not running";
      d.setWatchWriteStatus((prev) => ({ ...prev, [v.id]: { state: "error", message: msg } }));
      d.setProfileMessage({ type: "error", text: msg });
      return;
    }

    d.setWatchWriteStatus((prev) => ({ ...prev, [v.id]: { state: "writing", message: d.language === "zh" ? "写入中" : "Writing" } }));
    try {
      const result = await writeGdbVariable({
        expression: v.expression, value: draft, timeoutMs: 3000,
      });
      if (result.success && result.readBackValue != null) {
        d.setWatchVars((prev) => prev.map((item) => item.id === v.id ? {
          ...item,
          value: result.readBackValue ?? null,
          error: null,
          raw_response: result.readRawResponse,
          last_update_ms: Date.now(),
          success_count: item.success_count + 1,
          stale: false,
          last_error: null,
        } : item));
        d.setWatchWriteDrafts((prev) => ({ ...prev, [v.id]: "" }));
        d.setWatchWriteStatus((prev) => ({
          ...prev,
          [v.id]: { state: "ok", message: `${d.language === "zh" ? "回读" : "Read"}: ${result.readBackValue}` },
        }));
        d.setProfileMessage({ type: "success", text: `${d.language === "zh" ? "已写入并回读" : "Written and read back"}: ${v.expression} = ${result.readBackValue}` });
      } else if (result.success) {
        const msg = d.language === "zh" ? "已发送，运行中未回读" : "Sent, read-back skipped";
        d.setWatchWriteDrafts((prev) => ({ ...prev, [v.id]: "" }));
        d.setWatchWriteStatus((prev) => ({ ...prev, [v.id]: { state: "ok", message: msg } }));
        d.setProfileMessage({ type: "success", text: `${msg}: ${v.expression}` });
      } else {
        const msg = result.error || (d.language === "zh" ? "写入失败" : "Write failed");
        d.setWatchVars((prev) => prev.map((item) => item.id === v.id ? {
          ...item,
          error: msg,
          last_error: msg,
          error_count: item.error_count + 1,
          stale: false,
        } : item));
        d.setWatchWriteStatus((prev) => ({ ...prev, [v.id]: { state: "error", message: msg } }));
        d.setProfileMessage({ type: "error", text: msg });
      }
    } catch (e) {
      const msg = String(e);
      d.setWatchVars((prev) => prev.map((item) => item.id === v.id ? {
        ...item,
        error: msg,
        last_error: msg,
        error_count: item.error_count + 1,
      } : item));
      d.setWatchWriteStatus((prev) => ({ ...prev, [v.id]: { state: "error", message: msg } }));
      d.setProfileMessage({ type: "error", text: msg });
    }
  }

  function addWatchExpression(expression: string, valueTypeOverride?: WatchVariable["value_type"], options?: { plotVisible?: boolean }) {
    const expr = expression.trim();
    if (!expr) return;
    if (d.watchVars.some((v) => v.expression === expr)) {
      const existing = d.watchVars.find((v) => v.expression === expr);
      if (existing) d.setSelectedWatchId(existing.id);
      d.setProfileMessage({ type: "info", text: `${d.t.alreadyAdded}: ${expr}` });
      return;
    }
    const newId = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const idx = d.watchVars.length;
    const rawType = valueTypeOverride || d.valueType;
    const vType: WatchVariable["value_type"] = rawType === "auto" ? "u32" : rawType;
    const plotVisible = options?.plotVisible ?? true;
    d.setWatchVars((prev) => [
      ...prev,
      {
        id: newId,
        expression: expr, enabled: true, value_type: vType,
        success_count: 0, error_count: 0,
      },
    ]);
    d.setChartVisibleIds((prev) => ({ ...prev, [newId]: plotVisible }));
    d.setPlotChannelConfig((prev) => ({
      ...prev,
      [newId]: buildDefaultPlotChannelConfig(CHART_COLORS[idx % CHART_COLORS.length], plotVisible),
    }));
    d.setSelectedWatchId(newId);
    addRecentWatchExpression(expr);
    d.setProfileDirty(true);
  }

  async function addWatch() {
    const expr = d.watchInput.trim();
    if (!expr) return;

    if (d.valueType === "auto") {
      const info = await d.querySymbolType(expr, false, { silent: true });
      if (info && info.success && info.valueTypeHint) {
        const vType = info.valueTypeHint as WatchVariable["value_type"];
        if (info.expandable && !info.drawable) {
          addWatchExpression(expr, "raw", { plotVisible: false });
          d.setProfileMessage({ type: "info", text: `${expr}: ${d.t.complex}. ${d.t.addRaw}` });
        } else {
          addWatchExpression(expr, vType);
        }
        d.setWatchInput("");
        return;
      }
      const guessed = guessValueTypeFromSymbol({ name: expr, address: "0x0", symbolType: "D", sectionHint: ".data", isFunction: false, isVariable: true });
      addWatchExpression(expr, guessed);
    } else {
      addWatchExpression(expr, d.valueType);
    }
    d.setWatchInput("");
  }

  function addRecentWatchExpression(expr: string) {
    d.setRecentWatchExpressions((prev) => {
      const filtered = prev.filter((e) => e !== expr);
      return [expr, ...filtered].slice(0, 10);
    });
  }

  // ── Watch list management ───────────────────────────────────────────────

  function removeWatch(id: string) {
    d.setWatchVars((prev) => prev.filter((v) => v.id !== id));
    delete d.watchHistoryRef.current[id];
    d.setChartVisibleIds((prev) => { const n = { ...prev }; delete n[id]; return n; });
    d.setPlotChannelConfig((prev) => { const n = { ...prev }; delete n[id]; return n; });
    if (d.selectedWatchId === id) d.setSelectedWatchId(null);
    d.setChartVersion((v) => v + 1);
  }

  function clearWatch() {
    stopWatchPolling();
    d.setWatchVars([]);
    d.watchHistoryRef.current = {};
    d.setChartVisibleIds({});
    d.setPlotChannelConfig({});
    d.setSelectedWatchId(null);
    d.setChartVersion((v) => v + 1);
  }

  function clearChartHistory() {
    d.watchHistoryRef.current = {};
    d.streamHistoryRef.current = {};
    d.setSessionMarkers([]);
    d.setChartVersion((v) => v + 1);
  }

  return {
    pollingRef,
    intervalRef,
    configureDisplayWatch,
    doGdbDisplayPoll,
    doWatchPoll,
    startWatchPolling,
    stopWatchPolling,
    clearAllWatchValues,
    copyVariableName,
    writeWatchVariable,
    addWatchExpression,
    addWatch,
    addRecentWatchExpression,
    removeWatch,
    clearWatch,
    clearChartHistory,
    beginNewWatchSession,
    appendWatchSample,
    scheduleChartUpdate,
  };
}
