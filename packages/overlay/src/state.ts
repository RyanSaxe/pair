import { getPhaseSendIntents } from "@pair/protocol";
import type {
  Anchor,
  Attachment,
  FeedbackItem,
  LivenessState,
  NotificationItem,
  SearchHit,
  SendIntent,
  SessionPhase,
  Thread,
  ThreadState,
} from "@pair/protocol";

export type ActiveModal =
  | "none"
  | "bell"
  | "search"
  | "send"
  | "composer"
  | "stage"
  | "handoff";

export type BellTab = "updates" | "threads";
export type ComposerMode = "note" | "ask";

export interface DockPosition {
  readonly x: number;
  readonly y: number;
}

export interface ViewportSize {
  readonly width: number;
  readonly height: number;
}

export interface PendingDrawingDraft {
  readonly dataUrl: string;
  readonly width: number;
  readonly height: number;
  readonly anchor?: Anchor;
}

export interface ComposerDraft {
  readonly mode: ComposerMode;
  readonly text: string;
  readonly anchor?: Anchor;
}

export interface OverlayLoadingStates {
  readonly search: boolean;
  readonly threads: boolean;
  readonly notifications: boolean;
  readonly sending: boolean;
  readonly uploading: boolean;
  readonly uploadProgress: number;
}

export interface OverlayState {
  readonly targetId: string;
  readonly title: string;
  readonly revision: number;
  readonly namespace?: string;
  readonly agentName?: string;
  readonly commentOn: boolean;
  readonly collapsed: boolean;
  readonly position: DockPosition;
  readonly activeModal: ActiveModal;
  readonly bellTab: BellTab;
  readonly threadFilter: ThreadState;
  readonly focusMute: boolean;
  readonly liveness: LivenessState;
  readonly phase: SessionPhase;
  readonly selectedIntent: SendIntent;
  readonly drafts: readonly FeedbackItem[];
  readonly attachments: readonly Attachment[];
  readonly sendSummary: string;
  readonly everythingElseLooksGood: boolean;
  readonly notifications: readonly NotificationItem[];
  readonly activeNotificationId: string | null;
  readonly threads: readonly Thread[];
  readonly activeThreadId: string | null;
  readonly offscreenThreadIds: readonly string[];
  readonly searchQuery: string;
  readonly searchNamespace: string | null;
  readonly searchHits: readonly SearchHit[];
  readonly composer: ComposerDraft;
  readonly pendingDrawing: PendingDrawingDraft | null;
  readonly loading: OverlayLoadingStates;
  readonly toast: string | null;
  readonly handoffCopied: boolean;
}

export interface InitialOverlayStateOptions {
  readonly targetId?: string;
  readonly title?: string;
  readonly revision?: number;
  readonly namespace?: string;
  readonly agentName?: string;
  readonly commentOn?: boolean;
  readonly liveness?: LivenessState;
  readonly phase?: SessionPhase;
}

export interface ClampDockPositionOptions {
  readonly position: DockPosition;
  readonly viewport: ViewportSize;
  readonly dockWidth?: number;
  readonly dockHeight?: number;
  readonly margin?: number;
}

export interface CycleUnreadOptions {
  readonly direction?: "next" | "prev";
  readonly currentTargetId?: string;
  readonly focusMute?: boolean;
}

export interface NotificationSplit {
  readonly here: readonly NotificationItem[];
  readonly elsewhere: readonly NotificationItem[];
}

export type ThreadGroups = Readonly<Record<ThreadState, readonly Thread[]>>;

export const COMMENT_STORAGE_KEY = "pair:overlay:commentOn";
export const DESKTOP_DOCK_WIDTH = 275;
export const MOBILE_DOCK_WIDTH = 283;
export const DEFAULT_DOCK_HEIGHT = 42;
export const DEFAULT_DOCK_MARGIN = 14;

export function getDefaultIntentForPhase(phase: SessionPhase): SendIntent {
  const intents = getPhaseSendIntents(phase);
  const found = intents.find((option) => option.isDefault);
  return found ? found.id : "keep-iterating";
}

export function readCommentOnStorage(
  storage: Pick<Storage, "getItem"> | null | undefined,
): boolean {
  if (!storage) return true;
  try {
    const raw = storage.getItem(COMMENT_STORAGE_KEY);
    if (raw === "false" || raw === "0") return false;
    return true;
  } catch {
    return true;
  }
}

export function writeCommentOnStorage(
  storage: Pick<Storage, "setItem"> | null | undefined,
  commentOn: boolean,
): void {
  if (!storage) return;
  try {
    storage.setItem(COMMENT_STORAGE_KEY, commentOn ? "true" : "false");
  } catch {
    // Ignore restricted storage contexts.
  }
}

