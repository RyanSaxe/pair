import type { IncomingMessage, ServerResponse } from "node:http";
import type { Attachment, ThemeConfig } from "@ryansaxe/pair-protocol";
import type { OverlayConfig } from "@ryansaxe/pair-protocol/overlay-types";
import {
  escapeInlineStyleCss,
  formatInlineStyleTag,
} from "@ryansaxe/pair-protocol";
import {
  buildFeedbackState,
  compileTailwindCss,
  readOverlaySidecar,
  resolveConfigDir,
  updateTargetStatus,
  wakeTargetWithMessage,
} from "@ryansaxe/pair-server";
import type {
  PairStore,
  PluginRouteContext,
  SseBroker,
  TsxCompiler,
} from "@ryansaxe/pair-server";
import { ZodError } from "zod";
import {
  buildSessionPageRevisions,
  parsePositiveRevisionParam,
  resolvePairPageRevision,
  resolvePairSnapshotInputs,
} from "./page-revisions.ts";
import { RoundAdvanceError } from "./plugin-collection.ts";
import type { PairSessionStore, PlanBundleResult } from "./session-store.ts";
import { PlanSnapshotError, ReviewerProposalError } from "./session-store.ts";
import type {
  PairPage,
  PairProposal,
  PairRound,
  PairSession,
} from "./session-types.ts";
import {
  CreateWorkItemInputSchema,
  MarkSeenPagesInputSchema,
  ProposalActionInputSchema,
} from "./session-types.ts";
import { renderPairRoundExportHtml, renderPairViewFragment } from "./shell.ts";
import type { ShellView } from "./shell.ts";
import type { ShellLiveContext } from "./shell-work.ts";
import { buildPairThemeCss } from "./shell-styles.ts";

const MAX_JSON_BYTES = 4 * 1024 * 1024;

export type PairMutationKind =
  | "session:created"
  | "agreed:updated"
  | "round:created"
  | "page:upserted"
  | "phase:updated"
  | "proposal:created"
  | "proposal:updated";

export interface PairMutationEvent {
  readonly kind: PairMutationKind;
  readonly session: PairSession;
}

