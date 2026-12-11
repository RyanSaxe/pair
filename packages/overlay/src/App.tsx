/**
 * Root component for the Shadow DOM annotation overlay. Orchestrates the
 * explicit OverlaySurface state machine across the dock (host dockActions,
 * icon-only Comment toggle, `+` general note, single Bell inbox with unread
 * indicator, CommandSheet search/curation, anchored SendPopover with optional
 * intents & raw binary uploads), numbered draggable pins, hidden-tab anchor
 * auto-reveal, U/Shift+U unread cycling, and delegated surface rendering.
 */
import type { CSSProperties, ReactElement } from "react";
import {
  Suspense,
  useCallback,
  useEffect,
  useReducer,
  useRef,
  useState,
} from "react";
import type { NotificationItem } from "@pair/protocol";
import type {
  Attachment,
  DockActionConfig,
  OverlayConfig,
} from "@pair/protocol/overlay-types";
import * as actions from "./actions.ts";
import { measureSelectorBox } from "./anchors.ts";
import { ChunkErrorBoundary } from "./components/ChunkErrorBoundary.tsx";
import { Dock } from "./components/Dock.tsx";
import { renderOverlaySurface } from "./components/OverlaySurfaces.tsx";
import { PinsLayer } from "./components/PinsLayer.tsx";
import { SelectionBar } from "./components/SelectionBar.tsx";
import {
  createDockActionRegistry,
  type DockActionRegistry,
  type HostStatusMessage,
} from "./dockActions.ts";
import type { StageEnv } from "./drawing/stageSession.ts";
import { useCommentMode, type BoxRect } from "./hooks/useCommentMode.ts";
import { useDockAndHotkeys } from "./hooks/useDockPosition.ts";
import { useNotifications } from "./hooks/useNotifications.ts";
import {
  useOverlaySync,
  type OverlaySyncState,
} from "./hooks/useOverlayState.ts";
import { usePendingOpen } from "./hooks/usePendingOpen.ts";
import { useRoutePath } from "./hooks/useRoutePath.ts";
import { useSelectionAndHighlights } from "./hooks/useSelectionAndHighlights.ts";
import type { SubmitUiState } from "./popoverSubmit.ts";
import { attachRouteToAnchor, currentNormalizedRoute } from "./route.ts";
import {
  countBellUnread,
  cycleUnreadNotification,
  isOriginRelativeHref,
  resolveHubBase,
} from "./state/notifications.ts";
import { OPTIMISTIC_ID_PREFIX } from "./state/optimistic.ts";
import {
  IDLE_SURFACE,
  overlayReducer,
  selectSurfaceFlags,
  SEND_SURFACE,
  UPDATES_SHEET_SURFACE,
  type OverlaySurface,
  type PopoverSurface,
} from "./state/surface.ts";
import { pickNextPriorityThread } from "./state/threadCycle.ts";
import {
  buildOfflineHandoffText,
  closePopoverDraft,
  handleEscapeAction,
  handleStatusPillAction,
  openFeedbackItem,
  openNewPopoverSurface,
  openReviewSheet,
  pulseAnchorElement,
  pulseTargetElement,
  runStageOps,
} from "./surfaceActions.ts";
import { uploadBinaryFile, type OverlayTransport } from "./transport.ts";
import { isCompactViewport } from "./viewport.ts";

const STAGE_LOAD_ERROR =
  "Could not load drawing tool — reload the page to retry";
const LIGHTBOX_LOAD_ERROR =
  "Could not load image preview — reload the page to retry";

export interface OverlayAppProps {
  config: OverlayConfig;
  transport: OverlayTransport;
  hostElement: HTMLElement;
  dockActionRegistry?: DockActionRegistry;
}

function boxStyle(r: BoxRect, outset = 0): CSSProperties {
  return {
    left: `${r.left - outset}px`,
    top: `${r.top - outset}px`,
    width: `${r.width + outset * 2}px`,
    height: `${r.height + outset * 2}px`,
  };
}

