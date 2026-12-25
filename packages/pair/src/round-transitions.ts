import {
  buildPageFromInput,
  buildRoundTimestamps,
  mergeRoundIntoList,
  normalizeLatestRoundLabels,
} from "./session-helpers.ts";
import {
  CreateAgreedInputSchema,
  CreateRoundInputSchema,
  CreateSessionInputSchema,
  PairRoundSchema,
  PairSessionSchema,
  UpdatePhaseInputSchema,
  UpsertPageInputSchema,
} from "./session-types.ts";
import type {
  CreateAgreedInput,
  CreateSessionInput,
  PairAgreed,
  PairPage,
  PairRound,
  PairSession,
  UpsertPageInput,
} from "./session-types.ts";
import { assertSafeSessionId, changed, unchanged } from "./state-events.ts";
import type {
  PairStateEvent,
  PairStateTransitionResult,
  PairSyncScope,
  TransitionTable,
} from "./state-events.ts";
import type { SessionPhase } from "./workflow.ts";

function createValidatedPage(
  input: UpsertPageInput,
  timestamp: string,
  existing?: PairPage,
): PairPage {
  const safeId = assertSafeSessionId(input.id, "pageId");
  return buildPageFromInput({ input, safeId, timestamp, existing });
}

function createRound(options: {
  readonly number: number;
  readonly phase: SessionPhase;
  readonly label?: string;
  readonly pages: readonly PairPage[];
  readonly agreed: PairAgreed;
  readonly timestamp: string;
}): PairRound {
  const { timestamp, pages } = options;
  return PairRoundSchema.parse({
    number: options.number,
    phase: options.phase,
    label: options.label ?? "Latest",
    pages,
    agreed: structuredClone(options.agreed),
    ...buildRoundTimestamps(pages, timestamp),
    createdAt: timestamp,
    updatedAt: timestamp,
  });
}

function buildAgreed(input: CreateAgreedInput, timestamp: string): PairAgreed {
  const parsed = CreateAgreedInputSchema.parse(input);
  return {
    ...(parsed.task ? { task: parsed.task } : {}),
    items: parsed.items,
    updatedAt: timestamp,
  };
}

function freezePreviousRound(
  session: PairSession,
  nextRoundNum: number,
  snapshotInputs: Record<string, unknown> | undefined,
): PairRound[] {
  if (snapshotInputs === undefined || nextRoundNum <= session.round) {
    return session.rounds;
  }
  return session.rounds.map((round) =>
    round.number === session.round && round.snapshotInputs === undefined
      ? { ...round, snapshotInputs: { ...snapshotInputs } }
      : round,
  );
}

function updateRoundWithPage(
  round: PairRound,
  input: UpsertPageInput,
  timestamp: string,
): PairRound {
  const existing = round.pages.find((p) => p.id === input.id);
  const page = createValidatedPage(input, timestamp, existing);
  const pages = existing
    ? round.pages.map((p) => (p.id === page.id ? page : p))
    : [...round.pages, page];
  return PairRoundSchema.parse({
    ...round,
    phase: input.phase ?? round.phase,
    pages,
    completedAt: undefined,
    ...buildRoundTimestamps(pages, timestamp, round),
    updatedAt: timestamp,
  });
}

/** Updates the target round in place, or appends it when it does not exist. */
function upsertRound(
  rounds: readonly PairRound[],
  number: number,
  change: {
    readonly update: (round: PairRound) => PairRound;
    readonly create: () => PairRound;
  },
): PairRound[] {
  const next = rounds.some((r) => r.number === number)
    ? rounds.map((r) => (r.number === number ? change.update(r) : r))
    : [...rounds, change.create()];
  return normalizeLatestRoundLabels(next);
}

export function createInitialPairState(options: {
  readonly id: string;
  readonly input: CreateSessionInput;
  readonly timestamp: string;
}): PairSession {
  const { timestamp } = options;
  const input = CreateSessionInputSchema.parse(options.input);
  const agreed = buildAgreed(input.agreed ?? {}, timestamp);
  const pages = input.pages.map((p) => createValidatedPage(p, timestamp));
  return PairSessionSchema.parse({
    id: assertSafeSessionId(options.id, "sessionId"),
    title: input.title,
    namespace: input.namespace,
    round: input.round,
    phase: input.phase,
    archived: input.archived,
    lease: input.lease,
    agreed,
    rounds: [
      createRound({
        number: input.round,
        phase: input.phase,
        pages,
        agreed,
        timestamp,
      }),
    ],
    createdAt: timestamp,
    updatedAt: timestamp,
  });
}

function applyUpdateAgreed(
  session: PairSession,
  event: PairStateEvent<"update_agreed">,
): PairStateTransitionResult {
  const agreed = buildAgreed(event.input, event.timestamp);
  const rounds = session.rounds.map((round) =>
    round.number === session.round
      ? { ...round, agreed: structuredClone(agreed) }
      : round,
  );
  return changed(
    session,
    { agreed, rounds, updatedAt: event.timestamp },
    { kind: "agreed" },
  );
}

