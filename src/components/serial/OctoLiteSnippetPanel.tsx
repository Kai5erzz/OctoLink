import { useState, useCallback, useMemo } from "react";

/* ── OctoLite V1 C snippet generator ────────────────────────────────── */

type DataType = "f32" | "u32" | "i32" | "u16" | "i16" | "u8" | "i8" | "raw" | "bits";
type Shape = "scalar" | "array" | "matrix" | "bit_matrix";

const DATA_TYPES: { value: DataType; label: string }[] = [
  { value: "f32", label: "f32" },
  { value: "u32", label: "u32" },
  { value: "i32", label: "i32" },
  { value: "u16", label: "u16" },
  { value: "i16", label: "i16" },
  { value: "u8",  label: "u8"  },
  { value: "i8",  label: "i8"  },
  { value: "raw", label: "raw" },
  { value: "bits",label: "bits"},
];

const SHAPES: { value: Shape; label: string }[] = [
  { value: "scalar",     label: "Scalar" },
  { value: "array",      label: "Array" },
  { value: "matrix",     label: "Matrix" },
  { value: "bit_matrix", label: "Bit Matrix" },
];

const API_MAP: Record<string, string> = {
  "f32:scalar":       "Octolinker_SendLiteF32",
  "u32:scalar":       "Octolinker_SendLiteU32",
  "i32:scalar":       "Octolinker_SendLiteI32",
  "u16:scalar":       "Octolinker_SendLiteU16",
  "i16:scalar":       "Octolinker_SendLiteI16",
  "u8:scalar":        "Octolinker_SendLiteU8",
  "i8:scalar":        "Octolinker_SendLiteI8",
  "f32:array":        "Octolinker_SendLiteF32Array",
  "u32:array":        "Octolinker_SendLiteU32Array",
  "i32:array":        "Octolinker_SendLiteI32Array",
  "u16:array":        "Octolinker_SendLiteU16Array",
  "i16:array":        "Octolinker_SendLiteI16Array",
  "u8:array":         "Octolinker_SendLiteU8Array",
  "i8:array":         "Octolinker_SendLiteI8Array",
  "u8:matrix":        "Octolinker_SendLiteU8Matrix",
  "raw:scalar":       "Octolinker_SendLiteRaw",
  "raw:array":        "Octolinker_SendLiteRaw",
  "bits:bit_matrix":  "Octolinker_SendLiteBitMatrix",
};

const TYPE_CODE: Record<DataType, number> = {
  u8: 0, i8: 1, u16: 2, i16: 3, u32: 4, i32: 5, f32: 6, bits: 7, raw: 8,
};
const SHAPE_CODE: Record<Shape, number> = {
  scalar: 0, array: 1, matrix: 2, bit_matrix: 3,
};

function generateSnippet(varId: number, dt: DataType, shape: Shape, varName: string, count: number, rows: number, cols: number): string {
  const api = API_MAP[`${dt}:${shape}`];
  if (!api) return `/* Unsupported combination: ${dt} + ${shape} */`;

  const name = varName.trim() || "data";
  const id = `0x${varId.toString(16).padStart(2, "0").toUpperCase()}`;

  switch (shape) {
    case "scalar": {
      if (dt === "raw") return `Octolinker_SendLiteRaw(&octo, ${id}, ${name}, ${count > 0 ? count : 8});`;
      return `${api}(&octo, ${id}, ${name});`;
    }
    case "array": {
      const c = count > 0 ? count : 8;
      if (dt === "raw") return `Octolinker_SendLiteRaw(&octo, ${id}, ${name}, ${c});`;
      return `${api}(&octo, ${id}, ${name}, ${c});`;
    }
    case "matrix": {
      const r = rows > 0 ? rows : 4;
      const c = cols > 0 ? cols : 4;
      return `${api}(&octo, ${id}, ${name}, ${r}, ${c});`;
    }
    case "bit_matrix": {
      const r = rows > 0 ? rows : 8;
      const c = cols > 0 ? cols : 8;
      return `${api}(&octo, ${id}, ${name}, ${r}, ${c});`;
    }
    default:
      return `/* Unknown shape */`;
  }
}

function generateComment(varId: number, dt: DataType, shape: Shape, count: number, rows: number, cols: number): string {
  const ts = SHAPE_CODE[shape];
  const tc = TYPE_CODE[dt];
  const byte = (tc << 4) | ts;
  const hex = `0x${byte.toString(16).padStart(2, "0").toUpperCase()}`;
  let dims = "";
  if (shape === "array") dims = `, count=${count || 8}`;
  else if (shape === "matrix" || shape === "bit_matrix") dims = `, ${rows || 4}x${cols || 4}`;
  return `/* OctoLite V1: var_id=${varId}, type_shape=${hex} (${dt} ${shape}${dims}) */`;
}

