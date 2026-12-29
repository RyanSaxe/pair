import { useSyncExternalStore } from "react";
import type {
  Anchor,
  Note,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  formatAnchorLabel,
  resolveUnclippedAnchorGeometry,
  invalidateAnchorTextCache,
} from "../anchors.ts";
import {
  collapseSpace,
  collectTopStickyBars,
  findStickyOrFixedAncestor,
  stickyBottomForElement,
} from "../lib/dom.ts";
import { anchorMatchesRoute } from "../route.ts";
import {
  buildMatchExcerpt,
  extractSearchTerms,
} from "../workbench/workbenchModel.ts";
import {
  ensureHighlightStyles,
  hitTestPaintedRange,
  paintHighlights,
  type PaintedRange,
} from "../highlights.ts";
import { prefersReducedMotion } from "../hooks/surfaceMotion.ts";
import { createListenerSet } from "../state/storeUtils.ts";

type PageCommentStatus = "draft" | "unread" | "open" | "sent";

export interface PageCommentEntry {
  readonly id: string;
  readonly itemType: "note" | "thread";
  readonly anchor: Anchor;
  readonly anchorKind: Anchor["kind"];
  readonly variant: "note" | "ask" | "done" | "draft";
  readonly status: PageCommentStatus;
  readonly isUnread: boolean;
  readonly label: string;
  readonly snippet: string;
  readonly searchTexts: readonly string[];
  readonly replyCount: number;
  readonly docTop: number;
  readonly docLeft: number;
  readonly createdAt: string;
}

interface RouteScope {
  readonly currentRoute?: string;
  readonly artifactId?: string;
}

export const matchesRoute = (
  anchor: Anchor,
  { currentRoute, artifactId }: RouteScope,
): boolean =>
  currentRoute === undefined ||
  anchorMatchesRoute(anchor, currentRoute, artifactId);

export function noteVariant(note: Note): "note" | "done" | "draft" {
  if (note.draft) return "draft";
  return note.submittedIn ? "done" : "note";
}

function measureDocumentPos(anchor: Anchor): { top: number; left: number } {
  if (anchor.kind === "page") return { top: -1, left: 0 };
  const geom = resolveUnclippedAnchorGeometry(anchor);
  if (geom) {
    return {
      top: Math.round(geom.rect.top + window.scrollY),
      left: Math.round(geom.rect.left + window.scrollX),
    };
  }
  const fallbackY =
    typeof anchor.scrollY === "number" && Number.isFinite(anchor.scrollY)
      ? anchor.scrollY
      : Number.POSITIVE_INFINITY;
  return { top: fallbackY, left: 0 };
}

function attachmentFallback(count: number, emptyLabel: string): string {
  if (count === 1) return "1 attachment";
  return count > 1 ? `${count} attachments` : emptyLabel;
}

function summarizeThreadSnippet(thread: Thread, isUnread: boolean): string {
  const first = thread.messages[0];
  const last = thread.messages.at(-1);
  const msg = isUnread && last ? last : (first ?? last);
  if (!msg) return "Open thread";
  const raw = collapseSpace(msg.markdown);
  if (raw.length > 0) {
    const isAgentReply =
      isUnread && msg === last && last !== first && last.author === "agent";
    return isAgentReply ? `Agent: ${raw}` : raw;
  }
  return attachmentFallback(msg.attachments.length, "Open thread");
}

function buildNoteCommentEntry(note: Note): PageCommentEntry {
  const pos = measureDocumentPos(note.anchor);
  const fullText = collapseSpace(note.text);
  const snippet =
    fullText || attachmentFallback(note.attachments.length, "Note");
  return {
    id: note.id,
    itemType: "note",
    anchor: note.anchor,
    anchorKind: note.anchor.kind,
    variant: noteVariant(note),
    status: note.submittedIn ? "sent" : "draft",
    isUnread: false,
    label: formatAnchorLabel(note.anchor),
    snippet,
    searchTexts: [fullText || snippet],
    replyCount: 0,
    docTop: pos.top,
    docLeft: pos.left,
    createdAt: note.createdAt,
  };
}

