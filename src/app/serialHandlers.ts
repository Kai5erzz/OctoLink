/**
 * Pure helpers for serial/terminal operations.
 * No React state, no refs, no side effects — only data transformation and I/O.
 */
import { save } from "@tauri-apps/plugin-dialog";
import { writeTextFile } from "./tauriApi";
import type { SerialTerminalLine, StreamVariable, StreamSamplePoint } from "../types/serial";
import type { WatchVariable } from "../types/gdb";
import { formatStreamDisplayValue } from "./serialDecoders";

// ── Serial TX byte encoding ────────────────────────────────────────────────

export function buildSerialTxBytes(
  text: string,
  mode: "text" | "hex",
  newline: "none" | "lf" | "crlf",
): Uint8Array {
  if (mode === "hex") {
    const hex = text.replace(/0x/gi, "").replace(/\s+/g, " ").trim();
    const bytes = hex
      .split(" ")
      .filter((s) => s.length > 0)
      .map((s) => parseInt(s, 16))
      .filter((n) => !isNaN(n));
    return new Uint8Array(bytes);
  }
  const withNewline =
    newline === "lf"
      ? text + "\n"
      : newline === "crlf"
        ? text + "\r\n"
        : text;
  return new TextEncoder().encode(withNewline);
}

// ── Terminal line factory ──────────────────────────────────────────────────

export function createTerminalLine(
  direction: "rx" | "tx" | "system",
  text: string,
  hex: string,
  bytes: number[],
  id: string,
  t: number,
): SerialTerminalLine {
  return { id, t, direction, text, hex, bytes };
}

// ── Copy terminal lines to clipboard ───────────────────────────────────────

export function copySerialTerminalText(lines: SerialTerminalLine[]): string {
  return lines
    .map((l) => `[${l.direction.toUpperCase()}] ${l.text}`)
    .join("\n");
}

// ── Save terminal lines to file ────────────────────────────────────────────

export async function saveSerialTerminalText(
  lines: SerialTerminalLine[],
): Promise<string | null> {
  const text = lines
    .map(
      (l) =>
        `[${new Date(l.t).toISOString()}] [${l.direction.toUpperCase()}] ${l.text}\t${l.hex}`,
    )
    .join("\n");
  const path = (await save({
    title: "Save Terminal Log",
    defaultPath: `serial_${new Date().toISOString().slice(0, 10)}.log`,
    filters: [{ name: "Log", extensions: ["log", "txt"] }],
  })) as string | null;
  if (path) {
    await writeTextFile(path, text);
  }
  return path;
}

// ── Build demo serial RX events ────────────────────────────────────────────

export interface DemoSerialEvent {
  portName: string;
  bytes: number[];
  textLossy: string;
  timestampMs: number;
}

export function buildDemoSerialEvents(): DemoSerialEvent[] {
  const demos = [
    "yaw=12.34",
    "roll=-1.23",
    "pitch=0.05",
    "uwTick=1234567",
    '{"id":1,"name":"yaw","type":"float","value":12.34}',
    '{"id":2,"name":"roll","type":"float","value":-1.23}',
  ];
  const now = Date.now();
  return demos.map((demo, i) => ({
    portName: "demo",
    bytes: Array.from(new TextEncoder().encode(demo + "\r\n")),
    textLossy: demo + "\r\n",
    timestampMs: now + i,
  }));
}

// ── Stream value lookup (binding resolver) ─────────────────────────────────

export interface StreamBindingResult {
  found: boolean;
  valueRaw: string | null;
  numericValue: number | null;
  arrayValue?: number[] | null;
  displayValue?: string;
  valueType?: StreamVariable["valueType"];
  status: "ok" | "missing" | "stale" | "error" | "no_data";
  lastUpdateMs?: number | null;
  sourceName?: string;
  shape?: number[];
}

export interface DefaultStreamBinding {
  displayName?: string;
  unit?: string;
}

