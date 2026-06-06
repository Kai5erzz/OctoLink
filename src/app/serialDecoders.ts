/**
 * Pure helpers for the OctoLink binary protocol decoder and serial data formatting.
 * No React state, no Tauri calls, no side effects.
 */
import type { WatchVariable } from "../types/gdb";
import type { SerialRxEvent } from "../types/serial";

// ── OctoLink Binary Protocol Constants ──────────────────────────────────

export const OCTO_MAX_SHAPE_DIMS = 4;
export const OCTO_MAX_PAYLOAD = 128;
export const OCTO_MAX_FRAME_LEN = 142; // 2+1+2+1+1+4+2+128+1
export const OCTO_DECODE_BUFFER_LIMIT = 8192;

export const OCTO_VALUE_TYPE_SIZES: Record<number, number | null> = {
  1: 4, 2: 4, 3: 4,  // i32, u32, f32
  4: 2, 5: 2,         // i16, u16
  6: 1, 7: 1,         // i8, u8
  8: null,            // raw: any
  9: null, 10: null, 11: null, 12: null, // arrays: checked separately
};

// ── Payload validation ──────────────────────────────────────────────────

export function expectedPayloadOk(vt: number, payloadLen: number, shape: number[]): boolean {
  if (payloadLen === 0) return false;
  if (payloadLen > OCTO_MAX_PAYLOAD) return false;
  switch (vt) {
    case 1: case 2: case 3: return payloadLen === 4;
    case 4: case 5: return payloadLen === 2;
    case 6: case 7: return payloadLen === 1;
    case 8: return payloadLen >= 1 && payloadLen <= OCTO_MAX_PAYLOAD; // raw
    case 9: // f32 array
      if (payloadLen % 4 !== 0) return false;
      return shape.length >= 1 ? payloadLen === shape[0] * 4 : true;
    case 10: // u16 array
      if (payloadLen % 2 !== 0) return false;
      return shape.length >= 1 ? payloadLen === shape[0] * 2 : true;
    case 11: // u8 matrix
      return shape.length >= 2 ? payloadLen === shape[0] * shape[1] : true;
    case 12: // bit matrix (packed bits)
      return shape.length >= 2 ? payloadLen === Math.ceil(shape[0] * shape[1] / 8) : payloadLen >= 1 && payloadLen <= OCTO_MAX_PAYLOAD;
    default: return false;
  }
}

// ── Binary payload parsing ──────────────────────────────────────────────

export function parseOctolinkPayload(valueType: number, payload: number[], _shape: number[]): { vt: WatchVariable["value_type"]; value: number | number[] | null } {
  const dv = new DataView(new Uint8Array(payload).buffer);
  const pl = payload.length;
  switch (valueType) {
    case 1: return { vt: "i32", value: pl >= 4 ? dv.getInt32(0, true) : null };
    case 2: return { vt: "u32", value: pl >= 4 ? dv.getUint32(0, true) : null };
    case 3: return { vt: "float", value: pl >= 4 ? dv.getFloat32(0, true) : null };
    case 4: return { vt: "i16", value: pl >= 2 ? dv.getInt16(0, true) : null };
    case 5: return { vt: "u16", value: pl >= 2 ? dv.getUint16(0, true) : null };
    case 6: return { vt: "i8", value: pl >= 1 ? dv.getInt8(0) : null };
    case 7: return { vt: "u8", value: pl >= 1 ? dv.getUint8(0) : null };
    case 9: { // float32 array
      const arr: number[] = [];
      for (let i = 0; i + 3 < pl; i += 4) arr.push(dv.getFloat32(i, true));
      return { vt: "float", value: arr };
    }
    case 10: { // u16 array
      const arr: number[] = [];
      for (let i = 0; i + 1 < pl; i += 2) arr.push(dv.getUint16(i, true));
      return { vt: "u16", value: arr };
    }
    case 11: { // u8 matrix
      const arr: number[] = [];
      for (let i = 0; i < pl; i++) arr.push(dv.getUint8(i));
      return { vt: "u8", value: arr };
    }
    case 12: { // bit matrix (packed bits, LSB-first)
      const totalBits = _shape.length >= 2 ? _shape[0] * _shape[1] : pl * 8;
      const arr: number[] = new Array(totalBits);
      for (let i = 0; i < totalBits; i++) {
        arr[i] = (payload[i >> 3] >> (i & 7)) & 1;
      }
      return { vt: "u8", value: arr };
    }
    default: return { vt: "raw", value: null };
  }
}

// ── Serial RX formatting helpers ────────────────────────────────────────

export function isLikelyBinary(bytes: number[]): boolean {
  if (bytes.length === 0) return false;
  const sample = bytes.slice(0, Math.min(bytes.length, 128));
  let bad = 0;
  for (const b of sample) {
    const printable = b === 9 || b === 10 || b === 13 || (b >= 32 && b <= 126);
    if (!printable) bad++;
  }
  return bad / sample.length > 0.25;
}

