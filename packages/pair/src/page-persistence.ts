import type {
  Artifact,
  ArtifactKind,
  Collection,
} from "@ryansaxe/pair-protocol";
import type {
  OverlayOutlineConfig,
  OverlayRevisionEntry,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  buildArtifactRevisionEntries,
  readOverlaySidecar,
} from "@ryansaxe/pair-server";
import type { PairStore, RevisionReadResult } from "@ryansaxe/pair-server";
import { maxSeenPageRevision } from "./session-helpers.ts";
import { composeSession } from "./session-types.ts";
import type {
  PairPage,
  PairRound,
  PairSession,
  StoredPairPagePointer,
  StoredPairPluginState,
} from "./session-types.ts";

export const PAIR_PLUGIN_ID = "pair";

function parseOptionalHttpUrl(raw: string): string | undefined {
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === "http:" || parsed.protocol === "https:"
      ? parsed.toString()
      : undefined;
  } catch {
    return undefined;
  }
}

function sameOptionalJson(left: unknown, right: unknown): boolean {
  if (left === undefined && right === undefined) return true;
  if (left === undefined || right === undefined) return false;
  return JSON.stringify(left) === JSON.stringify(right);
}

function revisionMatchesPage(
  read: RevisionReadResult,
  page: PairPage,
  backingKind: ArtifactKind,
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
  const seenRev = maxSeenPageRevision(session.seenPages, page.id);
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
  const upstreamUrl =
    page.kind === "url" ? parseOptionalHttpUrl(content) : undefined;
  return {
    title,
    kind: page.kind,
    content,
    ...(upstreamUrl ? { upstreamUrl } : {}),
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

export interface HydrateSessionOptions {
  /** Whether to hydrate page contents from artifact revisions (default: true). */
  readonly includeContent?: boolean;
  /** Hydrate only a specific round number (all its pages, or just `hydratePageId`). */
  readonly hydrateRound?: number;
  /** Hydrate only a specific page ID (in `hydrateRound` or its latest/fallback round). */
  readonly hydratePageId?: string;
}

function unhydratedPagePointer(pointer: StoredPairPagePointer): PairPage {
  return { ...pointer, content: "" };
}

function resolveTargetHydrationRound(
  collection: Collection,
  stored: StoredPairPluginState,
  options: HydrateSessionOptions,
): number | undefined {
  if (options.hydrateRound !== undefined) return options.hydrateRound;
  const pageId = options.hydratePageId;
  if (!pageId) return undefined;
  const latest =
    stored.rounds.find((r) => r.number === collection.round) ??
    stored.rounds.at(-1);
  if (latest?.pages.some((p) => p.id === pageId)) return latest.number;
  const fallback = stored.rounds
    .toSorted((a, b) => b.number - a.number)
    .find((r) => r.pages.some((p) => p.id === pageId));
  return fallback?.number;
}

function shouldHydratePage(
  roundNumber: number,
  pageId: string,
  target: { readonly round?: number; readonly pageId?: string },
): boolean {
  if (target.round !== undefined && roundNumber !== target.round) return false;
  if (target.pageId !== undefined && pageId !== target.pageId) return false;
  return true;
}

export function hydrateSession(options: {
  readonly pairStore: PairStore;
  readonly collection: Collection;
  readonly stored: StoredPairPluginState;
  readonly hydrate?: HydrateSessionOptions;
}): PairSession {
  const { pairStore, collection, stored, hydrate } = options;
  const skipAll =
    hydrate?.includeContent === false &&
    hydrate.hydrateRound === undefined &&
    hydrate.hydratePageId === undefined;
  const target = {
    round: hydrate
      ? resolveTargetHydrationRound(collection, stored, hydrate)
      : undefined,
    pageId: hydrate?.hydratePageId,
  };
  const rounds = stored.rounds.map((round) => ({
    ...round,
    pages: round.pages.map((page) =>
      skipAll || !shouldHydratePage(round.number, page.id, target)
        ? unhydratedPagePointer(page)
        : hydratePagePointer(pairStore, page),
    ),
  }));
  return composeSession(collection, stored, rounds);
}

export interface PageRevisionHistory {
  readonly currentRevision: number;
  readonly latestRevision: number;
  readonly entries: readonly OverlayRevisionEntry[];
}

export interface ResolvedPairPageRevision {
  readonly page: PairPage;
  readonly revision: number | undefined;
  readonly outline?: OverlayOutlineConfig;
}

export function parsePositiveRevisionParam(
  raw: string | null,
): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return undefined;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function buildPageRevisionOutline(options: {
  readonly session: PairSession;
  readonly round: PairRound;
  readonly page: PairPage;
  readonly backing: Artifact;
  readonly currentRevision: number;
}): OverlayOutlineConfig {
  const { session, round, page, backing, currentRevision } = options;
  const sid = encodeURIComponent(session.id);
  const pid = encodeURIComponent(page.id);
  const pageHref =
    round.number === session.round
      ? `/s/${sid}/p/${pid}`
      : `/s/${sid}/r/${round.number}/p/${pid}`;
  const revisions = buildArtifactRevisionEntries(
    backing,
    currentRevision,
    (rev, isLatest) => (isLatest ? pageHref : `${pageHref}?rev=${rev}`),
  );
  return {
    kind: "collection",
    id: session.id,
    title: session.title,
    currentRevision,
    latestRevision: backing.currentRevision,
    latestHref: pageHref,
    pages: [
      {
        id: page.id,
        title: page.title,
        href: pageHref,
        current: true,
        latestRevision: backing.currentRevision,
        currentRevision,
        revisions,
      },
    ],
  };
}

function buildEffectivePairPage(
  page: PairPage,
  read: NonNullable<ReturnType<PairStore["readRevision"]>>,
): PairPage {
  return {
    ...page,
    title: read.title || page.title,
    kind: read.revision.kind,
    content: read.content,
    ...(read.hasData ? { data: read.data } : {}),
  };
}

export function resolvePairPageRevision(options: {
  readonly pairStore: PairStore | null;
  readonly session: PairSession;
  readonly round: PairRound;
  readonly page: PairPage;
  readonly requestedRevision?: number;
}): ResolvedPairPageRevision {
  const { pairStore, session, round, page, requestedRevision } = options;
  if (!pairStore) return { page, revision: undefined };
  if (round.number !== session.round && requestedRevision === undefined) {
    return { page, revision: undefined };
  }
  const backingId = page.artifactId ?? `${session.id}--${page.id}`;
  const backing = pairStore.getArtifact(backingId);
  if (!backing) return { page, revision: undefined };
  const read = pairStore.readRevision(backing.id, requestedRevision);
  if (!read) return { page, revision: undefined };

  const effectivePage = buildEffectivePairPage(page, read);
  const currentRevision = read.revision.number;
  const revision =
    currentRevision === backing.currentRevision ? undefined : currentRevision;
  const outline =
    backing.revisions.length >= 2
      ? buildPageRevisionOutline({
          session,
          round,
          page: effectivePage,
          backing,
          currentRevision,
        })
      : undefined;
  return { page: effectivePage, revision, ...(outline ? { outline } : {}) };
}

function resolvePastRoundPageRevisionNumber(
  backing: Artifact,
  round: PairRound,
): number {
  const byRound = backing.revisions.filter((r) => r.round === round.number);
  const lastInRound = byRound.at(-1);
  if (lastInRound) return lastInRound.number;
  const cutoff = round.completedAt ?? round.updatedAt;
  const byTime = backing.revisions.filter((r) => r.createdAt <= cutoff);
  const lastByTime = byTime.at(-1);
  if (lastByTime) return lastByTime.number;
  return backing.revisions[0]?.number ?? 1;
}

export function resolvePairSnapshotInputs(options: {
  readonly pairStore: PairStore | null;
  readonly session: PairSession;
  readonly round: PairRound;
  readonly page?: PairPage;
  readonly pageRevision?: number;
}): Record<string, unknown> | undefined {
  const { pairStore, session, round, page, pageRevision } = options;
  const isPastRound = round.number !== session.round;
  if (page && pageRevision !== undefined && pairStore) {
    const backingId = page.artifactId ?? `${session.id}--${page.id}`;
    const stored = pairStore.readRevisionInputs(backingId, pageRevision);
    if (stored !== null) return stored;
    if (!isPastRound) return {};
  }
  return isPastRound ? { ...round.snapshotInputs } : undefined;
}

function resolveRevisionTargetRound(options: {
  readonly session: PairSession;
  readonly round: PairRound;
  readonly pageId: string;
  readonly revRound: number | undefined;
}): PairRound {
  const { session, round, pageId, revRound } = options;
  if (revRound === undefined) return round;
  const matched = session.rounds.find(
    (r) => r.number === revRound && r.pages.some((p) => p.id === pageId),
  );
  return matched ?? round;
}

function buildSnapshotRevisionHref(options: {
  readonly session: PairSession;
  readonly round: PairRound;
  readonly pageId: string;
  readonly backing: Artifact;
  readonly rev: number;
  readonly isLatest: boolean;
}): string {
  const { session, round, pageId, backing, rev, isLatest } = options;
  const sid = encodeURIComponent(session.id);
  const pid = encodeURIComponent(pageId);
  const latestHref = `/s/${sid}/p/${pid}`;
  if (round.number === session.round) {
    return isLatest ? latestHref : `${latestHref}?rev=${rev}`;
  }
  const revRound = backing.revisions.find((r) => r.number === rev)?.round;
  const targetRound = resolveRevisionTargetRound({
    session,
    round,
    pageId,
    revRound,
  });
  if (targetRound.number === session.round) {
    return isLatest ? latestHref : `${latestHref}?rev=${rev}`;
  }
  const roundHref = `/s/${sid}/r/${targetRound.number}/p/${pid}`;
  const defaultRev = resolvePastRoundPageRevisionNumber(backing, targetRound);
  return rev === defaultRev ? roundHref : `${roundHref}?rev=${rev}`;
}

export function buildSessionPageRevisions(options: {
  readonly pairStore: PairStore | null;
  readonly session: PairSession;
  readonly round: PairRound;
  readonly activePageId?: string;
  readonly activePageRevision?: number;
}): ReadonlyMap<string, PageRevisionHistory> {
  const { pairStore, session, round, activePageId, activePageRevision } =
    options;
  const out = new Map<string, PageRevisionHistory>();
  if (!pairStore) return out;
  const isLatestRound = round.number === session.round;
  for (const page of round.pages) {
    if (page.status !== "published") continue;
    const backingId = page.artifactId ?? `${session.id}--${page.id}`;
    const backing = pairStore.getArtifact(backingId);
    if (!backing || backing.revisions.length < 2) continue;
    let currentRevision: number;
    if (page.id === activePageId && activePageRevision !== undefined) {
      currentRevision = activePageRevision;
    } else if (isLatestRound) {
      currentRevision = backing.currentRevision;
    } else {
      currentRevision = resolvePastRoundPageRevisionNumber(backing, round);
    }
    const entries = buildArtifactRevisionEntries(
      backing,
      currentRevision,
      (rev, isLatest) =>
        buildSnapshotRevisionHref({
          session,
          round,
          pageId: page.id,
          backing,
          rev,
          isLatest,
        }),
    );
    out.set(page.id, {
      currentRevision,
      latestRevision: backing.currentRevision,
      entries,
    });
  }
  return out;
}
