import type { IncomingMessage, ServerResponse } from "node:http";
import type { ThemeConfig } from "@ryansaxe/pair-protocol";
import {
  escapeInlineStyleCss,
  formatInlineStyleTag,
} from "@ryansaxe/pair-protocol";
import { compileTailwindCss } from "@ryansaxe/pair-server";
import type {
  PairStore,
  PluginRouteContext,
  SseBroker,
  TsxCompiler,
} from "@ryansaxe/pair-server";
import { ZodError } from "zod";
import type { PairSessionStore, PlanBundleResult } from "./session-store.ts";
import { PlanSnapshotError } from "./session-store.ts";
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
import { renderPairRoundExportHtml, renderPairViewFragment } from "./shell.ts";
import type { ShellView } from "./shell.ts";
import { buildPairThemeCss } from "./shell-styles.ts";

const MAX_JSON_BYTES = 4 * 1024 * 1024;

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

export interface PluginState {
  readonly sessions: PairSessionStore;
  readonly overlayScriptUrl: string;
  readonly configDir?: string;
  readonly env?: NodeJS.ProcessEnv;
  tsxCompiler: TsxCompiler;
  pairStore: PairStore | null;
  readonly onMutate?: (event: PairMutationEvent) => void;
  sse: SseBroker | null;
  getTheme: () => Partial<ThemeConfig> | undefined;
}

export class TsxValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TsxValidationError";
  }
}

