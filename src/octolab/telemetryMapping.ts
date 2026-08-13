import type { StreamSamplePoint, StreamVariable } from "../types/serial";
import type { PhysicsModelId } from "./physics/types";

export type TelemetryVisualModelId = PhysicsModelId | "custom-mechanism";
export type VisualStateRole =
  | "position" | "velocity"
  | "angle1" | "rate1"
  | "angle2" | "rate2"
  | "angle3" | "rate3"
  | "angle4" | "rate4"
  | "reference" | "control";

export interface TelemetrySamplePoint {
  t: number;
  value: number;
  raw: string;
  source: "serial" | "offline";
}

export interface TelemetryChannel {
  key: string;
  varId?: number;
  name: string;
  label: string;
  unit?: string;
  latest: number | null;
  history: readonly TelemetrySamplePoint[];
}

export type TelemetryBindings = Partial<Record<VisualStateRole, string>>;
export interface TelemetryTransform { scale: number; offset: number; }
export type TelemetryTransforms = Partial<Record<VisualStateRole, TelemetryTransform>>;

export interface VisualFrame {
  timeMs: number;
  state: readonly number[];
  mappedRoles: readonly VisualStateRole[];
  reference: number | null;
  control: number | null;
}

const ROLE_INDEX: Record<TelemetryVisualModelId, Partial<Record<VisualStateRole, number>>> = {
  "spring-mass-damper": { position: 0, velocity: 1 },
  "single-inverted-pendulum-cart": { position: 0, velocity: 1, angle1: 2, rate1: 3 },
  "double-inverted-pendulum-cart": { position: 0, velocity: 1, angle1: 2, rate1: 3, angle2: 4, rate2: 5 },
  "two-link-manipulator": { angle1: 0, rate1: 1, angle2: 2, rate2: 3 },
  "custom-mechanism": { position: 0, velocity: 1, angle1: 2, rate1: 3, angle2: 4, rate2: 5, angle3: 6, rate3: 7, angle4: 8, rate4: 9 },
};

const STATE_LENGTH: Record<TelemetryVisualModelId, number> = {
  "spring-mass-damper": 2,
  "single-inverted-pendulum-cart": 4,
  "double-inverted-pendulum-cart": 6,
  "two-link-manipulator": 4,
  "custom-mechanism": 10,
};

const JC4310_ROLE_IDS: Partial<Record<VisualStateRole, readonly number[]>> = {
  angle1: [1271, 1209],
  rate1: [1272],
  reference: [1277],
  control: [1215, 1279],
};

const ROLE_PATTERNS: Record<VisualStateRole, readonly RegExp[]> = {
  position: [/position/i, /displacement/i, /\bpos\b/i, /位置/, /位移/],
  velocity: [/velocity/i, /speed/i, /\bvel\b/i, /速度/],
  angle1: [/angle.?1/i, /joint.?1/i, /theta.?1/i, /角度.?1/, /关节.?1/, /angle/i, /角度/],
  rate1: [/rate.?1/i, /angular.?velocity.?1/i, /omega.?1/i, /角速度.?1/, /rate/i, /角速度/],
  angle2: [/angle.?2/i, /joint.?2/i, /theta.?2/i, /角度.?2/, /关节.?2/],
  rate2: [/rate.?2/i, /angular.?velocity.?2/i, /omega.?2/i, /角速度.?2/],
  angle3: [/angle.?3/i, /joint.?3/i, /theta.?3/i, /角度.?3/, /关节.?3/],
  rate3: [/rate.?3/i, /angular.?velocity.?3/i, /omega.?3/i, /角速度.?3/],
  angle4: [/angle.?4/i, /joint.?4/i, /theta.?4/i, /角度.?4/, /关节.?4/],
  rate4: [/rate.?4/i, /angular.?velocity.?4/i, /omega.?4/i, /角速度.?4/],
  reference: [/reference/i, /setpoint/i, /target/i, /目标/, /给定/],
  control: [/control/i, /torque/i, /command/i, /output/i, /力矩/, /控制量/, /输出/],
};

function numericLatest(variable: StreamVariable): number | null {
  return typeof variable.lastValue === "number" && Number.isFinite(variable.lastValue) ? variable.lastValue : null;
}

export function buildTelemetryChannels(
  variables: Readonly<Record<string, StreamVariable>>,
  history: Readonly<Record<string, readonly StreamSamplePoint[]>>,
): TelemetryChannel[] {
  return Object.values(variables)
    .map((variable) => ({
      key: variable.key,
      ...(typeof variable.varId === "number" ? { varId: variable.varId } : {}),
      name: variable.name,
      label: variable.displayName?.trim() || variable.name || variable.key,
      ...(variable.unit ? { unit: variable.unit } : {}),
      latest: numericLatest(variable),
      history: history[variable.key] ?? [],
    }))
    .filter((channel) => channel.latest !== null || channel.history.length > 0)
    .sort((left, right) => (left.varId ?? Number.MAX_SAFE_INTEGER) - (right.varId ?? Number.MAX_SAFE_INTEGER) || left.label.localeCompare(right.label));
}

