import type { TelemetryChannel, TelemetrySamplePoint } from "./telemetryMapping";

export interface OfflineCsvDataset {
  fileName: string;
  rowCount: number;
  durationMs: number;
  timeColumn: string | null;
  channels: TelemetryChannel[];
  warnings: string[];
}

const MAX_ROWS = 500_000;
const MAX_COLUMNS = 128;

function parseRows(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (quoted) {
      if (character === '"' && text[index + 1] === '"') { field += '"'; index += 1; }
      else if (character === '"') quoted = false;
      else field += character;
      continue;
    }
    if (character === '"' && field.length === 0) quoted = true;
    else if (character === delimiter) { row.push(field); field = ""; }
    else if (character === "\n" || character === "\r") {
      if (character === "\r" && text[index + 1] === "\n") index += 1;
      row.push(field);
      field = "";
      if (row.some((value) => value.trim() !== "")) rows.push(row);
      row = [];
      if (rows.length > MAX_ROWS) throw new Error(`CSV 超过 ${MAX_ROWS.toLocaleString()} 行限制`);
    } else field += character;
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.some((value) => value.trim() !== "")) rows.push(row);
  }
  return rows;
}

function detectDelimiter(text: string): string {
  const sample = text.slice(0, 16_384);
  const candidates = [",", "\t", ";"];
  return candidates
    .map((delimiter) => ({ delimiter, width: parseRows(sample, delimiter)[0]?.length ?? 0 }))
    .sort((left, right) => right.width - left.width)[0]?.delimiter ?? ",";
}

function uniqueHeaders(rawHeaders: readonly string[]): { headers: string[]; renamed: boolean } {
  const counts = new Map<string, number>();
  let renamed = false;
  const headers = rawHeaders.map((raw, index) => {
    const base = raw.replace(/^\uFEFF/, "").trim() || `column_${index + 1}`;
    const count = counts.get(base) ?? 0;
    counts.set(base, count + 1);
    if (count === 0) return base;
    renamed = true;
    return `${base}_${count + 1}`;
  });
  return { headers, renamed };
}

function timeColumnScore(header: string): number {
  const normalized = header.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (normalized === "relative_time_s") return 120;
  if (normalized === "time_s" || normalized === "seconds" || normalized === "time_seconds") return 115;
  if (normalized === "timestamp_ms") return 110;
  if (normalized === "time_ms" || normalized === "milliseconds") return 105;
  if (/^(relative_)?time(_|\b)/.test(normalized)) return 90;
  if (/timestamp|sample_time/.test(normalized)) return 80;
  return 0;
}

