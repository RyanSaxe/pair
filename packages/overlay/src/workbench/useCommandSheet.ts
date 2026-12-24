/**
 * Pure controller hooks for `CommandSheet`: connects `workbenchStore`,
 * coalesced `HubDataClient`, derived list/hubs projections, and action
 * handlers. Zero `useEffect` — lifecycle hooks live in
 * `hooks/useWorkbenchLifecycle.ts`.
 */
import type { RefObject } from "react";
import { createContext, useCallback, useContext, useMemo } from "react";
import type { NotificationItem } from "@ryansaxe/pair-protocol";
import type {
  ArtifactIndexEntry,
  Attachment,
  DeliveryReceipt,
  FeedbackState,
  ThreadOption,
} from "@ryansaxe/pair-protocol/overlay-types";
import type { SheetStageOriginInput } from "../drawing/stageSession.ts";
import { useInboxIncomingSections } from "../hooks/useInboxIncoming.ts";
import {
  useHubSearchSync,
  useHubsRefreshSignal,
  useRecordCurrentHubSeen,
} from "../hooks/useWorkbenchLifecycle.ts";
import { readLastVisitedHubId } from "../lib/navigation.ts";
import { isExplicitPreviewUrl } from "../route.ts";
import { isOriginRelativeHref } from "../state/notifications.ts";
import type { UnreadJumpScope } from "../state/threadCycle.ts";
import type {
  SheetInitialTab,
  SheetPendingReplyDraft,
} from "../store/overlayStore.ts";
import type { WakeRetryRequest } from "../transport.ts";
import { isCoarsePointer } from "../viewport.ts";
import {
  buildHubsDerived,
  computeHubUnseenDelta,
  computeTotalHubUnseenCount,
  getHubDataClient,
  useHubSeenMap,
  useHubsSnapshot,
  useSearchSnapshot,
  type HubUnseenDelta,
} from "./hubDataClient.ts";
import {
  applyNamespaceCompletion,
  collectKindCounts,
  detectNamespaceCompletion,
  filterItemsByScope,
  filterWorkbenchItems,
  groupWorkbenchListSections,
  isNeedsAnswerItem,
  isParsedQueryActive,
  parseWorkbenchQuery,
  type NamespaceCompletionState,
  type PendingWorkbenchReply,
  type RemoteEnrichedThread,
  type WorkbenchItem,
  type WorkbenchThreadItem,
  type WorkbenchView,
} from "./workbenchModel.ts";
import {
  buildOrderEpochKey,
  commitWorkbenchReply,
  focusElementInsidePane,
  hasNavigableTarget,
  includeInitialThread,
  isFocusInsideElement,
  isPhoneViewport,
  isSearchOrRowFocused,
  markThreadNotificationsRead,
  openWorkbenchItemAction,
  pickNextUnreadWorkbenchItem,
  resolveSelectedWorkbenchItem,
  resolveWorkbenchThread,
} from "./workbenchNav.ts";
import {
  deriveWorkbenchData,
  useWorkbenchStore,
  type WorkbenchStore,
} from "./workbenchStore.ts";

export interface SheetLightboxRequest {
  readonly attachment: Attachment;
  readonly editable: boolean;
  readonly initialTab: SheetInitialTab;
  readonly initialThreadId?: string;
  readonly targetId: string;
  readonly pendingReplyDraft?: SheetPendingReplyDraft;
}

