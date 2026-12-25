/** Uploads files to an artifact, with progress and a legacy image fallback. */
import type { Attachment } from "@ryansaxe/pair-protocol/overlay-types";
import {
  readFiniteOr,
  readFirstString,
  readOptionalFiniteNumber,
  toRecord,
} from "./lib/decode.ts";
import { isAttachment, type OverlayTransport } from "./transport.ts";

function parseBinaryUploadResponse(raw: unknown): Attachment | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const att = toRecord(rec.attachment) ?? rec;
  const id = readFirstString(att, ["id"]);
  const fileName = readFirstString(att, ["name", "fileName"]);
  if (!id || !fileName) return null;
  const mimeType = readFirstString(
    att,
    ["mimeType"],
    "application/octet-stream",
  );
  return {
    id,
    kind:
      att.kind === "image" || mimeType.startsWith("image/") ? "image" : "file",
    mimeType,
    fileName,
    filePath:
      readFirstString(rec, ["url"]) ||
      readFirstString(att, ["path", "filePath"]),
    bytes: readOptionalFiniteNumber(att.bytes),
    width: readFiniteOr(att.width, 0),
    height: readFiniteOr(att.height, 0),
  };
}

function sendBinaryXhr(options: {
  url: string;
  file: File;
  onProgress?: (pct: number) => void;
}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", options.url, true);
    xhr.setRequestHeader(
      "Content-Type",
      options.file.type || "application/octet-stream",
    );
    xhr.setRequestHeader("X-Filename", encodeURIComponent(options.file.name));
    xhr.upload.addEventListener("progress", (ev) => {
      if (ev.lengthComputable && ev.total > 0) {
        options.onProgress?.(
          Math.min(100, Math.round((ev.loaded / ev.total) * 100)),
        );
      }
    });
    xhr.addEventListener("load", () => {
      options.onProgress?.(100);
      resolve({ status: xhr.status, body: xhr.responseText });
    });
    xhr.addEventListener("error", () => reject(new Error("Upload failed")));
    xhr.addEventListener("abort", () => reject(new Error("Upload aborted")));
    xhr.send(options.file);
  });
}

type LegacyImageMime = "image/png" | "image/jpeg" | "image/webp";

const isLegacyImageMime = (mime: string): mime is LegacyImageMime =>
  mime === "image/png" || mime === "image/jpeg" || mime === "image/webp";

function readFileBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      resolve(result.slice(result.indexOf(",") + 1));
    });
    reader.addEventListener("error", () =>
      reject(new Error("Failed to read file")),
    );
    reader.readAsDataURL(file);
  });
}

/** Uploads to this overlay's artifact, or to `targetId` for an Inbox reply. */
export type FileUploader = (
  file: File,
  options?: {
    readonly targetId?: string;
    readonly onProgress?: (pct: number) => void;
  },
) => Promise<Attachment | null>;

export function createFileUploader(deps: {
  readonly hubBase: string;
  readonly artifactId: string;
  readonly transport: OverlayTransport;
}): FileUploader {
  const { hubBase, artifactId, transport } = deps;
  return async (file, { targetId = artifactId, onProgress } = {}) => {
    const result = await sendBinaryXhr({
      url: `${hubBase}/__pair/api/artifacts/${encodeURIComponent(targetId)}/assets`,
      file,
      onProgress,
    });
    const mimeType = file.type;
    if (
      result.status === 404 &&
      targetId === artifactId &&
      isLegacyImageMime(mimeType)
    ) {
      const res = await transport.send({
        type: "upload_asset",
        kind: "image",
        mimeType,
        dataBase64: await readFileBase64(file),
        width: 0,
        height: 0,
      });
      return isAttachment(res) ? res : null;
    }
    if (result.status < 200 || result.status >= 300) {
      throw new Error(`Upload failed (${result.status})`);
    }
    return parseBinaryUploadResponse(JSON.parse(result.body));
  };
}