function timeScaleToMs(header: string, firstValue: number): number {
  const normalized = header.toLowerCase();
  if (/micro|[_\s(]us\b/.test(normalized)) return 0.001;
  if (/milli|[_\s(]ms\b/.test(normalized)) return 1;
  if (/second|[_\s(]s\b/.test(normalized)) return 1_000;
  return Math.abs(firstValue) > 100_000_000_000 ? 1 : 1_000;
}

function inferUnit(header: string): string | undefined {
  const normalized = header.toLowerCase().replace(/[_-]+/g, " ");
  if (/deg\s*\/\s*s|\bdps\b/.test(normalized)) return "deg/s";
  if (/rad\s*\/\s*s|\bradps\b/.test(normalized)) return "rad/s";
  if (/\bdeg(?:ree)?s?\b/.test(normalized)) return "deg";
  if (/\brad(?:ian)?s?\b/.test(normalized)) return "rad";
  if (/\bn\s*[·*.]?\s*m\b|torque.*nm/.test(normalized)) return "N·m";
  if (/\bm\s*\/\s*s\b|\bmps\b/.test(normalized)) return "m/s";
  if (/position.*\bmm\b|length.*\bmm\b/.test(normalized)) return "mm";
  if (/position.*\bm\b|length.*\bm\b/.test(normalized)) return "m";
  return undefined;
}

function inferVariableId(header: string): number | undefined {
  const match = header.match(/(?:^|\b)var[_\s:.-]?(\d{2,6})(?:\b|_)/i);
  if (match) {
    const value = Number(match[1]);
    if (Number.isSafeInteger(value)) return value;
  }
  const semanticAliases: Record<string, number> = {
    encoder_position_deg: 1271,
    encoder_velocity_dps: 1272,
    rate_target_dps: 1277,
    command_torque_nm: 1215,
    torque_limit_nm: 1279,
    upper_limit: 1220,
    lower_limit: 1221,
    limit_blocked: 1222,
  };
  return semanticAliases[header.trim().toLowerCase()];
}

function channelLabel(header: string): string {
  return header
    .replace(/^var[_\s:.-]?\d+[_\s:.-]*/i, "")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim() || header;
}

function numeric(value: string | undefined): number | null {
  if (value === undefined || value.trim() === "") return null;
  const parsed = Number(value.trim());
  return Number.isFinite(parsed) ? parsed : null;
}

export function parseOfflineCsv(fileName: string, text: string): OfflineCsvDataset {
  if (!text.trim()) throw new Error("CSV 文件为空");
  const delimiter = detectDelimiter(text);
  const rows = parseRows(text, delimiter);
  if (rows.length < 2) throw new Error("CSV 至少需要表头和一行数据");
  const { headers, renamed } = uniqueHeaders(rows[0]);
  if (headers.length > MAX_COLUMNS) throw new Error(`CSV 超过 ${MAX_COLUMNS} 列限制`);
  const body = rows.slice(1);
  const rankedTimeColumns = headers
    .map((header, index) => ({ header, index, score: timeColumnScore(header) }))
    .filter((candidate) => candidate.score > 0)
    .sort((left, right) => right.score - left.score);
  const timeCandidate = rankedTimeColumns[0] ?? null;
  const firstTimeValue = timeCandidate ? body.map((row) => numeric(row[timeCandidate.index])).find((value): value is number => value !== null) ?? null : null;
  const timeScale = timeCandidate && firstTimeValue !== null ? timeScaleToMs(timeCandidate.header, firstTimeValue) : 1;
  const firstTimeMs = firstTimeValue === null ? 0 : firstTimeValue * timeScale;
  const rowTimes = body.map((row, rowIndex) => {
    if (!timeCandidate) return rowIndex * 20;
    const value = numeric(row[timeCandidate.index]);
    return value === null ? null : value * timeScale - firstTimeMs;
  });
  const warnings: string[] = [];
  if (!timeCandidate) warnings.push("未找到时间列，已按 20 ms/行生成回放时间");
  if (renamed) warnings.push("重复表头已自动重命名");

  const channels: TelemetryChannel[] = [];
  headers.forEach((header, columnIndex) => {
    if (columnIndex === timeCandidate?.index || /(?:^|__)raw$/i.test(header) || /^marker$/i.test(header)) return;
    const history: TelemetrySamplePoint[] = [];
    for (let rowIndex = 0; rowIndex < body.length; rowIndex += 1) {
      const timeMs = rowTimes[rowIndex];
      const value = numeric(body[rowIndex][columnIndex]);
      if (timeMs === null || value === null) continue;
      history.push({ t: timeMs, value, raw: body[rowIndex][columnIndex], source: "offline" });
    }
    if (history.length < 2) return;
    history.sort((left, right) => left.t - right.t);
    const varId = inferVariableId(header);
    const unit = inferUnit(header);
    channels.push({
      key: `offline:${columnIndex}:${header}`,
      ...(varId === undefined ? {} : { varId }),
      name: header,
      label: channelLabel(header),
      ...(unit ? { unit } : {}),
      latest: history[history.length - 1].value,
      history,
    });
  });
  if (!channels.length) throw new Error("CSV 中没有至少包含两个有效样本的数值列");
  const lastTimes = channels.map((channel) => channel.history[channel.history.length - 1]?.t ?? 0);
  const durationMs = Math.max(0, ...lastTimes);
  return { fileName, rowCount: body.length, durationMs, timeColumn: timeCandidate?.header ?? null, channels, warnings };
}

export function runOfflineCsvSelfCheck(): { passed: true; checks: string[] } {
  const dataset = parseOfflineCsv("jc4310.csv", [
    "time_s,encoder_position_deg,encoder_velocity_dps,command_torque_nm",
    "0,0,0,0.1",
    "0.02,45,10,0.2",
    "0.04,90,20,0.3",
  ].join("\n"));
  if (dataset.channels.length !== 3 || dataset.durationMs !== 40) throw new Error("CSV shape/time parsing failed");
  const position = dataset.channels.find((channel) => channel.varId === 1271);
  if (!position || position.unit !== "deg" || position.history[2].value !== 90) throw new Error("CSV metadata inference failed");
  const sparse = parseOfflineCsv("sparse.csv", "timestamp_ms,joint1_angle_rad,joint2_angle_rad\n1000,0,\n1020,,0.5\n1040,1,1");
  if (sparse.channels.length !== 2 || sparse.durationMs !== 40) throw new Error("sparse CSV parsing failed");
  return { passed: true, checks: ["delimiter-and-time", "variable-id-and-unit", "sparse-wide-data"] };
}
