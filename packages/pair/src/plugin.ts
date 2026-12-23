import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import type { ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type {
  PairPlugin,
  PairPluginContext,
  PluginSnapshotQueryInput,
  ThemeConfig,
} from "@ryansaxe/pair-protocol";
import type { SnapshotSummary } from "@ryansaxe/pair-protocol/overlay-types";
import { TsxCompiler, compileTailwindCss } from "@ryansaxe/pair-server";
import type {
  ExtendedPluginContext,
  PairIndexDb,
  PairPluginFactoryContext,
  PairServerHandle,
  PairStore,
  PluginRoute,
  PluginRouteContext,
  ServerConfig,
  SseBroker,
} from "@ryansaxe/pair-server";
import type { OverlayOutlineConfig } from "@ryansaxe/pair-protocol/overlay-types";
import { getPairClientManifest, readPairClientAsset } from "./client-assets.ts";
import {
  buildSessionPageRevisions,
  parsePositiveRevisionParam,
  resolvePairPageRevision,
  resolvePairSnapshotInputs,
} from "./page-revisions.ts";
import {
  decodeSegment,
  emitMutation,
  findLatestRound,
  handlePairApiRoute,
  handleRouteError,
  readSessionLiveContext,
  renderPlanSnapshotHtml,
  sendJson,
} from "./plugin-api.ts";
import type {
  PairMutationEvent,
  PairMutationKind,
  PluginState,
} from "./plugin-api.ts";
import {
  handlePairCreateCollection,
  handlePairFeedbackSubmitted,
  handlePairUpdateCollection,
  handlePairUpsertCollectionPage,
  handlePairValidateSubmission,
} from "./plugin-collection.ts";
import { buildPairAfterToolGuidance } from "./plugin-guidance.ts";
import { PairSessionStore } from "./session-store.ts";
import type { PairPage, PairRound, PairSession } from "./session-types.ts";
import { renderPairShellPage } from "./shell.ts";
import type { ShellView } from "./shell.ts";

export type { PairMutationEvent, PairMutationKind };

const DEFAULT_OVERLAY_SCRIPT_URL = "/__pair/overlay/overlay.js";
const PAIR_SHELL_ASSET_PREFIX = "/__pair/pair-shell/";
const PAIR_SHELL_ASSET_TYPES: Readonly<Record<string, string>> = {
  "shell.js": "application/javascript; charset=utf-8",
  "shell.js.map": "application/json; charset=utf-8",
  "shell.css": "text/css; charset=utf-8",
};

function handlePairShellAssetRoute(ctx: PluginRouteContext): boolean {
  if (!ctx.pathname.startsWith(PAIR_SHELL_ASSET_PREFIX)) return false;
  const relPath = decodeSegment(
    ctx.pathname.slice(PAIR_SHELL_ASSET_PREFIX.length),
  );
  const contentType = relPath ? PAIR_SHELL_ASSET_TYPES[relPath] : undefined;
  if (!relPath || !contentType) {
    sendJson(ctx.res, 404, { error: "Pair shell asset not found." });
    return true;
  }
  const bytes = readPairClientAsset(relPath);
  if (!bytes) {
    sendJson(ctx.res, 404, { error: "Pair shell asset not built." });
    return true;
  }
  const expectedHash = getPairClientManifest()[relPath];
  const versionParam = ctx.url.searchParams.get("v");
  const cacheControl =
    expectedHash && versionParam === expectedHash
      ? "public, max-age=31536000, immutable"
      : "no-cache";
  ctx.res.writeHead(200, {
    "Access-Control-Allow-Origin": "*",
    "Content-Type": contentType,
    "Content-Length": bytes.length,
    "Cache-Control": cacheControl,
  });
  ctx.res.end(bytes);
  return true;
}

let cachedPairVersion: string | null = null;

function getPairPackageVersion(): string {
  if (cachedPairVersion !== null) return cachedPairVersion;
  try {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const pkgPath = path.resolve(here, "..", "package.json");
    const parsed: unknown = JSON.parse(readFileSync(pkgPath, "utf8"));
    if (typeof parsed === "object" && parsed !== null) {
      const version = Reflect.get(parsed, "version");
      if (typeof version === "string" && version.trim().length > 0) {
        cachedPairVersion = version.trim();
        return cachedPairVersion;
      }
    }
  } catch {
    // Fall back to default version string.
  }
  cachedPairVersion = "0.0.0-v1";
  return cachedPairVersion;
}

export interface CreatePairPluginOptions {
  readonly store?: PairStore;
  readonly sessions: PairSessionStore;
  readonly indexDb?: PairIndexDb;
  readonly sse?: SseBroker;
  readonly tsxCompiler?: TsxCompiler;
  readonly configDir?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly overlayScriptUrl?: string;
  readonly getConfig?: () => ServerConfig;
  readonly onMutate?: (event: PairMutationEvent) => void;
}

export interface PairPluginHandle extends PairPlugin {
  readonly registerRoutes: (host: ExtendedPluginContext) => void;
  readonly attachServer: (handle: PairServerHandle) => void;
}

function sendSessionHtml(
  res: ServerResponse,
  sessionId: string,
  html: string,
): void {
  const buf = Buffer.from(html, "utf8");
  res.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": buf.length,
    "Cache-Control": "no-store",
    "Set-Cookie": `pair-last=${encodeURIComponent(sessionId)}; Path=/; HttpOnly; SameSite=Lax`,
  });
  res.end(buf);
}

