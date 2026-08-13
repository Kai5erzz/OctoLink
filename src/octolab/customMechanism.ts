import type { VisualStateRole } from "./telemetryMapping";

export const CUSTOM_MECHANISM_ID = "custom-mechanism" as const;
export const CUSTOM_MECHANISM_SCHEMA = "octolab.custom-mechanism/v3" as const;
const LEGACY_SCHEMA = "octolab.custom-mechanism/v1";
const TREE_SCHEMA = "octolab.custom-mechanism/v2";
export const CUSTOM_MECHANISM_MAX_NODES = 32;

export type CustomMechanismBase = "fixed" | "slider-x";
export type CustomAngleMode = "relative" | "absolute";
export type CustomLoadShape = "disk" | "ring" | "block" | "capsule" | "triangle" | "flywheel";
export type CustomNodeType = "fixed" | "revolute" | "slider-x" | "slider-y" | "follower" | "bearing" | "load";

export interface CustomChannelBinding { channel: string; scale?: number; offset?: number; }
export interface CustomMechanismNode {
  id: string;
  name: string;
  type: CustomNodeType;
  parentId?: string;
  lengthM?: number;
  zeroRad?: number;
  angleMode?: CustomAngleMode;
  zeroM?: number;
  offsetXM?: number;
  offsetYM?: number;
  radiusM?: number;
  widthM?: number;
  heightM?: number;
  rotationRad?: number;
  loadShape?: CustomLoadShape;
  channel?: CustomChannelBinding;
}

/**
 * `base` / `jointCount` / `linkLengthsM` / `angleMode` remain a projection of
 * the primary chain solely for V1 UI compatibility. New callers use `nodes`.
 */
export interface CustomMechanismDefinition {
  id: string;
  name: string;
  nodes: readonly CustomMechanismNode[];
  base: CustomMechanismBase;
  jointCount: 1 | 2 | 3 | 4;
  linkLengthsM: readonly number[];
  angleMode: CustomAngleMode;
}

interface CustomMechanismDocument { schemaVersion: typeof CUSTOM_MECHANISM_SCHEMA; updatedAt: string; mechanism: CustomMechanismDefinition; }
interface LegacyDefinition { id?: unknown; name?: unknown; base?: unknown; jointCount?: unknown; linkLengthsM?: unknown; angleMode?: unknown; }
interface LegacyDocument { schemaVersion: typeof LEGACY_SCHEMA; updatedAt?: unknown; mechanism: LegacyDefinition; }

export interface CustomGeometryPoint { xM: number; yM: number; }
export interface CustomNodeGeometry extends CustomGeometryPoint {
  id: string;
  parentId?: string;
  type: CustomNodeType;
  worldAngleRad: number;
  mapped: boolean;
  unknown: boolean;
}
export interface CustomMechanismGeometry {
  base: CustomGeometryPoint;
  joints: readonly CustomGeometryPoint[];
  worldAnglesRad: readonly number[];
  nodes: readonly CustomNodeGeometry[];
}
export type CustomMechanismSignals = Readonly<Record<string, number | null | undefined>>;

export const DEFAULT_CUSTOM_MECHANISM: CustomMechanismDefinition = buildDefinition("custom-main", "我的机构", [
  { id: "base", name: "Base", type: "fixed" },
  { id: "joint-1", name: "Joint 1", type: "revolute", parentId: "base", lengthM: 0.32, zeroRad: 0, angleMode: "relative" },
  { id: "bearing-1", name: "Bearing", type: "bearing", parentId: "joint-1", offsetXM: 0, offsetYM: 0, radiusM: 0.045 },
  { id: "joint-2", name: "Joint 2", type: "revolute", parentId: "joint-1", lengthM: 0.24, zeroRad: 0, angleMode: "relative" },
  { id: "load-1", name: "Load", type: "load", parentId: "joint-2", offsetXM: 0, offsetYM: 0, widthM: 0.13, heightM: 0.09, rotationRad: 0, loadShape: "block" },
]);

