import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { emit } from "@tauri-apps/api/event";
import {
  buildLocalPidRecommendation,
  buildPidLoopAnalysis,
  buildPidRuntimeOptions,
  defaultPidApiSettings,
  defaultPidTunerConfig,
  inferPidBindings,
  requestPidAgentRecommendation,
  type PidAgentApiSettings,
  type PidAgentRecommendation,
  type PidConversationTurn,
  type PidGainKey,
  type PidRuntimeOption,
  type PidTunerConfig,
} from "../../app/pidAgent";
import { writeGdbVariable } from "../../app/tauriApi";
import { PidVariablePickerModal, type PidPickRole } from "./PidVariablePickerModal";
import type { GdbStatus, WatchVariable } from "../../types/gdb";
import type { WatchHistoryMap } from "../../types/plot";
import type { StreamSamplePoint, StreamVariable } from "../../types/serial";

interface PidTuningAgentPanelProps {
  watchVars: WatchVariable[];
  watchHistoryRef: RefObject<WatchHistoryMap>;
  streamVariables: Record<string, StreamVariable>;
  streamHistoryRef: RefObject<Record<string, StreamSamplePoint[]>>;
  gdbStatus: GdbStatus;
  apiSettings?: PidAgentApiSettings;
  symbolOptions?: PidRuntimeOption[];
  variant?: "side" | "window";
  language?: "zh" | "en";
  conversationHistory?: PidConversationTurn[];
  onLogInfo?: (
    message: string,
    detail?: string,
    overrides?: { role?: "user" | "agent" | "thinking" | "thinking-done" | "tool-read" | "tool-write" | "system" | "error"; caption?: string; block?: string; body?: string; expanded?: boolean },
  ) => void;
  onLogOk?: (
    message: string,
    detail?: string,
    overrides?: { role?: "user" | "agent" | "thinking" | "thinking-done" | "tool-read" | "tool-write" | "system" | "error"; caption?: string; block?: string; body?: string; expanded?: boolean },
  ) => void;
  onLogErr?: (
    message: string,
    detail?: string,
    overrides?: { role?: "user" | "agent" | "thinking" | "thinking-done" | "tool-read" | "tool-write" | "system" | "error"; caption?: string; block?: string; body?: string; expanded?: boolean },
  ) => void;
}

const CONFIG_KEY = "octolink.pidAgent.config.v1";
const API_KEY = "octolink.pidAgent.api.v1";
const PID_WATCH_SUBSCRIBE_EVENT = "octolink-pid-watch-subscribe";
const GAIN_KEYS: PidGainKey[] = ["kp", "ki", "kd"];

const PID_TEXT = {
  zh: {
    title: "PID Agent 调参",
    unnamed: "未命名回路",
    recommendation: "调参建议",
    confidence: "置信度",
    current: "当前",
    next: "建议",
    autoMap: "自动映射",
    localAdvice: "本地建议",
    askAgent: "请求 API Agent",
    thinking: "分析中...",
    requestOk: "Agent 请求成功，已生成建议。",
    requestFailed: "Agent 请求失败",
    requestRunning: "正在请求 Agent...",
    reasoning: "思路摘要",
    analysisTrace: "思考链 / 分析过程",
    pickVariable: "选择变量",
    selected: "已选择",
    notSelected: "未选择",
    apiKeyHint: "API Key 在 设置 / Agent API 中配置。",
    armWrite: "允许写入",
    applyGains: "应用增益",
    writing: "写入中...",
    mapping: "变量映射",
    safety: "安全与目标",
    loopName: "回路名称",
    kpVar: "Kp 变量",
    kiVar: "Ki 变量",
    kdVar: "Kd 变量",
    setpoint: "目标值",
    pv: "反馈值",
    output: "输出",
    error: "误差",
    windowSec: "窗口(s)",
    sampleMs: "采样(ms)",
    maxStep: "最大步进%",
    kpMax: "Kp 上限",
    kiMax: "Ki 上限",
    kdMax: "Kd 上限",
    outMin: "输出下限",
    outMax: "输出上限",
    reverse: "反向作用回路",
    objective: "目标",
    plantNotes: "对象备注",
    copyContext: "复制上下文",
    signals: "路信号",
    hold: "暂停原因",
    missing: "缺失",
    select: "选择...",
    quality: { ready: "可调", weak: "偏弱", missing: "缺数据" },
  },
  en: {
    title: "PID Agent Tuner",
    unnamed: "unnamed loop",
    recommendation: "Recommendation",
    confidence: "confidence",
    current: "current",
    next: "next",
    autoMap: "Auto map",
    localAdvice: "Local advice",
    askAgent: "Ask API Agent",
    thinking: "Thinking...",
    requestOk: "Agent request succeeded. Recommendation is ready.",
    requestFailed: "Agent request failed",
    requestRunning: "Requesting agent...",
    reasoning: "Reasoning summary",
    analysisTrace: "Analysis trace",
    pickVariable: "Pick variable",
    selected: "Selected",
    notSelected: "Not selected",
    apiKeyHint: "API key is configured in Settings / Agent API.",
    armWrite: "Arm write",
    applyGains: "Apply gains",
    writing: "Writing...",
    mapping: "Variable mapping",
    safety: "Safety and objective",
    loopName: "Loop name",
    kpVar: "Kp var",
    kiVar: "Ki var",
    kdVar: "Kd var",
    setpoint: "Setpoint",
    pv: "PV",
    output: "Output",
    error: "Error",
    windowSec: "Window sec",
    sampleMs: "Sample ms",
    maxStep: "Max step %",
    kpMax: "Kp max",
    kiMax: "Ki max",
    kdMax: "Kd max",
    outMin: "Out min",
    outMax: "Out max",
    reverse: "Reverse action loop",
    objective: "Objective",
    plantNotes: "Plant notes",
    copyContext: "Copy context",
    signals: "signals",
    hold: "Hold",
    missing: "Missing",
    select: "select...",
    quality: { ready: "ready", weak: "weak", missing: "missing" },
  },
} as const;

