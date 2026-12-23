import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import {
  NotificationItemSchema,
  deriveLiveness,
} from "@ryansaxe/pair-protocol";
import type {
  AgentLease,
  Artifact,
  ArtifactKind,
  LivenessState,
  NotificationItem,
  SearchDocument,
} from "@ryansaxe/pair-protocol";
import { PairStore, readOverlaySidecar } from "@ryansaxe/pair-server";
import type { PairIndexDb, RevisionReadResult } from "@ryansaxe/pair-server";
import {
  ReviewerProposalError,
  buildSyncedProposalsMetadata,
} from "./proposal-helpers.ts";
import {
  StoredPairPluginStateSchema,
  assertSafeSessionId,
  createInitialPairState,
  stripSessionToPluginState,
  transitionPairState,
} from "./round-state.ts";
import type {
  PairStateEvent,
  PairSyncScope,
  StoredPairPagePointer,
  StoredPairPluginState,
} from "./round-state.ts";
import {
  buildAgreedSearchDoc,
  buildOfflineHandoffPrompt,
  buildPageSearchDoc,
  buildPlanHandoffPrompt,
  buildWorkSearchDoc,
  countOpenDecisions,
  countRoundOpenDecisions,
  livenessToSearchTier,
  renderAgreedStaticHtml,
  toCollectionPages,
} from "./session-helpers.ts";
import { PairSessionSchema } from "./session-types.ts";
import type {
  CreateAgreedInput,
  CreateProposalInput,
  CreateRoundInput,
  CreateSessionInput,
  CreateWorkItemInput,
  PairPage,
  PairProposal,
  PairRound,
  PairSession,
  PairSessionNotification,
  ProposalActionInput,
  UpdatePhaseInput,
  UpsertPageInput,
  UpsertProposalInput,
} from "./session-types.ts";
import { PlanBundleSchema } from "./workflow.ts";
import type { PlanBundle, SessionPhase } from "./workflow.ts";

export {
  ReviewerProposalError,
  assertSafeSessionId,
  buildOfflineHandoffPrompt,
  buildPlanHandoffPrompt,
  countOpenDecisions,
  countRoundOpenDecisions,
  renderAgreedStaticHtml,
};

const PAIR_PLUGIN_ID = "pair";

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

type PagePersistTarget =
  | "none"
  | "all"
  | { readonly roundNumber: number; readonly pageIds?: ReadonlySet<string> };

function nowIso(): string {
  return new Date().toISOString();
}

function generateId(prefix: string): string {
  return `${prefix}-${randomUUID().slice(0, 10)}`;
}

function isEnoent(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "ENOENT"
  );
}