const legacyStateIndex: Partial<Record<VisualStateRole, number>> = { position: 0, angle1: 2, angle2: 4, angle3: 6, angle4: 8 };
function finite(value: unknown): value is number { return typeof value === "number" && Number.isFinite(value); }
function positive(value: unknown): value is number { return finite(value) && value > 0 && value <= 1_000; }
function nodeOffset(record: Record<string, unknown>, node: CustomMechanismNode): void {
  node.offsetXM = finite(record.offsetXM) ? record.offsetXM : 0;
  node.offsetYM = finite(record.offsetYM) ? record.offsetYM : 0;
}
function cleanText(value: unknown, fallback: string, maximum: number): string { return typeof value === "string" && value.trim() ? value.trim().slice(0, maximum) : fallback; }
function cleanId(value: unknown, fallback: string): string { return cleanText(value, fallback, 80).replace(/[^a-zA-Z0-9_-]/g, "-") || fallback; }

function nodeBinding(value: unknown): CustomChannelBinding | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const channel = typeof record.channel === "string" ? record.channel.trim() : "";
  if (!channel || channel.length > 160) return undefined;
  return { channel, ...(finite(record.scale) ? { scale: record.scale } : {}), ...(finite(record.offset) ? { offset: record.offset } : {}) };
}

function normalizeNode(value: unknown, index: number): CustomMechanismNode {
  const record = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const type: CustomNodeType = ["revolute", "slider-x", "slider-y", "follower", "bearing", "load"].includes(String(record.type)) ? record.type as CustomNodeType : "fixed";
  const node: CustomMechanismNode = { id: cleanId(record.id, `node-${index + 1}`), name: cleanText(record.name, `Node ${index + 1}`, 40), type };
  if (typeof record.parentId === "string" && record.parentId.trim()) node.parentId = cleanId(record.parentId, "");
  if (type === "fixed" || type === "bearing" || type === "load") nodeOffset(record, node);
  if (type === "revolute") {
    node.lengthM = positive(record.lengthM) ? record.lengthM : 0.2;
    node.zeroRad = finite(record.zeroRad) ? record.zeroRad : 0;
    node.angleMode = record.angleMode === "absolute" ? "absolute" : "relative";
  }
  if (type === "follower") {
    node.lengthM = positive(record.lengthM) ? record.lengthM : 0.2;
    node.zeroRad = finite(record.zeroRad) ? record.zeroRad : 0;
  }
  if (type === "slider-x" || type === "slider-y") node.zeroM = finite(record.zeroM) ? record.zeroM : 0;
  if (type === "bearing") node.radiusM = positive(record.radiusM) ? record.radiusM : 0.04;
  if (type === "load") {
    node.widthM = positive(record.widthM) ? record.widthM : 0.12;
    node.heightM = positive(record.heightM) ? record.heightM : 0.08;
    node.rotationRad = finite(record.rotationRad) ? record.rotationRad : 0;
    node.loadShape = ["disk", "ring", "block", "capsule", "triangle", "flywheel"].includes(String(record.loadShape)) ? record.loadShape as CustomLoadShape : "block";
  }
  const channel = nodeBinding(record.channel);
  if (channel) node.channel = channel;
  return node;
}

function primaryChain(nodes: readonly CustomMechanismNode[]): CustomMechanismNode[] {
  const root = nodes.find((node) => !node.parentId);
  if (!root) return [];
  const result: CustomMechanismNode[] = [];
  let cursor = root;
  const visited = new Set<string>();
  while (cursor && !visited.has(cursor.id)) {
    visited.add(cursor.id);
    if (cursor.type === "revolute") result.push(cursor);
    const children = nodes.filter((node) => node.parentId === cursor.id);
    cursor = children[0];
  }
  return result;
}

function buildDefinition(id: string, name: string, sourceNodes: readonly CustomMechanismNode[]): CustomMechanismDefinition {
  const nodes = sourceNodes.slice(0, CUSTOM_MECHANISM_MAX_NODES).map((node, index) => normalizeNode(node, index));
  const chain = primaryChain(nodes);
  const baseNode = nodes.find((node) => !node.parentId);
  const base: CustomMechanismBase = baseNode?.type === "slider-x" ? "slider-x" : "fixed";
  const jointCount = Math.max(1, Math.min(4, chain.length || 1)) as 1 | 2 | 3 | 4;
  const linkLengthsM = Array.from({ length: jointCount }, (_, index) => chain[index]?.lengthM ?? 0.2);
  return { id: cleanId(id, "custom-main"), name: cleanText(name, "我的机构", 40), nodes, base, jointCount, linkLengthsM, angleMode: chain[0]?.angleMode ?? "relative" };
}

