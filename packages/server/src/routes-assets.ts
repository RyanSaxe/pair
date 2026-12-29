import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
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
import { compileTailwindCss } from "./compiler/tailwind.ts";
import { VENDOR_IMPORT_ENTRIES } from "./compiler/tsx.ts";
import { formatPageThemeCss } from "./document-shell.ts";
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

const GZIP_MIN_BYTES = 2048;

interface CachedAssetEncoding {
  hash?: string;
  gzip?: Buffer;
}

const assetEncodingCache = new WeakMap<Buffer, CachedAssetEncoding>();

function getAssetEncoding(buf: Buffer): CachedAssetEncoding {
  let entry = assetEncodingCache.get(buf);
  if (!entry) {
    entry = {};
    assetEncodingCache.set(buf, entry);
  }
  return entry;
}

function contentTypeForPath(relPath: string): string {
  return (
    MIME_BY_EXT[path.extname(relPath).toLowerCase()] ??
    "application/octet-stream"
  );
}

function acceptsGzip(header: string | string[] | undefined): boolean {
  const raw = Array.isArray(header) ? header.join(",") : header;
  return Boolean(
    raw && /\bgzip\b/i.test(raw) && !/\bgzip\s*;\s*q=0(?:\.0+)?\b/i.test(raw),
  );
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

function sendCachedBuffer(options: {
  readonly req: IncomingMessage;
  readonly res: ServerResponse;
  readonly url: URL;
  readonly buf: Buffer;
  readonly contentType: string;
  readonly manifestHash?: string;
}): void {
  const { req, res, url, buf, contentType, manifestHash } = options;
  const enc = getAssetEncoding(buf);
  const assetHash =
    manifestHash ??
    (enc.hash ??= createHash("sha256").update(buf).digest("hex").slice(0, 8));
  const etag = `W/"${assetHash}"`;
  const isImmutable = url.searchParams.get("v") === assetHash;
  const cacheControl = isImmutable
    ? "public, max-age=31536000, immutable"
    : "no-cache";
  const compressible = buf.length > GZIP_MIN_BYTES;
  const varyHeader = compressible ? { Vary: "Accept-Encoding" } : {};

  if (matchesIfNoneMatch(req.headers["if-none-match"], etag)) {
    res.writeHead(304, {
      ...CORS_HEADERS,
      ETag: etag,
      "Cache-Control": cacheControl,
      ...varyHeader,
    });
    res.end();
    return;
  }

  const useGzip = compressible && acceptsGzip(req.headers["accept-encoding"]);
  const body = useGzip ? (enc.gzip ??= gzipSync(buf)) : buf;
  res.writeHead(200, {
    ...CORS_HEADERS,
    "Content-Type": contentType,
    "Content-Length": body.length,
    ETag: etag,
    "Cache-Control": cacheControl,
    ...varyHeader,
    ...(useGzip ? { "Content-Encoding": "gzip" } : {}),
  });
  res.end(body);
}

export interface StaticAssetHandlerOptions {
  readonly dir?: string;
  readonly manifestFile?: string;
  readonly urlPrefix: string;
  readonly allowedFiles?: ReadonlySet<string>;
  readonly notFoundMessage?: string;
  readonly readAsset?: (relPath: string) => Buffer | null;
  readonly getAssetHash?: (relPath: string) => string | undefined;
}

export interface StaticAssetHandler {
  readonly getManifest: () => Readonly<Record<string, string>>;
  readonly getHash: (relPath: string) => string | undefined;
  readonly handle: (ctx: {
    readonly req: IncomingMessage;
    readonly res: ServerResponse;
    readonly url: URL;
    readonly pathname: string;
    readonly method: string;
  }) => boolean;
}

function readContainedAsset(rootDir: string, relPath: string): Buffer | null {
  if (!relPath || relPath.includes("\0")) return null;
  const abs = path.resolve(rootDir, relPath);
  if (!abs.startsWith(`${path.resolve(rootDir)}${path.sep}`)) return null;
  try {
    return readFileSync(abs);
  } catch {
    return null;
  }
}

function loadManifestRecord(
  rootDir: string,
  manifestFile: string,
): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(
      readFileSync(path.join(rootDir, manifestFile), "utf8"),
    );
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "string") out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * Generic static asset handler with in-memory buffer + gzip cache, ETag/304,
 * immutable `?v=<hash>` caching, and optional manifest support.
 */
