/**
 * Overlay commands: opening and jumping to comments across routes, Escape, and
 * status pill actions, plus the optimistic submits from `feedbackSubmit.ts`.
 */
import type { Dispatch } from "react";
import type { NotificationItem } from "@ryansaxe/pair-protocol";
import type {
  Anchor,
  OverlayConfig,
} from "@ryansaxe/pair-protocol/overlay-types";
import { resolveAnchorRect } from "../anchors.ts";
import type { StatusPillAction } from "../console/statusModel.ts";
import { cropRegionSceneForExport } from "../drawing/scene.ts";
import {
  attachStageAndUpload,
  type StageEnv,
} from "../drawing/stageSession.ts";
import {
  navigateHostOrAssign,
  reloadLatestRevision,
  tryHostNavigate,
  savePendingOpen,
  anchorMatchesRoute,
  buildArtifactRouteUrl,
  currentNormalizedRoute,
  parseOverlayHashTarget,
  resolveAnchorRoute,
} from "../route.ts";
import {
  isDifferentNotificationRoute,
  navigateToNotification,
  recordAnchoredRedirectAttempt,
} from "../lib/navigation.ts";
import { isOriginRelativeHref } from "../state/notifications.ts";
import type { BoxRect } from "../targeting/domTarget.ts";
import type { OverlayTransport } from "../transport.ts";
import {
  waitForAnchorThenRun,
  scrollAnchorToCenter,
  openFeedbackSelection,
} from "./anchorReveal.ts";
import {
  closePopoverDraft,
  createFeedbackSubmit,
} from "../state/threadActions.ts";
import {
  EMPTY_DRAFT,
  IDLE_SURFACE,
  selectEscapeAction,
  SHEET_SURFACE,
  type OverlayStore,
  type OverlaySurface,
  type PopoverSurface,
  type SurfaceAction,
} from "./overlayStore.ts";
import type { OverlaySyncRuntime } from "./syncEffects.ts";
import type { WorkbenchStore } from "../workbench/workbenchStore.ts";

export type OverlayCommands = ReturnType<typeof createOverlayCommands>;

type ItemKind = "note" | "thread";

interface OpenItemOptions {
  readonly autoFocusComposer?: boolean;
  readonly highlightQuery?: string;
  readonly skipScroll?: boolean;
  readonly skipRouteRedirect?: boolean;
}

export function openNewPopoverSurface(
  options: {
    readonly anchor: Anchor;
    readonly rect: BoxRect;
    readonly mode: "note" | "ask";
  },
  dispatch: Dispatch<SurfaceAction>,
): void {
  dispatch({
    type: "set_surface",
    next: {
      kind: "popover",
      selection: { kind: "new", ...options },
      draft: EMPTY_DRAFT,
    },
  });
}

/** Runs once scrolling settles, or after a fallback where it never reports. */
function afterScrollEnd(target: EventTarget, run: () => void): void {
  const finish = (): void => {
    window.clearTimeout(fallbackTimer);
    target.removeEventListener("scrollend", finish);
    run();
  };
  const fallbackTimer = window.setTimeout(finish, 340);
  target.addEventListener("scrollend", finish);
}

