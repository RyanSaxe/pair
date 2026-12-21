/**
 * Surface navigation and action helpers for OverlayApp: lazy drawing-stage
 * module loading, hidden-tab and cross-route anchor opening, draft-save on
 * popover close, Escape dispatch, and floating status-pill actions.
 */
import type { Dispatch } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { NotificationItem } from "@ryansaxe/pair-protocol";
import type {
  Anchor,
  Attachment,
  Note,
  OverlayConfig,
} from "@ryansaxe/pair-protocol/overlay-types";
import * as actions from "./actions.ts";
import { resolveAnchorRect } from "./anchors.ts";
import { readDefaultCommentMode } from "./state/overlayPrefs.ts";
import type { StageOpsModule } from "./components/OverlaySurfaces.tsx";
import type { StageEnv } from "./drawing/stageSession.ts";
import type { BoxRect } from "./hooks/useCommentMode.ts";
import type { OverlaySyncState } from "./hooks/useOverlayState.ts";
import {
  anchorMatchesRoute,
  buildArtifactRouteUrl,
  currentNormalizedRoute,
  navigateHostOrAssign,
  parseOverlayHashTarget,
  reloadLatestRevision,
  resolveAnchorRoute,
  savePendingOpen,
  tryHostNavigate,
} from "./route.ts";
import { isOriginRelativeHref } from "./state/notifications.ts";
import {
  filterCurrentPageNotifications,
  isDifferentNotificationRoute,
  navigateToNotification,
} from "./notificationJump.ts";
import type { StatusPillAction } from "./state/status.ts";
import {
  EMPTY_DRAFT,
  IDLE_SURFACE,
  selectEscapeAction,
  SHEET_SURFACE,
  type OverlaySurface,
  type PopoverSurface,
  type StageOrigin,
  type SurfaceAction,
} from "./state/surface.ts";
import type { UnreadJumpScope } from "./state/threadCycle.ts";
import type { OverlayTransport } from "./transport.ts";
import { parseInboxLocationParams } from "./state/workbenchQuery.ts";

export { buildOfflineHandoffText } from "./state/syncHelpers.ts";
export { filterCurrentPageNotifications, navigateToNotification };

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
  let done = false;
  let observer: MutationObserver | null = null;
  let timerId: number | null = null;
  let rafId: number | null = null;
  let revealedTab = false;

  const cleanup = (): void => {
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    if (timerId !== null) {
      window.clearTimeout(timerId);
      timerId = null;
    }
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
  };

  const finish = (): void => {
    if (done) return;
    done = true;
    cleanup();
    if (isStale()) return;
    actions.scrollAnchorIfOffscreen(anchor);
    window.dispatchEvent(new Event("resize"));
    onReady();
  };

  const check = (): void => {
    if (done || isStale()) {
      cleanup();
      return;
    }
    if (resolveAnchorRect(anchor) !== null) {
      finish();
      return;
    }
    if (!revealedTab) {
      const hiddenTab = findHiddenTabDetail(anchor);
      if (hiddenTab) {
        revealedTab = true;
        window.dispatchEvent(
          new CustomEvent("pair:reveal-anchor", { detail: hiddenTab }),
        );
      }
    }
  };

  if (typeof MutationObserver !== "undefined" && document.body) {
    observer = new MutationObserver(() => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        check();
      });
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }
  timerId = window.setTimeout(finish, 2400);
  rafId = window.requestAnimationFrame(() => {
    rafId = null;
    check();
  });
}

export function openNewPopoverSurface(
  options: {
    anchor: Anchor;
    rect: BoxRect;
    mode?: "note" | "ask";
  },
  dispatch: Dispatch<SurfaceAction>,
): void {
  dispatch({
    type: "set_surface",
    next: {
      kind: "popover",
      selection: {
        kind: "new",
        mode: options.mode ?? readDefaultCommentMode(),
        anchor: options.anchor,
        rect: options.rect,
      },
      draft: EMPTY_DRAFT,
    },
  });
}

