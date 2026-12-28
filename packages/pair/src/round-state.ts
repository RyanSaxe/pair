import type { AgentLease } from "@ryansaxe/pair-protocol";
import {
  buildRoundTimestamps,
  createRoundRecord,
  createValidatedPage,
} from "./page-persistence.ts";
import {
  ReviewerProposalError,
  assertCanDeleteSavedWorkItem,
  buildProposalAfterAction,
  buildReviewerWorkItemProposal,
  mergeAgentUpsertProposal,
  normalizeSteps,
  reconcileProposalNotifications,
  reconcileRoundReadyNotification,
  settleSeenRoundNotifications,
} from "./proposal-rules.ts";
import { maxSeenPageRevision } from "./session-rules.ts";
import {
  CreateAgreedInputSchema,
  CreateProposalInputSchema,
  CreateRoundInputSchema,
  CreateSessionInputSchema,
  PairProposalSchema,
  PairSessionSchema,
  UpdatePhaseInputSchema,
  UpsertPageInputSchema,
  UpsertProposalInputSchema,
} from "./session-types.ts";
import type {
  CreateAgreedInput,
  CreateProposalInput,
  CreateRoundInput,
  CreateSessionInput,
  CreateWorkItemInput,
  PairAgreed,
  PairProposal,
  PairRound,
  PairSession,
  ProposalActionInput,
  SessionPhase,
  UpdatePhaseInput,
  UpsertPageInput,
  UpsertProposalInput,
} from "./session-types.ts";

const SAFE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const START_ACTIONS = new Set(["here", "sub", "agent"]);
const ACTIVE_OR_DONE_STATES = new Set(["here", "sub", "agent", "done"]);

export function assertSafeSessionId(raw: string, label: string): string {
  if (!SAFE_ID_RE.test(raw)) throw new Error(`Invalid ${label}: "${raw}".`);
  return raw;
}

export const findLatestRound = (session: PairSession): PairRound | null =>
  session.rounds.find((r) => r.number === session.round) ??
  session.rounds.at(-1) ??
  null;

export const findFallbackRoundForPage = (
  session: PairSession,
  pageId: string,
): PairRound | null =>
  session.rounds
    .toSorted((a, b) => b.number - a.number)
    .find((r) => r.pages.some((p) => p.id === pageId)) ?? null;

// ---- Round list helpers ----

function buildAgreedRecord(
  input: CreateAgreedInput,
  timestamp: string,
): PairAgreed {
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
  const out: PairRound[] = [];
  for (const round of session.rounds) {
    out.push(
      round.number === session.round && round.snapshotInputs === undefined
        ? { ...round, snapshotInputs: { ...snapshotInputs } }
        : round,
    );
  }
  return out;
}

function normalizeLatestRoundLabels(rounds: readonly PairRound[]): PairRound[] {
  const sorted = rounds.toSorted((a, b) => a.number - b.number);
  const highest = sorted.at(-1)?.number ?? 0;
  const out: PairRound[] = [];
  for (const round of sorted) {
    if (round.number === highest) {
      out.push(round.label ? round : { ...round, label: "Latest" });
    } else if (round.label === "Latest") {
      out.push({ ...round, label: undefined });
    } else {
      out.push(round);
    }
  }
  return out;
}

