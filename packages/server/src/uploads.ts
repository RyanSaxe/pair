import { randomUUID } from "node:crypto";
import { createWriteStream, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import path from "node:path";
import { AttachmentSchema } from "@ryansaxe/pair-protocol";
import type { Attachment } from "@ryansaxe/pair-protocol";
import { assertSafeId, ensureDir } from "./fs-utils.ts";
import { HttpError } from "./http-utils.ts";

export const DEFAULT_MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
const MULTIPART_OVERHEAD_BYTES = 64 * 1024;

export class PayloadTooLargeError extends Error {
  readonly statusCode = 413;
  readonly maxBytes: number;

  constructor(maxBytes: number) {
    super(`Upload exceeds maximum allowed size of ${maxBytes} bytes.`);
    this.name = "PayloadTooLargeError";
    this.maxBytes = maxBytes;
  }
}

export interface BinaryUploadOptions {
  readonly req: IncomingMessage;
  readonly stateDir: string;
  readonly targetId: string;
  readonly filename?: string;
  readonly maxBytes?: number;
}

const MIME_EXT_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ["image/png", "png"],
  ["image/jpeg", "jpg"],
  ["image/webp", "webp"],
  ["image/gif", "gif"],
  ["image/svg+xml", "svg"],
  ["application/pdf", "pdf"],
  ["text/markdown", "md"],
  ["text/plain", "txt"],
  ["application/json", "json"],
];

const MIME_BY_EXT: Readonly<Record<string, string>> = {
  ...Object.fromEntries(MIME_EXT_PAIRS.map(([mime, ext]) => [`.${ext}`, mime])),
  ".jpeg": "image/jpeg",
};

function extensionFromMime(mimeType: string): string {
  const lower = mimeType.toLowerCase();
  return (
    MIME_EXT_PAIRS.find(([prefix]) => lower.startsWith(prefix))?.[1] ?? "bin"
  );
}

function safeDecodeHeader(value: string): string {
  try {
    return decodeURIComponent(value.trim());
  } catch {
    return value.trim();
  }
}

export function sanitizeFilename(
  rawName: string | undefined,
  mimeType: string,
): string {
  const decoded = rawName ? safeDecodeHeader(rawName) : "";
  const base = path.basename(decoded).replace(/^\.+/, "");
  const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 96);
  if (cleaned.length > 0 && cleaned !== "_" && cleaned !== ".") return cleaned;
  return `upload.${extensionFromMime(mimeType)}`;
}

function normalizeMimeType(raw: string | undefined): string {
  if (!raw) return "application/octet-stream";
  const semi = raw.indexOf(";");
  const cleaned = (semi === -1 ? raw : raw.slice(0, semi)).trim().toLowerCase();
  return cleaned.length > 0 ? cleaned : "application/octet-stream";
}

function parseContentLength(raw: string | undefined): number | null {
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function extractFilenameHeader(req: IncomingMessage): string | undefined {
  const raw = req.headers["x-filename"];
  return typeof raw === "string" && raw.trim().length > 0 ? raw : undefined;
}

function inferMimeFromFilename(filename: string | undefined): string {
  if (!filename) return "application/octet-stream";
  return (
    MIME_BY_EXT[path.extname(filename).toLowerCase()] ??
    "application/octet-stream"
  );
}

function unlinkQuietly(filePath: string): void {
  try {
    rmSync(filePath, { force: true });
  } catch {
    // Ignore cleanup errors.
  }
}

function streamRequestToFile(options: {
  req: IncomingMessage;
  filePath: string;
  maxBytes: number;
}): Promise<number> {
  return new Promise((resolve, reject) => {
    const { req, filePath, maxBytes } = options;
    const out = createWriteStream(filePath, { flags: "wx" });
    let written = 0;
    let settled = false;

    const fail = (err: Error): void => {
      if (settled) return;
      settled = true;
      req.pause();
      req.removeListener("data", onData);
      req.removeListener("end", onEnd);
      req.removeListener("error", onReqError);
      req.removeListener("aborted", onAborted);
      out.once("close", () => {
        unlinkQuietly(filePath);
        reject(err);
      });
      out.destroy();
    };

    const onData = (chunk: Buffer | string): void => {
      if (settled) return;
      const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      written += buf.length;
      if (written > maxBytes) {
        fail(new PayloadTooLargeError(maxBytes));
        return;
      }
      if (!out.write(buf)) {
        req.pause();
        out.once("drain", () => {
          if (!settled) req.resume();
        });
      }
    };

    const onEnd = (): void => {
      if (!settled) out.end();
    };
    const onReqError = (err: Error): void => fail(err);
    const onAborted = (): void =>
      fail(new Error("Upload stream aborted by client."));

    out.on("error", fail);
    out.on("finish", () => {
      if (settled) return;
      settled = true;
      resolve(written);
    });

    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onReqError);
    req.on("aborted", onAborted);
  });
}

