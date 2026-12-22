import { deriveLiveness, resolveNamespace } from "@ryansaxe/pair-protocol";
import type { Artifact, LivenessState } from "@ryansaxe/pair-protocol";
import type {
  ArtifactMeta,
  OverlayConfig,
  OverlayOutlineConfig,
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
  parsePositiveInt,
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
): OverlayOutlineConfig | undefined {
  if (artifact.revisions.length <= 1) return undefined;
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

async function renderTsxRevisionHtml(options: {
  ctx: ServerRouteContext;
  result: NonNullable<ReturnType<PairStore["readRevision"]>>;
  queryRev: number | undefined;
  tailwindCss: string;
  overlayScriptTag: string;
  readOnly: boolean;
  snapshotInputs?: Record<string, unknown>;
}): Promise<string> {
  const {
    ctx,
    result,
    queryRev,
    tailwindCss,
    overlayScriptTag,
    readOnly,
    snapshotInputs,
  } = options;
  const meta = toTsxArtifactMeta(result.artifact, result.title);
  const dataRecord = toDataRecord(result.data);
  const theme = ctx.getConfig().theme;
  const shared = {
    data: dataRecord,
    hasData: result.hasData,
    rawData: result.data,
    userKitCss: formatPageThemeCss(theme),
    tailwindCss,
    htmlThemeAttrs: resolveHtmlThemeAttrs(theme),
    overlayHtml: overlayScriptTag,
    readOnly,
    snapshotInputs,
  };
  if (queryRev === undefined) {
    return ctx.tsxCompiler.renderDocument(meta, result.content, shared);
  }
  return ctx.tsxCompiler.renderRevisionDocument(meta, result.revision.number, {
    ...shared,
    source: result.content,
  });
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
    overlayPrefs: ctx.getConfig().overlay,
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

async function serveArtifactRevision(options: {
  ctx: ServerRouteContext;
  artifactId: string;
  revisionNum?: number;
  subPath?: string;
}): Promise<void> {
  await renderStoredArtifactResponse(options);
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