function sendJs(res: ServerResponse, statusCode: number, code: string): void {
  const buf = Buffer.from(code, "utf8");
  res.writeHead(statusCode, {
    "Access-Control-Allow-Origin": "*",
    "Content-Type": "application/javascript; charset=utf-8",
    "Content-Length": buf.length,
    "Cache-Control": "no-store",
  });
  res.end(buf);
}

function isExtendedPluginContext(
  ctx: PairPluginContext,
): ctx is ExtendedPluginContext {
  return "registerRoute" in ctx && typeof ctx.registerRoute === "function";
}

function readOptionalCssFile(filePath: string): string | null {
  if (!existsSync(filePath)) return null;
  try {
    const text = readFileSync(filePath, "utf8").trim();
    return text.length > 0 ? text : null;
  } catch {
    return null;
  }
}

function resolveSafeCustomCssPath(
  configRoot: string,
  customFile: string | undefined,
): string | null {
  const trimmed = customFile?.trim();
  if (!trimmed || path.isAbsolute(trimmed)) return null;
  const customPath = path.resolve(configRoot, trimmed);
  return customPath.startsWith(`${configRoot}${path.sep}`) ? customPath : null;
}

function readUserThemeCss(
  configDir: string | undefined,
  theme: Partial<ThemeConfig> | undefined,
): string | undefined {
  if (!configDir) return undefined;
  const configRoot = path.resolve(configDir);
  const parts: string[] = [];
  const defaultCssPath = path.resolve(configRoot, "theme.css");
  const defaultCss = readOptionalCssFile(defaultCssPath);
  if (defaultCss) parts.push(defaultCss);
  const customPath = resolveSafeCustomCssPath(configRoot, theme?.cssFile);
  if (customPath && customPath !== defaultCssPath) {
    const customCss = readOptionalCssFile(customPath);
    if (customCss) parts.push(customCss);
  }
  return parts.length > 0 ? parts.join("\n\n") : undefined;
}

function fingerprintSource(source: string): string {
  return createHash("sha256").update(source).digest("hex").slice(0, 12);
}

async function resolveTsxRenderProps(options: {
  readonly state: PluginState;
  readonly session: PairSession;
  readonly round: PairRound;
  readonly page: PairPage;
  readonly revision?: number;
}): Promise<{
  readonly tsxModuleUrl?: string;
  readonly tsxCompileError?: string;
}> {
  const { state, session, round, page, revision } = options;
  if (page.kind !== "tsx" || page.status !== "published") return {};
  const hash = fingerprintSource(page.content);
  const cacheKey = `pair:${session.id}:r${round.number}:${page.id}:${hash}`;
  try {
    await state.tsxCompiler.compile(page.content, cacheKey);
    const sid = encodeURIComponent(session.id);
    const pid = encodeURIComponent(page.id);
    const isLatest = round.number === session.round;
    const base = isLatest
      ? `/s/${sid}/p/${pid}/module.js`
      : `/s/${sid}/r/${round.number}/p/${pid}/module.js`;
    const revPart = revision === undefined ? "" : `&rev=${revision}`;
    return { tsxModuleUrl: `${base}?v=${hash}${revPart}` };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { tsxCompileError: message };
  }
}