export interface CommandSheetProps {
  readonly workbenchStore: WorkbenchStore;
  readonly openKey: string;
  readonly artifactId: string;
  readonly artifactTitle: string;
  readonly apiBase: string;
  readonly hubBase?: string;
  readonly namespace?: string;
  readonly scopeLabel?: string;
  readonly initialTab?: SheetInitialTab;
  readonly initialThreadId?: string;
  readonly initialNotificationId?: string;
  readonly pendingReplyDraft?: SheetPendingReplyDraft;
  readonly hasPrevious: boolean;
  readonly revision: number;
  readonly feedback: FeedbackState;
  readonly unreadThreadIds: ReadonlySet<string>;
  readonly notifications: readonly NotificationItem[];
  readonly remoteThreads: readonly RemoteEnrichedThread[];
  readonly hubsRefreshSignal?: number;
  readonly currentRoute: string;
  readonly escapeHandlerRef?: RefObject<(() => boolean) | null>;
  readonly onMarkNotificationRead: (id: string) => void;
  readonly onJumpNotification: (item: NotificationItem) => void;
  readonly onClose: () => void;
  readonly onSelectNote: (noteId: string) => void;
  readonly onSelectThread: (threadId: string) => void;
  readonly undoDelete?: { noteNumber: number; undo: () => void };
  readonly onDeleteNote?: (noteId: string) => void;
  readonly onResolveThread: (threadId: string, resolved: boolean) => void;
  readonly onReaction: (
    threadId: string,
    messageId: string,
    emoji: string,
  ) => void;
  readonly onMarkThreadRead: (threadId: string) => void;
  readonly onActiveThreadChange?: (threadId: string | null) => void;
  readonly onReplyThread: (
    threadId: string,
    markdown: string,
    attachments: Attachment[],
  ) => void;
  readonly onUploadFile: (
    targetId: string,
    file: File,
  ) => Promise<Attachment | null>;
  readonly onOpenDraw: (origin: SheetStageOriginInput) => void;
  readonly onEditDrawing: (
    attachment: Attachment,
    origin: Omit<SheetStageOriginInput, "replaceAttachmentId">,
  ) => void;
  readonly onPreviewAttachment: (req: SheetLightboxRequest) => void;
  readonly onRetryWake?: (
    req: WakeRetryRequest,
  ) => Promise<DeliveryReceipt | undefined> | void;
}

const EMPTY_ATTACHMENTS: readonly Attachment[] = [];

export function buildDrawOrigin(opts: {
  readonly selected: WorkbenchItem | null;
  readonly tab: SheetInitialTab;
  readonly draft: string;
  readonly attachments: readonly Attachment[];
}): SheetStageOriginInput | null {
  if (opts.selected?.kind !== "thread") return null;
  return {
    initialTab: opts.tab,
    threadKey: opts.selected.key,
    threadId: opts.selected.threadId,
    targetId: opts.selected.targetId,
    draftText: opts.draft,
    attachments: [...opts.attachments],
  };
}

export function buildLightboxRequest(opts: {
  readonly selected: WorkbenchItem | null;
  readonly att: Attachment;
  readonly editable: boolean;
  readonly initialTab: SheetInitialTab;
  readonly artifactId: string;
  readonly draft: string;
  readonly attachments: readonly Attachment[];
}): SheetLightboxRequest | null {
  if (!opts.selected) return null;
  const thread = opts.selected.kind === "thread" ? opts.selected : null;
  return {
    attachment: opts.att,
    editable: opts.editable,
    initialTab: opts.initialTab,
    initialThreadId: thread?.threadId,
    targetId: thread ? thread.targetId : opts.artifactId,
    pendingReplyDraft: thread
      ? {
          threadKey: thread.key,
          text: opts.draft,
          attachments: [...opts.attachments],
        }
      : undefined,
  };
}

