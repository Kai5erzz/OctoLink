import type { VariableTreeNode, SourceFileTreeNode, GdbVariableSymbol, GdbListVariablesResult, ElfSymbol, GdbTypeInfo, GdbExpandExpressionResult } from "../types/symbols";
import type { WatchVariable } from "../types/gdb";

export function normalizeFsPath(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+/g, "/");
}

export function basenamePath(path: string): string {
  const parts = normalizeFsPath(path).split("/").filter(Boolean);
  return parts[parts.length - 1] || path;
}

export function isInvalidVariableNode(node: VariableTreeNode): boolean {
  const name = node.name.trim();
  const expr = node.expression.trim();
  if (!name || !expr) return true;
  if (name === "File" || expr === "File") return true;
  if (name.endsWith("variables:") || expr.endsWith("variables:")) return true;
  if (expr.startsWith("/") || expr.startsWith("\\")) return true;
  if (expr.includes("gnu-tools") || expr.includes("newlib") || expr.includes("arm-none-eabi")) return true;
  return false;
}

export function findNodeById(nodes: VariableTreeNode[], id: string): VariableTreeNode | null {
  for (const n of nodes) {
    if (n.id === id) return n;
    if (n.children) {
      const found = findNodeById(n.children, id);
      if (found) return found;
    }
  }
  return null;
}

export function getVariableNodeSourceKey(node: VariableTreeNode): string {
  return node.sourcePath || node.sourceFile || "unknown";
}

export function displaySourceFileName(pathOrName: string, allFilesLabel: string, unknownSourceLabel: string): string {
  if (!pathOrName) return "unknown";
  const trimmed = pathOrName.trim();
  if (!trimmed) return "unknown";
  if (trimmed === "all" || trimmed === allFilesLabel) return allFilesLabel;
  if (trimmed === "unknown") return unknownSourceLabel;
  const normalized = trimmed.replace(/\\/g, "/");
  const parts = normalized.split("/").filter(Boolean);
  if (parts.length === 0) return trimmed;
  if (parts.length >= 3) return `${parts[parts.length - 3]}/${parts[parts.length - 2]}/${parts[parts.length - 1]}`;
  if (parts.length >= 2) return `${parts[parts.length - 2]}/${parts[parts.length - 1]}`;
  return parts[0];
}

export function getSourceDisplayPath(sourceKey: string, projectRoot: string, allFilesLabel: string, unknownSourceLabel: string): string {
  const key = normalizeFsPath(sourceKey);
  const root = normalizeFsPath(projectRoot);

  if (key === "all") return allFilesLabel;
  if (key === "unknown") return unknownSourceLabel;

  let relative = key;

  if (root && key.toLowerCase().startsWith(root.toLowerCase() + "/")) {
    relative = key.slice(root.length + 1);
  }

  const markers = [
    "/Core/", "/User/", "/Drivers/", "/Middlewares/",
    "/USB_DEVICE/", "/CommonTables/", "/Src/", "/task/",
    "/bsp/", "/components/", "/application/", "/Application/",
  ];

  for (const marker of markers) {
    const idx = relative.indexOf(marker);
    if (idx >= 0) {
      relative = relative.slice(idx + 1);
      break;
    }
  }

  const parts = relative.split("/").filter(Boolean);
  if (parts.length > 5) {
    relative = parts.slice(-5).join("/");
  }

  return relative || key;
}

// ── Tree manipulation ───────────────────────────────────────────────────

export function updateNodeInTree(nodes: VariableTreeNode[], id: string, updater: (n: VariableTreeNode) => VariableTreeNode): VariableTreeNode[] {
  return nodes.map((n) => {
    if (n.id === id) return updater(n);
    if (n.children) return { ...n, children: updateNodeInTree(n.children, id, updater) };
    return n;
  });
}

export function collectDrawableLeaves(node: VariableTreeNode): VariableTreeNode[] {
  const result: VariableTreeNode[] = [];
  function walk(n: VariableTreeNode) {
    if (n.drawable && !n.expandable) result.push(n);
    for (const c of n.children ?? []) walk(c);
  }
  walk(node);
  return result;
}

// ── Path utilities ──────────────────────────────────────────────────────

export function splitPath(path: string): string[] {
  return normalizeFsPath(path).split("/").filter(Boolean);
}

export function longestCommonPrefix(partsList: string[][]): string[] {
  if (partsList.length === 0) return [];
  const prefix: string[] = [];
  for (let i = 0; ; i++) {
    const first = partsList[0][i];
    if (!first) break;
    if (partsList.every((parts) => parts[i] === first)) {
      prefix.push(first);
    } else {
      break;
    }
  }
  return prefix;
}

