import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import {
  getAgentDebugInspectorState,
  clearAgentDebugInspectorTimeline,
  getMcpStatus,
  windowMinimizeLabel,
  windowToggleMaximizeLabel,
  windowCloseLabel,
  resetHaltTarget,
  evaluateExpression,
  writeGdbVariable,
  inspectorSetBreakpoint,
  inspectorDeleteBreakpoint,
  inspectorStepInto,
  inspectorStepOver,
  inspectorStepOut,
  inspectorInterruptTarget,
  inspectorContinueTarget,
  type DebugInspectorStateSnapshot,
  type InspectorTimelineEntry,
} from "../app/tauriApi";
import type {
  InspectorState,
  InspectorTargetState,
  InspectorBreakpoint,
  InspectorVariable,
  InspectorTimelineEvent,
  InspectorSourceLocation,
} from "./types";
import { InspectorTitleBar } from "./InspectorTitleBar";
import { InspectorStatusBar } from "./InspectorStatusBar";
import { TargetStatusPanel } from "./TargetStatusPanel";
import { BreakpointPanel } from "./BreakpointPanel";
import { VariableWatchPanel } from "./VariableWatchPanel";
import { CodeReadPanel } from "./CodeReadPanel";
import { AgentTimelinePanel } from "./AgentTimelinePanel";
import { FileTreePanel } from "./FileTreePanel";

