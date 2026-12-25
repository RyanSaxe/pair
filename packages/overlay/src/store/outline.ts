/** Outline and revision helpers: seen marks, unread counts, and page hrefs. */
import type {
  OverlayConfig,
  OverlayOutlineConfig,
  OverlayOutlinePage,
  OverlayRevisionEntry,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";
import { readPositiveInt, readString, toRecord } from "../lib/decode.ts";
import {
  anchorMatchesRoute,
  canonicalizeRevisionHref,
  stripRevisionQuery,
} from "../route.ts";
import { readStorageJson, writeStorageJson } from "../state/storage.ts";

export const revisionHref = (
  entry: OverlayRevisionEntry,
  latestRevision: number,
): string =>
  canonicalizeRevisionHref(entry.href, {
    revision: entry.revision,
    isLatest: entry.revision === latestRevision,
  });

export interface PastRevisionConsoleInfo {
  readonly currentRevision: number;
  readonly latestRevision: number;
  readonly latestHref: string;
  readonly prevHref: string | null;
  readonly nextHref: string | null;
}

export function shouldShowOutlineTrigger(
  config: OverlayConfig,
  liveOutline: OverlayOutlineConfig | undefined = config.outline,
): boolean {
  return config.hostOwnsNavigation !== true && Boolean(liveOutline);
}

export function buildPastRevisionConsoleInfo(
  outline: OverlayOutlineConfig | undefined,
): PastRevisionConsoleInfo | null {
  if (!outline || outline.currentRevision >= outline.latestRevision) {
    return null;
  }
  const latestHref = stripRevisionQuery(outline.latestHref);
  const page = outline.pages.find((p) => p.current) ?? outline.pages[0];
  const asc = (page?.revisions ?? []).toSorted(
    (a, b) => a.revision - b.revision,
  );
  const idx = asc.findIndex((r) => r.revision === outline.currentRevision);
  const toHref = (i: number): string | null => {
    const entry = asc[i];
    return entry ? revisionHref(entry, outline.latestRevision) : null;
  };
  return {
    currentRevision: outline.currentRevision,
    latestRevision: outline.latestRevision,
    latestHref,
    prevHref: idx > 0 ? toHref(idx - 1) : null,
    nextHref:
      (idx >= 0 ? toHref(idx + 1) : null) ??
      (outline.currentRevision + 1 === outline.latestRevision
        ? latestHref
        : null),
  };
}

const OUTLINE_SEEN_PREFIX = "pair-overlay:outline-seen:";

function readOutlineSeenRevisions(
  outlineId: string,
): Readonly<Record<string, number>> {
  const raw = outlineId
    ? toRecord(readStorageJson("local", `${OUTLINE_SEEN_PREFIX}${outlineId}`))
    : null;
  if (!raw) return {};
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === "number" && Number.isFinite(v) && v > 0) {
      out[k] = Math.floor(v);
    }
  }
  return out;
}

export function markOutlinePageSeen(
  outline: OverlayOutlineConfig | undefined,
): void {
  const current = outline?.pages.find((p) => p.current);
  if (!outline || !current) return;
  const seen = readOutlineSeenRevisions(outline.id);
  if ((seen[current.id] ?? 0) >= current.latestRevision) return;
  writeStorageJson("local", `${OUTLINE_SEEN_PREFIX}${outline.id}`, {
    ...seen,
    [current.id]: current.latestRevision,
  });
}

export function isOutlinePageNew(
  page: OverlayOutlinePage,
  seen: Readonly<Record<string, number>>,
): boolean {
  if (page.current === true) return false;
  const seenRev = seen[page.id];
  return seenRev === undefined || page.latestRevision > seenRev;
}

export function resolveOutlineBadgeState(
  outline: OverlayOutlineConfig | undefined,
): {
  readonly seen: Readonly<Record<string, number>>;
  readonly badgeCount: number;
} {
  if (!outline) return { seen: {}, badgeCount: 0 };
  const seen = readOutlineSeenRevisions(outline.id);
  const badgeCount =
    outline.pages.length <= 1
      ? 0
      : outline.pages.filter((page) => isOutlinePageNew(page, seen)).length;
  return { seen, badgeCount };
}

function threadTargetsPage(
  thread: Thread,
  page: OverlayOutlinePage,
  outlineId: string,
): boolean {
  if (thread.anchor.pageId) return thread.anchor.pageId === page.id;
  return Boolean(
    thread.anchor.route &&
    anchorMatchesRoute(thread.anchor, page.href, outlineId),
  );
}

export function countUnreadRepliesForPage(opts: {
  readonly page: OverlayOutlinePage;
  readonly outlineId: string;
  readonly threads: readonly Thread[];
  readonly unreadThreadIds: ReadonlySet<string>;
}): number {
  let localCount = 0;
  for (const thread of opts.threads) {
    if (
      !thread.resolved &&
      opts.unreadThreadIds.has(thread.id) &&
      thread.messages.at(-1)?.author === "agent" &&
      threadTargetsPage(thread, opts.page, opts.outlineId)
    ) {
      localCount += 1;
    }
  }
  const serverCount = readPositiveInt(toRecord(opts.page)?.unreadCount);
  return Math.max(localCount, serverCount ?? 0);
}

export function buildOutlineExportHref(
  outline: OverlayOutlineConfig,
  hubBase: string,
): string {
  const activePage = outline.pages.find((p) => p.current) ?? outline.pages[0];
  const explicitId = activePage
    ? readString(toRecord(activePage) ?? {}, "artifactId")
    : undefined;
  const exportId =
    explicitId ||
    (outline.kind === "collection" && activePage
      ? `${outline.id}--${activePage.id}`
      : outline.id);
  return `${hubBase.replace(/\/+$/, "")}/api/artifacts/${encodeURIComponent(exportId)}/export?rev=${outline.currentRevision}`;
}
