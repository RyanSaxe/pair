/**
 * Surface navigation and action helpers for OverlayApp: lazy drawing-stage
 * module loading, hidden-tab and cross-route anchor opening, draft-save on
 * popover close, Escape dispatch, and floating status-pill actions.
 */
import type { Dispatch } from "react";
import type { NotificationItem } from "@ryansaxe/pair-protocol";
import type {
  Anchor,
  Attachment,
  Note,
} from "@ryansaxe/pair-protocol/overlay-types";
import * as actions from "./actions.ts";
import { resolveAnchorGeometry, resolveAnchorRect } from "./anchors.ts";
import type { StageOpsModule } from "./components/OverlaySurfaces.tsx";
import type { StageEnv } from "./drawing/stageSession.ts";
import type { BoxRect } from "./hooks/useCommentMode.ts";
import type { OverlaySyncState } from "./hooks/useOverlayState.ts";
import {
  anchorMatchesRoute,
  buildArtifactRouteUrl,
  currentNormalizedRoute,
  normalizeRoutePath,
  parseOverlayHashTarget,
  reloadLatestRevision,
  resolveAnchorRoute,
  savePendingOpen,
} from "./route.ts";
import { isOriginRelativeHref } from "./state/notifications.ts";
import type { StatusPillAction } from "./state/status.ts";
import {
  EMPTY_DRAFT,
  IDLE_SURFACE,
  selectEscapeAction,
  SHEET_SURFACE,
  type OverlaySurface,
  type PopoverSurface,
  type SurfaceAction,
} from "./state/surface.ts";
import { parseInboxLocationParams } from "./state/workbenchQuery.ts";

export { buildOfflineHandoffText } from "./state/syncHelpers.ts";

export function resolveInitialOverlaySurface(): OverlaySurface {
  const { openInbox, threadId } = parseInboxLocationParams(
    window.location.search,
  );
  if (!openInbox) return IDLE_SURFACE;
  return {
    kind: "sheet",
    initialTab: "updates",
    ...(threadId ? { initialThreadId: threadId } : {}),
  };
}

const STAGE_LOAD_ERROR =
  "Could not load drawing tool — reload the page to retry";

let stageOpsPromise: Promise<StageOpsModule> | null = null;

function loadStageOps(): Promise<StageOpsModule> {
  if (!stageOpsPromise) {
    stageOpsPromise = import("./drawing/stageSession.ts").catch(
      (err: unknown) => {
        stageOpsPromise = null;
        throw err;
      },
    );
  }
  return stageOpsPromise;
}

export function runStageOps(
  onError: (msg: string) => void,
  fn: (ops: StageOpsModule) => void,
): void {
  void loadStageOps()
    .then(fn)
    .catch(() => {
      onError(STAGE_LOAD_ERROR);
    });
}

function findHiddenTabDetail(
  anchor: Anchor,
): { tabId: string; selector: string } | null {
  if (anchor.kind === "page") return null;
  const selector =
    anchor.kind === "region" ? anchor.hostSelector : anchor.selector;
  let el: Element | null = null;
  try {
    el = document.querySelector(selector);
  } catch {
    return null;
  }
  const tabId = el
    ?.closest("[data-pair-tab-id]")
    ?.getAttribute("data-pair-tab-id");
  if (!tabId) return null;
  return resolveAnchorRect(anchor) === null ? { tabId, selector } : null;
}

function waitForAnchorThenRun(
  anchor: Anchor,
  isStale: () => boolean,
  onReady: () => void,
): void {
  let framesLeft = 8;
  const step = (): void => {
    if (isStale()) return;
    framesLeft -= 1;
    if (resolveAnchorRect(anchor) !== null || framesLeft <= 0) {
      actions.scrollAnchorIfOffscreen(anchor);
      window.dispatchEvent(new Event("resize"));
      onReady();
      return;
    }
    window.requestAnimationFrame(step);
  };
  window.requestAnimationFrame(step);
}

