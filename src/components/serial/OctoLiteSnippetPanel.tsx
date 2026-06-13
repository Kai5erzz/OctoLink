import { useCallback, useMemo, useState } from "react";

type DataType = "f32" | "u32" | "i32" | "u16" | "i16" | "u8" | "i8" | "raw" | "bits";
type Shape = "scalar" | "array" | "matrix" | "bit_matrix";

const DATA_TYPES: { value: DataType; label: string }[] = [
  { value: "f32", label: "f32" },
  { value: "u32", label: "u32" },
  { value: "i32", label: "i32" },
  { value: "u16", label: "u16" },
  { value: "i16", label: "i16" },
  { value: "u8", label: "u8" },
  { value: "i8", label: "i8" },
  { value: "raw", label: "raw" },
  { value: "bits", label: "bits" },
];

const SHAPES: { value: Shape; label: string }[] = [
  { value: "scalar", label: "Scalar" },
  { value: "array", label: "Array" },
  { value: "matrix", label: "Matrix" },
  { value: "bit_matrix", label: "Bit Matrix" },
];

const API_MAP: Record<string, string> = {
  "f32:scalar": "Octolinker_SendLiteF32",
  "u32:scalar": "Octolinker_SendLiteU32",
  "i32:scalar": "Octolinker_SendLiteI32",
  "u16:scalar": "Octolinker_SendLiteU16",
  "i16:scalar": "Octolinker_SendLiteI16",
  "u8:scalar": "Octolinker_SendLiteU8",
  "i8:scalar": "Octolinker_SendLiteI8",
  "f32:array": "Octolinker_SendLiteF32Array",
  "u32:array": "Octolinker_SendLiteU32Array",
  "i32:array": "Octolinker_SendLiteI32Array",
  "u16:array": "Octolinker_SendLiteU16Array",
  "i16:array": "Octolinker_SendLiteI16Array",
  "u8:array": "Octolinker_SendLiteU8Array",
  "i8:array": "Octolinker_SendLiteI8Array",
  "u8:matrix": "Octolinker_SendLiteU8Matrix",
  "raw:scalar": "Octolinker_SendLiteRaw",
  "raw:array": "Octolinker_SendLiteRaw",
  "bits:bit_matrix": "Octolinker_SendLiteBitMatrix",
};

const TYPE_CODE: Record<DataType, number> = {
  u8: 0,
  i8: 1,
  u16: 2,
  i16: 3,
  u32: 4,
  i32: 5,
  f32: 6,
  bits: 7,
  raw: 8,
};

const SHAPE_CODE: Record<Shape, number> = {
  scalar: 0,
  array: 1,
  matrix: 2,
  bit_matrix: 3,
};

function shapeArray(shape: Shape, count: number, rows: number, cols: number): number[] | undefined {
  if (shape === "array") return [Math.max(1, count || 1)];
  if (shape === "matrix" || shape === "bit_matrix") return [Math.max(1, rows || 1), Math.max(1, cols || 1)];
  return undefined;
}

function generateSnippet(varId: number, dt: DataType, shape: Shape, varName: string, count: number, rows: number, cols: number): string {
  const api = API_MAP[`${dt}:${shape}`];
  if (!api) return `/* Unsupported combination: ${dt} + ${shape} */`;

  const name = varName.trim() || "value";
  const id = `0x${varId.toString(16).padStart(2, "0").toUpperCase()}`;

  if (shape === "scalar") {
    if (dt === "raw") return `Octolinker_SendLiteRaw(&octo, ${id}, ${name}, ${Math.max(1, count || 8)});`;
    return `${api}(&octo, ${id}, ${name});`;
  }
  if (shape === "array") {
    const c = Math.max(1, count || 8);
    if (dt === "raw") return `Octolinker_SendLiteRaw(&octo, ${id}, ${name}, ${c});`;
    return `${api}(&octo, ${id}, ${name}, ${c});`;
  }
  const r = Math.max(1, rows || 4);
  const c = Math.max(1, cols || 4);
  return `${api}(&octo, ${id}, ${name}, ${r}, ${c});`;
}

function generateComment(varId: number, dt: DataType, shape: Shape, count: number, rows: number, cols: number): string {
  const byte = (TYPE_CODE[dt] << 4) | SHAPE_CODE[shape];
  const hex = `0x${byte.toString(16).padStart(2, "0").toUpperCase()}`;
  const dims = shape === "array"
    ? `, count=${Math.max(1, count || 8)}`
    : shape === "matrix" || shape === "bit_matrix"
      ? `, ${Math.max(1, rows || 4)}x${Math.max(1, cols || 4)}`
      : "";
  return `/* OctoLite V1: var_id=${varId}, type_shape=${hex} (${dt} ${shape}${dims}) */`;
}

function inferValueType(dt: DataType): string {
  if (dt === "f32") return "float";
  if (dt === "raw" || dt === "bits") return dt;
  return dt;
}

