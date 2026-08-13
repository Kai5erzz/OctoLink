import { useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import {
  computeCustomMechanismGeometry,
  type CustomMechanismDefinition,
  type CustomMechanismNode,
  type CustomMechanismSignals,
  type CustomNodeGeometry,
} from "./customMechanism";

interface CustomMechanismCanvasProps {
  definition: CustomMechanismDefinition;
  signals: CustomMechanismSignals;
  editing?: boolean;
  compact?: boolean;
  selectedNodeId?: string | null;
  onSelectNode?: (nodeId: string) => void;
  onMoveNode?: (nodeId: string, xM: number, yM: number) => void;
}

interface ProjectedNode extends CustomNodeGeometry {
  sx: number;
  sy: number;
}

const WIDTH = 820;
const HEIGHT = 500;
const PADDING = 82;

interface Projection {
  nodes: ProjectedNode[];
  centerX: number;
  centerY: number;
  scale: number;
}

interface DragState {
  nodeId: string;
  pointerId: number;
  centerX: number;
  centerY: number;
  scale: number;
}

function projectedNodes(definition: CustomMechanismDefinition, signals: CustomMechanismSignals): Projection {
  const geometry = computeCustomMechanismGeometry(definition, signals);
  const xs = geometry.nodes.map((node) => node.xM);
  const ys = geometry.nodes.map((node) => node.yM);
  const minX = Math.min(0, ...xs);
  const maxX = Math.max(0, ...xs);
  const minY = Math.min(0, ...ys);
  const maxY = Math.max(0, ...ys);
  const xSpan = Math.max(0.7, maxX - minX);
  const ySpan = Math.max(0.55, maxY - minY);
  const scale = Math.min((WIDTH - PADDING * 2) / xSpan, (HEIGHT - PADDING * 2) / ySpan);
  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;
  const nodes = geometry.nodes.map((node) => ({
    ...node,
    sx: WIDTH / 2 + (node.xM - centerX) * scale,
    sy: HEIGHT / 2 - (node.yM - centerY) * scale,
  }));
  return { nodes, centerX, centerY, scale };
}

const clampedPixels = (valueM: number | undefined, scale: number, fallback: number, minimum = 12, maximum = 120) => Math.max(minimum, Math.min(maximum, (valueM ?? fallback) * scale));

function LoadGlyph({ node, source, scale }: { node: ProjectedNode; source: CustomMechanismNode; scale: number }) {
  const width = clampedPixels(source.widthM, scale, 0.12, 18, 120);
  const height = clampedPixels(source.heightM, scale, 0.08, 16, 100);
  const rotation = -node.worldAngleRad * 180 / Math.PI;
  const common = { className: "custom-load-shape" };
  if (source.loadShape === "disk" || source.loadShape === "ring" || source.loadShape === "flywheel") {
    const radius = Math.max(10, Math.min(58, Math.max(width, height) / 2));
    return <g transform={`translate(${node.sx} ${node.sy}) rotate(${rotation})`}><circle {...common} r={radius} /><circle className="custom-load-hub" r={source.loadShape === "ring" ? radius * 0.56 : Math.max(4, radius * 0.18)} />{source.loadShape === "flywheel" && <><path className="custom-load-spoke" d={`M-${radius} 0H${radius}M0-${radius}V${radius}`} /><circle className="custom-load-rim" r={radius * 0.78} /></>}</g>;
  }
  if (source.loadShape === "triangle") return <g transform={`translate(${node.sx} ${node.sy}) rotate(${rotation})`}><path {...common} d={`M0 ${-height / 2}L${width / 2} ${height / 2}H${-width / 2}Z`} /></g>;
  return <g transform={`translate(${node.sx} ${node.sy}) rotate(${rotation})`}><rect {...common} x={-width / 2} y={-height / 2} width={width} height={height} rx={source.loadShape === "capsule" ? height / 2 : 5} /></g>;
}

function NodeGlyph({ node, source, scale }: { node: ProjectedNode; source: CustomMechanismNode; scale: number }) {
  if (node.type === "fixed") {
    return <><rect className="custom-node-shape" x={node.sx - 8} y={node.sy - 8} width="16" height="16" rx="2" /><path className="custom-fixed-mark" d={`M${node.sx - 12} ${node.sy + 13}h24M${node.sx - 8} ${node.sy + 13}l-5 7m13-7l-5 7m13-7l-5 7`} /></>;
  }
  if (node.type === "revolute") return <circle className="custom-node-shape" cx={node.sx} cy={node.sy} r="10" />;
  if (node.type === "follower") return <g transform={`translate(${node.sx} ${node.sy}) rotate(${-node.worldAngleRad * 180 / Math.PI})`}><path className="custom-follower-mark" d="M-9 0L0-9 9 0 0 9Z" /><circle className="custom-load-hub" r="3" /></g>;
  if (node.type === "bearing") {
    const radius = clampedPixels(source.radiusM, scale, 0.04, 12, 48);
    return <g transform={`translate(${node.sx} ${node.sy})`}><circle className="custom-bearing-outer" r={radius} /><circle className="custom-bearing-race" r={radius * 0.66} /><circle className="custom-bearing-hub" r={Math.max(3, radius * 0.22)} /></g>;
  }
  if (node.type === "load") return <LoadGlyph node={node} source={source} scale={scale} />;
  return <g transform={`translate(${node.sx} ${node.sy}) rotate(${node.type === "slider-y" ? 90 : 0})`}><path className="custom-slider-rail" d="M-22-11h44M-22 11h44" /><rect className="custom-node-shape" x="-12" y="-8" width="24" height="16" rx="3" /></g>;
}

function nodeLabelPosition(node: ProjectedNode, source: CustomMechanismNode, scale: number, parent?: ProjectedNode): { x: number; y: number } {
  if (node.type === "follower" && parent) return { x: (parent.sx + node.sx) / 2 + 12, y: (parent.sy + node.sy) / 2 - 8 };
  if (node.type === "bearing") return { x: node.sx + clampedPixels(source.radiusM, scale, 0.04, 12, 48) + 8, y: node.sy + 4 };
  if (node.type === "load") {
    const halfWidth = clampedPixels(source.widthM, scale, 0.12, 18, 120) / 2;
    return { x: node.sx + halfWidth + 9, y: node.sy + 4 };
  }
  return { x: node.sx + 15, y: node.sy - 13 };
}

export function CustomMechanismCanvas({ definition, signals, editing = false, compact = false, selectedNodeId, onSelectNode, onMoveNode }: CustomMechanismCanvasProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const projection = useMemo(() => projectedNodes(definition, signals), [definition, signals]);
  const nodes = projection.nodes;
  const [dragging, setDragging] = useState<DragState | null>(null);
  const byId = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);
  const beginDrag = (event: ReactPointerEvent<HTMLButtonElement>, nodeId: string) => {
    if (!onMoveNode) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    onSelectNode?.(nodeId);
    setDragging({ nodeId, pointerId: event.pointerId, centerX: projection.centerX, centerY: projection.centerY, scale: projection.scale });
  };
  const moveDrag = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (!dragging || event.pointerId !== dragging.pointerId || !onMoveNode || !svgRef.current) return;
    const matrix = svgRef.current.getScreenCTM();
    if (!matrix) return;
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    const xM = dragging.centerX + (point.x - WIDTH / 2) / dragging.scale;
    const yM = dragging.centerY - (point.y - HEIGHT / 2) / dragging.scale;
    onMoveNode(dragging.nodeId, xM, yM);
  };
  const endDrag = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (dragging && event.pointerId === dragging.pointerId) setDragging(null);
  };
  return <svg ref={svgRef} className={`custom-mechanism-canvas${editing ? " editing" : ""}${compact ? " compact" : ""}${dragging ? " dragging" : ""}`} viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={editing ? "自定义机构编辑画布" : "数据驱动的自定义机构"} onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={endDrag}>
    <path className="custom-axis" d={`M46 ${HEIGHT - 44}H${WIDTH - 46}`} />
    {nodes.filter((node) => node.parentId).map((node) => {
      const parent = node.parentId ? byId.get(node.parentId) : undefined;
      if (!parent) return null;
      const unknown = !editing && (node.unknown || parent.unknown);
      return <path key={`edge-${node.id}`} className={`custom-edge${unknown ? " unknown" : ""}`} d={`M${parent.sx} ${parent.sy}L${node.sx} ${node.sy}`} />;
    })}
    {nodes.map((node) => {
      const selectable = Boolean(onSelectNode);
      const source = definition.nodes.find((item) => item.id === node.id)!;
      const parent = node.parentId ? byId.get(node.parentId) : undefined;
      const label = nodeLabelPosition(node, source, projection.scale, parent);
      const labelCoveredByAttachment = nodes.some((candidate) => candidate.parentId === node.id
        && (candidate.type === "bearing" || candidate.type === "load")
        && Math.hypot(candidate.sx - node.sx, candidate.sy - node.sy) < 4);
      return <g
        key={node.id}
        className={`custom-node type-${node.type}${node.id === selectedNodeId ? " selected" : ""}${!editing && node.unknown ? " unknown" : ""}${selectable ? " selectable" : ""}`}
        data-node-id={node.id}
      >
        <NodeGlyph node={node} source={source} scale={projection.scale} />
        {!compact && !labelCoveredByAttachment && <text className="custom-node-label" x={label.x} y={label.y}>{source?.name ?? node.id}</text>}
        {!editing && node.unknown && <text className="custom-node-unknown" x={node.sx + 13} y={node.sy + 16}>?</text>}
        {selectable && <foreignObject x={node.sx - 22} y={node.sy - 22} width="44" height="44"><button type="button" className="custom-node-hit" aria-label={node.id} title={onMoveNode ? "拖动节点" : undefined} onPointerDown={(event) => beginDrag(event, node.id)} onClick={() => onSelectNode?.(node.id)} /></foreignObject>}
      </g>;
    })}
  </svg>;
}

export default CustomMechanismCanvas;
