import {
  HttpError,
  compileTailwindCss,
  isPreviewOrAutomationRequest,
  readJsonBody,
  readOverlaySidecar,
  sendJson,
} from "@ryansaxe/pair-server";
import type { PluginRouteContext } from "@ryansaxe/pair-server";
import {
  parsePositiveRevisionParam,
  resolvePairSnapshotInputs,
} from "./page-revisions.ts";
import { emitMutation } from "./plugin-context.ts";
import type { PairRoute, PluginState } from "./plugin-context.ts";
import { notifyAgentOfProposalDecision } from "./proposal-feedback.ts";
import {
  CreateWorkItemInputSchema,
  MarkSeenPagesInputSchema,
  ProposalActionInputSchema,
} from "./session-types.ts";
import type { PairRound, PairSession } from "./session-types.ts";
import { renderPairRoundExportHtml } from "./shell-export.ts";
import { renderPairViewFragment } from "./shell.ts";
import { buildViewContext, requirePage, requireRound } from "./view-context.ts";
import type { ViewTarget } from "./view-context.ts";

const MAX_JSON_BYTES = 4 * 1024 * 1024;

function requireSession(state: PluginState, id: string): PairSession {
  const session = state.sessions.getSession(id);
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

async function handleView(
  state: PluginState,
  { res, url }: PluginRouteContext,
  [sessionId = ""]: readonly string[],
): Promise<void> {
  res.setHeader("Cache-Control", "no-store");
  const target = resolveRequestedView(
    requireSession(state, sessionId),
    url.searchParams,
  );
  const context = await buildViewContext(state, {
    ...target,
    requestedRevision: parsePositiveRevisionParam(url.searchParams.get("rev")),
  });
  sendJson(res, 200, renderPairViewFragment(context));
}

function readExportInputs(
  state: PluginState,
  session: PairSession,
  round: PairRound,
): Record<string, unknown> | undefined {
  const { pairStore } = state;
  return round.number === session.round && pairStore
    ? readOverlaySidecar(pairStore, session.id).inputs
    : resolvePairSnapshotInputs({ pairStore, session, round });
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
  const html = renderPairRoundExportHtml({
    session,
    round,
    theme: state.getTheme(),
    tailwindCss: sources ? await compileTailwindCss(sources) : "",
    snapshotInputs: readExportInputs(state, session, round),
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
  const result = state.sessions.applyProposalAction(
    sessionId,
    proposalId,
    input,
  );
  emitMutation(state, "proposal:updated", result.session);
  if (input.action) {
    await notifyAgentOfProposalDecision(state, {
      ...result,
      action: input.action,
    });
  }
  sendJson(res, 200, result);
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

function handleDeleteWorkItem(
  state: PluginState,
  { res }: PluginRouteContext,
  [sessionId = "", proposalId = ""]: readonly string[],
): void {
  const session = state.sessions.deleteSavedWorkItem(sessionId, proposalId);
  emitMutation(state, "proposal:updated", session);
  sendJson(res, 200, { ok: true, session });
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
  const { session, changed } = state.sessions.markPagesSeen(
    sessionId,
    round,
    pages,
  );
  const seenPages = session.seenPages[String(round)] ?? {};
  if (changed) {
    state.sse?.broadcast("collection:updated", {
      collectionId: sessionId,
      sessionId,
      round,
      kind: "pages:seen",
      seenPages,
    });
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
    handle: handleDeleteWorkItem,
  },
];
