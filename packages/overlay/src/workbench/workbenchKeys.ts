/**
 * Keyboard shortcut rules and navigation predicates for the Workbench dialog.
 */
import type { KeyboardEvent } from "react";
import { isCoarsePointer, readVisualViewport } from "../viewport.ts";
import {
  matchStepDeltaForKey,
  type WorkbenchItem,
  type WorkbenchListSection,
  type WorkbenchView,
} from "./workbenchModel.ts";
import { resolveActiveThreadOptions } from "./workbenchSnippets.ts";
import { readActiveUndoToast } from "../state/undoStore.ts";
import type { WorkbenchContextValue } from "./useCommandSheet.ts";

type Delta = -1 | 1;
type KeyDeltas = Readonly<Record<string, Delta>>;

const WORKBENCH_TABS = ["inbox", "waiting", "hubs", "search"] as const;
const CTRL_MOVE_KEYS: KeyDeltas = { j: 1, k: -1 };
const ARROW_MOVE_KEYS: KeyDeltas = { ArrowDown: 1, ArrowUp: -1 };
const ALT_TAB_KEYS: KeyDeltas = { ArrowLeft: -1, ArrowRight: 1 };
const BRACKET_TAB_KEYS: KeyDeltas = { "[": -1, "]": 1 };

export const isPhoneViewport = (): boolean => readVisualViewport().narrow;

type KeyModifiers = Pick<
  globalThis.KeyboardEvent,
  "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey"
>;

/** Marks a key as handled so neither the dialog nor the page sees it again. */
export function consumeKey(ev: KeyboardEvent, opts?: { native: true }): true {
  ev.preventDefault();
  ev.stopPropagation();
  if (opts?.native) ev.nativeEvent.stopImmediatePropagation();
  return true;
}

export function listMoveDeltaForKey(ev: KeyModifiers): Delta | 0 {
  if (ev.metaKey || ev.altKey || ev.shiftKey) return 0;
  if (ev.ctrlKey) return CTRL_MOVE_KEYS[ev.key.toLowerCase()] ?? 0;
  return ARROW_MOVE_KEYS[ev.key] ?? 0;
}

const isPlainCtrlKey = (ev: KeyModifiers, key: string): boolean =>
  ev.ctrlKey &&
  !ev.metaKey &&
  !ev.altKey &&
  !ev.shiftKey &&
  ev.key.toLowerCase() === key;

export const isEnterPaneKey = (ev: KeyModifiers): boolean =>
  isPlainCtrlKey(ev, "l");

export const isShiftTab = (ev: KeyModifiers): boolean =>
  ev.key === "Tab" && ev.shiftKey && !ev.ctrlKey && !ev.metaKey && !ev.altKey;

const PANE_FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

function findFirstPaneFocusable(pane: Element): HTMLElement | null {
  for (const el of pane.querySelectorAll(PANE_FOCUSABLE_SELECTOR)) {
    if (
      el instanceof HTMLElement &&
      el.offsetParent !== null &&
      !el.hasAttribute("hidden") &&
      !el.closest("[inert]")
    ) {
      return el;
    }
  }
  return null;
}

export function isPaneReturnSearchKey(
  ev: KeyModifiers & { readonly target?: EventTarget | null },
): boolean {
  if (isPlainCtrlKey(ev, "h")) return true;
  if (!isShiftTab(ev)) return false;
  if (!(ev.target instanceof Element)) return true;
  const pane = ev.target.closest(".cw-pane");
  if (!pane || ev.target === pane) return true;
  if (ev.target.matches(".cw-reply textarea")) return true;
  const first = findFirstPaneFocusable(pane);
  return !first || ev.target === first || first.contains(ev.target);
}

/** Steps with wraparound; an unknown current entry starts from the first one. */
export function stepThrough<T>(
  list: readonly T[],
  current: T | null,
  delta: number,
): T | null {
  const idx = current === null ? -1 : list.indexOf(current);
  const next = idx < 0 ? 0 : (idx + delta + list.length) % list.length;
  return list[next] ?? null;
}

export function resolveTabSwitchForKey(
  ev: KeyModifiers,
  current: WorkbenchView,
  allowBracket: boolean,
): WorkbenchView | null {
  if (ev.metaKey || ev.shiftKey) return null;
  if (ev.ctrlKey) {
    return (!ev.altKey && WORKBENCH_TABS[Number(ev.key) - 1]) || null;
  }
  const bracketDelta = allowBracket ? BRACKET_TAB_KEYS[ev.key] : undefined;
  const delta = ev.altKey ? ALT_TAB_KEYS[ev.key] : bracketDelta;
  return delta ? stepThrough(WORKBENCH_TABS, current, delta) : null;
}