export function createOverlayCommands(deps: {
  readonly store: OverlayStore;
  readonly runtime: OverlaySyncRuntime;
  readonly config: OverlayConfig;
  readonly transport: OverlayTransport;
  readonly workbenchStore?: WorkbenchStore;
}) {
  const { store, runtime, config, transport, workbenchStore } = deps;
  const { artifactId } = config;
  const { persistStageAttachment, ...submit } = createFeedbackSubmit({
    store,
    runtime,
    transport,
    artifactId,
    workbenchStore,
  });
  // Each navigation takes a new number, so an older pending one can stop.
  let openSeq = 0;

  const buildStageEnv = (readOnlyNotes: boolean): StageEnv => {
    const { theme, feedback } = store.getState();
    return {
      artifactId,
      apiBase: config.apiBase,
      theme,
      feedback,
      transport,
      readOnlyNotes,
      dispatch: (action: SurfaceAction): void => {
        store.dispatch(action);
        if (action.type === "stage_attached" && !readOnlyNotes) {
          persistStageAttachment(action.origin, action.attachment);
        }
      },
    };
  };

  const findAnchor = (kind: ItemKind, id: string): Anchor | undefined => {
    const { notes, threads } = store.getState().feedback;
    const list = kind === "note" ? notes : threads;
    return list.find((item) => item.id === id)?.anchor;
  };

  const mountItemPopover = (
    kind: ItemKind,
    id: string,
    { skipScroll, ...open }: OpenItemOptions = {},
  ): void => {
    const { notes, threads } = store.getState().feedback;
    const next = openFeedbackSelection(kind, id, {
      notes,
      threads,
      transport,
      skipScroll,
    });
    if (next) store.setSurface({ kind: "popover", ...next, ...open });
  };

  /** Leaves for the comment's own page, which reopens it on arrival. */
  const navigateToItemRoute = (
    kind: ItemKind,
    id: string,
    anchor: Anchor,
  ): boolean => {
    const route = resolveAnchorRoute(anchor, artifactId);
    const current = currentNormalizedRoute(artifactId);
    if (!route || anchorMatchesRoute(anchor, current, artifactId)) return false;
    const href = `${buildArtifactRouteUrl(artifactId, route)}#${kind}=${encodeURIComponent(id)}`;
    recordAnchoredRedirectAttempt({ artifactId, kind, id, targetRoute: route });
    if (!tryHostNavigate(href)) {
      savePendingOpen(artifactId, { kind, id });
      window.location.assign(href);
    }
    return true;
  };

  const openFeedbackItem = (
    kind: ItemKind,
    id: string,
    options?: OpenItemOptions,
  ): void => {
    if (kind === "thread") runtime.markThreadSeen(id);
    openSeq += 1;
    const seq = openSeq;
    const anchor = findAnchor(kind, id);
    if (
      !options?.skipRouteRedirect &&
      anchor &&
      navigateToItemRoute(kind, id, anchor)
    ) {
      return;
    }
    if (
      !anchor ||
      anchor.kind === "page" ||
      resolveAnchorRect(anchor) !== null
    ) {
      mountItemPopover(kind, id, options);
      return;
    }
    store.setSurface(IDLE_SURFACE);
    waitForAnchorThenRun(
      anchor,
      () => openSeq !== seq,
      () => mountItemPopover(kind, id, { ...options, skipScroll: false }),
    );
  };

  const smoothJumpToFeedbackItem = (
    kind: ItemKind,
    id: string,
    highlightQuery?: string,
  ): void => {
    const anchor = findAnchor(kind, id);
    if (!anchor || anchor.kind === "page") {
      openFeedbackItem(kind, id, { highlightQuery });
      return;
    }
    store.setSurface(IDLE_SURFACE);
    const open = (): void =>
      openFeedbackItem(kind, id, { highlightQuery, skipScroll: true });
    const { moved, container } = scrollAnchorToCenter(anchor);
    if (!moved) {
      open();
      return;
    }
    openSeq += 1;
    const seq = openSeq;
    afterScrollEnd(container ?? window, () => {
      if (openSeq !== seq) return;
      window.dispatchEvent(new Event("resize"));
      open();
    });
  };

  const closePopover = (
    popover: PopoverSurface,
    readOnlyNotes: boolean,
    nextSurface?: OverlaySurface,
  ): void =>
    closePopoverDraft(popover, buildStageEnv(readOnlyNotes), {
      store,
      nextSurface,
    });

  const openReviewSheet = (): void => {
    store.patch({ sheetError: null });
    runtime.markSheetOpened();
    store.setSurface(SHEET_SURFACE);
  };

  const jumpOnCurrentPage = (
    item: NotificationItem,
    autoFocusComposer?: boolean,
  ): void => {
    if (isDifferentNotificationRoute(item.href, artifactId)) {
      navigateToNotification(item);
      return;
    }
    const target = parseOverlayHashTarget(item.href);
    if (!target || target.kind === "find") return;
    const { kind, id } = target;
    // A bare `#id` can name a thread, a note, or an element on the page.
    const itemKinds: readonly ItemKind[] =
      kind === "element" ? ["thread", "note"] : [kind];
    const found = itemKinds.find((k) => findAnchor(k, id));
    if (found) {
      openFeedbackItem(found, id, { autoFocusComposer });
      return;
    }
    if (kind === "thread") {
      store.setSurface({
        kind: "sheet",
        initialTab: "updates",
        initialThreadId: id,
      });
      return;
    }
    const el = kind === "element" ? document.getElementById(id) : null;
    if (el) el.scrollIntoView({ block: "center", behavior: "smooth" });
    else navigateToNotification(item);
  };

  const handleEscape = (readOnlyNotes: boolean): boolean => {
    const esc = selectEscapeAction(store.getState().surface);
    if (esc.kind === "none") {
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed) return false;
      selection.removeAllRanges();
      return true;
    }
    if (esc.kind === "attach_stage") {
      const { mode, scene } = esc.stage;
      attachStageAndUpload(
        esc.stage,
        mode === "region" ? cropRegionSceneForExport(scene) : scene,
        buildStageEnv(readOnlyNotes),
      );
    } else if (esc.kind === "close_popover") {
      closePopover(esc.popover, readOnlyNotes);
    } else {
      if (esc.kind === "close_host_modal") esc.modal.spec.onClose?.();
      store.dispatch({ type: "dismiss_escape" });
    }
    return true;
  };

  const handleStatusPillAction = (action: StatusPillAction): void => {
    switch (action.kind) {
      case "open_thread":
        runtime.dismissStatus();
        openFeedbackItem("thread", action.threadId);
        return;
      case "open_sheet":
        runtime.dismissStatus();
        openReviewSheet();
        return;
      case "reload_revision":
        reloadLatestRevision();
        return;
      case "host_action":
        action.onAction();
        return;
      case "undo_delete":
        runtime.cancelPendingDelete(action.noteId);
        return;
      case "cancel_pick":
        store.patch({ pickMode: false });
        return;
      case "cancel_capture":
        store.patch({ captureMode: false });
        return;
      case "navigate_href":
        if (isOriginRelativeHref(action.href)) {
          navigateHostOrAssign(action.href);
        }
    }
  };

  return {
    ...submit,
    buildStageEnv,
    closePopover,
    openFeedbackItem,
    smoothJumpToFeedbackItem,
    openReviewSheet,
    jumpOnCurrentPage,
    handleEscape,
    handleStatusPillAction,
  };
}
