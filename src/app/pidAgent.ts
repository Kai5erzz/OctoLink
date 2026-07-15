import type { WatchVariable } from "../types/gdb";
import type { WatchHistoryMap, WatchSamplePoint } from "../types/plot";
import type { StreamSamplePoint, StreamVariable } from "../types/serial";
import { agentChatCompletion } from "./tauriApi";

export type PidGainKey = "kp" | "ki" | "kd";
export type PidSourceKind = "gdb" | "stream" | "elf";

export interface PidAgentApiSettings {
  endpoint: string;
  model: string;
  apiKey: string;
  temperature: number;
}

export interface PidGainBindings {
  kp: string;
  ki: string;
  kd: string;
}

export interface PidSignalBindings {
  setpoint: string;
  processVariable: string;
  output: string;
  error: string;
}

export interface PidGainLimits {
  kpMin: number;
  kpMax: number;
  kiMin: number;
  kiMax: number;
  kdMin: number;
  kdMax: number;
  maxStepPct: number;
}

export interface PidTunerConfig {
  loopName: string;
  gains: PidGainBindings;
  signals: PidSignalBindings;
  sampleWindowSec: number;
  sampleTimeMs: number;
  reverseAction: boolean;
  wrapPeriod: number | null;
  outputMin: number | null;
  outputMax: number | null;
  limits: PidGainLimits;
  objective: string;
  plantNotes: string;
}

export interface PidRuntimeOption {
  id: string;
  source: PidSourceKind;
  expression: string;
  label: string;
  valueType: WatchVariable["value_type"];
  latest: number | null;
  latestRaw: string | null;
  sampleCount: number;
  updatedAtMs: number | null;
  sampleRateHz?: number | null;
  matchReason?: string | null;
}

export interface NumericSeriesPoint {
  t: number;
  value: number;
  raw?: string | null;
}

export interface PidSignalSeries {
  setpoint: NumericSeriesPoint[];
  processVariable: NumericSeriesPoint[];
  output: NumericSeriesPoint[];
  error: NumericSeriesPoint[];
}

export interface PidLoopAnalysis {
  generatedAtMs: number;
  windowSec: number;
  sampleTimeMs: number;
  quality: "ready" | "weak" | "missing";
  missing: string[];
  currentGains: Record<PidGainKey, number | null>;
  latest: {
    setpoint: number | null;
    processVariable: number | null;
    output: number | null;
    error: number | null;
  };
  samples: {
    setpoint: number;
    processVariable: number;
    output: number;
    error: number;
  };
  metrics: {
    durationSec: number;
    sampleRateHz: number | null;
    meanAbsError: number | null;
    rmsError: number | null;
    peakAbsError: number | null;
    finalError: number | null;
    errorTrend: number | null;
    zeroCrossings: number;
    oscillationScore: number;
    pvSpan: number | null;
    pvSlopePerSec: number | null;
    outputSaturationPct: number | null;
    integralAbsError: number | null;
    integralSquaredError: number | null;
    overshootPct: number | null;
    riseTimeSec: number | null;
    settlingTimeSec: number | null;
    pvNoiseStdDev: number | null;
    sampleJitterPct: number | null;
    dropoutCount: number;
    freshnessMs: number | null;
    stepDetected: boolean;
  };
}

export interface PidAgentRecommendation {
  summary: string;
  confidence: number;
  recommended: Record<PidGainKey, number | null>;
  apply: Record<PidGainKey, boolean>;
  bindings?: {
    gains?: Partial<PidGainBindings>;
    signals?: Partial<PidSignalBindings>;
  };
  analysisTrace?: string[];
  suggestedLimits?: Partial<PidGainLimits> & {
    outputMin?: number | null;
    outputMax?: number | null;
  };
  rationale: string[];
  risks: string[];
  nextTest: string[];
  holdReason?: string;
}

export interface PidConversationTurn {
  role: "user" | "assistant";
  content: string;
}

export interface PidAgentRequestPayload {
  config: PidTunerConfig;
  analysis: PidLoopAnalysis;
  runtimeOptions: PidRuntimeOption[];
  userInstruction?: string;
  uiLanguage?: "zh" | "en";
  /** Optional prior conversation turns so the agent can reference past suggestions. */
  conversationHistory?: PidConversationTurn[];
  projectContext?: {
    root: string;
    files: Array<{ path: string; excerpt: string }>;
  };
}

interface PidSetupPlan {
  bindings: NonNullable<PidAgentRecommendation["bindings"]>;
  suggestedLimits: NonNullable<PidAgentRecommendation["suggestedLimits"]>;
  analysisTrace: string[];
  rationale: string[];
  nextTest: string[];
}

interface ChatCompletionChoice {
  finish_reason?: unknown;
  text?: unknown;
  message?: {
    content?: unknown;
    reasoning_content?: unknown;
    refusal?: unknown;
  } & Record<string, unknown>;
}

interface ChatCompletionLike {
  choices?: ChatCompletionChoice[];
  output_text?: unknown;
  output?: unknown;
}

export function defaultPidApiSettings(): PidAgentApiSettings {
  return {
    endpoint: "https://api.openai.com/v1",
    model: "gpt-4.1-mini",
    apiKey: "",
    temperature: 0.15,
  };
}

export function normalizeOpenAiChatEndpoint(endpoint: string): string {
  const raw = endpoint.trim();
  if (!raw) return raw;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return raw;
  }

  const path = url.pathname.replace(/\/+$/, "");
  if (/\/chat\/completions$/i.test(path)) {
    url.pathname = path;
    return url.toString();
  }
  if (/\/v\d+$/i.test(path) || path.endsWith("/openai/v1")) {
    url.pathname = `${path}/chat/completions`;
    return url.toString();
  }
  if (!path || path === "/") {
    url.pathname = "/v1/chat/completions";
    return url.toString();
  }
  url.pathname = `${path}/v1/chat/completions`;
  return url.toString();
}

export function defaultPidTunerConfig(): PidTunerConfig {
  return {
    loopName: "main_pid",
    gains: { kp: "", ki: "", kd: "" },
    signals: { setpoint: "", processVariable: "", output: "", error: "" },
    sampleWindowSec: 12,
    sampleTimeMs: 10,
    reverseAction: false,
    wrapPeriod: null,
    outputMin: null,
    outputMax: null,
    limits: {
      kpMin: 0,
      kpMax: 100000,
      kiMin: 0,
      kiMax: 100000,
      kdMin: 0,
      kdMax: 100000,
      maxStepPct: 25,
    },
    objective: "Fast settling with low overshoot and no sustained oscillation.",
    plantNotes: "",
  };
}

export function parseNumericValue(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const raw = value.trim();
  if (!raw) return null;
  const hex = raw.match(/[-+]?0x[0-9a-f]+/i)?.[0];
  if (hex) {
    const sign = hex.startsWith("-") ? -1 : 1;
    const normalized = hex.replace(/^[-+]?0x/i, "");
    const parsed = Number.parseInt(normalized, 16);
    return Number.isFinite(parsed) ? sign * parsed : null;
  }
  const match = raw.match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/i);
  if (!match) return null;
  const parsed = Number(match[0]);
  return Number.isFinite(parsed) ? parsed : null;
}

