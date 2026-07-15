import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { emit } from "@tauri-apps/api/event";
import {
  buildLocalPidRecommendation,
  buildPidLoopAnalysis,
  buildPidRuntimeOptions,
  buildPidSignalSeries,
  defaultPidApiSettings,
  defaultPidTunerConfig,
  inferPidBindings,
  parseNumericValue,
  requestPidAgentRecommendation,
  type NumericSeriesPoint,
  type PidAgentApiSettings,
  type PidAgentRecommendation,
  type PidConversationTurn,
  type PidGainKey,
  type PidLoopAnalysis,
  type PidRuntimeOption,
  type PidSignalSeries,
  type PidTunerConfig,
} from "../app/pidAgent";
import {
  cancelAgentRequest,
  listSourceFiles,
  readTextFile,
  safeListen,
  writePidTransaction,
} from "../app/tauriApi";
import { PidVariablePickerModal, type PidPickRole } from "../components/agent/PidVariablePickerModal";
import type { GdbStatus, PidWriteTransactionResult, WatchVariable } from "../types/gdb";
import type { WatchHistoryMap } from "../types/plot";
import type { StreamSamplePoint, StreamVariable } from "../types/serial";

type LogRole = "user" | "agent" | "thinking" | "thinking-done" | "tool-read" | "tool-write" | "system" | "error";
type LogCallback = (
  message: string,
  detail?: string,
  overrides?: { role?: LogRole; caption?: string; block?: string; body?: string; expanded?: boolean },
) => void;

interface PidWorkbenchProps {
  watchVars: WatchVariable[];
  watchHistoryRef: RefObject<WatchHistoryMap>;
  streamVariables: Record<string, StreamVariable>;
  streamHistoryRef: RefObject<Record<string, StreamSamplePoint[]>>;
  gdbStatus: GdbStatus;
  apiSettings?: PidAgentApiSettings;
  symbolOptions?: PidRuntimeOption[];
  elfPath?: string;
  workspacePath?: string;
  language?: "zh" | "en";
  conversationHistory?: PidConversationTurn[];
  onLogInfo?: LogCallback;
  onLogOk?: LogCallback;
  onLogErr?: LogCallback;
}

type LeftTab = "loop" | "variables" | "safety";
type StageTab = "wave" | "metrics" | "history";
type BusyState = "agent" | "apply" | "observe" | "rollback" | null;
type AgentState = "idle" | "requesting" | "success" | "error" | "cancelled";

interface SubscriptionResult {
  requestId: string | null;
  accepted: string[];
  added: string[];
  alreadySubscribed: string[];
  streamExpressions: string[];
  rejected: Array<{ expression: string; reason: string }>;
  connected: boolean;
  polling: boolean;
  status: "subscribed" | "queued" | "rejected";
  timestampMs: number;
}

interface PidHistoryEntry {
  id: string;
  timestampMs: number;
  action: "apply" | "rollback" | "baseline";
  status: "success" | "failed" | "accepted";
  gains: Record<PidGainKey, { before: string | null; after: string | null }>;
  beforeMetrics: PidLoopAnalysis["metrics"];
  afterMetrics?: PidLoopAnalysis["metrics"];
  message: string;
}

interface PendingProposal {
  recommendation: PidAgentRecommendation;
  changed: number;
  rows: Array<{ label: string; before: string; after: string }>;
  rejected: string[];
}

const CONFIG_KEY = "octolink.pidAgent.config.v1";
const HISTORY_KEY = "octolink.pidAgent.history.v2";
const SUBSCRIBE_EVENT = "octolink-pid-watch-subscribe";
const SUBSCRIBE_RESULT_EVENT = "octolink-pid-watch-subscribe-result";
const GAIN_KEYS: PidGainKey[] = ["kp", "ki", "kd"];

const COPY = {
  zh: {
    loop: "回路",
    variables: "变量",
    safety: "安全",
    wave: "实时波形",
    metrics: "性能分析",
    history: "参数历史",
    unnamed: "未命名回路",
    ready: "数据可用",
    weak: "数据偏弱",
    missing: "等待数据",
    autoMap: "自动识别",
    baseline: "采集基线",
    askAgent: "Agent 分析",
    cancel: "取消请求",
    local: "本地分析",
    mapping: "变量映射",
    remap: "重新订阅",
    project: "项目上下文",
    runtime: "运行状态",
    workflow: "调参流程",
    gainPlan: "参数方案",
    current: "当前",
    proposed: "建议",
    noChange: "保持不变",
    recommendation: "调参建议",
    pendingReview: "待确认",
    acceptMapping: "接受映射",
    rejectMapping: "忽略映射",
    arm: "允许写入",
    apply: "写入并观测",
    rollback: "回滚上次写入",
    confirmRollback: "再次点击确认回滚",
    observing: "正在观测",
    live: "实时",
    subscribed: "已订阅",
    queued: "等待连接",
    stale: "已过期",
    pending: "订阅中",
    unbound: "未映射",
    samples: "样本",
    sampleHealth: "采样健康",
    noWave: "映射目标值和反馈值后显示实时波形",
    noHistory: "尚无参数事务。写入、回滚和基线会记录在这里。",
    loopName: "回路名称",
    objective: "调参目标",
    plantNotes: "对象备注",
    windowSec: "分析窗口 (秒)",
    sampleMs: "目标采样间隔 (ms)",
    maxStep: "单次最大变化 (%)",
    wrapPeriod: "角度周期 (0 表示关闭)",
    outputMin: "输出下限",
    outputMax: "输出上限",
    reverse: "反向作用回路",
    limits: "增益上限",
    writeUnavailable: "连接 GDB、完成增益映射并选择建议后才能写入",
    proposalApplied: "映射建议已提交，正在等待订阅回执。",
    apiMissing: "请先在设置中配置 Agent API Key。",
    requestCancelled: "Agent 请求已取消；迟到的响应不会应用。",
    sourceRead: "读取项目控制代码",
    runtimeRead: "检查变量和遥测上下文",
    apiRequest: "请求 Agent",
    apiSuccess: "Agent 已返回建议",
    apiFailure: "Agent 请求失败",
    transactionOk: "参数已写入并完成读回校验",
    transactionFailed: "参数事务失败，已尝试恢复旧值",
    rollbackOk: "已恢复上次写入前的参数",
    acceptedBaseline: "当前窗口已设为比较基线",
  },
  en: {
    loop: "Loop",
    variables: "Variables",
    safety: "Safety",
    wave: "Live wave",
    metrics: "Performance",
    history: "History",
    unnamed: "Unnamed loop",
    ready: "Data ready",
    weak: "Weak data",
    missing: "Waiting for data",
    autoMap: "Auto detect",
    baseline: "Capture baseline",
    askAgent: "Agent analyze",
    cancel: "Cancel request",
    local: "Local analysis",
    mapping: "Variable mapping",
    remap: "Resubscribe",
    project: "Project context",
    runtime: "Runtime",
    workflow: "Tuning flow",
    gainPlan: "Gain plan",
    current: "Current",
    proposed: "Proposed",
    noChange: "No change",
    recommendation: "Recommendation",
    pendingReview: "Review",
    acceptMapping: "Accept mapping",
    rejectMapping: "Ignore mapping",
    arm: "Arm write",
    apply: "Write and observe",
    rollback: "Rollback last write",
    confirmRollback: "Click again to confirm rollback",
    observing: "Observing",
    live: "Live",
    subscribed: "Subscribed",
    queued: "Waiting for connection",
    stale: "Stale",
    pending: "Subscribing",
    unbound: "Unmapped",
    samples: "samples",
    sampleHealth: "Sample health",
    noWave: "Map setpoint and process variable to see live waveforms",
    noHistory: "No parameter transactions yet. Writes, rollbacks, and baselines appear here.",
    loopName: "Loop name",
    objective: "Objective",
    plantNotes: "Plant notes",
    windowSec: "Analysis window (sec)",
    sampleMs: "Target sample interval (ms)",
    maxStep: "Maximum change (%)",
    wrapPeriod: "Angle period (0 disables)",
    outputMin: "Output min",
    outputMax: "Output max",
    reverse: "Reverse action loop",
    limits: "Gain limits",
    writeUnavailable: "Connect GDB, map gains, and select a recommendation before writing",
    proposalApplied: "Mapping proposal submitted; waiting for subscription receipt.",
    apiMissing: "Configure an Agent API key in Settings first.",
    requestCancelled: "Agent request cancelled; late responses will be ignored.",
    sourceRead: "Read project control code",
    runtimeRead: "Inspect variables and telemetry",
    apiRequest: "Request Agent",
    apiSuccess: "Agent recommendation received",
    apiFailure: "Agent request failed",
    transactionOk: "Parameters written and read-back verified",
    transactionFailed: "Parameter transaction failed; old values were restored where possible",
    rollbackOk: "Restored parameters from before the last write",
    acceptedBaseline: "Current window set as comparison baseline",
  },
} as const;

