/**
 * Single-owner Top-Edge Console state machine (`reduceConsoleState`),
 * `useSyncExternalStore` store (`createConsoleStore`), direct shortcut trigger,
 * and pure view-model derivation (`deriveConsoleModel`).
 */
import { useCallback, useState } from "react";
import type { StatusSlot } from "../dock/dockGeometry.ts";
import { readLiveClock } from "../state/liveClock.ts";
import type { StatusVisibility } from "../state/overlayPrefs.ts";
import {
  createReducerStore,
  type ActionHandlers,
  type ActionOf,
  type ReducerStore,
} from "../state/storeUtils.ts";
import type { PastRevisionConsoleInfo } from "../store/presentation.ts";
import {
  extractThreadIdFromRunId,
  parseTs,
  type CalmRunSummary,
  type StatusPillAction,
  type StatusPillModel,
  type StatusPillTone,
  type StatusShelfItem,
} from "./statusTypes.ts";

export type ConsoleShortcutKind = "toggle_drawer" | "toggle_tuck";
export type RunFreshness = "fresh" | "aging" | "stale";

export interface ReplyShelfData {
  readonly key: string;
  readonly label: string;
  readonly action: StatusPillAction;
}

export interface ConsoleState {
  readonly drawerOpen: boolean;
  readonly tuckedForKey: string | null;
  readonly expandedForKey: string | null;
  readonly expandedRunId: string | null | undefined;
  readonly showEarlier: boolean;
  readonly dismissedReplies: ReadonlySet<string>;
  readonly copyFallback: { readonly key: string; readonly text: string } | null;
}

interface ConsoleActions {
  readonly toggle_drawer: { readonly hasDrawer: boolean };
  readonly close_drawer: object;
  readonly collapse: object;
  readonly tuck: { readonly attentionKey: string };
  readonly expand: { readonly attentionKey: string };
  readonly untuck_and_open: {
    readonly attentionKey: string;
    readonly hasDrawer: boolean;
  };
  readonly toggle_run: {
    readonly runId: string;
    readonly activeRunId: string | null;
  };
  readonly toggle_earlier: object;
  readonly set_copy_fallback: { readonly key: string; readonly text: string };
  readonly clear_copy_fallback: object;
  readonly dismiss_reply: { readonly key: string };
}

type ConsoleAction = ActionOf<ConsoleActions>;

export interface ConsoleStore extends ReducerStore<
  ConsoleState,
  ConsoleAction
> {
  readonly triggerShortcut: (kind: ConsoleShortcutKind) => void;
  readonly bindShortcutHandler: (
    handler: ((kind: ConsoleShortcutKind) => void) | null,
  ) => void;
}

export interface ConsoleViewModel {
  readonly primary: StatusPillModel | null;
  readonly shelves: readonly StatusShelfItem[];
  readonly pastRevision: PastRevisionConsoleInfo | null;
  readonly replyShelf: ReplyShelfData | null;
  readonly attentionKey: string;
  readonly hasDrawer: boolean;
  readonly showDrawer: boolean;
  readonly canRetract: boolean;
  readonly tucked: boolean;
  readonly copyFallbackText: string | null;
  readonly shellClass: string;
  readonly shellTone: StatusPillTone;
  readonly morphKey: string;
}

const MINUTE_MS = 60_000;
const INTERACTIVE_TOOL_KINDS = new Set([
  "cancel_pick",
  "cancel_capture",
  "undo_delete",
]);

const CLOSED_DRAWER_RESET = {
  drawerOpen: false,
  expandedRunId: undefined,
  showEarlier: false,
} as const;

export function createInitialConsoleState(): ConsoleState {
  return {
    ...CLOSED_DRAWER_RESET,
    tuckedForKey: null,
    expandedForKey: null,
    dismissedReplies: new Set(),
    copyFallback: null,
  };
}

