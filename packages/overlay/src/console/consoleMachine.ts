/**
 * Single-owner Top-Edge Console state machine (`reduceConsoleState`),
 * `useSyncExternalStore` store (`createConsoleStore`), direct shortcut trigger,
 * and pure view-model derivation (`deriveConsoleModel`).
 */
import { useSyncExternalStore } from "react";
import type { StatusSlot } from "../dock/dockGeometry.ts";
import type { StatusVisibility } from "../state/overlayPrefs.ts";
import type { PastRevisionConsoleInfo } from "../store/presentation.ts";
import {
  extractThreadIdFromRunId,
  parseTs,
  type CalmRunSummary,
  type StatusPillAction,
  type StatusPillModel,
  type StatusPillTone,
  type StatusShelfItem,
} from "./statusModel.ts";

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

export type ConsoleAction =
  | { readonly type: "toggle_drawer"; readonly hasDrawer: boolean }
  | { readonly type: "close_drawer" }
  | { readonly type: "collapse" }
  | { readonly type: "tuck"; readonly attentionKey: string }
  | { readonly type: "expand"; readonly attentionKey: string }
  | {
      readonly type: "untuck_and_open";
      readonly attentionKey: string;
      readonly hasDrawer: boolean;
    }
  | {
      readonly type: "toggle_run";
      readonly runId: string;
      readonly activeRunId: string | null;
    }
  | { readonly type: "toggle_earlier" }
  | {
      readonly type: "set_copy_fallback";
      readonly key: string;
      readonly text: string;
    }
  | { readonly type: "clear_copy_fallback" }
  | { readonly type: "dismiss_reply"; readonly key: string };