/** Lightweight i18n dictionary — all strings are plain ASCII/UTF-8 safe */
const I18N = {
  zh: {
    title: "OctoLink Agent 调试窗口",
    targetStatus: "目标状态",
    breakpoints: "断点",
    variables: "变量监视",
    fileTree: "文件树",
    codeArea: "代码阅读",
    timeline: "Agent 调试时间线",
    connected: "已连接",
    disconnected: "未连接",
    running: "运行中",
    stopped: "已停止",
    noBreakpoints: "暂无断点",
    noVariables: "暂无变量",
    noTimeline: "暂无调试事件",
    noCode: "等待 Agent 命中断点或定位源码",
    refresh: "刷新",
    autoRefresh: "自动刷新",
    mcpStatus: "MCP 状态",
    gdbStatus: "GDB 状态",
    targetState: "目标状态",
    pc: "PC",
    function: "函数",
    file: "文件",
    line: "行号",
    stopReason: "停止原因",
    elf: "ELF",
    none: "无",
    idle: "空闲",
    errorFetch: "状态获取失败",
    mcpRunning: "MCP 运行中",
    mcpStopped: "MCP 已停止",
    autoRefreshInterval: "刷新间隔",
    ms: "毫秒",
    expression: "表达式",
    value: "值",
    clearTimeline: "清空日志",
    sourceRoot: "源码根目录",
    sourceRootPlaceholder: "输入项目源码目录，用于映射 GDB 路径...",
    sourceNotFound: "未找到源码",
    loadingSource: "加载中...",
    noSourceRoot: "请先设置源码根目录",
    copyExpr: "复制表达式",
    copyValue: "复制值",
    bannerTitle: "Agent 调试窗口",
    bannerDesc: "独立调试窗口，主窗口不受影响",
    mcpError: "MCP 异常",
    gdbError: "GDB 异常",
    clearSourceRoot: "清空",
    allEvents: "全部",
    mcpTool: "MCP 工具",
    continueAction: "继续",
    interruptAction: "中断",
    stepAction: "单步",
    nextAction: "下一步",
    stepOutAction: "跳出",
    resetHaltAction: "复位暂停",
    breakpointSet: "设置断点",
    breakpointDelete: "删除断点",
    breakpointHit: "命中断点",
    evalAction: "求值",
    memoryRead: "读内存",
    variableWrite: "写变量",
    error: "错误",
    info: "信息",
    // Debug controls
    debugControls: "调试控制",
    continueBtn: "继续",
    interruptBtn: "中断",
    stepBtn: "单步",
    nextBtn: "下一步",
    stepOutBtn: "跳出",
    resetHaltBtn: "复位暂停",
    refreshStateBtn: "刷新状态",
    // Busy action labels
    actionContinuing: "正在继续...",
    actionInterrupting: "正在中断...",
    actionStepping: "正在单步...",
    actionReseting: "正在复位...",
    actionRefreshing: "正在刷新...",
    // File tree
    noFiles: "未找到源文件",
    // Code panel
    search: "搜索 (Ctrl+F)",
    closeSearch: "关闭搜索",
    searchPlaceholder: "搜索...",
    enableSoftWrap: "启用自动换行",
    disableSoftWrap: "禁用自动换行",
    setBreakpoint: "设置断点",
    removeBreakpoint: "移除断点",
    // Variable watch
    expressionPlaceholder: "表达式 (如 myVar)",
    valuePlaceholder: "值",
    read: "读取",
    write: "写入",
    cancel: "取消",
    writeMode: "写入模式",
    // Breakpoint
    deleteBreakpoint: "删除断点",
    // Status
    userAction: "用户操作",
  },
  en: {
    title: "OctoLink Agent Debug Inspector",
    targetStatus: "Target Status",
    breakpoints: "Breakpoints",
    variables: "Variable Watch",
    fileTree: "File Tree",
    codeArea: "Code Reader",
    timeline: "Agent Debug Timeline",
    connected: "Connected",
    disconnected: "Disconnected",
    running: "Running",
    stopped: "Stopped",
    noBreakpoints: "No breakpoints",
    noVariables: "No variables",
    noTimeline: "No debug events",
    noCode: "Waiting for agent breakpoint / source location",
    refresh: "Refresh",
    autoRefresh: "Auto Refresh",
    mcpStatus: "MCP Status",
    gdbStatus: "GDB Status",
    targetState: "Target State",
    pc: "PC",
    function: "Function",
    file: "File",
    line: "Line",
    stopReason: "Stop Reason",
    elf: "ELF",
    none: "None",
    idle: "Idle",
    errorFetch: "Failed to fetch status",
    mcpRunning: "MCP Running",
    mcpStopped: "MCP Stopped",
    autoRefreshInterval: "Interval",
    ms: "ms",
    expression: "Expression",
    value: "Value",
    clearTimeline: "Clear Log",
    sourceRoot: "Source Root",
    sourceRootPlaceholder: "Select or type project source directory...",
    sourceNotFound: "Source not found",
    loadingSource: "Loading...",
    noSourceRoot: "Set source root first",
    bannerTitle: "Agent Debug Inspector",
    bannerDesc: "Standalone debug window — main window is unaffected",
    mcpError: "MCP Error",
    gdbError: "GDB Error",
    clearSourceRoot: "Clear",
    allEvents: "All",
    mcpTool: "MCP Tool",
    continueAction: "Continue",
    interruptAction: "Interrupt",
    stepAction: "Step",
    nextAction: "Next",
    stepOutAction: "Step Out",
    resetHaltAction: "Reset Halt",
    breakpointSet: "Breakpoint Set",
    breakpointDelete: "Breakpoint Delete",
    breakpointHit: "Breakpoint Hit",
    evalAction: "Eval",
    memoryRead: "Memory Read",
    variableWrite: "Variable Write",
    error: "Error",
    info: "Info",
    debugControls: "Debug Controls",
    continueBtn: "Continue",
    interruptBtn: "Interrupt",
    stepBtn: "Step",
    nextBtn: "Next",
    stepOutBtn: "Step Out",
    resetHaltBtn: "Reset Halt",
    refreshStateBtn: "Refresh",
    // Busy action labels
    actionContinuing: "Continuing...",
    actionInterrupting: "Interrupting...",
    actionStepping: "Stepping...",
    actionReseting: "Resetting...",
    actionRefreshing: "Refreshing...",
    noFiles: "No source files found",
    search: "Search (Ctrl+F)",
    closeSearch: "Close search",
    searchPlaceholder: "Search...",
    enableSoftWrap: "Enable soft wrap",
    disableSoftWrap: "Disable soft wrap",
    setBreakpoint: "Set breakpoint",
    removeBreakpoint: "Remove breakpoint",
    expressionPlaceholder: "Expression (e.g. myVar)",
    valuePlaceholder: "Value",
    read: "Read",
    write: "Write",
    cancel: "Cancel",
    writeMode: "Write mode",
    deleteBreakpoint: "Delete breakpoint",
    userAction: "User Action",
  },
} as const;

type Lang = keyof typeof I18N;

// ── Backend → Frontend type mapping ───────────────────────────────────────

