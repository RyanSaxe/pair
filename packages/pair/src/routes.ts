import type { IncomingMessage } from "node:http";
import {
  HttpError,
  compileTailwindCss,
  isPreviewOrAutomationRequest,
  loadUserThemeCss,
  prefersJsonResponse,
  readJsonBody,
  readOverlaySidecar,
  sendJson,
  sendRedirect,
} from "@ryansaxe/pair-server";
import type { PluginRouteContext } from "@ryansaxe/pair-server";
import {
  parsePositiveRevisionParam,
  resolvePairPageRevision,
  resolvePairSnapshotInputs,
} from "./page-persistence.ts";
import {
  broadcastNotificationDiff,
  buildViewContext,
  closeCompletedProposalRuns,
  compilePageModule,
  emitMutation,
  notifyAgentOfProposalDecision,
  requirePage,
  requireRound,
  resolvePage,
} from "./plugin-context.ts";
import type { PairRoute, PluginState, ViewTarget } from "./plugin-context.ts";
import { mergeSeenPagesAcrossRounds } from "./session-rules.ts";
import type { GetSessionOptions } from "./session-store.ts";
import {
  CreateWorkItemInputSchema,
  MarkSeenPagesInputSchema,
  ProposalActionInputSchema,
} from "./session-types.ts";
import type { PairSession } from "./session-types.ts";
import { hasPreviewQueryParam, roundRoute } from "./shared/routes.ts";
import {
  renderPairRoundExportHtml,
  renderPlanSnapshotHtml,
} from "./shell-export.ts";
import {
  pairClientAssets,
  renderPairShellPage,
  renderPairViewFragment,
} from "./shell.ts";

const MAX_JSON_BYTES = 4 * 1024 * 1024;

function pageHydrationOptions(
  pageId: string,
  rawRound: string | null | undefined,
): GetSessionOptions {
  if (!rawRound) return { hydratePageId: pageId };
  const round = Number(rawRound);
  return Number.isInteger(round) && round >= 1
    ? { hydrateRound: round, hydratePageId: pageId }
    : { includeContent: false };
}

function requireSession(
  state: PluginState,
  id: string,
  options?: GetSessionOptions,
): PairSession {
  const session = state.sessions.getSession(id, options);
  if (!session) throw new HttpError(404, `Session "${id}" not found.`);
  return session;
}

function resolveRequestedView(
  session: PairSession,
  params: URLSearchParams,
): ViewTarget {
  const pageId = params.get("page");
  const rawRound = params.get("round");
  const kind = params.get("view") ?? (pageId ? "page" : "agreed");
  if (kind === "agreed" || kind === "work") {
    return { session, round: requireRound(session, rawRound), view: { kind } };
  }
  if (kind !== "page") throw new HttpError(400, "Invalid view parameter.");
  if (!pageId) throw new HttpError(400, "Missing page parameter.");
  const { round, page } = requirePage(session, pageId, rawRound);
  return { session, round, view: { kind, page } };
}

function isSpeculativeRequest(req: IncomingMessage): boolean {
  const purpose = req.headers["sec-purpose"];
  const raw = Array.isArray(purpose) ? purpose.join(",") : (purpose ?? "");
  return /prefetch|prerender/i.test(raw);
}

async function handleView(
  state: PluginState,
  { req, res, url }: PluginRouteContext,
  [sessionId = ""]: readonly string[],
): Promise<void> {
  res.setHeader("Cache-Control", "no-store");
  const pageId = url.searchParams.get("page");
  const rawRound = url.searchParams.get("round");
  const kind = url.searchParams.get("view") ?? (pageId ? "page" : "agreed");
  const hydrateOptions: GetSessionOptions =
    kind === "page" && pageId
      ? pageHydrationOptions(pageId, rawRound)
      : { includeContent: false };
  const target = resolveRequestedView(
    requireSession(state, sessionId, hydrateOptions),
    url.searchParams,
  );
  const context = await buildViewContext(state, {
    ...target,
    requestedRevision: parsePositiveRevisionParam(url.searchParams.get("rev")),
  });
  const isSwitch = url.searchParams.get("sessionSwitch") === "1";
  if (isSwitch && !isSpeculativeRequest(req)) {
    res.setHeader(
      "Set-Cookie",
      `pair-last=${encodeURIComponent(target.session.id)}; Path=/; HttpOnly; SameSite=Lax`,
    );
  }
  sendJson(
    res,
    200,
    renderPairViewFragment({
      ...context,
      ...(isSwitch
        ? {
            sessionSwitch: {
              allSessions: state.sessions.listSessionSummaries(),
              overlayPrefs: state.getOverlayPrefs(),
            },
          }
        : {}),
    }),
  );
}