/** Rows and buttons take clicks without taking focus from the search input. */
export function keepSearchFocus(ev: { preventDefault: () => void }): void {
  if (!isCoarsePointer()) ev.preventDefault();
}

type DialogKeyEvent = KeyboardEvent<HTMLDialogElement>;
type DialogKeyRule = (
  ev: DialogKeyEvent,
  ctx: WorkbenchContextValue,
) => boolean;

const isWithin = (ev: DialogKeyEvent, selector: string): boolean =>
  ev.target instanceof Element && ev.target.closest(selector) !== null;

const isTextArea = (ev: DialogKeyEvent): boolean =>
  ev.target instanceof HTMLTextAreaElement;

const isEditable = (ev: DialogKeyEvent): boolean =>
  ev.target instanceof HTMLElement &&
  (ev.target.isContentEditable ||
    ["INPUT", "TEXTAREA", "SELECT"].includes(ev.target.tagName));

const hasCommandModifier = (ev: DialogKeyEvent): boolean =>
  ev.metaKey || ev.ctrlKey || ev.altKey;

const undoArchive: DialogKeyRule = (ev, { model, handlers }) => {
  const isUndo =
    (ev.metaKey || ev.ctrlKey) && !ev.shiftKey && ev.key.toLowerCase() === "z";
  const canUndo = model.isHubsView && readActiveUndoToast("hubs") !== null;
  if (!isUndo || !canUndo || isEditable(ev)) return false;
  ev.preventDefault();
  handlers.undoArchive();
  return true;
};

const switchTab: DialogKeyRule = (ev, { model, handlers }) => {
  if (isTextArea(ev)) return false;
  const { view, query } = model.state;
  const next = resolveTabSwitchForKey(ev, view, !isEditable(ev) || !query);
  if (!next) return false;
  handlers.changeView(next);
  return consumeKey(ev);
};

const stepMatch: DialogKeyRule = (ev, { onStepMatch }) => {
  const delta = matchStepDeltaForKey(ev);
  if (delta === 0 || !onStepMatch) return false;
  onStepMatch(delta);
  return consumeKey(ev);
};

const crossPane: DialogKeyRule = (ev, { handlers }) => {
  if (isWithin(ev, ".cw-pane")) {
    if (!isPaneReturnSearchKey(ev)) return false;
    handlers.focusSearch();
    return consumeKey(ev, { native: true });
  }
  const rightFromList = ev.key === "ArrowRight" && isWithin(ev, ".cw-list");
  if (!isEnterPaneKey(ev) && !rightFromList) return false;
  handlers.enterPane();
  return consumeKey(ev);
};

const cycleUnread: DialogKeyRule = (ev, { handlers }) => {
  if (ev.key.toLowerCase() !== "u") return false;
  if (hasCommandModifier(ev) || isEditable(ev)) return false;
  handlers.cycleUnread(ev.shiftKey ? "target" : "global");
  return consumeKey(ev);
};

const pickByNumber: DialogKeyRule = (ev, { model, handlers }) => {
  const { selected, active, isHubsView } = model;
  if (hasCommandModifier(ev) || isEditable(ev) || isPhoneViewport()) {
    return false;
  }
  if (isHubsView || selected?.kind !== "thread") return false;
  const options = resolveActiveThreadOptions({
    resolved: selected.resolved,
    options: selected.options,
    messages: selected.messages,
    hasOlderMessages: selected.hasOlderMessages,
    hasPendingReply: active.pending.some((entry) => entry.status !== "failed"),
  });
  const option = options[Number(ev.key) - 1];
  if (!option || active.draft.trim()) return false;
  ev.preventDefault();
  handlers.pickOption(option);
  return true;
};

const moveList: DialogKeyRule = (ev, { handlers }) => {
  const delta = listMoveDeltaForKey(ev);
  if (delta === 0 || (isTextArea(ev) && !ev.ctrlKey)) return false;
  handlers.moveActiveList(delta);
  return consumeKey(ev);
};

const openSelected: DialogKeyRule = (ev, { model, handlers }) => {
  if (!model.selected && !model.isHubsView) return false;
  handlers.activateActive();
  return consumeKey(ev);
};

