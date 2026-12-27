import { createHash } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { AttachmentSchema, type Thread } from "@ryansaxe/pair-protocol";
import { assertSafeId, ensureDir } from "./fs-utils.ts";
import type { PairStore } from "./storage.ts";

const MIN_EXTERNALIZE_BASE64_CHARS = 4096;

const DATA_MEDIA_URI_RE =
  /data:((?:image|video)\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]{4096,})/gi;

const MEDIA_EXT_BY_MIME: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
  "image/svg+xml": "svg",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
};

function mediaExtension(mimeType: string): string | null {
  return MEDIA_EXT_BY_MIME[mimeType.toLowerCase()] ?? null;
}

function persistInlineMediaBlob(opts: {
  readonly store: PairStore;
  readonly safeTarget: string;
  readonly mimeType: string;
  readonly base64Body: string;
}): string | null {
  const { store, safeTarget, mimeType, base64Body } = opts;
  const normalizedMime = mimeType.toLowerCase();
  const ext = mediaExtension(normalizedMime);
  if (!ext) return null;
  const compact = base64Body.replace(/\s+/g, "");
  if (compact.length < MIN_EXTERNALIZE_BASE64_CHARS) return null;
  const buf = Buffer.from(compact, "base64");
  if (buf.length === 0) return null;

  const hash = createHash("sha256").update(buf).digest("hex").slice(0, 12);
  const id = `att-m-${hash}`;
  const name = `reply-media-${hash}.${ext}`;
  const relPath = path.posix.join("uploads", safeTarget, `${id}-${name}`);
  const absPath = path.join(path.resolve(store.stateDir), relPath);

  if (!existsSync(absPath)) {
    ensureDir(path.dirname(absPath));
    writeFileSync(absPath, buf);
  }
  if (!store.getAttachment(safeTarget, id)) {
    const record = AttachmentSchema.parse({
      id,
      name,
      mimeType: normalizedMime,
      bytes: buf.length,
      path: relPath,
      kind: normalizedMime.startsWith("image/") ? "image" : "file",
      createdAt: new Date().toISOString(),
    });
    store.saveAttachment(safeTarget, record);
  }
  return `/api/uploads/${encodeURIComponent(safeTarget)}/${encodeURIComponent(id)}`;
}

/**
 * Extracts large inline base64 image/video data URIs from reply HTML into
 * content-addressed upload files served over HTTP (with Range support for
 * video) so thread JSON and MCP payloads stay tiny and iOS paints fast.
 */
export function externalizeInlineReplyMedia(
  store: PairStore,
  targetId: string,
  html: string | undefined,
): string | undefined {
  if (!html || !html.includes("data:") || !html.includes(";base64,")) {
    return html;
  }
  const safeTarget = assertSafeId(targetId, "targetId");
  DATA_MEDIA_URI_RE.lastIndex = 0;
  return html.replace(
    DATA_MEDIA_URI_RE,
    (full, rawMime: string, rawBase64: string) => {
      const url = persistInlineMediaBlob({
        store,
        safeTarget,
        mimeType: rawMime,
        base64Body: rawBase64,
      });
      return url ?? full;
    },
  );
}

const VIDEO_OPEN_TAG_RE = /<video\b([^>]*)>/gi;
const IMG_OPEN_TAG_RE = /<img\b([^>]*)>/gi;

function ensureTagAttribute(
  attrs: string,
  name: string,
  fragment: string,
): string {
  const re = new RegExp(`\\b${name}\\b`, "i");
  return re.test(attrs) ? attrs : `${attrs} ${fragment}`;
}

/**
 * Ensures served reply `<video>` tags paint posters cleanly on iOS WebKit and
 * `<img>` tags decode asynchronously without blocking frame reveal.
 */
export function enhanceServedReplyHtml(html: string): string {
  let next = html;
  if (next.includes("<video") || next.includes("<VIDEO")) {
    next = next.replace(VIDEO_OPEN_TAG_RE, (_m, attrs: string) => {
      let updated = ensureTagAttribute(attrs, "playsinline", "playsinline");
      updated = ensureTagAttribute(updated, "preload", 'preload="metadata"');
      return `<video${updated}>`;
    });
  }
  if (next.includes("<img") || next.includes("<IMG")) {
    next = next.replace(IMG_OPEN_TAG_RE, (_m, attrs: string) => {
      let updated = ensureTagAttribute(attrs, "decoding", 'decoding="async"');
      updated = ensureTagAttribute(updated, "loading", 'loading="lazy"');
      return `<img${updated}>`;
    });
  }
  return next;
}

/** Rewrites legacy inline base64 media in thread HTML before returning over MCP. */
export function compactThreadMediaForMcp(
  store: PairStore,
  targetId: string,
  thread: Thread,
): Thread {
  let changed = false;
  const messages = thread.messages.map((msg) => {
    if (!msg.html || !msg.html.includes(";base64,")) return msg;
    const compacted = externalizeInlineReplyMedia(store, targetId, msg.html);
    if (compacted === msg.html) return msg;
    changed = true;
    return { ...msg, html: compacted };
  });
  return changed ? { ...thread, messages } : thread;
}