function legacyNodes(value: LegacyDefinition): CustomMechanismNode[] {
  const count = typeof value.jointCount === "number" && Number.isInteger(value.jointCount) ? Math.max(1, Math.min(4, value.jointCount)) : 2;
  const lengths = Array.isArray(value.linkLengthsM) ? value.linkLengthsM : [];
  const rootType: CustomNodeType = value.base === "slider-x" ? "slider-x" : "fixed";
  const nodes: CustomMechanismNode[] = [{ id: "base", name: "Base", type: rootType, ...(rootType === "slider-x" ? { zeroM: 0 } : {}) }];
  let parentId = "base";
  for (let index = 0; index < count; index += 1) {
    const id = `joint-${index + 1}`;
    nodes.push({ id, name: `Joint ${index + 1}`, type: "revolute", parentId, lengthM: positive(lengths[index]) ? lengths[index] : 0.2, zeroRad: 0, angleMode: value.angleMode === "absolute" ? "absolute" : "relative" });
    parentId = id;
  }
  return nodes;
}

function applyLegacyProjection(nodes: readonly CustomMechanismNode[], value: LegacyDefinition): CustomMechanismNode[] {
  const next = nodes.map((node) => ({ ...node }));
  const root = next.find((node) => !node.parentId);
  if (!root) return next;
  if (value.base === "fixed" || value.base === "slider-x") {
    root.type = value.base;
    if (root.type === "slider-x" && !finite(root.zeroM)) root.zeroM = 0;
  }
  const chain = primaryChain(next);
  const requestedCount = typeof value.jointCount === "number" && Number.isInteger(value.jointCount) ? Math.max(1, Math.min(4, value.jointCount)) : chain.length;
  if (requestedCount < chain.length) {
    const removed = chain.slice(requestedCount).map((node) => node.id);
    const tailParent = requestedCount > 0 ? chain[requestedCount - 1].id : root.id;
    const retained = next.filter((node) => !removed.includes(node.id));
    retained.forEach((node) => { if (node.parentId && removed.includes(node.parentId)) node.parentId = tailParent; });
    next.splice(0, next.length, ...retained);
  } else if (requestedCount > chain.length) {
    let parentId = chain[chain.length - 1]?.id ?? root.id;
    for (let index = chain.length; index < requestedCount; index += 1) {
      const id = `joint-${index + 1}`;
      next.push({ id, name: `Joint ${index + 1}`, type: "revolute", parentId, lengthM: 0.2, zeroRad: 0, angleMode: "relative" });
      parentId = id;
    }
  }
  const adjustedChain = primaryChain(next);
  const lengths = Array.isArray(value.linkLengthsM) ? value.linkLengthsM : [];
  adjustedChain.forEach((node, index) => {
    if (positive(lengths[index])) node.lengthM = lengths[index];
    if (value.angleMode === "relative" || value.angleMode === "absolute") node.angleMode = value.angleMode;
  });
  return next;
}

/** Forgiving normalizer for editors and legacy callers; use validate for import boundaries. */
export function normalizeCustomMechanism(value: Partial<CustomMechanismDefinition>): CustomMechanismDefinition {
  const record = value as Partial<CustomMechanismDefinition & LegacyDefinition>;
  const nodes = Array.isArray(record.nodes) && record.nodes.length
    ? record.nodes.map(normalizeNode)
    : legacyNodes(record);
  return buildDefinition(cleanId(record.id, DEFAULT_CUSTOM_MECHANISM.id), cleanText(record.name, DEFAULT_CUSTOM_MECHANISM.name, 40), nodes);
}