async function renderShellResponse(options: {
  readonly state: PluginState;
  readonly res: ServerResponse;
  readonly session: PairSession;
  readonly round: PairRound;
  readonly view: ShellView;
  readonly pageRevision?: number;
  readonly outline?: OverlayOutlineConfig;
}): Promise<void> {
  const { state, res, session, round, view, pageRevision, outline } = options;
  const theme = state.getTheme();
  const userThemeCss = readUserThemeCss(state.configDir, theme);
  const tsxProps =
    view.kind === "page"
      ? await resolveTsxRenderProps({
          state,
          session,
          round,
          page: view.page,
          revision: pageRevision,
        })
      : {};
  const tailwindCss =
    view.kind === "page" && view.page.status === "published"
      ? await compileTailwindCss(view.page.content)
      : "";

  const live = readSessionLiveContext(state, session, round);
  const activePage = view.kind === "page" ? view.page : undefined;
  const pageRevisions = buildSessionPageRevisions({
    pairStore: state.pairStore,
    session,
    round,
    activePageId: activePage?.id,
    activePageRevision: pageRevision,
  });
  const snapshotInputs = resolvePairSnapshotInputs({
    pairStore: state.pairStore,
    session,
    round,
    page: activePage,
    pageRevision,
  });
  const html = renderPairShellPage({
    session,
    allSessions: state.sessions.listSessions(),
    round,
    view,
    theme,
    userThemeCss,
    tailwindCss,
    overlayScriptUrl: state.overlayScriptUrl,
    tsxModuleUrl: tsxProps.tsxModuleUrl,
    tsxCompileError: tsxProps.tsxCompileError,
    snapshotInputs,
    live,
    pageRevisions,
    overlayPrefs: state.getOverlayPrefs?.(),
    ...(outline ? { outline } : {}),
  });
  sendSessionHtml(res, session.id, html);
}

function findPageInRound(
  round: PairRound | undefined,
  rawPageId: string,
): PairPage | null {
  const pageId = decodeSegment(rawPageId);
  if (!pageId || !round) return null;
  return round.pages.find((p) => p.id === pageId) ?? null;
}

function findLatestRoundWithPage(
  session: PairSession,
  rawPageId: string,
): PairRound | undefined {
  const latest = findLatestRound(session);
  if (latest && findPageInRound(latest, rawPageId)) return latest;
  const pageId = decodeSegment(rawPageId);
  if (!pageId) return latest ?? undefined;
  const sorted = [...session.rounds].toSorted((a, b) => b.number - a.number);
  return (
    sorted.find((round) => round.pages.some((p) => p.id === pageId)) ??
    latest ??
    undefined
  );
}

async function renderSessionPageOr404(options: {
  readonly state: PluginState;
  readonly res: ServerResponse;
  readonly session: PairSession;
  readonly round: PairRound | undefined;
  readonly rawPageId: string;
  readonly requestedRevision?: number;
}): Promise<boolean> {
  const basePage = findPageInRound(options.round, options.rawPageId);
  if (!options.round || !basePage) {
    sendJson(options.res, 404, { error: "Page not found." });
    return true;
  }
  const resolved = resolvePairPageRevision({
    pairStore: options.state.pairStore,
    session: options.session,
    round: options.round,
    page: basePage,
    requestedRevision: options.requestedRevision,
  });
  await renderShellResponse({
    state: options.state,
    res: options.res,
    session: options.session,
    round: options.round,
    view: { kind: "page", page: resolved.page },
    pageRevision: resolved.revision,
    outline: resolved.outline,
  });
  return true;
}

async function serveTsxModuleOr404(options: {
  readonly state: PluginState;
  readonly res: ServerResponse;
  readonly session: PairSession;
  readonly round: PairRound | undefined;
  readonly rawPageId: string;
  readonly requestedRevision?: number;
}): Promise<boolean> {
  const basePage = findPageInRound(options.round, options.rawPageId);
  if (!options.round || !basePage) {
    sendJson(options.res, 404, { error: "TSX module not found." });
    return true;
  }
  const page = resolvePairPageRevision({
    pairStore: options.state.pairStore,
    session: options.session,
    round: options.round,
    page: basePage,
    requestedRevision: options.requestedRevision,
  }).page;
  if (page.kind !== "tsx") {
    sendJson(options.res, 404, { error: "TSX module not found." });
    return true;
  }
  const hash = fingerprintSource(page.content);
  const cacheKey = `pair:${options.session.id}:r${options.round.number}:${page.id}:${hash}`;
  try {
    const code = await options.state.tsxCompiler.compileModule(
      page.content,
      cacheKey,
    );
    sendJs(options.res, 200, code);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    sendJson(options.res, 500, { error: message });
  }
  return true;
}