export function openNewPopoverSurface(
  options: {
    anchor: Anchor;
    rect: BoxRect;
    mode?: "note" | "ask";
    returnToMinimized?: PopoverSurface;
  },
  dispatch: Dispatch<SurfaceAction>,
): void {
  dispatch({
    type: "set_surface",
    next: {
      kind: "popover",
      selection: {
        kind: "new",
        mode: options.mode ?? "note",
        anchor: options.anchor,
        rect: options.rect,
      },
      draft: EMPTY_DRAFT,
      minimized: false,
      returnToMinimized: options.returnToMinimized,
    },
  });
}

function mountItemPopover(options: {
  kind: "note" | "thread";
  id: string;
  env: StageEnv;
  autoFocusComposer?: boolean;
}): void {
  const { kind, id, env, autoFocusComposer } = options;
  const next = actions.openFeedbackSelection(kind, id, {
    notes: env.feedback.notes,
    threads: env.feedback.threads,
    transport: env.transport,
  });
  if (next) {
    env.dispatch({
      type: "set_surface",
      next: {
        kind: "popover",
        ...next,
        minimized: false,
        ...(autoFocusComposer === undefined ? {} : { autoFocusComposer }),
      },
    });
  }
}

function redirectIfDifferentRoute(options: {
  kind: "note" | "thread";
  id: string;
  anchor: Anchor | undefined;
  artifactId: string;
}): boolean {
  const { kind, id, anchor, artifactId } = options;
  if (!anchor) return false;
  const targetRoute = resolveAnchorRoute(anchor, artifactId);
  if (
    !targetRoute ||
    anchorMatchesRoute(anchor, currentNormalizedRoute(artifactId), artifactId)
  ) {
    return false;
  }
  savePendingOpen(artifactId, { kind, id });
  const dest = buildArtifactRouteUrl(artifactId, targetRoute);
  window.location.assign(`${dest}#${kind}=${encodeURIComponent(id)}`);
  return true;
}

export function openItemSurface(
  kind: "note" | "thread",
  id: string,
  ctx: {
    env: StageEnv;
    openSeqRef: { current: number };
    autoFocusComposer?: boolean;
  },
): void {
  const { env, openSeqRef, autoFocusComposer } = ctx;
  openSeqRef.current += 1;
  const seq = openSeqRef.current;
  const anchor =
    kind === "note"
      ? env.feedback.notes.find((item) => item.id === id)?.anchor
      : env.feedback.threads.find((item) => item.id === id)?.anchor;
  if (
    redirectIfDifferentRoute({ kind, id, anchor, artifactId: env.artifactId })
  ) {
    return;
  }
  const hiddenTab = anchor ? findHiddenTabDetail(anchor) : null;
  if (anchor && hiddenTab) {
    env.dispatch({ type: "set_surface", next: IDLE_SURFACE });
    window.dispatchEvent(
      new CustomEvent("pair:reveal-anchor", { detail: hiddenTab }),
    );
    waitForAnchorThenRun(
      anchor,
      () => openSeqRef.current !== seq,
      () => mountItemPopover({ kind, id, env, autoFocusComposer }),
    );
    return;
  }
  mountItemPopover({ kind, id, env, autoFocusComposer });
}

function attachmentsDiffer(
  a: readonly Attachment[],
  b: readonly Attachment[],
): boolean {
  if (a.length !== b.length) return true;
  return a.some((att, idx) => att.id !== b[idx]?.id);
}

function saveNewDraftSilently(popover: PopoverSurface, env: StageEnv): void {
  if (popover.selection.kind !== "new" || env.readOnlyNotes) return;
  const text = popover.draft.text.trim();
  if (text.length === 0 && popover.draft.attachments.length === 0) return;
  void env.transport
    .send({
      type: "create_note",
      anchor: popover.selection.anchor,
      text,
      draft: true,
      attachments: popover.draft.attachments,
    })
    .catch(() => undefined);
}

function findEditableDraftNote(
  popover: PopoverSurface,
  env: StageEnv,
): Note | null {
  if (popover.selection.kind !== "note" || env.readOnlyNotes) return null;
  const noteId = popover.selection.noteId;
  const note = env.feedback.notes.find((item) => item.id === noteId);
  return note && note.draft && !note.submittedIn ? note : null;
}