export function createInitialState(
  options: InitialOverlayStateOptions = {},
): OverlayState {
  const phase = options.phase ?? "iterate";
  return {
    targetId: options.targetId ?? "default",
    title: options.title ?? "Artifact",
    revision: options.revision ?? 1,
    namespace: options.namespace,
    agentName: options.agentName,
    commentOn: options.commentOn ?? true,
    collapsed: false,
    position: { x: 0, y: 0 },
    activeModal: "none",
    bellTab: "updates",
    threadFilter: "unread",
    focusMute: false,
    liveness: options.liveness ?? "live",
    phase,
    selectedIntent: getDefaultIntentForPhase(phase),
    drafts: [],
    attachments: [],
    sendSummary: "",
    everythingElseLooksGood: false,
    notifications: [],
    activeNotificationId: null,
    threads: [],
    activeThreadId: null,
    offscreenThreadIds: [],
    searchQuery: "",
    searchNamespace: null,
    searchHits: [],
    composer: { mode: "note", text: "" },
    pendingDrawing: null,
    loading: {
      search: false,
      threads: false,
      notifications: false,
      sending: false,
      uploading: false,
      uploadProgress: 0,
    },
    toast: null,
    handoffCopied: false,
  };
}

function clampValue(value: number, min: number, max: number): number {
  if (min > max) return 0;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

export function clampDockPosition(
  options: ClampDockPositionOptions,
): DockPosition {
  const { position, viewport } = options;
  const isMobile = viewport.width <= 640;
  const dockWidth =
    options.dockWidth ?? (isMobile ? MOBILE_DOCK_WIDTH : DESKTOP_DOCK_WIDTH);
  const dockHeight = options.dockHeight ?? DEFAULT_DOCK_HEIGHT;
  const margin = options.margin ?? DEFAULT_DOCK_MARGIN;

  const halfTravelX = Math.max(0, (viewport.width - dockWidth) / 2 - margin);
  const maxUpwardY = Math.max(0, viewport.height - dockHeight - margin * 2);

  return {
    x: Math.round(clampValue(position.x, -halfTravelX, halfTravelX)),
    y: Math.round(clampValue(position.y, -maxUpwardY, 0)),
  };
}

export function splitNotifications(
  notifications: readonly NotificationItem[],
  currentTargetId: string,
): NotificationSplit {
  const here: NotificationItem[] = [];
  const elsewhere: NotificationItem[] = [];
  for (const item of notifications) {
    if (item.targetId === currentTargetId) {
      here.push(item);
    } else {
      elsewhere.push(item);
    }
  }
  return { here, elsewhere };
}

export function getVisibleUnreadNotifications(options: {
  readonly notifications: readonly NotificationItem[];
  readonly currentTargetId?: string;
  readonly focusMute?: boolean;
}): NotificationItem[] {
  const { notifications, currentTargetId, focusMute } = options;
  return notifications.filter((item) => {
    if (!item.unread) return false;
    if (focusMute && currentTargetId && item.targetId !== currentTargetId) {
      return false;
    }
    return true;
  });
}

export function getBellUnreadCount(state: OverlayState): number {
  return getVisibleUnreadNotifications({
    notifications: state.notifications,
    currentTargetId: state.targetId,
    focusMute: state.focusMute,
  }).length;
}

export function getSendDraftCount(state: OverlayState): number {
  return state.drafts.length;
}

function normalizeCycleOptions(
  input: "next" | "prev" | CycleUnreadOptions,
): Required<Pick<CycleUnreadOptions, "direction">> & CycleUnreadOptions {
  if (typeof input === "string") {
    return { direction: input };
  }
  return {
    ...input,
    direction: input.direction ?? "next",
  };
}

export function cycleUnreadNotification(
  notifications: readonly NotificationItem[],
  currentId: string | null,
  options: "next" | "prev" | CycleUnreadOptions = "next",
): NotificationItem | null {
  const resolved = normalizeCycleOptions(options);
  const unread = getVisibleUnreadNotifications({
    notifications,
    currentTargetId: resolved.currentTargetId,
    focusMute: resolved.focusMute,
  });
  if (unread.length === 0) return null;

  const idx = currentId
    ? unread.findIndex((item) => item.id === currentId)
    : -1;
  if (idx === -1) {
    const fallbackIndex = resolved.direction === "prev" ? unread.length - 1 : 0;
    return unread[fallbackIndex] ?? null;
  }
  const delta = resolved.direction === "prev" ? -1 : 1;
  const nextIndex = (idx + delta + unread.length) % unread.length;
  return unread[nextIndex] ?? null;
}

export function groupThreadsByState(threads: readonly Thread[]): ThreadGroups {
  const unread: Thread[] = [];
  const replying: Thread[] = [];
  const waiting: Thread[] = [];
  const resolved: Thread[] = [];
  for (const thread of threads) {
    if (thread.state === "unread") {
      unread.push(thread);
    } else if (thread.state === "replying") {
      replying.push(thread);
    } else if (thread.state === "waiting") {
      waiting.push(thread);
    } else {
      resolved.push(thread);
    }
  }
  return { unread, replying, waiting, resolved };
}

export function extractSearchNamespaces(
  hits: readonly SearchHit[],
): readonly string[] {
  const seen = new Set<string>();
  for (const hit of hits) {
    seen.add(hit.document.namespace);
  }
  return [...seen].toSorted();
}

export function formatOfflineHandoff(state: OverlayState): string {
  const count = state.drafts.length;
  const noun = count === 1 ? "draft" : "drafts";
  const lines = [
    `Continue reviewing "${state.title}".`,
    `Target ID: ${state.targetId}`,
    `Review the ${count} unsent ${noun} saved on Send.`,
  ];
  return lines.join("\n");
}

export type OverlayAction =
  | { readonly type: "toggle-comment"; readonly value?: boolean }
  | { readonly type: "toggle-collapsed"; readonly value?: boolean }
  | { readonly type: "set-position"; readonly position: DockPosition }
  | { readonly type: "set-modal"; readonly modal: ActiveModal }
  | { readonly type: "set-bell-tab"; readonly tab: BellTab }
  | { readonly type: "set-thread-filter"; readonly filter: ThreadState }
  | { readonly type: "toggle-focus-mute"; readonly value?: boolean }
  | { readonly type: "set-liveness"; readonly liveness: LivenessState }
  | { readonly type: "set-phase"; readonly phase: SessionPhase }
  | { readonly type: "set-intent"; readonly intent: SendIntent }
  | { readonly type: "add-draft"; readonly draft: FeedbackItem }
  | { readonly type: "remove-draft"; readonly id: string }
  | { readonly type: "clear-drafts" }
  | { readonly type: "add-attachment"; readonly attachment: Attachment }
  | { readonly type: "remove-attachment"; readonly id: string }
  | { readonly type: "set-send-summary"; readonly summary: string }
  | { readonly type: "set-looks-good"; readonly value: boolean }
  | {
      readonly type: "set-notifications";
      readonly notifications: readonly NotificationItem[];
    }
  | { readonly type: "upsert-notification"; readonly item: NotificationItem }
  | { readonly type: "mark-notification-read"; readonly id: string }
  | { readonly type: "set-active-notification"; readonly id: string | null }
  | { readonly type: "set-threads"; readonly threads: readonly Thread[] }
  | { readonly type: "upsert-thread"; readonly thread: Thread }
  | { readonly type: "set-active-thread"; readonly id: string | null }
  | {
      readonly type: "set-offscreen-threads";
      readonly ids: readonly string[];
    }
  | { readonly type: "set-search-query"; readonly query: string }
  | { readonly type: "set-search-namespace"; readonly namespace: string | null }
  | { readonly type: "set-search-hits"; readonly hits: readonly SearchHit[] }
  | {
      readonly type: "open-composer";
      readonly mode?: ComposerMode;
      readonly anchor?: Anchor;
    }
  | { readonly type: "set-composer-mode"; readonly mode: ComposerMode }
  | { readonly type: "set-composer-text"; readonly text: string }
  | {
      readonly type: "set-pending-drawing";
      readonly drawing: PendingDrawingDraft | null;
    }
  | {
      readonly type: "set-loading";
      readonly patch: Partial<OverlayLoadingStates>;
    }
  | { readonly type: "set-toast"; readonly message: string | null }
  | { readonly type: "set-handoff-copied"; readonly copied: boolean };

function upsertById<T extends { readonly id: string }>(
  list: readonly T[],
  item: T,
  prepend: boolean,
): readonly T[] {
  const exists = list.some((entry) => entry.id === item.id);
  if (exists) {
    return list.map((entry) => (entry.id === item.id ? item : entry));
  }
  return prepend ? [item, ...list] : [...list, item];
}

function reduceDockAction(
  state: OverlayState,
  action: OverlayAction,
): OverlayState | null {
  if (action.type === "toggle-comment") {
    return { ...state, commentOn: action.value ?? !state.commentOn };
  }
  if (action.type === "toggle-collapsed") {
    const nextCollapsed = action.value ?? !state.collapsed;
    return {
      ...state,
      collapsed: nextCollapsed,
      activeModal: nextCollapsed ? "none" : state.activeModal,
    };
  }
  if (action.type === "set-position") {
    return { ...state, position: action.position };
  }
  if (action.type === "set-modal") {
    return { ...state, activeModal: action.modal };
  }
  return null;
}

function reduceSessionMetaAction(
  state: OverlayState,
  action: OverlayAction,
): OverlayState | null {
  if (action.type === "set-liveness") {
    return { ...state, liveness: action.liveness };
  }
  if (action.type === "set-phase") {
    return {
      ...state,
      phase: action.phase,
      selectedIntent: getDefaultIntentForPhase(action.phase),
    };
  }
  if (action.type === "set-intent") {
    return { ...state, selectedIntent: action.intent };
  }
  if (action.type === "set-loading") {
    return { ...state, loading: { ...state.loading, ...action.patch } };
  }
  if (action.type === "set-toast") {
    return { ...state, toast: action.message };
  }
  if (action.type === "set-handoff-copied") {
    return { ...state, handoffCopied: action.copied };
  }
  return null;
}

function reduceDraftAndSendAction(
  state: OverlayState,
  action: OverlayAction,
): OverlayState | null {
  if (action.type === "add-draft") {
    return { ...state, drafts: [...state.drafts, action.draft] };
  }
  if (action.type === "remove-draft") {
    return {
      ...state,
      drafts: state.drafts.filter((draft) => draft.id !== action.id),
    };
  }
  if (action.type === "clear-drafts") {
    return {
      ...state,
      drafts: [],
      attachments: [],
      sendSummary: "",
      everythingElseLooksGood: false,
      pendingDrawing: null,
    };
  }
  if (action.type === "add-attachment") {
    return {
      ...state,
      attachments: [...state.attachments, action.attachment],
    };
  }
  if (action.type === "remove-attachment") {
    return {
      ...state,
      attachments: state.attachments.filter((att) => att.id !== action.id),
    };
  }
  if (action.type === "set-send-summary") {
    return { ...state, sendSummary: action.summary };
  }
  if (action.type === "set-looks-good") {
    return { ...state, everythingElseLooksGood: action.value };
  }
  return null;
}

function reduceNotificationAction(
  state: OverlayState,
  action: OverlayAction,
): OverlayState | null {
  if (action.type === "set-bell-tab") {
    return { ...state, bellTab: action.tab };
  }
  if (action.type === "toggle-focus-mute") {
    return { ...state, focusMute: action.value ?? !state.focusMute };
  }
  if (action.type === "set-notifications") {
    return { ...state, notifications: action.notifications };
  }
  if (action.type === "upsert-notification") {
    return {
      ...state,
      notifications: upsertById(state.notifications, action.item, true),
    };
  }
  if (action.type === "mark-notification-read") {
    return {
      ...state,
      notifications: state.notifications.map((item) =>
        item.id === action.id ? { ...item, unread: false } : item,
      ),
    };
  }
  if (action.type === "set-active-notification") {
    return { ...state, activeNotificationId: action.id };
  }
  return null;
}

function reduceThreadAndSearchAction(
  state: OverlayState,
  action: OverlayAction,
): OverlayState | null {
  if (action.type === "set-thread-filter") {
    return { ...state, threadFilter: action.filter };
  }
  if (action.type === "set-threads") {
    return { ...state, threads: action.threads };
  }
  if (action.type === "upsert-thread") {
    return {
      ...state,
      threads: upsertById(state.threads, action.thread, false),
    };
  }
  if (action.type === "set-active-thread") {
    return { ...state, activeThreadId: action.id };
  }
  if (action.type === "set-offscreen-threads") {
    return { ...state, offscreenThreadIds: action.ids };
  }
  if (action.type === "set-search-query") {
    return { ...state, searchQuery: action.query };
  }
  if (action.type === "set-search-namespace") {
    return { ...state, searchNamespace: action.namespace };
  }
  if (action.type === "set-search-hits") {
    return { ...state, searchHits: action.hits };
  }
  return null;
}

function reduceComposerAction(
  state: OverlayState,
  action: OverlayAction,
): OverlayState {
  if (action.type === "open-composer") {
    return {
      ...state,
      activeModal: "composer",
      composer: {
        mode: action.mode ?? state.composer.mode,
        text: state.composer.text,
        anchor: action.anchor,
      },
    };
  }
  if (action.type === "set-composer-mode") {
    return { ...state, composer: { ...state.composer, mode: action.mode } };
  }
  if (action.type === "set-composer-text") {
    return { ...state, composer: { ...state.composer, text: action.text } };
  }
  if (action.type === "set-pending-drawing") {
    return { ...state, pendingDrawing: action.drawing };
  }
  return state;
}

export function reduceOverlayState(
  state: OverlayState,
  action: OverlayAction,
): OverlayState {
  return (
    reduceDockAction(state, action) ??
    reduceSessionMetaAction(state, action) ??
    reduceDraftAndSendAction(state, action) ??
    reduceNotificationAction(state, action) ??
    reduceThreadAndSearchAction(state, action) ??
    reduceComposerAction(state, action)
  );
}