export function formatSerialRxForTerminal(event: SerialRxEvent): { text: string; hex: string; bytes: number[] } {
  const bytes = event.bytes;
  const maxPreview = 160;
  const preview = bytes.slice(0, maxPreview);
  const truncated = bytes.length > maxPreview;
  const hex = preview.map(b => b.toString(16).padStart(2, "0").toUpperCase()).join(" ") + (truncated ? ` … +${bytes.length - maxPreview}B` : "");
  let text: string;
  if (isLikelyBinary(bytes)) {
    text = `[binary ${bytes.length}B]`;
  } else {
    text = event.textLossy;
    if (text.length > 300) text = text.slice(0, 300) + ` … +${text.length - 300} chars`;
  }
  return { text, hex, bytes: preview };
}

// ── JSON type mapper ────────────────────────────────────────────────────

export function mapJsonTypeToValueType(t?: string): WatchVariable["value_type"] {
  if (!t) return "float";
  const tl = t.toLowerCase();
  if (tl.includes("float")) return "float";
  if (tl.includes("u32") || tl.includes("uint32")) return "u32";
  if (tl.includes("i32") || tl.includes("int32")) return "i32";
  if (tl.includes("u16") || tl.includes("uint16")) return "u16";
  if (tl.includes("i16") || tl.includes("int16")) return "i16";
  if (tl.includes("u8") || tl.includes("uint8")) return "u8";
  if (tl.includes("i8") || tl.includes("int8")) return "i8";
  return "raw";
}

// ── Stream display formatting ───────────────────────────────────────────

export function formatStreamDisplayValue(value: unknown): string {
  if (typeof value === "number") return Number.isFinite(value) ? value.toFixed(3) : String(value);
  if (Array.isArray(value)) return `[${value.slice(0, 8).join(", ")}${value.length > 8 ? ", ..." : ""}]`;
  if (value == null) return "—";
  return String(value);
}

// ── Decoder metrics ────────────────────────────────────────────────────

export interface DecoderMetrics {
  framesOk: number;
  crcError: number;
  invalidHeader: number;
  invalidLength: number;
  resyncDropBytes: number;
  decodeBufferLen: number;
  lastCrcLogMs: number;
  crcErrorSinceLastLog: number;
}

export const DEFAULT_DECODER_METRICS: DecoderMetrics = {
  framesOk: 0, crcError: 0, invalidHeader: 0, invalidLength: 0,
  resyncDropBytes: 0, decodeBufferLen: 0, lastCrcLogMs: 0, crcErrorSinceLastLog: 0,
};

// ── Binary frame decoder ───────────────────────────────────────────────

export interface BinaryFrameResult {
  varId: number;
  vt: WatchVariable["value_type"];
  value: number | number[] | null;
  shape?: number[];
}

/**
 * Pure binary frame decoder. Parses OctoLink binary protocol frames from a
 * byte buffer, returns parsed frames and remaining buffer. Mutates `m` in-place
 * for error/metrics tracking.
 */
export function decodeOctolinkFrames(buf: number[], m: DecoderMetrics): { frames: BinaryFrameResult[]; remaining: number[] } {
  const frames: BinaryFrameResult[][] = [];
  let totalFrames = 0;

  while (buf.length >= 10) {
    const sof = buf.indexOf(0xA5);
    if (sof < 0) { buf = []; break; }
    if (sof > 0) { m.resyncDropBytes += sof; buf = buf.slice(sof); }
    if (buf.length < 10) break;
    if (buf[1] !== 0x5A) { buf = buf.slice(1); continue; }
    const version = buf[2];
    if (version !== 1) { m.invalidHeader++; buf = buf.slice(2); continue; }
    const varId = buf[3] | (buf[4] << 8);
    const valueType = buf[5];
    const shapeLen = buf[6];
    if (shapeLen > OCTO_MAX_SHAPE_DIMS) { m.invalidLength++; buf = buf.slice(1); continue; }
    if (!(valueType in OCTO_VALUE_TYPE_SIZES) && valueType !== 8 && valueType !== 9 && valueType !== 10 && valueType !== 11) { m.invalidHeader++; buf = buf.slice(1); continue; }
    const shapeStart = 7;
    const payloadLenIndex = shapeStart + shapeLen;
    if (buf.length < payloadLenIndex + 2) break;
    const payloadLen = buf[payloadLenIndex] | (buf[payloadLenIndex + 1] << 8);
    if (payloadLen > OCTO_MAX_PAYLOAD) { m.invalidLength++; buf = buf.slice(1); continue; }
    const payloadStart = payloadLenIndex + 2;
    const crcIndex = payloadStart + payloadLen;
    const totalLen = crcIndex + 1;
    if (totalLen > OCTO_MAX_FRAME_LEN) { m.invalidLength++; buf = buf.slice(1); continue; }
    if (buf.length < totalLen) break;
    const shape = shapeLen > 0 ? Array.from(buf.slice(shapeStart, shapeStart + shapeLen)) : [];
    if (!expectedPayloadOk(valueType, payloadLen, shape)) { m.invalidLength++; buf = buf.slice(1); continue; }
    const payload = buf.slice(payloadStart, payloadStart + payloadLen);
    let crc = 0;
    for (let i = 2; i < crcIndex; i++) crc ^= buf[i];
    if (crc !== buf[crcIndex]) {
      m.crcError++; m.crcErrorSinceLastLog++;
      const nextSof = buf.indexOf(0xA5, 1);
      if (nextSof >= 0) { m.resyncDropBytes += nextSof; buf = buf.slice(nextSof); } else { buf = []; }
      continue;
    }
    m.framesOk++;
    const parsed = parseOctolinkPayload(valueType, payload, shape);
    if (parsed.value !== null) {
      frames[totalFrames++] = [{ varId, vt: parsed.vt, value: parsed.value, shape: shape.length > 0 ? shape : undefined }];
    }
    buf = buf.slice(totalLen);
  }

  if (buf.length > OCTO_DECODE_BUFFER_LIMIT) {
    const nextSof = buf.lastIndexOf(0xA5);
    buf = nextSof > 0 ? buf.slice(nextSof) : buf.slice(-OCTO_DECODE_BUFFER_LIMIT / 2);
  }
  m.decodeBufferLen = buf.length;
  return { frames: frames.flat(), remaining: buf };
}