export function buildPidRuntimeOptions(
  watchVars: WatchVariable[],
  streamVariables: Record<string, StreamVariable>,
): PidRuntimeOption[] {
  const gdbOptions = watchVars.map((v) => ({
    id: `gdb:${v.id}`,
    source: "gdb" as const,
    expression: v.expression,
    label: v.expression,
    valueType: v.value_type,
    latest: parseNumericValue(v.value),
    latestRaw: v.value ?? null,
    sampleCount: v.success_count,
    updatedAtMs: v.last_update_ms ?? null,
  }));
  const streamOptions = Object.values(streamVariables).map((v) => ({
    id: `stream:${v.key}`,
    source: "stream" as const,
    expression: v.key,
    label: v.displayName || v.name || v.key,
    valueType: v.valueType,
    latest: parseNumericValue(v.lastValue ?? v.lastDisplayValue ?? v.lastRaw),
    latestRaw: v.lastDisplayValue ?? v.lastRaw ?? null,
    sampleCount: v.sampleCount,
    updatedAtMs: v.lastUpdateMs ?? null,
  }));
  return [...gdbOptions, ...streamOptions].sort((a, b) => a.label.localeCompare(b.label));
}

export function inferPidBindings(options: PidRuntimeOption[], prev: PidTunerConfig): PidTunerConfig {
  const pick = (patterns: RegExp[], onlyGdb = false) => {
    const found = options.find((option) => {
      if (onlyGdb && option.source !== "gdb") return false;
      const haystack = `${option.expression} ${option.label}`.toLowerCase();
      return patterns.some((pattern) => pattern.test(haystack));
    });
    return found?.expression ?? "";
  };

  return {
    ...prev,
    gains: {
      kp: prev.gains.kp || pick([/(^|[^a-z])kp([^a-z]|$)/, /p_gain/, /gain_p/, /pid.*\.p/]),
      ki: prev.gains.ki || pick([/(^|[^a-z])ki([^a-z]|$)/, /i_gain/, /gain_i/, /pid.*\.i/]),
      kd: prev.gains.kd || pick([/(^|[^a-z])kd([^a-z]|$)/, /d_gain/, /gain_d/, /pid.*\.d/]),
    },
    signals: {
      setpoint: prev.signals.setpoint || pick([/setpoint/, /set_point/, /target/, /goal/, /ref\b/, /\bsp\b/]),
      processVariable: prev.signals.processVariable || pick([/process/, /feedback/, /measured/, /actual/, /\bpv\b/, /sensor/]),
      output: prev.signals.output || pick([/output/, /command/, /control/, /pwm/, /duty/, /\bu\b/]),
      error: prev.signals.error || pick([/error/, /err\b/, /deviation/]),
    },
  };
}

export function buildPidLoopAnalysis(
  config: PidTunerConfig,
  watchVars: WatchVariable[],
  watchHistory: WatchHistoryMap,
  streamVariables: Record<string, StreamVariable>,
  streamHistory: Record<string, StreamSamplePoint[]>,
): PidLoopAnalysis {
  const generatedAtMs = Date.now();
  const series = buildPidSignalSeries(config, watchVars, watchHistory, streamVariables, streamHistory, generatedAtMs);
  const { setpoint, processVariable, output, error: derivedError } = series;
  const currentGains = {
    kp: latestNumber(config.gains.kp, watchVars, streamVariables),
    ki: latestNumber(config.gains.ki, watchVars, streamVariables),
    kd: latestNumber(config.gains.kd, watchVars, streamVariables),
  };
  const missing: string[] = [];
  if (!config.signals.processVariable) missing.push("processVariable");
  if (!config.signals.setpoint && !config.signals.error) missing.push("setpointOrError");
  if (!config.gains.kp) missing.push("kpVariable");
  if (!config.gains.ki) missing.push("kiVariable");
  if (!config.gains.kd) missing.push("kdVariable");
  if (processVariable.length < 8) missing.push("processVariableSamples");
  if (derivedError.length < 8) missing.push("errorSamples");

  const metrics = computeMetrics(derivedError, processVariable, setpoint, output, config, generatedAtMs);
  const quality = missing.length === 0 ? "ready" : missing.length <= 2 ? "weak" : "missing";

  return {
    generatedAtMs,
    windowSec: config.sampleWindowSec,
    sampleTimeMs: config.sampleTimeMs,
    quality,
    missing,
    currentGains,
    latest: {
      setpoint: lastValue(setpoint),
      processVariable: lastValue(processVariable),
      output: lastValue(output),
      error: lastValue(derivedError),
    },
    samples: {
      setpoint: setpoint.length,
      processVariable: processVariable.length,
      output: output.length,
      error: derivedError.length,
    },
    metrics,
  };
}

export function buildPidSignalSeries(
  config: PidTunerConfig,
  watchVars: WatchVariable[],
  watchHistory: WatchHistoryMap,
  streamVariables: Record<string, StreamVariable>,
  streamHistory: Record<string, StreamSamplePoint[]>,
  generatedAtMs = Date.now(),
): PidSignalSeries {
  const cutoff = generatedAtMs - Math.max(1, config.sampleWindowSec) * 1000;
  const setpoint = collectSeries(config.signals.setpoint, watchVars, watchHistory, streamVariables, streamHistory, cutoff);
  const processVariable = collectSeries(config.signals.processVariable, watchVars, watchHistory, streamVariables, streamHistory, cutoff);
  const output = collectSeries(config.signals.output, watchVars, watchHistory, streamVariables, streamHistory, cutoff);
  const explicitError = collectSeries(config.signals.error, watchVars, watchHistory, streamVariables, streamHistory, cutoff);
  const error = explicitError.length > 0
    ? explicitError
    : deriveErrorSeries(setpoint, processVariable, config.reverseAction, config.wrapPeriod);
  return { setpoint, processVariable, output, error };
}

