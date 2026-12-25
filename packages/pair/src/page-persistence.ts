import type {
  Artifact,
  ArtifactKind,
  Collection,
} from "@ryansaxe/pair-protocol";
import { readOverlaySidecar } from "@ryansaxe/pair-server";
import type { PairStore, RevisionReadResult } from "@ryansaxe/pair-server";
import { composeSession } from "./plugin-state.ts";
import type {
  StoredPairPagePointer,
  StoredPairPluginState,
} from "./plugin-state.ts";
import type { PairPage, PairSession } from "./session-types.ts";

export const PAIR_PLUGIN_ID = "pair";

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

function matchesCollectionTargetAnnotation(options: {
  readonly rev: number | undefined;
  readonly createdAt: string;
  readonly latestRev: number;
  readonly roundNumber: number;
  readonly latestCreatedAt: string | undefined;
}): boolean {
  const { rev, createdAt, latestRev, roundNumber, latestCreatedAt } = options;
  if (rev !== latestRev && rev !== roundNumber) return false;
  return !latestCreatedAt || createdAt >= latestCreatedAt;
}

function hasArtifactTargetAnnotations(
  pairStore: PairStore,
  artifactId: string,
  latestRev: number,
): boolean {
  const sidecar = readOverlaySidecar(pairStore, artifactId);
  if (sidecar.notes.some((note) => note.revision === latestRev)) return true;
  if (
    pairStore
      .listThreads(artifactId)
      .some((thread) => thread.revision === latestRev)
  ) {
    return true;
  }
  return pairStore
    .listFeedback(artifactId)
    .some((batch) => batch.revision === latestRev);
}

function hasCollectionTargetAnnotations(options: {
  readonly pairStore: PairStore;
  readonly sessionId: string;
  readonly pageId: string;
  readonly latestRev: number;
  readonly roundNumber: number;
  readonly latestCreatedAt: string | undefined;
}): boolean {
  const {
    pairStore,
    sessionId,
    pageId,
    latestRev,
    roundNumber,
    latestCreatedAt,
  } = options;
  const sidecar = readOverlaySidecar(pairStore, sessionId);
  const hasNote = sidecar.notes.some(
    (note) =>
      (!note.anchor.pageId || note.anchor.pageId === pageId) &&
      matchesCollectionTargetAnnotation({
        rev: note.revision,
        createdAt: note.createdAt,
        latestRev,
        roundNumber,
        latestCreatedAt,
      }),
  );
  if (hasNote) return true;
  const hasThread = pairStore.listThreads(sessionId).some((thread) => {
    const threadPageId = thread.pageId ?? thread.anchor.pageId;
    return (
      (!threadPageId || threadPageId === pageId) &&
      matchesCollectionTargetAnnotation({
        rev: thread.revision,
        createdAt: thread.createdAt,
        latestRev,
        roundNumber,
        latestCreatedAt,
      })
    );
  });
  if (hasThread) return true;
  return pairStore.listFeedback(sessionId).some((batch) =>
    matchesCollectionTargetAnnotation({
      rev: batch.revision,
      createdAt: batch.createdAt,
      latestRev,
      roundNumber,
      latestCreatedAt,
    }),
  );
}

function isSameRoundLatestRevision(
  existing: Artifact,
  page: PairPage,
  roundNumber: number,
): { readonly ok: boolean; readonly latestCreatedAt?: string } {
  const latestRev = existing.currentRevision;
  if (latestRev < 1 || page.revision !== latestRev) return { ok: false };
  const latestMeta = existing.revisions.find((r) => r.number === latestRev);
  if (latestMeta?.round !== undefined && latestMeta.round !== roundNumber) {
    return { ok: false };
  }
  return { ok: true, latestCreatedAt: latestMeta?.createdAt };
}

function canReplaceLatestRevisionInPlace(options: {
  readonly pairStore: PairStore;
  readonly session: PairSession;
  readonly existing: Artifact;
  readonly page: PairPage;
  readonly roundNumber: number;
}): boolean {
  const { pairStore, session, existing, page, roundNumber } = options;
  const revCheck = isSameRoundLatestRevision(existing, page, roundNumber);
  if (!revCheck.ok) return false;
  const latestRev = existing.currentRevision;
  const seenRev = session.seenPages[String(roundNumber)]?.[page.id] ?? 0;
  if (seenRev >= latestRev) return false;
  if (hasArtifactTargetAnnotations(pairStore, existing.id, latestRev)) {
    return false;
  }
  return !hasCollectionTargetAnnotations({
    pairStore,
    sessionId: session.id,
    pageId: page.id,
    latestRev,
    roundNumber,
    latestCreatedAt: revCheck.latestCreatedAt,
  });
}

function buildRevisionBody(page: PairPage, round: number) {
  const { title, content, data, summary } = page;
  return {
    title,
    kind: toBackingKind(page.kind),
    content,
    ...(data === undefined ? {} : { data }),
    ...(summary === undefined ? {} : { summary }),
    round,
  };
}

export function persistPageBody(options: {
  readonly pairStore: PairStore;
  readonly session: PairSession;
  readonly roundNumber: number;
  readonly page: PairPage;
}): PairPage {
  const { pairStore, session, roundNumber, page } = options;
  if (page.status !== "published") return page;

  const id = page.artifactId ?? `${session.id}--${page.id}`;
  const body = buildRevisionBody(page, roundNumber);
  const existing = pairStore.getArtifact(id);
  if (!existing) {
    const created = pairStore.createArtifact({
      ...body,
      id,
      providerId: PAIR_PLUGIN_ID,
      namespace: session.namespace,
      lease: session.lease,
    });
    return { ...page, artifactId: id, revision: created.currentRevision };
  }
  const latest = pairStore.readRevision(id, existing.currentRevision);
  if (latest && revisionMatchesPage(latest, page, body.kind)) {
    return { ...page, artifactId: id, revision: latest.revision.number };
  }
  const updated = canReplaceLatestRevisionInPlace({
    pairStore,
    session,
    existing,
    page,
    roundNumber,
  })
    ? pairStore.replaceLatestRevision(id, body)
    : pairStore.addRevision(id, body);
  return {
    ...page,
    artifactId: id,
    revision: updated?.currentRevision ?? existing.currentRevision,
  };
}

function hydratePagePointer(
  pairStore: PairStore,
  pointer: StoredPairPagePointer,
): PairPage {
  const { artifactId, revision, status } = pointer;
  const hasBody = revision !== undefined || status === "published";
  const read =
    artifactId && hasBody ? pairStore.readRevision(artifactId, revision) : null;
  return {
    ...pointer,
    content: read?.content ?? "",
    ...(read?.hasData ? { data: read.data } : {}),
  };
}

export function hydrateSession(
  pairStore: PairStore,
  collection: Collection,
  stored: StoredPairPluginState,
): PairSession {
  const rounds = stored.rounds.map((round) => ({
    ...round,
    pages: round.pages.map((page) => hydratePagePointer(pairStore, page)),
  }));
  return composeSession(collection, stored, rounds);
}
