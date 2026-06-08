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
export const OCTOLITE_SOF = 0xAA;
export const OCTOLITE_MAX_PAYLOAD = 128;
export const OCTOLITE_MAX_CHUNKS = 16;
export const OCTOLITE_MIN_FRAME_LEN = 6; // sof+var_id+type_shape+seq+len+crc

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

type LiteAssembly = {
  chunks: Array<number[] | undefined>;
  received: boolean[];
  chunkCount: number;
  type: number;
  shapeCode: number;
  shape?: number[];
  updatedAt: number;
};

const octoliteAssemblies = new Map<string, LiteAssembly>();

function findNextProtocolSof(buf: number[], start = 0): number {
  const oldSof = buf.indexOf(0xA5, start);
  const liteSof = buf.indexOf(OCTOLITE_SOF, start);
  if (oldSof < 0) return liteSof;
  if (liteSof < 0) return oldSof;
  return Math.min(oldSof, liteSof);
}

function parseNumericArray(payload: number[], byteWidth: number, read: (dv: DataView, offset: number) => number): number[] | null {
  if (payload.length === 0 || payload.length % byteWidth !== 0) return null;
  const dv = new DataView(new Uint8Array(payload).buffer);
  const values: number[] = [];
  for (let i = 0; i + byteWidth - 1 < payload.length; i += byteWidth) values.push(read(dv, i));
  return values;
}

function parseOctolitePayload(type: number, shapeCode: number, payload: number[], shape?: number[]): { vt: WatchVariable["value_type"]; value: number | number[] | null } {
  const dv = new DataView(new Uint8Array(payload).buffer);
  const scalar = shapeCode === 0;

  if (scalar) {
    switch (type) {
      case 0: return { vt: "u8", value: payload.length >= 1 ? dv.getUint8(0) : null };
      case 1: return { vt: "i8", value: payload.length >= 1 ? dv.getInt8(0) : null };
      case 2: return { vt: "u16", value: payload.length >= 2 ? dv.getUint16(0, true) : null };
      case 3: return { vt: "i16", value: payload.length >= 2 ? dv.getInt16(0, true) : null };
      case 4: return { vt: "u32", value: payload.length >= 4 ? dv.getUint32(0, true) : null };
      case 5: return { vt: "i32", value: payload.length >= 4 ? dv.getInt32(0, true) : null };
      case 6: return { vt: "float", value: payload.length >= 4 ? dv.getFloat32(0, true) : null };
      case 8: return { vt: "raw", value: payload };
      default: return { vt: "raw", value: null };
    }
  }

  if (shapeCode === 3) {
    const totalBits = shape && shape.length >= 2 ? shape[0] * shape[1] : payload.length * 8;
    if (payload.length !== Math.ceil(totalBits / 8)) return { vt: "u8", value: null };
    const values = new Array<number>(totalBits);
    for (let i = 0; i < totalBits; i++) values[i] = (payload[i >> 3] >> (i & 7)) & 1;
    return { vt: "u8", value: values };
  }

  switch (type) {
    case 0: return { vt: "u8", value: payload.slice() };
    case 1: return { vt: "i8", value: payload.map((b) => (b & 0x80 ? b - 0x100 : b)) };
    case 2: return { vt: "u16", value: parseNumericArray(payload, 2, (d, o) => d.getUint16(o, true)) };
    case 3: return { vt: "i16", value: parseNumericArray(payload, 2, (d, o) => d.getInt16(o, true)) };
    case 4: return { vt: "u32", value: parseNumericArray(payload, 4, (d, o) => d.getUint32(o, true)) };
    case 5: return { vt: "i32", value: parseNumericArray(payload, 4, (d, o) => d.getInt32(o, true)) };
    case 6: return { vt: "float", value: parseNumericArray(payload, 4, (d, o) => d.getFloat32(o, true)) };
    case 8: return { vt: "raw", value: payload.slice() };
    default: return { vt: "raw", value: null };
  }
}

