/** Everything the Workbench does in response to the reviewer. */
import type { RefObject } from "react";
import type {
  ArtifactIndexEntry,
  Attachment,
} from "@ryansaxe/pair-protocol/overlay-types";
import type { SheetStageOriginInput } from "../drawing/stageSession.ts";
import {
  appendInboxThreadQuery,
  buildArtifactRouteUrl,
  isExplicitPreviewUrl,
  navigateHostOrAssign,
} from "../route.ts";
import {
  isOriginRelativeHref,
  notificationMatchesThread,
} from "../state/notifications.ts";
import type { UnreadJumpScope } from "../state/threadCycle.ts";
import type { SheetInitialTab } from "../store/overlayStore.ts";
import { isCoarsePointer } from "../viewport.ts";
import type { CrossTargetPatch } from "./hubDataClient.ts";
import { safeHref } from "./hubPayloads.ts";
import { createReplyActions } from "./replyActions.ts";
import type { CommandSheetProps, SheetModel } from "./useCommandSheet.ts";
import {
  applyNamespaceCompletion,
  isNeedsAnswerItem,
  type WorkbenchItem,
  type WorkbenchThreadItem,
  type WorkbenchView,
} from "./workbenchModel.ts";
import {
  focusElementInsidePane,
  isFocusInsideElement,
  isPhoneViewport,
  isSearchOrRowFocused,
  pickNextUnreadWorkbenchItem,
  stepThrough,
} from "./workbenchNav.ts";

export interface SheetRefs {
  readonly searchRef: RefObject<HTMLInputElement | null>;
  readonly paneRef: RefObject<HTMLElement | null>;
  readonly composerRef: RefObject<HTMLTextAreaElement | null>;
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
  const markItemRead = (item: WorkbenchItem): void => {
    if (!item.unread || isNeedsAnswerItem(item) || isExplicitPreviewUrl()) {
      return;
    }
    store.dispatch({ type: "add_sticky_key", key: item.key });
    if (item.kind === "notification") {
      props.onMarkNotificationRead(item.notification.id);
    } else if (item.kind === "thread") {
      markThreadNotificationsRead(item.threadId);
      if (item.isLocal) props.onMarkThreadRead(item.threadId);
      else patchRemote(item, { unread: false });
    }
  };
  // ── Selection and opening ──

  const selectAndRead = (item: WorkbenchItem, mobileDetail = false): void => {
    store.dispatch({ type: "select_item", key: item.key, mobileDetail });
    markItemRead(item);
  };
  const moveList = (delta: number): void => {
    const current = visibleItems.find((i) => i.key === selected?.key) ?? null;
    const next = stepThrough(visibleItems, current, delta);
    if (!next) return;
    const keepFocus = isSearchOrRowFocused(refs.searchRef.current);
    selectAndRead(next);
    if (!keepFocus) focusSearchHome();
  };
  const openHub = (item: ArtifactIndexEntry | null): void => {
    if (!item) return;
    if (item.artifactId === artifactId) props.onClose();
    else if (isOriginRelativeHref(item.url)) window.location.assign(item.url);
  };
  const leaveTo = (href: string): void => {
    props.onClose();
    navigateHostOrAssign(safeHref(href));
  };
  const openThread = (item: WorkbenchThreadItem): void => {
    const isOwn = item.isLocal && !item.isExternal;
    const href =
      isOwn && item.isOnCurrentRoute ? null : resolveThreadHref(item);
    if (href) leaveTo(href);
    else if (isOwn) props.onSelectThread(item.threadId);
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
      selectAndRead(item, isPhoneViewport());
      focusSearch();
    },
    moveList,
    moveActiveList: (delta: number): void => {
      if (!isHubsView) {
        moveList(delta);
        return;
      }
      const next = stepThrough(hubs.ordered, hubs.selectedHub, delta);
      if (next) store.patch({ selectedHubId: next.artifactId });
    },
    selectHub: ({ artifactId: selectedHubId }: ArtifactIndexEntry): void => {
      store.patch({
        openFilterMenu: null,
        selectedHubId,
        ...(isPhoneViewport() && { mobileView: "detail" }),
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
      selectAndRead(next);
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
    archiveHub: (item: ArtifactIndexEntry, archived: boolean): void => {
      focusSearchHome();
      void client.setHubArchived(item, archived).then((ok) => {
        if (ok) store.patch({ hubArchiveToast: { item, archived } });
      });
    },
    undoArchive: (): void => {
      const toast = state.hubArchiveToast;
      if (!toast) return;
      const selectedHubId = toast.item.artifactId;
      store.patch({ hubArchiveToast: null, selectedHubId });
      focusSearchHome();
      void client.setHubArchived(toast.item, !toast.archived);
    },
    resolveThread: (item: WorkbenchThreadItem): void => {
      const resolved = !item.resolved;
      if (resolved) markThreadNotificationsRead(item.threadId);
      if (item.isLocal) {
        if (resolved) props.onMarkThreadRead(item.threadId);
        props.onResolveThread(item.threadId, resolved);
      } else patchRemote(item, { resolved });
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
