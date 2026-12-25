import http from "node:http";
import type {
  IncomingHttpHeaders,
  IncomingMessage,
  OutgoingHttpHeaders,
  ServerResponse,
} from "node:http";
import https from "node:https";
import {
  escapeHtml,
  escapeJsonForScript,
  renderHtmlDocument,
} from "./http-utils.ts";

const DEFAULT_UPSTREAM_TIMEOUT_MS = 5000;
const DEFAULT_PROBE_TIMEOUT_MS = 1500;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const OFFLINE_PAGE_CSS = `:root{color-scheme:light dark}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:Canvas;color:CanvasText}main{max-width:420px;padding:20px 22px;border-radius:12px;border:1px solid color-mix(in srgb,CanvasText 14%,transparent)}h1{margin:0 0 8px;font-size:16px;font-weight:600}p{margin:0;opacity:.78}`;

const STRIPPED_PROXY_QUERY_PARAMS = new Set([
  "__pair_preview",
  "pair_preview",
  "__pair_theme",
]);

const CORE_PROXY_BYPASS_PREFIXES: readonly string[] = [
  "/__pair/",
  "/api/config",
  "/api/notifications",
  "/api/targets/",
  "/api/uploads/",
  "/api/threads",
  "/api/search",
];

export function injectOverlayBeforeBodyClose(
  html: string,
  scriptTag: string,
): string {
  const match = /<\/body>/i.exec(html);
  if (!match) {
    return `${html}\n${scriptTag}`;
  }
  const idx = match.index;
  return `${html.slice(0, idx)}${scriptTag}\n${html.slice(idx)}`;
}

function stripPairProxyQueryParams(rawSearch: string): string {
  const raw = rawSearch.startsWith("?") ? rawSearch.slice(1) : rawSearch;
  if (!raw) return "";
  const kept = raw.split("&").filter((segment) => {
    const eqIdx = segment.indexOf("=");
    const rawKey = eqIdx >= 0 ? segment.slice(0, eqIdx) : segment;
    let decodedKey = rawKey;
    try {
      decodedKey = decodeURIComponent(rawKey);
    } catch {}
    return !STRIPPED_PROXY_QUERY_PARAMS.has(decodedKey);
  });
  return kept.length > 0 ? `?${kept.join("&")}` : "";
}

function shouldSkipMountPrefix(urlPath: string, mountPrefix: string): boolean {
  return (
    urlPath.startsWith("//") ||
    urlPath.startsWith("/__pair/") ||
    urlPath === "/__pair" ||
    urlPath.startsWith("/api/uploads/") ||
    urlPath === mountPrefix ||
    urlPath.startsWith(`${mountPrefix}/`)
  );
}

function rewriteRedirectLocation(
  rawLocation: string,
  mountPrefix: string,
  upstreamOrigin: string,
): string {
  const trimmed = rawLocation.trim();
  if (trimmed.startsWith("/") && !shouldSkipMountPrefix(trimmed, mountPrefix)) {
    return `${mountPrefix}${trimmed}`;
  }
  if (trimmed === upstreamOrigin || trimmed.startsWith(`${upstreamOrigin}/`)) {
    try {
      const parsed = new URL(trimmed);
      return `${mountPrefix}${parsed.pathname}${parsed.search}${parsed.hash}`;
    } catch {
      return rawLocation;
    }
  }
  return rawLocation;
}

