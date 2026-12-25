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

const INLINE_SAFE_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/avif",
  "application/pdf",
  "text/plain",
]);

function uploadContentDisposition(mimeType: string, fileName: string): string {
  const baseType = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  const safeName = fileName.replace(/["\\\r\n]/g, "_");
  const mode = INLINE_SAFE_MIME_TYPES.has(baseType) ? "inline" : "attachment";
  return `${mode}; filename="${safeName}"`;
}

export function sendContainedFile(
  res: ServerResponse,
  options: {
    readonly rootDir: string;
    readonly relPath: string;
    readonly mimeType: string;
    readonly fileName: string;
    readonly cors?: boolean;
  },
): Promise<void> {
  const absPath = path.resolve(options.rootDir, options.relPath);
  const prefix = `${path.resolve(options.rootDir)}${path.sep}`;
  if (!absPath.startsWith(prefix)) {
    sendError(res, 403, "Invalid attachment path.");
    return Promise.resolve();
  }
  let size: number;
  try {
    size = statSync(absPath).size;
  } catch (error) {
    if (isEnoent(error)) {
      sendError(res, 404, "Attachment file missing.");
      return Promise.resolve();
    }
    throw error;
  }
  res.writeHead(200, {
    ...(options.cors ? { "Access-Control-Allow-Origin": "*" } : {}),
    "Content-Type": options.mimeType,
    "Content-Length": size,
    "Content-Disposition": uploadContentDisposition(
      options.mimeType,
      options.fileName,
    ),
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Cache-Control": "private, max-age=3600",
  });
  return new Promise((resolve, reject) => {
    const stream = createReadStream(absPath);
    stream.on("end", resolve);
    stream.on("error", reject);
    stream.pipe(res);
  });
}

export function escapeJsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replaceAll("<", "\\u003c")
    .replace(/<\/(script)/gi, "<\\/$1");
}

export interface HtmlDocumentOptions {
  readonly htmlAttrs?: string;
  readonly viewport?: string;
  readonly title?: string;
  readonly head?: readonly (string | undefined)[];
  readonly body: readonly (string | undefined)[];
}

export function renderHtmlDocument(options: HtmlDocumentOptions): string {
  const attrs = options.htmlAttrs?.trim() ? ` ${options.htmlAttrs.trim()}` : "";
  const viewport = options.viewport ?? "width=device-width, initial-scale=1";
  const headLines = [
    `<meta charset="utf-8" />`,
    `<meta name="viewport" content="${viewport}" />`,
    options.title === undefined
      ? undefined
      : `<title>${escapeHtml(options.title)}</title>`,
    ...(options.head ?? []),
  ].filter((part): part is string => Boolean(part && part.length > 0));
  const bodyLines = options.body.filter((part): part is string =>
    Boolean(part && part.length > 0),
  );
  return `<!doctype html>
<html lang="en"${attrs}>
<head>
${headLines.join("\n")}
</head>
<body>
${bodyLines.join("\n")}
</body>
</html>`;
}

export const SUBRESOURCE_RETRY_JS = `(function(){if(window.__pairRetryInstalled)return;window.__pairRetryInstalled=true;var delays=[250,500,900,1400,2000];window.addEventListener("error",function(e){var el=e&&e.target;if(!el||!el.tagName)return;var tag=el.tagName.toUpperCase();var attr=tag==="SCRIPT"?"src":tag==="LINK"&&el.rel==="stylesheet"?"href":"";if(!attr)return;var cur=el.getAttribute(attr)||"";if(cur.indexOf("/__pair/")===-1)return;var n=Number(el.getAttribute("data-pair-retry")||0);if(n>=delays.length)return;var base=el.getAttribute("data-pair-base")||cur;var sep=base.indexOf("?")>=0?"&":"?";var nextUrl=base+sep+"retry="+(n+1);setTimeout(function(){var copy=document.createElement(el.tagName);for(var i=0;i<el.attributes.length;i++){var a=el.attributes[i];if(a.name!==attr&&a.name!=="data-pair-retry"&&a.name!=="data-pair-base")copy.setAttribute(a.name,a.value);}copy.setAttribute("data-pair-base",base);copy.setAttribute("data-pair-retry",String(n+1));copy.setAttribute(attr,nextUrl);el.replaceWith(copy);},delays[n]);},true);})();`;

const NAV_PENDING_BAR_JS = `(function(){try{var t=Number(sessionStorage.getItem("pair:nav-pending-ts"));if(t>0&&Date.now()-t<8000){document.documentElement.dataset.pairNavLoading="1";if(!document.getElementById("__pair_nav_bar__")){var s=document.createElement("style");s.id="__pair_nav_bar__";s.textContent='html[data-pair-nav-loading="1"]::before{content:"";position:fixed;top:0;left:0;right:0;height:2.5px;z-index:2147483647;pointer-events:none;background:linear-gradient(90deg,transparent,var(--accent,#2563eb) 40%,transparent);background-size:200% 100%;animation:__pair_nav_sweep 1.1s ease-in-out infinite}@keyframes __pair_nav_sweep{0%{background-position:200% 0}100%{background-position:-200% 0}}@media(prefers-reduced-motion:reduce){html[data-pair-nav-loading="1"]::before{animation:none;background:var(--accent,#2563eb)}}';(document.head||document.documentElement).appendChild(s);}}}catch(_){}})();`;

export const OVERLAY_EARLY_GUARD_JS = `${SUBRESOURCE_RETRY_JS}${NAV_PENDING_BAR_JS}(function(){if(window.pairOverlayGuard)return;var g={hostId:"__pair_overlay_host__",shieldActive:false,onEscape:null};window.pairOverlayGuard=g;function h(){return document.getElementById(g.hostId);}function inH(e){var el=h();return Boolean(el&&(e.composedPath?e.composedPath().indexOf(el)!==-1:el.contains(e.target)));}window.addEventListener("focusout",function(e){var el=h();var n=e.relatedTarget;if(el&&(n===el||(n instanceof Node&&el.contains(n))))e.stopImmediatePropagation();},true);window.addEventListener("keydown",function(e){if(e.key==="Escape"&&g.onEscape&&g.onEscape()){e.preventDefault();e.stopPropagation();e.stopImmediatePropagation();}},true);["pointerdown","pointerup","pointermove","mousedown","mouseup","click","touchstart","touchend","touchmove","contextmenu"].forEach(function(t){window.addEventListener(t,function(e){if(!g.shieldActive||inH(e))return;if(e.cancelable)e.preventDefault();e.stopPropagation();e.stopImmediatePropagation();},t==="touchstart"||t==="touchmove"?{capture:true,passive:false}:true);});})();`;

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
  const configJson = escapeJsonForScript(resolvedConfig);
  const scriptTag = formatOverlayScriptTag({
    scriptUrl,
    targetId: config.artifactId,
    revision: config.revision,
    module: true,
  });
  return [
    `<script id="__pair_config__" type="application/json">${configJson}</script>`,
    `<script>window.__PAIR_OVERLAY_CONFIG__=JSON.parse(document.getElementById("__pair_config__").textContent);${OVERLAY_EARLY_GUARD_JS}</script>`,
    scriptTag,
  ].join("\n");
}