const HANDLERS: ActionHandlers<ConsoleState, ConsoleActions> = {
  toggle_drawer: (state, { hasDrawer }) => {
    // Keep inner run/earlier folds frozen while the outer FoldShelf exits.
    if (state.drawerOpen) return { ...state, drawerOpen: false };
    return hasDrawer
      ? {
          ...state,
          drawerOpen: true,
          expandedRunId: undefined,
          showEarlier: false,
        }
      : state;
  },
  close_drawer: (state) =>
    state.drawerOpen ? { ...state, drawerOpen: false } : state,
  collapse: (state) =>
    state.drawerOpen || state.copyFallback
      ? { ...state, drawerOpen: false, copyFallback: null }
      : state,
  tuck: (state, { attentionKey }) => ({
    ...state,
    ...CLOSED_DRAWER_RESET,
    copyFallback: null,
    tuckedForKey: attentionKey,
    expandedForKey: null,
  }),
  expand: (state, { attentionKey }) =>
    state.tuckedForKey === null && state.expandedForKey === attentionKey
      ? state
      : { ...state, tuckedForKey: null, expandedForKey: attentionKey },
  untuck_and_open: (state, { attentionKey, hasDrawer }) => ({
    ...state,
    tuckedForKey: null,
    expandedForKey: attentionKey,
    drawerOpen: hasDrawer || state.drawerOpen,
    ...(hasDrawer && !state.drawerOpen
      ? { expandedRunId: undefined, showEarlier: false }
      : {}),
  }),
  toggle_run: (state, { runId, activeRunId }) => ({
    ...state,
    expandedRunId: activeRunId === runId ? null : runId,
  }),
  toggle_earlier: (state) => ({
    ...state,
    showEarlier: !state.showEarlier,
  }),
  set_copy_fallback: (state, { key, text }) => ({
    ...state,
    copyFallback: { key, text },
  }),
  clear_copy_fallback: (state) =>
    state.copyFallback ? { ...state, copyFallback: null } : state,
  dismiss_reply: (state, { key }) =>
    state.dismissedReplies.has(key)
      ? state
      : {
          ...state,
          dismissedReplies: new Set([...state.dismissedReplies, key]),
        },
};

export const reduceConsoleState = <K extends keyof ConsoleActions>(
  state: ConsoleState,
  action: ActionOf<ConsoleActions, K>,
): ConsoleState => HANDLERS[action.type](state, action);

export function createConsoleStore(): ConsoleStore {
  let shortcutHandler: ((kind: ConsoleShortcutKind) => void) | null = null;
  return {
    ...createReducerStore(createInitialConsoleState(), reduceConsoleState),
    triggerShortcut: (kind) => shortcutHandler?.(kind),
    bindShortcutHandler: (handler) => {
      shortcutHandler = handler;
    },
  };
}

// ── Run row, chip, slot, & view-model derivation helpers ──

export function resolveStatusSlotAttrs(slot: StatusSlot): {
  readonly edge: "top" | "bottom";
  readonly align: "left" | "center" | "right";
} {
  const edge = slot.startsWith("b") ? "bottom" : "top";
  if (slot.endsWith("l")) return { edge, align: "left" };
  return { edge, align: slot.endsWith("r") ? "right" : "center" };
}

export function resolveRunFreshness(
  run: CalmRunSummary,
  staleRunMinutes: number,
  nowMs: number = readLiveClock().nowMs,
): RunFreshness {
  if (run.state !== "running" || staleRunMinutes <= 0) return "fresh";
  const updatedMs = parseTs(run.updatedAt);
  if (updatedMs === null) return "fresh";
  const quietMs = Math.max(0, nowMs - updatedMs);
  if (quietMs >= staleRunMinutes * MINUTE_MS) return "stale";
  return quietMs >= Math.max(2, Math.floor(staleRunMinutes / 2)) * MINUTE_MS
    ? "aging"
    : "fresh";
}

const runThreadId = (run: CalmRunSummary): string | undefined =>
  run.threadId ?? extractThreadIdFromRunId(run.runId);

export const isRunCurrentlyOpen = (
  run: CalmRunSummary,
  openThreadId?: string | null,
): boolean => Boolean(openThreadId) && runThreadId(run) === openThreadId;

export const isRunJumpable = (
  run: CalmRunSummary,
  openThreadId?: string | null,
): boolean =>
  resolveRunAction(run) !== null && !isRunCurrentlyOpen(run, openThreadId);

export function resolveRunAction(run: CalmRunSummary): StatusPillAction | null {
  const threadId = runThreadId(run);
  if (threadId) return { kind: "open_thread", threadId };
  return run.href ? { kind: "navigate_href", href: run.href } : null;
}

export const shelfItemKey = (item: StatusShelfItem): string =>
  item.dismissKey ?? `${item.tone}:${item.text}`;

