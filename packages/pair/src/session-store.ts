import { randomUUID } from "node:crypto";
import path from "node:path";
import {
  NotificationItemSchema,
  SearchDocumentSchema,
  deriveLiveness,
} from "@ryansaxe/pair-protocol";
import type {
  AgentLease,
  Collection,
  NotificationItem,
  SearchDocument,
  SearchTier,
} from "@ryansaxe/pair-protocol";
import {
  PairStore,
  extractIndexableText,
  readOverlaySidecar,
} from "@ryansaxe/pair-server";
import type { PairIndexDb } from "@ryansaxe/pair-server";
import {
  PAIR_PLUGIN_ID,
  hydrateSession,
  persistPageBody,
} from "./page-persistence.ts";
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
  toCollectionPages,
  toIndexableKind,
} from "./session-helpers.ts";
import type { PlanBundleResult } from "./session-helpers.ts";
import {
  PairSessionSchema,
  StoredPairPluginStateSchema,
  stripSessionToPluginState,
} from "./session-types.ts";
import type {
  CreateAgreedInput,
  CreateProposalInput,
  CreateRoundInput,
  CreateSessionInput,
  CreateWorkItemInput,
  PairPage,
  PairProposal,
  PairSession,
  PairSessionNotification,
  ProposalActionInput,
  UpdatePhaseInput,
  UpsertPageInput,
  UpsertProposalInput,
} from "./session-types.ts";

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

  private requireSession(sessionId: string): PairSession {
    const session = this.getSession(sessionId);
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
    const { session, proposal } = this.transition(
      this.requireSession(sessionId),
      event,
    );
    if (!proposal) throw new Error(`${event.type} returned no proposal.`);
    return { session, proposal };
  }

  /** Opening a later round freezes the inputs the reviewer left on this one. */
  private previousRoundInputs(session: PairSession, nextRound: number) {
    if (nextRound <= session.round) return {};
    const { inputs } = readOverlaySidecar(this.pairStore, session.id);
    return { previousRoundSnapshotInputs: inputs };
  }

  getSession(id: string): PairSession | null {
    const safeId = assertSafeSessionId(id, "sessionId");
    const collection = this.pairStore.getCollection(safeId);
    const stored = this.pairStore.readCollectionPluginState(
      safeId,
      PAIR_PLUGIN_ID,
      (raw) => StoredPairPluginStateSchema.parse(raw),
    );
    return collection && stored
      ? hydrateSession(this.pairStore, collection, stored)
      : null;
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
    patch: { title?: string; archived?: boolean; lease?: AgentLease | null },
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
      this.requireSession(sessionId),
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
      timestamp: nowIso(),
    });
  }

  buildPlanBundle(sessionId: string): PlanBundleResult {
    return buildPlanBundle(this.requireSession(sessionId));
  }

  buildAllSearchDocuments(): SearchDocument[] {
    return this.listSessions().flatMap(buildSearchDocuments);
  }

  buildSessionNotifications(session: PairSession): NotificationItem[] {
    return session.notifications.map((n) => toNotificationItem(session, n));
  }

  listAllNotifications(): NotificationItem[] {
    return this.listSessions()
      .flatMap((session) => this.buildSessionNotifications(session))
      .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  markNotificationRead(notificationId: string): boolean {
    const session = this.listSessions().find((candidate) =>
      candidate.notifications.some((n) => n.id === notificationId),
    );
    if (!session) return false;
    this.transition(session, {
      type: "mark_notification_read",
      notificationId,
    });
    return true;
  }
}

function searchTier(session: PairSession): SearchTier {
  const liveness = deriveLiveness({
    archived: session.archived,
    lease: session.lease,
  });
  return liveness === "live" || liveness === "archived" ? liveness : "recent";
}

function joinParts(parts: readonly (string | undefined)[]): string {
  return parts
    .map((part) => part?.trim() ?? "")
    .filter((part) => part.length > 0)
    .join(" · ");
}

function buildSearchDoc(
  session: PairSession,
  doc: {
    readonly path: string;
    readonly route: string;
    readonly title: string;
    readonly subtitle: string;
    readonly body: string;
    readonly tags: readonly string[];
    readonly updatedAt: string;
  },
): SearchDocument {
  return SearchDocumentSchema.parse({
    id: `pair:${session.id}:${doc.path}`,
    providerId: "pair",
    namespace: session.namespace,
    targetId: session.id,
    title: doc.title,
    subtitle: doc.subtitle,
    body: doc.body,
    href: `/s/${session.id}/${doc.route}`,
    tier: searchTier(session),
    tags: ["pair", ...doc.tags],
    updatedAt: doc.updatedAt,
  });
}

