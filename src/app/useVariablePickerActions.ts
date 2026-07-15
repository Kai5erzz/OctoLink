import { useState, useRef, useEffect, useMemo, type Dispatch, type SetStateAction } from "react";
import {
  isInvalidVariableNode, findNodeById, getVariableNodeSourceKey,
  updateNodeInTree, collectDrawableLeaves,
  inferProjectRootFromSourceKeys, buildSourceFileTree, mergeVariableResults,
  getVariableSymbolSourceKey,
  normalizeSourceKey, uniqueSourceKeys, filterVariableTree,
  groupVariableTreeBySource, buildSourceFilesList,
  SYMBOL_CACHE_PARSER_VERSION,
} from "./variableUtils";
import type { SymbolCacheFile } from "./variableUtils";
import {
  readSymbolCache, writeSymbolCache, getValidSymbolCache, updateSymbolCache,
} from "./symbolCacheHelpers";
import {
  offlineGdbListVariables, offlineNmListVariables,
  gdbListGlobalVariables,
  offlineGdbExpandExpression, gdbExpandExpression,
  getFileFingerprint,
} from "./tauriApi";
import { resolveOfflineGdbPath, resolveOfflineNmPath } from "./toolPathHelpers";
import type { SymbolLoadSource } from "./workspaceHelpers";
import type {
  GdbListVariablesResult,
  GdbExpandExpressionResult,
  VariableTreeNode,
  GdbTypeInfo,
} from "../types/symbols";
import type { WatchVariable, GdbStatus } from "../types/gdb";

// ── Types ────────────────────────────────────────────────────────────────────

type ProfileMessage = { type: "error" | "info" | "success"; text: string } | null;

type VariableProviderMode = "merged" | "gdb" | "nm";

const VARIABLE_BUILD_CHUNK_SIZE = 800;

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

function idleYield(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function parseArrayLengthText(text: string): number | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const direct = Number.parseInt(trimmed, 10);
  if (Number.isFinite(direct) && direct > 0) return direct;
  const range = trimmed.match(/^(-?\d+)\s*\.\.\s*(-?\d+)$/);
  if (!range) return null;
  const start = Number.parseInt(range[1], 10);
  const end = Number.parseInt(range[2], 10);
  return Number.isFinite(start) && Number.isFinite(end) && end >= start ? end - start + 1 : null;
}

function inferArrayChildrenFromDeclaration(node: VariableTreeNode, maxArrayItems: number): GdbExpandExpressionResult["children"] {
  const raw = node.raw as { declaration?: string; name?: string } | undefined;
  const declaration = raw?.declaration?.trim();
  const name = raw?.name || node.name;
  if (!declaration || !name) return [];

  const cleanDecl = declaration.replace(/;\s*$/, "").trim();
  const nameIndex = cleanDecl.lastIndexOf(name);
  if (nameIndex < 0) return [];

  const beforeName = cleanDecl.slice(0, nameIndex).trim();
  const afterName = cleanDecl.slice(nameIndex + name.length).trim();
  const dimensions = Array.from(afterName.matchAll(/\[([^\]]+)\]/g)).map((m) => m[1]);
  if (dimensions.length === 0) return [];

  const len = parseArrayLengthText(dimensions[0]);
  if (!len) return [];

  const remainingDims = dimensions.slice(1).map((dim) => `[${dim}]`).join("");
  const baseType = beforeName.replace(/\b(static|extern|volatile|const)\b/g, "").trim();
  const elementType = `${baseType}${remainingDims ? ` ${remainingDims}` : ""}`.trim();
  const lower = elementType.toLowerCase();
  const isPointer = elementType.includes("*");
  const isKnownScalar = /(^|\s)(float|double|int|int8_t|uint8_t|int16_t|uint16_t|int32_t|uint32_t|int64_t|uint64_t|char|short|long|bool|_bool)(\s|$)/.test(lower)
    && !remainingDims
    && !isPointer
    && !lower.includes("struct ")
    && !lower.includes("union ")
    && !lower.includes("class ");
  const expandable = isPointer || !isKnownScalar || Boolean(remainingDims);
  const valueTypeHint = isKnownScalar
    ? lower.includes("float") || lower.includes("double") ? "float"
      : lower.includes("8") || lower.includes("char") || lower.includes("bool") ? "u8"
      : lower.includes("16") || lower.includes("short") ? "u16"
      : "u32"
    : isPointer ? "u32" : null;

  return Array.from({ length: Math.min(len, maxArrayItems) }, (_, i) => ({
    name: `[${i}]`,
    expression: `${node.expression}[${i}]`,
    typeName: elementType || null,
    valueTypeHint,
    drawable: isKnownScalar || isPointer,
    expandable,
    childKind: "array_item",
  }));
}

