import { createReadStream, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { escapeHtml } from "@ryansaxe/pair-protocol/format";
import type { OverlayConfig } from "@ryansaxe/pair-protocol/overlay-types";
import { isEnoent } from "./fs-utils.ts";

export { escapeHtml };

export const DEFAULT_OVERLAY_SCRIPT_URL = "/__pair/overlay/overlay.js";
const DEFAULT_MAX_JSON_BYTES = 2 * 1024 * 1024;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const AUTOMATION_UA_RE = /HeadlessChrome|Playwright/i;

export class HttpError extends Error {
  readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.name = "HttpError";
    this.statusCode = statusCode;
  }
}

export function formatHostForUrl(host: string): string {
  if (host === "0.0.0.0") return "127.0.0.1";
  if (host === "::" || host === "[::]") return "[::1]";
  return host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
}

export function parsePositiveInt(raw: string | null): number | undefined {
  if (!raw || !/^\d+$/.test(raw)) return undefined;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

export function prefersJsonResponse(req: IncomingMessage): boolean {
  const accept = req.headers.accept ?? "";
  return accept.includes("application/json") && !accept.includes("text/html");
}

export function isBrowserPageGet(
  req: IncomingMessage,
  method: string,
  subPath?: string,
): boolean {
  return (
    (method === "GET" || method === "HEAD") &&
    (!subPath || subPath === "/") &&
    !prefersJsonResponse(req)
  );
}

export function stripQueryParam(search: string, name: string): string {
  const params = new URLSearchParams(search);
  params.delete(name);
  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

const INLINE_SAFE_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/avif",
  "video/mp4",
  "video/webm",
  "video/quicktime",
  "audio/mpeg",
  "audio/mp4",
  "audio/wav",
  "audio/ogg",
  "application/pdf",
  "text/plain",
]);

interface ByteRange {
  readonly start: number;
  readonly end: number;
}

function parseExplicitRange(
  rawStart: string,
  rawEnd: string,
  size: number,
): ByteRange | "invalid" {
  const start = Number(rawStart);
  const end = rawEnd === "" ? size - 1 : Math.min(size - 1, Number(rawEnd));
  const ok =
    Number.isSafeInteger(start) &&
    Number.isSafeInteger(end) &&
    start >= 0 &&
    start < size &&
    end >= start;
  return ok ? { start, end } : "invalid";
}

function parseSuffixRange(rawEnd: string, size: number): ByteRange | "invalid" {
  const suffix = Number(rawEnd);
  return Number.isSafeInteger(suffix) && suffix > 0
    ? { start: Math.max(0, size - suffix), end: size - 1 }
    : "invalid";
}

function parseSingleByteRange(
  rangeHeader: string | undefined,
  size: number,
): ByteRange | "invalid" | null {
  if (!rangeHeader) return null;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match || size === 0) return "invalid";
  const [, rawStart = "", rawEnd = ""] = match;
  if (!rawStart && !rawEnd) return "invalid";
  return rawStart
    ? parseExplicitRange(rawStart, rawEnd, size)
    : parseSuffixRange(rawEnd, size);
}

function streamFileRange(
  res: ServerResponse,
  absPath: string,
  range?: ByteRange,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const stream = range
      ? createReadStream(absPath, { start: range.start, end: range.end })
      : createReadStream(absPath);
    stream.on("end", resolve);
    stream.on("error", reject);
    stream.pipe(res);
  });
}

function statContainedFileSize(absPath: string): number | null {
  try {
    return statSync(absPath).size;
  } catch (error) {
    if (isEnoent(error)) return null;
    throw error;
  }
}

