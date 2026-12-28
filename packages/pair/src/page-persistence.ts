import type { Artifact, Collection } from "@ryansaxe/pair-protocol";
import type {
  OverlayOutlineConfig,
  OverlayRevisionEntry,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  buildArtifactRevisionEntries,
  readOverlaySidecar,
} from "@ryansaxe/pair-server";
import type { PairStore, RevisionReadResult } from "@ryansaxe/pair-server";
import { maxSeenPageRevision } from "./session-rules.ts";
import {
  PairPageSchema,
  PairRoundSchema,
  UpsertPageInputSchema,
  composeSession,
} from "./session-types.ts";
import type {
  PairAgreed,
  PairPage,
  PairRound,
  PairSession,
  SessionPhase,
  StoredPairPagePointer,
  StoredPairPluginState,
  UpsertPageInput,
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
  if (left === undefined || right === undefined) return left === right;
  return JSON.stringify(left) === JSON.stringify(right);
}

function hasArtifactAnnotations(
  pairStore: PairStore,
  artifactId: string,
  latestRev: number,
): boolean {
  return (
    readOverlaySidecar(pairStore, artifactId).notes.some(
      (n) => n.revision === latestRev,
    ) ||
    pairStore.listThreads(artifactId).some((t) => t.revision === latestRev) ||
    pairStore.listFeedback(artifactId).some((b) => b.revision === latestRev)
  );
}

function hasSessionAnnotations(options: {
  readonly pairStore: PairStore;
  readonly sessionId: string;
  readonly pageId: string;
  readonly latestRev: number;
  readonly roundNumber: number;
  readonly latestCreatedAt?: string;
}): boolean {
  const {
    pairStore,
    sessionId,
    pageId,
    latestRev,
    roundNumber,
    latestCreatedAt,
  } = options;
  const matches = (rev: number | undefined, createdAt: string): boolean =>
    (rev === latestRev || rev === roundNumber) &&
    (!latestCreatedAt || createdAt >= latestCreatedAt);
  return (
    readOverlaySidecar(pairStore, sessionId).notes.some(
      (n) =>
        (!n.anchor.pageId || n.anchor.pageId === pageId) &&
        matches(n.revision, n.createdAt),
    ) ||
    pairStore.listThreads(sessionId).some((t) => {
      const pid = t.pageId ?? t.anchor.pageId;
      return (!pid || pid === pageId) && matches(t.revision, t.createdAt);
    }) ||
    pairStore
      .listFeedback(sessionId)
      .some((b) => matches(b.revision, b.createdAt))
  );
}

function canReplaceLatestRevisionInPlace(options: {
  readonly pairStore: PairStore;
  readonly session: PairSession;
  readonly existing: Artifact;
  readonly page: PairPage;
  readonly roundNumber: number;
}): boolean {
  const { pairStore, session, existing, page, roundNumber } = options;
  const latestRev = existing.currentRevision;
  if (latestRev < 1 || page.revision !== latestRev) return false;
  const latestMeta = existing.revisions.find((r) => r.number === latestRev);
  if (latestMeta?.round !== undefined && latestMeta.round !== roundNumber) {
    return false;
  }
  if (maxSeenPageRevision(session.seenPages, page.id) >= latestRev) {
    return false;
  }
  if (hasArtifactAnnotations(pairStore, existing.id, latestRev)) return false;
  return !hasSessionAnnotations({
    pairStore,
    sessionId: session.id,
    pageId: page.id,
    latestRev,
    roundNumber,
    latestCreatedAt: latestMeta?.createdAt,
  });
}

function revisionMatchesPage(
  latest: RevisionReadResult,
  page: PairPage,
): boolean {
  return (
    latest.content === page.content &&
    latest.title === page.title &&
    latest.revision.kind === page.kind &&
    sameOptionalJson(latest.hasData ? latest.data : undefined, page.data)
  );
}

