import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { getAgentDebugSource } from "../app/tauriApi";
import type { InspectorSourceReadResult } from "../app/tauriApi";
import type { InspectorTargetState, InspectorBreakpoint } from "./types";

interface CodeReadPanelProps {
  t: Record<string, string>;
  target: InspectorTargetState;
  sourceRoot: string;
  breakpoints: InspectorBreakpoint[];
  /** Explicit source location from timeline click (overrides target) */
  selectedLocation?: { file: string; line: number } | null;
  /** Callback when user clicks gutter to toggle breakpoint */
  onToggleBreakpoint?: (file: string, line: number) => void;
}

/** C keywords for syntax highlighting */
const C_KEYWORDS = new Set([
  "auto", "break", "case", "char", "const", "continue", "default", "do",
  "double", "else", "enum", "extern", "float", "for", "goto", "if",
  "inline", "int", "long", "register", "restrict", "return", "short",
  "signed", "sizeof", "static", "struct", "switch", "typedef", "union",
  "unsigned", "void", "volatile", "while", "_Bool", "_Complex", "_Imaginary",
  "NULL", "true", "false", "TRUE", "FALSE",
]);

const C_TYPES = new Set([
  "uint8_t", "uint16_t", "uint32_t", "uint64_t",
  "int8_t", "int16_t", "int32_t", "int64_t",
  "size_t", "ssize_t", "ptrdiff_t", "uintptr_t", "intptr_t",
  "bool", "u8", "u16", "u32", "u64", "s8", "s16", "s32", "s64",
  "HAL_StatusTypeDef", "GPIO_PinState",
  "IRQn_Type", "ITM_RxBuffer",
]);

/** Tokenize a line of C code into syntax-highlighted spans */
function tokenizeC(line: string): Array<{ text: string; cls: string }> {
  const tokens: Array<{ text: string; cls: string }> = [];
  let i = 0;
  const len = line.length;

  while (i < len) {
    const ch = line[i];

    // Line comment
    if (ch === '/' && i + 1 < len && line[i + 1] === '/') {
      tokens.push({ text: line.slice(i), cls: "syn-comment" });
      break;
    }

    // Block comment start (simplified — doesn't track multi-line state)
    if (ch === '/' && i + 1 < len && line[i + 1] === '*') {
      const end = line.indexOf("*/", i + 2);
      if (end !== -1) {
        tokens.push({ text: line.slice(i, end + 2), cls: "syn-comment" });
        i = end + 2;
        continue;
      } else {
        tokens.push({ text: line.slice(i), cls: "syn-comment" });
        break;
      }
    }

    // String literal
    if (ch === '"' || ch === '\'') {
      const quote = ch;
      let j = i + 1;
      while (j < len && line[j] !== quote) {
        if (line[j] === '\\') j++; // skip escaped char
        j++;
      }
      j = Math.min(j + 1, len);
      tokens.push({ text: line.slice(i, j), cls: "syn-string" });
      i = j;
      continue;
    }

    // Preprocessor directive
    if (ch === '#' && (i === 0 || line.slice(0, i).trim() === '')) {
      tokens.push({ text: line.slice(i), cls: "syn-preproc" });
      break;
    }

    // Number (hex, decimal, octal, float)
    if (/[0-9]/.test(ch) || (ch === '0' && i + 1 < len && (line[i + 1] === 'x' || line[i + 1] === 'X'))) {
      let j = i;
      if (ch === '0' && i + 1 < len && (line[i + 1] === 'x' || line[i + 1] === 'X')) {
        j += 2;
        while (j < len && /[0-9a-fA-F]/.test(line[j])) j++;
      } else {
        while (j < len && /[0-9.]/.test(line[j])) j++;
      }
      if (j > i) {
        // suffix like U, UL, LL
        while (j < len && /[uUlLfF]/.test(line[j])) j++;
        tokens.push({ text: line.slice(i, j), cls: "syn-number" });
        i = j;
        continue;
      }
    }

    // Word (identifier / keyword / type)
    if (/[a-zA-Z_]/.test(ch)) {
      let j = i;
      while (j < len && /[a-zA-Z0-9_]/.test(line[j])) j++;
      const word = line.slice(i, j);
      let cls = "syn-ident";
      if (C_KEYWORDS.has(word)) cls = "syn-keyword";
      else if (C_TYPES.has(word)) cls = "syn-type";
      tokens.push({ text: word, cls });
      i = j;
      continue;
    }

    // Operators and braces
    if (/[{}()\[\];,.<>!=&|+\-*/%^~?:]/.test(ch)) {
      // Multi-char operators
      const two = line.slice(i, i + 2);
      const three = line.slice(i, i + 3);
      if (["===", "!==", ">>>", "<<=", ">>=", "..."].includes(three)) {
        tokens.push({ text: three, cls: "syn-operator" });
        i += 3;
        continue;
      }
      if (["==", "!=", "<=", ">=", "&&", "||", "++", "--", "+=", "-=", "*=", "/=", "->", "<<", ">>", "&=", "|=", "^=", "::"].includes(two)) {
        tokens.push({ text: two, cls: "syn-operator" });
        i += 2;
        continue;
      }
      let cls = "syn-operator";
      if (ch === '{' || ch === '}' || ch === '(' || ch === ')' || ch === '[' || ch === ']') {
        cls = "syn-bracket";
      }
      tokens.push({ text: ch, cls });
      i++;
      continue;
    }

    // Whitespace and other
    tokens.push({ text: ch, cls: "" });
    i++;
  }

  return tokens;
}