export function PidWorkbench({
  watchVars,
  watchHistoryRef,
  streamVariables,
  streamHistoryRef,
  gdbStatus,
  apiSettings,
  symbolOptions = [],
  elfPath = "",
  workspacePath = "",
  language = "zh",
  conversationHistory = [],
  onLogInfo,
  onLogOk,
  onLogErr,
}: PidWorkbenchProps) {
  const t = COPY[language];
  const [config, setConfig] = useState<PidTunerConfig>(loadConfig);
  const [leftTab, setLeftTab] = useState<LeftTab>("loop");
  const [stageTab, setStageTab] = useState<StageTab>("wave");
  const [pickerRole, setPickerRole] = useState<PidPickRole | null>(null);
  const [busy, setBusy] = useState<BusyState>(null);
  const [armed, setArmed] = useState(false);
  const [agentState, setAgentState] = useState<AgentState>("idle");
  const [statusMessage, setStatusMessage] = useState("");
  const [recommendation, setRecommendation] = useState<PidAgentRecommendation | null>(null);
  const [proposal, setProposal] = useState<PendingProposal | null>(null);
  const [baseline, setBaseline] = useState<PidLoopAnalysis | null>(null);
  const [history, setHistory] = useState<PidHistoryEntry[]>(loadHistory);
  const [lastTransaction, setLastTransaction] = useState<PidWriteTransactionResult | null>(null);
  const [rollbackConfirm, setRollbackConfirm] = useState(false);
  const [observationUntil, setObservationUntil] = useState<number | null>(null);
  const [clock, setClock] = useState(Date.now());
  const [subscription, setSubscription] = useState<SubscriptionResult | null>(null);
  const [subscriptionPending, setSubscriptionPending] = useState(false);
  const [subscriptionNonce, setSubscriptionNonce] = useState(0);
  const api = apiSettings ?? defaultPidApiSettings();
  const agentRunRef = useRef(0);
  const activeAgentRequestRef = useRef("");
  const observationRunRef = useRef(0);
  const subscribeRequestRef = useRef("");
  const lastSubscribeKeyRef = useRef("");
  const subscribeTimerRef = useRef<number | null>(null);
  const loggedReceiptRef = useRef("");
  const mountedRef = useRef(true);

  const options = useMemo(
    () => mergeOptions(buildPidRuntimeOptions(watchVars, streamVariables), symbolOptions),
    [streamVariables, symbolOptions, watchVars],
  );
  const analysis = useMemo(
    () => buildPidLoopAnalysis(config, watchVars, watchHistoryRef.current ?? {}, streamVariables, streamHistoryRef.current ?? {}),
    [config, streamHistoryRef, streamVariables, watchHistoryRef, watchVars],
  );
  const series = useMemo<PidSignalSeries>(
    () => buildPidSignalSeries(config, watchVars, watchHistoryRef.current ?? {}, streamVariables, streamHistoryRef.current ?? {}),
    [config, streamHistoryRef, streamVariables, watchHistoryRef, watchVars],
  );
  const localRecommendation = useMemo(() => buildLocalPidRecommendation(analysis, config), [analysis, config]);
  const activeRecommendation = recommendation ?? localRecommendation;
  const selectedGainCount = GAIN_KEYS.filter((key) => activeRecommendation.apply[key] && config.gains[key] && activeRecommendation.recommended[key] != null).length;
  const mappedCount = allBindings(config).filter(Boolean).length;
  const canWrite = armed && busy == null && gdbStatus.running && gdbStatus.connected_to_target && selectedGainCount > 0;
  const sourceRoot = useMemo(() => deriveSourceRoot(elfPath, workspacePath), [elfPath, workspacePath]);
  const qualityLabel = analysis.quality === "ready" ? t.ready : analysis.quality === "weak" ? t.weak : t.missing;

  useEffect(() => {
    localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
  }, [config]);

  useEffect(() => {
    if (language !== "zh") return;
    setConfig((previous) => previous.objective === "Fast settling with low overshoot and no sustained oscillation."
      ? { ...previous, objective: "快速稳定、低超调、无持续振荡，并避免执行器长时间饱和。" }
      : previous);
  }, [language]);

  useEffect(() => {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(history.slice(0, 40)));
  }, [history]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      agentRunRef.current += 1;
      observationRunRef.current += 1;
    };
  }, []);

  useEffect(() => {
    if (observationUntil == null) return;
    const id = window.setInterval(() => setClock(Date.now()), 250);
    return () => window.clearInterval(id);
  }, [observationUntil]);

  useEffect(() => {
    let disposed = false;
    let cleanup: (() => void) | undefined;
    void safeListen<SubscriptionResult>(SUBSCRIBE_RESULT_EVENT, (event) => {
      if (event.payload.requestId && event.payload.requestId !== subscribeRequestRef.current) return;
      if (subscribeTimerRef.current != null) window.clearTimeout(subscribeTimerRef.current);
      setSubscription(event.payload);
      setSubscriptionPending(false);
      setStatusMessage(event.payload.status === "subscribed"
        ? (language === "zh" ? `变量订阅已确认：${event.payload.accepted.length} 项` : `Variable subscription confirmed: ${event.payload.accepted.length}`)
        : event.payload.status === "queued"
          ? (language === "zh" ? "变量已加入队列，连接 GDB 后会自动开始采样。" : "Variables queued; sampling starts after GDB connects.")
          : (language === "zh" ? "变量订阅被拒绝，请检查映射。" : "Variable subscription rejected; check the mapping."));
    }).then((unlisten) => {
      if (disposed) unlisten();
      else cleanup = unlisten;
    });
    return () => {
      disposed = true;
      cleanup?.();
    };
  }, [language]);

  useEffect(() => {
    if (!subscription?.requestId || subscription.status !== "subscribed" || loggedReceiptRef.current === subscription.requestId) return;
    loggedReceiptRef.current = subscription.requestId;
    onLogOk?.(
      language === "zh" ? "变量订阅已确认" : "Variable subscription confirmed",
      subscription.accepted.join(", ") || (language === "zh" ? "数据流订阅有效" : "Stream subscription active"),
      { role: "tool-read" },
    );
  }, [language, onLogOk, subscription]);

  useEffect(() => {
    const expressions = collectSubscriptions(config, options);
    if (expressions.length === 0 || typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;
    const subscribeKey = `${expressions.map((item) => `${item.expression}:${item.valueType ?? ""}`).sort().join("|")}:${subscriptionNonce}`;
    if (subscribeKey === lastSubscribeKeyRef.current) return;
    lastSubscribeKeyRef.current = subscribeKey;
    const requestId = `pid-map-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    subscribeRequestRef.current = requestId;
    setSubscriptionPending(true);
    setSubscription(null);
    void emit(SUBSCRIBE_EVENT, { requestId, expressions, reason: "pid-workbench" }).catch((error) => {
      setSubscriptionPending(false);
      setStatusMessage(String(error));
    });
    if (subscribeTimerRef.current != null) window.clearTimeout(subscribeTimerRef.current);
    subscribeTimerRef.current = window.setTimeout(() => {
      if (subscribeRequestRef.current !== requestId) return;
      setSubscriptionPending(false);
      setStatusMessage(language === "zh" ? "主窗口未返回变量订阅结果，请确认主窗口仍在运行。" : "No subscription receipt from the main window.");
    }, 3500);
    return () => {
      if (subscribeTimerRef.current != null) window.clearTimeout(subscribeTimerRef.current);
    };
  }, [config.gains, config.signals, language, options, subscriptionNonce]);

  const updateConfig = useCallback((patch: Partial<PidTunerConfig>) => {
    setConfig((previous) => ({ ...previous, ...patch }));
  }, []);

  const updateBinding = useCallback((role: PidPickRole, value: string) => {
    setConfig((previous) => role === "kp" || role === "ki" || role === "kd"
      ? { ...previous, gains: { ...previous.gains, [role]: value } }
      : { ...previous, signals: { ...previous.signals, [role]: value } });
    setStatusMessage("");
  }, []);

  const handleAutoMap = useCallback(() => {
    setConfig((previous) => inferPidBindings(options, previous));
    setLeftTab("variables");
    setStatusMessage(language === "zh" ? "已根据当前真实候选生成映射，请逐项确认。" : "Mapping generated from current real candidates; review each row.");
  }, [language, options]);

  const captureBaseline = useCallback(() => {
    const current = buildPidLoopAnalysis(config, watchVars, watchHistoryRef.current ?? {}, streamVariables, streamHistoryRef.current ?? {});
    setBaseline(current);
    setHistory((previous) => prependHistory(previous, {
      id: makeId("baseline"),
      timestampMs: Date.now(),
      action: "baseline",
      status: "accepted",
      gains: gainRecord(current.currentGains, current.currentGains),
      beforeMetrics: current.metrics,
      afterMetrics: current.metrics,
      message: t.acceptedBaseline,
    }));
    onLogOk?.(t.acceptedBaseline, metricSummary(current), { role: "system" });
  }, [config, onLogOk, streamHistoryRef, streamVariables, t.acceptedBaseline, watchHistoryRef, watchVars]);

  const runAgent = useCallback(async (instruction = "") => {
    if (!api.apiKey.trim()) {
      setAgentState("error");
      setStatusMessage(t.apiMissing);
      onLogErr?.(t.apiFailure, t.apiMissing, { role: "error" });
      return;
    }
    const runId = ++agentRunRef.current;
    const requestId = `pid-agent-${Date.now()}-${runId}`;
    activeAgentRequestRef.current = requestId;
    setBusy("agent");
    setAgentState("requesting");
    setStatusMessage("");
    onLogInfo?.(t.runtimeRead, `${options.length} ${language === "zh" ? "个候选变量" : "candidate variables"} · ${metricSummary(analysis)}`, { role: "tool-read" });
    let projectContext: { root: string; files: Array<{ path: string; excerpt: string }> } | undefined;
    if (sourceRoot && "__TAURI_INTERNALS__" in window) {
      try {
        projectContext = await readPidProjectContext(sourceRoot, instruction);
        if (runId !== agentRunRef.current) return;
        onLogInfo?.(t.sourceRead, projectContext.files.length
          ? projectContext.files.map((file) => shortPath(file.path)).join(" · ")
          : (language === "zh" ? "未找到高相关控制文件" : "No high-relevance control files found"), { role: "tool-read" });
      } catch (error) {
        onLogInfo?.(t.sourceRead, friendlyError(error, language), { role: "tool-read" });
      }
    }
    onLogInfo?.(t.apiRequest, `${api.model} · ${config.loopName || t.unnamed}`, { role: "system" });
    try {
      const next = await requestPidAgentRecommendation(api, {
        config,
        analysis,
        runtimeOptions: rankOptions(options, instruction, config).slice(0, 360),
        userInstruction: instruction.trim(),
        uiLanguage: language,
        conversationHistory,
        projectContext,
      }, requestId);
      if (runId !== agentRunRef.current || !mountedRef.current) return;
      setRecommendation(next);
      const pending = buildProposal(config, next, options, language);
      setProposal(pending.changed > 0 ? pending : null);
      setAgentState("success");
      setStatusMessage(language === "zh" ? "Agent 建议已生成；配置和参数尚未应用。" : "Agent recommendation ready; no configuration or gains have been applied.");
      const body = visibleAgentSummary(next, analysis, language, pending);
      onLogOk?.(t.apiSuccess, `${next.summary}${language === "zh" ? "（尚未应用）" : " (not applied)"}`, { role: "agent", body });
    } catch (error) {
      if (runId !== agentRunRef.current || !mountedRef.current) return;
      const message = friendlyError(error, language);
      setAgentState("error");
      setStatusMessage(message);
      onLogErr?.(t.apiFailure, message, { role: "error" });
    } finally {
      if (runId === agentRunRef.current && mountedRef.current) {
        activeAgentRequestRef.current = "";
        setBusy(null);
      }
    }
  }, [analysis, api, config, conversationHistory, language, onLogErr, onLogInfo, onLogOk, options, sourceRoot, t]);

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ message?: string }>).detail;
      void runAgent(detail?.message ?? "");
    };
    window.addEventListener("octolink-pid-agent-request", handler);
    return () => window.removeEventListener("octolink-pid-agent-request", handler);
  }, [runAgent]);

  const cancelAgent = useCallback(() => {
    const requestId = activeAgentRequestRef.current;
    activeAgentRequestRef.current = "";
    if (requestId) void cancelAgentRequest(requestId).catch(() => false);
    agentRunRef.current += 1;
    setBusy(null);
    setAgentState("cancelled");
    setStatusMessage(t.requestCancelled);
    onLogInfo?.(t.requestCancelled, undefined, { role: "system" });
  }, [onLogInfo, t.requestCancelled]);

  const useLocalRecommendation = useCallback(() => {
    setRecommendation(localRecommendation);
    setProposal(null);
    setAgentState("success");
    setStatusMessage(displayAgentText(localRecommendation.summary, language));
    onLogOk?.(t.local, displayAgentText(localRecommendation.summary, language), {
      role: "agent",
      body: visibleAgentSummary(localRecommendation, analysis, language, null),
    });
  }, [analysis, language, localRecommendation, onLogOk, t.local]);

  const acceptProposal = useCallback(() => {
    if (!proposal) return;
    const result = applyProposal(config, proposal.recommendation, options, language);
    setConfig(result.next);
    setProposal(null);
    setLeftTab("variables");
    setSubscriptionNonce((value) => value + 1);
    setStatusMessage(t.proposalApplied);
    onLogOk?.(t.acceptMapping, result.rows.map((row) => `${row.label}: ${row.before || "-"} -> ${row.after}`).join("; "), { role: "tool-write" });
  }, [config, language, onLogOk, options, proposal, t.acceptMapping, t.proposalApplied]);

  const toggleGain = useCallback((key: PidGainKey) => {
    setRecommendation((previous) => {
      const source = previous ?? localRecommendation;
      return { ...source, apply: { ...source.apply, [key]: !source.apply[key] } };
    });
  }, [localRecommendation]);

  const handleApply = useCallback(async () => {
    if (!canWrite) return;
    const beforeAnalysis = buildPidLoopAnalysis(config, watchVars, watchHistoryRef.current ?? {}, streamVariables, streamHistoryRef.current ?? {});
    const writes = GAIN_KEYS.flatMap((key) => {
      const expression = config.gains[key].trim();
      const value = activeRecommendation.recommended[key];
      return activeRecommendation.apply[key] && expression && value != null
        ? [{ expression, value: formatGain(value) }]
        : [];
    });
    setBusy("apply");
    setStatusMessage("");
    onLogInfo?.(t.apply, writes.map((write) => `${write.expression} = ${write.value}`).join("; "), { role: "tool-write" });
    try {
      const transaction = await writePidTransaction({ writes, timeoutMs: 3500 });
      if (!transaction.success) {
        throw new Error(transaction.error || t.transactionFailed);
      }
      setLastTransaction(transaction);
      setArmed(false);
      setStatusMessage(t.transactionOk);
      onLogOk?.(t.transactionOk, transaction.writes.map((entry) => `${entry.expression}: ${entry.previousValue ?? "-"} -> ${entry.readBackValue ?? "-"}`).join("; "), { role: "tool-write" });
      const runId = ++observationRunRef.current;
      const observeMs = Math.max(3000, Math.min(8000, config.sampleWindowSec * 500));
      setBusy("observe");
      setObservationUntil(Date.now() + observeMs);
      await delay(observeMs);
      if (runId !== observationRunRef.current || !mountedRef.current) return;
      const afterAnalysis = buildPidLoopAnalysis(config, watchVars, watchHistoryRef.current ?? {}, streamVariables, streamHistoryRef.current ?? {});
      setHistory((previous) => prependHistory(previous, {
        id: makeId("apply"),
        timestampMs: Date.now(),
        action: "apply",
        status: "success",
        gains: gainRecordFromTransaction(transaction, config),
        beforeMetrics: beforeAnalysis.metrics,
        afterMetrics: afterAnalysis.metrics,
        message: compareAnalysis(beforeAnalysis, afterAnalysis, language),
      }));
      setStatusMessage(compareAnalysis(beforeAnalysis, afterAnalysis, language));
      setStageTab("metrics");
    } catch (error) {
      const message = friendlyError(error, language);
      setStatusMessage(message);
      setHistory((previous) => prependHistory(previous, {
        id: makeId("failed"),
        timestampMs: Date.now(),
        action: "apply",
        status: "failed",
        gains: gainRecord(beforeAnalysis.currentGains, beforeAnalysis.currentGains),
        beforeMetrics: beforeAnalysis.metrics,
        message,
      }));
      onLogErr?.(t.transactionFailed, message, { role: "error" });
    } finally {
      if (mountedRef.current) {
        setObservationUntil(null);
        setBusy(null);
      }
    }
  }, [activeRecommendation, canWrite, config, language, onLogErr, onLogInfo, onLogOk, streamHistoryRef, streamVariables, t, watchHistoryRef, watchVars]);

  const handleRollback = useCallback(async () => {
    if (!lastTransaction || busy) return;
    if (!rollbackConfirm) {
      setRollbackConfirm(true);
      window.setTimeout(() => setRollbackConfirm(false), 5000);
      return;
    }
    const writes = lastTransaction.writes.flatMap((entry) => entry.previousValue != null
      ? [{ expression: entry.expression, value: entry.previousValue }]
      : []);
    if (writes.length === 0) return;
    setRollbackConfirm(false);
    setBusy("rollback");
    const before = buildPidLoopAnalysis(config, watchVars, watchHistoryRef.current ?? {}, streamVariables, streamHistoryRef.current ?? {});
    onLogInfo?.(t.rollback, writes.map((write) => `${write.expression} = ${write.value}`).join("; "), { role: "tool-write" });
    try {
      const result = await writePidTransaction({ writes, timeoutMs: 3500 });
      if (!result.success) throw new Error(result.error || t.transactionFailed);
      const after = buildPidLoopAnalysis(config, watchVars, watchHistoryRef.current ?? {}, streamVariables, streamHistoryRef.current ?? {});
      setHistory((previous) => prependHistory(previous, {
        id: makeId("rollback"),
        timestampMs: Date.now(),
        action: "rollback",
        status: "success",
        gains: gainRecordFromTransaction(result, config),
        beforeMetrics: before.metrics,
        afterMetrics: after.metrics,
        message: t.rollbackOk,
      }));
      setLastTransaction(null);
      setStatusMessage(t.rollbackOk);
      onLogOk?.(t.rollbackOk, result.writes.map((entry) => `${entry.expression} = ${entry.readBackValue ?? entry.requestedValue}`).join("; "), { role: "tool-write" });
    } catch (error) {
      const message = friendlyError(error, language);
      setStatusMessage(message);
      onLogErr?.(t.rollback, message, { role: "error" });
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  }, [busy, config, language, lastTransaction, onLogErr, onLogInfo, onLogOk, rollbackConfirm, streamHistoryRef, streamVariables, t, watchHistoryRef, watchVars]);

  const remainingObservation = observationUntil == null ? 0 : Math.max(0, observationUntil - clock);

  return (
    <section className="pid-wb">
      <aside className="pid-wb-left">
        <div className="pid-wb-left-head">
          <div>
            <span>PID LOOP</span>
            <strong>{config.loopName || t.unnamed}</strong>
          </div>
          <span className={`pid-wb-health ${analysis.quality}`}>{qualityLabel}</span>
        </div>
        <nav className="pid-wb-left-tabs" aria-label="PID configuration">
          {(["loop", "variables", "safety"] as LeftTab[]).map((tab) => (
            <button key={tab} className={leftTab === tab ? "active" : ""} onClick={() => setLeftTab(tab)}>
              {t[tab]}
              {tab === "variables" && <em>{mappedCount}/7</em>}
            </button>
          ))}
        </nav>
        <div className="pid-wb-left-scroll">
          {leftTab === "loop" && (
            <>
              <PanelTitle title={t.workflow} />
              <ol className="pid-wb-flow">
                <FlowStep done={mappedCount >= 6} active={mappedCount < 6} text={language === "zh" ? "确认变量映射" : "Confirm variable mapping"} />
                <FlowStep done={analysis.samples.processVariable >= 8} active={mappedCount >= 6 && analysis.samples.processVariable < 8} text={language === "zh" ? "采集有效遥测" : "Collect valid telemetry"} />
                <FlowStep done={baseline != null} active={analysis.quality !== "missing" && baseline == null} text={language === "zh" ? "保存比较基线" : "Save comparison baseline"} />
                <FlowStep done={lastTransaction != null} active={recommendation != null && lastTransaction == null} text={language === "zh" ? "写入并读回" : "Write and verify"} />
                <FlowStep done={history.some((item) => item.afterMetrics)} active={busy === "observe"} text={language === "zh" ? "观测并接受或回滚" : "Observe, accept, or rollback"} />
              </ol>
              <PanelTitle title={t.runtime} />
              <dl className="pid-wb-facts">
                <Fact label="GDB" value={gdbStatus.running ? (language === "zh" ? "已启动" : "Running") : (language === "zh" ? "未启动" : "Stopped")} tone={gdbStatus.running ? "ok" : "warn"} />
                <Fact label={language === "zh" ? "目标" : "Target"} value={gdbStatus.target_state} tone={gdbStatus.connected_to_target ? "ok" : "warn"} />
                <Fact label={t.sampleHealth} value={sampleHealthLabel(analysis, language)} tone={analysis.quality === "ready" ? "ok" : "warn"} />
                <Fact label={t.samples} value={`${analysis.samples.processVariable}/${analysis.samples.error}`} />
              </dl>
              <PanelTitle title={t.project} />
              <div className="pid-wb-paths">
                <span>ELF</span><code title={elfPath}>{elfPath || "-"}</code>
                <span>{language === "zh" ? "源码根目录" : "Source root"}</span><code title={sourceRoot}>{sourceRoot || "-"}</code>
              </div>
              <button className="pid-wb-wide-action" onClick={captureBaseline} disabled={analysis.quality === "missing"}>{t.baseline}</button>
            </>
          )}

          {leftTab === "variables" && (
            <>
              <div className="pid-wb-inline-actions">
                <button onClick={handleAutoMap}>{t.autoMap}</button>
                <button onClick={() => setSubscriptionNonce((value) => value + 1)}>{t.remap}</button>
              </div>
              <div className="pid-wb-subscription">
                <span className={subscriptionPending ? "pending" : subscription?.status ?? "idle"} />
                <strong>{subscriptionPending ? t.pending : subscription?.status === "subscribed" ? t.subscribed : subscription?.status === "queued" ? t.queued : statusMessage || t.mapping}</strong>
              </div>
              <div className="pid-wb-bindings">
                <BindingRow role="kp" label="Kp" value={config.gains.kp} health={bindingHealth(config.gains.kp, options, subscriptionPending, subscription, config.sampleTimeMs, t)} onPick={setPickerRole} />
                <BindingRow role="ki" label="Ki" value={config.gains.ki} health={bindingHealth(config.gains.ki, options, subscriptionPending, subscription, config.sampleTimeMs, t)} onPick={setPickerRole} />
                <BindingRow role="kd" label="Kd" value={config.gains.kd} health={bindingHealth(config.gains.kd, options, subscriptionPending, subscription, config.sampleTimeMs, t)} onPick={setPickerRole} />
                <BindingRow role="setpoint" label={language === "zh" ? "目标值" : "Setpoint"} value={config.signals.setpoint} health={bindingHealth(config.signals.setpoint, options, subscriptionPending, subscription, config.sampleTimeMs, t)} onPick={setPickerRole} />
                <BindingRow role="processVariable" label={language === "zh" ? "反馈值" : "Process value"} value={config.signals.processVariable} health={bindingHealth(config.signals.processVariable, options, subscriptionPending, subscription, config.sampleTimeMs, t)} onPick={setPickerRole} />
                <BindingRow role="output" label={language === "zh" ? "控制输出" : "Output"} value={config.signals.output} health={bindingHealth(config.signals.output, options, subscriptionPending, subscription, config.sampleTimeMs, t)} onPick={setPickerRole} />
                <BindingRow role="error" label={language === "zh" ? "误差（可选）" : "Error (optional)"} value={config.signals.error} health={bindingHealth(config.signals.error, options, subscriptionPending, subscription, config.sampleTimeMs, t)} onPick={setPickerRole} />
              </div>
            </>
          )}

          {leftTab === "safety" && (
            <div className="pid-wb-form">
              <TextInput label={t.loopName} value={config.loopName} onChange={(loopName) => updateConfig({ loopName })} />
              <TextArea label={t.objective} value={config.objective} onChange={(objective) => updateConfig({ objective })} />
              <TextArea label={t.plantNotes} value={config.plantNotes} onChange={(plantNotes) => updateConfig({ plantNotes })} />
              <div className="pid-wb-form-grid">
                <NumberInput label={t.windowSec} value={config.sampleWindowSec} min={2} onChange={(sampleWindowSec) => updateConfig({ sampleWindowSec })} />
                <NumberInput label={t.sampleMs} value={config.sampleTimeMs} min={1} onChange={(sampleTimeMs) => updateConfig({ sampleTimeMs })} />
                <NumberInput label={t.maxStep} value={config.limits.maxStepPct} min={1} max={100} onChange={(maxStepPct) => setConfig((previous) => ({ ...previous, limits: { ...previous.limits, maxStepPct } }))} />
                <NumberInput label={t.wrapPeriod} value={config.wrapPeriod ?? 0} min={0} onChange={(value) => updateConfig({ wrapPeriod: value > 0 ? value : null })} />
                <OptionalNumberInput label={t.outputMin} value={config.outputMin} language={language} onChange={(outputMin) => updateConfig({ outputMin })} />
                <OptionalNumberInput label={t.outputMax} value={config.outputMax} language={language} onChange={(outputMax) => updateConfig({ outputMax })} />
              </div>
              <PanelTitle title={t.limits} />
              <div className="pid-wb-form-grid three">
                {GAIN_KEYS.map((key) => <NumberInput key={key} label={`${key.toUpperCase()} max`} value={config.limits[`${key}Max`]} min={0} onChange={(value) => setConfig((previous) => ({ ...previous, limits: { ...previous.limits, [`${key}Max`]: value } }))} />)}
              </div>
              <label className="pid-wb-check"><input type="checkbox" checked={config.reverseAction} onChange={(event) => updateConfig({ reverseAction: event.target.checked })} /><span>{t.reverse}</span></label>
            </div>
          )}
        </div>
      </aside>

      <div className="pid-wb-stage">
        <header className="pid-wb-stage-head">
          <div>
            <span>{language === "zh" ? "当前控制回路" : "Current control loop"}</span>
            <strong>{config.loopName || t.unnamed}</strong>
            <em>{analysis.metrics.sampleRateHz == null ? "- Hz" : `${fmt(analysis.metrics.sampleRateHz)} Hz`} · {analysis.metrics.freshnessMs == null ? "-" : `${Math.round(analysis.metrics.freshnessMs)} ms`}</em>
          </div>
          <div className="pid-wb-stage-actions">
            <button onClick={useLocalRecommendation} disabled={busy != null}>{t.local}</button>
            {busy === "agent" ? <button className="danger" onClick={cancelAgent}>{t.cancel}</button> : <button className="accent" onClick={() => { void runAgent(); }} disabled={busy != null || !api.apiKey.trim()}>{t.askAgent}</button>}
          </div>
        </header>

        <section className="pid-wb-gains">
          <div className="pid-wb-section-label"><span>{t.gainPlan}</span><em>{Math.round(activeRecommendation.confidence * 100)}%</em></div>
          <div className="pid-wb-gain-grid">
            {GAIN_KEYS.map((key) => {
              const current = analysis.currentGains[key];
              const next = activeRecommendation.recommended[key];
              const changed = current != null && next != null && Math.abs(current - next) > Math.max(1e-9, Math.abs(current) * 1e-6);
              return (
                <label key={key} className={`pid-wb-gain${activeRecommendation.apply[key] ? " selected" : ""}`}>
                  <input type="checkbox" checked={activeRecommendation.apply[key]} onChange={() => toggleGain(key)} disabled={next == null} />
                  <span>{key.toUpperCase()}</span>
                  <code>{fmt(current)}</code>
                  <i>→</i>
                  <strong>{changed ? fmt(next) : t.noChange}</strong>
                </label>
              );
            })}
          </div>
          <div className="pid-wb-writebar">
            <label><input type="checkbox" checked={armed} onChange={(event) => setArmed(event.target.checked)} /><span>{t.arm}</span></label>
            <span>{statusMessage || (!canWrite ? t.writeUnavailable : "")}</span>
            <button className="accent" onClick={() => { void handleApply(); }} disabled={!canWrite}>{busy === "apply" ? (language === "zh" ? "写入中" : "Writing") : busy === "observe" ? `${t.observing} ${Math.ceil(remainingObservation / 1000)}s` : t.apply}</button>
          </div>
        </section>

        <section className={`pid-wb-recommendation ${agentState}`}>
          <div>
            <span>{t.recommendation}</span>
            <strong>{displayAgentText(activeRecommendation.summary, language)}</strong>
          </div>
          {proposal && (
            <div className="pid-wb-proposal">
              <span>{t.pendingReview}</span>
              <div>{proposal.rows.slice(0, 5).map((row) => <code key={`${row.label}:${row.after}`}>{row.label}: {row.before || "-"} → {row.after}</code>)}</div>
              <button onClick={() => setProposal(null)}>{t.rejectMapping}</button>
              <button className="accent" onClick={acceptProposal}>{t.acceptMapping}</button>
            </div>
          )}
        </section>

        <nav className="pid-wb-stage-tabs">
          {(["wave", "metrics", "history"] as StageTab[]).map((tab) => (
            <button key={tab} className={stageTab === tab ? "active" : ""} onClick={() => setStageTab(tab)}>{t[tab]}{tab === "history" && history.length > 0 ? <em>{history.length}</em> : null}</button>
          ))}
        </nav>

        <div className="pid-wb-stage-body">
          {stageTab === "wave" && <WaveWorkspace series={series} analysis={analysis} emptyText={t.noWave} language={language} />}
          {stageTab === "metrics" && <MetricsWorkspace analysis={analysis} baseline={baseline} language={language} onAccept={captureBaseline} />}
          {stageTab === "history" && <HistoryWorkspace history={history} emptyText={t.noHistory} language={language} />}
        </div>

        <footer className="pid-wb-footer">
          <span>{busy === "observe" ? `${t.observing} · ${Math.ceil(remainingObservation / 1000)}s` : statusMessage || metricSummary(analysis)}</span>
          <button className={rollbackConfirm ? "danger" : ""} onClick={() => { void handleRollback(); }} disabled={!lastTransaction || busy != null}>{rollbackConfirm ? t.confirmRollback : t.rollback}</button>
        </footer>
      </div>

      {pickerRole && (
        <PidVariablePickerModal
          role={pickerRole}
          value={bindingValue(config, pickerRole)}
          options={options}
          language={language}
          onSelect={(value) => updateBinding(pickerRole, value)}
          onClose={() => setPickerRole(null)}
        />
      )}
    </section>
  );
}

function PanelTitle({ title }: { title: string }) {
  return <div className="pid-wb-panel-title"><span>{title}</span></div>;
}

function FlowStep({ done, active, text }: { done: boolean; active: boolean; text: string }) {
  return <li className={done ? "done" : active ? "active" : ""}><span>{done ? "✓" : ""}</span><strong>{text}</strong></li>;
}

function Fact({ label, value, tone = "" }: { label: string; value: string; tone?: string }) {
  return <div><dt>{label}</dt><dd className={tone}>{value}</dd></div>;
}

interface BindingHealth {
  tone: "empty" | "pending" | "live" | "stale" | "queued" | "subscribed";
  label: string;
  value: string;
  detail: string;
}

function BindingRow({ role, label, value, health, onPick }: { role: PidPickRole; label: string; value: string; health: BindingHealth; onPick: (role: PidPickRole) => void }) {
  return (
    <button className="pid-wb-binding" onClick={() => onPick(role)}>
      <span className={`pid-wb-binding-dot ${health.tone}`} />
      <span><strong>{label}</strong><code title={value}>{value || "选择变量"}</code></span>
      <span><em>{health.label}</em><code>{health.value}</code><small>{health.detail}</small></span>
    </button>
  );
}

function TextInput({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return <label><span>{label}</span><input value={value} onChange={(event) => onChange(event.target.value)} /></label>;
}

function TextArea({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return <label><span>{label}</span><textarea rows={3} value={value} onChange={(event) => onChange(event.target.value)} /></label>;
}

function NumberInput({ label, value, min, max, onChange }: { label: string; value: number; min?: number; max?: number; onChange: (value: number) => void }) {
  return <label><span>{label}</span><input type="number" value={Number.isFinite(value) ? value : 0} min={min} max={max} onChange={(event) => onChange(Number(event.target.value))} /></label>;
}

function OptionalNumberInput({ label, value, language, onChange }: { label: string; value: number | null; language: "zh" | "en"; onChange: (value: number | null) => void }) {
  return <label><span>{label}</span><input type="number" value={value ?? ""} placeholder={language === "zh" ? "未设置" : "Not set"} onChange={(event) => onChange(event.target.value.trim() ? Number(event.target.value) : null)} /></label>;
}

function WaveWorkspace({ series, analysis, emptyText, language }: { series: PidSignalSeries; analysis: PidLoopAnalysis; emptyText: string; language: "zh" | "en" }) {
  const hasMain = series.setpoint.length > 1 || series.processVariable.length > 1;
  return (
    <div className="pid-wb-wave">
      <div className="pid-wb-legend">
        <Legend color="sp" label={language === "zh" ? "目标值" : "Setpoint"} value={analysis.latest.setpoint} />
        <Legend color="pv" label={language === "zh" ? "反馈值" : "Process value"} value={analysis.latest.processVariable} />
        <Legend color="err" label={language === "zh" ? "误差" : "Error"} value={analysis.latest.error} />
        <Legend color="out" label={language === "zh" ? "输出" : "Output"} value={analysis.latest.output} />
      </div>
      <div className="pid-wb-chart-main">
        {hasMain ? <SignalCanvas datasets={[{ points: series.setpoint, color: "sp" }, { points: series.processVariable, color: "pv" }]} /> : <div className="pid-wb-chart-empty">{emptyText}</div>}
      </div>
      <div className="pid-wb-chart-minor">
        <SignalCanvas datasets={[{ points: series.error, color: "err" }, { points: series.output, color: "out" }]} zeroLine />
      </div>
      <div className="pid-wb-wave-stats">
        <MiniMetric label="RMS" value={analysis.metrics.rmsError} />
        <MiniMetric label={language === "zh" ? "超调" : "Overshoot"} value={analysis.metrics.overshootPct} suffix="%" />
        <MiniMetric label={language === "zh" ? "稳定时间" : "Settling"} value={analysis.metrics.settlingTimeSec} suffix="s" />
        <MiniMetric label={language === "zh" ? "饱和" : "Saturation"} value={analysis.metrics.outputSaturationPct} suffix="%" />
      </div>
    </div>
  );
}

function Legend({ color, label, value }: { color: string; label: string; value: number | null }) {
  return <span className={`pid-wb-legend-${color}`}><i /><strong>{label}</strong><code>{fmt(value)}</code></span>;
}

function MiniMetric({ label, value, suffix = "" }: { label: string; value: number | null; suffix?: string }) {
  return <div><span>{label}</span><strong>{fmt(value)}{value == null ? "" : suffix}</strong></div>;
}

function SignalCanvas({ datasets, zeroLine = false }: { datasets: Array<{ points: NumericSeriesPoint[]; color: string }>; zeroLine?: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const draw = () => drawSignalCanvas(canvas, datasets, zeroLine);
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [datasets, zeroLine]);
  return <canvas ref={canvasRef} />;
}

function drawSignalCanvas(canvas: HTMLCanvasElement, datasets: Array<{ points: NumericSeriesPoint[]; color: string }>, zeroLine: boolean) {
  const rect = canvas.getBoundingClientRect();
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const width = Math.max(1, Math.round(rect.width * dpr));
  const height = Math.max(1, Math.round(rect.height * dpr));
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const w = rect.width;
  const h = rect.height;
  const styles = getComputedStyle(canvas);
  const color = (name: string, fallback: string) => styles.getPropertyValue(`--pid-${name}`).trim() || fallback;
  ctx.clearRect(0, 0, w, h);
  ctx.strokeStyle = color("chart-grid", "rgba(120,100,75,.14)");
  ctx.lineWidth = 1;
  for (let index = 1; index < 5; index += 1) {
    const y = Math.round((h / 5) * index) + 0.5;
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
  }
  for (let index = 1; index < 8; index += 1) {
    const x = Math.round((w / 8) * index) + 0.5;
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
  }
  const points = datasets.flatMap((dataset) => dataset.points);
  if (points.length < 2) return;
  const tMin = Math.min(...points.map((point) => point.t));
  const tMax = Math.max(...points.map((point) => point.t));
  let yMin = Math.min(...points.map((point) => point.value));
  let yMax = Math.max(...points.map((point) => point.value));
  if (zeroLine) {
    yMin = Math.min(0, yMin);
    yMax = Math.max(0, yMax);
  }
  const pad = Math.max((yMax - yMin) * 0.08, Math.abs(yMax || 1) * 0.01, 1e-9);
  yMin -= pad;
  yMax += pad;
  if (zeroLine && yMin < 0 && yMax > 0) {
    const zeroY = h - ((0 - yMin) / (yMax - yMin)) * h;
    ctx.strokeStyle = color("chart-zero", "rgba(120,100,75,.35)");
    ctx.beginPath(); ctx.moveTo(0, zeroY); ctx.lineTo(w, zeroY); ctx.stroke();
  }
  for (const dataset of datasets) {
    if (dataset.points.length < 2) continue;
    ctx.strokeStyle = color(`chart-${dataset.color}`, dataset.color === "sp" ? "#d56d3c" : "#27766f");
    ctx.lineWidth = dataset.color === "sp" ? 1.4 : 1.8;
    ctx.beginPath();
    dataset.points.forEach((point, index) => {
      const x = ((point.t - tMin) / Math.max(1, tMax - tMin)) * w;
      const y = h - ((point.value - yMin) / Math.max(1e-12, yMax - yMin)) * h;
      if (index === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.stroke();
  }
}

function MetricsWorkspace({ analysis, baseline, language, onAccept }: { analysis: PidLoopAnalysis; baseline: PidLoopAnalysis | null; language: "zh" | "en"; onAccept: () => void }) {
  const rows: Array<{ label: string; key: keyof PidLoopAnalysis["metrics"]; suffix?: string }> = [
    { label: "RMS Error", key: "rmsError" },
    { label: "IAE", key: "integralAbsError" },
    { label: "ISE", key: "integralSquaredError" },
    { label: language === "zh" ? "超调" : "Overshoot", key: "overshootPct", suffix: "%" },
    { label: language === "zh" ? "上升时间" : "Rise time", key: "riseTimeSec", suffix: "s" },
    { label: language === "zh" ? "稳定时间" : "Settling time", key: "settlingTimeSec", suffix: "s" },
    { label: language === "zh" ? "输出饱和" : "Output saturation", key: "outputSaturationPct", suffix: "%" },
    { label: language === "zh" ? "反馈噪声" : "PV noise", key: "pvNoiseStdDev" },
    { label: language === "zh" ? "采样抖动" : "Sample jitter", key: "sampleJitterPct", suffix: "%" },
  ];
  return (
    <div className="pid-wb-metrics-view">
      <div className="pid-wb-metrics-head">
        <div><span>{language === "zh" ? "当前窗口" : "Current window"}</span><strong>{metricSummary(analysis)}</strong></div>
        <button onClick={onAccept}>{language === "zh" ? "设为基线" : "Set baseline"}</button>
      </div>
      <table><thead><tr><th>{language === "zh" ? "指标" : "Metric"}</th><th>{language === "zh" ? "基线" : "Baseline"}</th><th>{language === "zh" ? "当前" : "Current"}</th><th>{language === "zh" ? "变化" : "Delta"}</th></tr></thead>
        <tbody>{rows.map((row) => {
          const current = numberMetric(analysis.metrics[row.key]);
          const before = baseline ? numberMetric(baseline.metrics[row.key]) : null;
          const delta = current != null && before != null ? current - before : null;
          return <tr key={row.key}><td>{row.label}</td><td>{fmt(before)}{before == null ? "" : row.suffix}</td><td>{fmt(current)}{current == null ? "" : row.suffix}</td><td className={delta == null ? "" : delta < 0 ? "better" : delta > 0 ? "worse" : ""}>{delta == null ? "-" : `${delta > 0 ? "+" : ""}${fmt(delta)}${row.suffix ?? ""}`}</td></tr>;
        })}</tbody>
      </table>
    </div>
  );
}

function HistoryWorkspace({ history, emptyText, language }: { history: PidHistoryEntry[]; emptyText: string; language: "zh" | "en" }) {
  if (history.length === 0) return <div className="pid-wb-history-empty">{emptyText}</div>;
  return (
    <div className="pid-wb-history"><table><thead><tr><th>{language === "zh" ? "时间" : "Time"}</th><th>{language === "zh" ? "动作" : "Action"}</th><th>Kp</th><th>Ki</th><th>Kd</th><th>{language === "zh" ? "结果" : "Result"}</th></tr></thead>
      <tbody>{history.map((entry) => <tr key={entry.id}><td>{new Date(entry.timestampMs).toLocaleTimeString()}</td><td><span className={`pid-wb-history-action ${entry.status}`}>{historyAction(entry.action, language)}</span></td>{GAIN_KEYS.map((key) => <td key={key}><code>{entry.gains[key].before ?? "-"}</code><i>→</i><code>{entry.gains[key].after ?? "-"}</code></td>)}<td>{entry.message}</td></tr>)}</tbody>
    </table></div>
  );
}

function mergeOptions(primary: PidRuntimeOption[], extra: PidRuntimeOption[]): PidRuntimeOption[] {
  const map = new Map<string, PidRuntimeOption>();
  for (const option of [...extra, ...primary]) {
    const existing = map.get(option.expression);
    if (!existing || sourceRank(option.source) < sourceRank(existing.source) || option.sampleCount > existing.sampleCount) map.set(option.expression, option);
  }
  return [...map.values()].sort((a, b) => sourceRank(a.source) - sourceRank(b.source) || a.label.localeCompare(b.label));
}

function sourceRank(source: string) { return source === "gdb" ? 0 : source === "stream" ? 1 : 2; }

function collectSubscriptions(config: PidTunerConfig, options: PidRuntimeOption[]): Array<{ expression: string; valueType?: WatchVariable["value_type"] }> {
  const unique = new Map<string, { expression: string; valueType?: WatchVariable["value_type"] }>();
  for (const expression of allBindings(config)) {
    const key = expression.trim();
    if (!key || unique.has(key)) continue;
    const option = options.find((item) => item.expression === key || item.id === key);
    unique.set(key, { expression: key, valueType: option?.valueType });
  }
  return [...unique.values()];
}

function allBindings(config: PidTunerConfig): string[] {
  return [config.gains.kp, config.gains.ki, config.gains.kd, config.signals.setpoint, config.signals.processVariable, config.signals.output, config.signals.error];
}

function bindingValue(config: PidTunerConfig, role: PidPickRole): string {
  return role === "kp" || role === "ki" || role === "kd" ? config.gains[role] : config.signals[role];
}

function bindingHealth(expression: string, options: PidRuntimeOption[], pending: boolean, receipt: SubscriptionResult | null, sampleTimeMs: number, t: typeof COPY.zh | typeof COPY.en): BindingHealth {
  if (!expression.trim()) return { tone: "empty", label: t.unbound, value: "-", detail: "" };
  const option = options.find((item) => item.expression === expression || item.id === expression);
  if (pending) return { tone: "pending", label: t.pending, value: option?.latest == null ? "-" : fmt(option.latest), detail: "" };
  const age = option?.updatedAtMs == null ? null : Math.max(0, Date.now() - option.updatedAtMs);
  const accepted = receipt?.accepted?.includes(expression) ?? false;
  if (option && option.sampleCount > 0 && age != null && age <= Math.max(3000, sampleTimeMs * 8)) {
    return { tone: "live", label: t.live, value: option.latest == null ? option.latestRaw || "-" : fmt(option.latest), detail: `${option.sampleCount} ${t.samples} · ${Math.round(age)} ms` };
  }
  if (option && option.sampleCount > 0) return { tone: "stale", label: t.stale, value: option.latest == null ? option.latestRaw || "-" : fmt(option.latest), detail: `${option.sampleCount} ${t.samples}` };
  if (receipt?.status === "queued") return { tone: "queued", label: t.queued, value: "-", detail: "" };
  return { tone: "subscribed", label: accepted ? t.subscribed : t.pending, value: option?.latestRaw || "-", detail: option?.source?.toUpperCase() || "" };
}

function buildProposal(config: PidTunerConfig, recommendation: PidAgentRecommendation, options: PidRuntimeOption[], language: "zh" | "en"): PendingProposal {
  const applied = applyProposal(config, recommendation, options, language);
  return { recommendation, changed: applied.rows.length, rows: applied.rows, rejected: applied.rejected };
}

function applyProposal(config: PidTunerConfig, recommendation: PidAgentRecommendation, options: PidRuntimeOption[], language: "zh" | "en"): { next: PidTunerConfig; rows: PendingProposal["rows"]; rejected: string[] } {
  const next: PidTunerConfig = { ...config, gains: { ...config.gains }, signals: { ...config.signals }, limits: { ...config.limits } };
  const rows: PendingProposal["rows"] = [];
  const rejected: string[] = [];
  const labels: Record<string, string> = { kp: "Kp", ki: "Ki", kd: "Kd", setpoint: language === "zh" ? "目标值" : "Setpoint", processVariable: language === "zh" ? "反馈值" : "PV", output: language === "zh" ? "输出" : "Output", error: language === "zh" ? "误差" : "Error" };
  for (const key of GAIN_KEYS) {
    const proposed = recommendation.bindings?.gains?.[key];
    if (!proposed) continue;
    const resolved = resolveOption(proposed, options);
    if (!resolved) { rejected.push(`${labels[key]}=${proposed}`); continue; }
    if (next.gains[key] !== resolved) { rows.push({ label: labels[key], before: next.gains[key], after: resolved }); next.gains[key] = resolved; }
  }
  for (const key of ["setpoint", "processVariable", "output", "error"] as const) {
    const proposed = recommendation.bindings?.signals?.[key];
    if (!proposed) continue;
    const resolved = resolveOption(proposed, options);
    if (!resolved) { rejected.push(`${labels[key]}=${proposed}`); continue; }
    if (next.signals[key] !== resolved) { rows.push({ label: labels[key], before: next.signals[key], after: resolved }); next.signals[key] = resolved; }
  }
  const suggested = recommendation.suggestedLimits;
  if (suggested) {
    for (const key of ["kpMin", "kpMax", "kiMin", "kiMax", "kdMin", "kdMax", "maxStepPct"] as const) {
      const value = suggested[key];
      if (value == null || !Number.isFinite(value) || next.limits[key] === value) continue;
      rows.push({ label: key, before: String(next.limits[key]), after: String(value) });
      next.limits[key] = value;
    }
    if (suggested.outputMin !== undefined && suggested.outputMin !== next.outputMin) { rows.push({ label: "outputMin", before: String(next.outputMin ?? "-"), after: String(suggested.outputMin ?? "-") }); next.outputMin = suggested.outputMin ?? null; }
    if (suggested.outputMax !== undefined && suggested.outputMax !== next.outputMax) { rows.push({ label: "outputMax", before: String(next.outputMax ?? "-"), after: String(suggested.outputMax ?? "-") }); next.outputMax = suggested.outputMax ?? null; }
  }
  return { next, rows, rejected };
}

function resolveOption(value: string, options: PidRuntimeOption[]): string {
  const normalized = value.trim().toLowerCase();
  return options.find((item) => item.expression.toLowerCase() === normalized || item.id.toLowerCase() === normalized)?.expression
    ?? options.find((item) => item.label.toLowerCase() === normalized)?.expression
    ?? "";
}

function rankOptions(options: PidRuntimeOption[], instruction: string, config: PidTunerConfig): PidRuntimeOption[] {
  const tokens = `${instruction} ${config.loopName} ${config.objective}`.toLowerCase().split(/[^a-z0-9_\u4e00-\u9fa5]+/).filter((token) => token.length > 1);
  return [...options].sort((a, b) => scoreOption(b, tokens) - scoreOption(a, tokens) || sourceRank(a.source) - sourceRank(b.source));
}

function scoreOption(option: PidRuntimeOption, tokens: string[]): number {
  const text = `${option.expression} ${option.label}`.toLowerCase();
  return tokens.reduce((score, token) => score + (text.includes(token) ? 8 : 0), 0) + (option.sampleCount > 0 ? 5 : 0) + (option.source === "gdb" ? 3 : 0) + (/kp|ki|kd|pid|target|setpoint|feedback|speed|angle|output|error|yaw|pitch|roll/.test(text) ? 6 : 0);
}

async function readPidProjectContext(root: string, instruction: string): Promise<{ root: string; files: Array<{ path: string; excerpt: string }> }> {
  const entries = await listSourceFiles(root, 8);
  const tokens = instruction.toLowerCase().split(/[^a-z0-9_\u4e00-\u9fa5]+/).filter((token) => token.length > 2);
  const candidates = entries.filter((entry) => !entry.isDir && /\.(c|cc|cpp|h|hpp|rs)$/i.test(entry.path)).sort((a, b) => sourcePathScore(b.path, tokens) - sourcePathScore(a.path, tokens)).slice(0, 8);
  const files: Array<{ path: string; excerpt: string }> = [];
  let budget = 24_000;
  for (const entry of candidates) {
    if (budget <= 0) break;
    try {
      const content = await readTextFile(entry.path);
      const excerpt = relevantExcerpt(content, instruction, Math.min(5000, budget));
      budget -= excerpt.length;
      files.push({ path: entry.path, excerpt });
    } catch { /* keep reading other candidates */ }
  }
  return { root, files };
}

function sourcePathScore(path: string, tokens: string[]): number {
  const text = path.toLowerCase();
  return (/pid|control|controller|motor|gimbal|servo|yaw|pitch|roll|speed|velocity/.test(text) ? 20 : 0) + tokens.reduce((score, token) => score + (text.includes(token) ? 5 : 0), 0);
}

function relevantExcerpt(content: string, instruction: string, limit: number): string {
  if (content.length <= limit) return content;
  const tokens = ["pid", "kp", "ki", "kd", "control", "setpoint", "feedback", ...instruction.toLowerCase().split(/[^a-z0-9_\u4e00-\u9fa5]+/)].filter((token) => token.length > 2);
  const lower = content.toLowerCase();
  const index = tokens.map((token) => lower.indexOf(token)).filter((value) => value >= 0).sort((a, b) => a - b)[0] ?? 0;
  const start = Math.max(0, index - Math.floor(limit * 0.2));
  return content.slice(start, start + limit);
}

function deriveSourceRoot(elfPath: string, workspacePath: string): string {
  const normalizedElf = elfPath.replace(/\\/g, "/");
  const buildIndex = normalizedElf.toLowerCase().lastIndexOf("/build/");
  if (buildIndex > 0) return normalizedElf.slice(0, buildIndex).replace(/\//g, "\\");
  const normalizedWorkspace = workspacePath.replace(/\\/g, "/");
  if (normalizedWorkspace) return normalizedWorkspace.slice(0, normalizedWorkspace.lastIndexOf("/")).replace(/\//g, "\\");
  if (normalizedElf) return normalizedElf.slice(0, normalizedElf.lastIndexOf("/")).replace(/\//g, "\\");
  return "";
}

function visibleAgentSummary(recommendation: PidAgentRecommendation, analysis: PidLoopAnalysis, language: "zh" | "en", proposal: PendingProposal | null): string {
  const lines = [language === "zh" ? "分析摘要" : "Analysis summary"];
  for (const item of recommendation.analysisTrace ?? []) lines.push(`- ${displayAgentText(item, language)}`);
  for (const item of recommendation.rationale) lines.push(`- ${displayAgentText(item, language)}`);
  if (recommendation.risks.length) {
    lines.push(language === "zh" ? "风险与边界" : "Risks and boundaries");
    for (const item of recommendation.risks) lines.push(`- ${displayAgentText(item, language)}`);
  }
  if (proposal) lines.push(language === "zh" ? `- 提议 ${proposal.changed} 项配置变更，尚未应用。` : `- ${proposal.changed} configuration changes proposed; none applied yet.`);
  else lines.push(language === "zh" ? "- 没有新的映射变更，当前配置保持不变。" : "- No new mapping changes; current configuration remains unchanged.");
  lines.push(metricSummary(analysis));
  return lines.join("\n");
}

function displayAgentText(value: string, language: "zh" | "en"): string {
  if (language !== "zh") return value;
  const known: Record<string, string> = {
    "Need more mapped variables and samples before tuning.": "需要先确认变量映射并采集足够样本。",
    "Applying gains with incomplete telemetry can destabilize the loop.": "遥测不完整时写入增益可能导致回路不稳定。",
    "Map setpoint/PV/output and collect at least 8-10 seconds of data.": "映射目标值、反馈值和输出，并采集至少 8 至 10 秒数据。",
    "Local PID analysis completed.": "本地 PID 分析已完成。",
    "Loop looks acceptable in the current window; keep gains and collect a fresh step.": "当前窗口表现可接受，建议保持增益并采集新的阶跃响应。",
    "Detected repeated error zero-crossings and sustained oscillation.": "检测到误差反复过零且振荡持续，建议先降低回路激进程度。",
    "Derivative noise may increase if PV is noisy; verify filtering before raising Kd.": "反馈噪声会被微分项放大，提高 Kd 前应先确认滤波有效。",
    "Controller output appears saturated; reduce integral pressure first.": "控制输出疑似进入饱和，建议优先减小积分作用。",
    "If actuator limits are configured incorrectly, saturation estimate may be wrong.": "若执行器限幅配置不准确，饱和判断也可能失真。",
    "Final error remains high without strong oscillation; increase integral action.": "稳态误差仍然较大且没有明显振荡，可适度增强积分作用。",
    "Integral increase can cause overshoot; run a short step test after applying.": "提高积分增益可能增加超调，写入后应立即执行短阶跃测试。",
    "Error is not decaying quickly and oscillation is low; raise proportional response.": "误差衰减较慢且振荡较弱，可适度增强比例响应。",
    "Apply only one recommendation batch at a time.": "每次只应用一批建议，避免多个变量同时变化后无法归因。",
    "Run a controlled setpoint step and watch overshoot, settling time, and actuator saturation.": "执行一次可控的目标值阶跃，并观察超调、稳定时间和执行器饱和。",
    "Treat a lower-error window as best-so-far; roll back if the next window has larger RMS error, stronger oscillation, or worse saturation.": "保留误差更低的窗口作为当前最佳结果；若下一窗口 RMS 误差、振荡或饱和恶化，应回滚。",
    "When the loop is good enough, observe 2-3 stable windows before asking for another API change.": "回路达到预期后，先连续观察 2 至 3 个稳定窗口，再请求下一次参数调整。",
  };
  if (known[value]) return known[value];
  const missing = value.match(/^Missing:\s*(.+)$/i);
  if (!missing) return value;
  const missingLabels: Record<string, string> = {
    processVariable: "反馈变量",
    setpointOrError: "目标值或误差变量",
    kpVariable: "Kp 变量",
    kiVariable: "Ki 变量",
    kdVariable: "Kd 变量",
    processVariableSamples: "反馈样本",
    errorSamples: "误差样本",
  };
  return `缺少：${missing[1].split(",").map((item) => missingLabels[item.trim()] ?? item.trim()).join("、")}`;
}

function friendlyError(error: unknown, language: "zh" | "en"): string {
  const raw = String(error instanceof Error ? error.message : error).replace(/^Error:\s*/i, "");
  if (language !== "zh") return raw;
  if (/402|insufficient balance/i.test(raw)) return `API 余额不足或账户不可用。${raw}`;
  if (/401|unauthorized|api key/i.test(raw)) return `API Key 无效或未授权。${raw}`;
  if (/404|not found/i.test(raw)) return `API 地址不存在，请检查 Base URL。${raw}`;
  if (/timeout|timed out/i.test(raw)) return `API 请求超时，可重试或检查网络。${raw}`;
  if (/empty assistant|empty message/i.test(raw)) return `API 返回了空答复，请更换兼容的对话模型后重试。${raw}`;
  if (/decode|decoding|json/i.test(raw)) return `API 返回格式不兼容。${raw}`;
  return raw;
}

function compareAnalysis(before: PidLoopAnalysis, after: PidLoopAnalysis, language: "zh" | "en"): string {
  const beforeRms = before.metrics.rmsError;
  const afterRms = after.metrics.rmsError;
  if (beforeRms == null || afterRms == null) return language === "zh" ? "写入已验证，但观测样本不足，暂不评价效果。" : "Write verified, but samples are insufficient for comparison.";
  const deltaPct = beforeRms === 0 ? 0 : ((afterRms - beforeRms) / Math.abs(beforeRms)) * 100;
  if (deltaPct < -5) return language === "zh" ? `RMS 误差下降 ${fmt(Math.abs(deltaPct))}%，当前结果优于写入前。` : `RMS error improved by ${fmt(Math.abs(deltaPct))}%.`;
  if (deltaPct > 8) return language === "zh" ? `RMS 误差上升 ${fmt(deltaPct)}%，建议回滚。` : `RMS error worsened by ${fmt(deltaPct)}%; rollback is recommended.`;
  return language === "zh" ? `RMS 误差变化 ${deltaPct > 0 ? "+" : ""}${fmt(deltaPct)}%，建议继续观测。` : `RMS error changed ${fmt(deltaPct)}%; continue observing.`;
}

function metricSummary(analysis: PidLoopAnalysis): string {
  return `RMS ${fmt(analysis.metrics.rmsError)} · IAE ${fmt(analysis.metrics.integralAbsError)} · ${fmt(analysis.metrics.sampleRateHz)} Hz · ${analysis.samples.processVariable} samples`;
}

function sampleHealthLabel(analysis: PidLoopAnalysis, language: "zh" | "en"): string {
  if (analysis.metrics.freshnessMs == null) return language === "zh" ? "无样本" : "No samples";
  if (analysis.metrics.freshnessMs > 3000) return language === "zh" ? "样本过期" : "Stale";
  if ((analysis.metrics.dropoutCount ?? 0) > 2) return language === "zh" ? `${analysis.metrics.dropoutCount} 次丢样` : `${analysis.metrics.dropoutCount} dropouts`;
  return language === "zh" ? "正常" : "Healthy";
}

function gainRecord(before: Record<PidGainKey, number | null>, after: Record<PidGainKey, number | null>): PidHistoryEntry["gains"] {
  return Object.fromEntries(GAIN_KEYS.map((key) => [key, { before: before[key] == null ? null : fmt(before[key]), after: after[key] == null ? null : fmt(after[key]) }])) as PidHistoryEntry["gains"];
}

function gainRecordFromTransaction(transaction: PidWriteTransactionResult, config: PidTunerConfig): PidHistoryEntry["gains"] {
  const result = { kp: { before: null, after: null }, ki: { before: null, after: null }, kd: { before: null, after: null } } as PidHistoryEntry["gains"];
  transaction.writes.forEach((entry) => {
    const key = GAIN_KEYS.find((candidate) => config.gains[candidate].trim() === entry.expression);
    if (key) result[key] = { before: entry.previousValue ?? null, after: entry.readBackValue ?? entry.requestedValue };
  });
  return result;
}

function historyAction(action: PidHistoryEntry["action"], language: "zh" | "en") {
  if (language === "zh") return action === "apply" ? "写入" : action === "rollback" ? "回滚" : "基线";
  return action === "apply" ? "Apply" : action === "rollback" ? "Rollback" : "Baseline";
}

function numberMetric(value: PidLoopAnalysis["metrics"][keyof PidLoopAnalysis["metrics"]]): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function formatGain(value: number): string {
  if (Math.abs(value) >= 1000 || (Math.abs(value) > 0 && Math.abs(value) < 0.001)) return value.toExponential(7);
  return String(Number(value.toPrecision(8)));
}

function fmt(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "-";
  const abs = Math.abs(value);
  if (abs >= 10000 || (abs > 0 && abs < 0.001)) return value.toExponential(3);
  return String(Number(value.toPrecision(5)));
}

function makeId(prefix: string) { return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`; }
function delay(ms: number) { return new Promise<void>((resolve) => window.setTimeout(resolve, ms)); }
function shortPath(path: string) { const parts = path.replace(/\\/g, "/").split("/"); return parts.slice(-2).join("/"); }
function prependHistory(previous: PidHistoryEntry[], entry: PidHistoryEntry): PidHistoryEntry[] { return [entry, ...previous].slice(0, 40); }

function loadConfig(): PidTunerConfig {
  const fallback = defaultPidTunerConfig();
  try {
    const parsed = JSON.parse(localStorage.getItem(CONFIG_KEY) || "{}") as Partial<PidTunerConfig>;
    return { ...fallback, ...parsed, gains: { ...fallback.gains, ...parsed.gains }, signals: { ...fallback.signals, ...parsed.signals }, limits: { ...fallback.limits, ...parsed.limits } };
  } catch { return fallback; }
}

function loadHistory(): PidHistoryEntry[] {
  try { return JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]") as PidHistoryEntry[]; }
  catch { return []; }
}