export function PidTuningAgentPanel({
  watchVars,
  watchHistoryRef,
  streamVariables,
  streamHistoryRef,
  gdbStatus,
  apiSettings,
  symbolOptions = [],
  variant = "side",
  language = "en",
  conversationHistory = [],
  onLogInfo,
  onLogOk,
  onLogErr,
}: PidTuningAgentPanelProps) {
  const [config, setConfig] = useState<PidTunerConfig>(() => loadPidConfig());
  const [fallbackApi] = useState<PidAgentApiSettings>(() => loadJson(API_KEY, defaultPidApiSettings()));
  const [mappingOpen, setMappingOpen] = useState(true);
  const [advancedOpen, setAdvancedOpen] = useState(true);
  const [busy, setBusy] = useState<"api" | "apply" | null>(null);
  const [armed, setArmed] = useState(false);
  const [lastError, setLastError] = useState("");
  const [applyLog, setApplyLog] = useState<string[]>([]);
  const [recommendation, setRecommendation] = useState<PidAgentRecommendation | null>(null);
  const [agentStatus, setAgentStatus] = useState<{ tone: "idle" | "busy" | "ok" | "error"; message: string; detail?: string }>({ tone: "idle", message: "" });
  const [pickerRole, setPickerRole] = useState<PidPickRole | null>(null);
  const lastWatchSubscribeKeyRef = useRef("");

  useEffect(() => {
    localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
  }, [config]);

  const api = apiSettings ?? fallbackApi;
  const options = useMemo(() => mergePidOptions(buildPidRuntimeOptions(watchVars, streamVariables), symbolOptions), [watchVars, streamVariables, symbolOptions]);

  useEffect(() => {
    if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;
    const expressions = collectPidWatchSubscriptions(config, options);
    const key = expressions.map((item) => `${item.expression}:${item.valueType ?? ""}`).sort().join("|");
    if (!key || key === lastWatchSubscribeKeyRef.current) return;
    lastWatchSubscribeKeyRef.current = key;
    void emit(PID_WATCH_SUBSCRIBE_EVENT, { expressions, reason: "pid-mapping" }).catch(() => {});
  }, [config, options]);

  const bindingCount = useMemo(() => {
    let n = 0;
    for (const key of GAIN_KEYS) if (config.gains[key].trim()) n += 1;
    for (const key of ["setpoint", "processVariable", "output", "error"] as const) if (config.signals[key].trim()) n += 1;
    return n;
  }, [config.gains, config.signals]);

  const analysis = useMemo(() => buildPidLoopAnalysis(
    config,
    watchVars,
    watchHistoryRef.current ?? {},
    streamVariables,
    streamHistoryRef.current ?? {},
  ), [config, watchVars, watchHistoryRef, streamVariables, streamHistoryRef]);

  const localRecommendation = useMemo(() => buildLocalPidRecommendation(analysis, config), [analysis, config]);
  const activeRecommendation = recommendation ?? localRecommendation;
  const hasApiKey = api.apiKey.trim().length > 0;
  const canApply = armed && !busy && gdbStatus.running;
  const txt = PID_TEXT[language];
  const qualityText = txt.quality[analysis.quality];

  const updateConfig = useCallback((patch: Partial<PidTunerConfig>) => {
    setConfig((prev) => ({ ...prev, ...patch }));
  }, []);

  const updateGains = useCallback((key: PidGainKey, value: string) => {
    setConfig((prev) => ({ ...prev, gains: { ...prev.gains, [key]: value } }));
  }, []);

  const updateSignal = useCallback((key: keyof PidTunerConfig["signals"], value: string) => {
    setConfig((prev) => ({ ...prev, signals: { ...prev.signals, [key]: value } }));
  }, []);

  const updateLimit = useCallback((key: keyof PidTunerConfig["limits"], value: number) => {
    setConfig((prev) => ({ ...prev, limits: { ...prev.limits, [key]: value } }));
  }, []);

  const handleAutoMap = useCallback(() => {
    setConfig((prev) => inferPidBindings(options, prev));
    setLastError("");
  }, [options]);

  const runAgent = useCallback(async (extraInstruction = "") => {
    setBusy("api");
    setLastError("");
    setApplyLog([]);
    // Emit a "Thinking" node that the user can expand to see context.
    onLogInfo?.(txt.thinking, `${api.model} · ${config.loopName || "loop"}`, {
      role: "thinking",
      body: `${txt.thinking}\n\n- model: ${api.model}\n- endpoint: ${api.endpoint}\n- loop: ${config.loopName || "unnamed"}\n- binding: ${[config.gains.kp, config.gains.ki, config.gains.kd].filter(Boolean).join(", ") || "(none)"}\n- signals: ${[config.signals.setpoint, config.signals.processVariable, config.signals.output, config.signals.error].filter(Boolean).join(", ") || "(none)"}\n- window: ${config.sampleWindowSec}s @ ${config.sampleTimeMs}ms\n- extra: ${extraInstruction || "(none)"}`,
    });
    setAgentStatus({ tone: "busy", message: txt.requestRunning, detail: api.model });
    const localWork = extraInstruction.trim()
      ? { config, applied: 0, notes: [] }
      : completePidBindingsFromContext(config, options);
    if (localWork.applied > 0) {
      setConfig(localWork.config);
      setMappingOpen(true);
      const msg = language === "zh"
        ? `已先自动补全 ${localWork.applied} 项变量映射：${localWork.notes.join("，")}`
        : `Auto-filled ${localWork.applied} bindings first: ${localWork.notes.join(", ")}`;
      onLogInfo?.(txt.localAdvice, msg, { role: "agent" });
    }
    const baseConfig = localWork.config;
    const requestConfig = extraInstruction.trim()
      ? { ...baseConfig, plantNotes: [baseConfig.plantNotes, `${language === "zh" ? "用户补充要求" : "User instruction"}: ${extraInstruction.trim()}`].filter(Boolean).join("\n") }
      : baseConfig;
    const rankedOptions = rankOptionsForPidAgent(options, requestConfig, extraInstruction);
    onLogInfo?.(txt.requestRunning, requestConfig.loopName);
    try {
      const next = await requestPidAgentRecommendation(api, {
        config: requestConfig,
        analysis,
        runtimeOptions: rankedOptions.slice(0, 320),
        userInstruction: extraInstruction.trim(),
        uiLanguage: language,
        conversationHistory,
      });
      setRecommendation(next);
      const applyReport = applyAgentSuggestedConfig(next, options, config, setConfig);
      const applied = applyReport.message;
      // Mark the prior "Thinking" as done by emitting a Thought follow-up.
      onLogOk?.(txt.thinking, "", { role: "thinking-done" });
      const noChangeDetail = extraInstruction.trim() && applyReport.changed === 0
        ? (language === "zh"
            ? `当前配置保持不变。${applyReport.rejected.length ? `未接受：${applyReport.rejected.join("，")}` : ""}`
            : `Current configuration was left unchanged.${applyReport.rejected.length ? ` Rejected: ${applyReport.rejected.join(", ")}` : ""}`)
        : "";
      // Build the full analysis body for the agent node so it shows up in the right-side timeline.
      const analysisLines: string[] = [];
      const trace = (next.analysisTrace ?? []).slice(0, 6);
      if (trace.length > 0) {
        analysisLines.push(language === "zh" ? "【分析过程】" : "[Analysis]");
        for (const item of trace) analysisLines.push(`  • ${translatePidText(item, language)}`);
      }
      const rationale = next.rationale.slice(0, 4);
      if (rationale.length > 0) {
        analysisLines.push(language === "zh" ? "【理由】" : "[Rationale]");
        for (const item of rationale) analysisLines.push(`  • ${translatePidText(item, language)}`);
      }
      const risks = next.risks.slice(0, 3);
      if (risks.length > 0) {
        analysisLines.push(language === "zh" ? "【风险】" : "[Risks]");
        for (const item of risks) analysisLines.push(`  ⚠ ${translatePidText(item, language)}`);
      }
      const nextTests = next.nextTest.slice(0, 4);
      if (nextTests.length > 0) {
        analysisLines.push(language === "zh" ? "【下一步测试】" : "[Next test]");
        for (const item of nextTests) analysisLines.push(`  → ${translatePidText(item, language)}`);
      }
      if (analysis.missing.length > 0) {
        analysisLines.push(language === "zh" ? "【缺失数据】" : "[Missing]");
        analysisLines.push(`  ⚠ ${analysis.missing.map((item) => translateMissing(item, language)).join(", ")}`);
      }
      if (noChangeDetail) {
        analysisLines.push(language === "zh" ? "【配置状态】" : "[Config]");
        analysisLines.push(`  ${noChangeDetail}`);
      }
      onLogOk?.(txt.requestOk, `${next.summary}${applied ? ` · ${applied}` : ""}`, {
        role: "agent",
        body: analysisLines.join("\n") || undefined,
      });
      setAgentStatus({ tone: noChangeDetail ? "error" : "ok", message: noChangeDetail ? txt.requestFailed : txt.requestOk, detail: noChangeDetail ? `${translatePidText(next.summary, language)} ${noChangeDetail}` : translatePidText(next.summary, language) });
    } catch (err) {
      const message = String(err);
      const display = `${txt.requestFailed}: ${message}`;
      setLastError(display);
      setAgentStatus({ tone: "error", message: txt.requestFailed, detail: message });
      onLogErr?.(txt.requestFailed, message, { role: "error" });
    } finally {
      setBusy(null);
    }
  }, [analysis, api, config, conversationHistory, language, onLogErr, onLogInfo, onLogOk, options, txt.requestFailed, txt.requestOk, txt.requestRunning]);

  const handleAskAgent = useCallback(() => {
    void runAgent();
  }, [runAgent]);

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ message?: string }>).detail;
      void runAgent(detail?.message ?? "");
    };
    window.addEventListener("octolink-pid-agent-request", handler);
    return () => window.removeEventListener("octolink-pid-agent-request", handler);
  }, [runAgent]);

  const handleUseLocal = useCallback(() => {
    setRecommendation(localRecommendation);
    setLastError("");
  }, [localRecommendation]);

  const handleApply = useCallback(async () => {
    if (!canApply) return;
    setBusy("apply");
    setLastError("");
    const logs: string[] = [];
    try {
      for (const key of GAIN_KEYS) {
        if (!activeRecommendation.apply[key]) continue;
        const expression = config.gains[key].trim();
        const value = activeRecommendation.recommended[key];
        if (!expression || value == null) {
          logs.push(`${key}: skipped`);
          continue;
        }
        // Emit a tool-write node before the actual write so the timeline shows intent.
        onLogInfo?.(txt.applyGains, `${expression} = ${formatGainForWrite(value)}`, {
          role: "tool-write",
        });
        const result = await writeGdbVariable({
          expression,
          value: formatGainForWrite(value),
          timeoutMs: 3000,
        });
        if (!result.success) {
          throw new Error(`${expression}: ${result.error || "write failed"}`);
        }
        logs.push(`${expression} = ${result.readBackValue ?? result.requestedValue}`);
      }
      setApplyLog(logs.length ? logs : ["No gain selected for apply."]);
      setArmed(false);
      onLogOk?.("PID gains applied", logs.join("; "));
    } catch (err) {
      const message = String(err);
      setLastError(message);
      onLogErr?.("PID apply failed", message, { role: "error" });
    } finally {
      setBusy(null);
    }
  }, [activeRecommendation, canApply, config.gains, onLogErr, onLogInfo, onLogOk, txt.applyGains]);

  const handleCopyContext = useCallback(async () => {
    const payload = {
      config,
      analysis,
      localRecommendation,
      runtimeOptions: options.slice(0, 80),
    };
    await navigator.clipboard.writeText(JSON.stringify(payload, null, 2));
    onLogOk?.("PID context copied");
  }, [analysis, config, localRecommendation, onLogOk, options]);

  return (
    <section className={`pid-agent-panel side-card-primary${variant === "window" ? " pid-agent-window-panel" : ""}`}>

      {/* ── Top: hero + full-width status strip ─────────────────────────── */}
      <div className="pid-agent-hero-row">
        <div>
          <span className="pid-agent-title">{txt.title}</span>
          <small>{config.loopName || txt.unnamed}</small>
        </div>
        <span className={`pid-quality-pill ${analysis.quality}`}>{qualityText}</span>
      </div>

      <div className="pid-status-strip">
        <div className="pid-agent-metrics">
          <Metric label="PV" value={analysis.latest.processVariable} />
          <Metric label="SP" value={analysis.latest.setpoint} />
          <Metric label="ERR" value={analysis.latest.error} />
          <Metric label="RMS" value={analysis.metrics.rmsError} />
        </div>
        <div className="pid-status-strip-divider" />
        <div className="pid-gain-preview">
          {GAIN_KEYS.map((key) => (
            <div key={key}>
              <span>{key.toUpperCase()}</span>
              <GainValue value={analysis.currentGains[key]} kind="current" />
              <GainValue value={activeRecommendation.recommended[key]} kind="recommended" />
            </div>
          ))}
        </div>
      </div>

      {/* ── Bottom: single column ─────────────────────────────────────── */}
      <div className="pid-agent-grid">

        <div className="pid-agent-col">
          <div className="pid-agent-section">
            <div className="pid-agent-section-head">
              <strong>{txt.recommendation}</strong>
              <span>{Math.round(activeRecommendation.confidence * 100)}% {txt.confidence}</span>
            </div>
            <div className="pid-agent-section-body">
              <p className="pid-rec-summary">{translatePidText(activeRecommendation.summary, language)}</p>
              {activeRecommendation.holdReason && (
                <small className="pid-rec-hold">{txt.hold}: {activeRecommendation.holdReason}</small>
              )}
              {agentStatus.tone !== "idle" && (
                <small className={`pid-agent-status ${agentStatus.tone}`}>
                  {agentStatus.message}{agentStatus.detail ? `：${agentStatus.detail}` : ""}
                </small>
              )}

              <div className="pid-action-row">
                <button className="btn-secondary" onClick={handleAutoMap}>{txt.autoMap}</button>
                <button className="btn-secondary" onClick={handleUseLocal}>{txt.localAdvice}</button>
                <button className="btn-accent" onClick={handleAskAgent} disabled={!hasApiKey || busy === "api"}>
                  {busy === "api" ? txt.thinking : txt.askAgent}
                </button>
              </div>
              {!hasApiKey && <small className="pid-muted">{txt.apiKeyHint}</small>}

              <div className="pid-apply-row">
                <label className="agent-side-toggle">
                  <input type="checkbox" checked={armed} onChange={(e) => setArmed(e.target.checked)} />
                  <span>{txt.armWrite}</span>
                </label>
                <button className="btn-accent" disabled={!canApply || busy === "apply"} onClick={handleApply}>
                  {busy === "apply" ? txt.writing : txt.applyGains}
                </button>
              </div>

              {applyLog.length > 0 && <div className="pid-apply-log">{applyLog.map((line) => <span key={line}>{line}</span>)}</div>}
              {lastError && <div className="pid-error">{lastError}</div>}
            </div>
          </div>

          <div className="pid-agent-section">
            <div className="pid-agent-section-head">
              <strong>{txt.mapping}</strong>
              <span className="pid-collapse-count">{bindingCount}/{GAIN_KEYS.length + 4}</span>
            </div>
            <div className="pid-agent-section-body pid-binding-grid">
              <BindingPickField label={txt.kpVar} value={config.gains.kp} onPick={() => setPickerRole("kp")} statusText={config.gains.kp ? txt.selected : txt.notSelected} />
              <BindingPickField label={txt.kiVar} value={config.gains.ki} onPick={() => setPickerRole("ki")} statusText={config.gains.ki ? txt.selected : txt.notSelected} />
              <BindingPickField label={txt.kdVar} value={config.gains.kd} onPick={() => setPickerRole("kd")} statusText={config.gains.kd ? txt.selected : txt.notSelected} />
              <BindingPickField label={txt.setpoint} value={config.signals.setpoint} onPick={() => setPickerRole("setpoint")} statusText={config.signals.setpoint ? txt.selected : txt.notSelected} />
              <BindingPickField label={txt.pv} value={config.signals.processVariable} onPick={() => setPickerRole("processVariable")} statusText={config.signals.processVariable ? txt.selected : txt.notSelected} />
              <BindingPickField label={txt.output} value={config.signals.output} onPick={() => setPickerRole("output")} statusText={config.signals.output ? txt.selected : txt.notSelected} />
              <BindingPickField label={txt.error} value={config.signals.error} onPick={() => setPickerRole("error")} statusText={config.signals.error ? txt.selected : txt.notSelected} optional />
            </div>
          </div>

          <div className="pid-agent-section">
            <div className="pid-agent-section-head">
              <strong>{txt.safety}</strong>
            </div>
            <div className="pid-agent-section-body pid-field-grid">
              <TextField label={txt.loopName} value={config.loopName} onChange={(loopName) => updateConfig({ loopName })} />
              <NumberField label={txt.windowSec} value={config.sampleWindowSec} onChange={(sampleWindowSec) => updateConfig({ sampleWindowSec })} min={2} />
              <NumberField label={txt.sampleMs} value={config.sampleTimeMs} onChange={(sampleTimeMs) => updateConfig({ sampleTimeMs })} min={1} />
              <NumberField label={txt.maxStep} value={config.limits.maxStepPct} onChange={(value) => updateLimit("maxStepPct", value)} min={1} max={100} />
              <NumberField label={txt.kpMax} value={config.limits.kpMax} onChange={(value) => updateLimit("kpMax", value)} />
              <NumberField label={txt.kiMax} value={config.limits.kiMax} onChange={(value) => updateLimit("kiMax", value)} />
              <NumberField label={txt.kdMax} value={config.limits.kdMax} onChange={(value) => updateLimit("kdMax", value)} />
              <NumberField label={txt.outMin} value={config.outputMin ?? 0} onChange={(outputMin) => updateConfig({ outputMin })} />
              <NumberField label={txt.outMax} value={config.outputMax ?? 0} onChange={(outputMax) => updateConfig({ outputMax })} />
              <label className="agent-side-toggle pid-wide">
                <input type="checkbox" checked={config.reverseAction} onChange={(e) => updateConfig({ reverseAction: e.target.checked })} />
                <span>{txt.reverse}</span>
              </label>
              <label className="side-field pid-wide">
                <span>{txt.objective}</span>
                <textarea value={config.objective} onChange={(e) => updateConfig({ objective: e.target.value })} rows={2} />
              </label>
              <label className="side-field pid-wide">
                <span>{txt.plantNotes}</span>
                <textarea value={config.plantNotes} onChange={(e) => updateConfig({ plantNotes: e.target.value })} rows={2} />
              </label>
            </div>
          </div>

          <div className="pid-context-row">
            <button onClick={handleCopyContext}>{txt.copyContext}</button>
            <span className="pid-muted">{options.length} {txt.signals}</span>
          </div>
        </div>

      </div>

      {pickerRole && (
        <PidVariablePickerModal
          role={pickerRole}
          value={valueForPickerRole(config, pickerRole)}
          options={options}
          language={language}
          onSelect={(value) => {
            if (pickerRole === "kp" || pickerRole === "ki" || pickerRole === "kd") updateGains(pickerRole, value);
            else updateSignal(pickerRole, value);
          }}
          onClose={() => setPickerRole(null)}
        />
      )}
    </section>
  );
}