// ── CRC log throttling ─────────────────────────────────────────────────

export function throttleCrcLog(metrics: DecoderMetrics, appendSystemLine: (msg: string) => void): void {
  const now = Date.now();
  if (now - metrics.lastCrcLogMs > 1000 && metrics.crcErrorSinceLastLog > 0) {
    appendSystemLine(`[decoder] CRC errors: ${metrics.crcErrorSinceLastLog}, resync drops: ${metrics.resyncDropBytes}B, buf: ${metrics.decodeBufferLen}`);
    metrics.crcErrorSinceLastLog = 0;
    metrics.lastCrcLogMs = now;
  }
}

// ── Text line decoders ─────────────────────────────────────────────────

/**
 * Decode key=value lines from a text stream. Buffers partial lines internally.
 * Calls `onLine` for each complete line that matches the key=value pattern.
 */
export function decodeLineKVPairs(
  text: string,
  lineBufferRef: { current: string },
  onLine: (key: string, name: string, vt: WatchVariable["value_type"], value: number, raw: string) => void,
  appendSystemLine: (msg: string) => void,
): void {
  lineBufferRef.current += text;
  if (lineBufferRef.current.length > 8192) {
    appendSystemLine("Line buffer overflow, clearing");
    lineBufferRef.current = lineBufferRef.current.slice(-4096);
  }
  const parts = lineBufferRef.current.split(/[\r\n]+/);
  lineBufferRef.current = parts.pop() || "";
  for (const line of parts) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = trimmed.match(/^(\w[\w.]*)\s*[:=,\s]\s*(-?[\d.]+(?:[eE][+-]?\d+)?)\s*$/);
    if (match) {
      const name = match[1];
      const val = parseFloat(match[2]);
      const vt: WatchVariable["value_type"] = Number.isInteger(val) ? (val >= 0 ? "u32" : "i32") : "float";
      onLine(`stream:${name}`, name, vt, val, trimmed);
    }
  }
}

/**
 * Decode JSON-lines from a text stream. Buffers partial lines internally.
 * Calls `onLine` for each successfully parsed JSON object.
 */
export function decodeJsonLinesPairs(
  text: string,
  lineBufferRef: { current: string },
  onLine: (key: string, name: string, vt: WatchVariable["value_type"], value: unknown, raw: string, shape?: number[]) => void,
  appendSystemLine: (msg: string) => void,
): void {
  lineBufferRef.current += text;
  if (lineBufferRef.current.length > 8192) {
    appendSystemLine("Line buffer overflow, clearing");
    lineBufferRef.current = lineBufferRef.current.slice(-4096);
  }
  const parts = lineBufferRef.current.split(/[\r\n]+/);
  lineBufferRef.current = parts.pop() || "";
  for (const line of parts) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed);
      if (typeof obj !== "object" || !obj) continue;
      const key = obj.id != null ? `stream:${obj.id}` : obj.name ? `stream:${obj.name}` : null;
      if (!key) continue;
      const name = obj.name || String(obj.id || key);
      const vt = mapJsonTypeToValueType(obj.type);
      onLine(key, name, vt, obj.value, trimmed, obj.shape);
    } catch {}
  }
}