export interface ConsoleStore {
  readonly getState: () => ConsoleState;
  readonly dispatch: (action: ConsoleAction) => void;
  readonly subscribe: (listener: () => void) => () => void;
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
const CHIP_TONE_CLASS: Readonly<Record<StatusPillTone, string>> = {
  accent: "tec-chip is-accent",
  ok: "tec-chip is-ok",
  warn: "tec-chip is-warn",
  danger: "tec-chip",
  neutral: "tec-chip",
};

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

function reduceDrawerAction(
  state: ConsoleState,
  action: ConsoleAction,
): ConsoleState | null {
  switch (action.type) {
    case "toggle_drawer": {
      const nextOpen = action.hasDrawer ? !state.drawerOpen : false;
      if (nextOpen === state.drawerOpen) return state;
      return nextOpen
        ? { ...state, drawerOpen: true }
        : { ...state, ...CLOSED_DRAWER_RESET };
    }
    case "close_drawer":
      return state.drawerOpen ? { ...state, ...CLOSED_DRAWER_RESET } : state;
    case "collapse":
      return state.drawerOpen || state.copyFallback !== null
        ? { ...state, ...CLOSED_DRAWER_RESET, copyFallback: null }
        : state;
    default:
      return null;
  }
}

function reduceRunListAction(
  state: ConsoleState,
  action: ConsoleAction,
): ConsoleState | null {
  if (action.type === "toggle_run") {
    return {
      ...state,
      expandedRunId: action.activeRunId === action.runId ? null : action.runId,
      drawerMorphTick: state.drawerMorphTick + 1,
    };
  }
  if (action.type === "toggle_earlier") {
    return {
      ...state,
      showEarlier: !state.showEarlier,
      drawerMorphTick: state.drawerMorphTick + 1,
    };
  }
  return null;
}

function reduceRetractAction(
  state: ConsoleState,
  action: ConsoleAction,
): ConsoleState | null {
  if (action.type === "tuck") {
    return {
      ...state,
      ...CLOSED_DRAWER_RESET,
      copyFallback: null,
      tuckedForKey: action.attentionKey,
      expandedForKey: null,
    };
  }
  if (action.type === "expand") {
    return state.tuckedForKey === null &&
      state.expandedForKey === action.attentionKey
      ? state
      : { ...state, tuckedForKey: null, expandedForKey: action.attentionKey };
  }
  if (action.type === "untuck_and_open") {
    return {
      ...state,
      tuckedForKey: null,
      expandedForKey: action.attentionKey,
      drawerOpen: action.hasDrawer ? true : state.drawerOpen,
    };
  }
  return null;
}

export function reduceConsoleState(
  state: ConsoleState,
  action: ConsoleAction,
): ConsoleState {
  const handled =
    reduceDrawerAction(state, action) ??
    reduceRunListAction(state, action) ??
    reduceRetractAction(state, action);
  if (handled !== null) return handled;
  if (action.type === "set_copy_fallback") {
    return {
      ...state,
      copyFallback: { key: action.key, text: action.text },
    };
  }
  if (action.type === "clear_copy_fallback") {
    return state.copyFallback === null
      ? state
      : { ...state, copyFallback: null };
  }
  if (action.type === "dismiss_reply") {
    return state.dismissedReplies.has(action.key)
      ? state
      : {
          ...state,
          dismissedReplies: new Set([...state.dismissedReplies, action.key]),
        };
  }
  return state;
}

export function createConsoleStore(): ConsoleStore {
  let state = createInitialConsoleState();
  const listeners = new Set<() => void>();
  let shortcutHandler: ((kind: ConsoleShortcutKind) => void) | null = null;
  return {
    getState: () => state,
    dispatch: (action: ConsoleAction): void => {
      const next = reduceConsoleState(state, action);
      if (next === state) return;
      state = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return (): void => {
        listeners.delete(listener);
      };
    },
    triggerShortcut: (kind: ConsoleShortcutKind): void => {
      shortcutHandler?.(kind);
    },
    bindShortcutHandler: (handler): void => {
      shortcutHandler = handler;
    },
  };
}

export const useConsoleStore = (store: ConsoleStore): ConsoleState =>
  useSyncExternalStore(store.subscribe, store.getState, store.getState);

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

export const isRunJumpable = (
  run: CalmRunSummary,
  openThreadId?: string | null,
): boolean => {
  const tid = runThreadId(run);
  return tid ? tid !== openThreadId : Boolean(run.href);
};

export const isRunCurrentlyOpen = (
  run: CalmRunSummary,
  openThreadId?: string | null,
): boolean => {
  const tid = runThreadId(run);
  return Boolean(tid && openThreadId && tid === openThreadId);
};

export function resolveRunAction(run: CalmRunSummary): StatusPillAction | null {
  const threadId = runThreadId(run);
  if (threadId) return { kind: "open_thread", threadId };
  return run.href ? { kind: "navigate_href", href: run.href } : null;
}

export function resolveChipClass(
  tone: StatusPillTone,
  opts?: { primary?: boolean; actionTone?: "accent" | "ok" | "neutral" },
): string {
  if (opts?.primary) {
    return tone === "danger" ? "tec-chip is-danger" : "tec-chip is-primary";
  }
  if (opts?.actionTone === "accent") return "tec-chip is-accent";
  if (opts?.actionTone === "ok") return "tec-chip is-ok";
  return CHIP_TONE_CLASS[tone];
}

export const hasInlineChips = (item: StatusShelfItem): boolean =>
  Boolean(
    item.retryTarget || item.copyText || (item.actionLabel && item.action),
  );

export const shelfItemKey = (item: StatusShelfItem): string =>
  item.dismissKey ?? `${item.tone}:${item.text}`;

function stackUnderIdle(
  status: StatusPillModel | null,
  idleStatus: StatusPillModel | null | undefined,
): StatusPillModel | null {
  if (!idleStatus || !status || status.busy || status.drawerEnabled) {
    return null;
  }
  const { shelves, ...head } = status;
  const stacked = shelves?.length ? [head, ...shelves] : [head];
  const bypassSuppress =
    Boolean(idleStatus.bypassSuppress) ||
    stacked.some((item) => Boolean(item.bypassSuppress));
  return {
    ...idleStatus,
    ...(bypassSuppress ? { bypassSuppress: true } : {}),
    shelves: [...(idleStatus.shelves ?? []), ...stacked],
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

function resolveTuckedFlag(opts: {
  canRetract: boolean;
  hasAnyShelf: boolean;
  statusVisibility: StatusVisibility;
  attentionKey: string;
  state: ConsoleState;
}): boolean {
  if (!opts.canRetract) return false;
  if (opts.state.tuckedForKey === opts.attentionKey) return true;
  if (opts.hasAnyShelf) return false;
  return (
    opts.statusVisibility === "tucked" &&
    opts.state.expandedForKey !== opts.attentionKey
  );
}

function buildConsoleMorphKey(opts: {
  readonly primary: StatusPillModel | null;
  readonly shelves: readonly StatusShelfItem[];
  readonly pastRevision: PastRevisionConsoleInfo | null;
  readonly replyShelfKey: string;
  readonly tucked: boolean;
  readonly showDrawer: boolean;
  readonly hasCopyFallback: boolean;
  readonly drawerMorphTick: number;
}): string {
  if (!opts.primary && !opts.pastRevision) return "hidden";
  const s = opts.primary;
  return JSON.stringify([
    opts.tucked,
    opts.showDrawer,
    opts.hasCopyFallback,
    s && [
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
    ],
    opts.shelves.map(
      (x) =>
        `${x.dismissKey ?? ""}:${x.tone}:${x.text}:${x.action?.kind ?? ""}`,
    ),
    opts.pastRevision?.currentRevision,
    opts.pastRevision?.latestRevision,
    opts.replyShelfKey,
    opts.drawerMorphTick,
  ]);
}

const hasStatusDrawer = (status: StatusPillModel | null): boolean =>
  Boolean(
    status?.drawerEnabled &&
    ((status.runs?.length ?? 0) > 0 || status.drawerOfflineHandoff === true),
  );

const canRetractStatus = (status: StatusPillModel | null): boolean =>
  Boolean(
    status &&
    !status.dismissKey &&
    !INTERACTIVE_TOOL_KINDS.has(status.action?.kind ?? ""),
  );

function resolveShellClass(tucked: boolean, isCard: boolean): string {
  if (tucked) return "tec is-tucked";
  return isCard ? "tec is-card" : "tec";
}

function resolveShellTone(
  status: StatusPillModel | null,
  pastRevision: PastRevisionConsoleInfo | null,
): StatusPillTone {
  if (status) return status.tone;
  return pastRevision ? "warn" : "neutral";
}

function resolveCopyFallback(
  status: StatusPillModel | null,
  copyFallback: ConsoleState["copyFallback"],
  attentionKey: string,
): string | null {
  return status && copyFallback?.key === attentionKey
    ? copyFallback.text
    : null;
}

export function deriveConsoleModel(opts: {
  readonly status: StatusPillModel | null;
  readonly pastRevision: PastRevisionConsoleInfo | null;
  readonly statusVisibility: StatusVisibility;
  readonly state: ConsoleState;
}): ConsoleViewModel {
  const { status, pastRevision, state } = opts;
  const shelves = status?.shelves ?? [];
  const replyShelf = buildReplyShelf(status, state.dismissedReplies);
  const attentionKey = statusAttentionKey(status);
  const hasDrawer = hasStatusDrawer(status);
  const canRetract = canRetractStatus(status);
  const showDrawer = hasDrawer && state.drawerOpen;
  const copyFallbackText = resolveCopyFallback(
    status,
    state.copyFallback,
    attentionKey,
  );
  const hasAnyShelf = Boolean(pastRevision || replyShelf || shelves.length > 0);
  const tucked = resolveTuckedFlag({
    canRetract,
    hasAnyShelf,
    statusVisibility: opts.statusVisibility,
    attentionKey,
    state,
  });
  const hasCopyFallback = copyFallbackText !== null;
  return {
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
    shellClass: resolveShellClass(
      tucked,
      showDrawer || hasCopyFallback || hasAnyShelf,
    ),
    shellTone: resolveShellTone(status, pastRevision),
    morphKey: buildConsoleMorphKey({
      primary: status,
      shelves,
      pastRevision,
      replyShelfKey: replyShelf?.key ?? "",
      tucked,
      showDrawer,
      hasCopyFallback,
      drawerMorphTick: state.drawerMorphTick,
    }),
  };
}
