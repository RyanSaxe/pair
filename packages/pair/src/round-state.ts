import type { AgentLease } from "@ryansaxe/pair-protocol";
import {
  ReviewerProposalError,
  assertCanDeleteSavedWorkItem,
  buildProposalAfterAction,
  buildReviewerWorkItemProposal,
  mergeAgentUpsertProposal,
  reconcileProposalNotifications,
  reconcileRoundReadyNotification,
  settleSeenRoundNotifications,
} from "./proposal-helpers.ts";
import {
  assertSafeSessionId,
  buildAgreedRecord,
  buildRoundTimestamps,
  createRoundRecord,
  createValidatedPage,
  freezePreviousRound,
  maxSeenPageRevision,
  mergeRoundIntoList,
  normalizeSteps,
  updateRoundWithPage,
  upsertRoundInList,
} from "./session-helpers.ts";
import {
  CreateProposalInputSchema,
  CreateRoundInputSchema,
  CreateSessionInputSchema,
  PairProposalSchema,
  PairRoundSchema,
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
  PairProposal,
  PairSession,
  ProposalActionInput,
  UpdatePhaseInput,
  UpsertPageInput,
  UpsertProposalInput,
} from "./session-types.ts";

export {
  assertSafeSessionId,
  findFallbackRoundForPage,
  findLatestRound,
  findLatestRoundWithPage,
} from "./session-helpers.ts";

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

/** Events that may open a new round freeze the previous round's inputs. */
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

type TransitionTable<T extends PairStateEventType> = {
  readonly [K in T]: (
    session: PairSession,
    event: PairStateEvent<K>,
  ) => PairStateTransitionResult;
};

function changed(
  session: PairSession,
  patch: Partial<PairSession>,
  syncScope: PairSyncScope,
): PairStateTransitionResult {
  return {
    session: PairSessionSchema.parse({ ...session, ...patch }),
    changed: true,
    syncScope,
  };
}