async function buildVariableTreeNodes(result: GdbListVariablesResult): Promise<VariableTreeNode[]> {
  const seen = new Set<string>();
  const nodes: VariableTreeNode[] = [];
  const variables = result.variables || [];

  for (let start = 0; start < variables.length; start += VARIABLE_BUILD_CHUNK_SIZE) {
    const chunk = variables.slice(start, start + VARIABLE_BUILD_CHUNK_SIZE);
    for (const v of chunk) {
      if (!v?.name || !v?.expression) continue;
      if (v.expression.startsWith("/") || v.expression.startsWith("\\")) continue;
      const sourceKey = getVariableSymbolSourceKey(v);
      const id = `var:${sourceKey}:${v.expression}`;
      if (seen.has(id)) continue;
      seen.add(id);
      nodes.push({
        id, name: v.name, expression: v.expression,
        sourceFile: v.sourceFile || "unknown", sourcePath: v.sourcePath || null,
        typeName: v.typeText || null, valueTypeHint: null,
        drawable: true, expandable: true,
        loadedChildren: false, loadingChildren: false,
        children: [], raw: v,
      });
    }
    if (start + VARIABLE_BUILD_CHUNK_SIZE < variables.length) {
      await idleYield();
    }
  }

  return nodes;
}

export interface VariablePickerActionsDeps {
  // Toolchain
  elfPath: string;
  gdbExePath: string;
  toolchainBinDir: string;
  // GDB
  gdbStatus: GdbStatus;
  // i18n
  language: string;
  t: { allFiles: string; alreadyAdded: string; complexTypeHint: string; unknownSource: string; addedNVariables: string };
  // Messaging
  setProfileMessage: Dispatch<SetStateAction<ProfileMessage>>;
  // Watch
  watchVars: WatchVariable[];
  setSelectedWatchId: Dispatch<SetStateAction<string | null>>;
  addWatchExpressionRef: React.MutableRefObject<(expression: string, valueTypeOverride?: WatchVariable["value_type"], options?: { plotVisible?: boolean }) => void>;
  addToRecentAdded: (expr: string) => void;
  // Symbol load state (from useSymbolActions)
  symbolLoadSource: SymbolLoadSource;
  setSymbolLoadSource: Dispatch<SetStateAction<SymbolLoadSource>>;
  symbolLoadMessage: string;
  setSymbolLoadMessage: Dispatch<SetStateAction<string>>;
  symbolCacheRef: React.MutableRefObject<SymbolCacheFile | null>;
  lastSymbolListRef: React.MutableRefObject<GdbListVariablesResult | null>;
  symbolCacheStats: { variables: number; typeInfo: number; expanded: number };
  setSymbolCacheStats: Dispatch<SetStateAction<{ variables: number; typeInfo: number; expanded: number }>>;
  symbolTypeCache: Record<string, GdbTypeInfo>;
  setSymbolTypeCache: Dispatch<SetStateAction<Record<string, GdbTypeInfo>>>;
}

// ── Hook ─────────────────────────────────────────────────────────────────────