export function OctoLiteSnippetPanel({ language }: { language: string }) {
  const [varId, setVarId] = useState(214);
  const [dataType, setDataType] = useState<DataType>("f32");
  const [shape, setShape] = useState<Shape>("scalar");
  const [varName, setVarName] = useState("imu_yaw");
  const [semanticName, setSemanticName] = useState("mini_gimbal_imu_yaw");
  const [unit, setUnit] = useState("deg");
  const [count, setCount] = useState(8);
  const [rows, setRows] = useState(4);
  const [cols, setCols] = useState(4);
  const [copied, setCopied] = useState<string | null>(null);

  const snippet = useMemo(
    () => generateSnippet(varId, dataType, shape, varName, count, rows, cols),
    [varId, dataType, shape, varName, count, rows, cols],
  );
  const comment = useMemo(
    () => generateComment(varId, dataType, shape, count, rows, cols),
    [varId, dataType, shape, count, rows, cols],
  );
  const binding = useMemo(() => ({
    key: `stream:${varId}`,
    varId,
    name: `var_${varId}`,
    displayName: semanticName.trim() || `var_${varId}`,
    valueType: inferValueType(dataType),
    unit: unit.trim() || undefined,
    shape: shapeArray(shape, count, rows, cols),
  }), [varId, semanticName, dataType, unit, shape, count, rows, cols]);

  const fullCode = `${comment}\n${snippet}`;
  const bindingJson = JSON.stringify(binding, null, 2);
  const fullExport = `${fullCode}\n\n/* OctoLink workspace stream binding */\n${bindingJson}`;

  const copyText = useCallback((name: string, text: string) => {
    navigator.clipboard.writeText(text).then(() => {
      setCopied(name);
      window.setTimeout(() => setCopied(null), 1400);
    });
  }, []);

  const showArrayParams = shape === "array" || dataType === "raw";
  const showMatrixParams = shape === "matrix" || shape === "bit_matrix";

  return (
    <div className="octolite-panel">
      <div className="octolite-panel-header">
        <span className="octolite-panel-title">OctoLite Generator</span>
        <span className="octolite-panel-subtitle">{language === "zh" ? "C 端协议代码 + OctoLink 绑定" : "C sender + OctoLink binding"}</span>
      </div>

      <div className="octolite-fields">
        <div className="octolite-row">
          <label className="octolite-field">
            <span>var_id</span>
            <input type="number" min={0} max={255} value={varId} onChange={(e) => setVarId(Math.min(255, Math.max(0, Number(e.target.value) || 0)))} className="octolite-input" />
          </label>
          <label className="octolite-field">
            <span>{language === "zh" ? "类型" : "Type"}</span>
            <select className="octolite-input" value={dataType} onChange={(e) => {
              const v = e.target.value as DataType;
              setDataType(v);
              if (v === "bits") setShape("bit_matrix");
              if (v === "raw") setShape("array");
            }}>
              {DATA_TYPES.map((d) => <option key={d.value} value={d.value}>{d.label}</option>)}
            </select>
          </label>
          <label className="octolite-field">
            <span>{language === "zh" ? "形状" : "Shape"}</span>
            <select className="octolite-input" value={shape} onChange={(e) => setShape(e.target.value as Shape)}>
              {SHAPES.filter((s) => {
                if (dataType === "bits") return s.value === "bit_matrix";
                if (dataType === "raw") return s.value === "scalar" || s.value === "array";
                if (dataType === "u8") return true;
                return s.value !== "matrix" && s.value !== "bit_matrix";
              }).map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
            </select>
          </label>
        </div>

        <div className="octolite-row">
          <label className="octolite-field octolite-field-wide">
            <span>{language === "zh" ? "C 变量" : "C variable"}</span>
            <input type="text" value={varName} onChange={(e) => setVarName(e.target.value)} className="octolite-input" placeholder="value / my_array / matrix_buf" />
          </label>
          <label className="octolite-field octolite-field-wide">
            <span>{language === "zh" ? "语义名" : "Semantic name"}</span>
            <input type="text" value={semanticName} onChange={(e) => setSemanticName(e.target.value)} className="octolite-input" placeholder="mini_gimbal_imu_yaw" />
          </label>
          <label className="octolite-field">
            <span>{language === "zh" ? "单位" : "Unit"}</span>
            <input type="text" value={unit} onChange={(e) => setUnit(e.target.value)} className="octolite-input" placeholder="deg" />
          </label>
        </div>

        {(showArrayParams || showMatrixParams) && (
          <div className="octolite-row">
            {showArrayParams && (
              <label className="octolite-field">
                <span>count</span>
                <input type="number" min={1} max={4096} value={count} onChange={(e) => setCount(Math.max(1, Number(e.target.value) || 1))} className="octolite-input" />
              </label>
            )}
            {showMatrixParams && (
              <>
                <label className="octolite-field">
                  <span>rows</span>
                  <input type="number" min={1} max={256} value={rows} onChange={(e) => setRows(Math.max(1, Number(e.target.value) || 1))} className="octolite-input" />
                </label>
                <label className="octolite-field">
                  <span>cols</span>
                  <input type="number" min={1} max={256} value={cols} onChange={(e) => setCols(Math.max(1, Number(e.target.value) || 1))} className="octolite-input" />
                </label>
              </>
            )}
          </div>
        )}
      </div>

      <div className="octolite-output">
        <pre className="octolite-code"><code>{fullCode}</code></pre>
        <div className="octolite-copy-stack">
          <button className="octolite-copy-btn" onClick={() => copyText("code", fullCode)}>{copied === "code" ? "OK" : "C"}</button>
          <button className="octolite-copy-btn" onClick={() => copyText("binding", bindingJson)}>{copied === "binding" ? "OK" : "JSON"}</button>
          <button className="octolite-copy-btn" onClick={() => copyText("all", fullExport)}>{copied === "all" ? "OK" : "All"}</button>
        </div>
      </div>
    </div>
  );
}