export interface PluginState {
  readonly sessions: PairSessionStore;
  readonly overlayScriptUrl: string;
  configDir?: string;
  env?: NodeJS.ProcessEnv;
  tsxCompiler: TsxCompiler;
  pairStore: PairStore | null;
  readonly onMutate?: (event: PairMutationEvent) => void;
  sse: SseBroker | null;
  getTheme: () => Partial<ThemeConfig> | undefined;
  getOverlayPrefs?: () => OverlayConfig["overlayPrefs"];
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
  if (error instanceof RoundAdvanceError) {
    sendJson(res, error.statusCode, { error: error.message });
    return;
  }
  if (error instanceof ReviewerProposalError) {
    sendJson(res, error.statusCode, { error: error.message });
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

function broadcastLatestProposalNotification(
  state: PluginState,
  session: PairSession,
): void {
  if (!state.sse) return;
  const latest = state.sessions
    .buildSessionNotifications(session)
    .find((item) => item.category === "proposal" && item.unread);
  if (latest) {
    state.sse.broadcast("notification:created", latest);
  }
}

function emitSessionMutation(options: {
  readonly state: PluginState;
  readonly kind: PairMutationKind;
  readonly session: PairSession;
  readonly broadcastProposalNotification?: boolean;
}): void {
  const {
    state,
    kind,
    session,
    broadcastProposalNotification = true,
  } = options;
  if (state.sse) {
    state.sse.broadcast("collection:updated", {
      collectionId: session.id,
      sessionId: session.id,
      round: session.round,
      phase: session.phase,
      kind,
    });
    if (kind === "proposal:created" && broadcastProposalNotification) {
      broadcastLatestProposalNotification(state, session);
    }
  }
  state.onMutate?.({ kind, session });
}

export function emitMutation(
  state: PluginState,
  kind: PairMutationKind,
  session: PairSession,
): void {
  emitSessionMutation({ state, kind, session });
}

export function readSessionLiveContext(
  state: PluginState,
  session: PairSession,
  round: PairRound,
): ShellLiveContext {
  const pairStore = state.pairStore;
  if (!pairStore) return {};
  const feedback = buildFeedbackState(pairStore, session.id);
  const cutoff = round.completedAt ?? round.createdAt;
  const minFeedbackRevision =
    round.pages.length === 0 && round.number > 1
      ? round.number - 1
      : round.number;
  const pendingFeedback = pairStore
    .listFeedback(session.id)
    .filter(
      (batch) =>
        !batch.outcome &&
        (batch.revision >= minFeedbackRevision || batch.createdAt >= cutoff),
    );
  return {
    ...(feedback.status ? { liveStatus: feedback.status } : {}),
    ...(feedback.runs && Object.keys(feedback.runs).length > 0
      ? { liveRuns: feedback.runs }
      : {}),
    ...(pendingFeedback.length > 0 ? { pendingFeedback } : {}),
  };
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
  <p style="color:var(--fg-3);margin:0 0 6px;font-size:13px">Plan · Round ${plan.bundle.round}</p>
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
  readonly revision?: number;
}) => Promise<{
  readonly tsxModuleUrl?: string;
  readonly tsxCompileError?: string;
}>;

const API_VIEW_RE = /^\/api\/pair\/sessions\/([^/]+)\/view$/;
const API_EXPORT_RE = /^\/api\/pair\/sessions\/([^/]+)\/export$/;
const API_PLAN_RE = /^\/api\/pair\/sessions\/([^/]+)\/plan$/;
const API_PROP_ACTION_RE =
  /^\/api\/pair\/sessions\/([^/]+)\/proposals\/([^/]+)\/action$/;
const API_WORK_ITEMS_RE = /^\/api\/pair\/sessions\/([^/]+)\/work-items$/;
const API_WORK_ITEM_DETAIL_RE =
  /^\/api\/pair\/sessions\/([^/]+)\/work-items\/([^/]+)$/;
const API_SEEN_RE = /^\/api\/pair\/sessions\/([^/]+)\/seen$/;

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

function findFallbackRoundForPage(
  session: PairSession,
  pageId: string,
): PairRound | null {
  const sorted = [...session.rounds].toSorted((a, b) => b.number - a.number);
  return (
    sorted.find((round) => round.pages.some((p) => p.id === pageId)) ?? null
  );
}

function resolvePageInSession(options: {
  readonly session: PairSession;
  readonly round: PairRound;
  readonly rawPage: string;
  readonly pinnedRound: boolean;
}): { readonly round: PairRound; readonly view: ShellView } | null {
  const { session, round, rawPage, pinnedRound } = options;
  const direct = round.pages.find((p) => p.id === rawPage);
  if (direct) return { round, view: { kind: "page", page: direct } };
  if (pinnedRound) return null;
  const fallbackRound = findFallbackRoundForPage(session, rawPage);
  const fallbackPage = fallbackRound?.pages.find((p) => p.id === rawPage);
  if (!fallbackRound || !fallbackPage) return null;
  return { round: fallbackRound, view: { kind: "page", page: fallbackPage } };
}

function resolveRequestedView(
  session: PairSession,
  round: PairRound,
  params: URLSearchParams,
):
  | { readonly round: PairRound; readonly view: ShellView }
  | { readonly status: number; readonly error: string } {
  const rawView = params.get("view");
  const rawPage = params.get("page");
  const mode = rawView ?? (rawPage ? "page" : "agreed");
  if (mode === "agreed") return { round, view: { kind: "agreed" } };
  if (mode === "work") return { round, view: { kind: "work" } };
  if (mode !== "page") return { status: 400, error: "Invalid view parameter." };
  if (!rawPage) return { status: 400, error: "Missing page parameter." };
  return (
    resolvePageInSession({
      session,
      round,
      rawPage,
      pinnedRound: Boolean(params.get("round")),
    }) ?? {
      status: 404,
      error: "Page not found.",
    }
  );
}

async function compileEffectivePageCss(view: ShellView): Promise<string> {
  if (view.kind !== "page" || view.page.status !== "published") return "";
  return compileTailwindCss(view.page.content);
}

function resolveExportSnapshotInputs(
  state: PluginState,
  session: PairSession,
  round: PairRound,
): Record<string, unknown> | undefined {
  if (round.number === session.round) {
    return state.pairStore
      ? readOverlaySidecar(state.pairStore, session.id).inputs
      : undefined;
  }
  return resolvePairSnapshotInputs({
    pairStore: state.pairStore,
    session,
    round,
  });
}

function resolveEffectiveViewAndRev(options: {
  readonly state: PluginState;
  readonly session: PairSession;
  readonly round: PairRound;
  readonly view: ShellView;
  readonly requestedRev: number | undefined;
}): {
  readonly effectiveView: ShellView;
  readonly activePage: PairPage | undefined;
  readonly pageRevision: number | undefined;
  readonly outline: ReturnType<typeof resolvePairPageRevision>["outline"];
} {
  const { state, session, round, view, requestedRev } = options;
  if (view.kind !== "page") {
    return {
      effectiveView: view,
      activePage: undefined,
      pageRevision: undefined,
      outline: undefined,
    };
  }
  const resolved = resolvePairPageRevision({
    pairStore: state.pairStore,
    session,
    round,
    page: view.page,
    requestedRevision: requestedRev,
  });
  return {
    effectiveView: { kind: "page", page: resolved.page },
    activePage: resolved.page,
    pageRevision: resolved.revision,
    outline: resolved.outline,
  };
}

async function buildViewFragmentForRequest(options: {
  readonly state: PluginState;
  readonly session: PairSession;
  readonly round: PairRound;
  readonly view: ShellView;
  readonly requestedRev: number | undefined;
  readonly resolveTsxRenderProps: ResolveTsxPropsFn;
}): Promise<ReturnType<typeof renderPairViewFragment>> {
  const { state, session, round, view, requestedRev, resolveTsxRenderProps } =
    options;
  const { effectiveView, activePage, pageRevision, outline } =
    resolveEffectiveViewAndRev({ state, session, round, view, requestedRev });
  const tsxProps = activePage
    ? await resolveTsxRenderProps({
        state,
        session,
        round,
        page: activePage,
        revision: pageRevision,
      })
    : {};
  const tailwindCss = await compileEffectivePageCss(effectiveView);
  const live = readSessionLiveContext(state, session, round);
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
  return renderPairViewFragment({
    session,
    round,
    view: effectiveView,
    tsxModuleUrl: tsxProps.tsxModuleUrl,
    tsxCompileError: tsxProps.tsxCompileError,
    tailwindCss,
    snapshotInputs,
    live,
    pageRevisions,
    ...(outline ? { outline } : {}),
  });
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
    session,
    roundResult.round,
    ctx.url.searchParams,
  );
  if ("error" in viewResult) {
    sendNoStoreJson(ctx.res, viewResult.status, { error: viewResult.error });
    return true;
  }