export function sendJson(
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

export function sendNoStoreJson(
  res: ServerResponse,
  statusCode: number,
  data: unknown,
): void {
  res.setHeader("Cache-Control", "no-store");
  sendJson(res, statusCode, data);
}

export function decodeSegment(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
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

function isBadRequestError(error: unknown): error is Error {
  return (
    error instanceof TsxValidationError ||
    error instanceof SyntaxError ||
    (error instanceof Error && error.message.startsWith("Invalid sessionId"))
  );
}

export function handleRouteError(res: ServerResponse, error: unknown): void {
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

export async function validateTsxPageInput(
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
    await state.tsxCompiler.compile(page.content, cacheKey);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new TsxValidationError(message);
  }
}

export function emitMutation(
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

export function findLatestRound(session: PairSession): PairRound | null {
  return (
    session.rounds.find((r) => r.number === session.round) ??
    session.rounds[session.rounds.length - 1] ??
    null
  );
}

export function loadSessionOr404(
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

export function renderPlanSnapshotHtml(options: {
  readonly session: PairSession;
  readonly plan: PlanBundleResult;
  readonly theme?: Partial<ThemeConfig>;
  readonly tailwindCss?: string;
}): string {
  const { session, plan, theme, tailwindCss } = options;
  const themeStyle = formatInlineStyleTag(
    `@layer theme, base, components, utilities;\n${buildPairThemeCss(theme)}`,
  );
  const tailwindStyle =
    tailwindCss && tailwindCss.trim().length > 0
      ? `\n<style id="__pair_tw__">${escapeInlineStyleCss(tailwindCss)}</style>`
      : "";
  const pagesHtml = plan.bundle.pages
    .map(
      (page) =>
        `<section style="margin:24px 0;padding:18px;border-radius:10px;background:var(--card);border:1px solid var(--line)">
<h2>${escapeHtml(page.title)}</h2>
${page.kind === "tsx" ? `<pre style="overflow-x:auto;padding:12px;border-radius:8px;background:var(--raise)"><code>${escapeHtml(page.content)}</code></pre>` : page.content}
</section>`,
    )
    .join("\n");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Plan · ${escapeHtml(session.title)}</title>
${themeStyle}${tailwindStyle}
</head>
<body style="background:var(--page);color:var(--fg);font-family:system-ui,-apple-system,sans-serif;margin:0;padding:32px 20px">
<main style="max-width:860px;margin:0 auto">
  <p style="color:var(--fg-3);margin:0 0 6px;font-size:13px">Plan Snapshot · Round ${plan.bundle.round} · 0 open decisions</p>
  <h1 style="margin:0 0 20px">${escapeHtml(session.title)}</h1>
  <section style="margin:0 0 24px">${plan.bundle.agreedHtml}</section>
  ${pagesHtml}
  <section style="margin-top:28px;padding:18px;border-radius:10px;background:var(--raise);border:1px solid var(--line)">
    <h2 style="margin-top:0">Handoff Prompt</h2>
    <pre style="white-space:pre-wrap;margin:0">${escapeHtml(plan.handoffPrompt)}</pre>
  </section>
</main>
</body>
</html>`;
}

export type ResolveTsxPropsFn = (options: {
  readonly state: PluginState;
  readonly session: PairSession;
  readonly round: PairRound;
  readonly page: PairPage;
}) => Promise<{
  readonly tsxModuleUrl?: string;
  readonly tsxCompileError?: string;
}>;

const API_LIST_RE = /^\/api\/pair\/sessions$/;
const API_SINGLE_RE = /^\/api\/pair\/sessions\/([^/]+)$/;
const API_VIEW_RE = /^\/api\/pair\/sessions\/([^/]+)\/view$/;
const API_EXPORT_RE = /^\/api\/pair\/sessions\/([^/]+)\/export$/;
const API_ACTION_RE =
  /^\/api\/pair\/sessions\/([^/]+)\/(agreed|rounds|pages|phase|progress|proposals|plan)$/;
const API_PROP_ACTION_RE =
  /^\/api\/pair\/sessions\/([^/]+)\/proposals\/([^/]+)\/action$/;

function sessionPayload(state: PluginState, session: PairSession) {
  return {
    session,
    liveness: state.sessions.getSessionLiveness(session),
    href: `/s/${session.id}/agreed`,
  };
}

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

async function handleApiViewGet(options: {
  readonly state: PluginState;
  readonly ctx: PluginRouteContext;
  readonly rawId: string;
  readonly resolveTsxRenderProps: ResolveTsxPropsFn;
}): Promise<boolean> {
  const { state, ctx, rawId, resolveTsxRenderProps } = options;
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
  const tailwindCss =
    viewResult.view.kind === "page" &&
    viewResult.view.page.status === "published"
      ? await compileTailwindCss(viewResult.view.page.content)
      : "";

  const fragment = renderPairViewFragment({
    session,
    round: roundResult.round,
    view: viewResult.view,
    tsxModuleUrl: tsxProps.tsxModuleUrl,
    tsxCompileError: tsxProps.tsxCompileError,
    tailwindCss,
  });
  sendNoStoreJson(ctx.res, 200, fragment);
  return true;
}

async function handleApiExportGet(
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

  const publishedSources = roundResult.round.pages
    .filter((p) => p.status === "published")
    .map((p) => p.content)
    .join("\n");
  const tailwindCss =
    publishedSources.length > 0
      ? await compileTailwindCss(publishedSources)
      : "";

  const html = renderPairRoundExportHtml({
    session,
    round: roundResult.round,
    theme: state.getTheme(),
    tailwindCss,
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

async function dispatchApiGetRoute(options: {
  readonly state: PluginState;
  readonly ctx: PluginRouteContext;
  readonly resolveTsxRenderProps: ResolveTsxPropsFn;
}): Promise<boolean> {
  const { state, ctx, resolveTsxRenderProps } = options;
  const singleMatch = API_SINGLE_RE.exec(ctx.pathname);
  if (singleMatch) {
    const session = loadSessionOr404(state, ctx.res, singleMatch[1] ?? "");
    if (!session) return true;
    sendJson(ctx.res, 200, sessionPayload(state, session));
    return true;
  }
  const viewMatch = API_VIEW_RE.exec(ctx.pathname);
  if (viewMatch) {
    return handleApiViewGet({
      state,
      ctx,
      rawId: viewMatch[1] ?? "",
      resolveTsxRenderProps,
    });
  }
  const exportMatch = API_EXPORT_RE.exec(ctx.pathname);
  if (exportMatch) {
    return handleApiExportGet(state, ctx, exportMatch[1] ?? "");
  }
  return false;
}

async function dispatchApiSessionActionRoute(
  state: PluginState,
  ctx: PluginRouteContext,
  match: RegExpExecArray,
): Promise<boolean> {
  const sessionId = decodeSegment(match[1] ?? "");
  const action = match[2] ?? "";
  if (!sessionId) return false;
  if (ctx.method === "GET" && action === "plan") {
    sendJson(ctx.res, 200, state.sessions.buildPlanBundle(sessionId));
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

async function dispatchApiProposalRoute(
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

async function dispatchApiActionOrProposal(
  state: PluginState,
  ctx: PluginRouteContext,
): Promise<boolean> {
  const actionMatch = API_ACTION_RE.exec(ctx.pathname);
  if (actionMatch) {
    return dispatchApiSessionActionRoute(state, ctx, actionMatch);
  }
  const propMatch = API_PROP_ACTION_RE.exec(ctx.pathname);
  if (propMatch && ctx.method === "POST") {
    return dispatchApiProposalRoute(state, ctx, propMatch);
  }
  return false;
}

export async function handlePairApiRoute(options: {
  readonly state: PluginState;
  readonly ctx: PluginRouteContext;
  readonly resolveTsxRenderProps: ResolveTsxPropsFn;
}): Promise<boolean> {
  const { state, ctx, resolveTsxRenderProps } = options;
  try {
    if (await handleApiCollectionRoutes(state, ctx)) return true;
    if (
      ctx.method === "GET" &&
      (await dispatchApiGetRoute({ state, ctx, resolveTsxRenderProps }))
    ) {
      return true;
    }
    return await dispatchApiActionOrProposal(state, ctx);
  } catch (error) {
    handleRouteError(ctx.res, error);
    return true;
  }
}
