import { deriveLiveness, resolveNamespace } from "@ryansaxe/pair-protocol";
import type {
  Artifact,
  Collection,
  LivenessState,
} from "@ryansaxe/pair-protocol";
import type {
  ArtifactMeta,
  OverlayConfig,
  OverlayOutlineConfig,
  OverlayOutlinePage,
  OverlayRevisionEntry,
} from "@ryansaxe/pair-protocol/overlay-types";
import { compileTailwindCss } from "./compiler/tailwind.ts";
import {
  formatOverlayThemeCss,
  formatPageThemeCss,
  renderArtifactHtml,
  resolveHtmlThemeAttrs,
} from "./html.ts";
import {
  buildOverlayInjectionHtml,
  escapeHtml,
  parsePositiveInt,
  sendError,
  sendHtml,
  sendJson,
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
  const outline = buildArtifactOutlineConfig(artifact, revision);
  const isPastRevision = revision < artifact.currentRevision;
  return {
    artifactId: artifact.id,
    title,
    apiBase: `/__pair/api/artifacts/${encodeURIComponent(artifact.id)}`,
    revision,
    hasPrevious: artifact.revisions.length > 1,
    liveness,
    namespace: resolveNamespace(artifact.namespace, artifact.providerId),
    ...(isPastRevision ? { readOnlyNotes: true } : {}),
    ...(outline ? { outline } : {}),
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

export async function serveTsxModule(options: {
  ctx: ServerRouteContext;
  artifactId: string;
  revisionNum?: number;
}): Promise<void> {
  const { ctx, artifactId, revisionNum } = options;
  const artifact = ctx.store.getArtifact(artifactId);
  if (!artifact) {
    sendError(ctx.res, 404, "Artifact not found.");
    return;
  }
  const targetRev =
    revisionNum ?? parsePositiveInt(ctx.url.searchParams.get("rev"));
  const read = ctx.store.readRevision(artifactId, targetRev);
  if (!read || read.revision.kind !== "tsx") {
    sendError(ctx.res, 404, "TSX revision not found.");
    return;
  }
  const code = await ctx.tsxCompiler.compileModule(
    read.content,
    `${artifactId}:rev:${read.revision.number}`,
  );
  const buf = Buffer.from(code, "utf8");
  ctx.res.writeHead(200, {
    "Access-Control-Allow-Origin": "*",
    "Content-Type": "application/javascript; charset=utf-8",
    "Content-Length": buf.length,
    "Cache-Control": "no-cache",
  });
  ctx.res.end(buf);
}

async function renderTsxRevisionHtml(options: {
  ctx: ServerRouteContext;
  result: NonNullable<ReturnType<PairStore["readRevision"]>>;
  queryRev: number | undefined;
  tailwindCss: string;
  overlayScriptTag: string;
  readOnly: boolean;
  snapshotInputs?: Record<string, unknown>;
}): Promise<string> {
  const { ctx, result, queryRev } = options;
  const theme = ctx.getConfig().theme;
  return ctx.tsxCompiler.renderDocument(
    toTsxArtifactMeta(result.artifact, result.title),
    result.content,
    {
      data: toDataRecord(result.data),
      ...(queryRev === undefined ? {} : { revision: result.revision.number }),
      hasData: result.hasData,
      rawData: result.data,
      userKitCss: formatPageThemeCss(theme),
      tailwindCss: options.tailwindCss,
      htmlThemeAttrs: resolveHtmlThemeAttrs(theme),
      overlayHtml: options.overlayScriptTag,
      overlayScriptUrl: ctx.overlayScriptUrl,
      readOnly: options.readOnly,
      snapshotInputs: options.snapshotInputs,
    },
  );
}

function buildArtifactOverlayScriptTag(options: {
  ctx: ServerRouteContext;
  result: NonNullable<ReturnType<PairStore["readRevision"]>>;
  liveness: LivenessState;
  override?: OverlayConfig;
}): string {
  const { ctx, result, liveness, override } = options;
  const overlayConfig =
    override ??
    buildArtifactOverlayConfig({
      artifact: result.artifact,
      title: result.title,
      revision: result.revision.number,
      liveness,
      themeCss: formatOverlayThemeCss(ctx.getConfig().theme),
    });
  return buildOverlayInjectionHtml(overlayConfig, {
    scriptUrl: ctx.overlayScriptUrl,
    overlayPrefs: ctx.getConfig().overlay ?? {},
  });
}

async function renderStoredHtmlOrTsxResponse(options: {
  ctx: ServerRouteContext;
  result: NonNullable<ReturnType<PairStore["readRevision"]>>;
  queryRev: number | undefined;
  overlayConfig?: OverlayConfig;
}): Promise<void> {
  const { ctx, result, queryRev, overlayConfig } = options;
  const overlayScriptTag = buildArtifactOverlayScriptTag({
    ctx,
    result,
    liveness: await computeArtifactLiveness(
      result.artifact,
      ctx.upstreamTimeoutMs,
    ),
    override: overlayConfig,
  });
  const readOnly = result.revision.number < result.artifact.currentRevision;
  const snapshotInputs = readOnly
    ? (ctx.store.readRevisionInputs(
        result.artifact.id,
        result.revision.number,
      ) ?? {})
    : undefined;
  const tailwindCss = await compileTailwindCss(result.content);
  const html =
    result.revision.kind === "tsx"
      ? await renderTsxRevisionHtml({
          ctx,
          result,
          queryRev,
          tailwindCss,
          overlayScriptTag,
          readOnly,
          snapshotInputs,
        })
      : renderArtifactHtml({
          content: result.content,
          title: result.title,
          overlayScriptTag,
          data: result.data,
          hasData: result.hasData,
          theme: ctx.getConfig().theme,
          tailwindCss,
          readOnly,
          snapshotInputs,
        });
  sendHtml(ctx.res, 200, html);
}

export async function renderStoredArtifactResponse(options: {
  ctx: ServerRouteContext;
  artifactId: string;
  revisionNum?: number;
  subPath?: string;
  cookieTargetId?: string;
  overlayConfig?: OverlayConfig;
}): Promise<boolean> {
  const { ctx, artifactId, subPath } = options;
  const queryRev =
    options.revisionNum === undefined
      ? parsePositiveInt(ctx.url.searchParams.get("rev"))
      : options.revisionNum;
  const result = ctx.store.readRevision(artifactId, queryRev);
  if (!result) {
    sendError(ctx.res, 404, "Artifact revision not found.");
    return true;
  }
  if (!subPath || subPath === "/") {
    ctx.res.setHeader(
      "Set-Cookie",
      formatLastTargetCookie(options.cookieTargetId ?? artifactId),
    );
  }
  if (result.artifact.kind === "url") {
    await proxyToUpstream({
      req: ctx.req,
      res: ctx.res,
      upstreamUrl: result.artifact.upstreamUrl ?? result.content.trim(),
      overlayScriptTag: () =>
        buildArtifactOverlayScriptTag({
          ctx,
          result,
          liveness: deriveLiveness({
            archived: result.artifact.archived,
            lease: result.artifact.lease,
            upstreamReachable: true,
          }),
          override: options.overlayConfig,
        }),
      mountPrefix: `/a/${encodeURIComponent(result.artifact.id)}`,
      bypassPrefixes: ctx.plugins.listRoutePrefixes(),
      subPath,
      search: ctx.url.search,
      timeoutMs: ctx.upstreamTimeoutMs,
    });
    return true;
  }
  if (ctx.method !== "GET" && ctx.method !== "HEAD") {
    sendError(ctx.res, 405, "Method not allowed.");
    return true;
  }
  await renderStoredHtmlOrTsxResponse({
    ctx,
    result,
    queryRev,
    overlayConfig: options.overlayConfig,
  });
  return true;
}

export function serveRevisionDataJson(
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
      serveRevisionDataJson(
        ctx,
        decodeSegment(m[1] ?? ""),
        parsePositiveInt(ctx.url.searchParams.get("rev")),
      );
    },
  },
  {
    methods: ["GET"],
    pattern: /^\/a\/([^/]+)\/rev\/(\d+)$/,
    handle: (ctx, m) => {
      const artifactId = decodeSegment(m[1] ?? "");
      const revisionNum = Number(m[2]);
      const read = ctx.store.readRevision(artifactId, revisionNum);
      if (!read) {
        sendError(ctx.res, 404, "Artifact revision not found.");
        return;
      }
      const nextParams = new URLSearchParams(ctx.url.searchParams);
      if (revisionNum === read.artifact.currentRevision) {
        nextParams.delete("rev");
      } else {
        nextParams.set("rev", String(revisionNum));
      }
      const qs = nextParams.toString();
      const base = `/a/${encodeURIComponent(artifactId)}`;
      ctx.res.writeHead(302, {
        Location: qs ? `${base}?${qs}` : base,
        "Cache-Control": "no-store",
      });
      ctx.res.end();
    },
  },
  {
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"],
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
    overlayPrefs: ctx.getConfig().overlay ?? {},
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