function isStageTextInputFocused(hostElement: HTMLElement): boolean {
  const active = hostElement.shadowRoot?.activeElement;
  return (
    active instanceof HTMLInputElement &&
    active.classList.contains("stage-text-input")
  );
}

function shouldHideDockPill(surface: OverlaySurface): boolean {
  if (surface.kind === "send") return true;
  return (
    surface.kind === "popover" && !surface.minimized && isCompactViewport()
  );
}

const DOCK_TOOLTIP_SUPPRESSED_SURFACES = new Set<OverlaySurface["kind"]>([
  "send",
  "sheet",
]);

function resolveLiveStatusText(
  pillText: string | undefined,
  commentEnabled: boolean,
  captureMode: boolean,
): string {
  if (pillText) return pillText;
  if (captureMode) return "Screenshot capture mode active";
  return commentEnabled ? "Comment mode active" : "";
}

const CAPTURE_STATUS_PILL: OverlaySyncState["statusPill"] = {
  tone: "accent",
  text: "Drag to capture region",
  actionLabel: "Cancel",
  action: { kind: "cancel_capture" },
};

function readStoredCommentEnabled(artifactId: string): boolean {
  try {
    return (
      window.sessionStorage.getItem(`pair-mcp:comment:${artifactId}`) !== "off"
    );
  } catch {
    return true;
  }
}

function writeStoredCommentEnabled(artifactId: string, enabled: boolean): void {
  try {
    window.sessionStorage.setItem(
      `pair-mcp:comment:${artifactId}`,
      enabled ? "on" : "off",
    );
  } catch {
    // Ignore restricted storage frames
  }
}

const MODAL_BLOCKED_SURFACES = new Set<OverlaySurface["kind"]>([
  "stage",
  "lightbox",
  "sheet",
]);

function deriveInteractionFlags(input: {
  surface: OverlaySurface;
  flags: ReturnType<typeof selectSurfaceFlags>;
  commentEnabled: boolean;
  captureMode: boolean;
}): {
  activeMinimized: PopoverSurface | undefined;
  commentActive: boolean;
  allowShiftCapture: boolean;
  selectionDisabled: boolean;
  allowSelectionBar: boolean;
  hasOpenSurface: boolean;
} {
  const { surface, flags, commentEnabled, captureMode } = input;
  const activeMinimized =
    surface.kind === "popover" && surface.minimized ? surface : undefined;
  const canComment = surface.kind === "idle" || activeMinimized !== undefined;
  return {
    activeMinimized,
    commentActive: commentEnabled && canComment,
    allowShiftCapture:
      commentEnabled && !MODAL_BLOCKED_SURFACES.has(surface.kind),
    selectionDisabled: flags.selectionDisabled || captureMode,
    allowSelectionBar:
      flags.selectionBarAllowed && commentEnabled && !captureMode,
    hasOpenSurface: surface.kind !== "idle" || captureMode,
  };
}

function deriveOverlayPresentation(input: {
  surface: OverlaySurface;
  sync: OverlaySyncState;
  flags: ReturnType<typeof selectSurfaceFlags>;
  commentEnabled: boolean;
  captureMode: boolean;
}): {
  dockStatusPill: OverlaySyncState["statusPill"];
  hideDockPill: boolean;
  hideDockTooltips: boolean;
  dockHasStatusPill: boolean;
  activeMinimized: PopoverSurface | undefined;
  commentActive: boolean;
  allowShiftCapture: boolean;
  selectionDisabled: boolean;
  allowSelectionBar: boolean;
  hasOpenSurface: boolean;
  liveStatusText: string;
  chunkErrMsg: string;
} {
  const { surface, sync, flags, commentEnabled, captureMode } = input;
  const pill = sync.statusPill;
  const dockStatusPill = captureMode ? CAPTURE_STATUS_PILL : pill;
  const hideDockPill = shouldHideDockPill(surface);
  return {
    ...deriveInteractionFlags({ surface, flags, commentEnabled, captureMode }),
    dockStatusPill,
    hideDockPill,
    hideDockTooltips: DOCK_TOOLTIP_SUPPRESSED_SURFACES.has(surface.kind),
    dockHasStatusPill: !hideDockPill && dockStatusPill !== null,
    liveStatusText: resolveLiveStatusText(
      pill?.text,
      commentEnabled,
      captureMode,
    ),
    chunkErrMsg:
      surface.kind === "lightbox" ? LIGHTBOX_LOAD_ERROR : STAGE_LOAD_ERROR,
  };
}

