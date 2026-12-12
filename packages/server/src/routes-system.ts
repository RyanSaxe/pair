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
} from "@ryansaxe/pair-protocol";
import type {
  ArtifactMeta,
  OverlayConfig,
} from "@ryansaxe/pair-protocol/overlay-types";
import { z } from "zod";
import type { ShikiHighlightService } from "./compiler/highlight.ts";
import type { TsxCompiler } from "./compiler/tsx.ts";
import { ServerConfigPatchSchema, saveConfig } from "./config.ts";
import type { ServerConfig } from "./config.ts";
import {
  formatOverlayThemeCss,
  formatPageThemeCss,
  renderArtifactHtml,
  renderEmptyRootHtml,
  renderInboxPageForTarget,
  resolveHtmlThemeAttrs,
} from "./html.ts";
import {
  HttpError,
  buildOverlayInjectionHtml,
  escapeHtml,
  readJsonBody,
  sendError,
  sendHtml,
  sendJson,
  validateCsrf,
} from "./http-utils.ts";
import type { CurationTier, PairIndexDb } from "./index-db.ts";
import type { PluginHost } from "./plugins.ts";
import { checkUpstreamReachable, proxyToUpstream } from "./proxy.ts";
import type { SseBroker } from "./sse.ts";
import {
  AddRevisionInputSchema,
  CreateArtifactInputSchema,
} from "./storage.ts";
import type { PairStore } from "./storage.ts";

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
  readonly markedReadIds: Set<string>;
}

const CurationBodySchema = z.object({
  tier: z.enum(["pinned", "excluded"]).nullable().optional(),
  action: z.enum(["pin", "exclude", "clear"]).optional(),
});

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

