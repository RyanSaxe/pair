/**
 * Unified artifact and collection view routes, outline builders, and shared
 * OverlayConfig builder.
 */
import { resolveNamespace } from "@ryansaxe/pair-protocol";
import type {
  Artifact,
  Collection,
  LivenessState,
} from "@ryansaxe/pair-protocol";
import type {
  OverlayConfig,
  OverlayOutlineConfig,
  OverlayOutlinePage,
  OverlayRevisionEntry,
} from "@ryansaxe/pair-protocol/overlay-types";
import { deriveTargetLiveness } from "./archive-targets.ts";
import { compileTailwindCss } from "./compiler/tailwind.ts";
import {
  formatOverlayThemeCss,
  formatPageThemeCss,
  renderArtifactHtml,
  resolveHtmlThemeAttrs,
} from "./document-shell.ts";
import {
  buildOverlayInjectionHtml,
  escapeHtml,
  isBrowserPageGet,
  parsePositiveInt,
  sendError,
  sendHtml,
  sendRedirect,
  stripQueryParam,
} from "./http-utils.ts";
import { proxyToUpstream } from "./proxy.ts";
import {
  computeArtifactLiveness,
  decodeSegment,
  dispatchRouteRules,
  formatLastTargetCookie,
} from "./routes-system.ts";
import type { RouteRule, ServerRouteContext } from "./routes-system.ts";
import type { PairStore } from "./storage.ts";

type RevisionRead = NonNullable<ReturnType<PairStore["readRevision"]>>;

const ALL_PROXY_METHODS = [
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "OPTIONS",
  "HEAD",
] as const;
const COLLECTION_PROXY_METHODS = new Set<string>(ALL_PROXY_METHODS);
const GENERIC_COLLECTION_RE = /^\/s\/([^/]+)$/;
const GENERIC_COLLECTION_PAGE_RE = /^\/s\/([^/]+)\/p\/([^/]+)(\/.*)?$/;

const toDataRecord = (v: unknown): Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? { ...v } : {};

const tryOrigin = (rawUrl: string | undefined): string | undefined => {
  if (!rawUrl) return undefined;
  try {
    return new URL(rawUrl).origin;
  } catch {
    return undefined;
  }
};

function wrapOverlayTag(
  ctx: ServerRouteContext,
  config: OverlayConfig,
): string {
  return buildOverlayInjectionHtml(config, {
    scriptUrl: ctx.overlayScriptUrl,
    overlayPrefs: ctx.getConfig().overlay ?? {},
  });
}

function buildTargetOverlayConfig(
  ctx: ServerRouteContext,
  target: Pick<
    Artifact | Collection,
    "id" | "title" | "namespace" | "providerId"
  >,
  opts: {
    readonly title?: string;
    readonly revision: number;
    readonly hasPrevious: boolean;
    readonly liveness: LivenessState;
    readonly readOnlyNotes?: boolean;
    readonly proxyOrigin?: string;
    readonly outline?: OverlayOutlineConfig;
  },
): OverlayConfig {
  const themeCss = formatOverlayThemeCss(ctx.getConfig().theme);
  return {
    artifactId: target.id,
    title: opts.title ?? target.title,
    apiBase: `/__pair/api/artifacts/${encodeURIComponent(target.id)}`,
    revision: opts.revision,
    hasPrevious: opts.hasPrevious,
    liveness: opts.liveness,
    namespace: resolveNamespace(target.namespace, target.providerId),
    ...(opts.readOnlyNotes ? { readOnlyNotes: true } : {}),
    ...(opts.outline ? { outline: opts.outline } : {}),
    ...(themeCss ? { themeCss } : {}),
    ...(opts.proxyOrigin ? { proxyOrigin: opts.proxyOrigin } : {}),
  };
}

export function buildArtifactRevisionEntries(
  artifact: Artifact,
  currentRevision: number,
  buildHref: (revision: number, isLatest: boolean) => string,
): OverlayRevisionEntry[] {
  const latest = artifact.currentRevision;
  const out: OverlayRevisionEntry[] = [];
  for (const rev of artifact.revisions.toSorted(
    (a, b) => b.number - a.number,
  )) {
    const entry: OverlayRevisionEntry = {
      revision: rev.number,
      createdAt: rev.createdAt,
      href: buildHref(rev.number, rev.number === latest),
    };
    if (rev.summary) entry.summary = rev.summary;
    if (rev.round !== undefined) entry.round = rev.round;
    if (rev.number === currentRevision) entry.current = true;
    out.push(entry);
  }
  return out;
}