function Metric({ label, value }: { label: string; value: number | null | undefined }) {
  const isEmpty = value == null || !Number.isFinite(value);
  return (
    <div>
      <span>{label}</span>
      <strong className={isEmpty ? "empty" : undefined}>{isEmpty ? "—" : fmt(value)}</strong>
    </div>
  );
}

function GainValue({ value, kind }: { value: number | null | undefined; kind: "current" | "recommended" }) {
  const isEmpty = value == null || !Number.isFinite(value);
  return (
    <strong className={isEmpty ? "empty" : undefined}>
      {isEmpty ? "—" : fmt(value)}
    </strong>
  );
}

function TextField({
  label,
  value,
  onChange,
  list,
  type = "text",
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  list?: string;
  type?: string;
}) {
  return (
    <label className="side-field">
      <span>{label}</span>
      <input type={type} value={value} list={list} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

function NumberField({
  label,
  value,
  onChange,
  min,
  max,
  step,
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
}) {
  return (
    <label className="side-field">
      <span>{label}</span>
      <input
        type="number"
        value={Number.isFinite(value) ? value : 0}
        min={min}
        max={max}
        step={step ?? "any"}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </label>
  );
}

function BindingPickField({
  label,
  value,
  statusText,
  onPick,
  optional = false,
}: {
  label: string;
  value: string;
  statusText: string;
  onPick: () => void;
  optional?: boolean;
}) {
  return (
    <button className={`pid-binding-pick${value ? " filled" : ""}${optional ? " optional" : ""}`} onClick={onPick} type="button">
      <span>{label}</span>
      <strong>{value || "-"}</strong>
      <em>{statusText}</em>
    </button>
  );
}

function valueForPickerRole(config: PidTunerConfig, role: PidPickRole): string {
  if (role === "kp" || role === "ki" || role === "kd") return config.gains[role];
  return config.signals[role];
}

function mergePidOptions(primary: PidRuntimeOption[], extra: PidRuntimeOption[]): PidRuntimeOption[] {
  const seen = new Set<string>();
  const merged: PidRuntimeOption[] = [];
  for (const option of [...primary, ...extra]) {
    const key = option.expression.trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    merged.push(option);
  }
  return merged.sort((a, b) => {
    const sourceRank = sourceOrder(a.source) - sourceOrder(b.source);
    if (sourceRank !== 0) return sourceRank;
    return a.label.localeCompare(b.label);
  });
}

function sourceOrder(source: string): number {
  if (source === "gdb") return 0;
  if (source === "elf") return 1;
  if (source === "stream") return 2;
  return 3;
}

function collectPidWatchSubscriptions(config: PidTunerConfig, options: PidRuntimeOption[]): Array<{ expression: string; valueType?: WatchVariable["value_type"] }> {
  const values = [
    ...GAIN_KEYS.map((key) => config.gains[key]),
    config.signals.setpoint,
    config.signals.processVariable,
    config.signals.output,
    config.signals.error,
  ];
  const seen = new Set<string>();
  const out: Array<{ expression: string; valueType?: WatchVariable["value_type"] }> = [];
  for (const value of values) {
    const expression = value.trim();
    if (!expression || expression.startsWith("stream:") || seen.has(expression)) continue;
    const option = options.find((item) => item.expression === expression || item.id === expression || item.label === expression);
    if (option?.source === "stream") continue;
    seen.add(expression);
    out.push({ expression, valueType: normalizeWatchValueType(option?.valueType) });
  }
  return out;
}

function normalizeWatchValueType(valueType: WatchVariable["value_type"] | undefined): WatchVariable["value_type"] | undefined {
  if (!valueType || valueType === "raw") return undefined;
  return valueType;
}

function applyAgentSuggestedConfig(
  recommendation: PidAgentRecommendation,
  options: PidRuntimeOption[],
  currentConfig: PidTunerConfig,
  setConfig: (updater: (prev: PidTunerConfig) => PidTunerConfig) => void,
): { changed: number; message: string; rejected: string[] } {
  const rejected: string[] = [];
  const acceptedGains: Partial<PidTunerConfig["gains"]> = {};
  const acceptedSignals: Partial<PidTunerConfig["signals"]> = {};
  const acceptedLimits: Partial<PidTunerConfig["limits"]> = {};
  let outputMin: number | null | undefined;
  let outputMax: number | null | undefined;
  for (const key of GAIN_KEYS) {
    const value = recommendation.bindings?.gains?.[key];
    const resolved = resolveRuntimeExpression(value, options);
    if (value && !resolved) rejected.push(`${key}=${value}`);
    if (resolved && currentConfig.gains[key] !== resolved) {
      acceptedGains[key] = resolved;
    }
  }
  for (const key of ["setpoint", "processVariable", "output", "error"] as const) {
    const value = recommendation.bindings?.signals?.[key];
    const resolved = resolveRuntimeExpression(value, options);
    if (value && !resolved) rejected.push(`${key}=${value}`);
    if (resolved && currentConfig.signals[key] !== resolved) {
      acceptedSignals[key] = resolved;
    }
  }
  const suggested = recommendation.suggestedLimits;
  if (suggested) {
    for (const key of ["kpMin", "kpMax", "kiMin", "kiMax", "kdMin", "kdMax"] as const) {
      const value = suggested[key];
      if (typeof value === "number" && Number.isFinite(value) && value >= 0 && currentConfig.limits[key] !== value) {
        acceptedLimits[key] = value;
      }
    }
    if (typeof suggested.maxStepPct === "number" && Number.isFinite(suggested.maxStepPct)) {
      const nextMaxStepPct = Math.max(1, Math.min(100, suggested.maxStepPct));
      if (currentConfig.limits.maxStepPct !== nextMaxStepPct) acceptedLimits.maxStepPct = nextMaxStepPct;
    }
    const nextOutputMin = normalizeOptionalLimit(suggested.outputMin, undefined);
    const nextOutputMax = normalizeOptionalLimit(suggested.outputMax, undefined);
    outputMin = nextOutputMin !== currentConfig.outputMin ? nextOutputMin : undefined;
    outputMax = nextOutputMax !== currentConfig.outputMax ? nextOutputMax : undefined;
  }
  const changed =
    Object.keys(acceptedGains).length +
    Object.keys(acceptedSignals).length +
    Object.keys(acceptedLimits).length +
    (outputMin !== undefined ? 1 : 0) +
    (outputMax !== undefined ? 1 : 0);
  if (changed === 0) return { changed: 0, message: "", rejected };
  setConfig((prev) => {
    return {
      ...prev,
      gains: { ...prev.gains, ...acceptedGains },
      signals: { ...prev.signals, ...acceptedSignals },
      limits: { ...prev.limits, ...acceptedLimits },
      outputMin: outputMin === undefined ? prev.outputMin : outputMin,
      outputMax: outputMax === undefined ? prev.outputMax : outputMax,
    };
  });
  return { changed, message: `已应用 ${changed} 项映射/限幅`, rejected };
}

function resolveRuntimeExpression(value: string | undefined, options: PidRuntimeOption[]): string {
  const raw = value?.trim();
  if (!raw) return "";
  const normalized = normalizePickKey(raw);
  const direct = options.find((option) => normalizePickKey(option.expression) === normalized);
  if (direct) return direct.expression;
  const byId = options.find((option) => normalizePickKey(option.id) === normalized);
  if (byId) return byId.expression;
  const byLabel = options.find((option) => normalizePickKey(option.label) === normalized);
  if (byLabel) return byLabel.expression;
  return "";
}

function normalizePickKey(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, "").replace(/::/g, ".").replace(/\[(.+?)\]/g, ".$1");
}

function normalizeOptionalLimit(value: number | null | undefined, fallback: undefined): number | null | undefined {
  if (value === null) return null;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return fallback;
}

function completePidBindingsFromContext(
  config: PidTunerConfig,
  options: PidRuntimeOption[],
): { config: PidTunerConfig; applied: number; notes: string[] } {
  const next: PidTunerConfig = {
    ...config,
    gains: { ...config.gains },
    signals: { ...config.signals },
  };
  const notes: string[] = [];
  const seed = firstPresent(config.gains.kp, config.gains.ki, config.gains.kd, config.signals.processVariable);
  const seedTokens = tokenSet(seed);
  const choose = (patterns: RegExp[], current: string, kind: "gain" | "signal") => {
    if (current) return "";
    const ranked = options
      .filter((option) => kind === "signal" || option.source !== "stream")
      .map((option) => ({ option, score: scoreOption(option, patterns, seedTokens, "") }))
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score);
    return ranked[0]?.option.expression ?? "";
  };

  const gainPatterns: Record<PidGainKey, RegExp[]> = {
    kp: [/(^|[^a-z])kp([^a-z]|$)/i, /p_gain/i, /gain_p/i, /\.p$/i, /_p$/i],
    ki: [/(^|[^a-z])ki([^a-z]|$)/i, /i_gain/i, /gain_i/i, /\.i$/i, /_i$/i],
    kd: [/(^|[^a-z])kd([^a-z]|$)/i, /d_gain/i, /gain_d/i, /\.d$/i, /_d$/i],
  };
  for (const key of GAIN_KEYS) {
    const value = choose(gainPatterns[key], next.gains[key], "gain");
    if (value) {
      next.gains[key] = value;
      notes.push(`${key.toUpperCase()}=${value}`);
    }
  }

  const signalPatterns: Record<keyof PidTunerConfig["signals"], RegExp[]> = {
    setpoint: [/set_?point/i, /target/i, /goal/i, /ref(erence)?/i, /expect/i, /desired/i, /cmd/i, /\u76ee\u6807/i, /\u8bbe\u5b9a/i],
    processVariable: [/feedback/i, /actual/i, /measure/i, /measured/i, /sensor/i, /speed/i, /velocity/i, /rpm/i, /angle/i, /yaw/i, /pitch/i, /roll/i, /\bpv\b/i, /\u901f\u5ea6/i, /\u89d2\u5ea6/i, /\u53cd\u9988/i],
    output: [/output/i, /out\b/i, /pwm/i, /duty/i, /motor/i, /current/i, /voltage/i, /\bu\b/i, /\u7535\u673a/i, /\u7535\u6d41/i, /\u8f93\u51fa/i],
    error: [/error/i, /err\b/i, /deviation/i],
  };
  for (const key of ["setpoint", "processVariable", "output", "error"] as const) {
    const value = choose(signalPatterns[key], next.signals[key], "signal");
    if (value) {
      next.signals[key] = value;
      notes.push(`${key}=${value}`);
    }
  }

  return { config: next, applied: notes.length, notes };
}