/** Shows the calm idle pill on top, with a passive notice as its shelf. */
function stackUnderIdle(
  status: StatusPillModel | null,
  idleStatus: StatusPillModel | null | undefined,
): StatusPillModel | null {
  if (
    !idleStatus ||
    !status ||
    status.busy ||
    status.drawerEnabled ||
    INTERACTIVE_TOOL_KINDS.has(status.action?.kind ?? "")
  ) {
    return null;
  }
  const { shelves = [], ...head } = status;
  const stacked = [head, ...shelves];
  return {
    ...idleStatus,
    ...(stacked.some((item) => item.bypassSuppress)
      ? { bypassSuppress: true }
      : {}),
    shelves: stacked,
  };
}

export function resolveUnsuppressedStatus(
  status: StatusPillModel | null,
  idleStatus: StatusPillModel | null | undefined,
  statusVisibility: StatusVisibility,
): StatusPillModel | null {
  if (statusVisibility === "hidden") {
    return status?.action && INTERACTIVE_TOOL_KINDS.has(status.action.kind)
      ? status
      : null;
  }
  if (statusVisibility === "active") return status;
  return stackUnderIdle(status, idleStatus) ?? status ?? idleStatus ?? null;
}

function buildReplyShelf(
  status: StatusPillModel | null,
  dismissed: ReadonlySet<string>,
): ReplyShelfData | null {
  if (!status?.secondaryLabel || !status.secondaryAction) return null;
  const suffix =
    status.secondaryAction.kind === "open_thread"
      ? status.secondaryAction.threadId
      : status.secondaryAction.kind;
  const key = `${status.secondaryLabel}:${suffix}`;
  return dismissed.has(key)
    ? null
    : { key, label: status.secondaryLabel, action: status.secondaryAction };
}

const isUrgentStatus = (s: StatusPillModel): boolean =>
  s.tone === "danger" ||
  (s.tone === "warn" && !s.busy) ||
  s.action?.kind === "reload_revision" ||
  s.action?.kind === "open_thread";

const isAttentionShelf = (item: StatusShelfItem): boolean =>
  item.tone === "danger" ||
  item.tone === "warn" ||
  Boolean(item.action || item.retryTarget || item.copyText);

function statusAttentionKey(status: StatusPillModel | null): string {
  if (!status) return "idle";
  const shelfKey = (status.shelves ?? [])
    .filter(isAttentionShelf)
    .map(shelfItemKey)
    .join("|");
  const secondaryKey = status.secondaryLabel ?? "";
  if (status.idle && !secondaryKey && !shelfKey) return "idle";
  const urgentKey = isUrgentStatus(status)
    ? `${status.tone}:${status.text}:${status.action?.kind ?? ""}`
    : "calm";
  return `${urgentKey}#${secondaryKey}#${shelfKey}`;
}

function isTucked(opts: {
  readonly hasAnyShelf: boolean;
  readonly statusVisibility: StatusVisibility;
  readonly attentionKey: string;
  readonly state: ConsoleState;
  readonly autoTuckEmptyIdle?: boolean;
}): boolean {
  const { state, attentionKey } = opts;
  if (state.tuckedForKey === attentionKey) return true;
  return (
    !opts.hasAnyShelf &&
    (opts.statusVisibility === "tucked" || opts.autoTuckEmptyIdle === true) &&
    state.expandedForKey !== attentionKey
  );
}

/**
 * Changes only when the console's width should morph: entering/leaving tucked
 * mode, or changing the tucked pill's text. Folds own all height transitions.
 */
function buildMorphKey(view: Omit<ConsoleViewModel, "morphKey">): string {
  const { primary, pastRevision, tucked } = view;
  if (!primary && !pastRevision) return "hidden";
  if (!tucked || !primary) return "expanded";
  const label = primary.calmLabel ?? primary.shortText ?? primary.text;
  const meta = primary.calmLabel ? (primary.elapsedText ?? "") : "";
  return `tucked:${label}:${meta}`;
}

export const hasStatusDrawer = (status: StatusPillModel | null): boolean =>
  Boolean(
    status?.drawerEnabled &&
    (status.runs?.length || status.drawerOfflineHandoff),
  );

const canRetractStatus = (status: StatusPillModel | null): boolean =>
  status !== null &&
  !status.dismissKey &&
  !INTERACTIVE_TOOL_KINDS.has(status.action?.kind ?? "");

