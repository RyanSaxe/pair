/**
 * Linear-grade Split Command Workbench (`.sheet.cw`): 48px borderless header
 * with inline `in:<ns>` query syntax, integrated `[Inbox N | All]` scope
 * control, 2-line semantic list with real Pinning,
 * `--raise` live reading & reply pane with bare numbered quick-picks,
 * image/file upload & Draw/Sketch stage, and 3.5s real delayed-send Undo.
 */
import type { ReactElement, RefObject } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { NotificationItem } from "@ryansaxe/pair-protocol";
import type {
  Attachment,
  FeedbackState,
  ThreadOption,
} from "@ryansaxe/pair-protocol/overlay-types";
import type { SheetStageOriginInput } from "../drawing/stageSession.ts";
import {
  commitWorkbenchReply,
  markThreadNotificationsRead,
  resolveWorkbenchThread,
  useActivePaneSync,
  useDelayedSendController,
  useWorkbenchMatchNav,
} from "../hooks/useCommandSheetData.ts";
import {
  surfaceSizeKey,
  useDraggableSurface,
} from "../hooks/useDraggableSurface.ts";
import { useResizableSurface } from "../hooks/useResizableSurface.ts";
import { useSheetResize } from "../hooks/useSheetResize.ts";
import { useWorkbenchData } from "../hooks/useWorkbenchData.ts";
import {
  useWorkbenchDrafts,
  type SheetLightboxPayload,
} from "../hooks/useWorkbenchDrafts.ts";
import {
  groupWorkbenchListSections,
  isNeedsAnswerItem,
  type RemoteEnrichedThread,
  type WorkbenchItem,
  type WorkbenchThreadItem,
  type WorkbenchView,
} from "../hooks/workbenchTypes.ts";
import type { UnreadJumpScope } from "../state/threadCycle.ts";
import {
  type DelayedSendCommitOptions,
  type DelayedSendEntry,
} from "../state/delayedSend.ts";
import type {
  SheetInitialTab,
  SheetPendingReplyDraft,
} from "../state/surface.ts";
import {
  applyNamespaceCompletion,
  detectNamespaceCompletion,
} from "../state/workbenchQuery.ts";
import {
  hasNamespaceToken,
  setNamespaceInQuery,
} from "../state/workbenchFilters.ts";
import { isCoarsePointer, useVisualViewportSelect } from "../viewport.ts";
import {
  addKeyToSet,
  buildOrderEpochKey,
  focusElementInsidePane,
  handleWorkbenchDialogKeyDown,
  hasNavigableTarget,
  includeInitialThread,
  isFocusInsideElement,
  isParsedQueryActive,
  isPhoneViewport,
  openWorkbenchItemAction,
  pickNextUnreadWorkbenchItem,
  isWorkbenchBusyResizing,
  resolveInitialMobileView,
  resolveInitialWorkbenchView,
  resolveReplyToastLabel,
  resolveRowDestination,
  resolveSelectedWorkbenchItem,
  resolveWorkbenchPlacement,
} from "./commandSheetHelpers.ts";
import { useInboxIncomingSections } from "../state/inboxIncoming.ts";
import {
  useWorkbenchFilters,
  WorkbenchFilterBar,
  type OpenFilterMenu,
} from "./WorkbenchFilterBar.tsx";
import {
  useWorkbenchHubsController,
  WorkbenchHubsSplit,
} from "./WorkbenchHubs.tsx";
import { OverlaySurface } from "./OverlaySurface.tsx";
import { WorkbenchList } from "./WorkbenchList.tsx";
import { WorkbenchPane } from "./WorkbenchPane.tsx";
import { WorkbenchSearchBar } from "./WorkbenchSearchBar.tsx";

export type SheetLightboxRequest = SheetLightboxPayload;

