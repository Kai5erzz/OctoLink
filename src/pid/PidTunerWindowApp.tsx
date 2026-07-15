import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import "../styles/modals.css";
import "../styles/variables.css";
import "./pidTunerWindow.css";
import "./pidWorkbench.css";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { PidWorkbench } from "./PidWorkbench";
import { defaultPidApiSettings, normalizeOpenAiChatEndpoint, type PidAgentApiSettings, type PidRuntimeOption, parseNumericValue } from "../app/pidAgent";
import {
  getGdbStatus,
  getTelemetryHistorySnapshot,
  listElfSymbols,
  windowCloseLabel,
  windowMinimizeLabel,
  windowToggleMaximizeLabel,
  type TelemetryHistorySnapshotResult,
  type TelemetrySeriesSnapshot,
} from "../app/tauriApi";
import type { GdbStatus, WatchVariable } from "../types/gdb";
import type { WatchHistoryMap } from "../types/plot";
import type { StreamSamplePoint, StreamVariable } from "../types/serial";

const PID_API_KEY = "octolink.pidAgent.api.v1";
const WINDOW_LABEL = "pid-tuner";
type PidWindowLanguage = "zh" | "en";
type PidWindowLogLevel = "info" | "ok" | "error";
type PidWindowLogRole = "user" | "agent" | "thinking" | "thinking-done" | "tool-read" | "tool-write" | "system" | "error";
type PidWindowLog = {
  id: string;
  role: PidWindowLogRole;
  level: PidWindowLogLevel;
  time: string;
  message: string;
  detail?: string;
  /** Optional secondary caption shown muted below message (e.g. file path / line count) */
  caption?: string;
  /** Optional body block, e.g. the system prompt the agent was given */
  block?: string;
  /** Expandable body for Thinking nodes */
  body?: string;
  /** Whether the Thinking node is expanded */
  expanded?: boolean;
};

const disconnectedGdb: GdbStatus = {
  running: false,
  connected_to_target: false,
  target_state: "unknown",
  message: "GDB status unavailable",
};

