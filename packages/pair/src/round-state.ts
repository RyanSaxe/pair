import { AgentLeaseSchema, NamespaceSchema } from "@ryansaxe/pair-protocol";
import type { AgentLease } from "@ryansaxe/pair-protocol";
import { z } from "zod";
import {
  ReviewerProposalError,
  assertCanDeleteSavedWorkItem,
  buildProposalAfterAction,
  buildReviewerWorkItemProposal,
  mergeAgentUpsertProposal,
} from "./proposal-helpers.ts";
import {
  buildPageFromInput,
  buildRoundTimestamps,
  mergeRoundIntoList,
  normalizeLatestRoundLabels,
  normalizeSteps,
} from "./session-helpers.ts";
import {
  CreateAgreedInputSchema,
  CreateProposalInputSchema,
  CreateRoundInputSchema,
  CreateSessionInputSchema,
  PairAgreedSchema,
  PairPageSchema,
  PairProgressEntrySchema,
  PairProposalSchema,
  PairRoundSchema,
  PairSessionNotificationSchema,
  PairSessionSchema,
  SeenPagesMapSchema,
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
  PairPage,
  PairProgressEntry,
  PairProposal,
  PairRound,
  PairSession,
  PairSessionNotification,
  ProposalActionInput,
  UpdatePhaseInput,
  UpsertPageInput,
  UpsertProposalInput,
} from "./session-types.ts";
import { SessionPhaseSchema } from "./workflow.ts";

const SAFE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

export function assertSafeSessionId(raw: string, label: string): string {
  if (!SAFE_ID_RE.test(raw) || raw === "." || raw === "..") {
    throw new Error(`Invalid ${label}: "${raw}".`);
  }
  return raw;
}

export const StoredPairPagePointerSchema = PairPageSchema.omit({
  content: true,
  data: true,
  summary: true,
});
export type StoredPairPagePointer = z.infer<typeof StoredPairPagePointerSchema>;

