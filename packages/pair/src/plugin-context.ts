import { createHash } from "node:crypto";
import type { ThemeConfig } from "@ryansaxe/pair-protocol";
import type { OverlayConfig } from "@ryansaxe/pair-protocol/overlay-types";
import {
  HttpError,
  compileTailwindCss,
  readOverlaySidecar,
  readTargetLiveStatus,
  resolveConfigDir,
  sendJson,
  updateTargetStatus,
  wakeTargetWithMessage,
} from "@ryansaxe/pair-server";
import type {
  PairIndexDb,
  PairStore,
  PluginRouteContext,
  SseBroker,
  TsxCompiler,
} from "@ryansaxe/pair-server";
import { ZodError } from "zod";
import {
  buildSessionPageRevisions,
  resolvePairPageRevision,
  resolvePairSnapshotInputs,
} from "./page-persistence.ts";
import { ReviewerProposalError, proposalGroupKey } from "./proposal-helpers.ts";
import { findFallbackRoundForPage, findLatestRound } from "./round-state.ts";
import { PlanSnapshotError, RoundAdvanceError } from "./session-helpers.ts";
import { toNotificationItem } from "./session-index.ts";
import type { PairSessionStore } from "./session-store.ts";
import type {
  PairPage,
  PairProposal,
  PairRound,
  PairSession,
  PairSessionNotification,
} from "./session-types.ts";
import { roundRoute } from "./shared/routes.ts";
import type { ShellLiveContext } from "./shell-work.ts";
import type { RenderPairViewFragmentOptions, ShellView } from "./shell.ts";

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
  readonly onMutate?: (event: PairMutationEvent) => void;
  configDir?: string;
  env?: NodeJS.ProcessEnv;
  tsxCompiler: TsxCompiler;
  pairStore: PairStore | null;
  indexDb: PairIndexDb | null;
  sse: SseBroker | null;
  getTheme: () => Partial<ThemeConfig> | undefined;
  getOverlayPrefs: () => OverlayConfig["overlayPrefs"];
}

export function emitMutation(
  state: PluginState,
  kind: PairMutationKind,
  session: PairSession,
): void {
  state.sse?.broadcast("collection:updated", {
    collectionId: session.id,
    sessionId: session.id,
    round: session.round,
    phase: session.phase,
    kind,
  });
  state.onMutate?.({ kind, session });
}

function isNotificationLive(notif: PairSessionNotification): boolean {
  return notif.attention === "review" || notif.unread;
}

function didReviewTextChange(
  prev: PairSessionNotification,
  next: PairSessionNotification,
): boolean {
  return (
    !prev.unread &&
    next.attention === "review" &&
    (prev.title !== next.title || prev.summary !== next.summary)
  );
}

/** Broadcasts any notifications created, refreshed, or settled by a transition. */
export function broadcastNotificationDiff(
  state: PluginState,
  before: PairSession | null | undefined,
  after: PairSession,
): void {
  const { sse } = state;
  if (!sse) return;
  const prevById = new Map(
    (before?.notifications ?? []).map((item) => [item.id, item]),
  );
  for (const next of after.notifications) {
    const prev = prevById.get(next.id);
    if (!prev || didReviewTextChange(prev, next)) {
      sse.broadcast("notification:created", toNotificationItem(after, next));
    } else if (isNotificationLive(prev) && !isNotificationLive(next)) {
      sse.broadcast("notification:read", { id: next.id, targetId: after.id });
    }
  }
}

function statusForMessage(message: string): number {
  if (message.startsWith("Invalid sessionId")) return 400;
  return message.includes("not found") ? 404 : 500;
}