function extractHrefFragment(href: string): string {
  const hashIdx = href.indexOf("#");
  if (hashIdx === -1) return "";
  try {
    return decodeURIComponent(href.slice(hashIdx + 1));
  } catch {
    return href.slice(hashIdx + 1);
  }
}

function navigateToNotification(item: NotificationItem): void {
  const target = isOriginRelativeHref(item.href)
    ? item.href
    : item.fallbackHref;
  if (isOriginRelativeHref(target)) window.location.assign(target);
}

function jumpOnCurrentPage(
  item: NotificationItem,
  ctx: {
    env: StageEnv;
    sync: OverlaySyncState;
    openSeqRef: { current: number };
  },
): void {
  const frag = extractHrefFragment(item.href);
  if (frag) {
    const thread = ctx.sync.feedback.threads.find((t) => t.id === frag);
    if (thread) {
      openFeedbackItem("thread", thread.id, ctx);
      pulseAnchorElement(thread.anchor);
      return;
    }
    const note = ctx.sync.feedback.notes.find((n) => n.id === frag);
    if (note) {
      openFeedbackItem("note", note.id, ctx);
      pulseAnchorElement(note.anchor);
      return;
    }
    const el = document.getElementById(frag);
    if (el) {
      el.scrollIntoView({ block: "center", behavior: "smooth" });
      pulseTargetElement(el);
    }
  }
}

function useDockActionsState(
  configActions: readonly DockActionConfig[] | undefined,
  externalRegistry?: DockActionRegistry,
): {
  actions: readonly DockActionConfig[];
  dockHidden: boolean;
  hostStatus: HostStatusMessage | null;
  trigger: (action: DockActionConfig) => void;
} {
  const [fallbackRegistry] = useState(() =>
    externalRegistry ? null : createDockActionRegistry(configActions),
  );
  const registry = externalRegistry ?? fallbackRegistry;
  const [list, setList] = useState<readonly DockActionConfig[]>(() =>
    registry ? registry.getActions() : [],
  );
  const [dockHidden, setDockHidden] = useState<boolean>(() =>
    registry ? registry.isDockHidden() : false,
  );
  const [hostStatus, setHostStatus] = useState<HostStatusMessage | null>(() =>
    registry ? registry.getHostStatus() : null,
  );

  useEffect(() => {
    if (!registry) return undefined;
    return registry.subscribe(() => {
      setList(registry.getActions());
      setDockHidden(registry.isDockHidden());
      setHostStatus(registry.getHostStatus());
    });
  }, [registry]);

  const trigger = useCallback(
    (action: DockActionConfig): void => {
      registry?.triggerAction(action);
    },
    [registry],
  );
  return { actions: list, dockHidden, hostStatus, trigger };
}