function rankOptionsForPidAgent(options: PidRuntimeOption[], config: PidTunerConfig, instruction: string): PidRuntimeOption[] {
  const seed = [
    instruction,
    config.gains.kp,
    config.gains.ki,
    config.gains.kd,
    config.signals.setpoint,
    config.signals.processVariable,
    config.signals.output,
  ].filter(Boolean).join(" ");
  const seedTokens = tokenSet(seed);
  const broad = [/pid/i, /kp/i, /ki/i, /kd/i, /gain/i, /target/i, /set_?point/i, /feedback/i, /actual/i, /speed/i, /velocity/i, /rpm/i, /angle/i, /yaw/i, /pitch/i, /roll/i, /output/i, /pwm/i, /motor/i, /current/i, /error/i, /\u901f\u5ea6/i, /\u7535\u673a/i, /\u7535\u6d41/i, /\u89d2\u901f\u5ea6/i, /\u5f52\u4e2d/i];
  return [...options].sort((a, b) => {
    const scoreA = scoreOption(a, broad, seedTokens, instruction);
    const scoreB = scoreOption(b, broad, seedTokens, instruction);
    if (scoreA !== scoreB) return scoreB - scoreA;
    const sourceRank = sourceOrder(a.source) - sourceOrder(b.source);
    if (sourceRank !== 0) return sourceRank;
    return a.label.localeCompare(b.label);
  });
}