/** Read-only code viewer with line numbers, current-line highlight, breakpoint markers, search */
export function CodeReadPanel({
  t, target, sourceRoot, breakpoints, selectedLocation, onToggleBreakpoint,
}: CodeReadPanelProps) {
  const [sourceResult, setSourceResult] = useState<InspectorSourceReadResult | null>(null);
  const [loading, setLoading] = useState(false);
  const currentLineRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const prevFileRef = useRef<string | null>(null);
  const prevLineRef = useRef<number | null>(null);
  const fetchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ── Soft wrap toggle ────────────────────────────────────────────────
  const [softWrap, setSoftWrap] = useState<boolean>(() => {
    const saved = localStorage.getItem("octolink.inspector.softWrap");
    return saved !== null ? saved === "true" : true;
  });
  useEffect(() => {
    localStorage.setItem("octolink.inspector.softWrap", String(softWrap));
  }, [softWrap]);

  // ── Search state ─────────────────────────────────────────────────────
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchMatchLines, setSearchMatchLines] = useState<number[]>([]);
  const [searchMatchIdx, setSearchMatchIdx] = useState(0);
  const searchInputRef = useRef<HTMLInputElement>(null);

  // Determine effective file/line: selectedLocation overrides target
  const effectiveFile = selectedLocation?.file ?? target.currentFile ?? null;
  const effectiveLine = selectedLocation?.line ?? target.currentLine ?? null;

  // Collect breakpoint lines for the current file
  const breakpointLines = new Set<number>();
  if (effectiveFile) {
    for (const bp of breakpoints) {
      if (bp.file && bp.line && pathsMatch(bp.file, effectiveFile)) {
        breakpointLines.add(bp.line);
      }
    }
  }

  // Fetch source when effective file or sourceRoot changes
  const fetchSource = useCallback(async (file: string, root: string) => {
    setLoading(true);
    try {
      const result = await getAgentDebugSource(file, root || null);
      setSourceResult(result);
    } catch (err) {
      setSourceResult({
        normalizedPath: file,
        exists: false,
        content: null,
        error: String(err),
      });
    } finally {
      setLoading(false);
    }
  }, []);

  // Debounce source fetch to avoid rapid re-fetches during stepping
  useEffect(() => {
    if (fetchDebounceRef.current) clearTimeout(fetchDebounceRef.current);
    if (effectiveFile) {
      fetchDebounceRef.current = setTimeout(() => {
        void fetchSource(effectiveFile, sourceRoot);
      }, 150);
    } else {
      setSourceResult(null);
    }
    return () => {
      if (fetchDebounceRef.current) clearTimeout(fetchDebounceRef.current);
    };
  }, [effectiveFile, sourceRoot, fetchSource]);

  // Parse content into lines. Keep a stable reference so search effects do not
  // rerun on every render while stepping through large source files.
  const lines: string[] = useMemo(
    () => (sourceResult?.content != null ? sourceResult.content.split("\n") : []),
    [sourceResult?.content]
  );

  // ── Global Ctrl+F handler ────────────────────────────────────────────
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "f") {
        e.preventDefault();
        setSearchOpen(true);
        setTimeout(() => searchInputRef.current?.focus(), 50);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  // ── Search: compute matching lines ───────────────────────────────────
  useEffect(() => {
    if (!searchQuery.trim() || lines.length === 0) {
      setSearchMatchLines([]);
      setSearchMatchIdx(0);
      return;
    }
    const q = searchQuery.toLowerCase();
    const matches: number[] = [];
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].toLowerCase().includes(q)) {
        matches.push(i + 1); // 1-based line number
      }
    }
    setSearchMatchLines(matches);
    setSearchMatchIdx(matches.length > 0 ? 0 : -1);
  }, [searchQuery, lines]);

  // Scroll to current match line when match index changes
  useEffect(() => {
    if (searchMatchLines.length > 0 && searchMatchIdx >= 0 && bodyRef.current) {
      const targetLine = searchMatchLines[searchMatchIdx];
      const rowEl = bodyRef.current.querySelector(
        `[data-line="${targetLine}"]`
      ) as HTMLElement | null;
      if (rowEl) {
        const container = bodyRef.current;
        const containerRect = container.getBoundingClientRect();
        const elRect = rowEl.getBoundingClientRect();
        const offset = elRect.top - containerRect.top + container.scrollTop - containerRect.height / 3;
        container.scrollTo({ top: Math.max(0, offset), behavior: "auto" });
      }
    }
  }, [searchMatchIdx, searchMatchLines]);

  // Scroll to effective line when it changes — but only when needed
  useEffect(() => {
    if (!currentLineRef.current || !bodyRef.current) return;
    const container = bodyRef.current;
    const el = currentLineRef.current;

    // Always scroll when file changes (new source loaded)
    const fileChanged = effectiveFile !== prevFileRef.current;
    prevFileRef.current = effectiveFile;

    // Track previous line for highlight
    const lineChanged = effectiveLine !== prevLineRef.current;
    if (lineChanged) {
      prevLineRef.current = effectiveLine;
    }

    if (fileChanged) {
      // File changed — scroll to put current line at 1/3 from top
      const containerRect = container.getBoundingClientRect();
      const elRect = el.getBoundingClientRect();
      const offset = elRect.top - containerRect.top + container.scrollTop - containerRect.height / 3;
      container.scrollTo({ top: Math.max(0, offset), behavior: "auto" });
      return;
    }

    // Same file, line changed — only scroll if line is NOT already visible
    if (!lineChanged) return;
    const containerRect = container.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    const isAbove = elRect.top < containerRect.top;
    const isBelow = elRect.bottom > containerRect.bottom;
    if (isAbove || isBelow) {
      // Line is out of viewport — scroll minimally (nearest edge)
      el.scrollIntoView({ block: "nearest", behavior: "auto" });
    }
    // If already visible, don't scroll at all
  }, [effectiveLine, effectiveFile, sourceResult]);

  // Handle search keyboard: Enter = next match, Shift+Enter = prev
  const handleSearchKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Enter") {
        e.preventDefault();
        if (searchMatchLines.length === 0) return;
        if (e.shiftKey) {
          setSearchMatchIdx((prev) =>
            prev <= 0 ? searchMatchLines.length - 1 : prev - 1
          );
        } else {
          setSearchMatchIdx((prev) =>
            prev >= searchMatchLines.length - 1 ? 0 : prev + 1
          );
        }
      }
      if (e.key === "Escape") {
        setSearchOpen(false);
        setSearchQuery("");
        searchInputRef.current?.blur();
      }
    },
    [searchMatchLines]
  );

  // Set of currently matched lines for quick lookup
  const matchLineSet = useMemo(() => new Set(searchMatchLines), [searchMatchLines]);
  const currentMatchLine =
    searchMatchLines.length > 0 && searchMatchIdx >= 0
      ? searchMatchLines[searchMatchIdx]
      : null;
  const focusLine = currentMatchLine ?? effectiveLine ?? 1;
  const shouldWindowLines = lines.length > 900;
  const windowRadius = 260;
  const displayStart = shouldWindowLines
    ? Math.max(1, Math.min(lines.length, focusLine) - windowRadius)
    : 1;
  const displayEnd = shouldWindowLines
    ? Math.min(lines.length, Math.max(1, focusLine) + windowRadius)
    : lines.length;
  const visibleLines = lines.slice(displayStart - 1, displayEnd);

  const hasSource = effectiveFile != null;
  const fileExists = sourceResult?.exists === true;

  // Helper: highlight search matches within a line of text
  function highlightSearch(text: string, lineNum: number): React.ReactNode {
    if (!searchQuery.trim() || !matchLineSet.has(lineNum)) return text;
    const q = searchQuery.toLowerCase();
    const lower = text.toLowerCase();
    const parts: React.ReactNode[] = [];
    let lastIdx = 0;
    let idx = lower.indexOf(q);
    while (idx !== -1) {
      if (idx > lastIdx) {
        parts.push(text.slice(lastIdx, idx));
      }
      const matchEnd = idx + q.length;
      const isCurrent = lineNum === currentMatchLine;
      parts.push(
        <mark
          key={idx}
          className={
            "inspector-search-match" + (isCurrent ? " current" : "")
        }
        >
          {text.slice(idx, matchEnd)}
        </mark>
      );
      lastIdx = matchEnd;
      idx = lower.indexOf(q, matchEnd);
    }
    if (lastIdx < text.length) {
      parts.push(text.slice(lastIdx));
    }
    return parts.length > 0 ? parts : text;
  }

  // Render a line with syntax highlighting
  function renderLine(line: string, lineNum: number): React.ReactNode {
    const isCFile = effectiveFile && /\.(c|h|cpp|hpp|cc|cxx|s|S)$/i.test(effectiveFile);
    if (!isCFile) {
      return highlightSearch(line || " ", lineNum);
    }
    const tokens = tokenizeC(line);
    if (tokens.length === 0) return highlightSearch(line || " ", lineNum);

    // If we have search, highlight within tokens
    if (searchQuery.trim() && matchLineSet.has(lineNum)) {
      return tokens.map((tok, i) => {
        const highlighted = highlightSearch(tok.text, lineNum);
        if (tok.cls) {
          return <span key={i} className={tok.cls}>{highlighted}</span>;
        }
        return <span key={i}>{highlighted}</span>;
      });
    }

    return tokens.map((tok, i) => {
      if (tok.cls) {
        return <span key={i} className={tok.cls}>{tok.text}</span>;
      }
      return <span key={i}>{tok.text}</span>;
    });
  }

  return (
    <div className="inspector-code-panel">
      <div className="inspector-code-header">
        <span className="inspector-code-file" title={sourceResult?.normalizedPath ?? effectiveFile ?? ""}>
          {hasSource
            ? (sourceResult?.normalizedPath ?? effectiveFile)
            : t.noCode}
        </span>
        {effectiveLine != null && (
          <span className="inspector-code-line">:{effectiveLine}</span>
        )}
        {loading && <span className="inspector-code-loading">{t.loadingSource}</span>}
        <span className="inspector-code-header-spacer" />
        {/* Soft wrap toggle */}
        <button
          className={`inspector-toolbar-btn${softWrap ? " active" : ""}`}
          onClick={() => setSoftWrap((v) => !v)}
          title={softWrap ? t.disableSoftWrap ?? "Disable soft wrap" : t.enableSoftWrap ?? "Enable soft wrap"}
        >
          ↩
        </button>
        {fileExists && (
          <div className="inspector-search-bar">
            {searchOpen ? (
              <>
                <input
                  ref={searchInputRef}
                  className="inspector-search-input"
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  onKeyDown={handleSearchKeyDown}
                  placeholder={t.searchPlaceholder ?? "Search..."}
                  spellCheck={false}
                  autoFocus
                />
                {searchQuery.trim() && (
                  <span className="inspector-search-count">
                    {searchMatchLines.length > 0
                      ? `${searchMatchIdx + 1}/${searchMatchLines.length}`
                      : "0/0"}
                  </span>
                )}
                <button
                  className="inspector-toolbar-btn"
                  onClick={() => { setSearchOpen(false); setSearchQuery(""); }}
                  title={t.closeSearch ?? "Close search"}
                >
                  ✕
                </button>
              </>
            ) : (
              <button
                className="inspector-toolbar-btn"
                onClick={() => { setSearchOpen(true); setTimeout(() => searchInputRef.current?.focus(), 50); }}
                title={t.search ?? "Search (Ctrl+F)"}
              >
                🔍
              </button>
            )}
          </div>
        )}
      </div>
      <div
        className={`inspector-code-body${softWrap ? " soft-wrap" : ""}`}
        ref={bodyRef}
      >
        {!hasSource ? (
          <div className="inspector-code-placeholder">
            <div className="inspector-code-placeholder-icon">⟨/⟩</div>
            <div>{t.noCode}</div>
            <div className="inspector-code-placeholder-hint">
              {t.gdbStatus}: {target.gdbRunning ? t.connected : t.disconnected}
              {target.elfPath ? ` · ${target.elfPath}` : ""}
            </div>
          </div>
        ) : loading ? (
          <div className="inspector-code-placeholder">
            <div className="inspector-code-placeholder-icon">⏳</div>
            <div>{t.loadingSource}</div>
          </div>
        ) : !fileExists ? (
          <div className="inspector-code-placeholder">
            <div className="inspector-code-placeholder-icon">📄</div>
            <div>{t.sourceNotFound}</div>
            <div className="inspector-code-placeholder-hint">
              {sourceResult?.normalizedPath ?? effectiveFile}
            </div>
            {sourceResult?.error && (
              <div className="inspector-code-placeholder-hint" style={{ color: "var(--danger)" }}>
                {sourceResult.error}
              </div>
            )}
            {!sourceRoot ? (
              <div className="inspector-code-placeholder-hint">
                {t.noSourceRoot}
              </div>
            ) : (
              <div className="inspector-code-placeholder-hint">
                {t.sourceRoot}: {sourceRoot}
              </div>
            )}
          </div>
        ) : (
          <div className={`inspector-code-content${softWrap ? " soft-wrap" : ""}`}>
            {shouldWindowLines && displayStart > 1 && (
              <div className="inspector-code-window-note">
                Lines 1-{displayStart - 1} hidden while focusing current debug context
              </div>
            )}
            {visibleLines.map((line, idx) => {
              const lineNum = displayStart + idx;
              const isCurrentLine = lineNum === effectiveLine;
              const isPreviousLine = !isCurrentLine && lineNum === prevLineRef.current;
              const isBreakpoint = breakpointLines.has(lineNum);
              const isSearchMatch = matchLineSet.has(lineNum);
              const isCurrentSearch = lineNum === currentMatchLine;
              return (
                <div
                  key={lineNum}
                  data-line={lineNum}
                  ref={isCurrentLine ? currentLineRef : undefined}
                  className={
                    "inspector-code-row" +
                    (isCurrentLine ? " current-line" : "") +
                    (isPreviousLine ? " previous-line" : "") +
                    (isBreakpoint ? " breakpoint-line" : "") +
                    (isSearchMatch ? " search-match-line" : "") +
                    (isCurrentSearch ? " search-current-line" : "")
                  }
                >
                  {/* Gutter: breakpoint dot + line number */}
                  <span
                    className="inspector-code-gutter"
                    onClick={() => {
                      if (onToggleBreakpoint && effectiveFile) {
                        onToggleBreakpoint(effectiveFile, lineNum);
                      }
                    }}
                    title={
                      onToggleBreakpoint
                        ? (isBreakpoint
                          ? (t.removeBreakpoint ?? "Remove breakpoint")
                          : (t.setBreakpoint ?? "Set breakpoint"))
                        : undefined
                    }
                    style={onToggleBreakpoint ? { cursor: "pointer" } : undefined}
                  >
                    {isBreakpoint && <span className="inspector-code-bp-dot" />}
                    <span className="inspector-code-line-num">{lineNum}</span>
                  </span>
                  <span className="inspector-code-text">
                    {renderLine(line || " ", lineNum)}
                  </span>
                </div>
              );
            })}
            {shouldWindowLines && displayEnd < lines.length && (
              <div className="inspector-code-window-note">
                Lines {displayEnd + 1}-{lines.length} hidden while focusing current debug context
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** Normalize a file path for comparison (lowercase, forward slashes, strip leading ./) */
function normalizeForMatch(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
}

function pathsMatch(a: string, b: string): boolean {
  const left = normalizeForMatch(a);
  const right = normalizeForMatch(b);
  return left === right || left.endsWith(`/${right}`) || right.endsWith(`/${left}`);
}
