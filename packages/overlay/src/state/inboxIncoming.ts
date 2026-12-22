/**
 * Single-owner state machine for Inbox sticky row ordering and Option 3
 * Hybrid incoming unread handling:
 * - Preserves `unread -> read` row positions so clicking a thread never
 *   teleports it out from under the cursor.
 * - When new unread replies arrive while the list is at the top (`scrollTop <= 8`),
 *   promotes them directly to the top of `Unread` with arrival highlight keys.
 * - When new unread replies arrive while scrolled down (`scrollTop > 8`), keeps
 *   all existing rows locked in place and tracks deferred unread keys for the
 *   floating `↑ N new unread` pill until the user clicks it or scrolls to top.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  WorkbenchItem,
  WorkbenchListSection,
} from "../hooks/workbenchTypes.ts";

export const INBOX_UNREAD_SECTION = "Unread";
export const INBOX_TOP_SCROLL_THRESHOLD_PX = 8;
const INCOMING_ANIM_CLEAR_MS = 1150;

export interface InboxOrderState {
  readonly epochKey: string;
  readonly rankByKey: ReadonlyMap<string, number>;
  readonly sectionByKey: ReadonlyMap<string, string | null>;
  readonly sectionOrder: readonly (string | null)[];
  readonly minRank: number;
  readonly nextAppendRank: number;
  readonly knownUnreadKeys: ReadonlySet<string>;
  readonly deferredUnreadKeys: ReadonlySet<string>;
  readonly animatingKeys: ReadonlySet<string>;
  readonly pillPulseSeq: number;
  readonly lastSurfacedKeys: readonly string[];
  readonly lastSurfacedSeq: number;
}

export interface InboxReconcileResult {
  readonly state: InboxOrderState;
  readonly surfacedKeys: readonly string[];
}

interface OrderDraft {
  readonly rankByKey: Map<string, number>;
  readonly sectionByKey: Map<string, string | null>;
  readonly sectionOrder: Array<string | null>;
  minRank: number;
  nextAppendRank: number;
}

function collectUnreadKeys(
  rawSections: readonly WorkbenchListSection[],
): Set<string> {
  const unreadKeys = new Set<string>();
  for (const section of rawSections) {
    for (const item of section.items) {
      if (item.unread) unreadKeys.add(item.key);
    }
  }
  return unreadKeys;
}

export function createInboxOrderState(
  epochKey: string,
  rawSections: readonly WorkbenchListSection[],
): InboxOrderState {
  const rankByKey = new Map<string, number>();
  const sectionByKey = new Map<string, string | null>();
  const sectionOrder: Array<string | null> = [];
  const knownUnreadKeys = new Set<string>();
  let nextAppendRank = 0;

  for (const section of rawSections) {
    if (!sectionOrder.includes(section.title)) {
      sectionOrder.push(section.title);
    }
    for (const item of section.items) {
      if (!rankByKey.has(item.key)) {
        rankByKey.set(item.key, nextAppendRank);
        nextAppendRank += 1;
        sectionByKey.set(item.key, section.title);
      }
      if (item.unread) knownUnreadKeys.add(item.key);
    }
  }

  return {
    epochKey,
    rankByKey,
    sectionByKey,
    sectionOrder,
    minRank: 0,
    nextAppendRank,
    knownUnreadKeys,
    deferredUnreadKeys: new Set(),
    animatingKeys: new Set(),
    pillPulseSeq: 0,
    lastSurfacedKeys: [],
    lastSurfacedSeq: 0,
  };
}

function setsEqual(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const key of a) {
    if (!b.has(key)) return false;
  }
  return true;
}

function createOrderDraft(prev: InboxOrderState): OrderDraft {
  return {
    rankByKey: new Map(prev.rankByKey),
    sectionByKey: new Map(prev.sectionByKey),
    sectionOrder: [...prev.sectionOrder],
    minRank: prev.minRank,
    nextAppendRank: prev.nextAppendRank,
  };
}

function ensureUnreadSectionFirst(sectionOrder: Array<string | null>): void {
  const existing = sectionOrder.indexOf(INBOX_UNREAD_SECTION);
  if (existing === 0) return;
  if (existing > 0) sectionOrder.splice(existing, 1);
  sectionOrder.unshift(INBOX_UNREAD_SECTION);
}

function appendUnseenItems(
  draft: OrderDraft,
  rawSections: readonly WorkbenchListSection[],
  skipKeys?: ReadonlySet<string>,
): boolean {
  let changed = false;
  for (const section of rawSections) {
    if (!draft.sectionOrder.includes(section.title)) {
      draft.sectionOrder.push(section.title);
      changed = true;
    }
    for (const item of section.items) {
      if (skipKeys?.has(item.key) || draft.rankByKey.has(item.key)) continue;
      draft.rankByKey.set(item.key, draft.nextAppendRank);
      draft.nextAppendRank += 1;
      draft.sectionByKey.set(item.key, section.title);
      changed = true;
    }
  }
  return changed;
}

function parkDeferredNewItems(
  draft: OrderDraft,
  rawSections: readonly WorkbenchListSection[],
  newlyUnread: readonly string[],
): void {
  const fallbackSection: string | null =
    draft.sectionOrder.at(-1) ?? INBOX_UNREAD_SECTION;
  const newlySet = new Set(newlyUnread);
  for (const section of rawSections) {
    for (const item of section.items) {
      if (!newlySet.has(item.key) || draft.rankByKey.has(item.key)) continue;
      if (!draft.sectionOrder.includes(fallbackSection)) {
        draft.sectionOrder.push(fallbackSection);
      }
      draft.rankByKey.set(item.key, draft.nextAppendRank);
      draft.nextAppendRank += 1;
      draft.sectionByKey.set(item.key, fallbackSection);
    }
  }
}

function promoteKeysToTopUnread(
  draft: OrderDraft,
  keys: readonly string[],
): string[] {
  ensureUnreadSectionFirst(draft.sectionOrder);
  const surfacedKeys: string[] = [];
  for (const key of keys.toReversed()) {
    draft.minRank -= 1;
    draft.rankByKey.set(key, draft.minRank);
    draft.sectionByKey.set(key, INBOX_UNREAD_SECTION);
    surfacedKeys.push(key);
  }
  return surfacedKeys;
}

function reconcilePassiveOrder(
  prev: InboxOrderState,
  rawSections: readonly WorkbenchListSection[],
  unreadKeys: Set<string>,
): InboxReconcileResult {
  const draft = createOrderDraft(prev);
  const appended = appendUnseenItems(draft, rawSections);
  const changed = appended || prev.deferredUnreadKeys.size > 0;
  if (!changed && setsEqual(prev.knownUnreadKeys, unreadKeys)) {
    return { state: prev, surfacedKeys: [] };
  }
  return {
    state: {
      epochKey: prev.epochKey,
      rankByKey: draft.rankByKey,
      sectionByKey: draft.sectionByKey,
      sectionOrder: draft.sectionOrder,
      minRank: draft.minRank,
      nextAppendRank: draft.nextAppendRank,
      knownUnreadKeys: unreadKeys,
      deferredUnreadKeys: new Set(),
      animatingKeys: prev.animatingKeys,
      pillPulseSeq: prev.pillPulseSeq,
      lastSurfacedKeys: prev.lastSurfacedKeys,
      lastSurfacedSeq: prev.lastSurfacedSeq,
    },
    surfacedKeys: [],
  };
}

function mergeAnimatingKeys(
  prev: ReadonlySet<string>,
  surfacedKeys: readonly string[],
): ReadonlySet<string> {
  if (surfacedKeys.length === 0) return prev;
  const next = new Set(prev);
  for (const key of surfacedKeys) next.add(key);
  return next;
}

export function clearInboxAnimatingKey(
  prev: InboxOrderState,
  key: string,
): InboxOrderState {
  if (!prev.animatingKeys.has(key)) return prev;
  const next = new Set(prev.animatingKeys);
  next.delete(key);
  return { ...prev, animatingKeys: next };
}

function applyIncomingUnreadBatch(
  draft: OrderDraft,
  rawSections: readonly WorkbenchListSection[],
  ctx: {
    readonly newlyUnread: readonly string[];
    readonly deferredUnreadKeys: Set<string>;
    readonly listScrolledDown: boolean;
  },
): { readonly surfacedKeys: string[]; readonly bumped: boolean } {
  if (ctx.listScrolledDown) {
    const bumped = ctx.deferredUnreadKeys.size > 0;
    for (const key of ctx.newlyUnread) ctx.deferredUnreadKeys.add(key);
    parkDeferredNewItems(draft, rawSections, ctx.newlyUnread);
    return { surfacedKeys: [], bumped };
  }
  const surfacedKeys = promoteKeysToTopUnread(draft, ctx.newlyUnread);
  for (const key of surfacedKeys) ctx.deferredUnreadKeys.delete(key);
  return { surfacedKeys, bumped: false };
}

function resolveSurfacedMeta(
  prev: InboxOrderState,
  surfacedKeys: readonly string[],
): Pick<
  InboxOrderState,
  "animatingKeys" | "lastSurfacedKeys" | "lastSurfacedSeq"
> {
  if (surfacedKeys.length === 0) {
    return {
      animatingKeys: prev.animatingKeys,
      lastSurfacedKeys: prev.lastSurfacedKeys,
      lastSurfacedSeq: prev.lastSurfacedSeq,
    };
  }
  return {
    animatingKeys: mergeAnimatingKeys(prev.animatingKeys, surfacedKeys),
    lastSurfacedKeys: surfacedKeys,
    lastSurfacedSeq: prev.lastSurfacedSeq + 1,
  };
}

export function reconcileInboxOrderState(
  prev: InboxOrderState,
  rawSections: readonly WorkbenchListSection[],
  opts: {
    readonly epochKey: string;
    readonly trackIncomingUnread: boolean;
    readonly listScrolledDown: boolean;
  },
): InboxReconcileResult {
  if (prev.epochKey !== opts.epochKey) {
    return {
      state: createInboxOrderState(opts.epochKey, rawSections),
      surfacedKeys: [],
    };
  }
  const unreadKeys = collectUnreadKeys(rawSections);
  if (!opts.trackIncomingUnread) {
    return reconcilePassiveOrder(prev, rawSections, unreadKeys);
  }

  const draft = createOrderDraft(prev);
  const newlyUnread = Array.from(unreadKeys).filter(
    (key) => !prev.knownUnreadKeys.has(key),
  );
  const deferredUnreadKeys = new Set(
    Array.from(prev.deferredUnreadKeys).filter((key) => unreadKeys.has(key)),
  );
  let changed = deferredUnreadKeys.size !== prev.deferredUnreadKeys.size;
  let pillPulseSeq = prev.pillPulseSeq;
  let surfacedKeys: string[] = [];

  if (newlyUnread.length > 0) {
    changed = true;
    const batch = applyIncomingUnreadBatch(draft, rawSections, {
      newlyUnread,
      deferredUnreadKeys,
      listScrolledDown: opts.listScrolledDown,
    });
    surfacedKeys = batch.surfacedKeys;
    if (batch.bumped) pillPulseSeq += 1;
  }

  const skipKeys = newlyUnread.length > 0 ? new Set(newlyUnread) : undefined;
  if (appendUnseenItems(draft, rawSections, skipKeys)) changed = true;
  if (!changed && setsEqual(prev.knownUnreadKeys, unreadKeys)) {
    return { state: prev, surfacedKeys: [] };
  }

  return {
    state: {
      epochKey: opts.epochKey,
      rankByKey: draft.rankByKey,
      sectionByKey: draft.sectionByKey,
      sectionOrder: draft.sectionOrder,
      minRank: draft.minRank,
      nextAppendRank: draft.nextAppendRank,
      knownUnreadKeys: unreadKeys,
      deferredUnreadKeys,
      pillPulseSeq,
      ...resolveSurfacedMeta(prev, surfacedKeys),
    },
    surfacedKeys,
  };
}

export function flushDeferredInboxUnread(
  prev: InboxOrderState,
  rawSections: readonly WorkbenchListSection[],
): InboxReconcileResult {
  if (prev.deferredUnreadKeys.size === 0) {
    return { state: prev, surfacedKeys: [] };
  }
  const unreadKeys = collectUnreadKeys(rawSections);
  const toPromote = Array.from(prev.deferredUnreadKeys).filter((key) =>
    unreadKeys.has(key),
  );
  if (toPromote.length === 0) {
    return {
      state: { ...prev, deferredUnreadKeys: new Set() },
      surfacedKeys: [],
    };
  }
  const draft = createOrderDraft(prev);
  const surfacedKeys = promoteKeysToTopUnread(draft, toPromote);
  return {
    state: {
      ...prev,
      rankByKey: draft.rankByKey,
      sectionByKey: draft.sectionByKey,
      sectionOrder: draft.sectionOrder,
      minRank: draft.minRank,
      deferredUnreadKeys: new Set(),
      animatingKeys: mergeAnimatingKeys(prev.animatingKeys, surfacedKeys),
      lastSurfacedKeys: surfacedKeys,
      lastSurfacedSeq: prev.lastSurfacedSeq + 1,
    },
    surfacedKeys,
  };
}

export function projectInboxOrderSections(
  rawSections: readonly WorkbenchListSection[],
  state: InboxOrderState,
): WorkbenchListSection[] {
  const buckets = new Map<string | null, WorkbenchItem[]>();
  for (const section of rawSections) {
    for (const item of section.items) {
      const title = state.sectionByKey.get(item.key) ?? section.title;
      const list = buckets.get(title);
      if (list) list.push(item);
      else buckets.set(title, [item]);
    }
  }
  const out: WorkbenchListSection[] = [];
  for (const title of state.sectionOrder) {
    const list = buckets.get(title);
    if (!list || list.length === 0) continue;
    list.sort(
      (a, b) =>
        (state.rankByKey.get(a.key) ?? 0) - (state.rankByKey.get(b.key) ?? 0),
    );
    out.push({ title, items: list });
  }
  return out;
}

export interface UseInboxIncomingResult {
  readonly sections: readonly WorkbenchListSection[];
  readonly deferredUnreadCount: number;
  readonly pillPulseSeq: number;
  readonly incomingAnimKeys: ReadonlySet<string>;
  readonly onListMount: (el: HTMLElement | null) => void;
  readonly onListScrollTop: (scrollTop: number) => void;
  readonly onRevealIncoming: () => void;
}

export function useInboxIncomingSections(opts: {
  readonly rawSections: readonly WorkbenchListSection[];
  readonly epochKey: string;
  readonly trackIncomingUnread: boolean;
}): UseInboxIncomingResult {
  const listScrollRef = useRef<HTMLElement | null>(null);
  const scrolledDownRef = useRef(false);
  const rawSectionsRef = useRef(opts.rawSections);

  const [orderState, setOrderState] = useState<InboxOrderState>(() =>
    createInboxOrderState(opts.epochKey, opts.rawSections),
  );
  const clearTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(
    new Map(),
  );

  const scheduleAnimClear = useCallback((keys: readonly string[]) => {
    for (const key of keys) {
      const existing = clearTimersRef.current.get(key);
      if (existing !== undefined) clearTimeout(existing);
      const timer = setTimeout(() => {
        clearTimersRef.current.delete(key);
        setOrderState((prev) => clearInboxAnimatingKey(prev, key));
      }, INCOMING_ANIM_CLEAR_MS);
      clearTimersRef.current.set(key, timer);
    }
  }, []);

  useEffect(() => {
    rawSectionsRef.current = opts.rawSections;
  }, [opts.rawSections]);

  useEffect(
    () => () => {
      for (const timer of clearTimersRef.current.values()) clearTimeout(timer);
      clearTimersRef.current.clear();
    },
    [],
  );

  useEffect(() => {
    if (orderState.lastSurfacedSeq === 0) return;
    scheduleAnimClear(orderState.lastSurfacedKeys);
  }, [
    orderState.lastSurfacedSeq,
    orderState.lastSurfacedKeys,
    scheduleAnimClear,
  ]);

  useEffect(() => {
    const isScrolledDown =
      (listScrollRef.current?.scrollTop ?? 0) > INBOX_TOP_SCROLL_THRESHOLD_PX ||
      scrolledDownRef.current;
    setOrderState(
      (prev) =>
        reconcileInboxOrderState(prev, opts.rawSections, {
          epochKey: opts.epochKey,
          trackIncomingUnread: opts.trackIncomingUnread,
          listScrolledDown: isScrolledDown,
        }).state,
    );
  }, [opts.rawSections, opts.epochKey, opts.trackIncomingUnread]);

  const flushNow = useCallback((scrollToTop: boolean) => {
    setOrderState(
      (prev) => flushDeferredInboxUnread(prev, rawSectionsRef.current).state,
    );
    if (scrollToTop && listScrollRef.current) {
      scrolledDownRef.current = false;
      const reduced =
        typeof window !== "undefined" &&
        window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      const scrollEl = listScrollRef.current;
      requestAnimationFrame(() => {
        scrollEl.scrollTo({
          top: 0,
          behavior: reduced ? "auto" : "smooth",
        });
      });
    }
  }, []);

  const onListMount = useCallback((el: HTMLElement | null) => {
    listScrollRef.current = el;
  }, []);

  const onListScrollTop = useCallback(
    (scrollTop: number) => {
      const nowDown = scrollTop > INBOX_TOP_SCROLL_THRESHOLD_PX;
      const wasDown = scrolledDownRef.current;
      scrolledDownRef.current = nowDown;
      if (wasDown && !nowDown && orderState.deferredUnreadKeys.size > 0) {
        flushNow(false);
      }
    },
    [orderState.deferredUnreadKeys.size, flushNow],
  );

  const onRevealIncoming = useCallback(() => {
    flushNow(true);
  }, [flushNow]);

  const effectiveState =
    orderState.epochKey === opts.epochKey
      ? orderState
      : createInboxOrderState(opts.epochKey, opts.rawSections);

  const sections = useMemo(
    () => projectInboxOrderSections(opts.rawSections, effectiveState),
    [opts.rawSections, effectiveState],
  );

  return {
    sections,
    deferredUnreadCount: opts.trackIncomingUnread
      ? effectiveState.deferredUnreadKeys.size
      : 0,
    pillPulseSeq: effectiveState.pillPulseSeq,
    incomingAnimKeys: effectiveState.animatingKeys,
    onListMount,
    onListScrollTop,
    onRevealIncoming,
  };
}