async function handleExport(
  state: PluginState,
  { res, url }: PluginRouteContext,
  [sessionId = ""]: readonly string[],
): Promise<void> {
  res.setHeader("Cache-Control", "no-store");
  const session = requireSession(state, sessionId);
  const round = requireRound(session, url.searchParams.get("round"));
  const sources = round.pages
    .filter((p) => p.status === "published")
    .map((p) => p.content)
    .join("\n");
  const snapshotInputs =
    round.number === session.round && state.pairStore
      ? readOverlaySidecar(state.pairStore, session.id).inputs
      : resolvePairSnapshotInputs({
          pairStore: state.pairStore,
          session,
          round,
        });
  const html = renderPairRoundExportHtml({
    session,
    round,
    theme: state.getTheme(),
    tailwindCss: sources ? await compileTailwindCss(sources) : "",
    snapshotInputs,
  });
  res.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": Buffer.byteLength(html),
    "Content-Disposition": `attachment; filename="${session.id}-round-${round.number}.html"`,
  });
  res.end(html);
}

async function handleProposalAction(
  state: PluginState,
  { req, res }: PluginRouteContext,
  [sessionId = "", proposalId = ""]: readonly string[],
): Promise<void> {
  const input = ProposalActionInputSchema.parse(
    await readJsonBody(req, MAX_JSON_BYTES),
  );
  const before = state.sessions.getSession(sessionId, {
    includeContent: false,
  });
  const result = state.sessions.applyProposalAction(
    sessionId,
    proposalId,
    input,
  );
  const payload = { session: result.session, proposal: result.proposal };
  if (!result.changed) {
    sendJson(res, 200, payload);
    return;
  }
  if (result.proposal.state === "declined") {
    closeCompletedProposalRuns(state, sessionId, [result.proposal]);
  }
  emitMutation(state, "proposal:updated", result.session);
  broadcastNotificationDiff(state, before, result.session);
  if (input.action) {
    await notifyAgentOfProposalDecision(state, {
      ...payload,
      action: input.action,
    });
  }
  sendJson(res, 200, payload);
}

async function handleCreateWorkItem(
  state: PluginState,
  { req, res }: PluginRouteContext,
  [sessionId = ""]: readonly string[],
): Promise<void> {
  const input = CreateWorkItemInputSchema.parse(
    await readJsonBody(req, MAX_JSON_BYTES),
  );
  const result = state.sessions.createWorkItem(sessionId, input);
  emitMutation(state, "proposal:created", result.session);
  if (input.mode === "start") {
    await notifyAgentOfProposalDecision(state, {
      ...result,
      action: input.place,
    });
  }
  sendJson(res, 201, result);
}

async function handleMarkSeen(
  state: PluginState,
  { req, res, url }: PluginRouteContext,
  [sessionId = ""]: readonly string[],
): Promise<void> {
  res.setHeader("Cache-Control", "no-store");
  if (isPreviewOrAutomationRequest(req, url)) {
    sendJson(res, 200, { ok: true, ignored: true });
    return;
  }
  const { round, pages } = MarkSeenPagesInputSchema.parse(
    await readJsonBody(req, MAX_JSON_BYTES),
  );
  const before = state.sessions.getSession(sessionId, {
    includeContent: false,
  });
  const { session, changed } = state.sessions.markPagesSeen(
    sessionId,
    round,
    pages,
  );
  const seenPages = mergeSeenPagesAcrossRounds(session.seenPages);
  if (changed) {
    state.sse?.broadcast("collection:updated", {
      collectionId: sessionId,
      sessionId,
      targetId: sessionId,
      round,
      kind: "pages:seen",
      seenPages,
    });
    broadcastNotificationDiff(state, before, session);
  }
  sendJson(res, 200, { ok: true, round, seenPages });
}

