/**
 * Typed OverlayStore command handlers: optimistic popover submit, note-to-ask
 * conversion, draft persistence on close, stage attachment persistence,
 * hidden-tab/cross-route navigation, Escape dispatch, and status pill actions.
 */
import type { Dispatch } from "react";
import type { NotificationItem } from "@ryansaxe/pair-protocol";
import type {
  Anchor,
  Attachment,
  Note,
  OverlayConfig,
  Thread,
  ThreadMessage,
  ThreadOption,
} from "@ryansaxe/pair-protocol/overlay-types";
import { resolveAnchorRect } from "../anchors.ts";
import { cropRegionSceneForExport } from "../drawing/scene.ts";
import {
  attachStageAndUpload,
  type StageEnv,
} from "../drawing/stageSession.ts";
import type { BoxRect } from "../targeting/domTarget.ts";
import { subscribeHostMutations } from "../lib/hostObserver.ts";
import {
  isDifferentNotificationRoute,
  navigateToNotification,
} from "../lib/navigation.ts";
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
} from "../route.ts";
import { isOriginRelativeHref } from "../state/notifications.ts";
import { readDefaultCommentMode } from "../state/overlayPrefs.ts";
import type { StatusPillAction } from "../console/statusModel.ts";
import { HttpTransportError, type OverlayTransport } from "../transport.ts";
import {
  aliasItemKey,
  EMPTY_DRAFT,
  IDLE_SURFACE,
  nextOptimisticId,
  OPTIMISTIC_ID_PREFIX,
  resolveAliasedId,
  selectEscapeAction,
  SHEET_SURFACE,
  upsertAttachment,
  type OverlayStore,
  type OverlaySurface,
  type PopoverDraft,
  type PopoverSurface,
  type StageOrigin,
  type SurfaceAction,
} from "./overlayStore.ts";
import {
  extractCreatedId,
  openFeedbackSelection,
  popoverTargetIdentity,
  scrollAnchorIfOffscreen,
  scrollAnchorToCenter,
  type PopoverTarget,
} from "./reviewHelpers.ts";
import type { OverlaySyncRuntime } from "./syncEffects.ts";

export * from "./reviewHelpers.ts";

export const SAVE_ERROR_TEXT =
  "Could not save. Check connection and try again.";
export const STALE_SUBMISSION_ERROR_TEXT =
  "This round was already sent from another tab or device. Refresh to see the latest round.";

export function formatSubmissionError(err: unknown): string {
  if (err instanceof HttpTransportError && err.status === 409) {
    return err.serverError || STALE_SUBMISSION_ERROR_TEXT;
  }
  if (err instanceof Error && err.message.includes("(409)")) {
    return STALE_SUBMISSION_ERROR_TEXT;
  }
  return SAVE_ERROR_TEXT;
}

export type OverlayCommands = ReturnType<typeof createOverlayCommands>;

// ── Hidden-Tab Anchor Reveal & Draft Persistence ──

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
  return tabId && resolveAnchorRect(anchor) === null
    ? { tabId, selector }
    : null;
}

function isPageHydrating(): boolean {
  if (document.querySelector(".pair-loading-card")) return true;
  const tsxRoot = document.getElementById("__pair_tsx_root__");
  return tsxRoot !== null && tsxRoot.childElementCount === 0;
}

