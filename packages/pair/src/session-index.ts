import {
  NotificationItemSchema,
  SearchDocumentSchema,
  deriveLiveness,
} from "@ryansaxe/pair-protocol";
import type {
  Collection,
  NotificationItem,
  SearchDocument,
  SearchTier,
} from "@ryansaxe/pair-protocol";
import { extractIndexableText } from "@ryansaxe/pair-server";
import type { PairIndexDb, PairStore } from "@ryansaxe/pair-server";
import type { PairSyncScope } from "./round-state.ts";
import { toIndexableKind } from "./session-helpers.ts";
import type {
  PairPage,
  PairSession,
  PairSessionNotification,
} from "./session-types.ts";

function searchTier(session: PairSession): SearchTier {
  const liveness = deriveLiveness({
    archived: session.archived,
    scratch: session.scratch,
    lease: session.lease,
  });
  if (liveness === "live") return session.scratch ? "recent" : "live";
  return liveness === "archived" ? "archived" : "recent";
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

export function buildSearchDocuments(session: PairSession): SearchDocument[] {
  const docs = currentPages(session).map((page) => buildPageDoc(session, page));
  docs.push(buildAgreedDoc(session));
  const work = buildWorkDoc(session);
  if (work) docs.push(work);
  return docs;
}

export function toNotificationItem(
  target: { readonly id: string; readonly namespace?: string },
  notif: PairSessionNotification,
): NotificationItem {
  const title =
    notif.category === "proposal"
      ? notif.title.replace(/^Proposal:\s*/i, "")
      : notif.title;
  return NotificationItemSchema.parse({
    ...notif,
    title,
    providerId: "pair",
    namespace: target.namespace ?? "pair",
    targetId: target.id,
  });
}

export function indexNotification(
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

function indexNotificationIds(
  indexDb: PairIndexDb,
  session: PairSession,
  ids: readonly string[] | undefined,
): void {
  for (const id of ids ?? []) {
    indexNotification(indexDb, session, id);
  }
}

export function indexSessionScope(options: {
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
      indexNotificationIds(indexDb, session, scope.notificationIds);
      return;
    case "work":
      indexWork(indexDb, session);
      indexNotificationIds(indexDb, session, scope.notificationIds);
      return;
    case "full":
      indexDb.upsertDocument(buildAgreedDoc(session));
      indexPages(indexDb, session, pages);
      indexWork(indexDb, session);
      indexNotificationIds(
        indexDb,
        session,
        session.notifications.map((n) => n.id),
      );
      return;
    default:
  }
}
