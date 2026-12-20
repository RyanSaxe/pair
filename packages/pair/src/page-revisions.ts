import type { Artifact } from "@ryansaxe/pair-protocol";
import type {
  OverlayOutlineConfig,
  OverlayRevisionEntry,
} from "@ryansaxe/pair-protocol/overlay-types";
import { buildArtifactRevisionEntries } from "@ryansaxe/pair-server";
import type { PairStore } from "@ryansaxe/pair-server";
import type { PairPage, PairRound, PairSession } from "./session-types.ts";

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
    kind: read.revision.kind === "tsx" ? "tsx" : "html",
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
  if (!pairStore || round.number !== session.round) return out;
  const sid = encodeURIComponent(session.id);
  for (const page of round.pages) {
    if (page.status !== "published") continue;
    const backingId = page.artifactId ?? `${session.id}--${page.id}`;
    const backing = pairStore.getArtifact(backingId);
    if (!backing || backing.revisions.length < 2) continue;
    const pid = encodeURIComponent(page.id);
    const pageHref = `/s/${sid}/p/${pid}`;
    const currentRevision =
      page.id === activePageId && activePageRevision !== undefined
        ? activePageRevision
        : backing.currentRevision;
    const entries = buildArtifactRevisionEntries(
      backing,
      currentRevision,
      (rev, isLatest) => (isLatest ? pageHref : `${pageHref}?rev=${rev}`),
    );
    out.set(page.id, {
      currentRevision,
      latestRevision: backing.currentRevision,
      entries,
    });
  }
  return out;
}
