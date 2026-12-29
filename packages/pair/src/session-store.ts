import { randomUUID } from "node:crypto";
import path from "node:path";
import type {
  AgentLease,
  Collection,
  NotificationItem,
  SearchDocument,
} from "@ryansaxe/pair-protocol";
import { PairStore, readOverlaySidecar } from "@ryansaxe/pair-server";
import type { PairIndexDb } from "@ryansaxe/pair-server";
import {
  PAIR_PLUGIN_ID,
  hydrateSession,
  persistPageBody,
} from "./page-persistence.ts";
import type { HydrateSessionOptions } from "./page-persistence.ts";
import { buildSyncedProposalsMetadata } from "./proposal-rules.ts";
import {
  assertSafeSessionId,
  createInitialPairState,
  mergeSyncScopes,
  transitionPairState,
} from "./round-state.ts";
import type {
  PairStateEvent,
  PairStateEventType,
  PairSyncScope,
} from "./round-state.ts";
import {
  buildPlanBundle,
  buildSessionSearchDocuments,
  indexNotificationIds,
  patchCollectionPagesUnseen,
  syncSessionIndexScope,
  toCollectionPages,
  toNotificationItem,
} from "./session-rules.ts";
import type { PlanBundleResult } from "./session-rules.ts";
import {
  StoredPairPluginStateSchema,
  stripSessionToPluginState,
  toSessionSummary,
} from "./session-types.ts";
import type {
  CreateAgreedInput,
  CreateProposalInput,
  CreateRoundInput,
  CreateSessionInput,
  CreateWorkItemInput,
  PairProposal,
  PairSession,
  PairSessionSummary,
  ProposalActionInput,
  StoredPairPluginState,
  UpdatePhaseInput,
  UpsertPageInput,
  UpsertProposalInput,
} from "./session-types.ts";

export type GetSessionOptions = HydrateSessionOptions;

export interface PairSessionStoreOptions {
  readonly stateDir: string;
  readonly pairStore?: PairStore;
  readonly indexDb?: PairIndexDb;
}

interface PagePersistTarget {
  readonly round: number;
  readonly pageIds?: ReadonlySet<string>;
}

interface PersistOptions {
  readonly persistPages?: PagePersistTarget;
  readonly preserveContentUpdatedAt?: boolean;
  readonly deletedPageIds?: readonly string[];
}

interface ProposalResult {
  readonly session: PairSession;
  readonly proposal: PairProposal;
  readonly changed: boolean;
}