function mapEventType(
  backendType: string,
): "mcp_tool_call" | "target_continue" | "target_interrupt" | "target_step" | "target_reset" | "breakpoint_set" | "breakpoint_hit" | "breakpoint_delete" | "expression_eval" | "memory_read" | "variable_write" | "error" | "info" {
  switch (backendType) {
    case "breakpoint_set": return "breakpoint_set";
    case "breakpoint_delete": return "breakpoint_delete";
    case "breakpoint_hit": return "breakpoint_hit";
    case "target_continue": return "target_continue";
    case "target_interrupt": return "target_interrupt";
    case "target_step": return "target_step";
    case "target_reset": return "target_reset";
    case "expression_eval": return "expression_eval";
    case "memory_read": return "memory_read";
    case "variable_write": return "variable_write";
    case "error": return "error";
    case "info": return "info";
    case "breakpoint_list":
    case "mcp_tool_call":
    default: return "mcp_tool_call";
  }
}

function mapTimelineEntry(e: InspectorTimelineEntry): InspectorTimelineEvent {
  return {
    id: `evt-${e.id}`,
    timestamp: e.timestampMs,
    type: mapEventType(e.eventType),
    title: e.summary,
    detail: e.detail ?? undefined,
    toolName: e.toolName || undefined,
    success: e.success,
    file: e.file ?? undefined,
    line: e.line ?? undefined,
  };
}