export function createStaticAssetHandler(
  options: StaticAssetHandlerOptions,
): StaticAssetHandler {
  const prefix = options.urlPrefix.endsWith("/")
    ? options.urlPrefix
    : `${options.urlPrefix}/`;
  const fileCache = new Map<string, Buffer>();
  let manifestCache: Record<string, string> | null = null;

  const getManifest = (): Readonly<Record<string, string>> => {
    if (!options.dir || !options.manifestFile) return {};
    manifestCache ??= loadManifestRecord(options.dir, options.manifestFile);
    return manifestCache;
  };

  const getHash = (relPath: string): string | undefined =>
    options.getAssetHash?.(relPath) ?? getManifest()[relPath];

  const readFile = (relPath: string): Buffer | null => {
    if (options.allowedFiles && !options.allowedFiles.has(relPath)) return null;
    if (options.readAsset) return options.readAsset(relPath);
    const cached = fileCache.get(relPath);
    if (cached) return cached;
    const loaded = options.dir
      ? readContainedAsset(options.dir, relPath)
      : null;
    if (loaded) fileCache.set(relPath, loaded);
    return loaded;
  };

  return {
    getManifest,
    getHash,
    handle(ctx): boolean {
      if (ctx.method !== "GET" || !ctx.pathname.startsWith(prefix)) {
        return false;
      }
      const relPath = decodeSegment(ctx.pathname.slice(prefix.length));
      const buf = readFile(relPath);
      if (!buf) {
        sendError(ctx.res, 404, options.notFoundMessage ?? "Asset not found.");
        return true;
      }
      sendCachedBuffer({
        req: ctx.req,
        res: ctx.res,
        url: ctx.url,
        buf,
        contentType: contentTypeForPath(relPath),
        manifestHash: getHash(relPath),
      });
      return true;
    },
  };
}

const overlayAssets = createStaticAssetHandler({
  urlPrefix: "/__pair/overlay/",
  notFoundMessage: "Overlay asset not found.",
  readAsset: readOverlayDistFile,
  getAssetHash: getOverlayAssetHash,
});

const vendorAssets = createStaticAssetHandler({
  urlPrefix: "/__pair/vendor/",
  notFoundMessage: "Vendor asset not found.",
  readAsset: readUiVendorFile,
  getAssetHash: (relPath) => getOverlayAssetHash(`vendor/${relPath}`),
});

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
    "Content-Security-Policy":
      "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox",
  });
  res.end(buf);
}

const REPLY_MODULE_RE =
  /^\/__pair\/reply\/([^/]+)\/([^/]+)\/([^/]+)\/module\.js$/;
const REPLY_VIEW_RE = /^\/__pair\/reply\/([^/]+)\/([^/]+)\/([^/]+)$/;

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
    sendHtmlWithCors(
      ctx.res,
      buildHtmlReplyShellHtml({
        html: `<section class="pk-callout" data-tone="danger"><pre class="pk-error-pre">${escapeHtml(errText)}</pre></section>`,
        theme,
        frameId,
        getAssetHash: getOverlayAssetHash,
        userKitCss,
      }),
    );
    return;
  }
  const moduleUrl = `/__pair/reply/${encodeURIComponent(targetId)}/${encodeURIComponent(threadId)}/${encodeURIComponent(message.id)}/module.js`;
  const tailwindCss = await compileTailwindCss(message.tsx);
  sendHtmlWithCors(
    ctx.res,
    buildTsxReplyShellHtml({
      moduleUrl,
      vendorEntries: VENDOR_IMPORT_ENTRIES,
      theme,
      frameId,
      getAssetHash: getOverlayAssetHash,
      userKitCss,
      tailwindCss,
    }),
  );
}

function resolveReplyKind(
  requested: string | null,
  hasTsx: boolean,
): "html" | "tsx" {
  if (requested === "tsx" || requested === "html") return requested;
  return hasTsx ? "tsx" : "html";
}

function lookupReplyMessage(
  ctx: ServerRouteContext,
  match: RegExpExecArray,
): {
  readonly targetId: string;
  readonly threadId: string;
  readonly messageId: string;
  readonly message: ThreadMessage | undefined;
} {
  const targetId = decodeSegment(match[1] ?? "");
  const threadId = decodeSegment(match[2] ?? "");
  const messageId = decodeSegment(match[3] ?? "");
  const message = ctx.store
    .getThread(targetId, threadId)
    ?.messages.find((item) => item.id === messageId);
  return { targetId, threadId, messageId, message };
}