export function inferProjectRootFromSourceKeys(sourceKeys: string[]): string {
  const valid = sourceKeys
    .filter((k) => k !== "all" && k !== "unknown")
    .map(normalizeFsPath)
    .filter((p) => p.includes("/"));

  if (valid.length === 0) return "";

  const partsList = valid.map(splitPath);
  let prefix = longestCommonPrefix(partsList);

  const rootMarkers = new Set([
    "Core", "User", "Drivers", "Middlewares", "USB_DEVICE",
    "CommonTables", "Src", "task", "bsp", "components",
    "application", "Application",
  ]);

  while (prefix.length > 0 && rootMarkers.has(prefix[prefix.length - 1])) {
    prefix = prefix.slice(0, -1);
  }

  return prefix.join("/");
}

// ── Source file tree builder ────────────────────────────────────────────

export function getVariableSymbolSourceKey(v: GdbVariableSymbol): string {
  return v.sourcePath || v.sourceFile || "unknown";
}

export function buildSourceFileTree(
  sourceKeys: string[],
  nodes: VariableTreeNode[],
  projectRoot: string,
  allFilesLabel: string,
  unknownSourceLabel: string,
): SourceFileTreeNode[] {
  const root: SourceFileTreeNode = { id: "root", name: "root", isFile: false, count: 0, children: [] };
  const countByKey = new Map<string, number>();
  for (const node of nodes) {
    const key = getVariableNodeSourceKey(node);
    countByKey.set(key, (countByKey.get(key) || 0) + 1);
  }

  for (const sourceKey of sourceKeys) {
    if (sourceKey === "all" || sourceKey === "unknown") continue;
    const displayPath = getSourceDisplayPath(sourceKey, projectRoot, allFilesLabel, unknownSourceLabel);
    const parts = displayPath.split("/").filter(Boolean);
    if (parts.length === 0) continue;

    let cur = root;
    let currentDisplayId = "";
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const isFile = i === parts.length - 1;
      currentDisplayId = currentDisplayId ? `${currentDisplayId}/${part}` : part;
      const childId = isFile
        ? `file:${sourceKey}`
        : `dir:${currentDisplayId}`;
      let child = cur.children.find((c) => c.id === childId);
      if (!child) {
        child = {
          id: childId,
          name: part,
          fullPath: isFile ? sourceKey : undefined,
          displayPath: isFile ? displayPath : currentDisplayId,
          isFile,
          count: isFile ? (countByKey.get(sourceKey) || 0) : 0,
          children: [],
        };
        cur.children.push(child);
      }
      cur = child;
    }
  }

  function sortTree(node: SourceFileTreeNode) {
    node.children.sort((a, b) => {
      if (a.isFile !== b.isFile) return a.isFile ? 1 : -1;
      return a.name.localeCompare(b.name);
    });
    node.children.forEach(sortTree);
  }
  function accumulateCount(node: SourceFileTreeNode): number {
    if (node.isFile) return node.count;
    node.count = node.children.reduce((sum, child) => sum + accumulateCount(child), 0);
    return node.count;
  }

  sortTree(root);
  accumulateCount(root);
  return root.children;
}

// ── Variable result merging ─────────────────────────────────────────────

export function mergeVariableResults(
  primary: GdbListVariablesResult | null,
  secondary: GdbListVariablesResult | null
): GdbListVariablesResult | null {
  const vars = new Map<string, GdbVariableSymbol>();
  const sourceFiles = new Set<string>();

  const addResult = (r: GdbListVariablesResult | null) => {
    if (!r?.variables) return;
    for (const sf of r.sourceFiles || []) {
      if (sf) sourceFiles.add(sf);
    }
    for (const v of r.variables) {
      if (!v || !v.name || !v.expression) continue;
      if (v.expression.startsWith("/") || v.expression.startsWith("\\")) continue;
      const key = v.expression || v.name;
      const existing = vars.get(key);
      if (existing) {
        const mergedSourceFile = existing.sourceFile && existing.sourceFile !== "unknown"
          ? existing.sourceFile
          : v.sourceFile;
        const mergedSourcePath = existing.sourcePath || v.sourcePath;
        vars.set(key, {
          ...existing,
          sourceFile: mergedSourceFile,
          sourcePath: mergedSourcePath,
          declaration: existing.declaration || v.declaration,
          typeText: existing.typeText || v.typeText,
        });
      } else {
        vars.set(key, v);
      }
    }
  };

  addResult(primary);
  addResult(secondary);

  const mergedVars = Array.from(vars.values()).sort((a, b) =>
    (a.expression || a.name).localeCompare(b.expression || b.name)
  );

  if (mergedVars.length === 0) return null;

  return {
    success: true,
    variables: mergedVars,
    sourceFiles: Array.from(sourceFiles),
    rawResponse: [
      primary?.rawResponse || "",
      secondary?.rawResponse || "",
    ].filter(Boolean).join("\n\n--- merged with nm ---\n\n"),
    elapsedMs: (primary?.elapsedMs || 0) + (secondary?.elapsedMs || 0),
    error: null,
    diagnostics: {
      gdbCount: primary?.variables?.length || 0,
      nmCount: secondary?.variables?.length || 0,
      mergedCount: mergedVars.length,
      gdbError: primary?.error || null,
      nmError: secondary?.error || null,
    } as unknown,
  };
}

// ── Symbol value type inference ─────────────────────────────────────────