const BROWSER_BASE_RE = /^\/s\/([^/]+)(?:\/(agreed|work))?$/;
const BROWSER_PLAN_RE = /^\/s\/([^/]+)\/plan$/;
const BROWSER_PAGE_MODULE_RE = /^\/s\/([^/]+)\/p\/([^/]+)\/module\.js$/;
const BROWSER_ROUND_MODULE_RE =
  /^\/s\/([^/]+)\/r\/(\d+)\/p\/([^/]+)\/module\.js$/;
const BROWSER_PAGE_RE = /^\/s\/([^/]+)\/p\/([^/]+)$/;
const BROWSER_ROUND_AGREED_RE = /^\/s\/([^/]+)\/r\/(\d+)\/agreed$/;
const BROWSER_ROUND_PAGE_RE = /^\/s\/([^/]+)\/r\/(\d+)\/p\/([^/]+)$/;

function findSessionForBrowserRoute(
  state: PluginState,
  rawId: string,
): PairSession | null {
  const sessionId = decodeSegment(rawId);
  if (!sessionId) return null;
  return state.sessions.getSession(sessionId);
}

async function handleBrowserBaseMatch(
  state: PluginState,
  ctx: PluginRouteContext,
  match: RegExpExecArray,
): Promise<boolean> {
  const session = findSessionForBrowserRoute(state, match[1] ?? "");
  if (!session) return false;
  const latestRound = findLatestRound(session);
  if (!latestRound) {
    sendJson(ctx.res, 404, { error: "Session has no rounds." });
    return true;
  }
  const view: ShellView =
    match[2] === "work" ? { kind: "work" } : { kind: "agreed" };
  await renderShellResponse({
    state,
    res: ctx.res,
    session,
    round: latestRound,
    view,
  });
  return true;
}

async function handleBrowserPlanMatch(
  state: PluginState,
  ctx: PluginRouteContext,
  match: RegExpExecArray,
): Promise<boolean> {
  const session = findSessionForBrowserRoute(state, match[1] ?? "");
  if (!session) return false;
  const plan = state.sessions.buildPlanBundle(session.id);
  const wantsJson =
    ctx.url.searchParams.get("format") === "json" ||
    Boolean(ctx.req.headers.accept?.includes("application/json"));
  if (wantsJson) {
    sendJson(ctx.res, 200, plan);
    return true;
  }
  const htmlSources = plan.bundle.pages
    .filter((p) => p.kind === "html")
    .map((p) => p.content)
    .join("\n");
  const tailwindCss =
    htmlSources.length > 0 ? await compileTailwindCss(htmlSources) : "";
  const html = renderPlanSnapshotHtml({
    session,
    plan,
    theme: state.getTheme(),
    tailwindCss,
  });
  sendSessionHtml(ctx.res, session.id, html);
  return true;
}

async function handleBrowserModuleRoute(
  state: PluginState,
  ctx: PluginRouteContext,
): Promise<boolean> {
  const requestedRevision = parsePositiveRevisionParam(
    ctx.url.searchParams.get("rev"),
  );
  const latestMod = BROWSER_PAGE_MODULE_RE.exec(ctx.pathname);
  if (latestMod) {
    const session = findSessionForBrowserRoute(state, latestMod[1] ?? "");
    if (!session) return false;
    const rawPageId = latestMod[2] ?? "";
    return serveTsxModuleOr404({
      state,
      res: ctx.res,
      session,
      round: findLatestRoundWithPage(session, rawPageId),
      rawPageId,
      requestedRevision,
    });
  }

  const roundMod = BROWSER_ROUND_MODULE_RE.exec(ctx.pathname);
  if (roundMod) {
    const session = findSessionForBrowserRoute(state, roundMod[1] ?? "");
    if (!session) return false;
    const roundNum = Number(roundMod[2]);
    return serveTsxModuleOr404({
      state,
      res: ctx.res,
      session,
      round: session.rounds.find((r) => r.number === roundNum),
      rawPageId: roundMod[3] ?? "",
      requestedRevision,
    });
  }
  return false;
}

function handleBrowserPageMatch(
  state: PluginState,
  ctx: PluginRouteContext,
  match: RegExpExecArray,
): Promise<boolean> {
  const session = findSessionForBrowserRoute(state, match[1] ?? "");
  if (!session) return Promise.resolve(false);
  const rawPageId = match[2] ?? "";
  return renderSessionPageOr404({
    state,
    res: ctx.res,
    session,
    round: findLatestRoundWithPage(session, rawPageId),
    rawPageId,
    requestedRevision: parsePositiveRevisionParam(
      ctx.url.searchParams.get("rev"),
    ),
  });
}

