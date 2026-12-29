import { createHash } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { AttachmentSchema, type Thread } from "@ryansaxe/pair-protocol";
import { assertSafeId, ensureDir } from "./fs-utils.ts";
import {
  readImageDimensions,
  rememberImageDimensions,
  resolveUploadImageDims,
} from "./image-dims.ts";
import type { PairStore } from "./storage.ts";

const MIN_EXTERNALIZE_BASE64_CHARS = 4096;
const MAX_INLINE_STATIC_HTML_CHARS = 24_000;
const DATA_MEDIA_URI_RE =
  /data:((?:image|video)\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]{4096,})/gi;
const INTERACTIVE_HTML_RE =
  /<(?:script|style|iframe|object|embed|form|html|head|body|link|meta)\b|<!doctype\b|\son[a-z]+\s*=/i;
const WIDE_HTML_RE = /<(?:table|pre)\b/i;
const VIDEO_OPEN_TAG_RE = /<video\b([^>]*)>/gi;
const IMG_OPEN_TAG_RE = /<img\b([^>]*)>/gi;
const UPLOAD_SRC_RE = /\bsrc=["']\/api\/uploads\/([^/"']+)\/([^/"'?#]+)["']/i;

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

function persistInlineMediaBlob(opts: {
  readonly store: PairStore;
  readonly safeTarget: string;
  readonly mimeType: string;
  readonly base64Body: string;
}): string | null {
  const normalizedMime = opts.mimeType.toLowerCase();
  const ext = MEDIA_EXT_BY_MIME[normalizedMime];
  if (!ext) return null;
  const compact = opts.base64Body.replace(/\s+/g, "");
  if (compact.length < MIN_EXTERNALIZE_BASE64_CHARS) return null;
  const buf = Buffer.from(compact, "base64");
  if (buf.length === 0) return null;

  const hash = createHash("sha256").update(buf).digest("hex").slice(0, 12);
  const id = `att-m-${hash}`;
  const name = `reply-media-${hash}.${ext}`;
  const relPath = path.posix.join("uploads", opts.safeTarget, `${id}-${name}`);
  const absPath = path.join(path.resolve(opts.store.stateDir), relPath);
  if (!existsSync(absPath)) {
    ensureDir(path.dirname(absPath));
    writeFileSync(absPath, buf);
  }
  if (normalizedMime.startsWith("image/")) {
    rememberImageDimensions(absPath, readImageDimensions(buf));
  }
  if (!opts.store.getAttachment(opts.safeTarget, id)) {
    opts.store.saveAttachment(
      opts.safeTarget,
      AttachmentSchema.parse({
        id,
        name,
        mimeType: normalizedMime,
        bytes: buf.length,
        path: relPath,
        kind: normalizedMime.startsWith("image/") ? "image" : "file",
        createdAt: new Date().toISOString(),
      }),
    );
  }
  return `/api/uploads/${encodeURIComponent(opts.safeTarget)}/${encodeURIComponent(id)}`;
}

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
    (full, rawMime: string, rawBase64: string) =>
      persistInlineMediaBlob({
        store,
        safeTarget,
        mimeType: rawMime,
        base64Body: rawBase64,
      }) ?? full,
  );
}

function ensureTagAttribute(
  attrs: string,
  name: string,
  fragment: string,
): string {
  if (new RegExp(`(?:^|\\s)${name}(?:\\s*=|\\s|$)`, "i").test(attrs)) {
    return attrs;
  }
  const selfClose = /\/\s*$/.test(attrs);
  const body = selfClose ? attrs.replace(/\/\s*$/, "").trimEnd() : attrs;
  return selfClose ? `${body} ${fragment} /` : `${body} ${fragment}`;
}

function injectUploadImgDims(
  attrs: string,
  ctx?: { readonly store: PairStore; readonly targetId: string },
): string {
  if (!ctx || (/\bwidth\s*=/i.test(attrs) && /\bheight\s*=/i.test(attrs))) {
    return attrs;
  }
  const match = UPLOAD_SRC_RE.exec(attrs);
  if (!match?.[1] || !match[2]) return attrs;
  let targetId: string;
  let attId: string;
  try {
    targetId = decodeURIComponent(match[1]);
    attId = decodeURIComponent(match[2]);
  } catch {
    return attrs;
  }
  const dims = resolveUploadImageDims(ctx.store, targetId, attId);
  if (!dims) return attrs;
  return ensureTagAttribute(
    ensureTagAttribute(attrs, "width", `width="${dims.width}"`),
    "height",
    `height="${dims.height}"`,
  );
}

export function enhanceServedReplyHtml(
  html: string,
  ctx?: { readonly store: PairStore; readonly targetId: string },
): string {
  let next = html;
  if (/<video/i.test(next)) {
    next = next.replace(VIDEO_OPEN_TAG_RE, (_m, attrs: string) => {
      let updated = ensureTagAttribute(attrs, "playsinline", "playsinline");
      updated = ensureTagAttribute(updated, "preload", 'preload="metadata"');
      return `<video${injectUploadImgDims(updated, ctx)}>`;
    });
  }
  if (/<img/i.test(next)) {
    next = next.replace(IMG_OPEN_TAG_RE, (_m, attrs: string) => {
      const updated = ensureTagAttribute(attrs, "decoding", 'decoding="async"');
      return `<img${injectUploadImgDims(updated, ctx)}>`;
    });
  }
  return next;
}

export function prepareOverlayReplyHtml(
  store: PairStore,
  targetId: string,
  html: string | undefined,
): string | undefined {
  if (!html?.trim()) return undefined;
  const externalized =
    externalizeInlineReplyMedia(store, targetId, html) ?? html;
  if (
    externalized.length > MAX_INLINE_STATIC_HTML_CHARS ||
    INTERACTIVE_HTML_RE.test(externalized)
  ) {
    return WIDE_HTML_RE.test(externalized) ? "<table>" : "1";
  }
  return enhanceServedReplyHtml(externalized, { store, targetId });
}

export function compactThreadMediaForMcp(
  store: PairStore,
  targetId: string,
  thread: Thread,
): Thread {
  let changed = false;
  const messages = thread.messages.map((msg) => {
    if (!msg.html?.includes(";base64,")) return msg;
    const compacted = externalizeInlineReplyMedia(store, targetId, msg.html);
    if (compacted === msg.html) return msg;
    changed = true;
    return { ...msg, html: compacted };
  });
  return changed ? { ...thread, messages } : thread;
}
