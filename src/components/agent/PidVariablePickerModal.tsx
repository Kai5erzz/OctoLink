import { useMemo, useState } from "react";
import type { PidRuntimeOption, PidSourceKind } from "../../app/pidAgent";

type PidPickRole = "kp" | "ki" | "kd" | "setpoint" | "processVariable" | "output" | "error";

const ROLE_TEXT = {
  zh: {
    kp: "选择 Kp 变量",
    ki: "选择 Ki 变量",
    kd: "选择 Kd 变量",
    setpoint: "选择目标值",
    processVariable: "选择反馈值",
    output: "选择输出",
    error: "选择误差",
    search: "搜索变量、符号或数据流...",
    all: "全部",
    gdb: "GDB 变量",
    elf: "ELF 符号",
    stream: "数据流",
    current: "当前选择",
    source: "来源",
    latest: "当前值",
    samples: "样本",
    type: "类型",
    updated: "最近更新",
    match: "匹配依据",
    choose: "选择此变量",
    cancel: "取消",
    empty: "没有匹配的变量。请检查 ELF、GDB 监视或串口数据流。",
    hint: "从真实候选变量中选择，Agent 也只能使用这些变量自动映射。",
  },
  en: {
    kp: "Pick Kp variable",
    ki: "Pick Ki variable",
    kd: "Pick Kd variable",
    setpoint: "Pick setpoint",
    processVariable: "Pick process variable",
    output: "Pick output",
    error: "Pick error",
    search: "Search variables, symbols, or streams...",
    all: "All",
    gdb: "GDB vars",
    elf: "ELF symbols",
    stream: "Streams",
    current: "Current selection",
    source: "Source",
    latest: "Latest",
    samples: "Samples",
    type: "Type",
    updated: "Updated",
    match: "Match reason",
    choose: "Choose variable",
    cancel: "Cancel",
    empty: "No matching variables. Check ELF, GDB watch, or serial streams.",
    hint: "Pick from real candidates. The Agent can only auto-map these variables too.",
  },
} as const;

export function PidVariablePickerModal({
  role,
  value,
  options,
  language,
  onSelect,
  onClose,
}: {
  role: PidPickRole;
  value: string;
  options: PidRuntimeOption[];
  language: "zh" | "en";
  onSelect: (value: string) => void;
  onClose: () => void;
}) {
  const t = ROLE_TEXT[language];
  const [query, setQuery] = useState("");
  const [source, setSource] = useState<PidSourceKind | "all">("all");
  const [selected, setSelected] = useState(value);

  const counts = useMemo(() => {
    return options.reduce<Record<string, number>>((acc, item) => {
      acc[item.source] = (acc[item.source] ?? 0) + 1;
      return acc;
    }, {});
  }, [options]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return options
      .filter((item) => source === "all" || item.source === source)
      .filter((item) => {
        if (!q) return true;
        return `${item.expression} ${item.label} ${item.source}`.toLowerCase().includes(q);
      })
      .sort((a, b) => roleScore(b, role) - roleScore(a, role) || sourceRank(a.source) - sourceRank(b.source) || a.label.localeCompare(b.label))
      .slice(0, 600);
  }, [options, query, role, source]);

  const selectedOption = options.find((item) => item.expression === selected) ?? options.find((item) => item.expression === value);

  const choose = () => {
    if (!selected) return;
    onSelect(selected);
    onClose();
  };

  return (
    <div className="settings-backdrop pid-picker-backdrop" onClick={onClose}>
      <div className="variable-picker-modal pid-variable-picker-modal" onClick={(event) => event.stopPropagation()}>
        <div className="settings-header pid-picker-header">
          <div>
            <h2>{t[role]}</h2>
            <p>{t.hint}</p>
          </div>
          <button className="settings-close" onClick={onClose}>&times;</button>
        </div>

        <div className="pid-picker-layout">
          <aside className="pid-picker-source">
            <button className={source === "all" ? "active" : ""} onClick={() => setSource("all")}>
              <span>{t.all}</span>
              <strong>{options.length}</strong>
            </button>
            <button className={source === "gdb" ? "active" : ""} onClick={() => setSource("gdb")}>
              <span>{t.gdb}</span>
              <strong>{counts.gdb ?? 0}</strong>
            </button>
            <button className={source === "elf" ? "active" : ""} onClick={() => setSource("elf")}>
              <span>{t.elf}</span>
              <strong>{counts.elf ?? 0}</strong>
            </button>
            <button className={source === "stream" ? "active" : ""} onClick={() => setSource("stream")}>
              <span>{t.stream}</span>
              <strong>{counts.stream ?? 0}</strong>
            </button>
          </aside>

          <section className="pid-picker-list-pane">
            <div className="pid-picker-toolbar">
              <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t.search} autoFocus />
              <span>{filtered.length} / {options.length}</span>
            </div>
            <div className="pid-picker-list">
              {filtered.length === 0 ? (
                <div className="pid-picker-empty">{t.empty}</div>
              ) : filtered.map((item) => (
                <button
                  key={item.id}
                  className={`pid-picker-row${selected === item.expression ? " active" : ""}`}
                  onClick={() => setSelected(item.expression)}
                  onDoubleClick={() => {
                    onSelect(item.expression);
                    onClose();
                  }}
                >
                  <span className={`pid-picker-source-pill ${item.source}`}>{item.source.toUpperCase()}</span>
                  <strong>{item.label}</strong>
                  <code>{item.expression}</code>
                  <em>{item.latest != null ? String(item.latest) : item.latestRaw || "-"}</em>
                </button>
              ))}
            </div>
          </section>

          <aside className="pid-picker-detail">
            <h3>{t.current}</h3>
            {selectedOption ? (
              <>
                <div><span>{t.source}</span><strong>{selectedOption.source.toUpperCase()}</strong></div>
                <div><span>{t.latest}</span><code>{selectedOption.latest != null ? String(selectedOption.latest) : selectedOption.latestRaw || "-"}</code></div>
                <div><span>{t.samples}</span><strong>{selectedOption.sampleCount}</strong></div>
                <div><span>{t.type}</span><strong>{selectedOption.valueType}</strong></div>
                <div><span>{t.updated}</span><strong>{formatAge(selectedOption.updatedAtMs, language)}</strong></div>
                <div><span>{t.match}</span><strong>{matchReason(selectedOption, role, language)}</strong></div>
                <div className="pid-picker-expression"><span>Expression</span><code>{selectedOption.expression}</code></div>
              </>
            ) : (
              <p>{value || "-"}</p>
            )}
            <div className="pid-picker-actions">
              <button className="btn-secondary" onClick={onClose}>{t.cancel}</button>
              <button className="btn-accent" onClick={choose} disabled={!selected}>{t.choose}</button>
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}

