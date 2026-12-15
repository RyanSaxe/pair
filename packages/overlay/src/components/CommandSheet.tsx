/**
 * Linear-grade Split Command Workbench (`.sheet.cw`): 48px borderless header
 * with inline `in:<ns>` query syntax, integrated `[Inbox N | All]` scope
 * control, Focus mute toggle, 2-line semantic list with real Pinning,
 * `--raise` live reading & reply pane with bare numbered quick-picks,
 * image/file upload & Draw/Sketch stage, and 3.5s real delayed-send Undo.
 */
import type { KeyboardEvent, ReactElement, RefObject } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { NotificationItem } from "@ryansaxe/pair-protocol";
import type {
  Attachment,
  FeedbackState,
  ThreadOption,
} from "@ryansaxe/pair-protocol/overlay-types";
import type { SheetStageOriginInput } from "../drawing/stageSession.ts";
import { useModalFocus } from "../hooks/useModalFocus.ts";
import { useWorkbenchData } from "../hooks/useWorkbenchData.ts";
import {
  useWorkbenchDrafts,
  type SheetLightboxPayload,
} from "../hooks/useWorkbenchDrafts.ts";
import type {
  RemoteEnrichedThread,
  WorkbenchItem,
  WorkbenchThreadItem,
  WorkbenchView,
} from "../hooks/workbenchTypes.ts";
import { appendInboxThreadQuery, buildArtifactRouteUrl } from "../route.ts";
import {
  createDelayedSendQueue,
  type DelayedSendEntry,
  type DelayedSendQueue,
} from "../state/delayedSend.ts";
import { isOriginRelativeHref } from "../state/notifications.ts";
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
  useWorkbenchFilters,
  WorkbenchFilterBar,
} from "./WorkbenchFilterBar.tsx";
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
  readonly onDeleteNote?: (noteId: string) => void;
  readonly onResolveThread: (threadId: string, resolved: boolean) => void;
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
const PHONE_BREAKPOINT_PX = 640;

function isPhoneViewport(): boolean {
  return (
    typeof window !== "undefined" && window.innerWidth <= PHONE_BREAKPOINT_PX
  );
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT" ||
    target.isContentEditable
  );
}

function focusElementInsidePane(
  paneEl: HTMLElement | null,
  composerEl: HTMLTextAreaElement | null,
  selected: WorkbenchItem | null,
): void {
  if (!paneEl) return;
  if (selected?.kind === "thread") {
    if (selected.options.length > 0) {
      const firstPick = paneEl.querySelector(".cw-pick");
      if (firstPick instanceof HTMLElement) {
        firstPick.focus({ preventScroll: true });
        return;
      }
    }
    if (composerEl) {
      composerEl.focus({ preventScroll: true });
      return;
    }
  }
  const openBtn = paneEl.querySelector(".cw-open .btn");
  if (openBtn instanceof HTMLElement) {
    openBtn.focus({ preventScroll: true });
    return;
  }
  paneEl.focus({ preventScroll: true });
}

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

function navigateToHref(href: string): void {
  window.location.assign(isOriginRelativeHref(href) ? href : "/");
}

function isUndoShortcut(ev: KeyboardEvent<HTMLDialogElement>): boolean {
  return (
    (ev.metaKey || ev.ctrlKey) && !ev.shiftKey && ev.key.toLowerCase() === "z"
  );
}

function isOpenShortcut(ev: KeyboardEvent<HTMLDialogElement>): boolean {
  return (ev.metaKey || ev.ctrlKey) && ev.key === "Enter";
}

function pickOptionIndexForKey(ev: KeyboardEvent<HTMLDialogElement>): number {
  if (ev.metaKey || ev.ctrlKey || ev.altKey || isPhoneViewport()) return -1;
  if (!/^[1-9]$/.test(ev.key) || isEditableElement(ev.target)) return -1;
  return Number(ev.key) - 1;
}

