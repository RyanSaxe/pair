import { PROPOSAL_TRANSITIONS } from "./proposal-transitions.ts";
import { ROUND_TRANSITIONS } from "./round-transitions.ts";
import type { PairRound, PairSession } from "./session-types.ts";
import type {
  PairStateEvent,
  PairStateEventType,
  PairStateTransitionResult,
  TransitionTable,
} from "./state-events.ts";

export function findLatestRound(session: PairSession): PairRound | null {
  return (
    session.rounds.find((r) => r.number === session.round) ??
    session.rounds.at(-1) ??
    null
  );
}

export function findFallbackRoundForPage(
  session: PairSession,
  pageId: string,
): PairRound | null {
  const newestFirst = session.rounds.toSorted((a, b) => b.number - a.number);
  return (
    newestFirst.find((round) => round.pages.some((p) => p.id === pageId)) ??
    null
  );
}

export function findLatestRoundWithPage(
  session: PairSession,
  pageId: string,
): PairRound | null {
  const latest = findLatestRound(session);
  if (latest?.pages.some((p) => p.id === pageId)) return latest;
  return findFallbackRoundForPage(session, pageId) ?? latest;
}

const TRANSITIONS: TransitionTable<PairStateEventType> = {
  ...ROUND_TRANSITIONS,
  ...PROPOSAL_TRANSITIONS,
};

export function transitionPairState<T extends PairStateEventType>(
  session: PairSession,
  event: PairStateEvent<T>,
): PairStateTransitionResult {
  return TRANSITIONS[event.type](session, event);
}
