import type { CustomMechanismDefinition, CustomMechanismNode } from "./customMechanism";
import type { TelemetryChannel, TelemetrySamplePoint } from "./telemetryMapping";

export type MechanismNodeMotion = "angle" | "horizontal-displacement" | "vertical-displacement";

export interface MechanismNodeTelemetryBinding {
  channelKey: string;
  scale?: number;
  offset?: number;
}

export type MechanismTelemetryBindings = Readonly<Record<string, MechanismNodeTelemetryBinding | undefined>>;
export type MechanismNodeValues = Readonly<Record<string, number | null>>;

export interface MechanismTelemetryFrame {
  timeMs: number;
  nodeValues: MechanismNodeValues;
  mappedNodeIds: readonly string[];
}

interface PreparedChannel {
  channel: TelemetryChannel;
  samples: readonly TelemetrySamplePoint[];
}

type MechanismLike = Pick<CustomMechanismDefinition, "nodes">;
type UnitDimension = "angle" | "angular-rate" | "length" | "unknown";

const DEGREE_IDS = new Set([1209, 1271]);
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

export function motionForMechanismNode(node: CustomMechanismNode): MechanismNodeMotion | null {
  if (node.type === "revolute") return "angle";
  if (node.type === "slider-x") return "horizontal-displacement";
  if (node.type === "slider-y") return "vertical-displacement";
  return null;
}

function normalizeUnit(unit: string | undefined): string {
  return (unit ?? "").trim().toLowerCase().replace(/\s+/g, "");
}

function unitDimension(channel: TelemetryChannel): UnitDimension {
  const unit = normalizeUnit(channel.unit);
  if (/^(deg|degree|degrees|°|rad|radian|radians|rev|revs|turn|turns)$/.test(unit)) return "angle";
  if (unit.includes("/s") || /^(dps|rpm|radps)$/.test(unit)) return "angular-rate";
  if (/^(m|meter|meters|metre|metres|mm|millimeter|millimeters|cm|centimeter|centimeters|um|µm|μm|in|inch|inches|ft|foot|feet)$/.test(unit)) return "length";
  if (channel.varId !== undefined && DEGREE_IDS.has(channel.varId)) return "angle";
  return "unknown";
}

function canonicalUnitScale(motion: MechanismNodeMotion, channel: TelemetryChannel): number {
  const unit = normalizeUnit(channel.unit);
  if (motion === "angle") {
    if (/^(deg|degree|degrees|°)$/.test(unit) || (!unit && channel.varId !== undefined && DEGREE_IDS.has(channel.varId))) return Math.PI / 180;
    if (/^(rev|revs|turn|turns)$/.test(unit)) return Math.PI * 2;
    return 1;
  }
  if (/^(mm|millimeter|millimeters)$/.test(unit)) return 0.001;
  if (/^(cm|centimeter|centimeters)$/.test(unit)) return 0.01;
  if (/^(um|µm|μm)$/.test(unit)) return 0.000_001;
  if (/^(in|inch|inches)$/.test(unit)) return 0.0254;
  if (/^(ft|foot|feet)$/.test(unit)) return 0.3048;
  return 1;
}

/**
 * Converts a recorded value to the mechanism's canonical unit first (rad or m),
 * then applies the user transform. Offsets are therefore expressed in rad or m.
 */
export function convertMechanismTelemetryValue(
  node: CustomMechanismNode,
  channel: TelemetryChannel,
  rawValue: number,
  binding: MechanismNodeTelemetryBinding,
): number | null {
  const motion = motionForMechanismNode(node);
  if (!motion || !finite(rawValue)) return null;
  const scale = finite(binding.scale) ? binding.scale : 1;
  const offset = finite(binding.offset) ? binding.offset : 0;
  const value = rawValue * canonicalUnitScale(motion, channel) * scale + offset;
  return finite(value) ? value : null;
}

function orderedFiniteSamples(points: readonly TelemetrySamplePoint[]): TelemetrySamplePoint[] {
  const samples = points.filter((point) => finite(point.t) && finite(point.value));
  if (samples.length < 2) return samples;
  const ordered = samples.every((point, index) => index === 0 || samples[index - 1].t <= point.t)
    ? [...samples]
    : [...samples].sort((left, right) => left.t - right.t);
  const deduplicated: TelemetrySamplePoint[] = [];
  for (const point of ordered) {
    if (deduplicated[deduplicated.length - 1]?.t === point.t) deduplicated[deduplicated.length - 1] = point;
    else deduplicated.push(point);
  }
  return deduplicated;
}