export function useCommandSheetModel(props: CommandSheetProps) {
  const { workbenchStore } = props;
  const hubBase = props.hubBase ?? "";
  const client = getHubDataClient(hubBase);
  workbenchStore.syncOpenSession({
    openKey: props.openKey,
    initialTab: props.initialTab,
    initialThreadId: props.initialThreadId,
    initialNotificationId: props.initialNotificationId,
    pendingReplyDraft: props.pendingReplyDraft,
  });
  const state = useWorkbenchStore(workbenchStore);
  const hubsSnap = useHubsSnapshot(hubBase);
  const seenMap = useHubSeenMap();
  const searchSnap = useSearchSnapshot(hubBase);

  const prelimQuery = useMemo(
    () =>
      parseWorkbenchQuery({
        raw: state.query,
        knownNamespaces: [],
        caret: state.caret,
      }),
    [state.query, state.caret],
  );
  useHubSearchSync({
    hubBase,
    query: prelimQuery.searchText,
    namespace: prelimQuery.token?.value || null,
    defaultNamespace: props.namespace,
  });
  useHubsRefreshSignal(hubBase, props.hubsRefreshSignal);
  const currentHub = useMemo(
    () => hubsSnap.hubs.find((item) => item.artifactId === props.artifactId),
    [hubsSnap.hubs, props.artifactId],
  );
  useRecordCurrentHubSeen(currentHub);

  const data = useMemo(
    () =>
      deriveWorkbenchData({
        artifactId: props.artifactId,
        artifactTitle: props.artifactTitle,
        namespace: props.namespace,
        currentRoute: props.currentRoute,
        revision: props.revision,
        feedback: props.feedback,
        unreadThreadIds: props.unreadThreadIds,
        notifications: props.notifications,
        remoteThreads: props.remoteThreads,
        remoteArtifacts: hubsSnap.hubs,
        searchAvailable: searchSnap.available,
        searchHits: searchSnap.hits,
        searchNamespaces: searchSnap.namespaces,
        pinnedDocIds: searchSnap.pinnedDocIds,
        view: state.view,
        rawQuery: state.query,
        caret: state.caret,
        stickyKeys: state.stickyKeys,
      }),
    [
      props.artifactId,
      props.artifactTitle,
      props.namespace,
      props.currentRoute,
      props.revision,
      props.feedback,
      props.unreadThreadIds,
      props.notifications,
      props.remoteThreads,
      hubsSnap.hubs,
      searchSnap,
      state.view,
      state.query,
      state.caret,
      state.stickyKeys,
    ],
  );
  const isSearching = isParsedQueryActive(data.parsedQuery);
  const baseVisible = useMemo(
    () =>
      includeInitialThread({
        visibleItems: data.visibleItems,
        allItems: data.allItems,
        effectiveView: state.view,
        isSearching,
        initialThreadId: props.initialThreadId,
        initialNotificationId: props.initialNotificationId,
      }),
    [
      data.visibleItems,
      data.allItems,
      state.view,
      isSearching,
      props.initialThreadId,
      props.initialNotificationId,
    ],
  );
  const scopedItems = useMemo(
    () => filterItemsByScope(baseVisible, state.localOnly, props.artifactId),
    [baseVisible, state.localOnly, props.artifactId],
  );
  const kindCounts = useMemo(
    () => collectKindCounts(scopedItems),
    [scopedItems],
  );
  const filteredItems = useMemo(
    () =>
      filterWorkbenchItems(
        baseVisible,
        { localOnly: state.localOnly, selectedKinds: state.selectedKinds },
        props.artifactId,
      ),
    [baseVisible, state.localOnly, state.selectedKinds, props.artifactId],
  );
  const hasActiveFilters = state.localOnly || state.selectedKinds.length > 0;
  const isFiltered = isSearching || hasActiveFilters;
  const rawSections = useMemo(
    () =>
      groupWorkbenchListSections(filteredItems, {
        view: state.view,
        isSearching: isFiltered,
        distance: {
          artifactId: props.artifactId,
          currentRoute: props.currentRoute,
          scopeLabel: props.scopeLabel,
        },
      }),
    [
      filteredItems,
      state.view,
      isFiltered,
      props.artifactId,
      props.currentRoute,
      props.scopeLabel,
    ],
  );
  const orderEpochKey = buildOrderEpochKey({
    effectiveView: state.view,
    parsedQuery: data.parsedQuery,
    localOnly: state.localOnly,
    selectedKinds: state.selectedKinds,
  });
  const inboxOrder = useInboxIncomingSections({
    rawSections,
    epochKey: orderEpochKey,
    trackIncomingUnread: state.view === "inbox" && !isFiltered,
  });
  const visibleItems = useMemo(
    () => inboxOrder.sections.flatMap((section) => section.items),
    [inboxOrder.sections],
  );
  const selected = resolveSelectedWorkbenchItem({
    visibleItems,
    selectedKey: state.selectedKey,
    initialThreadId: props.initialThreadId,
    initialNotificationId: props.initialNotificationId,
  });
  const completion = useMemo(
    () =>
      detectNamespaceCompletion({
        raw: state.query,
        caret: state.caret,
        knownNamespaces: data.knownNamespaces,
      }),
    [state.query, state.caret, data.knownNamespaces],
  );
  const lastVisitedId = useMemo(
    () => readLastVisitedHubId(props.artifactId),
    [props.artifactId],
  );
  const hubsDerived = useMemo(
    () =>
      buildHubsDerived({
        hubs: hubsSnap.hubs,
        currentArtifactId: props.artifactId,
        lastVisitedId,
        query: state.query,
        statusFilter: state.hubStatusFilter,
        selectedKind: state.hubSelectedKind,
        selectedHubId: state.selectedHubId,
      }),
    [
      hubsSnap.hubs,
      props.artifactId,
      lastVisitedId,
      state.query,
      state.hubStatusFilter,
      state.hubSelectedKind,
      state.selectedHubId,
    ],
  );
  const unseenUpdateCount = useMemo(
    () => computeTotalHubUnseenCount(hubsSnap.hubs, seenMap, props.artifactId),
    [hubsSnap.hubs, seenMap, props.artifactId],
  );
  const getHubDelta = useCallback(
    (item: ArtifactIndexEntry): HubUnseenDelta =>
      computeHubUnseenDelta(item, seenMap, props.artifactId),
    [seenMap, props.artifactId],
  );
  return {
    client,
    state,
    hubsSnap,
    data,
    completion,
    menuOpen: completion !== null && !state.completionDismissed,
    scopedCount: scopedItems.length,
    kindCounts,
    hasActiveFilters,
    isSearching,
    isFiltered,
    inboxOrder,
    visibleItems,
    selected,
    lastVisitedId,
    hubsDerived,
    unseenUpdateCount,
    getHubDelta,
  };
}