export const StoredPairRoundSchema = z.object({
  number: z.number().int().positive(),
  phase: SessionPhaseSchema.default("iterate"),
  label: z.string().optional(),
  pages: z.array(StoredPairPagePointerSchema).default([]),
  agreed: PairAgreedSchema.optional(),
  snapshotInputs: z.record(z.unknown()).optional(),
  startedAt: z.string().datetime().optional(),
  completedAt: z.string().datetime().optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type StoredPairRound = z.infer<typeof StoredPairRoundSchema>;

export const StoredPairPluginStateSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  namespace: NamespaceSchema.default("pair"),
  round: z.number().int().positive(),
  phase: SessionPhaseSchema.default("iterate"),
  archived: z.boolean().default(false),
  lease: AgentLeaseSchema.nullable().default(null),
  agreed: PairAgreedSchema,
  rounds: z.array(StoredPairRoundSchema).min(1),
  proposals: z.array(PairProposalSchema).default([]),
  progress: z.array(PairProgressEntrySchema).default([]),
  notifications: z.array(PairSessionNotificationSchema).default([]),
  seenPages: SeenPagesMapSchema,
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type StoredPairPluginState = z.infer<typeof StoredPairPluginStateSchema>;

export type PairSyncScope =
  | { readonly kind: "none" }
  | { readonly kind: "lease_only" }
  | { readonly kind: "collection" }
  | { readonly kind: "agreed" }
  | { readonly kind: "page"; readonly pageId: string }
  | { readonly kind: "work"; readonly notificationId?: string }
  | { readonly kind: "notification"; readonly notificationId: string }
  | { readonly kind: "full" };

export type PairStateEvent =
  | {
      readonly type: "update_agreed";
      readonly input: CreateAgreedInput;
      readonly timestamp: string;
    }
  | {
      readonly type: "update_meta";
      readonly patch: {
        readonly title?: string;
        readonly archived?: boolean;
        readonly lease?: AgentLease | null;
      };
      readonly timestamp: string;
    }
  | {
      readonly type: "create_round";
      readonly input: CreateRoundInput;
      readonly timestamp: string;
      readonly previousRoundSnapshotInputs?: Record<string, unknown>;
    }
  | {
      readonly type: "upsert_page";
      readonly input: UpsertPageInput;
      readonly timestamp: string;
      readonly previousRoundSnapshotInputs?: Record<string, unknown>;
    }
  | {
      readonly type: "mark_pages_seen";
      readonly round: number;
      readonly pages?: Readonly<Record<string, number>>;
      readonly pageIds?: readonly string[];
    }
  | {
      readonly type: "update_phase";
      readonly input: UpdatePhaseInput;
      readonly timestamp: string;
      readonly previousRoundSnapshotInputs?: Record<string, unknown>;
    }
  | {
      readonly type: "create_proposal";
      readonly input: CreateProposalInput;
      readonly id: string;
      readonly notificationId: string;
      readonly timestamp: string;
    }
  | {
      readonly type: "upsert_proposal";
      readonly input: UpsertProposalInput;
      readonly idIfCreated: string;
      readonly notificationIdIfCreated: string;
      readonly timestamp: string;
    }
  | {
      readonly type: "create_work_item";
      readonly input: CreateWorkItemInput;
      readonly id: string;
      readonly timestamp: string;
    }
  | {
      readonly type: "delete_saved_work_item";
      readonly proposalId: string;
      readonly timestamp: string;
    }
  | {
      readonly type: "apply_proposal_action";
      readonly proposalId: string;
      readonly input: ProposalActionInput;
      readonly timestamp: string;
    }
  | {
      readonly type: "mark_notification_read";
      readonly notificationId: string;
    };

export interface PairStateTransitionResult {
  readonly session: PairSession;
  readonly changed: boolean;
  readonly syncScope: PairSyncScope;
  readonly proposal?: PairProposal;
}

export function stripPageToPointer(
  page: PairPage,
  override?: { readonly artifactId?: string; readonly revision?: number },
): StoredPairPagePointer {
  const { content: _content, data: _data, summary: _summary, ...rest } = page;
  return StoredPairPagePointerSchema.parse({
    ...rest,
    ...(override?.artifactId === undefined
      ? {}
      : { artifactId: override.artifactId }),
    ...(override?.revision === undefined
      ? {}
      : { revision: override.revision }),
  });
}

export function stripSessionToPluginState(
  session: PairSession,
): StoredPairPluginState {
  const rounds: StoredPairRound[] = [];
  for (const round of session.rounds) {
    const pages: StoredPairPagePointer[] = [];
    for (const page of round.pages) {
      pages.push(stripPageToPointer(page));
    }
    rounds.push({ ...round, pages });
  }
  return StoredPairPluginStateSchema.parse({ ...session, rounds });
}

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
  const sorted = [...session.rounds].toSorted((a, b) => b.number - a.number);
  return (
    sorted.find((round) => round.pages.some((p) => p.id === pageId)) ?? null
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

function cloneAgreed(agreed: PairAgreed): PairAgreed {
  return structuredClone(agreed);
}

function createValidatedPage(
  input: UpsertPageInput,
  timestamp: string,
  existing?: PairPage,
): PairPage {
  const safeId = assertSafeSessionId(input.id, "pageId");
  return buildPageFromInput({ input, safeId, timestamp, existing });
}

function syncAgreedOnLatestRound(
  rounds: readonly PairRound[],
  latestRoundNum: number,
  agreed: PairAgreed,
): PairRound[] {
  const next: PairRound[] = [];
  for (const round of rounds) {
    next.push(
      round.number === latestRoundNum
        ? { ...round, agreed: cloneAgreed(agreed) }
        : round,
    );
  }
  return next;
}

function resolveAgreedUpdate(
  current: PairAgreed,
  input: CreateAgreedInput | undefined,
  timestamp: string,
): PairAgreed {
  if (!input) return current;
  const parsed = CreateAgreedInputSchema.parse(input);
  return {
    ...(parsed.task ? { task: parsed.task } : {}),
    items: parsed.items,
    updatedAt: timestamp,
  };
}

function freezePreviousRound(options: {
  readonly rounds: readonly PairRound[];
  readonly currentRoundNum: number;
  readonly nextRoundNum: number;
  readonly snapshotInputs: Record<string, unknown> | undefined;
}): PairRound[] {
  const { rounds, currentRoundNum, nextRoundNum, snapshotInputs } = options;
  if (snapshotInputs === undefined || nextRoundNum <= currentRoundNum) {
    return [...rounds];
  }
  const frozen = { ...snapshotInputs };
  const out: PairRound[] = [];
  for (const round of rounds) {
    if (
      round.number === currentRoundNum &&
      round.snapshotInputs === undefined
    ) {
      out.push({ ...round, snapshotInputs: frozen });
    } else {
      out.push(round);
    }
  }
  return out;
}

function syncProgressForPublishedPages(
  progress: readonly PairProgressEntry[],
  publishedIds: ReadonlySet<string>,
  timestamp: string,
): PairProgressEntry[] {
  if (publishedIds.size === 0 || progress.length === 0) {
    return [...progress];
  }
  const out: PairProgressEntry[] = [];
  for (const entry of progress) {
    if (publishedIds.has(entry.id) && entry.status !== "done") {
      out.push({ ...entry, status: "done", updatedAt: timestamp });
    } else {
      out.push(entry);
    }
  }
  return out;
}

function updateRoundWithPage(
  round: PairRound,
  input: UpsertPageInput,
  timestamp: string,
): PairRound {
  const existingPage = round.pages.find((p) => p.id === input.id);
  const page = createValidatedPage(input, timestamp, existingPage);
  const idx = round.pages.findIndex((p) => p.id === page.id);
  const nextPages =
    idx >= 0
      ? round.pages.map((p, i) => (i === idx ? page : p))
      : [...round.pages, page];
  const timings = buildRoundTimestamps(nextPages, timestamp, round);
  return PairRoundSchema.parse({
    ...round,
    phase: input.phase ?? round.phase,
    pages: nextPages,
    startedAt: timings.startedAt,
    completedAt: timings.completedAt,
    updatedAt: timestamp,
  });
}

function buildNewRoundWithPage(options: {
  readonly session: PairSession;
  readonly targetRoundNum: number;
  readonly input: UpsertPageInput;
  readonly timestamp: string;
}): PairRound {
  const { session, targetRoundNum, input, timestamp } = options;
  const page = createValidatedPage(input, timestamp);
  const timings = buildRoundTimestamps([page], timestamp);
  return PairRoundSchema.parse({
    number: targetRoundNum,
    phase: input.phase ?? session.phase,
    label: "Latest",
    pages: [page],
    agreed: cloneAgreed(session.agreed),
    startedAt: timings.startedAt,
    ...(timings.completedAt ? { completedAt: timings.completedAt } : {}),
    createdAt: timestamp,
    updatedAt: timestamp,
  });
}

export function createInitialPairState(options: {
  readonly id: string;
  readonly input: CreateSessionInput;
  readonly timestamp: string;
}): PairSession {
  const parsed = CreateSessionInputSchema.parse(options.input);
  const id = assertSafeSessionId(options.id, "sessionId");
  const { timestamp } = options;
  const pages = parsed.pages.map((p) => createValidatedPage(p, timestamp));
  const timings = buildRoundTimestamps(pages, timestamp);
  const agreed: PairAgreed = {
    ...(parsed.agreed?.task ? { task: parsed.agreed.task } : {}),
    items: parsed.agreed?.items ?? [],
    updatedAt: timestamp,
  };
  const round = PairRoundSchema.parse({
    number: parsed.round,
    phase: parsed.phase,
    label: "Latest",
    pages,
    agreed: cloneAgreed(agreed),
    startedAt: timings.startedAt,
    ...(timings.completedAt ? { completedAt: timings.completedAt } : {}),
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  return PairSessionSchema.parse({
    id,
    title: parsed.title,
    namespace: parsed.namespace,
    round: parsed.round,
    phase: parsed.phase,
    archived: parsed.archived,
    lease: parsed.lease,
    agreed,
    rounds: [round],
    proposals: [],
    progress: [],
    notifications: [],
    seenPages: {},
    createdAt: timestamp,
    updatedAt: timestamp,
  });
}

function applyUpdateAgreed(
  session: PairSession,
  event: Extract<PairStateEvent, { type: "update_agreed" }>,
): PairStateTransitionResult {
  const parsed = CreateAgreedInputSchema.parse(event.input);
  const agreed: PairAgreed = {
    ...(parsed.task ? { task: parsed.task } : {}),
    items: parsed.items,
    updatedAt: event.timestamp,
  };
  const rounds = syncAgreedOnLatestRound(session.rounds, session.round, agreed);
  return {
    session: PairSessionSchema.parse({
      ...session,
      agreed,
      rounds,
      updatedAt: event.timestamp,
    }),
    changed: true,
    syncScope: { kind: "agreed" },
  };
}

function applyUpdateMeta(
  session: PairSession,
  event: Extract<PairStateEvent, { type: "update_meta" }>,
): PairStateTransitionResult {
  const { patch, timestamp } = event;
  const leaseOnly =
    patch.lease !== undefined &&
    patch.title === undefined &&
    patch.archived === undefined;
  const next = PairSessionSchema.parse({
    ...session,
    ...(patch.title === undefined ? {} : { title: patch.title }),
    ...(patch.archived === undefined ? {} : { archived: patch.archived }),
    ...(patch.lease === undefined ? {} : { lease: patch.lease }),
    updatedAt: leaseOnly ? session.updatedAt : timestamp,
  });
  return {
    session: next,
    changed: true,
    syncScope: leaseOnly ? { kind: "lease_only" } : { kind: "full" },
  };
}

function applyCreateRound(
  session: PairSession,
  event: Extract<PairStateEvent, { type: "create_round" }>,
): PairStateTransitionResult {
  const input = CreateRoundInputSchema.parse(event.input);
  const { timestamp } = event;
  const nextNum = input.number ?? session.round + 1;
  const nextPhase = input.phase ?? session.phase;
  const pages = input.pages.map((p) => createValidatedPage(p, timestamp));
  const timings = buildRoundTimestamps(pages, timestamp);
  const agreed = resolveAgreedUpdate(session.agreed, input.agreed, timestamp);
  const round = PairRoundSchema.parse({
    number: nextNum,
    phase: nextPhase,
    label: input.label ?? "Latest",
    pages,
    agreed: cloneAgreed(agreed),
    startedAt: timings.startedAt,
    ...(timings.completedAt ? { completedAt: timings.completedAt } : {}),
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  const baseRounds = freezePreviousRound({
    rounds: session.rounds,
    currentRoundNum: session.round,
    nextRoundNum: nextNum,
    snapshotInputs: event.previousRoundSnapshotInputs,
  });
  const rounds = mergeRoundIntoList(baseRounds, round);
  const publishedIds = new Set(
    pages.filter((p) => p.status === "published").map((p) => p.id),
  );
  const nextProgress = syncProgressForPublishedPages(
    session.progress,
    publishedIds,
    timestamp,
  );
  return {
    session: PairSessionSchema.parse({
      ...session,
      round: Math.max(session.round, nextNum),
      phase: nextPhase,
      agreed,
      rounds,
      progress: nextProgress,
      updatedAt: timestamp,
    }),
    changed: true,
    syncScope: { kind: "full" },
  };
}

function applyUpsertPage(
  session: PairSession,
  event: Extract<PairStateEvent, { type: "upsert_page" }>,
): PairStateTransitionResult {
  const input = UpsertPageInputSchema.parse(event.input);
  const { timestamp } = event;
  const targetRoundNum = input.round ?? session.round;
  const baseRounds = freezePreviousRound({
    rounds: session.rounds,
    currentRoundNum: session.round,
    nextRoundNum: targetRoundNum,
    snapshotInputs: event.previousRoundSnapshotInputs,
  });
  const roundExists = baseRounds.some((r) => r.number === targetRoundNum);
  const rawRounds = roundExists
    ? baseRounds.map((r) =>
        r.number === targetRoundNum
          ? updateRoundWithPage(r, input, timestamp)
          : r,
      )
    : [
        ...baseRounds,
        buildNewRoundWithPage({ session, targetRoundNum, input, timestamp }),
      ];
  const nextProgress =
    input.status === "published"
      ? syncProgressForPublishedPages(
          session.progress,
          new Set([input.id]),
          timestamp,
        )
      : session.progress;
  const nextPhase =
    input.phase && targetRoundNum >= session.round
      ? input.phase
      : session.phase;
  let syncScope: PairSyncScope;
  if (targetRoundNum > session.round) {
    syncScope = { kind: "full" };
  } else if (targetRoundNum === session.round) {
    syncScope = { kind: "page", pageId: input.id };
  } else {
    syncScope = { kind: "collection" };
  }
  return {
    session: PairSessionSchema.parse({
      ...session,
      round: Math.max(session.round, targetRoundNum),
      phase: nextPhase,
      rounds: normalizeLatestRoundLabels(rawRounds),
      progress: nextProgress,
      updatedAt: timestamp,
    }),
    changed: true,
    syncScope,
  };
}

function mergeSeenEntry(
  seen: Record<string, number>,
  rawId: string,
  rev: number,
): boolean {
  const id = rawId.trim();
  if (!id || !Number.isInteger(rev) || rev < 1) return false;
  const prev = seen[id] ?? 0;
  const merged = Math.max(prev, rev);
  if (merged === prev) return false;
  seen[id] = merged;
  return true;
}

function mergeLegacySeenPageIds(
  seen: Record<string, number>,
  targetRound: PairRound | undefined,
  pageIds: readonly string[] | undefined,
): boolean {
  let changed = false;
  for (const rawId of pageIds ?? []) {
    const trimmed = rawId.trim();
    const pageRev =
      targetRound?.pages.find((p) => p.id === trimmed)?.revision ?? 1;
    if (mergeSeenEntry(seen, trimmed, pageRev)) changed = true;
  }
  return changed;
}

function applyMarkPagesSeen(
  session: PairSession,
  event: Extract<PairStateEvent, { type: "mark_pages_seen" }>,
): PairStateTransitionResult {
  const roundKey = String(event.round);
  const seen: Record<string, number> = { ...session.seenPages[roundKey] };
  let changed = false;
  for (const [rawId, rev] of Object.entries(event.pages ?? {})) {
    if (mergeSeenEntry(seen, rawId, rev)) changed = true;
  }
  const targetRound = session.rounds.find((r) => r.number === event.round);
  if (mergeLegacySeenPageIds(seen, targetRound, event.pageIds)) {
    changed = true;
  }
  if (!changed) {
    return { session, changed: false, syncScope: { kind: "none" } };
  }
  return {
    session: PairSessionSchema.parse({
      ...session,
      seenPages: {
        ...session.seenPages,
        [roundKey]: seen,
      },
    }),
    changed: true,
    syncScope: { kind: "none" },
  };
}

function applyUpdatePhase(
  session: PairSession,
  event: Extract<PairStateEvent, { type: "update_phase" }>,
): PairStateTransitionResult {
  const input = UpdatePhaseInputSchema.parse(event.input);
  const { timestamp } = event;
  const targetRoundNum = input.round ?? session.round;
  const baseRounds = freezePreviousRound({
    rounds: session.rounds,
    currentRoundNum: session.round,
    nextRoundNum: targetRoundNum,
    snapshotInputs: event.previousRoundSnapshotInputs,
  });
  const roundExists = baseRounds.some((r) => r.number === targetRoundNum);
  const rawRounds: PairRound[] = [];
  if (roundExists) {
    for (const r of baseRounds) {
      rawRounds.push(
        r.number === targetRoundNum
          ? PairRoundSchema.parse({
              ...r,
              phase: input.phase,
              updatedAt: timestamp,
            })
          : r,
      );
    }
  } else {
    rawRounds.push(
      ...baseRounds,
      PairRoundSchema.parse({
        number: targetRoundNum,
        phase: input.phase,
        label: "Latest",
        pages: [],
        agreed: cloneAgreed(session.agreed),
        startedAt: timestamp,
        createdAt: timestamp,
        updatedAt: timestamp,
      }),
    );
  }
  return {
    session: PairSessionSchema.parse({
      ...session,
      round: Math.max(session.round, targetRoundNum),
      phase: targetRoundNum >= session.round ? input.phase : session.phase,
      rounds: normalizeLatestRoundLabels(rawRounds),
      updatedAt: timestamp,
    }),
    changed: true,
    syncScope:
      targetRoundNum > session.round
        ? { kind: "full" }
        : { kind: "collection" },
  };
}

function applyCreateProposal(
  session: PairSession,
  event: Extract<PairStateEvent, { type: "create_proposal" }>,
): PairStateTransitionResult {
  const input = CreateProposalInputSchema.parse(event.input);
  const id = assertSafeSessionId(event.id, "proposalId");
  const proposal = PairProposalSchema.parse({
    id,
    title: input.title,
    delivers: input.delivers,
    steps: normalizeSteps(input.steps),
    recommend: input.recommend,
    planItFirst: input.planItFirst,
    state: input.state,
    createdAt: event.timestamp,
    updatedAt: event.timestamp,
  });
  const notif: PairSessionNotification = {
    id: event.notificationId,
    title: `Proposal: ${proposal.title}`,
    summary: proposal.delivers,
    category: "proposal",
    href: `/s/${session.id}/work#proposal=${encodeURIComponent(proposal.id)}`,
    fallbackHref: `/s/${session.id}/work`,
    unread: true,
    createdAt: event.timestamp,
  };
  return {
    session: PairSessionSchema.parse({
      ...session,
      proposals: [...session.proposals, proposal],
      notifications: [notif, ...session.notifications].slice(0, 50),
      updatedAt: event.timestamp,
    }),
    changed: true,
    syncScope: { kind: "work", notificationId: notif.id },
    proposal,
  };
}

function applyUpsertProposal(
  session: PairSession,
  event: Extract<PairStateEvent, { type: "upsert_proposal" }>,
): PairStateTransitionResult {
  const input = UpsertProposalInputSchema.parse(event.input);
  const existing = input.id
    ? session.proposals.find((p) => p.id === input.id)
    : undefined;
  if (!existing) {
    return applyCreateProposal(session, {
      type: "create_proposal",
      input,
      id: input.id ?? event.idIfCreated,
      notificationId: event.notificationIdIfCreated,
      timestamp: event.timestamp,
    });
  }
  const proposal = mergeAgentUpsertProposal({
    existing,
    rawInput: input,
    timestamp: event.timestamp,
  });
  const proposals = session.proposals.map((p) =>
    p.id === existing.id ? proposal : p,
  );
  return {
    session: PairSessionSchema.parse({
      ...session,
      proposals,
      updatedAt: event.timestamp,
    }),
    changed: true,
    syncScope: { kind: "work" },
    proposal,
  };
}

function applyCreateWorkItem(
  session: PairSession,
  event: Extract<PairStateEvent, { type: "create_work_item" }>,
): PairStateTransitionResult {
  const id = assertSafeSessionId(event.id, "proposalId");
  if (session.proposals.some((p) => p.id === id)) {
    throw new ReviewerProposalError(
      `Session "${session.id}" already has work item "${id}".`,
    );
  }
  const proposal = buildReviewerWorkItemProposal({
    id,
    rawInput: event.input,
    timestamp: event.timestamp,
  });
  return {
    session: PairSessionSchema.parse({
      ...session,
      proposals: [...session.proposals, proposal],
      updatedAt: event.timestamp,
    }),
    changed: true,
    syncScope: { kind: "work" },
    proposal,
  };
}

function applyDeleteSavedWorkItem(
  session: PairSession,
  event: Extract<PairStateEvent, { type: "delete_saved_work_item" }>,
): PairStateTransitionResult {
  const existing = session.proposals.find((p) => p.id === event.proposalId);
  if (!existing) {
    throw new Error(
      `Proposal "${event.proposalId}" not found in session "${session.id}".`,
    );
  }
  assertCanDeleteSavedWorkItem(existing);
  const proposals = session.proposals.filter((p) => p.id !== event.proposalId);
  return {
    session: PairSessionSchema.parse({
      ...session,
      proposals,
      updatedAt: event.timestamp,
    }),
    changed: true,
    syncScope: { kind: "work" },
  };
}

function applyProposalActionTransition(
  session: PairSession,
  event: Extract<PairStateEvent, { type: "apply_proposal_action" }>,
): PairStateTransitionResult {
  const existing = session.proposals.find((p) => p.id === event.proposalId);
  if (!existing) {
    throw new Error(
      `Proposal "${event.proposalId}" not found in session "${session.id}".`,
    );
  }
  const proposal = buildProposalAfterAction({
    existing,
    rawInput: event.input,
    timestamp: event.timestamp,
  });
  const proposals = session.proposals.map((p) =>
    p.id === event.proposalId ? proposal : p,
  );
  return {
    session: PairSessionSchema.parse({
      ...session,
      proposals,
      updatedAt: event.timestamp,
    }),
    changed: true,
    syncScope: { kind: "work" },
    proposal,
  };
}

function applyMarkNotificationRead(
  session: PairSession,
  event: Extract<PairStateEvent, { type: "mark_notification_read" }>,
): PairStateTransitionResult {
  const found = session.notifications.some(
    (n) => n.id === event.notificationId,
  );
  if (!found) {
    return { session, changed: false, syncScope: { kind: "none" } };
  }
  const notifications: PairSessionNotification[] = [];
  for (const n of session.notifications) {
    notifications.push(
      n.id === event.notificationId ? { ...n, unread: false } : n,
    );
  }
  return {
    session: PairSessionSchema.parse({
      ...session,
      notifications,
    }),
    changed: true,
    syncScope: { kind: "notification", notificationId: event.notificationId },
  };
}

function transitionRoundOrMetaEvent(
  session: PairSession,
  event: PairStateEvent,
): PairStateTransitionResult | null {
  switch (event.type) {
    case "update_agreed":
      return applyUpdateAgreed(session, event);
    case "update_meta":
      return applyUpdateMeta(session, event);
    case "create_round":
      return applyCreateRound(session, event);
    case "upsert_page":
      return applyUpsertPage(session, event);
    case "mark_pages_seen":
      return applyMarkPagesSeen(session, event);
    case "update_phase":
      return applyUpdatePhase(session, event);
    default:
      return null;
  }
}

export function transitionPairState(
  session: PairSession,
  event: PairStateEvent,
): PairStateTransitionResult {
  const handled = transitionRoundOrMetaEvent(session, event);
  if (handled) return handled;
  switch (event.type) {
    case "create_proposal":
      return applyCreateProposal(session, event);
    case "upsert_proposal":
      return applyUpsertProposal(session, event);
    case "create_work_item":
      return applyCreateWorkItem(session, event);
    case "delete_saved_work_item":
      return applyDeleteSavedWorkItem(session, event);
    case "apply_proposal_action":
      return applyProposalActionTransition(session, event);
    case "mark_notification_read":
      return applyMarkNotificationRead(session, event);
    default:
      throw new Error(`Unsupported Pair state event: ${event.type}`);
  }
}