function interpolatePrepared(samples: readonly TelemetrySamplePoint[], timeMs: number): number | null {
  if (!finite(timeMs) || samples.length === 0) return null;
  if (timeMs <= samples[0].t) return samples[0].value;
  if (timeMs >= samples[samples.length - 1].t) return samples[samples.length - 1].value;
  let low = 0;
  let high = samples.length - 1;
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (samples[middle].t <= timeMs) low = middle;
    else high = middle;
  }
  const span = samples[high].t - samples[low].t;
  if (span <= 0) return samples[high].value;
  const fraction = (timeMs - samples[low].t) / span;
  return samples[low].value + (samples[high].value - samples[low].value) * fraction;
}

export function interpolateTelemetrySamples(points: readonly TelemetrySamplePoint[], timeMs: number): number | null {
  return interpolatePrepared(orderedFiniteSamples(points), timeMs);
}

export function mechanismBindingsFromDefinition(definition: MechanismLike): MechanismTelemetryBindings {
  const bindings: Record<string, MechanismNodeTelemetryBinding> = {};
  for (const node of definition.nodes) {
    const channelKey = node.channel?.channel.trim();
    if (!channelKey) continue;
    bindings[node.id] = {
      channelKey,
      ...(finite(node.channel?.scale) ? { scale: node.channel.scale } : {}),
      ...(finite(node.channel?.offset) ? { offset: node.channel.offset } : {}),
    };
  }
  return bindings;
}

function searchableText(channel: TelemetryChannel): string {
  return `${channel.key} ${channel.name} ${channel.label}`.toLowerCase();
}

function nodeTokens(node: CustomMechanismNode): string[] {
  return `${node.id} ${node.name}`.toLowerCase().split(/[^a-z0-9\u4e00-\u9fff]+/).filter((token) => token.length > 1);
}

