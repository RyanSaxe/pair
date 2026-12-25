import { createHash } from "node:crypto";
import {
  HttpError,
  buildFeedbackState,
  compileTailwindCss,
} from "@ryansaxe/pair-server";
import {
  buildSessionPageRevisions,
  resolvePairPageRevision,
  resolvePairSnapshotInputs,
} from "./page-revisions.ts";
import type { PluginState } from "./plugin-context.ts";
import { findFallbackRoundForPage, findLatestRound } from "./round-state.ts";
import type { PairPage, PairRound, PairSession } from "./session-types.ts";
import { roundRoute } from "./shared/routes.ts";
import type { RenderPairViewFragmentOptions, ShellView } from "./shell.ts";
import type { ShellLiveContext } from "./shell-work.ts";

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

export function readSessionLiveContext(
  state: PluginState,
  session: PairSession,
  round: PairRound,
): ShellLiveContext {
  const { pairStore } = state;
  if (!pairStore) return {};
  const { status, runs } = buildFeedbackState(pairStore, session.id);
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
): Promise<string> {
  const { session, round, requestedRevision } = target;
  const { page } = resolvePairPageRevision({
    ...target,
    pairStore: state.pairStore,
    requestedRevision,
  });
  if (page.kind !== "tsx") throw new HttpError(404, "TSX module not found.");
  const { key } = tsxCacheEntry(session, round, page);
  return state.tsxCompiler.compileModule(page.content, key);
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
    tailwindCss:
      page?.status === "published"
        ? await compileTailwindCss(page.content)
        : "",
    live: readSessionLiveContext(state, session, round),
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
