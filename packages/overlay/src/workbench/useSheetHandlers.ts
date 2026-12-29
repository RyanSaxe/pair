import type {
  ThreadOption,
  ArtifactIndexEntry,
  Attachment,
} from "@ryansaxe/pair-protocol/overlay-types";
import type { CommandSheetProps, SheetModel } from "./useCommandSheet.ts";
import {
  type PendingWorkbenchReply,
  type WorkbenchNoteItem,
  type WorkbenchThreadItem,
  applyNamespaceCompletion,
  isNeedsAnswerItem,
  listItemUpdates,
  type WorkbenchItem,
  type WorkbenchView,
} from "./workbenchModel.ts";
import type { RefObject } from "react";
import type { SheetStageOriginInput } from "../drawing/stageSession.ts";
import { prewarmHubHref } from "../lib/navigation.ts";
import {
  appendInboxThreadQuery,
  buildArtifactRouteUrl,
  isExplicitPreviewUrl,
  navigateHostOrAssign,
} from "../route.ts";
import { isOriginRelativeHref } from "../state/notifications.ts";
import { isOptimisticId } from "../state/runStatus.ts";
import { notificationMatchesThread } from "../state/seenStore.ts";
import type { UnreadJumpScope } from "../state/threadCycle.ts";
import { nextClientRequestId } from "../state/threadActions.ts";
import { resolveAliasedId } from "../state/threadStore.ts";
import {
  clearUndoScope,
  pushUndoToast,
  triggerUndoToast,
} from "../state/undoStore.ts";
import type { PopoverDraft, SheetInitialTab } from "../store/overlayStore.ts";
import { isCoarsePointer } from "../viewport.ts";
import {
  type CrossTargetPatch,
  type HubArchiveBatchResult,
  safeHref,
} from "./hubDataClient.ts";
import type { HubSection } from "./hubModel.ts";
import {
  focusElementInsidePane,
  isFocusInsideElement,
  isPhoneViewport,
  isSearchOrRowFocused,
  pickNeighbourKey,
  pickNextUnreadWorkbenchItem,
  stepThrough,
  type WorkbenchStore,
} from "./workbenchStore.ts";