export function useVariablePickerActions(d: VariablePickerActionsDeps) {
  // ── Variable Picker state ───────────────────────────────────────────────
  const [variablePickerOpen, setVariablePickerOpen] = useState(false);
  const [, setVariableSourceFiles] = useState<string[]>([]);
  const [selectedSourceFile, setSelectedSourceFile] = useState<string>("all");
  const [variableTree, setVariableTree] = useState<VariableTreeNode[]>([]);
  const [variableTreeLoading, setVariableTreeLoading] = useState(false);
  const [variableTreeError, setVariableTreeError] = useState("");
  const [variableSearch, setVariableSearch] = useState("");
  const [expandedVariableIds, setExpandedVariableIds] = useState<Record<string, boolean>>({});
  const [selectedVariableNodeId, setSelectedVariableNodeId] = useState<string | null>(null);
  const [collapsedVariableFileGroups, setCollapsedVariableFileGroups] = useState<Record<string, boolean>>({});
  const [collapsedSourceDirs, setCollapsedSourceDirs] = useState<Record<string, boolean>>({});
  const [variableProviderMode, setVariableProviderMode] = useState<VariableProviderMode>("merged");

  // ── Variable Picker view reset helpers ──────────────────────────────
  function resetVariablePickerViewState() {
    setSelectedSourceFile("all");
    setVariableSearch("");
    setCollapsedVariableFileGroups({});
    setCollapsedSourceDirs({});
    setSelectedVariableNodeId(null);
  }

  function getValidVariableCount(): number {
    return validVariableTree.length;
  }

  function hasVariablePickerViewFilter(): boolean {
    return normalizeSourceKey(selectedSourceFile, d.t.allFiles) !== "all"
      || variableSearch.trim().length > 0
      || Object.values(collapsedVariableFileGroups).some(Boolean);
  }

  // ── setVariableTreeFromResult (internal helper) ──────────────────────
  async function setVariableTreeFromResult(result: GdbListVariablesResult) {
    const nodes = await buildVariableTreeNodes(result);
    console.debug("[VariablePicker] loaded variables", {
      total: nodes.length,
      files: Array.from(new Set(nodes.map(getVariableNodeSourceKey))).length,
      selectedSourceFile,
      variableSearch,
      collapsedGroups: Object.values(collapsedVariableFileGroups).filter(Boolean).length,
    });
    setVariableTree(nodes);
    setVariableSourceFiles(result.sourceFiles || []);
  }

  // ── loadVariablesWithCache ────────────────────────────────────────────
  async function loadVariablesWithCache(forceReload: boolean) {
    setVariableTreeLoading(true); setVariableTreeError(""); d.setSymbolLoadSource("none"); d.setSymbolLoadMessage("");
    await nextFrame();
    const offlineGdbPath = resolveOfflineGdbPath(d.gdbExePath, d.toolchainBinDir);
    const offlineNmPath = resolveOfflineNmPath(d.gdbExePath, d.toolchainBinDir);
    const loadErrors: string[] = [];

    // Reset picker view when loading a fresh dataset
    const shouldResetPickerView = forceReload || variableTree.length === 0;
    if (shouldResetPickerView) {
      resetVariablePickerViewState();
    }

    try {
      if (!d.elfPath) { d.setSymbolLoadSource("error"); d.setSymbolLoadMessage(d.language==="zh"?"请先选择 ELF":"Select ELF first"); setVariableTreeLoading(false); return; }
      if (forceReload) {
        d.symbolCacheRef.current = null;
        setVariableTree([]); setVariableSourceFiles([]);
        setExpandedVariableIds({});
      }
      if (!forceReload) {
        const cache = await getValidSymbolCache(d.elfPath);
        if (cache) {
          d.symbolCacheRef.current = cache;
          await setVariableTreeFromResult({success:true,variables:cache.variables,sourceFiles:cache.sourceFiles,rawResponse:"",elapsedMs:0});
          if (cache.typeInfoByExpression) d.setSymbolTypeCache(cache.typeInfoByExpression);
          d.setSymbolLoadSource("cache");
          d.setSymbolLoadMessage(d.language==="zh"?"已从缓存加载":"Loaded from cache");
          d.setSymbolCacheStats({variables:cache.variables?.length||0,typeInfo:Object.keys(cache.typeInfoByExpression||{}).length,expanded:Object.keys(cache.expandedByExpression||{}).length});
          setVariableTreeLoading(false); return;
        }
      }
      // Always try both GDB and NM, then merge
      let gdbResult: GdbListVariablesResult | null = null;
      let nmResult: GdbListVariablesResult | null = null;

      if (variableProviderMode !== "nm") {
        try {
          gdbResult = await offlineGdbListVariables({elfPath:d.elfPath,gdbPath:offlineGdbPath});
        } catch (e) { loadErrors.push(`offline-gdb: ${String(e)}`); }
        if (gdbResult && !gdbResult.success) { loadErrors.push(`offline-gdb: ${gdbResult.error || "no variables"}`); }
      }

      if (variableProviderMode !== "gdb") {
        try {
          nmResult = await offlineNmListVariables({elfPath:d.elfPath,nmPath:offlineNmPath,gdbPath:offlineGdbPath});
        } catch (e) { loadErrors.push(`nm: ${String(e)}`); }
        if (nmResult && !nmResult.success) { loadErrors.push(`nm: ${nmResult.error || "no variables"}`); }
      }

      const mergedResult = variableProviderMode === "gdb"
        ? (gdbResult?.success ? gdbResult : null)
        : variableProviderMode === "nm"
          ? (nmResult?.success ? nmResult : null)
          : mergeVariableResults(
              gdbResult?.success ? gdbResult : null,
              nmResult?.success ? nmResult : null
            );

      if (mergedResult && mergedResult.variables.length > 0) {
        d.lastSymbolListRef.current = mergedResult;
        await setVariableTreeFromResult(mergedResult);

        const gdbCount = gdbResult?.variables?.length || 0;
        const nmCount = nmResult?.variables?.length || 0;
        const mergedCount = mergedResult.variables.length;

        const src: SymbolLoadSource = variableProviderMode === "gdb" ? "offline-gdb"
          : variableProviderMode === "nm" ? "nm-fallback"
          : gdbCount > 0 && nmCount > 0 ? "offline-gdb+nm"
          : gdbCount > 0 ? "offline-gdb" : "nm-fallback";
        d.setSymbolLoadSource(src);

        if (variableProviderMode === "merged") {
          d.setSymbolLoadMessage(
            d.language === "zh"
              ? `已加载 ${mergedCount} 个变量（GDB ${gdbCount}，NM ${nmCount}）`
              : `Loaded ${mergedCount} variables (GDB ${gdbCount}, NM ${nmCount})`
          );
        } else {
          d.setSymbolLoadMessage(
            d.language === "zh"
              ? `已加载 ${mergedCount} 个变量（${variableProviderMode.toUpperCase()}）`
              : `Loaded ${mergedCount} variables (${variableProviderMode.toUpperCase()})`
          );
        }

        const fp2 = await getFileFingerprint(d.elfPath).catch(()=>null);
        if (fp2) {
          const prevCache = d.symbolCacheRef.current;
          await writeSymbolCache({
            kind:"octolink.symbol-cache",schemaVersion:1,parserVersion:SYMBOL_CACHE_PARSER_VERSION,elfPath:d.elfPath,elfFingerprint:fp2,
            createdAt:(prevCache?.elfFingerprint?.size===fp2.size&&prevCache?.elfFingerprint?.modifiedMs===fp2.modifiedMs&&prevCache?.createdAt)?prevCache.createdAt:new Date().toISOString(),
            updatedAt:new Date().toISOString(),source: variableProviderMode === "merged" ? "offline-gdb+nm" : variableProviderMode === "gdb" ? "offline-gdb" : "nm-fallback",
            variables:mergedResult.variables,sourceFiles:mergedResult.sourceFiles,
            typeInfoByExpression:prevCache?.typeInfoByExpression??{},
            expandedByExpression:(prevCache?.parserVersion || 0) >= SYMBOL_CACHE_PARSER_VERSION ? prevCache?.expandedByExpression??{} : {},
          });
          d.symbolCacheRef.current = await readSymbolCache(d.elfPath);
          d.setSymbolCacheStats({variables:mergedCount,typeInfo:Object.keys(prevCache?.typeInfoByExpression??{}).length,expanded:Object.keys(prevCache?.expandedByExpression??{}).length});
        }
        setVariableTreeLoading(false); return;
      }
      // Runtime GDB fallback
      if (d.gdbStatus.running) {
        loadGlobalVariables();
        d.setSymbolLoadSource("fallback-runtime");
        d.setSymbolLoadMessage(d.language==="zh"?"离线失败，回退在线":"Offline failed, using Runtime");
      } else {
        const details = loadErrors.join("\n");
        d.setSymbolLoadSource("error");
        d.setSymbolLoadMessage(d.language==="zh"?`离线解析失败：${loadErrors[loadErrors.length-1]||"未知错误"}`:`Offline load failed: ${loadErrors[loadErrors.length-1]||"unknown error"}`);
        setVariableTreeError(d.language==="zh"?`变量加载失败。\n${details}`:`Variable load failed.\n${details}`);
        console.warn("[VariablePicker] loadVariablesWithCache failed", { elfPath: d.elfPath, offlineGdbPath, offlineNmPath, loadErrors });
      }
    } catch(e) {
      const msg = String(e);
      if (msg.includes("missing required key")) setVariableTreeError(d.language==="zh"?"离线 GDB 参数错误：缺少 req":"Offline GDB arg error: missing req");
      else if (msg.includes("timeout")||msg.includes("timed out")) setVariableTreeError(d.language==="zh"?"离线 GDB 超时，请检查 GDB 路径和 ELF 调试信息":"Offline GDB timeout");
      else if (msg.includes("spawn")||msg.includes("not found")) setVariableTreeError(d.language==="zh"?"无法启动 arm-none-eabi-gdb，请检查 GDB 路径":"Cannot start arm-none-eabi-gdb");
      else setVariableTreeError(msg);
      d.setSymbolLoadSource("error"); d.setSymbolLoadMessage(String(e));
    } finally { setVariableTreeLoading(false); }
  }

  // ── Variable Picker auto-load ────────────────────────────────────────
  const variablePickerAutoLoadKeyRef = useRef<string>("");
  useEffect(() => {
    if (!variablePickerOpen) { variablePickerAutoLoadKeyRef.current = ""; return; }
    if (!d.elfPath || variableTreeLoading || variableTree.length > 0) return;
    if (d.symbolLoadSource !== "none") return;
    const key = `${d.elfPath}|${d.gdbExePath}|${d.toolchainBinDir}`;
    if (variablePickerAutoLoadKeyRef.current === key) return;
    variablePickerAutoLoadKeyRef.current = key;
    void loadVariablesWithCache(false);
  }, [variablePickerOpen, d.elfPath, d.gdbExePath, d.toolchainBinDir, variableTreeLoading, variableTree.length, d.symbolLoadSource]);

  // ── ELF path change: clear stale variable tree ──────────────────────
  const lastElfPathForVariableTreeRef = useRef("");
  useEffect(() => {
    if (lastElfPathForVariableTreeRef.current === d.elfPath) return;
    lastElfPathForVariableTreeRef.current = d.elfPath;
    setVariableTree([]); setVariableSourceFiles([]);
    resetVariablePickerViewState();
    setExpandedVariableIds({});
    setVariableTreeError(""); d.setSymbolLoadSource("none"); d.setSymbolLoadMessage("");
  }, [d.elfPath]);

  // ── loadGlobalVariables ─────────────────────────────────────────────
  async function loadGlobalVariables() {
    setVariableTreeLoading(true);
    setVariableTreeError("");
    await nextFrame();
    try {
      const result = await gdbListGlobalVariables({
        includeStatic: true, includeFunctions: false, maxVariables: 50000, includeSystemFiles: false,
      });
      if (!result.success) {
        setVariableTreeError(result.error || "Failed to list variables");
        return;
      }
      const backendSourceFiles = uniqueSourceKeys(result.sourceFiles, d.t.allFiles);
      setVariableSourceFiles(backendSourceFiles);
      const cleanedResult = {
        ...result,
        variables: result.variables.filter((v) => {
          if (!v.name || !v.expression) return false;
          if (v.expression.startsWith("/") || v.expression.startsWith("\\")) return false;
          if (v.expression.includes("gnu-tools") || v.expression.includes("newlib")) return false;
          return true;
        }),
      };
      const nodes = await buildVariableTreeNodes(cleanedResult);
      setVariableTree(nodes);
    } catch (e) {
      setVariableTreeError(String(e));
    } finally {
      setVariableTreeLoading(false);
    }
  }

  // ── expandSymbolExpression ──────────────────────────────────────────
  async function expandSymbolExpression(
    expression: string,
    maxArrayItems = 16,
    options?: { force?: boolean; silent?: boolean }
  ): Promise<GdbExpandExpressionResult | null> {
    const expr = expression.trim();
    if (!expr) return null;
    // Check cache first
    if (!options?.force) {
      const cached = d.symbolCacheRef.current?.expandedByExpression?.[expr];
      if (cached) return cached;
    }
    // Prefer the live GDB/MI variable-object path when a session exists. It
    // understands typedefs, anonymous fields and debugger pretty-printers.
    let emptyRuntimeResult: GdbExpandExpressionResult | null = null;
    if (d.gdbStatus.running) {
      try {
        const result = await gdbExpandExpression({
          expression: expr, maxArrayItems,
        });
        if (result?.success && result.children.length > 0) return result;
        if (result?.success) emptyRuntimeResult = result;
      } catch {}
    }
    // Fall back to static/offline type expansion when the target is running,
    // unavailable, or GDB cannot materialize a variable object.
    let emptyOfflineResult: GdbExpandExpressionResult | null = null;
    if (d.elfPath) {
      try {
        const result = await offlineGdbExpandExpression({
          elfPath:d.elfPath, gdbPath: d.gdbExePath || null, expression: expr, maxArrayItems,
        });
        if (result?.success && result.children.length > 0) {
          await updateSymbolCache({elfPath:d.elfPath, symbolCacheRef:d.symbolCacheRef, lastSymbolListRef:d.lastSymbolListRef, setSymbolCacheStats:d.setSymbolCacheStats}, (c) => {
            if (!c.expandedByExpression) c.expandedByExpression = {};
            c.expandedByExpression[expr] = result;
          });
          return result;
        }
        if (result?.success) emptyOfflineResult = result;
      } catch {}
    }
    if (emptyRuntimeResult) return emptyRuntimeResult;
    if (emptyOfflineResult) return emptyOfflineResult;
    if (!options?.silent) {
      d.setProfileMessage({ type: "info", text: d.language === "zh" ? `无法展开: ${expr}` : `Cannot expand: ${expr}` });
    }
    return null;
  }

  // ── expandVariableNode ──────────────────────────────────────────────
  async function expandVariableNode(nodeId: string) {
    const node = findNodeById(variableTree, nodeId);
    if (!node) return;

    // Toggle collapse if already loaded
    if (node.loadedChildren) {
      setExpandedVariableIds((prev) => ({ ...prev, [nodeId]: !prev[nodeId] }));
      return;
    }

    // Load children
    setVariableTree((prev) => updateNodeInTree(prev, nodeId, (n) => ({ ...n, loadingChildren: true })));
    try {
      await nextFrame();
      const result = await expandSymbolExpression(node.expression, 16);
      if (!result) {
        d.setProfileMessage({ type: "error", text: "Failed to expand" });
        setVariableTree((prev) => updateNodeInTree(prev, nodeId, (n) => ({ ...n, loadingChildren: false })));
        return;
      }
      if (!result.success) {
        d.setProfileMessage({ type: "error", text: result.error || "Failed to expand" });
        setVariableTree((prev) => updateNodeInTree(prev, nodeId, (n) => ({ ...n, loadingChildren: false })));
        return;
      }
      const declarationArrayChildren = inferArrayChildrenFromDeclaration(node, 16);
      const resultChildren = declarationArrayChildren.length > 0 && !result.children.some((child) => child.childKind === "array_item")
        ? declarationArrayChildren
        : result.children;

      if (resultChildren.length === 0) {
        d.setProfileMessage({ type: "info", text: d.language === "zh" ? "未解析到子字段，可查看 raw ptype" : "No child fields parsed; check raw ptype" });
        setVariableTree((prev) => updateNodeInTree(prev, nodeId, (n) => ({ ...n, loadingChildren: false })));
        return;
      }
      const parentNodeSourceKey = getVariableNodeSourceKey(node);
      const childNodes: VariableTreeNode[] = resultChildren.map((c) => ({
        id: `var:${parentNodeSourceKey}:${c.expression}`,
        name: c.name,
        expression: c.expression,
        sourceFile: node.sourceFile,
        sourcePath: node.sourcePath || null,
        typeName: c.typeName || null,
        valueTypeHint: c.valueTypeHint || null,
        drawable: c.drawable,
        expandable: c.expandable,
        loadedChildren: false,
        loadingChildren: false,
        children: [],
      }));
      setVariableTree((prev) => updateNodeInTree(prev, nodeId, (n) => ({
        ...n,
        children: childNodes,
        loadedChildren: true,
        loadingChildren: false,
        typeName: result.typeName || n.typeName,
      })));
      setExpandedVariableIds((prev) => ({ ...prev, [nodeId]: true }));
    } catch (e) {
      d.setProfileMessage({ type: "error", text: String(e) });
      setVariableTree((prev) => updateNodeInTree(prev, nodeId, (n) => ({ ...n, loadingChildren: false })));
    }
  }

  // ── addVariableNodeToWatch ──────────────────────────────────────────
  function addVariableNodeToWatch(node: VariableTreeNode) {
    const expr = node.expression;
    const existing = d.watchVars.find((v) => v.expression === expr);
    if (existing) {
      d.setSelectedWatchId(existing.id);
      d.setProfileMessage({ type: "info", text: `${d.t.alreadyAdded}: ${expr}` });
      return;
    }
    if (!node.drawable && node.expandable) {
      d.setProfileMessage({ type: "info", text: d.t.complexTypeHint });
      return;
    }
    const vt = (node.valueTypeHint as WatchVariable["value_type"]) || "raw";
    d.addWatchExpressionRef.current(expr, vt, { plotVisible: node.drawable });
    d.addToRecentAdded(expr);
  }

  // ── batchAddDrawableChildren ────────────────────────────────────────
  function batchAddDrawableChildren(parentNode: VariableTreeNode) {
    if (!parentNode.loadedChildren || !parentNode.children || parentNode.children.length === 0) {
      d.setProfileMessage({ type: "info", text: d.language === "zh" ? "请先展开节点" : "Expand the node first" });
      return;
    }
    const leaves = collectDrawableLeaves(parentNode);
    if (leaves.length === 0) {
      d.setProfileMessage({ type: "info", text: d.language === "zh" ? "没有可绘图的叶子成员" : "No drawable leaf members" });
      return;
    }
    let added = 0;
    for (const leaf of leaves) {
      const existing = d.watchVars.find((v) => v.expression === leaf.expression);
      if (!existing) {
        const vt = (leaf.valueTypeHint as WatchVariable["value_type"]) || "raw";
        d.addWatchExpressionRef.current(leaf.expression, vt, { plotVisible: true });
        d.addToRecentAdded(leaf.expression);
        added++;
      }
    }
    const msg = d.t.addedNVariables.replace("{n}", String(added));
    d.setProfileMessage({ type: "success", text: msg });
  }

  // ── getFilteredVariableTree / getGroupedVariableTree ────────────────
  function getFilteredVariableTree(): VariableTreeNode[] {
    return filteredVariableTree;
  }

  function getGroupedVariableTree(projectRoot: string): Record<string, VariableTreeNode[]> {
    if (projectRoot === projectRootForVariablePicker) return groupedVariableTree;
    return groupVariableTreeBySource(variableTree, selectedSourceFile, variableSearch, projectRoot, d.t.allFiles, d.t.unknownSource);
  }

  // ── Derived values ──────────────────────────────────────────────────
  const sourceFilesForSidebar = useMemo(
    () => buildSourceFilesList(variableTree, d.t.allFiles),
    [variableTree, d.t.allFiles],
  );

  const validVariableTree = useMemo(
    () => variableTree.filter((n) => !isInvalidVariableNode(n)),
    [variableTree],
  );

  const projectRootForVariablePicker = useMemo(() => {
    return inferProjectRootFromSourceKeys(sourceFilesForSidebar.filter((k) => k !== "all"));
  }, [sourceFilesForSidebar]);

  const filteredVariableTree = useMemo(
    () => filterVariableTree(variableTree, selectedSourceFile, variableSearch, d.t.allFiles),
    [variableTree, selectedSourceFile, variableSearch, d.t.allFiles],
  );

  const groupedVariableTree = useMemo(
    () => groupVariableTreeBySource(variableTree, selectedSourceFile, variableSearch, projectRootForVariablePicker, d.t.allFiles, d.t.unknownSource),
    [variableTree, selectedSourceFile, variableSearch, projectRootForVariablePicker, d.t.allFiles, d.t.unknownSource],
  );

  const sourceFileTree = useMemo(
    () => buildSourceFileTree(
      sourceFilesForSidebar.filter((k) => k !== "all"),
      validVariableTree,
      projectRootForVariablePicker,
      d.t.allFiles,
      d.t.unknownSource,
    ),
    [sourceFilesForSidebar, validVariableTree, projectRootForVariablePicker, d.t.allFiles, d.t.unknownSource],
  );

  // Reset selectedSourceFile if it's no longer in the sidebar list
  useEffect(() => {
    const keys = new Set(sourceFilesForSidebar.map((k) => normalizeSourceKey(k, d.t.allFiles)));
    if (!keys.has(normalizeSourceKey(selectedSourceFile, d.t.allFiles))) {
      setSelectedSourceFile("all");
    }
  }, [sourceFilesForSidebar, selectedSourceFile]);

  // ── Return ──────────────────────────────────────────────────────────
  return {
    // State
    variablePickerOpen, setVariablePickerOpen,
    selectedSourceFile, setSelectedSourceFile,
    variableTree, setVariableTree,
    variableTreeLoading, setVariableTreeLoading,
    variableTreeError, setVariableTreeError,
    variableSearch, setVariableSearch,
    expandedVariableIds, setExpandedVariableIds,
    selectedVariableNodeId, setSelectedVariableNodeId,
    collapsedVariableFileGroups, setCollapsedVariableFileGroups,
    collapsedSourceDirs, setCollapsedSourceDirs,
    variableProviderMode, setVariableProviderMode,
    // Functions
    resetVariablePickerViewState,
    getValidVariableCount,
    hasVariablePickerViewFilter,
    loadVariablesWithCache,
    loadGlobalVariables,
    expandSymbolExpression,
    expandVariableNode,
    addVariableNodeToWatch,
    batchAddDrawableChildren,
    getFilteredVariableTree,
    getGroupedVariableTree,
    // Derived
    sourceFilesForSidebar,
    projectRootForVariablePicker,
    sourceFileTree,
  };
}
