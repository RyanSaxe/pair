import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import path from "node:path";
import type {
  AssetMeta,
  Attachment as ProtocolAttachment,
} from "@ryansaxe/pair-protocol";
import { LruCache } from "./compiler/lru.ts";
import type { PairStore } from "./storage.ts";

export interface ImageDimensions {
  readonly width: number;
  readonly height: number;
}

const MAX_HEADER_BYTES = 65_536;
const dimsByPath = new LruCache<string, ImageDimensions | null>(512);
const TKHD_TAG = Buffer.from("tkhd", "ascii");

const toDims = (w: number, h: number): ImageDimensions | null =>
  w > 0 && h > 0 ? { width: w, height: h } : null;
const isValidMediaDim = (n: number | null): n is number =>
  n !== null && n > 0 && n <= 16384;

function readPngDimensions(buf: Buffer): ImageDimensions | null {
  if (
    buf.length < 24 ||
    buf[0] !== 0x89 ||
    buf[1] !== 0x50 ||
    buf[2] !== 0x4e ||
    buf[3] !== 0x47
  ) {
    return null;
  }
  return toDims(buf.readUInt32BE(16), buf.readUInt32BE(20));
}

function readGifDimensions(buf: Buffer): ImageDimensions | null {
  if (buf.length < 10) return null;
  const sig = buf.toString("ascii", 0, 6);
  if (sig !== "GIF87a" && sig !== "GIF89a") return null;
  return toDims(buf.readUInt16LE(6), buf.readUInt16LE(8));
}

function readWebpDimensions(buf: Buffer): ImageDimensions | null {
  if (
    buf.length < 30 ||
    buf.toString("ascii", 0, 4) !== "RIFF" ||
    buf.toString("ascii", 8, 12) !== "WEBP"
  ) {
    return null;
  }
  const chunk = buf.toString("ascii", 12, 16);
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

function isJpegSofMarker(m: number): boolean {
  return m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc;
}

function nextJpegMarkerOffset(buf: Buffer, start: number): number {
  let off = start;
  while (off < buf.length && buf[off] !== 0xff) off += 1;
  while (off < buf.length && buf[off] === 0xff) off += 1;
  return off;
}

function readJpegSofAt(
  buf: Buffer,
  marker: number,
  off: number,
): ImageDimensions | null {
  if (!isJpegSofMarker(marker) || off + 6 >= buf.length) return null;
  return toDims(buf.readUInt16BE(off + 5), buf.readUInt16BE(off + 3));
}

function hasJpegSoi(buf: Buffer): boolean {
  return buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8;
}

function readJpegDimensions(buf: Buffer): ImageDimensions | null {
  if (!hasJpegSoi(buf)) return null;
  let off = 2;
  while (off + 3 < buf.length) {
    off = nextJpegMarkerOffset(buf, off);
    if (off + 2 >= buf.length) return null;
    const marker = buf[off] ?? 0;
    off += 1;
    if (marker === 0xd9 || marker === 0xda) return null;
    const segLen = buf.readUInt16BE(off);
    if (segLen < 2 || off + segLen > buf.length) return null;
    const dims = readJpegSofAt(buf, marker, off);
    if (dims) return dims;
    off += segLen;
  }
  return null;
}

function isRotated90(buf: Buffer, mOff: number): boolean {
  return (
    buf.readInt32BE(mOff) === 0 &&
    buf.readInt32BE(mOff + 16) === 0 &&
    buf.readInt32BE(mOff + 4) !== 0 &&
    buf.readInt32BE(mOff + 12) !== 0
  );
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
  const len = sizeByte & 0x7f;
  if (
    (sizeByte & 0x80) === 0 ||
    len < 1 ||
    len > 4 ||
    offset + 1 + len > buf.length
  ) {
    return null;
  }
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

function readWebmDimensions(buf: Buffer): ImageDimensions | null {
  if (!isEbmlHeader(buf)) return null;
  let idx = buf.indexOf(0xb0, 4);
  while (idx >= 4 && idx + 8 < buf.length) {
    const w = readEbmlUint(buf, idx + 1);
    const hTagOff = idx + 2 + ((buf[idx + 1] ?? 0) & 0x7f);
    if (isValidMediaDim(w) && buf[hTagOff] === 0xba) {
      const h = readEbmlUint(buf, hTagOff + 1);
      if (isValidMediaDim(h)) return { width: w, height: h };
    }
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
  dimsByPath.set(absPath, dims);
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
  const absPath = path.join(path.resolve(stateDir), att.path);
  const cached = dimsByPath.get(absPath);
  if (cached !== undefined) return cached;
  const slices = readFileHeaderAndTail(absPath);
  const dims = slices
    ? (readImageDimensions(slices.head) ??
      (slices.tail ? readMp4Dimensions(slices.tail) : null))
    : null;
  dimsByPath.set(absPath, dims);
  return dims;
}

export function resolveUploadImageDims(
  store: PairStore,
  targetId: string,
  attId: string,
): ImageDimensions | null {
  const att = store.getAttachment(targetId, attId);
  return att ? resolveAttachmentImageDims(store.stateDir, att) : null;
}