function writeFileRangeResponse(opts: {
  readonly res: ServerResponse;
  readonly absPath: string;
  readonly size: number;
  readonly isHead: boolean;
  readonly rangeHeader: string | undefined;
  readonly baseHeaders: Readonly<Record<string, string | number>>;
}): Promise<void> {
  const { res, absPath, size, isHead, rangeHeader, baseHeaders } = opts;
  const parsed = parseSingleByteRange(rangeHeader, size);
  if (parsed === "invalid") {
    res.writeHead(416, {
      ...baseHeaders,
      "Content-Range": `bytes */${size}`,
      "Content-Length": 0,
    });
    res.end();
    return Promise.resolve();
  }
  if (parsed) {
    res.writeHead(206, {
      ...baseHeaders,
      "Content-Range": `bytes ${parsed.start}-${parsed.end}/${size}`,
      "Content-Length": parsed.end - parsed.start + 1,
    });
    if (isHead) {
      res.end();
      return Promise.resolve();
    }
    return streamFileRange(res, absPath, parsed);
  }
  res.writeHead(200, { ...baseHeaders, "Content-Length": size });
  if (isHead) {
    res.end();
    return Promise.resolve();
  }
  return streamFileRange(res, absPath);
}

export function sendContainedFile(
  res: ServerResponse,
  options: {
    readonly req?: IncomingMessage;
    readonly rootDir: string;
    readonly relPath: string;
    readonly mimeType: string;
    readonly fileName: string;
    readonly cors?: boolean;
  },
): Promise<void> {
  const absPath = path.resolve(options.rootDir, options.relPath);
  if (!absPath.startsWith(`${path.resolve(options.rootDir)}${path.sep}`)) {
    sendError(res, 403, "Invalid attachment path.");
    return Promise.resolve();
  }
  const size = statContainedFileSize(absPath);
  if (size === null) {
    sendError(res, 404, "Attachment file missing.");
    return Promise.resolve();
  }
  const baseType = options.mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  const safeName = options.fileName.replace(/["\\\r\n]/g, "_");
  const mode = INLINE_SAFE_MIME_TYPES.has(baseType) ? "inline" : "attachment";
  const baseHeaders: Record<string, string | number> = {
    ...(options.cors ? { "Access-Control-Allow-Origin": "*" } : {}),
    "Content-Type": options.mimeType,
    "Accept-Ranges": "bytes",
    "Content-Disposition": `${mode}; filename="${safeName}"`,
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Cache-Control": "private, max-age=3600",
  };
  return writeFileRangeResponse({
    res,
    absPath,
    size,
    isHead: options.req?.method === "HEAD",
    rangeHeader:
      typeof options.req?.headers.range === "string"
        ? options.req.headers.range
        : undefined,
    baseHeaders,
  });
}

export function escapeJsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replaceAll("<", "\\u003c")
    .replace(/<\/(script)/gi, "<\\/$1");
}

export const SUBRESOURCE_RETRY_JS = `(function(){if(window.__pairRetryInstalled)return;window.__pairRetryInstalled=true;var delays=[250,500,900,1400,2000];window.addEventListener("error",function(e){var el=e&&e.target;if(!el||!el.tagName)return;var tag=el.tagName.toUpperCase();var attr=tag==="SCRIPT"?"src":tag==="LINK"&&el.rel==="stylesheet"?"href":"";if(!attr)return;var cur=el.getAttribute(attr)||"";if(cur.indexOf("/__pair/")===-1)return;var n=Number(el.getAttribute("data-pair-retry")||0);if(n>=delays.length)return;var base=el.getAttribute("data-pair-base")||cur;var sep=base.indexOf("?")>=0?"&":"?";var nextUrl=base+sep+"retry="+(n+1);setTimeout(function(){var copy=document.createElement(el.tagName);for(var i=0;i<el.attributes.length;i++){var a=el.attributes[i];if(a.name!==attr&&a.name!=="data-pair-retry"&&a.name!=="data-pair-base")copy.setAttribute(a.name,a.value);}copy.setAttribute("data-pair-base",base);copy.setAttribute("data-pair-retry",String(n+1));copy.setAttribute(attr,nextUrl);el.replaceWith(copy);},delays[n]);},true);})();`;

const OVERLAY_EARLY_GUARD_JS = `${SUBRESOURCE_RETRY_JS}(function(){if(window.pairOverlayGuard)return;var g={hostId:"__pair_overlay_host__",shieldActive:false,onEscape:null};window.pairOverlayGuard=g;function h(){return document.getElementById(g.hostId);}function inH(e){var el=h();return Boolean(el&&(e.composedPath?e.composedPath().indexOf(el)!==-1:el.contains(e.target)));}window.addEventListener("focusout",function(e){var el=h();var n=e.relatedTarget;if(el&&(n===el||(n instanceof Node&&el.contains(n))))e.stopImmediatePropagation();},true);window.addEventListener("keydown",function(e){if(e.key==="Escape"&&g.onEscape&&g.onEscape()){e.preventDefault();e.stopPropagation();e.stopImmediatePropagation();}},true);["pointerdown","pointerup","pointermove","mousedown","mouseup","click","touchstart","touchend","touchmove","contextmenu"].forEach(function(t){window.addEventListener(t,function(e){if(!g.shieldActive||inH(e))return;if(e.cancelable)e.preventDefault();e.stopPropagation();e.stopImmediatePropagation();},t==="touchstart"||t==="touchmove"?{capture:true,passive:false}:true);});})();`;

function formatOverlayScriptTag(options: {
  scriptUrl: string;
  targetId: string;
  revision?: number;
  module?: boolean;
}): string {
  const attrs: string[] = [];
  if (options.module) attrs.push(`type="module"`);
  attrs.push(
    `src="${escapeHtml(options.scriptUrl)}"`,
    `data-pair-overlay="1"`,
    `data-pair-target-id="${escapeHtml(options.targetId)}"`,
  );
  if (options.revision !== undefined) {
    attrs.push(`data-pair-revision="${options.revision}"`);
  }
  return `<script ${attrs.join(" ")}></script>`;
}

export function buildOverlayInjectionHtml(
  config: OverlayConfig,
  options?: {
    readonly scriptUrl?: string;
    readonly overlayPrefs?: OverlayConfig["overlayPrefs"];
  },
): string {
  const scriptUrl = options?.scriptUrl ?? DEFAULT_OVERLAY_SCRIPT_URL;
  const resolvedConfig = config.overlayPrefs
    ? config
    : { ...config, overlayPrefs: options?.overlayPrefs ?? {} };
  return [
    `<script id="__pair_config__" type="application/json">${escapeJsonForScript(resolvedConfig)}</script>`,
    `<script>window.__PAIR_OVERLAY_CONFIG__=JSON.parse(document.getElementById("__pair_config__").textContent);${OVERLAY_EARLY_GUARD_JS}</script>`,
    formatOverlayScriptTag({
      scriptUrl,
      targetId: config.artifactId,
      revision: config.revision,
      module: true,
    }),
  ].join("\n");
}

export function sendJson(
  res: ServerResponse,
  statusCode: number,
  data: unknown,
): void {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

export function sendHtml(
  res: ServerResponse,
  statusCode: number,
  html: string,
): void {
  const buf = Buffer.from(html, "utf8");
  res.writeHead(statusCode, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": buf.length,
    "Cache-Control": "no-store",
  });
  res.end(buf);
}

export function sendError(
  res: ServerResponse,
  statusCode: number,
  message: string,
): void {
  sendJson(res, statusCode, { error: message });
}

export function sendRedirect(
  res: ServerResponse,
  location: string,
  status = 302,
): void {
  res.writeHead(status, {
    Location: location,
    "Cache-Control": "no-store",
  });
  res.end();
}

/** Unified bounded stream-to-Buffer reader shared by JSON bodies, uploads, and proxy. */
export function readStreamBuffer(
  stream: IncomingMessage,
  options?: {
    readonly maxBytes?: number;
    readonly onTooLarge?: () => Error;
    readonly abortMessage?: string;
  },
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const fail = (err: Error): void => {
      if (settled) return;
      settled = true;
      stream.pause();
      stream.removeListener("data", onData);
      stream.removeListener("end", onEnd);
      stream.removeListener("error", onErr);
      stream.removeListener("aborted", onAborted);
      reject(err);
    };
    const onData = (chunk: Buffer | string): void => {
      if (settled) return;
      const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      total += buf.length;
      if (options?.maxBytes !== undefined && total > options.maxBytes) {
        fail(
          options.onTooLarge?.() ??
            new HttpError(413, "Request body too large."),
        );
        return;
      }
      chunks.push(buf);
    };
    const onEnd = (): void => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks, total));
    };
    const onErr = (err: Error): void => fail(err);
    const onAborted = (): void =>
      fail(new Error(options?.abortMessage ?? "Request stream aborted."));

    stream.on("data", onData);
    stream.on("end", onEnd);
    stream.on("error", onErr);
    if (options?.abortMessage) stream.on("aborted", onAborted);
  });
}

