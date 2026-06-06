/**
 * Async helpers for reading/writing/updating the symbol cache file on disk.
 * Depends only on tauriApi and variableUtils — no React state.
 */
import { readTextFile, writeTextFile, getFileFingerprint } from "./tauriApi";
import { getSymbolCachePath, isSymbolCacheValid } from "./variableUtils";
import { SYMBOL_CACHE_PARSER_VERSION } from "./variableUtils";
import type { SymbolCacheFile } from "./variableUtils";

export async function readSymbolCache(elfPath: string): Promise<SymbolCacheFile | null> {
  try {
    const path = getSymbolCachePath(elfPath);
    const raw = await readTextFile(path);
    const parsed = JSON.parse(raw);
    if (parsed?.kind === "octolink.symbol-cache" && parsed?.schemaVersion === 1) return parsed as SymbolCacheFile;
    return null;
  } catch { return null; }
}

export async function writeSymbolCache(cache: SymbolCacheFile): Promise<void> {
  try {
    const path = getSymbolCachePath(cache.elfPath);
    await writeTextFile(path, JSON.stringify(cache, null, 2));
  } catch {}
}

export async function getValidSymbolCache(elfPath: string): Promise<SymbolCacheFile | null> {
  try {
    const fp = await getFileFingerprint(elfPath);
    const cache = await readSymbolCache(elfPath);
    if (cache && isSymbolCacheValid(cache, fp)) return cache;
    return null;
  } catch { return null; }
}

export interface UpdateSymbolCacheDeps {
  elfPath: string;
  symbolCacheRef: React.MutableRefObject<SymbolCacheFile | null>;
  lastSymbolListRef: React.MutableRefObject<{ variables: import("../types/symbols").GdbVariableSymbol[]; sourceFiles?: string[] } | null>;
  setSymbolCacheStats: (stats: { variables: number; typeInfo: number; expanded: number }) => void;
}

export async function updateSymbolCache(
  deps: UpdateSymbolCacheDeps,
  mutator: (cache: SymbolCacheFile) => void,
): Promise<void> {
  const { elfPath, symbolCacheRef, lastSymbolListRef, setSymbolCacheStats } = deps;
  if (!elfPath) return;
  try {
    let cache = symbolCacheRef.current;
    if (!cache) {
      const fp = await getFileFingerprint(elfPath).catch(() => null);
      if (!fp) return;
      cache = await readSymbolCache(elfPath);
      if (!cache || !isSymbolCacheValid(cache, fp)) {
        const lr = lastSymbolListRef.current;
        if (!lr || !lr.variables) return;
        cache = {
          kind: "octolink.symbol-cache", schemaVersion: 1, parserVersion: SYMBOL_CACHE_PARSER_VERSION, elfPath, elfFingerprint: fp,
          createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
          source: "offline-gdb", variables: lr.variables, sourceFiles: lr.sourceFiles || [],
          typeInfoByExpression: {}, expandedByExpression: {},
        };
      }
    }
    cache.parserVersion = SYMBOL_CACHE_PARSER_VERSION;
    mutator(cache);
    cache.updatedAt = new Date().toISOString();
    await writeSymbolCache(cache);
    symbolCacheRef.current = cache;
    setSymbolCacheStats({
      variables: cache.variables?.length || 0,
      typeInfo: Object.keys(cache.typeInfoByExpression || {}).length,
      expanded: Object.keys(cache.expandedByExpression || {}).length,
    });
  } catch {}
}