function toErrorResponse(error: unknown): {
  readonly status: number;
  readonly body: Readonly<Record<string, unknown>>;
} {
  if (error instanceof PlanSnapshotError) {
    const { statusCode, message, openDecisionCount, phase } = error;
    return {
      status: statusCode,
      body: { error: message, openDecisionCount, phase },
    };
  }
  if (
    error instanceof RoundAdvanceError ||
    error instanceof ReviewerProposalError ||
    error instanceof HttpError
  ) {
    return { status: error.statusCode, body: { error: error.message } };
  }
  if (error instanceof ZodError) {
    const message = error.issues[0]?.message ?? "Validation failed.";
    return { status: 400, body: { error: message } };
  }
  const message =
    error instanceof Error ? error.message : "Internal server error.";
  return {
    status: error instanceof SyntaxError ? 400 : statusForMessage(message),
    body: { error: message },
  };
}

/** Handles one route; `false` leaves the request to the hub's own routes. */
type RouteHandler = (
  state: PluginState,
  ctx: PluginRouteContext,
  params: readonly string[],
) => Promise<boolean | void> | boolean | void;

export interface PairRoute {
  readonly method: string;
  readonly pattern: RegExp;
  readonly handle: RouteHandler;
}

function decodeParams(match: RegExpExecArray): string[] {
  try {
    return match.slice(1).map((raw) => decodeURIComponent(raw ?? ""));
  } catch {
    throw new HttpError(400, "Malformed URL segment.");
  }
}

export async function dispatchRoutes(
  routes: readonly PairRoute[],
  state: PluginState,
  ctx: PluginRouteContext,
): Promise<boolean> {
  for (const { method, pattern, handle } of routes) {
    const match = method === ctx.method ? pattern.exec(ctx.pathname) : null;
    if (!match) continue;
    try {
      return (await handle(state, ctx, decodeParams(match))) !== false;
    } catch (error) {
      const { status, body } = toErrorResponse(error);
      sendJson(ctx.res, status, body);
      return true;
    }
  }
  return false;
}

export interface ViewTarget {
  readonly session: PairSession;
  readonly round: PairRound;
  readonly view: ShellView;
  readonly requestedRevision?: number;
}

export function requireRound(
  session: PairSession,
  rawRound: string | null,
): PairRound {
  if (!rawRound) {
    const latest = findLatestRound(session);
    if (!latest) throw new HttpError(404, "Session has no rounds.");
    return latest;
  }
  const number = Number(rawRound);
  if (!Number.isInteger(number) || number < 1) {
    throw new HttpError(400, "Invalid round parameter.");
  }
  const found = session.rounds.find((r) => r.number === number);
  if (!found) throw new HttpError(404, `Round ${number} not found.`);
  return found;
}

/**
 * Finds a page in the round it was asked for. Without a pinned round, a page
 * the latest round dropped still opens from the newest round that had it.
 */
export function requirePage(
  session: PairSession,
  pageId: string,
  rawRound: string | null,
): { readonly round: PairRound; readonly page: PairPage } {
  const pinned = requireRound(session, rawRound);
  const inPinned = pinned.pages.some((p) => p.id === pageId);
  const round =
    inPinned || rawRound ? pinned : findFallbackRoundForPage(session, pageId);
  const page = round?.pages.find((p) => p.id === pageId);
  if (!round || !page) throw new HttpError(404, "Page not found.");
  return { round, page };
}

function readSessionLiveContext(
  state: PluginState,
  target: ViewTarget,
): ShellLiveContext {
  const { pairStore } = state;
  if (!pairStore) return {};
  const { session, round, view } = target;
  const { status, runs } = readTargetLiveStatus(pairStore, session.id);
  if (view.kind !== "work") {
    return {
      liveStatus: status ?? undefined,
      liveRuns: runs,
    };
  }
  const cutoff = round.completedAt ?? round.createdAt;
  // An empty later round is still answering the batch sent on the one before.
  const minRevision =
    round.pages.length === 0 && round.number > 1
      ? round.number - 1
      : round.number;
  return {
    liveStatus: status ?? undefined,
    liveRuns: runs,
    pendingFeedback: pairStore
      .listFeedback(session.id)
      .filter(
        (batch) =>
          !batch.outcome &&
          (batch.revision >= minRevision || batch.createdAt >= cutoff),
      ),
  };
}