function resolveTargetNotificationMeta(
  ctx: ServerRouteContext,
  targetId: string,
): { baseHref: string; providerId: string; namespace: string } {
  const artifact = ctx.store.getArtifact(targetId);
  if (artifact) {
    return {
      baseHref: `/a/${targetId}`,
      providerId: artifact.providerId,
      namespace: resolveNamespace(artifact.namespace, artifact.providerId),
    };
  }
  const collection = ctx.store.getCollection(targetId);
  if (collection) {
    return {
      baseHref: `/s/${targetId}`,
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
  ctx: ServerRouteContext,
  options: {
    targetId: string;
    title: string;
    summary: string;
    category: NotificationCategory;
    fragment?: string;
    href?: string;
    fallbackHref?: string;
    namespace?: string;
    providerId?: string;
  },
): NotificationItem {
  const meta = resolveTargetNotificationMeta(ctx, options.targetId);
  const defaultHref = options.fragment
    ? `${meta.baseHref}#${options.fragment}`
    : meta.baseHref;
  const item = NotificationItemSchema.parse({
    id: `notif-${randomUUID().slice(0, 12)}`,
    providerId: options.providerId ?? meta.providerId,
    namespace: options.namespace ?? meta.namespace,
    targetId: options.targetId,
    title: options.title,
    summary: options.summary,
    category: options.category,
    href: options.href ?? defaultHref,
    fallbackHref: options.fallbackHref ?? meta.baseHref,
    unread: true,
    createdAt: new Date().toISOString(),
  });
  ctx.store.saveNotification(item);
  ctx.indexDb.upsertNotification(item);
  ctx.sse.broadcast("notification:created", item);
  return item;
}

async function syncPluginDocuments(ctx: ServerRouteContext): Promise<void> {
  if (ctx.plugins.listSearchAdapters().length === 0) return;
  const docs = await ctx.plugins.collectSearchDocuments();
  for (const doc of docs) {
    ctx.indexDb.upsertDocument(doc);
  }
}

async function syncPluginNotifications(ctx: ServerRouteContext): Promise<void> {
  if (ctx.plugins.listNotificationProviders().length === 0) return;
  const items = await ctx.plugins.collectNotifications();
  for (const item of items) {
    const adjusted = ctx.markedReadIds.has(item.id)
      ? { ...item, unread: false }
      : item;
    ctx.indexDb.upsertNotification(adjusted);
  }
}

interface RootTarget {
  readonly id: string;
  readonly href: string;
  readonly liveness: LivenessState;
  readonly updatedAt: string;
}

const LAST_TARGET_COOKIE = "pair-last";

function formatLastTargetCookie(targetId: string): string {
  return `${LAST_TARGET_COOKIE}=${encodeURIComponent(targetId)}; Path=/; HttpOnly; SameSite=Lax`;
}

function readCookie(
  cookieHeader: string | undefined,
  name: string,
): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    if (part.slice(0, eq).trim() !== name) continue;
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
      href: `/s/${encodeURIComponent(collection.id)}`,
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

function resolveCurationTier(
  body: z.output<typeof CurationBodySchema>,
): CurationTier | null {
  if (body.tier !== undefined) return body.tier;
  if (body.action === "pin") return "pinned";
  if (body.action === "exclude") return "excluded";
  return null;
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
  const theme = ctx.getConfig().theme;
  const html = isInbox
    ? renderInboxPageForTarget({
        theme,
        threadId: ctx.url.searchParams.get("thread"),
        listAllThreads: () => ctx.store.listAllThreads(),
        overlayScriptUrl: ctx.overlayScriptUrl,
      })
    : renderEmptyRootHtml(theme);
  sendHtml(ctx.res, 200, html);
}

export async function handleSystemRoutes(
  ctx: ServerRouteContext,
): Promise<boolean> {
  const { method, pathname, res } = ctx;

  if (method === "GET" && pathname === "/health") {
    sendJson(res, 200, {
      ok: true,
      status: "ok",
      port: ctx.getPort(),
      uptimeMs: Date.now() - ctx.startedAtMs,
      plugins: ctx.plugins.listPluginIds(),
    });
    return true;
  }

  if (method === "GET" && pathname === "/") {
    await handleRootRequest(ctx);
    return true;
  }

  if (method === "GET" && pathname === "/api/events") {
    ctx.sse.connect(ctx.req, res);
    return true;
  }

  return handleConfigRoutes(ctx);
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
  if (pathname !== "/api/config") return false;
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
    const raw = await readJsonBody(ctx.req);
    const patch = ServerConfigPatchSchema.parse(raw);
    const updated = saveConfig(patch, ctx.configDir);
    ctx.setConfig(updated);
    ctx.sse.broadcast("config:updated", updated);
    sendJson(res, 200, buildConfigPayload(updated));
    return true;
  }
  return false;
}

async function handleListNotifications(ctx: ServerRouteContext): Promise<void> {
  await syncPluginNotifications(ctx);
  const currentTargetId = ctx.url.searchParams.get("targetId") ?? undefined;
  const currentNamespace = ctx.url.searchParams.get("namespace") ?? undefined;
  const unreadOnly = ctx.url.searchParams.get("unreadOnly") === "true";
  const result = ctx.indexDb.listNotifications({
    currentTargetId,
    currentNamespace,
    unreadOnly,
  });
  sendJson(ctx.res, 200, result);
}

async function handleMarkNotificationRead(
  ctx: ServerRouteContext,
  rawId: string,
): Promise<void> {
  const id = decodeSegment(rawId);
  ctx.markedReadIds.add(id);
  ctx.store.markNotificationRead(id);
  ctx.indexDb.markRead(id);
  await ctx.plugins.markProviderNotificationRead(id);
  sendJson(ctx.res, 200, { ok: true, id });
}

function parsePositiveInt(raw: string | null): number | undefined {
  if (!raw) return undefined;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

async function handleSearchQuery(ctx: ServerRouteContext): Promise<void> {
  await syncPluginDocuments(ctx);
  const text =
    ctx.url.searchParams.get("q") ?? ctx.url.searchParams.get("text") ?? "";
  const namespace = ctx.url.searchParams.get("namespace") ?? undefined;
  const rawExcluded = ctx.url.searchParams.get("includeExcluded");
  const includeExcluded = rawExcluded === "true" || rawExcluded === "1";
  const limit = parsePositiveInt(ctx.url.searchParams.get("limit"));
  const hits = ctx.indexDb.search({
    text,
    namespace,
    includeExcluded,
    limit,
  });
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

const DISCOVERY_ROUTES: readonly RouteRule[] = [
  {
    methods: ["GET"],
    pattern: /^\/api\/notifications$/,
    handle: (ctx) => handleListNotifications(ctx),
  },
  {
    methods: ["POST"],
    pattern: /^\/api\/notifications\/([^/]+)\/read$/,
    handle: (ctx, m) => handleMarkNotificationRead(ctx, m[1] ?? ""),
  },
  {
    methods: ["GET"],
    pattern: /^\/api\/search$/,
    handle: (ctx) => handleSearchQuery(ctx),
  },
  {
    methods: ["POST"],
    pattern: /^\/api\/search\/([^/]+)\/curation$/,
    handle: (ctx, m) => handleSearchCuration(ctx, m[1] ?? ""),
  },
];

export function handleDiscoveryRoutes(
  ctx: ServerRouteContext,
): Promise<boolean> {
  return dispatchRouteRules(ctx, DISCOVERY_ROUTES);
}

async function validateTsxOrThrowHttp400(
  compiler: TsxCompiler,
  source: string,
): Promise<void> {
  try {
    await compiler.compile(source);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new HttpError(400, message);
  }
}

async function handleCreateArtifact(ctx: ServerRouteContext): Promise<void> {
  const raw = await readJsonBody(ctx.req);
  const input = CreateArtifactInputSchema.parse(raw);
  if (input.kind === "tsx") {
    await validateTsxOrThrowHttp400(ctx.tsxCompiler, input.content);
  }
  const artifact = ctx.store.createArtifact(input);
  const doc = ctx.store.buildArtifactSearchDocument(artifact);
  ctx.indexDb.upsertDocument(doc);
  const liveness = await computeArtifactLiveness(
    artifact,
    ctx.upstreamTimeoutMs,
  );
  ctx.sse.broadcast("artifact:updated", { artifact, liveness });
  sendJson(ctx.res, 201, {
    artifact,
    liveness,
    href: `/a/${artifact.id}`,
  });
}

async function handleAddRevision(
  ctx: ServerRouteContext,
  artifactId: string,
): Promise<void> {
  const raw = await readJsonBody(ctx.req);
  const input = AddRevisionInputSchema.parse(raw);
  const existing = ctx.store.getArtifact(artifactId);
  if (!existing) {
    sendError(ctx.res, 404, "Artifact not found.");
    return;
  }
  const nextKind = input.kind ?? existing.kind;
  if (nextKind === "tsx") {
    await validateTsxOrThrowHttp400(ctx.tsxCompiler, input.content);
  }
  const artifact = ctx.store.addRevision(artifactId, input);
  if (!artifact) {
    sendError(ctx.res, 404, "Artifact not found.");
    return;
  }
  const doc = ctx.store.buildArtifactSearchDocument(artifact);
  ctx.indexDb.upsertDocument(doc);
  const liveness = await computeArtifactLiveness(
    artifact,
    ctx.upstreamTimeoutMs,
  );
  const revision = artifact.revisions[artifact.revisions.length - 1];
  ctx.sse.broadcast("artifact:updated", { artifact, revision, liveness });
  sendJson(ctx.res, 201, { artifact, revision, liveness });
}

async function handleListArtifacts(ctx: ServerRouteContext): Promise<void> {
  const artifacts = ctx.store.listArtifacts();
  const items = [];
  for (const artifact of artifacts) {
    const liveness = await computeArtifactLiveness(
      artifact,
      ctx.upstreamTimeoutMs,
    );
    items.push({ artifact, liveness, href: `/a/${artifact.id}` });
  }
  sendJson(ctx.res, 200, { artifacts: items });
}

async function handleGetArtifact(
  ctx: ServerRouteContext,
  rawId: string,
): Promise<void> {
  const id = decodeSegment(rawId);
  const current = ctx.store.readRevision(id);
  if (!current) {
    sendError(ctx.res, 404, "Artifact not found.");
    return;
  }
  const liveness = await computeArtifactLiveness(
    current.artifact,
    ctx.upstreamTimeoutMs,
  );
  sendJson(ctx.res, 200, {
    artifact: current.artifact,
    liveness,
    content: current.content,
    ...(current.hasData ? { data: current.data } : {}),
  });
}

function buildArtifactExportContent(options: {
  readonly kind: string;
  readonly title: string;
  readonly content: string;
  readonly upstreamUrl?: string;
}): string {
  if (options.kind === "tsx") {
    return `<main style="max-width:860px;margin:0 auto;padding:36px 24px;font-family:system-ui,-apple-system,sans-serif">
<h1>${escapeHtml(options.title)}</h1>
<pre style="padding:16px;border-radius:8px;overflow-x:auto;background:var(--raise);border:1px solid var(--line)"><code>${escapeHtml(options.content)}</code></pre>
</main>`;
  }
  if (options.kind === "url") {
    const href = options.upstreamUrl ?? options.content.trim();
    let safeLink = false;
    try {
      const parsed = new URL(href);
      safeLink = parsed.protocol === "http:" || parsed.protocol === "https:";
    } catch {
      safeLink = false;
    }
    const body = safeLink
      ? `<a href="${escapeHtml(href)}" rel="noopener noreferrer">${escapeHtml(href)}</a>`
      : escapeHtml(href);
    return `<main style="max-width:860px;margin:0 auto;padding:36px 24px;font-family:system-ui,-apple-system,sans-serif">
<h1>${escapeHtml(options.title)}</h1>
<p>${body}</p>
</main>`;
  }
  return options.content;
}

function handleExportArtifact(ctx: ServerRouteContext, rawId: string): void {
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
  const html = renderArtifactHtml({
    content: exportContent,
    title: current.title,
    overlayScriptTag: "",
    data: current.data,
    hasData: current.hasData,
    theme: ctx.getConfig().theme,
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
    pattern: /^\/api\/artifacts$/,
    handle: (ctx) => handleListArtifacts(ctx),
  },
  {
    methods: ["POST"],
    pattern: /^\/api\/artifacts$/,
    handle: (ctx) => handleCreateArtifact(ctx),
  },
  {
    methods: ["GET"],
    pattern: /^\/api\/artifacts\/([^/]+)\/export$/,
    handle: (ctx, m) => handleExportArtifact(ctx, m[1] ?? ""),
  },
  {
    methods: ["POST"],
    pattern: /^\/api\/artifacts\/([^/]+)\/revisions$/,
    handle: (ctx, m) => handleAddRevision(ctx, decodeSegment(m[1] ?? "")),
  },
  {
    methods: ["PUT"],
    pattern: /^\/api\/artifacts\/([^/]+)$/,
    handle: (ctx, m) => handleAddRevision(ctx, decodeSegment(m[1] ?? "")),
  },
  {
    methods: ["GET"],
    pattern: /^\/api\/artifacts\/([^/]+)$/,
    handle: (ctx, m) => handleGetArtifact(ctx, m[1] ?? ""),
  },
];

export function handleArtifactApiRoutes(
  ctx: ServerRouteContext,
): Promise<boolean> {
  return dispatchRouteRules(ctx, ARTIFACT_API_ROUTES);
}

function toDataRecord(value: unknown): Record<string, unknown> {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return { ...value };
  }
  return {};
}

function tryOrigin(rawUrl: string | undefined): string | undefined {
  if (!rawUrl) return undefined;
  try {
    return new URL(rawUrl).origin;
  } catch {
    return undefined;
  }
}

function buildArtifactOverlayConfig(options: {
  artifact: Artifact;
  title: string;
  revision: number;
  liveness: LivenessState;
  themeCss?: string;
}): OverlayConfig {
  const { artifact, title, revision, liveness, themeCss } = options;
  const proxyOrigin =
    artifact.kind === "url" ? tryOrigin(artifact.upstreamUrl) : undefined;
  return {
    artifactId: artifact.id,
    title,
    apiBase: `/__pair/api/artifacts/${encodeURIComponent(artifact.id)}`,
    revision,
    hasPrevious: artifact.revisions.length > 1,
    liveness,
    namespace: resolveNamespace(artifact.namespace, artifact.providerId),
    ...(themeCss ? { themeCss } : {}),
    ...(proxyOrigin ? { proxyOrigin } : {}),
  };
}

function toTsxArtifactMeta(artifact: Artifact, title: string): ArtifactMeta {
  return {
    artifactId: artifact.id,
    title,
    format: "tsx",
    hasPrevious: artifact.revisions.length > 1,
    revision: artifact.currentRevision,
    createdAt: artifact.createdAt,
    updatedAt: artifact.updatedAt,
  };
}

async function serveTsxModule(options: {
  ctx: ServerRouteContext;
  artifactId: string;
  revisionNum?: number;
  previous?: boolean;
}): Promise<void> {
  const { ctx, artifactId, revisionNum, previous } = options;
  const artifact = ctx.store.getArtifact(artifactId);
  if (!artifact) {
    sendError(ctx.res, 404, "Artifact not found.");
    return;
  }
  let targetRev = revisionNum;
  if (previous) {
    const prevEntry = artifact.revisions[artifact.revisions.length - 2];
    targetRev = prevEntry?.number;
  } else if (targetRev === undefined) {
    targetRev = parsePositiveInt(ctx.url.searchParams.get("rev"));
  }
  const read = ctx.store.readRevision(artifactId, targetRev);
  if (!read || read.revision.kind !== "tsx") {
    sendError(ctx.res, 404, "TSX revision not found.");
    return;
  }
  const cacheKey = `${artifactId}:rev:${read.revision.number}`;
  const code = await ctx.tsxCompiler.compileModule(read.content, cacheKey);
  const buf = Buffer.from(code, "utf8");
  ctx.res.writeHead(200, {
    "Access-Control-Allow-Origin": "*",
    "Content-Type": "application/javascript; charset=utf-8",
    "Content-Length": buf.length,
    "Cache-Control": "no-cache",
  });
  ctx.res.end(buf);
}

async function serveArtifactRevision(options: {
  ctx: ServerRouteContext;
  artifactId: string;
  revisionNum?: number;
  subPath?: string;
}): Promise<void> {
  const { ctx, artifactId, revisionNum, subPath } = options;
  const result = ctx.store.readRevision(artifactId, revisionNum);
  if (!result) {
    sendError(ctx.res, 404, "Artifact revision not found.");
    return;
  }
  if (!subPath || subPath === "/") {
    ctx.res.setHeader("Set-Cookie", formatLastTargetCookie(artifactId));
  }
  const liveness = await computeArtifactLiveness(
    result.artifact,
    ctx.upstreamTimeoutMs,
  );
  const overlayConfig = buildArtifactOverlayConfig({
    artifact: result.artifact,
    title: result.title,
    revision: result.revision.number,
    liveness,
    themeCss: formatOverlayThemeCss(ctx.getConfig().theme),
  });
  const overlayScriptTag = buildOverlayInjectionHtml(overlayConfig, {
    scriptUrl: ctx.overlayScriptUrl,
  });

  if (result.artifact.kind === "url") {
    const upstreamUrl = result.artifact.upstreamUrl ?? result.content.trim();
    await proxyToUpstream({
      req: ctx.req,
      res: ctx.res,
      upstreamUrl,
      overlayScriptTag,
      subPath,
      search: ctx.url.search,
      timeoutMs: ctx.upstreamTimeoutMs,
    });
    return;
  }

  if (result.revision.kind === "tsx") {
    const meta = toTsxArtifactMeta(result.artifact, result.title);
    const dataRecord = toDataRecord(result.data);
    const theme = ctx.getConfig().theme;
    const userKitCss = formatPageThemeCss(theme);
    const htmlThemeAttrs = resolveHtmlThemeAttrs(theme);
    const html =
      revisionNum === undefined
        ? await ctx.tsxCompiler.renderDocument(meta, result.content, {
            data: dataRecord,
            hasData: result.hasData,
            rawData: result.data,
            userKitCss,
            htmlThemeAttrs,
            overlayHtml: overlayScriptTag,
          })
        : await ctx.tsxCompiler.renderRevisionDocument(
            meta,
            result.revision.number,
            {
              source: result.content,
              data: dataRecord,
              hasData: result.hasData,
              rawData: result.data,
              userKitCss,
              htmlThemeAttrs,
              overlayHtml: overlayScriptTag,
            },
          );
    sendHtml(ctx.res, 200, html);
    return;
  }

  const html = renderArtifactHtml({
    content: result.content,
    title: result.title,
    overlayScriptTag,
    data: result.data,
    hasData: result.hasData,
    theme: ctx.getConfig().theme,
  });
  sendHtml(ctx.res, 200, html);
}

function serveRevisionDataJson(
  ctx: ServerRouteContext,
  artifactId: string,
  revisionNum?: number,
): boolean {
  const read = ctx.store.readRevision(artifactId, revisionNum);
  if (!read || !read.hasData) {
    sendError(ctx.res, 404, "Revision data not found.");
    return true;
  }
  sendJson(ctx.res, 200, read.data);
  return true;
}

const ARTIFACT_VIEW_ROUTES: readonly RouteRule[] = [
  {
    methods: ["GET"],
    pattern: /^\/a\/([^/]+)\/rev\/(\d+)\/module\.js$/,
    handle: (ctx, m) =>
      serveTsxModule({
        ctx,
        artifactId: decodeSegment(m[1] ?? ""),
        revisionNum: Number(m[2]),
      }),
  },
  {
    methods: ["GET"],
    pattern: /^\/a\/([^/]+)\/previous\/module\.js$/,
    handle: (ctx, m) =>
      serveTsxModule({
        ctx,
        artifactId: decodeSegment(m[1] ?? ""),
        previous: true,
      }),
  },
  {
    methods: ["GET"],
    pattern: /^\/a\/([^/]+)\/module\.js$/,
    handle: (ctx, m) =>
      serveTsxModule({
        ctx,
        artifactId: decodeSegment(m[1] ?? ""),
      }),
  },
  {
    methods: ["GET"],
    pattern: /^\/a\/([^/]+)\/rev\/(\d+)\/data\.json$/,
    handle: (ctx, m) => {
      serveRevisionDataJson(ctx, decodeSegment(m[1] ?? ""), Number(m[2]));
    },
  },
  {
    methods: ["GET"],
    pattern: /^\/a\/([^/]+)\/data\.json$/,
    handle: (ctx, m) => {
      serveRevisionDataJson(ctx, decodeSegment(m[1] ?? ""));
    },
  },
  {
    methods: ["GET"],
    pattern: /^\/a\/([^/]+)\/rev\/(\d+)$/,
    handle: (ctx, m) =>
      serveArtifactRevision({
        ctx,
        artifactId: decodeSegment(m[1] ?? ""),
        revisionNum: Number(m[2]),
      }),
  },
  {
    methods: ["GET", "POST"],
    pattern: /^\/a\/([^/]+)(\/.*)?$/,
    handle: (ctx, m) =>
      serveArtifactRevision({
        ctx,
        artifactId: decodeSegment(m[1] ?? ""),
        subPath: m[2] || undefined,
      }),
  },
];

export function handleArtifactViewRoutes(
  ctx: ServerRouteContext,
): Promise<boolean> {
  return dispatchRouteRules(ctx, ARTIFACT_VIEW_ROUTES);
}