export function buildArtifactOutlineConfig(
  artifact: Artifact,
  revision: number,
): OverlayOutlineConfig {
  const latestHref = `/a/${encodeURIComponent(artifact.id)}`;
  return {
    kind: "artifact",
    id: artifact.id,
    title: artifact.title,
    currentRevision: revision,
    latestRevision: artifact.currentRevision,
    latestHref,
    pages: [
      {
        id: artifact.id,
        title: artifact.title,
        href: latestHref,
        current: true,
        latestRevision: artifact.currentRevision,
        currentRevision: revision,
        revisions: buildArtifactRevisionEntries(
          artifact,
          revision,
          (rev, isLatest) =>
            isLatest ? latestHref : `${latestHref}?rev=${rev}`,
        ),
      },
    ],
  };
}

export function buildCollectionOutline(opts: {
  ctx: ServerRouteContext;
  collection: Collection;
  activePageId: string;
  activeRevision: number;
}): OverlayOutlineConfig {
  const { ctx, collection, activePageId, activeRevision } = opts;
  const cid = encodeURIComponent(collection.id);
  let latestRevision = 1;
  let latestHref = `/s/${cid}/p/${encodeURIComponent(activePageId)}`;

  const pages: OverlayOutlinePage[] = collection.pages.map((page) => {
    const href = `/s/${cid}/p/${encodeURIComponent(page.id)}`;
    const backing = ctx.store.getArtifact(page.artifactId);
    const current = page.id === activePageId;
    const pageLatest = backing?.currentRevision ?? 1;
    const pageCurrent = current ? activeRevision : pageLatest;
    if (current) {
      latestRevision = pageLatest;
      latestHref = href;
    }
    return {
      id: page.id,
      title: page.title,
      href,
      ...(current ? { current: true } : {}),
      latestRevision: pageLatest,
      currentRevision: pageCurrent,
      revisions: backing
        ? buildArtifactRevisionEntries(backing, pageCurrent, (rev, isLatest) =>
            isLatest ? href : `${href}?rev=${rev}`,
          )
        : [
            {
              revision: 1,
              createdAt: collection.updatedAt,
              href,
              ...(current ? { current: true } : {}),
            },
          ],
    };
  });
  return {
    kind: "collection",
    id: collection.id,
    title: collection.title,
    currentRevision: activeRevision,
    latestRevision,
    latestHref,
    pages,
  };
}

async function serveTsxModule(
  ctx: ServerRouteContext,
  artifactId: string,
  revisionNum?: number,
): Promise<void> {
  if (!ctx.store.getArtifact(artifactId)) {
    sendError(ctx.res, 404, "Artifact not found.");
    return;
  }
  const read = ctx.store.readRevision(
    artifactId,
    revisionNum ?? parsePositiveInt(ctx.url.searchParams.get("rev")),
  );
  if (!read || read.revision.kind !== "tsx") {
    sendError(ctx.res, 404, "TSX revision not found.");
    return;
  }
  const buf = Buffer.from(
    await ctx.tsxCompiler.compileModule(
      read.content,
      `${artifactId}:rev:${read.revision.number}`,
    ),
    "utf8",
  );
  ctx.res.writeHead(200, {
    "Access-Control-Allow-Origin": "*",
    "Content-Type": "application/javascript; charset=utf-8",
    "Content-Length": buf.length,
    "Cache-Control": "no-cache",
  });
  ctx.res.end(buf);
}