async function handleBrowserRoundAgreedMatch(
  state: PluginState,
  ctx: PluginRouteContext,
  match: RegExpExecArray,
): Promise<boolean> {
  const session = findSessionForBrowserRoute(state, match[1] ?? "");
  if (!session) return false;
  const roundNum = Number(match[2]);
  const round = session.rounds.find((r) => r.number === roundNum);
  if (!round) {
    sendJson(ctx.res, 404, { error: `Round ${roundNum} not found.` });
    return true;
  }
  await renderShellResponse({
    state,
    res: ctx.res,
    session,
    round,
    view: { kind: "agreed" },
  });
  return true;
}

function handleBrowserRoundMatch(
  state: PluginState,
  ctx: PluginRouteContext,
  match: RegExpExecArray,
): Promise<boolean> {
  const session = findSessionForBrowserRoute(state, match[1] ?? "");
  if (!session) return Promise.resolve(false);
  const roundNum = Number(match[2]);
  return renderSessionPageOr404({
    state,
    res: ctx.res,
    session,
    round: session.rounds.find((r) => r.number === roundNum),
    rawPageId: match[3] ?? "",
    requestedRevision: parsePositiveRevisionParam(
      ctx.url.searchParams.get("rev"),
    ),
  });
}

async function dispatchBrowserViewMatch(
  state: PluginState,
  ctx: PluginRouteContext,
): Promise<boolean> {
  const planMatch = BROWSER_PLAN_RE.exec(ctx.pathname);
  if (planMatch) return handleBrowserPlanMatch(state, ctx, planMatch);

  const baseMatch = BROWSER_BASE_RE.exec(ctx.pathname);
  if (baseMatch) return handleBrowserBaseMatch(state, ctx, baseMatch);

  const pageMatch = BROWSER_PAGE_RE.exec(ctx.pathname);
  if (pageMatch) return handleBrowserPageMatch(state, ctx, pageMatch);

  const roundAgreedMatch = BROWSER_ROUND_AGREED_RE.exec(ctx.pathname);
  if (roundAgreedMatch) {
    return handleBrowserRoundAgreedMatch(state, ctx, roundAgreedMatch);
  }

  const roundMatch = BROWSER_ROUND_PAGE_RE.exec(ctx.pathname);
  if (roundMatch) return handleBrowserRoundMatch(state, ctx, roundMatch);

  return false;
}

async function handleBrowserRoute(
  state: PluginState,
  ctx: PluginRouteContext,
): Promise<boolean> {
  try {
    if (await handleBrowserModuleRoute(state, ctx)) return true;
    return await dispatchBrowserViewMatch(state, ctx);
  } catch (error) {
    handleRouteError(ctx.res, error);
    return true;
  }
}

const PAIR_AGREED_SNAPSHOT_ROUTE_RE = /^\/s\/[^/]+(?:\/r\/\d+)?\/agreed\/?$/;