export async function readJsonBody(
  req: IncomingMessage,
  maxBytes: number = DEFAULT_MAX_JSON_BYTES,
): Promise<unknown> {
  const buf = await readStreamBuffer(req, {
    maxBytes,
    onTooLarge: () => new HttpError(413, "JSON request body too large."),
  });
  const text = buf.toString("utf8").trim();
  if (text.length === 0) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, "Invalid JSON request body.");
  }
}

type CsrfResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string };

function isOriginPortAllowed(url: URL, port: number): boolean {
  const defaultPort = url.protocol === "https:" ? 443 : 80;
  const effPort = url.port ? Number(url.port) : defaultPort;
  if (effPort === port) return true;
  return (
    !LOOPBACK_HOSTS.has(url.hostname.toLowerCase()) && url.port.length === 0
  );
}

function validateOriginHeader(
  originHeader: string | undefined,
  port: number,
  allowedHosts: ReadonlySet<string>,
): CsrfResult {
  if (!originHeader?.trim()) return { ok: true };
  let parsed: URL;
  try {
    parsed = new URL(originHeader);
  } catch {
    return { ok: false, reason: "Invalid Origin header." };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, reason: "Disallowed Origin protocol." };
  }
  if (!allowedHosts.has(parsed.hostname.toLowerCase())) {
    return { ok: false, reason: "Cross-origin request rejected." };
  }
  return isOriginPortAllowed(parsed, port)
    ? { ok: true }
    : { ok: false, reason: "Cross-origin port rejected." };
}

