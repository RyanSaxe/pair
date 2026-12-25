import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  NotificationItemSchema,
  deriveLiveness,
  resolveNamespace,
  resolveThemePalettes,
} from "@ryansaxe/pair-protocol";
import type {
  Artifact,
  LivenessState,
  NotificationCategory,
  NotificationItem,
  Thread,
} from "@ryansaxe/pair-protocol";
import { z } from "zod";
import type { ShikiHighlightService } from "./compiler/highlight.ts";
import { compileTailwindCss } from "./compiler/tailwind.ts";
import type { TsxCompiler } from "./compiler/tsx.ts";
import { ServerConfigPatchSchema, saveConfig } from "./config.ts";
import type { ServerConfig } from "./config.ts";
import {
  buildArtifactExportContent,
  formatOverlayThemeCss,
  formatPageThemeCss,
  renderArtifactHtml,
  renderEmptyRootHtml,
  renderInboxPageForTarget,
} from "./html.ts";
import {
  HttpError,
  isExplicitPreviewRequest,
  parsePositiveInt,
  readJsonBody,
  sendContainedFile,
  sendError,
  sendHtml,
  sendJson,
  validateCsrf,
} from "./http-utils.ts";
import type { CurationTier, PairIndexDb } from "./index-db.ts";
import { capNotificationSummary, compactSearchHit } from "./overlay-wire.ts";
import type { PluginHost } from "./plugins.ts";
import { checkUpstreamReachable } from "./proxy.ts";
import type { SseBroker } from "./sse.ts";
import type { PairStore } from "./storage.ts";
import { listEnrichedThreads, resolveThreadMeta } from "./thread-meta.ts";

export interface HubRpcRequest {
  readonly method: string;
  readonly params?: unknown;
}

export interface HubRpcResponse {
  readonly ok: boolean;
  readonly result?: unknown;
  readonly error?: string;
  readonly statusCode?: number;
}

export type HubRpcHandler = (
  request: HubRpcRequest,
) => Promise<HubRpcResponse> | HubRpcResponse;

export interface PluginSyncState {
  docsDirty: boolean;
  docsSyncedAtMs: number;
  notificationsDirty: boolean;
  notificationsSyncedAtMs: number;
}

export interface ServerRouteContext {
  readonly req: IncomingMessage;
  readonly res: ServerResponse;
  readonly url: URL;
  readonly pathname: string;
  readonly method: string;
  readonly store: PairStore;
  readonly indexDb: PairIndexDb;
  readonly sse: SseBroker;
  readonly plugins: PluginHost;
  readonly tsxCompiler: TsxCompiler;
  readonly highlighter: ShikiHighlightService;
  readonly configDir: string;
  readonly env: NodeJS.ProcessEnv;
  readonly maxUploadBytes: number;
  readonly overlayScriptUrl: string;
  readonly overlayBundle?: string;
  readonly upstreamTimeoutMs?: number;
  readonly startedAtMs: number;
  readonly getPort: () => number;
  readonly getAllowedHosts: () => ReadonlySet<string>;
  readonly getConfig: () => ServerConfig;
  readonly setConfig: (next: ServerConfig) => void;
  readonly requestShutdown: () => Promise<void>;
  readonly markedReadIds: Set<string>;
  readonly pluginSync: PluginSyncState;
  readonly rpcHandler?: HubRpcHandler;
  readonly rpcToken?: string;
}

export interface RouteRule {
  readonly methods: readonly string[];
  readonly pattern: RegExp;
  readonly handle: (
    ctx: ServerRouteContext,
    match: RegExpExecArray,
  ) => Promise<void> | void;
}

export async function dispatchRouteRules(
  ctx: ServerRouteContext,
  rules: readonly RouteRule[],
): Promise<boolean> {
  for (const rule of rules) {
    if (!rule.methods.includes(ctx.method)) continue;
    const match = rule.pattern.exec(ctx.pathname);
    if (match) {
      await rule.handle(ctx, match);
      return true;
    }
  }
  return false;
}

export function decodeSegment(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new HttpError(400, "Malformed URL path segment.");
  }
}

export async function computeArtifactLiveness(
  artifact: Artifact,
  upstreamTimeoutMs?: number,
): Promise<LivenessState> {
  if (artifact.archived) return "archived";
  if (artifact.kind === "url" && artifact.upstreamUrl) {
    const upstreamReachable = await checkUpstreamReachable(
      artifact.upstreamUrl,
      upstreamTimeoutMs,
    );
    return deriveLiveness({
      archived: artifact.archived,
      lease: artifact.lease,
      upstreamReachable,
    });
  }
  return deriveLiveness({
    archived: artifact.archived,
    lease: artifact.lease,
  });
}