export function InspectorApp() {
  // ── Theme ──────────────────────────────────────────────────────────────
  const [theme, setTheme] = useState<"light" | "dark">(() => {
    const saved = localStorage.getItem("octolink.appTheme");
    return saved === "dark" ? "dark" : "light";
  });
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.body.dataset.theme = theme;
  }, [theme]);
  useEffect(() => {
    const handler = (e: StorageEvent) => {
      if (e.key === "octolink.appTheme") {
        setTheme(e.newValue === "dark" ? "dark" : "light");
      }
    };
    window.addEventListener("storage", handler);
    return () => window.removeEventListener("storage", handler);
  }, []);

  // ── Language ──────────────────────────────────────────────────────────
  const [lang, setLang] = useState<Lang>(() => {
    const saved = localStorage.getItem("octolink.language");
    return saved === "en" ? "en" : "zh";
  });
  useEffect(() => {
    const handler = (e: StorageEvent) => {
      if (e.key === "octolink.language") {
        setLang(e.newValue === "en" ? "en" : "zh");
      }
    };
    window.addEventListener("storage", handler);
    return () => window.removeEventListener("storage", handler);
  }, []);
  const t = I18N[lang];
  const debugUi = {
    runGroup: lang === "zh" ? "运行" : "Run",
    stepGroup: lang === "zh" ? "单步" : "Step",
    continue: lang === "zh" ? "继续" : "Continue",
    interrupt: lang === "zh" ? "中断" : "Interrupt",
    resetHalt: lang === "zh" ? "复位暂停" : "Reset Halt",
    stepInto: lang === "zh" ? "步入" : "Step Into",
    stepOver: lang === "zh" ? "步过" : "Step Over",
    stepOut: lang === "zh" ? "步出" : "Step Out",
    stepIntoTip: lang === "zh" ? "步入：执行当前行；如果当前行调用函数，则进入函数内部" : "Step Into: execute this line and enter function calls",
    stepOverTip: lang === "zh" ? "步过：执行当前行；遇到函数调用也停在本函数下一行" : "Step Over: execute this line without entering function calls",
    stepOutTip: lang === "zh" ? "步出：继续运行到当前函数返回调用者" : "Step Out: run until the current function returns",
    interruptTip: lang === "zh" ? "请求暂停正在运行的目标；失败时会提示使用复位暂停兜底" : "Request target halt; if it cannot be confirmed, use Reset Halt",
    refresh: lang === "zh" ? "刷新" : "Refresh",
    breakpointHit: lang === "zh" ? "命中断点" : "Breakpoint Hit",
    openLocation: lang === "zh" ? "已跳转到当前位置" : "Opened current location",
    actionContinuing: lang === "zh" ? "正在继续..." : "Continuing...",
    actionInterrupting: lang === "zh" ? "正在请求暂停..." : "Requesting halt...",
    actionStepInto: lang === "zh" ? "正在步入..." : "Stepping into...",
    actionStepOver: lang === "zh" ? "正在步过..." : "Stepping over...",
    actionStepOut: lang === "zh" ? "正在步出..." : "Stepping out...",
    actionReseting: lang === "zh" ? "正在复位暂停..." : "Reset halting...",
    actionBreakpoint: lang === "zh" ? "正在更新断点..." : "Updating breakpoint...",
    actionEval: lang === "zh" ? "正在读取变量..." : "Reading variable...",
    actionWrite: lang === "zh" ? "正在写变量..." : "Writing variable...",
  };

  // ── Inspector State ──────────────────────────────────────────────────
  const [state, setState] = useState<InspectorState>({
    mcpRunning: false,
    mcpPort: null,
    target: { gdbRunning: false, targetRunning: false },
    breakpoints: [],
    variables: [],
    timeline: [],
    lastRefreshMs: null,
  });

  const [autoRefresh, setAutoRefresh] = useState<boolean>(() => {
    const saved = localStorage.getItem("octolink.inspector.autoRefresh");
    return saved !== null ? saved === "true" : true;
  });
  const [refreshInterval, setRefreshInterval] = useState<number>(() => {
    const saved = localStorage.getItem("octolink.inspector.refreshInterval");
    return saved ? Number(saved) || 2000 : 2000;
  });
  useEffect(() => {
    localStorage.setItem("octolink.inspector.autoRefresh", String(autoRefresh));
  }, [autoRefresh]);
  useEffect(() => {
    localStorage.setItem("octolink.inspector.refreshInterval", String(refreshInterval));
  }, [refreshInterval]);

  // ── Left panel tab: target / breakpoints / variables / files ─────────
  const [leftTab, setLeftTab] = useState<"target" | "breakpoints" | "variables" | "files">("target");
  const [fetchError, setFetchError] = useState<string | null>(null);

  // ── Debug action busy state (declared early so polling can reference it) ──
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [lastActionResult, setLastActionResult] = useState<string | null>(null);
  const [breakpointFlash, setBreakpointFlash] = useState<InspectorTimelineEvent | null>(null);
  const busyText = busyAction ? ((debugUi as Record<string, string>)[busyAction] ?? busyAction) : null;

  // Derive latest breakpoint hit from timeline (replaces .find() in useEffect)
  const latestBreakpointHit = useMemo(
    () => state.timeline.find((evt) => evt.type === "breakpoint_hit") ?? null,
    [state.timeline],
  );

  // ── Source Root ─────────────────────────────────────────────────────
  const [sourceRoot, setSourceRoot] = useState<string>(() => {
    return localStorage.getItem("octolink.inspector.sourceRoot") ?? "";
  });
  useEffect(() => {
    localStorage.setItem("octolink.inspector.sourceRoot", sourceRoot);
  }, [sourceRoot]);

  // ── Selected source location (from timeline click or file tree) ────
  const [selectedSourceLocation, setSelectedSourceLocation] = useState<{
    file: string;
    line: number;
  } | null>(null);
  const selectedSourceRef = useRef(selectedSourceLocation);
  selectedSourceRef.current = selectedSourceLocation;

  useEffect(() => {
    if (!latestBreakpointHit) return;
    setBreakpointFlash(latestBreakpointHit);
    setLastActionResult(latestBreakpointHit.title);
    if (latestBreakpointHit.file && latestBreakpointHit.line) {
      setSelectedSourceLocation({ file: latestBreakpointHit.file, line: latestBreakpointHit.line });
    }
    const id = window.setTimeout(() => setBreakpointFlash(null), 6500);
    return () => window.clearTimeout(id);
  }, [latestBreakpointHit]);

  // ── Polling ─────────────────────────────────────────────────────────
  const refreshInFlight = useRef(false);
  const refreshPending = useRef(false);

  const doRefresh = useCallback(async () => {
    if (refreshInFlight.current) {
      refreshPending.current = true;
      return;
    }
    refreshInFlight.current = true;
    try {
      let mcpRunning = false;
      let mcpPort: number | null = null;
      try {
        const mcp = await getMcpStatus();
        mcpRunning = mcp.running;
        mcpPort = mcp.port ?? null;
      } catch (mcpErr) {
        console.warn("[Inspector] getMcpStatus failed", mcpErr);
      }

      const snapshot: DebugInspectorStateSnapshot = await getAgentDebugInspectorState();

      const target: InspectorTargetState = {
        gdbRunning: snapshot.target.gdbRunning,
        targetRunning: snapshot.target.targetState === "running",
        pc: snapshot.target.pc ?? null,
        currentFunction: snapshot.target.currentFunction ?? null,
        currentFile: snapshot.target.currentFile ?? null,
        currentLine: snapshot.target.currentLine ?? null,
        stopReason: snapshot.target.stopReason ?? null,
        elfPath: snapshot.target.elfPath ?? null,
      };

      const breakpoints: InspectorBreakpoint[] = snapshot.breakpoints.map((bp) => ({
        id: bp.id,
        type: bp.type,
        enabled: bp.enabled,
        address: bp.address ?? undefined,
        function: bp.function ?? undefined,
        file: bp.file ?? undefined,
        line: bp.line ?? undefined,
        condition: bp.condition ?? undefined,
        hitCount: bp.hitCount,
      }));

      const variables: InspectorVariable[] = snapshot.variables.map((v) => ({
        expression: v.expression,
        value: v.value ?? null,
        error: v.error ?? null,
        lastUpdateMs: v.lastUpdateMs,
      }));

      const timeline: InspectorTimelineEvent[] = snapshot.timeline.map(mapTimelineEntry);

      setState((prev) => {
        if (
          selectedSourceRef.current &&
          target.currentFile &&
          target.currentFile !== prev.target.currentFile
        ) {
          setSelectedSourceLocation(null);
        }
        return {
          mcpRunning,
          mcpPort,
          target,
          breakpoints,
          variables,
          timeline,
          currentSourceLocation: snapshot.currentSourceLocation
            ? {
                file: snapshot.currentSourceLocation.file,
                line: snapshot.currentSourceLocation.line,
                function: snapshot.currentSourceLocation.function ?? null,
                pc: snapshot.currentSourceLocation.pc ?? null,
                updatedAtMs: snapshot.currentSourceLocation.updatedAtMs,
              }
            : null,
          lastRefreshMs: Date.now(),
        };
      });
      setFetchError(null);
    } catch (err) {
      console.warn("[Inspector] refresh failed", err);
      setFetchError(String(err));
    } finally {
      refreshInFlight.current = false;
      // If a refresh was requested while we were busy, run one more
      if (refreshPending.current) {
        refreshPending.current = false;
        setTimeout(() => void doRefresh(), 50);
      }
    }
  }, []);

  const refreshAll = useCallback(() => {
    void doRefresh();
  }, [doRefresh]);

  useEffect(() => { void doRefresh(); }, [doRefresh]);

  // Pause auto-refresh while an action is in progress to avoid stale overwrites
  useEffect(() => {
    if (!autoRefresh || busyAction) return;
    const id = window.setInterval(refreshAll, refreshInterval);
    return () => window.clearInterval(id);
  }, [autoRefresh, refreshInterval, refreshAll, busyAction]);

  // ── Event subscription ──────────────────────────────────────────────
  useEffect(() => {
    let cancelled = false;
    let cleanupFn: (() => void) | null = null;
    // Debounce event-driven refreshes to avoid piling up
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    listen("agent_debug_inspector_state_changed", () => {
      if (cancelled) return;
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        if (!cancelled) refreshAll();
      }, 250);
    })
      .then((unlisten) => {
        if (cancelled) unlisten();
        else cleanupFn = unlisten;
      })
      .catch((err) => {
        console.warn("[Inspector] Failed to subscribe to state-changed event:", err);
      });
    return () => {
      cancelled = true;
      if (debounceTimer) clearTimeout(debounceTimer);
      cleanupFn?.();
    };
  }, [refreshAll]);

  // ── Clear timeline ──────────────────────────────────────────────────
  const handleClearTimeline = useCallback(async () => {
    try {
      await clearAgentDebugInspectorTimeline();
      setState((prev) => ({ ...prev, timeline: [] }));
    } catch (err) {
      console.warn("[Inspector] clear timeline failed", err);
      setFetchError(String(err));
    }
  }, []);

  // ── Window controls ─────────────────────────────────────────────────
  const INSPECTOR_LABEL = "inspector";
  const appWindow = (() => {
    try { return getCurrentWindow(); } catch { return null; }
  })();
  const handleMinimize = useCallback(async () => {
    try { await windowMinimizeLabel(INSPECTOR_LABEL); } catch {
      try { await appWindow?.minimize(); } catch {}
    }
  }, [appWindow]);
  const handleMaximize = useCallback(async () => {
    try { await windowToggleMaximizeLabel(INSPECTOR_LABEL); } catch {
      try { await appWindow?.toggleMaximize(); } catch {}
    }
  }, [appWindow]);
  const handleClose = useCallback(async () => {
    try { await windowCloseLabel(INSPECTOR_LABEL); } catch {
      try { await appWindow?.close(); } catch {}
    }
  }, [appWindow]);

  // ── Debug control handlers ──────────────────────────────────────────
  const debugAction = useCallback(async (action: () => Promise<unknown>, actionLabel: string) => {
    if (busyAction) return;
    setBusyAction(actionLabel);
    setLastActionResult(null);
    try {
      const result = await action();
      const msg = (result as Record<string, unknown>)?.message;
      if (typeof msg === "string") {
        setLastActionResult(msg);
      }
    } catch (err) {
      console.warn("[Inspector] debug action failed", err);
      setLastActionResult(String(err));
    } finally {
      setBusyAction(null);
      // Single delayed refresh — gives backend time to settle
      setTimeout(() => void refreshAll(), 600);
    }
  }, [busyAction, refreshAll]);

  const followTargetAction = useCallback((action: () => Promise<unknown>, actionLabel: string) => {
    setSelectedSourceLocation(null);
    return debugAction(action, actionLabel);
  }, [debugAction]);

  const handleContinue = useCallback(() => followTargetAction(() => inspectorContinueTarget(), "actionContinuing"), [followTargetAction]);
  const handleInterrupt = useCallback(() => followTargetAction(() => inspectorInterruptTarget(), "actionInterrupting"), [followTargetAction]);
  const handleStep = useCallback(() => followTargetAction(() => inspectorStepInto(), "actionStepInto"), [followTargetAction]);
  const handleNext = useCallback(() => followTargetAction(() => inspectorStepOver(), "actionStepOver"), [followTargetAction]);
  const handleStepOut = useCallback(() => followTargetAction(() => inspectorStepOut(), "actionStepOut"), [followTargetAction]);
  const handleResetHalt = useCallback(() => followTargetAction(() => resetHaltTarget(), "actionReseting"), [followTargetAction]);

  // ── Breakpoint toggle from code gutter ──────────────────────────────
  const handleToggleBreakpoint = useCallback(async (file: string, line: number) => {
    // Check if breakpoint already exists at this location
    const existing = state.breakpoints.find(
      (bp) => bp.file && bp.line && pathsMatch(bp.file, file) && bp.line === line
    );
    if (existing) {
      await debugAction(() => inspectorDeleteBreakpoint(existing.id), "actionBreakpoint");
    } else {
      const location = `${file}:${line}`;
      await debugAction(() => inspectorSetBreakpoint(location), "actionBreakpoint");
    }
  }, [state.breakpoints, debugAction]);

  // ── Breakpoint delete from panel ────────────────────────────────────
  const handleDeleteBreakpoint = useCallback(async (id: string) => {
    await debugAction(() => inspectorDeleteBreakpoint(id), "actionBreakpoint");
  }, [debugAction]);

  // ── Variable evaluate / write ───────────────────────────────────────
  const handleEvaluate = useCallback(async (expression: string) => {
    await debugAction(async () => {
      const result = await evaluateExpression({ expression, timeout_ms: 5000 });
      setState((prev) => upsertInspectorVariable(prev, {
        expression,
        value: result.success ? result.value ?? null : null,
        error: result.success ? null : result.error ?? "evaluate failed",
        lastUpdateMs: Date.now(),
      }));
      return result;
    }, "actionEval");
  }, [debugAction]);

  const handleWrite = useCallback(async (expression: string, value: string) => {
    await debugAction(async () => {
      const result = await writeGdbVariable({ expression, value, timeoutMs: 5000 });
      setState((prev) => upsertInspectorVariable(prev, {
        expression,
        value: result.verified ? result.readBackValue ?? null : null,
        error: result.verified ? null : result.error ?? "write verify failed",
        lastUpdateMs: Date.now(),
      }));
      return result;
    }, "actionWrite");
  }, [debugAction]);

  // ── File tree file select ───────────────────────────────────────────
  const handleFileSelect = useCallback((relativePath: string) => {
    // Use sourceRoot + relativePath to construct full path for the code reader
    setSelectedSourceLocation({ file: relativePath, line: 1 });
  }, []);

  const debugButton = (opts: {
    icon: string;
    label: string;
    tip?: string;
    onClick: () => void;
    disabled?: boolean;
    busyKey?: string;
    tone?: "primary" | "danger" | "warning";
  }) => {
    const isBusy = opts.busyKey ? busyAction === opts.busyKey : false;
    return (
      <button
        type="button"
        className={[
          "inspector-debug-icon-btn",
          opts.tone ? `tone-${opts.tone}` : "",
          isBusy ? "is-busy" : "",
        ].filter(Boolean).join(" ")}
        onClick={opts.onClick}
        disabled={opts.disabled}
        title={opts.tip ?? opts.label}
        aria-label={opts.label}
        data-tooltip={opts.tip ?? opts.label}
      >
        <span className="inspector-debug-icon" aria-hidden="true">{opts.icon}</span>
      </button>
    );
  };

  // ── Render ──────────────────────────────────────────────────────────
  return (
    <div className="inspector-shell">
      <InspectorTitleBar
        t={t}
        lang={lang}
        onLangChange={setLang}
        theme={theme}
        onThemeChange={setTheme}
        onMinimize={handleMinimize}
        onMaximize={handleMaximize}
        onClose={handleClose}
      />
      <div className="inspector-info-banner">
        <span className="inspector-info-banner-title">{t.bannerTitle}</span>
        <span className="inspector-info-banner-sep">—</span>
        <span className="inspector-info-banner-desc">{t.bannerDesc}</span>
        {!state.mcpRunning && (
          <span className="inspector-info-banner-chip warn" title={fetchError ?? undefined}>
            {t.mcpError}
          </span>
        )}
        {fetchError && (
          <span className="inspector-info-banner-chip error" title={fetchError}>
            {t.errorFetch}
          </span>
        )}
      </div>
      <InspectorStatusBar
        t={t}
        mcpRunning={state.mcpRunning}
        mcpPort={state.mcpPort}
        gdbRunning={state.target.gdbRunning}
        targetRunning={state.target.targetRunning}
        currentFunction={state.target.currentFunction}
        currentFile={state.target.currentFile}
        currentLine={state.target.currentLine}
        stopReason={state.target.stopReason}
        autoRefresh={autoRefresh}
        refreshInterval={refreshInterval}
        onToggleAutoRefresh={() => setAutoRefresh((v) => !v)}
        onIntervalChange={setRefreshInterval}
        onRefresh={refreshAll}
        lastRefreshMs={state.lastRefreshMs}
        fetchError={fetchError}
      />

      {breakpointFlash && (
        <button
          type="button"
          className="inspector-breakpoint-hit-banner"
          onClick={() => {
            if (breakpointFlash.file && breakpointFlash.line) {
              setSelectedSourceLocation({ file: breakpointFlash.file, line: breakpointFlash.line });
            }
          }}
          title={breakpointFlash.file && breakpointFlash.line ? `${breakpointFlash.file}:${breakpointFlash.line}` : undefined}
        >
          <span className="inspector-breakpoint-hit-dot" />
          <span className="inspector-breakpoint-hit-main">{debugUi.breakpointHit}</span>
          <span className="inspector-breakpoint-hit-title">{breakpointFlash.title}</span>
          {breakpointFlash.file && breakpointFlash.line && (
            <span className="inspector-breakpoint-hit-location">
              {shortPath(breakpointFlash.file)}:{breakpointFlash.line}
            </span>
          )}
          <span className="inspector-breakpoint-hit-open">{debugUi.openLocation}</span>
        </button>
      )}

      {/* ── Debug Controls Bar ── */}
      <div className="inspector-debug-controls">
        <span className="inspector-debug-controls-label">{t.debugControls}:</span>
        <span className="inspector-debug-control-section">{debugUi.runGroup}</span>
        {debugButton({
          icon: "▶",
          label: debugUi.continue,
          onClick: handleContinue,
          disabled: !!busyAction || !state.target.gdbRunning || state.target.targetRunning,
          busyKey: "actionContinuing",
          tone: "primary",
        })}
        {debugButton({
          icon: "⏸",
          label: debugUi.interrupt,
          tip: debugUi.interruptTip,
          onClick: handleInterrupt,
          disabled: !!busyAction || !state.target.gdbRunning,
          busyKey: "actionInterrupting",
          tone: "warning",
        })}
        {debugButton({
          icon: "↻",
          label: debugUi.resetHalt,
          onClick: handleResetHalt,
          disabled: !!busyAction || !state.target.gdbRunning,
          busyKey: "actionReseting",
          tone: "danger",
        })}
        <span className="inspector-debug-control-section">{debugUi.stepGroup}</span>
        {debugButton({
          icon: "↘",
          label: debugUi.stepInto,
          tip: debugUi.stepIntoTip,
          onClick: handleStep,
          disabled: !!busyAction || !state.target.gdbRunning || state.target.targetRunning,
          busyKey: "actionStepInto",
        })}
        {debugButton({
          icon: "↷",
          label: debugUi.stepOver,
          tip: debugUi.stepOverTip,
          onClick: handleNext,
          disabled: !!busyAction || !state.target.gdbRunning || state.target.targetRunning,
          busyKey: "actionStepOver",
        })}
        {debugButton({
          icon: "↗",
          label: debugUi.stepOut,
          tip: debugUi.stepOutTip,
          onClick: handleStepOut,
          disabled: !!busyAction || !state.target.gdbRunning || state.target.targetRunning,
          busyKey: "actionStepOut",
        })}
        <span className="inspector-debug-controls-spacer" />
        {busyAction && (
          <span className="inspector-debug-controls-busy">
            <span className="inspector-debug-controls-spinner" />
            {busyText}
          </span>
        )}
        {!busyAction && lastActionResult && (
          <span className="inspector-debug-controls-result" title={lastActionResult}>
            {lastActionResult}
          </span>
        )}
        {debugButton({
          icon: "⟳",
          label: debugUi.refresh,
          onClick: refreshAll,
          disabled: !!busyAction,
        })}
      </div>

      <div className="inspector-body">
        {/* ── Left Panel ── */}
        <div className="inspector-left">
          <div className="inspector-left-tabs">
            <button
              className={`inspector-left-tab${leftTab === "target" ? " active" : ""}`}
              onClick={() => setLeftTab("target")}
            >
              {t.targetStatus}
            </button>
            <button
              className={`inspector-left-tab${leftTab === "breakpoints" ? " active" : ""}`}
              onClick={() => setLeftTab("breakpoints")}
            >
              {t.breakpoints}
            </button>
            <button
              className={`inspector-left-tab${leftTab === "variables" ? " active" : ""}`}
              onClick={() => setLeftTab("variables")}
            >
              {t.variables}
            </button>
            <button
              className={`inspector-left-tab${leftTab === "files" ? " active" : ""}`}
              onClick={() => setLeftTab("files")}
            >
              {t.fileTree}
            </button>
          </div>
          <div className="inspector-left-content">
            {leftTab === "target" && <TargetStatusPanel t={t} target={state.target} />}
            {leftTab === "breakpoints" && (
              <BreakpointPanel
                t={t}
                breakpoints={state.breakpoints}
                onDeleteBreakpoint={handleDeleteBreakpoint}
              />
            )}
            {leftTab === "variables" && (
              <VariableWatchPanel
                t={t}
                variables={state.variables}
                onEvaluate={handleEvaluate}
                onWrite={handleWrite}
              />
            )}
            {leftTab === "files" && (
              <FileTreePanel
                t={t}
                sourceRoot={sourceRoot}
                onFileSelect={handleFileSelect}
                currentFile={selectedSourceLocation?.file ?? state.target.currentFile}
              />
            )}
          </div>
        </div>

        {/* ── Center: Code Area ── */}
        <div className="inspector-center">
          <div className="inspector-source-root-bar">
            <span className="inspector-source-root-label">{t.sourceRoot}:</span>
            <input
              className="inspector-source-root-input"
              type="text"
              value={sourceRoot}
              onChange={(e) => setSourceRoot(e.target.value)}
              placeholder={t.sourceRootPlaceholder}
              spellCheck={false}
            />
            {sourceRoot && (
              <button
                className="btn-sm btn-secondary inspector-source-root-clear"
                onClick={() => setSourceRoot("")}
                title={t.clearSourceRoot}
              >
                {t.clearSourceRoot}
              </button>
            )}
          </div>
          <CodeReadPanel
            t={t}
            target={state.target}
            sourceRoot={sourceRoot}
            breakpoints={state.breakpoints}
            selectedLocation={selectedSourceLocation}
            onToggleBreakpoint={handleToggleBreakpoint}
          />
        </div>

        {/* ── Right: Timeline ── */}
        <div className="inspector-right">
          <AgentTimelinePanel
            t={t}
            events={state.timeline}
            onClear={handleClearTimeline}
            onEventClick={(evt) => {
              if (evt.file && evt.line) {
                setSelectedSourceLocation({ file: evt.file, line: evt.line });
              }
            }}
          />
        </div>
      </div>
    </div>
  );
}

function normalizePathForMatch(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
}

function pathsMatch(a: string, b: string): boolean {
  const left = normalizePathForMatch(a);
  const right = normalizePathForMatch(b);
  return left === right || left.endsWith(`/${right}`) || right.endsWith(`/${left}`);
}

function shortPath(path: string): string {
  const normalized = path.replace(/\\/g, "/");
  const parts = normalized.split("/").filter(Boolean);
  if (parts.length <= 3) return normalized;
  return parts.slice(-3).join("/");
}

function upsertInspectorVariable(
  state: InspectorState,
  variable: InspectorVariable,
): InspectorState {
  const nextVariables = state.variables.filter((v) => v.expression !== variable.expression);
  return {
    ...state,
    variables: [variable, ...nextVariables].slice(0, 50),
  };
}