function tsxCacheEntry(
  session: PairSession,
  round: PairRound,
  page: PairPage,
): { readonly hash: string; readonly key: string } {
  const hash = createHash("sha256")
    .update(page.content)
    .digest("hex")
    .slice(0, 12);
  return {
    hash,
    key: `pair:${session.id}:r${round.number}:${page.id}:${hash}`,
  };
}

export async function compilePageModule(
  state: PluginState,
  target: ViewTarget & { readonly page: PairPage },
): Promise<{ readonly code: string; readonly hash: string }> {
  const { session, round, requestedRevision } = target;
  const { page } = resolvePairPageRevision({
    ...target,
    pairStore: state.pairStore,
    requestedRevision,
  });
  if (page.kind !== "tsx") throw new HttpError(404, "TSX module not found.");
  const { hash, key } = tsxCacheEntry(session, round, page);
  const code = await state.tsxCompiler.compileModule(page.content, key);
  return { code, hash };
}

async function resolveTsxProps(
  state: PluginState,
  target: ViewTarget & {
    readonly page: PairPage;
    readonly revision: number | undefined;
  },
): Promise<{
  readonly tsxModuleUrl?: string;
  readonly tsxCompileError?: string;
}> {
  const { session, round, page, revision } = target;
  if (page.kind !== "tsx" || page.status !== "published") return {};
  const { hash, key } = tsxCacheEntry(session, round, page);
  try {
    await state.tsxCompiler.compile(page.content, key);
  } catch (err) {
    return {
      tsxCompileError: err instanceof Error ? err.message : String(err),
    };
  }
  const route = roundRoute(session, round.number, page.id);
  const rev = revision === undefined ? "" : `&rev=${revision}`;
  return { tsxModuleUrl: `${route}/module.js?v=${hash}${rev}` };
}

async function compilePageTailwindCss(
  page: PairPage | undefined,
): Promise<string> {
  if (!page || page.status !== "published" || page.kind === "url") return "";
  return compileTailwindCss(page.content);
}

/** Everything the shell page and the in-place view fragment both render from. */
export async function buildViewContext(
  state: PluginState,
  target: ViewTarget,
): Promise<RenderPairViewFragmentOptions> {
  const { session, round, requestedRevision } = target;
  const { pairStore } = state;
  const resolved =
    target.view.kind === "page"
      ? resolvePairPageRevision({
          pairStore,
          session,
          round,
          page: target.view.page,
          requestedRevision,
        })
      : null;
  const page = resolved?.page;
  const revision = resolved?.revision;
  return {
    session,
    round,
    view: page ? { kind: "page", page } : target.view,
    outline: resolved?.outline,
    ...(page
      ? await resolveTsxProps(state, { ...target, page, revision })
      : {}),
    tailwindCss: await compilePageTailwindCss(page),
    live: readSessionLiveContext(state, target),
    pageRevisions: buildSessionPageRevisions({
      pairStore,
      session,
      round,
      activePageId: page?.id,
      activePageRevision: revision,
    }),
    snapshotInputs: resolvePairSnapshotInputs({
      pairStore,
      session,
      round,
      page,
      pageRevision: revision,
    }),
  };
}

const PROPOSAL_DECISION_VALUES: Readonly<Record<string, string>> = {
  here: "start-here",
  sub: "start-sub-session",
  agent: "start-new-agent",
  decline: "declined",
};

function formatProposalDecisionSummary(
  action: string,
  proposal: PairProposal,
): string {
  const name = `proposal "${proposal.title}" (${proposal.id})`;
  if (action === "decline") return `Reviewer declined ${name}.`;
  const planNote = proposal.planItFirst ? " [plan first]" : "";
  const base = `Reviewer started ${name} via ${action}${planNote}`;
  const words =
    proposal.origin === "reviewer"
      ? (proposal.startedWords ?? proposal.delivers).trim()
      : "";
  return words && words !== proposal.title ? `${base}: ${words}` : `${base}.`;
}

