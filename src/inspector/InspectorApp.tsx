import { useState, useEffect, useCallback, useRef } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import {
  getAgentDebugInspectorState,
  clearAgentDebugInspectorTimeline,
  getMcpStatus,
  windowMinimizeLabel,
  windowToggleMaximizeLabel,
  windowCloseLabel,
  type DebugInspectorStateSnapshot,
  type InspectorTimelineEntry,
  type InspectorSourceReadResult,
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

/** Lightweight i18n dictionary — all strings are plain ASCII/UTF-8 safe */
const I18N = {
  zh: {
    title: "OctoLink Agent 调试窗口",
    targetStatus: "目标状态",
    breakpoints: "断点",
    variables: "变量监视",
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
    breakpointSet: "设置断点",
    breakpointDelete: "删除断点",
    breakpointHit: "命中断点",
    evalAction: "求值",
    memoryRead: "读内存",
    variableWrite: "写变量",
    error: "错误",
    info: "信息",
  },
  en: {
    title: "OctoLink Agent Debug Inspector",
    targetStatus: "Target Status",
    breakpoints: "Breakpoints",
    variables: "Variable Watch",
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
    breakpointSet: "Breakpoint Set",
    breakpointDelete: "Breakpoint Delete",
    breakpointHit: "Breakpoint Hit",
    evalAction: "Eval",
    memoryRead: "Memory Read",
    variableWrite: "Variable Write",
    error: "Error",
    info: "Info",
  },
} as const;

type Lang = keyof typeof I18N;

// ── Backend → Frontend type mapping ───────────────────────────────────────

/** Map backend timeline event type to frontend InspectorEventType */
function mapEventType(
  backendType: string,
): "mcp_tool_call" | "target_continue" | "target_interrupt" | "target_step" | "target_reset" | "breakpoint_set" | "breakpoint_hit" | "breakpoint_delete" | "expression_eval" | "memory_read" | "variable_write" | "error" | "info" {
  switch (backendType) {
    case "breakpoint_set":
      return "breakpoint_set";
    case "breakpoint_delete":
      return "breakpoint_delete";
    case "breakpoint_hit":
      return "breakpoint_hit";
    case "target_continue":
      return "target_continue";
    case "target_interrupt":
      return "target_interrupt";
    case "target_step":
      return "target_step";
    case "target_reset":
      return "target_reset";
    case "expression_eval":
      return "expression_eval";
    case "memory_read":
      return "memory_read";
    case "variable_write":
      return "variable_write";
    case "error":
      return "error";
    case "info":
      return "info";
    case "breakpoint_list":
    case "mcp_tool_call":
    default:
      return "mcp_tool_call";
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
  // ── Theme (shared with main window via localStorage) ──────────────────────
  const [theme, setTheme] = useState<"light" | "dark">(() => {
    const saved = localStorage.getItem("octolink.appTheme");
    return saved === "dark" ? "dark" : "light";
  });
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.body.dataset.theme = theme;
  }, [theme]);

  // Listen for theme changes from main window via storage event
  useEffect(() => {
    const handler = (e: StorageEvent) => {
      if (e.key === "octolink.appTheme") {
        setTheme(e.newValue === "dark" ? "dark" : "light");
      }
    };
    window.addEventListener("storage", handler);
    return () => window.removeEventListener("storage", handler);
  }, []);

  // ── Language ──────────────────────────────────────────────────────────────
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

  // ── Inspector State ──────────────────────────────────────────────────────
  const [state, setState] = useState<InspectorState>({
    mcpRunning: false,
    mcpPort: null,
    target: {
      gdbRunning: false,
      targetRunning: false,
    },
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
  const [leftTab, setLeftTab] = useState<"target" | "breakpoints" | "variables">("target");
  const [fetchError, setFetchError] = useState<string | null>(null);

  // ── Source Root (persisted in localStorage) ─────────────────────────────
  const [sourceRoot, setSourceRoot] = useState<string>(() => {
    return localStorage.getItem("octolink.inspector.sourceRoot") ?? "";
  });
  useEffect(() => {
    localStorage.setItem("octolink.inspector.sourceRoot", sourceRoot);
  }, [sourceRoot]);

  // ── Selected source location (from timeline click) ───────────────────────
  const [selectedSourceLocation, setSelectedSourceLocation] = useState<{
    file: string;
    line: number;
  } | null>(null);
  const selectedSourceRef = useRef(selectedSourceLocation);
  selectedSourceRef.current = selectedSourceLocation;

  // ── Polling: fetch from backend ──────────────────────────────────────────
  const refreshAll = useCallback(async () => {
    try {
      // Fetch MCP status (lightweight, for status bar) — may fail if MCP not running
      let mcpRunning = false;
      let mcpPort: number | null = null;
      try {
        const mcp = await getMcpStatus();
        mcpRunning = mcp.running;
        mcpPort = mcp.port ?? null;
      } catch (mcpErr) {
        console.warn("[Inspector] getMcpStatus failed", mcpErr);
      }

      // Fetch full inspector state from backend
      const snapshot: DebugInspectorStateSnapshot =
        await getAgentDebugInspectorState();

      // Map target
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

      // Map breakpoints
      const breakpoints: InspectorBreakpoint[] = snapshot.breakpoints.map(
        (bp) => ({
          id: bp.id,
          type: bp.type,
          enabled: bp.enabled,
          address: bp.address ?? undefined,
          function: bp.function ?? undefined,
          file: bp.file ?? undefined,
          line: bp.line ?? undefined,
          condition: bp.condition ?? undefined,
          hitCount: bp.hitCount,
        }),
      );

      // Map variables
      const variables: InspectorVariable[] = snapshot.variables.map((v) => ({
        expression: v.expression,
        value: v.value ?? null,
        error: v.error ?? null,
        lastUpdateMs: v.lastUpdateMs,
      }));

      // Map timeline (backend returns newest-first)
      const timeline: InspectorTimelineEvent[] =
        snapshot.timeline.map(mapTimelineEntry);

      setState((prev) => {
        // Clear selected location when the target file changes (step/interrupt)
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
    }
  }, []);

  useEffect(() => {
    // Initial refresh: fire-and-forget, errors are caught inside refreshAll
    void refreshAll();
  }, [refreshAll]);

  useEffect(() => {
    if (!autoRefresh) return;
    const id = window.setInterval(refreshAll, refreshInterval);
    return () => window.clearInterval(id);
  }, [autoRefresh, refreshInterval, refreshAll]);

  // ── Event subscription: listen for state-changed events from backend ─────
  useEffect(() => {
    let cancelled = false;
    let cleanupFn: (() => void) | null = null;

    listen("agent_debug_inspector_state_changed", () => {
      if (!cancelled) refreshAll();
    })
      .then((unlisten) => {
        if (cancelled) {
          unlisten();
        } else {
          cleanupFn = unlisten;
        }
      })
      .catch((err) => {
        console.warn("[Inspector] Failed to subscribe to state-changed event:", err);
      });

    return () => {
      cancelled = true;
      cleanupFn?.();
    };
  }, [refreshAll]);

  // ── Clear timeline ───────────────────────────────────────────────────────
  const handleClearTimeline = useCallback(async () => {
    try {
      await clearAgentDebugInspectorTimeline();
      setState((prev) => ({ ...prev, timeline: [] }));
    } catch (err) {
      console.warn("[Inspector] clear timeline failed", err);
      setFetchError(String(err));
    }
  }, []);

  // ── Window controls (Rust command first, JS API fallback) ──────────────
  const INSPECTOR_LABEL = "inspector";

  const appWindow = (() => {
    try {
      return getCurrentWindow();
    } catch {
      return null;
    }
  })();

  const handleMinimize = useCallback(async () => {
    try {
      await windowMinimizeLabel(INSPECTOR_LABEL);
    } catch {
      try { await appWindow?.minimize(); } catch {}
    }
  }, [appWindow]);

  const handleMaximize = useCallback(async () => {
    try {
      await windowToggleMaximizeLabel(INSPECTOR_LABEL);
    } catch {
      try { await appWindow?.toggleMaximize(); } catch {}
    }
  }, [appWindow]);

  const handleClose = useCallback(async () => {
    try {
      await windowCloseLabel(INSPECTOR_LABEL);
    } catch {
      try { await appWindow?.close(); } catch {}
    }
  }, [appWindow]);

  // ── Render ───────────────────────────────────────────────────────────────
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
      {/* Info banner — always visible, not intrusive */}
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
          </div>
          <div className="inspector-left-content">
            {leftTab === "target" && <TargetStatusPanel t={t} target={state.target} />}
            {leftTab === "breakpoints" && <BreakpointPanel t={t} breakpoints={state.breakpoints} />}
            {leftTab === "variables" && <VariableWatchPanel t={t} variables={state.variables} />}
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