function useSendFileUploads(options: {
  hubBase: string;
  artifactId: string;
  transport: OverlayTransport;
}): {
  attachments: Attachment[];
  uploadState: { fileName: string; progress: number } | null;
  uploadError: string | null;
  uploadFiles: (files: readonly File[]) => void;
  removeAttachment: (id: string) => void;
  clearAttachments: () => void;
  clearUploadError: () => void;
} {
  const { hubBase, artifactId, transport } = options;
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [uploadState, setUploadState] = useState<{
    fileName: string;
    progress: number;
  } | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const uploadFiles = useCallback(
    (files: readonly File[]): void => {
      setUploadError(null);
      void (async (): Promise<void> => {
        for (const file of files) {
          setUploadState({ fileName: file.name, progress: 0 });
          try {
            const uploaded = await uploadBinaryFile({
              file,
              hubBase,
              artifactId,
              transport,
              onProgress: (progress) =>
                setUploadState({ fileName: file.name, progress }),
            });
            if (uploaded) setAttachments((prev) => [...prev, uploaded]);
          } catch {
            setUploadError(`Could not upload ${file.name}.`);
          }
        }
        setUploadState(null);
      })();
    },
    [hubBase, artifactId, transport],
  );

  const removeAttachment = useCallback((id: string): void => {
    setAttachments((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const clearAttachments = useCallback((): void => {
    setAttachments([]);
    setUploadError(null);
  }, []);

  const clearUploadError = useCallback((): void => {
    setUploadError(null);
  }, []);

  return {
    attachments,
    uploadState,
    uploadError,
    uploadFiles,
    removeAttachment,
    clearAttachments,
    clearUploadError,
  };
}

function OverlayInteractionBoxes(props: {
  captureMode: boolean;
  hoverRect: BoxRect | null;
  dragRect: BoxRect | null;
}): ReactElement {
  return (
    <>
      {props.captureMode && (
        <div className="capture-backdrop" aria-hidden="true" />
      )}
      {props.hoverRect && (
        <div className="inspect-box" style={boxStyle(props.hoverRect, 6)} />
      )}
      {props.dragRect && (
        <div className="capture-box" style={boxStyle(props.dragRect)} />
      )}
    </>
  );
}

export function OverlayApp(props: OverlayAppProps): ReactElement {
  const [surface, dispatch] = useReducer(overlayReducer, IDLE_SURFACE);
  const [commentEnabled, setCommentEnabled] = useState(() =>
    readStoredCommentEnabled(props.config.artifactId),
  );
  const [captureMode, setCaptureMode] = useState(false);
  const [popoverSubmitting, setPopoverSubmitting] = useState(false);
  const popoverSubmittingRef = useRef(false);
  const [popoverError, setPopoverError] = useState<string | null>(null);
  const [sheetError, setSheetError] = useState<string | null>(null);
  const ignoreDismissUntilRef = useRef(0);
  const guardPageClickUntilRef = useRef(0);
  const openSeqRef = useRef(0);
  const lastUnreadNotifIdRef = useRef<string | null>(null);
  const currentRoute = useRoutePath(props.config.artifactId);
  const hubBase = resolveHubBase(props.config);
  const flags = selectSurfaceFlags(surface);
  const dockActions = useDockActionsState(
    props.config.dockActions,
    props.dockActionRegistry,
  );

  const [readOnlyNotes, setReadOnlyNotes] = useState(
    () => props.config.readOnlyNotes === true,
  );
  useEffect(() => {
    const onRouteChange = (event: Event): void => {
      if (!(event instanceof CustomEvent)) return;
      const detail: unknown = event.detail;
      if (typeof detail !== "object" || detail === null) return;
      const nextReadOnly: unknown = Reflect.get(detail, "readOnlyNotes");
      if (typeof nextReadOnly !== "boolean") return;
      setReadOnlyNotes(nextReadOnly);
      if (nextReadOnly) {
        dispatch({ type: "set_surface", next: IDLE_SURFACE });
      }
    };
    window.addEventListener("pair-overlay:route-changed", onRouteChange);
    return (): void => {
      window.removeEventListener("pair-overlay:route-changed", onRouteChange);
    };
  }, []);
  const defaultNewMode = readOnlyNotes ? "ask" : "note";

  const onAnnotate = useCallback(
    (selector: string, label: string): void => {
      ignoreDismissUntilRef.current = performance.now() + 150;
      setPopoverError(null);
      const route = currentNormalizedRoute(props.config.artifactId);
      openNewPopoverSurface(
        {
          anchor: attachRouteToAnchor(
            { kind: "element", selector, label },
            { currentRoute: route, isProxy: route !== "/" },
          ),
          rect: measureSelectorBox(selector),
          mode: defaultNewMode,
        },
        dispatch,
      );
    },
    [props.config.artifactId, defaultNewMode, setPopoverError],
  );
  const sync = useOverlaySync({
    config: props.config,
    transport: props.transport,
    openThreadId: flags.openThreadId,
    sheetOpen: surface.kind === "sheet",
    readOnlyNotes,
    hostStatus: dockActions.hostStatus,
    onAnnotate,
  });
  const notifications = useNotifications({
    hubBase,
    artifactId: props.config.artifactId,
    refreshSignal: sync.feedback.lastEventId,
  });
  const sendUploads = useSendFileUploads({
    hubBase,
    artifactId: props.config.artifactId,
    transport: props.transport,
  });

  const routeCtx = { currentRoute, isProxy: sync.isProxy };
  const env: StageEnv = {
    artifactId: props.config.artifactId,
    apiBase: props.config.apiBase,
    theme: sync.theme,
    feedback: sync.feedback,
    transport: props.transport,
    dispatch,
    readOnlyNotes,
  };
  const ui: SubmitUiState = {
    popoverSubmitting,
    popoverSubmittingRef,
    popoverError,
    sheetError,
    setPopoverSubmitting,
    setPopoverError,
    setSheetError,
  };

  const toggleCommentMode = (): void => {
    setPopoverError(null);
    setCaptureMode(false);
    if (popoverSubmittingRef.current) return;
    if (surface.kind === "popover") {
      closePopoverDraft(surface, env, sync.notifyDraftSaved);
    }
    const next = !commentEnabled;
    setCommentEnabled(next);
    writeStoredCommentEnabled(props.config.artifactId, next);
    if (!next) {
      const shadowActive = props.hostElement.shadowRoot?.activeElement;
      if (shadowActive instanceof HTMLElement) shadowActive.blur();
    }
  };

  const toggleCaptureMode = (): void => {
    if (MODAL_BLOCKED_SURFACES.has(surface.kind)) return;
    setPopoverError(null);
    setSheetError(null);
    if (popoverSubmittingRef.current) return;
    if (surface.kind === "popover") {
      closePopoverDraft(surface, env, sync.notifyDraftSaved);
    } else if (surface.kind === "send") {
      dispatch({ type: "set_surface", next: IDLE_SURFACE });
    }
    setCaptureMode((prev) => !prev);
  };

  const toggleSheet = (): void => {
    if (surface.kind === "stage" || surface.kind === "lightbox") return;
    setCaptureMode(false);
    if (surface.kind === "sheet" && surface.initialTab !== "updates") {
      setSheetError(null);
      dispatch({ type: "set_surface", next: IDLE_SURFACE });
      return;
    }
    notifications.refresh();
    openReviewSheet({ env, sync, setSheetError });
  };

  const toggleBell = (): void => {
    if (surface.kind === "stage" || surface.kind === "lightbox") return;
    setCaptureMode(false);
    setSheetError(null);
    if (surface.kind === "sheet" && surface.initialTab === "updates") {
      dispatch({ type: "set_surface", next: IDLE_SURFACE });
      return;
    }
    notifications.refresh();
    sync.markSheetOpened();
    dispatch({ type: "set_surface", next: UPDATES_SHEET_SURFACE });
  };

  const toggleSend = (): void => {
    if (
      readOnlyNotes ||
      surface.kind === "stage" ||
      surface.kind === "lightbox"
    ) {
      return;
    }
    setCaptureMode(false);
    setSheetError(null);
    dispatch({
      type: "set_surface",
      next: surface.kind === "send" ? IDLE_SURFACE : SEND_SURFACE,
    });
  };

  const jumpToNotification = (item: NotificationItem): void => {
    lastUnreadNotifIdRef.current = item.id;
    if (item.unread) notifications.markRead(item.id);
    if (item.targetId === props.config.artifactId) {
      jumpOnCurrentPage(item, { env, sync, openSeqRef });
      return;
    }
    navigateToNotification(item);
  };

  const cycleUnread = (delta: 1 | -1): void => {
    if (MODAL_BLOCKED_SURFACES.has(surface.kind)) return;
    const picked = cycleUnreadNotification(
      notifications.notifications,
      lastUnreadNotifIdRef.current,
      {
        direction: delta > 0 ? "next" : "prev",
        currentTargetId: props.config.artifactId,
      },
    );
    if (picked) {
      setCaptureMode(false);
      setPopoverError(null);
      jumpToNotification(picked);
      return;
    }
    const nextThread = pickNextPriorityThread({
      threads: sync.feedback.threads,
      unreadThreadIds: sync.unreadThreadIds,
      currentThreadId: flags.openThreadId,
      delta,
    });
    if (!nextThread) return;
    setCaptureMode(false);
    setPopoverError(null);
    openFeedbackItem("thread", nextThread.id, { env, sync, openSeqRef });
    pulseAnchorElement(nextThread.anchor);
  };

  const pres = deriveOverlayPresentation({
    surface,
    sync,
    flags,
    commentEnabled,
    captureMode,
  });

  const openGeneralComposer = (): void => {
    setCaptureMode(false);
    setPopoverError(null);
    const route = currentNormalizedRoute(props.config.artifactId);
    openNewPopoverSurface(
      {
        anchor: attachRouteToAnchor(
          { kind: "page" },
          { currentRoute: route, isProxy: sync.isProxy },
        ),
        rect: { left: 0, top: 0, width: 0, height: 0 },
        mode: defaultNewMode,
        returnToMinimized: pres.activeMinimized,
      },
      dispatch,
    );
  };

  usePendingOpen({
    artifactId: props.config.artifactId,
    feedback: sync.feedback,
    onOpen: (kind, id) => {
      setCaptureMode(false);
      setPopoverError(null);
      openFeedbackItem(kind, id, { env, sync, openSeqRef });
    },
  });

  const dock = useDockAndHotkeys({
    artifactId: props.config.artifactId,
    hostElement: props.hostElement,
    hotkeysEnabled: commentEnabled,
    hasOpenSurface: pres.hasOpenSurface,
    onEscape: () => {
      if (captureMode) {
        setCaptureMode(false);
        return true;
      }
      if (
        surface.kind === "stage" &&
        isStageTextInputFocused(props.hostElement)
      ) {
        return false;
      }
      setPopoverError(null);
      setSheetError(null);
      if (popoverSubmittingRef.current) return false;
      return handleEscapeAction(surface, env, sync);
    },
    onToggleComment: () => {
      if (surface.kind === "stage" || surface.kind === "lightbox") return;
      toggleCommentMode();
    },
    onToggleCapture: toggleCaptureMode,
    onToggleSheet: toggleSheet,
    onSendHotkey: toggleSend,
    onOpenGeneral: () => {
      if (surface.kind === "stage" || surface.kind === "lightbox") return;
      openGeneralComposer();
    },
    onCycleThread: (delta) => {
      if (MODAL_BLOCKED_SURFACES.has(surface.kind)) return;
      const next = pickNextPriorityThread({
        threads: sync.feedback.threads,
        unreadThreadIds: sync.unreadThreadIds,
        currentThreadId: flags.openThreadId,
        delta,
      });
      if (!next) return;
      setCaptureMode(false);
      setPopoverError(null);
      openFeedbackItem("thread", next.id, { env, sync, openSeqRef });
    },
    onCycleUnread: cycleUnread,
  });

  const sel = useSelectionAndHighlights({
    hostElement: props.hostElement,
    ignoreSelectors: props.config.ignoreSelectors,
    notes: sync.feedback.notes,
    threads: sync.feedback.threads,
    activeId: flags.activeId,
    currentRoute,
    dismissOutsideEnabled: flags.dismissOutsideEnabled,
    disabled: pres.selectionDisabled,
    captureEnabled: commentEnabled,
    onHitItem: (kind, id) => {
      setPopoverError(null);
      openFeedbackItem(kind, id, { env, sync, openSeqRef });
    },
    onDismissOutside: () => {
      if (performance.now() < ignoreDismissUntilRef.current) return;
      if (surface.kind === "send") {
        setSheetError(null);
        dispatch({ type: "set_surface", next: IDLE_SURFACE });
        return;
      }
      if (surface.kind === "popover" && !popoverSubmittingRef.current) {
        setPopoverError(null);
        closePopoverDraft(surface, env, sync.notifyDraftSaved);
      }
    },
    onSelectionCaptured: () => {
      if (
        surface.kind === "popover" &&
        surface.selection.kind === "new" &&
        !surface.minimized &&
        surface.draft.text.trim() === "" &&
        surface.draft.attachments.length === 0
      ) {
        dispatch({
          type: "set_surface",
          next: surface.returnToMinimized ?? IDLE_SURFACE,
        });
      }
    },
  });

  const comment = useCommentMode({
    enabled: pres.commentActive,
    captureMode,
    allowShiftCapture: pres.allowShiftCapture,
    hostElement: props.hostElement,
    ignoreSelectors: props.config.ignoreSelectors,
    guardClickUntilRef: guardPageClickUntilRef,
    hasHighlightAt: sel.hasHighlightAt,
    onExitCapture: () => setCaptureMode(false),
    onPickElement: (anchor, rect) => {
      ignoreDismissUntilRef.current = performance.now() + 150;
      setPopoverError(null);
      openNewPopoverSurface(
        {
          anchor: attachRouteToAnchor(anchor, routeCtx),
          rect,
          mode: defaultNewMode,
          returnToMinimized: pres.activeMinimized,
        },
        dispatch,
      );
    },
    onPickRegion: (info) => {
      setCaptureMode(false);
      if (surface.kind === "popover" && !surface.minimized) {
        closePopoverDraft(surface, env, sync.notifyDraftSaved);
      }
      runStageOps(sync.reportError, (ops) => {
        ops.launchRegionStage(
          { ...info, anchor: attachRouteToAnchor(info.anchor, routeCtx) },
          env,
        );
      });
    },
  });

  const visibleSel = pres.allowSelectionBar ? sel.selection : null;
  const inDockSelection = visibleSel !== null && isCompactViewport();
  const { reviewCount } = actions.summarizeFeedback(
    sync.feedback,
    sync.unreadThreadIds,
  );
  const sendDraftCount = reviewCount + sendUploads.attachments.length;
  const bellUnreadCount = countBellUnread({
    notifications: notifications.notifications,
    unreadThreadIds: sync.unreadThreadIds,
    hasUnreadSubmissionReply: sync.hasUnreadSubmissionReply,
    currentTargetId: props.config.artifactId,
  });
  const handoffText = buildOfflineHandoffText({
    title: props.config.title,
    handoffPrompt: props.config.handoffPrompt,
    feedback: sync.feedback,
    summary: sync.summary,
  });

  const chooseSelection = (mode: "note" | "ask"): void => {
    if (!visibleSel) return;
    setPopoverError(null);
    if (surface.kind === "popover" && !surface.minimized) {
      closePopoverDraft(surface, env, sync.notifyDraftSaved);
    }
    sel.clearSelection();
    window.getSelection()?.removeAllRanges();
    openNewPopoverSurface(
      {
        anchor: attachRouteToAnchor(visibleSel.anchor, routeCtx),
        rect: visibleSel.rect,
        mode: readOnlyNotes ? "ask" : mode,
        returnToMinimized: pres.activeMinimized,
      },
      dispatch,
    );
  };

  return (
    <div className="ov-root" data-theme={sync.theme}>
      <output className="sr-only" aria-live="polite" aria-atomic="true">
        {pres.liveStatusText}
      </output>
      <OverlayInteractionBoxes
        captureMode={captureMode}
        hoverRect={comment.hoverRect}
        dragRect={comment.dragRect}
      />
      <PinsLayer
        notes={sync.feedback.notes}
        threads={sync.feedback.threads}
        activeId={flags.activeId}
        currentRoute={currentRoute}
        keyForId={actions.stableItemKey}
        hidden={flags.pinsHidden}
        onSelect={(kind, id) => {
          setPopoverError(null);
          openFeedbackItem(kind, id, { env, sync, openSeqRef });
        }}
        onMovePin={(kind, id, offset) => {
          const resolved = actions.resolveAliasedId(id);
          if (resolved.startsWith(OPTIMISTIC_ID_PREFIX)) {
            actions.deferPinMove(kind, resolved, offset);
            return;
          }
          sync.movePin(kind, resolved, offset);
        }}
      />
      {visibleSel && !inDockSelection && (
        <SelectionBar
          rect={visibleSel.rect}
          readOnlyNotes={readOnlyNotes}
          onChoose={chooseSelection}
        />
      )}
      <ChunkErrorBoundary
        resetKey={surface.kind}
        onChunkError={() => {
          dispatch({ type: "set_surface", next: IDLE_SURFACE });
          sync.reportError(pres.chunkErrMsg);
        }}
      >
        <Suspense fallback={null}>
          {renderOverlaySurface(surface, {
            artifactTitle: props.config.title,
            hubBase,
            namespace: props.config.namespace,
            revisionHrefTemplate: props.config.revisionHrefTemplate,
            hideRevisionFooter: props.config.hideRevisionFooter,
            readOnlyNotes,
            env,
            sync,
            ui,
            currentRoute,
            notifications,
            sendState: {
              sendIntents: props.config.sendIntents,
              liveness: props.config.liveness,
              handoffText,
              attachments: sendUploads.attachments,
              uploadState: sendUploads.uploadState,
              uploadError: sendUploads.uploadError,
              onUploadFiles: sendUploads.uploadFiles,
              onRemoveAttachment: sendUploads.removeAttachment,
              onClearAttachments: sendUploads.clearAttachments,
              onClearUploadError: sendUploads.clearUploadError,
            },
            dockLayout: {
              place: dock.place,
              folded: dock.folded,
              hasStatusPill: pres.dockHasStatusPill,
            },
            onJumpNotification: jumpToNotification,
            onRunStageOps: (fn) => runStageOps(sync.reportError, fn),
            onClosePopover: (pop) =>
              closePopoverDraft(pop, env, sync.notifyDraftSaved),
            onOpenFeedbackItem: (kind, id) =>
              openFeedbackItem(kind, id, { env, sync, openSeqRef }),
          })}
        </Suspense>
      </ChunkErrorBoundary>
      {flags.dockVisible && !dockActions.dockHidden && (
        <Dock
          place={dock.place}
          folded={dock.folded}
          reviewCount={sendDraftCount}
          bellUnreadCount={bellUnreadCount}
          commentMode={commentEnabled}
          captureMode={captureMode}
          selectionMode={inDockSelection}
          hideStatusPill={pres.hideDockPill}
          hideTooltips={pres.hideDockTooltips}
          statusPill={pres.dockStatusPill}
          dockActions={dockActions.actions}
          readOnlyNotes={readOnlyNotes}
          onPlaceChange={dock.setPlace}
          onToggleFold={dock.toggleFolded}
          onGuardPageClick={(ms) => {
            guardPageClickUntilRef.current = performance.now() + ms;
          }}
          onTriggerDockAction={dockActions.trigger}
          onToggleComment={toggleCommentMode}
          onToggleCapture={toggleCaptureMode}
          onOpenGeneral={openGeneralComposer}
          onOpenBell={toggleBell}
          onOpenSheet={toggleSheet}
          onOpenSend={toggleSend}
          onChooseSelection={chooseSelection}
          onCancelSelection={() => {
            sel.clearSelection();
            window.getSelection()?.removeAllRanges();
          }}
          onStatusAction={(action) =>
            handleStatusPillAction(action, {
              env,
              sync,
              openSeqRef,
              onCancelCapture: () => setCaptureMode(false),
            })
          }
          onDismissWake={sync.dismissWake}
          onRetryWake={sync.retryWake}
        />
      )}
    </div>
  );
}
