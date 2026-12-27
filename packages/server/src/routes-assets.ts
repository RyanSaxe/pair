import { createHash } from "node:crypto";
import path from "node:path";
import type { ServerResponse } from "node:http";
import { gzipSync } from "node:zlib";
import {
  getOverlayAssetHash,
  readOverlayDistFile,
} from "@ryansaxe/pair-overlay";
import type { ThreadMessage } from "@ryansaxe/pair-protocol";
import { readUiVendorFile } from "@ryansaxe/pair-ui/vendor";
import { HighlightBatchRequestSchema } from "./compiler/highlight.ts";
import {
  buildHtmlReplyShellHtml,
  buildTsxReplyShellHtml,
  normalizeReplyTheme,
} from "./compiler/reply-render.ts";
import type { ReplyTheme } from "./compiler/reply-render.ts";
import { VENDOR_IMPORT_ENTRIES } from "./compiler/tsx.ts";
import { formatPageThemeCss } from "./html.ts";
import { escapeHtml, readJsonBody, sendError } from "./http-utils.ts";
import {
  enhanceServedReplyHtml,
  externalizeInlineReplyMedia,
} from "./reply-media.ts";
import { decodeSegment } from "./routes-system.ts";
import type { ServerRouteContext } from "./routes-system.ts";

const CORS_HEADERS: Readonly<Record<string, string>> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

const MIME_BY_EXT: Readonly<Record<string, string>> = {
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".map": "application/json; charset=utf-8",
};

function contentTypeForPath(relPath: string): string {
  const ext = path.extname(relPath).toLowerCase();
  return MIME_BY_EXT[ext] ?? "application/octet-stream";
}

const GZIP_MIN_BYTES = 2048;

interface CachedAssetEncoding {
  hash?: string;
  gzip?: Buffer;
}

const assetEncodingCache = new WeakMap<Buffer, CachedAssetEncoding>();

function getAssetEncodingCache(buf: Buffer): CachedAssetEncoding {
  let entry = assetEncodingCache.get(buf);
  if (!entry) {
    entry = {};
    assetEncodingCache.set(buf, entry);
  }
  return entry;
}

function getOrComputeBufferHash(buf: Buffer): string {
  const entry = getAssetEncodingCache(buf);
  entry.hash ??= createHash("sha256").update(buf).digest("hex").slice(0, 8);
  return entry.hash;
}

function getOrComputeGzip(buf: Buffer): Buffer {
  const entry = getAssetEncodingCache(buf);
  entry.gzip ??= gzipSync(buf);
  return entry.gzip;
}

function acceptsGzip(header: string | string[] | undefined): boolean {
  const raw = Array.isArray(header) ? header.join(",") : header;
  if (!raw) return false;
  return /\bgzip\b/i.test(raw) && !/\bgzip\s*;\s*q=0(?:\.0+)?\b/i.test(raw);
}

