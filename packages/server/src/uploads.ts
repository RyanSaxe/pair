import { randomUUID } from "node:crypto";
import { createWriteStream, rmSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import path from "node:path";
import { AttachmentSchema } from "@pair/protocol";
import type { Attachment } from "@pair/protocol";
import { assertSafeId, ensureDir } from "./fs-utils.ts";

export const DEFAULT_MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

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

function extensionFromMime(mimeType: string): string {
  const lower = mimeType.toLowerCase();
  if (lower.startsWith("image/png")) return "png";
  if (lower.startsWith("image/jpeg")) return "jpg";
  if (lower.startsWith("image/webp")) return "webp";
  if (lower.startsWith("image/gif")) return "gif";
  if (lower.startsWith("image/svg+xml")) return "svg";
  if (lower.startsWith("application/pdf")) return "pdf";
  if (lower.startsWith("text/markdown")) return "md";
  if (lower.startsWith("text/plain")) return "txt";
  if (lower.startsWith("application/json")) return "json";
  return "bin";
}

export function sanitizeFilename(
  rawName: string | undefined,
  mimeType: string,
): string {
  const decoded = rawName ? safeDecodeHeader(rawName) : "";
  const base = path.basename(decoded).replace(/^\.+/, "");
  const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 96);
  if (cleaned.length > 0 && cleaned !== "_" && cleaned !== ".") {
    return cleaned;
  }
  return `upload.${extensionFromMime(mimeType)}`;
}

function safeDecodeHeader(value: string): string {
  try {
    return decodeURIComponent(value.trim());
  } catch {
    return value.trim();
  }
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
  if (Number.isFinite(parsed) && parsed >= 0) {
    return parsed;
  }
  return null;
}

function extractFilenameHeader(req: IncomingMessage): string | undefined {
  const raw = req.headers["x-filename"];
  if (typeof raw === "string" && raw.trim().length > 0) {
    return raw;
  }
  return undefined;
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
      if (settled) return;
      out.end();
    };

    const onReqError = (err: Error): void => {
      fail(err);
    };

    const onAborted = (): void => {
      fail(new Error("Upload stream aborted by client."));
    };

    out.on("error", (err) => {
      fail(err);
    });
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

export async function handleBinaryUpload(
  options: BinaryUploadOptions,
): Promise<Attachment> {
  const safeTarget = assertSafeId(options.targetId, "targetId");
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_UPLOAD_BYTES;
  const declaredLen = parseContentLength(options.req.headers["content-length"]);
  if (declaredLen !== null && declaredLen > maxBytes) {
    throw new PayloadTooLargeError(maxBytes);
  }

  const mimeType = normalizeMimeType(options.req.headers["content-type"]);
  const rawName = options.filename ?? extractFilenameHeader(options.req);
  const safeName = sanitizeFilename(rawName, mimeType);
  const attachmentId = `att-${randomUUID().slice(0, 12)}`;
  const relPath = path.posix.join(
    "uploads",
    safeTarget,
    `${attachmentId}-${safeName}`,
  );
  const absPath = path.join(path.resolve(options.stateDir), relPath);
  ensureDir(path.dirname(absPath));

  const bytes = await streamRequestToFile({
    req: options.req,
    filePath: absPath,
    maxBytes,
  });

  const kind = mimeType.startsWith("image/") ? "image" : "file";
  return AttachmentSchema.parse({
    id: attachmentId,
    name: safeName,
    mimeType,
    bytes,
    path: relPath,
    kind,
    createdAt: new Date().toISOString(),
  });
}
