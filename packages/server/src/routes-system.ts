import type { IncomingMessage, ServerResponse } from "node:http";
import { deriveLiveness, resolveThemePalettes } from "@ryansaxe/pair-protocol";
import type {
  Artifact,
  LivenessState,
  NotificationItem,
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
} from "./document-shell.ts";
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
import {
  buildCollectionBackingIndex,
  isCollectionBackingArtifact,
  listCompactEnrichedThreads,
} from "./overlay-index.ts";
import { capNotificationSummary, compactSearchHit } from "./overlay-wire.ts";
import type { PluginHost } from "./plugins.ts";
import { checkUpstreamReachable } from "./proxy.ts";
import type { SseBroker } from "./sse.ts";
import type { PairStore } from "./storage.ts";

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

const PLUGIN_SYNC_MAX_AGE_MS = 30_000;
const LAST_TARGET_COOKIE = "pair-last";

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
  options?: { readonly hasActiveReviewerState?: boolean },
): Promise<LivenessState> {
  if (artifact.archived) return "archived";
  const upstreamReachable =
    artifact.kind === "url" && artifact.upstreamUrl
      ? await checkUpstreamReachable(artifact.upstreamUrl, upstreamTimeoutMs)
      : undefined;
  return deriveLiveness({
    archived: artifact.archived,
    scratch: artifact.scratch,
    hasActiveReviewerState: options?.hasActiveReviewerState,
    lease: artifact.lease,
    upstreamReachable,
  });
}

const isPluginSyncStale = (dirty: boolean, syncedAtMs: number): boolean =>
  dirty || Date.now() - syncedAtMs >= PLUGIN_SYNC_MAX_AGE_MS;

async function syncPluginNotifications(ctx: ServerRouteContext): Promise<void> {
  if (
    ctx.plugins.listNotificationProviders().length === 0 ||
    !isPluginSyncStale(
      ctx.pluginSync.notificationsDirty,
      ctx.pluginSync.notificationsSyncedAtMs,
    )
  ) {
    return;
  }
  const adjusted = (await ctx.plugins.collectNotifications()).map((item) =>
    ctx.markedReadIds.has(item.id)
      ? Object.assign({}, item, { unread: false })
      : item,
  );
  ctx.indexDb.upsertNotifications(adjusted);
  ctx.pluginSync.notificationsDirty = false;
  ctx.pluginSync.notificationsSyncedAtMs = Date.now();
}

export const formatLastTargetCookie = (targetId: string): string =>
  `${LAST_TARGET_COOKIE}=${encodeURIComponent(targetId)}; Path=/; HttpOnly; SameSite=Lax`;

function readCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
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

interface RootTarget {
  readonly id: string;
  readonly href: string;
  readonly liveness: LivenessState;
  readonly updatedAt: string;
}

function isVisibleRootItem(item: {
  readonly archived: boolean;
  readonly scratch?: boolean;
  readonly parentTargetId?: string;
}): boolean {
  return !item.archived && !item.scratch && !item.parentTargetId;
}

