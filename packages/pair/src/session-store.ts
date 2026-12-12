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
  LivenessState,
  NotificationItem,
  SearchDocument,
} from "@ryansaxe/pair-protocol";
import type { PairIndexDb, PairStore } from "@ryansaxe/pair-server";
import { PlanBundleSchema } from "./workflow.ts";
import type { PlanBundle, SessionPhase } from "./workflow.ts";
import {
  buildAgreedSearchDoc,
  buildOfflineHandoffPrompt,
  buildPageSearchDoc,
  buildPlanHandoffPrompt,
  buildUpdatedProposalSteps,
  buildWorkSearchDoc,
  countOpenDecisions,
  countRoundOpenDecisions,
  livenessToSearchTier,
  mapActionToProposalState,
  normalizeSteps,
  renderAgreedStaticHtml,
  toCollectionPages,
} from "./session-helpers.ts";

export {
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
  PairPageSchema,
  PairProposalSchema,
  PairRoundSchema,
  PairSessionSchema,
  ProposalActionInputSchema,
  UpdatePhaseInputSchema,
  UpdateProgressInputSchema,
  UpsertPageInputSchema,
} from "./session-types.ts";
import type {
  CreateAgreedInput,
  CreateProposalInput,
  CreateRoundInput,
  CreateSessionInput,
  PairAgreed,
  PairPage,
  PairPageStatus,
  PairProgressEntry,
  PairProposal,
  PairRound,
  PairSession,
  PairSessionNotification,
  ProposalActionInput,
  UpdatePhaseInput,
  UpdateProgressInput,
  UpsertPageInput,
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

const MAX_PROGRESS_LOG_ENTRIES = 25;

function appendProgressLog(
  existing:
    | readonly { readonly at: string; readonly note: string }[]
    | undefined,
  note: string | undefined,
  timestamp: string,
): { at: string; note: string }[] | undefined {
  const list = existing ? existing.map((item) => ({ ...item })) : [];
  const trimmed = note?.trim();
  if (trimmed) {
    const prev = list[list.length - 1];
    if (!prev || prev.note !== trimmed || prev.at !== timestamp) {
      list.push({ at: timestamp, note: trimmed });
    }
  }
  if (list.length === 0) return undefined;
  return list.slice(-MAX_PROGRESS_LOG_ENTRIES);
}

function resolvePageStartedAt(
  status: PairPageStatus,
  timestamp: string,
  existing?: PairPage,
): string | undefined {
  if (existing?.startedAt) return existing.startedAt;
  if (status === "started" || status === "published") return timestamp;
  return undefined;
}

function buildPageFromInput(
  input: UpsertPageInput,
  timestamp: string,
  existing?: PairPage,
): PairPage {
  const parsed = UpsertPageInputSchema.parse(input);
  const safeId = assertSafeSessionId(parsed.id, "pageId");
  const startedAt = resolvePageStartedAt(parsed.status, timestamp, existing);
  const publishedAt = parsed.status === "published" ? timestamp : undefined;
  const progressLog = appendProgressLog(
    existing?.progressLog,
    parsed.progressNote,
    timestamp,
  );
  return PairPageSchema.parse({
    id: safeId,
    title: parsed.title,
    kind: parsed.kind,
    status: parsed.status,
    content: parsed.content,
    ...(parsed.progressNote ? { progressNote: parsed.progressNote } : {}),
    ...(startedAt ? { startedAt } : {}),
    ...(publishedAt ? { publishedAt } : {}),
    ...(progressLog ? { progressLog } : {}),
    updated: parsed.updated ?? parsed.status === "published",
    updatedAt: timestamp,
  });
}

function areAllPagesPublished(pages: readonly PairPage[]): boolean {
  return pages.length > 0 && pages.every((p) => p.status === "published");
}

function applyProgressToPage(
  page: PairPage,
  input: UpdateProgressInput,
  timestamp: string,
): PairPage {
  const nextStatus = resolvePageStatusFromProgress(input, page.status);
  const startedAt = resolvePageStartedAt(nextStatus, timestamp, page);
  const publishedAt =
    nextStatus === "published" ? (page.publishedAt ?? timestamp) : undefined;
  const progressLog = appendProgressLog(
    page.progressLog,
    input.detail,
    timestamp,
  );
  return PairPageSchema.parse({
    ...page,
    status: nextStatus,
    progressNote: input.detail,
    startedAt,
    publishedAt,
    progressLog,
    updated: nextStatus === "published" ? true : page.updated,
    updatedAt: timestamp,
  });
}

function updateRoundWithPage(
  round: PairRound,
  input: UpsertPageInput,
  timestamp: string,
): PairRound {
  const existingPage = round.pages.find((p) => p.id === input.id);
  const page = buildPageFromInput(input, timestamp, existingPage);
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

function buildRoundTimestamps(
  pages: readonly PairPage[],
  timestamp: string,
  existing?: PairRound,
): { readonly startedAt: string; readonly completedAt?: string } {
  const startedAt = existing?.startedAt ?? existing?.createdAt ?? timestamp;
  if (!areAllPagesPublished(pages)) {
    return { startedAt };
  }
  return { startedAt, completedAt: timestamp };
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

function normalizeLatestRoundLabels(rounds: readonly PairRound[]): PairRound[] {
  const sorted = rounds.toSorted((a, b) => a.number - b.number);
  const highest = sorted[sorted.length - 1]?.number ?? 0;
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

function mergeRoundIntoList(
  existing: readonly PairRound[],
  nextRound: PairRound,
): PairRound[] {
  const filtered = existing.filter(
    (round) => round.number !== nextRound.number,
  );
  filtered.push(nextRound);
  return normalizeLatestRoundLabels(filtered);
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

function resolvePageStatusFromProgress(
  input: UpdateProgressInput,
  existing: PairPageStatus,
): PairPageStatus {
  if (input.pageStatus) return input.pageStatus;
  if (input.status === "done") return "published";
  if (input.status === "running") return "started";
  if (input.status === "queued") return "pending";
  return existing;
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

  syncSessionToServer(session: PairSession): void {
    if (this.pairStore) {
      const pages = toCollectionPages(session);
      const existing = this.pairStore.getCollection(session.id);
      if (existing) {
        this.pairStore.updateCollection(session.id, {
          title: session.title,
          namespace: session.namespace,
          round: session.round,
          metadata: { phase: session.phase },
          archived: session.archived,
          lease: session.lease,
          pages,
        });
      } else {
        this.pairStore.createCollection({
          id: session.id,
          title: session.title,
          providerId: "pair",
          namespace: session.namespace,
          round: session.round,
          metadata: { phase: session.phase },
          archived: session.archived,
          lease: session.lease,
          pages,
        });
      }
    }
    if (this.indexDb) {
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
    const pages = input.pages.map((p) => buildPageFromInput(p, timestamp));
    const timings = buildRoundTimestamps(pages, timestamp);
    const round: PairRound = PairRoundSchema.parse({
      number: 1,
      phase: input.phase,
      label: "Latest",
      pages,
      startedAt: timings.startedAt,
      ...(timings.completedAt ? { completedAt: timings.completedAt } : {}),
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    const agreed: PairAgreed = {
      ...(input.agreed?.task ? { task: input.agreed.task } : {}),
      items: input.agreed?.items ?? [],
      updatedAt: timestamp,
    };
    const session: PairSession = {
      id,
      title: input.title,
      namespace: input.namespace,
      round: 1,
      phase: input.phase,
      archived: input.archived,
      lease: input.lease,
      agreed,
      rounds: [round],
      proposals: [],
      progress: [],
      notifications: [],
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
    const notif = buildNotificationRecord({
      title: `${session.title}: Agreed updated`,
      summary: `${agreed.items.length} alignment item(s) recorded.`,
      category: "round",
      href: `/s/${session.id}/agreed`,
      fallbackHref: `/s/${session.id}/agreed`,
    });
    return this.saveSession({
      ...session,
      agreed,
      notifications: [notif, ...session.notifications].slice(0, 50),
      updatedAt: timestamp,
    });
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
    const pages = input.pages.map((p) => buildPageFromInput(p, timestamp));
    const timings = buildRoundTimestamps(pages, timestamp);
    const round = PairRoundSchema.parse({
      number: nextNum,
      phase: nextPhase,
      label: input.label ?? "Latest",
      pages,
      startedAt: timings.startedAt,
      ...(timings.completedAt ? { completedAt: timings.completedAt } : {}),
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    const rounds = mergeRoundIntoList(session.rounds, round);
    const agreed = resolveAgreedUpdate(session.agreed, input.agreed, timestamp);
    const publishedIds = new Set(
      pages.filter((p) => p.status === "published").map((p) => p.id),
    );
    const nextProgress = syncProgressForPublishedPages(
      session.progress,
      publishedIds,
      timestamp,
    );
    const firstHref = pages[0]
      ? `/s/${session.id}/p/${pages[0].id}`
      : `/s/${session.id}/agreed`;
    const notif = buildNotificationRecord({
      title: `${session.title}: Round ${nextNum}`,
      summary: `${pages.length} page(s) published in ${nextPhase} phase.`,
      category: "round",
      href: firstHref,
      fallbackHref: `/s/${session.id}/agreed`,
    });
    return this.saveSession({
      ...session,
      round: Math.max(session.round, nextNum),
      phase: nextPhase,
      agreed,
      rounds,
      progress: nextProgress,
      notifications: [notif, ...session.notifications].slice(0, 50),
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
    const roundExists = session.rounds.some((r) => r.number === targetRoundNum);
    const rawRounds = roundExists
      ? session.rounds.map((r) =>
          r.number === targetRoundNum
            ? updateRoundWithPage(r, input, timestamp)
            : r,
        )
      : [
          ...session.rounds,
          (() => {
            const page = buildPageFromInput(input, timestamp);
            const timings = buildRoundTimestamps([page], timestamp);
            return PairRoundSchema.parse({
              number: targetRoundNum,
              phase: input.phase ?? session.phase,
              label: "Latest",
              pages: [page],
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

    return this.saveSession({
      ...session,
      round: Math.max(session.round, targetRoundNum),
      phase: nextPhase,
      rounds: updatedRounds,
      progress: nextProgress,
      updatedAt: timestamp,
    });
  }

  updatePhase(sessionId: string, rawInput: UpdatePhaseInput): PairSession {
    const session = this.getSession(sessionId);
    if (!session) {
      throw new Error(`Session "${sessionId}" not found.`);
    }
    const input = UpdatePhaseInputSchema.parse(rawInput);
    const timestamp = nowIso();
    const targetRoundNum = input.round ?? session.round;
    const roundExists = session.rounds.some((r) => r.number === targetRoundNum);
    const rawRounds = roundExists
      ? session.rounds.map((r) =>
          r.number === targetRoundNum
            ? PairRoundSchema.parse({
                ...r,
                phase: input.phase,
                updatedAt: timestamp,
              })
            : r,
        )
      : [
          ...session.rounds,
          PairRoundSchema.parse({
            number: targetRoundNum,
            phase: input.phase,
            label: "Latest",
            pages: [],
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

  updateProgress(
    sessionId: string,
    rawInput: UpdateProgressInput,
  ): PairSession {
    const session = this.getSession(sessionId);
    if (!session) {
      throw new Error(`Session "${sessionId}" not found.`);
    }
    const input = UpdateProgressInputSchema.parse(rawInput);
    const timestamp = nowIso();
    const entryId = input.id ?? input.pageId ?? generateId("prog");
    const status = input.status ?? "running";
    const entry: PairProgressEntry = {
      id: entryId,
      name: input.name ?? input.pageId ?? session.title,
      detail: input.detail,
      status,
      ...(input.elapsedSeconds === undefined
        ? {}
        : { elapsedSeconds: input.elapsedSeconds }),
      updatedAt: timestamp,
    };

    const existingIdx = session.progress.findIndex((p) => p.id === entryId);
    const nextProgress =
      existingIdx >= 0
        ? session.progress.map((p, i) => (i === existingIdx ? entry : p))
        : [...session.progress, entry];

    const rounds = input.pageId
      ? session.rounds.map((r) => {
          if (r.number !== session.round) return r;
          const nextPages = r.pages.map((p) =>
            p.id === input.pageId
              ? applyProgressToPage(p, input, timestamp)
              : p,
          );
          const timings = buildRoundTimestamps(nextPages, timestamp, r);
          return PairRoundSchema.parse({
            ...r,
            pages: nextPages,
            startedAt: timings.startedAt,
            completedAt: timings.completedAt,
            updatedAt: timestamp,
          });
        })
      : session.rounds;

    return this.saveSession({
      ...session,
      rounds,
      progress: nextProgress,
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
      href: `/s/${session.id}/work`,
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
    const input = ProposalActionInputSchema.parse(rawInput);
    const timestamp = nowIso();
    const nextState = mapActionToProposalState(input.action, existing.state);
    const nextPlanItFirst =
      input.planItFirst ??
      (input.action === "toggle-plan"
        ? !existing.planItFirst
        : existing.planItFirst);
    const updatedProposal: PairProposal = {
      ...existing,
      state: nextState,
      planItFirst: nextPlanItFirst,
      steps: buildUpdatedProposalSteps(existing.steps, nextState),
      updatedAt: timestamp,
    };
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
    if (session.proposals.length > 0) {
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