function scoreOption(option: PidRuntimeOption, patterns: RegExp[], seedTokens: Set<string>, instruction: string): number {
  const text = `${option.expression} ${option.label}`.toLowerCase();
  let score = 0;
  for (const pattern of patterns) if (pattern.test(text)) score += 10;
  for (const token of seedTokens) {
    if (token.length >= 3 && text.includes(token)) score += 4;
  }
  for (const token of tokenSet(instruction)) {
    if (token.length >= 2 && text.includes(token)) score += 5;
  }
  if (option.source === "gdb") score += 3;
  if (option.source === "elf") score += 2;
  if (option.latest != null) score += 2;
  if (option.sampleCount > 0) score += 2;
  return score;
}

function tokenSet(value: string): Set<string> {
  const tokens = value
    .toLowerCase()
    .split(/[^a-z0-9_\u4e00-\u9fa5]+/)
    .map((token) => token.trim())
    .filter(Boolean);
  const expanded = new Set<string>();
  for (const token of tokens) {
    expanded.add(token);
    for (const part of token.split(/[_./:]+/)) {
      if (part) expanded.add(part);
    }
  }
  return expanded;
}

function firstPresent(...values: Array<string | undefined>): string {
  return values.find((value) => value?.trim())?.trim() ?? "";
}