function indexedOrdinal(text: string): number | null {
  const match = text.match(/(?:joint|angle|theta|node|关节|角度)[\s_:#-]*(\d+)/i);
  return match ? Number(match[1]) : null;
}

function bindingScore(node: CustomMechanismNode, channel: TelemetryChannel): number {
  const motion = motionForMechanismNode(node);
  if (!motion) return Number.NEGATIVE_INFINITY;
  const text = searchableText(channel);
  const dimension = unitDimension(channel);
  let score = 0;
  for (const token of nodeTokens(node)) if (text.includes(token)) score += 18;
  const nodeOrdinal = indexedOrdinal(`${node.id} ${node.name}`);
  const channelOrdinal = indexedOrdinal(text);
  if (nodeOrdinal !== null && channelOrdinal !== null) score += nodeOrdinal === channelOrdinal ? 45 : -30;
  if (channel.history.length > 1) score += 5;
  if (channel.latest !== null && finite(channel.latest)) score += 2;

  if (motion === "angle") {
    if (channel.varId !== undefined && DEGREE_IDS.has(channel.varId)) score += 100;
    if (dimension === "angle") score += 45;
    if (dimension === "length" || dimension === "angular-rate") score -= 80;
    if (/(angle|theta|joint|rotation|encoder.*position|角度|关节)/i.test(text)) score += 35;
    if (/(rate|speed|velocity|omega|角速度)/i.test(text)) score -= 35;
  } else {
    if (dimension === "length") score += 45;
    if (dimension === "angle" || dimension === "angular-rate") score -= 80;
    if (/(position|displacement|travel|slide|slider|位移|位置)/i.test(text)) score += 25;
    if (motion === "horizontal-displacement") {
      if (/(horizontal|slider.?x|slide.?x|x.?position|横向|水平)/i.test(text)) score += 35;
      if (/(vertical|slider.?y|slide.?y|y.?position|纵向|垂直)/i.test(text)) score -= 20;
    } else {
      if (/(vertical|slider.?y|slide.?y|y.?position|纵向|垂直)/i.test(text)) score += 35;
      if (/(horizontal|slider.?x|slide.?x|x.?position|横向|水平)/i.test(text)) score -= 20;
    }
  }
  return score;
}

/**
 * Keeps explicit bindings and recommends a distinct channel for each remaining
 * movable node. Recommendations are deterministic for equal scores.
 */
export function suggestMechanismTelemetryBindings(
  definition: MechanismLike,
  channels: readonly TelemetryChannel[],
  explicitBindings: MechanismTelemetryBindings = mechanismBindingsFromDefinition(definition),
): MechanismTelemetryBindings {
  const result: Record<string, MechanismNodeTelemetryBinding | undefined> = { ...explicitBindings };
  const used = new Set(Object.values(explicitBindings).map((binding) => binding?.channelKey).filter((key): key is string => Boolean(key)));
  for (const node of definition.nodes) {
    if (!motionForMechanismNode(node) || result[node.id]?.channelKey) continue;
    const ranked = channels
      .filter((channel) => !used.has(channel.key))
      .map((channel) => ({ channel, score: bindingScore(node, channel) }))
      .sort((left, right) => right.score - left.score || left.channel.key.localeCompare(right.channel.key));
    if ((ranked[0]?.score ?? Number.NEGATIVE_INFINITY) < 30) continue;
    result[node.id] = { channelKey: ranked[0].channel.key, scale: 1, offset: 0 };
    used.add(ranked[0].channel.key);
  }
  return result;
}

function prepareChannelMap(channels: readonly TelemetryChannel[]): Map<string, PreparedChannel> {
  return new Map(channels.map((channel) => [channel.key, { channel, samples: orderedFiniteSamples(channel.history) }]));
}

function rawValueAt(prepared: PreparedChannel, timeMs: number | undefined): number | null {
  if (timeMs !== undefined && prepared.samples.length > 0) return interpolatePrepared(prepared.samples, timeMs);
  if (timeMs === undefined && prepared.channel.latest !== null && finite(prepared.channel.latest)) return prepared.channel.latest;
  return prepared.samples[prepared.samples.length - 1]?.value
    ?? (prepared.channel.latest !== null && finite(prepared.channel.latest) ? prepared.channel.latest : null);
}

function inferredTime(prepared: ReadonlyMap<string, PreparedChannel>): number {
  let latest = 0;
  for (const value of prepared.values()) latest = Math.max(latest, value.samples[value.samples.length - 1]?.t ?? 0);
  return latest;
}

function mapPreparedFrame(
  definition: MechanismLike,
  prepared: ReadonlyMap<string, PreparedChannel>,
  bindings: MechanismTelemetryBindings,
  timeMs: number | undefined,
): MechanismTelemetryFrame {
  const nodeValues: Record<string, number | null> = {};
  const mappedNodeIds: string[] = [];
  for (const node of definition.nodes) {
    const binding = bindings[node.id];
    const channel = binding ? prepared.get(binding.channelKey) : undefined;
    const rawValue = channel ? rawValueAt(channel, timeMs) : null;
    const value = channel && rawValue !== null ? convertMechanismTelemetryValue(node, channel.channel, rawValue, binding!) : null;
    nodeValues[node.id] = value;
    if (value !== null) mappedNodeIds.push(node.id);
  }
  return { timeMs: timeMs ?? inferredTime(prepared), nodeValues, mappedNodeIds };
}

export function mapMechanismTelemetryFrame(
  definition: MechanismLike,
  channels: readonly TelemetryChannel[],
  bindings: MechanismTelemetryBindings,
  timeMs?: number,
): MechanismTelemetryFrame {
  return mapPreparedFrame(definition, prepareChannelMap(channels), bindings, timeMs);
}

function sampledTimeline(timestamps: readonly number[], maximumFrames: number): number[] {
  const unique = [...new Set(timestamps.filter(finite))].sort((left, right) => left - right);
  const limit = Math.max(1, Math.floor(maximumFrames));
  if (unique.length <= limit) return unique;
  if (limit === 1) return [unique[unique.length - 1]];
  const result: number[] = [];
  for (let index = 0; index < limit; index += 1) {
    const sourceIndex = Math.round(index * (unique.length - 1) / (limit - 1));
    if (result[result.length - 1] !== unique[sourceIndex]) result.push(unique[sourceIndex]);
  }
  return result;
}

export function buildMechanismTelemetryPlayback(
  definition: MechanismLike,
  channels: readonly TelemetryChannel[],
  bindings: MechanismTelemetryBindings,
  maximumFrames = 1_200,
): MechanismTelemetryFrame[] {
  if (!finite(maximumFrames) || maximumFrames <= 0) return [];
  const prepared = prepareChannelMap(channels);
  const timestamps: number[] = [];
  for (const node of definition.nodes) {
    const binding = bindings[node.id];
    const channel = binding ? prepared.get(binding.channelKey) : undefined;
    if (channel) for (const sample of channel.samples) timestamps.push(sample.t);
  }
  return sampledTimeline(timestamps, maximumFrames)
    .map((timeMs) => mapPreparedFrame(definition, prepared, bindings, timeMs));
}

function close(left: number | null, right: number): boolean {
  return left !== null && Math.abs(left - right) < 1e-9;
}

export function runMechanismTelemetrySelfCheck(): { passed: true; checks: string[] } {
  const definition: CustomMechanismDefinition = {
    id: "dynamic-test",
    name: "Dynamic test",
    nodes: [
      { id: "base", name: "Base", type: "fixed" },
      { id: "joint-1", name: "Joint 1", type: "revolute", parentId: "base", lengthM: 1, zeroRad: 0, angleMode: "relative" },
      { id: "joint-2", name: "Joint 2", type: "revolute", parentId: "joint-1", lengthM: 0.5, zeroRad: 0, angleMode: "relative" },
      { id: "cart-x", name: "Horizontal cart", type: "slider-x", parentId: "base", zeroM: 0 },
      { id: "lift-y", name: "Vertical lift", type: "slider-y", parentId: "base", zeroM: 0 },
    ],
    base: "fixed",
    jointCount: 2,
    linkLengthsM: [1, 0.5],
    angleMode: "relative",
  };
  const point = (t: number, value: number): TelemetrySamplePoint => ({ t, value, raw: String(value), source: "offline" });
  const channels: TelemetryChannel[] = [
    { key: "angle", varId: 1271, name: "joint_1_angle", label: "Joint 1 angle", unit: "deg", latest: 90, history: [point(100, 90), point(0, 0)] },
    { key: "angle-2", name: "joint_2_angle", label: "Joint 2 angle", unit: "rad", latest: 1, history: [point(0, 0), point(100, 1)] },
    { key: "x", name: "cart_x_position", label: "Horizontal cart position", unit: "mm", latest: 500, history: [point(0, 0), point(100, 500)] },
    { key: "y", name: "lift_y_position", label: "Vertical lift position", unit: "cm", latest: 200, history: [point(0, 0), point(100, 200)] },
    { key: "rate", varId: 1272, name: "joint_rate", label: "Joint angular velocity", unit: "deg/s", latest: 30, history: [point(0, 10), point(100, 30)] },
  ];
  const suggested = suggestMechanismTelemetryBindings(definition, channels);
  if (suggested["joint-1"]?.channelKey !== "angle" || suggested["joint-2"]?.channelKey !== "angle-2" || suggested["cart-x"]?.channelKey !== "x" || suggested["lift-y"]?.channelKey !== "y") throw new Error("node binding recommendation failed");
  if (new Set(Object.values(suggested).map((binding) => binding?.channelKey).filter(Boolean)).size !== 4) throw new Error("recommended channels were reused");
  const bindings: MechanismTelemetryBindings = {
    ...suggested,
    "cart-x": { channelKey: "x", scale: 2, offset: 0.1 },
    "lift-y": { channelKey: "y", offset: -0.25 },
  };
  const frame = mapMechanismTelemetryFrame(definition, channels, bindings, 50);
  if (!close(frame.nodeValues["joint-1"], Math.PI / 4)) throw new Error("degree conversion or interpolation failed");
  if (!close(frame.nodeValues["joint-2"], 0.5)) throw new Error("radian interpolation failed");
  if (!close(frame.nodeValues["cart-x"], 0.6)) throw new Error("horizontal displacement conversion failed");
  if (!close(frame.nodeValues["lift-y"], 0.75)) throw new Error("vertical displacement conversion failed");
  if (frame.nodeValues.base !== null || frame.mappedNodeIds.length !== 4) throw new Error("node-indexed frame coverage failed");
  if (!close(interpolateTelemetrySamples([point(100, 10), point(0, 0)], 25), 2.5)) throw new Error("unsorted sample interpolation failed");
  const playback = buildMechanismTelemetryPlayback(definition, channels, bindings, 2);
  if (playback.length !== 2 || playback[0].timeMs !== 0 || playback[1].timeMs !== 100) throw new Error("bounded playback failed");
  return {
    passed: true,
    checks: [
      "node-auto-binding",
      "multi-joint-ordinal-binding",
      "unique-channel-recommendation",
      "degree-to-radian",
      "horizontal-length-to-meter",
      "vertical-length-to-meter",
      "time-interpolation",
      "node-id-frame",
      "bounded-playback",
    ],
  };
}