function waitForAnchorThenRun(
  anchor: Anchor,
  isStale: () => boolean,
  onReady: () => void,
): void {
  let done = false;
  let unsubMutations: (() => void) | null = null;
  let timerId = 0;
  let idleTimerId = 0;
  let rafId = 0;
  let revealedTab = false;

  const cleanup = (): void => {
    unsubMutations?.();
    unsubMutations = null;
    window.clearTimeout(timerId);
    window.clearTimeout(idleTimerId);
    window.cancelAnimationFrame(rafId);
  };
  const finish = (): void => {
    if (done) return;
    done = true;
    cleanup();
    if (isStale()) return;
    scrollAnchorIfOffscreen(anchor);
    window.dispatchEvent(new Event("resize"));
    onReady();
  };
  const check = (): void => {
    rafId = 0;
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
  const resetIdle = (): void => {
    window.clearTimeout(idleTimerId);
    idleTimerId = isPageHydrating() ? 0 : window.setTimeout(finish, 220);
  };
  unsubMutations = subscribeHostMutations(
    () => {
      resetIdle();
      if (!rafId) rafId = window.requestAnimationFrame(check);
    },
    { scope: "body", types: ["childList"] },
  );
  timerId = window.setTimeout(finish, 2400);
  resetIdle();
  rafId = window.requestAnimationFrame(check);
}

function patchAndPersistNote(
  note: Note,
  next: { text: string; attachments: Attachment[]; draft: boolean },
  ctx: {
    transport: OverlayTransport;
    store?: OverlayStore;
    onError?: (msg: string) => void;
  },
): void {
  ctx.store?.dispatch({ type: "opt_patch_note", noteId: note.id, patch: next });
  void ctx.transport
    .send({ type: "update_note", noteId: note.id, ...next })
    .then(() => {
      ctx.store?.dispatch({
        type: "opt_patch_note",
        noteId: note.id,
        patch: null,
        saved: { ...note, ...next },
      });
    })
    .catch(() => {
      ctx.store?.dispatch({
        type: "opt_patch_note",
        noteId: note.id,
        patch: null,
      });
      ctx.onError?.(SAVE_ERROR_TEXT);
    });
}

function saveEditedDraftNote(
  noteId: string,
  draft: { text: string; attachments: Attachment[] },
  ctx: {
    env: Pick<StageEnv, "feedback" | "transport">;
    store?: OverlayStore;
  },
): void {
  const note = ctx.env.feedback.notes.find((item) => item.id === noteId);
  if (!note || !note.draft || note.submittedIn) return;
  const sameAtts =
    draft.attachments.length === note.attachments.length &&
    draft.attachments.every((a, i) => a.id === note.attachments[i]?.id);
  if (draft.text === note.text.trim() && sameAtts) return;
  patchAndPersistNote(
    note,
    { ...draft, draft: true },
    { transport: ctx.env.transport, store: ctx.store },
  );
}

function savePopoverDraftSilently(
  popover: PopoverSurface,
  env: Pick<StageEnv, "feedback" | "transport" | "dispatch" | "readOnlyNotes">,
  store?: OverlayStore,
): void {
  if (env.readOnlyNotes) return;
  const text = popover.draft.text.trim();
  const { attachments } = popover.draft;
  if (text.length === 0 && attachments.length === 0) return;
  if (popover.selection.kind === "new" && popover.selection.mode === "note") {
    void env.transport
      .send({
        type: "create_note",
        anchor: popover.selection.anchor,
        text,
        draft: true,
        attachments,
      })
      .catch(() => undefined);
    return;
  }
  if (popover.selection.kind === "note") {
    saveEditedDraftNote(
      popover.selection.noteId,
      { text, attachments },
      { env, store },
    );
  }
}

export function closePopoverDraft(
  popover: PopoverSurface,
  env: Pick<StageEnv, "feedback" | "transport" | "dispatch" | "readOnlyNotes">,
  store?: OverlayStore,
): void {
  savePopoverDraftSilently(popover, env, store);
  env.dispatch({ type: "set_surface", next: IDLE_SURFACE });
}

export function openNewPopoverSurface(
  options: { anchor: Anchor; rect: BoxRect; mode?: "note" | "ask" },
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

// ── Optimistic Submit & Command Controller ──

function readTrimmedDraft(draft: PopoverDraft): PopoverDraft | null {
  const text = draft.text.trim();
  if (text === "" && draft.attachments.length === 0) return null;
  return { text, attachments: draft.attachments };
}

function makeOptimisticMessage(
  markdown: string,
  attachments: PopoverDraft["attachments"],
  selectedOptionId?: string,
): { msg: ThreadMessage; now: string } {
  const now = new Date().toISOString();
  return {
    now,
    msg: {
      id: nextOptimisticId("msg"),
      author: "reviewer",
      markdown,
      ...(selectedOptionId ? { selectedOptionId } : {}),
      attachments,
      delivery: { state: "waking", updatedAt: now },
      createdAt: now,
    },
  };
}

interface CommandInternals {
  readonly store: OverlayStore;
  readonly runtime: OverlaySyncRuntime;
  readonly config: OverlayConfig;
  readonly transport: OverlayTransport;
  submitting: boolean;
  openSeq: number;
}

function acquireSubmitGuard(ci: CommandInternals): boolean {
  if (ci.submitting) return false;
  ci.submitting = true;
  queueMicrotask(() => {
    ci.submitting = false;
  });
  ci.store.dispatch({ type: "patch", values: { popoverError: null } });
  return true;
}

function restorePopoverOnFailure(
  ci: CommandInternals,
  targetId: string,
  popover: PopoverSurface,
): void {
  ci.store.dispatch({
    type: "patch",
    values: { popoverError: SAVE_ERROR_TEXT },
  });
  ci.store.dispatch({
    type: "set_surface",
    onlyIfIdleOrThreadId: targetId,
    next: popover,
  });
}

function submitOptimisticNewNote(
  ci: CommandInternals,
  input: { anchor: Anchor; popover: PopoverSurface; draft: PopoverDraft },
): void {
  const now = new Date().toISOString();
  const tempId = nextOptimisticId("note");
  const optimisticNote: Note = {
    id: tempId,
    anchor: input.anchor,
    text: input.draft.text,
    draft: false,
    attachments: input.draft.attachments,
    createdAt: now,
    updatedAt: now,
  };
  ci.store.dispatch({ type: "opt_add_note", note: optimisticNote });
  ci.store.dispatch({ type: "set_surface", next: IDLE_SURFACE });
  void ci.transport
    .send({
      type: "create_note",
      anchor: input.anchor,
      text: input.draft.text,
      draft: false,
      attachments: input.draft.attachments,
    })
    .then((res) => {
      const savedId = extractCreatedId(res);
      if (savedId) aliasItemKey(tempId, savedId);
      ci.store.dispatch({
        type: "opt_resolve_note",
        tempId,
        saved: savedId ? { ...optimisticNote, id: savedId } : undefined,
      });
    })
    .catch(() => {
      ci.store.dispatch({ type: "opt_resolve_note", tempId });
      restorePopoverOnFailure(ci, tempId, {
        ...input.popover,
        draft: input.draft,
      });
    });
}

function submitOptimisticNewAsk(
  ci: CommandInternals,
  input: {
    anchor: Anchor;
    popover: PopoverSurface;
    draft: PopoverDraft;
    mountKey: string;
    onThreadCreated?: () => void;
  },
): void {
  const tempThreadId = nextOptimisticId("thread");
  const { msg, now } = makeOptimisticMessage(
    input.draft.text,
    input.draft.attachments,
  );
  const optimisticThread: Thread = {
    id: tempThreadId,
    anchor: input.anchor,
    messages: [msg],
    includeInReview: true,
    resolved: false,
    unread: false,
    createdAt: now,
    updatedAt: now,
  };
  ci.store.dispatch({ type: "opt_add_thread", thread: optimisticThread });
  ci.store.dispatch({
    type: "set_surface",
    next: {
      kind: "popover",
      selection: { kind: "thread", threadId: tempThreadId },
      draft: EMPTY_DRAFT,
      mountKey: input.mountKey,
    },
  });
  void ci.transport
    .send({
      type: "create_thread",
      anchor: input.anchor,
      markdown: input.draft.text,
      attachments: input.draft.attachments,
      includeInReview: true,
    })
    .then((res) => {
      const savedId = extractCreatedId(res, "thread");
      if (savedId) aliasItemKey(tempThreadId, savedId);
      ci.store.dispatch({
        type: "opt_resolve_thread",
        tempId: tempThreadId,
        saved: savedId ? { ...optimisticThread, id: savedId } : undefined,
      });
      if (savedId) {
        ci.store.dispatch({
          type: "remap_thread_id",
          fromId: tempThreadId,
          toId: savedId,
        });
      }
      input.onThreadCreated?.();
    })
    .catch(() => {
      ci.store.dispatch({ type: "opt_resolve_thread", tempId: tempThreadId });
      restorePopoverOnFailure(ci, tempThreadId, {
        ...input.popover,
        draft: input.draft,
        mountKey: input.mountKey,
      });
    });
}

function sendOptimisticReply(
  ci: CommandInternals,
  thread: Thread,
  payload: {
    markdown: string;
    attachments: PopoverDraft["attachments"];
    selectedOptionId?: string;
    onFail?: () => void;
  },
): void {
  if (thread.id.startsWith(OPTIMISTIC_ID_PREFIX)) return;
  const { msg } = makeOptimisticMessage(
    payload.markdown,
    payload.attachments,
    payload.selectedOptionId,
  );
  ci.store.dispatch({
    type: "opt_add_thread_message",
    threadId: thread.id,
    msg,
  });
  void ci.transport
    .send({
      type: "add_thread_message",
      threadId: thread.id,
      markdown: payload.markdown,
      ...(payload.selectedOptionId
        ? { selectedOptionId: payload.selectedOptionId }
        : {}),
      attachments: payload.attachments,
    })
    .then((res) => {
      const savedId = extractCreatedId(res, "message");
      if (savedId) aliasItemKey(msg.id, savedId);
      ci.store.dispatch({
        type: "opt_resolve_thread_message",
        threadId: thread.id,
        tempId: msg.id,
        saved: savedId ? { ...msg, id: savedId } : undefined,
      });
    })
    .catch(() => {
      ci.store.dispatch({
        type: "opt_resolve_thread_message",
        threadId: thread.id,
        tempId: msg.id,
      });
      ci.store.dispatch({
        type: "patch",
        values: { popoverError: SAVE_ERROR_TEXT },
      });
      payload.onFail?.();
    });
}

function persistNoteAttachmentOnAttach(
  ci: CommandInternals,
  args: { origin: StageOrigin; attachment: Attachment; readOnlyNotes: boolean },
): void {
  const { origin, attachment, readOnlyNotes } = args;
  if (
    origin.kind !== "popover" ||
    origin.popover.selection.kind !== "note" ||
    readOnlyNotes
  ) {
    return;
  }
  const noteId = resolveAliasedId(origin.popover.selection.noteId);
  const note = ci.store
    .getState()
    .feedback.notes.find((item) => item.id === noteId);
  if (!note || note.submittedIn) return;
  patchAndPersistNote(
    note,
    {
      text: origin.popover.draft.text.trim() || note.text,
      attachments: upsertAttachment(
        origin.popover.draft.attachments,
        attachment,
        origin.replaceAttachmentId,
      ),
      draft: note.draft,
    },
    {
      transport: ci.transport,
      store: ci.store,
      onError: (message) =>
        ci.store.dispatch({ type: "patch", values: { popoverError: message } }),
    },
  );
}

function mountItemPopover(
  ci: CommandInternals,
  args: {
    kind: "note" | "thread";
    id: string;
    autoFocusComposer?: boolean;
    highlightQuery?: string;
    skipScroll?: boolean;
  },
): void {
  const feedback = ci.store.getState().feedback;
  const next = openFeedbackSelection(args.kind, args.id, {
    notes: feedback.notes,
    threads: feedback.threads,
    transport: ci.transport,
    skipScroll: args.skipScroll,
  });
  if (!next) return;
  ci.store.dispatch({
    type: "set_surface",
    next: {
      kind: "popover",
      ...next,
      ...(args.autoFocusComposer === undefined
        ? {}
        : { autoFocusComposer: args.autoFocusComposer }),
      ...(args.highlightQuery ? { highlightQuery: args.highlightQuery } : {}),
    },
  });
}

function findFeedbackAnchor(
  ci: CommandInternals,
  kind: "note" | "thread",
  id: string,
): Anchor | undefined {
  const feedback = ci.store.getState().feedback;
  return kind === "note"
    ? feedback.notes.find((item) => item.id === id)?.anchor
    : feedback.threads.find((item) => item.id === id)?.anchor;
}

function jumpToHashFallback(
  target: { readonly kind: string; readonly id: string },
  item: NotificationItem,
): void {
  const el =
    target.kind === "element" ? document.getElementById(target.id) : null;
  if (el) el.scrollIntoView({ block: "center", behavior: "smooth" });
  else if (item.href) navigateToNotification(item);
}

function handleModePillAction(
  action: Extract<
    StatusPillAction,
    { kind: "cancel_pick" | "cancel_capture" | "navigate_href" }
  >,
  opts?: { onCancelPick?: () => void; onCancelCapture?: () => void },
): void {
  if (action.kind === "cancel_pick") opts?.onCancelPick?.();
  else if (action.kind === "cancel_capture") opts?.onCancelCapture?.();
  else if (isOriginRelativeHref(action.href)) navigateHostOrAssign(action.href);
}

export function createOverlayCommands(opts: {
  readonly store: OverlayStore;
  readonly runtime: OverlaySyncRuntime;
  readonly config: OverlayConfig;
  readonly transport: OverlayTransport;
}) {
  const ci: CommandInternals = {
    store: opts.store,
    runtime: opts.runtime,
    config: opts.config,
    transport: opts.transport,
    submitting: false,
    openSeq: 0,
  };

  const buildStageEnv = (
    readOnlyNotes: boolean,
    onSendAttached?: StageEnv["onSendAttached"],
  ): StageEnv => {
    const st = ci.store.getState();
    return {
      artifactId: ci.config.artifactId,
      apiBase: ci.config.apiBase,
      theme: st.theme,
      feedback: st.feedback,
      transport: ci.transport,
      readOnlyNotes,
      onSendAttached,
      dispatch: (action: SurfaceAction): void => {
        ci.store.dispatch(action);
        if (action.type === "stage_attached") {
          persistNoteAttachmentOnAttach(ci, {
            origin: action.origin,
            attachment: action.attachment,
            readOnlyNotes,
          });
        }
      },
    };
  };

  const openFeedbackItem = (
    kind: "note" | "thread",
    id: string,
    openOpts?: {
      autoFocusComposer?: boolean;
      highlightQuery?: string;
      skipScroll?: boolean;
    },
  ): void => {
    if (kind === "thread") ci.runtime.markThreadSeen(id);
    ci.openSeq += 1;
    const seq = ci.openSeq;
    const anchor = findFeedbackAnchor(ci, kind, id);
    if (anchor) {
      const targetRoute = resolveAnchorRoute(anchor, ci.config.artifactId);
      if (
        targetRoute &&
        !anchorMatchesRoute(
          anchor,
          currentNormalizedRoute(ci.config.artifactId),
          ci.config.artifactId,
        )
      ) {
        const href = `${buildArtifactRouteUrl(ci.config.artifactId, targetRoute)}#${kind}=${encodeURIComponent(id)}`;
        if (!tryHostNavigate(href)) {
          savePendingOpen(ci.config.artifactId, { kind, id });
          window.location.assign(href);
        }
        return;
      }
    }
    if (
      anchor &&
      anchor.kind !== "page" &&
      resolveAnchorRect(anchor) === null
    ) {
      ci.store.dispatch({ type: "set_surface", next: IDLE_SURFACE });
      const hiddenTab = findHiddenTabDetail(anchor);
      if (hiddenTab) {
        window.dispatchEvent(
          new CustomEvent("pair:reveal-anchor", { detail: hiddenTab }),
        );
      }
      waitForAnchorThenRun(
        anchor,
        () => ci.openSeq !== seq,
        () =>
          mountItemPopover(ci, {
            kind,
            id,
            autoFocusComposer: openOpts?.autoFocusComposer,
            highlightQuery: openOpts?.highlightQuery,
          }),
      );
      return;
    }
    mountItemPopover(ci, { kind, id, ...openOpts });
  };

  const smoothJumpToFeedbackItem = (
    kind: "note" | "thread",
    id: string,
    highlightQuery?: string,
  ): void => {
    const anchor = findFeedbackAnchor(ci, kind, id);
    if (!anchor || anchor.kind === "page") {
      openFeedbackItem(kind, id, { highlightQuery });
      return;
    }
    ci.store.dispatch({ type: "set_surface", next: IDLE_SURFACE });
    const { moved, container } = scrollAnchorToCenter(anchor, "smooth");
    if (!moved) {
      openFeedbackItem(kind, id, { highlightQuery, skipScroll: true });
      return;
    }
    const jumpSeq = ci.openSeq + 1;
    ci.openSeq = jumpSeq;
    const scrollTarget: EventTarget = container ?? window;
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      window.clearTimeout(fallbackTimer);
      scrollTarget.removeEventListener("scrollend", finish);
      if (ci.openSeq !== jumpSeq) return;
      window.dispatchEvent(new Event("resize"));
      openFeedbackItem(kind, id, { highlightQuery, skipScroll: true });
    };
    const fallbackTimer = window.setTimeout(finish, 340);
    scrollTarget.addEventListener("scrollend", finish, { once: true });
  };

  const closePopover = (
    popover: PopoverSurface,
    readOnlyNotes: boolean,
  ): void => {
    closePopoverDraft(popover, buildStageEnv(readOnlyNotes), ci.store);
  };

  const submitPopover = (args: {
    target: PopoverTarget;
    popover: PopoverSurface;
    readOnlyNotes: boolean;
  }): void => {
    const { target, popover, readOnlyNotes } = args;
    const draft = readTrimmedDraft(popover.draft);
    if (!draft || !acquireSubmitGuard(ci)) return;
    if (target.kind === "new") {
      if (target.mode === "note" && !readOnlyNotes) {
        submitOptimisticNewNote(ci, { anchor: target.anchor, popover, draft });
      } else {
        submitOptimisticNewAsk(ci, {
          anchor: target.anchor,
          popover,
          draft,
          mountKey: popover.mountKey ?? popoverTargetIdentity(target),
        });
      }
      return;
    }
    if (target.kind === "note") {
      if (readOnlyNotes) return;
      ci.store.dispatch({
        type: "opt_patch_note",
        noteId: target.note.id,
        patch: draft,
      });
      ci.store.dispatch({ type: "set_surface", next: IDLE_SURFACE });
      void ci.transport
        .send({
          type: "update_note",
          noteId: target.note.id,
          text: draft.text,
          draft: false,
          attachments: draft.attachments,
        })
        .then(() =>
          ci.store.dispatch({
            type: "opt_patch_note",
            noteId: target.note.id,
            patch: null,
          }),
        )
        .catch(() => {
          ci.store.dispatch({
            type: "opt_patch_note",
            noteId: target.note.id,
            patch: null,
          });
          restorePopoverOnFailure(ci, target.note.id, { ...popover, draft });
        });
      return;
    }
    if (target.thread.id.startsWith(OPTIMISTIC_ID_PREFIX)) return;
    ci.store.dispatch({ type: "popover_edit", edit: { kind: "clear_draft" } });
    sendOptimisticReply(ci, target.thread, {
      markdown: draft.text,
      attachments: draft.attachments,
      onFail: () =>
        ci.store.dispatch({
          type: "popover_edit",
          edit: { kind: "restore_draft", draft },
        }),
    });
  };

  const convertNoteToAsk = (args: {
    note: Note;
    popover: PopoverSurface;
    readOnlyNotes: boolean;
  }): void => {
    const { note, popover, readOnlyNotes } = args;
    if (note.submittedIn || readOnlyNotes) return;
    const draft = readTrimmedDraft(popover.draft);
    if (!draft || !acquireSubmitGuard(ci)) return;
    submitOptimisticNewAsk(ci, {
      anchor: note.anchor,
      popover,
      draft,
      mountKey:
        popover.mountKey ??
        popoverTargetIdentity({ kind: "note", note, number: 1 }),
      onThreadCreated: () => {
        const resolvedId = resolveAliasedId(note.id);
        if (!resolvedId.startsWith(OPTIMISTIC_ID_PREFIX)) {
          ci.runtime.deleteNote(resolvedId, true);
        }
      },
    });
  };

  const submitThreadOption = (thread: Thread, option: ThreadOption): void => {
    if (thread.id.startsWith(OPTIMISTIC_ID_PREFIX) || !acquireSubmitGuard(ci)) {
      return;
    }
    sendOptimisticReply(ci, thread, {
      markdown: option.label,
      selectedOptionId: option.id,
      attachments: [],
    });
  };

  const openReviewSheet = (): void => {
    ci.store.dispatch({ type: "patch", values: { sheetError: null } });
    ci.runtime.markSheetOpened();
    ci.store.dispatch({ type: "set_surface", next: SHEET_SURFACE });
  };

  const jumpOnCurrentPage = (
    item: NotificationItem,
    autoFocusComposer?: boolean,
  ): void => {
    if (isDifferentNotificationRoute(item.href, ci.config.artifactId)) {
      navigateToNotification(item);
      return;
    }
    const target = parseOverlayHashTarget(item.href);
    if (!target || target.kind === "find") return;
    const fb = ci.store.getState().feedback;
    if (target.kind !== "note" && fb.threads.some((t) => t.id === target.id)) {
      openFeedbackItem("thread", target.id, { autoFocusComposer });
      return;
    }
    if (target.kind === "thread") {
      ci.store.dispatch({
        type: "set_surface",
        next: {
          kind: "sheet",
          initialTab: "updates",
          initialThreadId: target.id,
        },
      });
      return;
    }
    if (fb.notes.some((n) => n.id === target.id)) {
      openFeedbackItem("note", target.id, { autoFocusComposer });
      return;
    }
    jumpToHashFallback(target, item);
  };

  const handleEscape = (readOnlyNotes: boolean): boolean => {
    const surface: OverlaySurface = ci.store.getState().surface;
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
          ? cropRegionSceneForExport(esc.stage.scene)
          : esc.stage.scene;
      attachStageAndUpload(
        esc.stage,
        exportScene,
        buildStageEnv(readOnlyNotes),
      );
    } else if (esc.kind === "close_popover") {
      closePopover(esc.popover, readOnlyNotes);
    } else {
      if (esc.kind === "close_host_modal") esc.modal.spec.onClose?.();
      ci.store.dispatch({ type: "dismiss_escape" });
    }
    return true;
  };

  const handleStatusPillAction = (
    action: StatusPillAction,
    actionOpts?: { onCancelPick?: () => void; onCancelCapture?: () => void },
  ): void => {
    switch (action.kind) {
      case "open_thread":
        ci.runtime.dismissStatus();
        openFeedbackItem("thread", action.threadId);
        return;
      case "open_sheet":
        ci.runtime.dismissStatus();
        ci.runtime.markSheetOpened();
        ci.store.dispatch({ type: "set_surface", next: SHEET_SURFACE });
        return;
      case "reload_revision":
        reloadLatestRevision();
        return;
      case "host_action":
        action.onAction();
        return;
      case "undo_delete":
        ci.runtime.cancelPendingDelete(action.noteId);
        return;
      case "cancel_pick":
      case "cancel_capture":
      case "navigate_href":
        handleModePillAction(action, actionOpts);
        return;
    }
  };

  return {
    isSubmitting: () => ci.submitting,
    buildStageEnv,
    closePopover,
    submitPopover,
    convertNoteToAsk,
    submitThreadOption,
    openFeedbackItem,
    smoothJumpToFeedbackItem,
    openReviewSheet,
    jumpOnCurrentPage,
    handleEscape,
    handleStatusPillAction,
  };
}