export interface CommandSheetProps {
  readonly artifactId: string;
  readonly artifactTitle: string;
  readonly apiBase: string;
  readonly hubBase?: string;
  readonly namespace?: string;
  readonly scopeLabel?: string;
  readonly revisionLabel?: string;
  readonly revisionHrefTemplate?: string;
  readonly hideRevisionFooter?: boolean;
  readonly initialTab?: SheetInitialTab;
  readonly initialThreadId?: string;
  readonly initialNotificationId?: string;
  readonly pendingReplyDraft?: SheetPendingReplyDraft;
  readonly hasPrevious: boolean;
  readonly revision: number;
  readonly feedback: FeedbackState;
  readonly unreadThreadIds: ReadonlySet<string>;
  readonly notifications: readonly NotificationItem[];
  readonly remoteThreads?: readonly RemoteEnrichedThread[];
  readonly onUpsertRemoteThread?: (thread: RemoteEnrichedThread) => void;
  readonly onRefreshThreads?: () => void;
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
}

function isSearchOrRowFocused(
  dialog: HTMLDialogElement | null,
  searchInput: HTMLInputElement | null,
): boolean {
  const rootNode = dialog?.getRootNode();
  const activeEl =
    rootNode instanceof ShadowRoot || rootNode instanceof Document
      ? rootNode.activeElement
      : null;
  return (
    activeEl === searchInput ||
    (activeEl instanceof HTMLElement && activeEl.classList.contains("cw-row"))
  );
}

function resolveBackLabel(
  isSearching: boolean,
  effectiveView: WorkbenchView,
): string {
  if (effectiveView === "hubs") return "Hubs";
  if (isSearching) return "Results";
  if (effectiveView === "waiting") return "Waiting";
  return effectiveView === "search" ? "Search" : "Inbox";
}

function resolveVisibleToast(
  activeToast: DelayedSendEntry | null,
  selected: WorkbenchItem | null,
): DelayedSendEntry | null {
  if (!activeToast || selected?.kind !== "thread") return null;
  if (
    activeToast.targetId === selected.targetId &&
    activeToast.threadId === selected.threadId
  ) {
    return activeToast;
  }
  return null;
}

const selectIsNarrow = (snap: { readonly narrow: boolean }): boolean =>
  snap.narrow;
const selectSurfaceMode = (snap: {
  readonly surfaceMode: "floating" | "sheet";
}): "floating" | "sheet" => snap.surfaceMode;

function resolveSheetModeMeta(opts: {
  readonly effectiveView: WorkbenchView;
  readonly isNarrow: boolean;
  readonly mobileView: "list" | "detail";
  readonly initialThreadId?: string;
  readonly completion: ReturnType<typeof detectNamespaceCompletion>;
  readonly menuOpen: boolean;
  readonly selected: WorkbenchItem | null;
  readonly props: CommandSheetProps;
}): {
  readonly isHubsView: boolean;
  readonly paneVisible: boolean;
  readonly dialogLabel: string;
  readonly dialogAttrs: Record<string, string | undefined>;
  readonly modalAutoFocus: boolean;
  readonly activeCompletion: ReturnType<typeof detectNamespaceCompletion>;
  readonly activeMenuOpen: boolean;
  readonly openNavigates: boolean;
} {
  const isHubsView = opts.effectiveView === "hubs";
  const paneVisible =
    (!opts.isNarrow || opts.mobileView === "detail") && !isHubsView;
  const openNavigates =
    opts.selected !== null &&
    resolveRowDestination(opts.selected, {
      artifactId: opts.props.artifactId,
      currentRoute: opts.props.currentRoute,
      revisionLabel: opts.props.revisionLabel,
      currentRevision: opts.props.revision,
    }).navigates;
  return {
    isHubsView,
    paneVisible,
    dialogLabel: "Inbox, hubs and search",
    dialogAttrs: {
      "data-view": opts.mobileView,
      "data-tray-tall": "true",
      "data-hubs": isHubsView ? "true" : undefined,
    },
    modalAutoFocus: !isCoarsePointer() && !opts.initialThreadId,
    activeCompletion: isHubsView ? null : opts.completion,
    activeMenuOpen: !isHubsView && opts.menuOpen,
    openNavigates,
  };
}

