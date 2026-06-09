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
}

/** Read-only code viewer with line numbers, current-line highlight, breakpoint markers, search */
export function CodeReadPanel({ t, target, sourceRoot, breakpoints, selectedLocation }: CodeReadPanelProps) {
  const [sourceResult, setSourceResult] = useState<InspectorSourceReadResult | null>(null);
  const [loading, setLoading] = useState(false);
  const currentLineRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  // ── Search state ─────────────────────────────────────────────────────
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
      if (bp.file && bp.line && normalizeForMatch(bp.file) === normalizeForMatch(effectiveFile)) {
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

  useEffect(() => {
    if (effectiveFile) {
      void fetchSource(effectiveFile, sourceRoot);
    } else {
      setSourceResult(null);
    }
  }, [effectiveFile, sourceRoot, fetchSource]);

  // Parse content into lines
  const lines: string[] = sourceResult?.content != null
    ? sourceResult.content.split("\n")
    : [];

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
        container.scrollTo({ top: Math.max(0, offset), behavior: "smooth" });
      }
    }
  }, [searchMatchIdx, searchMatchLines]);

  // Scroll to effective line when it changes
  useEffect(() => {
    if (currentLineRef.current && bodyRef.current) {
      const container = bodyRef.current;
      const el = currentLineRef.current;
      const containerRect = container.getBoundingClientRect();
      const elRect = el.getBoundingClientRect();
      const offset = elRect.top - containerRect.top + container.scrollTop - containerRect.height / 3;
      container.scrollTo({ top: Math.max(0, offset), behavior: "smooth" });
    }
  }, [effectiveLine, sourceResult]);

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
        {fileExists && (
          <div className="inspector-search-bar">
            <input
              ref={searchInputRef}
              className="inspector-search-input"
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={handleSearchKeyDown}
              placeholder="🔍"
              spellCheck={false}
            />
            {searchQuery.trim() && (
              <span className="inspector-search-count">
                {searchMatchLines.length > 0
                  ? `${searchMatchIdx + 1}/${searchMatchLines.length}`
                  : "0/0"}
              </span>
            )}
          </div>
        )}
      </div>
      <div className="inspector-code-body" ref={bodyRef}>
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
          <div className="inspector-code-content">
            {lines.map((line, idx) => {
              const lineNum = idx + 1;
              const isCurrentLine = lineNum === effectiveLine;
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
                    (isBreakpoint ? " breakpoint-line" : "") +
                    (isSearchMatch ? " search-match-line" : "") +
                    (isCurrentSearch ? " search-current-line" : "")
                  }
                >
                  <span className="inspector-code-gutter">
                    {isBreakpoint && <span className="inspector-code-bp-dot" />}
                    <span className="inspector-code-line-num">{lineNum}</span>
                  </span>
                  <span className="inspector-code-text">
                    {highlightSearch(line || " ", lineNum)}
                  </span>
                </div>
              );
            })}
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