const PID_WINDOW_TEXT = {
  zh: {
    kicker: "OctoLink Agent",
    title: "PID 调参工作台",
    waiting: "等待遥测数据",
    browserPreview: "浏览器预览中无法读取桌面遥测",
    apiNotConfigured: "API 未配置",
    gdbStopped: "GDB 未运行",
    gdbRunning: "GDB 运行中",
    target: "目标",
    targetRunning: "运行中",
    targetStopped: "已停止",
    targetUnknown: "未知",
    elf: "ELF",
    elfMissing: "未配置 ELF",
    symbolCandidates: "变量候选",
    symbolReady: "已加载",
    symbolLoading: "加载中",
    symbolFailed: "加载失败",
    signalsTitle: "实时信号",
    api: "OpenAI 兼容接口",
    actualEndpoint: "实际请求地址",
    configureApi: "在 设置 / Agent API 中配置 API Key、模型和 Base URL。",
    reference: "参考策略",
    referenceItems: [
      "LLM-PID-Tuner: /v1 base URL、guardrail、best-so-far、rollback 思路。",
      "QuickPID: 远离目标值时激进，接近目标值时保守。",
      "RL PID Tuner: 用误差/积分/增益作为状态，按奖励评分动作。",
    ],
    activity: "Agent 对话",
    noActivity: "暂无活动 — 在下方输入框告诉 Agent 你的调参目标",
    clearChat: "清空对话",
    chatPlaceholder: "告诉 Agent 你的调参目标，例如：先自动识别云台 yaw 轴 PID，保守调参，限幅别超过 800...",
    sendAgent: "发送给 Agent",
    agentThinking: "Agent 会读取当前 ELF/GDB/数据流候选、遥测窗口和你的补充要求。",
    autoMode: "Auto",
    minimize: "最小化",
    maximize: "最大化",
    close: "关闭",
    // Section labels
    runtime: "运行状态",
    gdbVars: "GDB 变量",
    streams: "数据流",
    project: "项目上下文",
    signals: "路信号",
    // Sidebar header
    sidebarTitle: "调参上下文",
    sidebarSubtitle: "项目、运行时、API、参考策略",
    projectSub: "ELF 路径、变量候选",
    runtimeSub: "GDB / 目标 / 候选数",
    apiSub: "兼容 OpenAI 的 chat-completion 端点",
    referenceSub: "LLM / QuickPID / RL PID 思路",
    // Timeline node labels
    timelineUser: "你",
    timelineAgent: "Agent",
    timelineThinking: "分析中",
    timelineThinkingDone: "分析完成",
    timelineRead: "读取",
    timelineWrite: "写入",
    timelineSystem: "系统",
    timelineError: "错误",
  },
  en: {
    kicker: "OctoLink Agent",
    title: "PID Tuning Workbench",
    waiting: "Waiting for telemetry",
    browserPreview: "Desktop telemetry unavailable in browser preview",
    apiNotConfigured: "API not configured",
    gdbStopped: "gdb stopped",
    gdbRunning: "gdb running",
    target: "Target",
    targetRunning: "running",
    targetStopped: "stopped",
    targetUnknown: "unknown",
    elf: "ELF",
    elfMissing: "ELF not configured",
    symbolCandidates: "Variable candidates",
    symbolReady: "loaded",
    symbolLoading: "loading",
    symbolFailed: "failed",
    signalsTitle: "Signals",
    api: "OpenAI-compatible API",
    actualEndpoint: "Actual request URL",
    configureApi: "Configure API key, model and Base URL in Settings / Agent API.",
    reference: "Reference strategy",
    referenceItems: [
      "LLM-PID-Tuner: /v1 base URL, guardrails, best-so-far, rollback ideas.",
      "QuickPID: aggressive tuning far from setpoint, conservative near it.",
      "RL PID Tuner: expose error, integral term and gain as state; score by reward.",
    ],
    activity: "Agent chat",
    noActivity: "No activity yet — tell the Agent your tuning goal below",
    clearChat: "Clear chat",
    chatPlaceholder: "Tell the Agent your tuning goal, for example: identify yaw PID, tune conservatively, keep output under 800...",
    sendAgent: "Send to Agent",
    agentThinking: "Agent reads current ELF/GDB/stream candidates, telemetry window, and your instruction.",
    autoMode: "Auto",
    minimize: "Minimize",
    maximize: "Maximize",
    close: "Close",
    runtime: "Runtime",
    gdbVars: "GDB vars",
    streams: "Streams",
    project: "Project context",
    signals: "signals",
    sidebarTitle: "Tuning Context",
    sidebarSubtitle: "Project, runtime, API, reference",
    projectSub: "ELF path, symbol candidates",
    runtimeSub: "GDB / target / candidate count",
    apiSub: "OpenAI-compatible chat-completion endpoint",
    referenceSub: "LLM / QuickPID / RL PID ideas",
    timelineUser: "You",
    timelineAgent: "Agent",
    timelineThinking: "Thinking",
    timelineThinkingDone: "Thought",
    timelineRead: "Read",
    timelineWrite: "Write",
    timelineSystem: "System",
    timelineError: "Error",
  },
} as const;

