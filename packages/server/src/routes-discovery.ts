import { z } from "zod";
import { compileTailwindCss } from "./compiler/tailwind.ts";
import { buildArtifactExportContent, renderArtifactHtml } from "./html.ts";
import {
  isExplicitPreviewRequest,
  parsePositiveInt,
  readJsonBody,
  sendContainedFile,
  sendError,
  sendJson,
} from "./http-utils.ts";
import type { CurationTier } from "./index-db.ts";
import {
  decodeSegment,
  dispatchRouteRules,
  syncPluginNotifications,
} from "./routes-system.ts";
import type { RouteRule, ServerRouteContext } from "./routes-system.ts";
import { listEnrichedThreads } from "./thread-meta.ts";

const CurationBodySchema = z.object({
  tier: z.enum(["pinned", "excluded"]).nullable().optional(),
  action: z.enum(["pin", "exclude", "clear"]).optional(),
});

async function syncPluginDocuments(ctx: ServerRouteContext): Promise<void> {
  if (ctx.plugins.listSearchAdapters().length === 0) return;
  const docs = await ctx.plugins.collectSearchDocuments();
  for (const doc of docs) {
    ctx.indexDb.upsertDocument(doc);
  }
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
    pattern: /^\/api\/artifacts\/([^/]+)\/export$/,
    handle: (ctx, m) => handleExportArtifact(ctx, m[1] ?? ""),
  },
  {
    methods: ["GET"],
    pattern: /^\/api\/uploads\/([^/]+)\/([^/]+)$/,
    handle: (ctx, m) => handleDownloadUpload(ctx, m[1] ?? "", m[2] ?? ""),
  },
];

export function handleArtifactApiRoutes(
  ctx: ServerRouteContext,
): Promise<boolean> {
  return dispatchRouteRules(ctx, ARTIFACT_API_ROUTES);
}
