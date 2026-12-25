/**
 * Overlay runtime: owns the server subscription, the artifact page bridge,
 * status clocks, and every feedback mutation the store does not make itself.
 */
import { subscribeDocumentTheme } from "@ryansaxe/pair-protocol/page-theme";
import type {
  Attachment,
  DeliveryReceipt,
  InputDescriptor,
  OverlayConfig,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  nextCalmClockDelayMs,
  SENT_TOAST_DURATION_MS,
} from "../console/statusModel.ts";
import { isExplicitPreviewUrl } from "../route.ts";
import { writeStorageString } from "../state/storage.ts";
import {
  installArtifactBridge,
  type OverlayTransport,
  type WakeRetryRequest,
} from "../transport.ts";
import {
  createIncomingFeedback,
  createNamedTimers,
  isDocumentVisible,
} from "./incomingFeedback.ts";
import type { OverlayStore } from "./overlayStore.ts";
import { createPendingDeletes } from "./pendingDeletes.ts";

export { shouldSendThreadReadAck } from "./readAck.ts";

const ACTION_ERROR_MS = 5000;
const SENDING_PILL_DELAY_MS = 400;

export type OverlaySyncRuntime = ReturnType<typeof createOverlaySyncRuntime>;

const isNothingToSubmitError = (err: unknown): boolean =>
  err instanceof Error &&
  err.message.includes("(400)") &&
  /nothing new to submit|already submitted/i.test(err.message);

function sameInputDescriptor(
  a: InputDescriptor | undefined,
  b: InputDescriptor,
): boolean {
  if (!a || a.label !== b.label || a.emptyText !== b.emptyText) return false;
  const aOptions = Object.entries(a.options ?? {});
  return (
    aOptions.length === Object.keys(b.options ?? {}).length &&
    aOptions.every(([key, value]) => b.options?.[key] === value)
  );
}