export type SheetModel = ReturnType<typeof useCommandSheetModel>;

export interface SheetRefs {
  readonly dialogRef: RefObject<HTMLDialogElement | null>;
  readonly searchRef: RefObject<HTMLInputElement | null>;
  readonly paneRef: RefObject<HTMLElement | null>;
  readonly composerRef: RefObject<HTMLTextAreaElement | null>;
}

export function useSheetHandlers(
  props: CommandSheetProps,
  model: SheetModel,
  refs: SheetRefs,
) {
  const { workbenchStore: store } = props;
  const { client, state, data, visibleItems, selected, hubsDerived } = model;
  const isHubsView = state.view === "hubs";

  const focusSearchNow = (): void => {
    if (isCoarsePointer() || isPhoneViewport()) return;
    refs.searchRef.current?.focus({ preventScroll: true });
    store.patch({ focusZone: "search" });
  };
  const focusSearchHome = (opts?: { readonly caretToEnd?: boolean }): void => {
    if (isCoarsePointer() || isPhoneViewport()) return;
    const focusInput = (): void => {
      const el = refs.searchRef.current;
      if (!el) return;
      el.focus({ preventScroll: true });
      if (opts?.caretToEnd) {
        const end = el.value.length;
        el.setSelectionRange(end, end);
      }
    };
    focusInput();
    queueMicrotask(focusInput);
    store.patch({ focusZone: "search" });
  };
  const markItemRead = (item: WorkbenchItem): void => {
    if (isExplicitPreviewUrl()) return;
    if (!item.unread || isNeedsAnswerItem(item)) return;
    store.dispatch({ type: "add_sticky_key", key: item.key });
    if (item.kind === "notification") {
      props.onMarkNotificationRead(item.notification.id);
      return;
    }
    if (item.kind !== "thread") return;
    markThreadNotificationsRead(
      item.threadId,
      props.notifications,
      props.onMarkNotificationRead,
    );
    if (item.isLocal) props.onMarkThreadRead(item.threadId);
    else {
      void client.patchCrossTargetThread(props.artifactId, props.apiBase, {
        targetId: item.targetId,
        threadId: item.threadId,
        unread: false,
      });
    }
  };
  const commitEntry = (entry: PendingWorkbenchReply): void => {
    void commitWorkbenchReply({
      entry,
      artifactId: props.artifactId,
      notifications: props.notifications,
      sendCrossTargetReply: (input) =>
        client.sendCrossTargetReply(props.artifactId, input),
      onReplyThread: props.onReplyThread,
      onMarkNotificationRead: props.onMarkNotificationRead,
      onMarkThreadRead: props.onMarkThreadRead,
    })
      .catch(() => false)
      .then((ok) =>
        store.dispatch({
          type: "set_reply_status",
          id: entry.id,
          status: ok ? "done" : "failed",
        }),
      );
  };
  const sendThreadReply = (
    thread: WorkbenchThreadItem,
    text: string,
    opts?: {
      readonly selectedOption?: ThreadOption;
      readonly attachments?: readonly Attachment[];
    },
  ): void => {
    store.dispatch({ type: "add_sticky_key", key: thread.key });
    if (!opts?.selectedOption) {
      store.dispatch({ type: "clear_draft", key: thread.key });
    }
    const entry: PendingWorkbenchReply = {
      id: `wb-send-${store.getState().pendingSeq + 1}`,
      targetId: thread.targetId,
      threadId: thread.threadId,
      text,
      selectedOptionId: opts?.selectedOption?.id,
      attachments: opts?.attachments ?? [],
      status: "sending",
      createdAt: new Date().toISOString(),
    };
    store.dispatch({ type: "enqueue_reply", entry });
    commitEntry(entry);
  };
  const moveList = (delta: number): void => {
    if (visibleItems.length === 0) return;
    const curIdx = selected
      ? visibleItems.findIndex((i) => i.key === selected.key)
      : -1;
    const next =
      visibleItems[
        curIdx < 0
          ? 0
          : (curIdx + delta + visibleItems.length) % visibleItems.length
      ];
    if (!next) return;
    const keepFocus = isSearchOrRowFocused(
      refs.dialogRef.current,
      refs.searchRef.current,
    );
    store.dispatch({ type: "select_item", key: next.key });
    markItemRead(next);
    if (!keepFocus) focusSearchHome();
  };
  const moveHubs = (delta: number): void => {
    const items = hubsDerived.groups.allOrdered;
    if (items.length === 0) return;
    const curIdx = hubsDerived.activeId
      ? items.findIndex((i) => i.artifactId === hubsDerived.activeId)
      : -1;
    const next =
      items[curIdx < 0 ? 0 : (curIdx + delta + items.length) % items.length];
    if (next) store.patch({ selectedHubId: next.artifactId });
  };
  const openHub = (item: ArtifactIndexEntry | null): void => {
    if (!item) return;
    if (item.artifactId === props.artifactId) props.onClose();
    else if (isOriginRelativeHref(item.url)) window.location.assign(item.url);
  };
  const openItem = (item: WorkbenchItem): void =>
    openWorkbenchItemAction(item, {
      ...props,
      searchText: data.parsedQuery.searchText,
    });
  const activateItem = (item: WorkbenchItem | null): void => {
    if (!item) return;
    if (hasNavigableTarget(item)) {
      openItem(item);
      return;
    }
    store.patch({
      focusZone: "pane",
      ...(isPhoneViewport() ? { mobileView: "detail" as const } : {}),
    });
    focusElementInsidePane(
      refs.paneRef.current,
      refs.composerRef.current,
      item,
    );
  };
  const cycleUnread = (scope: UnreadJumpScope): void => {
    const opts = { scope, currentTargetId: props.artifactId };
    const inVisible = pickNextUnreadWorkbenchItem(
      visibleItems,
      selected?.key ?? null,
      opts,
    );
    const next =
      inVisible ??
      pickNextUnreadWorkbenchItem(data.allItems, selected?.key ?? null, opts);
    if (!next) return;
    if (!inVisible) {
      store.dispatch({ type: "set_view", view: "inbox" });
      store.dispatch({ type: "clear_filters" });
    }
    store.dispatch({ type: "select_item", key: next.key });
    markItemRead(next);
  };
  const handleEscape = (): boolean => {
    if (model.menuOpen) {
      store.patch({ completionDismissed: true });
      return true;
    }
    if (state.openFilterMenu !== null) {
      store.patch({ openFilterMenu: null });
      focusSearchHome();
      return true;
    }
    if (isPhoneViewport() && state.mobileView === "detail") {
      store.patch({ mobileView: "list" });
      return true;
    }
    if (!isPhoneViewport() && isFocusInsideElement(refs.paneRef.current)) {
      focusSearchNow();
      return true;
    }
    if (state.query.length > 0 || model.hasActiveFilters) {
      store.dispatch({ type: "clear_filters" });
      focusSearchNow();
      return true;
    }
    props.onClose();
    return true;
  };
  const uploadFiles = (files: readonly File[]): void => {
    if (selected?.kind !== "thread" || files.length === 0) return;
    const key = selected.key;
    store.dispatch({
      type: "upload_delta",
      delta: files.length,
      clearError: true,
    });
    for (const file of files) {
      void props
        .onUploadFile(selected.targetId, file)
        .then((att) => {
          if (att) {
            store.dispatch({ type: "add_attachment", key, attachment: att });
          } else {
            store.patch({ uploadError: `Could not upload ${file.name}.` });
          }
        })
        .catch(() =>
          store.patch({ uploadError: `Could not upload ${file.name}.` }),
        )
        .finally(() => store.dispatch({ type: "upload_delta", delta: -1 }));
    }
  };
  return {
    focusSearchNow,
    focusSearchHome,
    markItemRead,
    commitEntry,
    sendThreadReply,
    moveList,
    moveActiveList: (delta: number): void =>
      isHubsView ? moveHubs(delta) : moveList(delta),
    activateActive: (): void =>
      isHubsView ? openHub(hubsDerived.selectedHub) : activateItem(selected),
    enterRightPane: (): void => {
      store.patch({ focusZone: "pane" });
      focusElementInsidePane(
        refs.paneRef.current,
        refs.composerRef.current,
        selected,
      );
    },
    changeView: (view: WorkbenchView): void => {
      store.dispatch({ type: "set_view", view });
      focusSearchHome();
    },
    completeNamespace: (
      completion: NamespaceCompletionState | null,
      ns: string,
    ): void => {
      if (!completion) return;
      const applied = applyNamespaceCompletion({
        raw: state.query,
        tokenStart: completion.tokenStart,
        tokenEnd: completion.tokenEnd,
        namespace: ns,
      });
      store.dispatch({
        type: "apply_namespace_completion",
        query: applied.query,
        caret: applied.caret,
      });
      queueMicrotask(() => {
        const el = refs.searchRef.current;
        if (!el) return;
        el.focus({ preventScroll: true });
        el.setSelectionRange(applied.caret, applied.caret);
      });
    },
    openHub,
    openItem,
    activateItem,
    cycleUnread,
    handleEscape,
    archiveHub: (item: ArtifactIndexEntry, archived: boolean): void => {
      focusSearchHome();
      void client.setHubArchived(item, archived).then((ok) => {
        if (ok) store.patch({ hubArchiveToast: { item, archived } });
      });
    },
    undoArchive: (): void => {
      const toast = state.hubArchiveToast;
      if (!toast) return;
      store.patch({
        hubArchiveToast: null,
        selectedHubId: toast.item.artifactId,
      });
      focusSearchHome();
      void client.setHubArchived(toast.item, !toast.archived);
    },
    deleteNote: props.onDeleteNote
      ? (noteId: string): void => {
          props.onDeleteNote?.(noteId);
          focusSearchHome();
        }
      : undefined,
    uploadFiles,
    resolveThread: (item: WorkbenchThreadItem): void => {
      resolveWorkbenchThread({
        item,
        notifications: props.notifications,
        onMarkNotificationRead: props.onMarkNotificationRead,
        onMarkThreadRead: props.onMarkThreadRead,
        onResolveLocal: props.onResolveThread,
        onPatchRemote: (input) =>
          client.patchCrossTargetThread(props.artifactId, props.apiBase, input),
      });
      focusSearchHome();
    },
    toggleReaction: (
      item: WorkbenchThreadItem,
      messageId: string,
      emoji: string,
    ): void => {
      if (item.unread) {
        store.dispatch({ type: "add_sticky_key", key: item.key });
      }
      if (item.isLocal) props.onReaction(item.threadId, messageId, emoji);
      else {
        void client.patchCrossTargetThread(props.artifactId, props.apiBase, {
          targetId: item.targetId,
          threadId: item.threadId,
          toggleReaction: { messageId, emoji },
        });
      }
    },
  };
}

