import type { I18nDict } from "../../app/i18n";
import type { WatchVariable, GdbStatus } from "../../types/gdb";
import type { ElfSymbol, GdbTypeInfo } from "../../types/symbols";

// ── Pure helper ─────────────────────────────────────────────────────────

function guessValueTypeFromSymbol(symbol: ElfSymbol): WatchVariable["value_type"] {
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

// ── Component ───────────────────────────────────────────────────────────

export function SymbolBrowserModal({
  elfPath,
  symbolSearch,
  symbols,
  symbolsLoading,
  symbolsError,
  includeFunctions,
  symbolTypeFilter,
  symbolTypeCache,
  symbolTypeLoading,
  watchVars,
  gdbStatus,
  t,
  onClose,
  onSymbolSearchChange,
  onIncludeFunctionsChange,
  onSymbolTypeFilterChange,
  onLoadElfSymbols,
  onResolveSymbolType,
  onAddWatchFromSymbol,
}: {
  elfPath: string;
  symbolSearch: string;
  symbols: ElfSymbol[];
  symbolsLoading: boolean;
  symbolsError: string | null;
  includeFunctions: boolean;
  symbolTypeFilter: "all" | "variables" | "functions";
  symbolTypeCache: Record<string, GdbTypeInfo>;
  symbolTypeLoading: Record<string, boolean>;
  watchVars: WatchVariable[];
  gdbStatus: GdbStatus;
  t: I18nDict;
  onClose: () => void;
  onSymbolSearchChange: (value: string) => void;
  onIncludeFunctionsChange: (value: boolean) => void;
  onSymbolTypeFilterChange: (value: "all" | "variables" | "functions") => void;
  onLoadElfSymbols: () => void;
  onResolveSymbolType: (symbol: ElfSymbol) => void;
  onAddWatchFromSymbol: (symbol: ElfSymbol) => void;
}) {
  return (
    <div className="settings-backdrop" onClick={onClose}>
      <div className="settings-modal symbol-modal" onClick={(e) => e.stopPropagation()}>
        <div className="settings-header">
          <div>
            <h2>{t.symbolBrowser}</h2>
            <p style={{ margin: 0, fontSize: "0.75em", color: "var(--muted)", maxWidth: "400px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{elfPath}</p>
          </div>
          <button className="settings-close" onClick={onClose}>&times;</button>
        </div>
        <div className="symbol-toolbar">
          <input
            type="text"
            className="symbol-search-input"
            placeholder={t.searchSymbols}
            value={symbolSearch}
            onChange={(e) => onSymbolSearchChange(e.target.value)}
          />
          <button className="btn-sm btn-secondary" onClick={onLoadElfSymbols} disabled={symbolsLoading}>
            {symbolsLoading ? "..." : t.reloadSymbols}
          </button>
          <label className="watch-interval-label">
            <input type="checkbox" checked={includeFunctions} onChange={(e) => onIncludeFunctionsChange(e.target.checked)} />
            <span>{t.includeFunctions}</span>
          </label>
          <select className="symbol-filter-select" value={symbolTypeFilter} onChange={(e) => onSymbolTypeFilterChange(e.target.value as "all" | "variables" | "functions")}>
            <option value="variables">{t.variables || "Variables"}</option>
            <option value="functions">Functions</option>
            <option value="all">All</option>
          </select>
        </div>
        {symbolsError && <div className="symbol-error">{symbolsError}</div>}
        <div className="symbol-table-container">
          {symbolsLoading && symbols.length === 0 ? (
            <div className="symbol-empty">Loading symbols...</div>
          ) : symbols.length === 0 ? (
            <div className="symbol-empty">{symbolsError ? "" : "No symbols loaded. Click Reload Symbols."}</div>
          ) : (() => {
            const filtered = symbols.filter((s) => {
              if (symbolSearch && !s.name.toLowerCase().includes(symbolSearch.toLowerCase())) return false;
              if (symbolTypeFilter === "variables" && !s.isVariable) return false;
              if (symbolTypeFilter === "functions" && !s.isFunction) return false;
              return true;
            });
            const displayLimit = 500;
            const displayed = filtered.slice(0, displayLimit);
            return (
              <>
                {filtered.length > displayLimit && (
                  <div className="symbol-count-info">{t.showingCount.replace("{0}", String(displayLimit)).replace("{1}", String(filtered.length))}</div>
                )}
                <table className="symbol-table">
                  <thead>
                    <tr>
                      <th>{t.symbolName}</th>
                      <th>{t.address}</th>
                      <th>{t.symbolSize}</th>
                      <th>{t.section}</th>
                      <th>{t.gdbType}</th>
                      <th>{t.addType}</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {displayed.map((sym) => {
                      const cached = symbolTypeCache[sym.name];
                      const isLoadingType = symbolTypeLoading[sym.name];
                      const gdbTypeName = cached?.typeName || "—";
                      const addType = cached?.valueTypeHint || guessValueTypeFromSymbol(sym);
                      const isComplex = cached?.expandable && !cached?.drawable;
                      const alreadyAdded = watchVars.some((v) => v.expression === sym.name);
                      return (
                        <tr key={sym.name} className="symbol-row">
                          <td className="symbol-name">{sym.name}</td>
                          <td className="symbol-address">{sym.address}</td>
                          <td>{sym.size !== null && sym.size !== undefined ? `0x${sym.size.toString(16)}` : "—"}</td>
                          <td>{sym.sectionHint}</td>
                          <td>
                            {isLoadingType ? (
                              <span style={{ color: "var(--muted)" }}>...</span>
                            ) : cached ? (
                              <span className={isComplex ? "badge badge-stale" : "badge badge-ok"}>{gdbTypeName}</span>
                            ) : (
                              <button className="btn-sm btn-secondary" style={{ fontSize: "0.7em", height: "22px", padding: "0 6px" }} onClick={() => onResolveSymbolType(sym)} disabled={!gdbStatus.running} title={!gdbStatus.running ? t.startGdbForTypes : ""}>{t.resolveType}</button>
                            )}
                          </td>
                          <td>
                            <span className={isComplex ? "badge badge-stale" : "badge badge-ok"}>
                              {isComplex ? t.complex : addType}
                            </span>
                          </td>
                          <td>
                            {alreadyAdded ? (
                              <span className="badge badge-neutral">{t.alreadyAdded}</span>
                            ) : (
                              <button className="btn-sm btn-accent" style={{ fontSize: "0.7em", height: "22px", padding: "0 6px" }} onClick={() => onAddWatchFromSymbol(sym)}>
                                {isComplex ? t.addRaw : t.addToWatch}
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </>
            );
          })()}
        </div>
      </div>
    </div>
  );
}