function buildPairAgreedSnapshots(
  input: PluginSnapshotQueryInput,
): SnapshotSummary[] | undefined {
  const routePath = input.route?.trim().split(/[?#]/, 1)[0] ?? "";
  if (!routePath || !PAIR_AGREED_SNAPSHOT_ROUTE_RE.test(routePath)) {
    return undefined;
  }
  const { collection } = input;
  if (collection.round <= 1) return [];
  const cid = encodeURIComponent(collection.id);
  const out: SnapshotSummary[] = [];
  for (let roundNum = 1; roundNum <= collection.round; roundNum += 1) {
    out.push({
      revision: roundNum,
      format: "html",
      updatedAt: collection.updatedAt,
      createdAt: collection.updatedAt,
      title: "Agreed",
      round: roundNum,
      href:
        roundNum === collection.round
          ? `/s/${cid}/agreed`
          : `/s/${cid}/r/${roundNum}/agreed`,
    });
  }
  return out;
}

export function createPairPlugin(
  options: CreatePairPluginOptions,
): PairPluginHandle {
  const { sessions } = options;
  if (options.store || options.indexDb) {
    sessions.attachServerStores({
      pairStore: options.store,
      indexDb: options.indexDb,
    });
  }

  const state: PluginState = {
    sessions,
    overlayScriptUrl: options.overlayScriptUrl ?? DEFAULT_OVERLAY_SCRIPT_URL,
    configDir: options.configDir,
    env: options.env,
    tsxCompiler:
      options.tsxCompiler ?? new TsxCompiler({ configDir: options.configDir }),
    pairStore: options.store ?? null,
    onMutate: options.onMutate,
    sse: options.sse ?? null,
    getTheme: () => options.getConfig?.().theme,
    getOverlayPrefs: () => options.getConfig?.().overlay,
  };

  const registeredHosts = new WeakSet<ExtendedPluginContext>();

  const registerRoutes = (host: ExtendedPluginContext): void => {
    if (registeredHosts.has(host)) return;
    registeredHosts.add(host);

    const shellAssetsRoute: PluginRoute = {
      method: "GET",
      prefix: "/__pair/pair-shell",
      handle: (ctx) => handlePairShellAssetRoute(ctx),
    };
    const browserRoute: PluginRoute = {
      method: "GET",
      prefix: "/s",
      handle: (ctx) => handleBrowserRoute(state, ctx),
    };
    const apiRoute: PluginRoute = {
      prefix: "/api/pair/sessions",
      handle: (ctx) =>
        handlePairApiRoute({ state, ctx, resolveTsxRenderProps }),
    };
    host.registerRoute(shellAssetsRoute);
    host.registerRoute(browserRoute);
    host.registerRoute(apiRoute);
  };

  const attachServer = (handle: PairServerHandle): void => {
    sessions.attachServerStores({
      pairStore: handle.store,
      indexDb: handle.indexDb,
    });
    state.pairStore = handle.store;
    state.sse = handle.sse;
    state.tsxCompiler = handle.tsxCompiler;
    state.getTheme = () => handle.getConfig().theme;
    state.getOverlayPrefs = () => handle.getConfig().overlay;
    registerRoutes(handle.plugins);
  };

  const collectionDeps = {
    sessions,
    getPairStore: () => state.pairStore,
    onMutate: (kind: PairMutationKind, session: PairSession) => {
      emitMutation(state, kind, session);
    },
  };

  return {
    id: "pair",
    kindLabel: "Pair session",
    version: getPairPackageVersion(),
    namespace: "pair",
    register(context: PairPluginContext): void {
      if (isExtendedPluginContext(context) && context.server) {
        const srv = context.server;
        sessions.attachServerStores({
          pairStore: srv.store,
          indexDb: srv.indexDb,
        });
        state.pairStore = srv.store;
        state.sse = srv.sse;
        state.tsxCompiler = srv.tsxCompiler;
        state.configDir = state.configDir ?? srv.configDir;
        state.env = state.env ?? srv.env;
        state.getTheme = () => srv.getConfig().theme;
        state.getOverlayPrefs = () => srv.getConfig().overlay;
      }
      context.registerNotificationProvider({
        id: "pair-notifications",
        listNotifications: () => sessions.listAllNotifications(),
        markRead: (notificationId: string) => {
          sessions.markNotificationRead(notificationId);
        },
      });
      context.registerSearchAdapter({
        id: "pair-search",
        listDocuments: () => sessions.buildAllSearchDocuments(),
      });
      if (isExtendedPluginContext(context)) {
        registerRoutes(context);
      }
    },
    onCreateCollection(input) {
      return handlePairCreateCollection(collectionDeps, input);
    },
    onUpdateCollection(input) {
      return handlePairUpdateCollection(collectionDeps, input);
    },
    onUpsertCollectionPage(input) {
      return handlePairUpsertCollectionPage(collectionDeps, input);
    },
    getCollectionSnapshots(input) {
      return buildPairAgreedSnapshots(input);
    },
    validateSubmission(input) {
      return handlePairValidateSubmission(collectionDeps, input);
    },
    onFeedbackSubmitted(input) {
      handlePairFeedbackSubmitted(collectionDeps, input);
    },
    afterTool(event) {
      const session = state.sessions.getSession(event.targetId);
      return buildPairAfterToolGuidance({
        event,
        configDir: state.configDir,
        env: state.env,
        proposals: session?.proposals,
      });
    },
    registerRoutes,
    attachServer,
  };
}

export function createPairAppPlugin(
  ctx: PairPluginFactoryContext,
): PairPluginHandle {
  const sessions = new PairSessionStore({ stateDir: ctx.stateDir });
  return createPairPlugin({
    sessions,
    configDir: ctx.configDir,
    env: ctx.env,
  });
}

export default createPairAppPlugin;
