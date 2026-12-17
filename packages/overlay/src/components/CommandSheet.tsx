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
  composeSurfaceTranslate,
  surfaceSizeKey,
  useDraggableSurface,
} from "../hooks/useDraggableSurface.ts";
import { useModalFocus } from "../hooks/useModalFocus.ts";
import { useResizableSurface } from "../hooks/useResizableSurface.ts";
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
import {
  createDelayedSendQueue,
  type DelayedSendEntry,
  type DelayedSendQueue,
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
import { isCoarsePointer } from "../viewport.ts";
import {
  addKeyToSet,
  focusElementInsidePane,
  handleWorkbenchDialogKeyDown,
  hasNavigableTarget,
  includeInitialThread,
  isFocusInsideElement,
  isParsedQueryActive,
  isPhoneViewport,
  openWorkbenchItemAction,
  pickNextUnreadWorkbenchItem,
  resolveInitialMobileView,
  resolveInitialWorkbenchView,
  resolveReplyToastLabel,
  resolveSelectedWorkbenchItem,
} from "./commandSheetHelpers.ts";
import {
  useWorkbenchFilters,
  WorkbenchFilterBar,
  type OpenFilterMenu,
} from "./WorkbenchFilterBar.tsx";
import { ResizeHandles } from "./ResizeHandles.tsx";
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

const SCRIM_DISMISS_GUARD_MS = 250;

function useKeyboardInsetVar(
  scrimRef: RefObject<HTMLDivElement | null>,
  dialogRef: RefObject<HTMLDialogElement | null>,
): void {
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return undefined;
    const sync = (): void => {
      const scrim = scrimRef.current;
      const dlg = dialogRef.current;
      if (!dlg) return;
      const baseH =
        scrim && scrim.clientHeight > 0
          ? scrim.clientHeight
          : window.innerHeight;
      const kb = Math.max(0, Math.round(baseH - vv.height - vv.offsetTop));
      dlg.style.setProperty("--kb", `${kb}px`);
      scrim?.style.setProperty("--kb", `${kb}px`);
    };
    sync();
    vv.addEventListener("resize", sync);
    vv.addEventListener("scroll", sync);
    return (): void => {
      vv.removeEventListener("resize", sync);
      vv.removeEventListener("scroll", sync);
    };
  }, [scrimRef, dialogRef]);
}

function useDelayedSendController(
  commitFn: (entry: DelayedSendEntry) => Promise<boolean>,
): {
  readonly queue: DelayedSendQueue;
  readonly entries: readonly DelayedSendEntry[];
  readonly activeToast: DelayedSendEntry | null;
} {
  const [snapshot, setSnapshot] = useState<{
    entries: readonly DelayedSendEntry[];
    activeToast: DelayedSendEntry | null;
  }>({ entries: [], activeToast: null });

  const [queue] = useState<DelayedSendQueue>(() => {
    const created = createDelayedSendQueue({
      onCommit: async () => false,
      onChange: () => {
        setSnapshot({
          entries: created.getEntries(),
          activeToast: created.getActiveToast(),
        });
      },
    });
    return created;
  });

  useEffect(() => {
    queue.setCommitHandler(commitFn);
  }, [queue, commitFn]);

  useEffect(() => {
    const onPageHide = (): void => {
      void queue.flushAll();
    };
    window.addEventListener("pagehide", onPageHide);
    return (): void => {
      window.removeEventListener("pagehide", onPageHide);
      void queue.flushAll();
    };
  }, [queue]);

  return {
    queue,
    entries: snapshot.entries,
    activeToast: snapshot.activeToast,
  };
}

