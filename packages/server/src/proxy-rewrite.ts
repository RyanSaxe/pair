import type { IncomingHttpHeaders, OutgoingHttpHeaders } from "node:http";
import { escapeJsonForScript } from "./http-utils.ts";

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

export function stripPairProxyQueryParams(rawSearch: string): string {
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

export function rewriteRedirectLocation(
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

export function rewriteHtmlRootRelativeUrls(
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

export function buildProxyRuntimeShim(
  mountPrefix: string,
  bypassPrefixes?: readonly string[],
): string {
  const prefixJson = escapeJsonForScript(mountPrefix);
  const bypassJson = escapeJsonForScript(collectBypassPrefixes(bypassPrefixes));
  return `<script data-pair-proxy-shim="1">(function(){var P=${prefixJson};var B=${bypassJson};function rw(u){if(typeof u!=="string"||u.charAt(0)!=="/"||u.charAt(1)==="/")return u;if(u===P||u.indexOf(P+"/")===0)return u;for(var k=0;k<B.length;k++){var b=B[k];if(b.charAt(b.length-1)==="/"){if(u.indexOf(b)===0)return u;}else if(u===b||u.indexOf(b+"/")===0||u.indexOf(b+"?")===0)return u;}return P+u;}if(typeof window.fetch==="function"){var f=window.fetch.bind(window);window.fetch=function(i,n){if(typeof i==="string")return f(rw(i),n);if(i instanceof URL&&i.origin===location.origin)return f(rw(i.pathname+i.search+i.hash),n);if(typeof Request==="function"&&i instanceof Request){var u=new URL(i.url,location.href);if(u.origin===location.origin){var p=u.pathname+u.search+u.hash;var np=rw(p);if(np!==p)return f(new Request(u.origin+np,i),n);}}return f(i,n);};}if(typeof XMLHttpRequest==="function"){var o=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(m,u){var a=Array.prototype.slice.call(arguments);a[1]=rw(u);return o.apply(this,a);};}if(typeof window.EventSource==="function"){var ES=window.EventSource;var WrappedES=function(u,o){var next=typeof u==="string"?rw(u):u instanceof URL&&u.origin===location.origin?rw(u.pathname+u.search+u.hash):u;return new ES(next,o);};WrappedES.prototype=ES.prototype;WrappedES.CONNECTING=ES.CONNECTING;WrappedES.OPEN=ES.OPEN;WrappedES.CLOSED=ES.CLOSED;window.EventSource=WrappedES;}if(window.history){["pushState","replaceState"].forEach(function(k){var fn=history[k];if(typeof fn==="function"){history[k]=function(s,t,u){return fn.call(this,s,t,typeof u==="string"?rw(u):u);};}});}})();</script>`;
}

export function injectHeadShim(html: string, shim: string): string {
  const headMatch = /<head(?:\s[^>]*)?>/i.exec(html);
  if (headMatch) {
    const idx = headMatch.index + headMatch[0].length;
    return `${html.slice(0, idx)}${shim}${html.slice(idx)}`;
  }
  return `${shim}${html}`;
}

export function rewriteCssRootRelativeUrls(
  css: string,
  mountPrefix: string,
): string {
  return css.replace(
    /url\(\s*(["']?)(\/[^)"'\s]+)\1\s*\)/gi,
    (full, quote: string, val: string) => {
      if (shouldSkipMountPrefix(val, mountPrefix)) return full;
      return `url(${quote}${mountPrefix}${val}${quote})`;
    },
  );
}

export function filterRequestHeaders(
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

export function filterResponseHeaders(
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

export function applyLocationRewrite(opts: {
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