export function validateCustomMechanism(value: CustomMechanismDefinition): CustomMechanismDefinition {
  const normalized = normalizeCustomMechanism(value);
  if (!Array.isArray(value.nodes) || value.nodes.length < 1 || value.nodes.length > CUSTOM_MECHANISM_MAX_NODES) throw new Error("mechanism must contain 1 to 32 nodes");
  if (new Set(normalized.nodes.map((node) => node.id)).size !== normalized.nodes.length) throw new Error("mechanism contains duplicate node ids");
  const rootNodes = normalized.nodes.filter((node) => !node.parentId);
  if (rootNodes.length !== 1 || !["fixed", "slider-x", "slider-y"].includes(rootNodes[0].type)) throw new Error("mechanism must have exactly one base node");
  const byId = new Map(normalized.nodes.map((node) => [node.id, node]));
  for (const node of normalized.nodes) {
    if (node.parentId && !byId.has(node.parentId)) throw new Error(`node ${node.id} has an orphan parent`);
    const walked = new Set<string>(); let cursor: CustomMechanismNode | undefined = node;
    while (cursor?.parentId) {
      if (walked.has(cursor.id)) throw new Error("mechanism contains a parent cycle");
      walked.add(cursor.id); cursor = byId.get(cursor.parentId);
    }
    if (node.type === "revolute" && (!positive(node.lengthM) || !finite(node.zeroRad) || (node.angleMode !== "relative" && node.angleMode !== "absolute"))) throw new Error(`invalid revolute node ${node.id}`);
    if (node.type === "follower" && (!positive(node.lengthM) || !finite(node.zeroRad))) throw new Error(`invalid follower node ${node.id}`);
    if ((node.type === "slider-x" || node.type === "slider-y") && !finite(node.zeroM)) throw new Error(`invalid slider node ${node.id}`);
    if ((node.type === "fixed" || node.type === "bearing" || node.type === "load") && (!finite(node.offsetXM) || !finite(node.offsetYM))) throw new Error(`invalid passive node ${node.id}`);
    if (node.type === "bearing" && !positive(node.radiusM)) throw new Error(`invalid bearing node ${node.id}`);
    if (node.type === "load" && (!positive(node.widthM) || !positive(node.heightM) || !finite(node.rotationRad) || !node.loadShape)) throw new Error(`invalid load node ${node.id}`);
  }
  return normalized;
}

export function serializeCustomMechanism(definition: CustomMechanismDefinition): string {
  const mechanism = validateCustomMechanism(definition);
  const document: CustomMechanismDocument = { schemaVersion: CUSTOM_MECHANISM_SCHEMA, updatedAt: new Date().toISOString(), mechanism };
  return JSON.stringify(document);
}

export function parseCustomMechanismDocument(raw: string): CustomMechanismDefinition {
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("invalid custom mechanism document");
  const document = parsed as Record<string, unknown>;
  if (document.schemaVersion === CUSTOM_MECHANISM_SCHEMA || document.schemaVersion === TREE_SCHEMA) return validateCustomMechanism(document.mechanism as CustomMechanismDefinition);
  if (document.schemaVersion === LEGACY_SCHEMA) {
    const legacy = document.mechanism as LegacyDefinition | undefined;
    if (!legacy || typeof legacy !== "object") throw new Error("invalid legacy custom mechanism");
    return validateCustomMechanism(buildDefinition(cleanId(legacy.id, "custom-main"), cleanText(legacy.name, "我的机构", 40), legacyNodes(legacy)));
  }
  throw new Error("unsupported custom mechanism schema");
}

/** Deliberately retain the V1 key: a V2 document replaces it after migration. */
export function customMechanismStorageKey(scope: string | null | undefined): string {
  const input = scope?.trim() || "default"; let hash = 2_166_136_261;
  for (let index = 0; index < input.length; index += 1) { hash ^= input.charCodeAt(index); hash = Math.imul(hash, 16_777_619); }
  return `octolab.custom-mechanism.v1.${(hash >>> 0).toString(16).padStart(8, "0")}`;
}
export const legacyCustomMechanismStorageKey = customMechanismStorageKey;

export function customVisualRoles(definition: CustomMechanismDefinition): VisualStateRole[] {
  const chain = primaryChain(definition.nodes); const result: VisualStateRole[] = [];
  if (definition.nodes.some((node) => node.type === "slider-x" || node.type === "slider-y")) result.push("position");
  chain.slice(0, 4).forEach((_, index) => result.push(`angle${index + 1}` as VisualStateRole));
  return result;
}

function valueForNode(node: CustomMechanismNode, input: readonly number[] | CustomMechanismSignals, legacyOrdinal: number): { value: number; mapped: boolean } {
  if (Array.isArray(input)) {
    const role = node.type === "revolute" ? `angle${legacyOrdinal}` as VisualStateRole : "position";
    const value = legacyStateIndex[role] === undefined ? undefined : input[legacyStateIndex[role]!];
    return { value: finite(value) ? value : 0, mapped: finite(value) };
  }
  const direct = (input as CustomMechanismSignals)[node.id];
  if (finite(direct)) return { value: direct, mapped: true };
  if (!node.channel) return { value: 0, mapped: false };
  const raw = (input as CustomMechanismSignals)[node.channel.channel];
  return { value: finite(raw) ? raw * (node.channel.scale ?? 1) + (node.channel.offset ?? 0) : 0, mapped: finite(raw) };
}