function rewriteHtmlRootRelativeUrls(
  html: string,
  mountPrefix: string,
): string {
  return html.replace(
    /(\b(?:href|src|action)=["'])(\/[^"']*)/gi,
    (full, prefix: string, val: string) => {
      if (shouldSkipMountPrefix(val, mountPrefix)) return full;
      return `${prefix}${mountPrefix}${val}`;
    },
  );
}

function collectBypassPrefixes(extra?: readonly string[]): string[] {
  const set = new Set<string>(CORE_PROXY_BYPASS_PREFIXES);
  for (const raw of extra ?? []) {
    const trimmed = raw.trim().replace(/\/+$/, "");
    if (trimmed.startsWith("/") && trimmed.length > 1) {
      set.add(trimmed);
    }
  }
  return [...set];
}

function buildProxyRuntimeShim(
  mountPrefix: string,
  bypassPrefixes?: readonly string[],
): string {
  const prefixJson = escapeJsonForScript(mountPrefix);
  const bypassJson = escapeJsonForScript(collectBypassPrefixes(bypassPrefixes));
  return `<script data-pair-proxy-shim="1">(function(){var P=${prefixJson};var B=${bypassJson};function rw(u){if(typeof u!=="string"||u.charAt(0)!=="/"||u.charAt(1)==="/")return u;if(u===P||u.indexOf(P+"/")===0)return u;for(var k=0;k<B.length;k++){var b=B[k];if(b.charAt(b.length-1)==="/"){if(u.indexOf(b)===0)return u;}else if(u===b||u.indexOf(b+"/")===0||u.indexOf(b+"?")===0)return u;}return P+u;}if(typeof window.fetch==="function"){var f=window.fetch.bind(window);window.fetch=function(i,n){if(typeof i==="string")return f(rw(i),n);if(i instanceof URL&&i.origin===location.origin)return f(rw(i.pathname+i.search+i.hash),n);if(typeof Request==="function"&&i instanceof Request){var u=new URL(i.url,location.href);if(u.origin===location.origin){var p=u.pathname+u.search+u.hash;var np=rw(p);if(np!==p)return f(new Request(u.origin+np,i),n);}}return f(i,n);};}if(typeof XMLHttpRequest==="function"){var o=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(m,u){var a=Array.prototype.slice.call(arguments);a[1]=rw(u);return o.apply(this,a);};}if(typeof window.EventSource==="function"){var ES=window.EventSource;var WrappedES=function(u,o){var next=typeof u==="string"?rw(u):u instanceof URL&&u.origin===location.origin?rw(u.pathname+u.search+u.hash):u;return new ES(next,o);};WrappedES.prototype=ES.prototype;WrappedES.CONNECTING=ES.CONNECTING;WrappedES.OPEN=ES.OPEN;WrappedES.CLOSED=ES.CLOSED;window.EventSource=WrappedES;}if(window.history){["pushState","replaceState"].forEach(function(k){var fn=history[k];if(typeof fn==="function"){history[k]=function(s,t,u){return fn.call(this,s,t,typeof u==="string"?rw(u):u);};}});}})();</script>`;
}

function injectHeadShim(html: string, shim: string): string {
  const headMatch = /<head(?:\s[^>]*)?>/i.exec(html);
  if (headMatch) {
    const idx = headMatch.index + headMatch[0].length;
    return `${html.slice(0, idx)}${shim}${html.slice(idx)}`;
  }
  return `${shim}${html}`;
}

function rewriteCssRootRelativeUrls(css: string, mountPrefix: string): string {
  return css.replace(
    /url\(\s*(["']?)(\/[^)"'\s]+)\1\s*\)/gi,
    (full, quote: string, val: string) => {
      if (shouldSkipMountPrefix(val, mountPrefix)) return full;
      return `url(${quote}${mountPrefix}${val}${quote})`;
    },
  );
}

function filterRequestHeaders(
  headers: IncomingHttpHeaders,
): OutgoingHttpHeaders {
  const out: OutgoingHttpHeaders = {};
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.toLowerCase();
    if (
      lower === "host" ||
      lower === "connection" ||
      lower === "accept-encoding"
    ) {
      continue;
    }
    if (value !== undefined) {
      out[key] = value;
    }
  }
  out["accept-encoding"] = "identity";
  return out;
}

function filterResponseHeaders(
  headers: IncomingHttpHeaders,
  options: { readonly stripLength: boolean; readonly stripCsp?: boolean },
): OutgoingHttpHeaders {
  const out: OutgoingHttpHeaders = {};
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.toLowerCase();
    if (lower === "connection" || lower === "transfer-encoding") {
      continue;
    }
    if (options.stripLength && lower === "content-length") {
      continue;
    }
    if (
      options.stripCsp &&
      (lower === "content-security-policy" ||
        lower === "content-security-policy-report-only")
    ) {
      continue;
    }
    if (value !== undefined) {
      out[key] = value;
    }
  }
  return out;
}

function applyLocationRewrite(opts: {
  readonly headers: OutgoingHttpHeaders;
  readonly status: number;
  readonly mountPrefix?: string;
  readonly upstreamOrigin?: string;
}): void {
  const { headers, status, mountPrefix, upstreamOrigin } = opts;
  if (!mountPrefix || !upstreamOrigin || status < 300 || status >= 400) {
    return;
  }
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() !== "location") continue;
    const raw = headers[key];
    if (typeof raw === "string") {
      headers[key] = rewriteRedirectLocation(raw, mountPrefix, upstreamOrigin);
    }
  }
}

export interface ProxyUpstreamOptions {
  readonly req: IncomingMessage;
  readonly res: ServerResponse;
  readonly upstreamUrl: string;
  readonly overlayScriptTag: string | (() => Promise<string> | string);
  readonly mountPrefix?: string;
  readonly bypassPrefixes?: readonly string[];
  readonly subPath?: string;
  readonly search?: string;
  readonly timeoutMs?: number;
}

export function isLoopbackUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return false;
    }
    return LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function buildTargetUrl(options: ProxyUpstreamOptions): URL {
  const base = new URL(options.upstreamUrl);
  if (options.subPath && options.subPath.length > 0) {
    base.pathname = options.subPath.startsWith("/")
      ? options.subPath
      : `/${options.subPath}`;
  }
  if (options.search && options.search.length > 0) {
    base.search = stripPairProxyQueryParams(options.search);
  }
  return base;
}