export function buildLocalPidRecommendation(
  analysis: PidLoopAnalysis,
  config: PidTunerConfig,
): PidAgentRecommendation {
  const current = analysis.currentGains;
  const base = {
    kp: current.kp ?? 0,
    ki: current.ki ?? 0,
    kd: current.kd ?? 0,
  };
  const next = { ...base };
  const rationale: string[] = [];
  const risks: string[] = [];
  const apply = { kp: false, ki: false, kd: false };

  if (analysis.quality === "missing") {
    return normalizePidRecommendation({
      summary: "Need more mapped variables and samples before tuning.",
      confidence: 0.2,
      recommended: next,
      apply,
      rationale: [`Missing: ${analysis.missing.join(", ")}`],
      risks: ["Applying gains with incomplete telemetry can destabilize the loop."],
      nextTest: ["Map setpoint/PV/output and collect at least 8-10 seconds of data."],
      holdReason: "insufficient_data",
    }, analysis, config);
  }

  const oscillating = analysis.metrics.oscillationScore >= 0.55 || analysis.metrics.zeroCrossings >= 6;
  const steadyError = Math.abs(analysis.metrics.finalError ?? 0) > (analysis.metrics.rmsError ?? 0) * 0.55;
  const slow = (analysis.metrics.errorTrend ?? 0) > -0.02 && !oscillating;
  const saturated = (analysis.metrics.outputSaturationPct ?? 0) > 18;

  if (oscillating) {
    next.kp *= 0.82;
    next.ki *= 0.72;
    next.kd = base.kd > 0 ? base.kd * 1.12 : Math.max(base.kp * 0.02, 0);
    apply.kp = true;
    apply.ki = true;
    apply.kd = true;
    rationale.push("Detected repeated error zero-crossings and sustained oscillation.");
    risks.push("Derivative noise may increase if PV is noisy; verify filtering before raising Kd.");
  } else if (saturated) {
    next.ki *= 0.82;
    next.kp *= 0.92;
    apply.ki = true;
    apply.kp = true;
    rationale.push("Controller output appears saturated; reduce integral pressure first.");
    risks.push("If actuator limits are configured incorrectly, saturation estimate may be wrong.");
  } else if (steadyError) {
    next.ki = base.ki > 0 ? base.ki * 1.18 : Math.max(base.kp * 0.08, 0.001);
    apply.ki = true;
    rationale.push("Final error remains high without strong oscillation; increase integral action.");
    risks.push("Integral increase can cause overshoot; run a short step test after applying.");
  } else if (slow) {
    next.kp = base.kp > 0 ? base.kp * 1.12 : 0.1;
    next.ki = base.ki > 0 ? base.ki * 1.08 : next.kp * 0.05;
    apply.kp = true;
    apply.ki = true;
    rationale.push("Error is not decaying quickly and oscillation is low; raise proportional response.");
  } else {
    rationale.push("Loop looks acceptable in the current window; keep gains and collect a fresh step.");
  }

  return normalizePidRecommendation({
    summary: rationale[0] ?? "Local PID analysis completed.",
    confidence: analysis.quality === "ready" ? 0.62 : 0.42,
    recommended: next,
    apply,
    rationale,
    risks,
    nextTest: [
      "Apply only one recommendation batch at a time.",
      "Run a controlled setpoint step and watch overshoot, settling time, and actuator saturation.",
      "Treat a lower-error window as best-so-far; roll back if the next window has larger RMS error, stronger oscillation, or worse saturation.",
      "When the loop is good enough, observe 2-3 stable windows before asking for another API change.",
    ],
  }, analysis, config);
}

export function normalizePidRecommendation(
  recommendation: Partial<PidAgentRecommendation>,
  analysis: PidLoopAnalysis,
  config: PidTunerConfig,
): PidAgentRecommendation {
  const current = analysis.currentGains;
  const recommended: Record<PidGainKey, number | null> = {
    kp: sanitizeGain("kp", recommendation.recommended?.kp, current.kp, config),
    ki: sanitizeGain("ki", recommendation.recommended?.ki, current.ki, config),
    kd: sanitizeGain("kd", recommendation.recommended?.kd, current.kd, config),
  };
  return {
    summary: String(recommendation.summary || "PID recommendation ready."),
    confidence: clamp(Number(recommendation.confidence ?? 0.5), 0, 1),
    recommended,
    apply: {
      kp: Boolean(recommendation.apply?.kp && recommended.kp != null),
      ki: Boolean(recommendation.apply?.ki && recommended.ki != null),
      kd: Boolean(recommendation.apply?.kd && recommended.kd != null),
    },
    bindings: normalizeBindings(recommendation.bindings),
    analysisTrace: normalizeStringList(recommendation.analysisTrace),
    suggestedLimits: normalizeSuggestedLimits(recommendation.suggestedLimits),
    rationale: normalizeStringList(recommendation.rationale),
    risks: normalizeStringList(recommendation.risks),
    nextTest: normalizeStringList(recommendation.nextTest),
    holdReason: recommendation.holdReason ? String(recommendation.holdReason) : undefined,
  };
}