export function formatOverlayScriptTag(options: {
  scriptUrl: string;
  targetId: string;
  revision?: number;
  module?: boolean;
}): string {
  const attrs: string[] = [];
  if (options.module) {
    attrs.push(`type="module"`);
  }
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

export function readJsonBody(
  req: IncomingMessage,
  maxBytes: number = DEFAULT_MAX_JSON_BYTES,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const fail = (err: Error): void => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    req.on("data", (chunk: Buffer | string) => {
      if (settled) return;
      const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      total += buf.length;
      if (total > maxBytes) {
        fail(new HttpError(413, "JSON request body too large."));
        return;
      }
      chunks.push(buf);
    });

    req.on("end", () => {
      if (settled) return;
      settled = true;
      const text = Buffer.concat(chunks).toString("utf8").trim();
      if (text.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new HttpError(400, "Invalid JSON request body."));
      }
    });

    req.on("error", (err) => {
      fail(err);
    });
  });
}

function extractHostHeaderHostname(hostHeader: string): string | null {
  try {
    const parsed = new URL(`http://${hostHeader.trim()}`);
    return parsed.hostname.toLowerCase();
  } catch {
    return null;
  }
}

function resolveEffectivePort(url: URL): number {
  if (url.port.length > 0) return Number(url.port);
  return url.protocol === "https:" ? 443 : 80;
}