function sourceRank(source: PidSourceKind): number {
  return source === "gdb" ? 0 : source === "stream" ? 1 : 2;
}

function roleScore(option: PidRuntimeOption, role: PidPickRole): number {
  const text = `${option.expression} ${option.label}`.toLowerCase();
  const patterns: Record<PidPickRole, RegExp[]> = {
    kp: [/(^|[_\W])kp([_\W]|$)/, /p_gain/, /gain_p/],
    ki: [/(^|[_\W])ki([_\W]|$)/, /i_gain/, /gain_i/],
    kd: [/(^|[_\W])kd([_\W]|$)/, /d_gain/, /gain_d/],
    setpoint: [/set_?point/, /target/, /reference/, /goal/, /目标/],
    processVariable: [/feedback/, /actual/, /measured/, /process/, /sensor/, /speed/, /angle/, /反馈/, /速度/, /角度/],
    output: [/output/, /command/, /pwm/, /duty/, /current/, /输出/, /电流/],
    error: [/(^|[_\W])err(or)?([_\W]|$)/, /deviation/, /误差/],
  };
  let score = patterns[role].reduce((total, pattern) => total + (pattern.test(text) ? 20 : 0), 0);
  if (option.source === "gdb") score += 5;
  if (option.sampleCount > 0) score += 5;
  if (option.latest != null) score += 3;
  return score;
}

function matchReason(option: PidRuntimeOption, role: PidPickRole, language: "zh" | "en"): string {
  if (option.matchReason) return option.matchReason;
  const score = roleScore(option, role);
  if (score >= 28) return language === "zh" ? "名称、来源和实时数据高度匹配" : "Strong name, source, and live-data match";
  if (score >= 20) return language === "zh" ? "变量名称与当前角色匹配" : "Variable name matches this role";
  if (option.sampleCount > 0) return language === "zh" ? "已有实时样本，可人工确认" : "Live samples available for manual review";
  return language === "zh" ? "真实候选变量，需人工确认" : "Real candidate; manual review required";
}

function formatAge(timestampMs: number | null, language: "zh" | "en"): string {
  if (timestampMs == null || timestampMs <= 0) return language === "zh" ? "无实时样本" : "No live sample";
  const ageMs = Math.max(0, Date.now() - timestampMs);
  if (ageMs < 1000) return language === "zh" ? "刚刚" : "Just now";
  if (ageMs < 60_000) return `${Math.round(ageMs / 1000)}s`;
  return `${Math.round(ageMs / 60_000)}min`;
}

export type { PidPickRole };