function createReplyActions(
  props: CommandSheetProps,
  model: SheetModel,
  markThreadNotificationsRead: (threadId: string) => void,
) {
  const { workbenchStore: store, artifactId } = props;
  const { client, state, selected, active, isHubsView } = model;

  const sendLocalReply = (
    resolvedThreadId: string,
    entry: PendingWorkbenchReply,
  ): Promise<boolean> =>
    props.onReplyThread({
      threadId: resolvedThreadId,
      markdown: entry.text,
      attachments: [...(entry.attachments ?? [])],
      selectedOptionId: entry.selectedOptionId,
      clientRequestId: entry.clientRequestId,
    });

  const deliverReply = async (
    entry: PendingWorkbenchReply,
  ): Promise<boolean> => {
    const resolvedThreadId = resolveAliasedId(entry.threadId);
    const isLocal = entry.targetId === artifactId;
    if (isLocal && isOptimisticId(resolvedThreadId)) {
      const ok = await sendLocalReply(resolvedThreadId, entry);
      if (!ok) return false;
      const finalId = resolveAliasedId(resolvedThreadId);
      markThreadNotificationsRead(finalId);
      props.onMarkThreadRead(finalId);
      return true;
    }
    const { ok, notFound } = await client.sendCrossTargetReply(artifactId, {
      targetId: entry.targetId,
      threadId: resolvedThreadId,
      text: entry.text,
      selectedOptionId: entry.selectedOptionId,
      attachments: entry.attachments,
      clientRequestId: entry.clientRequestId,
    });
    if (!ok) {
      // A thread the hub has not saved yet still goes through this page.
      if (!notFound || !isLocal || entry.selectedOptionId) return false;
      const fallbackOk = await sendLocalReply(resolvedThreadId, entry);
      if (!fallbackOk) return false;
    }
    markThreadNotificationsRead(resolvedThreadId);
    if (isLocal) props.onMarkThreadRead(resolvedThreadId);
    return true;
  };
  const commitReply = (entry: PendingWorkbenchReply): void => {
    void deliverReply(entry)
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
    { key, targetId, threadId }: WorkbenchThreadItem,
    reply: Pick<
      PendingWorkbenchReply,
      "text" | "selectedOptionId" | "attachments"
    >,
  ): void => {
    store.dispatch({ type: "add_sticky_key", key });
    const entry: PendingWorkbenchReply = {
      ...reply,
      id: `wb-send-${store.getState().pendingSeq + 1}`,
      clientRequestId: nextClientRequestId(),
      targetId,
      threadId,
      status: "sending",
      createdAt: new Date().toISOString(),
    };
    store.dispatch({ type: "enqueue_reply", entry });
    commitReply(entry);
  };

  return {
    pickOption: (option: ThreadOption): void => {
      if (isHubsView || selected?.kind !== "thread") return;
      sendThreadReply(selected, {
        text: option.label,
        selectedOptionId: option.id,
      });
    },
    sendDraft: (): void => {
      if (selected?.kind !== "thread") return;
      const { attachments } = active;
      const text = active.draft.trim();
      if (!text && attachments.length === 0) return;
      store.dispatch({ type: "clear_draft", key: selected.key });
      sendThreadReply(selected, { text, attachments });
    },
    retryReply: (id: string): void => {
      const failed = state.pendingReplies.find(
        (entry) => entry.id === id && entry.status === "failed",
      );
      if (!failed) return;
      store.dispatch({ type: "set_reply_status", id, status: "sending" });
      commitReply(failed);
    },
    uploadFiles: (files: readonly File[]): void => {
      if (selected?.kind !== "thread" || files.length === 0) return;
      const { key, targetId } = selected;
      store.dispatch({
        type: "upload_delta",
        delta: files.length,
        clearError: true,
      });
      for (const file of files) {
        void props
          .onUploadFile(targetId, file)
          .catch(() => null)
          .then((attachment) => {
            if (attachment) {
              store.dispatch({ type: "add_attachment", key, attachment });
            } else {
              store.patch({ uploadError: `Could not upload ${file.name}.` });
            }
            store.dispatch({ type: "upload_delta", delta: -1 });
          });
      }
    },
  };
}

interface SheetRefs {
  readonly searchRef: RefObject<HTMLInputElement | null>;
  readonly paneRef: RefObject<HTMLElement | null>;
  readonly composerRef: RefObject<HTMLTextAreaElement | null>;
}

function applyArchiveResultToStore(opts: {
  readonly store: WorkbenchStore;
  readonly client: SheetModel["client"];
  readonly res: HubArchiveBatchResult;
  readonly archived: boolean;
  readonly orderedIds: readonly string[];
  readonly currentId: string | null;
  readonly focusSearchHome: () => void;
}): void {
  const { store, client, res, archived, orderedIds, currentId } = opts;
  if (!res.ok || res.updatedIds.length === 0) return;
  const leaving = new Set([...res.updatedIds, ...res.cascadedIds]);
  const isLeaving = currentId !== null && leaving.has(currentId);
  const nextHubId = isLeaving
    ? pickNeighbourKey(orderedIds, leaving, currentId)
    : currentId;
  const count = res.updatedIds.length;
  const noun = count === 1 ? "Hub" : `${count} hubs`;
  const targetIds = [...res.updatedIds, ...res.cascadedIds];
  pushUndoToast({
    id: `hub-archive:${targetIds.join(",")}`,
    scope: "hubs",
    label: `${noun} ${archived ? "archived" : "restored"}`,
    onUndo: () => {
      store.patch({ selectedHubId: res.updatedIds[0] ?? null });
      opts.focusSearchHome();
      void client.archiveHubsBatch(targetIds, !archived);
    },
  });
  if (isLeaving) {
    store.patch({
      selectedHubId: nextHubId,
      ...(isPhoneViewport() ? { mobileView: "list" } : {}),
    });
  }
}