export type SheetHandlers = ReturnType<typeof useSheetHandlers>;

function selectPendingReplies(
  replies: readonly PendingWorkbenchReply[],
  selected: WorkbenchItem | null,
): PendingWorkbenchReply[] {
  if (selected?.kind !== "thread") return [];
  return replies.filter(
    (e) => e.targetId === selected.targetId && e.threadId === selected.threadId,
  );
}

function selectActivePageVersion(
  selectedPageVersion: SheetModel["state"]["selectedPageVersion"],
  selected: WorkbenchItem | null,
) {
  if (selected?.kind !== "page" || !selectedPageVersion) return null;
  return selectedPageVersion.itemKey === selected.key
    ? selectedPageVersion.version
    : null;
}

export function selectActiveDraftState(
  state: SheetModel["state"],
  selected: WorkbenchItem | null,
) {
  const selectedKey = selected?.key ?? null;
  return {
    selectedKey,
    currentDraft: selectedKey ? (state.drafts[selectedKey] ?? "") : "",
    currentAttachments: selectedKey
      ? (state.draftAttachments[selectedKey] ?? EMPTY_ATTACHMENTS)
      : EMPTY_ATTACHMENTS,
    pendingForSelected: selectPendingReplies(state.pendingReplies, selected),
    activePageVersion: selectActivePageVersion(
      state.selectedPageVersion,
      selected,
    ),
  };
}

export type ActiveDraftState = ReturnType<typeof selectActiveDraftState>;

export interface WorkbenchContextValue {
  readonly props: CommandSheetProps;
  readonly model: SheetModel;
  readonly handlers: SheetHandlers;
  readonly active: ActiveDraftState;
  readonly paneVisible: boolean;
  readonly onStepMatch?: (delta: -1 | 1) => void;
}

export const WorkbenchContext = createContext<WorkbenchContextValue | null>(
  null,
);

export function useWorkbenchContext(): WorkbenchContextValue {
  const ctx = useContext(WorkbenchContext);
  if (!ctx) throw new Error("WorkbenchContext missing");
  return ctx;
}
