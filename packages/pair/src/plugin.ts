import { existsSync, readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import type {
  PairPlugin,
  PairPluginContext,
  ThemeConfig,
} from "@ryansaxe/pair-protocol";
import type {
  ExtendedPluginContext,
  PairIndexDb,
  PairServerHandle,
  PairStore,
  PluginRoute,
  PluginRouteContext,
  ServerConfig,
  SseBroker,
  TsxCompiler,
} from "@ryansaxe/pair-server";
import { ZodError } from "zod";
import { PairSessionStore, PlanSnapshotError } from "./session-store.ts";
import type { PairPage, PairRound, PairSession } from "./session-types.ts";
import {
  CreateAgreedInputSchema,
  CreateProposalInputSchema,
  CreateRoundInputSchema,
  CreateSessionInputSchema,
  ProposalActionInputSchema,
  UpdatePhaseInputSchema,
  UpdateProgressInputSchema,
  UpsertPageInputSchema,
} from "./session-types.ts";
import {
  renderPairRoundExportHtml,
  renderPairShellPage,
  renderPairViewFragment,
} from "./shell.ts";
import type { ShellView } from "./shell.ts";
import { PairTsxCompiler } from "./tsx-page.ts";

const MAX_JSON_BYTES = 4 * 1024 * 1024;
const DEFAULT_OVERLAY_SCRIPT_URL = "/__pair/overlay/overlay.js";

export type PairMutationKind =
  | "session:created"
  | "agreed:updated"
  | "round:created"
  | "page:upserted"
  | "phase:updated"
  | "progress:updated"
  | "proposal:created"
  | "proposal:updated";

export interface PairMutationEvent {
  readonly kind: PairMutationKind;
  readonly session: PairSession;
}

export interface CreatePairPluginOptions {
  readonly store?: PairStore;
  readonly sessions: PairSessionStore;
  readonly indexDb?: PairIndexDb;
  readonly sse?: SseBroker;
  readonly tsxCompiler?: TsxCompiler;
  readonly configDir?: string;
  readonly overlayScriptUrl?: string;
  readonly getConfig?: () => ServerConfig;
  readonly onMutate?: (event: PairMutationEvent) => void;
}

export interface PairPluginHandle extends PairPlugin {
  readonly registerRoutes: (host: ExtendedPluginContext) => void;
  readonly attachServer: (handle: PairServerHandle) => void;
}

function sendJson(
  res: ServerResponse,
  statusCode: number,
  data: unknown,
): void {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

function sendNoStoreJson(
  res: ServerResponse,
  statusCode: number,
  data: unknown,
): void {
  res.setHeader("Cache-Control", "no-store");
  sendJson(res, statusCode, data);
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
    "Content-Type": "application/javascript; charset=utf-8",
    "Content-Length": buf.length,
    "Cache-Control": "no-cache",
  });
  res.end(buf);
}

function decodeSegment(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const fail = (err: Error): void => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    req.on("data", (chunk: Buffer | string) => {
      if (settled) return;
      const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      total += buf.length;
      if (total > MAX_JSON_BYTES) {
        fail(new Error("Request body too large."));
        return;
      }
      chunks.push(buf);
    });

    req.on("end", () => {
      if (settled) return;
      settled = true;
      const text = Buffer.concat(chunks).toString("utf8").trim();
      if (text.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new SyntaxError("Invalid JSON request body."));
      }
    });

    req.on("error", fail);
  });
}

function isExtendedPluginContext(
  ctx: PairPluginContext,
): ctx is ExtendedPluginContext {
  return "registerRoute" in ctx && typeof ctx.registerRoute === "function";
}

class TsxValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TsxValidationError";
  }
}

function isBadRequestError(error: unknown): error is Error {
  return (
    error instanceof TsxValidationError ||
    error instanceof SyntaxError ||
    (error instanceof Error && error.message.startsWith("Invalid sessionId"))
  );
}

function handleRouteError(res: ServerResponse, error: unknown): void {
  if (error instanceof PlanSnapshotError) {
    sendJson(res, error.statusCode, {
      error: error.message,
      openDecisionCount: error.openDecisionCount,
      phase: error.phase,
    });
    return;
  }
  if (error instanceof ZodError) {
    const first = error.issues[0];
    sendJson(res, 400, { error: first ? first.message : "Validation failed." });
    return;
  }
  if (isBadRequestError(error)) {
    sendJson(res, 400, { error: error.message });
    return;
  }
  if (error instanceof Error && error.message.includes("not found")) {
    sendJson(res, 404, { error: error.message });
    return;
  }
  const message =
    error instanceof Error ? error.message : "Internal server error.";
  sendJson(res, 500, { error: message });
}

