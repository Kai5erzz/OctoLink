import type { I18nDict } from "../../app/i18n";
import type { WatchVariable, GdbStatus } from "../../types/gdb";
import type { ElfSymbol, GdbTypeInfo } from "../../types/symbols";
import { SymbolBrowserModal } from "./SymbolBrowserModal";

export function SymbolBrowserHost({
  symbolBrowserOpen,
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
  symbolBrowserOpen: boolean;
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
  if (!symbolBrowserOpen) return null;

  return (
    <SymbolBrowserModal
      elfPath={elfPath}
      symbolSearch={symbolSearch}
      symbols={symbols}
      symbolsLoading={symbolsLoading}
      symbolsError={symbolsError}
      includeFunctions={includeFunctions}
      symbolTypeFilter={symbolTypeFilter}
      symbolTypeCache={symbolTypeCache}
      symbolTypeLoading={symbolTypeLoading}
      watchVars={watchVars}
      gdbStatus={gdbStatus}
      t={t}
      onClose={onClose}
      onSymbolSearchChange={onSymbolSearchChange}
      onIncludeFunctionsChange={onIncludeFunctionsChange}
      onSymbolTypeFilterChange={onSymbolTypeFilterChange}
      onLoadElfSymbols={onLoadElfSymbols}
      onResolveSymbolType={onResolveSymbolType}
      onAddWatchFromSymbol={onAddWatchFromSymbol}
    />
  );
}