  const fragment = await buildViewFragmentForRequest({
    state,
    session,
    round: viewResult.round,
    view: viewResult.view,
    requestedRev: parsePositiveRevisionParam(ctx.url.searchParams.get("rev")),
    resolveTsxRenderProps,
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

  const snapshotInputs = resolveExportSnapshotInputs(
    state,
    session,
    roundResult.round,
  );
  const html = renderPairRoundExportHtml({
    session,
    round: roundResult.round,
    theme: state.getTheme(),
    tailwindCss,
    snapshotInputs,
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
  const planMatch = API_PLAN_RE.exec(ctx.pathname);
  if (planMatch) {
    const sessionId = decodeSegment(planMatch[1] ?? "");
    if (!sessionId) {
      sendJson(ctx.res, 400, { error: "Invalid session ID." });
      return true;
    }
    sendJson(ctx.res, 200, state.sessions.buildPlanBundle(sessionId));
    return true;
  }
  return false;
}

const PROPOSAL_DECISION_VALUES: Readonly<Record<string, string>> = {
  here: "start-here",
  sub: "start-sub-session",
  agent: "start-new-agent",
  decline: "declined",
};

function formatProposalActionSummary(
  action: string,
  proposal: PairProposal,
): string {
  if (action === "decline") {
    return `Reviewer declined proposal "${proposal.title}" (${proposal.id}).`;
  }
  const planNote = proposal.planItFirst ? " [plan first]" : "";
  const base = `Reviewer started proposal "${proposal.title}" (${proposal.id}) via ${action}${planNote}`;
  if (proposal.origin === "reviewer") {
    const words = (proposal.startedWords ?? proposal.delivers).trim();
    if (words && words !== proposal.title) {
      return `${base}: ${words}`;
    }
  }
  return `${base}.`;
}

function resolveProposalAttachments(
  pairStore: PairStore,
  sessionId: string,
  proposal: PairProposal,
): Attachment[] {
  const resolved: Attachment[] = [];
  for (const img of proposal.images) {
    const stored = pairStore.getAttachment(sessionId, img.id);
    if (stored) resolved.push(stored);
  }
  return resolved;
}

async function wakeSessionForProposal(options: {
  readonly state: PluginState;
  readonly pairStore: PairStore;
  readonly session: PairSession;
  readonly summary: string;
}): Promise<void> {
  const { state, pairStore, session, summary } = options;
  const env = state.env ?? process.env;
  const configDir = state.configDir ?? resolveConfigDir(env);
  const wakeMessage = `${summary} Read with read_feedback({ targetId: "${session.id}" }) and respond with reply_feedback.`;
  const { result: wakeResult } = await wakeTargetWithMessage(
    { store: pairStore, configDir, env },
    { targetId: session.id, lease: session.lease, message: wakeMessage },
  );
  if (
    state.sse &&
    wakeResult?.ok &&
    pairStore.getTargetLiveness(session.id) === "live"
  ) {
    updateTargetStatus({ store: pairStore, sse: state.sse }, session.id, {
      text: "Sent to agent",
      state: "running",
      runId: "main",
    });
  }
}

async function notifyAgentOfProposalDecision(options: {
  readonly state: PluginState;
  readonly session: PairSession;
  readonly proposal: PairProposal;
  readonly action: string;
}): Promise<void> {
  const { state, session, proposal, action } = options;
  const decisionValue = PROPOSAL_DECISION_VALUES[action];
  const pairStore = state.pairStore;
  if (!decisionValue || !pairStore) return;

  const summary = formatProposalActionSummary(action, proposal);
  const attachments = resolveProposalAttachments(
    pairStore,
    session.id,
    proposal,
  );
  const batch = pairStore.createFeedback(session.id, {
    revision: session.round,
    intent: action === "decline" ? "decline-proposal" : "start-proposal",
    summary,
    ...(attachments.length > 0 ? { attachments } : {}),
    items: [
      {
        id: `proposal-${proposal.id}-${Date.now()}`,
        kind: "decision",
        label: `Proposal: ${proposal.title} (${proposal.id})`,
        value: decisionValue,
        text: summary,
      },
    ],
  });
  state.sse?.broadcast("feedback:created", {
    targetId: session.id,
    feedback: batch,
  });
  await wakeSessionForProposal({ state, pairStore, session, summary });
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
  const parsed = ProposalActionInputSchema.parse(raw);
  const result = state.sessions.applyProposalAction(sessionId, propId, parsed);
  emitMutation(state, "proposal:updated", result.session);
  if (parsed.action) {
    await notifyAgentOfProposalDecision({
      state,
      session: result.session,
      proposal: result.proposal,
      action: parsed.action,
    });
  }
  sendJson(ctx.res, 200, result);
  return true;
}

async function dispatchApiCreateWorkItemRoute(
  state: PluginState,
  ctx: PluginRouteContext,
  match: RegExpExecArray,
): Promise<boolean> {
  const sessionId = decodeSegment(match[1] ?? "");
  if (!sessionId) return false;
  const raw = await readJsonBody(ctx.req);
  const parsed = CreateWorkItemInputSchema.parse(raw);
  const result = state.sessions.createWorkItem(sessionId, parsed);
  emitSessionMutation({
    state,
    kind: "proposal:created",
    session: result.session,
    broadcastProposalNotification: false,
  });
  if (parsed.mode === "start") {
    await notifyAgentOfProposalDecision({
      state,
      session: result.session,
      proposal: result.proposal,
      action: parsed.place,
    });
  }
  sendJson(ctx.res, 201, result);
  return true;
}

async function dispatchApiDeleteWorkItemRoute(
  state: PluginState,
  ctx: PluginRouteContext,
  match: RegExpExecArray,
): Promise<boolean> {
  const sessionId = decodeSegment(match[1] ?? "");
  const propId = decodeSegment(match[2] ?? "");
  if (!sessionId || !propId) return false;
  const session = state.sessions.deleteSavedWorkItem(sessionId, propId);
  emitMutation(state, "proposal:updated", session);
  sendJson(ctx.res, 200, { ok: true, session });
  return true;
}

async function dispatchApiMarkSeenRoute(
  state: PluginState,
  ctx: PluginRouteContext,
  match: RegExpExecArray,
): Promise<boolean> {
  const sessionId = decodeSegment(match[1] ?? "");
  if (!sessionId) return false;
  const raw = await readJsonBody(ctx.req);
  const parsed = MarkSeenPagesInputSchema.parse(raw);
  const result = state.sessions.markPagesSeen(
    sessionId,
    parsed.round,
    parsed.pageIds,
  );
  const seenPages = result.session.seenPages[String(parsed.round)] ?? [];
  if (result.changed && state.sse) {
    state.sse.broadcast("collection:updated", {
      collectionId: sessionId,
      sessionId,
      round: parsed.round,
      kind: "pages:seen",
      seenPages,
    });
  }
  sendNoStoreJson(ctx.res, 200, { ok: true, round: parsed.round, seenPages });
  return true;
}

export async function handlePairApiRoute(options: {
  readonly state: PluginState;
  readonly ctx: PluginRouteContext;
  readonly resolveTsxRenderProps: ResolveTsxPropsFn;
}): Promise<boolean> {
  const { state, ctx, resolveTsxRenderProps } = options;
  try {
    if (ctx.method === "GET") {
      return await dispatchApiGetRoute({ state, ctx, resolveTsxRenderProps });
    }
    if (ctx.method === "POST") {
      const seenMatch = API_SEEN_RE.exec(ctx.pathname);
      if (seenMatch) {
        return await dispatchApiMarkSeenRoute(state, ctx, seenMatch);
      }
      const propMatch = API_PROP_ACTION_RE.exec(ctx.pathname);
      if (propMatch) {
        return await dispatchApiProposalRoute(state, ctx, propMatch);
      }
      const workItemMatch = API_WORK_ITEMS_RE.exec(ctx.pathname);
      if (workItemMatch) {
        return await dispatchApiCreateWorkItemRoute(state, ctx, workItemMatch);
      }
    }
    if (ctx.method === "DELETE") {
      const deleteMatch = API_WORK_ITEM_DETAIL_RE.exec(ctx.pathname);
      if (deleteMatch) {
        return await dispatchApiDeleteWorkItemRoute(state, ctx, deleteMatch);
      }
    }
    return false;
  } catch (error) {
    handleRouteError(ctx.res, error);
    return true;
  }
}
