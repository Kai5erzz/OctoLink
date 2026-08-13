import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import type { StreamSamplePoint, StreamVariable } from "../types/serial";
import type { OctoLabRunReport } from "./types";
import {
  buildMappedPlayback,
  buildTelemetryChannels,
  mapTelemetryFrame,
  stateIndexForRole,
  stateLengthForModel,
  suggestTelemetryBindings,
  type TelemetryBindings,
  type TelemetryTransforms,
  type TelemetryVisualModelId,
  type VisualFrame,
  type VisualStateRole,
} from "./telemetryMapping";
import {
  addCustomMechanismNode,
  computeCustomMechanismGeometry,
  CUSTOM_MECHANISM_MAX_NODES,
  customMechanismStorageKey,
  customVisualRoles,
  deleteCustomMechanismNode,
  DEFAULT_CUSTOM_MECHANISM,
  normalizeCustomMechanism,
  parseCustomMechanismDocument,
  reparentCustomMechanismNode,
  serializeCustomMechanism,
  type CustomMechanismDefinition,
  type CustomMechanismNode,
  type CustomMechanismSignals,
  type CustomLoadShape,
  type CustomNodeType,
} from "./customMechanism";
import {
  buildMechanismTelemetryPlayback,
  mapMechanismTelemetryFrame,
  motionForMechanismNode,
  suggestMechanismTelemetryBindings,
  type MechanismNodeTelemetryBinding,
  type MechanismTelemetryBindings,
} from "./mechanismTelemetry";
import { CustomMechanismCanvas } from "./CustomMechanismCanvas";
import { parseOfflineCsv, type OfflineCsvDataset } from "./offlineCsv";
import "./physicalLab.css";

type DataSourceMode = "live" | "offline" | "report";
type TelemetrySourceMode = Exclude<DataSourceMode, "report">;
type VisualModelId = TelemetryVisualModelId;

interface IdentificationRunOption {
  id: string;
  label: string;
  detail: string;
}

interface IdentificationWorkflow {
  engineReady: boolean;
  trainingRuns: readonly IdentificationRunOption[];
  validationRuns: readonly IdentificationRunOption[];
  selectedTrainingId: string;
  selectedValidationId: string;
  ready: boolean;
  running: boolean;
  demoRunning: boolean;
  error: string;
  onSelectTraining: (id: string) => void;
  onSelectValidation: (id: string) => void;
  onRun: () => void;
  onGenerateDemo: () => void;
}

interface OctoLabPhysicsExperienceProps {
  language: "zh" | "en";
  sidePanelHost: HTMLElement | null;
  serialOpen: boolean;
  streamVariables: Readonly<Record<string, StreamVariable>>;
  streamHistory: Readonly<Record<string, readonly StreamSamplePoint[]>>;
  streamDataVersion: number;
  reports: readonly OctoLabRunReport[];
  selectedReport: OctoLabRunReport | null;
  storageScope?: string | null;
  identification: IdentificationWorkflow;
  onSelectReport: (report: OctoLabRunReport) => void;
}

interface IdentificationSample {
  timeSeconds: number;
  input: number | null;
  actual: number | null;
  predicted: number | null;
}

interface PlotLine {
  key: string;
  label: string;
  kind: "reference" | "actual" | "predicted" | "input";
  points: Array<{ time: number; value: number }>;
}

function identificationSamples(report: OctoLabRunReport | null): IdentificationSample[] {
  const raw = readPath(report, "preview.independentValidation") ?? readPath(report, "preview.independent_validation");
  if (!Array.isArray(raw)) return [];
  const result: IdentificationSample[] = [];
  for (const item of raw) {
    const record = asRecord(item);
    if (!record) continue;
    const timeSeconds = numberValue(record.timeSeconds ?? record.time_seconds);
    if (timeSeconds === null) continue;
    result.push({ timeSeconds, input: numberValue(record.input), actual: numberValue(record.actual), predicted: numberValue(record.predicted) });
  }
  return result;
}

function interpolateIdentificationSample(samples: readonly IdentificationSample[], timeSeconds: number): IdentificationSample | null {
  if (!samples.length) return null;
  if (timeSeconds <= samples[0].timeSeconds) return samples[0];
  if (timeSeconds >= samples[samples.length - 1].timeSeconds) return samples[samples.length - 1];
  let low = 0;
  let high = samples.length - 1;
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (samples[middle].timeSeconds <= timeSeconds) low = middle;
    else high = middle;
  }
  const left = samples[low];
  const right = samples[high];
  const span = right.timeSeconds - left.timeSeconds;
  const fraction = span > 0 ? (timeSeconds - left.timeSeconds) / span : 1;
  const mix = (a: number | null, b: number | null) => a === null || b === null ? null : a + (b - a) * fraction;
  return { timeSeconds, input: mix(left.input, right.input), actual: mix(left.actual, right.actual), predicted: mix(left.predicted, right.predicted) };
}

function identificationTimeline(samples: readonly IdentificationSample[], limit = 480): number[] {
  if (samples.length <= limit) return samples.map((sample) => sample.timeSeconds);
  return Array.from({ length: limit }, (_, index) => samples[Math.round(index * (samples.length - 1) / (limit - 1))].timeSeconds);
}

function isIdentificationReport(report: OctoLabRunReport): boolean {
  return numberValue(readPath(report, "identification.gain")) !== null && numberValue(readPath(report, "identification.tauSeconds") ?? readPath(report, "identification.tau_seconds")) !== null;
}

const MODEL_COPY: Record<VisualModelId, { zh: string; en: string; shortZh: string; shortEn: string }> = {
  "spring-mass-damper": { zh: "弹簧阻尼机构", en: "Spring-damper mechanism", shortZh: "直线机构", shortEn: "Linear" },
  "single-inverted-pendulum-cart": { zh: "单摆机构", en: "Single-link mechanism", shortZh: "单摆", shortEn: "Single link" },
  "double-inverted-pendulum-cart": { zh: "双摆机构", en: "Double-link mechanism", shortZh: "双摆", shortEn: "Double link" },
  "two-link-manipulator": { zh: "二连杆机构", en: "Two-link mechanism", shortZh: "二连杆", shortEn: "Two-link" },
  "custom-mechanism": { zh: "自定义机构", en: "Custom mechanism", shortZh: "自定义", shortEn: "Custom" },
};

const MODEL_IDS = Object.keys(MODEL_COPY) as VisualModelId[];

