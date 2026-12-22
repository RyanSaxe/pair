import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import {
  NotificationItemSchema,
  deriveLiveness,
} from "@ryansaxe/pair-protocol";
import type {
  AgentLease,
  LivenessState,
  NotificationItem,
  SearchDocument,
} from "@ryansaxe/pair-protocol";
import { readOverlaySidecar } from "@ryansaxe/pair-server";
import type { PairIndexDb, PairStore } from "@ryansaxe/pair-server";
import { PlanBundleSchema } from "./workflow.ts";
import type { PlanBundle, SessionPhase } from "./workflow.ts";
import {
  ReviewerProposalError,
  assertCanDeleteSavedWorkItem,
  buildProposalAfterAction,
  buildReviewerWorkItemProposal,
  buildSyncedProposalsMetadata,
  mergeAgentUpsertProposal,
} from "./proposal-helpers.ts";
import {
  buildAgreedSearchDoc,
  buildOfflineHandoffPrompt,
  buildPageFromInput,
  buildPageSearchDoc,
  buildPlanHandoffPrompt,
  buildRoundTimestamps,
  buildWorkSearchDoc,
  countOpenDecisions,
  countRoundOpenDecisions,
  livenessToSearchTier,
  mergeRoundIntoList,
  normalizeLatestRoundLabels,
  normalizeSteps,
  renderAgreedStaticHtml,
  toCollectionPages,
} from "./session-helpers.ts";

