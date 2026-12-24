/**
 * Single-owner Workbench external store (`createWorkbenchStore`,
 * `useWorkbenchStore`), exported pure reducer (`reduceWorkbenchState`), and
 * unified item derivation (`deriveWorkbenchData`). Replaces scattered
 * CommandSheet state, `useWorkbenchData`, `useWorkbenchDrafts`, and the DOM
 * `CustomEvent` bounce.
 */
import { useSyncExternalStore } from "react";
import type { NotificationItem, SearchHit } from "@ryansaxe/pair-protocol";
import type {
  ArtifactIndexEntry,
  Attachment,
  FeedbackState,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";
import { formatAnchorLabel } from "../anchors.ts";
import {
  anchorMatchesRoute,
  buildArtifactRouteUrl,
  resolveAnchorRoute,
} from "../route.ts";
import {
  countUnifiedInboxItems,
  isOriginRelativeHref,
  notificationMatchesThread,
} from "../state/notifications.ts";
import type { UnreadJumpScope } from "../state/threadCycle.ts";
import type {
  SheetInitialTab,
  SheetPendingReplyDraft,
} from "../store/overlayStore.ts";
import { findNoteOutcome } from "../store/reviewHelpers.ts";
import type { HubArchiveToast, HubStatusFilter } from "./hubParsers.ts";
import {
  hasNamespaceToken,
  isWaitingOnAgentItem,
  parseRevisionFromHref,
  parseWorkbenchQuery,
  readOptionalRevision,
  resolveHubHitRevision,
  resolveNotificationTypeLabel,
  resolveThreadTypeLabel,
  setNamespaceInQuery,
  sortWorkbenchItems,
  summarizeLine,
  type OpenFilterMenu,
  type PageVersionEntry,
  type ParsedWorkbenchQuery,
  type PendingWorkbenchReply,
  type RemoteEnrichedThread,
  type WorkbenchFocusZone,
  type WorkbenchItem,
  type WorkbenchMessage,
  type WorkbenchNoteItem,
  type WorkbenchNotificationItem,
  type WorkbenchPageItem,
  type WorkbenchThreadItem,
  type WorkbenchView,
} from "./workbenchModel.ts";
import { filterAndSortVisibleItems } from "./workbenchNav.ts";

// ── State & Reducer ──

export interface WorkbenchOpenOptions {
  readonly openKey?: string;
  readonly initialTab?: SheetInitialTab;
  readonly initialThreadId?: string;
  readonly initialNotificationId?: string;
  readonly pendingReplyDraft?: SheetPendingReplyDraft;
}

export interface WorkbenchState {
  readonly openKey: string | null;
  readonly view: WorkbenchView;
  readonly query: string;
  readonly caret: number;
  readonly completionDismissed: boolean;
  readonly localOnly: boolean;
  readonly selectedKinds: readonly string[];
  readonly openFilterMenu: OpenFilterMenu;
  readonly selectedKey: string | null;
  readonly stickyKeys: ReadonlySet<string>;
  readonly focusZone: WorkbenchFocusZone;
  readonly mobileView: "list" | "detail";
  readonly drafts: Readonly<Record<string, string>>;
  readonly draftAttachments: Readonly<Record<string, readonly Attachment[]>>;
  readonly uploadingCount: number;
  readonly uploadError: string | null;
  readonly pendingReplies: readonly PendingWorkbenchReply[];
  readonly pendingSeq: number;
  readonly matchTotal: number;
  readonly matchIndex: number;
  readonly matchStepSeq: number;
  readonly matchStepDelta: -1 | 1;
  readonly selectedPageVersion: {
    readonly itemKey: string;
    readonly version: PageVersionEntry;
  } | null;
  readonly hubStatusFilter: HubStatusFilter;
  readonly hubSelectedKind: string | null;
  readonly selectedHubId: string | null;
  readonly hubArchiveToast: HubArchiveToast | null;
}

export type WorkbenchAction =
  | { readonly type: "reset"; readonly opts?: WorkbenchOpenOptions }
  | { readonly type: "patch"; readonly partial: Partial<WorkbenchState> }
  | { readonly type: "set_view"; readonly view: WorkbenchView }
  | {
      readonly type: "set_query";
      readonly query: string;
      readonly caret: number;
    }
  | {
      readonly type: "apply_namespace_completion";
      readonly query: string;
      readonly caret: number;
    }
  | {
      readonly type: "set_scope";
      readonly localOnly: boolean;
      readonly namespace: string | null;
    }
  | { readonly type: "toggle_kind"; readonly label: string | null }
  | { readonly type: "clear_filters" }
  | {
      readonly type: "select_item";
      readonly key: string;
      readonly mobileDetail?: boolean;
      readonly focusZone?: WorkbenchFocusZone;
    }
  | { readonly type: "add_sticky_key"; readonly key: string }
  | { readonly type: "set_draft"; readonly key: string; readonly text: string }
  | { readonly type: "clear_draft"; readonly key: string }
  | {
      readonly type: "add_attachment";
      readonly key: string;
      readonly attachment: Attachment;
    }
  | {
      readonly type: "remove_attachment";
      readonly key: string;
      readonly attachmentId: string;
    }
  | {
      readonly type: "upload_delta";
      readonly delta: number;
      readonly clearError?: boolean;
    }
  | { readonly type: "enqueue_reply"; readonly entry: PendingWorkbenchReply }
  | {
      readonly type: "set_reply_status";
      readonly id: string;
      readonly status: "sending" | "failed" | "done";
    }
  | { readonly type: "step_match"; readonly delta: -1 | 1 };

export function resolveInitialWorkbenchView(
  initialTab: SheetInitialTab | undefined,
  initialThreadId: string | undefined,
): WorkbenchView {
  if (initialTab === "hubs") return "hubs";
  if (initialTab === "all") return "search";
  if (initialTab === "updates") return "inbox";
  return initialThreadId ? "inbox" : "search";
}

function initialDraftFields(pending: SheetPendingReplyDraft | undefined) {
  return {
    selectedKey: pending?.threadKey ?? null,
    drafts: pending ? { [pending.threadKey]: pending.text } : {},
    draftAttachments: pending
      ? { [pending.threadKey]: pending.attachments }
      : {},
  };
}

export function createInitialWorkbenchState(
  opts?: WorkbenchOpenOptions,
): WorkbenchState {
  const hasDetail = Boolean(
    opts?.initialThreadId || opts?.initialNotificationId,
  );
  return {
    openKey: opts?.openKey ?? null,
    view: resolveInitialWorkbenchView(opts?.initialTab, opts?.initialThreadId),
    query: "",
    caret: 0,
    completionDismissed: false,
    localOnly: false,
    selectedKinds: [],
    openFilterMenu: null,
    ...initialDraftFields(opts?.pendingReplyDraft),
    stickyKeys: new Set(),
    focusZone: "search",
    mobileView: hasDetail ? "detail" : "list",
    uploadingCount: 0,
    uploadError: null,
    pendingReplies: [],
    pendingSeq: 0,
    matchTotal: 0,
    matchIndex: 0,
    matchStepSeq: 0,
    matchStepDelta: 1,
    selectedPageVersion: null,
    hubStatusFilter: "all",
    hubSelectedKind: null,
    selectedHubId: null,
    hubArchiveToast: null,
  };
}

function toggleKindSelection(
  prev: readonly string[],
  label: string | null,
): readonly string[] {
  if (label === null) return prev.length === 0 ? prev : [];
  return prev.includes(label)
    ? prev.filter((k) => k !== label)
    : [...prev, label];
}

function reduceQueryFilter(
  state: WorkbenchState,
  action: WorkbenchAction,
): WorkbenchState | null {
  switch (action.type) {
    case "set_view":
      return {
        ...state,
        view: action.view,
        openFilterMenu: null,
        focusZone: "search",
      };
    case "set_query":
      return {
        ...state,
        query: action.query,
        caret: action.caret,
        completionDismissed: false,
        localOnly: hasNamespaceToken(action.query) ? false : state.localOnly,
      };
    case "apply_namespace_completion":
      return {
        ...state,
        query: action.query,
        caret: action.caret,
        localOnly: false,
        completionDismissed: true,
      };
    case "set_scope": {
      const updated = setNamespaceInQuery(state.query, action.namespace);
      return {
        ...state,
        localOnly: action.localOnly,
        query: updated,
        caret: updated.length,
        completionDismissed: true,
        openFilterMenu: null,
      };
    }
    case "toggle_kind": {
      const next = toggleKindSelection(state.selectedKinds, action.label);
      return next === state.selectedKinds
        ? state
        : { ...state, selectedKinds: next };
    }
    case "clear_filters":
      return {
        ...state,
        query: "",
        caret: 0,
        completionDismissed: false,
        localOnly: false,
        selectedKinds: [],
      };
    default:
      return null;
  }
}

function updateReplyStatus(
  replies: readonly PendingWorkbenchReply[],
  id: string,
  status: "sending" | "failed" | "done",
): PendingWorkbenchReply[] {
  if (status === "done") return replies.filter((r) => r.id !== id);
  const next: PendingWorkbenchReply[] = [];
  for (const entry of replies) {
    next.push(entry.id === id ? { ...entry, status } : entry);
  }
  return next;
}

function reduceReplyAction(
  state: WorkbenchState,
  action: WorkbenchAction,
): WorkbenchState | null {
  if (action.type === "upload_delta") {
    return {
      ...state,
      uploadingCount: Math.max(0, state.uploadingCount + action.delta),
      uploadError: action.clearError ? null : state.uploadError,
    };
  }
  if (action.type === "enqueue_reply") {
    return {
      ...state,
      pendingSeq: state.pendingSeq + 1,
      pendingReplies: [...state.pendingReplies, action.entry],
    };
  }
  if (action.type === "set_reply_status") {
    return {
      ...state,
      pendingReplies: updateReplyStatus(
        state.pendingReplies,
        action.id,
        action.status,
      ),
    };
  }
  return null;
}

function reduceDraftReply(
  state: WorkbenchState,
  action: WorkbenchAction,
): WorkbenchState | null {
  switch (action.type) {
    case "set_draft":
      return {
        ...state,
        drafts: { ...state.drafts, [action.key]: action.text },
      };
    case "clear_draft":
      return {
        ...state,
        drafts: { ...state.drafts, [action.key]: "" },
        draftAttachments: { ...state.draftAttachments, [action.key]: [] },
        uploadError: null,
      };
    case "add_attachment":
      return {
        ...state,
        draftAttachments: {
          ...state.draftAttachments,
          [action.key]: [
            ...(state.draftAttachments[action.key] ?? []),
            action.attachment,
          ],
        },
      };
    case "remove_attachment":
      return {
        ...state,
        draftAttachments: {
          ...state.draftAttachments,
          [action.key]: (state.draftAttachments[action.key] ?? []).filter(
            (a) => a.id !== action.attachmentId,
          ),
        },
      };
    default:
      return reduceReplyAction(state, action);
  }
}

function reduceSelection(
  state: WorkbenchState,
  action: WorkbenchAction,
): WorkbenchState | null {
  if (action.type === "select_item") {
    return {
      ...state,
      selectedKey: action.key,
      openFilterMenu: null,
      uploadError: null,
      mobileView: action.mobileDetail ? "detail" : state.mobileView,
      focusZone: action.focusZone ?? state.focusZone,
    };
  }
  if (action.type === "add_sticky_key") {
    if (state.stickyKeys.has(action.key)) return state;
    const next = new Set(state.stickyKeys);
    next.add(action.key);
    return { ...state, stickyKeys: next };
  }
  if (action.type === "step_match") {
    return {
      ...state,
      matchStepSeq: state.matchStepSeq + 1,
      matchStepDelta: action.delta,
    };
  }
  return null;
}

export function reduceWorkbenchState(
  state: WorkbenchState,
  action: WorkbenchAction,
): WorkbenchState {
  if (action.type === "reset") return createInitialWorkbenchState(action.opts);
  if (action.type === "patch") return { ...state, ...action.partial };
  return (
    reduceQueryFilter(state, action) ??
    reduceDraftReply(state, action) ??
    reduceSelection(state, action) ??
    state
  );
}

export interface WorkbenchStore {
  readonly getState: () => WorkbenchState;
  readonly dispatch: (action: WorkbenchAction) => void;
  readonly patch: (partial: Partial<WorkbenchState>) => void;
  readonly subscribe: (listener: () => void) => () => void;
  readonly syncOpenSession: (opts: WorkbenchOpenOptions) => void;
  readonly clearSession: () => void;
  readonly triggerCycleUnread: (scope: UnreadJumpScope) => void;
  readonly bindCycleUnreadHandler: (
    handler: ((scope: UnreadJumpScope) => void) | null,
  ) => void;
}

export function createWorkbenchStore(
  initial?: WorkbenchOpenOptions,
): WorkbenchStore {
  let state = createInitialWorkbenchState(initial);
  const listeners = new Set<() => void>();
  let cycleHandler: ((scope: UnreadJumpScope) => void) | null = null;
  const dispatch = (action: WorkbenchAction): void => {
    const next = reduceWorkbenchState(state, action);
    if (next === state) return;
    state = next;
    for (const listener of listeners) listener();
  };
  return {
    getState: () => state,
    dispatch,
    patch: (partial): void => dispatch({ type: "patch", partial }),
    subscribe: (listener): (() => void) => {
      listeners.add(listener);
      return (): void => {
        listeners.delete(listener);
      };
    },
    syncOpenSession: (opts): void => {
      if (opts.openKey && state.openKey === opts.openKey) return;
      state = createInitialWorkbenchState(opts);
    },
    clearSession: (): void => {
      state = { ...state, openKey: null };
    },
    triggerCycleUnread: (scope): void => {
      cycleHandler?.(scope);
    },
    bindCycleUnreadHandler: (handler): void => {
      cycleHandler = handler;
    },
  };
}

export const useWorkbenchStore = (store: WorkbenchStore): WorkbenchState =>
  useSyncExternalStore(store.subscribe, store.getState, store.getState);

// ── Unified Item Derivation ──

function toWorkbenchMessages(messages: Thread["messages"]): WorkbenchMessage[] {
  return messages.map((msg) => ({
    id: msg.id,
    author: msg.author,
    text: msg.markdown,
    reactions: msg.reactions,
    html: msg.html,
    tsx: msg.tsx,
    selectedOptionId: msg.selectedOptionId,
    ...(msg.delivery ? { delivery: msg.delivery } : {}),
    ...(msg.sources?.length ? { sources: msg.sources } : {}),
    ...(msg.steps?.length ? { steps: msg.steps } : {}),
    attachments: msg.attachments,
    createdAt: msg.createdAt,
  }));
}

function computeRemoteFlags(
  remote: RemoteEnrichedThread,
  local: Thread | undefined,
  ctx: {
    readonly artifactId: string;
    readonly currentRoute: string;
    readonly unreadThreadIds: ReadonlySet<string>;
  },
) {
  const isLocal = remote.targetId === ctx.artifactId;
  const isExternal = remote.anchorType === "external";
  const resolved = local ? local.resolved : remote.state === "resolved";
  const unread =
    !resolved &&
    (local ? ctx.unreadThreadIds.has(local.id) : remote.state === "unread");
  const isOnCurrentRoute =
    isLocal &&
    local !== undefined &&
    anchorMatchesRoute(local.anchor, ctx.currentRoute, ctx.artifactId);
  const typeLabel = resolveThreadTypeLabel({
    isExternal,
    firstAuthor: remote.messages[0]?.author,
    optionCount: remote.options.length,
    resolved,
  });
  return {
    isLocal,
    isExternal,
    resolved,
    unread,
    isOnCurrentRoute,
    canLocateOnPage: isOnCurrentRoute && !isExternal,
    typeLabel,
  };
}

function resolveRemoteSource(remote: RemoteEnrichedThread) {
  if (
    !isOriginRelativeHref(remote.href) ||
    remote.href.startsWith("/?inbox=1")
  ) {
    return { sourceLabel: null, sourceHref: null };
  }
  return {
    sourceLabel: remote.anchorLabel || remote.targetTitle,
    sourceHref: remote.href,
  };
}

function resolveRemoteTitle(remote: RemoteEnrichedThread): string {
  const fallback =
    remote.anchorQuote ?? remote.anchorLabel ?? remote.targetTitle ?? "Thread";
  return summarizeLine(
    remote.title ?? remote.messages[0]?.text ?? "",
    fallback,
  );
}

function resolveRemoteRevision(
  remote: RemoteEnrichedThread,
  local: Thread | undefined,
  anchorRoute: string | null,
): number | null {
  const fromLocal = readOptionalRevision(local);
  if (fromLocal !== null) return fromLocal;
  if (remote.revision !== null) return remote.revision;
  return anchorRoute ? parseRevisionFromHref(anchorRoute) : null;
}

function resolveRemoteDetails(
  remote: RemoteEnrichedThread,
  local: Thread | undefined,
) {
  const anchorRoute = local?.anchor.route ?? remote.anchorRoute ?? null;
  const messages =
    local && local.messages.length >= remote.messages.length
      ? toWorkbenchMessages(local.messages)
      : remote.messages;
  return {
    anchorRoute,
    messages,
    revision: resolveRemoteRevision(remote, local, anchorRoute),
    agreedMessageId: local?.agreedMessageId ?? remote.agreedMessageId,
    acknowledgedMessageId:
      local?.acknowledgedMessageId ?? remote.acknowledgedMessageId,
  };
}

function remoteThreadToItem(
  remote: RemoteEnrichedThread,
  local: Thread | undefined,
  ctx: {
    readonly artifactId: string;
    readonly currentRoute: string;
    readonly unreadThreadIds: ReadonlySet<string>;
    readonly pinnedDocIds: ReadonlySet<string>;
  },
): WorkbenchThreadItem {
  const flags = computeRemoteFlags(remote, local, ctx);
  const details = resolveRemoteDetails(remote, local);
  const pinDocId = `thread:${remote.targetId}:${remote.id}`;
  return {
    kind: "thread",
    ...flags,
    ...resolveRemoteSource(remote),
    ...details,
    key: pinDocId,
    threadId: remote.id,
    targetId: remote.targetId,
    isAsk: flags.typeLabel === "Ask",
    title: resolveRemoteTitle(remote),
    namespace: remote.namespace,
    targetTitle: remote.targetTitle,
    anchorQuote: remote.anchorQuote ?? null,
    options: remote.options,
    isPinned: ctx.pinnedDocIds.has(pinDocId),
    pinDocId,
    activeStatusText: remote.activeStatusText,
    updatedAt: remote.updatedAt,
  };
}

function resolveLocalMeta(
  thread: Thread,
  artifactId: string,
  targetTitle: string,
) {
  const anchorRoute = resolveAnchorRoute(thread.anchor, artifactId) ?? null;
  const anchorLabel = formatAnchorLabel(thread.anchor).replaceAll(
    /^[“”]+|[“”]+$/g,
    "",
  );
  return {
    anchorRoute,
    title: summarizeLine(
      thread.title ?? thread.messages[0]?.markdown ?? "",
      anchorLabel,
    ),
    sourceLabel: anchorRoute ? targetTitle : null,
    sourceHref: anchorRoute
      ? `${buildArtifactRouteUrl(artifactId, anchorRoute)}#thread=${encodeURIComponent(thread.id)}`
      : null,
    anchorQuote: thread.anchor.kind === "text" ? thread.anchor.quote : null,
  };
}

function localThreadToItem(
  thread: Thread,
  ctx: {
    readonly artifactId: string;
    readonly artifactTitle: string;
    readonly currentRoute: string;
    readonly namespace: string;
    readonly revision: number;
    readonly unreadThreadIds: ReadonlySet<string>;
    readonly pinnedDocIds: ReadonlySet<string>;
  },
): WorkbenchThreadItem {
  const options = thread.options ?? [];
  const typeLabel = resolveThreadTypeLabel({
    isExternal: false,
    firstAuthor: thread.messages[0]?.author,
    optionCount: options.length,
    resolved: thread.resolved,
  });
  const isOnCurrentRoute = anchorMatchesRoute(
    thread.anchor,
    ctx.currentRoute,
    ctx.artifactId,
  );
  const targetTitle = ctx.artifactTitle || "Current page";
  const meta = resolveLocalMeta(thread, ctx.artifactId, targetTitle);
  const pinDocId = `thread:${ctx.artifactId}:${thread.id}`;
  return {
    kind: "thread",
    typeLabel,
    key: pinDocId,
    threadId: thread.id,
    targetId: ctx.artifactId,
    isLocal: true,
    isExternal: false,
    isAsk: typeLabel === "Ask",
    isOnCurrentRoute,
    ...meta,
    namespace: ctx.namespace,
    targetTitle,
    canLocateOnPage: isOnCurrentRoute,
    options,
    messages: toWorkbenchMessages(thread.messages),
    unread: !thread.resolved && ctx.unreadThreadIds.has(thread.id),
    resolved: thread.resolved,
    isPinned: ctx.pinnedDocIds.has(pinDocId),
    pinDocId,
    revision:
      readOptionalRevision(thread) ??
      (meta.anchorRoute ? parseRevisionFromHref(meta.anchorRoute) : null) ??
      ctx.revision,
    agreedMessageId: thread.agreedMessageId,
    acknowledgedMessageId: thread.acknowledgedMessageId,
    updatedAt: thread.updatedAt,
  };
}

function buildPageItems(opts: {
  readonly hubAvailable: boolean;
  readonly hubHits: readonly SearchHit[];
  readonly remoteArtifacts: readonly ArtifactIndexEntry[];
  readonly artifactId: string;
  readonly defaultNamespace: string;
  readonly threadKeys: ReadonlySet<string>;
  readonly pinnedDocIds: ReadonlySet<string>;
}): WorkbenchPageItem[] {
  if (!opts.hubAvailable) {
    return opts.remoteArtifacts.map((entry) => ({
      kind: "page",
      typeLabel: "Page",
      key: `page:${entry.artifactId}`,
      docId: entry.artifactId,
      pinDocId: entry.artifactId,
      targetId: entry.artifactId,
      title: entry.title,
      subtitle: null,
      snippet: "",
      namespace: opts.defaultNamespace,
      href: isOriginRelativeHref(entry.url) ? entry.url : "/",
      isCurrent: entry.artifactId === opts.artifactId,
      isPinned: opts.pinnedDocIds.has(entry.artifactId),
      revision: entry.revision,
      hubHit: null,
      unread: false,
      updatedAt: entry.updatedAt,
    }));
  }
  const revById = new Map(
    opts.remoteArtifacts.map((e) => [e.artifactId, e.revision]),
  );
  const pages: WorkbenchPageItem[] = [];
  for (const hit of opts.hubHits) {
    const { document: doc } = hit;
    if (doc.id.startsWith("thread:") && opts.threadKeys.has(doc.id)) continue;
    pages.push({
      kind: "page",
      typeLabel: "Page",
      key: `page:${doc.id}`,
      docId: doc.id,
      pinDocId: doc.id,
      targetId: doc.targetId,
      title: doc.title,
      subtitle: doc.subtitle ?? null,
      snippet: hit.snippet || doc.subtitle || "",
      namespace: doc.namespace,
      href: isOriginRelativeHref(doc.href) ? doc.href : "/",
      isCurrent: doc.targetId === opts.artifactId,
      isPinned: doc.tier === "pinned" || opts.pinnedDocIds.has(doc.id),
      revision: resolveHubHitRevision(doc, revById),
      hubHit: hit,
      unread: false,
      updatedAt: doc.updatedAt,
    });
  }
  return pages;
}

export interface DeriveWorkbenchDataInput {
  readonly artifactId: string;
  readonly artifactTitle: string;
  readonly namespace?: string;
  readonly currentRoute: string;
  readonly revision: number;
  readonly feedback: FeedbackState;
  readonly unreadThreadIds: ReadonlySet<string>;
  readonly notifications: readonly NotificationItem[];
  readonly remoteThreads: readonly RemoteEnrichedThread[];
  readonly remoteArtifacts: readonly ArtifactIndexEntry[];
  readonly searchAvailable: boolean;
  readonly searchHits: readonly SearchHit[];
  readonly searchNamespaces: readonly string[];
  readonly pinnedDocIds: ReadonlySet<string>;
  readonly view: WorkbenchView;
  readonly rawQuery: string;
  readonly caret: number;
  readonly stickyKeys: ReadonlySet<string>;
}

export interface DerivedWorkbenchData {
  readonly parsedQuery: ParsedWorkbenchQuery;
  readonly visibleItems: readonly WorkbenchItem[];
  readonly allItems: readonly WorkbenchItem[];
  readonly inboxCount: number;
  readonly waitingCount: number;
  readonly knownNamespaces: readonly string[];
}

function buildThreadList(input: DeriveWorkbenchDataInput, defaultNs: string) {
  const localById = new Map(input.feedback.threads.map((t) => [t.id, t]));
  const seen = new Set<string>();
  const threads: WorkbenchThreadItem[] = [];
  for (const remote of input.remoteThreads) {
    const local =
      remote.targetId === input.artifactId
        ? localById.get(remote.id)
        : undefined;
    const item = remoteThreadToItem(remote, local, {
      artifactId: input.artifactId,
      currentRoute: input.currentRoute,
      unreadThreadIds: input.unreadThreadIds,
      pinnedDocIds: input.pinnedDocIds,
    });
    seen.add(item.key);
    threads.push(item);
  }
  for (const local of input.feedback.threads) {
    if (seen.has(`thread:${input.artifactId}:${local.id}`)) continue;
    threads.push(
      localThreadToItem(local, {
        artifactId: input.artifactId,
        artifactTitle: input.artifactTitle,
        currentRoute: input.currentRoute,
        namespace: defaultNs,
        revision: input.revision,
        unreadThreadIds: input.unreadThreadIds,
        pinnedDocIds: input.pinnedDocIds,
      }),
    );
  }
  return threads;
}

function buildRawWorkbenchItems(
  input: DeriveWorkbenchDataInput,
  threads: readonly WorkbenchThreadItem[],
  defaultNs: string,
): WorkbenchItem[] {
  const threadIds = new Set(threads.map((t) => t.threadId));
  const threadKeys = new Set(threads.map((t) => t.key));
  const notifs: WorkbenchNotificationItem[] = [];
  for (const notif of input.notifications) {
    if (notificationMatchesThread(notif, threadIds)) continue;
    notifs.push({
      kind: "notification",
      typeLabel: resolveNotificationTypeLabel(notif),
      key: `notif:${notif.id}`,
      isPinned: input.pinnedDocIds.has(`notif:${notif.id}`),
      notification: notif,
      title: notif.title,
      namespace: notif.namespace,
      unread: notif.unread,
      updatedAt: notif.createdAt,
    });
  }
  const notes: WorkbenchNoteItem[] = input.feedback.notes.map((note) => {
    const anchorLabel = formatAnchorLabel(note.anchor);
    const quote = note.anchor.kind === "text" ? note.anchor.quote : anchorLabel;
    return {
      kind: "note",
      typeLabel: "Note",
      key: `note:${note.id}`,
      isPinned: input.pinnedDocIds.has(`note:${note.id}`),
      note,
      outcome: note.submittedIn
        ? findNoteOutcome(note.id, input.feedback.submissions)
        : null,
      title: summarizeLine(
        note.text,
        anchorLabel.replaceAll(/^[“”]+|[“”]+$/g, ""),
      ),
      anchorQuote: note.anchor.kind === "page" ? null : quote,
      namespace: defaultNs,
      unread: false,
      updatedAt: note.updatedAt,
    };
  });
  const pages = buildPageItems({
    hubAvailable: input.searchAvailable,
    hubHits: input.searchHits,
    remoteArtifacts: input.remoteArtifacts,
    artifactId: input.artifactId,
    defaultNamespace: defaultNs,
    threadKeys,
    pinnedDocIds: input.pinnedDocIds,
  });
  return [...threads, ...notifs, ...notes, ...pages];
}

export function deriveWorkbenchData(
  input: DeriveWorkbenchDataInput,
): DerivedWorkbenchData {
  const defaultNs = input.namespace ?? "default";
  const threads = buildThreadList(input, defaultNs);
  const rawItems = buildRawWorkbenchItems(input, threads, defaultNs);
  const allItems = sortWorkbenchItems(rawItems, {
    stickyKeys: input.stickyKeys,
  });
  const nsSet = new Set<string>([
    ...(defaultNs ? [defaultNs] : []),
    ...input.searchNamespaces.filter(Boolean),
    ...threads.map((t) => t.namespace).filter(Boolean),
    ...input.notifications.map((n) => n.namespace).filter(Boolean),
  ]);
  const knownNamespaces = Array.from(nsSet).toSorted((a, b) =>
    a.localeCompare(b),
  );
  const parsedQuery = parseWorkbenchQuery({
    raw: input.rawQuery,
    knownNamespaces,
    caret: input.caret,
  });
  const inboxCount = countUnifiedInboxItems({
    threads: threads.map((t) => ({
      id: t.threadId,
      targetId: t.targetId,
      resolved: t.resolved,
      unread: t.unread,
    })),
    notifications: input.notifications,
  });
  return {
    parsedQuery,
    visibleItems: filterAndSortVisibleItems({
      rawItems,
      allItems,
      view: input.view,
      parsedQuery,
      stickyKeys: input.stickyKeys,
    }),
    allItems,
    inboxCount,
    waitingCount: threads.filter(isWaitingOnAgentItem).length,
    knownNamespaces,
  };
}