function matchesIfNoneMatch(
  header: string | string[] | undefined,
  etag: string,
): boolean {
  const raw = Array.isArray(header) ? header.join(",") : header;
  if (!raw) return false;
  const trimmed = raw.trim();
  if (trimmed === "*") return true;
  const bare = etag.replace(/^W\//, "");
  return trimmed.split(",").some((part) => {
    const token = part.trim();
    return token === etag || token.replace(/^W\//, "") === bare;
  });
}

function sendCachedAsset(options: {
  readonly ctx: ServerRouteContext;
  readonly buf: Buffer;
  readonly contentType: string;
  readonly manifestHash?: string;
}): void {
  const { ctx, buf, contentType, manifestHash } = options;
  const assetHash = manifestHash ?? getOrComputeBufferHash(buf);
  const etag = `W/"${assetHash}"`;
  const requestedVersion = ctx.url.searchParams.get("v");
  const isImmutable = Boolean(
    requestedVersion && requestedVersion === assetHash,
  );
  const cacheControl = isImmutable
    ? "public, max-age=31536000, immutable"
    : "no-cache";
  const compressible = buf.length > GZIP_MIN_BYTES;
  const varyHeader = compressible ? { Vary: "Accept-Encoding" } : {};

  if (matchesIfNoneMatch(ctx.req.headers["if-none-match"], etag)) {
    ctx.res.writeHead(304, {
      ...CORS_HEADERS,
      ETag: etag,
      "Cache-Control": cacheControl,
      ...varyHeader,
    });
    ctx.res.end();
    return;
  }

  const useGzip =
    compressible && acceptsGzip(ctx.req.headers["accept-encoding"]);
  const body = useGzip ? getOrComputeGzip(buf) : buf;
  ctx.res.writeHead(200, {
    ...CORS_HEADERS,
    "Content-Type": contentType,
    "Content-Length": body.length,
    ETag: etag,
    "Cache-Control": cacheControl,
    ...varyHeader,
    ...(useGzip ? { "Content-Encoding": "gzip" } : {}),
  });
  ctx.res.end(body);
}

function sendJsonWithCors(
  res: ServerResponse,
  statusCode: number,
  data: unknown,
): void {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    ...CORS_HEADERS,
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

function sendHtmlWithCors(res: ServerResponse, html: string): void {
  const buf = Buffer.from(html, "utf8");
  res.writeHead(200, {
    ...CORS_HEADERS,
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": buf.length,
    "Cache-Control": "no-store",
    // Reply links open hub pages in new tabs, which must leave the sandbox to
    // keep the hub's origin for their posts.
    "Content-Security-Policy":
      "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox",
  });
  res.end(buf);
}

function serveOverlayAsset(ctx: ServerRouteContext, relPath: string): boolean {
  if (relPath === "overlay.js" && ctx.overlayBundle !== undefined) {
    sendCachedAsset({
      ctx,
      buf: Buffer.from(ctx.overlayBundle, "utf8"),
      contentType: "application/javascript; charset=utf-8",
    });
    return true;
  }
  const buf = readOverlayDistFile(relPath);
  if (!buf) {
    sendError(ctx.res, 404, "Overlay asset not found.");
    return true;
  }
  sendCachedAsset({
    ctx,
    buf,
    contentType: contentTypeForPath(relPath),
    manifestHash: getOverlayAssetHash(relPath),
  });
  return true;
}

function serveVendorAsset(ctx: ServerRouteContext, relPath: string): boolean {
  const buf = readUiVendorFile(relPath);
  if (!buf) {
    sendError(ctx.res, 404, "Vendor asset not found.");
    return true;
  }
  sendCachedAsset({
    ctx,
    buf,
    contentType: contentTypeForPath(relPath),
    manifestHash: getOverlayAssetHash(`vendor/${relPath}`),
  });
  return true;
}

function isCorsStaticOrComputePath(pathname: string): boolean {
  return (
    pathname.startsWith("/__pair/overlay/") ||
    pathname.startsWith("/__pair/vendor/") ||
    pathname === "/__pair/api/highlight-batch" ||
    pathname.startsWith("/__pair/reply/")
  );
}

async function handleHighlightRoutes(
  ctx: ServerRouteContext,
): Promise<boolean> {
  if (ctx.method !== "POST") return false;
  if (ctx.pathname === "/__pair/api/highlight-batch") {
    const raw = await readJsonBody(ctx.req);
    const input = HighlightBatchRequestSchema.parse(raw);
    const results = await ctx.highlighter.highlightBatch(input.items);
    sendJsonWithCors(ctx.res, 200, { results });
    return true;
  }
  return false;
}

const REPLY_MODULE_RE =
  /^\/__pair\/reply\/([^/]+)\/([^/]+)\/([^/]+)\/module\.js$/;
const REPLY_VIEW_RE = /^\/__pair\/reply\/([^/]+)\/([^/]+)\/([^/]+)$/;

function resolveReplyKind(
  requested: string | null,
  message: ThreadMessage,
): "html" | "tsx" {
  if (requested === "tsx" || requested === "html") return requested;
  return message.tsx ? "tsx" : "html";
}

async function serveTsxReplyView(options: {
  ctx: ServerRouteContext;
  targetId: string;
  threadId: string;
  message: ThreadMessage;
  theme: ReplyTheme;
  frameId: string;
}): Promise<void> {
  const { ctx, targetId, threadId, message, theme, frameId } = options;
  if (!message.tsx) {
    sendError(ctx.res, 404, "TSX reply content not found.");
    return;
  }
  const userKitCss = formatPageThemeCss(ctx.getConfig().theme);
  try {
    await ctx.tsxCompiler.compile(
      message.tsx,
      `reply:${targetId}:${threadId}:${message.id}`,
      { kind: "reply" },
    );
  } catch (error) {
    const errText = error instanceof Error ? error.message : String(error);
    const html = buildHtmlReplyShellHtml({
      html: `<section class="pk-callout" data-tone="danger"><pre class="pk-error-pre">${escapeHtml(errText)}</pre></section>`,
      theme,
      frameId,
      getAssetHash: getOverlayAssetHash,
      userKitCss,
    });
    sendHtmlWithCors(ctx.res, html);
    return;
  }
  const moduleUrl = `/__pair/reply/${encodeURIComponent(targetId)}/${encodeURIComponent(threadId)}/${encodeURIComponent(message.id)}/module.js`;
  const html = buildTsxReplyShellHtml({
    moduleUrl,
    vendorEntries: VENDOR_IMPORT_ENTRIES,
    theme,
    frameId,
    getAssetHash: getOverlayAssetHash,
    userKitCss,
  });
  sendHtmlWithCors(ctx.res, html);
}

async function handleReplyModule(
  ctx: ServerRouteContext,
  match: RegExpExecArray,
): Promise<void> {
  const targetId = decodeSegment(match[1] ?? "");
  const threadId = decodeSegment(match[2] ?? "");
  const messageId = decodeSegment(match[3] ?? "");
  const thread = ctx.store.getThread(targetId, threadId);
  const message = thread?.messages.find((item) => item.id === messageId);
  if (!message?.tsx) {
    sendError(ctx.res, 404, "TSX reply message not found.");
    return;
  }
  const code = await ctx.tsxCompiler.compileModule(
    message.tsx,
    `reply:${targetId}:${threadId}:${messageId}`,
    { kind: "reply" },
  );
  sendCachedAsset({
    ctx,
    buf: Buffer.from(code, "utf8"),
    contentType: "application/javascript; charset=utf-8",
  });
}

export async function serveReplyView(
  ctx: ServerRouteContext,
  params: { targetId: string; threadId: string; messageId: string },
): Promise<void> {
  const { targetId, threadId, messageId } = params;
  const thread = ctx.store.getThread(targetId, threadId);
  const message = thread?.messages.find((item) => item.id === messageId);
  if (!message) {
    sendError(ctx.res, 404, "Reply message not found.");
    return;
  }
  const kind = resolveReplyKind(ctx.url.searchParams.get("kind"), message);
  const theme = normalizeReplyTheme(ctx.url.searchParams.get("theme"));
  const frameId =
    ctx.url.searchParams.get("frameId") ?? `${threadId}:${messageId}:${kind}`;

  if (kind === "tsx") {
    await serveTsxReplyView({
      ctx,
      targetId,
      threadId,
      message,
      theme,
      frameId,
    });
    return;
  }
  if (!message.html) {
    sendError(ctx.res, 404, "HTML reply content not found.");
    return;
  }
  const externalized =
    externalizeInlineReplyMedia(ctx.store, targetId, message.html) ??
    message.html;
  sendHtmlWithCors(
    ctx.res,
    buildHtmlReplyShellHtml({
      html: enhanceServedReplyHtml(externalized, {
        store: ctx.store,
        targetId,
      }),
      theme,
      frameId,
      getAssetHash: getOverlayAssetHash,
      userKitCss: formatPageThemeCss(ctx.getConfig().theme),
    }),
  );
}

async function handleReplyView(
  ctx: ServerRouteContext,
  match: RegExpExecArray,
): Promise<void> {
  await serveReplyView(ctx, {
    targetId: decodeSegment(match[1] ?? ""),
    threadId: decodeSegment(match[2] ?? ""),
    messageId: decodeSegment(match[3] ?? ""),
  });
}

function handleStaticAssetGet(ctx: ServerRouteContext): boolean {
  if (ctx.method !== "GET") return false;
  if (ctx.pathname.startsWith("/__pair/overlay/")) {
    const relPath = decodeSegment(
      ctx.pathname.slice("/__pair/overlay/".length),
    );
    return serveOverlayAsset(ctx, relPath);
  }
  if (ctx.pathname.startsWith("/__pair/vendor/")) {
    const relPath = decodeSegment(ctx.pathname.slice("/__pair/vendor/".length));
    return serveVendorAsset(ctx, relPath);
  }
  return false;
}

async function handleReplyGet(ctx: ServerRouteContext): Promise<boolean> {
  if (ctx.method !== "GET") return false;
  const modMatch = REPLY_MODULE_RE.exec(ctx.pathname);
  if (modMatch) {
    await handleReplyModule(ctx, modMatch);
    return true;
  }
  const viewMatch = REPLY_VIEW_RE.exec(ctx.pathname);
  if (viewMatch) {
    await handleReplyView(ctx, viewMatch);
    return true;
  }
  return false;
}

export async function handleAssetAndComputeRoutes(
  ctx: ServerRouteContext,
): Promise<boolean> {
  if (
    (ctx.method === "GET" || ctx.method === "HEAD") &&
    ctx.pathname === "/favicon.ico"
  ) {
    ctx.res.writeHead(204, { "Cache-Control": "public, max-age=86400" });
    ctx.res.end();
    return true;
  }
  if (ctx.method === "OPTIONS" && isCorsStaticOrComputePath(ctx.pathname)) {
    ctx.res.writeHead(204, CORS_HEADERS);
    ctx.res.end();
    return true;
  }
  if (handleStaticAssetGet(ctx)) return true;
  if (await handleHighlightRoutes(ctx)) return true;
  return handleReplyGet(ctx);
}
