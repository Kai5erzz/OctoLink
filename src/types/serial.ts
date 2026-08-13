// ── Serial / Stream types ────────────────────────────────────────────────────

import type { WatchVariable } from "./gdb";

export type StreamDecoderMode = "raw" | "line_kv" | "json_lines" | "octolink_binary";
export type LogTab = "gdb" | "openocd" | "serial" | "mcp";

export interface SerialPortInfo {
  portName: string;
  portType: string;
  manufacturer?: string | null;
  product?: string | null;
  serialNumber?: string | null;
  vid?: number | null;
  pid?: number | null;
}

export interface SerialStatus {
  open: boolean;
  portName?: string | null;
  baudRate?: number | null;
  rxBytes: number;
  txBytes: number;
  lastError?: string | null;
  message: string;
}

export type SerialExperimentPhase = "idle" | "armed" | "capturing" | "finished" | "aborted" | "failed";
export type SerialExperimentRole = "identification-training" | "independent-validation";
export type SerialExperimentListRole = "training" | "validation";

export interface SerialExperimentStatus {
  phase: SerialExperimentPhase;
  runId?: string | null;
  runDir?: string | null;
  portName?: string | null;
  experimentName?: string | null;
  experimentRole?: SerialExperimentRole | null;
  armedAtMs?: number | null;
  startedAtMs?: number | null;
  finishedAtMs?: number | null;
  abortReason?: string | null;
  receivedChunks: number;
  receivedBytes: number;
  mcuTimestampCount: number;
  firstMcuTimestampMs?: number | null;
  lastMcuTimestampMs?: number | null;
  mcuSequenceCount: number;
  firstMcuSequence?: number | null;
  lastMcuSequence?: number | null;
  droppedSequenceCount: number;
  outOfOrderSequenceCount: number;
  hardwareClosedLoopTested: boolean;
  pcDisconnectIsSafetyControl: boolean;
  lastError?: string | null;
  message: string;
}

export interface SerialExperimentListItem {
  runId: string;
  runDir: string;
  experimentRole: SerialExperimentListRole;
  experimentName?: string | null;
  portName: string;
  status: "finished" | "aborted";
  receivedBytes: number;
  receivedChunks: number;
  mcuTimestampCount: number;
  mcuSequenceCount: number;
  droppedSequenceCount: number;
  outOfOrderSequenceCount: number;
  finishedAtMs: number;
  hardwareClosedLoopTested: boolean;
}

export interface SerialRxEvent {
  portName: string;
  bytes: number[];
  textLossy: string;
  timestampMs: number;
}

export interface SerialTerminalLine {
  id: string;
  t: number;
  direction: "rx" | "tx" | "system";
  text: string;
  hex: string;
  bytes: number[];
}

export interface StreamVariable {
  key: string;
  varId?: number;
  name: string;
  displayName?: string;
  valueType: WatchVariable["value_type"];
  source: "serial";
  unit?: string;
  shape?: number[];
  lastRaw?: string | null;
  lastValue?: number | string | number[] | null;
  lastDisplayValue?: string;
  lastUpdateMs?: number | null;
  sampleCount: number;
  stale?: boolean;
  hz?: number;
}

export interface DecoderMetrics {
  framesOk: number;
  crcError: number;
  invalidHeader: number;
  invalidLength: number;
  resyncDropBytes: number;
  decodeBufferLen: number;
  lastCrcLogMs: number;
  crcErrorSinceLastLog: number;
}

export interface StreamSamplePoint {
  t: number;
  value: number;
  raw: string;
  source: "serial";
}