export const API_ROUTES: readonly PairRoute[] = [
  {
    method: "GET",
    pattern: /^\/api\/pair\/sessions\/([^/]+)\/view$/,
    handle: handleView,
  },
  {
    method: "GET",
    pattern: /^\/api\/pair\/sessions\/([^/]+)\/export$/,
    handle: handleExport,
  },
  {
    method: "GET",
    pattern: /^\/api\/pair\/sessions\/([^/]+)\/plan$/,
    handle: (state, { res }, [sessionId = ""]) =>
      sendJson(res, 200, state.sessions.buildPlanBundle(sessionId)),
  },
  {
    method: "POST",
    pattern: /^\/api\/pair\/sessions\/([^/]+)\/seen$/,
    handle: handleMarkSeen,
  },
  {
    method: "POST",
    pattern: /^\/api\/pair\/sessions\/([^/]+)\/proposals\/([^/]+)\/action$/,
    handle: handleProposalAction,
  },
  {
    method: "POST",
    pattern: /^\/api\/pair\/sessions\/([^/]+)\/work-items$/,
    handle: handleCreateWorkItem,
  },
  {
    method: "DELETE",
    pattern: /^\/api\/pair\/sessions\/([^/]+)\/work-items\/([^/]+)$/,
    handle: (state, { res }, [sessionId = "", proposalId = ""]) => {
      const session = state.sessions.deleteSavedWorkItem(sessionId, proposalId);
      emitMutation(state, "proposal:updated", session);
      sendJson(res, 200, { ok: true, session });
    },
  },
];

function sendSessionHtml(
  ctx: Pick<PluginRouteContext, "req" | "res">,
  sessionId: string,
  html: string,
): void {
  const headers: Record<string, string | number> = {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": Buffer.byteLength(html),
    "Cache-Control": "no-store",
  };
  if (!isSpeculativeRequest(ctx.req)) {
    headers["Set-Cookie"] =
      `pair-last=${encodeURIComponent(sessionId)}; Path=/; HttpOnly; SameSite=Lax`;
  }
  ctx.res.writeHead(200, headers);
  ctx.res.end(html);
}

async function sendShell(
  state: PluginState,
  { req, res, url }: PluginRouteContext,
  target: ViewTarget,
): Promise<void> {
  const theme = state.getTheme();
  const context = await buildViewContext(state, {
    ...target,
    requestedRevision: parsePositiveRevisionParam(url.searchParams.get("rev")),
  });
  const html = renderPairShellPage({
    ...context,
    allSessions: state.sessions.listSessionSummaries(),
    theme,
    userThemeCss: loadUserThemeCss(state.configDir, theme),
    overlayScriptUrl: state.overlayScriptUrl,
    overlayPrefs: state.getOverlayPrefs(),
    isPreview: hasPreviewQueryParam(url.search),
  });
  sendSessionHtml({ req, res }, target.session.id, html);
}

async function handleAgreedOrWork(
  state: PluginState,
  ctx: PluginRouteContext,
  [sessionId = "", view]: readonly string[],
): Promise<boolean> {
  const session = state.sessions.getSession(sessionId, {
    includeContent: false,
  });
  if (!session) return false;
  await sendShell(state, ctx, {
    session,
    round: requireRound(session, null),
    view: { kind: view === "work" ? "work" : "agreed" },
  });
  return true;
}

async function handleRoundAgreed(
  state: PluginState,
  ctx: PluginRouteContext,
  [sessionId = "", rawRound = ""]: readonly string[],
): Promise<boolean> {
  const session = state.sessions.getSession(sessionId, {
    includeContent: false,
  });
  if (!session) return false;
  await sendShell(state, ctx, {
    session,
    round: requireRound(session, rawRound),
    view: { kind: "agreed" },
  });
  return true;
}

function hasValidRoundNumber(session: PairSession, raw: string): boolean {
  if (!/^\d+$/.test(raw)) return false;
  const num = Number(raw);
  return session.rounds.some((r) => r.number === num);
}

function buildMissingPageRedirect(
  session: PairSession,
  rawRound: string,
  search: string,
): string {
  const targetRound =
    rawRound && hasValidRoundNumber(session, rawRound)
      ? Number(rawRound)
      : session.round;
  const base = roundRoute(session, targetRound);
  const params = new URLSearchParams(search);
  params.delete("rev");
  const rawQueryRound = params.get("r");
  if (rawQueryRound !== null && !hasValidRoundNumber(session, rawQueryRound)) {
    params.delete("r");
  }
  const qs = params.toString();
  return qs ? `${base}?${qs}` : base;
}