function readJsonIfExists(filePath: string): unknown {
  try {
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch (error) {
    if (isEnoent(error)) return null;
    throw error;
  }
}

function toBackingKind(kind: ArtifactKind): "html" | "tsx" {
  return kind === "tsx" ? "tsx" : "html";
}

function sameOptionalJson(left: unknown, right: unknown): boolean {
  if (left === undefined && right === undefined) return true;
  if (left === undefined || right === undefined) return false;
  return JSON.stringify(left) === JSON.stringify(right);
}

function revisionMatchesPage(
  read: RevisionReadResult,
  page: PairPage,
  backingKind: "html" | "tsx",
): boolean {
  return (
    read.content === page.content &&
    read.title === page.title &&
    read.revision.kind === backingKind &&
    sameOptionalJson(read.hasData ? read.data : undefined, page.data)
  );
}

function shouldPersistPageBody(page: PairPage): boolean {
  return (
    page.status === "published" ||
    page.content.trim().length > 0 ||
    page.data !== undefined
  );
}

function findMatchingMigrationRevision(options: {
  readonly pairStore: PairStore;
  readonly artifact: Artifact;
  readonly page: PairPage;
  readonly roundNumber: number;
}): number | null {
  const { pairStore, artifact, page, roundNumber } = options;
  const backingKind = toBackingKind(page.kind);
  let fallback: number | null = null;
  for (let i = artifact.revisions.length - 1; i >= 0; i -= 1) {
    const revMeta = artifact.revisions[i];
    if (!revMeta) continue;
    const read = pairStore.readRevision(artifact.id, revMeta.number);
    if (!read) continue;
    if (
      read.content !== page.content ||
      read.revision.kind !== backingKind ||
      !sameOptionalJson(read.hasData ? read.data : undefined, page.data)
    ) {
      continue;
    }
    if (revMeta.round === roundNumber) return revMeta.number;
    if (fallback === null) fallback = revMeta.number;
  }
  return fallback;
}

function findExistingRevisionForPage(options: {
  readonly pairStore: PairStore;
  readonly artifact: Artifact;
  readonly page: PairPage;
  readonly roundNumber: number;
  readonly backingKind: "html" | "tsx";
  readonly matchHistory?: boolean;
}): number | null {
  const { pairStore, artifact, page, roundNumber, backingKind, matchHistory } =
    options;
  if (matchHistory) {
    return findMatchingMigrationRevision({
      pairStore,
      artifact,
      page,
      roundNumber,
    });
  }
  const latest = pairStore.readRevision(artifact.id, artifact.currentRevision);
  return latest && revisionMatchesPage(latest, page, backingKind)
    ? latest.revision.number
    : null;
}

function persistPageBody(options: {
  readonly pairStore: PairStore;
  readonly session: PairSession;
  readonly roundNumber: number;
  readonly page: PairPage;
  readonly matchHistory?: boolean;
}): PairPage {
  const { pairStore, session, roundNumber, page, matchHistory } = options;
  if (!shouldPersistPageBody(page)) return page;

  const targetId = page.artifactId ?? `${session.id}--${page.id}`;
  const backingKind = toBackingKind(page.kind);
  const existing = pairStore.getArtifact(targetId);

  if (existing) {
    const reused = findExistingRevisionForPage({
      pairStore,
      artifact: existing,
      page,
      roundNumber,
      backingKind,
      matchHistory,
    });
    if (reused !== null) {
      return { ...page, artifactId: existing.id, revision: reused };
    }
    const updated = pairStore.addRevision(existing.id, {
      title: page.title,
      kind: backingKind,
      content: page.content,
      ...(page.data === undefined ? {} : { data: page.data }),
      round: roundNumber,
    });
    return {
      ...page,
      artifactId: existing.id,
      revision: updated ? updated.currentRevision : existing.currentRevision,
    };
  }

  const created = pairStore.createArtifact({
    id: targetId,
    title: page.title,
    kind: backingKind,
    content: page.content,
    ...(page.data === undefined ? {} : { data: page.data }),
    round: roundNumber,
    providerId: PAIR_PLUGIN_ID,
    namespace: session.namespace,
    lease: session.lease,
  });
  return {
    ...page,
    artifactId: created.id,
    revision: created.currentRevision,
  };
}

function hydratePagePointer(
  pairStore: PairStore,
  pointer: StoredPairPagePointer,
): PairPage {
  let content = "";
  let data: unknown;
  if (pointer.artifactId) {
    let read: RevisionReadResult | null = null;
    if (pointer.revision !== undefined) {
      read = pairStore.readRevision(pointer.artifactId, pointer.revision);
    } else if (pointer.status === "published") {
      read = pairStore.readRevision(pointer.artifactId);
    }
    if (read) {
      content = read.content;
      if (read.hasData) data = read.data;
    }
  }
  return {
    ...pointer,
    content,
    ...(data === undefined ? {} : { data }),
  };
}

function hydratePluginState(
  pairStore: PairStore,
  stored: StoredPairPluginState,
): PairSession {
  const rounds: PairRound[] = [];
  for (const round of stored.rounds) {
    const pages: PairPage[] = [];
    for (const pointer of round.pages) {
      pages.push(hydratePagePointer(pairStore, pointer));
    }
    rounds.push({ ...round, pages });
  }
  return PairSessionSchema.parse({ ...stored, rounds });
}

function toNotificationItem(
  session: PairSession,
  notif: PairSessionNotification,
): NotificationItem {
  return NotificationItemSchema.parse({
    id: notif.id,
    providerId: PAIR_PLUGIN_ID,
    namespace: session.namespace,
    targetId: session.id,
    title: notif.title,
    summary: notif.summary,
    category: notif.category,
    href: notif.href,
    fallbackHref: notif.fallbackHref,
    unread: notif.unread,
    createdAt: notif.createdAt,
  });
}

function buildSyncedCollectionMetadata(
  session: PairSession,
): Record<string, unknown> {
  return {
    phase: session.phase,
    searchSubtitle: `round ${session.round}`,
    agreedCount: session.agreed.items.length,
    proposals: buildSyncedProposalsMetadata(session.proposals),
  };
}

export class PairSessionStore {
  readonly stateDir: string;
  private pairStore: PairStore;
  private indexDb: PairIndexDb | null;

  constructor(options: PairSessionStoreOptions) {
    this.stateDir = path.resolve(options.stateDir);
    this.pairStore = options.pairStore ?? new PairStore(this.stateDir);
    this.indexDb = options.indexDb ?? null;
  }

  attachServerStores(options: {
    readonly pairStore?: PairStore;
    readonly indexDb?: PairIndexDb;
  }): void {
    if (options.pairStore) this.pairStore = options.pairStore;
    if (options.indexDb) this.indexDb = options.indexDb;
  }

  private legacySessionsRoot(): string {
    return path.join(this.stateDir, "pair-sessions");
  }

  private legacySessionPath(id: string): string {
    const safeId = assertSafeSessionId(id, "sessionId");
    return path.join(this.legacySessionsRoot(), safeId, "session.json");
  }

  private persistSessionPages(
    session: PairSession,
    target: PagePersistTarget,
    matchHistory = false,
  ): PairSession {
    if (target === "none") return session;
    const rounds: PairRound[] = [];
    for (const round of session.rounds) {
      const shouldSyncRound =
        target === "all" || round.number === target.roundNumber;
      if (!shouldSyncRound) {
        rounds.push(round);
        continue;
      }
      const pages: PairPage[] = [];
      for (const page of round.pages) {
        const shouldSyncPage =
          target === "all" ||
          target.pageIds === undefined ||
          target.pageIds.has(page.id);
        pages.push(
          shouldSyncPage
            ? persistPageBody({
                pairStore: this.pairStore,
                session,
                roundNumber: round.number,
                page,
                matchHistory,
              })
            : page,
        );
      }
      rounds.push({ ...round, pages });
    }
    return { ...session, rounds };
  }

  private upsertCollectionRecord(
    session: PairSession,
    options?: { readonly preserveContentUpdatedAt?: boolean },
  ) {
    const pages = toCollectionPages(session);
    const metadata = buildSyncedCollectionMetadata(session);
    const existing = this.pairStore.getCollection(session.id);
    if (existing) {
      return this.pairStore.updateCollection(session.id, {
        title: session.title,
        namespace: session.namespace,
        round: session.round,
        metadata,
        archived: session.archived,
        lease: session.lease,
        pages,
        ...(options?.preserveContentUpdatedAt
          ? { preserveContentUpdatedAt: true }
          : {}),
      });
    }
    return this.pairStore.createCollection({
      id: session.id,
      title: session.title,
      providerId: PAIR_PLUGIN_ID,
      namespace: session.namespace,
      round: session.round,
      metadata,
      archived: session.archived,
      lease: session.lease,
      pages,
    });
  }

  private syncWorkDocument(
    session: PairSession,
    notificationId?: string,
  ): void {
    const indexDb = this.indexDb;
    if (!indexDb) return;
    const tier = livenessToSearchTier(this.getSessionLiveness(session));
    if (session.proposals.some((prop) => !prop.savedDraft)) {
      indexDb.upsertDocument(buildWorkSearchDoc(session, tier));
    } else {
      indexDb.deleteDocument(`pair:${session.id}:work`);
    }
    if (notificationId) {
      const notif = session.notifications.find((n) => n.id === notificationId);
      if (notif) indexDb.upsertNotification(toNotificationItem(session, notif));
    }
  }

  private syncSinglePageDocument(session: PairSession, pageId: string): void {
    const indexDb = this.indexDb;
    if (!indexDb) return;
    const currentRound = session.rounds.find((r) => r.number === session.round);
    const page = currentRound?.pages.find((p) => p.id === pageId);
    if (!page) return;
    const artifactId = page.artifactId ?? `${session.id}--${page.id}`;
    indexDb.deleteDocument(`artifact:${artifactId}`);
    const tier = livenessToSearchTier(this.getSessionLiveness(session));
    indexDb.upsertDocument(buildPageSearchDoc({ session, page, tier }));
  }

  private syncFullIndex(
    session: PairSession,
    syncedCollection: ReturnType<PairStore["getCollection"]>,
  ): void {
    const indexDb = this.indexDb;
    if (!indexDb) return;
    if (syncedCollection) {
      for (const page of syncedCollection.pages) {
        indexDb.deleteDocument(`artifact:${page.artifactId}`);
      }
    }
    for (const doc of this.buildSessionSearchDocuments(session)) {
      indexDb.upsertDocument(doc);
    }
    if (!session.proposals.some((prop) => !prop.savedDraft)) {
      indexDb.deleteDocument(`pair:${session.id}:work`);
    }
    for (const notif of this.buildSessionNotifications(session)) {
      indexDb.upsertNotification(notif);
    }
  }

  private syncIndexedDocuments(
    session: PairSession,
    scope: PairSyncScope,
    syncedCollection: ReturnType<PairStore["getCollection"]>,
  ): void {
    const indexDb = this.indexDb;
    if (!indexDb) return;
    if (syncedCollection) {
      indexDb.upsertDocument(
        this.pairStore.buildCollectionSearchDocument(syncedCollection),
      );
    }
    if (scope.kind === "collection") return;
    if (scope.kind === "agreed") {
      const tier = livenessToSearchTier(this.getSessionLiveness(session));
      indexDb.upsertDocument(buildAgreedSearchDoc(session, tier));
      return;
    }
    if (scope.kind === "page") {
      this.syncSinglePageDocument(session, scope.pageId);
      return;
    }
    if (scope.kind === "work") {
      this.syncWorkDocument(session, scope.notificationId);
      return;
    }
    this.syncFullIndex(session, syncedCollection);
  }

  private syncScopeToServer(
    session: PairSession,
    scope: PairSyncScope,
    options?: { readonly preserveContentUpdatedAt?: boolean },
  ): void {
    if (scope.kind === "none") return;
    if (scope.kind === "lease_only") {
      this.pairStore.updateCollection(session.id, { lease: session.lease });
      return;
    }
    if (scope.kind === "notification") {
      const notif = session.notifications.find(
        (n) => n.id === scope.notificationId,
      );
      if (notif && this.indexDb) {
        this.indexDb.upsertNotification(toNotificationItem(session, notif));
      }
      return;
    }
    const syncedCollection = this.upsertCollectionRecord(session, options);
    this.syncIndexedDocuments(session, scope, syncedCollection);
  }

  private persistSession(options: {
    readonly session: PairSession;
    readonly syncScope: PairSyncScope;
    readonly persistPages?: PagePersistTarget;
    readonly preserveContentUpdatedAt?: boolean;
  }): PairSession {
    const withPointers = this.persistSessionPages(
      options.session,
      options.persistPages ?? "none",
    );
    const validated = PairSessionSchema.parse(withPointers);
    this.pairStore.writeCollectionPluginState(
      validated.id,
      PAIR_PLUGIN_ID,
      stripSessionToPluginState(validated),
    );
    this.syncScopeToServer(validated, options.syncScope, {
      preserveContentUpdatedAt: options.preserveContentUpdatedAt,
    });
    return validated;
  }

  private mergeServerLease(session: PairSession): PairSession {
    const collection = this.pairStore.getCollection(session.id);
    if (!collection?.lease) return session;
    const serverExpiry = Date.parse(collection.lease.expiresAt);
    const localExpiry = session.lease ? Date.parse(session.lease.expiresAt) : 0;
    if (serverExpiry > localExpiry) {
      return { ...session, lease: collection.lease };
    }
    return session;
  }

  private readPreviousRoundInputs(
    session: PairSession,
    nextRoundNum: number,
  ): Record<string, unknown> | undefined {
    if (nextRoundNum <= session.round) return undefined;
    return readOverlaySidecar(this.pairStore, session.id).inputs;
  }

  private migrateLegacySession(safeId: string): PairSession | null {
    const raw = readJsonIfExists(this.legacySessionPath(safeId));
    if (raw === null) return null;
    const parsed = PairSessionSchema.parse(raw);
    const ordered = {
      ...parsed,
      rounds: [...parsed.rounds].toSorted((a, b) => a.number - b.number),
    };
    const migrated = PairSessionSchema.parse(
      this.persistSessionPages(ordered, "all", true),
    );
    this.pairStore.writeCollectionPluginState(
      migrated.id,
      PAIR_PLUGIN_ID,
      stripSessionToPluginState(migrated),
    );
    if (!this.pairStore.getCollection(migrated.id)) {
      this.upsertCollectionRecord(migrated);
    }
    return this.mergeServerLease(migrated);
  }

  private listLegacySessionIds(): string[] {
    try {
      const root = this.legacySessionsRoot();
      return readdirSync(root, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
        .filter((id) => existsSync(path.join(root, id, "session.json")));
    } catch (error) {
      if (isEnoent(error)) return [];
      throw error;
    }
  }

  private requireSession(sessionId: string): PairSession {
    const session = this.getSession(sessionId);
    if (!session) throw new Error(`Session "${sessionId}" not found.`);
    return session;
  }

  private applyTransition(
    sessionId: string,
    event: PairStateEvent,
    persistPages: PagePersistTarget = "none",
  ): {
    readonly session: PairSession;
    readonly changed: boolean;
    readonly proposal?: PairProposal;
  } {
    const current = this.requireSession(sessionId);
    const result = transitionPairState(current, event);
    if (!result.changed) {
      return { session: result.session, changed: false };
    }
    const saved = this.persistSession({
      session: result.session,
      syncScope: result.syncScope,
      persistPages,
    });
    return {
      session: saved,
      changed: true,
      ...(result.proposal ? { proposal: result.proposal } : {}),
    };
  }

  syncSessionToServer(session: PairSession): void {
    this.syncScopeToServer(session, { kind: "full" });
  }

  getSession(id: string): PairSession | null {
    const safeId = assertSafeSessionId(id, "sessionId");
    const stored = this.pairStore.readCollectionPluginState(
      safeId,
      PAIR_PLUGIN_ID,
      (raw) => StoredPairPluginStateSchema.parse(raw),
    );
    if (stored !== null) {
      return this.mergeServerLease(hydratePluginState(this.pairStore, stored));
    }
    return this.migrateLegacySession(safeId);
  }

  listSessions(): PairSession[] {
    const ids = new Set<string>(
      this.pairStore.listCollectionIdsWithPluginState(PAIR_PLUGIN_ID),
    );
    for (const legacyId of this.listLegacySessionIds()) {
      ids.add(legacyId);
    }
    const sessions: PairSession[] = [];
    for (const id of ids) {
      const session = this.getSession(id);
      if (session) sessions.push(session);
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
    const id = assertSafeSessionId(
      rawInput.id ?? generateId("ses"),
      "sessionId",
    );
    const initial = createInitialPairState({
      id,
      input: rawInput,
      timestamp: nowIso(),
    });
    return this.persistSession({
      session: initial,
      syncScope: { kind: "full" },
      persistPages: "all",
    });
  }

  updateAgreed(sessionId: string, rawInput: CreateAgreedInput): PairSession {
    return this.applyTransition(sessionId, {
      type: "update_agreed",
      input: rawInput,
      timestamp: nowIso(),
    }).session;
  }

  updateSessionMeta(
    sessionId: string,
    patch: { title?: string; archived?: boolean; lease?: AgentLease | null },
  ): PairSession {
    return this.applyTransition(sessionId, {
      type: "update_meta",
      patch,
      timestamp: nowIso(),
    }).session;
  }

  createRound(
    sessionId: string,
    rawInput: CreateRoundInput,
    options?: { readonly preserveContentUpdatedAt?: boolean },
  ): PairSession {
    const current = this.requireSession(sessionId);
    const nextNum = rawInput.number ?? current.round + 1;
    const previousRoundSnapshotInputs = this.readPreviousRoundInputs(
      current,
      nextNum,
    );
    const result = transitionPairState(current, {
      type: "create_round",
      input: rawInput,
      timestamp: nowIso(),
      ...(previousRoundSnapshotInputs === undefined
        ? {}
        : { previousRoundSnapshotInputs }),
    });
    return this.persistSession({
      session: result.session,
      syncScope: result.syncScope,
      persistPages: { roundNumber: nextNum },
      preserveContentUpdatedAt: options?.preserveContentUpdatedAt,
    });
  }

  upsertPage(sessionId: string, rawInput: UpsertPageInput): PairSession {
    const current = this.requireSession(sessionId);
    const targetRoundNum = rawInput.round ?? current.round;
    const previousRoundSnapshotInputs = this.readPreviousRoundInputs(
      current,
      targetRoundNum,
    );
    const result = transitionPairState(current, {
      type: "upsert_page",
      input: rawInput,
      timestamp: nowIso(),
      ...(previousRoundSnapshotInputs === undefined
        ? {}
        : { previousRoundSnapshotInputs }),
    });
    return this.persistSession({
      session: result.session,
      syncScope: result.syncScope,
      persistPages: {
        roundNumber: targetRoundNum,
        pageIds: new Set([rawInput.id]),
      },
    });
  }

  markPagesSeen(
    sessionId: string,
    round: number,
    pageIds: readonly string[],
  ): { readonly session: PairSession; readonly changed: boolean } {
    const result = this.applyTransition(sessionId, {
      type: "mark_pages_seen",
      round,
      pageIds,
    });
    return { session: result.session, changed: result.changed };
  }

  updatePhase(sessionId: string, rawInput: UpdatePhaseInput): PairSession {
    const current = this.requireSession(sessionId);
    const targetRoundNum = rawInput.round ?? current.round;
    const previousRoundSnapshotInputs = this.readPreviousRoundInputs(
      current,
      targetRoundNum,
    );
    const result = transitionPairState(current, {
      type: "update_phase",
      input: rawInput,
      timestamp: nowIso(),
      ...(previousRoundSnapshotInputs === undefined
        ? {}
        : { previousRoundSnapshotInputs }),
    });
    return this.persistSession({
      session: result.session,
      syncScope: result.syncScope,
    });
  }

  createProposal(
    sessionId: string,
    rawInput: CreateProposalInput,
  ): { readonly session: PairSession; readonly proposal: PairProposal } {
    const id = rawInput.id ?? generateId("prop");
    const result = this.applyTransition(sessionId, {
      type: "create_proposal",
      input: rawInput,
      id,
      notificationId: generateId("pnotif"),
      timestamp: nowIso(),
    });
    if (!result.proposal) {
      throw new Error(`Proposal "${id}" was not created.`);
    }
    return { session: result.session, proposal: result.proposal };
  }

  upsertProposal(
    sessionId: string,
    rawInput: UpsertProposalInput,
  ): { readonly session: PairSession; readonly proposal: PairProposal } {
    const result = this.applyTransition(sessionId, {
      type: "upsert_proposal",
      input: rawInput,
      idIfCreated: generateId("prop"),
      notificationIdIfCreated: generateId("pnotif"),
      timestamp: nowIso(),
    });
    if (!result.proposal) {
      throw new Error(`Proposal upsert did not return a proposal.`);
    }
    return { session: result.session, proposal: result.proposal };
  }

  createWorkItem(
    sessionId: string,
    rawInput: CreateWorkItemInput,
  ): { readonly session: PairSession; readonly proposal: PairProposal } {
    const id = rawInput.id ?? generateId("work");
    const result = this.applyTransition(sessionId, {
      type: "create_work_item",
      input: rawInput,
      id,
      timestamp: nowIso(),
    });
    if (!result.proposal) {
      throw new Error(`Work item "${id}" was not created.`);
    }
    return { session: result.session, proposal: result.proposal };
  }

  deleteSavedWorkItem(sessionId: string, proposalId: string): PairSession {
    return this.applyTransition(sessionId, {
      type: "delete_saved_work_item",
      proposalId,
      timestamp: nowIso(),
    }).session;
  }

  applyProposalAction(
    sessionId: string,
    proposalId: string,
    rawInput: ProposalActionInput,
  ): { readonly session: PairSession; readonly proposal: PairProposal } {
    const result = this.applyTransition(sessionId, {
      type: "apply_proposal_action",
      proposalId,
      input: rawInput,
      timestamp: nowIso(),
    });
    if (!result.proposal) {
      throw new Error(`Proposal "${proposalId}" action did not return item.`);
    }
    return { session: result.session, proposal: result.proposal };
  }

  buildPlanBundle(sessionId: string): PlanBundleResult {
    const session = this.requireSession(sessionId);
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
    const bundle = PlanBundleSchema.parse({
      collectionId: session.id,
      title: session.title,
      round: session.round,
      agreedHtml: renderAgreedStaticHtml(session.agreed),
      pages: publishedPages.map((p) => ({
        id: p.id,
        title: p.title,
        kind: p.kind,
        content: p.content,
      })),
      openDecisionCount: 0,
      generatedAt: nowIso(),
    });
    return { bundle, handoffPrompt: buildPlanHandoffPrompt(session, bundle) };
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
    return session.notifications.map((n) => toNotificationItem(session, n));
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
        this.applyTransition(session.id, {
          type: "mark_notification_read",
          notificationId,
        });
        return true;
      }
    }
    return false;
  }
}