export function rolesForModel(modelId: TelemetryVisualModelId): VisualStateRole[] {
  return Object.keys(ROLE_INDEX[modelId]) as VisualStateRole[];
}

export function stateLengthForModel(modelId: TelemetryVisualModelId): number {
  return STATE_LENGTH[modelId];
}

export function stateIndexForRole(modelId: TelemetryVisualModelId, role: VisualStateRole): number | undefined {
  return ROLE_INDEX[modelId][role];
}

function scoreChannel(role: VisualStateRole, channel: TelemetryChannel): number {
  let score = 0;
  const ids = JC4310_ROLE_IDS[role] ?? [];
  const idIndex = channel.varId === undefined ? -1 : ids.indexOf(channel.varId);
  if (idIndex >= 0) score += 100 - idIndex * 5;
  const text = `${channel.label} ${channel.name} ${channel.key}`;
  ROLE_PATTERNS[role].forEach((pattern, index) => { if (pattern.test(text)) score += 45 - index * 2; });
  if (channel.history.length > 1) score += 8;
  if (channel.latest !== null) score += 3;
  return score;
}

export function suggestTelemetryBindings(
  modelId: TelemetryVisualModelId,
  channels: readonly TelemetryChannel[],
  requestedRoles: readonly VisualStateRole[] = rolesForModel(modelId),
): TelemetryBindings {
  const result: TelemetryBindings = {};
  const used = new Set<string>();
  for (const role of [...requestedRoles, "reference", "control"] as VisualStateRole[]) {
    const ranked = channels
      .filter((channel) => !used.has(channel.key))
      .map((channel) => ({ channel, score: scoreChannel(role, channel) }))
      .sort((left, right) => right.score - left.score);
    if ((ranked[0]?.score ?? 0) > 30) {
      result[role] = ranked[0].channel.key;
      used.add(ranked[0].channel.key);
    }
  }
  return result;
}

function conversionScale(role: VisualStateRole, channel: TelemetryChannel): number {
  if (role === "position") {
    const unit = channel.unit?.trim().toLowerCase() ?? "";
    if (unit === "mm") return 0.001;
    if (unit === "cm") return 0.01;
    return 1;
  }
  if (!(role.startsWith("angle") || role.startsWith("rate"))) return 1;
  const unit = channel.unit?.toLowerCase() ?? "";
  const text = `${channel.label} ${channel.name}`.toLowerCase();
  const knownDegrees = channel.varId !== undefined && [1209, 1271, 1272, 1277, 1278].includes(channel.varId);
  return knownDegrees || unit.includes("deg") || unit.includes("dps") || text.includes("degree") ? Math.PI / 180 : 1;
}

function channelValue(channel: TelemetryChannel, role: VisualStateRole, timeMs?: number, transform?: TelemetryTransform): number | null {
  const raw = timeMs === undefined ? channel.latest : interpolate(channel.history, timeMs);
  if (raw === null) return null;
  const converted = raw * conversionScale(role, channel);
  return converted * (transform?.scale ?? 1) + (transform?.offset ?? 0);
}

function interpolate(points: readonly TelemetrySamplePoint[], timeMs: number): number | null {
  if (points.length === 0) return null;
  if (timeMs <= points[0].t) return points[0].value;
  if (timeMs >= points[points.length - 1].t) return points[points.length - 1].value;
  let low = 0;
  let high = points.length - 1;
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (points[middle].t <= timeMs) low = middle;
    else high = middle;
  }
  const left = points[low];
  const right = points[high];
  const span = right.t - left.t;
  if (span <= 0) return right.value;
  const fraction = (timeMs - left.t) / span;
  return left.value + (right.value - left.value) * fraction;
}

export function mapTelemetryFrame(
  modelId: TelemetryVisualModelId,
  channels: readonly TelemetryChannel[],
  bindings: TelemetryBindings,
  timeMs?: number,
  transforms: TelemetryTransforms = {},
): VisualFrame {
  const channelMap = new Map(channels.map((channel) => [channel.key, channel]));
  const state = new Array<number>(STATE_LENGTH[modelId]).fill(0);
  const mappedRoles: VisualStateRole[] = [];
  for (const [role, index] of Object.entries(ROLE_INDEX[modelId]) as Array<[VisualStateRole, number]>) {
    const key = bindings[role];
    const channel = key ? channelMap.get(key) : undefined;
    const value = channel ? channelValue(channel, role, timeMs, transforms[role]) : null;
    if (value !== null) {
      state[index] = value;
      mappedRoles.push(role);
    }
  }
  const mappedAux = (role: "reference" | "control") => {
    const key = bindings[role];
    const channel = key ? channelMap.get(key) : undefined;
    return channel ? channelValue(channel, role, timeMs, transforms[role]) : null;
  };
  const inferredTime = timeMs ?? Math.max(0, ...channels.map((channel) => channel.history[channel.history.length - 1]?.t ?? 0));
  return { timeMs: inferredTime, state, mappedRoles, reference: mappedAux("reference"), control: mappedAux("control") };
}

