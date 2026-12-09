import { isOriginRelativeHref } from "@pair/protocol";
import type {
  Anchor,
  FeedbackItem,
  NotificationItem,
  Thread,
} from "@pair/protocol";
import { findAnchorTarget, isAnchorOffscreen } from "./anchors.ts";
import { showJumpPulse } from "./interactions.ts";
import { cycleUnreadNotification, formatOfflineHandoff } from "./state.ts";
import type { OverlayAction, OverlayState } from "./state.ts";
import type { OverlayTransport } from "./transport.ts";

export interface ControllerContext {
  readonly doc: Document;
  readonly rootLayer: HTMLElement;
  readonly transport: OverlayTransport;
  readonly getState: () => OverlayState;
  readonly dispatch: (action: OverlayAction) => void;
  readonly showToast: (message: string) => void;
}

export interface OverlayController {
  readonly recomputeOffscreenThreads: () => void;
  readonly refreshNotifications: () => Promise<void>;
  readonly refreshThreads: () => Promise<void>;
  readonly runSearch: (
    query: string,
    namespace: string | null,
  ) => Promise<void>;
  readonly jumpToThreadAnchor: (thread: Thread) => void;
  readonly openNotificationItem: (item: NotificationItem) => void;
  readonly jumpUnread: (direction: "next" | "prev") => void;
  readonly copyHandoff: () => void;
  readonly submitComposer: () => Promise<void>;
  readonly uploadFiles: (files: readonly File[]) => Promise<void>;
  readonly submitSend: () => Promise<void>;
}

function generateClientId(prefix: string): string {
  const rand =
    typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID().slice(0, 10)
      : Math.random().toString(36).slice(2, 12);
  return `${prefix}-${rand}`;
}

function navigateOriginRelative(href: string): void {
  if (!isOriginRelativeHref(href)) return;
  if (typeof globalThis.location !== "undefined") {
    globalThis.location.assign(href);
  }
}

function resolveComposerAnchor(state: OverlayState): Anchor {
  return (
    state.composer.anchor ??
    state.pendingDrawing?.anchor ?? {
      type: "page",
      route: globalThis.location?.pathname,
    }
  );
}

async function submitAskThread(
  ctx: ControllerContext,
  text: string,
  anchor: Anchor,
): Promise<void> {
  const state = ctx.getState();
  try {
    const thread = await ctx.transport.createThread(state.targetId, {
      revision: state.revision,
      anchor,
      text: text || "Annotated screenshot",
    });
    ctx.dispatch({ type: "upsert-thread", thread });
    ctx.dispatch({ type: "set-composer-text", text: "" });
    ctx.dispatch({ type: "set-pending-drawing", drawing: null });
    ctx.dispatch({ type: "set-bell-tab", tab: "threads" });
    ctx.dispatch({ type: "set-active-thread", id: thread.id });
    ctx.dispatch({ type: "set-modal", modal: "bell" });
    ctx.showToast("Question posted to thread.");
  } catch {
    ctx.showToast("Could not post thread while offline.");
  }
}

function saveDraftNote(
  ctx: ControllerContext,
  text: string,
  anchor: Anchor,
): void {
  const hasDrawing = ctx.getState().pendingDrawing !== null;
  const draft: FeedbackItem = {
    id: generateClientId("draft"),
    kind: hasDrawing ? "drawing" : "note",
    text: text || "Annotated drawing",
    anchor,
  };
  ctx.dispatch({ type: "add-draft", draft });
  ctx.dispatch({ type: "set-composer-text", text: "" });
  ctx.dispatch({ type: "set-pending-drawing", drawing: null });
  ctx.dispatch({ type: "set-modal", modal: "none" });
  ctx.showToast("Saved as draft on Send.");
}