export function computeCustomMechanismGeometry(definition: CustomMechanismDefinition, input: readonly number[] | CustomMechanismSignals): CustomMechanismGeometry {
  const mechanism = validateCustomMechanism(definition); const byId = new Map(mechanism.nodes.map((node) => [node.id, node]));
  const calculated = new Map<string, CustomNodeGeometry>(); const ordered: CustomNodeGeometry[] = []; let revoluteOrdinal = 0;
  const visit = (node: CustomMechanismNode): void => {
    const parent = node.parentId ? calculated.get(node.parentId) : undefined;
    const parentX = parent?.xM ?? 0; const parentY = parent?.yM ?? 0; const parentAngle = parent?.worldAngleRad ?? 0;
    if (node.type === "revolute") revoluteOrdinal += 1;
    const reading = valueForNode(node, input, revoluteOrdinal);
    let xM = parentX; let yM = parentY; let worldAngleRad = parentAngle;
    if (node.type === "fixed" || node.type === "bearing" || node.type === "load") {
      const localX = node.offsetXM ?? 0;
      const localY = node.offsetYM ?? 0;
      xM += Math.cos(parentAngle) * localX + Math.sin(parentAngle) * localY;
      yM += -Math.sin(parentAngle) * localX + Math.cos(parentAngle) * localY;
      if (node.type === "load") worldAngleRad = parentAngle + (node.rotationRad ?? 0);
    }
    else if (node.type === "revolute") { worldAngleRad = (node.angleMode === "absolute" ? 0 : parentAngle) + (node.zeroRad ?? 0) + reading.value; xM += Math.sin(worldAngleRad) * (node.lengthM ?? 0); yM += Math.cos(worldAngleRad) * (node.lengthM ?? 0); }
    else if (node.type === "follower") { worldAngleRad = parentAngle + (node.zeroRad ?? 0); xM += Math.sin(worldAngleRad) * (node.lengthM ?? 0); yM += Math.cos(worldAngleRad) * (node.lengthM ?? 0); }
    else if (node.type === "slider-x" || node.type === "slider-y") { const displacement = (node.zeroM ?? 0) + reading.value; const axis = node.type === "slider-x" ? parentAngle : parentAngle + Math.PI / 2; xM += Math.sin(axis) * displacement; yM += Math.cos(axis) * displacement; }
    const passive = node.type === "fixed" || node.type === "follower" || node.type === "bearing" || node.type === "load";
    const geometry: CustomNodeGeometry = { id: node.id, ...(node.parentId ? { parentId: node.parentId } : {}), type: node.type, xM, yM, worldAngleRad, mapped: passive ? true : reading.mapped, unknown: !passive && !reading.mapped };
    calculated.set(node.id, geometry); ordered.push(geometry);
    mechanism.nodes.filter((candidate) => candidate.parentId === node.id).forEach(visit);
  };
  visit(byId.get(mechanism.nodes.find((node) => !node.parentId)!.id)!);
  const root = ordered[0]; const revolutes = ordered.filter((node) => node.type === "revolute");
  return { base: { xM: root.xM, yM: root.yM }, joints: revolutes.map((node) => ({ xM: node.xM, yM: node.yM })), worldAnglesRad: revolutes.map((node) => node.worldAngleRad), nodes: ordered };
}

