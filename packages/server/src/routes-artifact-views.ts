import { resolveNamespace } from "@ryansaxe/pair-protocol";
import type { Artifact, LivenessState } from "@ryansaxe/pair-protocol";
import type {
  ArtifactMeta,
  OverlayConfig,
  OverlayOutlineConfig,
  OverlayRevisionEntry,
} from "@ryansaxe/pair-protocol/overlay-types";
import { deriveTargetLiveness } from "./archive-targets.ts";
import { compileTailwindCss } from "./compiler/tailwind.ts";
import {
  formatOverlayThemeCss,
  formatPageThemeCss,
  renderArtifactHtml,
  resolveHtmlThemeAttrs,
} from "./html.ts";
import {
  buildOverlayInjectionHtml,
  parsePositiveInt,
  sendError,
  sendHtml,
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

export function tryOrigin(rawUrl: string | undefined): string | undefined {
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
  dataUrl: string;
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
      dataUrl: options.dataUrl,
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
  dataUrl: string;
  overlayConfig?: OverlayConfig;
}): Promise<void> {
  const { ctx, result, queryRev, dataUrl, overlayConfig } = options;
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
          dataUrl,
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
          dataUrl,
          theme: ctx.getConfig().theme,
          tailwindCss,
          readOnly,
          snapshotInputs,
        });
  sendHtml(ctx.res, 200, html);
}

function proxyStoredUrlArtifact(options: {
  readonly ctx: ServerRouteContext;
  readonly result: NonNullable<ReturnType<PairStore["readRevision"]>>;
  readonly mountBase?: string;
  readonly subPath?: string;
  readonly overlayConfig?: OverlayConfig;
}): Promise<void> {
  const { ctx, result, subPath } = options;
  return proxyToUpstream({
    req: ctx.req,
    res: ctx.res,
    upstreamUrl: result.artifact.upstreamUrl ?? result.content.trim(),
    overlayScriptTag: () =>
      buildArtifactOverlayScriptTag({
        ctx,
        result,
        liveness: deriveTargetLiveness(ctx.store, result.artifact, {
          upstreamReachable: true,
        }),
        override: options.overlayConfig,
      }),
    mountBase:
      options.mountBase ?? `/a/${encodeURIComponent(result.artifact.id)}`,
    bypassPrefixes: ctx.plugins.listRoutePrefixes(),
    subPath,
    search: ctx.url.search,
    timeoutMs: ctx.upstreamTimeoutMs,
  });
}

function resolveArtifactDataUrl(options: {
  readonly artifactId: string;
  readonly revisionNumber: number;
  readonly queryRev: number | undefined;
  readonly explicitDataUrl?: string;
}): string {
  if (options.explicitDataUrl) return options.explicitDataUrl;
  const encodedId = encodeURIComponent(options.artifactId);
  return options.queryRev === undefined
    ? `/a/${encodedId}/data.json`
    : `/a/${encodedId}/rev/${options.revisionNumber}/data.json`;
}

function redirectUrlArtifactRootIfNeeded(options: {
  readonly ctx: ServerRouteContext;
  readonly artifactId: string;
  readonly mountBase?: string;
  readonly subPath?: string;
}): boolean {
  const { ctx, subPath } = options;
  if (subPath || (ctx.method !== "GET" && ctx.method !== "HEAD")) {
    return false;
  }
  const targetBase =
    options.mountBase ?? `/a/${encodeURIComponent(options.artifactId)}`;
  const location = `${targetBase.replace(/\/+$/, "")}/${ctx.url.search}`;
  ctx.res.writeHead(307, { Location: location, "Cache-Control": "no-store" });
  ctx.res.end();
  return true;
}

export async function renderStoredArtifactResponse(options: {
  ctx: ServerRouteContext;
  artifactId: string;
  revisionNum?: number;
  subPath?: string;
  mountBase?: string;
  dataUrl?: string;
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
    if (
      redirectUrlArtifactRootIfNeeded({
        ctx,
        artifactId: result.artifact.id,
        mountBase: options.mountBase,
        subPath,
      })
    ) {
      return true;
    }
    await proxyStoredUrlArtifact({
      ctx,
      result,
      mountBase: options.mountBase,
      subPath,
      overlayConfig: options.overlayConfig,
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
    dataUrl: resolveArtifactDataUrl({
      artifactId: result.artifact.id,
      revisionNumber: result.revision.number,
      queryRev,
      explicitDataUrl: options.dataUrl,
    }),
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
  const body = JSON.stringify(read.data);
  ctx.res.writeHead(200, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  ctx.res.end(body);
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