interface PluginState {
  readonly sessions: PairSessionStore;
  readonly overlayScriptUrl: string;
  readonly configDir?: string;
  readonly tsxCompiler: PairTsxCompiler;
  serverTsxCompiler: TsxCompiler | null;
  readonly onMutate?: (event: PairMutationEvent) => void;
  sse: SseBroker | null;
  getTheme: () => Partial<ThemeConfig> | undefined;
}

async function validateTsxPageInput(
  state: PluginState,
  sessionId: string,
  page: {
    readonly id: string;
    readonly kind: string;
    readonly status: string;
    readonly content: string;
    readonly round?: number;
  },
): Promise<void> {
  if (page.kind !== "tsx") return;
  if (page.status !== "published" && page.content.trim().length === 0) return;
  const cacheKey = `pair:${sessionId}:${page.round ?? "latest"}:${page.id}`;
  try {
    if (state.serverTsxCompiler) {
      await state.serverTsxCompiler.compile(page.content, cacheKey);
    } else {
      await state.tsxCompiler.compile(page.content);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new TsxValidationError(message);
  }
}

function emitMutation(
  state: PluginState,
  kind: PairMutationKind,
  session: PairSession,
): void {
  if (state.sse) {
    const eventName =
      kind === "progress:updated" ? "progress:updated" : "collection:updated";
    state.sse.broadcast(eventName, {
      collectionId: session.id,
      sessionId: session.id,
      round: session.round,
      phase: session.phase,
      kind,
    });
  }
  state.onMutate?.({ kind, session });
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

async function resolveTsxRenderProps(options: {
  readonly state: PluginState;
  readonly session: PairSession;
  readonly round: PairRound;
  readonly page: PairPage;
}): Promise<{
  readonly tsxModuleUrl?: string;
  readonly tsxCompileError?: string;
}> {
  const { state, session, round, page } = options;
  if (page.kind !== "tsx" || page.status !== "published") return {};
  try {
    await state.tsxCompiler.compile(page.content);
    const hash = state.tsxCompiler.fingerprint(page.content);
    const sid = encodeURIComponent(session.id);
    const pid = encodeURIComponent(page.id);
    const isLatest = round.number === session.round;
    const base = isLatest
      ? `/s/${sid}/p/${pid}/module.js`
      : `/s/${sid}/r/${round.number}/p/${pid}/module.js`;
    return { tsxModuleUrl: `${base}?v=${hash}` };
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
}): Promise<void> {
  const { state, res, session, round, view } = options;
  const theme = state.getTheme();
  const userThemeCss = readUserThemeCss(state.configDir, theme);
  const tsxProps =
    view.kind === "page"
      ? await resolveTsxRenderProps({
          state,
          session,
          round,
          page: view.page,
        })
      : {};

  const html = renderPairShellPage({
    session,
    allSessions: state.sessions.listSessions(),
    round,
    view,
    theme,
    userThemeCss,
    overlayScriptUrl: state.overlayScriptUrl,
    tsxModuleUrl: tsxProps.tsxModuleUrl,
    tsxCompileError: tsxProps.tsxCompileError,
  });
  sendSessionHtml(res, session.id, html);
}

function findLatestRound(session: PairSession): PairRound | null {
  return (
    session.rounds.find((r) => r.number === session.round) ??
    session.rounds[session.rounds.length - 1] ??
    null
  );
}

function loadSessionOr404(
  state: PluginState,
  res: ServerResponse,
  rawId: string,
): PairSession | null {
  const sessionId = decodeSegment(rawId);
  if (!sessionId) {
    sendJson(res, 400, { error: "Invalid session ID." });
    return null;
  }
  const session = state.sessions.getSession(sessionId);
  if (!session) {
    sendJson(res, 404, { error: `Session "${sessionId}" not found.` });
    return null;
  }
  return session;
}

function findPageInRound(
  round: PairRound | undefined,
  rawPageId: string,
): PairPage | null {
  const pageId = decodeSegment(rawPageId);
  if (!pageId || !round) return null;
  return round.pages.find((p) => p.id === pageId) ?? null;
}

async function renderSessionPageOr404(options: {
  readonly state: PluginState;
  readonly res: ServerResponse;
  readonly session: PairSession;
  readonly round: PairRound | undefined;
  readonly rawPageId: string;
}): Promise<boolean> {
  const page = findPageInRound(options.round, options.rawPageId);
  if (!options.round || !page) {
    sendJson(options.res, 404, { error: "Page not found." });
    return true;
  }
  await renderShellResponse({
    state: options.state,
    res: options.res,
    session: options.session,
    round: options.round,
    view: { kind: "page", page },
  });
  return true;
}

async function serveTsxModuleOr404(options: {
  readonly state: PluginState;
  readonly res: ServerResponse;
  readonly round: PairRound | undefined;
  readonly rawPageId: string;
}): Promise<boolean> {
  const page = findPageInRound(options.round, options.rawPageId);
  if (!page || page.kind !== "tsx") {
    sendJson(options.res, 404, { error: "TSX module not found." });
    return true;
  }
  try {
    const code = await options.state.tsxCompiler.compile(page.content);
    sendJs(options.res, 200, code);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    sendJson(options.res, 500, { error: message });
  }
  return true;
}

const BROWSER_BASE_RE = /^\/s\/([^/]+)(?:\/(agreed|work))?$/;
const BROWSER_PAGE_MODULE_RE = /^\/s\/([^/]+)\/p\/([^/]+)\/module\.js$/;
const BROWSER_ROUND_MODULE_RE =
  /^\/s\/([^/]+)\/r\/(\d+)\/p\/([^/]+)\/module\.js$/;
const BROWSER_PAGE_RE = /^\/s\/([^/]+)\/p\/([^/]+)$/;
const BROWSER_ROUND_PAGE_RE = /^\/s\/([^/]+)\/r\/(\d+)\/p\/([^/]+)$/;

async function handleBrowserBaseMatch(
  state: PluginState,
  ctx: PluginRouteContext,
  match: RegExpExecArray,
): Promise<boolean> {
  const session = loadSessionOr404(state, ctx.res, match[1] ?? "");
  if (!session) return true;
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

async function handleBrowserModuleRoute(
  state: PluginState,
  ctx: PluginRouteContext,
): Promise<boolean> {
  const latestMod = BROWSER_PAGE_MODULE_RE.exec(ctx.pathname);
  if (latestMod) {
    const session = loadSessionOr404(state, ctx.res, latestMod[1] ?? "");
    if (!session) return true;
    return serveTsxModuleOr404({
      state,
      res: ctx.res,
      round: findLatestRound(session) ?? undefined,
      rawPageId: latestMod[2] ?? "",
    });
  }

  const roundMod = BROWSER_ROUND_MODULE_RE.exec(ctx.pathname);
  if (roundMod) {
    const session = loadSessionOr404(state, ctx.res, roundMod[1] ?? "");
    if (!session) return true;
    const roundNum = Number(roundMod[2]);
    return serveTsxModuleOr404({
      state,
      res: ctx.res,
      round: session.rounds.find((r) => r.number === roundNum),
      rawPageId: roundMod[3] ?? "",
    });
  }
  return false;
}

function handleBrowserPageMatch(
  state: PluginState,
  ctx: PluginRouteContext,
  match: RegExpExecArray,
): Promise<boolean> {
  const session = loadSessionOr404(state, ctx.res, match[1] ?? "");
  if (!session) return Promise.resolve(true);
  return renderSessionPageOr404({
    state,
    res: ctx.res,
    session,
    round: findLatestRound(session) ?? undefined,
    rawPageId: match[2] ?? "",
  });
}

function handleBrowserRoundMatch(
  state: PluginState,
  ctx: PluginRouteContext,
  match: RegExpExecArray,
): Promise<boolean> {
  const session = loadSessionOr404(state, ctx.res, match[1] ?? "");
  if (!session) return Promise.resolve(true);
  const roundNum = Number(match[2]);
  return renderSessionPageOr404({
    state,
    res: ctx.res,
    session,
    round: session.rounds.find((r) => r.number === roundNum),
    rawPageId: match[3] ?? "",
  });
}

async function handleBrowserRoute(
  state: PluginState,
  ctx: PluginRouteContext,
): Promise<boolean> {
  try {
    if (await handleBrowserModuleRoute(state, ctx)) return true;

    const baseMatch = BROWSER_BASE_RE.exec(ctx.pathname);
    if (baseMatch) return await handleBrowserBaseMatch(state, ctx, baseMatch);

    const pageMatch = BROWSER_PAGE_RE.exec(ctx.pathname);
    if (pageMatch) return await handleBrowserPageMatch(state, ctx, pageMatch);

    const roundMatch = BROWSER_ROUND_PAGE_RE.exec(ctx.pathname);
    if (roundMatch) {
      return await handleBrowserRoundMatch(state, ctx, roundMatch);
    }

    return false;
  } catch (error) {
    handleRouteError(ctx.res, error);
    return true;
  }
}

const API_LIST_RE = /^\/api\/pair\/sessions$/;
const API_SINGLE_RE = /^\/api\/pair\/sessions\/([^/]+)$/;
const API_VIEW_RE = /^\/api\/pair\/sessions\/([^/]+)\/view$/;
const API_EXPORT_RE = /^\/api\/pair\/sessions\/([^/]+)\/export$/;
const API_ACTION_RE =
  /^\/api\/pair\/sessions\/([^/]+)\/(agreed|rounds|pages|phase|progress|proposals|plan)$/;
const API_PROP_ACTION_RE =
  /^\/api\/pair\/sessions\/([^/]+)\/proposals\/([^/]+)\/action$/;

async function handleApiCollectionRoutes(
  state: PluginState,
  ctx: PluginRouteContext,
): Promise<boolean> {
  if (!API_LIST_RE.test(ctx.pathname)) return false;
  if (ctx.method === "GET") {
    const list = state.sessions
      .listSessions()
      .map((session) => sessionPayload(state, session));
    sendJson(ctx.res, 200, { sessions: list });
    return true;
  }
  if (ctx.method === "POST") {
    const raw = await readJsonBody(ctx.req);
    const input = CreateSessionInputSchema.parse(raw);
    const targetId = input.id ?? "new";
    for (const page of input.pages) {
      await validateTsxPageInput(state, targetId, page);
    }
    const session = state.sessions.createSession(input);
    emitMutation(state, "session:created", session);
    sendJson(ctx.res, 201, sessionPayload(state, session));
    return true;
  }
  return false;
}

async function handleApiSessionPostAction(options: {
  readonly state: PluginState;
  readonly res: ServerResponse;
  readonly sessionId: string;
  readonly action: string;
  readonly raw: unknown;
}): Promise<boolean> {
  const { state, res, sessionId, action, raw } = options;
  if (action === "agreed") {
    const session = state.sessions.updateAgreed(
      sessionId,
      CreateAgreedInputSchema.parse(raw),
    );
    emitMutation(state, "agreed:updated", session);
    sendJson(res, 200, { session });
    return true;
  }
  if (action === "rounds") {
    const input = CreateRoundInputSchema.parse(raw);
    for (const page of input.pages) {
      await validateTsxPageInput(state, sessionId, page);
    }
    const session = state.sessions.createRound(sessionId, input);
    emitMutation(state, "round:created", session);
    sendJson(res, 201, { session });
    return true;
  }
  if (action === "pages") {
    const input = UpsertPageInputSchema.parse(raw);
    await validateTsxPageInput(state, sessionId, input);
    const session = state.sessions.upsertPage(sessionId, input);
    emitMutation(state, "page:upserted", session);
    sendJson(res, 200, { session });
    return true;
  }
  if (action === "phase") {
    const session = state.sessions.updatePhase(
      sessionId,
      UpdatePhaseInputSchema.parse(raw),
    );
    emitMutation(state, "phase:updated", session);
    sendJson(res, 200, sessionPayload(state, session));
    return true;
  }
  if (action === "progress") {
    const session = state.sessions.updateProgress(
      sessionId,
      UpdateProgressInputSchema.parse(raw),
    );
    emitMutation(state, "progress:updated", session);
    sendJson(res, 200, { session });
    return true;
  }
  if (action === "proposals") {
    const result = state.sessions.createProposal(
      sessionId,
      CreateProposalInputSchema.parse(raw),
    );
    emitMutation(state, "proposal:created", result.session);
    sendJson(res, 201, result);
    return true;
  }
  return false;
}

async function handleApiSessionAction(options: {
  readonly state: PluginState;
  readonly ctx: PluginRouteContext;
  readonly sessionId: string;
  readonly action: string;
}): Promise<boolean> {
  const { state, ctx, sessionId, action } = options;

  if (ctx.method === "GET" && action === "plan") {
    const result = state.sessions.buildPlanBundle(sessionId);
    sendJson(ctx.res, 200, result);
    return true;
  }
  if (ctx.method !== "POST") return false;

  const raw = await readJsonBody(ctx.req);
  return handleApiSessionPostAction({
    state,
    res: ctx.res,
    sessionId,
    action,
    raw,
  });
}

function sessionPayload(state: PluginState, session: PairSession) {
  return {
    session,
    liveness: state.sessions.getSessionLiveness(session),
    href: `/s/${session.id}/agreed`,
  };
}

function handleApiSingleGet(
  state: PluginState,
  ctx: PluginRouteContext,
  rawId: string,
): boolean {
  const session = loadSessionOr404(state, ctx.res, rawId);
  if (!session) return true;
  sendJson(ctx.res, 200, sessionPayload(state, session));
  return true;
}

async function handleApiProposalAction(
  state: PluginState,
  ctx: PluginRouteContext,
  match: RegExpExecArray,
): Promise<boolean> {
  const sessionId = decodeSegment(match[1] ?? "");
  const propId = decodeSegment(match[2] ?? "");
  if (!sessionId || !propId) return false;
  const raw = await readJsonBody(ctx.req);
  const result = state.sessions.applyProposalAction(
    sessionId,
    propId,
    ProposalActionInputSchema.parse(raw),
  );
  emitMutation(state, "proposal:updated", result.session);
  sendJson(ctx.res, 200, result);
  return true;
}

async function handleApiActionMatch(
  state: PluginState,
  ctx: PluginRouteContext,
  match: RegExpExecArray,
): Promise<boolean> {
  const sessionId = decodeSegment(match[1] ?? "");
  if (!sessionId) return false;
  return handleApiSessionAction({
    state,
    ctx,
    sessionId,
    action: match[2] ?? "",
  });
}

function resolveViewRound(
  session: PairSession,
  rawRound: string | null,
):
  | { readonly round: PairRound }
  | { readonly status: number; readonly error: string } {
  if (!rawRound) {
    const latest = findLatestRound(session);
    if (!latest) return { status: 404, error: "Session has no rounds." };
    return { round: latest };
  }
  const roundNum = Number(rawRound);
  if (!Number.isInteger(roundNum) || roundNum < 1) {
    return { status: 400, error: "Invalid round parameter." };
  }
  const found = session.rounds.find((r) => r.number === roundNum);
  if (!found) return { status: 404, error: `Round ${roundNum} not found.` };
  return { round: found };
}

function resolveRequestedView(
  round: PairRound,
  params: URLSearchParams,
):
  | { readonly view: ShellView }
  | { readonly status: number; readonly error: string } {
  const rawView = params.get("view");
  const rawPage = params.get("page");
  const mode = rawView ?? (rawPage ? "page" : "agreed");
  if (mode === "agreed") return { view: { kind: "agreed" } };
  if (mode === "work") return { view: { kind: "work" } };
  if (mode !== "page") return { status: 400, error: "Invalid view parameter." };
  if (!rawPage) return { status: 400, error: "Missing page parameter." };
  const page = round.pages.find((p) => p.id === rawPage);
  if (!page) return { status: 404, error: "Page not found." };
  return { view: { kind: "page", page } };
}

async function handleApiViewGet(
  state: PluginState,
  ctx: PluginRouteContext,
  rawId: string,
): Promise<boolean> {
  const session = loadSessionOr404(state, ctx.res, rawId);
  if (!session) return true;

  const roundResult = resolveViewRound(
    session,
    ctx.url.searchParams.get("round"),
  );
  if ("error" in roundResult) {
    sendNoStoreJson(ctx.res, roundResult.status, { error: roundResult.error });
    return true;
  }

  const viewResult = resolveRequestedView(
    roundResult.round,
    ctx.url.searchParams,
  );
  if ("error" in viewResult) {
    sendNoStoreJson(ctx.res, viewResult.status, { error: viewResult.error });
    return true;
  }

  const tsxProps =
    viewResult.view.kind === "page"
      ? await resolveTsxRenderProps({
          state,
          session,
          round: roundResult.round,
          page: viewResult.view.page,
        })
      : {};

  const fragment = renderPairViewFragment({
    session,
    round: roundResult.round,
    view: viewResult.view,
    tsxModuleUrl: tsxProps.tsxModuleUrl,
    tsxCompileError: tsxProps.tsxCompileError,
  });
  sendNoStoreJson(ctx.res, 200, fragment);
  return true;
}

function handleApiExportGet(
  state: PluginState,
  ctx: PluginRouteContext,
  rawId: string,
): boolean {
  const session = loadSessionOr404(state, ctx.res, rawId);
  if (!session) return true;

  const roundResult = resolveViewRound(
    session,
    ctx.url.searchParams.get("round"),
  );
  if ("error" in roundResult) {
    sendNoStoreJson(ctx.res, roundResult.status, { error: roundResult.error });
    return true;
  }

  const html = renderPairRoundExportHtml({
    session,
    round: roundResult.round,
    theme: state.getTheme(),
  });
  const filename = `${session.id}-round-${roundResult.round.number}.html`;
  const buf = Buffer.from(html, "utf8");
  ctx.res.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": buf.length,
    "Content-Disposition": `attachment; filename="${filename}"`,
    "Cache-Control": "no-store",
  });
  ctx.res.end(buf);
  return true;
}

async function dispatchApiGetRoute(
  state: PluginState,
  ctx: PluginRouteContext,
): Promise<boolean> {
  const singleMatch = API_SINGLE_RE.exec(ctx.pathname);
  if (singleMatch) {
    return handleApiSingleGet(state, ctx, singleMatch[1] ?? "");
  }
  const viewMatch = API_VIEW_RE.exec(ctx.pathname);
  if (viewMatch) {
    return handleApiViewGet(state, ctx, viewMatch[1] ?? "");
  }
  const exportMatch = API_EXPORT_RE.exec(ctx.pathname);
  if (exportMatch) {
    return handleApiExportGet(state, ctx, exportMatch[1] ?? "");
  }
  return false;
}

async function dispatchApiRoute(
  state: PluginState,
  ctx: PluginRouteContext,
): Promise<boolean> {
  if (await handleApiCollectionRoutes(state, ctx)) return true;

  if (ctx.method === "GET" && (await dispatchApiGetRoute(state, ctx))) {
    return true;
  }

  const actionMatch = API_ACTION_RE.exec(ctx.pathname);
  if (actionMatch) {
    return handleApiActionMatch(state, ctx, actionMatch);
  }

  const propMatch = API_PROP_ACTION_RE.exec(ctx.pathname);
  if (propMatch && ctx.method === "POST") {
    return handleApiProposalAction(state, ctx, propMatch);
  }

  return false;
}

async function handleApiRoute(
  state: PluginState,
  ctx: PluginRouteContext,
): Promise<boolean> {
  try {
    return await dispatchApiRoute(state, ctx);
  } catch (error) {
    handleRouteError(ctx.res, error);
    return true;
  }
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
    tsxCompiler: new PairTsxCompiler(),
    serverTsxCompiler: options.tsxCompiler ?? null,
    onMutate: options.onMutate,
    sse: options.sse ?? null,
    getTheme: () => options.getConfig?.().theme,
  };

  const registeredHosts = new WeakSet<ExtendedPluginContext>();

  const registerRoutes = (host: ExtendedPluginContext): void => {
    if (registeredHosts.has(host)) return;
    registeredHosts.add(host);

    const browserRoute: PluginRoute = {
      method: "GET",
      prefix: "/s",
      handle: (ctx) => handleBrowserRoute(state, ctx),
    };
    const apiRoute: PluginRoute = {
      prefix: "/api/pair/sessions",
      handle: (ctx) => handleApiRoute(state, ctx),
    };
    host.registerRoute(browserRoute);
    host.registerRoute(apiRoute);
  };

  const attachServer = (handle: PairServerHandle): void => {
    sessions.attachServerStores({
      pairStore: handle.store,
      indexDb: handle.indexDb,
    });
    state.sse = handle.sse;
    state.serverTsxCompiler = handle.tsxCompiler;
    state.getTheme = () => handle.getConfig().theme;
    registerRoutes(handle.plugins);
  };

  return {
    id: "pair",
    namespace: "pair",
    register(context: PairPluginContext): void {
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
    registerRoutes,
    attachServer,
  };
}