export interface TargetNotificationHub {
  readonly store: PairStore;
  readonly indexDb: PairIndexDb;
  readonly sse: SseBroker;
}

function resolveTargetNotificationMeta(
  hub: TargetNotificationHub,
  targetId: string,
): { baseHref: string; providerId: string; namespace: string } {
  const artifact = hub.store.getArtifact(targetId);
  if (artifact) {
    return {
      baseHref: `/a/${targetId}`,
      providerId: artifact.providerId,
      namespace: resolveNamespace(artifact.namespace, artifact.providerId),
    };
  }
  const collection = hub.store.getCollection(targetId);
  if (collection) {
    return {
      baseHref: collection.baseHref ?? `/s/${targetId}`,
      providerId: collection.providerId,
      namespace: resolveNamespace(collection.namespace, collection.providerId),
    };
  }
  return {
    baseHref: `/a/${targetId}`,
    providerId: "artifact",
    namespace: "artifact",
  };
}

export function createTargetNotification(
  hub: TargetNotificationHub,
  options: {
    targetId: string;
    title: string;
    summary: string;
    category: NotificationCategory;
    fragment?: string;
    thread?: Thread;
    href?: string;
    fallbackHref?: string;
    namespace?: string;
    providerId?: string;
  },
): NotificationItem {
  let defaultHref: string;
  let defaultFallbackHref: string;
  let defaultProviderId: string;
  let defaultNamespace: string;
  if (options.thread) {
    const meta = resolveThreadMeta(hub.store, options.thread);
    defaultHref = meta.href;
    defaultFallbackHref = meta.fallbackHref;
    defaultProviderId = meta.providerId;
    defaultNamespace = meta.namespace;
  } else {
    const meta = resolveTargetNotificationMeta(hub, options.targetId);
    defaultHref = options.fragment
      ? `${meta.baseHref}#${options.fragment}`
      : meta.baseHref;
    defaultFallbackHref = meta.baseHref;
    defaultProviderId = meta.providerId;
    defaultNamespace = meta.namespace;
  }
  const item = NotificationItemSchema.parse({
    id: `notif-${randomUUID().slice(0, 12)}`,
    providerId: options.providerId ?? defaultProviderId,
    namespace: options.namespace ?? defaultNamespace,
    targetId: options.targetId,
    title: options.title,
    summary: options.summary.trim() || options.title,
    category: options.category,
    href: options.href ?? defaultHref,
    fallbackHref: options.fallbackHref ?? defaultFallbackHref,
    unread: true,
    createdAt: new Date().toISOString(),
  });
  hub.store.saveNotification(item);
  hub.indexDb.upsertNotification(item);
  hub.sse.broadcast("notification:created", item);
  return item;
}

const PLUGIN_SYNC_MAX_AGE_MS = 30_000;

function isPluginSyncStale(dirty: boolean, syncedAtMs: number): boolean {
  return dirty || Date.now() - syncedAtMs >= PLUGIN_SYNC_MAX_AGE_MS;
}

export async function syncPluginNotifications(
  ctx: ServerRouteContext,
): Promise<void> {
  if (ctx.plugins.listNotificationProviders().length === 0) return;
  const sync = ctx.pluginSync;
  if (
    !isPluginSyncStale(sync.notificationsDirty, sync.notificationsSyncedAtMs)
  ) {
    return;
  }
  const adjusted: NotificationItem[] = [];
  for (const item of await ctx.plugins.collectNotifications()) {
    adjusted.push(
      ctx.markedReadIds.has(item.id) ? { ...item, unread: false } : item,
    );
  }
  ctx.indexDb.upsertNotifications(adjusted);
  sync.notificationsDirty = false;
  sync.notificationsSyncedAtMs = Date.now();
}

interface RootTarget {
  readonly id: string;
  readonly href: string;
  readonly liveness: LivenessState;
  readonly updatedAt: string;
}

const LAST_TARGET_COOKIE = "pair-last";

export function formatLastTargetCookie(targetId: string): string {
  return `${LAST_TARGET_COOKIE}=${encodeURIComponent(targetId)}; Path=/; HttpOnly; SameSite=Lax`;
}

function readCookie(
  cookieHeader: string | undefined,
  name: string,
): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0 || part.slice(0, eq).trim() !== name) continue;
    const raw = part.slice(eq + 1).trim();
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return null;
}