function saveReopenedDraftSilently(
  popover: PopoverSurface,
  env: StageEnv,
  sync?: OverlaySyncState,
): void {
  const note = findEditableDraftNote(popover, env);
  if (!note) return;
  const text = popover.draft.text.trim();
  const attachments = popover.draft.attachments;
  if (text.length === 0 && attachments.length === 0) return;
  if (
    text === note.text.trim() &&
    !attachmentsDiffer(attachments, note.attachments)
  ) {
    return;
  }
  sync?.optimistic.patchNote(note.id, { text, attachments, draft: true });
  void env.transport
    .send({
      type: "update_note",
      noteId: note.id,
      text,
      draft: true,
      attachments,
    })
    .then(() => {
      sync?.optimistic.patchNote(note.id, null, {
        ...note,
        text,
        attachments,
        draft: true,
      });
    })
    .catch(() => {
      sync?.optimistic.patchNote(note.id, null);
    });
}

export function closePopoverDraft(
  popover: PopoverSurface,
  env: StageEnv,
  sync?: OverlaySyncState,
): void {
  saveNewDraftSilently(popover, env);
  saveReopenedDraftSilently(popover, env, sync);
  env.dispatch({
    type: "set_surface",
    next: popover.returnToMinimized ?? IDLE_SURFACE,
  });
}

export function handleEscapeAction(
  surface: OverlaySurface,
  env: StageEnv,
  sync: OverlaySyncState,
): boolean {
  const esc = selectEscapeAction(surface);
  if (esc.kind === "none") {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) return false;
    sel.removeAllRanges();
    return true;
  }
  if (esc.kind === "attach_stage") {
    runStageOps(sync.reportError, (ops) => {
      ops.attachStageAndUpload(esc.stage, esc.stage.scene, env);
    });
  } else if (esc.kind === "close_popover") {
    closePopoverDraft(esc.popover, env, sync);
  } else {
    env.dispatch({ type: "dismiss_escape" });
  }
  return true;
}

export function openFeedbackItem(
  kind: "note" | "thread",
  id: string,
  ctx: {
    env: StageEnv;
    sync: OverlaySyncState;
    openSeqRef: { current: number };
    autoFocusComposer?: boolean;
  },
): void {
  if (kind === "thread") ctx.sync.markThreadSeen(id);
  openItemSurface(kind, id, {
    env: ctx.env,
    openSeqRef: ctx.openSeqRef,
    autoFocusComposer: ctx.autoFocusComposer,
  });
}

export function openReviewSheet(ctx: {
  env: StageEnv;
  sync: OverlaySyncState;
  setSheetError: (err: string | null) => void;
}): void {
  ctx.setSheetError(null);
  ctx.sync.markSheetOpened();
  ctx.env.dispatch({ type: "set_surface", next: SHEET_SURFACE });
}

const JUMP_PULSE_STYLE_ID = "__pair_jump_pulse_style__";
const JUMP_PULSE_CSS = [
  "@keyframes pair-jump-pulse { 0% { outline: 2px solid #1e66f5; outline-offset: 4px; box-shadow: 0 0 0 6px rgba(30, 102, 245, 0.22); } 100% { outline: 2px solid transparent; outline-offset: 8px; box-shadow: 0 0 0 0 transparent; } }",
  ".pair-jump-pulse { animation: pair-jump-pulse 1.1s ease-out; }",
  "@media (prefers-reduced-motion: reduce) { .pair-jump-pulse { animation: none !important; outline: 2px solid #1e66f5; outline-offset: 3px; } }",
].join("\n");

