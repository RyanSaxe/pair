import type { Artifact, ArtifactKind } from "@ryansaxe/pair-protocol";
import { readOverlaySidecar } from "@ryansaxe/pair-server";
import type { PairStore, RevisionReadResult } from "@ryansaxe/pair-server";
import type {
  StoredPairPagePointer,
  StoredPairPluginState,
} from "./round-state.ts";
import { PairSessionSchema } from "./session-types.ts";
import type { PairPage, PairRound, PairSession } from "./session-types.ts";

const PAIR_PLUGIN_ID = "pair";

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

export function shouldPersistPageBody(page: PairPage): boolean {
  return page.status === "published";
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

function writeExistingArtifactPage(options: {
  readonly pairStore: PairStore;
  readonly session: PairSession;
  readonly existing: Artifact;
  readonly roundNumber: number;
  readonly page: PairPage;
  readonly backingKind: "html" | "tsx";
  readonly matchHistory?: boolean;
}): PairPage {
  const {
    pairStore,
    session,
    existing,
    roundNumber,
    page,
    backingKind,
    matchHistory,
  } = options;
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
  const revPayload = {
    title: page.title,
    kind: backingKind,
    content: page.content,
    ...(page.data === undefined ? {} : { data: page.data }),
    ...(page.summary === undefined ? {} : { summary: page.summary }),
    round: roundNumber,
  };
  const updated =
    !matchHistory &&
    canReplaceLatestRevisionInPlace({
      pairStore,
      session,
      existing,
      page,
      roundNumber,
    })
      ? pairStore.replaceLatestRevision(existing.id, revPayload)
      : pairStore.addRevision(existing.id, revPayload);
  return {
    ...page,
    artifactId: existing.id,
    revision: updated ? updated.currentRevision : existing.currentRevision,
  };
}

export function persistPageBody(options: {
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
    return writeExistingArtifactPage({
      pairStore,
      session,
      existing,
      roundNumber,
      page,
      backingKind,
      matchHistory,
    });
  }

  const created = pairStore.createArtifact({
    id: targetId,
    title: page.title,
    kind: backingKind,
    content: page.content,
    ...(page.data === undefined ? {} : { data: page.data }),
    ...(page.summary === undefined ? {} : { summary: page.summary }),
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

export function hydratePagePointer(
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

export function hydratePluginState(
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
