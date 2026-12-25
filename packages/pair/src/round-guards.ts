import type {
  PluginCollectionPageInput,
  PluginUpdateCollectionInput,
} from "@ryansaxe/pair-protocol";
import type { PairStore } from "@ryansaxe/pair-server";
import { PlanSnapshotError } from "./plan-bundle.ts";
import { countOpenDecisions } from "./session-helpers.ts";
import type { PairSession } from "./session-types.ts";
import type { SessionPhase } from "./workflow.ts";

export class RoundAdvanceError extends Error {
  readonly statusCode = 400;

  constructor(message: string) {
    super(message);
    this.name = "RoundAdvanceError";
  }
}

export function assertCanAdvanceRound(options: {
  readonly pairStore: PairStore | null;
  readonly session: PairSession;
  readonly nextRound: number | undefined;
  readonly allowNewRound?: boolean;
}): void {
  const { pairStore, session, nextRound, allowNewRound } = options;
  if (nextRound === undefined || nextRound <= session.round || allowNewRound) {
    return;
  }
  const current = session.rounds.find((r) => r.number === session.round);
  const openedAt = current?.createdAt ?? session.createdAt;
  const answered = pairStore
    ?.listFeedback(session.id)
    .some(
      (batch) => batch.revision >= session.round || batch.createdAt > openedAt,
    );
  if (!answered) {
    throw new RoundAdvanceError(
      `Cannot advance to round ${nextRound} before the reviewer clicks Send. Update round ${session.round} in place, or pass metadata.allowNewRound: true if the reviewer explicitly requested a new round.`,
    );
  }
}

type CandidatePage = Pick<
  PluginCollectionPageInput,
  "status" | "content" | "kind"
>;

/** A plan needs at least one page, and no decision may still be open on it. */
export function assertPagesReadyForPlan(options: {
  readonly pages: readonly CandidatePage[];
  readonly round: number;
  readonly currentPhase: SessionPhase;
}): void {
  const { pages, round, currentPhase: phase } = options;
  const hasPage = pages.some(
    ({ status = "published", content = "" }) =>
      status !== "published" || content.trim().length > 0,
  );
  if (!hasPage) {
    throw new PlanSnapshotError({
      message: `Cannot enter "plan" phase: Round ${round} has no published pages.`,
      phase,
    });
  }
  const openDecisionCount = pages.reduce(
    (total, page) => total + countOpenDecisions(page.content ?? "", page.kind),
    0,
  );
  if (openDecisionCount > 0) {
    throw new PlanSnapshotError({
      message: `Cannot enter "plan" phase: ${openDecisionCount} open decision control(s) remain in Round ${round}. Remove all open Decision controls before entering plan phase.`,
      openDecisionCount,
      phase,
    });
  }
}

/** The pages the round will hold once this update is applied. */
export function mergeCandidatePages(
  session: PairSession,
  input: PluginUpdateCollectionInput,
): readonly CandidatePage[] {
  const incoming = input.pages ?? [];
  const target = input.round ?? session.round;
  if (target > session.round) return incoming;
  const round = session.rounds.find((r) => r.number === target);
  const byId = new Map<string, CandidatePage>();
  for (const page of [...(round?.pages ?? []), ...incoming]) {
    byId.set(page.id, page);
  }
  return [...byId.values()];
}

export function resolvePairSendDisabledReason(
  session: PairSession,
): string | undefined {
  const { round: number } = session;
  const round = session.rounds.find((r) => r.number === number);
  if (!round) return undefined;
  const remaining = round.pages.filter((p) => p.status !== "published").length;
  if (remaining > 0) {
    const noun = remaining === 1 ? "page" : "pages";
    return `Wait for ${remaining} remaining ${noun} in Round ${number} to finish before sending.`;
  }
  return round.pages.length === 0 && number > 1
    ? `Round ${number} is being prepared. Wait for the agent to publish before sending.`
    : undefined;
}