function mountItemPopover(options: {
  kind: "note" | "thread";
  id: string;
  env: StageEnv;
  autoFocusComposer?: boolean;
  skipScroll?: boolean;
}): void {
  const { kind, id, env, autoFocusComposer, skipScroll } = options;
  const next = actions.openFeedbackSelection(kind, id, {
    notes: env.feedback.notes,
    threads: env.feedback.threads,
    transport: env.transport,
    skipScroll,
  });
  if (next) {
    env.dispatch({
      type: "set_surface",
      next: {
        kind: "popover",
        ...next,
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
  const dest = buildArtifactRouteUrl(artifactId, targetRoute);
  const href = `${dest}#${kind}=${encodeURIComponent(id)}`;
  if (!tryHostNavigate(href)) {
    savePendingOpen(artifactId, { kind, id });
    window.location.assign(href);
  }
  return true;
}

export function openItemSurface(
  kind: "note" | "thread",
  id: string,
  ctx: {
    env: StageEnv;
    openSeqRef: { current: number };
    autoFocusComposer?: boolean;
    skipScroll?: boolean;
  },
): void {
  const { env, openSeqRef, autoFocusComposer, skipScroll } = ctx;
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
  if (anchor && anchor.kind !== "page" && resolveAnchorRect(anchor) === null) {
    env.dispatch({ type: "set_surface", next: IDLE_SURFACE });
    const hiddenTab = findHiddenTabDetail(anchor);
    if (hiddenTab) {
      window.dispatchEvent(
        new CustomEvent("pair:reveal-anchor", { detail: hiddenTab }),
      );
    }
    waitForAnchorThenRun(
      anchor,
      () => openSeqRef.current !== seq,
      () => mountItemPopover({ kind, id, env, autoFocusComposer }),
    );
    return;
  }
  mountItemPopover({ kind, id, env, autoFocusComposer, skipScroll });
}

function attachmentsDiffer(
  a: readonly Attachment[],
  b: readonly Attachment[],
): boolean {
  if (a.length !== b.length) return true;
  return a.some((att, idx) => att.id !== b[idx]?.id);
}

function saveNewDraftSilently(popover: PopoverSurface, env: StageEnv): void {
  if (
    popover.selection.kind !== "new" ||
    popover.selection.mode !== "note" ||
    env.readOnlyNotes
  ) {
    return;
  }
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

export function persistNoteAttachmentOnAttach(
  origin: StageOrigin,
  attachment: Attachment,
  ctx: {
    env: StageEnv;
    sync: OverlaySyncState;
    onError: (msg: string) => void;
  },
): void {
  if (
    origin.kind !== "popover" ||
    origin.popover.selection.kind !== "note" ||
    ctx.env.readOnlyNotes
  ) {
    return;
  }
  const noteId = actions.resolveAliasedId(origin.popover.selection.noteId);
  const note = ctx.sync.feedback.notes.find((item) => item.id === noteId);
  if (!note || note.submittedIn) return;
  const nextAttachments = actions.upsertAttachment(
    origin.popover.draft.attachments,
    attachment,
    origin.replaceAttachmentId,
  );
  const nextText = origin.popover.draft.text.trim() || note.text;
  ctx.sync.optimistic.patchNote(note.id, {
    text: nextText,
    attachments: nextAttachments,
    draft: note.draft,
  });
  void ctx.env.transport
    .send({
      type: "update_note",
      noteId: note.id,
      text: nextText,
      draft: note.draft,
      attachments: nextAttachments,
    })
    .then(() => {
      ctx.sync.optimistic.patchNote(note.id, null, {
        ...note,
        text: nextText,
        attachments: nextAttachments,
      });
    })
    .catch(() => {
      ctx.sync.optimistic.patchNote(note.id, null);
      ctx.onError("Could not save. Check connection and try again.");
    });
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
    next: IDLE_SURFACE,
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
    const exportScene =
      esc.stage.mode === "region"
        ? actions.cropRegionSceneForExport(esc.stage.scene)
        : esc.stage.scene;
    runStageOps(sync.reportError, (ops) => {
      ops.attachStageAndUpload(esc.stage, exportScene, env);
    });
  } else if (esc.kind === "close_popover") {
    closePopoverDraft(esc.popover, env, sync);
  } else if (esc.kind === "close_host_modal") {
    esc.modal.spec.onClose?.();
    env.dispatch({ type: "dismiss_escape" });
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
    skipScroll?: boolean;
  },
): void {
  if (kind === "thread") ctx.sync.markThreadSeen(id);
  openItemSurface(kind, id, {
    env: ctx.env,
    openSeqRef: ctx.openSeqRef,
    autoFocusComposer: ctx.autoFocusComposer,
    skipScroll: ctx.skipScroll,
  });
}

export function useMarkPulse(durationMs = 650): {
  readonly pulsedMark: { readonly id: string; readonly seq: number } | null;
  readonly triggerPulse: (id: string) => void;
} {
  const [pulsedMark, setPulsedMark] = useState<{
    readonly id: string;
    readonly seq: number;
  } | null>(null);
  const seqRef = useRef(0);
  const timerRef = useRef<number | null>(null);

  useEffect(
    () => (): void => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    [],
  );

  const triggerPulse = useCallback(
    (id: string): void => {
      seqRef.current += 1;
      const nextSeq = seqRef.current;
      setPulsedMark({ id, seq: nextSeq });
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        setPulsedMark((cur) => (cur?.seq === nextSeq ? null : cur));
      }, durationMs);
    },
    [durationMs],
  );

  return { pulsedMark, triggerPulse };
}

export function smoothJumpToFeedbackItem(
  kind: "note" | "thread",
  id: string,
  ctx: {
    env: StageEnv;
    sync: OverlaySyncState;
    openSeqRef: { current: number };
    onPulseMark: (id: string) => void;
  },
): void {
  const anchor =
    kind === "note"
      ? ctx.env.feedback.notes.find((item) => item.id === id)?.anchor
      : ctx.env.feedback.threads.find((item) => item.id === id)?.anchor;
  if (!anchor || anchor.kind === "page") {
    openFeedbackItem(kind, id, ctx);
    return;
  }
  ctx.env.dispatch({ type: "set_surface", next: IDLE_SURFACE });
  const { moved, container } = actions.scrollAnchorToCenter(anchor, "smooth");
  if (!moved) {
    ctx.onPulseMark(id);
    openFeedbackItem(kind, id, { ...ctx, skipScroll: true });
    return;
  }
  const jumpSeq = ctx.openSeqRef.current + 1;
  ctx.openSeqRef.current = jumpSeq;
  const scrollTarget: EventTarget = container ?? window;
  let settled = false;
  const finish = (): void => {
    if (settled) return;
    settled = true;
    window.clearTimeout(fallbackTimer);
    scrollTarget.removeEventListener("scrollend", finish);
    if (ctx.openSeqRef.current !== jumpSeq) return;
    window.dispatchEvent(new Event("resize"));
    ctx.onPulseMark(id);
    openFeedbackItem(kind, id, { ...ctx, skipScroll: true });
  };
  const fallbackTimer = window.setTimeout(finish, 340);
  scrollTarget.addEventListener("scrollend", finish, { once: true });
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

/**
 * Kept as a no-op so jump pulses render strictly inside the Shadow DOM
 * without mutating host page elements or injecting host-document styles.
 */
export function pulseTargetElement(_el: Element | null): void {
  // Handled inside Shadow DOM via PinsLayer mark-pulse
}

export function pulseAnchorElement(_anchor: Anchor | undefined): void {
  // Handled inside Shadow DOM via PinsLayer mark-pulse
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
  if (isDifferentNotificationRoute(item.href, ctx.env.artifactId)) {
    navigateToNotification(item);
    return;
  }
  const target = parseOverlayHashTarget(item.href);
  if (!target || target.kind === "find") return;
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
      kind: "cancel_pick" | "cancel_capture" | "navigate_href";
    }
  >,
  ctx: {
    onCancelPick?: () => void;
    onCancelCapture?: () => void;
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
  if (isOriginRelativeHref(action.href)) {
    navigateHostOrAssign(action.href);
  }
}

const NON_TEXT_INPUT_TYPES = new Set([
  "checkbox",
  "radio",
  "button",
  "submit",
  "reset",
  "range",
  "color",
]);

const HOST_POPUP_SELECTOR = [
  '[role="listbox"]',
  '[role="option"]',
  '[role="menu"]',
  '[role="menuitem"]',
  '[role="combobox"]',
  '[role="tree"]',
  "[data-radix-popper-content-wrapper]",
].join(", ");

function isEditableNode(el: unknown): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el instanceof HTMLInputElement) {
    return !NON_TEXT_INPUT_TYPES.has(el.type);
  }
  if (el.tagName === "TEXTAREA" || el.tagName === "SELECT") return true;
  if (el.isContentEditable) return true;
  return (
    el.closest('[contenteditable]:not([contenteditable="false"])') !== null
  );
}

export function isEditableKeyboardContext(
  event: KeyboardEvent,
  hostElement: HTMLElement,
): boolean {
  if (isEditableNode(event.composedPath()[0])) return true;
  if (isEditableNode(document.activeElement)) return true;
  return isEditableNode(hostElement.shadowRoot?.activeElement);
}

function isVisibleHostPopup(popup: Element, hostElement: HTMLElement): boolean {
  if (popup === hostElement || hostElement.contains(popup)) return false;
  if (
    popup.hasAttribute("hidden") ||
    popup.getAttribute("data-state") === "closed"
  ) {
    return false;
  }
  const rect = popup.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function isHostPopupOpen(
  event: KeyboardEvent,
  hostElement: HTMLElement,
): boolean {
  const first = event.composedPath()[0];
  if (first instanceof Element && first.closest(HOST_POPUP_SELECTOR) !== null) {
    return true;
  }
  if (
    document.activeElement?.closest(HOST_POPUP_SELECTOR) !== null &&
    document.activeElement !== null
  ) {
    return true;
  }
  const popups = document.querySelectorAll('[role="listbox"], [role="menu"]');
  return Array.from(popups).some((popup) =>
    isVisibleHostPopup(popup, hostElement),
  );
}

function isCycleAllowedSurface(surface: OverlaySurface): boolean {
  return surface.kind === "idle" || surface.kind === "popover";
}

function handleSearchModifierKey(
  event: KeyboardEvent,
  opts: {
    surface: OverlaySurface;
    hostElement: HTMLElement;
    onToggleSheet: () => void;
  },
): boolean {
  if (event.altKey || event.key.toLowerCase() !== "k") return false;
  if (!event.metaKey && !event.ctrlKey) return false;
  if (event.ctrlKey && !event.metaKey) {
    if (opts.surface.kind === "sheet") return false;
    if (isEditableKeyboardContext(event, opts.hostElement)) return false;
  }
  event.preventDefault();
  event.stopPropagation();
  opts.onToggleSheet();
  return true;
}

function handleCycleShortcut(
  event: KeyboardEvent,
  opts: {
    surface: OverlaySurface;
    onCycleUnread: (scope: UnreadJumpScope) => void;
  },
): boolean {
  const lower = event.key.toLowerCase();
  if (lower !== "u" || !isCycleAllowedSurface(opts.surface)) {
    return false;
  }
  event.preventDefault();
  event.stopPropagation();
  opts.onCycleUnread(event.shiftKey ? "target" : "global");
  return true;
}

function handleIdleSingleKeyShortcut(
  event: KeyboardEvent,
  opts: {
    surface: OverlaySurface;
    onToggleSheet: () => void;
    onToggleFolded: () => void;
    onToggleShortcuts?: () => void;
  },
): void {
  if (event.key === "?" && opts.onToggleShortcuts) {
    if (opts.surface.kind === "idle" || opts.surface.kind === "settings") {
      event.preventDefault();
      event.stopPropagation();
      opts.onToggleShortcuts();
    }
    return;
  }
  if (opts.surface.kind !== "idle") return;
  const lower = event.key.toLowerCase();
  if (lower === "h" && event.shiftKey) {
    event.preventDefault();
    event.stopPropagation();
    opts.onToggleFolded();
  } else if (event.key === "/" && !event.shiftKey) {
    event.preventDefault();
    event.stopPropagation();
    opts.onToggleSheet();
  }
}

const OVERLAY_SCROLL_PANE_SELECTOR =
  ".cw-scroll, .thread, .settings-pane, .comments-body, .outline-body, .send-body, .hm-body";

function findActiveScrollTarget(
  surface: OverlaySurface,
  hostElement: HTMLElement,
): HTMLElement | null {
  if (surface.kind === "idle") return null;
  const panes =
    hostElement.shadowRoot?.querySelectorAll<HTMLElement>(
      OVERLAY_SCROLL_PANE_SELECTOR,
    ) ?? [];
  for (const pane of panes) {
    if (pane.clientHeight > 0 && pane.scrollHeight > pane.clientHeight + 2) {
      return pane;
    }
  }
  return null;
}

function halfPageScrollDirection(event: KeyboardEvent): 1 | -1 | 0 {
  if (!event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
    return 0;
  }
  const lower = event.key.toLowerCase();
  if (lower === "d") return 1;
  if (lower === "u") return -1;
  return 0;
}

function handleHalfPageScrollShortcut(
  event: KeyboardEvent,
  opts: { surface: OverlaySurface; hostElement: HTMLElement },
): boolean {
  const dir = halfPageScrollDirection(event);
  if (dir === 0 || isEditableKeyboardContext(event, opts.hostElement)) {
    return false;
  }
  event.preventDefault();
  event.stopPropagation();
  const behavior: ScrollBehavior = window.matchMedia(
    "(prefers-reduced-motion: reduce)",
  ).matches
    ? "auto"
    : "smooth";
  const target = findActiveScrollTarget(opts.surface, opts.hostElement);
  const delta = Math.round((target?.clientHeight ?? window.innerHeight) * 0.5);
  (target ?? window).scrollBy({ top: delta * dir, behavior });
  return true;
}

export function handleOverlayShortcutKey(
  event: KeyboardEvent,
  opts: {
    surface: OverlaySurface;
    hostElement: HTMLElement;
    onToggleSheet: () => void;
    onToggleFolded: () => void;
    onToggleShortcuts?: () => void;
    onCycleUnread: (scope: UnreadJumpScope) => void;
  },
): void {
  if (event.isComposing || event.defaultPrevented) return;
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  if (
    isEditableKeyboardContext(event, opts.hostElement) ||
    isHostPopupOpen(event, opts.hostElement)
  ) {
    return;
  }
  if (handleCycleShortcut(event, opts)) return;
  handleIdleSingleKeyShortcut(event, opts);
}

export function useStagePersistDispatch(opts: {
  config: OverlayConfig;
  transport: OverlayTransport;
  dispatch: Dispatch<SurfaceAction>;
  sync: OverlaySyncState;
  readOnlyNotes: boolean;
  onError: (msg: string) => void;
}): Dispatch<SurfaceAction> {
  const ref = useRef(opts);
  useEffect(() => {
    ref.current = opts;
  });
  return useCallback((action: SurfaceAction): void => {
    const cur = ref.current;
    cur.dispatch(action);
    if (action.type !== "stage_attached") return;
    persistNoteAttachmentOnAttach(action.origin, action.attachment, {
      env: {
        artifactId: cur.config.artifactId,
        apiBase: cur.config.apiBase,
        theme: cur.sync.theme,
        feedback: cur.sync.feedback,
        transport: cur.transport,
        dispatch: cur.dispatch,
        readOnlyNotes: cur.readOnlyNotes,
      },
      sync: cur.sync,
      onError: cur.onError,
    });
  }, []);
}

export function useOverlayShortcuts(opts: {
  surface: OverlaySurface;
  hostElement: HTMLElement;
  onToggleSheet: () => void;
  onToggleFolded: () => void;
  onToggleShortcuts?: () => void;
  onCycleUnread: (scope: UnreadJumpScope) => void;
}): void {
  const ref = useRef(opts);
  useEffect(() => {
    ref.current = opts;
  });
  useEffect(() => {
    const onCapture = (event: KeyboardEvent): void => {
      if (event.isComposing) return;
      if (handleSearchModifierKey(event, ref.current)) return;
      handleHalfPageScrollShortcut(event, ref.current);
    };
    const onBubble = (event: KeyboardEvent): void => {
      handleOverlayShortcutKey(event, ref.current);
    };
    const shadow = ref.current.hostElement.shadowRoot;
    const onShadowBubble = (event: Event): void => {
      if (event instanceof KeyboardEvent) {
        handleOverlayShortcutKey(event, ref.current);
      }
    };
    document.addEventListener("keydown", onCapture, true);
    window.addEventListener("keydown", onBubble, false);
    shadow?.addEventListener("keydown", onShadowBubble, false);
    return (): void => {
      document.removeEventListener("keydown", onCapture, true);
      window.removeEventListener("keydown", onBubble, false);
      shadow?.removeEventListener("keydown", onShadowBubble, false);
    };
  }, [ref]);
}

export function handleStatusPillAction(
  action: StatusPillAction,
  ctx: {
    env: StageEnv;
    sync: OverlaySyncState;
    openSeqRef: { current: number };
    onCancelPick?: () => void;
    onCancelCapture?: () => void;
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
    case "navigate_href":
      handleModeStatusAction(action, ctx);
      return;
    default: {
      const exhaustive: never = action;
      return exhaustive;
    }
  }
}