function ensureJumpPulseStyle(): void {
  if (document.getElementById(JUMP_PULSE_STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = JUMP_PULSE_STYLE_ID;
  style.textContent = JUMP_PULSE_CSS;
  (document.head ?? document.documentElement).append(style);
}

export function pulseTargetElement(el: Element | null): void {
  if (!el) return;
  ensureJumpPulseStyle();
  el.classList.remove("pair-jump-pulse");
  void el.getBoundingClientRect();
  el.classList.add("pair-jump-pulse");
  window.setTimeout(() => {
    el.classList.remove("pair-jump-pulse");
  }, 1200);
}

export function pulseAnchorElement(anchor: Anchor | undefined): void {
  if (!anchor || anchor.kind === "page") return;
  const geom = resolveAnchorGeometry(anchor);
  if (geom) {
    pulseTargetElement(geom.el);
    return;
  }
  let framesLeft = 10;
  const retry = (): void => {
    framesLeft -= 1;
    const next = resolveAnchorGeometry(anchor);
    if (next) {
      actions.scrollAnchorIfOffscreen(anchor);
      pulseTargetElement(next.el);
      return;
    }
    if (framesLeft > 0) window.requestAnimationFrame(retry);
  };
  window.requestAnimationFrame(retry);
}

export function navigateToNotification(item: NotificationItem): void {
  const target = isOriginRelativeHref(item.href)
    ? item.href
    : item.fallbackHref;
  if (isOriginRelativeHref(target)) window.location.assign(target);
}

function jumpToHashElement(id: string): void {
  const el = document.getElementById(id);
  if (!el) return;
  el.scrollIntoView({ block: "center", behavior: "smooth" });
  pulseTargetElement(el);
}

export function jumpOnCurrentPage(
  item: NotificationItem,
  ctx: {
    env: StageEnv;
    sync: OverlaySyncState;
    openSeqRef: { current: number };
    autoFocusComposer?: boolean;
  },
): void {
  const itemPath = item.href.split(/[?#]/, 1)[0] ?? "";
  if (
    itemPath &&
    normalizeRoutePath(itemPath, ctx.env.artifactId) !==
      currentNormalizedRoute(ctx.env.artifactId)
  ) {
    navigateToNotification(item);
    return;
  }
  const target = parseOverlayHashTarget(item.href);
  if (!target) return;
  const thread =
    target.kind === "note"
      ? undefined
      : ctx.sync.feedback.threads.find((t) => t.id === target.id);
  if (thread) {
    openFeedbackItem("thread", thread.id, ctx);
    pulseAnchorElement(thread.anchor);
    return;
  }
  if (target.kind === "thread") {
    ctx.env.dispatch({
      type: "set_surface",
      next: {
        kind: "sheet",
        initialTab: "updates",
        initialThreadId: target.id,
      },
    });
    return;
  }
  const note = ctx.sync.feedback.notes.find((n) => n.id === target.id);
  if (note) {
    openFeedbackItem("note", note.id, ctx);
    pulseAnchorElement(note.anchor);
    return;
  }
  if (target.kind === "element") jumpToHashElement(target.id);
}

function handleModeStatusAction(
  action: Extract<
    StatusPillAction,
    {
      kind: "cancel_pick" | "cancel_capture" | "compare_done" | "navigate_href";
    }
  >,
  ctx: {
    onCancelPick?: () => void;
    onCancelCapture?: () => void;
    onCompareDone?: () => void;
  },
): void {
  if (action.kind === "cancel_pick") {
    ctx.onCancelPick?.();
    return;
  }
  if (action.kind === "cancel_capture") {
    ctx.onCancelCapture?.();
    return;
  }
  if (action.kind === "compare_done") {
    ctx.onCompareDone?.();
    return;
  }
  if (isOriginRelativeHref(action.href)) {
    window.location.assign(action.href);
  }
}

export function handleStatusPillAction(
  action: StatusPillAction,
  ctx: {
    env: StageEnv;
    sync: OverlaySyncState;
    openSeqRef: { current: number };
    onCancelPick?: () => void;
    onCancelCapture?: () => void;
    onCompareDone?: () => void;
  },
): void {
  const { env, sync, openSeqRef } = ctx;
  switch (action.kind) {
    case "open_thread":
      sync.dismissStatus();
      openFeedbackItem("thread", action.threadId, { env, sync, openSeqRef });
      return;
    case "open_sheet":
      sync.dismissStatus();
      sync.markSheetOpened();
      env.dispatch({ type: "set_surface", next: SHEET_SURFACE });
      return;
    case "reload_revision":
      reloadLatestRevision();
      return;
    case "host_action":
      action.onAction();
      return;
    case "undo_delete":
      sync.cancelPendingDelete(action.noteId);
      return;
    case "cancel_pick":
    case "cancel_capture":
    case "compare_done":
    case "navigate_href":
      handleModeStatusAction(action, ctx);
      return;
    default: {
      const exhaustive: never = action;
      return exhaustive;
    }
  }
}