function handlePaneDigitPick(
  ev: KeyboardEvent<HTMLDialogElement>,
  ctx: {
    paneEl: HTMLElement | null;
    selected: WorkbenchItem | null;
    draft: string;
    onPick: (option: ThreadOption) => void;
  },
): boolean {
  const idx = pickOptionIndexForKey(ev);
  if (
    idx < 0 ||
    ctx.draft.trim().length > 0 ||
    ctx.selected?.kind !== "thread"
  ) {
    return false;
  }
  const target = ev.target instanceof Node ? ev.target : null;
  if (!target || !ctx.paneEl?.contains(target)) return false;
  const opt = ctx.selected.options[idx];
  if (!opt) return false;
  ev.preventDefault();
  ctx.onPick(opt);
  return true;
}

function handleDialogShortcuts(
  ev: KeyboardEvent<HTMLDialogElement>,
  ctx: {
    selected: WorkbenchItem | null;
    hasActiveToast: boolean;
    onUndo: () => void;
    onOpenItem: (item: WorkbenchItem) => void;
  },
): boolean {
  if (
    isUndoShortcut(ev) &&
    ctx.hasActiveToast &&
    !isEditableElement(ev.target)
  ) {
    ev.preventDefault();
    ctx.onUndo();
    return true;
  }
  if (isOpenShortcut(ev) && ctx.selected && ctx.selected.kind !== "thread") {
    ev.preventDefault();
    ctx.onOpenItem(ctx.selected);
    return true;
  }
  return false;
}

function handleWorkbenchDialogKeyDown(
  ev: KeyboardEvent<HTMLDialogElement>,
  ctx: {
    paneEl: HTMLElement | null;
    selected: WorkbenchItem | null;
    draft: string;
    hasActiveToast: boolean;
    onUndo: () => void;
    onOpenItem: (item: WorkbenchItem) => void;
    onPickOption: (option: ThreadOption) => void;
    onMoveList: (delta: number) => void;
  },
): void {
  if (ev.nativeEvent.isComposing) return;
  if (handleDialogShortcuts(ev, ctx)) return;
  if (handlePaneDigitPick(ev, { ...ctx, onPick: ctx.onPickOption })) return;
  const isArrow = ev.key === "ArrowDown" || ev.key === "ArrowUp";
  if (isArrow && !isEditableElement(ev.target)) {
    ev.preventDefault();
    ctx.onMoveList(ev.key === "ArrowDown" ? 1 : -1);
  }
}

function resolveSelectedWorkbenchItem(options: {
  visibleItems: readonly WorkbenchItem[];
  selectedKey: string | null;
  initialThreadId?: string;
}): WorkbenchItem | null {
  const { visibleItems, selectedKey, initialThreadId } = options;
  if (selectedKey) {
    const exact = visibleItems.find((item) => item.key === selectedKey);
    if (exact) return exact;
  }
  if (initialThreadId) {
    const byInitial = visibleItems.find(
      (item) => item.kind === "thread" && item.threadId === initialThreadId,
    );
    if (byInitial) return byInitial;
  }
  return visibleItems[0] ?? null;
}

function formatPickToastLabel(optionLabel: string): string {
  const short =
    optionLabel.length > 28
      ? `${optionLabel.slice(0, 27).trimEnd()}…`
      : optionLabel;
  return `Answered “${short}”`;
}

function addKeyToSet(prev: Set<string>, key: string): Set<string> {
  if (prev.has(key)) return prev;
  const next = new Set(prev);
  next.add(key);
  return next;
}

function flushThenRun(flushAll: () => Promise<void>, fn: () => void): void {
  void flushAll()
    .catch(() => undefined)
    .finally(fn);
}

function resolveCrossRouteThreadHref(item: WorkbenchThreadItem): string | null {
  if (item.sourceHref) {
    return item.isExternal
      ? appendInboxThreadQuery(item.sourceHref, item.threadId)
      : item.sourceHref;
  }
  if (item.isLocal && item.anchorRoute) {
    return `${buildArtifactRouteUrl(item.targetId, item.anchorRoute)}#thread=${encodeURIComponent(item.threadId)}`;
  }
  return null;
}