function translatePidText(text: string, language: "zh" | "en"): string {
  if (language !== "zh") return text;
  const known: Record<string, string> = {
    "Need more mapped variables and samples before tuning.": "需要先完成变量映射并采集更多样本。",
    "Applying gains with incomplete telemetry can destabilize the loop.": "遥测不完整时写入增益可能让回路不稳定。",
    "Map setpoint/PV/output and collect at least 8-10 seconds of data.": "映射目标值、反馈值和输出，并采集至少 8-10 秒数据。",
    "Detected repeated error zero-crossings and sustained oscillation.": "检测到误差反复过零且存在持续振荡。",
    "Derivative noise may increase if PV is noisy; verify filtering before raising Kd.": "如果反馈信号噪声较大，提高 Kd 可能放大噪声，请先确认滤波。",
    "Controller output appears saturated; reduce integral pressure first.": "控制输出接近饱和，优先降低积分压力。",
    "If actuator limits are configured incorrectly, saturation estimate may be wrong.": "如果执行器上下限配置不准，饱和判断可能不准确。",
    "Final error remains high without strong oscillation; increase integral action.": "终值误差仍偏高且没有明显振荡，可小幅增加积分。",
    "Integral increase can cause overshoot; run a short step test after applying.": "增加积分可能带来超调，写入后需要做短阶跃测试。",
    "Error is not decaying quickly and oscillation is low; raise proportional response.": "误差衰减偏慢且振荡较低，可提高比例响应。",
    "Loop looks acceptable in the current window; keep gains and collect a fresh step.": "当前窗口表现可接受，建议保持增益并采集新的阶跃数据。",
    "Local PID analysis completed.": "本地 PID 分析完成。",
    "Apply only one recommendation batch at a time.": "每次只应用一批建议。",
    "Run a controlled setpoint step and watch overshoot, settling time, and actuator saturation.": "执行受控目标阶跃，观察超调、稳定时间和执行器饱和。",
    "Treat a lower-error window as best-so-far; roll back if the next window has larger RMS error, stronger oscillation, or worse saturation.": "把误差更低的窗口作为当前最佳；如果下一窗口 RMS 更大、振荡更强或饱和更差，应回滚。",
    "When the loop is good enough, observe 2-3 stable windows before asking for another API change.": "回路足够好时，先观察 2-3 个稳定窗口，再请求下一次 API 改动。",
  };
  if (text.startsWith("Missing: ")) {
    const missing = text
      .slice("Missing: ".length)
      .split(",")
      .map((item) => translateMissing(item.trim(), language))
      .join(", ");
    return `缺失: ${missing}`;
  }
  return known[text] ?? text;
}