export function addCustomMechanismNode(definition: CustomMechanismDefinition, node: Omit<CustomMechanismNode, "id"> & { id?: string }): CustomMechanismDefinition {
  const current = validateCustomMechanism(definition); if (current.nodes.length >= CUSTOM_MECHANISM_MAX_NODES) throw new Error("mechanism node limit is 32");
  let ordinal = current.nodes.length + 1;
  while (current.nodes.some((item) => item.id === `node-${ordinal}`)) ordinal += 1;
  const id = cleanId(node.id, `node-${ordinal}`); if (current.nodes.some((item) => item.id === id)) throw new Error("node id already exists");
  return validateCustomMechanism(buildDefinition(current.id, current.name, [...current.nodes, { ...node, id }]));
}
export function deleteCustomMechanismNode(definition: CustomMechanismDefinition, nodeId: string): CustomMechanismDefinition {
  const current = validateCustomMechanism(definition); const target = current.nodes.find((node) => node.id === nodeId); if (!target || !target.parentId) throw new Error("root node cannot be deleted");
  const children = current.nodes.filter((node) => node.parentId === nodeId).map((node) => ({ ...node, parentId: target.parentId }));
  return validateCustomMechanism(buildDefinition(current.id, current.name, [...current.nodes.filter((node) => node.id !== nodeId && node.parentId !== nodeId), ...children]));
}
export function reparentCustomMechanismNode(definition: CustomMechanismDefinition, nodeId: string, parentId: string): CustomMechanismDefinition {
  const current = validateCustomMechanism(definition); if (nodeId === parentId || !current.nodes.some((node) => node.id === parentId)) throw new Error("invalid new parent");
  const nodes = current.nodes.map((node) => node.id === nodeId ? { ...node, parentId } : node);
  return validateCustomMechanism(buildDefinition(current.id, current.name, nodes));
}

