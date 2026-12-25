import { timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readJsonBody, sendError, sendJson } from "./http-utils.ts";
import type { ServerRouteContext } from "./routes-system.ts";
import type { SseEventName } from "./sse.ts";

const LOOPBACK_ADDRS = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const RELAYABLE_NAMES: readonly SseEventName[] = [
  "artifact:updated",
  "collection:updated",
  "thread:updated",
  "feedback:created",
  "notification:created",
  "notification:read",
  "config:updated",
  "progress:updated",
];
const RELAYABLE_SSE_EVENTS: ReadonlyMap<string, SseEventName> = new Map(
  RELAYABLE_NAMES.map((name) => [name, name]),
);

function parseRelayableSseEvent(value: unknown): SseEventName | null {
  if (typeof value !== "string") return null;
  return RELAYABLE_SSE_EVENTS.get(value) ?? null;
}

const cachedPackageVersions = new Map<string, string>();

export function readPackageVersion(
  importMetaUrl: string,
  fallback = "0.0.0-v1",
): string {
  const cached = cachedPackageVersions.get(importMetaUrl);
  if (cached !== undefined) return cached;
  try {
    const here = path.dirname(fileURLToPath(importMetaUrl));
    const pkgPath = path.resolve(here, "..", "package.json");
    const parsed: unknown = JSON.parse(readFileSync(pkgPath, "utf8"));
    if (typeof parsed === "object" && parsed !== null) {
      const version = Reflect.get(parsed, "version");
      if (typeof version === "string" && version.trim().length > 0) {
        const trimmed = version.trim();
        cachedPackageVersions.set(importMetaUrl, trimmed);
        return trimmed;
      }
    }
  } catch {
    // Fall back to default version string if package.json is unavailable.
  }
  cachedPackageVersions.set(importMetaUrl, fallback);
  return fallback;
}

export function getHubPackageVersion(): string {
  return readPackageVersion(import.meta.url);
}

const MAX_RPC_BODY_BYTES = 16 * 1024 * 1024;

function isLoopbackRemoteAddress(addr: string | undefined): boolean {
  if (!addr) return false;
  return LOOPBACK_ADDRS.has(addr.trim());
}

function tokensEqual(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function authorizeSystemRpc(ctx: ServerRouteContext): boolean {
  if (!isLoopbackRemoteAddress(ctx.req.socket.remoteAddress)) {
    sendError(ctx.res, 403, "System RPC is only permitted from loopback.");
    return false;
  }
  if (ctx.req.headers.origin !== undefined) {
    sendError(ctx.res, 403, "Browser origins are not permitted for RPC.");
    return false;
  }
  if (!ctx.rpcHandler) {
    sendError(ctx.res, 404, "System RPC is not enabled on this hub.");
    return false;
  }
  if (ctx.rpcToken) {
    const rawHeader = ctx.req.headers["x-pair-rpc-token"];
    const provided = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
    if (!provided || !tokensEqual(provided, ctx.rpcToken)) {
      sendError(ctx.res, 401, "Missing or invalid RPC token.");
      return false;
    }
  }
  return true;
}

async function handleSystemRpc(ctx: ServerRouteContext): Promise<boolean> {
  if (!authorizeSystemRpc(ctx) || !ctx.rpcHandler) return true;
  const body = await readJsonBody(ctx.req, MAX_RPC_BODY_BYTES);
  const record = body && typeof body === "object" ? body : null;
  const method = record ? Reflect.get(record, "method") : undefined;
  if (typeof method !== "string" || method.trim().length === 0) {
    sendError(ctx.res, 400, "RPC request requires a non-empty method string.");
    return true;
  }
  const params = record ? Reflect.get(record, "params") : undefined;
  const response = await ctx.rpcHandler({ method, params });
  sendJson(ctx.res, response.statusCode ?? 200, response);
  return true;
}

function handleHealthRoute(ctx: ServerRouteContext): boolean {
  const version = getHubPackageVersion();
  const buildHash = ctx.plugins.getBuildHash();
  sendJson(ctx.res, 200, {
    ok: true,
    status: "ok",
    pid: process.pid,
    port: ctx.getPort(),
    uptimeMs: Date.now() - ctx.startedAtMs,
    version,
    ...(buildHash ? { buildHash } : {}),
    plugins: ctx.plugins.listPluginIds(),
    fingerprint: ctx.plugins.computeFingerprint(version, buildHash),
  });
  return true;
}

function handleShutdownRoute(ctx: ServerRouteContext): boolean {
  if (!isLoopbackRemoteAddress(ctx.req.socket.remoteAddress)) {
    sendError(ctx.res, 403, "Shutdown is only permitted from loopback.");
    return true;
  }
  sendJson(ctx.res, 200, { ok: true, shuttingDown: true });
  setImmediate(() => {
    void ctx.requestShutdown();
  });
  return true;
}

async function handleBroadcastRelay(ctx: ServerRouteContext): Promise<boolean> {
  if (!isLoopbackRemoteAddress(ctx.req.socket.remoteAddress)) {
    sendError(ctx.res, 403, "Broadcast relay is only permitted from loopback.");
    return true;
  }
  const body = await readJsonBody(ctx.req);
  const event = parseRelayableSseEvent(
    body && typeof body === "object" ? Reflect.get(body, "event") : undefined,
  );
  const data =
    body && typeof body === "object" ? Reflect.get(body, "data") : undefined;
  if (!event) {
    sendError(ctx.res, 400, "Invalid SSE event name.");
    return true;
  }
  ctx.sse.broadcast(event, data);
  sendJson(ctx.res, 200, { ok: true, relayed: true });
  return true;
}

export function handleLifecycleRoutes(
  ctx: ServerRouteContext,
): Promise<boolean> | boolean {
  const { method, pathname } = ctx;
  if (method === "GET" && pathname === "/health") {
    return handleHealthRoute(ctx);
  }
  if (method !== "POST") return false;
  if (pathname === "/api/system/broadcast") return handleBroadcastRelay(ctx);
  if (pathname === "/api/system/rpc") return handleSystemRpc(ctx);
  if (pathname === "/api/system/shutdown") {
    return handleShutdownRoute(ctx);
  }
  return false;
}
