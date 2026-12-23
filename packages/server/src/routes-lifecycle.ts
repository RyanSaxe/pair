import { timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deriveLiveness, resolveNamespace } from "@ryansaxe/pair-protocol";
import type { Collection, LivenessState } from "@ryansaxe/pair-protocol";
import type {
  OverlayConfig,
  OverlayOutlineConfig,
  OverlayOutlinePage,
} from "@ryansaxe/pair-protocol/overlay-types";
import { formatOverlayThemeCss, renderArtifactHtml } from "./html.ts";
import {
  buildOverlayInjectionHtml,
  escapeHtml,
  parsePositiveInt,
  readJsonBody,
  sendError,
  sendHtml,
  sendJson,
} from "./http-utils.ts";
import {
  buildArtifactRevisionEntries,
  renderStoredArtifactResponse,
  serveRevisionDataJson,
  serveTsxModule,
} from "./routes-artifact-views.ts";
import type { ServerRouteContext } from "./routes-system.ts";
import { decodeSegment } from "./routes-system.ts";
import type { SseEventName } from "./sse.ts";

const LOOPBACK_ADDRS = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const RELAYABLE_SSE_EVENTS: ReadonlyMap<string, SseEventName> = new Map([
  ["artifact:updated", "artifact:updated"],
  ["collection:updated", "collection:updated"],
  ["thread:updated", "thread:updated"],
  ["feedback:created", "feedback:created"],
  ["notification:created", "notification:created"],
  ["notification:read", "notification:read"],
  ["config:updated", "config:updated"],
  ["progress:updated", "progress:updated"],
]);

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

const GENERIC_COLLECTION_RE = /^\/s\/([^/]+)$/;
const GENERIC_COLLECTION_PAGE_RE =
  /^\/s\/([^/]+)\/p\/([^/]+)(?:\/(module\.js|data\.json))?$/;

export function buildCollectionOutline(options: {
  ctx: ServerRouteContext;
  collection: Collection;
  activePageId: string;
  activeRevision: number;
}): OverlayOutlineConfig {
  const { ctx, collection, activePageId, activeRevision } = options;
  const cid = encodeURIComponent(collection.id);
  const pages: OverlayOutlinePage[] = [];
  let activeLatest = 1;
  let activeLatestHref = `/s/${cid}/p/${encodeURIComponent(activePageId)}`;

  for (const page of collection.pages) {
    const pageHref = `/s/${cid}/p/${encodeURIComponent(page.id)}`;
    const backing = ctx.store.getArtifact(page.artifactId);
    const isCurrent = page.id === activePageId;
    const latestRev = backing?.currentRevision ?? 1;
    const curRev = isCurrent ? activeRevision : latestRev;
    if (isCurrent) {
      activeLatest = latestRev;
      activeLatestHref = pageHref;
    }
    const revisions = backing
      ? buildArtifactRevisionEntries(backing, curRev, (rev, isLatest) =>
          isLatest ? pageHref : `${pageHref}?rev=${rev}`,
        )
      : [
          {
            revision: 1,
            createdAt: collection.updatedAt,
            href: pageHref,
            ...(isCurrent ? { current: true } : {}),
          },
        ];
    pages.push({
      id: page.id,
      title: page.title,
      href: pageHref,
      ...(isCurrent ? { current: true } : {}),
      latestRevision: latestRev,
      currentRevision: curRev,
      revisions,
    });
  }

  return {
    kind: "collection",
    id: collection.id,
    title: collection.title,
    currentRevision: activeRevision,
    latestRevision: activeLatest,
    latestHref: activeLatestHref,
    pages,
  };
}

async function applyPluginOverlayConfig(options: {
  readonly ctx: ServerRouteContext;
  readonly collection: Collection;
  readonly pageId?: string;
  readonly revision: number;
  readonly liveness: LivenessState;
  readonly baseConfig: OverlayConfig;
}): Promise<OverlayConfig> {
  const { ctx, collection, baseConfig } = options;
  const plugin = ctx.plugins.getPlugin(collection.providerId);
  if (!plugin?.getOverlayConfig) return baseConfig;
  const overrides = await plugin.getOverlayConfig({
    collection,
    ...(options.pageId ? { pageId: options.pageId } : {}),
    revision: options.revision,
    liveness: options.liveness,
    baseConfig,
  });
  if (!overrides) return baseConfig;
  return {
    ...baseConfig,
    ...overrides,
    artifactId: baseConfig.artifactId,
    apiBase: baseConfig.apiBase,
  };
}