function isOriginPortAllowed(url: URL, port: number): boolean {
  if (resolveEffectivePort(url) === port) return true;
  if (LOOPBACK_HOSTS.has(url.hostname.toLowerCase())) {
    return false;
  }
  return url.port.length === 0;
}

export interface CsrfValidationOptions {
  readonly req: IncomingMessage;
  readonly port: number;
  readonly allowedHosts: ReadonlySet<string>;
}

export type CsrfValidationResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string };

function validateHostHeader(
  hostHeader: string | undefined,
  allowedHosts: ReadonlySet<string>,
): CsrfValidationResult {
  if (!hostHeader || hostHeader.trim().length === 0) {
    return { ok: true };
  }
  const hostname = extractHostHeaderHostname(hostHeader);
  if (!hostname || !allowedHosts.has(hostname)) {
    return { ok: false, reason: "Disallowed Host header." };
  }
  return { ok: true };
}

function validateOriginHeader(
  originHeader: string | undefined,
  port: number,
  allowedHosts: ReadonlySet<string>,
): CsrfValidationResult {
  if (!originHeader || originHeader.trim().length === 0) {
    return { ok: true };
  }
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
  if (!isOriginPortAllowed(parsed, port)) {
    return { ok: false, reason: "Cross-origin port rejected." };
  }
  return { ok: true };
}

export function validateCsrf(
  options: CsrfValidationOptions,
): CsrfValidationResult {
  const { req, port, allowedHosts } = options;
  const fetchSite = req.headers["sec-fetch-site"];
  if (
    typeof fetchSite === "string" &&
    fetchSite.toLowerCase() === "cross-site"
  ) {
    return { ok: false, reason: "Cross-site request rejected." };
  }
  const hostResult = validateHostHeader(req.headers.host, allowedHosts);
  if (!hostResult.ok) return hostResult;
  return validateOriginHeader(req.headers.origin, port, allowedHosts);
}

const AUTOMATION_UA_RE = /HeadlessChrome|Playwright/i;

function headerHasValue(
  header: string | string[] | undefined,
  expected: string,
): boolean {
  if (typeof header === "string") return header.trim() === expected;
  if (Array.isArray(header)) {
    return header.some((item) => item.trim() === expected);
  }
  return false;
}

function refererHasPreviewParam(referer: string | undefined): boolean {
  if (!referer) return false;
  try {
    const parsed = new URL(referer);
    return (
      parsed.searchParams.get("pair_preview") === "1" ||
      parsed.searchParams.get("__pair_preview") === "1"
    );
  } catch {
    return false;
  }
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
  return refererHasPreviewParam(referer);
}

export function isPreviewOrAutomationRequest(
  req: IncomingMessage,
  url: URL,
): boolean {
  if (isExplicitPreviewRequest(req, url)) return true;
  const ua = req.headers["user-agent"];
  const uaStr = Array.isArray(ua) ? ua.join(" ") : (ua ?? "");
  return AUTOMATION_UA_RE.test(uaStr);
}