export function createOverlaySyncRuntime(opts: {
  readonly store: OverlayStore;
  readonly config: OverlayConfig;
  readonly transport: OverlayTransport;
}) {
  const { store, config, transport } = opts;
  let sendInFlight = false;
  let live = {
    loadedRevision: config.revision,
    onAnnotate: (_selector: string, _label: string): void => undefined,
  };
  const timers = createNamedTimers();

  const reportError = (message: string): void => {
    store.patch({ actionError: message });
    timers.set("error", ACTION_ERROR_MS, () =>
      store.patch({ actionError: null }),
    );
  };
  const deletes = createPendingDeletes({
    store,
    config,
    transport,
    reportError,
  });
  const incoming = createIncomingFeedback({
    store,
    config,
    transport,
    timers,
    deletes,
    loadedRevision: () => live.loadedRevision,
  });

  const markThreadSeen = (threadId: string): void => {
    if (!isExplicitPreviewUrl()) incoming.markThreadSeen(threadId);
  };

  const setSummary = (value: string): void => {
    store.patch({ summary: value });
    writeStorageString(
      "session",
      `pair-mcp:summary:${config.artifactId}`,
      value || null,
    );
  };

  const patchThreadFlag = (args: {
    readonly threadId: string;
    readonly field: "resolved" | "includeInReview";
    readonly value: boolean;
    readonly manualInclude?: boolean;
  }): void => {
    const { threadId, field, value } = args;
    store.dispatch({ type: "patch_thread_flag", ...args });
    void transport
      .send({ type: "update_thread", threadId, [field]: value })
      .catch(() => {
        store.dispatch({ type: "patch_thread_flag", ...args, value: !value });
        reportError("Could not update thread. Check connection.");
      });
  };

  const sendReview = async (
    summary: string,
    extras: { readonly intent?: string; readonly attachments: Attachment[] },
  ): Promise<"sent" | "nothing_new" | "busy"> => {
    if (sendInFlight) return "busy";
    sendInFlight = true;
    timers.clear("reply");
    store.dispatch({ type: "set_banner", banner: null });
    store.patch({ sending: true });
    timers.set("sendingPill", SENDING_PILL_DELAY_MS, () =>
      store.patch({ showSendingPill: true }),
    );
    try {
      await deletes.flush();
      const noteIds = store
        .getState()
        .rawFeedback.notes.filter((n) => !n.submittedIn && !n.draft)
        .map((n) => n.id);
      await transport.send({
        type: "create_submission",
        summary,
        noteIds,
        ...(extras.intent ? { intent: extras.intent } : {}),
        ...(extras.attachments.length > 0
          ? { attachments: extras.attachments }
          : {}),
      });
      setSummary("");
      store.dispatch({
        type: "set_banner",
        banner: { kind: "feedback_sent" },
      });
      timers.set("sent", SENT_TOAST_DURATION_MS, () =>
        store.dispatch({
          type: "set_banner",
          banner: null,
          onlyIfKind: "feedback_sent",
        }),
      );
      return "sent";
    } catch (err: unknown) {
      if (!isNothingToSubmitError(err)) throw err;
      // A failed refetch is fine: the next SSE snapshot resyncs.
      await transport
        .fetchFeedback()
        .then((raw) => incoming.apply(raw))
        .catch(() => undefined);
      return "nothing_new";
    } finally {
      sendInFlight = false;
      timers.clear("sendingPill");
      store.patch({ sending: false, showSendingPill: false });
    }
  };

  const retryWake = async (
    req: WakeRetryRequest,
  ): Promise<DeliveryReceipt | undefined> => {
    try {
      const receipt = await transport.retryWake(req);
      if (!req.artifactId || req.artifactId === config.artifactId) {
        store.dispatch({ type: "apply_delivery", target: req, receipt });
      }
      store.dispatch({ type: "bump_signal", target: "inbox" });
      return receipt;
    } catch {
      reportError("Couldn't reach agent. Check connection.");
      return undefined;
    }
  };

  /** Ticks when a status line changes with age, such as "stale" runs. */
  const scheduleCalmClock = (): void => {
    const { feedback, calmNowMs } = store.getState();
    const now = Date.now();
    const delayMs = nextCalmClockDelayMs(feedback, now);
    const isBehind = now - calmNowMs > 500;
    timers.clear("calm");
    if (delayMs === null && !isBehind) return;
    timers.set("calm", isBehind ? 0 : Math.max(50, (delayMs ?? 0) + 50), () =>
      store.patch({ calmNowMs: Date.now() }),
    );
  };

  const publishInputs = (): void => {
    window.dispatchEvent(
      new CustomEvent("__pair_inputs__", {
        detail: store.getState().rawFeedback.inputs,
      }),
    );
  };

  const onStoreChange = (): (() => void) => {
    let prev = store.getState();
    return (): void => {
      const next = store.getState();
      const { feedback, calmNowMs, rawFeedback } = prev;
      prev = next;
      if (next.rawFeedback.inputs !== rawFeedback.inputs) publishInputs();
      if (next.feedback !== feedback || next.calmNowMs !== calmNowMs) {
        scheduleCalmClock();
      }
    };
  };

  const onVisibility = (): void => {
    const docVisible = isDocumentVisible();
    store.patch({ docVisible });
    const openId = store.getState().effectiveOpenThreadId;
    if (docVisible && openId && incoming.isThreadUnread(openId)) {
      markThreadSeen(openId);
    }
  };

  const start = (): (() => void) => {
    const listeners = new AbortController();
    const { signal } = listeners;
    installArtifactBridge({
      transport,
      getInputs: () => store.getState().rawFeedback.inputs,
      registerInput: (key, meta) => {
        if (sameInputDescriptor(store.getState().inputMeta.get(key), meta)) {
          return false;
        }
        store.dispatch({ type: "set_input_meta", key, meta });
        return true;
      },
      getInputMeta: (key) => store.getState().inputMeta.get(key),
      onAnnotate: (selector, label) => live.onAnnotate(selector, label),
    });
    publishInputs();
    const unsubStore = store.subscribe(onStoreChange());
    scheduleCalmClock();
    onVisibility();
    document.addEventListener("visibilitychange", onVisibility, { signal });
    window.addEventListener("beforeunload", deletes.flushOnUnload, { signal });
    const unsubTheme = subscribeDocumentTheme((theme) =>
      store.patch({ theme }),
    );
    const unsubTransport = transport.subscribe(incoming.handleEvent, {
      onConnectionChange: (connectionState) => store.patch({ connectionState }),
      onReconnect: () => {
        if (signal.aborted) return;
        store.dispatch({ type: "bump_signal", target: "inbox" });
        void transport
          .fetchFeedback()
          .then((raw) => {
            if (!signal.aborted) incoming.apply(raw);
          })
          .catch(() => undefined);
      },
    });
    return (): void => {
      listeners.abort();
      unsubStore();
      unsubTheme();
      unsubTransport();
      deletes.dispose();
      timers.dispose();
    };
  };

  return {
    start,
    updateLiveContext: (next: typeof live): void => {
      live = next;
    },
    setSummary,
    dismissStatus: (): void =>
      store.dispatch({ type: "set_banner", banner: null }),
    dismissWake: (key: string): void =>
      store.dispatch({ type: "dismiss_wake", key }),
    markThreadSeen,
    markSheetOpened: incoming.markSheetOpened,
    deleteNote: deletes.deleteNote,
    cancelPendingDelete: deletes.cancel,
    resolveThread: (threadId: string, resolved: boolean): void =>
      patchThreadFlag({ threadId, field: "resolved", value: resolved }),
    toggleReaction: (
      threadId: string,
      messageId: string,
      emoji: string,
    ): void => {
      void transport
        .send({
          type: "update_thread",
          threadId,
          toggleReaction: { messageId, emoji },
        })
        .catch(() =>
          reportError("Could not update reaction. Check connection."),
        );
    },
    toggleThreadInclude: (
      threadId: string,
      includeInReview: boolean,
      manualInclude?: boolean,
    ): void =>
      patchThreadFlag({
        threadId,
        field: "includeInReview",
        value: includeInReview,
        manualInclude,
      }),
    reportError,
    sendReview,
    retryWake,
  };
}