async function listRootTargets(ctx: ServerRouteContext): Promise<RootTarget[]> {
  const targets: RootTarget[] = [];
  const collections = ctx.store.listCollections();
  const backingIndex = buildCollectionBackingIndex(collections);
  for (const art of ctx.store.listArtifacts()) {
    if (
      !isVisibleRootItem(art) ||
      isCollectionBackingArtifact(art, backingIndex)
    ) {
      continue;
    }
    const liveness = await computeArtifactLiveness(art, ctx.upstreamTimeoutMs);
    if (liveness !== "archived") {
      targets.push({
        id: art.id,
        href: `/a/${encodeURIComponent(art.id)}`,
        liveness,
        updatedAt: art.updatedAt,
      });
    }
  }
  for (const col of collections) {
    if (!isVisibleRootItem(col)) continue;
    const liveness = deriveLiveness({
      archived: col.archived,
      scratch: col.scratch,
      lease: col.lease,
    });
    if (liveness !== "archived") {
      targets.push({
        id: col.id,
        href: col.baseHref ?? `/s/${encodeURIComponent(col.id)}`,
        liveness,
        updatedAt: col.updatedAt,
      });
    }
  }
  return targets.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

async function findUnreadLiveTarget(
  ctx: ServerRouteContext,
  liveById: ReadonlyMap<string, RootTarget>,
): Promise<RootTarget | null> {
  if (liveById.size === 0) return null;
  await syncPluginNotifications(ctx);
  for (const item of ctx.indexDb.listNotifications({ unreadOnly: true })
    .items) {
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
  const unread = await findUnreadLiveTarget(ctx, liveById);
  if (unread) return unread;
  const lastId = readCookie(ctx.req.headers.cookie, LAST_TARGET_COOKIE);
  const lastLive = lastId ? liveById.get(lastId) : undefined;
  return (
    lastLive ??
    live[0] ??
    (lastId ? offline.find((t) => t.id === lastId) : undefined) ??
    offline[0] ??
    null
  );
}

function applyAllowedCorsHeaders(ctx: ServerRouteContext): boolean {
  const origin = ctx.req.headers.origin;
  if (!origin) return true;
  if (
    !validateCsrf({
      req: ctx.req,
      port: ctx.getPort(),
      allowedHosts: ctx.getAllowedHosts(),
    }).ok
  ) {
    return false;
  }
  ctx.res.setHeader("Access-Control-Allow-Origin", origin);
  ctx.res.setHeader("Access-Control-Allow-Methods", "GET, PATCH, OPTIONS");
  ctx.res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  ctx.res.setHeader("Vary", "Origin");
  return true;
}

const buildConfigPayload = (config: ServerConfig) => ({
  config,
  palettes: resolveThemePalettes(config.theme),
  themeCss: formatPageThemeCss(config.theme, { surfaceToken: "raise" }),
  overlayThemeCss: formatOverlayThemeCss(config.theme),
});

async function handleConfigRoutes(ctx: ServerRouteContext): Promise<boolean> {
  if (ctx.pathname !== "/api/config" && ctx.pathname !== "/__pair/api/config") {
    return false;
  }
  if (ctx.method === "OPTIONS") {
    if (!applyAllowedCorsHeaders(ctx)) {
      sendError(ctx.res, 403, "Cross-origin request rejected.");
      return true;
    }
    ctx.res.writeHead(204);
    ctx.res.end();
    return true;
  }
  if (ctx.method === "GET") {
    applyAllowedCorsHeaders(ctx);
    sendJson(ctx.res, 200, buildConfigPayload(ctx.getConfig()));
    return true;
  }
  if (ctx.method === "PATCH") {
    applyAllowedCorsHeaders(ctx);
    const updated = saveConfig(
      ServerConfigPatchSchema.parse(await readJsonBody(ctx.req)),
      ctx.configDir,
    );
    ctx.setConfig(updated);
    ctx.sse.broadcast("config:updated", updated);
    sendJson(ctx.res, 200, buildConfigPayload(updated));
    return true;
  }
  return false;
}

export async function handleSystemRoutes(
  ctx: ServerRouteContext,
): Promise<boolean> {
  if (ctx.method === "GET" && ctx.pathname === "/") {
    const isInbox = ctx.url.searchParams.get("inbox") === "1";
    const target = await pickRootTarget(ctx);
    if (target) {
      ctx.res.writeHead(302, {
        Location: isInbox ? `${target.href}${ctx.url.search}` : target.href,
        "Cache-Control": "no-store",
      });
      ctx.res.end();
      return true;
    }
    const cfg = ctx.getConfig();
    sendHtml(
      ctx.res,
      200,
      isInbox
        ? renderInboxPageForTarget({
            theme: cfg.theme,
            threadId: ctx.url.searchParams.get("thread"),
            listAllThreads: () => ctx.store.listAllThreads(),
            overlayScriptUrl: ctx.overlayScriptUrl,
            overlayPrefs: cfg.overlay ?? {},
          })
        : renderEmptyRootHtml(cfg.theme),
    );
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

async function handleSearchQuery(ctx: ServerRouteContext): Promise<void> {
  if (
    ctx.plugins.listSearchAdapters().length > 0 &&
    isPluginSyncStale(ctx.pluginSync.docsDirty, ctx.pluginSync.docsSyncedAtMs)
  ) {
    ctx.indexDb.upsertDocuments(await ctx.plugins.collectSearchDocuments());
    ctx.pluginSync.docsDirty = false;
    ctx.pluginSync.docsSyncedAtMs = Date.now();
  }
  const rawExcl = ctx.url.searchParams.get("includeExcluded");
  const hits = ctx.indexDb
    .search({
      text:
        ctx.url.searchParams.get("q") ?? ctx.url.searchParams.get("text") ?? "",
      namespace: ctx.url.searchParams.get("namespace") ?? undefined,
      includeExcluded: rawExcl === "true" || rawExcl === "1",
      limit: parsePositiveInt(ctx.url.searchParams.get("limit")),
    })
    .map(compactSearchHit);
  sendJson(ctx.res, 200, { hits, pinnedIds: ctx.indexDb.listPinnedIds() });
}

const DISCOVERY_ROUTES: readonly RouteRule[] = [
  {
    methods: ["GET"],
    pattern: /^\/api\/threads$/,
    handle: (ctx) =>
      sendJson(ctx.res, 200, {
        threads: listCompactEnrichedThreads(ctx.store),
      }),
  },
  {
    methods: ["GET"],
    pattern: /^(?:\/__pair)?\/api\/notifications$/,
    handle: handleListNotifications,
  },
  {
    methods: ["POST"],
    pattern: /^(?:\/__pair)?\/api\/notifications\/([^/]+)\/read$/,
    handle: async (ctx, m) => {
      if (isExplicitPreviewRequest(ctx.req, ctx.url)) {
        sendJson(ctx.res, 200, { ok: true, ignored: true });
        return;
      }
      const id = decodeSegment(m[1] ?? "");
      ctx.markedReadIds.add(id);
      ctx.store.markNotificationRead(id);
      ctx.indexDb.markRead(id);
      await ctx.plugins.markProviderNotificationRead(id);
      ctx.sse.broadcast("notification:read", { id });
      sendJson(ctx.res, 200, { ok: true, id });
    },
  },
  {
    methods: ["GET"],
    pattern: /^(?:\/__pair)?\/api\/search$/,
    handle: handleSearchQuery,
  },
  {
    methods: ["POST"],
    pattern: /^(?:\/__pair)?\/api\/search\/([^/]+)\/curation$/,
    handle: async (ctx, m) => {
      const docId = decodeSegment(m[1] ?? "");
      const body = CurationBodySchema.parse(await readJsonBody(ctx.req));
      let nextTier: CurationTier | null = null;
      if (body.tier !== undefined) nextTier = body.tier;
      else if (body.action === "pin") nextTier = "pinned";
      else if (body.action === "exclude") nextTier = "excluded";
      sendJson(ctx.res, 200, {
        ok: true,
        id: docId,
        tier: ctx.indexDb.setCuration(docId, nextTier),
      });
    },
  },
];

export function handleDiscoveryRoutes(
  ctx: ServerRouteContext,
): Promise<boolean> {
  return dispatchRouteRules(ctx, DISCOVERY_ROUTES);
}

async function handleExportArtifact(
  ctx: ServerRouteContext,
  rawId: string,
): Promise<void> {
  const id = decodeSegment(rawId);
  const rawRev = ctx.url.searchParams.get("rev");
  const revisionNum = rawRev === null ? undefined : parsePositiveInt(rawRev);
  if (rawRev !== null && revisionNum === undefined) {
    sendError(ctx.res, 400, "Invalid rev parameter.");
    return;
  }
  const current = ctx.store.readRevision(id, revisionNum);
  if (!current) {
    sendError(ctx.res, 404, "Artifact not found.");
    return;
  }
  const exportContent = buildArtifactExportContent({
    id: current.artifact.id,
    kind: current.revision.kind,
    title: current.title,
    content: current.content,
    data: current.data,
    upstreamUrl: current.artifact.upstreamUrl,
  });
  const tailwindCss =
    current.revision.kind === "url"
      ? undefined
      : await compileTailwindCss(current.content);
  const html = renderArtifactHtml({
    content: exportContent.body,
    title: current.title,
    overlayScriptTag: "",
    data: current.data,
    hasData: current.hasData,
    theme: ctx.getConfig().theme,
    tailwindCss,
    extraHeadStyles: exportContent.extraHeadStyles,
  });
  const safeId = current.artifact.id.replace(/[^a-zA-Z0-9._-]/g, "_");
  const buf = Buffer.from(html, "utf8");
  ctx.res.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": buf.length,
    "Content-Disposition": `attachment; filename="${safeId}-rev-${current.revision.number}.html"`,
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
    methods: ["GET", "HEAD"],
    pattern: /^(?:\/__pair)?\/api\/uploads\/([^/]+)\/([^/]+)$/,
    handle: async (ctx, m) => {
      const att = ctx.store.getAttachment(
        decodeSegment(m[1] ?? ""),
        decodeSegment(m[2] ?? ""),
      );
      if (!att) {
        sendError(ctx.res, 404, "Attachment not found.");
        return;
      }
      await sendContainedFile(ctx.res, {
        req: ctx.req,
        rootDir: ctx.store.stateDir,
        relPath: att.path,
        mimeType: att.mimeType,
        fileName: att.name,
      });
    },
  },
];

export function handleArtifactApiRoutes(
  ctx: ServerRouteContext,
): Promise<boolean> {
  return dispatchRouteRules(ctx, ARTIFACT_API_ROUTES);
}
