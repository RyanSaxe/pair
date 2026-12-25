import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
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

export interface ResolveBuildHashOptions {
  readonly buildHash?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly entrypointPath?: string;
  readonly moduleUrl?: string;
}

function toFilePath(input: string): string {
  return input.startsWith("file://")
    ? fileURLToPath(input)
    : path.resolve(input);
}

function safeRealpath(filePath: string): string {
  try {
    return realpathSync(filePath);
  } catch {
    return path.resolve(filePath);
  }
}

function isDirectory(dirPath: string): boolean {
  try {
    return statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

function findEnclosingDistDir(targetPath: string): string | null {
  let current = isDirectory(targetPath) ? targetPath : path.dirname(targetPath);
  while (current.length > 0) {
    if (path.basename(current) === "dist") return current;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

function collectChildDistDirs(
  parentDir: string,
  filterPrefix?: string,
): string[] {
  let entries: string[];
  try {
    entries = readdirSync(parentDir);
  } catch {
    return [];
  }
  const results: string[] = [];
  for (const name of entries) {
    if (filterPrefix && name !== "pair" && !name.startsWith(filterPrefix)) {
      continue;
    }
    const candidate = path.join(parentDir, name, "dist");
    if (isDirectory(candidate)) results.push(safeRealpath(candidate));
  }
  return results;
}

function discoverRelevantDistDirs(distDir: string): string[] {
  const found = new Set<string>([safeRealpath(distDir)]);
  const pkgDir = path.dirname(distDir);
  const parentDir = path.dirname(pkgDir);
  const parentName = path.basename(parentDir);

  if (parentName === "packages") {
    for (const dir of collectChildDistDirs(parentDir)) found.add(dir);
  } else if (parentName === "@ryansaxe") {
    for (const dir of collectChildDistDirs(parentDir, "pair-")) found.add(dir);
  }

  const nestedScope = path.join(pkgDir, "node_modules", "@ryansaxe");
  if (isDirectory(nestedScope)) {
    for (const dir of collectChildDistDirs(nestedScope, "pair-")) {
      found.add(dir);
    }
  }
  return [...found].toSorted((a, b) => a.localeCompare(b));
}

function collectDistAssets(dir: string, relPrefix = ""): string[] | null {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return null;
  }
  names.sort((a, b) => a.localeCompare(b));
  const files: string[] = [];
  for (const name of names) {
    const fullPath = path.join(dir, name);
    const relPath = relPrefix ? `${relPrefix}/${name}` : name;
    if (isDirectory(fullPath)) {
      const nested = collectDistAssets(fullPath, relPath);
      if (nested === null) return null;
      files.push(...nested);
    } else if (/\.(?:js|css)$/i.test(name)) {
      files.push(relPath);
    }
  }
  return files;
}

function hashDistDir(
  hash: ReturnType<typeof createHash>,
  distDir: string,
): number | null {
  const relFiles = collectDistAssets(distDir);
  if (relFiles === null) return null;
  const pkgLabel = path.basename(path.dirname(distDir));
  let count = 0;
  for (const relPath of relFiles) {
    let bytes: Buffer;
    try {
      bytes = readFileSync(path.join(distDir, ...relPath.split("/")));
    } catch {
      return null;
    }
    hash.update(pkgLabel);
    hash.update("/");
    hash.update(relPath);
    hash.update("\0");
    hash.update(bytes);
    hash.update("\0");
    count += 1;
  }
  return count;
}

function computeDiskBuildHash(entrypointPath?: string): string {
  const rawPath = entrypointPath ?? fileURLToPath(import.meta.url);
  const resolved = safeRealpath(toFilePath(rawPath));
  if (/\.tsx?$/i.test(resolved)) return "";
  const distDir = findEnclosingDistDir(resolved);
  if (!distDir) return "";
  const hash = createHash("sha256");
  let hashedFiles = 0;
  for (const dir of discoverRelevantDistDirs(distDir)) {
    const count = hashDistDir(hash, dir);
    if (count === null) return "";
    hashedFiles += count;
  }
  return hashedFiles > 0 ? hash.digest("hex").slice(0, 12) : "";
}

export function resolveEffectiveBuildHash(
  options: ResolveBuildHashOptions = {},
): string {
  if (options.buildHash !== undefined) return options.buildHash.trim();
  const override = options.env?.PAIR_BUILD_HASH_OVERRIDE?.trim();
  if (override) return override;
  if (options.entrypointPath) {
    const entryHash = computeDiskBuildHash(options.entrypointPath);
    if (entryHash.length > 0) return entryHash;
  }
  return computeDiskBuildHash(options.moduleUrl ?? import.meta.url);
}