export function buildMappedPlayback(
  modelId: TelemetryVisualModelId,
  channels: readonly TelemetryChannel[],
  bindings: TelemetryBindings,
  maximumFrames = 1_200,
  transforms: TelemetryTransforms = {},
): VisualFrame[] {
  const channelMap = new Map(channels.map((channel) => [channel.key, channel]));
  const primaryRoles = [...rolesForModel(modelId), "reference", "control"] as VisualStateRole[];
  const primary = primaryRoles.map((role) => bindings[role] ? channelMap.get(bindings[role]!) : undefined).find((channel) => channel && channel.history.length > 1);
  if (!primary) return [];
  const stride = Math.max(1, Math.ceil(primary.history.length / maximumFrames));
  const frames: VisualFrame[] = [];
  for (let index = 0; index < primary.history.length; index += stride) frames.push(mapTelemetryFrame(modelId, channels, bindings, primary.history[index].t, transforms));
  const last = primary.history[primary.history.length - 1];
  if (frames[frames.length - 1]?.timeMs !== last.t) frames.push(mapTelemetryFrame(modelId, channels, bindings, last.t, transforms));
  return frames;
}

export function runTelemetryMappingSelfCheck(): { passed: true; checks: string[] } {
  const variables: Record<string, StreamVariable> = {
    "stream:1271": { key: "stream:1271", varId: 1271, name: "link_angle", valueType: "float", source: "serial", unit: "deg", lastValue: 90, sampleCount: 2 },
    "stream:1272": { key: "stream:1272", varId: 1272, name: "link_rate", valueType: "float", source: "serial", unit: "deg/s", lastValue: 20, sampleCount: 2 },
    "stream:1277": { key: "stream:1277", varId: 1277, name: "target_rate", valueType: "float", source: "serial", unit: "deg/s", lastValue: 30, sampleCount: 2 },
    "stream:1215": { key: "stream:1215", varId: 1215, name: "torque", valueType: "float", source: "serial", unit: "N·m", lastValue: 0.3, sampleCount: 2 },
  };
  const history = {
    "stream:1271": [{ t: 0, value: 0, raw: "0", source: "serial" as const }, { t: 100, value: 90, raw: "90", source: "serial" as const }],
    "stream:1272": [{ t: 0, value: 10, raw: "10", source: "serial" as const }, { t: 100, value: 20, raw: "20", source: "serial" as const }],
    "stream:1277": [{ t: 0, value: 20, raw: "20", source: "serial" as const }, { t: 100, value: 30, raw: "30", source: "serial" as const }],
    "stream:1215": [{ t: 0, value: 0.1, raw: "0.1", source: "serial" as const }, { t: 100, value: 0.3, raw: "0.3", source: "serial" as const }],
  };
  const channels = buildTelemetryChannels(variables, history);
  const bindings = suggestTelemetryBindings("two-link-manipulator", channels);
  const frame = mapTelemetryFrame("two-link-manipulator", channels, bindings, 50);
  if (Math.abs(frame.state[0] - Math.PI / 4) > 1e-9) throw new Error("degree-to-radian mapping failed");
  if (bindings.reference !== "stream:1277") throw new Error("JC4310 reference binding failed");
  if (Math.abs((frame.control ?? 0) - 0.2) > 1e-9) throw new Error("control interpolation failed");
  const customBindings = suggestTelemetryBindings("custom-mechanism", [
    ...channels,
    { key: "offline:joint3", name: "joint3_angle", label: "Joint 3 angle", unit: "rad", latest: 0.4, history: [] },
  ], ["angle1", "angle2", "angle3"]);
  if (customBindings.angle3 !== "offline:joint3") throw new Error("custom joint binding failed");
  const millimeterFrame = mapTelemetryFrame("custom-mechanism", [{ key: "offline:position", name: "slider_position", label: "Slider position", unit: "mm", latest: 500, history: [] }], { position: "offline:position" });
  if (Math.abs(millimeterFrame.state[0] - 0.5) > 1e-9) throw new Error("millimeter conversion failed");
  return { passed: true, checks: ["jc4310-auto-binding", "jc4310-reference-binding", "degree-conversion", "millimeter-conversion", "history-interpolation", "custom-joint-binding"] };
}