export {
  ReviewerProposalError,
  buildOfflineHandoffPrompt,
  buildPlanHandoffPrompt,
  countOpenDecisions,
  countRoundOpenDecisions,
  renderAgreedStaticHtml,
};
import {
  CreateAgreedInputSchema,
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

const SAFE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

export class PlanSnapshotError extends Error {
  readonly statusCode: number;
  readonly openDecisionCount: number;
  readonly phase: SessionPhase;

  constructor(options: {
    readonly message: string;
    readonly statusCode?: number;
    readonly openDecisionCount: number;
    readonly phase: SessionPhase;
  }) {
    super(options.message);
    this.name = "PlanSnapshotError";
    this.statusCode = options.statusCode ?? 409;
    this.openDecisionCount = options.openDecisionCount;
    this.phase = options.phase;
  }
}

export interface PlanBundleResult {
  readonly bundle: PlanBundle;
  readonly handoffPrompt: string;
}

export interface PairSessionStoreOptions {
  readonly stateDir: string;
  readonly pairStore?: PairStore;
  readonly indexDb?: PairIndexDb;
}

function clearUpdatedPageSeen(
  seenPages: Record<string, string[]>,
  roundNum: number,
  input: {
    readonly id: string;
    readonly status: string;
    readonly updated?: boolean;
  },
): Record<string, string[]> {
  if (input.status !== "published" || input.updated !== true) return seenPages;
  const roundKey = String(roundNum);
  const existing = seenPages[roundKey];
  if (!existing?.includes(input.id)) return seenPages;
  return {
    ...seenPages,
    [roundKey]: existing.filter((id) => id !== input.id),
  };
}

function nowIso(): string {
  return new Date().toISOString();
}

function generateId(prefix: string): string {
  return `${prefix}-${randomUUID().slice(0, 10)}`;
}

export function assertSafeSessionId(raw: string, label: string): string {
  if (!SAFE_ID_RE.test(raw) || raw === "." || raw === "..") {
    throw new Error(`Invalid ${label}: "${raw}".`);
  }
  return raw;
}

function isEnoent(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "ENOENT"
  );
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const tempPath = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`,
  );
  writeFileSync(tempPath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  renameSync(tempPath, filePath);
}

function readJsonIfExists(filePath: string): unknown {
  try {
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch (error) {
    if (isEnoent(error)) return null;
    throw error;
  }
}

function createValidatedPage(
  input: UpsertPageInput,
  timestamp: string,
  existing?: PairPage,
): PairPage {
  const safeId = assertSafeSessionId(input.id, "pageId");
  return buildPageFromInput({ input, safeId, timestamp, existing });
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

function syncProgressForPublishedPages(
  progress: readonly PairProgressEntry[],
  publishedIds: ReadonlySet<string>,
  timestamp: string,
): PairProgressEntry[] {
  if (publishedIds.size === 0 || progress.length === 0) {
    return [...progress];
  }
  return progress.map((entry) =>
    publishedIds.has(entry.id) && entry.status !== "done"
      ? { ...entry, status: "done", updatedAt: timestamp }
      : entry,
  );
}

function buildNotificationRecord(options: {
  readonly title: string;
  readonly summary: string;
  readonly category: PairSessionNotification["category"];
  readonly href: string;
  readonly fallbackHref: string;
}): PairSessionNotification {
  return {
    id: generateId("pnotif"),
    title: options.title,
    summary: options.summary,
    category: options.category,
    href: options.href,
    fallbackHref: options.fallbackHref,
    unread: true,
    createdAt: nowIso(),
  };
}

function cloneAgreed(agreed: PairAgreed): PairAgreed {
  return structuredClone(agreed);
}

function syncAgreedOnLatestRound(
  rounds: readonly PairRound[],
  latestRoundNum: number,
  agreed: PairAgreed,
): PairRound[] {
  return rounds.map((r) =>
    r.number === latestRoundNum ? { ...r, agreed: cloneAgreed(agreed) } : r,
  );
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

export class PairSessionStore {
  readonly stateDir: string;
  private pairStore: PairStore | null;
  private indexDb: PairIndexDb | null;

  constructor(options: PairSessionStoreOptions) {
    this.stateDir = path.resolve(options.stateDir);
    this.pairStore = options.pairStore ?? null;
    this.indexDb = options.indexDb ?? null;
  }

  attachServerStores(options: {
    readonly pairStore?: PairStore;
    readonly indexDb?: PairIndexDb;
  }): void {
    if (options.pairStore) this.pairStore = options.pairStore;
    if (options.indexDb) this.indexDb = options.indexDb;
  }

  private sessionsRoot(): string {
    return path.join(this.stateDir, "pair-sessions");
  }

  private sessionPath(id: string): string {
    const safeId = assertSafeSessionId(id, "sessionId");
    return path.join(this.sessionsRoot(), safeId, "session.json");
  }

  private saveSession(session: PairSession): PairSession {
    const validated = PairSessionSchema.parse(session);
    writeJsonAtomic(this.sessionPath(validated.id), validated);
    this.syncSessionToServer(validated);
    return validated;
  }

  private mergeServerLease(session: PairSession): PairSession {
    if (!this.pairStore) return session;
    const collection = this.pairStore.getCollection(session.id);
    if (!collection || !collection.lease) return session;
    const serverExpiry = Date.parse(collection.lease.expiresAt);
    const localExpiry = session.lease ? Date.parse(session.lease.expiresAt) : 0;
    if (serverExpiry > localExpiry) {
      return { ...session, lease: collection.lease };
    }
    return session;
  }

  private freezePreviousRoundInputs(
    rounds: readonly PairRound[],
    session: PairSession,
    nextRoundNum: number,
  ): PairRound[] {
    if (!this.pairStore || nextRoundNum <= session.round) return [...rounds];
    const liveInputs = readOverlaySidecar(this.pairStore, session.id).inputs;
    const frozen = { ...liveInputs };
    return rounds.map((r) =>
      r.number === session.round && r.snapshotInputs === undefined
        ? { ...r, snapshotInputs: frozen }
        : r,
    );
  }

  private buildSyncedCollectionMetadata(
    session: PairSession,
  ): Record<string, unknown> {
    return {
      phase: session.phase,
      searchSubtitle: `round ${session.round}`,
      agreedCount: session.agreed.items.length,
      proposals: buildSyncedProposalsMetadata(session.proposals),
    };
  }

  syncSessionToServer(session: PairSession): void {
    let syncedCollection = null;
    if (this.pairStore) {
      const pages = toCollectionPages(session);
      const metadata = this.buildSyncedCollectionMetadata(session);
      const existing = this.pairStore.getCollection(session.id);
      syncedCollection = existing
        ? this.pairStore.updateCollection(session.id, {
            title: session.title,
            namespace: session.namespace,
            round: session.round,
            metadata,
            archived: session.archived,
            lease: session.lease,
            pages,
          })
        : this.pairStore.createCollection({
            id: session.id,
            title: session.title,
            providerId: "pair",
            namespace: session.namespace,
            round: session.round,
            metadata,
            archived: session.archived,
            lease: session.lease,
            pages,
          });
    }
    if (this.indexDb) {
      if (syncedCollection && this.pairStore) {
        this.indexDb.upsertDocument(
          this.pairStore.buildCollectionSearchDocument(syncedCollection),
        );
        for (const page of syncedCollection.pages) {
          this.indexDb.deleteDocument(`artifact:${page.artifactId}`);
        }
      }
      for (const doc of this.buildSessionSearchDocuments(session)) {
        this.indexDb.upsertDocument(doc);
      }
      for (const notif of this.buildSessionNotifications(session)) {
        this.indexDb.upsertNotification(notif);
      }
    }
  }

  getSession(id: string): PairSession | null {
    const raw = readJsonIfExists(this.sessionPath(id));
    if (raw === null) return null;
    const parsed = PairSessionSchema.parse(raw);
    return this.mergeServerLease(parsed);
  }

  listSessions(): PairSession[] {
    let entries: string[];
    try {
      entries = readdirSync(this.sessionsRoot(), { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name);
    } catch (error) {
      if (isEnoent(error)) return [];
      throw error;
    }
    const sessions: PairSession[] = [];
    for (const id of entries) {
      const raw = readJsonIfExists(
        path.join(this.sessionsRoot(), id, "session.json"),
      );
      if (raw !== null) {
        sessions.push(this.mergeServerLease(PairSessionSchema.parse(raw)));
      }
    }
    return sessions.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  getSessionLiveness(session: PairSession, nowMs?: number): LivenessState {
    return deriveLiveness({
      archived: session.archived,
      lease: session.lease,
      nowMs,
    });
  }

  createSession(rawInput: CreateSessionInput): PairSession {
    const input = CreateSessionInputSchema.parse(rawInput);
    const id = assertSafeSessionId(input.id ?? generateId("ses"), "sessionId");
    const timestamp = nowIso();
    const pages = input.pages.map((p) => createValidatedPage(p, timestamp));
    const timings = buildRoundTimestamps(pages, timestamp);
    const initialRound = input.round;
    const agreed: PairAgreed = {
      ...(input.agreed?.task ? { task: input.agreed.task } : {}),
      items: input.agreed?.items ?? [],
      updatedAt: timestamp,
    };
    const round: PairRound = PairRoundSchema.parse({
      number: initialRound,
      phase: input.phase,
      label: "Latest",
      pages,
      agreed: cloneAgreed(agreed),
      startedAt: timings.startedAt,
      ...(timings.completedAt ? { completedAt: timings.completedAt } : {}),
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    const session: PairSession = {
      id,
      title: input.title,
      namespace: input.namespace,
      round: initialRound,
      phase: input.phase,
      archived: input.archived,
      lease: input.lease,
      agreed,
      rounds: [round],
      proposals: [],
      progress: [],
      notifications: [],
      seenPages: {},
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    return this.saveSession(session);
  }

  updateAgreed(sessionId: string, rawInput: CreateAgreedInput): PairSession {
    const session = this.getSession(sessionId);
    if (!session) {
      throw new Error(`Session "${sessionId}" not found.`);
    }
    const input = CreateAgreedInputSchema.parse(rawInput);
    const timestamp = nowIso();
    const agreed: PairAgreed = {
      ...(input.task ? { task: input.task } : {}),
      items: input.items,
      updatedAt: timestamp,
    };
    const rounds = syncAgreedOnLatestRound(
      session.rounds,
      session.round,
      agreed,
    );
    return this.saveSession({
      ...session,
      agreed,
      rounds,
      updatedAt: timestamp,
    });
  }

  updateSessionMeta(
    sessionId: string,
    patch: { title?: string; archived?: boolean; lease?: AgentLease | null },
  ): PairSession {
    const session = this.getSession(sessionId);
    if (!session) throw new Error(`Session "${sessionId}" not found.`);
    const leaseOnly =
      patch.lease !== undefined &&
      patch.title === undefined &&
      patch.archived === undefined;
    const next = PairSessionSchema.parse({
      ...session,
      ...(patch.title === undefined ? {} : { title: patch.title }),
      ...(patch.archived === undefined ? {} : { archived: patch.archived }),
      ...(patch.lease === undefined ? {} : { lease: patch.lease }),
      updatedAt: leaseOnly ? session.updatedAt : nowIso(),
    });
    if (leaseOnly) {
      writeJsonAtomic(this.sessionPath(next.id), next);
      this.pairStore?.updateCollection(next.id, { lease: next.lease });
      return next;
    }
    return this.saveSession(next);
  }

  createRound(sessionId: string, rawInput: CreateRoundInput): PairSession {
    const session = this.getSession(sessionId);
    if (!session) {
      throw new Error(`Session "${sessionId}" not found.`);
    }
    const input = CreateRoundInputSchema.parse(rawInput);
    const timestamp = nowIso();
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
    const baseRounds = this.freezePreviousRoundInputs(
      session.rounds,
      session,
      nextNum,
    );
    const rounds = mergeRoundIntoList(baseRounds, round);
    const publishedPages = pages.filter((p) => p.status === "published");
    const publishedIds = new Set(publishedPages.map((p) => p.id));
    const nextProgress = syncProgressForPublishedPages(
      session.progress,
      publishedIds,
      timestamp,
    );
    return this.saveSession({
      ...session,
      round: Math.max(session.round, nextNum),
      phase: nextPhase,
      agreed,
      rounds,
      progress: nextProgress,
      updatedAt: timestamp,
    });
  }

  upsertPage(sessionId: string, rawInput: UpsertPageInput): PairSession {
    const session = this.getSession(sessionId);
    if (!session) {
      throw new Error(`Session "${sessionId}" not found.`);
    }
    const input = UpsertPageInputSchema.parse(rawInput);
    const timestamp = nowIso();
    const targetRoundNum = input.round ?? session.round;
    const baseRounds = this.freezePreviousRoundInputs(
      session.rounds,
      session,
      targetRoundNum,
    );
    const roundExists = baseRounds.some((r) => r.number === targetRoundNum);
    const rawRounds = roundExists
      ? baseRounds.map((r) =>
          r.number === targetRoundNum
            ? updateRoundWithPage(r, input, timestamp)
            : r,
        )
      : [
          ...baseRounds,
          (() => {
            const page = createValidatedPage(input, timestamp);
            const timings = buildRoundTimestamps([page], timestamp);
            return PairRoundSchema.parse({
              number: targetRoundNum,
              phase: input.phase ?? session.phase,
              label: "Latest",
              pages: [page],
              agreed: cloneAgreed(session.agreed),
              startedAt: timings.startedAt,
              ...(timings.completedAt
                ? { completedAt: timings.completedAt }
                : {}),
              createdAt: timestamp,
              updatedAt: timestamp,
            });
          })(),
        ];
    const updatedRounds = normalizeLatestRoundLabels(rawRounds);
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
    const nextSeenPages = clearUpdatedPageSeen(
      session.seenPages,
      targetRoundNum,
      input,
    );

    return this.saveSession({
      ...session,
      round: Math.max(session.round, targetRoundNum),
      phase: nextPhase,
      rounds: updatedRounds,
      progress: nextProgress,
      seenPages: nextSeenPages,
      updatedAt: timestamp,
    });
  }

  markPagesSeen(
    sessionId: string,
    round: number,
    pageIds: readonly string[],
  ): { readonly session: PairSession; readonly changed: boolean } {
    const session = this.getSession(sessionId);
    if (!session) {
      throw new Error(`Session "${sessionId}" not found.`);
    }
    const roundKey = String(round);
    const prev = session.seenPages[roundKey] ?? [];
    const seen = new Set(prev);
    let changed = false;
    for (const raw of pageIds) {
      const id = raw.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      changed = true;
    }
    if (!changed) return { session, changed: false };
    const saved = this.saveSession({
      ...session,
      seenPages: {
        ...session.seenPages,
        [roundKey]: Array.from(seen),
      },
    });
    return { session: saved, changed: true };
  }

  updatePhase(sessionId: string, rawInput: UpdatePhaseInput): PairSession {
    const session = this.getSession(sessionId);
    if (!session) {
      throw new Error(`Session "${sessionId}" not found.`);
    }
    const input = UpdatePhaseInputSchema.parse(rawInput);
    const timestamp = nowIso();
    const targetRoundNum = input.round ?? session.round;
    const baseRounds = this.freezePreviousRoundInputs(
      session.rounds,
      session,
      targetRoundNum,
    );
    const roundExists = baseRounds.some((r) => r.number === targetRoundNum);
    const rawRounds = roundExists
      ? baseRounds.map((r) =>
          r.number === targetRoundNum
            ? PairRoundSchema.parse({
                ...r,
                phase: input.phase,
                updatedAt: timestamp,
              })
            : r,
        )
      : [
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
        ];
    return this.saveSession({
      ...session,
      round: Math.max(session.round, targetRoundNum),
      phase: targetRoundNum >= session.round ? input.phase : session.phase,
      rounds: normalizeLatestRoundLabels(rawRounds),
      updatedAt: timestamp,
    });
  }

  createProposal(
    sessionId: string,
    rawInput: CreateProposalInput,
  ): { readonly session: PairSession; readonly proposal: PairProposal } {
    const session = this.getSession(sessionId);
    if (!session) {
      throw new Error(`Session "${sessionId}" not found.`);
    }
    const input = CreateProposalInputSchema.parse(rawInput);
    const timestamp = nowIso();
    const id = assertSafeSessionId(
      input.id ?? generateId("prop"),
      "proposalId",
    );
    const proposal = PairProposalSchema.parse({
      id,
      title: input.title,
      delivers: input.delivers,
      steps: normalizeSteps(input.steps),
      recommend: input.recommend,
      planItFirst: input.planItFirst,
      state: input.state,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    const notif = buildNotificationRecord({
      title: `Proposal: ${proposal.title}`,
      summary: proposal.delivers,
      category: "proposal",
      href: `/s/${session.id}/work#proposal=${encodeURIComponent(proposal.id)}`,
      fallbackHref: `/s/${session.id}/work`,
    });
    const updated = this.saveSession({
      ...session,
      proposals: [...session.proposals, proposal],
      notifications: [notif, ...session.notifications].slice(0, 50),
      updatedAt: timestamp,
    });
    return { session: updated, proposal };
  }

  upsertProposal(
    sessionId: string,
    rawInput: UpsertProposalInput,
  ): { readonly session: PairSession; readonly proposal: PairProposal } {
    const session = this.getSession(sessionId);
    if (!session) throw new Error(`Session "${sessionId}" not found.`);
    const input = UpsertProposalInputSchema.parse(rawInput);
    const existing = input.id
      ? session.proposals.find((p) => p.id === input.id)
      : undefined;
    if (!existing) return this.createProposal(sessionId, input);
    const timestamp = nowIso();
    const proposal = mergeAgentUpsertProposal({
      existing,
      rawInput: input,
      timestamp,
    });
    const proposals = session.proposals.map((p) =>
      p.id === existing.id ? proposal : p,
    );
    return {
      session: this.saveSession({
        ...session,
        proposals,
        updatedAt: timestamp,
      }),
      proposal,
    };
  }

  createWorkItem(
    sessionId: string,
    rawInput: CreateWorkItemInput,
  ): { readonly session: PairSession; readonly proposal: PairProposal } {
    const session = this.getSession(sessionId);
    if (!session) throw new Error(`Session "${sessionId}" not found.`);
    const timestamp = nowIso();
    const id = assertSafeSessionId(
      rawInput.id ?? generateId("work"),
      "proposalId",
    );
    if (session.proposals.some((p) => p.id === id)) {
      throw new ReviewerProposalError(
        `Session "${sessionId}" already has work item "${id}".`,
      );
    }
    const proposal = buildReviewerWorkItemProposal({
      id,
      rawInput,
      timestamp,
    });
    const updated = this.saveSession({
      ...session,
      proposals: [...session.proposals, proposal],
      updatedAt: timestamp,
    });
    return { session: updated, proposal };
  }

  deleteSavedWorkItem(sessionId: string, proposalId: string): PairSession {
    const session = this.getSession(sessionId);
    if (!session) throw new Error(`Session "${sessionId}" not found.`);
    const existing = session.proposals.find((p) => p.id === proposalId);
    if (!existing) {
      throw new Error(
        `Proposal "${proposalId}" not found in session "${sessionId}".`,
      );
    }
    assertCanDeleteSavedWorkItem(existing);
    const timestamp = nowIso();
    const proposals = session.proposals.filter((p) => p.id !== proposalId);
    return this.saveSession({
      ...session,
      proposals,
      updatedAt: timestamp,
    });
  }

  applyProposalAction(
    sessionId: string,
    proposalId: string,
    rawInput: ProposalActionInput,
  ): { readonly session: PairSession; readonly proposal: PairProposal } {
    const session = this.getSession(sessionId);
    if (!session) {
      throw new Error(`Session "${sessionId}" not found.`);
    }
    const existing = session.proposals.find((p) => p.id === proposalId);
    if (!existing) {
      throw new Error(
        `Proposal "${proposalId}" not found in session "${sessionId}".`,
      );
    }
    const timestamp = nowIso();
    const updatedProposal = buildProposalAfterAction({
      existing,
      rawInput,
      timestamp,
    });
    const proposals = session.proposals.map((p) =>
      p.id === proposalId ? updatedProposal : p,
    );
    const updated = this.saveSession({
      ...session,
      proposals,
      updatedAt: timestamp,
    });
    return { session: updated, proposal: updatedProposal };
  }

  buildPlanBundle(sessionId: string): PlanBundleResult {
    const session = this.getSession(sessionId);
    if (!session) {
      throw new Error(`Session "${sessionId}" not found.`);
    }
    if (session.phase !== "plan") {
      throw new PlanSnapshotError({
        message: `Session "${session.id}" is in "${session.phase}" phase, not "plan" phase.`,
        statusCode: 409,
        openDecisionCount: 0,
        phase: session.phase,
      });
    }
    const currentRound = session.rounds.find((r) => r.number === session.round);
    const publishedPages = (currentRound?.pages ?? []).filter(
      (p) => p.status === "published" && p.content.trim().length > 0,
    );
    if (publishedPages.length === 0) {
      throw new PlanSnapshotError({
        message: `Plan round ${session.round} has no published pages.`,
        statusCode: 409,
        openDecisionCount: 0,
        phase: session.phase,
      });
    }
    const openDecisionCount = currentRound
      ? countRoundOpenDecisions(currentRound)
      : 0;
    if (openDecisionCount > 0) {
      throw new PlanSnapshotError({
        message: `Plan snapshot refused: ${openDecisionCount} open decision control(s) remain in Round ${session.round}.`,
        statusCode: 409,
        openDecisionCount,
        phase: session.phase,
      });
    }
    const agreedHtml = renderAgreedStaticHtml(session.agreed);
    const bundle = PlanBundleSchema.parse({
      collectionId: session.id,
      title: session.title,
      round: session.round,
      agreedHtml,
      pages: publishedPages.map((p) => ({
        id: p.id,
        title: p.title,
        kind: p.kind,
        content: p.content,
      })),
      openDecisionCount: 0,
      generatedAt: nowIso(),
    });
    const handoffPrompt = buildPlanHandoffPrompt(session, bundle);
    return { bundle, handoffPrompt };
  }

  buildSessionSearchDocuments(session: PairSession): SearchDocument[] {
    const liveness = this.getSessionLiveness(session);
    const tier = livenessToSearchTier(liveness);
    const currentRound = session.rounds.find((r) => r.number === session.round);
    const docs: SearchDocument[] = [buildAgreedSearchDoc(session, tier)];
    for (const page of currentRound?.pages ?? []) {
      docs.push(buildPageSearchDoc({ session, page, tier }));
    }
    if (session.proposals.some((prop) => !prop.savedDraft)) {
      docs.push(buildWorkSearchDoc(session, tier));
    }
    return docs;
  }

  buildAllSearchDocuments(): SearchDocument[] {
    const docs: SearchDocument[] = [];
    for (const session of this.listSessions()) {
      docs.push(...this.buildSessionSearchDocuments(session));
    }
    return docs;
  }

  buildSessionNotifications(session: PairSession): NotificationItem[] {
    return session.notifications.map((n) =>
      NotificationItemSchema.parse({
        id: n.id,
        providerId: "pair",
        namespace: session.namespace,
        targetId: session.id,
        title: n.title,
        summary: n.summary,
        category: n.category,
        href: n.href,
        fallbackHref: n.fallbackHref,
        unread: n.unread,
        createdAt: n.createdAt,
      }),
    );
  }

  listAllNotifications(): NotificationItem[] {
    const items: NotificationItem[] = [];
    for (const session of this.listSessions()) {
      items.push(...this.buildSessionNotifications(session));
    }
    return items.toSorted((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  markNotificationRead(notificationId: string): boolean {
    for (const session of this.listSessions()) {
      const found = session.notifications.some((n) => n.id === notificationId);
      if (found) {
        const notifications = session.notifications.map((n) =>
          n.id === notificationId ? { ...n, unread: false } : n,
        );
        this.saveSession({ ...session, notifications });
        return true;
      }
    }
    return false;
  }
}