const ROLE_COPY: Record<VisualStateRole, { zh: string; en: string }> = {
  position: { zh: "位置", en: "Position" },
  velocity: { zh: "速度", en: "Velocity" },
  angle1: { zh: "角度 1", en: "Angle 1" },
  rate1: { zh: "角速度 1", en: "Rate 1" },
  angle2: { zh: "角度 2", en: "Angle 2" },
  rate2: { zh: "角速度 2", en: "Rate 2" },
  angle3: { zh: "角度 3", en: "Angle 3" },
  rate3: { zh: "角速度 3", en: "Rate 3" },
  angle4: { zh: "角度 4", en: "Angle 4" },
  rate4: { zh: "角速度 4", en: "Rate 4" },
  reference: { zh: "目标值", en: "Reference" },
  control: { zh: "输入", en: "Input" },
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function readPath(source: unknown, path: string): unknown {
  let cursor: unknown = source;
  for (const key of path.split(".")) {
    const record = asRecord(cursor);
    if (!record || !(key in record)) return undefined;
    cursor = record[key];
  }
  return cursor;
}

function numberValue(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function reportId(report: OctoLabRunReport, index = 0): string {
  const value = report.runId ?? readPath(report, "run_id") ?? readPath(report, "id");
  return typeof value === "string" && value.trim() ? value : `run-${index + 1}`;
}

function loadCustomMechanism(scope: string | null | undefined): { definition: CustomMechanismDefinition; error: string } {
  if (typeof window === "undefined") return { definition: DEFAULT_CUSTOM_MECHANISM, error: "" };
  try {
    const raw = window.localStorage.getItem(customMechanismStorageKey(scope));
    return raw ? { definition: parseCustomMechanismDocument(raw), error: "" } : { definition: DEFAULT_CUSTOM_MECHANISM, error: "" };
  } catch (error) {
    return { definition: DEFAULT_CUSTOM_MECHANISM, error: error instanceof Error ? error.message : String(error) };
  }
}

function loadCustomBindings(scope: string | null | undefined): Record<TelemetrySourceMode, MechanismTelemetryBindings> {
  const empty: Record<TelemetrySourceMode, MechanismTelemetryBindings> = { live: {}, offline: {} };
  if (typeof window === "undefined") return empty;
  try {
    const raw = window.localStorage.getItem(`${customMechanismStorageKey(scope)}.bindings.v2`);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const readSource = (source: TelemetrySourceMode): MechanismTelemetryBindings => {
      const value = parsed[source];
      if (!value || typeof value !== "object" || Array.isArray(value)) return {};
      const result: Record<string, MechanismNodeTelemetryBinding> = {};
      for (const [nodeId, candidate] of Object.entries(value as Record<string, unknown>)) {
        if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) continue;
        const binding = candidate as Record<string, unknown>;
        if (typeof binding.channelKey !== "string" || !binding.channelKey.trim()) continue;
        result[nodeId] = {
          channelKey: binding.channelKey,
          ...(typeof binding.scale === "number" && Number.isFinite(binding.scale) ? { scale: binding.scale } : {}),
          ...(typeof binding.offset === "number" && Number.isFinite(binding.offset) ? { offset: binding.offset } : {}),
        };
      }
      return result;
    };
    return { live: readSource("live"), offline: readSource("offline") };
  } catch {
    return empty;
  }
}

function modelStateFromScalar(modelId: VisualModelId, role: VisualStateRole, value: number | null): number[] {
  const state = new Array<number>(stateLengthForModel(modelId)).fill(0);
  if (value === null) return state;
  const index = stateIndexForRole(modelId, role);
  if (index !== undefined) state[index] = value;
  return state;
}

function primaryRoles(modelId: VisualModelId, custom: CustomMechanismDefinition): VisualStateRole[] {
  if (modelId === "custom-mechanism") return customVisualRoles(custom);
  if (modelId === "spring-mass-damper") return ["position", "velocity"];
  if (modelId === "single-inverted-pendulum-cart") return ["angle1", "position"];
  if (modelId === "double-inverted-pendulum-cart") return ["angle1", "angle2", "position"];
  return ["angle1", "angle2"];
}

function reportOutputRoles(modelId: VisualModelId, custom: CustomMechanismDefinition): VisualStateRole[] {
  if (modelId === "custom-mechanism") return customVisualRoles(custom);
  if (modelId === "spring-mass-damper") return ["position"];
  if (modelId === "single-inverted-pendulum-cart") return ["angle1", "position"];
  return ["angle1", "angle2"];
}

function stateValueForRole(modelId: VisualModelId, frame: VisualFrame, role: VisualStateRole): number {
  const index = stateIndexForRole(modelId, role);
  return index === undefined ? 0 : frame.state[index] ?? 0;
}

function formatNumber(value: number | null | undefined, digits = 3): string {
  return value === null || value === undefined || !Number.isFinite(value) ? "-" : value.toLocaleString(undefined, { maximumFractionDigits: digits });
}

function ModelThumbnail({ modelId, custom }: { modelId: VisualModelId; custom: CustomMechanismDefinition }) {
  if (modelId === "custom-mechanism") {
    const points = Array.from({ length: custom.jointCount + 1 }, (_, index) => `${14 + index * (68 / custom.jointCount)},${45 - (index % 2) * 24}`).join(" ");
    return <svg viewBox="0 0 96 54" aria-hidden="true"><path d="M7 48h82" /><polyline points={points} />{Array.from({ length: custom.jointCount + 1 }, (_, index) => <circle key={index} cx={14 + index * (68 / custom.jointCount)} cy={45 - (index % 2) * 24} r="3" />)}</svg>;
  }
  if (modelId === "spring-mass-damper") return <svg viewBox="0 0 96 54" aria-hidden="true"><path d="M8 8v38M8 19h12l6-9 10 18 10-18 10 18 8-9h9M8 38h24v-7h20v14h21" /><rect x="73" y="12" width="17" height="34" rx="3" /></svg>;
  if (modelId === "two-link-manipulator") return <svg viewBox="0 0 96 54" aria-hidden="true"><path d="M10 47h76M25 45l18-24 24 11 16-22" /><circle cx="25" cy="45" r="4" /><circle cx="43" cy="21" r="4" /><circle cx="67" cy="32" r="4" /></svg>;
  if (modelId === "double-inverted-pendulum-cart") return <svg viewBox="0 0 96 54" aria-hidden="true"><path d="M10 47h76M31 41h34M38 34h20v10H38zM48 34l-5-15L57 5" /><circle cx="43" cy="19" r="3" /><circle cx="57" cy="5" r="4" /></svg>;
  return <svg viewBox="0 0 96 54" aria-hidden="true"><path d="M10 47h76M31 41h34M38 34h20v10H38zM48 34l8-26" /><circle cx="56" cy="8" r="4" /></svg>;
}

function MechanismScene({ modelId, state, mappedRoles, custom, customSignals, compact = false }: { modelId: VisualModelId; state: readonly number[]; mappedRoles: readonly VisualStateRole[]; custom: CustomMechanismDefinition; customSignals?: CustomMechanismSignals; compact?: boolean }) {
  const className = `mapping-scene ${compact ? "compact" : ""}`;
  const mapped = new Set(mappedRoles);
  if (modelId === "custom-mechanism") {
    return <CustomMechanismCanvas definition={custom} signals={customSignals ?? {}} compact={compact} />;
  }
  if (modelId === "spring-mass-damper") {
    const x = Math.max(-125, Math.min(125, (state[0] ?? 0) * 150));
    const known = mapped.has("position");
    return <svg className={className} viewBox="0 0 760 360" role="img" aria-label="实测数据驱动的直线机构"><path className="map-ground" d="M90 75v220M72 85h18M72 112h18M72 139h18M72 166h18M72 193h18M72 220h18M72 247h18M72 274h18" /><g className={known ? "" : "unmapped"}><path className="map-link" d={`M90 128h55l20-28 28 56 28-56 28 56 28-28h${98 + x}`} /><path className="map-link" d={`M90 246h120v-32h${104 + x}v64h${54 + x}`} /><g transform={`translate(${x} 0)`}><rect className="map-body" x="375" y="85" width="150" height="190" rx="12" />{!known && <text className="map-unknown" x="536" y="104">?</text>}</g></g></svg>;
  }
  if (modelId === "two-link-manipulator") {
    const q1 = state[0] ?? 0; const q2 = state[2] ?? 0; const baseX = 260; const baseY = 292; const l1 = 145; const l2 = 122;
    const x1 = baseX + Math.sin(q1) * l1; const y1 = baseY - Math.cos(q1) * l1; const x2 = x1 + Math.sin(q1 + q2) * l2; const y2 = y1 - Math.cos(q1 + q2) * l2;
    const firstKnown = mapped.has("angle1"); const secondKnown = firstKnown && mapped.has("angle2");
    return <svg className={className} viewBox="0 0 760 360" role="img" aria-label="实测数据驱动的二连杆机构"><path className="map-ground" d="M115 305h530" /><g className={firstKnown ? "" : "unmapped"}><path className="map-link" d={`M${baseX} ${baseY}L${x1} ${y1}`} /><circle className="map-joint" cx={x1} cy={y1} r="12" />{!firstKnown && <text className="map-unknown" x={x1 + 10} y={y1 - 9}>?</text>}</g><g className={secondKnown ? "" : "unmapped"}><path className="map-link" d={`M${x1} ${y1}L${x2} ${y2}`} /><circle className="map-body" cx={x2} cy={y2} r="17" />{!secondKnown && <text className="map-unknown" x={x2 + 12} y={y2 - 10}>?</text>}</g><circle className="map-joint" cx={baseX} cy={baseY} r="13" /></svg>;
  }
  const cartX = 315 + Math.max(-175, Math.min(175, (state[0] ?? 0) * 120)); const theta1 = state[2] ?? 0; const theta2 = modelId === "double-inverted-pendulum-cart" ? state[4] ?? 0 : 0;
  const jointX = cartX + 65; const jointY = 250; const l1 = 132; const x1 = jointX + Math.sin(theta1) * l1; const y1 = jointY - Math.cos(theta1) * l1; const l2 = 108; const x2 = x1 + Math.sin(theta2) * l2; const y2 = y1 - Math.cos(theta2) * l2;
  const cartKnown = mapped.has("position"); const firstKnown = cartKnown && mapped.has("angle1"); const secondKnown = firstKnown && mapped.has("angle2");
  return <svg className={className} viewBox="0 0 760 360" role="img" aria-label="实测数据驱动的连杆机构"><path className="map-ground" d="M70 305h620" /><g className={cartKnown ? "" : "unmapped"}><rect className="map-body" x={cartX} y="245" width="130" height="48" rx="9" /><circle className="map-wheel" cx={cartX + 28} cy="304" r="13" /><circle className="map-wheel" cx={cartX + 102} cy="304" r="13" /></g><g className={firstKnown ? "" : "unmapped"}><path className="map-link" d={`M${jointX} ${jointY}L${x1} ${y1}`} /><circle className="map-joint" cx={x1} cy={y1} r="11" />{!firstKnown && <text className="map-unknown" x={x1 + 10} y={y1 - 9}>?</text>}</g>{modelId === "double-inverted-pendulum-cart" && <g className={secondKnown ? "" : "unmapped"}><path className="map-link" d={`M${x1} ${y1}L${x2} ${y2}`} /><circle className="map-body" cx={x2} cy={y2} r="13" />{!secondKnown && <text className="map-unknown" x={x2 + 10} y={y2 - 9}>?</text>}</g>}<circle className={`map-joint ${cartKnown ? "" : "unmapped"}`} cx={jointX} cy={jointY} r="9" /></svg>;
}

function ComparisonPlot({ lines }: { lines: readonly PlotLine[] }) {
  const available = lines.filter((line) => line.points.length > 1);
  const width = 760; const height = 104; const padding = 8;
  if (!available.length) return <svg className="mapping-response-plot" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="等待实际数据"><path className="plot-grid" d="M0 26H760M0 52H760M0 78H760M190 0V104M380 0V104M570 0V104" /></svg>;
  const points = available.flatMap((line) => line.points);
  const start = Math.min(...points.map((point) => point.time)); const end = Math.max(...points.map((point) => point.time)); const span = Math.max(1e-6, end - start);
  const maxAbs = Math.max(0.01, ...points.map((point) => Math.abs(point.value)));
  const project = (time: number, value: number) => `${padding + (time - start) / span * (width - padding * 2)},${height / 2 - value / maxAbs * (height / 2 - padding)}`;
  return <svg className="mapping-response-plot" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="数据与模型拟合曲线"><path className="plot-grid" d="M0 26H760M0 52H760M0 78H760M190 0V104M380 0V104M570 0V104" />{available.map((line) => <polyline key={line.key} className={`plot-${line.kind}`} points={line.points.map((point) => project(point.time, point.value)).join(" ")} />)}</svg>;
}

export function OctoLabPhysicsExperience(props: OctoLabPhysicsExperienceProps) {
  return <OctoLabPhysicsExperienceV2 {...props} />;
}

function OctoLabPhysicsExperienceV2(props: OctoLabPhysicsExperienceProps) {
  const { language, sidePanelHost, serialOpen, streamVariables, streamHistory, streamDataVersion, reports, selectedReport, storageScope, identification, onSelectReport } = props;
  const zh = language === "zh";
  const storageKey = customMechanismStorageKey(storageScope);
  const customBindingsStorageKey = `${storageKey}.bindings.v2`;
  const [customConfig, setCustomConfig] = useState(() => loadCustomMechanism(storageScope));
  const custom = customConfig.definition;
  const [modelId, setModelId] = useState<VisualModelId>("custom-mechanism");
  const [sourceMode, setSourceMode] = useState<DataSourceMode>("live");
  const [bindingsBySource, setBindingsBySource] = useState<Record<TelemetrySourceMode, TelemetryBindings>>({ live: {}, offline: {} });
  const [customBindingsBySource, setCustomBindingsBySource] = useState<Record<TelemetrySourceMode, MechanismTelemetryBindings>>(() => loadCustomBindings(storageScope));
  const [transformsBySource, setTransformsBySource] = useState<Record<DataSourceMode, TelemetryTransforms>>({ live: {}, offline: {}, report: {} });
  const [customReportTransform, setCustomReportTransform] = useState({ scale: 1, offset: 0 });
  const [offlineDataset, setOfflineDataset] = useState<OfflineCsvDataset | null>(null);
  const [csvError, setCsvError] = useState("");
  const [reportRole, setReportRole] = useState<VisualStateRole>("angle1");
  const [reportNodeId, setReportNodeId] = useState("");
  const [playing, setPlaying] = useState(false);
  const [playbackIndex, setPlaybackIndex] = useState(0);
  const [mappingOpen, setMappingOpen] = useState(false);
  const [editingCustom, setEditingCustom] = useState(false);
  const [selectedNodeId, setSelectedNodeId] = useState(custom.nodes[0]?.id ?? "");
  const [designerError, setDesignerError] = useState("");

  const streamChannels = useMemo(() => buildTelemetryChannels(streamVariables, streamHistory), [streamVariables, streamHistory, streamDataVersion]);
  const telemetrySource: TelemetrySourceMode = sourceMode === "offline" ? "offline" : "live";
  const channels = telemetrySource === "offline" ? offlineDataset?.channels ?? [] : streamChannels;
  const bindings = bindingsBySource[telemetrySource];
  const customBindings = customBindingsBySource[telemetrySource];
  const transforms = transformsBySource[sourceMode];
  const isCustom = modelId === "custom-mechanism";
  const isTelemetrySource = sourceMode !== "report";
  const bindingRoles = useMemo(() => isCustom ? [] : primaryRoles(modelId, custom), [custom, isCustom, modelId]);
  const reportRoles = useMemo(() => isCustom ? [] : reportOutputRoles(modelId, custom), [custom, isCustom, modelId]);
  const movableNodes = useMemo(() => custom.nodes.filter((node) => motionForMechanismNode(node)), [custom.nodes]);
  const selectedNode = custom.nodes.find((node) => node.id === selectedNodeId) ?? custom.nodes[0];
  const identificationReports = useMemo(() => reports.filter(isIdentificationReport), [reports]);
  const identificationSelectedReport = selectedReport && isIdentificationReport(selectedReport) ? selectedReport : null;
  const presetPlayback = useMemo(() => buildMappedPlayback(modelId, channels, bindings, 1_200, transforms), [bindings, channels, modelId, transforms]);
  const customPlayback = useMemo(() => isCustom ? buildMechanismTelemetryPlayback(custom, channels, customBindings, 1_200) : [], [channels, custom, customBindings, isCustom]);
  const identifiedSamples = useMemo(() => identificationSamples(identificationSelectedReport), [identificationSelectedReport]);
  const reportTimeline = useMemo(() => identificationTimeline(identifiedSamples), [identifiedSamples]);
  const telemetryLength = isCustom ? customPlayback.length : presetPlayback.length;
  const playbackLength = isTelemetrySource ? telemetryLength : reportTimeline.length;

  useEffect(() => {
    try { window.localStorage.setItem(storageKey, serializeCustomMechanism(custom)); }
    catch (error) { setCustomConfig((current) => ({ ...current, error: error instanceof Error ? error.message : String(error) })); }
  }, [custom, storageKey]);

  useEffect(() => {
    try { window.localStorage.setItem(customBindingsStorageKey, JSON.stringify(customBindingsBySource)); }
    catch { /* Binding persistence is best-effort and never blocks the view. */ }
  }, [customBindingsBySource, customBindingsStorageKey]);

  useEffect(() => {
    if (!custom.nodes.some((node) => node.id === selectedNodeId)) setSelectedNodeId(custom.nodes[0]?.id ?? "");
    if (!movableNodes.some((node) => node.id === reportNodeId)) setReportNodeId(movableNodes[0]?.id ?? "");
  }, [custom.nodes, movableNodes, reportNodeId, selectedNodeId]);

  useEffect(() => {
    const validKeys = new Set(channels.map((channel) => channel.key));
    const auxiliary = suggestTelemetryBindings(modelId, channels, isCustom ? [] : bindingRoles);
    setBindingsBySource((current) => {
      const next: TelemetryBindings = {};
      for (const role of [...bindingRoles, "reference", "control"] as VisualStateRole[]) {
        const currentKey = current[telemetrySource][role];
        if (currentKey && validKeys.has(currentKey)) next[role] = currentKey;
        else if (auxiliary[role]) next[role] = auxiliary[role];
      }
      const previous = current[telemetrySource];
      const bindingKeys = new Set([...Object.keys(previous), ...Object.keys(next)] as VisualStateRole[]);
      if ([...bindingKeys].every((role) => previous[role] === next[role])) return current;
      return { ...current, [telemetrySource]: next };
    });
    if (isCustom) {
      setCustomBindingsBySource((current) => {
        const explicit: Record<string, MechanismNodeTelemetryBinding> = {};
        for (const node of movableNodes) {
          const candidate = current[telemetrySource][node.id];
          if (candidate && validKeys.has(candidate.channelKey)) explicit[node.id] = candidate;
        }
        const next = suggestMechanismTelemetryBindings(custom, channels, explicit);
        const previous = current[telemetrySource];
        const nodeIds = new Set([...Object.keys(previous), ...Object.keys(next)]);
        const unchanged = [...nodeIds].every((nodeId) => {
          const left = previous[nodeId];
          const right = next[nodeId];
          return left?.channelKey === right?.channelKey && (left?.scale ?? 1) === (right?.scale ?? 1) && (left?.offset ?? 0) === (right?.offset ?? 0);
        });
        return unchanged ? current : { ...current, [telemetrySource]: next };
      });
    }
    setPlaybackIndex(0);
    setPlaying(false);
    if (!isCustom) setReportRole((current) => reportRoles.includes(current) ? current : reportRoles[0] ?? "angle1");
  }, [bindingRoles.join("|"), channels, custom, isCustom, modelId, movableNodes, reportRoles, telemetrySource]);

  useEffect(() => {
    if (!playing) return;
    if (playbackLength < 2) { setPlaying(false); return; }
    const timer = window.setInterval(() => setPlaybackIndex((index) => index >= playbackLength - 1 ? 0 : index + 1), 35);
    return () => window.clearInterval(timer);
  }, [playbackLength, playing]);

  useEffect(() => {
    if (!playing && playbackLength > 0) setPlaybackIndex(playbackLength - 1);
  }, [playbackLength, sourceMode, streamDataVersion]);

  const presetFrame = presetPlayback.length ? presetPlayback[Math.min(playbackIndex, presetPlayback.length - 1)] : mapTelemetryFrame(modelId, channels, bindings, undefined, transforms);
  const customFrame = customPlayback.length ? customPlayback[Math.min(playbackIndex, customPlayback.length - 1)] : mapMechanismTelemetryFrame(custom, channels, customBindings);
  const telemetryTimeMs = isCustom ? customFrame.timeMs : presetFrame.timeMs;
  const telemetryTimeOrigin = useMemo(() => {
    const starts = channels.map((channel) => channel.history[0]?.t).filter((value): value is number => typeof value === "number" && Number.isFinite(value));
    return starts.length ? Math.min(...starts) : telemetryTimeMs;
  }, [channels, telemetryTimeMs]);
  const telemetryRelativeSeconds = Math.max(0, telemetryTimeMs - telemetryTimeOrigin) / 1_000;
  const reportTime = reportTimeline[Math.min(playbackIndex, Math.max(0, reportTimeline.length - 1))];
  const identifiedSample = reportTime === undefined ? null : interpolateIdentificationSample(identifiedSamples, reportTime);
  const reportTransform = transforms[reportRole] ?? { scale: 1, offset: 0 };
  const transformPresetOutput = (value: number | null | undefined) => value == null ? null : value * reportTransform.scale + reportTransform.offset;
  const transformCustomOutput = (value: number | null | undefined) => value == null ? null : value * customReportTransform.scale + customReportTransform.offset;
  const measuredState = modelStateFromScalar(modelId, reportRole, transformPresetOutput(identifiedSample?.actual));
  const predictedState = modelStateFromScalar(modelId, reportRole, transformPresetOutput(identifiedSample?.predicted));
  const measuredValue = transformCustomOutput(identifiedSample?.actual);
  const predictedValue = transformCustomOutput(identifiedSample?.predicted);
  const measuredSignals: CustomMechanismSignals = reportNodeId && measuredValue !== null ? { [reportNodeId]: measuredValue } : {};
  const predictedSignals: CustomMechanismSignals = reportNodeId && predictedValue !== null ? { [reportNodeId]: predictedValue } : {};
  const mappedCount = isCustom ? customFrame.mappedNodeIds.length : bindingRoles.filter((role) => presetFrame.mappedRoles.includes(role)).length;
  const mappingTotal = isCustom ? movableNodes.length : bindingRoles.length;
  const hasTelemetryData = mappedCount > 0;
  const hasReportData = identifiedSamples.length > 1 && reportTimeline.length > 1;
  const hasPlayback = playbackLength > 1;
  const sourceReady = isTelemetrySource ? hasTelemetryData : hasReportData;
  const primaryNode = movableNodes.find((node) => customFrame.mappedNodeIds.includes(node.id)) ?? movableNodes[0];
  const selectedPrimaryRole = bindingRoles[0] ?? "angle1";
  const primaryLabel = isCustom ? (primaryNode?.name ?? (zh ? "状态" : "State")) : (zh ? ROLE_COPY[selectedPrimaryRole].zh : ROLE_COPY[selectedPrimaryRole].en);
  const primaryValue = isCustom ? (primaryNode ? customFrame.nodeValues[primaryNode.id] : null) : stateValueForRole(modelId, presetFrame, selectedPrimaryRole);
  const auxiliaryFrame = presetFrame;

  const telemetryLines: PlotLine[] = isCustom ? [
    { key: "actual", label: sourceMode === "offline" ? (zh ? "离线数据" : "Offline") : (zh ? "实测" : "Measured"), kind: "actual", points: primaryNode ? customPlayback.filter((frame) => frame.nodeValues[primaryNode.id] !== null).map((frame) => ({ time: frame.timeMs, value: frame.nodeValues[primaryNode.id]! })) : [] },
  ] : [
    { key: "actual", label: sourceMode === "offline" ? (zh ? "离线数据" : "Offline") : (zh ? "实测" : "Measured"), kind: "actual", points: presetPlayback.map((frame) => ({ time: frame.timeMs, value: stateValueForRole(modelId, frame, selectedPrimaryRole) })) },
    { key: "reference", label: zh ? "目标" : "Reference", kind: "reference", points: presetPlayback.filter((frame) => frame.reference !== null).map((frame) => ({ time: frame.timeMs, value: frame.reference! })) },
  ];
  const reportLines: PlotLine[] = [
    { key: "input", label: zh ? "输入" : "Input", kind: "input", points: identifiedSamples.filter((sample) => sample.input !== null).map((sample) => ({ time: sample.timeSeconds, value: sample.input! })) },
    { key: "actual", label: zh ? "实测输出" : "Measured output", kind: "actual", points: identifiedSamples.filter((sample) => sample.actual !== null).map((sample) => ({ time: sample.timeSeconds, value: sample.actual! })) },
    { key: "predicted", label: zh ? "模型预测" : "Model prediction", kind: "predicted", points: identifiedSamples.filter((sample) => sample.predicted !== null).map((sample) => ({ time: sample.timeSeconds, value: sample.predicted! })) },
  ];

  const resetPlayback = () => { setPlaying(false); setPlaybackIndex(0); };
  const selectTelemetrySource = (mode: TelemetrySourceMode) => { setSourceMode(mode); resetPlayback(); };
  const openReportMode = () => { setSourceMode("report"); if (!identificationSelectedReport && identificationReports[0]) onSelectReport(identificationReports[0]); resetPlayback(); };
  const changeBinding = (role: VisualStateRole, key: string) => setBindingsBySource((current) => ({ ...current, [telemetrySource]: { ...current[telemetrySource], [role]: key || undefined } }));
  const changeTransform = (role: VisualStateRole, field: "scale" | "offset", value: number) => setTransformsBySource((current) => ({ ...current, [sourceMode]: { ...current[sourceMode], [role]: { scale: current[sourceMode][role]?.scale ?? 1, offset: current[sourceMode][role]?.offset ?? 0, [field]: Number.isFinite(value) ? value : field === "scale" ? 1 : 0 } } }));
  const changeCustomBinding = (nodeId: string, patch: Partial<MechanismNodeTelemetryBinding>) => setCustomBindingsBySource((current) => {
    const previous = current[telemetrySource][nodeId] ?? { channelKey: "", scale: 1, offset: 0 };
    const next = { ...previous, ...patch };
    return { ...current, [telemetrySource]: { ...current[telemetrySource], [nodeId]: next.channelKey ? next : undefined } };
  });
  const updateCustom = (definition: CustomMechanismDefinition) => { setCustomConfig({ definition: normalizeCustomMechanism(definition), error: "" }); setDesignerError(""); };
  const patchNode = (nodeId: string, patch: Partial<CustomMechanismNode>) => {
    try { updateCustom(normalizeCustomMechanism({ ...custom, nodes: custom.nodes.map((node) => node.id === nodeId ? { ...node, ...patch } : node) })); }
    catch (error) { setDesignerError(error instanceof Error ? error.message : String(error)); }
  };
  const moveNode = (nodeId: string, targetXM: number, targetYM: number) => {
    const node = custom.nodes.find((item) => item.id === nodeId);
    if (!node || !Number.isFinite(targetXM) || !Number.isFinite(targetYM)) return;
    const geometry = computeCustomMechanismGeometry(custom, {});
    const parent = node.parentId ? geometry.nodes.find((item) => item.id === node.parentId) : undefined;
    const parentX = parent?.xM ?? 0;
    const parentY = parent?.yM ?? 0;
    const parentAngle = parent?.worldAngleRad ?? 0;
    const dx = targetXM - parentX;
    const dy = targetYM - parentY;
    if (node.type === "fixed" || node.type === "bearing" || node.type === "load") {
      patchNode(nodeId, {
        offsetXM: Math.cos(parentAngle) * dx - Math.sin(parentAngle) * dy,
        offsetYM: Math.sin(parentAngle) * dx + Math.cos(parentAngle) * dy,
      });
      return;
    }
    if (node.type === "revolute" || node.type === "follower") {
      const worldAngle = Math.atan2(dx, dy);
      patchNode(nodeId, {
        lengthM: Math.max(0.001, Math.min(1_000, Math.hypot(dx, dy))),
        zeroRad: node.type === "revolute" && node.angleMode === "absolute" ? worldAngle : worldAngle - parentAngle,
      });
      return;
    }
    if (node.type === "slider-x" || node.type === "slider-y") {
      const axis = node.type === "slider-x" ? parentAngle : parentAngle + Math.PI / 2;
      patchNode(nodeId, { zeroM: Math.sin(axis) * dx + Math.cos(axis) * dy });
    }
  };
  const addNode = (type: CustomNodeType) => {
    try {
      const parentId = selectedNode?.id ?? custom.nodes[0]?.id;
      if (!parentId) return;
      const index = custom.nodes.length + 1;
      const names: Record<CustomNodeType, string> = { fixed: "固定点", revolute: "主动关节", "slider-x": "横滑块", "slider-y": "纵滑块", follower: "从动杆", bearing: "轴承", load: "负载" };
      const base = { parentId, name: `${names[type]} ${index}`, type } as Omit<CustomMechanismNode, "id">;
      const node = type === "revolute"
        ? { ...base, lengthM: 0.2, zeroRad: 0, angleMode: "relative" as const }
        : type === "follower"
          ? { ...base, lengthM: 0.18, zeroRad: 0 }
          : type === "bearing"
            ? { ...base, offsetXM: 0, offsetYM: 0, radiusM: 0.04 }
            : type === "load"
              ? { ...base, offsetXM: 0, offsetYM: 0.08, widthM: 0.12, heightM: 0.08, rotationRad: 0, loadShape: "block" as const }
              : type === "fixed"
                ? { ...base, offsetXM: 0.2, offsetYM: 0 }
                : { ...base, zeroM: 0 };
      const next = addCustomMechanismNode(custom, node);
      updateCustom(next);
      setSelectedNodeId(next.nodes[next.nodes.length - 1].id);
    } catch (error) { setDesignerError(error instanceof Error ? error.message : String(error)); }
  };
  const deleteNode = () => {
    if (!selectedNode?.parentId) return;
    try { const next = deleteCustomMechanismNode(custom, selectedNode.id); updateCustom(next); setSelectedNodeId(selectedNode.parentId); }
    catch (error) { setDesignerError(error instanceof Error ? error.message : String(error)); }
  };
  const changeParent = (parentId: string) => {
    if (!selectedNode?.parentId) return;
    try { updateCustom(reparentCustomMechanismNode(custom, selectedNode.id, parentId)); }
    catch (error) { setDesignerError(zh ? "这个连接会形成循环，请选择其他父节点。" : "That connection would create a cycle."); }
  };
  const importOfflineCsv = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > 50 * 1024 * 1024) { setCsvError(zh ? "CSV 不能超过 50 MiB。" : "CSV must be 50 MiB or smaller."); return; }
    try { const dataset = parseOfflineCsv(file.name, await file.text()); setOfflineDataset(dataset); setCsvError(""); selectTelemetrySource("offline"); }
    catch (error) { setCsvError(error instanceof Error ? error.message : String(error)); }
  };

  const modelTitle = isCustom ? custom.name : (zh ? MODEL_COPY[modelId].zh : MODEL_COPY[modelId].en);
  const sourceLabel = sourceMode === "live" ? (serialOpen ? (zh ? "串口实时" : "Serial live") : (zh ? "缓存" : "Cache")) : sourceMode === "offline" ? (offlineDataset?.fileName ?? "CSV") : (identificationSelectedReport ? reportId(identificationSelectedReport) : (zh ? "辨识模型" : "Identified model"));
  const identifiedGain = numberValue(readPath(identificationSelectedReport, "identification.gain"));
  const identifiedTau = numberValue(readPath(identificationSelectedReport, "identification.tauSeconds") ?? readPath(identificationSelectedReport, "identification.tau_seconds"));
  const identifiedDelay = numberValue(readPath(identificationSelectedReport, "identification.delaySeconds") ?? readPath(identificationSelectedReport, "identification.delay_seconds"));
  const identifiedNrmse = numberValue(readPath(identificationSelectedReport, "identification.validation.nrmse"));
  const identifiedR2 = numberValue(readPath(identificationSelectedReport, "identification.validation.r2"));
  const transferFunction = identifiedGain !== null && identifiedTau !== null
    ? `${formatNumber(identifiedGain, 4)} · e^(-${formatNumber(identifiedDelay ?? 0, 4)}s) / (${formatNumber(identifiedTau, 4)}s + 1)`
    : "-";

  const sourceControls = <>
    <select className="mapping-source-select" aria-label={zh ? "查看数据" : "View data"} value={sourceMode} onChange={(event) => { const mode = event.target.value as DataSourceMode; if (mode === "report") openReportMode(); else selectTelemetrySource(mode); }}><option value="report">{zh ? "辨识结果" : "Identification result"}</option><option value="live">{zh ? "实时串口 / 缓存" : "Serial / cache"}</option><option value="offline">{zh ? "离线 CSV" : "Offline CSV"}</option></select>
    {sourceMode === "live" && <p className={serialOpen || streamChannels.length ? "ready" : ""}>{serialOpen ? `${streamChannels.length} ${zh ? "个实时信号" : "live signals"}` : streamChannels.length ? `${streamChannels.length} ${zh ? "个缓存信号" : "cached signals"}` : (zh ? "等待串口数据" : "Waiting for serial data")}</p>}
    {sourceMode === "offline" && <><label className="mapping-file-picker"><input type="file" accept=".csv,text/csv,.txt,text/plain" onChange={(event) => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ""; void importOfflineCsv(file); }} /><span>{offlineDataset ? (zh ? "更换 CSV" : "Replace CSV") : (zh ? "选择 CSV" : "Choose CSV")}</span></label>{offlineDataset && <p className="ready">{offlineDataset.fileName} · {offlineDataset.channels.length} {zh ? "列" : "columns"} · {formatNumber(offlineDataset.durationMs / 1_000, 1)} s</p>}{csvError && <p className="mapping-inline-error">{csvError}</p>}</>}
    {sourceMode === "report" && <select value={identificationSelectedReport ? reportId(identificationSelectedReport) : ""} onChange={(event) => { const report = identificationReports.find((item, index) => reportId(item, index) === event.target.value); if (report) onSelectReport(report); resetPlayback(); }}><option value="">{zh ? "选择辨识结果" : "Select an identified model"}</option>{identificationReports.map((report, index) => <option key={reportId(report, index)} value={reportId(report, index)}>{reportId(report, index)}</option>)}</select>}
  </>;

  const mappingEditor = <div className="mapping-adjust-panel">
    {isTelemetrySource ? (isCustom ? movableNodes.map((node) => {
      const binding = customBindings[node.id];
      return <div className="mapping-node-binding" key={node.id}><label><span>{node.name}</span><select value={binding?.channelKey ?? ""} onChange={(event) => changeCustomBinding(node.id, { channelKey: event.target.value })}><option value="">{zh ? "未映射" : "Not mapped"}</option>{channels.map((channel) => <option key={channel.key} value={channel.key}>{channel.varId !== undefined ? `${channel.varId} · ` : ""}{channel.label}</option>)}</select></label>{binding?.channelKey && <div className="mapping-transform compact"><span /> <label><i>{zh ? "比例" : "Scale"}</i><input type="number" step="0.001" value={binding.scale ?? 1} onChange={(event) => changeCustomBinding(node.id, { scale: Number(event.target.value) })} /></label><label><i>{zh ? "零点" : "Offset"}</i><input type="number" step="0.001" value={binding.offset ?? 0} onChange={(event) => changeCustomBinding(node.id, { offset: Number(event.target.value) })} /></label></div>}</div>;
    }) : bindingRoles.map((role) => <div className="mapping-node-binding" key={role}><label><span>{zh ? ROLE_COPY[role].zh : ROLE_COPY[role].en}</span><select value={bindings[role] ?? ""} onChange={(event) => changeBinding(role, event.target.value)}><option value="">{zh ? "未映射" : "Not mapped"}</option>{channels.map((channel) => <option key={channel.key} value={channel.key}>{channel.varId !== undefined ? `${channel.varId} · ` : ""}{channel.label}</option>)}</select></label><div className="mapping-transform compact"><span /><label><i>{zh ? "比例" : "Scale"}</i><input type="number" step="0.001" value={transforms[role]?.scale ?? 1} onChange={(event) => changeTransform(role, "scale", Number(event.target.value))} /></label><label><i>{zh ? "零点" : "Offset"}</i><input type="number" step="0.001" value={transforms[role]?.offset ?? 0} onChange={(event) => changeTransform(role, "offset", Number(event.target.value))} /></label></div></div>)) : isCustom ? <><label><span>{zh ? "模型输出驱动" : "Model output"}</span><select value={reportNodeId} onChange={(event) => setReportNodeId(event.target.value)}>{movableNodes.map((node) => <option key={node.id} value={node.id}>{node.name}</option>)}</select></label><div className="mapping-transform compact"><span /><label><i>{zh ? "比例" : "Scale"}</i><input type="number" step="0.001" value={customReportTransform.scale} onChange={(event) => setCustomReportTransform((current) => ({ ...current, scale: Number(event.target.value) || 1 }))} /></label><label><i>{zh ? "零点" : "Offset"}</i><input type="number" step="0.001" value={customReportTransform.offset} onChange={(event) => setCustomReportTransform((current) => ({ ...current, offset: Number(event.target.value) || 0 }))} /></label></div></> : <><label><span>{zh ? "模型输出驱动" : "Model output"}</span><select value={reportRole} onChange={(event) => setReportRole(event.target.value as VisualStateRole)}>{reportRoles.map((role) => <option key={role} value={role}>{zh ? ROLE_COPY[role].zh : ROLE_COPY[role].en}</option>)}</select></label></>}
  </div>;

  const unifiedSidebar = <div className="mapping-sidebar unified">
    <header className="mapping-side-heading"><div><strong>OctoLab</strong><span>{zh ? "辨识 + 简化机构" : "Identification + mechanism"}</span></div><i className={identificationSelectedReport ? "ready" : ""}>{identificationSelectedReport ? "MODEL" : (zh ? "待辨识" : "READY")}</i></header>
    <section className="lab-section identify"><h3>{zh ? "系统辨识" : "System identification"}</h3><div className="lab-run-pair"><select aria-label={zh ? "训练数据" : "Training data"} value={identification.selectedTrainingId} onChange={(event) => identification.onSelectTraining(event.target.value)}><option value="">{zh ? "训练 Run" : "Training run"}</option>{identification.trainingRuns.map((run) => <option key={run.id} value={run.id}>{run.label}</option>)}</select><select aria-label={zh ? "验证数据" : "Validation data"} value={identification.selectedValidationId} onChange={(event) => identification.onSelectValidation(event.target.value)}><option value="">{zh ? "独立验证 Run" : "Validation run"}</option>{identification.validationRuns.map((run) => <option key={run.id} value={run.id}>{run.label}</option>)}</select></div><button type="button" className="identification-run-button" disabled={!identification.ready || identification.running || !identification.engineReady} onClick={identification.onRun}>{identification.running ? (zh ? "正在辨识…" : "Identifying…") : (zh ? "辨识传递函数" : "Identify transfer function")}</button>{!identification.ready && <button type="button" className="lab-demo-button" disabled={!identification.engineReady || identification.demoRunning} onClick={identification.onGenerateDemo}>{identification.demoRunning ? (zh ? "正在生成…" : "Generating…") : (zh ? "没有数据？生成演示数据" : "No data? Generate demo")}</button>}{identification.error && <p className="mapping-inline-error" role="alert">{identification.error}</p>}</section>
    <section className="lab-section mechanism"><h3>{zh ? "简化机构" : "Simplified mechanism"}</h3><div className="mapping-model-picker"><ModelThumbnail modelId={modelId} custom={custom} /><select value={modelId} onChange={(event) => { setModelId(event.target.value as VisualModelId); setEditingCustom(false); setMappingOpen(false); resetPlayback(); }}>{MODEL_IDS.map((id) => <option key={id} value={id}>{id === "custom-mechanism" ? custom.name : (zh ? MODEL_COPY[id].shortZh : MODEL_COPY[id].shortEn)}</option>)}</select></div>{isCustom && <button type="button" className={`mapping-edit-button${editingCustom ? " active" : ""}`} onClick={() => { setEditingCustom((value) => !value); setSelectedNodeId(selectedNodeId || custom.nodes[0]?.id || ""); }}>{editingCustom ? (zh ? "完成编辑" : "Finish editing") : (zh ? "编辑机构" : "Edit mechanism")}<span>{custom.nodes.length}/{CUSTOM_MECHANISM_MAX_NODES}</span></button>}</section>
    {!editingCustom && <section className="lab-section display"><h3>{zh ? "查看" : "View"}</h3>{sourceControls}<div className="mapping-side-actions"><button type="button" className="primary" disabled={!hasPlayback} onClick={() => setPlaying((value) => !value)}>{playing ? (zh ? "暂停" : "Pause") : (zh ? "播放" : "Play")}</button><button type="button" onClick={resetPlayback}>{zh ? "复位" : "Reset"}</button></div>{hasPlayback && <input className="mapping-scrubber" type="range" min="0" max={Math.max(0, playbackLength - 1)} value={Math.min(playbackIndex, Math.max(0, playbackLength - 1))} onInput={(event) => { setPlaying(false); setPlaybackIndex(Number(event.currentTarget.value)); }} aria-label={zh ? "回放位置" : "Playback position"} />}<details className="mapping-summary" open={mappingOpen} onToggle={(event) => setMappingOpen(event.currentTarget.open)}><summary>{zh ? `信号映射 ${mappedCount}/${mappingTotal}` : `Signal mapping ${mappedCount}/${mappingTotal}`}</summary>{mappingEditor}</details></section>}
    {!editingCustom && identificationSelectedReport && <section className="identification-result compact"><header><span>G(s)</span><strong>NRMSE {formatNumber(identifiedNrmse, 4)}</strong></header><code>{transferFunction}</code><small>R² {formatNumber(identifiedR2, 4)}</small></section>}
    <footer><span className={sourceReady || identificationSelectedReport ? "ready" : ""} />{zh ? "机构只显示实测与预测；不参与辨识" : "Mechanism visualizes measured and predicted data only"}</footer>
  </div>;

  const designerSidebar = <div className="mapping-sidebar designer">
    <header className="mapping-side-heading"><div><strong>{zh ? "机构组件" : "Mechanism parts"}</strong><span>{custom.nodes.length}/{CUSTOM_MECHANISM_MAX_NODES}</span></div><button type="button" className="mapping-done-button" onClick={() => setEditingCustom(false)}>{zh ? "完成" : "Done"}</button></header>
    <label className="designer-field"><span>{zh ? "机构名称" : "Name"}</span><input value={custom.name} maxLength={40} onChange={(event) => updateCustom(normalizeCustomMechanism({ ...custom, name: event.target.value }))} /></label>
    {selectedNode && <section className="designer-node-panel">
      <div className="designer-node-title"><span>{zh ? "当前组件" : "Selected part"}</span><select className="designer-node-select" aria-label={zh ? "当前组件" : "Selected part"} value={selectedNode.id} onChange={(event) => setSelectedNodeId(event.target.value)}>{custom.nodes.map((node) => <option key={node.id} value={node.id}>{node.name}</option>)}</select></div>
      <label className="designer-field"><span>{zh ? "名称" : "Name"}</span><input value={selectedNode.name} maxLength={40} onChange={(event) => patchNode(selectedNode.id, { name: event.target.value })} /></label>
      <label className="designer-field"><span>{zh ? "类型" : "Type"}</span><select value={selectedNode.type} onChange={(event) => patchNode(selectedNode.id, { type: event.target.value as CustomNodeType })}>{selectedNode.parentId && <option value="fixed">{zh ? "固定连接点" : "Fixed point"}</option>}<option value="revolute" disabled={!selectedNode.parentId}>{zh ? "主动转动关节" : "Driven revolute"}</option><option value="slider-x">{zh ? "主动水平滑块" : "Driven horizontal slider"}</option><option value="slider-y">{zh ? "主动垂直滑块" : "Driven vertical slider"}</option>{selectedNode.parentId && <><option value="follower">{zh ? "从动刚性杆" : "Passive follower"}</option><option value="bearing">{zh ? "轴承" : "Bearing"}</option><option value="load">{zh ? "负载物体" : "Load object"}</option></>}{!selectedNode.parentId && <option value="fixed">{zh ? "固定底座" : "Fixed base"}</option>}</select></label>
      {selectedNode.parentId && <label className="designer-field"><span>{zh ? "连接到" : "Parent"}</span><select value={selectedNode.parentId} onChange={(event) => changeParent(event.target.value)}>{custom.nodes.filter((node) => node.id !== selectedNode.id).map((node) => <option key={node.id} value={node.id}>{node.name}</option>)}</select></label>}
      {(selectedNode.type === "revolute" || selectedNode.type === "follower") && <><label className="designer-field unit"><span>{zh ? "长度" : "Length"}</span><input type="number" min="1" max="100000" value={Math.round((selectedNode.lengthM ?? 0.2) * 1000)} onChange={(event) => patchNode(selectedNode.id, { lengthM: Math.max(0.001, Number(event.target.value) / 1000) })} /><i>mm</i></label><label className="designer-field unit"><span>{selectedNode.type === "follower" ? (zh ? "方向" : "Direction") : (zh ? "零位" : "Zero")}</span><input type="number" value={Math.round((selectedNode.zeroRad ?? 0) * 180 / Math.PI * 100) / 100} onChange={(event) => patchNode(selectedNode.id, { zeroRad: Number(event.target.value) * Math.PI / 180 })} /><i>°</i></label></>}
      {selectedNode.type === "revolute" && <label className="designer-field"><span>{zh ? "角度方式" : "Angle mode"}</span><select value={selectedNode.angleMode ?? "relative"} onChange={(event) => patchNode(selectedNode.id, { angleMode: event.target.value as "relative" | "absolute" })}><option value="relative">{zh ? "相对父节点" : "Relative to parent"}</option><option value="absolute">{zh ? "相对世界" : "World absolute"}</option></select></label>}
      {(selectedNode.type === "slider-x" || selectedNode.type === "slider-y") && <label className="designer-field unit"><span>{zh ? "初始位置" : "Initial position"}</span><input type="number" value={Math.round((selectedNode.zeroM ?? 0) * 1000)} onChange={(event) => patchNode(selectedNode.id, { zeroM: Number(event.target.value) / 1000 })} /><i>mm</i></label>}
      {(selectedNode.type === "fixed" || selectedNode.type === "bearing" || selectedNode.type === "load") && <div className="designer-offset-grid"><label className="designer-field unit"><span>X</span><input type="number" value={Math.round((selectedNode.offsetXM ?? 0) * 1000)} onChange={(event) => patchNode(selectedNode.id, { offsetXM: Number(event.target.value) / 1000 })} /><i>mm</i></label><label className="designer-field unit"><span>Y</span><input type="number" value={Math.round((selectedNode.offsetYM ?? 0) * 1000)} onChange={(event) => patchNode(selectedNode.id, { offsetYM: Number(event.target.value) / 1000 })} /><i>mm</i></label></div>}
      {selectedNode.type === "bearing" && <label className="designer-field unit"><span>{zh ? "外径" : "Diameter"}</span><input type="number" min="2" value={Math.round((selectedNode.radiusM ?? 0.04) * 2000)} onChange={(event) => patchNode(selectedNode.id, { radiusM: Math.max(0.001, Number(event.target.value) / 2000) })} /><i>mm</i></label>}
      {selectedNode.type === "load" && <><label className="designer-field"><span>{zh ? "形状" : "Shape"}</span><select value={selectedNode.loadShape ?? "block"} onChange={(event) => patchNode(selectedNode.id, { loadShape: event.target.value as CustomLoadShape })}><option value="block">{zh ? "方块" : "Block"}</option><option value="disk">{zh ? "圆盘" : "Disk"}</option><option value="ring">{zh ? "圆环" : "Ring"}</option><option value="capsule">{zh ? "胶囊体" : "Capsule"}</option><option value="triangle">{zh ? "三角体" : "Triangle"}</option><option value="flywheel">{zh ? "飞轮" : "Flywheel"}</option></select></label><div className="designer-offset-grid"><label className="designer-field unit"><span>W</span><input type="number" min="1" value={Math.round((selectedNode.widthM ?? 0.12) * 1000)} onChange={(event) => patchNode(selectedNode.id, { widthM: Math.max(0.001, Number(event.target.value) / 1000) })} /><i>mm</i></label><label className="designer-field unit"><span>H</span><input type="number" min="1" value={Math.round((selectedNode.heightM ?? 0.08) * 1000)} onChange={(event) => patchNode(selectedNode.id, { heightM: Math.max(0.001, Number(event.target.value) / 1000) })} /><i>mm</i></label></div><label className="designer-field unit"><span>{zh ? "旋转" : "Rotate"}</span><input type="number" value={Math.round((selectedNode.rotationRad ?? 0) * 180 / Math.PI)} onChange={(event) => patchNode(selectedNode.id, { rotationRad: Number(event.target.value) * Math.PI / 180 })} /><i>°</i></label></>}
      {motionForMechanismNode(selectedNode) && isTelemetrySource && <label className="designer-field"><span>{zh ? "数据通道" : "Data channel"}</span><select value={customBindings[selectedNode.id]?.channelKey ?? ""} onChange={(event) => changeCustomBinding(selectedNode.id, { channelKey: event.target.value })}><option value="">{zh ? "自动 / 未映射" : "Auto / unmapped"}</option>{channels.map((channel) => <option key={channel.key} value={channel.key}>{channel.label}</option>)}</select></label>}
      {selectedNode.parentId && <button type="button" className="designer-delete" onClick={deleteNode}>{zh ? "删除组件" : "Delete part"}</button>}
    </section>}
    <section className="designer-add"><h3>{zh ? "添加到当前组件" : "Attach to selected part"}</h3><div><button type="button" disabled={custom.nodes.length >= CUSTOM_MECHANISM_MAX_NODES} onClick={() => addNode("revolute")}><i className="part-icon joint" />{zh ? "主动关节" : "Joint"}</button><button type="button" disabled={custom.nodes.length >= CUSTOM_MECHANISM_MAX_NODES} onClick={() => addNode("follower")}><i className="part-icon follower" />{zh ? "从动杆" : "Follower"}</button><button type="button" disabled={custom.nodes.length >= CUSTOM_MECHANISM_MAX_NODES} onClick={() => addNode("bearing")}><i className="part-icon bearing" />{zh ? "轴承" : "Bearing"}</button><button type="button" disabled={custom.nodes.length >= CUSTOM_MECHANISM_MAX_NODES} onClick={() => addNode("load")}><i className="part-icon load" />{zh ? "负载" : "Load"}</button><button type="button" disabled={custom.nodes.length >= CUSTOM_MECHANISM_MAX_NODES} onClick={() => addNode("slider-x")}><i className="part-icon slider" />{zh ? "横滑块" : "X slide"}</button><button type="button" disabled={custom.nodes.length >= CUSTOM_MECHANISM_MAX_NODES} onClick={() => addNode("slider-y")}><i className="part-icon slider vertical" />{zh ? "纵滑块" : "Y slide"}</button><button type="button" disabled={custom.nodes.length >= CUSTOM_MECHANISM_MAX_NODES} onClick={() => addNode("fixed")}><i className="part-icon fixed" />{zh ? "连接点" : "Point"}</button></div></section>
    {(designerError || customConfig.error) && <p className="mapping-inline-error">{designerError || customConfig.error}</p>}
    <footer><span className="ready" />{zh ? "点画布节点即可编辑；支持树状分支" : "Select a canvas node; branches are supported"}</footer>
  </div>;

  return <section className={`mapping-workbench${editingCustom ? " designer-mode" : ""}`}>
    {sidePanelHost && createPortal(editingCustom ? designerSidebar : unifiedSidebar, sidePanelHost)}
    <header className="mapping-workspace-heading"><div><span>OCTOLAB / MODEL LAB</span><h1>{editingCustom ? (zh ? "简化模型实验室" : "Simplified Model Lab") : sourceMode === "report" ? (zh ? "辨识模型" : "Identified model") : modelTitle}</h1><p>{editingCustom ? (zh ? "拖动组件，自由组合主动关节、从动件、轴承和负载" : "Drag and combine driven joints, passive parts, bearings and loads") : sourceMode === "report" && identificationSelectedReport ? `G(s) = ${transferFunction}` : (zh ? "一个画布完成机构搭建、系统辨识与模型拟合" : "Build, identify and inspect the model on one canvas")}</p></div><div className={`mapping-source-status ${sourceReady || editingCustom ? "ready" : ""}`}><i />{editingCustom ? `${custom.nodes.length}/${CUSTOM_MECHANISM_MAX_NODES}` : sourceLabel}</div></header>
    <div className={`mapping-stage ${editingCustom ? "designer-stage" : sourceMode}`}>
      {editingCustom ? <CustomMechanismCanvas definition={custom} signals={{}} editing selectedNodeId={selectedNodeId} onSelectNode={setSelectedNodeId} onMoveNode={moveNode} /> : isTelemetrySource ? <><div className="mapping-live-values"><span>t <strong>{formatNumber(telemetryRelativeSeconds, 2)} s</strong></span><span>{primaryLabel} <strong>{formatNumber(primaryValue)}</strong></span><span>{zh ? "输入" : "Input"} <strong>{formatNumber(auxiliaryFrame.control)}</strong></span></div><div className="mapping-state-coverage">{mappedCount}/{mappingTotal}</div><MechanismScene modelId={modelId} state={presetFrame.state} mappedRoles={presetFrame.mappedRoles} custom={custom} customSignals={isCustom ? customFrame.nodeValues : undefined} />{!hasTelemetryData && <div className="mapping-empty"><strong>{zh ? "先搭机构，再选择数据" : "Build the mechanism, then choose data"}</strong><span>{zh ? "没有信号时也可以自由编辑；机构不会参与辨识计算。" : "The mechanism remains editable without data and never enters the identification calculation."}</span></div>}</> : hasReportData ? <><div className="mapping-report-time">t = {formatNumber(reportTime, 2)} s</div><div className="mapping-compare identification-compare"><figure><figcaption><b>{zh ? "实测" : "Measured"}</b><span>{zh ? "独立验证数据" : "Validation data"}</span></figcaption><MechanismScene modelId={modelId} state={measuredState} mappedRoles={isCustom ? [] : [reportRole]} custom={custom} customSignals={isCustom ? measuredSignals : undefined} compact /><output>{formatNumber(identifiedSample?.actual)}</output></figure><figure className="predicted"><figcaption><b>{zh ? "模型" : "Model"}</b><span>{zh ? "传递函数预测" : "Transfer-function prediction"}</span></figcaption><MechanismScene modelId={modelId} state={predictedState} mappedRoles={isCustom ? [] : [reportRole]} custom={custom} customSignals={isCustom ? predictedSignals : undefined} compact /><output>{formatNumber(identifiedSample?.predicted)}</output></figure></div><p className="mapping-report-note">{zh ? "同一时刻对比实测与预测；从动件和负载只跟随运动。" : "Measured and predicted motion are time-aligned; passive parts and loads only follow the motion."}</p></> : <div className="mapping-empty"><strong>{zh ? "还没有辨识结果" : "No identification result yet"}</strong><span>{zh ? "左侧可以直接生成演示数据，或选择训练与验证 Run。" : "Generate demo data or select training and validation runs on the left."}</span></div>}
    </div>
    {!editingCustom && <section className="mapping-response"><header><strong>{sourceMode === "report" ? (zh ? "模型拟合" : "Model fit") : (zh ? "数据曲线" : "Data trace")}</strong><div className="mapping-legend">{(isTelemetrySource ? telemetryLines : reportLines).filter((line) => line.points.length > 1).map((line) => <span key={line.key} className={line.kind}>{line.label}</span>)}</div></header><ComparisonPlot lines={isTelemetrySource ? telemetryLines : reportLines} /></section>}
  </section>;
}

export default OctoLabPhysicsExperienceV2;
