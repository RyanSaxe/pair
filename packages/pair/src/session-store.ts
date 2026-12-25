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
import { buildSyncedProposalsMetadata } from "./proposal-helpers.ts";
import {
  assertSafeSessionId,
  createInitialPairState,
  transitionPairState,
} from "./round-state.ts";
import type {
  PairStateEvent,
  PairStateEventType,
  PairSyncScope,
} from "./round-state.ts";
import {
  buildPlanBundle,
  patchCollectionPagesUnseen,
  toCollectionPages,
} from "./session-helpers.ts";
import type { PlanBundleResult } from "./session-helpers.ts";
import {
  buildSearchDocuments,
  indexNotification,
  indexSessionScope,
  toNotificationItem,
} from "./session-index.ts";
import {
  PairSessionSchema,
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
  readonly pageId?: string;
}

interface PersistOptions {
  readonly persistPages?: PagePersistTarget;
  readonly preserveContentUpdatedAt?: boolean;
}

interface ProposalResult {
  readonly session: PairSession;
  readonly proposal: PairProposal;
  readonly changed: boolean;
}

function nowIso(): string {
  return new Date().toISOString();
}

function generateId(prefix: string): string {
  return `${prefix}-${randomUUID().slice(0, 10)}`;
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

  private persistPages(
    session: PairSession,
    target: PagePersistTarget | undefined,
  ): PairSession {
    if (!target) return session;
    const rounds = session.rounds.map((round) => {
      if (round.number !== target.round) return round;
      const pages = round.pages.map((page) =>
        target.pageId === undefined || target.pageId === page.id
          ? persistPageBody({
              pairStore: this.pairStore,
              session,
              roundNumber: round.number,
              page,
            })
          : page,
      );
      return { ...round, pages };
    });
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
    if (this.indexDb && notificationIds) {
      for (const id of notificationIds) {
        indexNotification(this.indexDb, session, id);
      }
    }
  }

  private syncScope(
    session: PairSession,
    scope: PairSyncScope,
    preserveContentUpdatedAt?: boolean,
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
      if (indexDb) indexNotification(indexDb, session, scope.notificationId);
      return;
    }
    const collection = this.upsertCollection(session, preserveContentUpdatedAt);
    if (indexDb) {
      indexSessionScope({ indexDb, pairStore, session, scope, collection });
    }
  }

  private persist(
    session: PairSession,
    scope: PairSyncScope,
    options: PersistOptions = {},
  ): PairSession {
    const saved = PairSessionSchema.parse(
      this.persistPages(session, options.persistPages),
    );
    this.pairStore.writeCollectionPluginState(
      saved.id,
      PAIR_PLUGIN_ID,
      stripSessionToPluginState(saved),
    );
    this.syncScope(saved, scope, options.preserveContentUpdatedAt);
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

  /** Opening a later round freezes the inputs the reviewer left on this one. */
  private previousRoundInputs(session: PairSession, nextRound: number) {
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
      .filter((session): session is PairSession => session !== null)
      .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  createSession(input: CreateSessionInput): PairSession {
    const session = createInitialPairState({
      id: input.id ?? generateId("ses"),
      input,
      timestamp: nowIso(),
    });
    return this.persist(
      session,
      { kind: "full" },
      { persistPages: { round: session.round } },
    );
  }

  updateAgreed(sessionId: string, input: CreateAgreedInput): PairSession {
    return this.transition(this.requireSession(sessionId), {
      type: "update_agreed",
      input,
      timestamp: nowIso(),
    }).session;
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
    return this.transition(this.requireSession(sessionId), {
      type: "update_meta",
      patch,
      timestamp: nowIso(),
    }).session;
  }

  createRound(
    sessionId: string,
    input: CreateRoundInput,
    options?: { readonly preserveContentUpdatedAt?: boolean },
  ): PairSession {
    const current = this.requireSession(sessionId);
    const round = input.number ?? current.round + 1;
    return this.transition(
      current,
      {
        type: "create_round",
        input,
        timestamp: nowIso(),
        ...this.previousRoundInputs(current, round),
      },
      { ...options, persistPages: { round } },
    ).session;
  }

  upsertPage(sessionId: string, input: UpsertPageInput): PairSession {
    const current = this.requireSession(sessionId);
    const round = input.round ?? current.round;
    return this.transition(
      current,
      {
        type: "upsert_page",
        input,
        timestamp: nowIso(),
        ...this.previousRoundInputs(current, round),
      },
      { persistPages: { round, pageId: input.id } },
    ).session;
  }

  replaceRoundPages(
    sessionId: string,
    input: {
      readonly round?: number;
      readonly pages: readonly UpsertPageInput[];
    },
  ): PairSession {
    const current = this.requireSession(sessionId);
    const round = input.round ?? current.round;
    const prevIds = new Set(
      (current.rounds.find((r) => r.number === round)?.pages ?? []).map(
        (p) => p.id,
      ),
    );
    const next = this.transition(
      current,
      {
        type: "replace_round_pages",
        round,
        pages: input.pages,
        timestamp: nowIso(),
      },
      { persistPages: { round } },
    ).session;
    if (this.indexDb && round === next.round) {
      const kept = new Set(input.pages.map((p) => p.id));
      for (const oldId of prevIds) {
        if (!kept.has(oldId)) {
          this.indexDb.deleteDocument(`pair:${sessionId}:page:${oldId}`);
        }
      }
    }
    return next;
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
    const current = this.requireSession(sessionId);
    return this.transition(current, {
      type: "update_phase",
      input,
      timestamp: nowIso(),
      ...this.previousRoundInputs(current, input.round ?? current.round),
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
    return this.transition(this.requireSession(sessionId), {
      type: "delete_saved_work_item",
      proposalId,
      timestamp: nowIso(),
    }).session;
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
    return buildPlanBundle(this.requireSession(sessionId));
  }

  buildAllSearchDocuments(): SearchDocument[] {
    const docs: SearchDocument[] = [];
    for (const id of this.pairStore.listCollectionIdsWithPluginState(
      PAIR_PLUGIN_ID,
    )) {
      const collection = this.pairStore.getCollection(id);
      if (!collection) continue;
      const session = this.getSession(id, { hydrateRound: collection.round });
      if (session) docs.push(...buildSearchDocuments(session));
    }
    return docs;
  }

  buildSessionNotifications(session: PairSession): NotificationItem[] {
    return session.notifications.map((n) => toNotificationItem(session, n));
  }

  listAllNotifications(): NotificationItem[] {
    const items: NotificationItem[] = [];
    for (const id of this.pairStore.listCollectionIdsWithPluginState(
      PAIR_PLUGIN_ID,
    )) {
      const stored = this.readStoredPluginState(id);
      if (!stored || stored.notifications.length === 0) continue;
      const collection = this.pairStore.getCollection(id);
      if (!collection) continue;
      for (const notif of stored.notifications) {
        items.push(toNotificationItem(collection, notif));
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
