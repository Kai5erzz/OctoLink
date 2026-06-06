import { useMemo } from "react";
import type { I18nDict } from "../../app/i18n";
import type { GdbStatus, WatchVariable } from "../../types/gdb";
import type { SourceFileTreeNode, VariableTreeNode, GdbVariableSymbol } from "../../types/symbols";
import { SourceFileTreeItem, VariableTreeItem } from "./VariableTree";
import { findNodeById, getVariableNodeSourceKey, displaySourceFileName, basenamePath, isInvalidVariableNode, getSourceDisplayPath } from "../../app/variableUtils";

type VariableProviderMode = "merged" | "gdb" | "nm";

export function VariablePickerModal({
  elfPath,
  symbolLoadSource,
  symbolLoadMessage,
  variableTree,
  variableTreeLoading,
  variableTreeError,
  variableProviderMode,
  selectedSourceFile,
  variableSearch,
  expandedVariableIds,
  selectedVariableNodeId,
  collapsedVariableFileGroups,
  collapsedSourceDirs,
  pickerLeftWidth,
  pickerRightWidth,
  projectRootForVariablePicker,
  sourceFileTree,
  sourceFilesForSidebar,
  symbolCacheStats,
  recentAddedExpressions,
  gdbStatus,
  selectedWidgetId,
  language,
  t,
  onClose,
  onSetSelectedSourceFile,
  onSetVariableSearch,
  onSetCollapsedSourceDirs,
  onSetCollapsedVariableFileGroups,
  onSetSelectedVariableNodeId,
  onSetVariableProviderMode,
  onLoadVariablesWithCache,
  onExpandVariableNode,
  onAddVariableNodeToWatch,
  onBatchAddDrawableChildren,
  onGetFilteredVariableTree,
  onGetGroupedVariableTree,
  onNormalizeSourceKey,
  onHasVariablePickerViewFilter,
  onGetValidVariableCount,
  onResetVariablePickerViewState,
  onBindExpressionToWidget,
  onSetProfileMessage,
  onSetDashboardMode,
  onAddWatchExpression,
  onHandlePickerResizerDown,
}: {
  elfPath: string;
  symbolLoadSource: string;
  symbolLoadMessage: string;
  variableTree: VariableTreeNode[];
  variableTreeLoading: boolean;
  variableTreeError: string;
  variableProviderMode: VariableProviderMode;
  selectedSourceFile: string;
  variableSearch: string;
  expandedVariableIds: Record<string, boolean>;
  selectedVariableNodeId: string | null;
  collapsedVariableFileGroups: Record<string, boolean>;
  collapsedSourceDirs: Record<string, boolean>;
  pickerLeftWidth: number;
  pickerRightWidth: number;
  projectRootForVariablePicker: string;
  sourceFileTree: SourceFileTreeNode[];
  sourceFilesForSidebar: string[];
  symbolCacheStats: { variables: number; typeInfo: number; expanded: number };
  recentAddedExpressions: string[];
  gdbStatus: GdbStatus;
  selectedWidgetId: string | null;
  language: "zh" | "en";
  t: I18nDict;
  onClose: () => void;
  onSetSelectedSourceFile: (value: string) => void;
  onSetVariableSearch: (value: string) => void;
  onSetCollapsedSourceDirs: (updater: (prev: Record<string, boolean>) => Record<string, boolean>) => void;
  onSetCollapsedVariableFileGroups: (updater: (prev: Record<string, boolean>) => Record<string, boolean>) => void;
  onSetSelectedVariableNodeId: (id: string | null) => void;
  onSetVariableProviderMode: (mode: VariableProviderMode) => void;
  onLoadVariablesWithCache: (forceReload: boolean) => void;
  onExpandVariableNode: (nodeId: string) => void;
  onAddVariableNodeToWatch: (node: VariableTreeNode) => void;
  onBatchAddDrawableChildren: (node: VariableTreeNode) => void;
  onGetFilteredVariableTree: () => VariableTreeNode[];
  onGetGroupedVariableTree: (projectRoot: string) => Record<string, VariableTreeNode[]>;
  onNormalizeSourceKey: (key: string | null | undefined) => string;
  onHasVariablePickerViewFilter: () => boolean;
  onGetValidVariableCount: () => number;
  onResetVariablePickerViewState: () => void;
  onBindExpressionToWidget: (widgetId: string, expression: string, opts?: { valueType?: WatchVariable["value_type"] }) => void;
  onSetProfileMessage: (msg: { type: "error" | "info" | "success"; text: string } | null) => void;
  onSetDashboardMode: (mode: "classic" | "dashboard") => void;
  onAddWatchExpression: (expression: string, valueType?: WatchVariable["value_type"], options?: { plotVisible?: boolean }) => void;
  onHandlePickerResizerDown: (side: "left" | "right") => (e: React.PointerEvent) => void;
}) {
  const filteredVariableTree = useMemo(() => onGetFilteredVariableTree(), [
    onGetFilteredVariableTree,
    variableTree,
    selectedSourceFile,
    variableSearch,
  ]);
  const groupedVariableTree = useMemo(() => onGetGroupedVariableTree(projectRootForVariablePicker), [
    onGetGroupedVariableTree,
    variableTree,
    selectedSourceFile,
    variableSearch,
    projectRootForVariablePicker,
  ]);
  const validVariableCount = useMemo(() => onGetValidVariableCount(), [onGetValidVariableCount, variableTree]);

  return (
    <div className="settings-backdrop" onClick={onClose}>
      <div className="variable-picker-modal" onClick={(e) => e.stopPropagation()}>
        <div className="settings-header">
          <div>
            <h2>{t.variablePicker}</h2>
            <p style={{ margin: 0, fontSize: "0.8em", color: "var(--muted)", maxWidth: "600px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{elfPath}</p>
          </div>
          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
            {symbolLoadSource !== "none" && <span className={`badge ${symbolLoadSource === "cache" ? "badge-ok" : symbolLoadSource === "error" ? "badge-missing" : "badge-accent"}`} style={{fontSize:"0.68em"}} title={symbolLoadMessage}>{symbolLoadSource === "cache" ? (language==="zh"?"缓存":"Cache") : symbolLoadSource === "offline-gdb" ? "Offline GDB" : symbolLoadSource === "offline-gdb+nm" ? "GDB+NM" : symbolLoadSource === "nm-fallback" ? "NM" : symbolLoadSource === "fallback-runtime" ? "Runtime" : symbolLoadSource === "error" ? "Error" : symbolLoadSource}</span>}
            {variableTree.length > 0 && <span style={{fontSize:"0.68em",color:"var(--muted)",whiteSpace:"nowrap"}} title={`GDB: ${symbolCacheStats.variables}, Files: ${sourceFilesForSidebar.length - 1}`}>{language==="zh"?`变量: ${variableTree.length} | 文件: ${Math.max(0,sourceFilesForSidebar.length-1)}`:`Vars: ${variableTree.length} | Files: ${Math.max(0,sourceFilesForSidebar.length-1)}`}</span>}
            <select value={variableProviderMode} onChange={(e) => onSetVariableProviderMode(e.target.value as VariableProviderMode)} style={{fontSize:"0.68em",padding:"2px 4px",borderRadius:4,border:"1px solid var(--border)",background:"var(--bg)",color:"var(--text)"}} title={language==="zh"?"变量数据源":"Variable data source"}>
              <option value="merged">{language==="zh"?"合并 (GDB+NM)":"Merged (GDB+NM)"}</option>
              <option value="gdb">{language==="zh"?"仅 GDB":"GDB Only"}</option>
              <option value="nm">{language==="zh"?"仅 NM":"NM Only"}</option>
            </select>
            {elfPath && <button className="btn-sm btn-accent" onClick={() => onLoadVariablesWithCache(true)} disabled={variableTreeLoading} title={language==="zh"?"从 ELF 离线加载变量":"Load variables from ELF offline"}>{variableTreeLoading ? "..." : (language==="zh"?"从 ELF 加载":"Load from ELF")}</button>}
            {elfPath && <button className="btn-sm btn-secondary" onClick={() => onLoadVariablesWithCache(true)} disabled={variableTreeLoading}>{t.reloadVariables}</button>}
            <button className="settings-close" onClick={onClose}>&times;</button>
          </div>
        </div>

        {variableTree.length === 0 && !variableTreeLoading ? (
          <div className="variable-picker-empty">
            {symbolLoadSource === "error" ? <p style={{color:"var(--danger)"}}>{symbolLoadMessage || (language==="zh"?"加载失败":"Load failed")}</p>
            : elfPath ? <p>{language==="zh" ? '尚未加载变量。点击右上角「从 ELF 加载」' : 'Variables not loaded yet. Click "Load from ELF" above.'}</p>
            : !gdbStatus.running ? <p>{t.requiresGdb}</p>
            : <p>{language==="zh" ? '点击「重新加载变量」' : 'Click "Reload Variables"'}</p>}
          </div>
        ) : (
          <div className="variable-picker-layout" style={{ gridTemplateColumns: `${pickerLeftWidth}px 6px 1fr 6px ${pickerRightWidth}px` }}>
            {/* Left: Source Files */}
            <div className="variable-picker-sidebar">
              <div className="variable-source-list">
                {projectRootForVariablePicker && (
                  <div className="variable-source-root">
                    <span>{t.projectRoot}</span>
                    <strong title={projectRootForVariablePicker}>
                      {basenamePath(projectRootForVariablePicker) || "-"}
                    </strong>
                  </div>
                )}
                <button
                  className={`variable-source-item all${onNormalizeSourceKey(selectedSourceFile) === "all" ? " active" : ""}`}
                  onClick={() => onSetSelectedSourceFile("all")}
                >
                  <span>{t.allFiles}</span>
                  <span className="source-tree-count">{variableTree.filter(n => !isInvalidVariableNode(n)).length}</span>
                </button>
                {sourceFileTree.map((node) => (
                  <SourceFileTreeItem
                    key={node.id}
                    node={node}
                    depth={1}
                    selectedKey={onNormalizeSourceKey(selectedSourceFile)}
                    collapsedDirs={collapsedSourceDirs}
                    onToggleDir={(id) => onSetCollapsedSourceDirs((prev) => ({ ...prev, [id]: !prev[id] }))}
                    normalizeKey={onNormalizeSourceKey}
                    onSelectFile={(sourceKey) => onSetSelectedSourceFile(onNormalizeSourceKey(sourceKey))}
                  />
                ))}
                {sourceFilesForSidebar.length <= 1 && !variableTreeLoading && (
                  <div style={{ padding: 8, fontSize: "0.78em", color: "var(--muted)" }}>—</div>
                )}
              </div>
            </div>

            {/* Resizer: left | center */}
            <div
              className="variable-picker-resizer"
              onPointerDown={onHandlePickerResizerDown("left")}
            />

            {/* Center: Variable Tree */}
            <div className="variable-tree-panel">
              <div className="variable-tree-toolbar">
                <input
                  type="text"
                  className="variable-tree-search"
                  placeholder={t.searchVariables}
                  value={variableSearch}
                  onChange={(e) => onSetVariableSearch(e.target.value)}
                />
                <span className="variable-filter-count" style={{fontSize:"0.72em",color:"var(--muted)",whiteSpace:"nowrap"}}>
                  {language === "zh"
                    ? `显示 ${filteredVariableTree.length} / ${validVariableCount}`
                    : `Showing ${filteredVariableTree.length} / ${validVariableCount}`}
                </span>
                {onHasVariablePickerViewFilter() && (
                  <button
                    className="btn-sm btn-secondary"
                    onClick={onResetVariablePickerViewState}
                    title={language === "zh" ? "清除文件筛选、搜索和折叠状态" : "Clear file filter, search and collapsed groups"}
                    style={{fontSize:"0.72em",padding:"2px 6px"}}
                  >
                    {language === "zh" ? "全部变量" : "All Variables"}
                  </button>
                )}
              </div>
              <div className="variable-tree-list">
                {variableTreeLoading && variableTree.length === 0 ? (
                  <div className="variable-tree-loading">
                    <span className="variable-tree-loading-icon" aria-hidden="true" />
                    <span>{language === "zh" ? "加载变量中..." : "Loading variables..."}</span>
                  </div>
                ) : variableTreeError ? (
                  <div className="variable-tree-error">{variableTreeError}</div>
                ) : filteredVariableTree.length === 0 ? (
                  <div className="variable-tree-empty">{variableTree.length === 0 ? t.requiresGdb : "No matching variables"}</div>
                ) : onNormalizeSourceKey(selectedSourceFile) !== "all" ? (
                  filteredVariableTree.map((node) => (
                    <VariableTreeItem
                      key={node.id}
                      node={node}
                      depth={0}
                      expandedIds={expandedVariableIds}
                      selectedId={selectedVariableNodeId}
                      onSelect={onSetSelectedVariableNodeId}
                      onExpand={onExpandVariableNode}
                      onAdd={onAddVariableNodeToWatch}
                      onDoubleClick={onAddVariableNodeToWatch}
                    />
                  ))
                ) : (
                  Object.entries(groupedVariableTree).map(([sourceFile, nodes]) => {
                    const isCollapsed = collapsedVariableFileGroups[sourceFile] === true;
                    return (
                      <div key={sourceFile} className="variable-file-group">
                        <div className="variable-file-group-header" onClick={() => onSetCollapsedVariableFileGroups((prev) => ({ ...prev, [sourceFile]: !prev[sourceFile] }))}>
                          <span className="variable-file-group-toggle">{isCollapsed ? "▸" : "▾"}</span>
                          <span className="variable-file-group-name" title={sourceFile}>{getSourceDisplayPath(sourceFile, projectRootForVariablePicker, t.allFiles, t.unknownSource)}</span>
                          <span className="variable-file-group-count">{nodes.length} {t.variablesInFile}</span>
                        </div>
                        {!isCollapsed && nodes.map((node) => (
                          <VariableTreeItem
                            key={node.id}
                            node={node}
                            depth={0}
                            expandedIds={expandedVariableIds}
                            selectedId={selectedVariableNodeId}
                            onSelect={onSetSelectedVariableNodeId}
                            onExpand={onExpandVariableNode}
                            onAdd={onAddVariableNodeToWatch}
                            onDoubleClick={onAddVariableNodeToWatch}
                          />
                        ))}
                      </div>
                    );
                  })
                )}
              </div>
              <div className="variable-picker-footer">
                <span style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap"}}>
                  <span style={{fontSize:"0.72em",color:"var(--muted)"}}>
                    {symbolLoadSource === "cache" ? "💾" : symbolLoadSource === "offline-gdb" ? "🔌" : symbolLoadSource === "offline-gdb+nm" ? "🔌📦" : symbolLoadSource === "nm-fallback" ? "📦" : symbolLoadSource === "runtime-gdb" || symbolLoadSource === "fallback-runtime" ? "⚡" : symbolLoadSource === "error" ? "❌" : "·"} {t.doubleClickToAdd}
                  </span>
                  <span style={{fontSize:"0.68em",color:"var(--muted)"}}>
                    {symbolCacheStats.variables > 0 && <>{symbolCacheStats.variables} vars</>}
                    {symbolCacheStats.typeInfo > 0 && <> · {symbolCacheStats.typeInfo} types</>}
                    {symbolCacheStats.expanded > 0 && <> · {symbolCacheStats.expanded} expanded</>}
                  </span>
                  {elfPath && <button className="btn-sm btn-secondary" style={{fontSize:"0.68em",padding:"2px 6px"}} onClick={() => onLoadVariablesWithCache(true)} disabled={variableTreeLoading} title={language==="zh"?"重建缓存":"Rebuild Cache"}>{language==="zh"?"重建":"Rebuild"}</button>}
                </span>
              </div>
            </div>

            {/* Resizer: center | right */}
            <div
              className="variable-picker-resizer"
              onPointerDown={onHandlePickerResizerDown("right")}
            />

            {/* Right: Detail */}
            <div className="variable-detail-panel">
              {(() => {
                const selNode = selectedVariableNodeId ? findNodeById(variableTree, selectedVariableNodeId) : null;
                if (!selNode) {
                  return <div className="variable-detail-empty">{t.selectFromRight}</div>;
                }
                return (
                  <>
                    <div className="variable-detail-row"><span className="label">{t.expression}</span><span className="mono">{selNode.expression}</span></div>
                    {selNode.typeName && <div className="variable-detail-row"><span className="label">{t.type}</span><span className="mono">{selNode.typeName}</span></div>}
                    <div className="variable-detail-row"><span className="label">{t.sourceFile}</span><span title={getVariableNodeSourceKey(selNode)}>{displaySourceFileName(getVariableNodeSourceKey(selNode), t.allFiles, t.unknownSource)}</span></div>
                    {selNode.raw && (selNode.raw as GdbVariableSymbol).sourcePath && (
                      <div className="variable-detail-row"><span className="label">{t.sourcePath}</span><span className="mono variable-detail-mono-path" title={(selNode.raw as GdbVariableSymbol).sourcePath || ""}>{(selNode.raw as GdbVariableSymbol).sourcePath}</span></div>
                    )}
                    <div className="variable-detail-row"><span className="label">{t.drawable}</span><span className={`badge ${selNode.drawable ? "badge-ok" : "badge-neutral"}`}>{selNode.drawable ? "Yes" : "No"}</span></div>
                    <div className="variable-detail-row"><span className="label">{t.expandable}</span><span className={`badge ${selNode.expandable ? "badge-ok" : "badge-neutral"}`}>{selNode.expandable ? "Yes" : "No"}</span></div>
                    {selNode.valueTypeHint && <div className="variable-detail-row"><span className="label">{t.addType}</span><span className="badge badge-accent">{selNode.valueTypeHint}</span></div>}
                    {selNode.raw && (selNode.raw as GdbVariableSymbol).declaration && (
                      <details style={{ marginTop: 6 }}>
                        <summary style={{ fontSize: "0.72em", color: "var(--muted)", cursor: "pointer" }}>{t.rawDeclaration}</summary>
                        <pre className="snapshot-json" style={{ maxHeight: 80, marginTop: 4, fontSize: "0.68em" }}>{(selNode.raw as GdbVariableSymbol).declaration}</pre>
                      </details>
                    )}
                    <div style={{ marginTop: 12, display: "flex", gap: 6, flexWrap: "wrap" }}>
                      {selNode.expandable && (
                        <button className="btn-sm btn-secondary" onClick={() => onExpandVariableNode(selNode.id)}>
                          {expandedVariableIds[selNode.id] ? t.collapse : t.expand}
                        </button>
                      )}
                      <button className="btn-sm btn-accent" onClick={() => onAddVariableNodeToWatch(selNode)}>
                        {t.addVariable}
                      </button>
                      <button className="btn-sm btn-secondary" onClick={() => { navigator.clipboard.writeText(selNode.expression); onSetProfileMessage({ type: "success", text: t.copied }); }}>
                        {t.copyExpression}
                      </button>
                      {selNode.drawable && !selNode.expandable && (
                        <button className="btn-sm btn-accent" onClick={() => { if (!selectedWidgetId) { onSetProfileMessage({ type: "info", text: language === "zh" ? "请先在画布中选择一个组件" : "Select a widget first" }); onSetDashboardMode("dashboard"); return; } onBindExpressionToWidget(selectedWidgetId, selNode.expression, { valueType: (selNode.valueTypeHint as WatchVariable["value_type"]) || "u32" }); }}>{t.bindToSelectedWidget || "Bind"}</button>
                      )}
                    </div>
                    {selNode.expandable && selNode.loadedChildren && selNode.children && selNode.children.length > 0 && (
                      <div className="variable-detail-action-group">
                        <button className="btn-sm btn-accent" onClick={() => onBatchAddDrawableChildren(selNode)}>
                          {t.addDrawableChildren}
                        </button>
                      </div>
                    )}
                    {recentAddedExpressions.length > 0 && (
                      <div style={{ marginTop: 10 }}>
                        <div style={{ fontSize: "0.75em", color: "var(--muted)", marginBottom: 4 }}>{t.recentAdded}</div>
                        <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                          {recentAddedExpressions.slice(0, 8).map((expr) => (
                            <span key={expr} className="recent-expression-chip" onClick={() => {
                              const node = findNodeById(variableTree, `var:${onNormalizeSourceKey(getVariableNodeSourceKey(variableTree.find(n => n.expression === expr) || variableTree[0]))}:${expr}`);
                              if (node) onAddVariableNodeToWatch(node);
                              else {
                                const vt = "raw" as WatchVariable["value_type"];
                                onAddWatchExpression(expr, vt, { plotVisible: true });
                              }
                            }} title={expr}>{expr}</span>
                          ))}
                        </div>
                      </div>
                    )}
                  </>
                );
              })()}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