function serveRevisionDataJson(
  ctx: ServerRouteContext,
  artifactId: string,
  revisionNum?: number,
): void {
  const read = ctx.store.readRevision(artifactId, revisionNum);
  if (!read?.hasData) {
    sendError(ctx.res, 404, "Revision data not found.");
    return;
  }
  const body = JSON.stringify(read.data);
  ctx.res.writeHead(200, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  ctx.res.end(body);
}

function buildArtifactOverlayTag(
  ctx: ServerRouteContext,
  result: RevisionRead,
  opts: { readonly liveness: LivenessState; readonly override?: OverlayConfig },
): string {
  const art = result.artifact;
  return wrapOverlayTag(
    ctx,
    opts.override ??
      buildTargetOverlayConfig(ctx, art, {
        title: result.title,
        revision: result.revision.number,
        hasPrevious: art.revisions.length > 1,
        liveness: opts.liveness,
        readOnlyNotes: result.revision.number < art.currentRevision,
        proxyOrigin:
          art.kind === "url" ? tryOrigin(art.upstreamUrl) : undefined,
        outline: buildArtifactOutlineConfig(art, result.revision.number),
      }),
  );
}

async function renderStoredHtmlOrTsx(opts: {
  ctx: ServerRouteContext;
  result: RevisionRead;
  queryRev?: number;
  dataUrl: string;
  overlayConfig?: OverlayConfig;
}): Promise<void> {
  const { ctx, result, queryRev, dataUrl, overlayConfig } = opts;
  const art = result.artifact;
  const theme = ctx.getConfig().theme;
  const overlayScriptTag = buildArtifactOverlayTag(ctx, result, {
    liveness: await computeArtifactLiveness(art, ctx.upstreamTimeoutMs),
    override: overlayConfig,
  });
  const readOnly = result.revision.number < art.currentRevision;
  const snapshotInputs = readOnly
    ? (ctx.store.readRevisionInputs(art.id, result.revision.number) ?? {})
    : undefined;
  const common = {
    hasData: result.hasData,
    dataUrl,
    tailwindCss: await compileTailwindCss(result.content),
    readOnly,
    snapshotInputs,
  };
  const html =
    result.revision.kind === "tsx"
      ? await ctx.tsxCompiler.renderDocument(
          {
            artifactId: art.id,
            title: result.title,
            format: "tsx",
            hasPrevious: art.revisions.length > 1,
            revision: art.currentRevision,
            createdAt: art.createdAt,
            updatedAt: art.updatedAt,
          },
          result.content,
          {
            ...common,
            data: toDataRecord(result.data),
            ...(queryRev === undefined
              ? {}
              : { revision: result.revision.number }),
            rawData: result.data,
            userKitCss: formatPageThemeCss(theme),
            htmlThemeAttrs: resolveHtmlThemeAttrs(theme),
            overlayHtml: overlayScriptTag,
            overlayScriptUrl: ctx.overlayScriptUrl,
          },
        )
      : renderArtifactHtml({
          ...common,
          content: result.content,
          title: result.title,
          overlayScriptTag,
          data: result.data,
          theme,
        });
  sendHtml(ctx.res, 200, html);
}

async function serveUrlArtifact(opts: {
  readonly ctx: ServerRouteContext;
  readonly result: RevisionRead;
  readonly mountBase?: string;
  readonly subPath?: string;
  readonly overlayConfig?: OverlayConfig;
}): Promise<boolean> {
  const { ctx, result, mountBase, subPath, overlayConfig } = opts;
  const base = mountBase ?? `/a/${encodeURIComponent(result.artifact.id)}`;
  if (!subPath && (ctx.method === "GET" || ctx.method === "HEAD")) {
    sendRedirect(ctx.res, `${base.replace(/\/+$/, "")}/${ctx.url.search}`, 307);
    return true;
  }
  await proxyToUpstream({
    req: ctx.req,
    res: ctx.res,
    upstreamUrl: result.artifact.upstreamUrl ?? result.content.trim(),
    overlayScriptTag: () =>
      buildArtifactOverlayTag(ctx, result, {
        liveness: deriveTargetLiveness(ctx.store, result.artifact, {
          upstreamReachable: true,
        }),
        override: overlayConfig,
      }),
    mountBase: base,
    bypassPrefixes: ctx.plugins.listRoutePrefixes(),
    subPath,
    search: ctx.url.search,
    timeoutMs: ctx.upstreamTimeoutMs,
  });
  return true;
}

function resolveArtifactDataUrl(
  result: RevisionRead,
  queryRev: number | undefined,
  explicit?: string,
): string {
  if (explicit) return explicit;
  const enc = encodeURIComponent(result.artifact.id);
  return queryRev === undefined
    ? `/a/${enc}/data.json`
    : `/a/${enc}/rev/${result.revision.number}/data.json`;
}

async function renderStoredArtifactResponse(opts: {
  ctx: ServerRouteContext;
  artifactId: string;
  revisionNum?: number;
  subPath?: string;
  mountBase?: string;
  dataUrl?: string;
  cookieTargetId?: string;
  overlayConfig?: OverlayConfig;
}): Promise<boolean> {
  const { ctx, artifactId, subPath } = opts;
  const queryRev =
    opts.revisionNum ?? parsePositiveInt(ctx.url.searchParams.get("rev"));
  const result = ctx.store.readRevision(artifactId, queryRev);
  if (!result) {
    sendError(ctx.res, 404, "Artifact revision not found.");
    return true;
  }
  if (!subPath || subPath === "/") {
    ctx.res.setHeader(
      "Set-Cookie",
      formatLastTargetCookie(opts.cookieTargetId ?? artifactId),
    );
  }
  if (result.artifact.kind === "url") {
    return serveUrlArtifact({
      ctx,
      result,
      mountBase: opts.mountBase,
      subPath,
      overlayConfig: opts.overlayConfig,
    });
  }
  if (ctx.method !== "GET" && ctx.method !== "HEAD") {
    sendError(ctx.res, 405, "Method not allowed.");
    return true;
  }
  await renderStoredHtmlOrTsx({
    ctx,
    result,
    queryRev,
    dataUrl: resolveArtifactDataUrl(result, queryRev, opts.dataUrl),
    overlayConfig: opts.overlayConfig,
  });
  return true;
}

const ARTIFACT_VIEW_ROUTES: readonly RouteRule[] = [
  {
    methods: ["GET"],
    pattern: /^\/a\/([^/]+)(?:\/rev\/(\d+))?\/module\.js$/,
    handle: (ctx, m) =>
      serveTsxModule(
        ctx,
        decodeSegment(m[1] ?? ""),
        m[2] ? Number(m[2]) : undefined,
      ),
  },
  {
    methods: ["GET"],
    pattern: /^\/a\/([^/]+)(?:\/rev\/(\d+))?\/data\.json$/,
    handle: (ctx, m) =>
      serveRevisionDataJson(
        ctx,
        decodeSegment(m[1] ?? ""),
        m[2] ? Number(m[2]) : parsePositiveInt(ctx.url.searchParams.get("rev")),
      ),
  },
  {
    methods: ["GET"],
    pattern: /^\/a\/([^/]+)\/rev\/(\d+)$/,
    handle: (ctx, m) => {
      const id = decodeSegment(m[1] ?? "");
      const rev = Number(m[2]);
      const read = ctx.store.readRevision(id, rev);
      if (!read) {
        sendError(ctx.res, 404, "Artifact revision not found.");
        return;
      }
      const params = new URLSearchParams(ctx.url.searchParams);
      if (rev === read.artifact.currentRevision) params.delete("rev");
      else params.set("rev", String(rev));
      const qs = params.toString();
      const base = `/a/${encodeURIComponent(id)}`;
      sendRedirect(ctx.res, qs ? `${base}?${qs}` : base);
    },
  },
  {
    methods: ALL_PROXY_METHODS,
    pattern: /^\/a\/([^/]+)(\/.*)?$/,
    handle: async (ctx, m) => {
      await renderStoredArtifactResponse({
        ctx,
        artifactId: decodeSegment(m[1] ?? ""),
        subPath: m[2] || undefined,
      });
    },
  },
];

export function handleArtifactViewRoutes(
  ctx: ServerRouteContext,
): Promise<boolean> {
  return dispatchRouteRules(ctx, ARTIFACT_VIEW_ROUTES);
}

function buildCollectionBaseOverlay(opts: {
  readonly ctx: ServerRouteContext;
  readonly collection: Collection;
  readonly pageId?: string;
  readonly read?: RevisionRead;
  readonly liveness: LivenessState;
}): OverlayConfig {
  const { ctx, collection, pageId, read, liveness } = opts;
  const revision = read ? read.revision.number : collection.round;
  return buildTargetOverlayConfig(ctx, collection, {
    revision,
    hasPrevious: read
      ? read.artifact.revisions.length > 1
      : collection.round > 1,
    liveness,
    readOnlyNotes: read ? revision < read.artifact.currentRevision : undefined,
    proxyOrigin:
      read?.artifact.kind === "url"
        ? tryOrigin(read.artifact.upstreamUrl)
        : undefined,
    outline:
      read && pageId
        ? buildCollectionOutline({
            ctx,
            collection,
            activePageId: pageId,
            activeRevision: revision,
          })
        : undefined,
  });
}

async function buildCollectionOverlayConfig(opts: {
  readonly ctx: ServerRouteContext;
  readonly collection: Collection;
  readonly pageId?: string;
  readonly read?: RevisionRead;
}): Promise<OverlayConfig> {
  const { ctx, collection, pageId, read } = opts;
  const revision = read ? read.revision.number : collection.round;
  const liveness = deriveTargetLiveness(ctx.store, collection);
  const baseConfig = buildCollectionBaseOverlay({
    ctx,
    collection,
    pageId,
    read,
    liveness,
  });
  const overrides = await ctx.plugins
    .getPlugin(collection.providerId)
    ?.getOverlayConfig?.({
      collection,
      ...(pageId ? { pageId } : {}),
      revision,
      liveness,
      baseConfig,
    });
  return overrides
    ? {
        ...baseConfig,
        ...overrides,
        artifactId: baseConfig.artifactId,
        apiBase: baseConfig.apiBase,
      }
    : baseConfig;
}

async function handleNonUrlPageSubAsset(
  ctx: ServerRouteContext,
  artifactId: string,
  subPath: string | undefined,
): Promise<"handled" | "not_found" | "continue"> {
  if (ctx.method === "GET" && subPath === "/module.js") {
    await serveTsxModule(ctx, artifactId);
    return "handled";
  }
  if (ctx.method === "GET" && subPath === "/data.json") {
    serveRevisionDataJson(
      ctx,
      artifactId,
      parsePositiveInt(ctx.url.searchParams.get("rev")),
    );
    return "handled";
  }
  if (subPath && subPath !== "/") return "not_found";
  return ctx.method === "GET" || ctx.method === "HEAD"
    ? "continue"
    : "not_found";
}

function collectionDefaultPath(col: Collection, search: string): string {
  const cid = encodeURIComponent(col.id);
  const firstId = col.pages[0]?.id;
  return `${firstId ? `/s/${cid}/p/${encodeURIComponent(firstId)}` : `/s/${cid}`}${search}`;
}

async function handleGenericCollectionPage(opts: {
  readonly ctx: ServerRouteContext;
  readonly collectionId: string;
  readonly pageId: string;
  readonly subPath: string | undefined;
}): Promise<boolean> {
  const { ctx, collectionId, pageId, subPath } = opts;
  const collection = ctx.store.getCollection(collectionId);
  if (!collection) return false;
  const page = collection.pages.find((entry) => entry.id === pageId);
  if (!page) {
    if (!isBrowserPageGet(ctx.req, ctx.method, subPath)) return false;
    const qs = stripQueryParam(ctx.url.search, "rev");
    sendRedirect(ctx.res, collectionDefaultPath(collection, qs));
    return true;
  }
  if (ctx.store.getArtifact(page.artifactId)?.kind !== "url") {
    const outcome = await handleNonUrlPageSubAsset(
      ctx,
      page.artifactId,
      subPath,
    );
    if (outcome !== "continue") return outcome === "handled";
  }
  const queryRev = parsePositiveInt(ctx.url.searchParams.get("rev"));
  const read = ctx.store.readRevision(page.artifactId, queryRev);
  if (!read) {
    sendError(ctx.res, 404, "Collection page revision not found.");
    return true;
  }
  const overlayConfig = await buildCollectionOverlayConfig({
    ctx,
    collection,
    pageId: page.id,
    read,
  });
  const mountBase = `/s/${encodeURIComponent(collection.id)}/p/${encodeURIComponent(page.id)}`;
  return renderStoredArtifactResponse({
    ctx,
    artifactId: page.artifactId,
    revisionNum: read.revision.number,
    subPath: read.artifact.kind === "url" ? subPath : undefined,
    mountBase,
    dataUrl:
      queryRev === undefined
        ? `${mountBase}/data.json`
        : `${mountBase}/data.json?rev=${read.revision.number}`,
    cookieTargetId: collection.id,
    overlayConfig,
  });
}

async function handleGenericCollectionRoot(
  ctx: ServerRouteContext,
  id: string,
): Promise<boolean> {
  const collection = ctx.store.getCollection(id);
  if (!collection) return false;
  if (collection.pages[0]) {
    sendRedirect(ctx.res, collectionDefaultPath(collection, ctx.url.search));
    return true;
  }
  const overlayConfig = await buildCollectionOverlayConfig({ ctx, collection });
  sendHtml(
    ctx.res,
    200,
    renderArtifactHtml({
      content: `<main style="max-width:780px;margin:0 auto;padding:36px 24px;font-family:system-ui,-apple-system,sans-serif"><h1>${escapeHtml(collection.title)}</h1><p>No pages published yet.</p></main>`,
      title: collection.title,
      overlayScriptTag: wrapOverlayTag(ctx, overlayConfig),
      hasData: false,
      theme: ctx.getConfig().theme,
    }),
  );
  return true;
}

export async function handleGenericCollectionFallback(
  ctx: ServerRouteContext,
): Promise<boolean> {
  const pageMatch = GENERIC_COLLECTION_PAGE_RE.exec(ctx.pathname);
  if (pageMatch) {
    return COLLECTION_PROXY_METHODS.has(ctx.method)
      ? handleGenericCollectionPage({
          ctx,
          collectionId: decodeSegment(pageMatch[1] ?? ""),
          pageId: decodeSegment(pageMatch[2] ?? ""),
          subPath: pageMatch[3] || undefined,
        })
      : false;
  }
  const match =
    ctx.method === "GET" ? GENERIC_COLLECTION_RE.exec(ctx.pathname) : null;
  return match
    ? handleGenericCollectionRoot(ctx, decodeSegment(match[1] ?? ""))
    : false;
}