const openByCommand: DialogKeyRule = (ev, ctx) =>
  ev.key === "Enter" &&
  (ev.metaKey || ev.ctrlKey) &&
  !isTextArea(ev) &&
  openSelected(ev, ctx);

const openFromList: DialogKeyRule = (ev, ctx) =>
  ev.key === "Enter" &&
  !ev.shiftKey &&
  !hasCommandModifier(ev) &&
  (ev.target === ev.currentTarget || isWithin(ev, ".cw-list")) &&
  openSelected(ev, ctx);

/** An open filter menu owns the arrow keys and Enter. */
const deferToFilterMenu: DialogKeyRule = (_ev, { model }) =>
  model.state.openFilterMenu !== null;

const DIALOG_KEY_RULES: readonly DialogKeyRule[] = [
  undoArchive,
  openByCommand,
  switchTab,
  stepMatch,
  crossPane,
  deferToFilterMenu,
  cycleUnread,
  pickByNumber,
  moveList,
  openFromList,
];

export function handleWorkbenchDialogKeyDown(
  ev: DialogKeyEvent,
  ctx: WorkbenchContextValue,
): void {
  if (ev.nativeEvent.isComposing) return;
  DIALOG_KEY_RULES.some((rule) => rule(ev, ctx));
}

// ── Sticky Inbox row ordering & Hybrid incoming unread reducer ──

const INBOX_UNREAD_SECTION = "Unread";

export interface InboxOrderState {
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

function setsEqual(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const key of a) if (!b.has(key)) return false;
  return true;
}

const cloneDraft = (prev: InboxOrderState): OrderDraft => ({
  rankByKey: new Map(prev.rankByKey),
  sectionByKey: new Map(prev.sectionByKey),
  sectionOrder: [...prev.sectionOrder],
  minRank: prev.minRank,
  nextAppendRank: prev.nextAppendRank,
});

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

function ensureSectionPosition(
  order: Array<string | null>,
  target: string | null,
): void {
  if (target === INBOX_UNREAD_SECTION) {
    const idx = order.indexOf(INBOX_UNREAD_SECTION);
    if (idx !== 0) {
      if (idx > 0) order.splice(idx, 1);
      order.unshift(INBOX_UNREAD_SECTION);
    }
    return;
  }
  if (!order.includes(target)) order.push(target);
}

function promoteKeysToTop(
  draft: OrderDraft,
  keys: readonly string[],
  rawSectionByKey: ReadonlyMap<string, string | null>,
): string[] {
  const surfaced: string[] = [];
  for (const key of keys.toReversed()) {
    const target = rawSectionByKey.get(key) ?? INBOX_UNREAD_SECTION;
    ensureSectionPosition(draft.sectionOrder, target);
    draft.minRank -= 1;
    draft.rankByKey.set(key, draft.minRank);
    draft.sectionByKey.set(key, target);
    surfaced.push(key);
  }
  return surfaced;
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

export function createInboxOrderState(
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

export function clearAnimatingKey(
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
  const surfaced = promoteKeysToTop(
    draft,
    ctx.newlyUnread,
    collectRawSectionByKey(rawSections),
  );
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

export function reconcileInboxOrderState(
  prev: InboxOrderState,
  rawSections: readonly WorkbenchListSection[],
  opts: { readonly epochKey: string; readonly trackIncomingUnread: boolean },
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
    (k) => !prev.knownUnreadKeys.has(k),
  );
  const deferred = new Set(
    Array.from(prev.deferredUnreadKeys).filter((k) => unreadKeys.has(k)),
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
          animatingKeys: new Set([...prev.animatingKeys, ...surfaced]),
          lastSurfacedKeys: surfaced,
          lastSurfacedSeq: prev.lastSurfacedSeq + 1,
        }
      : {}),
  };
}

export function flushDeferredInboxUnread(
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
    animatingKeys: new Set([...base.animatingKeys, ...surfaced]),
    lastSurfacedKeys: surfaced,
    lastSurfacedSeq: base.lastSurfacedSeq + 1,
    ...(opts.fromRevealPill ? { lastRevealSeq: base.lastRevealSeq + 1 } : {}),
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
        (state.rankByKey.get(a.key) ?? Number.MAX_SAFE_INTEGER) -
        (state.rankByKey.get(b.key) ?? Number.MAX_SAFE_INTEGER),
    );
    out.push({ title, items: list });
  }
  return out;
}