function hasContentType(headers: IncomingHttpHeaders, needle: string): boolean {
  const raw = headers["content-type"];
  return typeof raw === "string" && raw.toLowerCase().includes(needle);
}

function isStreamingContentType(headers: IncomingHttpHeaders): boolean {
  const raw = headers["content-type"];
  if (typeof raw !== "string") return false;
  const lower = raw.toLowerCase();
  return (
    lower.includes("text/event-stream") ||
    lower.includes("application/x-ndjson") ||
    lower.includes("multipart/x-mixed-replace")
  );
}

function readStreamBuffer(stream: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    stream.on("data", (chunk: Buffer | string) => {
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
    });
    stream.on("end", () => {
      resolve(Buffer.concat(chunks));
    });
    stream.on("error", reject);
  });
}

function sendBadGateway(
  req: IncomingMessage,
  res: ServerResponse,
  message: string,
): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  const accept =
    typeof req.headers.accept === "string" ? req.headers.accept : "";
  if (accept.toLowerCase().includes("text/html")) {
    const html = renderHtmlDocument({
      title: "App unreachable",
      head: [`<style>${OFFLINE_PAGE_CSS}</style>`],
      body: [
        `<main><h1>Proxied app is currently offline</h1><p>${escapeHtml(message)} Start the local server and reload this view.</p></main>`,
      ],
    });
    res.writeHead(502, {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Length": Buffer.byteLength(html),
    });
    res.end(html);
    return;
  }
  const body = JSON.stringify({ error: message });
  res.writeHead(502, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

function handleUpstreamResponse(options: {
  upstreamRes: IncomingMessage;
  res: ServerResponse;
  overlayScriptTag: string | (() => Promise<string> | string);
  mountPrefix?: string;
  bypassPrefixes?: readonly string[];
  upstreamOrigin?: string;
}): Promise<void> {
  const {
    upstreamRes,
    res,
    overlayScriptTag,
    mountPrefix,
    bypassPrefixes,
    upstreamOrigin,
  } = options;
  const status = upstreamRes.statusCode ?? 200;
  if (hasContentType(upstreamRes.headers, "text/html")) {
    return readStreamBuffer(upstreamRes).then(async (rawBuf) => {
      let html = rawBuf.toString("utf8");
      if (mountPrefix) {
        html = rewriteHtmlRootRelativeUrls(html, mountPrefix);
        html = injectHeadShim(
          html,
          buildProxyRuntimeShim(mountPrefix, bypassPrefixes),
        );
      }
      const tag =
        typeof overlayScriptTag === "function"
          ? await overlayScriptTag()
          : overlayScriptTag;
      const injected = injectOverlayBeforeBodyClose(html, tag);
      const outBuf = Buffer.from(injected, "utf8");
      const headers = filterResponseHeaders(upstreamRes.headers, {
        stripLength: true,
        stripCsp: true,
      });
      applyLocationRewrite({ headers, status, mountPrefix, upstreamOrigin });
      headers["content-length"] = outBuf.length;
      res.writeHead(status, headers);
      res.end(outBuf);
    });
  }
  if (mountPrefix && hasContentType(upstreamRes.headers, "text/css")) {
    return readStreamBuffer(upstreamRes).then((rawBuf) => {
      const rewritten = rewriteCssRootRelativeUrls(
        rawBuf.toString("utf8"),
        mountPrefix,
      );
      const outBuf = Buffer.from(rewritten, "utf8");
      const headers = filterResponseHeaders(upstreamRes.headers, {
        stripLength: true,
      });
      headers["content-length"] = outBuf.length;
      res.writeHead(status, headers);
      res.end(outBuf);
    });
  }
  const headers = filterResponseHeaders(upstreamRes.headers, {
    stripLength: false,
  });
  applyLocationRewrite({ headers, status, mountPrefix, upstreamOrigin });
  res.writeHead(status, headers);
  return new Promise((resolve, reject) => {
    upstreamRes.on("end", resolve);
    upstreamRes.on("close", resolve);
    upstreamRes.on("error", reject);
    upstreamRes.pipe(res);
  });
}

export function proxyToUpstream(options: ProxyUpstreamOptions): Promise<void> {
  if (!isLoopbackUrl(options.upstreamUrl)) {
    sendBadGateway(
      options.req,
      options.res,
      "Upstream URL must be a loopback address.",
    );
    return Promise.resolve();
  }
  const target = buildTargetUrl(options);
  const transport = target.protocol === "https:" ? https : http;
  const timeoutMs = options.timeoutMs ?? DEFAULT_UPSTREAM_TIMEOUT_MS;
  const method = options.req.method ?? "GET";

  return new Promise((resolve) => {
    let settled = false;
    let clientClosed = false;
    let activeUpstreamRes: IncomingMessage | undefined;

    const finish = (): void => {
      if (settled) return;
      settled = true;
      options.req.off("close", onReqClose);
      options.res.off("close", onResClose);
      resolve();
    };

    const abortUpstream = (): void => {
      clientClosed = true;
      activeUpstreamRes?.destroy();
      proxyReq.destroy();
      finish();
    };

    const onReqClose = (): void => {
      if (!options.req.complete && !options.res.writableEnded) {
        abortUpstream();
      }
    };

    const onResClose = (): void => {
      if (!options.res.writableEnded) {
        abortUpstream();
      }
    };

    const proxyReq = transport.request(
      target,
      {
        method,
        headers: filterRequestHeaders(options.req.headers),
        timeout: timeoutMs,
      },
      (upstreamRes) => {
        activeUpstreamRes = upstreamRes;
        if (isStreamingContentType(upstreamRes.headers)) {
          proxyReq.setTimeout(0);
          upstreamRes.setTimeout(0);
        }
        void handleUpstreamResponse({
          upstreamRes,
          res: options.res,
          overlayScriptTag: options.overlayScriptTag,
          mountPrefix: options.mountPrefix,
          bypassPrefixes: options.bypassPrefixes,
          upstreamOrigin: target.origin,
        })
          .catch(() => {
            if (!clientClosed) {
              sendBadGateway(
                options.req,
                options.res,
                "Failed to stream upstream response.",
              );
            }
          })
          .finally(finish);
      },
    );

    options.req.on("close", onReqClose);
    options.res.on("close", onResClose);

    proxyReq.on("timeout", () => {
      proxyReq.destroy(new Error("Upstream request timed out."));
    });
    proxyReq.on("error", () => {
      if (!clientClosed) {
        sendBadGateway(
          options.req,
          options.res,
          "Upstream server is unreachable.",
        );
      }
      finish();
    });

    if (method === "GET" || method === "HEAD") {
      proxyReq.end();
      return;
    }
    options.req.pipe(proxyReq);
  });
}

export function checkUpstreamReachable(
  rawUrl: string,
  timeoutMs: number = DEFAULT_PROBE_TIMEOUT_MS,
): Promise<boolean> {
  if (!isLoopbackUrl(rawUrl)) {
    return Promise.resolve(false);
  }
  const target = new URL(rawUrl);
  const transport = target.protocol === "https:" ? https : http;
  return new Promise((resolve) => {
    let settled = false;
    const done = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };
    const req = transport.request(
      target,
      { method: "HEAD", timeout: timeoutMs },
      (res) => {
        res.destroy();
        done(true);
      },
    );
    req.on("timeout", () => {
      req.destroy();
      done(false);
    });
    req.on("error", () => {
      done(false);
    });
    req.end();
  });
}