function applyUpdateMeta(
  session: PairSession,
  { patch, timestamp }: PairStateEvent<"update_meta">,
): PairStateTransitionResult {
  const leaseOnly =
    patch.lease !== undefined &&
    patch.title === undefined &&
    patch.archived === undefined;
  return changed(
    session,
    {
      title: patch.title ?? session.title,
      archived: patch.archived ?? session.archived,
      lease: patch.lease === undefined ? session.lease : patch.lease,
      updatedAt: leaseOnly ? session.updatedAt : timestamp,
    },
    { kind: leaseOnly ? "lease_only" : "full" },
  );
}

function applyCreateRound(
  session: PairSession,
  event: PairStateEvent<"create_round">,
): PairStateTransitionResult {
  const { timestamp } = event;
  const input = CreateRoundInputSchema.parse(event.input);
  const number = input.number ?? session.round + 1;
  const phase = input.phase ?? session.phase;
  const agreed = input.agreed
    ? buildAgreed(input.agreed, timestamp)
    : session.agreed;
  const round = createRound({
    number,
    phase,
    label: input.label,
    pages: input.pages.map((p) => createValidatedPage(p, timestamp)),
    agreed,
    timestamp,
  });
  const frozen = freezePreviousRound(
    session,
    number,
    event.previousRoundSnapshotInputs,
  );
  return changed(
    session,
    {
      round: Math.max(session.round, number),
      phase,
      agreed,
      rounds: mergeRoundIntoList(frozen, round),
      updatedAt: timestamp,
    },
    { kind: "full" },
  );
}

function resolvePageSyncScope(
  session: PairSession,
  targetRound: number,
  pageId: string,
): PairSyncScope {
  if (targetRound > session.round) return { kind: "full" };
  return targetRound === session.round
    ? { kind: "page", pageId }
    : { kind: "collection" };
}

function applyUpsertPage(
  session: PairSession,
  event: PairStateEvent<"upsert_page">,
): PairStateTransitionResult {
  const { timestamp } = event;
  const input = UpsertPageInputSchema.parse(event.input);
  const target = input.round ?? session.round;
  const rounds = upsertRound(
    freezePreviousRound(session, target, event.previousRoundSnapshotInputs),
    target,
    {
      update: (round) => updateRoundWithPage(round, input, timestamp),
      create: () =>
        createRound({
          number: target,
          phase: input.phase ?? session.phase,
          pages: [createValidatedPage(input, timestamp)],
          agreed: session.agreed,
          timestamp,
        }),
    },
  );
  return changed(
    session,
    {
      round: Math.max(session.round, target),
      phase:
        input.phase && target >= session.round ? input.phase : session.phase,
      rounds,
      updatedAt: timestamp,
    },
    resolvePageSyncScope(session, target, input.id),
  );
}

function applyUpdatePhase(
  session: PairSession,
  event: PairStateEvent<"update_phase">,
): PairStateTransitionResult {
  const { timestamp } = event;
  const { phase, round } = UpdatePhaseInputSchema.parse(event.input);
  const target = round ?? session.round;
  const rounds = upsertRound(
    freezePreviousRound(session, target, event.previousRoundSnapshotInputs),
    target,
    {
      update: (existing) => ({ ...existing, phase, updatedAt: timestamp }),
      create: () =>
        createRound({
          number: target,
          phase,
          pages: [],
          agreed: session.agreed,
          timestamp,
        }),
    },
  );
  return changed(
    session,
    {
      round: Math.max(session.round, target),
      phase: target >= session.round ? phase : session.phase,
      rounds,
      updatedAt: timestamp,
    },
    { kind: target > session.round ? "full" : "collection" },
  );
}

function applyMarkPagesSeen(
  session: PairSession,
  event: PairStateEvent<"mark_pages_seen">,
): PairStateTransitionResult {
  const roundKey = String(event.round);
  const current = session.seenPages[roundKey] ?? {};
  const newer = Object.entries(event.pages)
    .map(([id, rev]) => [id.trim(), rev] as const)
    .filter(([id, rev]) => id && rev > (current[id] ?? 0));
  if (newer.length === 0) return unchanged(session);
  const seen = { ...current, ...Object.fromEntries(newer) };
  return changed(
    session,
    { seenPages: { ...session.seenPages, [roundKey]: seen } },
    { kind: "none" },
  );
}

export const ROUND_TRANSITIONS: TransitionTable<
  | "update_agreed"
  | "update_meta"
  | "create_round"
  | "upsert_page"
  | "update_phase"
  | "mark_pages_seen"
> = {
  update_agreed: applyUpdateAgreed,
  update_meta: applyUpdateMeta,
  create_round: applyCreateRound,
  upsert_page: applyUpsertPage,
  update_phase: applyUpdatePhase,
  mark_pages_seen: applyMarkPagesSeen,
};