function buildThreadCommentEntry(
  thread: Thread,
  unreadThreadIds: ReadonlySet<string>,
): PageCommentEntry {
  const pos = measureDocumentPos(thread.anchor);
  const isUnread = unreadThreadIds.has(thread.id) || thread.unread;
  const snippet = summarizeThreadSnippet(thread, isUnread);
  const searchTexts = thread.messages
    .map((msg, idx) => {
      const cleaned = collapseSpace(msg.markdown);
      if (!cleaned) return "";
      return idx > 0 && msg.author === "agent" ? `Agent: ${cleaned}` : cleaned;
    })
    .filter(Boolean);
  return {
    id: thread.id,
    itemType: "thread",
    anchor: thread.anchor,
    anchorKind: thread.anchor.kind,
    variant: "ask",
    status: isUnread ? "unread" : "open",
    isUnread,
    label: formatAnchorLabel(thread.anchor),
    snippet,
    searchTexts: searchTexts.length > 0 ? searchTexts : [snippet],
    replyCount: Math.max(0, thread.messages.length - 1),
    docTop: pos.top,
    docLeft: pos.left,
    createdAt: thread.createdAt,
  };
}

interface CommentSource extends RouteScope {
  readonly notes: readonly Note[];
  readonly threads: readonly Thread[];
}

function onCurrentRoute(source: CommentSource) {
  return {
    notes: source.notes.filter((n) => matchesRoute(n.anchor, source)),
    threads: source.threads.filter(
      (t) => !t.resolved && matchesRoute(t.anchor, source),
    ),
  };
}

export function countCurrentRouteComments(source: CommentSource): number {
  const { notes, threads } = onCurrentRoute(source);
  return notes.length + threads.length;
}

const pageFirst = (entry: PageCommentEntry): number =>
  entry.anchorKind === "page" ? 0 : 1;

export function collectPageComments(
  source: CommentSource & { readonly unreadThreadIds: ReadonlySet<string> },
): PageCommentEntry[] {
  const { notes, threads } = onCurrentRoute(source);
  return [
    ...notes.map(buildNoteCommentEntry),
    ...threads.map((t) => buildThreadCommentEntry(t, source.unreadThreadIds)),
  ].toSorted(
    (a, b) =>
      pageFirst(a) - pageFirst(b) ||
      a.docTop - b.docTop ||
      a.docLeft - b.docLeft ||
      a.createdAt.localeCompare(b.createdAt),
  );
}

const has = (text: string, term: string): boolean =>
  text.toLowerCase().includes(term);

/** The excerpt that shows why an entry matched, best matches ranked first. */
function rankMatch(
  entry: PageCommentEntry,
  query: string,
  terms: readonly string[],
): { readonly entry: PageCommentEntry; readonly rank: number } | null {
  const hasAny = (text: string): boolean => terms.some((t) => has(text, t));
  const combined = [entry.label, entry.snippet, ...entry.searchTexts].join(" ");
  if (!terms.every((t) => has(combined, t))) return null;
  const inSnippet = hasAny(entry.snippet);
  const matched = inSnippet ? entry.snippet : entry.searchTexts.find(hasAny);
  if (matched === undefined) {
    return { entry, rank: hasAny(entry.label) ? 0 : 2 };
  }
  const snippet = buildMatchExcerpt(matched, query, 46);
  return { entry: { ...entry, snippet }, rank: inSnippet ? 0 : 1 };
}

export function filterPageComments(
  entries: readonly PageCommentEntry[],
  rawQuery: string,
): PageCommentEntry[] {
  const query = rawQuery.trim();
  const terms = extractSearchTerms(query).map((t) => t.toLowerCase());
  if (terms.length === 0) return [...entries];
  return entries
    .map((entry) => rankMatch(entry, query, terms))
    .filter((match) => match !== null)
    .toSorted((a, b) => a.rank - b.rank)
    .map((match) => match.entry);
}

/**
 * Changes only when scrolling moves a mark relative to sticky or fixed chrome,
 * so ordinary pages scroll without touching the Shadow DOM.
 */
