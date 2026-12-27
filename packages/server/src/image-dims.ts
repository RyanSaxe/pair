import { closeSync, openSync, readSync } from "node:fs";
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

/** Reads natural pixel dimensions from PNG, JPEG, WebP, or GIF header bytes. */
export function readImageDimensions(buf: Buffer): ImageDimensions | null {
  return (
    readPngDimensions(buf) ??
    readJpegDimensions(buf) ??
    readWebpDimensions(buf) ??
    readGifDimensions(buf)
  );
}

function readFileHeader(absPath: string): Buffer | null {
  let fd: number | null = null;
  try {
    fd = openSync(absPath, "r");
    const buf = Buffer.allocUnsafe(MAX_HEADER_BYTES);
    const bytesRead = readSync(fd, buf, 0, MAX_HEADER_BYTES, 0);
    return bytesRead > 0 ? buf.subarray(0, bytesRead) : null;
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
  const header = readFileHeader(absPath);
  const dims = header ? readImageDimensions(header) : null;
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
  if (!att.mimeType.toLowerCase().startsWith("image/")) return null;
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
