import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import path from "node:path";
import type {
  AssetMeta,
  Attachment as ProtocolAttachment,
} from "@ryansaxe/pair-protocol";
import type { PairStore } from "./storage.ts";

export interface ImageDimensions {
  readonly width: number;
  readonly height: number;
}

const MAX_HEADER_BYTES = 65_536;
const MAX_CACHED_DIMS = 512;
const dimsByPath = new Map<string, ImageDimensions | null>();

function readPngDimensions(buf: Buffer): ImageDimensions | null {
  if (buf.length < 24) return null;
  if (
    buf[0] !== 0x89 ||
    buf[1] !== 0x50 ||
    buf[2] !== 0x4e ||
    buf[3] !== 0x47
  ) {
    return null;
  }
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  return width > 0 && height > 0 ? { width, height } : null;
}

function readGifDimensions(buf: Buffer): ImageDimensions | null {
  if (buf.length < 10) return null;
  const sig = buf.toString("ascii", 0, 6);
  if (sig !== "GIF87a" && sig !== "GIF89a") return null;
  const width = buf.readUInt16LE(6);
  const height = buf.readUInt16LE(8);
  return width > 0 && height > 0 ? { width, height } : null;
}

function toDims(width: number, height: number): ImageDimensions | null {
  return width > 0 && height > 0 ? { width, height } : null;
}