function decodeOctoliteFrame(buf: number[], m: DecoderMetrics): { frame?: BinaryFrameResult; consumed: number; wait?: boolean } {
  if (buf.length < OCTOLITE_MIN_FRAME_LEN) return { consumed: 0, wait: true };

  const varId = buf[1];
  const typeShape = buf[2];
  const seq = buf[3];
  const payloadLen = buf[4];
  if (payloadLen === 0 || payloadLen > OCTOLITE_MAX_PAYLOAD) {
    m.invalidLength++;
    return { consumed: 1 };
  }

  const crcIndex = 5 + payloadLen;
  const totalLen = crcIndex + 1;
  if (buf.length < totalLen) return { consumed: 0, wait: true };

  let crc = 0;
  for (let i = 1; i < crcIndex; i++) crc ^= buf[i];
  if (crc !== buf[crcIndex]) {
    m.crcError++;
    m.crcErrorSinceLastLog++;
    return { consumed: 1 };
  }

  const type = typeShape >> 4;
  const shapeCode = typeShape & 0x0f;
  const chunkIndex = seq >> 4;
  const chunkCount = (seq & 0x0f) + 1;
  if (type > 8 || shapeCode > 3 || chunkCount > OCTOLITE_MAX_CHUNKS || chunkIndex >= chunkCount) {
    m.invalidHeader++;
    return { consumed: totalLen };
  }

  const rawPayload = buf.slice(5, crcIndex);
  let shape: number[] | undefined;
  let payload = rawPayload;
  if (shapeCode === 2 || shapeCode === 3) {
    if (chunkIndex === 0) {
      if (rawPayload.length < 3) {
        m.invalidLength++;
        return { consumed: totalLen };
      }
      shape = [rawPayload[0], rawPayload[1]];
      payload = rawPayload.slice(2);
    }
  }

  const key = `${varId}:${type}:${shapeCode}:${chunkCount}`;
  if (chunkCount === 1) {
    const parsed = parseOctolitePayload(type, shapeCode, payload, shape);
    m.framesOk++;
    return {
      consumed: totalLen,
      frame: parsed.value !== null ? { varId, vt: parsed.vt, value: parsed.value, shape } : undefined,
    };
  }

  const now = Date.now();
  for (const [assemblyKey, assembly] of octoliteAssemblies) {
    if (now - assembly.updatedAt > 3000) octoliteAssemblies.delete(assemblyKey);
  }

  let assembly = octoliteAssemblies.get(key);
  if (!assembly || chunkIndex === 0) {
    assembly = { chunks: new Array(chunkCount), received: new Array(chunkCount).fill(false), chunkCount, type, shapeCode, updatedAt: now };
    octoliteAssemblies.set(key, assembly);
  }
  if (shape) assembly.shape = shape;
  assembly.chunks[chunkIndex] = payload;
  assembly.received[chunkIndex] = true;
  assembly.updatedAt = now;

  if (!assembly.received.every(Boolean)) return { consumed: totalLen };

  const merged = assembly.chunks.flatMap((chunk) => chunk ?? []);
  octoliteAssemblies.delete(key);
  const parsed = parseOctolitePayload(assembly.type, assembly.shapeCode, merged, assembly.shape);
  m.framesOk++;
  return {
    consumed: totalLen,
    frame: parsed.value !== null ? { varId, vt: parsed.vt, value: parsed.value, shape: assembly.shape } : undefined,
  };
}

/**
 * Pure binary frame decoder. Parses OctoLink binary protocol frames from a
 * byte buffer, returns parsed frames and remaining buffer. Mutates `m` in-place
 * for error/metrics tracking.
 */
export function decodeOctolinkFrames(buf: number[], m: DecoderMetrics): { frames: BinaryFrameResult[]; remaining: number[] } {
  const frames: BinaryFrameResult[][] = [];
  let totalFrames = 0;

  while (buf.length >= OCTOLITE_MIN_FRAME_LEN) {
    const sof = findNextProtocolSof(buf);
    if (sof < 0) { buf = []; break; }
    if (sof > 0) { m.resyncDropBytes += sof; buf = buf.slice(sof); }

    if (buf[0] === OCTOLITE_SOF) {
      const lite = decodeOctoliteFrame(buf, m);
      if (lite.wait) break;
      if (lite.frame) frames[totalFrames++] = [lite.frame];
      buf = buf.slice(Math.max(1, lite.consumed));
      continue;
    }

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
      const nextSof = findNextProtocolSof(buf, 1);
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
    const oldSof = buf.lastIndexOf(0xA5);
    const liteSof = buf.lastIndexOf(OCTOLITE_SOF);
    const nextSof = Math.max(oldSof, liteSof);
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