export function guessValueTypeFromSymbol(symbol: ElfSymbol): WatchVariable["value_type"] {
  const name = symbol.name.toLowerCase();

  if (name.includes("yaw") || name.includes("roll") || name.includes("pitch") ||
      name.includes("angle") || name.includes("gyro") || name.includes("acc") ||
      name.includes("temp") || name.includes("float")) return "float";

  if (name.includes("tick") || name.includes("count") || name.includes("cnt") ||
      name.includes("time") || name.includes("timestamp")) return "u32";

  if (symbol.size === 4) return "u32";
  if (symbol.size === 2) return "u16";
  if (symbol.size === 1) return "u8";

  return "u32";
}

// ── Symbol cache helpers ──────────────────────────────────────────────────

export interface SymbolCacheFile {
  kind: "octolink.symbol-cache";
  schemaVersion: 1;
  parserVersion?: number;
  elfPath: string;
  elfFingerprint: { size: number; modifiedMs: number };
  createdAt: string;
  updatedAt: string;
  source: "offline-gdb" | "offline-gdb+nm" | "runtime-gdb" | "nm-fallback" | "workspace";
  variables: GdbVariableSymbol[];
  sourceFiles: string[];
  typeInfoByExpression?: Record<string, GdbTypeInfo>;
  expandedByExpression?: Record<string, GdbExpandExpressionResult>;
}

export const SYMBOL_CACHE_PARSER_VERSION = 4;

export function getSymbolCachePath(elf: string): string {
  return elf + ".octolink.symbol-cache.json";
}

export function isSymbolCacheValid(cache: SymbolCacheFile, fp: { size: number; modifiedMs: number }): boolean {
  return cache?.schemaVersion === 1
    && cache?.kind === "octolink.symbol-cache"
    && (cache?.parserVersion || 0) >= SYMBOL_CACHE_PARSER_VERSION
    && cache?.elfFingerprint?.size === fp.size
    && cache?.elfFingerprint?.modifiedMs === fp.modifiedMs;
}

// ── Source key normalization ─────────────────────────────────────────────

export function normalizeSourceKey(key: string | null | undefined, allFilesLabel: string): string {
  if (!key) return "unknown";
  const trimmed = key.trim();
  if (!trimmed) return "unknown";
  if (trimmed === "all" || trimmed === allFilesLabel) return "all";
  return trimmed;
}

export function uniqueSourceKeys(keys: string[], allFilesLabel: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of keys) {
    const key = normalizeSourceKey(raw, allFilesLabel);
    if (key === "unknown" || key === "all") continue;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(key);
  }
  return result;
}

export function buildSourceFilesList(nodes: VariableTreeNode[], allFilesLabel: string): string[] {
  const fromNodes = nodes
    .filter((n) => !isInvalidVariableNode(n))
    .map(getVariableNodeSourceKey)
    .map((k) => normalizeSourceKey(k, allFilesLabel))
    .filter((sf) => sf !== "unknown" && sf !== "all");
  const cleaned = Array.from(new Set(fromNodes)).sort((a, b) => a.localeCompare(b));
  return ["all", ...cleaned];
}

export function filterVariableTree(
  nodes: VariableTreeNode[],
  selectedSourceFile: string,
  variableSearch: string,
  allFilesLabel: string,
): VariableTreeNode[] {
  let filtered = nodes.filter((n) => !isInvalidVariableNode(n));
  const selectedKey = normalizeSourceKey(selectedSourceFile, allFilesLabel);
  if (selectedKey !== "all") {
    filtered = filtered.filter((n) => normalizeSourceKey(getVariableNodeSourceKey(n), allFilesLabel) === selectedKey);
  }
  if (variableSearch.trim()) {
    const q = variableSearch.toLowerCase();
    filtered = filtered.filter((n) =>
      n.name.toLowerCase().includes(q)
      || n.expression.toLowerCase().includes(q)
      || (n.sourceFile || "").toLowerCase().includes(q)
      || (n.sourcePath || "").toLowerCase().includes(q)
    );
  }
  return filtered;
}

export function groupVariableTreeBySource(
  nodes: VariableTreeNode[],
  selectedSourceFile: string,
  variableSearch: string,
  projectRoot: string,
  allFilesLabel: string,
  unknownSourceLabel: string,
): Record<string, VariableTreeNode[]> {
  const filtered = filterVariableTree(nodes, selectedSourceFile, variableSearch, allFilesLabel);
  const groups: Record<string, VariableTreeNode[]> = {};
  for (const node of filtered) {
    const key = normalizeSourceKey(getVariableNodeSourceKey(node), allFilesLabel);
    if (key === "unknown") continue;
    if (!groups[key]) groups[key] = [];
    groups[key].push(node);
  }
  return Object.fromEntries(
    Object.entries(groups).sort(([a], [b]) =>
      getSourceDisplayPath(a, projectRoot, allFilesLabel, unknownSourceLabel)
        .localeCompare(getSourceDisplayPath(b, projectRoot, allFilesLabel, unknownSourceLabel))
    )
  );
}