async function handlePage(
  state: PluginState,
  ctx: PluginRouteContext,
  [sessionId = "", rawRound = "", pageId = ""]: readonly string[],
): Promise<boolean> {
  const session = state.sessions.getSession(
    sessionId,
    pageHydrationOptions(pageId, rawRound || null),
  );
  if (!session) return false;
  if (prefersJsonResponse(ctx.req)) {
    const { round, page } = requirePage(session, pageId, rawRound || null);
    await sendShell(state, ctx, {
      session,
      round,
      view: { kind: "page", page },
    });
    return true;
  }
  const resolved = resolvePage(session, pageId, rawRound || null);
  if (!resolved) {
    sendRedirect(
      ctx.res,
      buildMissingPageRedirect(session, rawRound, ctx.url.search),
    );
    return true;
  }
  await sendShell(state, ctx, {
    session,
    round: resolved.round,
    view: { kind: "page", page: resolved.page },
  });
  return true;
}

function handlePageData(
  state: PluginState,
  { res, url }: PluginRouteContext,
  [sessionId = "", rawRound = "", pageId = ""]: readonly string[],
): boolean {
  const session = state.sessions.getSession(
    sessionId,
    pageHydrationOptions(pageId, rawRound || null),
  );
  if (!session) return false;
  const { round, page } = requirePage(session, pageId, rawRound || null);
  const resolved = resolvePairPageRevision({
    pairStore: state.pairStore,
    session,
    round,
    page,
    requestedRevision: parsePositiveRevisionParam(url.searchParams.get("rev")),
  });
  const body = JSON.stringify(resolved.page.data ?? {});
  res.writeHead(200, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  res.end(body);
  return true;
}

async function handlePageModule(
  state: PluginState,
  { res, url }: PluginRouteContext,
  [sessionId = "", rawRound = "", pageId = ""]: readonly string[],
): Promise<boolean> {
  const session = state.sessions.getSession(
    sessionId,
    pageHydrationOptions(pageId, rawRound || null),
  );
  if (!session) return false;
  const { round, page } = requirePage(session, pageId, rawRound || null);
  const { code, hash } = await compilePageModule(state, {
    session,
    round,
    page,
    view: { kind: "page", page },
    requestedRevision: parsePositiveRevisionParam(url.searchParams.get("rev")),
  });
  const pinned = url.searchParams.get("v") === hash;
  res.writeHead(200, {
    "Access-Control-Allow-Origin": "*",
    "Content-Type": "application/javascript; charset=utf-8",
    "Content-Length": Buffer.byteLength(code),
    "Cache-Control": pinned
      ? "public, max-age=31536000, immutable"
      : "no-store",
  });
  res.end(code);
  return true;
}

async function handlePlan(
  state: PluginState,
  { req, res, url }: PluginRouteContext,
  [sessionId = ""]: readonly string[],
): Promise<boolean> {
  const session = state.sessions.getSession(sessionId, {
    includeContent: false,
  });
  if (!session) return false;
  const plan = state.sessions.buildPlanBundle(session.id);
  if (
    url.searchParams.get("format") === "json" ||
    req.headers.accept?.includes("application/json")
  ) {
    sendJson(res, 200, plan);
    return true;
  }
  const sources = plan.bundle.pages
    .filter((p) => p.kind === "html" || p.kind === "tsx")
    .map((p) => p.content)
    .join("\n");
  const html = renderPlanSnapshotHtml({
    session,
    plan,
    theme: state.getTheme(),
    tailwindCss: sources ? await compileTailwindCss(sources) : "",
  });
  sendSessionHtml({ req, res }, session.id, html);
  return true;
}

export const BROWSER_ROUTES: readonly PairRoute[] = [
  {
    method: "GET",
    pattern: /^\/__pair\/pair-shell\/(.+)$/,
    handle: (_state, ctx) => pairClientAssets.handle(ctx),
  },
  {
    method: "GET",
    pattern: /^\/s\/([^/]+)(?:\/(agreed|work))?$/,
    handle: handleAgreedOrWork,
  },
  { method: "GET", pattern: /^\/s\/([^/]+)\/plan$/, handle: handlePlan },
  {
    method: "GET",
    pattern: /^\/s\/([^/]+)\/r\/(\d+)\/agreed$/,
    handle: handleRoundAgreed,
  },
  {
    method: "GET",
    pattern: /^\/s\/([^/]+)(?:\/r\/(\d+))?\/p\/([^/]+)$/,
    handle: handlePage,
  },
  {
    method: "GET",
    pattern: /^\/s\/([^/]+)(?:\/r\/(\d+))?\/p\/([^/]+)\/data\.json$/,
    handle: handlePageData,
  },
  {
    method: "GET",
    pattern: /^\/s\/([^/]+)(?:\/r\/(\d+))?\/p\/([^/]+)\/module\.js$/,
    handle: handlePageModule,
  },
];