const readCopyFallback = (
  { copyFallback }: ConsoleState,
  attentionKey: string,
): string | null =>
  copyFallback?.key === attentionKey ? copyFallback.text : null;

function resolveShellClass(tucked: boolean, isCard: boolean): string {
  if (tucked) return "tec ov-min0 ov-fg is-tucked";
  return isCard ? "tec ov-min0 ov-fg is-card" : "tec ov-min0 ov-fg";
}

export function deriveConsoleModel(opts: {
  readonly status: StatusPillModel | null;
  readonly pastRevision: PastRevisionConsoleInfo | null;
  readonly statusVisibility: StatusVisibility;
  readonly state: ConsoleState;
  readonly autoTuckEmptyIdle?: boolean;
}): ConsoleViewModel {
  const { status, pastRevision, statusVisibility, state, autoTuckEmptyIdle } =
    opts;
  const shelves = status?.shelves ?? [];
  const replyShelf = buildReplyShelf(status, state.dismissedReplies);
  const attentionKey = statusAttentionKey(status);
  const hasDrawer = hasStatusDrawer(status);
  const showDrawer = hasDrawer && state.drawerOpen;
  const copyFallbackText = status && readCopyFallback(state, attentionKey);
  const hasAnyShelf = [pastRevision, replyShelf, ...shelves].some(Boolean);
  const canRetract = canRetractStatus(status);
  const tucked =
    canRetract &&
    isTucked({
      hasAnyShelf,
      statusVisibility,
      attentionKey,
      state,
      autoTuckEmptyIdle,
    });
  const isCard = showDrawer || copyFallbackText !== null || hasAnyShelf;
  const view = {
    primary: status,
    shelves,
    pastRevision,
    replyShelf,
    attentionKey,
    hasDrawer,
    showDrawer,
    canRetract,
    tucked,
    copyFallbackText,
    shellClass: resolveShellClass(tucked, isCard),
    shellTone: status?.tone ?? "warn",
  } satisfies Omit<ConsoleViewModel, "morphKey">;
  return { ...view, morphKey: buildMorphKey(view) };
}

interface TrackedSlot {
  readonly key: string;
  readonly animateOnMount: boolean;
}

function pushExitingPrefix(
  ctx: {
    readonly prev: readonly TrackedSlot[];
    readonly startIdx: number;
    readonly activeSet: ReadonlySet<string>;
  },
  out: TrackedSlot[],
): number {
  let idx = ctx.startIdx;
  while (idx < ctx.prev.length) {
    const slot = ctx.prev[idx];
    if (!slot || ctx.activeSet.has(slot.key)) break;
    out.push(slot);
    idx += 1;
  }
  return idx;
}

function mergeTrackedSlots(
  prev: readonly TrackedSlot[],
  keys: readonly string[],
): readonly TrackedSlot[] | null {
  const prevByKey = new Map(prev.map((slot) => [slot.key, slot]));
  const activeSet = new Set(keys);
  const next: TrackedSlot[] = [];
  let prevIdx = 0;
  for (const key of keys) {
    prevIdx = pushExitingPrefix({ prev, startIdx: prevIdx, activeSet }, next);
    next.push(prevByKey.get(key) ?? { key, animateOnMount: true });
    if (prev[prevIdx]?.key === key) prevIdx += 1;
  }
  pushExitingPrefix({ prev, startIdx: prevIdx, activeSet }, next);
  const same =
    next.length === prev.length &&
    next.every((slot, i) => slot.key === prev[i]?.key);
  return same ? null : next;
}

export function useTrackedSlots<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
): {
  readonly slots: readonly TrackedSlot[];
  readonly activeByKey: ReadonlyMap<string, T>;
  readonly prune: (key: string) => void;
} {
  const [slots, setSlots] = useState<readonly TrackedSlot[]>(() =>
    items.map((item) => ({ key: keyOf(item), animateOnMount: false })),
  );
  const merged = mergeTrackedSlots(slots, items.map(keyOf));
  if (merged !== null) setSlots(merged);
  const activeByKey = new Map(items.map((item) => [keyOf(item), item]));
  const prune = useCallback((key: string): void => {
    setSlots((prev) => prev.filter((slot) => slot.key !== key));
  }, []);
  return { slots: merged ?? slots, activeByKey, prune };
}