function computeStickyFingerprint(
  notes: readonly Note[],
  threads: readonly Thread[],
): string {
  const bars = collectTopStickyBars();
  const maxStickyBottom = Math.max(0, ...bars.map((bar) => bar.bottom));
  let parts = "";
  let idx = 0;
  for (const item of [...notes, ...threads]) {
    idx += 1;
    if (item.anchor.kind === "text" || item.anchor.kind === "page") continue;
    const geom = resolveUnclippedAnchorGeometry(item.anchor);
    if (!geom) continue;
    if (findStickyOrFixedAncestor(geom.el)) {
      parts += `f${idx}:${Math.round(geom.rect.left)},${Math.round(geom.rect.top)};`;
    } else if (bars.length > 0) {
      const topBar = stickyBottomForElement(bars, geom.el);
      parts += `h${idx}:${topBar > 0 && geom.rect.bottom <= topBar + 4 ? 1 : 0};`;
    }
  }
  return `${bars.length}|${Math.round(maxStickyBottom)}|${parts}`;
}

// ── Single-rAF Coalesced Pin & Highlight Engine Store ──

export interface HighlightSyncInput {
  readonly notes: readonly Note[];
  readonly threads: readonly Thread[];
  readonly activeId: string | null;
  readonly hoveredId: string | null;
  readonly currentRoute?: string;
  readonly artifactId?: string;
}

export interface PinEngine {
  readonly getTick: () => number;
  readonly subscribe: (listener: () => void) => () => void;
  readonly bumpOnce: () => void;
  readonly pulseMotion: (durationMs?: number) => void;
  readonly resetSticky: () => void;
  readonly checkStickyOnScroll: (
    notes: readonly Note[],
    threads: readonly Thread[],
  ) => void;
  readonly syncHighlights: (input: HighlightSyncInput) => void;
  readonly scheduleHighlightRepaint: () => void;
  readonly hitTestHighlight: (
    clientX: number,
    clientY: number,
  ) => PaintedRange | null;
  readonly stop: () => void;
}

export function createPinEngine(): PinEngine {
  let tick = 0;
  let rafId: number | null = null;
  let stickyRafId: number | null = null;
  let repaintTimer: number | null = null;
  let trackUntil = 0;
  let spanStart = 0;
  let lastBodyH = 0;
  let lastStickyFp: string | null = null;
  let painted: PaintedRange[] = [];
  let lastHlInput: HighlightSyncInput | null = null;
  const listeners = createListenerSet();

  const emitTick = (): void => {
    tick += 1;
    listeners.emit();
  };

  const step = (now: number): void => {
    rafId = null;
    emitTick();
    const bodyH = document.body?.scrollHeight ?? 0;
    if (lastBodyH > 0 && bodyH !== lastBodyH) {
      trackUntil = Math.max(trackUntil, now + 180);
    }
    lastBodyH = bodyH;
    if (now < trackUntil && now - spanStart < 1500) {
      rafId = window.requestAnimationFrame(step);
    } else {
      trackUntil = 0;
      spanStart = 0;
      lastBodyH = 0;
    }
  };

  const bumpOnce = (): void => {
    if (rafId === null) rafId = window.requestAnimationFrame(step);
  };

  const pulseMotion = (durationMs = 320): void => {
    if (prefersReducedMotion()) {
      bumpOnce();
      return;
    }
    const now = performance.now();
    if (spanStart === 0 || now >= trackUntil) {
      spanStart = now;
      lastBodyH = document.body?.scrollHeight ?? 0;
    }
    trackUntil = Math.max(trackUntil, now + durationMs);
    bumpOnce();
  };

  const repaintHighlightsNow = (): void => {
    if (!lastHlInput) return;
    ensureHighlightStyles();
    painted = paintHighlights(lastHlInput);
  };

  return {
    getTick: () => tick,
    subscribe: listeners.subscribe,
    bumpOnce,
    pulseMotion,
    resetSticky: () => {
      lastStickyFp = null;
    },
    checkStickyOnScroll: (notes, threads) => {
      if (stickyRafId !== null) return;
      stickyRafId = window.requestAnimationFrame(() => {
        stickyRafId = null;
        const nextFp = computeStickyFingerprint(notes, threads);
        const changed =
          lastStickyFp === null ? nextFp !== "0|0|" : nextFp !== lastStickyFp;
        lastStickyFp = nextFp;
        if (changed) emitTick();
      });
    },
    syncHighlights: (input) => {
      lastHlInput = input;
      invalidateAnchorTextCache();
      repaintHighlightsNow();
    },
    scheduleHighlightRepaint: () => {
      if (
        !lastHlInput ||
        (lastHlInput.notes.length === 0 && lastHlInput.threads.length === 0)
      ) {
        return;
      }
      invalidateAnchorTextCache();
      if (repaintTimer !== null) window.clearTimeout(repaintTimer);
      repaintTimer = window.setTimeout(() => {
        repaintTimer = null;
        repaintHighlightsNow();
      }, 100);
    },
    hitTestHighlight: (clientX, clientY) =>
      hitTestPaintedRange(painted, clientX, clientY),
    stop: () => {
      trackUntil = 0;
      spanStart = 0;
      lastBodyH = 0;
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      if (stickyRafId !== null) window.cancelAnimationFrame(stickyRafId);
      if (repaintTimer !== null) window.clearTimeout(repaintTimer);
      rafId = null;
      stickyRafId = null;
      repaintTimer = null;
    },
  };
}