function advanceSelectionAfterResolve(opts: {
  readonly store: WorkbenchStore;
  readonly item: WorkbenchThreadItem;
  readonly view: WorkbenchView;
  readonly visibleItems: readonly WorkbenchItem[];
  readonly selectedKey: string | null;
}): void {
  const { store, item, view, visibleItems, selectedKey } = opts;
  if (view === "inbox" || view === "waiting") {
    const nextKey = pickNeighbourKey(
      visibleItems.map((i) => i.key),
      new Set([item.key]),
      selectedKey,
    );
    store.dispatch({
      type: "select_after_removal",
      nextKey,
      returnToListOnPhone: true,
    });
    return;
  }
  if (isPhoneViewport()) store.patch({ mobileView: "list" });
}

function resolveThreadHref(item: WorkbenchThreadItem): string | null {
  const { sourceHref, threadId, anchorRoute } = item;
  if (sourceHref) {
    return item.isExternal
      ? appendInboxThreadQuery(sourceHref, threadId)
      : sourceHref;
  }
  return item.isLocal && anchorRoute
    ? `${buildArtifactRouteUrl(item.targetId, anchorRoute)}#thread=${encodeURIComponent(threadId)}`
    : null;
}

export function useSheetHandlers(
  props: CommandSheetProps,
  model: SheetModel,
  refs: SheetRefs,
) {
  const { workbenchStore: store, artifactId, apiBase } = props;
  const { client, state, data, hubs, visibleItems, selected, active } = model;
  const { isHubsView } = model;

  // ── Focus ──

  /** A touch keyboard must never open just because focus moved back. */
  const focusSearch = (caretToEnd = false): void => {
    const input = refs.searchRef.current;
    if (!input || isCoarsePointer() || isPhoneViewport()) return;
    input.focus({ preventScroll: true });
    const end = input.value.length;
    if (caretToEnd) input.setSelectionRange(end, end);
  };
  /** Also wins over a control that is about to unmount and drop the focus. */
  const focusSearchHome = (caretToEnd = false): void => {
    focusSearch(caretToEnd);
    queueMicrotask(() => focusSearch(caretToEnd));
  };
  const enterPane = (): void =>
    focusElementInsidePane(
      refs.paneRef.current,
      refs.composerRef.current,
      selected,
    );

  // ── Read state ──

  const markThreadNotificationsRead = (threadId: string): void => {
    if (isExplicitPreviewUrl()) return;
    const ids = new Set([threadId]);
    for (const notif of props.notifications) {
      if (notif.unread && notificationMatchesThread(notif, ids)) {
        props.onMarkNotificationRead(notif.id);
      }
    }
  };
  const patchRemote = (
    { targetId, threadId }: WorkbenchThreadItem,
    patch: CrossTargetPatch,
  ): void =>
    void client.patchCrossTargetThread(artifactId, apiBase, {
      targetId,
      threadId,
      ...patch,
    });
  const markItemRead = (
    item: WorkbenchItem,
    opts?: { readonly explicit?: boolean },
  ): void => {
    if (
      !item.unread ||
      (!opts?.explicit && isNeedsAnswerItem(item)) ||
      isExplicitPreviewUrl()
    ) {
      return;
    }
    store.dispatch({ type: "add_sticky_key", key: item.key });
    for (const update of listItemUpdates(item)) {
      if (update.unread) {
        props.onMarkNotificationRead(update.id);
      }
    }
    if (item.kind === "thread") {
      markThreadNotificationsRead(item.threadId);
      if (item.isLocal) props.onMarkThreadRead(item.threadId);
      else patchRemote(item, { unread: false });
    }
  };
  // ── Selection and opening ──

  const selectAndRead = (
    item: WorkbenchItem,
    opts?: { readonly mobileDetail?: boolean; readonly reveal?: boolean },
  ): void => {
    store.dispatch({
      type: "select_item",
      key: item.key,
      mobileDetail: opts?.mobileDetail,
      reveal: opts?.reveal,
    });
    markItemRead(item);
  };
  const moveList = (delta: number): void => {
    const current = visibleItems.find((i) => i.key === selected?.key) ?? null;
    const next = stepThrough(visibleItems, current, delta);
    if (!next) return;
    const keepFocus = isSearchOrRowFocused(refs.searchRef.current);
    selectAndRead(next, { reveal: true });
    if (!keepFocus) focusSearchHome();
  };
  const openHub = (item: ArtifactIndexEntry | null): void => {
    if (!item) return;
    if (item.artifactId === artifactId) props.onClose();
    else if (isOriginRelativeHref(item.url)) leaveTo(item.url);
  };
  const leaveTo = (href: string): void => {
    props.onClose();
    navigateHostOrAssign(safeHref(href));
  };
  const openThread = (item: WorkbenchThreadItem): void => {
    const isOwn = item.isLocal && !item.isExternal;
    const href =
      isOwn && item.isOnCurrentRoute ? null : resolveThreadHref(item);
    if (href) {
      leaveTo(href);
      return;
    }
    if (!isOwn) return;
    const draftText = state.drafts[item.key] ?? "";
    const draftAtts = state.draftAttachments[item.key] ?? [];
    const draft: PopoverDraft | undefined =
      draftText.trim() || draftAtts.length > 0
        ? { text: draftText, attachments: [...draftAtts] }
        : undefined;
    props.onSelectThread(item.threadId, draft);
  };
  const openItem = (item: WorkbenchItem): void => {
    switch (item.kind) {
      case "thread":
        openThread(item);
        break;
      case "note":
        props.onSelectNote(item.note.id);
        break;
      case "notification":
        props.onJumpNotification(item.notification);
        break;
      case "page": {
        const find = data.parsedQuery.searchText;
        const canFind = find !== "" && !item.href.includes("#");
        leaveTo(
          canFind ? `${item.href}#find=${encodeURIComponent(find)}` : item.href,
        );
      }
    }
  };
  const activateItem = (item: WorkbenchItem | null): void => {
    if (!item) return;
    const isAnswerOnly =
      item.kind === "thread" &&
      !item.sourceHref &&
      (!item.isLocal || item.isExternal);
    if (!isAnswerOnly) {
      openItem(item);
      return;
    }
    if (isPhoneViewport()) store.patch({ mobileView: "detail" });
    enterPane();
  };

  // ── Drawing and lightbox hand-offs ──

  const originTab: SheetInitialTab = state.view === "inbox" ? "updates" : "all";
  const buildDrawOrigin = (): SheetStageOriginInput | null =>
    selected?.kind === "thread"
      ? {
          initialTab: originTab,
          threadKey: selected.key,
          threadId: selected.threadId,
          targetId: selected.targetId,
          draftText: active.draft,
          attachments: [...active.attachments],
        }
      : null;

  return {
    ...createReplyActions(props, model, markThreadNotificationsRead),
    focusSearch,
    focusSearchHome,
    enterPane,
    markItemRead,
    selectRow: (item: WorkbenchItem): void => {
      selectAndRead(item, { mobileDetail: isPhoneViewport(), reveal: false });
      focusSearch();
    },
    moveList,
    moveActiveList: (delta: number): void => {
      if (!isHubsView) {
        moveList(delta);
        return;
      }
      const next = stepThrough(hubs.ordered, hubs.selectedHub, delta);
      if (next) {
        if (next.artifactId !== artifactId) prewarmHubHref(next.url);
        store.dispatch({
          type: "select_hub",
          hubId: next.artifactId,
          reveal: true,
        });
      }
    },
    selectHub: ({ artifactId: hubId, url }: ArtifactIndexEntry): void => {
      if (hubId !== artifactId) prewarmHubHref(url);
      store.dispatch({
        type: "select_hub",
        hubId,
        mobileDetail: isPhoneViewport(),
        reveal: false,
      });
      focusSearch();
    },
    activateItem,
    activateActive: (): void =>
      isHubsView ? openHub(hubs.selectedHub) : activateItem(selected),
    openItem,
    openHub,
    changeView: (view: WorkbenchView): void => {
      store.dispatch({ type: "set_view", view });
      focusSearchHome();
    },
    dismissFilterMenu: (viaKeyboard: boolean): void => {
      store.patch({ openFilterMenu: null });
      if (viaKeyboard) focusSearchHome();
    },
    selectScope: (localOnly: boolean, namespace: string | null): void => {
      store.dispatch({ type: "set_scope", localOnly, namespace });
      focusSearchHome(true);
    },
    completeNamespace: (namespace: string): void => {
      if (!model.completion) return;
      const next = applyNamespaceCompletion({
        ...model.completion,
        raw: state.query,
        namespace,
      });
      store.dispatch({ type: "apply_namespace_completion", ...next });
      queueMicrotask(() => {
        refs.searchRef.current?.focus({ preventScroll: true });
        refs.searchRef.current?.setSelectionRange(next.caret, next.caret);
      });
    },
    cycleUnread: (scope: UnreadJumpScope): void => {
      const opts = { scope, currentTargetId: artifactId };
      let next = pickNextUnreadWorkbenchItem(visibleItems, selected, opts);
      if (!next) {
        next = pickNextUnreadWorkbenchItem(data.allItems, selected, opts);
        if (!next) return;
        store.dispatch({ type: "set_view", view: "inbox" });
        store.dispatch({ type: "clear_filters" });
      }
      selectAndRead(next, { reveal: true });
    },
    /** Backs out one layer at a time, and closes the Workbench last. */
    handleEscape: (): boolean => {
      const isPhone = isPhoneViewport();
      if (model.completion) {
        store.patch({ completionDismissed: true });
      } else if (state.openFilterMenu !== null) {
        store.patch({ openFilterMenu: null });
        focusSearchHome();
      } else if (isPhone && state.mobileView === "detail") {
        store.patch({ mobileView: "list" });
      } else if (!isPhone && isFocusInsideElement(refs.paneRef.current)) {
        focusSearch();
      } else if (state.query || data.hasActiveFilters) {
        store.dispatch({ type: "clear_filters" });
        focusSearch();
      } else props.onClose();
      return true;
    },
    archiveHubs: (
      items: readonly ArtifactIndexEntry[],
      archived: boolean,
      opts?: { readonly bulk?: boolean },
    ): void => {
      const first = items[0];
      if (!first) return;
      focusSearchHome();
      const orderedIds = hubs.ordered.map((h) => h.artifactId);
      const currentId = hubs.selectedHub?.artifactId ?? null;
      const request =
        opts?.bulk || items.length > 1
          ? client.archiveHubsBatch(
              items.map((item) => item.artifactId),
              archived,
              { skipActive: opts?.bulk === true },
            )
          : client.setHubArchived(first, archived);
      void request.then((res) =>
        applyArchiveResultToStore({
          store,
          client,
          res,
          archived,
          orderedIds,
          currentId,
          focusSearchHome,
        }),
      );
    },
    toggleHubSection: (section: HubSection): void => {
      store.dispatch({ type: "toggle_hub_section", section });
      focusSearch();
    },
    undoArchive: (): void => {
      triggerUndoToast("hubs");
    },
    resolveThread: (item: WorkbenchThreadItem): void => {
      const resolved = !item.resolved;
      const resolvedId = resolveAliasedId(item.threadId);
      const applyResolvedUi = (targetThreadId: string): void => {
        const targetKey = `thread:${item.targetId}:${targetThreadId}`;
        const curKey = store.getState().selectedKey;
        const effectiveKey = curKey === targetKey ? item.key : curKey;
        advanceSelectionAfterResolve({
          store,
          item,
          view: state.view,
          visibleItems,
          selectedKey: effectiveKey,
        });
        markThreadNotificationsRead(targetThreadId);
        pushUndoToast({
          id: `resolve:${targetKey}`,
          scope: "inbox",
          label: "Thread resolved",
          onUndo: () => {
            const latestId = resolveAliasedId(targetThreadId);
            store.patch({ selectedKey: `thread:${item.targetId}:${latestId}` });
            if (item.isLocal) void props.onResolveThread(latestId, false);
            else {
              void client.patchCrossTargetThread(artifactId, apiBase, {
                targetId: item.targetId,
                threadId: latestId,
                resolved: false,
              });
            }
            focusSearchHome();
          },
        });
      };
      if (item.isLocal && isOptimisticId(resolvedId)) {
        if (!resolved) clearUndoScope("inbox");
        void Promise.resolve(props.onResolveThread(resolvedId, resolved)).then(
          (ok) => {
            if (!ok || !resolved) return;
            const finalId = resolveAliasedId(resolvedId);
            props.onMarkThreadRead(finalId);
            applyResolvedUi(finalId);
            focusSearchHome();
          },
        );
        return;
      }
      if (resolved) applyResolvedUi(resolvedId);
      else clearUndoScope("inbox");
      if (item.isLocal) {
        if (resolved) props.onMarkThreadRead(resolvedId);
        void props.onResolveThread(resolvedId, resolved);
      } else patchRemote({ ...item, threadId: resolvedId }, { resolved });
      focusSearchHome();
    },
    toggleThreadInclude: (item: WorkbenchThreadItem): void => {
      const next = item.includeInReview !== true;
      const resolvedId = resolveAliasedId(item.threadId);
      if (item.isLocal) {
        props.onToggleThreadInclude?.(resolvedId, next, true);
      } else {
        patchRemote(
          { ...item, threadId: resolvedId },
          { includeInReview: next },
        );
      }
    },
    deleteNote: (item: WorkbenchNoteItem): void => {
      if (!props.onDeleteNote) return;
      const nextKey = pickNeighbourKey(
        visibleItems.map((i) => i.key),
        new Set([item.key]),
        selected?.key ?? null,
      );
      store.dispatch({
        type: "select_after_removal",
        nextKey,
        returnToListOnPhone: true,
      });
      props.onDeleteNote(item.note.id);
      focusSearchHome();
    },
    toggleReaction: (messageId: string, emoji: string): void => {
      if (selected?.kind !== "thread") return;
      if (selected.unread) {
        store.dispatch({ type: "add_sticky_key", key: selected.key });
      }
      if (selected.isLocal) {
        props.onReaction(selected.threadId, messageId, emoji);
      } else patchRemote(selected, { toggleReaction: { messageId, emoji } });
    },
    reportMatches: (matches: {
      readonly total: number;
      readonly active: number;
    }): void =>
      store.patch({ matchTotal: matches.total, matchIndex: matches.active }),
    openDraw: (): void => {
      const origin = buildDrawOrigin();
      if (origin) props.onOpenDraw(origin);
    },
    editDrawing: (attachment: Attachment): void => {
      const origin = buildDrawOrigin();
      if (origin) props.onEditDrawing(attachment, origin);
    },
    previewAttachment: (attachment: Attachment, editable = false): void => {
      const origin = buildDrawOrigin();
      props.onPreviewAttachment({
        attachment,
        editable,
        initialTab: originTab,
        initialThreadId: origin?.threadId,
        targetId: origin?.targetId ?? artifactId,
        pendingReplyDraft: origin
          ? {
              threadKey: origin.threadKey,
              text: origin.draftText,
              attachments: origin.attachments,
            }
          : undefined,
      });
    },
  };
}

export type SheetHandlers = ReturnType<typeof useSheetHandlers>;