async function renderEmptyCollectionHtml(
  ctx: ServerRouteContext,
  collection: Collection,
): Promise<void> {
  const content = `<main style="max-width:780px;margin:0 auto;padding:36px 24px;font-family:system-ui,-apple-system,sans-serif">
<h1>${escapeHtml(collection.title)}</h1>
<p>No pages published yet.</p>
</main>`;
  const theme = ctx.getConfig().theme;
  const liveness = deriveLiveness({
    archived: collection.archived,
    lease: collection.lease,
  });
  const baseOverlayConfig: OverlayConfig = {
    artifactId: collection.id,
    title: collection.title,
    apiBase: `/__pair/api/artifacts/${encodeURIComponent(collection.id)}`,
    revision: collection.round,
    hasPrevious: collection.round > 1,
    liveness,
    namespace: resolveNamespace(collection.namespace, collection.providerId),
    themeCss: formatOverlayThemeCss(theme),
  };
  const overlayConfig = await applyPluginOverlayConfig({
    ctx,
    collection,
    revision: collection.round,
    liveness,
    baseConfig: baseOverlayConfig,
  });
  const overlayScriptTag = buildOverlayInjectionHtml(overlayConfig, {
    scriptUrl: ctx.overlayScriptUrl,
    overlayPrefs: ctx.getConfig().overlay,
  });
  const html = renderArtifactHtml({
    content,
    title: collection.title,
    overlayScriptTag,
    hasData: false,
    theme,
  });
  sendHtml(ctx.res, 200, html);
}

async function handleGenericCollectionPage(options: {
  readonly ctx: ServerRouteContext;
  readonly collectionId: string;
  readonly pageId: string;
  readonly subAsset: string | undefined;
}): Promise<boolean> {
  const { ctx, collectionId, pageId, subAsset } = options;
  const collection = ctx.store.getCollection(collectionId);
  if (!collection) return false;
  const page = collection.pages.find((entry) => entry.id === pageId);
  if (!page) return false;

  if (subAsset === "module.js") {
    await serveTsxModule({ ctx, artifactId: page.artifactId });
    return true;
  }
  if (subAsset === "data.json") {
    serveRevisionDataJson(
      ctx,
      page.artifactId,
      parsePositiveInt(ctx.url.searchParams.get("rev")),
    );
    return true;
  }

  const queryRev = parsePositiveInt(ctx.url.searchParams.get("rev"));
  const read = ctx.store.readRevision(page.artifactId, queryRev);
  if (!read) {
    sendError(ctx.res, 404, "Collection page revision not found.");
    return true;
  }
  const liveness = deriveLiveness({
    archived: collection.archived,
    lease: collection.lease,
  });
  const outline = buildCollectionOutline({
    ctx,
    collection,
    activePageId: page.id,
    activeRevision: read.revision.number,
  });
  const isPastRevision = read.revision.number < read.artifact.currentRevision;
  const baseOverlayConfig: OverlayConfig = {
    artifactId: collection.id,
    title: collection.title,
    apiBase: `/__pair/api/artifacts/${encodeURIComponent(collection.id)}`,
    revision: read.revision.number,
    hasPrevious: read.artifact.revisions.length > 1,
    liveness,
    namespace: resolveNamespace(collection.namespace, collection.providerId),
    themeCss: formatOverlayThemeCss(ctx.getConfig().theme),
    ...(isPastRevision ? { readOnlyNotes: true } : {}),
    outline,
  };
  const overlayConfig = await applyPluginOverlayConfig({
    ctx,
    collection,
    pageId: page.id,
    revision: read.revision.number,
    liveness,
    baseConfig: baseOverlayConfig,
  });
  return renderStoredArtifactResponse({
    ctx,
    artifactId: page.artifactId,
    revisionNum: read.revision.number,
    cookieTargetId: collection.id,
    overlayConfig,
  });
}

export async function handleGenericCollectionFallback(
  ctx: ServerRouteContext,
): Promise<boolean> {
  if (ctx.method !== "GET") return false;
  const pageMatch = GENERIC_COLLECTION_PAGE_RE.exec(ctx.pathname);
  if (pageMatch) {
    return handleGenericCollectionPage({
      ctx,
      collectionId: decodeSegment(pageMatch[1] ?? ""),
      pageId: decodeSegment(pageMatch[2] ?? ""),
      subAsset: pageMatch[3],
    });
  }
  const match = GENERIC_COLLECTION_RE.exec(ctx.pathname);
  if (!match) return false;
  const id = decodeSegment(match[1] ?? "");
  const collection = ctx.store.getCollection(id);
  if (!collection) return false;

  const firstPage = collection.pages[0];
  if (firstPage) {
    const dest = `/s/${encodeURIComponent(collection.id)}/p/${encodeURIComponent(firstPage.id)}`;
    ctx.res.writeHead(302, {
      Location: `${dest}${ctx.url.search}`,
      "Cache-Control": "no-store",
    });
    ctx.res.end();
    return true;
  }
  await renderEmptyCollectionHtml(ctx, collection);
  return true;
}