const nowIso = (): string => new Date().toISOString();
const generateId = (prefix: string): string =>
  `${prefix}-${randomUUID().slice(0, 10)}`;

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

  private persistPages(
    session: PairSession,
    target: PagePersistTarget | undefined,
  ): PairSession {
    if (!target) return session;
    const rounds = session.rounds.map((round) =>
      round.number === target.round
        ? {
            ...round,
            pages: round.pages.map((page) =>
              !target.pageIds || target.pageIds.has(page.id)
                ? persistPageBody({
                    pairStore: this.pairStore,
                    session,
                    roundNumber: round.number,
                    page,
                  })
                : page,
            ),
          }
        : round,
    );
    return { ...session, rounds };
  }

  private upsertCollection(
    session: PairSession,
    preserveContentUpdatedAt?: boolean,
  ): Collection | null {
    const record = {
      title: session.title,
      namespace: session.namespace,
      round: session.round,
      metadata: {
        phase: session.phase,
        searchSubtitle: `round ${session.round}`,
        agreedCount: session.agreed.items.length,
        proposals: buildSyncedProposalsMetadata(session.proposals),
      },
      archived: session.archived,
      ...(session.scratch === undefined ? {} : { scratch: session.scratch }),
      ...(session.parentTargetId === undefined
        ? {}
        : { parentTargetId: session.parentTargetId }),
      lease: session.lease,
      pages: toCollectionPages(session),
    };
    if (!this.pairStore.getCollection(session.id)) {
      return this.pairStore.createCollection({
        ...record,
        id: session.id,
        providerId: PAIR_PLUGIN_ID,
      });
    }
    return this.pairStore.updateCollection(session.id, {
      ...record,
      ...(preserveContentUpdatedAt ? { preserveContentUpdatedAt } : {}),
    });
  }

  private syncSeenPages(
    session: PairSession,
    notificationIds?: readonly string[],
  ): void {
    const existing = this.pairStore.getCollection(session.id);
    const nextPages = existing
      ? patchCollectionPagesUnseen(session, existing.pages)
      : null;
    if (nextPages) {
      this.pairStore.updateCollection(session.id, {
        pages: nextPages,
        preserveContentUpdatedAt: true,
      });
    }
    if (this.indexDb) {
      indexNotificationIds(this.indexDb, session, notificationIds);
    }
  }

  private syncScope(
    session: PairSession,
    scope: PairSyncScope,
    options: PersistOptions,
  ): void {
    const { indexDb, pairStore } = this;
    if (scope.kind === "none") return;
    if (scope.kind === "lease_only") {
      pairStore.updateCollection(session.id, { lease: session.lease });
      return;
    }
    if (scope.kind === "seen_pages") {
      this.syncSeenPages(session, scope.notificationIds);
      return;
    }
    if (scope.kind === "notification") {
      if (indexDb) {
        indexNotificationIds(indexDb, session, [scope.notificationId]);
      }
      return;
    }
    const collection = this.upsertCollection(
      session,
      options.preserveContentUpdatedAt,
    );
    if (!indexDb) return;
    if (collection) {
      indexDb.upsertDocument(
        pairStore.buildCollectionSearchDocument(collection),
      );
    }
    for (const oldId of options.deletedPageIds ?? []) {
      indexDb.deleteDocument(`pair:${session.id}:page:${oldId}`);
    }
    syncSessionIndexScope(indexDb, session, scope);
  }

  private persist(
    session: PairSession,
    scope: PairSyncScope,
    options: PersistOptions = {},
  ): PairSession {
    const saved = this.persistPages(session, options.persistPages);
    this.pairStore.writeCollectionPluginState(
      saved.id,
      PAIR_PLUGIN_ID,
      stripSessionToPluginState(saved),
    );
    this.syncScope(saved, scope, options);
    return saved;
  }

  private readStoredPluginState(safeId: string): StoredPairPluginState | null {
    return this.pairStore.readCollectionPluginState(
      safeId,
      PAIR_PLUGIN_ID,
      (raw) => StoredPairPluginStateSchema.parse(raw),
    );
  }

  private requireSession(
    sessionId: string,
    options?: GetSessionOptions,
  ): PairSession {
    const session = this.getSession(sessionId, options);
    if (!session) throw new Error(`Session "${sessionId}" not found.`);
    return session;
  }

  private transition<T extends PairStateEventType>(
    session: PairSession,
    event: PairStateEvent<T>,
    options?: PersistOptions,
  ) {
    const result = transitionPairState(session, event);
    if (!result.changed) return result;
    return {
      ...result,
      session: this.persist(result.session, result.syncScope, options),
    };
  }

  private transitionProposal<T extends PairStateEventType>(
    sessionId: string,
    event: PairStateEvent<T>,
  ): ProposalResult {
    const { session, proposal, changed } = this.transition(
      this.requireSession(sessionId, { includeContent: false }),
      event,
    );
    if (!proposal) throw new Error(`${event.type} returned no proposal.`);
    return { session, proposal, changed };
  }

  readPreviousRoundInputs(
    session: PairSession,
    nextRound: number,
  ): { readonly previousRoundSnapshotInputs?: Record<string, unknown> } {
    if (nextRound <= session.round) return {};
    const { inputs } = readOverlaySidecar(this.pairStore, session.id);
    return { previousRoundSnapshotInputs: inputs };
  }

  getSession(id: string, options?: GetSessionOptions): PairSession | null {
    const safeId = assertSafeSessionId(id, "sessionId");
    const collection = this.pairStore.getCollection(safeId);
    const stored = collection ? this.readStoredPluginState(safeId) : null;
    return collection && stored
      ? hydrateSession({
          pairStore: this.pairStore,
          collection,
          stored,
          hydrate: options,
        })
      : null;
  }

  listSessionSummaries(): PairSessionSummary[] {
    return this.pairStore
      .listCollectionIdsWithPluginState(PAIR_PLUGIN_ID)
      .map((id) => this.pairStore.getCollection(id))
      .filter((col): col is Collection => col !== null)
      .map(toSessionSummary)
      .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  listSessions(): PairSession[] {
    return this.pairStore
      .listCollectionIdsWithPluginState(PAIR_PLUGIN_ID)
      .map((id) => this.getSession(id))
      .filter((s): s is PairSession => s !== null)
      .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  createSession(input: CreateSessionInput): PairSession {
    return this.createSessionWithProposals(input).session;
  }

  createSessionWithProposals(
    input: CreateSessionInput,
    proposals: readonly UpsertProposalInput[] = [],
  ): { readonly session: PairSession; readonly proposals: PairProposal[] } {
    const timestamp = nowIso();
    let session = createInitialPairState({
      id: input.id ?? generateId("ses"),
      input,
      timestamp,
    });
    const createdProposals: PairProposal[] = [];
    for (const proposal of proposals) {
      const res = transitionPairState(session, {
        type: "upsert_proposal",
        input: proposal,
        idIfCreated: generateId("prop"),
        notificationIdIfCreated: generateId("pnotif"),
        timestamp,
      });
      session = res.session;
      if (res.proposal) createdProposals.push(res.proposal);
    }
    return {
      session: this.persist(
        session,
        { kind: "full" },
        { persistPages: { round: session.round } },
      ),
      proposals: createdProposals,
    };
  }

  /**
   * Atomically applies a batch of state transitions in memory and commits
   * page bodies, plugin state, collection record, and FTS5 index once.
   */
  commitBatch(
    baseSession: PairSession,
    events: readonly PairStateEvent[],
    options?: PersistOptions,
  ): {
    readonly session: PairSession;
    readonly changed: boolean;
    readonly proposals: PairProposal[];
  } {
    let current = baseSession;
    let changed = false;
    let scope: PairSyncScope = { kind: "none" };
    const touchedProposals: PairProposal[] = [];
    for (const event of events) {
      const res = transitionPairState(current, event);
      if (res.changed) {
        current = res.session;
        changed = true;
        scope = mergeSyncScopes(scope, res.syncScope);
      }
      if (res.proposal) touchedProposals.push(res.proposal);
    }
    if (!changed) {
      return { session: current, changed: false, proposals: touchedProposals };
    }
    return {
      session: this.persist(current, scope, options),
      changed: true,
      proposals: touchedProposals,
    };
  }

  updateAgreed(sessionId: string, input: CreateAgreedInput): PairSession {
    return this.transition(
      this.requireSession(sessionId, { includeContent: false }),
      { type: "update_agreed", input, timestamp: nowIso() },
    ).session;
  }

  updateSessionMeta(
    sessionId: string,
    patch: {
      title?: string;
      archived?: boolean;
      scratch?: boolean;
      parentTargetId?: string;
      lease?: AgentLease | null;
    },
  ): PairSession {
    const col = this.pairStore.getCollection(
      assertSafeSessionId(sessionId, "sessionId"),
    );
    return this.transition(
      this.requireSession(
        sessionId,
        col ? { hydrateRound: col.round } : { includeContent: false },
      ),
      { type: "update_meta", patch, timestamp: nowIso() },
    ).session;
  }

  createRound(
    sessionId: string,
    input: CreateRoundInput,
    options?: { readonly preserveContentUpdatedAt?: boolean },
  ): PairSession {
    const current = this.requireSession(sessionId, { includeContent: false });
    const round = input.number ?? current.round + 1;
    return this.transition(
      current,
      {
        type: "create_round",
        input,
        timestamp: nowIso(),
        ...this.readPreviousRoundInputs(current, round),
      },
      { ...options, persistPages: { round } },
    ).session;
  }

  upsertPage(sessionId: string, input: UpsertPageInput): PairSession {
    const current = this.requireSession(sessionId, { includeContent: false });
    const round = input.round ?? current.round;
    return this.transition(
      current,
      {
        type: "upsert_page",
        input,
        timestamp: nowIso(),
        ...this.readPreviousRoundInputs(current, round),
      },
      { persistPages: { round, pageIds: new Set([input.id]) } },
    ).session;
  }

  replaceRoundPages(
    sessionId: string,
    input: {
      readonly round?: number;
      readonly pages: readonly UpsertPageInput[];
    },
  ): PairSession {
    const current = this.requireSession(sessionId, { includeContent: false });
    const round = input.round ?? current.round;
    const kept = new Set(input.pages.map((p) => p.id));
    const deletedPageIds =
      round === current.round
        ? (current.rounds.find((r) => r.number === round)?.pages ?? [])
            .map((p) => p.id)
            .filter((id) => !kept.has(id))
        : [];
    return this.transition(
      current,
      {
        type: "replace_round_pages",
        round,
        pages: input.pages,
        timestamp: nowIso(),
      },
      { persistPages: { round }, deletedPageIds },
    ).session;
  }

  markPagesSeen(
    sessionId: string,
    round: number,
    pages: Readonly<Record<string, number>>,
  ): { readonly session: PairSession; readonly changed: boolean } {
    const { session, changed } = this.transition(
      this.requireSession(sessionId, { includeContent: false }),
      { type: "mark_pages_seen", round, pages },
      { preserveContentUpdatedAt: true },
    );
    return { session, changed };
  }

  updatePhase(sessionId: string, input: UpdatePhaseInput): PairSession {
    const current = this.requireSession(sessionId, { includeContent: false });
    return this.transition(current, {
      type: "update_phase",
      input,
      timestamp: nowIso(),
      ...this.readPreviousRoundInputs(current, input.round ?? current.round),
    }).session;
  }

  createProposal(
    sessionId: string,
    input: CreateProposalInput,
  ): ProposalResult {
    return this.transitionProposal(sessionId, {
      type: "create_proposal",
      input,
      id: input.id ?? generateId("prop"),
      notificationId: generateId("pnotif"),
      timestamp: nowIso(),
    });
  }

  upsertProposal(
    sessionId: string,
    input: UpsertProposalInput,
  ): ProposalResult {
    return this.transitionProposal(sessionId, {
      type: "upsert_proposal",
      input,
      idIfCreated: generateId("prop"),
      notificationIdIfCreated: generateId("pnotif"),
      timestamp: nowIso(),
    });
  }

  createWorkItem(
    sessionId: string,
    input: CreateWorkItemInput,
  ): ProposalResult {
    return this.transitionProposal(sessionId, {
      type: "create_work_item",
      input,
      id: input.id ?? generateId("work"),
      timestamp: nowIso(),
    });
  }

  deleteSavedWorkItem(sessionId: string, proposalId: string): PairSession {
    return this.transition(
      this.requireSession(sessionId, { includeContent: false }),
      { type: "delete_saved_work_item", proposalId, timestamp: nowIso() },
    ).session;
  }

  applyProposalAction(
    sessionId: string,
    proposalId: string,
    input: ProposalActionInput,
  ): ProposalResult {
    return this.transitionProposal(sessionId, {
      type: "apply_proposal_action",
      proposalId,
      input,
      notificationId: generateId("pnotif"),
      timestamp: nowIso(),
    });
  }

  buildPlanBundle(sessionId: string): PlanBundleResult {
    const safeId = assertSafeSessionId(sessionId, "sessionId");
    const col = this.pairStore.getCollection(safeId);
    return buildPlanBundle(
      this.requireSession(
        safeId,
        col ? { hydrateRound: col.round } : undefined,
      ),
    );
  }

  buildAllSearchDocuments(): SearchDocument[] {
    const docs: SearchDocument[] = [];
    for (const id of this.pairStore.listCollectionIdsWithPluginState(
      PAIR_PLUGIN_ID,
    )) {
      const col = this.pairStore.getCollection(id);
      if (!col) continue;
      const session = this.getSession(id, { hydrateRound: col.round });
      if (session) docs.push(...buildSessionSearchDocuments(session));
    }
    return docs;
  }

  listAllNotifications(): NotificationItem[] {
    const items: NotificationItem[] = [];
    for (const id of this.pairStore.listCollectionIdsWithPluginState(
      PAIR_PLUGIN_ID,
    )) {
      const stored = this.readStoredPluginState(id);
      if (!stored?.notifications.length) continue;
      const col = this.pairStore.getCollection(id);
      if (!col) continue;
      for (const notif of stored.notifications) {
        items.push(toNotificationItem(col, notif));
      }
    }
    return items.toSorted((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  markNotificationRead(notificationId: string): boolean {
    for (const id of this.pairStore.listCollectionIdsWithPluginState(
      PAIR_PLUGIN_ID,
    )) {
      const stored = this.readStoredPluginState(id);
      if (!stored?.notifications.some((n) => n.id === notificationId)) continue;
      const session = this.getSession(id, { includeContent: false });
      if (!session) return false;
      this.transition(session, {
        type: "mark_notification_read",
        notificationId,
      });
      return true;
    }
    return false;
  }
}