function upsertRoundInList(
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

// ---- Pure session state machine ----

export type PairSyncScope =
  | { readonly kind: "none" }
  | { readonly kind: "lease_only" }
  | {
      readonly kind: "seen_pages";
      readonly notificationIds?: readonly string[];
    }
  | { readonly kind: "collection" }
  | { readonly kind: "agreed" }
  | {
      readonly kind: "page";
      readonly pageId: string;
      readonly notificationIds?: readonly string[];
    }
  | { readonly kind: "work"; readonly notificationIds?: readonly string[] }
  | { readonly kind: "notification"; readonly notificationId: string }
  | { readonly kind: "full" };

interface Stamped {
  readonly timestamp: string;
}

interface RoundOpening extends Stamped {
  readonly previousRoundSnapshotInputs?: Record<string, unknown>;
}

interface PairStateEventPayloads {
  update_agreed: Stamped & { readonly input: CreateAgreedInput };
  update_meta: Stamped & {
    readonly patch: {
      readonly title?: string;
      readonly archived?: boolean;
      readonly scratch?: boolean;
      readonly parentTargetId?: string;
      readonly lease?: AgentLease | null;
    };
  };
  create_round: RoundOpening & { readonly input: CreateRoundInput };
  upsert_page: RoundOpening & { readonly input: UpsertPageInput };
  replace_round_pages: Stamped & {
    readonly round?: number;
    readonly pages: readonly UpsertPageInput[];
  };
  update_phase: RoundOpening & { readonly input: UpdatePhaseInput };
  mark_pages_seen: {
    readonly round: number;
    readonly pages: Readonly<Record<string, number>>;
  };
  create_proposal: Stamped & {
    readonly input: CreateProposalInput;
    readonly id: string;
    readonly notificationId: string;
  };
  upsert_proposal: Stamped & {
    readonly input: UpsertProposalInput;
    readonly idIfCreated: string;
    readonly notificationIdIfCreated: string;
  };
  create_work_item: Stamped & {
    readonly input: CreateWorkItemInput;
    readonly id: string;
  };
  delete_saved_work_item: Stamped & { readonly proposalId: string };
  apply_proposal_action: Stamped & {
    readonly proposalId: string;
    readonly input: ProposalActionInput;
    readonly notificationId?: string;
  };
  mark_notification_read: { readonly notificationId: string };
}

export type PairStateEventType = keyof PairStateEventPayloads;

export type PairStateEvent<T extends PairStateEventType = PairStateEventType> =
  { [K in T]: { readonly type: K } & PairStateEventPayloads[K] }[T];

export interface PairStateTransitionResult {
  readonly session: PairSession;
  readonly changed: boolean;
  readonly syncScope: PairSyncScope;
  readonly proposal?: PairProposal;
}

const changed = (
  session: PairSession,
  patch: Partial<PairSession>,
  syncScope: PairSyncScope,
): PairStateTransitionResult => ({
  session: { ...session, ...patch },
  changed: true,
  syncScope,
});

const unchanged = (session: PairSession): PairStateTransitionResult => ({
  session,
  changed: false,
  syncScope: { kind: "none" },
});

export function mergeSyncScopes(
  a: PairSyncScope,
  b: PairSyncScope,
): PairSyncScope {
  if (a.kind === "none") return b;
  if (b.kind === "none") return a;
  if (a.kind === "work" && b.kind === "work") {
    const ids = [...(a.notificationIds ?? []), ...(b.notificationIds ?? [])];
    return ids.length > 0
      ? { kind: "work", notificationIds: [...new Set(ids)] }
      : { kind: "work" };
  }
  return { kind: "full" };
}

export function createInitialPairState(options: {
  readonly id: string;
  readonly input: CreateSessionInput;
  readonly timestamp: string;
}): PairSession {
  const { timestamp } = options;
  const input = CreateSessionInputSchema.parse(options.input);
  const agreed = buildAgreedRecord(input.agreed ?? {}, timestamp);
  const pages = input.pages.map((p) => createValidatedPage(p, timestamp));
  return PairSessionSchema.parse({
    id: assertSafeSessionId(options.id, "sessionId"),
    title: input.title,
    namespace: input.namespace,
    round: input.round,
    phase: input.phase,
    archived: input.archived,
    ...(input.scratch ? { scratch: true } : {}),
    ...(input.parentTargetId ? { parentTargetId: input.parentTargetId } : {}),
    lease: input.lease,
    agreed,
    rounds: [
      createRoundRecord({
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

function withProposal(
  session: PairSession,
  proposal: PairProposal,
  options: {
    readonly timestamp: string;
    readonly previous?: PairProposal;
    readonly notificationId?: string;
    readonly byAgent?: boolean;
  },
): PairStateTransitionResult {
  const exists = session.proposals.some((p) => p.id === proposal.id);
  const proposals = exists
    ? session.proposals.map((p) => (p.id === proposal.id ? proposal : p))
    : [...session.proposals, proposal];
  const { notifications, notificationIds } = reconcileProposalNotifications({
    session,
    previous: options.previous,
    next: proposal,
    notificationId: options.notificationId,
    timestamp: options.timestamp,
    byAgent: options.byAgent ?? false,
  });
  const scope: PairSyncScope =
    notificationIds.length > 0
      ? { kind: "work", notificationIds }
      : { kind: "work" };
  return {
    ...changed(
      session,
      { proposals, notifications, updatedAt: options.timestamp },
      scope,
    ),
    proposal,
  };
}

function requireProposal(session: PairSession, id: string): PairProposal {
  const existing = session.proposals.find((p) => p.id === id);
  if (!existing) {
    throw new Error(`Proposal "${id}" not found in session "${session.id}".`);
  }
  return existing;
}

function isLeaseOnlyPatch(
  patch: PairStateEvent<"update_meta">["patch"],
): boolean {
  return (
    patch.lease !== undefined &&
    patch.title === undefined &&
    patch.archived === undefined &&
    patch.scratch === undefined &&
    patch.parentTargetId === undefined
  );
}

function pageSyncScope(
  session: PairSession,
  target: number,
  info: { readonly pageId: string; readonly createdId?: string },
): PairSyncScope {
  if (target > session.round) return { kind: "full" };
  if (target < session.round) return { kind: "collection" };
  return info.createdId
    ? { kind: "page", pageId: info.pageId, notificationIds: [info.createdId] }
    : { kind: "page", pageId: info.pageId };
}

function finalizeRoundTransition(
  session: PairSession,
  options: {
    readonly targetRound: number;
    readonly rounds: PairRound[];
    readonly timestamp: string;
    readonly phase?: SessionPhase;
    readonly agreed?: PairAgreed;
    readonly scope: (createdId: string | undefined) => PairSyncScope;
  },
): PairStateTransitionResult {
  const { targetRound, rounds, timestamp, phase, agreed, scope } = options;
  const ready = reconcileRoundReadyNotification({
    session,
    nextRounds: rounds,
    targetRound,
    timestamp,
  });
  return changed(
    session,
    {
      round: Math.max(session.round, targetRound),
      ...(phase ? { phase } : {}),
      ...(agreed ? { agreed } : {}),
      rounds,
      notifications: ready.notifications,
      updatedAt: timestamp,
    },
    scope(ready.createdId),
  );
}

const TRANSITIONS: {
  readonly [K in PairStateEventType]: (
    session: PairSession,
    event: PairStateEvent<K>,
  ) => PairStateTransitionResult;
} = {
  update_agreed(session, { input, timestamp }) {
    const agreed = buildAgreedRecord(input, timestamp);
    const rounds = session.rounds.map((round) =>
      round.number === session.round
        ? { ...round, agreed: structuredClone(agreed) }
        : round,
    );
    return changed(
      session,
      { agreed, rounds, updatedAt: timestamp },
      { kind: "agreed" },
    );
  },
  update_meta(session, { patch, timestamp }) {
    const leaseOnly = isLeaseOnlyPatch(patch);
    return changed(
      session,
      {
        title: patch.title ?? session.title,
        archived: patch.archived ?? session.archived,
        scratch: patch.scratch ?? session.scratch,
        parentTargetId: patch.parentTargetId ?? session.parentTargetId,
        lease: patch.lease === undefined ? session.lease : patch.lease,
        updatedAt: leaseOnly ? session.updatedAt : timestamp,
      },
      { kind: leaseOnly ? "lease_only" : "full" },
    );
  },
  create_round(session, event) {
    const { timestamp } = event;
    const input = CreateRoundInputSchema.parse(event.input);
    const number = input.number ?? session.round + 1;
    const phase = input.phase ?? session.phase;
    const agreed = input.agreed
      ? buildAgreedRecord(input.agreed, timestamp)
      : session.agreed;
    const round = createRoundRecord({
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
    const rounds = normalizeLatestRoundLabels([
      ...frozen.filter((r) => r.number !== round.number),
      round,
    ]);
    return finalizeRoundTransition(session, {
      targetRound: number,
      rounds,
      timestamp,
      phase,
      agreed,
      scope: () => ({ kind: "full" }),
    });
  },
  upsert_page(session, event) {
    const { timestamp } = event;
    const input = UpsertPageInputSchema.parse(event.input);
    const target = input.round ?? session.round;
    const rounds = upsertRoundInList(
      freezePreviousRound(session, target, event.previousRoundSnapshotInputs),
      target,
      {
        update: (round) => {
          const existing = round.pages.find((p) => p.id === input.id);
          const page = createValidatedPage(input, timestamp, existing);
          const pages = existing
            ? round.pages.map((p) => (p.id === page.id ? page : p))
            : [...round.pages, page];
          return {
            ...round,
            phase: input.phase ?? round.phase,
            pages,
            completedAt: undefined,
            ...buildRoundTimestamps(pages, timestamp, round),
            updatedAt: timestamp,
          };
        },
        create: () =>
          createRoundRecord({
            number: target,
            phase: input.phase ?? session.phase,
            pages: [createValidatedPage(input, timestamp)],
            agreed: session.agreed,
            timestamp,
          }),
      },
    );
    return finalizeRoundTransition(session, {
      targetRound: target,
      rounds,
      timestamp,
      phase:
        input.phase && target >= session.round ? input.phase : session.phase,
      scope: (createdId) =>
        pageSyncScope(session, target, { pageId: input.id, createdId }),
    });
  },
  replace_round_pages(session, event) {
    const { timestamp } = event;
    const target = event.round ?? session.round;
    const existingRound = session.rounds.find((r) => r.number === target);
    const pages = event.pages.map((raw) => {
      const parsed = UpsertPageInputSchema.parse(raw);
      return createValidatedPage(
        parsed,
        timestamp,
        existingRound?.pages.find((p) => p.id === parsed.id),
      );
    });
    const rounds = upsertRoundInList(session.rounds, target, {
      update: (round) => ({
        ...round,
        pages,
        completedAt: undefined,
        ...buildRoundTimestamps(pages, timestamp, round),
        updatedAt: timestamp,
      }),
      create: () =>
        createRoundRecord({
          number: target,
          phase: session.phase,
          pages,
          agreed: session.agreed,
          timestamp,
        }),
    });
    return finalizeRoundTransition(session, {
      targetRound: target,
      rounds,
      timestamp,
      scope: () => ({ kind: target >= session.round ? "full" : "collection" }),
    });
  },
  update_phase(session, event) {
    const { timestamp } = event;
    const { phase, round } = UpdatePhaseInputSchema.parse(event.input);
    const target = round ?? session.round;
    const rounds = upsertRoundInList(
      freezePreviousRound(session, target, event.previousRoundSnapshotInputs),
      target,
      {
        update: (existing) => ({ ...existing, phase, updatedAt: timestamp }),
        create: () =>
          createRoundRecord({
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
  },
  mark_pages_seen(session, event) {
    const roundKey = String(event.round);
    const newer = Object.entries(event.pages)
      .map(([id, rev]) => [id.trim(), rev] as const)
      .filter(
        ([id, rev]) => id && rev > maxSeenPageRevision(session.seenPages, id),
      );
    const nextSeenPages =
      newer.length > 0
        ? {
            ...session.seenPages,
            [roundKey]: {
              ...session.seenPages[roundKey],
              ...Object.fromEntries(newer),
            },
          }
        : session.seenPages;
    const settled = settleSeenRoundNotifications(session, nextSeenPages);
    if (newer.length === 0 && settled.settledIds.length === 0) {
      return unchanged(session);
    }
    return changed(
      session,
      { seenPages: nextSeenPages, notifications: settled.notifications },
      settled.settledIds.length > 0
        ? { kind: "seen_pages", notificationIds: settled.settledIds }
        : { kind: "seen_pages" },
    );
  },
  create_proposal(session, event) {
    const input = CreateProposalInputSchema.parse(event.input);
    const proposal = PairProposalSchema.parse({
      ...input,
      id: assertSafeSessionId(event.id, "proposalId"),
      steps: normalizeSteps(input.steps),
      createdAt: event.timestamp,
      updatedAt: event.timestamp,
    });
    return withProposal(session, proposal, {
      timestamp: event.timestamp,
      notificationId: event.notificationId,
      byAgent: true,
    });
  },
  upsert_proposal(session, event) {
    const input = UpsertProposalInputSchema.parse(event.input);
    const existing = session.proposals.find((p) => p.id === input.id);
    if (existing) {
      return withProposal(
        session,
        mergeAgentUpsertProposal({
          existing,
          rawInput: input,
          timestamp: event.timestamp,
        }),
        {
          timestamp: event.timestamp,
          previous: existing,
          notificationId: event.notificationIdIfCreated,
          byAgent: true,
        },
      );
    }
    const createInput = CreateProposalInputSchema.parse(input);
    return TRANSITIONS.create_proposal(session, {
      type: "create_proposal",
      input: createInput,
      id: createInput.id ?? event.idIfCreated,
      notificationId: event.notificationIdIfCreated,
      timestamp: event.timestamp,
    });
  },
  create_work_item(session, event) {
    const id = assertSafeSessionId(event.id, "proposalId");
    if (session.proposals.some((p) => p.id === id)) {
      throw new ReviewerProposalError(
        `Session "${session.id}" already has work item "${id}".`,
      );
    }
    return withProposal(
      session,
      buildReviewerWorkItemProposal({
        id,
        rawInput: event.input,
        timestamp: event.timestamp,
      }),
      { timestamp: event.timestamp },
    );
  },
  delete_saved_work_item(session, { proposalId, timestamp }) {
    assertCanDeleteSavedWorkItem(requireProposal(session, proposalId));
    return changed(
      session,
      {
        proposals: session.proposals.filter((p) => p.id !== proposalId),
        updatedAt: timestamp,
      },
      { kind: "work" },
    );
  },
  apply_proposal_action(
    session,
    { proposalId, input, timestamp, notificationId },
  ) {
    const existing = requireProposal(session, proposalId);
    const isStart =
      input.action !== undefined && START_ACTIONS.has(input.action);
    if (
      (isStart && ACTIVE_OR_DONE_STATES.has(existing.state)) ||
      (input.action === "decline" && existing.state === "declined")
    ) {
      return { ...unchanged(session), proposal: existing };
    }
    return withProposal(
      session,
      buildProposalAfterAction({ existing, rawInput: input, timestamp }),
      { timestamp, previous: existing, notificationId, byAgent: false },
    );
  },
  mark_notification_read(session, { notificationId }) {
    if (!session.notifications.some((n) => n.id === notificationId)) {
      return unchanged(session);
    }
    return changed(
      session,
      {
        notifications: session.notifications.map((n) =>
          n.id === notificationId ? { ...n, unread: false } : n,
        ),
      },
      { kind: "notification", notificationId },
    );
  },
};

export function transitionPairState<T extends PairStateEventType>(
  session: PairSession,
  event: PairStateEvent<T>,
): PairStateTransitionResult {
  return TRANSITIONS[event.type](session, event);
}