export function defaultStreamBindingForKey(key: string): DefaultStreamBinding {
  const bindings: Record<string, DefaultStreamBinding> = {
    // mini_gimbal (OctoLite demo), streams 210..222
    "stream:210": { displayName: "mini_gimbal_clock_ms", unit: "ms" },
    "stream:211": { displayName: "mini_gimbal_state" },
    "stream:212": { displayName: "mini_gimbal_imu_roll", unit: "deg" },
    "stream:213": { displayName: "mini_gimbal_imu_pitch", unit: "deg" },
    "stream:214": { displayName: "mini_gimbal_imu_yaw", unit: "deg" },
    "stream:215": { displayName: "mini_gimbal_pitch_error_deg", unit: "deg" },
    "stream:216": { displayName: "mini_gimbal_yaw_error_deg", unit: "deg" },
    "stream:217": { displayName: "mini_gimbal_pitch_cmd_rad_s", unit: "rad/s" },
    "stream:218": { displayName: "mini_gimbal_yaw_cmd_rad_s", unit: "rad/s" },
    "stream:219": { displayName: "mini_gimbal_pitch_cmd_rpm", unit: "rpm" },
    "stream:220": { displayName: "mini_gimbal_yaw_cmd_rpm", unit: "rpm" },
    "stream:221": { displayName: "mini_gimbal_imu_rx_count" },
    "stream:222": { displayName: "mini_gimbal_last_status" },
    // test_jc_driver, streams 230..248
    "stream:230": { displayName: "test_jc_driver_state" },
    "stream:231": { displayName: "test_jc_driver_active_motor_id" },
    "stream:232": { displayName: "test_jc_driver_active_model" },
    "stream:233": { displayName: "test_jc_driver_active_role" },
    "stream:234": { displayName: "test_jc_driver_step_index" },
    "stream:235": { displayName: "test_jc_driver_commanded_torque_nm", unit: "Nm" },
    "stream:236": { displayName: "test_jc_driver_commanded_speed_rpm", unit: "rpm" },
    "stream:237": { displayName: "test_jc_driver_commanded_position_deg", unit: "deg" },
    "stream:238": { displayName: "test_jc_driver_voltage_v", unit: "V" },
    "stream:239": { displayName: "test_jc_driver_bus_current_a", unit: "A" },
    "stream:240": { displayName: "test_jc_driver_speed_feedback_rpm", unit: "rpm" },
    "stream:241": { displayName: "test_jc_driver_position_feedback_deg", unit: "deg" },
    "stream:242": { displayName: "test_jc_driver_drv_temp_c", unit: "C" },
    "stream:243": { displayName: "test_jc_driver_mot_temp_c", unit: "C" },
    "stream:244": { displayName: "test_jc_driver_error_code" },
    "stream:245": { displayName: "test_jc_driver_tx_count" },
    "stream:246": { displayName: "test_jc_driver_rx_count" },
    "stream:247": { displayName: "test_jc_driver_timeout_count" },
    "stream:248": { displayName: "test_jc_driver_last_status" },
  };
  return bindings[key] ?? {};
}

function streamVarIdFromKey(key: string): number | undefined {
  const m = /^stream:(\d+)$/.exec(key);
  if (!m) return undefined;
  const id = Number(m[1]);
  return Number.isFinite(id) ? id : undefined;
}

function normalizeStreamLookupName(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[\s.\-:/\\]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "");
}

function resolveStreamVariable(
  expression: string,
  streamLatest: Record<string, StreamVariable>,
): StreamVariable | undefined {
  const direct = streamLatest[expression];
  if (direct) return direct;
  const wanted = normalizeStreamLookupName(expression);
  if (!wanted) return undefined;
  return Object.values(streamLatest).find((sv) => {
    const aliases = [
      sv.key,
      sv.name,
      sv.displayName,
      defaultStreamBindingForKey(sv.key).displayName,
    ].filter((v): v is string => typeof v === "string" && v.length > 0);
    return aliases.some((alias) => normalizeStreamLookupName(alias) === wanted);
  });
}

export function getStreamValueByExpression(
  expression: string,
  streamLatest: Record<string, StreamVariable>,
): StreamBindingResult {
  const sv = resolveStreamVariable(expression, streamLatest);
  if (!sv)
    return { found: false, valueRaw: null, numericValue: null, status: "missing" };
  const displayValue =
    sv.lastDisplayValue ?? formatStreamDisplayValue(sv.lastValue);
  const sourceName = sv.displayName ?? sv.name;
  if (sv.stale) {
    const num = typeof sv.lastValue === "number" ? sv.lastValue : null;
    const arr = Array.isArray(sv.lastValue) ? sv.lastValue : undefined;
    return {
      found: true,
      valueRaw: displayValue,
      numericValue: num,
      arrayValue: arr,
      displayValue,
      valueType: sv.valueType,
      status: "stale",
      lastUpdateMs: sv.lastUpdateMs,
      sourceName,
      shape: sv.shape,
    };
  }
  if (typeof sv.lastValue === "number") {
    return {
      found: true,
      valueRaw: displayValue,
      numericValue: sv.lastValue,
      displayValue,
      valueType: sv.valueType,
      status: "ok",
      lastUpdateMs: sv.lastUpdateMs,
      sourceName,
      shape: sv.shape,
    };
  }
  if (Array.isArray(sv.lastValue)) {
    const first =
      sv.lastValue.length > 0 && typeof sv.lastValue[0] === "number"
        ? sv.lastValue[0]
        : null;
    return {
      found: true,
      valueRaw: displayValue,
      numericValue: first,
      arrayValue: sv.lastValue,
      displayValue,
      valueType: sv.valueType,
      status: "ok",
      lastUpdateMs: sv.lastUpdateMs,
      sourceName,
      shape: sv.shape,
    };
  }
  return {
    found: true,
    valueRaw: displayValue,
    numericValue: null,
    displayValue,
    valueType: sv.valueType,
    status: sv.lastValue != null ? "ok" : "no_data",
    lastUpdateMs: sv.lastUpdateMs,
    sourceName,
    shape: sv.shape,
  };
}

