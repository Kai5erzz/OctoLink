// ── Workspace / Profile / Toast types ────────────────────────────────────────

import type { DashboardCanvas } from "./dashboard";
import type { WatchVariable, WatchMode } from "./gdb";
import type { PlotXMode, PlotYScaleMode } from "./plot";
import type { StreamDecoderMode } from "./serial";
import type { GdbExpandExpressionResult, GdbTypeInfo, GdbVariableSymbol } from "./symbols";

export interface WorkspaceSymbolsState {
  elfPath?: string;
  parserVersion?: number;
  loadSource?: "none" | "cache" | "offline-gdb" | "offline-gdb+nm" | "runtime-gdb" | "fallback-runtime" | "nm-fallback" | "error" | "workspace";
  loadMessage?: string;
  cacheStats?: { variables: number; typeInfo: number; expanded: number };

  variables?: GdbVariableSymbol[];
  sourceFiles?: string[];
  typeInfoByExpression?: Record<string, GdbTypeInfo>;
  expandedByExpression?: Record<string, GdbExpandExpressionResult>;

  ui?: {
    selectedSourceFile?: string;
    variableSearch?: string;
    expandedVariableIds?: Record<string, boolean>;
    selectedVariableNodeId?: string | null;
    collapsedVariableFileGroups?: Record<string, boolean>;
    collapsedSourceDirs?: Record<string, boolean>;
    symbolSearch?: string;
    includeFunctions?: boolean;
    symbolTypeFilter?: "all" | "variables" | "functions";
  };

  recent?: {
    recentWatchExpressions?: string[];
    recentAddedExpressions?: string[];
  };
}

export interface OctoLinkWorkspace {
  kind: "octolink.workspace";
  schemaVersion: 1;
  name: string;
  createdAt: string;
  updatedAt: string;
  paths: {
    elfPath: string;
    gdbExePath: string;
    toolchainBinDir: string;
    openocdExePath: string;
    openocdScriptsDir: string;
  };
  openocd: {
    mode: string;
    cfgFile: string;
    interfaceCfg: string;
    targetCfg: string;
    adapterSpeed: string;
    extraCommands: string;
    disableTelnetTcl: boolean;
    deviceProfile: string;
  };
  watch: {
    mode: string;
    intervalMs: number;
    variables: Array<{
      expression: string;
      valueType: string;
      enabled: boolean;
      plotVisible: boolean;
      color?: string;
      lineWidth?: number;
      yMode?: string;
      yMin?: number;
      yMax?: number;
      yScale?: number;
    }>;
  };
  plot: {
    windowSec: number;
    yZoom: number;
    autoScaleY: boolean;
    yScaleMode: string;
    xMode: string;
    xZoom?: number;
    xPan?: number;
  };
  dashboard: DashboardCanvas;
  stream?: {
    serial: {
      portName: string;
      baudRate: number;
      dataBits: number;
      stopBits: number;
      parity: string;
      flowControl: string;
      decoderMode: StreamDecoderMode;
      terminalViewMode?: "text" | "hex" | "mixed";
      appendNewline?: "none" | "lf" | "crlf";
    };
    variables: Array<{
      key: string;
      varId?: number;
      name: string;
      displayName?: string;
      valueType: WatchVariable["value_type"];
      unit?: string;
      shape?: number[];
    }>;
  };
  symbols?: WorkspaceSymbolsState;
  ui: {
    language: "zh" | "en";
    showLogs: boolean;
    logTab: string;
    activeLeftTab?: string;
    dashboardMode?: string;
    leftPanelWidth?: number;
    rightPanelWidth?: number;
    consoleHeight?: number;
  };
}

// ── Toast system types ───────────────────────────────────────────────────────

export interface AppToast {
  id: string;
  type: "info" | "success" | "warning" | "error";
  title: string;
  message?: string;
  createdAt: number;
  timeoutMs?: number;
}

// ── Profile System ──────────────────────────────────────────────────────────

export interface OctoLinkProfile {
  schemaVersion: 1;
  name: string;
  createdAt: string;
  updatedAt: string;
  paths: {
    elfPath: string;
    gdbExePath: string;
    toolchainBinDir: string;
  };
  openocd: {
    mode: "custom" | "split";
    executablePath: string;
    scriptsDir: string;
    cfgFile: string;
    interfaceCfg: string;
    targetCfg: string;
    adapterSpeed: string;
    extraCommands: string;
    disableTelnetTcl: boolean;
    deviceProfile: string;
  };
  watch: {
    mode: WatchMode;
    intervalMs: number;
    variables: Array<{
      expression: string;
      valueType: WatchVariable["value_type"];
      plotVisible: boolean;
      color?: string;
      lineWidth?: number;
      yMode?: "auto" | "manual";
      yMin?: number;
      yMax?: number;
      yScale?: number;
    }>;
  };
  plot: {
    windowSec: number;
    yZoom: number;
    autoScaleY: boolean;
    yScaleMode: PlotYScaleMode;
    xMode: PlotXMode;
    xZoom?: number;
    xPan?: number; // kept for backward compat, not shown in UI
  };
  ui: {
    language: "zh" | "en";
    showLogs: boolean;
    logTab: "gdb" | "openocd";
  };
}

export interface RecentProfile {
  path: string;
  name: string;
  updatedAt: string;
}