export function CommandSheet(props: CommandSheetProps): ReactElement {
  const isNarrow = useVisualViewportSelect(selectIsNarrow);
  const surfaceMode = useVisualViewportSelect(selectSurfaceMode);
  const [view, setView] = useState<WorkbenchView>(() =>
    resolveInitialWorkbenchView(props.initialTab, props.initialThreadId),
  );
  const [query, setQuery] = useState("");
  const [caret, setCaret] = useState(0);
  const [completionDismissed, setCompletionDismissed] = useState(false);
  const [selectedKey, setSelectedKey] = useState<string | null>(
    () => props.pendingReplyDraft?.threadKey ?? null,
  );
  const [mobileView, setMobileView] = useState<"list" | "detail">(() =>
    resolveInitialMobileView(
      props.initialThreadId,
      props.initialNotificationId,
    ),
  );
  const [openFilterMenu, setOpenFilterMenu] = useState<OpenFilterMenu>(null);
  const [stickyKeys, setStickyKeys] = useState<Set<string>>(() => new Set());

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const paneRef = useRef<HTMLElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);

  const resize = useResizableSurface("sheet");
  const drag = useDraggableSurface({
    surfaceRef: dialogRef,
    clampKey: surfaceSizeKey(resize.size),
    pauseClamp: resize.resizing,
  });

  const data = useWorkbenchData({
    artifactId: props.artifactId,
    artifactTitle: props.artifactTitle,
    apiBase: props.apiBase,
    hubBase: props.hubBase ?? "",
    namespace: props.namespace,
    currentRoute: props.currentRoute,
    revision: props.revision,
    feedback: props.feedback,
    unreadThreadIds: props.unreadThreadIds,
    notifications: props.notifications,
    remoteThreads: props.remoteThreads,
    onUpsertRemoteThread: props.onUpsertRemoteThread,
    onRefreshRemoteThreads: props.onRefreshThreads,
    view,
    rawQuery: query,
    caret,
    stickyInboxKeys: stickyKeys,
  });

  const baseVisibleItems = useMemo(
    () =>
      includeInitialThread({
        visibleItems: data.visibleItems,
        allItems: data.allItems,
        effectiveView: data.effectiveView,
        initialThreadId: props.initialThreadId,
        initialNotificationId: props.initialNotificationId,
      }),
    [
      data.visibleItems,
      data.allItems,
      data.effectiveView,
      props.initialThreadId,
      props.initialNotificationId,
    ],
  );

  const filters = useWorkbenchFilters({
    items: baseVisibleItems,
    allItems: data.allItems,
    activeNamespace: data.parsedQuery.activeNamespace,
    artifactId: props.artifactId,
    revisionLabel: props.revisionLabel,
  });
  const isSearching = isParsedQueryActive(data.parsedQuery);
  const isFiltered = isSearching || filters.hasActiveFilters;
  const rawSections = useMemo(
    () =>
      groupWorkbenchListSections(filters.filteredItems, {
        view: data.effectiveView,
        isSearching: isFiltered,
        stickyKeys,
        distance: {
          artifactId: props.artifactId,
          currentRoute: props.currentRoute,
          scopeLabel: props.scopeLabel,
        },
      }),
    [
      filters.filteredItems,
      data.effectiveView,
      isFiltered,
      stickyKeys,
      props.artifactId,
      props.currentRoute,
      props.scopeLabel,
    ],
  );
  const orderEpochKey = buildOrderEpochKey({
    effectiveView: data.effectiveView,
    parsedQuery: data.parsedQuery,
    filters,
  });
  const inboxOrder = useInboxIncomingSections({
    rawSections,
    epochKey: orderEpochKey,
    trackIncomingUnread: data.effectiveView === "inbox" && !isFiltered,
  });
  const frozenSections = inboxOrder.sections;
  const visibleItems = useMemo(
    () => frozenSections.flatMap((section) => section.items),
    [frozenSections],
  );

  const completion = useMemo(
    () =>
      detectNamespaceCompletion({
        raw: query,
        caret,
        knownNamespaces: data.knownNamespaces,
      }),
    [query, caret, data.knownNamespaces],
  );
  const menuOpen = completion !== null && !completionDismissed;

  const selected = resolveSelectedWorkbenchItem({
    visibleItems,
    allItems: data.allItems,
    selectedKey,
    initialThreadId: props.initialThreadId,
    initialNotificationId: props.initialNotificationId,
  });

  const draftCtrl = useWorkbenchDrafts({
    selected,
    pendingReplyDraft: props.pendingReplyDraft,
    onUploadFile: props.onUploadFile,
  });

  const commitSend = useCallback(
    (
      entry: DelayedSendEntry,
      opts?: DelayedSendCommitOptions,
    ): Promise<boolean> =>
      commitWorkbenchReply({
        entry,
        commitOpts: opts,
        artifactId: props.artifactId,
        notifications: props.notifications,
        sendCrossTargetReply: data.sendCrossTargetReply,
        onReplyThread: props.onReplyThread,
        onMarkNotificationRead: props.onMarkNotificationRead,
        onMarkThreadRead: props.onMarkThreadRead,
      }),
    [data, props],
  );

  const delayed = useDelayedSendController(commitSend);

  const handleClose = useCallback((): void => {
    void delayed.queue.flushAll({ keepalive: true });
    props.onClose();
  }, [delayed.queue, props]);
  const sheetResize = useSheetResize({
    key: "sheet",
    tall: true,
    onCollapse: handleClose,
  });

  const handleOpenItem = useCallback(
    (item: WorkbenchItem): void => {
      const searchText = data.parsedQuery.searchText;
      openWorkbenchItemAction(item, { ...props, searchText }, () =>
        delayed.queue.flushAll({ keepalive: true }),
      );
    },
    [delayed.queue, props, data.parsedQuery.searchText],
  );

  const scheduleThreadSend = useCallback(
    (
      thread: WorkbenchThreadItem,
      text: string,
      opts?: {
        selectedOption?: ThreadOption;
        attachments?: readonly Attachment[];
      },
    ): void => {
      const selectedOption = opts?.selectedOption;
      const sendAttachments = opts?.attachments ?? [];
      const prevDraft = draftCtrl.getDraftForKey(thread.key);
      const prevAttachments = draftCtrl.getAttachmentsForKey(thread.key);
      setStickyKeys((prev) => addKeyToSet(prev, thread.key));
      if (!selectedOption) draftCtrl.clearDraftForKey(thread.key);
      delayed.queue.schedule({
        targetId: thread.targetId,
        threadId: thread.threadId,
        text,
        selectedOptionId: selectedOption?.id,
        attachments: sendAttachments,
        previousDraft: selectedOption ? prevDraft : text,
        previousAttachments: selectedOption ? prevAttachments : sendAttachments,
        toastLabel: resolveReplyToastLabel(
          selectedOption,
          text,
          sendAttachments.length,
        ),
      });
    },
    [delayed.queue, draftCtrl],
  );

  const handleUndo = useCallback(
    (entryId?: string): void => {
      const undone = delayed.queue.undo(entryId);
      if (!undone) return;
      const key = `thread:${undone.targetId}:${undone.threadId}`;
      setSelectedKey(key);
      if (!undone.selectedOptionId) {
        draftCtrl.restoreDraftForKey(
          key,
          undone.restoredDraft,
          undone.restoredAttachments,
        );
        queueMicrotask(() =>
          composerRef.current?.focus({ preventScroll: true }),
        );
      }
    },
    [delayed.queue, draftCtrl],
  );

  const markItemRead = useCallback(
    (item: WorkbenchItem): void => {
      if (!item.unread || isNeedsAnswerItem(item)) return;
      setStickyKeys((prev) => addKeyToSet(prev, item.key));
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
      if (item.isLocal) {
        props.onMarkThreadRead(item.threadId);
      } else {
        void data.patchCrossTargetThread({
          targetId: item.targetId,
          threadId: item.threadId,
          unread: false,
        });
      }
    },
    [data, props],
  );

  const modeMeta = resolveSheetModeMeta({
    effectiveView: data.effectiveView,
    isNarrow,
    mobileView,
    initialThreadId: props.initialThreadId,
    completion,
    menuOpen,
    selected,
    props,
  });
  useActivePaneSync({
    paneVisible: modeMeta.paneVisible,
    selected,
    markItemRead,
    onActiveThreadChange: props.onActiveThreadChange,
  });

  const handleReaction = (
    item: WorkbenchThreadItem,
    messageId: string,
    emoji: string,
  ): void => {
    if (item.unread) setStickyKeys((prev) => addKeyToSet(prev, item.key));
    if (item.isLocal) props.onReaction(item.threadId, messageId, emoji);
    else {
      void data.patchCrossTargetThread({
        targetId: item.targetId,
        threadId: item.threadId,
        toggleReaction: { messageId, emoji },
      });
    }
  };

  const activateItem = useCallback(
    (item: WorkbenchItem | null): void => {
      if (!item) return;
      if (hasNavigableTarget(item)) {
        handleOpenItem(item);
        return;
      }
      if (isPhoneViewport()) setMobileView("detail");
      focusElementInsidePane(paneRef.current, composerRef.current, item);
    },
    [handleOpenItem],
  );

  const focusSearchNow = useCallback((): void => {
    if (isCoarsePointer() || isPhoneViewport()) return;
    searchRef.current?.focus({ preventScroll: true });
  }, []);

  const focusSearchHome = useCallback((): void => {
    if (isCoarsePointer() || isPhoneViewport()) return;
    queueMicrotask(() => {
      searchRef.current?.focus({ preventScroll: true });
    });
  }, []);

  const enterRightPane = useCallback((): void => {
    focusElementInsidePane(paneRef.current, composerRef.current, selected);
  }, [selected]);

  const moveList = useCallback(
    (delta: number): void => {
      if (visibleItems.length === 0) return;
      const curIdx = selected
        ? visibleItems.findIndex((item) => item.key === selected.key)
        : -1;
      const nextIdx =
        curIdx < 0
          ? 0
          : (curIdx + delta + visibleItems.length) % visibleItems.length;
      const next = visibleItems[nextIdx];
      if (!next) return;
      const keepFocus = isSearchOrRowFocused(
        dialogRef.current,
        searchRef.current,
      );
      setSelectedKey(next.key);
      setOpenFilterMenu(null);
      void delayed.queue.flushAll();
      markItemRead(next);
      if (!keepFocus) focusSearchHome();
    },
    [visibleItems, selected, delayed.queue, markItemRead, focusSearchHome],
  );

  const cycleUnreadInWorkbench = useCallback(
    (scope: UnreadJumpScope): void => {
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
        setView("inbox");
        filters.clearFilters();
      }
      setSelectedKey(next.key);
      setOpenFilterMenu(null);
      void delayed.queue.flushAll();
      markItemRead(next);
    },
    [
      props.artifactId,
      visibleItems,
      data.allItems,
      selected,
      filters,
      delayed.queue,
      markItemRead,
    ],
  );

  const cycleUnreadRef = useRef(cycleUnreadInWorkbench);
  useEffect(() => {
    cycleUnreadRef.current = cycleUnreadInWorkbench;
  });
  useEffect(() => {
    const onCycle = (event: Event): void => {
      const detail: unknown =
        event instanceof CustomEvent ? event.detail : null;
      const rawScope =
        typeof detail === "object" && detail !== null
          ? Reflect.get(detail, "scope")
          : "global";
      cycleUnreadRef.current(rawScope === "target" ? "target" : "global");
    };
    window.addEventListener("pair-overlay:workbench-cycle-unread", onCycle);
    return (): void => {
      window.removeEventListener(
        "pair-overlay:workbench-cycle-unread",
        onCycle,
      );
    };
  }, []);

  const dismissOpenMenu = useCallback((): boolean => {
    if (menuOpen) {
      setCompletionDismissed(true);
      return true;
    }
    if (openFilterMenu !== null) {
      setOpenFilterMenu(null);
      focusSearchHome();
      return true;
    }
    return false;
  }, [menuOpen, openFilterMenu, focusSearchHome]);

  const handleEscape = useCallback((): boolean => {
    if (dismissOpenMenu()) return true;
    if (isPhoneViewport() && mobileView === "detail") {
      void delayed.queue.flushAll();
      setMobileView("list");
      return true;
    }
    if (!isPhoneViewport() && isFocusInsideElement(paneRef.current)) {
      searchRef.current?.focus({ preventScroll: true });
      return true;
    }
    if (query.length > 0 || filters.hasActiveFilters) {
      setQuery("");
      setCaret(0);
      setCompletionDismissed(false);
      filters.clearFilters();
      searchRef.current?.focus({ preventScroll: true });
      return true;
    }
    handleClose();
    return true;
  }, [dismissOpenMenu, mobileView, query, filters, delayed.queue, handleClose]);

  useEffect(() => {
    const ref = props.escapeHandlerRef;
    if (!ref) return undefined;
    ref.current = handleEscape;
    return (): void => {
      if (ref.current === handleEscape) ref.current = null;
    };
  }, [props.escapeHandlerRef, handleEscape]);

  const pendingForSelected = useMemo(() => {
    if (!selected || selected.kind !== "thread") return [];
    return delayed.entries.filter(
      (entry) =>
        entry.targetId === selected.targetId &&
        entry.threadId === selected.threadId,
    );
  }, [delayed.entries, selected]);

  const currentSheetTab: SheetInitialTab =
    data.effectiveView === "inbox" ? "updates" : "all";

  const handleChangeView = (next: WorkbenchView): void => {
    void delayed.queue.flushAll();
    setView(next);
    setOpenFilterMenu(null);
    focusSearchHome();
  };

  const hubsCtrl = useWorkbenchHubsController({
    enabled: true,
    hubBase: props.hubBase ?? "",
    currentArtifactId: props.artifactId,
    query,
    onClose: props.onClose,
  });
  const handleMoveActiveList = (delta: number): void =>
    modeMeta.isHubsView ? hubsCtrl.moveSelection(delta) : moveList(delta);
  const handleActivateActive = (): void =>
    modeMeta.isHubsView
      ? hubsCtrl.openHub(hubsCtrl.selectedHub)
      : activateItem(selected);
  const visibleToast = resolveVisibleToast(delayed.activeToast, selected);
  const backLabel = resolveBackLabel(isSearching, data.effectiveView);
  const matchNav = useWorkbenchMatchNav(
    data.parsedQuery.searchText,
    modeMeta.isHubsView,
  );

  return (
    <OverlaySurface
      dialogRef={dialogRef}
      className="sheet cw"
      stageClassName="sheet-scrim"
      stageZIndex="var(--z-sheet, 2147483030)"
      placement={resolveWorkbenchPlacement(surfaceMode)}
      scrim="always"
      ariaLabel={modeMeta.dialogLabel}
      ariaModal
      dialogAttrs={modeMeta.dialogAttrs}
      floatingStyle={resize.size}
      sheetStyle={sheetResize.style}
      drag={drag}
      resizeShift={resize.shift}
      resizeHandles={resize.handles}
      resizing={isWorkbenchBusyResizing(resize.resizing, sheetResize.dragging)}
      modalFocus={{
        autoFocus: modeMeta.modalAutoFocus,
        restoreSelector: '[data-act="bell"]',
      }}
      onDismiss={handleClose}
      onKeyDown={(ev) =>
        handleWorkbenchDialogKeyDown(ev, {
          selected,
          draft: draftCtrl.currentDraft,
          hasActiveToast: delayed.activeToast !== null,
          hasOpenFilterMenu: openFilterMenu !== null,
          currentView: data.effectiveView,
          isQueryEmpty: query.length === 0,
          onChangeView: handleChangeView,
          onUndo: () => handleUndo(),
          onActivateSelected: handleActivateActive,
          onPickOption: (opt) => {
            if (!modeMeta.isHubsView && selected?.kind === "thread") {
              scheduleThreadSend(selected, opt.label, {
                selectedOption: opt,
              });
            }
          },
          onMoveList: handleMoveActiveList,
          onStepMatch: matchNav.onStepMatch,
          onCycleUnread: cycleUnreadInWorkbench,
          onEnterPane: enterRightPane,
          onFocusSearch: focusSearchNow,
        })
      }
    >
      <WorkbenchSearchBar
        inputRef={searchRef}
        query={query}
        parsed={data.parsedQuery}
        completion={modeMeta.activeCompletion}
        menuOpen={modeMeta.activeMenuOpen}
        effectiveView={data.effectiveView}
        inboxCount={data.inboxCount}
        waitingCount={data.waitingCount}
        hubsCount={hubsCtrl.activeCount}
        searchMatchCount={visibleItems.length}
        matchTotal={matchNav.matchTotal}
        matchIndex={matchNav.matchIndex}
        onStepMatch={matchNav.onStepMatch}
        backLabel={backLabel}
        onQueryChange={(next, nextCaret) => {
          if (hasNamespaceToken(next)) filters.setLocalOnly(false);
          setQuery(next);
          setCaret(nextCaret);
          setCompletionDismissed(false);
        }}
        onCaretChange={(nextCaret) => setCaret(nextCaret)}
        onCompleteNamespace={(ns) => {
          if (!completion) return;
          const applied = applyNamespaceCompletion({
            raw: query,
            tokenStart: completion.tokenStart,
            tokenEnd: completion.tokenEnd,
            namespace: ns,
          });
          filters.setLocalOnly(false);
          setQuery(applied.query);
          setCaret(applied.caret);
          setCompletionDismissed(true);
          queueMicrotask(() => {
            const el = searchRef.current;
            if (!el) return;
            el.focus({ preventScroll: true });
            el.setSelectionRange(applied.caret, applied.caret);
          });
        }}
        onDismissMenu={() => setCompletionDismissed(true)}
        onChangeView={handleChangeView}
        onMoveList={handleMoveActiveList}
        onEnterPane={enterRightPane}
        onActivateSelected={handleActivateActive}
        onBack={() => {
          void delayed.queue.flushAll();
          setMobileView("list");
        }}
        onClose={handleClose}
        dragHandleProps={drag.handleProps}
        sheetHandle={sheetResize.handle}
      />

      {modeMeta.isHubsView ? (
        <WorkbenchHubsSplit
          hubsCtrl={hubsCtrl}
          artifactId={props.artifactId}
          query={query}
          paneRef={paneRef}
          openMenu={openFilterMenu}
          onOpenMenuChange={setOpenFilterMenu}
          isPhone={isPhoneViewport}
          onMobileDetail={() => setMobileView("detail")}
          onFocusSearch={focusSearchNow}
        />
      ) : (
        <>
          <WorkbenchFilterBar
            scopeLabel={props.scopeLabel}
            localOnly={filters.localOnly}
            activeNamespace={data.parsedQuery.activeNamespace}
            knownNamespaces={data.knownNamespaces}
            kindCounts={filters.kindCounts}
            totalScopedCount={filters.totalScopedCount}
            selectedKinds={filters.selectedKinds}
            openMenu={openFilterMenu}
            onOpenMenuChange={setOpenFilterMenu}
            onSelectScope={(next) => {
              filters.setLocalOnly(next.localOnly);
              const updated = setNamespaceInQuery(query, next.namespace);
              setQuery(updated);
              setCaret(updated.length);
              setCompletionDismissed(true);
              focusSearchHome();
            }}
            onToggleKind={filters.toggleKind}
            onReturnFocus={focusSearchHome}
          />

          <WorkbenchList
            items={visibleItems}
            sections={frozenSections}
            selectedKey={selected?.key ?? null}
            effectiveView={data.effectiveView}
            isSearching={isFiltered}
            searchText={data.parsedQuery.searchText}
            scopedNamespace={data.parsedQuery.activeNamespace}
            unknownNamespace={data.parsedQuery.unknownNamespace}
            stickyKeys={stickyKeys}
            artifactId={props.artifactId}
            currentRoute={props.currentRoute}
            scopeLabel={props.scopeLabel}
            revisionLabel={props.revisionLabel}
            currentRevision={props.revision}
            incomingUnreadCount={inboxOrder.deferredUnreadCount}
            incomingPulseSeq={inboxOrder.pillPulseSeq}
            incomingAnimKeys={inboxOrder.incomingAnimKeys}
            onListMount={inboxOrder.onListMount}
            onListScrollTop={inboxOrder.onListScrollTop}
            onRevealIncoming={inboxOrder.onRevealIncoming}
            onSelectItem={(item, fromPointer) => {
              const alreadySelected = selectedKey === item.key;
              if (!alreadySelected) void delayed.queue.flushAll();
              setSelectedKey(item.key);
              setOpenFilterMenu(null);
              draftCtrl.clearUploadError();
              if (fromPointer && isPhoneViewport()) setMobileView("detail");
              markItemRead(item);
              if (fromPointer && !isPhoneViewport()) focusSearchNow();
            }}
            onActivateItem={(item) => activateItem(item)}
          />

          <WorkbenchPane
            paneRef={paneRef}
            composerRef={composerRef}
            apiBase={props.apiBase}
            artifactId={props.artifactId}
            feedbackStatus={props.feedback.status}
            feedbackRuns={props.feedback.runs}
            localThreads={props.feedback.threads}
            item={selected}
            openNavigates={modeMeta.openNavigates}
            hasVisibleItems={visibleItems.length > 0}
            isSearching={isFiltered}
            effectiveView={data.effectiveView}
            scopedNamespace={data.parsedQuery.activeNamespace}
            searchText={data.parsedQuery.searchText}
            matchStep={matchNav.matchStep}
            onMatchStateChange={matchNav.setMatchState}
            onMoveList={moveList}
            draft={draftCtrl.currentDraft}
            attachments={draftCtrl.currentAttachments}
            uploading={draftCtrl.uploading}
            uploadError={draftCtrl.uploadError}
            pendingForItem={pendingForSelected}
            activeToast={visibleToast}
            revision={props.revision}
            hasPrevious={props.hasPrevious}
            revisionHrefTemplate={props.revisionHrefTemplate}
            visible={modeMeta.paneVisible}
            hideRevisionFooter={props.hideRevisionFooter}
            onDraftChange={draftCtrl.setDraftForSelected}
            onUploadFiles={draftCtrl.uploadFiles}
            onRemoveAttachment={draftCtrl.removeAttachment}
            onPreviewAttachment={(att, editable) => {
              const payload = draftCtrl.buildLightboxPayload(att, editable, {
                initialTab: currentSheetTab,
                artifactId: props.artifactId,
              });
              if (payload) props.onPreviewAttachment(payload);
            }}
            onEditDrawing={(att) => {
              const origin = draftCtrl.buildDrawOrigin(currentSheetTab);
              if (origin) props.onEditDrawing(att, origin);
            }}
            onOpenDraw={() => {
              const origin = draftCtrl.buildDrawOrigin(currentSheetTab);
              if (origin) props.onOpenDraw(origin);
            }}
            onSubmitReply={() => {
              if (selected?.kind !== "thread") return;
              const trimmed = draftCtrl.currentDraft.trim();
              if (!trimmed && draftCtrl.currentAttachments.length === 0) return;
              scheduleThreadSend(selected, trimmed, {
                attachments: draftCtrl.currentAttachments,
              });
            }}
            onPickOption={(opt) => {
              if (selected?.kind === "thread") {
                scheduleThreadSend(selected, opt.label, {
                  selectedOption: opt,
                });
              }
            }}
            onUndoSend={handleUndo}
            onRetrySend={(id) => {
              void delayed.queue.retry(id);
            }}
            onOpenItem={handleOpenItem}
            onResolveThread={(item) =>
              resolveWorkbenchThread({
                item,
                notifications: props.notifications,
                onMarkNotificationRead: props.onMarkNotificationRead,
                onMarkThreadRead: props.onMarkThreadRead,
                onResolveLocal: props.onResolveThread,
                onPatchRemote: data.patchCrossTargetThread,
              })
            }
            onReaction={handleReaction}
            undoDelete={props.undoDelete}
            onDeleteNote={props.onDeleteNote}
            onTogglePin={data.togglePinByDocId}
            onReturnToSearch={focusSearchNow}
          />
        </>
      )}
    </OverlaySurface>
  );
}