function focusSelectorLater(
  container: HTMLElement | null,
  selector: string,
): void {
  queueMicrotask(() => {
    const el = container?.querySelector(selector);
    if (el instanceof HTMLElement) el.focus({ preventScroll: true });
  });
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

export function CommandSheet(props: CommandSheetProps): ReactElement {
  const [view, setView] = useState<WorkbenchView>(() =>
    resolveInitialWorkbenchView(props.initialTab, props.initialThreadId),
  );
  const [searchScopeOverride, setSearchScopeOverride] =
    useState<WorkbenchView | null>(null);
  const [query, setQuery] = useState("");
  const [caret, setCaret] = useState(0);
  const [completionDismissed, setCompletionDismissed] = useState(false);
  const [selectedKey, setSelectedKey] = useState<string | null>(
    () => props.pendingReplyDraft?.threadKey ?? null,
  );
  const [mobileView, setMobileView] = useState<"list" | "detail">(() =>
    resolveInitialMobileView(props.initialThreadId),
  );
  const [openFilterMenu, setOpenFilterMenu] = useState<OpenFilterMenu>(null);
  const [stickyKeys, setStickyKeys] = useState<Set<string>>(() => new Set());

  const scrimRef = useRef<HTMLDivElement | null>(null);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const paneRef = useRef<HTMLElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);

  const resize = useResizableSurface("sheet");
  const drag = useDraggableSurface({
    surfaceRef: dialogRef,
    clampKey: surfaceSizeKey(resize.size),
  });
  const openedAtRef = useModalFocus(dialogRef, {
    autoFocus: !isCoarsePointer() && !props.initialThreadId,
    restoreSelector: '[data-act="bell"]',
  });
  useKeyboardInsetVar(scrimRef, dialogRef);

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
    searchScopeOverride,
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
      }),
    [
      data.visibleItems,
      data.allItems,
      data.effectiveView,
      props.initialThreadId,
    ],
  );

  const filters = useWorkbenchFilters({
    items: baseVisibleItems,
    artifactId: props.artifactId,
  });
  const isSearching = isParsedQueryActive(data.parsedQuery);
  const visibleItems = useMemo(
    () =>
      groupWorkbenchListSections(filters.filteredItems, {
        view: data.effectiveView,
        isSearching: isSearching || filters.hasActiveFilters,
        stickyKeys,
      }).flatMap((section) => section.items),
    [
      filters.filteredItems,
      data.effectiveView,
      isSearching,
      filters.hasActiveFilters,
      stickyKeys,
    ],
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
    selectedKey,
    initialThreadId: props.initialThreadId,
  });

  const draftCtrl = useWorkbenchDrafts({
    selected,
    pendingReplyDraft: props.pendingReplyDraft,
    onUploadFile: props.onUploadFile,
  });

  const commitSend = useCallback(
    async (entry: DelayedSendEntry): Promise<boolean> => {
      const result = await data.sendCrossTargetReply({
        targetId: entry.targetId,
        threadId: entry.threadId,
        text: entry.text,
        selectedOptionId: entry.selectedOptionId,
        attachments: entry.attachments,
      });
      if (result.ok) {
        if (entry.targetId === props.artifactId) {
          props.onMarkThreadRead(entry.threadId);
        }
        return true;
      }
      if (
        result.notFound &&
        entry.targetId === props.artifactId &&
        !entry.selectedOptionId
      ) {
        props.onReplyThread(entry.threadId, entry.text, [
          ...(entry.attachments ?? []),
        ]);
        props.onMarkThreadRead(entry.threadId);
        return true;
      }
      return false;
    },
    [data, props],
  );

  const delayed = useDelayedSendController(commitSend);

  const handleClose = useCallback((): void => {
    void delayed.queue.flushAll();
    props.onClose();
  }, [delayed.queue, props]);

  const handleOpenItem = useCallback(
    (item: WorkbenchItem): void => {
      openWorkbenchItemAction(item, props, () => delayed.queue.flushAll());
    },
    [delayed.queue, props],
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
    (delta: 1 | -1): void => {
      const inVisible = pickNextUnreadWorkbenchItem(
        visibleItems,
        selected?.key ?? null,
        delta,
      );
      const next =
        inVisible ??
        pickNextUnreadWorkbenchItem(
          data.allItems,
          selected?.key ?? null,
          delta,
        );
      if (!next) return;
      if (!inVisible) {
        setView("inbox");
        setSearchScopeOverride(null);
        filters.clearFilters();
      }
      setSelectedKey(next.key);
      setOpenFilterMenu(null);
      void delayed.queue.flushAll();
      markItemRead(next);
    },
    [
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
      const rawDelta =
        typeof detail === "object" && detail !== null
          ? Reflect.get(detail, "delta")
          : 1;
      cycleUnreadRef.current(rawDelta === -1 ? -1 : 1);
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
      const closing = openFilterMenu;
      setOpenFilterMenu(null);
      focusSelectorLater(dialogRef.current, `[data-filter-menu="${closing}"]`);
      return true;
    }
    return false;
  }, [menuOpen, openFilterMenu]);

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
      setSearchScopeOverride(null);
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
    if (isSearching) setSearchScopeOverride(next);
    focusSearchHome();
  };

  const visibleToast = resolveVisibleToast(delayed.activeToast, selected);

  let backLabel = "Inbox";
  if (isSearching) backLabel = "Results";
  else if (data.effectiveView === "everything") backLabel = "All";

  return (
    <div
      ref={scrimRef}
      className="sheet-scrim"
      role="presentation"
      onClick={(ev) => {
        if (
          ev.target === ev.currentTarget &&
          performance.now() - openedAtRef.current >= SCRIM_DISMISS_GUARD_MS
        ) {
          handleClose();
        }
      }}
    >
      <dialog
        ref={dialogRef}
        open
        className="sheet cw"
        data-view={mobileView}
        data-dragging={drag.draggingAttr}
        aria-modal="true"
        aria-label="Inbox and search"
        tabIndex={-1}
        style={{
          ...resize.size,
          translate: composeSurfaceTranslate({
            resize: resize.shift,
            drag: drag.offset,
          }),
        }}
        onKeyDown={(ev) =>
          handleWorkbenchDialogKeyDown(ev, {
            selected,
            draft: draftCtrl.currentDraft,
            hasActiveToast: delayed.activeToast !== null,
            hasOpenFilterMenu: openFilterMenu !== null,
            onUndo: () => handleUndo(),
            onActivateSelected: () => activateItem(selected),
            onPickOption: (opt) => {
              if (selected?.kind === "thread") {
                scheduleThreadSend(selected, opt.label, {
                  selectedOption: opt,
                });
              }
            },
            onMoveList: moveList,
            onCycleUnread: cycleUnreadInWorkbench,
            onEnterPane: enterRightPane,
            onFocusSearch: focusSearchHome,
          })
        }
      >
        <WorkbenchSearchBar
          inputRef={searchRef}
          query={query}
          parsed={data.parsedQuery}
          completion={completion}
          menuOpen={menuOpen}
          effectiveView={data.effectiveView}
          inboxCount={data.inboxCount}
          backLabel={backLabel}
          onQueryChange={(next, nextCaret) => {
            if (query.trim().length === 0 || next.trim().length === 0) {
              setSearchScopeOverride(null);
            }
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
          onMoveList={moveList}
          onEnterPane={enterRightPane}
          onActivateSelected={() => activateItem(selected)}
          onBack={() => {
            void delayed.queue.flushAll();
            setMobileView("list");
          }}
          onClose={handleClose}
          dragHandleProps={drag.handleProps}
        />

        <WorkbenchFilterBar
          scopeLabel={props.scopeLabel}
          revisionLabel={props.revisionLabel}
          localOnly={filters.localOnly}
          activeNamespace={data.parsedQuery.activeNamespace}
          knownNamespaces={data.knownNamespaces}
          availableRevisions={filters.availableRevisions}
          currentRevision={props.revision}
          revisionFilter={filters.revisionFilter}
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
          onSelectRevision={(rev) => {
            filters.setRevisionFilter(rev);
            focusSearchHome();
          }}
          onToggleKind={filters.toggleKind}
        />

        <WorkbenchList
          items={visibleItems}
          selectedKey={selected?.key ?? null}
          effectiveView={data.effectiveView}
          isSearching={isSearching || filters.hasActiveFilters}
          searchText={data.parsedQuery.searchText}
          scopedNamespace={data.parsedQuery.activeNamespace}
          unknownNamespace={data.parsedQuery.unknownNamespace}
          inboxCount={data.inboxCount}
          stickyKeys={stickyKeys}
          onChangeView={handleChangeView}
          onSelectItem={(item, fromPointer) => {
            const alreadySelected = selectedKey === item.key;
            if (!alreadySelected) void delayed.queue.flushAll();
            setSelectedKey(item.key);
            setOpenFilterMenu(null);
            draftCtrl.clearUploadError();
            if (fromPointer && isPhoneViewport()) setMobileView("detail");
            markItemRead(item);
            if (fromPointer && !isPhoneViewport() && alreadySelected) {
              activateItem(item);
            }
          }}
          onActivateItem={(item) => activateItem(item)}
        />

        <WorkbenchPane
          paneRef={paneRef}
          composerRef={composerRef}
          apiBase={props.apiBase}
          item={selected}
          hasVisibleItems={visibleItems.length > 0}
          scopedNamespace={data.parsedQuery.activeNamespace}
          searchText={data.parsedQuery.searchText}
          draft={draftCtrl.currentDraft}
          attachments={draftCtrl.currentAttachments}
          uploading={draftCtrl.uploading}
          uploadError={draftCtrl.uploadError}
          pendingForItem={pendingForSelected}
          activeToast={visibleToast}
          revision={props.revision}
          hasPrevious={props.hasPrevious}
          revisionHrefTemplate={props.revisionHrefTemplate}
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
              scheduleThreadSend(selected, opt.label, { selectedOption: opt });
            }
          }}
          onUndoSend={handleUndo}
          onRetrySend={(id) => {
            void delayed.queue.retry(id);
          }}
          onOpenItem={handleOpenItem}
          onResolveThread={(item) => {
            if (item.isLocal) {
              props.onResolveThread(item.threadId, !item.resolved);
            } else {
              void data.patchCrossTargetThread({
                targetId: item.targetId,
                threadId: item.threadId,
                resolved: !item.resolved,
              });
            }
          }}
          onReaction={handleReaction}
          undoDelete={props.undoDelete}
          onDeleteNote={props.onDeleteNote}
          onTogglePin={data.togglePinByDocId}
        />
        <ResizeHandles control={resize.handles} />
      </dialog>
    </div>
  );
}