function readWebpChunkDims(buf: Buffer, chunk: string): ImageDimensions | null {
  if (chunk === "VP8X") {
    return toDims(1 + buf.readUIntLE(24, 3), 1 + buf.readUIntLE(27, 3));
  }
  if (chunk === "VP8 ") {
    return toDims(buf.readUInt16LE(26) & 0x3fff, buf.readUInt16LE(28) & 0x3fff);
  }
  if (chunk === "VP8L") {
    const bits = buf.readUInt32LE(21);
    return toDims((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1);
  }
  return null;
}

function readWebpDimensions(buf: Buffer): ImageDimensions | null {
  if (buf.length < 30) return null;
  if (buf.toString("ascii", 0, 4) !== "RIFF") return null;
  if (buf.toString("ascii", 8, 12) !== "WEBP") return null;
  return readWebpChunkDims(buf, buf.toString("ascii", 12, 16));
}

function isJpegSofMarker(marker: number): boolean {
  return (
    marker >= 0xc0 &&
    marker <= 0xcf &&
    marker !== 0xc4 &&
    marker !== 0xc8 &&
    marker !== 0xcc
  );
}

function nextJpegMarkerOffset(buf: Buffer, start: number): number {
  let offset = start;
  while (offset < buf.length && buf[offset] !== 0xff) offset += 1;
  while (offset < buf.length && buf[offset] === 0xff) offset += 1;
  return offset;
}

function readJpegSegmentDims(
  buf: Buffer,
  marker: number,
  offset: number,
): ImageDimensions | null {
  if (!isJpegSofMarker(marker) || offset + 6 >= buf.length) return null;
  return toDims(buf.readUInt16BE(offset + 5), buf.readUInt16BE(offset + 3));
}

function isJpegStart(buf: Buffer): boolean {
  return buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8;
}

function readJpegDimensions(buf: Buffer): ImageDimensions | null {
  if (!isJpegStart(buf)) return null;
  let offset = 2;
  while (offset + 3 < buf.length) {
    offset = nextJpegMarkerOffset(buf, offset);
    if (offset + 2 >= buf.length) return null;
    const marker = buf[offset] ?? 0;
    offset += 1;
    if (marker === 0xd9 || marker === 0xda) return null;
    const segLen = buf.readUInt16BE(offset);
    if (segLen < 2 || offset + segLen > buf.length) return null;
    const dims = readJpegSegmentDims(buf, marker, offset);
    if (dims) return dims;
    offset += segLen;
  }
  return null;
}

const TKHD_TAG = Buffer.from("tkhd", "ascii");

function isValidMediaDim(n: number | null): n is number {
  return n !== null && n > 0 && n <= 16384;
}

function isRotated90(buf: Buffer, matrixOff: number): boolean {
  const a = buf.readInt32BE(matrixOff);
  const b = buf.readInt32BE(matrixOff + 4);
  const c = buf.readInt32BE(matrixOff + 12);
  const d = buf.readInt32BE(matrixOff + 16);
  return a === 0 && d === 0 && b !== 0 && c !== 0;
}

function readTkhdDimensions(
  buf: Buffer,
  boxStart: number,
): ImageDimensions | null {
  if (boxStart < 0 || boxStart + 92 > buf.length) return null;
  const version = buf[boxStart + 8];
  if (version !== 0 && version !== 1) return null;
  const shift = version === 0 ? 0 : 12;
  const dimsOff = boxStart + 84 + shift;
  if (dimsOff + 8 > buf.length) return null;
  const rawW = buf.readUInt32BE(dimsOff) >>> 16;
  const rawH = buf.readUInt32BE(dimsOff + 4) >>> 16;
  if (!isValidMediaDim(rawW) || !isValidMediaDim(rawH)) return null;
  return isRotated90(buf, boxStart + 48 + shift)
    ? { width: rawH, height: rawW }
    : { width: rawW, height: rawH };
}

function readMp4Dimensions(buf: Buffer): ImageDimensions | null {
  let idx = buf.indexOf(TKHD_TAG, 4);
  while (idx >= 4) {
    const boxSize = buf.readUInt32BE(idx - 4);
    if (boxSize >= 92 && boxSize <= 256) {
      const dims = readTkhdDimensions(buf, idx - 4);
      if (dims) return dims;
    }
    idx = buf.indexOf(TKHD_TAG, idx + 4);
  }
  return null;
}

function readEbmlUint(buf: Buffer, offset: number): number | null {
  if (offset + 1 >= buf.length) return null;
  const sizeByte = buf[offset] ?? 0;
  if ((sizeByte & 0x80) === 0) return null;
  const len = sizeByte & 0x7f;
  if (len < 1 || len > 4 || offset + 1 + len > buf.length) return null;
  let val = 0;
  for (let i = 0; i < len; i += 1) {
    val = (val << 8) | (buf[offset + 1 + i] ?? 0);
  }
  return val;
}

function isEbmlHeader(buf: Buffer): boolean {
  return (
    buf.length >= 16 &&
    buf[0] === 0x1a &&
    buf[1] === 0x45 &&
    buf[2] === 0xdf &&
    buf[3] === 0xa3
  );
}

function readWebmDimsAt(buf: Buffer, idx: number): ImageDimensions | null {
  const w = readEbmlUint(buf, idx + 1);
  if (!isValidMediaDim(w)) return null;
  const hTagOff = idx + 2 + ((buf[idx + 1] ?? 0) & 0x7f);
  if (buf[hTagOff] !== 0xba) return null;
  const h = readEbmlUint(buf, hTagOff + 1);
  return isValidMediaDim(h) ? { width: w, height: h } : null;
}

function readWebmDimensions(buf: Buffer): ImageDimensions | null {
  if (!isEbmlHeader(buf)) return null;
  let idx = buf.indexOf(0xb0, 4);
  while (idx >= 4 && idx + 8 < buf.length) {
    const dims = readWebmDimsAt(buf, idx);
    if (dims) return dims;
    idx = buf.indexOf(0xb0, idx + 1);
  }
  return null;
}

/** Reads natural pixel dimensions from PNG, JPEG, WebP, GIF, MP4/MOV, or WebM bytes. */
export function readImageDimensions(buf: Buffer): ImageDimensions | null {
  return (
    readPngDimensions(buf) ??
    readJpegDimensions(buf) ??
    readWebpDimensions(buf) ??
    readGifDimensions(buf) ??
    readMp4Dimensions(buf) ??
    readWebmDimensions(buf)
  );
}

function readFileHeaderAndTail(absPath: string): {
  readonly head: Buffer;
  readonly tail: Buffer | null;
} | null {
  let fd: number | null = null;
  try {
    fd = openSync(absPath, "r");
    const size = fstatSync(fd).size;
    if (size <= 0) return null;
    const headLen = Math.min(size, MAX_HEADER_BYTES);
    const head = Buffer.allocUnsafe(headLen);
    const headRead = readSync(fd, head, 0, headLen, 0);
    if (headRead <= 0) return null;
    if (size <= MAX_HEADER_BYTES) {
      return { head: head.subarray(0, headRead), tail: null };
    }
    const tailLen = Math.min(size - headLen, MAX_HEADER_BYTES);
    const tail = Buffer.allocUnsafe(tailLen);
    const tailRead = readSync(fd, tail, 0, tailLen, size - tailLen);
    return {
      head: head.subarray(0, headRead),
      tail: tailRead > 0 ? tail.subarray(0, tailRead) : null,
    };
  } catch {
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

export function rememberImageDimensions(
  absPath: string,
  dims: ImageDimensions | null,
): void {
  dimsByPath.delete(absPath);
  dimsByPath.set(absPath, dims);
  if (dimsByPath.size > MAX_CACHED_DIMS) {
    const oldest = dimsByPath.keys().next().value;
    if (typeof oldest === "string") dimsByPath.delete(oldest);
  }
}

export function readFileImageDimensions(
  absPath: string,
): ImageDimensions | null {
  if (dimsByPath.has(absPath)) return dimsByPath.get(absPath) ?? null;
  const slices = readFileHeaderAndTail(absPath);
  const dims = slices
    ? (readImageDimensions(slices.head) ??
      (slices.tail ? readMp4Dimensions(slices.tail) : null))
    : null;
  rememberImageDimensions(absPath, dims);
  return dims;
}

export function resolveAttachmentImageDims(
  stateDir: string,
  att: ProtocolAttachment,
  meta?: AssetMeta,
): ImageDimensions | null {
  if (meta && meta.width > 0 && meta.height > 0) {
    return { width: meta.width, height: meta.height };
  }
  const mime = att.mimeType.toLowerCase();
  if (!mime.startsWith("image/") && !mime.startsWith("video/")) return null;
  return readFileImageDimensions(path.join(path.resolve(stateDir), att.path));
}

export function resolveUploadImageDims(
  store: PairStore,
  targetId: string,
  attId: string,
): ImageDimensions | null {
  const att = store.getAttachment(targetId, attId);
  if (!att) return null;
  return resolveAttachmentImageDims(store.stateDir, att);
}