export async function requestPidAgentRecommendation(
  settings: PidAgentApiSettings,
  payload: PidAgentRequestPayload,
  requestId?: string,
): Promise<PidAgentRecommendation> {
  if (!settings.endpoint.trim()) throw new Error("API endpoint is required.");
  if (!settings.model.trim()) throw new Error("Model is required.");
  if (!settings.apiKey.trim()) throw new Error("API key is required.");

  const userInstruction = payload.userInstruction?.trim() ?? "";
  const setupPlan = buildDeterministicSetupPlan(payload);
  const enhancedPayload = {
    ...payload,
    userInstruction,
    currentBindingPolicy: userInstruction
      ? "The existing config.gains/config.signals are previous UI state only. Do not report success unless you return bindings that satisfy userInstruction. If you cannot identify variables from runtimeOptions, say so explicitly."
      : "Existing config.gains/config.signals may be preserved when they still match the task.",
    backendSetupPlan: setupPlan,
    backendInstructions: [
      "The current userInstruction is the highest-priority task. If it conflicts with older loopName/objective/plantNotes/bindings, follow userInstruction.",
      "The first summary sentence must directly answer the current userInstruction and must not claim that mappings changed unless bindings contains the actual new variables.",
      "Treat backendSetupPlan as deterministic OctoLink analysis. Preserve its valid bindings unless you have stronger evidence from runtimeOptions.",
      "If the user changed only Kp and asks to sync the rest, use sibling gain candidates from backendSetupPlan first.",
      "When samples are missing, return apply flags false for gain value changes, but still return bindings and suggestedLimits.",
    ],
  };

  const system = [
    "You are an embedded-control PID tuning assistant inside OctoLink.",
    "Return strict JSON only. Do not include markdown.",
    "Be conservative: do not recommend unsafe gain jumps, and set apply flags false when data is insufficient.",
    "When telemetry samples are missing, still perform useful setup work: infer bindings for Kp/Ki/Kd, setpoint, process variable, output, error, and suggest safe limits from runtimeOptions.",
    "Do not refuse variable identification merely because samples are missing. Refuse gain changes if samples are missing, but keep mapping variables.",
    "Respect configured min/max gain limits and maxStepPct. Prefer small, testable changes.",
    "Use step-response metrics: overshoot, steady-state error, oscillation, settling trend, actuator saturation, and sample quality.",
    "Prefer observe-first behavior when the current window is good enough; do not keep pushing gains every round.",
    "If a recommendation could regress the loop, explain the rollback condition in nextTest.",
    "You may suggest variable bindings from runtimeOptions only. Do not invent expressions.",
    "The newest userInstruction overrides stale target words from previous turns. Do not mention an old target unless it is also present in userInstruction.",
    "When userInstruction asks to change/remap the loop, provide new bindings for the requested loop even if old bindings already exist.",
    "If backendSetupPlan contains plausible bindings or limits, include them in your response. Do not omit setup work just because telemetry is missing.",
    "You may suggest conservative output/gain limits when the project context is clear.",
    "Use Chinese for all user-facing strings when uiLanguage is zh; use English when uiLanguage is en.",
    "Provide analysisTrace as concise visible reasoning steps: observations, variable-binding decision, safety checks, and next action. Do not include hidden chain-of-thought.",
    "Schema: {summary:string, confidence:number, recommended:{kp:number|null,ki:number|null,kd:number|null}, apply:{kp:boolean,ki:boolean,kd:boolean}, bindings?:{gains?:{kp?:string,ki?:string,kd?:string},signals?:{setpoint?:string,processVariable?:string,output?:string,error?:string}}, suggestedLimits?:{kpMin?:number,kpMax?:number,kiMin?:number,kiMax?:number,kdMin?:number,kdMax?:number,maxStepPct?:number,outputMin?:number|null,outputMax?:number|null}, analysisTrace?:string[], rationale:string[], risks:string[], nextTest:string[], holdReason?:string}",
  ].join(" ");

  // ── Conversation memory: compress old turns, keep recent ones intact ──
  // Strategy (Claude Code style):
  //   - Keep the most recent 3 turns as full role/content messages.
  //   - Older turns are compressed into a single text block and injected
  //     into the system prompt so the agent retains context without
  //     flooding the context window with raw JSON payloads.
  const MAX_RECENT_TURNS = 3;
  const COMPRESS_THRESHOLD = 6;
  const history = payload.conversationHistory ?? [];
  let recentTurns: PidConversationTurn[] = [];
  let compressedPrefix = "";
  if (history.length > COMPRESS_THRESHOLD) {
    const older = history.slice(0, history.length - MAX_RECENT_TURNS);
    recentTurns = history.slice(-MAX_RECENT_TURNS);
    const olderLines = older.map((turn) => {
      const tag = turn.role === "user" ? "User" : "Agent";
      return `${tag}: ${turn.content}`;
    });
    compressedPrefix = `\n[Previous conversation summary — ${older.length} turns compressed]\n${olderLines.join("\n")}\n[End of summary]\n`;
  } else {
    recentTurns = history.slice(-COMPRESS_THRESHOLD);
  }

  const systemWithMemory = compressedPrefix
    ? `${system}\n${compressedPrefix}\nYou may reference the prior conversation summary above when relevant. Do not repeat it verbatim.`
    : system;

  const body = {
    model: settings.model.trim(),
    temperature: clamp(settings.temperature, 0, 1),
    stream: false,
    messages: [
      { role: "system", content: systemWithMemory },
      // Recent turns as full messages so the agent sees exact wording.
      ...recentTurns.map((turn) => ({
        role: turn.role,
        content: turn.content,
      })),
      { role: "user", content: JSON.stringify(enhancedPayload) },
    ],
  };

  let json = await requestChatCompletionJson(settings, body, requestId) as ChatCompletionLike;
  let content = extractAssistantText(json);
  if (!content.trim()) {
    const retryBody = {
      ...body,
      temperature: 0,
      messages: [
        ...body.messages,
        { role: "user", content: "Your previous response contained no usable final answer. Return the requested strict JSON object now." },
      ],
    };
    json = await requestChatCompletionJson(settings, retryBody, requestId) as ChatCompletionLike;
    content = extractAssistantText(json);
  }
  if (!content.trim()) throw new Error(describeEmptyAssistantMessage(json));
  const parsed = parseJsonObjectFromText(content);
  return mergeSetupPlanIntoRecommendation(
    normalizePidRecommendation(parsed as Partial<PidAgentRecommendation>, payload.analysis, payload.config),
    setupPlan,
    payload,
  );
}