/* ── Component ──────────────────────────────────────────────────────── */

export function OctoLiteSnippetPanel({ language }: { language: string }) {
  const [varId, setVarId] = useState(0);
  const [dataType, setDataType] = useState<DataType>("f32");
  const [shape, setShape] = useState<Shape>("scalar");
  const [varName, setVarName] = useState("value");
  const [count, setCount] = useState(8);
  const [rows, setRows] = useState(4);
  const [cols, setCols] = useState(4);
  const [copied, setCopied] = useState(false);

  const snippet = useMemo(
    () => generateSnippet(varId, dataType, shape, varName, count, rows, cols),
    [varId, dataType, shape, varName, count, rows, cols],
  );
  const comment = useMemo(
    () => generateComment(varId, dataType, shape, count, rows, cols),
    [varId, dataType, shape, count, rows, cols],
  );
  const fullCode = `${comment}\n${snippet}`;

  const handleCopy = useCallback(() => {
    navigator.clipboard.writeText(fullCode).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  }, [fullCode]);

  const showArrayParams = shape === "array";
  const showMatrixParams = shape === "matrix" || shape === "bit_matrix";

  return (
    <div className="octolite-panel">
      <div className="octolite-panel-header">
        <span className="octolite-panel-title">OctoLite V1</span>
        <span className="octolite-panel-subtitle">{language === "zh" ? "C 代码片段生成" : "C snippet"}</span>
      </div>

      <div className="octolite-fields">
        {/* Row 1: var_id + type */}
        <div className="octolite-row">
          <label className="octolite-field">
            <span>var_id</span>
            <input
              type="number" min={0} max={255} value={varId}
              onChange={e => setVarId(Math.min(255, Math.max(0, Number(e.target.value) || 0)))}
              className="octolite-input"
            />
          </label>
          <label className="octolite-field">
            <span>{language === "zh" ? "类型" : "Type"}</span>
            <select className="octolite-input" value={dataType} onChange={e => {
              const v = e.target.value as DataType;
              setDataType(v);
              if (v === "bits") setShape("bit_matrix");
              if (v === "raw") setShape("array");
            }}>
              {DATA_TYPES.map(d => <option key={d.value} value={d.value}>{d.label}</option>)}
            </select>
          </label>
          <label className="octolite-field">
            <span>{language === "zh" ? "形状" : "Shape"}</span>
            <select className="octolite-input" value={shape} onChange={e => setShape(e.target.value as Shape)}>
              {SHAPES.filter(s => {
                if (dataType === "bits") return s.value === "bit_matrix";
                if (dataType === "raw") return s.value === "scalar" || s.value === "array";
                if (dataType === "u8") return true;
                return s.value !== "matrix" && s.value !== "bit_matrix";
              }).map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
            </select>
          </label>
        </div>

        {/* Row 2: var name + array/matrix params */}
        <div className="octolite-row">
          <label className="octolite-field octolite-field-wide">
            <span>{language === "zh" ? "C 变量" : "C variable"}</span>
            <input
              type="text" value={varName}
              onChange={e => setVarName(e.target.value)}
              className="octolite-input"
              placeholder="value / my_array / matrix_buf"
            />
          </label>
          {showArrayParams && (
            <label className="octolite-field">
              <span>count</span>
              <input
                type="number" min={1} max={1024} value={count}
                onChange={e => setCount(Math.max(1, Number(e.target.value) || 1))}
                className="octolite-input"
              />
            </label>
          )}
          {showMatrixParams && (
            <>
              <label className="octolite-field">
                <span>rows</span>
                <input
                  type="number" min={1} max={128} value={rows}
                  onChange={e => setRows(Math.max(1, Number(e.target.value) || 1))}
                  className="octolite-input"
                />
              </label>
              <label className="octolite-field">
                <span>cols</span>
                <input
                  type="number" min={1} max={128} value={cols}
                  onChange={e => setCols(Math.max(1, Number(e.target.value) || 1))}
                  className="octolite-input"
                />
              </label>
            </>
          )}
        </div>
      </div>

      {/* Output */}
      <div className="octolite-output">
        <pre className="octolite-code"><code>{comment}{"\n"}{snippet}</code></pre>
        <button className="octolite-copy-btn" onClick={handleCopy} title={language === "zh" ? "复制" : "Copy"}>
          {copied ? "✓" : "📋"}
        </button>
      </div>
    </div>
  );
}