function closeActiveProposalRunIds(options: {
  readonly pairStore: PairStore;
  readonly indexDb: PairIndexDb | null;
  readonly sse: SseBroker;
  readonly sessionId: string;
  readonly proposal: PairProposal;
}): void {
  const { pairStore, indexDb, sse, sessionId, proposal } = options;
  const runs = readOverlaySidecar(pairStore, sessionId).runs ?? {};
  const text = proposal.state === "declined" ? "Declined" : "Done";
  for (const runId of [`work:${proposal.id}`, proposal.id]) {
    const runState = runs[runId]?.state;
    if (runState === "running" || runState === "error") {
      updateTargetStatus(
        { store: pairStore, sse, ...(indexDb ? { indexDb } : {}) },
        sessionId,
        {
          runId,
          state: "done",
          text,
        },
      );
    }
  }
}

export function closeCompletedProposalRuns(
  state: PluginState,
  sessionId: string,
  proposals: readonly PairProposal[],
): void {
  const { pairStore, indexDb, sse } = state;
  if (!pairStore || !sse) return;
  for (const proposal of proposals) {
    if (proposal.state === "done" || proposal.state === "declined") {
      closeActiveProposalRunIds({
        pairStore,
        indexDb,
        sse,
        sessionId,
        proposal,
      });
    }
  }
}

async function wakeAgentForProposal(
  state: PluginState,
  pairStore: PairStore,
  options: {
    readonly session: PairSession;
    readonly proposal: PairProposal;
    readonly action: string;
    readonly summary: string;
  },
): Promise<void> {
  const { session, proposal, action, summary } = options;
  const env = state.env ?? process.env;
  const { result } = await wakeTargetWithMessage(
    {
      store: pairStore,
      configDir: state.configDir ?? resolveConfigDir(env),
      env,
    },
    {
      targetId: session.id,
      lease: session.lease,
      message: `${summary} Read with read_feedback({ targetId: "${session.id}" }) and respond with reply_feedback.`,
    },
  );
  if (
    state.sse &&
    result?.ok &&
    pairStore.getTargetLiveness(session.id) === "live"
  ) {
    const runTarget =
      action === "decline"
        ? { runId: "main" }
        : { runId: `work:${proposal.id}`, label: proposal.title };
    updateTargetStatus({ store: pairStore, sse: state.sse }, session.id, {
      text: "Sent to agent",
      state: "running",
      ...runTarget,
    });
  }
}

/** Files a start or decline as reviewer feedback and wakes the agent. */
export async function notifyAgentOfProposalDecision(
  state: PluginState,
  decision: {
    readonly session: PairSession;
    readonly proposal: PairProposal;
    readonly action: string;
  },
): Promise<void> {
  const { session, proposal, action } = decision;
  const { pairStore } = state;
  const value = PROPOSAL_DECISION_VALUES[action];
  if (!value || !pairStore) return;
  const summary = formatProposalDecisionSummary(action, proposal);
  const attachments = proposal.images.flatMap(
    (img) => pairStore.getAttachment(session.id, img.id) ?? [],
  );
  const feedback = pairStore.createFeedback(session.id, {
    revision: session.round,
    intent: action === "decline" ? "decline-proposal" : "start-proposal",
    groupKey: proposalGroupKey(proposal.id),
    summary,
    ...(attachments.length > 0 ? { attachments } : {}),
    items: [
      {
        id: `proposal-${proposal.id}-${Date.now()}`,
        kind: "decision",
        label: `Proposal: ${proposal.title} (${proposal.id})`,
        value,
        text: summary,
      },
    ],
  });
  state.sse?.broadcast("feedback:created", { targetId: session.id, feedback });
  await wakeAgentForProposal(state, pairStore, {
    session,
    proposal,
    action,
    summary,
  });
}