function close(left: number, right: number): boolean { return Math.abs(left - right) < 1e-9; }
export function runCustomMechanismSelfCheck(): { passed: true; checks: string[] } {
  const branch = validateCustomMechanism(buildDefinition("branch", "Branch", [{ id: "base", name: "Base", type: "fixed" }, { id: "a", name: "A", type: "revolute", parentId: "base", lengthM: 1, zeroRad: 0, angleMode: "relative", channel: { channel: "a" } }, { id: "b", name: "B", type: "revolute", parentId: "base", lengthM: 2, zeroRad: 0, angleMode: "relative", channel: { channel: "b" } }, { id: "slide", name: "Slide", type: "slider-y", parentId: "a", zeroM: 0.5, channel: { channel: "s" } }]));
  const geometry = computeCustomMechanismGeometry(branch, { a: Math.PI / 2, b: 0, s: 0.25 });
  if (!close(geometry.nodes.find((node) => node.id === "a")!.xM, 1) || !close(geometry.nodes.find((node) => node.id === "b")!.yM, 2) || geometry.nodes.find((node) => node.id === "slide")!.unknown) throw new Error("branch or slider geometry failed");
  const unknown = computeCustomMechanismGeometry(branch, { a: 0 }); if (!unknown.nodes.find((node) => node.id === "b")!.unknown) throw new Error("missing channel was represented as mapped");
  const passive = validateCustomMechanism(buildDefinition("passive", "Passive", [
    { id: "base", name: "Base", type: "fixed" },
    { id: "drive", name: "Drive", type: "revolute", parentId: "base", lengthM: 1, zeroRad: 0, angleMode: "relative", channel: { channel: "drive" } },
    { id: "follower", name: "Follower", type: "follower", parentId: "drive", lengthM: 0.5, zeroRad: Math.PI / 6 },
    { id: "bearing", name: "Bearing", type: "bearing", parentId: "follower", offsetXM: 0.1, offsetYM: 0, radiusM: 0.04, channel: { channel: "missing-bearing" } },
    { id: "load", name: "Load", type: "load", parentId: "follower", offsetXM: 0, offsetYM: 0.2, widthM: 0.12, heightM: 0.08, rotationRad: Math.PI / 12, loadShape: "block", channel: { channel: "missing-load" } },
  ]));
  const passiveGeometry = computeCustomMechanismGeometry(passive, { drive: Math.PI / 3 });
  const driveNode = passiveGeometry.nodes.find((node) => node.id === "drive")!;
  const followerNode = passiveGeometry.nodes.find((node) => node.id === "follower")!;
  if (!close(followerNode.worldAngleRad, driveNode.worldAngleRad + Math.PI / 6)
    || !close(followerNode.xM, driveNode.xM + Math.sin(followerNode.worldAngleRad) * 0.5)
    || !close(followerNode.yM, driveNode.yM + Math.cos(followerNode.worldAngleRad) * 0.5)) throw new Error("follower did not inherit parent rotation");
  for (const id of ["bearing", "load"] as const) {
    const node = passiveGeometry.nodes.find((candidate) => candidate.id === id)!;
    if (!node.mapped || node.unknown) throw new Error(`${id} was treated as an unknown telemetry input`);
  }
  const legacy = parseCustomMechanismDocument(JSON.stringify({ schemaVersion: LEGACY_SCHEMA, mechanism: { id: "old", name: "Old", base: "slider-x", jointCount: 2, linkLengthsM: [1, 1], angleMode: "absolute" } })); if (legacy.nodes.length !== 3 || legacy.nodes[0].type !== "slider-x") throw new Error("legacy migration failed");
  const treeV2 = parseCustomMechanismDocument(JSON.stringify({ schemaVersion: TREE_SCHEMA, mechanism: { id: "tree-v2", name: "Tree V2", nodes: [{ id: "base", name: "Base", type: "fixed" }, { id: "joint", name: "Joint", type: "revolute", parentId: "base", lengthM: 0.4, zeroRad: 0.2, angleMode: "relative", channel: { channel: "joint-angle", scale: 2, offset: -0.1 } }], base: "fixed", jointCount: 1, linkLengthsM: [0.4], angleMode: "relative" } }));
  const migratedDocument = JSON.parse(serializeCustomMechanism(treeV2)) as { schemaVersion?: unknown; mechanism?: { nodes?: CustomMechanismNode[] } };
  const migratedJoint = migratedDocument.mechanism?.nodes?.find((node) => node.id === "joint");
  if (migratedDocument.schemaVersion !== CUSTOM_MECHANISM_SCHEMA || migratedDocument.mechanism?.nodes?.length !== 2 || migratedJoint?.channel?.channel !== "joint-angle" || migratedJoint.channel.scale !== 2 || migratedJoint.channel.offset !== -0.1) throw new Error("v2 to v3 migration failed");
  const withFive = addCustomMechanismNode(branch, { id: "node-5", name: "Temporary", type: "fixed", parentId: "base", offsetXM: 0.1, offsetYM: 0 });
  const withSix = addCustomMechanismNode(withFive, { id: "node-6", name: "Keep", type: "fixed", parentId: "base", offsetXM: 0.15, offsetYM: 0 });
  const edited = addCustomMechanismNode(deleteCustomMechanismNode(withSix, "node-5"), { name: "Replacement", type: "fixed", parentId: "base", offsetXM: 0.2, offsetYM: 0 });
  if (new Set(edited.nodes.map((node) => node.id)).size !== edited.nodes.length) throw new Error("delete and re-add reused an existing node id");
  const atNodeLimit = validateCustomMechanism(buildDefinition("limit", "Limit", Array.from({ length: CUSTOM_MECHANISM_MAX_NODES }, (_, index): CustomMechanismNode => index === 0
    ? { id: "base", name: "Base", type: "fixed" }
    : { id: `passive-${index}`, name: `Passive ${index}`, type: "fixed", parentId: "base", offsetXM: index / 100, offsetYM: 0 })));
  if (atNodeLimit.nodes.length !== CUSTOM_MECHANISM_MAX_NODES) throw new Error("32-node mechanism was not preserved");
  let addPastLimitRejected = false; try { addCustomMechanismNode(atNodeLimit, { name: "Overflow", type: "fixed", parentId: "base", offsetXM: 0, offsetYM: 0 }); } catch { addPastLimitRejected = true; }
  if (!addPastLimitRejected) throw new Error("adding a 33rd node was accepted");
  let importPastLimitRejected = false; try { validateCustomMechanism({ ...atNodeLimit, nodes: [...atNodeLimit.nodes, { id: "overflow", name: "Overflow", type: "fixed", parentId: "base", offsetXM: 0, offsetYM: 0 }] }); } catch { importPastLimitRejected = true; }
  if (!importPastLimitRejected) throw new Error("a 33-node mechanism document was accepted");
  let cycleRejected = false; try { validateCustomMechanism(buildDefinition("cycle", "Cycle", [{ id: "base", name: "Base", type: "fixed", parentId: "b" }, { id: "b", name: "B", type: "revolute", parentId: "base", lengthM: 1, zeroRad: 0, angleMode: "relative" }])); } catch { cycleRejected = true; }
  if (!cycleRejected) throw new Error("cycle was accepted");
  return { passed: true, checks: ["branching", "slider-axis", "unknown-mapping", "follower-parent-rotation", "passive-node-mapping", "v1-migration", "v2-v3-migration", "delete-and-readd", "32-node-limit", "cycle-rejection"] };
}
