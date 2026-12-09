import http from "node:http";
import type {
  IncomingHttpHeaders,
  IncomingMessage,
  OutgoingHttpHeaders,
  ServerResponse,
} from "node:http";
import https from "node:https";

const DEFAULT_UPSTREAM_TIMEOUT_MS = 5000;
const DEFAULT_PROBE_TIMEOUT_MS = 1500;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export interface ProxyUpstreamOptions {
  readonly req: IncomingMessage;
  readonly res: ServerResponse;
  readonly upstreamUrl: string;
  readonly overlayScriptTag: string;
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

function buildTargetUrl(options: ProxyUpstreamOptions): URL {
  const base = new URL(options.upstreamUrl);
  if (options.subPath && options.subPath.length > 0) {
    const trimmedBase = base.pathname.replace(/\/$/, "");
    const suffix = options.subPath.startsWith("/")
      ? options.subPath
      : `/${options.subPath}`;
    base.pathname = `${trimmedBase}${suffix}`;
  }
  if (options.search && options.search.length > 0) {
    base.search = options.search;
  }
  return base;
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
  stripLength: boolean,
): OutgoingHttpHeaders {
  const out: OutgoingHttpHeaders = {};
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.toLowerCase();
    if (lower === "connection" || lower === "transfer-encoding") {
      continue;
    }
    if (stripLength && lower === "content-length") {
      continue;
    }
    if (value !== undefined) {
      out[key] = value;
    }
  }
  return out;
}

function isHtmlContentType(headers: IncomingHttpHeaders): boolean {
  const raw = headers["content-type"];
  if (typeof raw !== "string") return false;
  return raw.toLowerCase().includes("text/html");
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

function sendBadGateway(res: ServerResponse, message: string): void {
  if (res.headersSent) {
    res.end();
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
  overlayScriptTag: string;
}): Promise<void> {
  const { upstreamRes, res, overlayScriptTag } = options;
  const status = upstreamRes.statusCode ?? 200;
  if (isHtmlContentType(upstreamRes.headers)) {
    return readStreamBuffer(upstreamRes).then((rawBuf) => {
      const injected = injectOverlayBeforeBodyClose(
        rawBuf.toString("utf8"),
        overlayScriptTag,
      );
      const outBuf = Buffer.from(injected, "utf8");
      const headers = filterResponseHeaders(upstreamRes.headers, true);
      headers["content-length"] = outBuf.length;
      res.writeHead(status, headers);
      res.end(outBuf);
    });
  }
  const headers = filterResponseHeaders(upstreamRes.headers, false);
  res.writeHead(status, headers);
  return new Promise((resolve, reject) => {
    upstreamRes.on("end", resolve);
    upstreamRes.on("error", reject);
    upstreamRes.pipe(res);
  });
}

export function proxyToUpstream(options: ProxyUpstreamOptions): Promise<void> {
  if (!isLoopbackUrl(options.upstreamUrl)) {
    sendBadGateway(options.res, "Upstream URL must be a loopback address.");
    return Promise.resolve();
  }
  const target = buildTargetUrl(options);
  const transport = target.protocol === "https:" ? https : http;
  const timeoutMs = options.timeoutMs ?? DEFAULT_UPSTREAM_TIMEOUT_MS;
  const method = options.req.method ?? "GET";

  return new Promise((resolve) => {
    const proxyReq = transport.request(
      target,
      {
        method,
        headers: filterRequestHeaders(options.req.headers),
        timeout: timeoutMs,
      },
      (upstreamRes) => {
        void handleUpstreamResponse({
          upstreamRes,
          res: options.res,
          overlayScriptTag: options.overlayScriptTag,
        })
          .catch(() => {
            sendBadGateway(options.res, "Failed to stream upstream response.");
          })
          .finally(resolve);
      },
    );

    proxyReq.on("timeout", () => {
      proxyReq.destroy(new Error("Upstream request timed out."));
    });
    proxyReq.on("error", () => {
      sendBadGateway(options.res, "Upstream server is unreachable.");
      resolve();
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