function readRequestToBuffer(options: {
  req: IncomingMessage;
  maxBodyBytes: number;
  limitForError: number;
}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const { req, maxBodyBytes, limitForError } = options;
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const fail = (err: Error): void => {
      if (settled) return;
      settled = true;
      req.pause();
      req.removeListener("data", onData);
      req.removeListener("end", onEnd);
      req.removeListener("error", onReqError);
      req.removeListener("aborted", onAborted);
      reject(err);
    };

    const onData = (chunk: Buffer | string): void => {
      if (settled) return;
      const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      total += buf.length;
      if (total > maxBodyBytes) {
        fail(new PayloadTooLargeError(limitForError));
        return;
      }
      chunks.push(buf);
    };

    const onEnd = (): void => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks, total));
    };
    const onReqError = (err: Error): void => fail(err);
    const onAborted = (): void =>
      fail(new Error("Upload stream aborted by client."));

    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onReqError);
    req.on("aborted", onAborted);
  });
}

function prepareAttachmentTarget(options: {
  stateDir: string;
  safeTarget: string;
  safeName: string;
}): {
  readonly attachmentId: string;
  readonly relPath: string;
  readonly absPath: string;
} {
  const attachmentId = `att-${randomUUID().slice(0, 12)}`;
  const relPath = path.posix.join(
    "uploads",
    options.safeTarget,
    `${attachmentId}-${options.safeName}`,
  );
  const absPath = path.join(path.resolve(options.stateDir), relPath);
  ensureDir(path.dirname(absPath));
  return { attachmentId, relPath, absPath };
}

function buildAttachmentRecord(options: {
  id: string;
  name: string;
  mimeType: string;
  bytes: number;
  path: string;
}): Attachment {
  return AttachmentSchema.parse({
    ...options,
    kind: options.mimeType.startsWith("image/") ? "image" : "file",
    createdAt: new Date().toISOString(),
  });
}

async function extractFirstMultipartFile(
  rawBody: Buffer,
  contentType: string,
): Promise<File> {
  let formData: FormData;
  try {
    formData = await new Response(new Uint8Array(rawBody), {
      headers: { "content-type": contentType },
    }).formData();
  } catch {
    throw new HttpError(400, "Malformed multipart/form-data upload.");
  }
  for (const value of formData.values()) {
    if (value instanceof File) return value;
  }
  throw new HttpError(400, "Multipart upload contained no file field.");
}

async function handleMultipartUpload(options: {
  req: IncomingMessage;
  stateDir: string;
  safeTarget: string;
  filename?: string;
  maxBytes: number;
  contentType: string;
}): Promise<Attachment> {
  const { req, stateDir, safeTarget, filename, maxBytes, contentType } =
    options;
  const maxBodyBytes = maxBytes + MULTIPART_OVERHEAD_BYTES;
  const declaredLen = parseContentLength(req.headers["content-length"]);
  if (declaredLen !== null && declaredLen > maxBodyBytes) {
    throw new PayloadTooLargeError(maxBytes);
  }
  const rawBody = await readRequestToBuffer({
    req,
    maxBodyBytes,
    limitForError: maxBytes,
  });
  const file = await extractFirstMultipartFile(rawBody, contentType);
  if (file.size > maxBytes) throw new PayloadTooLargeError(maxBytes);
  const fileBytes = Buffer.from(await file.arrayBuffer());
  if (fileBytes.length > maxBytes) throw new PayloadTooLargeError(maxBytes);

  const rawName =
    filename ?? (file.name.trim() || undefined) ?? extractFilenameHeader(req);
  const mimeType =
    file.type && file.type !== "application/octet-stream"
      ? normalizeMimeType(file.type)
      : inferMimeFromFilename(rawName);
  const safeName = sanitizeFilename(rawName, mimeType);
  const target = prepareAttachmentTarget({ stateDir, safeTarget, safeName });
  writeFileSync(target.absPath, fileBytes, { flag: "wx" });
  return buildAttachmentRecord({
    id: target.attachmentId,
    name: safeName,
    mimeType,
    bytes: fileBytes.length,
    path: target.relPath,
  });
}

export async function handleBinaryUpload(
  options: BinaryUploadOptions,
): Promise<Attachment> {
  const safeTarget = assertSafeId(options.targetId, "targetId");
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_UPLOAD_BYTES;
  const rawContentType = options.req.headers["content-type"] ?? "";
  if (rawContentType.trim().toLowerCase().startsWith("multipart/form-data")) {
    return handleMultipartUpload({
      req: options.req,
      stateDir: options.stateDir,
      safeTarget,
      filename: options.filename,
      maxBytes,
      contentType: rawContentType,
    });
  }
  const declaredLen = parseContentLength(options.req.headers["content-length"]);
  if (declaredLen !== null && declaredLen > maxBytes) {
    throw new PayloadTooLargeError(maxBytes);
  }
  const mimeType = normalizeMimeType(rawContentType);
  const safeName = sanitizeFilename(
    options.filename ?? extractFilenameHeader(options.req),
    mimeType,
  );
  const target = prepareAttachmentTarget({
    stateDir: options.stateDir,
    safeTarget,
    safeName,
  });
  const bytes = await streamRequestToFile({
    req: options.req,
    filePath: target.absPath,
    maxBytes,
  });
  return buildAttachmentRecord({
    id: target.attachmentId,
    name: safeName,
    mimeType,
    bytes,
    path: target.relPath,
  });
}
