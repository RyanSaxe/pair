/**
 * Single-owner Top-Edge Console state machine (`reduceConsoleState`),
 * `useSyncExternalStore` store (`createConsoleStore`), direct shortcut trigger,
 * and pure view-model derivation (`deriveConsoleModel`).
 */
import type { StatusSlot } from "../dock/dockGeometry.ts";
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
  readonly drawerMorphTick: number;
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
    drawerMorphTick: 0,
    dismissedReplies: new Set(),
    copyFallback: null,
  };
}

const HANDLERS: ActionHandlers<ConsoleState, ConsoleActions> = {
  toggle_drawer: (state, { hasDrawer }) => {
    if (state.drawerOpen) return { ...state, ...CLOSED_DRAWER_RESET };
    return hasDrawer ? { ...state, drawerOpen: true } : state;
  },
  close_drawer: (state) =>
    state.drawerOpen ? { ...state, ...CLOSED_DRAWER_RESET } : state,
  collapse: (state) =>
    state.drawerOpen || state.copyFallback
      ? { ...state, ...CLOSED_DRAWER_RESET, copyFallback: null }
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
  }),
  toggle_run: (state, { runId, activeRunId }) => ({
    ...state,
    expandedRunId: activeRunId === runId ? null : runId,
    drawerMorphTick: state.drawerMorphTick + 1,
  }),
  toggle_earlier: (state) => ({
    ...state,
    showEarlier: !state.showEarlier,
    drawerMorphTick: state.drawerMorphTick + 1,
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
  nowMs: number = Date.now(),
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
  opts: {
    readonly hidden: boolean;
    readonly statusVisibility: StatusVisibility;
  },
): StatusPillModel | null {
  if (opts.hidden) return null;
  if (opts.statusVisibility === "hidden") {
    return status?.action && INTERACTIVE_TOOL_KINDS.has(status.action.kind)
      ? status
      : null;
  }
  if (opts.statusVisibility === "active") return status;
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
}): boolean {
  const { state, attentionKey } = opts;
  if (state.tuckedForKey === attentionKey) return true;
  return (
    !opts.hasAnyShelf &&
    opts.statusVisibility === "tucked" &&
    state.expandedForKey !== attentionKey
  );
}

const statusMorphParts = (s: StatusPillModel) => [
  s.tone,
  Boolean(s.busy),
  s.calmLabel,
  s.text,
  s.elapsedText,
  s.action?.kind,
  s.dismissKey,
  s.runs?.map(
    (r) => `${r.runId}:${r.state}:${r.recentSteps.length}:${r.currentStep}`,
  ),
];

/** Changes whenever the console's box should animate to a new size. */
function buildMorphKey(
  view: Omit<ConsoleViewModel, "morphKey">,
  drawerMorphTick: number,
): string {
  const { primary, pastRevision } = view;
  if (!primary && !pastRevision) return "hidden";
  return JSON.stringify([
    view.tucked,
    view.showDrawer,
    view.copyFallbackText !== null,
    primary && statusMorphParts(primary),
    view.shelves.map(
      (s) => `${shelfItemKey(s)}:${s.text}:${s.action?.kind ?? ""}`,
    ),
    pastRevision?.currentRevision,
    pastRevision?.latestRevision,
    view.replyShelf?.key,
    drawerMorphTick,
  ]);
}

const hasStatusDrawer = (status: StatusPillModel | null): boolean =>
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
}): ConsoleViewModel {
  const { status, pastRevision, statusVisibility, state } = opts;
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
    isTucked({ hasAnyShelf, statusVisibility, attentionKey, state });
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
  return { ...view, morphKey: buildMorphKey(view, state.drawerMorphTick) };
}