function unchanged(session: PairSession): PairStateTransitionResult {
  return { session, changed: false, syncScope: { kind: "none" } };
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

function applyUpdateAgreed(
  session: PairSession,
  event: PairStateEvent<"update_agreed">,
): PairStateTransitionResult {
  const agreed = buildAgreedRecord(event.input, event.timestamp);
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

function isLeaseOnlyMetaPatch(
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

function applyUpdateMeta(
  session: PairSession,
  { patch, timestamp }: PairStateEvent<"update_meta">,
): PairStateTransitionResult {
  const leaseOnly = isLeaseOnlyMetaPatch(patch);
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
  const nextRounds = mergeRoundIntoList(frozen, round);
  const ready = reconcileRoundReadyNotification({
    session,
    nextRounds,
    targetRound: number,
    timestamp,
  });
  return changed(
    session,
    {
      round: Math.max(session.round, number),
      phase,
      agreed,
      rounds: nextRounds,
      notifications: ready.notifications,
      updatedAt: timestamp,
    },
    { kind: "full" },
  );
}

function resolvePageSyncScope(
  session: PairSession,
  targetRound: number,
  options: { readonly pageId: string; readonly createdNotifId?: string },
): PairSyncScope {
  if (targetRound > session.round) return { kind: "full" };
  if (targetRound === session.round) {
    return options.createdNotifId
      ? {
          kind: "page",
          pageId: options.pageId,
          notificationIds: [options.createdNotifId],
        }
      : { kind: "page", pageId: options.pageId };
  }
  return { kind: "collection" };
}

function applyUpsertPage(
  session: PairSession,
  event: PairStateEvent<"upsert_page">,
): PairStateTransitionResult {
  const { timestamp } = event;
  const input = UpsertPageInputSchema.parse(event.input);
  const target = input.round ?? session.round;
  const rounds = upsertRoundInList(
    freezePreviousRound(session, target, event.previousRoundSnapshotInputs),
    target,
    {
      update: (round) => updateRoundWithPage(round, input, timestamp),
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
  const ready = reconcileRoundReadyNotification({
    session,
    nextRounds: rounds,
    targetRound: target,
    timestamp,
  });
  return changed(
    session,
    {
      round: Math.max(session.round, target),
      phase:
        input.phase && target >= session.round ? input.phase : session.phase,
      rounds,
      notifications: ready.notifications,
      updatedAt: timestamp,
    },
    resolvePageSyncScope(session, target, {
      pageId: input.id,
      createdNotifId: ready.createdId,
    }),
  );
}

function applyReplaceRoundPages(
  session: PairSession,
  event: PairStateEvent<"replace_round_pages">,
): PairStateTransitionResult {
  const { timestamp } = event;
  const target = event.round ?? session.round;
  const existingRound = session.rounds.find((r) => r.number === target);
  const pages = event.pages.map((raw) => {
    const parsed = UpsertPageInputSchema.parse(raw);
    const prev = existingRound?.pages.find((p) => p.id === parsed.id);
    return createValidatedPage(parsed, timestamp, prev);
  });
  const rounds = upsertRoundInList(session.rounds, target, {
    update: (round) =>
      PairRoundSchema.parse({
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
  const ready = reconcileRoundReadyNotification({
    session,
    nextRounds: rounds,
    targetRound: target,
    timestamp,
  });
  return changed(
    session,
    {
      round: Math.max(session.round, target),
      rounds,
      notifications: ready.notifications,
      updatedAt: timestamp,
    },
    { kind: target >= session.round ? "full" : "collection" },
  );
}

function applyUpdatePhase(
  session: PairSession,
  event: PairStateEvent<"update_phase">,
): PairStateTransitionResult {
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
}

function applyMarkPagesSeen(
  session: PairSession,
  event: PairStateEvent<"mark_pages_seen">,
): PairStateTransitionResult {
  const roundKey = String(event.round);
  const current = session.seenPages[roundKey] ?? {};
  const newer = Object.entries(event.pages)
    .map(([id, rev]) => [id.trim(), rev] as const)
    .filter(
      ([id, rev]) => id && rev > maxSeenPageRevision(session.seenPages, id),
    );
  const nextSeenPages =
    newer.length > 0
      ? {
          ...session.seenPages,
          [roundKey]: { ...current, ...Object.fromEntries(newer) },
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

function applyCreateProposal(
  session: PairSession,
  event: PairStateEvent<"create_proposal">,
): PairStateTransitionResult {
  const { timestamp } = event;
  const input = CreateProposalInputSchema.parse(event.input);
  const proposal = PairProposalSchema.parse({
    ...input,
    id: assertSafeSessionId(event.id, "proposalId"),
    steps: normalizeSteps(input.steps),
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  return withProposal(session, proposal, {
    timestamp,
    notificationId: event.notificationId,
    byAgent: true,
  });
}

function applyUpsertProposal(
  session: PairSession,
  event: PairStateEvent<"upsert_proposal">,
): PairStateTransitionResult {
  const { timestamp } = event;
  const input = UpsertProposalInputSchema.parse(event.input);
  const existing = session.proposals.find((p) => p.id === input.id);
  if (existing) {
    return withProposal(
      session,
      mergeAgentUpsertProposal({ existing, rawInput: input, timestamp }),
      {
        timestamp,
        previous: existing,
        notificationId: event.notificationIdIfCreated,
        byAgent: true,
      },
    );
  }
  const createInput = CreateProposalInputSchema.parse(input);
  return applyCreateProposal(session, {
    type: "create_proposal",
    input: createInput,
    id: createInput.id ?? event.idIfCreated,
    notificationId: event.notificationIdIfCreated,
    timestamp,
  });
}

function applyCreateWorkItem(
  session: PairSession,
  event: PairStateEvent<"create_work_item">,
): PairStateTransitionResult {
  const { timestamp } = event;
  const id = assertSafeSessionId(event.id, "proposalId");
  if (session.proposals.some((p) => p.id === id)) {
    throw new ReviewerProposalError(
      `Session "${session.id}" already has work item "${id}".`,
    );
  }
  return withProposal(
    session,
    buildReviewerWorkItemProposal({ id, rawInput: event.input, timestamp }),
    { timestamp },
  );
}

function applyDeleteSavedWorkItem(
  session: PairSession,
  { proposalId, timestamp }: PairStateEvent<"delete_saved_work_item">,
): PairStateTransitionResult {
  assertCanDeleteSavedWorkItem(requireProposal(session, proposalId));
  return changed(
    session,
    {
      proposals: session.proposals.filter((p) => p.id !== proposalId),
      updatedAt: timestamp,
    },
    { kind: "work" },
  );
}

function isStartProposalAction(action: ProposalActionInput["action"]): boolean {
  return action === "here" || action === "sub" || action === "agent";
}

function isAlreadyStartedOrDone(state: PairProposal["state"]): boolean {
  return (
    state === "here" || state === "sub" || state === "agent" || state === "done"
  );
}

function applyProposalActionTransition(
  session: PairSession,
  {
    proposalId,
    input,
    timestamp,
    notificationId,
  }: PairStateEvent<"apply_proposal_action">,
): PairStateTransitionResult {
  const existing = requireProposal(session, proposalId);
  const duplicateStart =
    isStartProposalAction(input.action) &&
    isAlreadyStartedOrDone(existing.state);
  const duplicateDecline =
    input.action === "decline" && existing.state === "declined";
  if (duplicateStart || duplicateDecline) {
    return { ...unchanged(session), proposal: existing };
  }
  return withProposal(
    session,
    buildProposalAfterAction({ existing, rawInput: input, timestamp }),
    { timestamp, previous: existing, notificationId, byAgent: false },
  );
}

function applyMarkNotificationRead(
  session: PairSession,
  { notificationId }: PairStateEvent<"mark_notification_read">,
): PairStateTransitionResult {
  if (!session.notifications.some((n) => n.id === notificationId)) {
    return unchanged(session);
  }
  const notifications = session.notifications.map((n) =>
    n.id === notificationId ? { ...n, unread: false } : n,
  );
  return changed(
    session,
    { notifications },
    { kind: "notification", notificationId },
  );
}

const TRANSITIONS: TransitionTable<PairStateEventType> = {
  update_agreed: applyUpdateAgreed,
  update_meta: applyUpdateMeta,
  create_round: applyCreateRound,
  upsert_page: applyUpsertPage,
  replace_round_pages: applyReplaceRoundPages,
  update_phase: applyUpdatePhase,
  mark_pages_seen: applyMarkPagesSeen,
  create_proposal: applyCreateProposal,
  upsert_proposal: applyUpsertProposal,
  create_work_item: applyCreateWorkItem,
  delete_saved_work_item: applyDeleteSavedWorkItem,
  apply_proposal_action: applyProposalActionTransition,
  mark_notification_read: applyMarkNotificationRead,
};

export function transitionPairState<T extends PairStateEventType>(
  session: PairSession,
  event: PairStateEvent<T>,
): PairStateTransitionResult {
  return TRANSITIONS[event.type](session, event);
}