export function usePinEngineTick(engine: PinEngine): number {
  return useSyncExternalStore(engine.subscribe, engine.getTick, engine.getTick);
}

// ── Pure pin cluster presence state machine ──

interface ClusterLike {
  readonly items: readonly [{ readonly id: string }, ...unknown[]];
}

export interface PinPresenceState<T extends ClusterLike> {
  readonly routeKey: string;
  readonly hydrated: boolean;
  readonly known: ReadonlySet<string>;
  readonly entering: ReadonlySet<string>;
  readonly exiting: ReadonlyMap<string, T>;
}

export const clusterKeyOf = (
  cluster: ClusterLike,
  keyForId?: (id: string) => string,
): string => {
  const id = cluster.items[0].id;
  return keyForId ? keyForId(id) : id;
};

export function initialPinPresence<T extends ClusterLike>(
  clusters: readonly T[],
  routeKey: string,
  keyForId?: (id: string) => string,
): PinPresenceState<T> {
  return {
    routeKey,
    hydrated: clusters.length > 0,
    known: new Set(clusters.map((c) => clusterKeyOf(c, keyForId))),
    entering: new Set(),
    exiting: new Map(),
  };
}

function computePinTransitions<T extends ClusterLike>(
  prev: PinPresenceState<T>,
  liveKeys: ReadonlySet<string>,
  prevClusters: ReadonlyMap<string, T>,
) {
  const reduced = prefersReducedMotion();
  const entering = new Set([...prev.entering].filter((k) => liveKeys.has(k)));
  const exiting = new Map(prev.exiting);
  for (const k of liveKeys) exiting.delete(k);
  if (!reduced) {
    for (const k of liveKeys) {
      if (!prev.known.has(k) && !prev.exiting.has(k)) entering.add(k);
    }
    for (const k of prev.known) {
      const last = liveKeys.has(k) ? undefined : prevClusters.get(k);
      if (last) exiting.set(k, last);
    }
  }
  return { entering, exiting };
}

export function nextPinPresenceState<T extends ClusterLike>(
  prev: PinPresenceState<T>,
  opts: {
    readonly clusters: readonly T[];
    readonly prevClusters: ReadonlyMap<string, T>;
    readonly routeKey: string;
    readonly keyForId?: (id: string) => string;
  },
): PinPresenceState<T> {
  const { clusters, prevClusters, routeKey, keyForId } = opts;
  if (prev.routeKey !== routeKey || !prev.hydrated) {
    return prev.routeKey === routeKey && clusters.length === 0
      ? prev
      : initialPinPresence(clusters, routeKey, keyForId);
  }
  const liveKeys = new Set(clusters.map((c) => clusterKeyOf(c, keyForId)));
  const changed =
    [...liveKeys].some((k) => !prev.known.has(k) || prev.exiting.has(k)) ||
    [...prev.known].some((k) => !liveKeys.has(k));
  if (!changed) return prev;
  return {
    routeKey,
    hydrated: true,
    known: liveKeys,
    ...computePinTransitions(prev, liveKeys, prevClusters),
  };
}