// ── Stream variable update helpers ────────────────────────────────────────

/**
 * Compute lastValue from an incoming decoded value.
 * Numbers → number, arrays → array, everything else → raw string.
 */
export function computeStreamLastValue(
  value: unknown,
  raw: string,
): number | string | number[] | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (Array.isArray(value)) return value;
  return raw;
}

export interface StreamHistoryPatch {
  key: string;
  point: StreamSamplePoint;
}

/**
 * Pure computation: given a decoded value, return the history sample points
 * that should be pushed (scalar + per-element for arrays).
 * Returns an empty array for non-numeric values.
 */
export function buildStreamHistoryPatches(
  key: string,
  value: unknown,
  raw: string,
  now: number,
): StreamHistoryPatch[] {
  if (typeof value === "number" && Number.isFinite(value)) {
    return [{ key, point: { t: now, value, raw, source: "serial" } }];
  }
  if (Array.isArray(value)) {
    const patches: StreamHistoryPatch[] = [];
    for (let i = 0; i < value.length; i++) {
      if (typeof value[i] === "number") {
        patches.push({ key: `${key}[${i}]`, point: { t: now, value: value[i], raw: `${raw}[${i}]`, source: "serial" } });
      }
    }
    const firstNumber = value.find((x) => typeof x === "number" && Number.isFinite(x)) as number | undefined;
    if (firstNumber !== undefined) {
      patches.push({ key, point: { t: now, value: firstNumber, raw, source: "serial" } });
    }
    return patches;
  }
  return [];
}

/**
 * Pure Hz estimation from a sorted array of timestamps (ms).
 * Uses up to the last 20 timestamps.
 */
export function estimateStreamHz(timestamps: number[]): number {
  if (timestamps.length < 2) return 0;
  const span = timestamps[timestamps.length - 1] - timestamps[0];
  if (span <= 0) return 0;
  return Math.round(((timestamps.length - 1) * 1000) / span);
}

/**
 * Pure construction of the next StreamVariable after a sample arrives.
 * Does NOT mutate any ref — caller is responsible for assignment.
 */
export function buildNextStreamVariable(
  existing: StreamVariable | undefined,
  key: string,
  name: string,
  valueType: WatchVariable["value_type"],
  lastValue: number | string | number[] | null,
  raw: string,
  hz: number,
  sampleCount: number,
  now: number,
  shape?: number[],
): StreamVariable {
  const defaults = defaultStreamBindingForKey(key);
  return {
    key,
    name: existing?.name ?? name,
    displayName: existing?.displayName ?? defaults.displayName ?? name,
    varId: existing?.varId ?? streamVarIdFromKey(key),
    valueType: valueType || existing?.valueType || "float",
    source: "serial",
    unit: existing?.unit ?? defaults.unit,
    shape: shape ?? existing?.shape,
    lastRaw: raw,
    lastValue,
    lastDisplayValue: formatStreamDisplayValue(lastValue),
    lastUpdateMs: now,
    sampleCount,
    hz,
  };
}

/**
 * Pure: build a metadata-only copy of stream variables with values cleared.
 * Used by clearStreamData({ keepMetadata: true }).
 */
export function buildClearedStreamMetadata(
  streamLatest: Record<string, StreamVariable>,
): Record<string, StreamVariable> {
  const metadataOnly: Record<string, StreamVariable> = {};
  for (const sv of Object.values(streamLatest)) {
    metadataOnly[sv.key] = {
      ...sv,
      lastRaw: null,
      lastValue: null,
      lastDisplayValue: "—",
      lastUpdateMs: null,
      sampleCount: 0,
      stale: true,
    };
  }
  return metadataOnly;
}