async function handleReplyModule(
  ctx: ServerRouteContext,
  match: RegExpExecArray,
): Promise<boolean> {
  const { targetId, threadId, messageId, message } = lookupReplyMessage(
    ctx,
    match,
  );
  if (!message?.tsx) {
    sendError(ctx.res, 404, "TSX reply message not found.");
    return true;
  }
  const code = await ctx.tsxCompiler.compileModule(
    message.tsx,
    `reply:${targetId}:${threadId}:${messageId}`,
    { kind: "reply" },
  );
  sendCachedBuffer({
    req: ctx.req,
    res: ctx.res,
    url: ctx.url,
    buf: Buffer.from(code, "utf8"),
    contentType: "application/javascript; charset=utf-8",
  });
  return true;
}

async function handleReplyView(
  ctx: ServerRouteContext,
  match: RegExpExecArray,
): Promise<boolean> {
  const { targetId, threadId, messageId, message } = lookupReplyMessage(
    ctx,
    match,
  );
  if (!message) {
    sendError(ctx.res, 404, "Reply message not found.");
    return true;
  }
  const kind = resolveReplyKind(
    ctx.url.searchParams.get("kind"),
    Boolean(message.tsx),
  );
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
    return true;
  }
  if (!message.html) {
    sendError(ctx.res, 404, "HTML reply content not found.");
    return true;
  }
  const externalized =
    externalizeInlineReplyMedia(ctx.store, targetId, message.html) ??
    message.html;
  const html = enhanceServedReplyHtml(externalized, {
    store: ctx.store,
    targetId,
  });
  const tailwindCss = await compileTailwindCss(html);
  sendHtmlWithCors(
    ctx.res,
    buildHtmlReplyShellHtml({
      html,
      theme,
      frameId,
      getAssetHash: getOverlayAssetHash,
      userKitCss: formatPageThemeCss(ctx.getConfig().theme),
      tailwindCss,
    }),
  );
  return true;
}

function handleReplyRoute(ctx: ServerRouteContext): Promise<boolean> {
  if (ctx.method !== "GET") return Promise.resolve(false);
  const modMatch = REPLY_MODULE_RE.exec(ctx.pathname);
  if (modMatch) return handleReplyModule(ctx, modMatch);
  const viewMatch = REPLY_VIEW_RE.exec(ctx.pathname);
  return viewMatch ? handleReplyView(ctx, viewMatch) : Promise.resolve(false);
}

function isCorsAssetPath(pathname: string): boolean {
  return (
    pathname.startsWith("/__pair/overlay/") ||
    pathname.startsWith("/__pair/vendor/") ||
    pathname === "/__pair/api/highlight-batch" ||
    pathname.startsWith("/__pair/reply/")
  );
}

function handleDirectAssetShortcuts(ctx: ServerRouteContext): boolean {
  if (
    (ctx.method === "GET" || ctx.method === "HEAD") &&
    ctx.pathname === "/favicon.ico"
  ) {
    ctx.res.writeHead(204, { "Cache-Control": "public, max-age=86400" });
    ctx.res.end();
    return true;
  }
  if (ctx.method === "OPTIONS" && isCorsAssetPath(ctx.pathname)) {
    ctx.res.writeHead(204, CORS_HEADERS);
    ctx.res.end();
    return true;
  }
  if (
    ctx.method === "GET" &&
    ctx.pathname === "/__pair/overlay/overlay.js" &&
    ctx.overlayBundle !== undefined
  ) {
    sendCachedBuffer({
      req: ctx.req,
      res: ctx.res,
      url: ctx.url,
      buf: Buffer.from(ctx.overlayBundle, "utf8"),
      contentType: "application/javascript; charset=utf-8",
    });
    return true;
  }
  return overlayAssets.handle(ctx) || vendorAssets.handle(ctx);
}

export async function handleAssetAndComputeRoutes(
  ctx: ServerRouteContext,
): Promise<boolean> {
  if (handleDirectAssetShortcuts(ctx)) return true;
  if (ctx.method === "POST" && ctx.pathname === "/__pair/api/highlight-batch") {
    const input = HighlightBatchRequestSchema.parse(
      await readJsonBody(ctx.req),
    );
    sendJsonWithCors(ctx.res, 200, {
      results: await ctx.highlighter.highlightBatch(input.items),
    });
    return true;
  }
  return handleReplyRoute(ctx);
}