function buildAgreedDoc(session: PairSession): SearchDocument {
  const { task, items, updatedAt } = session.agreed;
  return buildSearchDoc(session, {
    path: "agreed",
    route: "agreed",
    title: `${session.title}: Agreed`,
    subtitle: `Round ${session.round}`,
    body: joinParts([
      task?.title,
      task?.summary,
      ...items.map(({ title, detail }): string =>
        detail?.trim() ? `${title.trim()}: ${detail.trim()}` : title,
      ),
    ]),
    tags: ["agreed", session.phase],
    updatedAt,
  });
}

function buildPageDoc(session: PairSession, page: PairPage): SearchDocument {
  const text = extractIndexableText(page.content, toIndexableKind(page.kind));
  return buildSearchDoc(session, {
    path: `page:${page.id}`,
    route: `p/${page.id}`,
    title: page.title,
    subtitle: `${session.title} · Round ${session.round}`,
    body: text || page.progressNote || page.title,
    tags: ["page", session.phase, page.status],
    updatedAt: page.updatedAt,
  });
}

/** Saved drafts stay private to the reviewer, so they never reach search. */
function buildWorkDoc(session: PairSession): SearchDocument | null {
  const visible = session.proposals.filter((prop) => !prop.savedDraft);
  if (visible.length === 0) return null;
  const noun = visible.length === 1 ? "proposal" : "proposals";
  return buildSearchDoc(session, {
    path: "work",
    route: "work",
    title: `${session.title}: Work`,
    subtitle: `${visible.length} ${noun}`,
    body: joinParts(
      visible.flatMap(({ title, delivers, steps }) =>
        [title, delivers].concat(steps.map((step) => step.label)),
      ),
    ),
    tags: ["work", session.phase],
    updatedAt: session.updatedAt,
  });
}

function currentPages(session: PairSession): readonly PairPage[] {
  return session.rounds.find((r) => r.number === session.round)?.pages ?? [];
}

function buildSearchDocuments(session: PairSession): SearchDocument[] {
  const docs = currentPages(session).map((page) => buildPageDoc(session, page));
  docs.push(buildAgreedDoc(session));
  const work = buildWorkDoc(session);
  if (work) docs.push(work);
  return docs;
}

function toNotificationItem(
  session: PairSession,
  notif: PairSessionNotification,
): NotificationItem {
  return NotificationItemSchema.parse({
    ...notif,
    providerId: "pair",
    namespace: session.namespace,
    targetId: session.id,
  });
}

function indexNotification(
  indexDb: PairIndexDb,
  session: PairSession,
  notificationId: string | undefined,
): void {
  const notif = session.notifications.find((n) => n.id === notificationId);
  if (notif) indexDb.upsertNotification(toNotificationItem(session, notif));
}

function indexWork(indexDb: PairIndexDb, session: PairSession): void {
  const doc = buildWorkDoc(session);
  if (doc) indexDb.upsertDocument(doc);
  else indexDb.deleteDocument(`pair:${session.id}:work`);
}

/** Pair indexes page bodies itself, so the generic artifact doc is dropped. */
function indexPages(
  indexDb: PairIndexDb,
  session: PairSession,
  pages: readonly PairPage[],
): void {
  for (const page of pages) {
    const artifactId = page.artifactId ?? `${session.id}--${page.id}`;
    indexDb.deleteDocument(`artifact:${artifactId}`);
    indexDb.upsertDocument(buildPageDoc(session, page));
  }
}

function indexSessionScope(options: {
  readonly indexDb: PairIndexDb;
  readonly pairStore: PairStore;
  readonly session: PairSession;
  readonly scope: PairSyncScope;
  readonly collection: Collection | null;
}): void {
  const { indexDb, pairStore, session, scope, collection } = options;
  if (collection) {
    indexDb.upsertDocument(pairStore.buildCollectionSearchDocument(collection));
  }
  const pages = currentPages(session);
  switch (scope.kind) {
    case "agreed":
      indexDb.upsertDocument(buildAgreedDoc(session));
      return;
    case "page":
      indexPages(
        indexDb,
        session,
        pages.filter((page) => page.id === scope.pageId),
      );
      return;
    case "work":
      indexWork(indexDb, session);
      indexNotification(indexDb, session, scope.notificationId);
      return;
    case "full":
      indexDb.upsertDocument(buildAgreedDoc(session));
      indexPages(indexDb, session, pages);
      indexWork(indexDb, session);
      for (const { id } of session.notifications) {
        indexNotification(indexDb, session, id);
      }
      return;
    default:
  }
}
