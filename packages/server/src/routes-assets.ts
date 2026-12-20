import path from "node:path";
import type { ServerResponse } from "node:http";
import { readOverlayDistFile } from "@ryansaxe/pair-overlay";
import type { ThreadMessage } from "@ryansaxe/pair-protocol";
import { readUiVendorFile } from "@ryansaxe/pair-ui/vendor";
import {
  HighlightBatchRequestSchema,
  HighlightDiffRequestSchema,
  HighlightRequestSchema,
} from "./compiler/highlight.ts";
import {
  buildHtmlReplyShellHtml,
  buildTsxReplyShellHtml,
  normalizeReplyTheme,
} from "./compiler/reply-render.ts";
import type { ReplyTheme } from "./compiler/reply-render.ts";
import { VENDOR_IMPORT_ENTRIES } from "./compiler/tsx.ts";
import { formatPageThemeCss } from "./html.ts";
import { escapeHtml, readJsonBody, sendError } from "./http-utils.ts";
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

function sendBufferWithCors(
  res: ServerResponse,
  buf: Buffer,
  contentType: string,
): void {
  res.writeHead(200, {
    ...CORS_HEADERS,
    "Content-Type": contentType,
    "Content-Length": buf.length,
    "Cache-Control": "no-cache",
  });
  res.end(buf);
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
    sendBufferWithCors(
      ctx.res,
      Buffer.from(ctx.overlayBundle, "utf8"),
      "application/javascript; charset=utf-8",
    );
    return true;
  }
  const buf = readOverlayDistFile(relPath);
  if (!buf) {
    sendError(ctx.res, 404, "Overlay asset not found.");
    return true;
  }
  sendBufferWithCors(ctx.res, buf, contentTypeForPath(relPath));
  return true;
}

function serveVendorAsset(ctx: ServerRouteContext, relPath: string): boolean {
  const buf = readUiVendorFile(relPath);
  if (!buf) {
    sendError(ctx.res, 404, "Vendor asset not found.");
    return true;
  }
  sendBufferWithCors(ctx.res, buf, contentTypeForPath(relPath));
  return true;
}

function isCorsStaticOrComputePath(pathname: string): boolean {
  return (
    pathname === "/assets/overlay.js" ||
    pathname.startsWith("/__pair/overlay/") ||
    pathname.startsWith("/__pair/vendor/") ||
    pathname === "/__pair/highlight" ||
    pathname === "/__pair/highlight-diff" ||
    pathname === "/__pair/api/highlight-batch" ||
    pathname.startsWith("/__pair/reply/")
  );
}

async function handleHighlightRoutes(
  ctx: ServerRouteContext,
): Promise<boolean> {
  if (ctx.method !== "POST") return false;
  if (ctx.pathname === "/__pair/highlight") {
    const raw = await readJsonBody(ctx.req);
    const input = HighlightRequestSchema.parse(raw);
    const result = await ctx.highlighter.highlight(input);
    sendJsonWithCors(ctx.res, 200, result);
    return true;
  }
  if (ctx.pathname === "/__pair/api/highlight-batch") {
    const raw = await readJsonBody(ctx.req);
    const input = HighlightBatchRequestSchema.parse(raw);
    const results = await ctx.highlighter.highlightBatch(input.items);
    sendJsonWithCors(ctx.res, 200, { results });
    return true;
  }
  if (ctx.pathname === "/__pair/highlight-diff") {
    const raw = await readJsonBody(ctx.req);
    const input = HighlightDiffRequestSchema.parse(raw);
    const result = await ctx.highlighter.highlightDiff(input);
    sendJsonWithCors(ctx.res, 200, result);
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
  sendBufferWithCors(
    ctx.res,
    Buffer.from(code, "utf8"),
    "application/javascript; charset=utf-8",
  );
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
  sendHtmlWithCors(
    ctx.res,
    buildHtmlReplyShellHtml({
      html: message.html,
      theme,
      frameId,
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
  if (ctx.pathname === "/assets/overlay.js") {
    return serveOverlayAsset(ctx, "overlay.js");
  }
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