function openWorkbenchThreadAction(
  item: WorkbenchThreadItem,
  onSelectThread: (threadId: string) => void,
  flushAll: () => Promise<void>,
): void {
  if (item.isLocal && !item.isExternal && item.isOnCurrentRoute) {
    void flushAll();
    onSelectThread(item.threadId);
    return;
  }
  const dest = resolveCrossRouteThreadHref(item);
  if (dest) {
    flushThenRun(flushAll, () => navigateToHref(dest));
    return;
  }
  if (item.isLocal && !item.isExternal) {
    void flushAll();
    onSelectThread(item.threadId);
  }
}

function openWorkbenchItemAction(
  item: WorkbenchItem,
  props: Pick<
    CommandSheetProps,
    "onSelectNote" | "onJumpNotification" | "onSelectThread"
  >,
  flushAll: () => Promise<void>,
): void {
  if (item.kind === "page") {
    flushThenRun(flushAll, () => navigateToHref(item.href));
    return;
  }
  if (item.kind === "note") {
    void flushAll();
    props.onSelectNote(item.note.id);
    return;
  }
  if (item.kind === "notification") {
    flushThenRun(flushAll, () => props.onJumpNotification(item.notification));
    return;
  }
  openWorkbenchThreadAction(item, props.onSelectThread, flushAll);
}

function includeInitialThread(options: {
  visibleItems: readonly WorkbenchItem[];
  allItems: readonly WorkbenchItem[];
  effectiveView: WorkbenchView;
  initialThreadId?: string;
}): readonly WorkbenchItem[] {
  const { visibleItems, allItems, effectiveView, initialThreadId } = options;
  if (!initialThreadId || effectiveView !== "inbox") return visibleItems;
  const initial = allItems.find(
    (item) => item.kind === "thread" && item.threadId === initialThreadId,
  );
  if (!initial || visibleItems.some((item) => item.key === initial.key)) {
    return visibleItems;
  }
  return [initial, ...visibleItems];
}

function isParsedQueryActive(parsed: {
  searchText: string;
  activeNamespace: string | null;
  unknownNamespace: string | null;
}): boolean {
  return (
    parsed.searchText.length > 0 ||
    parsed.activeNamespace !== null ||
    parsed.unknownNamespace !== null
  );
}

function resolveInitialWorkbenchView(
  initialTab: SheetInitialTab | undefined,
  initialThreadId: string | undefined,
): WorkbenchView {
  if (initialTab === "all") return "everything";
  if (initialTab === "updates") return "inbox";
  return initialThreadId ? "inbox" : "everything";
}

function resolveInitialMobileView(
  initialThreadId: string | undefined,
): "list" | "detail" {
  return initialThreadId ? "detail" : "list";
}