function buildRevisionBody(page: PairPage, round: number) {
  const upstreamUrl =
    page.kind === "url" ? parseOptionalHttpUrl(page.content) : undefined;
  return {
    title: page.title,
    kind: page.kind,
    content: page.content,
    ...(upstreamUrl ? { upstreamUrl } : {}),
    ...(page.data === undefined ? {} : { data: page.data }),
    ...(page.summary === undefined ? {} : { summary: page.summary }),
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
  if (latest && revisionMatchesPage(latest, page)) {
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

export interface HydrateSessionOptions {
  readonly includeContent?: boolean;
  readonly hydrateRound?: number;
  readonly hydratePageId?: string;
}

function hydratePagePointer(
  pairStore: PairStore,
  pointer: StoredPairPagePointer,
): PairPage {
  const hasBody =
    pointer.revision !== undefined || pointer.status === "published";
  const read =
    pointer.artifactId && hasBody
      ? pairStore.readRevision(pointer.artifactId, pointer.revision)
      : null;
  return {
    ...pointer,
    content: read?.content ?? "",
    ...(read?.hasData ? { data: read.data } : {}),
  };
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
  return stored.rounds
    .toSorted((a, b) => b.number - a.number)
    .find((r) => r.pages.some((p) => p.id === pageId))?.number;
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
  const targetRound = hydrate
    ? resolveTargetHydrationRound(collection, stored, hydrate)
    : undefined;
  const targetPageId = hydrate?.hydratePageId;
  const rounds = stored.rounds.map((round) => ({
    ...round,
    pages: round.pages.map((page) => {
      const shouldHydrate =
        !skipAll &&
        (targetRound === undefined || round.number === targetRound) &&
        (targetPageId === undefined || page.id === targetPageId);
      return shouldHydrate
        ? hydratePagePointer(pairStore, page)
        : { ...page, content: "" };
    }),
  }));
  return composeSession(collection, stored, rounds);
}

export interface PageRevisionHistory {
  readonly currentRevision: number;
  readonly latestRevision: number;
  readonly entries: readonly OverlayRevisionEntry[];
}

export function parsePositiveRevisionParam(
  raw: string | null,
): number | undefined {
  const trimmed = raw?.trim();
  if (!trimmed || !/^\d+$/.test(trimmed)) return undefined;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function buildOutlineForPage(options: {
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
        revisions: buildArtifactRevisionEntries(
          backing,
          currentRevision,
          (rev, isLatest) => (isLatest ? pageHref : `${pageHref}?rev=${rev}`),
        ),
      },
    ],
  };
}

function buildEffectivePairPage(
  page: PairPage,
  read: RevisionReadResult,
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
}): {
  readonly page: PairPage;
  readonly revision: number | undefined;
  readonly outline?: OverlayOutlineConfig;
} {
  const { pairStore, session, round, page, requestedRevision } = options;
  if (
    !pairStore ||
    (round.number !== session.round && requestedRevision === undefined)
  ) {
    return { page, revision: undefined };
  }
  const backing = pairStore.getArtifact(
    page.artifactId ?? `${session.id}--${page.id}`,
  );
  const read = backing
    ? pairStore.readRevision(backing.id, requestedRevision)
    : null;
  if (!backing || !read) return { page, revision: undefined };
  const effectivePage = buildEffectivePairPage(page, read);
  const currentRevision = read.revision.number;
  const revision =
    currentRevision === backing.currentRevision ? undefined : currentRevision;
  if (backing.revisions.length < 2) return { page: effectivePage, revision };
  return {
    page: effectivePage,
    revision,
    outline: buildOutlineForPage({
      session,
      round,
      page: effectivePage,
      backing,
      currentRevision,
    }),
  };
}

function resolvePastRoundPageRevisionNumber(
  backing: Artifact,
  round: PairRound,
): number {
  const lastInRound = backing.revisions.findLast(
    (r) => r.round === round.number,
  );
  if (lastInRound) return lastInRound.number;
  const cutoff = round.completedAt ?? round.updatedAt;
  return (
    backing.revisions.findLast((r) => r.createdAt <= cutoff)?.number ??
    backing.revisions[0]?.number ??
    1
  );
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
    const stored = pairStore.readRevisionInputs(
      page.artifactId ?? `${session.id}--${page.id}`,
      pageRevision,
    );
    if (stored !== null) return stored;
    if (!isPastRound) return {};
  }
  return isPastRound ? { ...round.snapshotInputs } : undefined;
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
  const matched =
    revRound === undefined
      ? undefined
      : session.rounds.find(
          (r) => r.number === revRound && r.pages.some((p) => p.id === pageId),
        );
  const targetRound = matched ?? round;
  if (targetRound.number === session.round) {
    return isLatest ? latestHref : `${latestHref}?rev=${rev}`;
  }
  const roundHref = `/s/${sid}/r/${targetRound.number}/p/${pid}`;
  return rev === resolvePastRoundPageRevisionNumber(backing, targetRound)
    ? roundHref
    : `${roundHref}?rev=${rev}`;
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
    const backing = pairStore.getArtifact(
      page.artifactId ?? `${session.id}--${page.id}`,
    );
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

// ---- Validated page & round record builders ----

const MAX_PROGRESS_LOG_ENTRIES = 25;
const SAFE_PAGE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

function appendProgressLog(
  existing: PairPage["progressLog"],
  note: string | undefined,
  timestamp: string,
): { at: string; note: string }[] | undefined {
  const list = existing ? existing.map((item) => ({ ...item })) : [];
  const trimmed = note?.trim();
  const prev = list.at(-1);
  if (trimmed && (!prev || prev.note !== trimmed || prev.at !== timestamp)) {
    list.push({ at: timestamp, note: trimmed });
  }
  return list.length > 0 ? list.slice(-MAX_PROGRESS_LOG_ENTRIES) : undefined;
}

function resolvePageData(
  incoming: unknown,
  content: string,
  existing?: PairPage,
): unknown {
  if (incoming !== undefined) return incoming;
  return existing && content === existing.content ? existing.data : undefined;
}

function resolvePageStartedAt(
  status: PairPage["status"],
  timestamp: string,
  existing?: PairPage,
): string | undefined {
  if (existing?.startedAt) return existing.startedAt;
  return status === "started" || status === "published" ? timestamp : undefined;
}

export function createValidatedPage(
  input: UpsertPageInput,
  timestamp: string,
  existing?: PairPage,
): PairPage {
  const parsed = UpsertPageInputSchema.parse(input);
  if (!SAFE_PAGE_ID_RE.test(parsed.id)) {
    throw new Error(`Invalid pageId: "${parsed.id}".`);
  }
  return PairPageSchema.parse({
    id: parsed.id,
    title: parsed.title,
    kind: parsed.kind,
    status: parsed.status,
    content: parsed.content,
    data: resolvePageData(parsed.data, parsed.content, existing),
    summary: parsed.summary,
    artifactId: parsed.artifactId ?? existing?.artifactId,
    revision: parsed.revision ?? existing?.revision,
    progressNote: parsed.progressNote,
    startedAt: resolvePageStartedAt(parsed.status, timestamp, existing),
    publishedAt: parsed.status === "published" ? timestamp : undefined,
    progressLog: appendProgressLog(
      existing?.progressLog,
      parsed.progressNote,
      timestamp,
    ),
    updated: parsed.updated ?? parsed.status === "published",
    updatedAt: timestamp,
  });
}

export function buildRoundTimestamps(
  pages: readonly PairPage[],
  timestamp: string,
  existing?: PairRound,
): { readonly startedAt: string; readonly completedAt?: string } {
  const startedAt = existing?.startedAt ?? existing?.createdAt ?? timestamp;
  const allPublished =
    pages.length > 0 && pages.every((p) => p.status === "published");
  return allPublished ? { startedAt, completedAt: timestamp } : { startedAt };
}

export function createRoundRecord(options: {
  readonly number: number;
  readonly phase: SessionPhase;
  readonly label?: string;
  readonly pages: readonly PairPage[];
  readonly agreed: PairAgreed;
  readonly timestamp: string;
}): PairRound {
  const { timestamp, pages } = options;
  return PairRoundSchema.parse({
    number: options.number,
    phase: options.phase,
    label: options.label ?? "Latest",
    pages,
    agreed: structuredClone(options.agreed),
    ...buildRoundTimestamps(pages, timestamp),
    createdAt: timestamp,
    updatedAt: timestamp,
  });
}