function translateMissing(value: string, language: "zh" | "en"): string {
  if (language !== "zh") return value;
  const known: Record<string, string> = {
    processVariable: "反馈值",
    setpointOrError: "目标值或误差",
    kpVariable: "Kp 变量",
    kiVariable: "Ki 变量",
    kdVariable: "Kd 变量",
    processVariableSamples: "反馈值样本",
    errorSamples: "误差样本",
  };
  return known[value] ?? value;
}

function loadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return { ...fallback, ...JSON.parse(raw) } as T;
  } catch {
    return fallback;
  }
}

function loadPidConfig(): PidTunerConfig {
  const fallback = defaultPidTunerConfig();
  try {
    const raw = localStorage.getItem(CONFIG_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<PidTunerConfig>;
    return {
      ...fallback,
      ...parsed,
      gains: { ...fallback.gains, ...parsed.gains },
      signals: { ...fallback.signals, ...parsed.signals },
      limits: { ...fallback.limits, ...parsed.limits },
    };
  } catch {
    return fallback;
  }
}

function fmt(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "-";
  const abs = Math.abs(value);
  if (abs >= 1000 || (abs > 0 && abs < 0.001)) return value.toExponential(3);
  return String(Number(value.toPrecision(5)));
}

function formatGainForWrite(value: number): string {
  if (Math.abs(value) >= 1000 || (Math.abs(value) > 0 && Math.abs(value) < 0.001)) {
    return value.toExponential(7);
  }
  return String(Number(value.toPrecision(8)));
}
