/**
 * Single-owner state machine for Inbox sticky row ordering and Hybrid incoming
 * unread handling: settles order synchronously during render (one commit per
 * reply), preserves `unread -> read` row positions under the cursor, promotes
 * incoming unread rows when at scroll top, and defers them behind the floating
 * `↑ N new unread` pill when scrolled down.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  WorkbenchItem,
  WorkbenchListSection,
} from "../workbench/workbenchModel.ts";
import { prefersReducedMotion } from "./surfaceMotion.ts";

const INBOX_UNREAD_SECTION = "Unread";
const TOP_SCROLL_THRESHOLD_PX = 8;
const INCOMING_ANIM_CLEAR_MS = 1150;

interface InboxOrderState {
  readonly epochKey: string;
  readonly scrolledDown: boolean;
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
  readonly lastRevealSeq: number;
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
  const unread = new Set<string>();
  for (const s of rawSections) {
    for (const item of s.items) if (item.unread) unread.add(item.key);
  }
  return unread;
}

function collectRawSectionByKey(
  rawSections: readonly WorkbenchListSection[],
): Map<string, string | null> {
  const map = new Map<string, string | null>();
  for (const s of rawSections) {
    for (const item of s.items) map.set(item.key, s.title);
  }
  return map;
}

function createInboxOrderState(
  epochKey: string,
  rawSections: readonly WorkbenchListSection[],
): InboxOrderState {
  const draft: OrderDraft = {
    rankByKey: new Map(),
    sectionByKey: new Map(),
    sectionOrder: [],
    minRank: 0,
    nextAppendRank: 0,
  };
  appendUnseenItems(draft, rawSections);
  return {
    epochKey,
    scrolledDown: false,
    ...draft,
    knownUnreadKeys: collectUnreadKeys(rawSections),
    deferredUnreadKeys: new Set(),
    animatingKeys: new Set(),
    pillPulseSeq: 0,
    lastSurfacedKeys: [],
    lastSurfacedSeq: 0,
    lastRevealSeq: 0,
  };
}

function setsEqual(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const key of a) if (!b.has(key)) return false;
  return true;
}

function cloneDraft(prev: InboxOrderState): OrderDraft {
  return {
    rankByKey: new Map(prev.rankByKey),
    sectionByKey: new Map(prev.sectionByKey),
    sectionOrder: [...prev.sectionOrder],
    minRank: prev.minRank,
    nextAppendRank: prev.nextAppendRank,
  };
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
  const fallback = draft.sectionOrder.at(-1) ?? INBOX_UNREAD_SECTION;
  const newlySet = new Set(newlyUnread);
  for (const section of rawSections) {
    for (const item of section.items) {
      if (!newlySet.has(item.key) || draft.rankByKey.has(item.key)) continue;
      if (!draft.sectionOrder.includes(fallback)) {
        draft.sectionOrder.push(fallback);
      }
      draft.rankByKey.set(item.key, draft.nextAppendRank);
      draft.nextAppendRank += 1;
      draft.sectionByKey.set(item.key, fallback);
    }
  }
}

function ensureSectionPosition(
  sectionOrder: Array<string | null>,
  target: string | null,
): void {
  if (target === INBOX_UNREAD_SECTION) {
    const existing = sectionOrder.indexOf(INBOX_UNREAD_SECTION);
    if (existing !== 0) {
      if (existing > 0) sectionOrder.splice(existing, 1);
      sectionOrder.unshift(INBOX_UNREAD_SECTION);
    }
    return;
  }
  if (!sectionOrder.includes(target)) sectionOrder.push(target);
}

function promoteKeysToTop(
  draft: OrderDraft,
  keys: readonly string[],
  rawSectionByKey: ReadonlyMap<string, string | null>,
): string[] {
  const surfaced: string[] = [];
  for (const key of keys.toReversed()) {
    const targetSection = rawSectionByKey.get(key) ?? INBOX_UNREAD_SECTION;
    ensureSectionPosition(draft.sectionOrder, targetSection);
    draft.minRank -= 1;
    draft.rankByKey.set(key, draft.minRank);
    draft.sectionByKey.set(key, targetSection);
    surfaced.push(key);
  }
  return surfaced;
}

function mergeAnimatingKeys(
  prev: ReadonlySet<string>,
  surfaced: readonly string[],
): ReadonlySet<string> {
  return surfaced.length === 0 ? prev : new Set([...prev, ...surfaced]);
}

function clearAnimatingKey(
  prev: InboxOrderState,
  key: string,
): InboxOrderState {
  if (!prev.animatingKeys.has(key)) return prev;
  const next = new Set(prev.animatingKeys);
  next.delete(key);
  return { ...prev, animatingKeys: next };
}

function applyIncomingBatch(
  draft: OrderDraft,
  rawSections: readonly WorkbenchListSection[],
  ctx: {
    readonly newlyUnread: readonly string[];
    readonly deferred: Set<string>;
    readonly scrolledDown: boolean;
  },
): { readonly surfaced: string[]; readonly bumped: boolean } {
  if (ctx.scrolledDown) {
    const bumped = ctx.deferred.size > 0;
    for (const key of ctx.newlyUnread) ctx.deferred.add(key);
    parkDeferredNewItems(draft, rawSections, ctx.newlyUnread);
    return { surfaced: [], bumped };
  }
  const rawSectionByKey = collectRawSectionByKey(rawSections);
  const surfaced = promoteKeysToTop(draft, ctx.newlyUnread, rawSectionByKey);
  for (const key of surfaced) ctx.deferred.delete(key);
  return { surfaced, bumped: false };
}

function reconcilePassiveOrder(
  prev: InboxOrderState,
  rawSections: readonly WorkbenchListSection[],
  unreadKeys: Set<string>,
): InboxOrderState {
  const draft = cloneDraft(prev);
  const appended = appendUnseenItems(draft, rawSections);
  if (
    !appended &&
    prev.deferredUnreadKeys.size === 0 &&
    setsEqual(prev.knownUnreadKeys, unreadKeys)
  ) {
    return prev;
  }
  return {
    ...prev,
    ...draft,
    knownUnreadKeys: unreadKeys,
    deferredUnreadKeys: new Set(),
  };
}

function reconcileInboxOrderState(
  prev: InboxOrderState,
  rawSections: readonly WorkbenchListSection[],
  opts: {
    readonly epochKey: string;
    readonly trackIncomingUnread: boolean;
  },
): InboxOrderState {
  if (prev.epochKey !== opts.epochKey) {
    return createInboxOrderState(opts.epochKey, rawSections);
  }
  const unreadKeys = collectUnreadKeys(rawSections);
  if (!opts.trackIncomingUnread) {
    return reconcilePassiveOrder(prev, rawSections, unreadKeys);
  }
  const draft = cloneDraft(prev);
  const newlyUnread = Array.from(unreadKeys).filter(
    (key) => !prev.knownUnreadKeys.has(key),
  );
  const deferred = new Set(
    Array.from(prev.deferredUnreadKeys).filter((key) => unreadKeys.has(key)),
  );
  let changed = deferred.size !== prev.deferredUnreadKeys.size;
  let pillPulseSeq = prev.pillPulseSeq;
  let surfaced: string[] = [];
  if (newlyUnread.length > 0) {
    changed = true;
    const batch = applyIncomingBatch(draft, rawSections, {
      newlyUnread,
      deferred,
      scrolledDown: prev.scrolledDown,
    });
    surfaced = batch.surfaced;
    if (batch.bumped) pillPulseSeq += 1;
  }
  const skip = newlyUnread.length > 0 ? new Set(newlyUnread) : undefined;
  if (appendUnseenItems(draft, rawSections, skip)) changed = true;
  if (!changed && setsEqual(prev.knownUnreadKeys, unreadKeys)) return prev;
  return {
    ...prev,
    ...draft,
    epochKey: opts.epochKey,
    knownUnreadKeys: unreadKeys,
    deferredUnreadKeys: deferred,
    pillPulseSeq,
    ...(surfaced.length > 0
      ? {
          animatingKeys: mergeAnimatingKeys(prev.animatingKeys, surfaced),
          lastSurfacedKeys: surfaced,
          lastSurfacedSeq: prev.lastSurfacedSeq + 1,
        }
      : {}),
  };
}

function flushDeferredInboxUnread(
  prev: InboxOrderState,
  rawSections: readonly WorkbenchListSection[],
  opts: { readonly fromRevealPill: boolean },
): InboxOrderState {
  const base = opts.fromRevealPill ? { ...prev, scrolledDown: false } : prev;
  if (base.deferredUnreadKeys.size === 0) return base;
  const unreadKeys = collectUnreadKeys(rawSections);
  const toPromote = Array.from(base.deferredUnreadKeys).filter((k) =>
    unreadKeys.has(k),
  );
  if (toPromote.length === 0) {
    return { ...base, deferredUnreadKeys: new Set() };
  }
  const draft = cloneDraft(base);
  const surfaced = promoteKeysToTop(
    draft,
    toPromote,
    collectRawSectionByKey(rawSections),
  );
  return {
    ...base,
    ...draft,
    deferredUnreadKeys: new Set(),
    animatingKeys: mergeAnimatingKeys(base.animatingKeys, surfaced),
    lastSurfacedKeys: surfaced,
    lastSurfacedSeq: base.lastSurfacedSeq + 1,
    ...(opts.fromRevealPill ? { lastRevealSeq: base.lastRevealSeq + 1 } : {}),
  };
}

function projectInboxOrderSections(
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
        (state.rankByKey.get(a.key) ?? Number.MAX_SAFE_INTEGER) -
        (state.rankByKey.get(b.key) ?? Number.MAX_SAFE_INTEGER),
    );
    out.push({ title, items: list });
  }
  return out;
}

export function useInboxIncomingSections(opts: {
  readonly rawSections: readonly WorkbenchListSection[];
  readonly epochKey: string;
  readonly trackIncomingUnread: boolean;
}) {
  const listScrollRef = useRef<HTMLElement | null>(null);
  const rawSectionsRef = useRef(opts.rawSections);
  const [orderState, setOrderState] = useState<InboxOrderState>(() =>
    createInboxOrderState(opts.epochKey, opts.rawSections),
  );
  const clearTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(
    new Map(),
  );

  // Settle synchronously during render so every incoming reply is ONE commit.
  const settled = reconcileInboxOrderState(orderState, opts.rawSections, {
    epochKey: opts.epochKey,
    trackIncomingUnread: opts.trackIncomingUnread,
  });
  if (settled !== orderState) setOrderState(settled);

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
    if (settled.lastSurfacedSeq === 0) return;
    for (const key of settled.lastSurfacedKeys) {
      const existing = clearTimersRef.current.get(key);
      if (existing !== undefined) clearTimeout(existing);
      clearTimersRef.current.set(
        key,
        setTimeout(() => {
          clearTimersRef.current.delete(key);
          setOrderState((prev) => clearAnimatingKey(prev, key));
        }, INCOMING_ANIM_CLEAR_MS),
      );
    }
  }, [settled.lastSurfacedSeq, settled.lastSurfacedKeys]);

  const onListMount = useCallback((el: HTMLElement | null) => {
    listScrollRef.current = el;
  }, []);

  const onListScrollTop = useCallback((scrollTop: number) => {
    const nowDown = scrollTop > TOP_SCROLL_THRESHOLD_PX;
    setOrderState((prev) => {
      if (prev.scrolledDown === nowDown) return prev;
      const next: InboxOrderState = { ...prev, scrolledDown: nowDown };
      if (!nowDown && prev.deferredUnreadKeys.size > 0) {
        return flushDeferredInboxUnread(next, rawSectionsRef.current, {
          fromRevealPill: false,
        });
      }
      return next;
    });
  }, []);

  const onRevealIncoming = useCallback(() => {
    setOrderState((prev) =>
      flushDeferredInboxUnread(prev, rawSectionsRef.current, {
        fromRevealPill: true,
      }),
    );
    const scrollEl = listScrollRef.current;
    if (!scrollEl) return;
    requestAnimationFrame(() => {
      scrollEl.scrollTo({
        top: 0,
        behavior: prefersReducedMotion() ? "auto" : "smooth",
      });
    });
  }, []);

  const sections = useMemo(
    () => projectInboxOrderSections(opts.rawSections, settled),
    [opts.rawSections, settled],
  );
  return {
    sections,
    deferredUnreadCount: opts.trackIncomingUnread
      ? settled.deferredUnreadKeys.size
      : 0,
    pillPulseSeq: settled.pillPulseSeq,
    revealSeq: settled.lastRevealSeq,
    incomingAnimKeys: settled.animatingKeys,
    onListMount,
    onListScrollTop,
    onRevealIncoming,
  };
}