export function validateCsrf(options: {
  readonly req: IncomingMessage;
  readonly port: number;
  readonly allowedHosts: ReadonlySet<string>;
}): CsrfResult {
  const { req, port, allowedHosts } = options;
  const fetchSite = req.headers["sec-fetch-site"];
  if (
    typeof fetchSite === "string" &&
    fetchSite.toLowerCase() === "cross-site"
  ) {
    return { ok: false, reason: "Cross-site request rejected." };
  }
  const hostHeader = req.headers.host?.trim();
  if (hostHeader) {
    let hostname: string | null = null;
    try {
      hostname = new URL(`http://${hostHeader}`).hostname.toLowerCase();
    } catch {
      hostname = null;
    }
    if (!hostname || !allowedHosts.has(hostname)) {
      return { ok: false, reason: "Disallowed Host header." };
    }
  }
  return validateOriginHeader(req.headers.origin, port, allowedHosts);
}

function headerHasValue(
  header: string | string[] | undefined,
  expected: string,
): boolean {
  if (typeof header === "string") return header.trim() === expected;
  return (
    Array.isArray(header) && header.some((item) => item.trim() === expected)
  );
}

export function isExplicitPreviewRequest(
  req: IncomingMessage,
  url: URL,
): boolean {
  if (headerHasValue(req.headers["x-pair-preview"], "1")) return true;
  if (
    url.searchParams.get("pair_preview") === "1" ||
    url.searchParams.get("__pair_preview") === "1"
  ) {
    return true;
  }
  const referer =
    typeof req.headers.referer === "string" ? req.headers.referer : undefined;
  if (!referer) return false;
  try {
    const p = new URL(referer).searchParams;
    return p.get("pair_preview") === "1" || p.get("__pair_preview") === "1";
  } catch {
    return false;
  }
}

export function isPreviewOrAutomationRequest(
  req: IncomingMessage,
  url: URL,
): boolean {
  if (isExplicitPreviewRequest(req, url)) return true;
  const ua = req.headers["user-agent"];
  return AUTOMATION_UA_RE.test(Array.isArray(ua) ? ua.join(" ") : (ua ?? ""));
}