async function listRootTargets(ctx: ServerRouteContext): Promise<RootTarget[]> {
  const targets: RootTarget[] = [];
  for (const artifact of ctx.store.listArtifacts()) {
    const liveness = await computeArtifactLiveness(
      artifact,
      ctx.upstreamTimeoutMs,
    );
    targets.push({
      id: artifact.id,
      href: `/a/${encodeURIComponent(artifact.id)}`,
      liveness,
      updatedAt: artifact.updatedAt,
    });
  }
  for (const collection of ctx.store.listCollections()) {
    const liveness = deriveLiveness({
      archived: collection.archived,
      lease: collection.lease,
    });
    targets.push({
      id: collection.id,
      href: collection.baseHref ?? `/s/${encodeURIComponent(collection.id)}`,
      liveness,
      updatedAt: collection.updatedAt,
    });
  }
  return targets.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

async function findUnreadLiveTarget(
  ctx: ServerRouteContext,
  liveById: ReadonlyMap<string, RootTarget>,
): Promise<RootTarget | null> {
  if (liveById.size === 0) return null;
  await syncPluginNotifications(ctx);
  const unread = ctx.indexDb.listNotifications({ unreadOnly: true }).items;
  for (const item of unread) {
    const match = liveById.get(item.targetId);
    if (match) return match;
  }
  return null;
}

async function pickRootTarget(
  ctx: ServerRouteContext,
): Promise<RootTarget | null> {
  const targets = await listRootTargets(ctx);
  const live = targets.filter((t) => t.liveness === "live");
  const offline = targets.filter((t) => t.liveness === "offline");
  if (live.length === 0 && offline.length === 0) return null;

  const liveById = new Map(live.map((t) => [t.id, t]));
  const unreadLive = await findUnreadLiveTarget(ctx, liveById);
  if (unreadLive) return unreadLive;

  const lastId = readCookie(ctx.req.headers.cookie, LAST_TARGET_COOKIE);
  const lastLive = lastId ? liveById.get(lastId) : undefined;
  if (lastLive) return lastLive;
  if (live[0]) return live[0];

  const lastOffline = lastId ? offline.find((t) => t.id === lastId) : undefined;
  return lastOffline ?? offline[0] ?? null;
}

async function handleRootRequest(ctx: ServerRouteContext): Promise<void> {
  const isInbox = ctx.url.searchParams.get("inbox") === "1";
  const target = await pickRootTarget(ctx);
  if (target) {
    const location = isInbox ? `${target.href}${ctx.url.search}` : target.href;
    ctx.res.writeHead(302, { Location: location, "Cache-Control": "no-store" });
    ctx.res.end();
    return;
  }
  const cfg = ctx.getConfig();
  const theme = cfg.theme;
  const html = isInbox
    ? renderInboxPageForTarget({
        theme,
        threadId: ctx.url.searchParams.get("thread"),
        listAllThreads: () => ctx.store.listAllThreads(),
        overlayScriptUrl: ctx.overlayScriptUrl,
        overlayPrefs: cfg.overlay ?? {},
      })
    : renderEmptyRootHtml(theme);
  sendHtml(ctx.res, 200, html);
}

function applyAllowedCorsHeaders(ctx: ServerRouteContext): boolean {
  const origin = ctx.req.headers.origin;
  if (!origin) return true;
  const check = validateCsrf({
    req: ctx.req,
    port: ctx.getPort(),
    allowedHosts: ctx.getAllowedHosts(),
  });
  if (!check.ok) return false;
  ctx.res.setHeader("Access-Control-Allow-Origin", origin);
  ctx.res.setHeader("Access-Control-Allow-Methods", "GET, PATCH, OPTIONS");
  ctx.res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  ctx.res.setHeader("Vary", "Origin");
  return true;
}

function buildConfigPayload(config: ServerConfig): {
  config: ServerConfig;
  palettes: ReturnType<typeof resolveThemePalettes>;
  themeCss: string;
  overlayThemeCss: string;
} {
  return {
    config,
    palettes: resolveThemePalettes(config.theme),
    themeCss: formatPageThemeCss(config.theme),
    overlayThemeCss: formatOverlayThemeCss(config.theme),
  };
}

async function handleConfigRoutes(ctx: ServerRouteContext): Promise<boolean> {
  const { method, pathname, res } = ctx;
  if (pathname !== "/api/config" && pathname !== "/__pair/api/config") {
    return false;
  }
  if (method === "OPTIONS") {
    if (!applyAllowedCorsHeaders(ctx)) {
      sendError(res, 403, "Cross-origin request rejected.");
      return true;
    }
    res.writeHead(204);
    res.end();
    return true;
  }
  if (method === "GET") {
    applyAllowedCorsHeaders(ctx);
    sendJson(res, 200, buildConfigPayload(ctx.getConfig()));
    return true;
  }
  if (method === "PATCH") {
    applyAllowedCorsHeaders(ctx);
    const patch = ServerConfigPatchSchema.parse(await readJsonBody(ctx.req));
    const updated = saveConfig(patch, ctx.configDir);
    ctx.setConfig(updated);
    ctx.sse.broadcast("config:updated", updated);
    sendJson(res, 200, buildConfigPayload(updated));
    return true;
  }
  return false;
}

export async function handleSystemRoutes(
  ctx: ServerRouteContext,
): Promise<boolean> {
  if (ctx.method === "GET" && ctx.pathname === "/") {
    await handleRootRequest(ctx);
    return true;
  }
  if (
    ctx.method === "GET" &&
    (ctx.pathname === "/api/events" || ctx.pathname === "/__pair/api/events")
  ) {
    ctx.sse.connect(ctx.req, ctx.res);
    return true;
  }
  return handleConfigRoutes(ctx);
}

const CurationBodySchema = z.object({
  tier: z.enum(["pinned", "excluded"]).nullable().optional(),
  action: z.enum(["pin", "exclude", "clear"]).optional(),
});

async function syncPluginDocuments(ctx: ServerRouteContext): Promise<void> {
  if (ctx.plugins.listSearchAdapters().length === 0) return;
  const sync = ctx.pluginSync;
  if (!isPluginSyncStale(sync.docsDirty, sync.docsSyncedAtMs)) return;
  ctx.indexDb.upsertDocuments(await ctx.plugins.collectSearchDocuments());
  sync.docsDirty = false;
  sync.docsSyncedAtMs = Date.now();
}

function resolveCurationTier(
  body: z.output<typeof CurationBodySchema>,
): CurationTier | null {
  if (body.tier !== undefined) return body.tier;
  if (body.action === "pin") return "pinned";
  if (body.action === "exclude") return "excluded";
  return null;
}

async function handleListNotifications(ctx: ServerRouteContext): Promise<void> {
  await syncPluginNotifications(ctx);
  const result = ctx.indexDb.listNotifications({
    currentTargetId: ctx.url.searchParams.get("targetId") ?? undefined,
    currentNamespace: ctx.url.searchParams.get("namespace") ?? undefined,
    unreadOnly: ctx.url.searchParams.get("unreadOnly") === "true",
  });
  const items = result.items.map(capNotificationSummary);
  if (ctx.url.searchParams.get("compact") === "1") {
    sendJson(ctx.res, 200, { items, unreadCount: result.unreadCount });
    return;
  }
  const byId = new Map(items.map((item) => [item.id, item]));
  const mapCapped = (item: NotificationItem): NotificationItem =>
    byId.get(item.id) ?? capNotificationSummary(item);
  sendJson(ctx.res, 200, {
    items,
    here: result.here.map(mapCapped),
    elsewhere: result.elsewhere.map(mapCapped),
    unreadCount: result.unreadCount,
  });
}

async function handleMarkNotificationRead(
  ctx: ServerRouteContext,
  rawId: string,
): Promise<void> {
  if (isExplicitPreviewRequest(ctx.req, ctx.url)) {
    sendJson(ctx.res, 200, { ok: true, ignored: true });
    return;
  }
  const id = decodeSegment(rawId);
  ctx.markedReadIds.add(id);
  ctx.store.markNotificationRead(id);
  ctx.indexDb.markRead(id);
  await ctx.plugins.markProviderNotificationRead(id);
  ctx.sse.broadcast("notification:read", { id });
  sendJson(ctx.res, 200, { ok: true, id });
}

async function handleSearchQuery(ctx: ServerRouteContext): Promise<void> {
  await syncPluginDocuments(ctx);
  const text =
    ctx.url.searchParams.get("q") ?? ctx.url.searchParams.get("text") ?? "";
  const namespace = ctx.url.searchParams.get("namespace") ?? undefined;
  const rawExcluded = ctx.url.searchParams.get("includeExcluded");
  const includeExcluded = rawExcluded === "true" || rawExcluded === "1";
  const limit = parsePositiveInt(ctx.url.searchParams.get("limit"));
  const hits = ctx.indexDb
    .search({ text, namespace, includeExcluded, limit })
    .map(compactSearchHit);
  sendJson(ctx.res, 200, { hits, pinnedIds: ctx.indexDb.listPinnedIds() });
}

async function handleSearchCuration(
  ctx: ServerRouteContext,
  rawId: string,
): Promise<void> {
  const docId = decodeSegment(rawId);
  const raw = await readJsonBody(ctx.req);
  const parsed = CurationBodySchema.parse(raw);
  const tier = ctx.indexDb.setCuration(docId, resolveCurationTier(parsed));
  sendJson(ctx.res, 200, { ok: true, id: docId, tier });
}

const DISCOVERY_ROUTES: readonly RouteRule[] = [
  {
    methods: ["GET"],
    pattern: /^\/api\/threads$/,
    handle: (ctx) => {
      sendJson(ctx.res, 200, { threads: listEnrichedThreads(ctx.store) });
    },
  },
  {
    methods: ["GET"],
    pattern: /^(?:\/__pair)?\/api\/notifications$/,
    handle: (ctx) => handleListNotifications(ctx),
  },
  {
    methods: ["POST"],
    pattern: /^(?:\/__pair)?\/api\/notifications\/([^/]+)\/read$/,
    handle: (ctx, m) => handleMarkNotificationRead(ctx, m[1] ?? ""),
  },
  {
    methods: ["GET"],
    pattern: /^(?:\/__pair)?\/api\/search$/,
    handle: (ctx) => handleSearchQuery(ctx),
  },
  {
    methods: ["POST"],
    pattern: /^(?:\/__pair)?\/api\/search\/([^/]+)\/curation$/,
    handle: (ctx, m) => handleSearchCuration(ctx, m[1] ?? ""),
  },
];

export function handleDiscoveryRoutes(
  ctx: ServerRouteContext,
): Promise<boolean> {
  return dispatchRouteRules(ctx, DISCOVERY_ROUTES);
}

function handleDownloadUpload(
  ctx: ServerRouteContext,
  rawTargetId: string,
  rawAttachmentId: string,
): Promise<void> {
  const targetId = decodeSegment(rawTargetId);
  const attachmentId = decodeSegment(rawAttachmentId);
  const attachment = ctx.store.getAttachment(targetId, attachmentId);
  if (!attachment) {
    sendError(ctx.res, 404, "Attachment not found.");
    return Promise.resolve();
  }
  return sendContainedFile(ctx.res, {
    rootDir: ctx.store.stateDir,
    relPath: attachment.path,
    mimeType: attachment.mimeType,
    fileName: attachment.name,
  });
}

async function handleExportArtifact(
  ctx: ServerRouteContext,
  rawId: string,
): Promise<void> {
  const id = decodeSegment(rawId);
  const rawRev = ctx.url.searchParams.get("rev");
  let revisionNum: number | undefined;
  if (rawRev !== null) {
    revisionNum = parsePositiveInt(rawRev);
    if (revisionNum === undefined) {
      sendError(ctx.res, 400, "Invalid rev parameter.");
      return;
    }
  }
  const current = ctx.store.readRevision(id, revisionNum);
  if (!current) {
    sendError(ctx.res, 404, "Artifact not found.");
    return;
  }
  const exportContent = buildArtifactExportContent({
    kind: current.revision.kind,
    title: current.title,
    content: current.content,
    upstreamUrl: current.artifact.upstreamUrl,
  });
  const tailwindCss =
    current.revision.kind === "url"
      ? undefined
      : await compileTailwindCss(current.content);
  const html = renderArtifactHtml({
    content: exportContent,
    title: current.title,
    overlayScriptTag: "",
    data: current.data,
    hasData: current.hasData,
    theme: ctx.getConfig().theme,
    tailwindCss,
  });
  const safeId = current.artifact.id.replace(/[^a-zA-Z0-9._-]/g, "_");
  const filename = `${safeId}-rev-${current.revision.number}.html`;
  const buf = Buffer.from(html, "utf8");
  ctx.res.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": buf.length,
    "Content-Disposition": `attachment; filename="${filename}"`,
    "Cache-Control": "no-store",
  });
  ctx.res.end(buf);
}

const ARTIFACT_API_ROUTES: readonly RouteRule[] = [
  {
    methods: ["GET"],
    pattern: /^(?:\/__pair)?\/api\/artifacts\/([^/]+)\/export$/,
    handle: (ctx, m) => handleExportArtifact(ctx, m[1] ?? ""),
  },
  {
    methods: ["GET"],
    pattern: /^(?:\/__pair)?\/api\/uploads\/([^/]+)\/([^/]+)$/,
    handle: (ctx, m) => handleDownloadUpload(ctx, m[1] ?? "", m[2] ?? ""),
  },
];

export function handleArtifactApiRoutes(
  ctx: ServerRouteContext,
): Promise<boolean> {
  return dispatchRouteRules(ctx, ARTIFACT_API_ROUTES);
}