export function PidTunerWindowApp() {
  const [snapshot, setSnapshot] = useState<TelemetryHistorySnapshotResult | null>(null);
  const [gdbStatus, setGdbStatus] = useState<GdbStatus>(disconnectedGdb);
  const [apiSettings, setApiSettings] = useState<PidAgentApiSettings>(() => loadPidApiSettings());
  const [language, setLanguage] = useState<PidWindowLanguage>(() => loadLanguage());
  const text = PID_WINDOW_TEXT[language];
  const [status, setStatus] = useState<string>(text.waiting);
  const [logs, setLogs] = useState<PidWindowLog[]>(() => loadLogsFromStorage());
  const [chatDraft, setChatDraft] = useState("");
  const [elfPath, setElfPath] = useState(() => localStorage.getItem("octolink.elfPath") || "");
  const [symbolOptions, setSymbolOptions] = useState<PidRuntimeOption[]>([]);
  const [symbolStatus, setSymbolStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [symbolMessage, setSymbolMessage] = useState("");

  const watchHistoryRef = useRef<WatchHistoryMap>({});
  const streamHistoryRef = useRef<Record<string, StreamSamplePoint[]>>({});
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const snapshotRef = useRef<TelemetryHistorySnapshotResult | null>(null);
  const refreshInFlightRef = useRef(false);

  const appendLog = useCallback((
    level: PidWindowLogLevel,
    message: string,
    detail?: string,
    overrides?: Partial<Pick<PidWindowLog, "role" | "caption" | "block" | "body" | "expanded">>,
  ) => {
    const time = new Date().toLocaleTimeString();
    const role: PidWindowLogRole = overrides?.role ?? (
      level === "ok" ? "agent"
      : level === "error" ? "error"
      : "system"
    );
    setLogs((prev) => [...prev, {
      id: `${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
      role,
      level,
      time,
      message,
      detail,
      ...(overrides ?? {}),
    }].slice(-60));
  }, []);

  const pushLog = useCallback((entry: Omit<PidWindowLog, "id" | "time">) => {
    setLogs((prev) => [...prev, {
      id: `${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
      time: new Date().toLocaleTimeString(),
      ...entry,
    }].slice(-60));
  }, []);

  const toggleExpanded = useCallback((id: string) => {
    setLogs((prev) => prev.map((entry) => entry.id === id ? { ...entry, expanded: !entry.expanded } : entry));
  }, []);

  // Persist logs to localStorage so the conversation survives window reopen.
  useEffect(() => {
    try {
      localStorage.setItem("octolink.pidAgent.logs.v1", JSON.stringify(logs));
    } catch { /* quota or serialization — ignore */ }
  }, [logs]);

  // Build conversation history for the API from logs: user messages + agent summaries.
  // The backend compresses turns older than the most recent 3 into a system-prompt summary,
  // so we can afford to send up to 10 turns — the agent sees recent context verbatim
  // and older context as a compressed block.
  const conversationHistory = useMemo(() => {
    const turns: { role: "user" | "assistant"; content: string }[] = [];
    for (const entry of logs) {
      if (entry.role === "user" && entry.message.trim()) {
        turns.push({ role: "user", content: entry.message });
      } else if (entry.role === "agent" && entry.message.trim()) {
        turns.push({ role: "assistant", content: entry.message });
      }
    }
    return turns.slice(-10);
  }, [logs]);

  const clearChat = useCallback(() => {
    setLogs([]);
    try { localStorage.removeItem("octolink.pidAgent.logs.v1"); } catch { /* ignore */ }
  }, []);

  const sendAgentChat = useCallback(() => {
    const message = chatDraft.trim();
    if (!message) return;
    pushLog({
      role: "user",
      level: "info",
      message,
    });
    pushLog({
      role: "thinking",
      level: "info",
      message: language === "zh" ? "分析中" : "Thinking",
      body: language === "zh"
        ? "正在读取当前 ELF、GDB、数据流候选、遥测窗口和本轮指令，并生成可审查的建议。"
        : "Reading current ELF/GDB/stream candidates, telemetry window and your instruction to build a recommendation...",
      expanded: true,
    });
    window.dispatchEvent(new CustomEvent("octolink-pid-agent-request", { detail: { message } }));
    setChatDraft("");
  }, [chatDraft, language, pushLog]);

  useEffect(() => {
    const el = chatScrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [logs]);

  const handleTitlebarPointerDown = useCallback((event: PointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement;
    if (target.closest("button, input, select, textarea, a")) return;
    if (!("__TAURI_INTERNALS__" in window)) return;
    void getCurrentWindow().startDragging().catch(() => {});
  }, []);

  const refresh = useCallback(async () => {
    if (refreshInFlightRef.current) return;
    refreshInFlightRef.current = true;
    if (!("__TAURI_INTERNALS__" in window)) {
      setSnapshot({ generatedAtMs: Date.now(), series: [] });
      setGdbStatus(disconnectedGdb);
      setStatus(PID_WINDOW_TEXT[loadLanguage()].browserPreview);
      refreshInFlightRef.current = false;
      return;
    }
    try {
      const previous = snapshotRef.current;
      const [nextSnapshot, nextGdb] = await Promise.all([
        previous
          ? getTelemetryHistorySnapshot({ sinceMs: Math.max(0, previous.generatedAtMs - 250), limitPerSeries: 80, maxSeries: 60 })
          : getTelemetryHistorySnapshot({ timeWindowMs: 120000, limitPerSeries: 300, maxSeries: 60 }),
        getGdbStatus().catch(() => disconnectedGdb),
      ]);
      const merged = previous ? mergeTelemetrySnapshots(previous, nextSnapshot, 120000, 300) : nextSnapshot;
      snapshotRef.current = merged;
      setSnapshot(merged);
      setGdbStatus(nextGdb);
      const lang = loadLanguage();
      setStatus(`${merged.series.length} ${PID_WINDOW_TEXT[lang].signals} / ${nextGdb.running ? nextGdb.target_state : PID_WINDOW_TEXT[lang].gdbStopped}`);
    } catch (err) {
      setStatus(String(err));
    } finally {
      refreshInFlightRef.current = false;
    }
  }, []);

  useEffect(() => {
    let disposed = false;
    let timer = 0;
    const tick = async () => {
      await refresh();
      if (disposed) return;
      timer = window.setTimeout(tick, document.visibilityState === "visible" ? 750 : 2500);
    };
    void tick();
    return () => {
      disposed = true;
      window.clearTimeout(timer);
    };
  }, [refresh]);

  useEffect(() => {
    const refreshSettings = () => {
      setApiSettings(loadPidApiSettings());
      setLanguage(loadLanguage());
      setElfPath(localStorage.getItem("octolink.elfPath") || "");
      syncTheme();
    };
    refreshSettings();
    const id = window.setInterval(refreshSettings, 2000);
    window.addEventListener("storage", refreshSettings);
    return () => {
      window.clearInterval(id);
      window.removeEventListener("storage", refreshSettings);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function loadSymbols() {
      if (!elfPath.trim() || !("__TAURI_INTERNALS__" in window)) {
        setSymbolOptions([]);
        setSymbolStatus("idle");
        setSymbolMessage("");
        return;
      }
      setSymbolStatus("loading");
      setSymbolMessage("");
      try {
        const result = await listElfSymbols({
          elfPath,
          toolchainBinDir: localStorage.getItem("octolink.toolchainBinDir") || null,
          nmPath: null,
          includeFunctions: false,
          maxSymbols: 1600,
        });
        if (cancelled) return;
        if (!result.success) {
          setSymbolOptions([]);
          setSymbolStatus("error");
          setSymbolMessage(result.error || "Failed to load ELF symbols");
          return;
        }
        const nextOptions = result.symbols
          .filter((symbol) => symbol.isVariable)
          .map((symbol): PidRuntimeOption => ({
            id: `elf:${symbol.name}`,
            source: "elf",
            expression: symbol.name,
            label: symbol.name,
            valueType: "float",
            latest: null,
            latestRaw: symbol.sectionHint || null,
            sampleCount: 0,
            updatedAtMs: null,
          }));
        setSymbolOptions(nextOptions);
        setSymbolStatus("ready");
        setSymbolMessage(`${nextOptions.length}`);
      } catch (err) {
        if (cancelled) return;
        setSymbolOptions([]);
        setSymbolStatus("error");
        setSymbolMessage(String(err));
      }
    }
    void loadSymbols();
    return () => { cancelled = true; };
  }, [elfPath]);

  const runtime = useMemo(() => {
    const converted = convertTelemetrySnapshot(snapshot?.series ?? []);
    watchHistoryRef.current = converted.watchHistory;
    streamHistoryRef.current = converted.streamHistory;
    return converted;
  }, [snapshot]);
  const normalizedEndpoint = useMemo(() => normalizeOpenAiChatEndpoint(apiSettings.endpoint), [apiSettings.endpoint]);
  const recentSignals = useMemo(() => {
    const all = [
      ...runtime.watchVars.map((item) => ({ key: item.expression, source: "GDB", value: item.value ?? "-" })),
      ...Object.values(runtime.streamVariables).map((item) => ({ key: item.displayName || item.key, source: "Stream", value: item.lastDisplayValue ?? String(item.lastValue ?? "-") })),
    ];
    return all.slice(0, 10);
  }, [runtime.streamVariables, runtime.watchVars]);

  const gdbChipTone: "ok" | "warn" = gdbStatus.running ? "ok" : "warn";
  const gdbChipText = gdbStatus.running ? text.gdbRunning : text.gdbStopped;
  const targetLabel = gdbStatus.target_state === "running"
    ? text.targetRunning
    : gdbStatus.target_state === "stopped"
      ? text.targetStopped
      : text.targetUnknown;
  const targetTone: "ok" | "warn" | "neutral" = gdbStatus.target_state === "running"
    ? "ok"
    : gdbStatus.target_state === "stopped"
      ? "warn"
      : "neutral";

  return (
    <div className="pid-window-shell">
      <header className="pid-window-titlebar" data-tauri-drag-region onPointerDown={handleTitlebarPointerDown}>
        <div className="pid-window-brand" data-tauri-drag-region>
          <span className="pid-window-brand-icon" data-tauri-drag-region>P</span>
          <div className="pid-window-brand-text" data-tauri-drag-region>
            <span className="pid-window-kicker" data-tauri-drag-region>{text.kicker}</span>
            <strong data-tauri-drag-region>{text.title}</strong>
          </div>
        </div>
        <div className="pid-window-controls" data-tauri-drag-region={false}>
          <button title={text.minimize} onClick={() => { void windowMinimizeLabel(WINDOW_LABEL); }}>–</button>
          <button title={text.maximize} onClick={() => { void windowToggleMaximizeLabel(WINDOW_LABEL); }}>□</button>
          <button title={text.close} className="close" onClick={() => { void windowCloseLabel(WINDOW_LABEL); }}>×</button>
        </div>
      </header>

      <div className="pid-window-info-banner">
        <span className="pid-window-info-banner-title">{text.title}</span>
        <span className="pid-window-info-banner-sep">·</span>
        <span className="pid-window-info-banner-desc">{status}</span>
        <span className="pid-window-info-banner-chip" data-tone={targetTone}>{text.target} · {targetLabel}</span>
        <span className={`pid-window-info-banner-chip ${gdbChipTone}`}>{gdbChipText}</span>
        <span className={`pid-window-info-banner-chip ${apiSettings.apiKey ? "ok" : "warn"}`}>
          {apiSettings.apiKey ? apiSettings.model : text.apiNotConfigured}
        </span>
      </div>

      <main className="pid-window-main">
        <aside className="pid-window-sidebar">
          <div className="pid-window-side-header">
            <span className="pid-window-side-title">{text.sidebarTitle}</span>
            <span className="pid-window-side-subtitle">{text.sidebarSubtitle}</span>
          </div>
          <div className="pid-window-side-body">

          <section className="pid-window-side-panel">
            <div className="pid-window-side-panel-head">
              <strong>{text.project}</strong>
              <span>{text.projectSub}</span>
            </div>
            <div className="pid-window-side-panel-body pid-window-project">
              <span className="pid-window-side-label">{text.elf}</span>
              <code>{elfPath || text.elfMissing}</code>
              <div className="pid-window-side-row">
                <span className="pid-window-side-label">{text.symbolCandidates}</span>
                <span className={`pid-window-project-status ${symbolStatus}`}>
                  {symbolStatus === "loading" ? text.symbolLoading : symbolStatus === "error" ? text.symbolFailed : `${symbolOptions.length} ${text.symbolReady}`}
                </span>
              </div>
              {symbolStatus === "error" && <small className="pid-window-side-error">{symbolMessage}</small>}
            </div>
          </section>

          <section className="pid-window-side-panel">
            <div className="pid-window-side-panel-head">
              <strong>{text.runtime}</strong>
              <span>{text.runtimeSub}</span>
            </div>
            <div className="pid-window-side-panel-body">
              <div className="pid-window-facts">
                <div className="pid-window-facts-row">
                  <span className="pid-window-facts-label">GDB</span>
                  <span className={`pid-window-facts-value ${gdbStatus.running ? "ok" : "warn"}`}>
                    {gdbStatus.running ? text.gdbRunning : text.gdbStopped}
                  </span>
                </div>
                <div className="pid-window-facts-row">
                  <span className="pid-window-facts-label">{text.target}</span>
                  <span className={`pid-window-facts-value ${targetTone}`}>{targetLabel}</span>
                </div>
                <div className="pid-window-facts-row">
                  <span className="pid-window-facts-label">{text.gdbVars}</span>
                  <span className="pid-window-facts-value">{runtime.watchVars.length}</span>
                </div>
                <div className="pid-window-facts-row">
                  <span className="pid-window-facts-label">{text.streams}</span>
                  <span className="pid-window-facts-value">{Object.keys(runtime.streamVariables).length}</span>
                </div>
              </div>
            </div>
          </section>

          <section className="pid-window-side-panel">
            <div className="pid-window-side-panel-head">
              <strong>{text.api}</strong>
              <span>{text.apiSub}</span>
            </div>
            <div className="pid-window-side-panel-body pid-window-api">
              <strong className="pid-window-api-model">{apiSettings.model}</strong>
              <span className="pid-window-side-label">{text.actualEndpoint}</span>
              <code>{normalizedEndpoint || "-"}</code>
              <small className="pid-window-side-hint">{text.configureApi}</small>
            </div>
          </section>

          <section className="pid-window-side-panel">
            <div className="pid-window-side-panel-head">
              <strong>{text.reference}</strong>
              <span>{text.referenceSub}</span>
            </div>
            <div className="pid-window-side-panel-body pid-window-reference">
              {text.referenceItems.map((item) => <span key={item} className="pid-window-reference-item">{item}</span>)}
            </div>
          </section>
          </div>
        </aside>

        <div className="pid-window-workspace">
          <PidWorkbench
            watchVars={runtime.watchVars}
            watchHistoryRef={watchHistoryRef}
            streamVariables={runtime.streamVariables}
            streamHistoryRef={streamHistoryRef}
            gdbStatus={gdbStatus}
            apiSettings={apiSettings}
            symbolOptions={symbolOptions}
            elfPath={elfPath}
            workspacePath={localStorage.getItem("octolink.currentWorkspacePath") || ""}
            language={language}
            conversationHistory={conversationHistory}
            onLogInfo={(message, detail, overrides) => appendLog("info", message, detail, overrides)}
            onLogOk={(message, detail, overrides) => appendLog("ok", message, detail, overrides)}
            onLogErr={(message, detail, overrides) => appendLog("error", message, detail, overrides)}
          />
        </div>

        <aside className="pid-window-aside">
          <section className="pid-window-aside-section pid-window-log">
            <h3>
              {text.activity}
              {logs.length > 0 && (
                <button
                  className="pid-window-aside-clear"
                  onClick={clearChat}
                  title={text.clearChat}
                  type="button"
                >{text.clearChat}</button>
              )}
              <span className="pid-window-aside-counter">{logs.length}</span>
            </h3>
            <div className="pid-agent-timeline" ref={chatScrollRef}>
              {logs.length === 0 ? (
                <div className="pid-agent-timeline-empty">
                  <span className="pid-agent-timeline-empty-dot" />
                  <span className="pid-agent-timeline-empty-text">{text.noActivity}</span>
                </div>
              ) : (
                <ol className="pid-agent-timeline-list">
                  {logs.map((entry) => (
                    <TimelineNode key={entry.id} entry={entry} onToggle={toggleExpanded} />
                  ))}
                </ol>
              )}
            </div>
            <div className="pid-agent-composer">
              <div className="pid-agent-composer-field">
                <textarea
                  value={chatDraft}
                  onChange={(event) => setChatDraft(event.target.value)}
                  placeholder={text.chatPlaceholder}
                  rows={1}
                  onKeyDown={(event) => {
                    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") sendAgentChat();
                  }}
                />
                <div className="pid-agent-composer-actions">
                  <button
                    className="pid-agent-composer-upload"
                    type="button"
                    title="Attach"
                    aria-label="Attach"
                  >
                    <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M10.5 5.5L7 9a2 2 0 0 0 2.83 2.83L13 8.66a4 4 0 0 0-5.66-5.66L4 6.34" />
                    </svg>
                  </button>
                  <button
                    className="pid-agent-composer-send"
                    onClick={sendAgentChat}
                    disabled={!chatDraft.trim()}
                    title="Send (Ctrl+Enter)"
                    type="button"
                    aria-label="Send"
                  >
                    <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M3 8h10M9 4l4 4-4 4" />
                    </svg>
                  </button>
                </div>
              </div>
              <span className="pid-agent-composer-foot">{text.agentThinking}</span>
            </div>
          </section>

          <section className="pid-window-aside-section pid-window-signal-list">
            <h3>{text.signalsTitle}</h3>
            {recentSignals.length === 0 ? <span className="pid-window-empty">-</span> : recentSignals.map((signal) => (
              <span key={`${signal.source}:${signal.key}`}>
                <em>{signal.source}</em>
                <strong>{signal.key}</strong>
                <code>{signal.value}</code>
              </span>
            ))}
          </section>

        </aside>
      </main>
    </div>
  );
}

type TimelineNodeProps = {
  entry: PidWindowLog;
  onToggle: (id: string) => void;
};

function TimelineNode({ entry, onToggle }: TimelineNodeProps) {
  const t = PID_WINDOW_TEXT[loadLanguage()];
  const { role, message, caption, block, body, expanded, time, level, detail } = entry;
  const roleLabel = (() => {
    switch (role) {
      case "user": return t.timelineUser;
      case "agent": return t.timelineAgent;
      case "thinking": return t.timelineThinking;
      case "thinking-done": return t.timelineThinkingDone;
      case "tool-read": return t.timelineRead;
      case "tool-write": return t.timelineWrite;
      case "error": return t.timelineError;
      default: return t.timelineSystem;
    }
  })();
  const isUser = role === "user";
  const isAgent = role === "agent";
  const isThinking = role === "thinking" || role === "thinking-done";
  const isTool = role === "tool-read" || role === "tool-write";
  const expandable = isThinking && Boolean(body);
  return (
    <li className={`pid-tl-node pid-tl-${role}${level === "error" ? " pid-tl-err" : ""}`}>
      <span className="pid-tl-dot" aria-hidden="true" />
      <div className="pid-tl-body">
        {isUser && (
          <>
            <div className="pid-tl-bubble pid-tl-bubble-user">{message}</div>
            <span className="pid-tl-time">{time}</span>
          </>
        )}
        {isAgent && (
          <>
            <div className="pid-tl-line">
              <strong className="pid-tl-label">{roleLabel}:</strong>
              <span className="pid-tl-msg">{message}</span>
            </div>
            {block && <pre className="pid-tl-block">{block}</pre>}
            {detail && <div className="pid-tl-detail">{detail}</div>}
            <span className="pid-tl-time">{time}</span>
          </>
        )}
        {isThinking && (
          <>
            <button
              type="button"
              className={`pid-tl-thinking ${expanded ? "open" : ""}`}
              onClick={() => expandable && onToggle(entry.id)}
              disabled={!expandable}
            >
              <span className="pid-tl-label">{roleLabel}</span>
              <span className="pid-tl-chevron" aria-hidden="true">›</span>
            </button>
            {expanded && body && <pre className="pid-tl-block pid-tl-block-thin">{body}</pre>}
            {expanded && !body && message && message !== roleLabel && (
              <div className="pid-tl-detail">{message}</div>
            )}
          </>
        )}
        {isTool && (
          <>
            <div className="pid-tl-tool">
              <strong className="pid-tl-tool-label">{roleLabel}</strong>
              <span className="pid-tl-tool-path">{caption || message}</span>
            </div>
            {detail && <div className="pid-tl-tool-meta">{detail}</div>}
            <span className="pid-tl-time">{time}</span>
          </>
        )}
        {!isUser && !isAgent && !isThinking && !isTool && (
          <>
            <div className="pid-tl-line">
              <span className="pid-tl-msg">{message}</span>
            </div>
            {detail && <div className="pid-tl-detail">{detail}</div>}
            <span className="pid-tl-time">{time}</span>
          </>
        )}
      </div>
    </li>
  );
}

function mergeTelemetrySnapshots(
  previous: TelemetryHistorySnapshotResult,
  incremental: TelemetryHistorySnapshotResult,
  timeWindowMs: number,
  limitPerSeries: number,
): TelemetryHistorySnapshotResult {
  const cutoff = incremental.generatedAtMs - timeWindowMs;
  const seriesMap = new Map<string, TelemetrySeriesSnapshot>();
  for (const item of previous.series) {
    seriesMap.set(`${item.source}\u0000${item.key}`, item);
  }
  for (const item of incremental.series) {
    const mapKey = `${item.source}\u0000${item.key}`;
    const current = seriesMap.get(mapKey);
    const sampleMap = new Map<number, (typeof item.samples)[number]>();
    for (const sample of current?.samples ?? []) sampleMap.set(Number(sample.timestampMs), sample);
    for (const sample of item.samples) sampleMap.set(Number(sample.timestampMs), sample);
    const samples = [...sampleMap.values()]
      .filter((sample) => Number(sample.timestampMs) >= cutoff)
      .sort((a, b) => Number(a.timestampMs) - Number(b.timestampMs))
      .slice(-limitPerSeries);
    if (samples.length > 0) {
      seriesMap.set(mapKey, { ...item, count: samples.length, samples });
    }
  }
  const series = [...seriesMap.values()]
    .map((item) => {
      const samples = item.samples
        .filter((sample) => Number(sample.timestampMs) >= cutoff)
        .slice(-limitPerSeries);
      return { ...item, count: samples.length, samples };
    })
    .filter((item) => item.samples.length > 0)
    .sort((a, b) => Number(b.samples[b.samples.length - 1]?.timestampMs ?? 0) - Number(a.samples[a.samples.length - 1]?.timestampMs ?? 0));
  return { generatedAtMs: incremental.generatedAtMs, series };
}

function convertTelemetrySnapshot(series: TelemetrySeriesSnapshot[]) {
  const watchVars: WatchVariable[] = [];
  const watchHistory: WatchHistoryMap = {};
  const streamVariables: Record<string, StreamVariable> = {};
  const streamHistory: Record<string, StreamSamplePoint[]> = {};

  for (const item of series) {
    const latest = item.samples[item.samples.length - 1];
    const value = latest?.value ?? parseNumericValue(latest?.text ?? latest?.raw ?? "");
    const label = item.label || item.key;
    if (item.source === "gdb") {
      const id = item.key;
      watchVars.push({
        id,
        expression: item.key,
        enabled: true,
        value_type: "float",
        value: value == null ? latest?.text ?? latest?.raw ?? null : String(value),
        error: null,
        raw_response: latest?.raw ?? "",
        last_update_ms: Number(latest?.timestampMs ?? 0),
        success_count: item.count,
        error_count: 0,
      });
      watchHistory[id] = item.samples
        .map((sample) => {
          const sampleValue = sample.value ?? parseNumericValue(sample.text ?? sample.raw ?? "");
          return sampleValue == null ? null : {
            t: Number(sample.timestampMs),
            value: sampleValue,
            raw: sample.raw ?? sample.text ?? String(sampleValue),
          };
        })
        .filter((point): point is { t: number; value: number; raw: string } => point != null);
    } else {
      const key = item.key;
      streamVariables[key] = {
        key,
        name: label,
        displayName: label,
        valueType: "float",
        source: "serial",
        lastRaw: latest?.raw ?? latest?.text ?? null,
        lastValue: value,
        lastDisplayValue: value == null ? latest?.text ?? latest?.raw ?? undefined : String(value),
        lastUpdateMs: Number(latest?.timestampMs ?? 0),
        sampleCount: item.count,
      };
      streamHistory[key] = item.samples
        .map((sample) => {
          const sampleValue = sample.value ?? parseNumericValue(sample.text ?? sample.raw ?? "");
          return sampleValue == null ? null : {
            t: Number(sample.timestampMs),
            value: sampleValue,
            raw: sample.raw ?? sample.text ?? String(sampleValue),
            source: "serial" as const,
          };
        })
        .filter((point): point is StreamSamplePoint => point != null);
    }
  }

  return { watchVars, watchHistory, streamVariables, streamHistory };
}

const LOGS_STORAGE_KEY = "octolink.pidAgent.logs.v1";

function loadLogsFromStorage(): PidWindowLog[] {
  try {
    const raw = localStorage.getItem(LOGS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.slice(-60);
  } catch {
    return [];
  }
}

function loadPidApiSettings(): PidAgentApiSettings {
  const fallback = defaultPidApiSettings();
  try {
    const raw = localStorage.getItem(PID_API_KEY);
    if (!raw) return fallback;
    return { ...fallback, ...JSON.parse(raw) } as PidAgentApiSettings;
  } catch {
    return fallback;
  }
}

function loadLanguage(): PidWindowLanguage {
  return localStorage.getItem("octolink.language") === "en" ? "en" : "zh";
}

function syncTheme() {
  const theme = localStorage.getItem("octolink.appTheme") === "dark" ? "dark" : "light";
  document.documentElement.dataset.theme = theme;
  document.body.dataset.theme = theme;
}