function resolveReplyToastLabel(
  selectedOption: ThreadOption | undefined,
  text: string,
  attachmentCount: number,
): string {
  if (selectedOption) return formatPickToastLabel(selectedOption.label);
  if (text.trim().length > 0) return "Sent reply";
  return attachmentCount === 1 ? "Sent attachment" : "Sent attachments";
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
  const [overflowMenuOpen, setOverflowMenuOpen] = useState(false);
  const [stickyKeys, setStickyKeys] = useState<Set<string>>(() => new Set());

  const scrimRef = useRef<HTMLDivElement | null>(null);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const paneRef = useRef<HTMLElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);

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
  const visibleItems = filters.filteredItems;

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
      if (next) {
        setSelectedKey(next.key);
        setOverflowMenuOpen(false);
      }
    },
    [visibleItems, selected],
  );

  const handleEscape = useCallback((): boolean => {
    if (menuOpen) {
      setCompletionDismissed(true);
      return true;
    }
    if (overflowMenuOpen) {
      setOverflowMenuOpen(false);
      queueMicrotask(() => {
        const trigger = paneRef.current?.querySelector(
          '[aria-label="More actions"]',
        );
        if (trigger instanceof HTMLElement) {
          trigger.focus({ preventScroll: true });
        }
      });
      return true;
    }
    if (isPhoneViewport() && mobileView === "detail") {
      setMobileView("list");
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
  }, [menuOpen, overflowMenuOpen, mobileView, query, filters, handleClose]);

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

  const isSearching = isParsedQueryActive(data.parsedQuery);
  const currentSheetTab: SheetInitialTab =
    data.effectiveView === "inbox" ? "updates" : "all";

  const handleChangeView = (next: WorkbenchView): void => {
    setView(next);
    if (isSearching) setSearchScopeOverride(next);
  };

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
        aria-modal="true"
        aria-label="Inbox and search"
        tabIndex={-1}
        onKeyDown={(ev) =>
          handleWorkbenchDialogKeyDown(ev, {
            paneEl: paneRef.current,
            selected,
            draft: draftCtrl.currentDraft,
            hasActiveToast: delayed.activeToast !== null,
            onUndo: () => handleUndo(),
            onOpenItem: handleOpenItem,
            onPickOption: (opt) => {
              if (selected?.kind === "thread") {
                scheduleThreadSend(selected, opt.label, {
                  selectedOption: opt,
                });
              }
            },
            onMoveList: moveList,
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
          backLabel={isSearching ? "Results" : "Inbox"}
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
          onEnterPane={() =>
            focusElementInsidePane(
              paneRef.current,
              composerRef.current,
              selected,
            )
          }
          onActivateSelected={() => {
            if (!selected) return;
            if (selected.kind === "thread") {
              if (isPhoneViewport()) setMobileView("detail");
              focusElementInsidePane(
                paneRef.current,
                composerRef.current,
                selected,
              );
              return;
            }
            handleOpenItem(selected);
          }}
          onBack={() => setMobileView("list")}
          onClose={handleClose}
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
          onSelectScope={(next) => {
            filters.setLocalOnly(next.localOnly);
            const updated = setNamespaceInQuery(query, next.namespace);
            setQuery(updated);
            setCaret(updated.length);
            setCompletionDismissed(true);
          }}
          onSelectRevision={filters.setRevisionFilter}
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
          onChangeView={handleChangeView}
          onSelectItem={(item, fromPointer) => {
            setSelectedKey(item.key);
            setOverflowMenuOpen(false);
            draftCtrl.clearUploadError();
            if (fromPointer && isPhoneViewport()) setMobileView("detail");
            if (item.kind === "thread" && item.isLocal && item.unread) {
              props.onMarkThreadRead(item.threadId);
            }
          }}
        />

        <WorkbenchPane
          paneRef={paneRef}
          composerRef={composerRef}
          apiBase={props.apiBase}
          item={selected}
          scopedNamespace={data.parsedQuery.activeNamespace}
          searchText={data.parsedQuery.searchText}
          draft={draftCtrl.currentDraft}
          attachments={draftCtrl.currentAttachments}
          uploading={draftCtrl.uploading}
          uploadError={draftCtrl.uploadError}
          pendingForItem={pendingForSelected}
          activeToast={delayed.activeToast}
          overflowMenuOpen={overflowMenuOpen}
          artifactId={props.artifactId}
          revision={props.revision}
          hasPrevious={props.hasPrevious}
          revisionHrefTemplate={props.revisionHrefTemplate}
          hideRevisionFooter={props.hideRevisionFooter}
          snapshots={data.snapshots}
          onToggleOverflow={() => setOverflowMenuOpen((prev) => !prev)}
          onCloseOverflow={() => setOverflowMenuOpen(false)}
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
          onLocateLocal={(kind, id) => {
            if (kind === "note") {
              void delayed.queue.flushAll();
              props.onSelectNote(id);
            } else {
              flushThenRun(
                () => delayed.queue.flushAll(),
                () => props.onSelectThread(id),
              );
            }
          }}
          onResolveThread={props.onResolveThread}
          onDeleteNote={props.onDeleteNote}
          onMarkNotificationRead={props.onMarkNotificationRead}
          onTogglePin={data.togglePinByDocId}
        />
      </dialog>
    </div>
  );
}