async function requestChatCompletionJson(
  settings: PidAgentApiSettings,
  body: unknown,
  requestId?: string,
): Promise<unknown> {
  const endpoint = normalizeOpenAiChatEndpoint(settings.endpoint);
  try {
    return await agentChatCompletion({
      endpoint,
      apiKey: settings.apiKey.trim(),
      body,
      timeoutMs: 120000,
      requestId,
    });
  } catch (tauriErr) {
    if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
      throw tauriErr;
    }
  }

  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${settings.apiKey.trim()}`,
    },
    body: JSON.stringify(body),
  });
  const raw = await response.text();
  if (!response.ok) {
    throw new Error(`API ${response.status}: ${raw.slice(0, 800)}`);
  }
  return JSON.parse(raw);
}

function extractAssistantText(json: ChatCompletionLike): string {
  const firstChoice = json.choices?.[0];
  return firstNonEmptyText(
    textFromLike(firstChoice?.message?.content),
    textFromLike(firstChoice?.text),
    textFromLike(json.output_text),
    textFromLike(json.output),
    textFromLike(firstChoice?.message?.reasoning_content),
  );
}

function firstNonEmptyText(...values: string[]): string {
  return values.find((value) => value.trim())?.trim() ?? "";
}

function textFromLike(value: unknown): string {
  const pieces: string[] = [];
  collectTextLike(pieces, value);
  return pieces.join("\n").trim();
}

function collectTextLike(out: string[], value: unknown): void {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed) out.push(trimmed);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectTextLike(out, item);
    return;
  }
  if (!value || typeof value !== "object") return;
  const obj = value as Record<string, unknown>;
  collectTextLike(out, obj.text);
  collectTextLike(out, obj.content);
  collectTextLike(out, obj.output_text);
}

function describeEmptyAssistantMessage(json: ChatCompletionLike): string {
  const firstChoice = json.choices?.[0];
  const message = firstChoice?.message;
  const finishReason = firstChoice?.finish_reason == null ? "unknown" : String(firstChoice.finish_reason);
  const messageKeys = message ? Object.keys(message).join(",") || "none" : "missing";
  const choiceKeys = firstChoice ? Object.keys(firstChoice).join(",") || "none" : "missing";
  const refusal = typeof message?.refusal === "string" && message.refusal.trim()
    ? ` refusal=${message.refusal.trim().slice(0, 240)}`
    : "";
  return [
    "API returned an empty assistant message.",
    `finish_reason=${finishReason};`,
    `choice_keys=${choiceKeys};`,
    `message_keys=${messageKeys}.`,
    "The provider returned 200 but no usable final text.",
    "Use a non-reasoning/chat model or check whether this OpenAI-compatible endpoint stores the final answer in a nonstandard field.",
    refusal,
  ].filter(Boolean).join(" ");
}

function buildDeterministicSetupPlan(payload: PidAgentRequestPayload): PidSetupPlan {
  const { config, runtimeOptions, uiLanguage } = payload;
  const zh = uiLanguage === "zh";
  const currentInstruction = payload.userInstruction?.trim() ?? "";
  const instructionFocus = buildInstructionFocus(currentInstruction);
  const context = currentInstruction
    ? [
        [...instructionFocus.tokens].join(" "),
        currentInstruction,
      ].join(" ")
    : [
        config.loopName,
        config.gains.kp,
        config.gains.ki,
        config.gains.kd,
        config.signals.setpoint,
        config.signals.processVariable,
        config.signals.output,
        config.signals.error,
        config.objective,
        config.plantNotes,
      ].join(" ");
  const tokens = expandPidIntentTokens(context);
  const gainSeeds = [config.gains.kp, config.gains.ki, config.gains.kd].filter(Boolean);
  const siblingGroup = currentInstruction ? {} : findSiblingGainBindings(runtimeOptions, config, tokens);
  const signalBindings = currentInstruction ? {} : findSignalBindings(runtimeOptions, config, tokens, gainSeeds);
  const suggestedLimits = inferSafeLimits(runtimeOptions, config);
  const bindings: NonNullable<PidAgentRecommendation["bindings"]> = {
    gains: siblingGroup,
    signals: signalBindings,
  };

  const analysisTrace = [
    zh ? "读取当前已选 PID 参数、用户补充要求和候选变量列表。" : "Read current PID bindings, user instruction, and runtime candidates.",
    gainSeeds.length
      ? (zh ? "优先按已选增益变量的同组命名查找 Ki/Kd/Kp。" : "Prioritized sibling Kp/Ki/Kd names from the selected gain variable.")
      : (zh ? "未发现已选增益，按 PID 命名规则扫描候选变量。" : "No selected gain seed; scanned candidates by PID naming rules."),
    zh ? "缺少遥测时仍执行变量映射和安全限幅建议，但不主动写入新增益。" : "When telemetry is missing, still map variables and limits, but do not apply gain changes.",
  ];
  const rationale = [
    zh ? "这是确定性后端预分析，避免模型因缺少样本而跳过变量同步。" : "Deterministic backend pre-analysis prevents the model from skipping setup because samples are missing.",
  ];
  const nextTest = [
    zh ? "确认映射后采集至少一个受控阶跃响应窗口，再进行增益调整。" : "After confirming bindings, collect at least one controlled step-response window before tuning gains.",
  ];
  return { bindings, suggestedLimits, analysisTrace, rationale, nextTest };
}

function mergeSetupPlanIntoRecommendation(
  recommendation: PidAgentRecommendation,
  plan: PidSetupPlan,
  payload: PidAgentRequestPayload,
): PidAgentRecommendation {
  const zh = payload.uiLanguage === "zh";
  const hasUserInstruction = Boolean(payload.userInstruction?.trim());
  const mergedBindings = {
    gains: {
      ...plan.bindings.gains,
      ...recommendation.bindings?.gains,
    },
    signals: {
      ...plan.bindings.signals,
      ...recommendation.bindings?.signals,
    },
  };
  const mergedLimits = {
    ...plan.suggestedLimits,
    ...recommendation.suggestedLimits,
  };
  const setupCount =
    Object.keys(mergedBindings.gains).length +
    Object.keys(mergedBindings.signals).length +
    Object.keys(mergedLimits).length;
  const setupSummary = setupCount > 0
    ? (zh ? `已完成 ${setupCount} 项变量/限幅预配置。` : `Prepared ${setupCount} binding/limit setup items.`)
    : "";
  const noSamples = payload.analysis.samples.processVariable < 8 || payload.analysis.samples.error < 8;
  return {
    ...recommendation,
    summary: !hasUserInstruction && setupSummary
      ? `${setupSummary}${recommendation.summary ? ` ${recommendation.summary}` : ""}`
      : recommendation.summary,
    apply: noSamples ? { kp: false, ki: false, kd: false } : recommendation.apply,
    bindings: hasBindingContent(mergedBindings) ? mergedBindings : recommendation.bindings,
    suggestedLimits: Object.keys(mergedLimits).length ? mergedLimits : recommendation.suggestedLimits,
    analysisTrace: dedupeStrings([...plan.analysisTrace, ...(recommendation.analysisTrace ?? [])]).slice(0, 8),
    rationale: dedupeStrings([...plan.rationale, ...recommendation.rationale]).slice(0, 8),
    nextTest: dedupeStrings([...recommendation.nextTest, ...plan.nextTest]).slice(0, 8),
    holdReason: noSamples ? recommendation.holdReason || "need_step_response_samples" : recommendation.holdReason,
  };
}

function hasBindingContent(bindings: NonNullable<PidAgentRecommendation["bindings"]>): boolean {
  return Object.keys(bindings.gains ?? {}).length > 0 || Object.keys(bindings.signals ?? {}).length > 0;
}

function findSiblingGainBindings(
  options: PidRuntimeOption[],
  config: PidTunerConfig,
  tokens: Set<string>,
): Partial<PidGainBindings> {
  const out: Partial<PidGainBindings> = {};
  const seeds: Partial<PidGainBindings> = {
    kp: config.gains.kp,
    ki: config.gains.ki,
    kd: config.gains.kd,
  };
  for (const key of ["kp", "ki", "kd"] as const) {
    if (seeds[key]) {
      addExpressionTokens(tokens, seeds[key]);
    }
  }
  for (const key of ["kp", "ki", "kd"] as const) {
    if (out[key]) continue;
    const candidate = bestGainCandidate(options, key, tokens, seeds);
    if (candidate) out[key] = candidate.expression;
  }
  return out;
}

function bestGainCandidate(
  options: PidRuntimeOption[],
  key: PidGainKey,
  tokens: Set<string>,
  seeds: Partial<PidGainBindings>,
): PidRuntimeOption | null {
  const scored = options
    .filter((option) => option.source !== "stream")
    .map((option) => ({ option, score: scoreGainCandidate(option, key, tokens, seeds) }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score);
  return scored[0]?.option ?? null;
}

function scoreGainCandidate(
  option: PidRuntimeOption,
  key: PidGainKey,
  tokens: Set<string>,
  seeds: Partial<PidGainBindings>,
): number {
  const text = optionText(option);
  let score = gainNameScore(text, key);
  if (score <= 0) return 0;
  for (const token of tokens) {
    if (token.length >= 3 && text.includes(token)) score += 5;
  }
  for (const seed of Object.values(seeds)) {
    if (!seed) continue;
    const similarity = gainSiblingSimilarity(seed, option.expression, key);
    score += similarity;
  }
  if (option.source === "gdb") score += 8;
  if (option.source === "elf") score += 5;
  if (option.latest != null) score += 3;
  return score;
}

function findSignalBindings(
  options: PidRuntimeOption[],
  config: PidTunerConfig,
  tokens: Set<string>,
  gainSeeds: string[],
  replaceExisting = false,
): Partial<PidSignalBindings> {
  const out: Partial<PidSignalBindings> = {};
  const specs: Array<{ key: keyof PidSignalBindings; patterns: RegExp[] }> = [
    { key: "setpoint", patterns: [/set_?point/i, /target/i, /goal/i, /ref(erence)?/i, /expect/i, /desired/i, /cmd/i, /center/i, /zero/i, /归中/i] },
    { key: "processVariable", patterns: [/feedback/i, /actual/i, /measure/i, /measured/i, /sensor/i, /speed/i, /angle/i, /yaw/i, /pitch/i, /roll/i, /gyro/i, /\bpv\b/i, /陀螺/i, /角速度/i] },
    { key: "output", patterns: [/output/i, /out\b/i, /pwm/i, /duty/i, /motor/i, /current/i, /voltage/i, /\bu\b/i, /力矩/i, /电机/i] },
    { key: "error", patterns: [/error/i, /err\b/i, /deviation/i, /delta/i, /误差/i] },
  ];
  for (const spec of specs) {
    const existing = config.signals[spec.key];
    if (existing && !replaceExisting) continue;
    const best = options
      .map((option) => ({ option, score: scoreSignalCandidate(option, spec.patterns, tokens, gainSeeds) }))
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score)[0]?.option;
    if (best) out[spec.key] = best.expression;
  }
  return out;
}

function scoreSignalCandidate(option: PidRuntimeOption, patterns: RegExp[], tokens: Set<string>, gainSeeds: string[]): number {
  const text = optionText(option);
  let score = 0;
  for (const pattern of patterns) if (pattern.test(text)) score += 12;
  for (const token of tokens) {
    if (token.length >= 3 && text.includes(token)) score += 4;
  }
  for (const seed of gainSeeds) {
    const common = commonTokenCount(seed, option.expression);
    score += common * 3;
  }
  if (option.source === "stream") score += 5;
  if (option.sampleCount > 0) score += 5;
  if (option.latest != null) score += 2;
  return score;
}

function inferSafeLimits(options: PidRuntimeOption[], config: PidTunerConfig): NonNullable<PidAgentRecommendation["suggestedLimits"]> {
  const limits: NonNullable<PidAgentRecommendation["suggestedLimits"]> = {
    maxStepPct: Math.min(Math.max(config.limits.maxStepPct || 15, 5), 25),
  };
  const outputLike = options.find((option) => /output|out\b|pwm|duty|motor|current|voltage|力矩|电机/i.test(optionText(option)));
  const raw = outputLike?.latest ?? parseNumericValue(outputLike?.latestRaw);
  if (raw != null && config.outputMin == null && config.outputMax == null) {
    const span = Math.max(Math.abs(raw) * 2, 1);
    limits.outputMin = -roundGain(span);
    limits.outputMax = roundGain(span);
  }
  return limits;
}

function buildInstructionFocus(instruction: string): { tokens: Set<string> } {
  const tokens = expandPidIntentTokens(instruction);
  return { tokens };
}

function optionText(option: PidRuntimeOption): string {
  return `${option.expression} ${option.label} ${option.latestRaw ?? ""}`.toLowerCase();
}

function gainNameScore(text: string, key: PidGainKey): number {
  const patterns: Record<PidGainKey, RegExp[]> = {
    kp: [/(^|[^a-z])kp([^a-z]|$)/i, /k_p/i, /p_gain/i, /gain_p/i, /pid.*(?:\.|_|-)p(?:$|[^a-z])/i],
    ki: [/(^|[^a-z])ki([^a-z]|$)/i, /k_i/i, /i_gain/i, /gain_i/i, /pid.*(?:\.|_|-)i(?:$|[^a-z])/i],
    kd: [/(^|[^a-z])kd([^a-z]|$)/i, /k_d/i, /d_gain/i, /gain_d/i, /pid.*(?:\.|_|-)d(?:$|[^a-z])/i],
  };
  return patterns[key].some((pattern) => pattern.test(text)) ? 20 : 0;
}

function gainSiblingSimilarity(seed: string, candidate: string, key: PidGainKey): number {
  const seedSkeleton = gainSkeleton(seed);
  const candidateSkeleton = gainSkeleton(candidate);
  let score = 0;
  if (seedSkeleton && candidateSkeleton && seedSkeleton === candidateSkeleton) score += 45;
  if (gainNameScore(candidate.toLowerCase(), key) > 0) score += 15;
  score += commonTokenCount(seed, candidate) * 4;
  return score;
}

function gainSkeleton(value: string): string {
  return normalizeExpression(value)
    .replace(/(^|[^a-z])k[pid]([^a-z]|$)/g, "$1{k}$2")
    .replace(/(^|[^a-z])[pid]_gain([^a-z]|$)/g, "$1{k}_gain$2")
    .replace(/(^|[^a-z])gain_[pid]([^a-z]|$)/g, "$1gain_{k}$2")
    .replace(/([._-])[pid]($|[._-])/g, "$1{k}$2");
}

function normalizeExpression(value: string): string {
  return value.toLowerCase().replace(/\s+/g, "").replace(/::/g, ".").replace(/\]/g, "").replace(/\[/g, ".");
}

function commonTokenCount(a: string, b: string): number {
  const aTokens = expressionTokens(a);
  const bTokens = expressionTokens(b);
  let count = 0;
  for (const token of aTokens) {
    if (token.length >= 3 && bTokens.has(token)) count += 1;
  }
  return count;
}

function expandPidIntentTokens(value: string): Set<string> {
  const tokens = expressionTokens(value);
  const raw = value.toLowerCase();
  const zhMap: Array<[RegExp, string[]]> = [
    [/\u7535\u673a|motor/i, ["motor", "speed", "velocity", "rpm", "output", "pwm", "current"]],
    [/\u901f\u5ea6\u73af|\u901f\u5ea6|velocity|speed|rpm/i, ["speed", "velocity", "rpm", "feedback", "actual"]],
    [/\u76ee\u6807\u901f\u5ea6|\u8bbe\u5b9a\u901f\u5ea6|speed_?ref|speed_?target|target_?speed/i, ["target", "setpoint", "cmd", "speed"]],
    [/\u7535\u6d41|current/i, ["current", "iq", "id", "output", "feedback"]],
    [/\u4f4d\u7f6e|position/i, ["position", "pos", "target", "feedback"]],
    [/yaw|\u504f\u822a/i, ["yaw", "angle", "gyro", "rate"]],
    [/pitch|\u4fef\u4ef0/i, ["pitch", "angle", "gyro", "rate"]],
    [/roll|\u6a2a\u6eda/i, ["roll", "angle", "gyro", "rate"]],
    [/\u89d2\u901f\u5ea6|angular|gyro|rate/i, ["gyro", "angular", "speed", "rate"]],
    [/\u5f52\u4e2d|\u56de\u4e2d|\u5c45\u4e2d|center/i, ["center", "target", "setpoint", "zero"]],
    [/云台|gimbal/i, ["gimbal", "yaw", "pitch"]],
    [/陀螺仪|陀螺|gyro/i, ["gyro", "angular", "speed", "rate"]],
    [/归中|回中|居中|center/i, ["center", "target", "setpoint", "zero"]],
    [/角速度/i, ["gyro", "speed", "rate"]],
    [/速度/i, ["speed", "velocity"]],
    [/角度/i, ["angle", "yaw", "pitch", "roll"]],
  ];
  for (const [pattern, extra] of zhMap) {
    if (pattern.test(raw)) extra.forEach((token) => tokens.add(token));
  }
  return tokens;
}

function addExpressionTokens(tokens: Set<string>, value: string): void {
  for (const token of expressionTokens(value)) tokens.add(token);
}

function expressionTokens(value: string): Set<string> {
  const normalized = value.toLowerCase();
  const parts = normalized.split(/[^a-z0-9_\u4e00-\u9fa5]+|[_./:()[\]{}<>-]+/).filter(Boolean);
  return new Set(parts);
}

function collectSeries(
  binding: string,
  watchVars: WatchVariable[],
  watchHistory: WatchHistoryMap,
  streamVariables: Record<string, StreamVariable>,
  streamHistory: Record<string, StreamSamplePoint[]>,
  cutoffMs: number,
): NumericSeriesPoint[] {
  const key = binding.trim();
  if (!key) return [];
  if (streamVariables[key]) {
    return recentNumericSeries(streamHistory[key] ?? [], cutoffMs, (point) => ({
      t: point.t,
      value: point.value,
      raw: point.raw,
    }));
  }
  const watch = watchVars.find((v) => v.id === key || v.expression === key);
  if (!watch) return [];
  return recentNumericSeries(watchHistory[watch.id] ?? [], cutoffMs, (point) => ({
    t: point.t,
    value: point.value,
    raw: point.raw,
  }));
}

function recentNumericSeries<T>(
  points: T[],
  cutoffMs: number,
  map: (point: T) => NumericSeriesPoint,
): NumericSeriesPoint[] {
  const out: NumericSeriesPoint[] = [];
  for (let i = points.length - 1; i >= 0; i -= 1) {
    const point = map(points[i]);
    if (point.t < cutoffMs) break;
    if (Number.isFinite(point.value)) out.push(point);
  }
  out.reverse();
  return out;
}

function deriveErrorSeries(
  setpoint: NumericSeriesPoint[],
  pv: NumericSeriesPoint[],
  reverseAction: boolean,
  wrapPeriod: number | null,
): NumericSeriesPoint[] {
  if (pv.length === 0) return [];
  let spIndex = 0;
  const latestSetpoint = setpoint.length > 0 ? setpoint[0].value : 0;
  return pv.map((point) => {
    while (spIndex + 1 < setpoint.length && setpoint[spIndex + 1].t <= point.t) spIndex += 1;
    const sp = setpoint[spIndex]?.value ?? latestSetpoint;
    const rawError = reverseAction ? point.value - sp : sp - point.value;
    const value = wrapPeriod != null && wrapPeriod > 0
      ? wrapSigned(rawError, wrapPeriod)
      : rawError;
    return { t: point.t, value };
  });
}

function latestNumber(
  binding: string,
  watchVars: WatchVariable[],
  streamVariables: Record<string, StreamVariable>,
): number | null {
  const key = binding.trim();
  if (!key) return null;
  const stream = streamVariables[key];
  if (stream) return parseNumericValue(stream.lastValue ?? stream.lastDisplayValue ?? stream.lastRaw);
  const watch = watchVars.find((v) => v.id === key || v.expression === key);
  return parseNumericValue(watch?.value);
}

function computeMetrics(
  error: NumericSeriesPoint[],
  pv: NumericSeriesPoint[],
  setpoint: NumericSeriesPoint[],
  output: NumericSeriesPoint[],
  config: PidTunerConfig,
  generatedAtMs: number,
): PidLoopAnalysis["metrics"] {
  const abs = error.map((point) => Math.abs(point.value));
  const durationSec = durationMs(error.length ? error : pv) / 1000;
  const sampleRateHz = durationSec > 0 && error.length > 1 ? (error.length - 1) / durationSec : null;
  const meanAbsError = abs.length ? mean(abs) : null;
  const rmsError = error.length ? Math.sqrt(mean(error.map((point) => point.value * point.value))) : null;
  const peakAbsError = abs.length ? Math.max(...abs) : null;
  const finalError = error.length ? error[error.length - 1].value : null;
  const firstAbs = abs[0] ?? null;
  const lastAbs = abs[abs.length - 1] ?? null;
  const errorTrend = firstAbs != null && lastAbs != null ? lastAbs - firstAbs : null;
  const zeroCrossings = countZeroCrossings(error.map((point) => point.value));
  const oscillationScore = error.length > 2
    ? clamp(zeroCrossings / Math.max(3, Math.sqrt(error.length)), 0, 1)
    : 0;
  const pvValues = pv.map((point) => point.value);
  const pvSpan = pvValues.length ? Math.max(...pvValues) - Math.min(...pvValues) : null;
  const pvSlopePerSec = pv.length > 1
    ? (pv[pv.length - 1].value - pv[0].value) / Math.max(0.001, durationMs(pv) / 1000)
    : null;
  const outputSaturationPct = computeSaturationPct(output, config.outputMin, config.outputMax);
  const integralAbsError = integrateSeries(error, (value) => Math.abs(value));
  const integralSquaredError = integrateSeries(error, (value) => value * value);
  const step = analyzeStepResponse(setpoint, pv);
  const pvNoiseStdDev = estimateNoiseStdDev(pv);
  const timing = analyzeSampleTiming(error.length > 1 ? error : pv, generatedAtMs);
  return {
    durationSec,
    sampleRateHz,
    meanAbsError,
    rmsError,
    peakAbsError,
    finalError,
    errorTrend,
    zeroCrossings,
    oscillationScore,
    pvSpan,
    pvSlopePerSec,
    outputSaturationPct,
    integralAbsError,
    integralSquaredError,
    overshootPct: step.overshootPct,
    riseTimeSec: step.riseTimeSec,
    settlingTimeSec: step.settlingTimeSec,
    pvNoiseStdDev,
    sampleJitterPct: timing.jitterPct,
    dropoutCount: timing.dropoutCount,
    freshnessMs: timing.freshnessMs,
    stepDetected: step.detected,
  };
}

function wrapSigned(value: number, period: number): number {
  const half = period / 2;
  return ((value + half) % period + period) % period - half;
}

function integrateSeries(
  series: NumericSeriesPoint[],
  transform: (value: number) => number,
): number | null {
  if (series.length < 2) return null;
  let area = 0;
  for (let index = 1; index < series.length; index += 1) {
    const dt = Math.max(0, series[index].t - series[index - 1].t) / 1000;
    area += (transform(series[index - 1].value) + transform(series[index].value)) * 0.5 * dt;
  }
  return Number.isFinite(area) ? area : null;
}

function analyzeSampleTiming(series: NumericSeriesPoint[], generatedAtMs: number): {
  jitterPct: number | null;
  dropoutCount: number;
  freshnessMs: number | null;
} {
  if (series.length === 0) return { jitterPct: null, dropoutCount: 0, freshnessMs: null };
  const freshnessMs = Math.max(0, generatedAtMs - series[series.length - 1].t);
  if (series.length < 3) return { jitterPct: null, dropoutCount: 0, freshnessMs };
  const intervals = series.slice(1).map((point, index) => point.t - series[index].t).filter((value) => value > 0);
  if (intervals.length < 2) return { jitterPct: null, dropoutCount: 0, freshnessMs };
  const sorted = [...intervals].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] || 1;
  const deviation = Math.sqrt(mean(intervals.map((value) => (value - median) ** 2)));
  return {
    jitterPct: clamp((deviation / median) * 100, 0, 999),
    dropoutCount: intervals.filter((value) => value > median * 2.5).length,
    freshnessMs,
  };
}

function estimateNoiseStdDev(series: NumericSeriesPoint[]): number | null {
  if (series.length < 5) return null;
  const diffs = series.slice(1).map((point, index) => point.value - series[index].value);
  const avg = mean(diffs);
  const variance = mean(diffs.map((value) => (value - avg) ** 2));
  return Math.sqrt(Math.max(0, variance / 2));
}

function analyzeStepResponse(
  setpoint: NumericSeriesPoint[],
  pv: NumericSeriesPoint[],
): { detected: boolean; overshootPct: number | null; riseTimeSec: number | null; settlingTimeSec: number | null } {
  const empty = { detected: false, overshootPct: null, riseTimeSec: null, settlingTimeSec: null };
  if (setpoint.length < 3 || pv.length < 5) return empty;
  let stepIndex = -1;
  let stepSize = 0;
  for (let index = 1; index < setpoint.length; index += 1) {
    const delta = setpoint[index].value - setpoint[index - 1].value;
    if (Math.abs(delta) > Math.abs(stepSize)) {
      stepSize = delta;
      stepIndex = index;
    }
  }
  const setpointSpan = Math.max(...setpoint.map((point) => point.value)) - Math.min(...setpoint.map((point) => point.value));
  const threshold = Math.max(Math.abs(setpoint[setpoint.length - 1].value) * 0.005, setpointSpan * 0.08, 1e-9);
  if (stepIndex < 1 || Math.abs(stepSize) < threshold) return empty;

  const stepTime = setpoint[stepIndex].t;
  const before = pv.filter((point) => point.t < stepTime).slice(-5);
  const after = pv.filter((point) => point.t >= stepTime);
  if (before.length === 0 || after.length < 3) return empty;
  const initial = mean(before.map((point) => point.value));
  const target = setpoint[setpoint.length - 1].value;
  const amplitude = target - initial;
  if (Math.abs(amplitude) < 1e-9) return empty;
  const direction = Math.sign(amplitude);
  const progress = (value: number) => ((value - initial) / amplitude) * 100;
  const t10 = after.find((point) => progress(point.value) >= 10)?.t ?? null;
  const t90 = after.find((point) => progress(point.value) >= 90)?.t ?? null;
  const riseTimeSec = t10 != null && t90 != null && t90 >= t10 ? (t90 - t10) / 1000 : null;
  const peak = direction > 0
    ? Math.max(...after.map((point) => point.value))
    : Math.min(...after.map((point) => point.value));
  const overshootPct = Math.max(0, direction * (peak - target) / Math.abs(amplitude) * 100);
  const band = Math.max(Math.abs(amplitude) * 0.02, Math.abs(target) * 0.002, 1e-9);
  let lastOutside = -1;
  for (let index = 0; index < after.length; index += 1) {
    if (Math.abs(after[index].value - target) > band) lastOutside = index;
  }
  const settlingTimeSec = lastOutside < after.length - 1
    ? ((after[Math.max(0, lastOutside + 1)]?.t ?? after[after.length - 1].t) - stepTime) / 1000
    : null;
  return { detected: true, overshootPct, riseTimeSec, settlingTimeSec };
}

function computeSaturationPct(
  output: NumericSeriesPoint[],
  min: number | null,
  max: number | null,
): number | null {
  if (output.length === 0 || min == null || max == null || max <= min) return null;
  const margin = Math.max((max - min) * 0.02, Number.EPSILON);
  const saturated = output.filter((point) => point.value <= min + margin || point.value >= max - margin).length;
  return (saturated / output.length) * 100;
}

function sanitizeGain(
  key: PidGainKey,
  value: unknown,
  current: number | null,
  config: PidTunerConfig,
): number | null {
  const parsed = parseNumericValue(value);
  if (parsed == null) return current;
  const min = config.limits[`${key}Min` as keyof PidGainLimits] as number;
  const max = config.limits[`${key}Max` as keyof PidGainLimits] as number;
  let next = clamp(parsed, min, max);
  if (current != null && current !== 0) {
    const step = Math.abs(current) * clamp(config.limits.maxStepPct, 1, 1000) / 100;
    next = clamp(next, current - step, current + step);
  }
  return roundGain(next);
}

function parseJsonObjectFromText(text: string): unknown {
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {}
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start >= 0 && end > start) {
    return JSON.parse(trimmed.slice(start, end + 1));
  }
  throw new Error("No JSON object found in API response.");
}

function normalizeStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => String(item)).filter(Boolean).slice(0, 8);
}

function dedupeStrings(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const normalized = value.trim();
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
  }
  return out;
}

function normalizeBindings(value: unknown): PidAgentRecommendation["bindings"] {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as {
    gains?: Partial<Record<PidGainKey, unknown>>;
    signals?: Partial<Record<keyof PidSignalBindings, unknown>>;
  };
  const gains: Partial<PidGainBindings> = {};
  for (const key of ["kp", "ki", "kd"] as const) {
    const next = raw.gains?.[key];
    if (typeof next === "string" && next.trim()) gains[key] = next.trim();
  }
  const signals: Partial<PidSignalBindings> = {};
  for (const key of ["setpoint", "processVariable", "output", "error"] as const) {
    const next = raw.signals?.[key];
    if (typeof next === "string" && next.trim()) signals[key] = next.trim();
  }
  return Object.keys(gains).length || Object.keys(signals).length ? { gains, signals } : undefined;
}

function normalizeSuggestedLimits(value: unknown): PidAgentRecommendation["suggestedLimits"] {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  const out: NonNullable<PidAgentRecommendation["suggestedLimits"]> = {};
  for (const key of ["kpMin", "kpMax", "kiMin", "kiMax", "kdMin", "kdMax", "maxStepPct", "outputMin", "outputMax"] as const) {
    if (raw[key] === null && (key === "outputMin" || key === "outputMax")) {
      out[key] = null;
      continue;
    }
    const parsed = parseNumericValue(raw[key]);
    if (parsed != null) out[key] = parsed;
  }
  return Object.keys(out).length ? out : undefined;
}

function durationMs(series: NumericSeriesPoint[]): number {
  if (series.length < 2) return 0;
  return Math.max(0, series[series.length - 1].t - series[0].t);
}

function lastValue(series: NumericSeriesPoint[]): number | null {
  return series.length ? series[series.length - 1].value : null;
}

function mean(values: number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);
}

function countZeroCrossings(values: number[]): number {
  let count = 0;
  let previous = 0;
  for (const value of values) {
    const sign = Math.sign(value);
    if (sign !== 0 && previous !== 0 && sign !== previous) count += 1;
    if (sign !== 0) previous = sign;
  }
  return count;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function roundGain(value: number): number {
  if (!Number.isFinite(value)) return value;
  if (value === 0) return 0;
  const abs = Math.abs(value);
  if (abs >= 1000 || abs < 0.001) return Number(value.toExponential(6));
  return Number(value.toPrecision(7));
}
