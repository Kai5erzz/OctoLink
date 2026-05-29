// ── ELF Symbol / Variable Tree types ───────────────────────────────────────

export interface ElfSymbol {
  name: string;
  address: string;
  size?: number | null;
  symbolType: string;
  sectionHint: string;
  isFunction: boolean;
  isVariable: boolean;
}

export interface ListElfSymbolsResult {
  success: boolean;
  symbols: ElfSymbol[];
  rawCount: number;
  elapsedMs: number;
  command: string;
  error?: string | null;
}

export interface GdbTypeInfo {
  expression: string;
  success: boolean;
  typeName?: string | null;
  rawWhatis: string;
  rawPtype?: string | null;
  valueTypeHint?: string | null;
  drawable: boolean;
  expandable: boolean;
  error?: string | null;
}

export interface GdbVariableSymbol {
  name: string;
  sourceFile: string;
  sourcePath?: string | null;
  declaration: string;
  typeText?: string | null;
  expression: string;
  isStatic: boolean;
  isFunction: boolean;
}

export interface GdbListVariablesResult {
  success: boolean;
  variables: GdbVariableSymbol[];
  sourceFiles: string[];
  rawResponse: string;
  elapsedMs: number;
  error?: string | null;
  diagnostics?: unknown;
}

export interface GdbExpressionChild {
  name: string;
  expression: string;
  typeName?: string | null;
  valueTypeHint?: string | null;
  drawable: boolean;
  expandable: boolean;
  childKind: "field" | "array_item";
}

export interface GdbExpandExpressionResult {
  success: boolean;
  expression: string;
  typeName?: string | null;
  children: GdbExpressionChild[];
  rawPtype: string;
  error?: string | null;
}

export interface SourceFileTreeNode {
  id: string;
  name: string;
  fullPath?: string;
  displayPath?: string;
  isFile: boolean;
  count: number;
  children: SourceFileTreeNode[];
}

export interface VariableTreeNode {
  id: string;
  name: string;
  expression: string;
  sourceFile: string;
  sourcePath?: string | null;
  typeName?: string | null;
  valueTypeHint?: string | null;
  drawable: boolean;
  expandable: boolean;
  loadedChildren: boolean;
  loadingChildren: boolean;
  children?: VariableTreeNode[];
  raw?: unknown;
}
