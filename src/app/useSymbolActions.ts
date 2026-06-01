import { useState, useRef, type Dispatch, type SetStateAction } from "react";
import { listElfSymbols, offlineGdbQueryType, gdbQueryType } from "./tauriApi";
import { guessValueTypeFromSymbol } from "./variableUtils";
import type { SymbolCacheFile } from "./variableUtils";
import { updateSymbolCache } from "./symbolCacheHelpers";
import type { SymbolLoadSource } from "./workspaceHelpers";
import type { ElfSymbol, GdbTypeInfo, GdbListVariablesResult } from "../types/symbols";
import type { WatchVariable, GdbStatus } from "../types/gdb";

export interface UseSymbolActionsDeps {
  elfPath: string;
  gdbExePath: string;
  toolchainBinDir: string;
  language: string;
  t: { typeQueryFailed: string; complex: string; addRaw: string; startGdbForTypes: string; guessType: string };
  gdbStatus: GdbStatus;
  setProfileMessage: Dispatch<SetStateAction<{ type: "error" | "info" | "success"; text: string } | null>>;
  addWatchExpressionRef: React.MutableRefObject<(expression: string, valueTypeOverride?: WatchVariable["value_type"], options?: { plotVisible?: boolean }) => void>;
}

export function useSymbolActions(d: UseSymbolActionsDeps) {
  // ── Symbol Browser state ─────────────────────────────────────────────────
  const [symbolBrowserOpen, setSymbolBrowserOpen] = useState(false);
  const [symbols, setSymbols] = useState<ElfSymbol[]>([]);
  const [symbolsLoading, setSymbolsLoading] = useState(false);
  const [symbolsError, setSymbolsError] = useState("");
  const [symbolSearch, setSymbolSearch] = useState("");
  const [includeFunctions, setIncludeFunctions] = useState(false);
  const [symbolTypeFilter, setSymbolTypeFilter] = useState<"all" | "variables" | "functions">("variables");

  // ── Symbol type cache ────────────────────────────────────────────────────
  const [symbolTypeCache, setSymbolTypeCache] = useState<Record<string, GdbTypeInfo>>({});
  const [symbolTypeLoading, setSymbolTypeLoading] = useState<Record<string, boolean>>({});

  // ── Symbol load status & cache refs ──────────────────────────────────────
  const [symbolLoadSource, setSymbolLoadSource] = useState<SymbolLoadSource>("none");
  const [symbolLoadMessage, setSymbolLoadMessage] = useState("");
  const symbolCacheRef = useRef<SymbolCacheFile | null>(null);
  const lastSymbolListRef = useRef<GdbListVariablesResult | null>(null);
  const [symbolCacheStats, setSymbolCacheStats] = useState({ variables: 0, typeInfo: 0, expanded: 0 });

  // ── Symbol type queries ──────────────────────────────────────────────────

  async function queryGdbType(expression: string, includePtype = false): Promise<GdbTypeInfo | null> {
    try {
      return await gdbQueryType({ expression, includePtype });
    } catch (e) {
      d.setProfileMessage({ type: "error", text: String(e) });
      return null;
    }
  }

  async function querySymbolType(
    expression: string,
    includePtype = false,
    options?: { force?: boolean; silent?: boolean }
  ): Promise<GdbTypeInfo | null> {
    const expr = expression.trim();
    if (!expr) return null;
    if (!options?.force) {
      const cached = symbolTypeCache[expr];
      if (cached) return cached;
      const cacheEntry = symbolCacheRef.current?.typeInfoByExpression?.[expr];
      if (cacheEntry) {
        setSymbolTypeCache((prev) => ({ ...prev, [expr]: cacheEntry }));
        return cacheEntry;
      }
    }
    if (d.elfPath) {
      try {
        const info = await offlineGdbQueryType({ elfPath: d.elfPath, gdbPath: d.gdbExePath || null, expression: expr });
        if (info) {
          setSymbolTypeCache((prev) => ({ ...prev, [expr]: info }));
          await updateSymbolCache({ elfPath: d.elfPath, symbolCacheRef, lastSymbolListRef, setSymbolCacheStats }, (c) => {
            if (!c.typeInfoByExpression) c.typeInfoByExpression = {};
            c.typeInfoByExpression[expr] = info;
          });
          return info;
        }
      } catch {}
    }
    if (d.gdbStatus.running) {
      const info = await queryGdbType(expr, includePtype);
      if (info) {
        setSymbolTypeCache((prev) => ({ ...prev, [expr]: info }));
        return info;
      }
    }
    if (!options?.silent) {
      d.setProfileMessage({ type: "info", text: d.language === "zh" ? `无法查询类型: ${expr}` : `Cannot query type: ${expr}` });
    }
    return null;
  }

  // ── Symbol Browser actions ───────────────────────────────────────────────

  async function loadElfSymbols() {
    if (!d.elfPath.trim()) {
      setSymbolsError(d.language === "zh" ? "请先选择 ELF 文件" : "Please select an ELF file first");
      return;
    }
    setSymbolsLoading(true);
    setSymbolsError("");
    try {
      const result = await listElfSymbols({
        elfPath: d.elfPath,
        toolchainBinDir: d.toolchainBinDir || null,
        nmPath: null,
        includeFunctions,
        maxSymbols: 8000,
      });
      if (!result.success) {
        setSymbolsError(result.error || "Failed to load symbols");
        return;
      }
      setSymbols(result.symbols);
    } catch (e) {
      setSymbolsError(String(e));
    } finally {
      setSymbolsLoading(false);
    }
  }

  async function resolveSymbolType(symbol: ElfSymbol) {
    setSymbolTypeLoading((prev) => ({ ...prev, [symbol.name]: true }));
    const info = await querySymbolType(symbol.name, false, { force: true });
    setSymbolTypeLoading((prev) => ({ ...prev, [symbol.name]: false }));
    if (info) {
      setSymbolTypeCache((prev) => ({ ...prev, [symbol.name]: info }));
      if (!info.success) {
        d.setProfileMessage({ type: "info", text: `${d.t.typeQueryFailed}: ${info.error || "unknown"}` });
      }
    }
  }

  function addWatchFromSymbol(symbol: ElfSymbol) {
    const addExpr = d.addWatchExpressionRef.current;
    const cached = symbolTypeCache[symbol.name];
    if (cached && cached.success) {
      if (cached.expandable && !cached.drawable) {
        addExpr(symbol.name, "raw", { plotVisible: false });
        d.setProfileMessage({ type: "info", text: `${symbol.name}: ${d.t.complex}. ${d.t.addRaw}` });
      } else if (cached.valueTypeHint) {
        addExpr(symbol.name, cached.valueTypeHint as WatchVariable["value_type"]);
      } else {
        addExpr(symbol.name, guessValueTypeFromSymbol(symbol));
      }
    } else {
      const guessed = guessValueTypeFromSymbol(symbol);
      addExpr(symbol.name, guessed);
      if (!d.gdbStatus.running) {
        d.setProfileMessage({ type: "info", text: `${d.t.startGdbForTypes}. ${d.t.guessType}: ${guessed}` });
      }
    }
  }

  return {
    // Symbol Browser state
    symbolBrowserOpen, setSymbolBrowserOpen,
    symbols, setSymbols,
    symbolsLoading, setSymbolsLoading,
    symbolsError, setSymbolsError,
    symbolSearch, setSymbolSearch,
    includeFunctions, setIncludeFunctions,
    symbolTypeFilter, setSymbolTypeFilter,
    // Type cache
    symbolTypeCache, setSymbolTypeCache,
    symbolTypeLoading, setSymbolTypeLoading,
    // Load status & cache refs
    symbolLoadSource, setSymbolLoadSource,
    symbolLoadMessage, setSymbolLoadMessage,
    symbolCacheRef,
    lastSymbolListRef,
    symbolCacheStats, setSymbolCacheStats,
    // Functions
    queryGdbType,
    querySymbolType,
    loadElfSymbols,
    resolveSymbolType,
    addWatchFromSymbol,
  };
}