export function createOverlayController(
  ctx: ControllerContext,
): OverlayController {
  const recomputeOffscreenThreads = (): void => {
    const offIds = ctx
      .getState()
      .threads.filter((t) => isAnchorOffscreen(ctx.doc, t.anchor))
      .map((t) => t.id);
    ctx.dispatch({ type: "set-offscreen-threads", ids: offIds });
  };

  const refreshNotifications = async (): Promise<void> => {
    const state = ctx.getState();
    ctx.dispatch({ type: "set-loading", patch: { notifications: true } });
    try {
      const res = await ctx.transport.listNotifications({
        targetId: state.targetId,
        namespace: state.namespace,
      });
      ctx.dispatch({ type: "set-notifications", notifications: res.items });
    } catch {
      // Offline or standalone page without hub.
    } finally {
      ctx.dispatch({ type: "set-loading", patch: { notifications: false } });
    }
  };

  const refreshThreads = async (): Promise<void> => {
    const state = ctx.getState();
    ctx.dispatch({ type: "set-loading", patch: { threads: true } });
    try {
      const threads = await ctx.transport.listThreads(state.targetId);
      ctx.dispatch({ type: "set-threads", threads });
      recomputeOffscreenThreads();
    } catch {
      // Offline or standalone page without hub.
    } finally {
      ctx.dispatch({ type: "set-loading", patch: { threads: false } });
    }
  };

  const runSearch = async (
    query: string,
    namespace: string | null,
  ): Promise<void> => {
    ctx.dispatch({ type: "set-loading", patch: { search: true } });
    try {
      const hits = await ctx.transport.search({
        q: query,
        namespace: namespace ?? undefined,
      });
      ctx.dispatch({ type: "set-search-hits", hits });
    } catch {
      ctx.dispatch({ type: "set-search-hits", hits: [] });
    } finally {
      ctx.dispatch({ type: "set-loading", patch: { search: false } });
    }
  };

  const jumpToThreadAnchor = (thread: Thread): void => {
    const target = findAnchorTarget(ctx.doc, thread.anchor);
    if (target) {
      showJumpPulse({ doc: ctx.doc, layer: ctx.rootLayer, target });
      return;
    }
    ctx.showToast("Anchor is currently off-screen or hidden.");
  };

  const openNotificationItem = (item: NotificationItem): void => {
    const state = ctx.getState();
    ctx.dispatch({ type: "mark-notification-read", id: item.id });
    ctx.dispatch({ type: "set-active-notification", id: item.id });
    ctx.transport.markNotificationRead(item.id).catch(() => {});

    if (item.targetId !== state.targetId) {
      ctx.dispatch({ type: "set-modal", modal: "none" });
      navigateOriginRelative(item.href);
      return;
    }

    const fragment = item.href.includes("#")
      ? item.href.split("#")[1]
      : undefined;
    const matchedThread = fragment
      ? state.threads.find((t) => t.id === fragment)
      : undefined;
    if (matchedThread) {
      jumpToThreadAnchor(matchedThread);
      ctx.dispatch({ type: "set-bell-tab", tab: "threads" });
      ctx.dispatch({ type: "set-active-thread", id: matchedThread.id });
      ctx.dispatch({ type: "set-modal", modal: "bell" });
      return;
    }
    ctx.showToast(item.title);
  };

  const jumpUnread = (direction: "next" | "prev"): void => {
    const state = ctx.getState();
    const next = cycleUnreadNotification(
      state.notifications,
      state.activeNotificationId,
      {
        direction,
        currentTargetId: state.targetId,
        focusMute: state.focusMute,
      },
    );
    if (!next) {
      ctx.showToast("No unread notifications.");
      return;
    }
    openNotificationItem(next);
  };

  const copyHandoff = (): void => {
    const snippet = formatOfflineHandoff(ctx.getState());
    if (typeof globalThis.navigator?.clipboard?.writeText === "function") {
      globalThis.navigator.clipboard.writeText(snippet).catch(() => {});
    }
    ctx.dispatch({ type: "set-handoff-copied", copied: true });
    ctx.dispatch({ type: "set-modal", modal: "handoff" });
  };

  const submitComposer = async (): Promise<void> => {
    const state = ctx.getState();
    const text = state.composer.text.trim();
    if (text.length === 0 && !state.pendingDrawing) return;
    const anchor = resolveComposerAnchor(state);
    if (state.composer.mode === "ask") {
      await submitAskThread(ctx, text, anchor);
      return;
    }
    saveDraftNote(ctx, text, anchor);
  };

  const uploadFiles = async (files: readonly File[]): Promise<void> => {
    const targetId = ctx.getState().targetId;
    ctx.dispatch({
      type: "set-loading",
      patch: { uploading: true, uploadProgress: 0 },
    });
    try {
      for (const file of files) {
        const uploaded = await ctx.transport.uploadFile({
          targetId,
          file,
          filename: file.name,
          mimeType: file.type,
          onProgress: (percent) => {
            ctx.dispatch({
              type: "set-loading",
              patch: { uploadProgress: percent },
            });
          },
        });
        ctx.dispatch({
          type: "add-attachment",
          attachment: uploaded.attachment,
        });
      }
      ctx.showToast(`Attached ${files.length} file(s).`);
    } catch {
      ctx.showToast("File upload failed.");
    } finally {
      ctx.dispatch({
        type: "set-loading",
        patch: { uploading: false, uploadProgress: 0 },
      });
    }
  };

  const submitSend = async (): Promise<void> => {
    const state = ctx.getState();
    if (state.liveness !== "live" || state.loading.sending) return;
    ctx.dispatch({ type: "set-loading", patch: { sending: true } });
    try {
      await ctx.transport.submitFeedback(state.targetId, {
        revision: state.revision,
        phase: state.phase,
        intent: state.selectedIntent,
        summary: state.sendSummary.trim() || undefined,
        everythingElseLooksGood: state.everythingElseLooksGood,
        items: state.drafts,
        attachments: state.attachments,
      });
      ctx.dispatch({ type: "clear-drafts" });
      ctx.dispatch({ type: "set-modal", modal: "none" });
      ctx.showToast("Feedback sent.");
    } catch {
      ctx.showToast("Failed to send feedback.");
    } finally {
      ctx.dispatch({ type: "set-loading", patch: { sending: false } });
    }
  };

  return {
    recomputeOffscreenThreads,
    refreshNotifications,
    refreshThreads,
    runSearch,
    jumpToThreadAnchor,
    openNotificationItem,
    jumpUnread,
    copyHandoff,
    submitComposer,
    uploadFiles,
    submitSend,
  };
}
