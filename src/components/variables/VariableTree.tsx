import React from "react";
import type { SourceFileTreeNode, VariableTreeNode, WatchVariable } from "../../types";
import { ExpressionDragSource } from "../dashboard/WidgetPalette";

export function SourceFileTreeItem({
  node,
  depth,
  selectedKey,
  collapsedDirs,
  onToggleDir,
  onSelectFile,
  normalizeKey,
}: {
  node: SourceFileTreeNode;
  depth: number;
  selectedKey: string;
  collapsedDirs: Record<string, boolean>;
  onToggleDir: (id: string) => void;
  onSelectFile: (sourceKey: string) => void;
  normalizeKey: (key: string | null | undefined) => string;
}) {
  const collapsed = collapsedDirs[node.id] === true;

  if (node.isFile) {
    const active = normalizeKey(node.fullPath) === selectedKey;
    return (
      <button
        className={`variable-source-tree-item file${active ? " active" : ""}`}
        style={{ paddingLeft: 10 + Math.max(0, depth - 1) * 14 }}
        onClick={() => node.fullPath && onSelectFile(node.fullPath)}
        title={node.fullPath}
      >
        <span className="source-tree-spacer">•</span>
        <span className="source-tree-name">{node.name}</span>
        <span className="source-tree-count">{node.count}</span>
      </button>
    );
  }

  return (
    <div className="variable-source-tree-dir">
      <button
        className="variable-source-tree-item dir"
        style={{ paddingLeft: 10 + Math.max(0, depth - 1) * 14 }}
        onClick={() => onToggleDir(node.id)}
        title={node.name}
      >
        <span className="source-tree-toggle">{collapsed ? "▸" : "▾"}</span>
        <span className="source-tree-name">{node.name}</span>
        <span className="source-tree-count">{node.count}</span>
      </button>
      {!collapsed && node.children.map((child: SourceFileTreeNode) => (
        <SourceFileTreeItem
          key={child.id}
          node={child}
          depth={depth + 1}
          selectedKey={selectedKey}
          collapsedDirs={collapsedDirs}
          onToggleDir={onToggleDir}
          onSelectFile={onSelectFile}
          normalizeKey={normalizeKey}
        />
      ))}
    </div>
  );
}

// ── Variable Tree Item Component ─────────────────────────────────────────

export function VariableTreeItem({
  node, depth, expandedIds, selectedId, onSelect, onExpand, onAdd, onDoubleClick,
  onBeginExpressionDrag,
}: {
  node: VariableTreeNode; depth: number; expandedIds: Record<string, boolean>; selectedId: string | null;
  onSelect: (id: string) => void; onExpand: (id: string) => void; onAdd: (node: VariableTreeNode) => void; onDoubleClick: (node: VariableTreeNode) => void;
  onBeginExpressionDrag?: (e: React.PointerEvent, payload: {expression:string;valueType?:WatchVariable["value_type"];source:string;label:string;typeName?:string|null}) => void;
}) {
  const isExpanded = expandedIds[node.id] === true;
  const isSelected = selectedId === node.id;
  const hasChildren = node.expandable;
  const isLeaf = node.drawable && !node.expandable;

  return (
    <>
      <div
        className={`variable-tree-node${isSelected ? " active" : ""}`}
        style={{ paddingLeft: 8 + depth * 16 }}
        onClick={() => onSelect(node.id)}
        onDoubleClick={() => { if (isLeaf) onDoubleClick(node); }}
      >
        <div className="variable-tree-node-main">
          <span className="variable-tree-toggle" onClick={(e) => { e.stopPropagation(); if (hasChildren) onExpand(node.id); }}>
            {hasChildren ? (isExpanded ? "▾" : "▸") : "•"}
          </span>
          {isLeaf && onBeginExpressionDrag ? (
            <ExpressionDragSource expression={node.expression} valueType={(node.valueTypeHint as WatchVariable["value_type"]) || "raw"} source="symbol" label={node.name} typeName={node.typeName} className="variable-tree-expression-drag" onClick={() => onSelect(node.id)} onBeginDrag={onBeginExpressionDrag}>
              <span className="variable-tree-name">{node.name}</span>
            </ExpressionDragSource>
          ) : (
            <span className="variable-tree-name">{node.name}</span>
          )}
          {node.typeName && (
            <span className="variable-tree-type">{node.typeName}</span>
          )}
          {node.valueTypeHint && (
            <span className="variable-type-badge">{node.valueTypeHint}</span>
          )}
        </div>
        <div className="variable-tree-actions">
          {node.loadingChildren && <span className="variable-tree-inline-loading" title="Loading" aria-label="Loading" />}
          {isLeaf && (
            <>
              <button className="btn-sm btn-accent" style={{ fontSize: "0.68em", height: "20px", padding: "0 5px" }} onClick={(e) => { e.stopPropagation(); onAdd(node); }}>Add</button>
              <button className="btn-sm btn-secondary bind-to-selected-btn" onClick={(e) => { e.stopPropagation(); window.dispatchEvent(new CustomEvent("octolink-bind-expression", { detail: { expression: node.expression, valueType: (node.valueTypeHint as WatchVariable["value_type"]) || "raw", label: node.name } })); }} title="Bind to selected widget">Bind</button>
            </>
          )}
          {hasChildren && !node.loadedChildren && !node.loadingChildren && (
            <button
              className="btn-sm btn-secondary"
              style={{ fontSize: "0.68em", height: "20px", padding: "0 5px" }}
              onClick={(e) => { e.stopPropagation(); onExpand(node.id); }}
            >
              Expand
            </button>
          )}
          {hasChildren && node.loadedChildren && (
            <button
              className="btn-sm btn-secondary"
              style={{ fontSize: "0.68em", height: "20px", padding: "0 5px" }}
              onClick={(e) => { e.stopPropagation(); onExpand(node.id); }}
            >
              {isExpanded ? "▾" : "▸"}
            </button>
          )}
        </div>
      </div>
      {isExpanded && node.children && node.children.map((child) => (
        <VariableTreeItem
          key={child.id}
          node={child}
          depth={depth + 1}
          expandedIds={expandedIds}
          selectedId={selectedId}
          onSelect={onSelect}
          onExpand={onExpand}
          onAdd={onAdd}
          onDoubleClick={onDoubleClick}
        />
      ))}
    </>
  );
}
