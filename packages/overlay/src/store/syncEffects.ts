import type {
  FeedbackState,
  OverlayConfig,
  OverlayOutlineConfig,
  OverlayOutlinePage,
  OverlayRevisionEntry,
  Thread,
  Attachment,
  DeliveryReceipt,
  InputDescriptor,
} from "@ryansaxe/pair-protocol/overlay-types";
import { onBeforeUnload, onVisibilityChange } from "../hub/hubConnection.ts";
import { createSingleTimer } from "../hooks/useDomPrimitives.ts";
import { readPositiveInt, readString, toRecord } from "../lib/decode.ts";
import {
  anchorMatchesRoute,
  canonicalizeRevisionHref,
  stripRevisionQuery,
  isExplicitPreviewUrl,
} from "../route.ts";
import {
  beginWakeSync,
  completeWakeSync,
  recordWakeSyncAttempt,
  setLiveClockConnected,
} from "../state/liveClock.ts";
import { resolveHubBase } from "../state/notifications.ts";
import {
  readStorageJson,
  writeStorageJson,
  writeStorageString,
} from "../state/storeUtils.ts";
import { subscribeDocumentTheme } from "@ryansaxe/pair-protocol/page-theme";
import { SENT_TOAST_DURATION_MS } from "../console/statusModel.ts";
import {
  installArtifactBridge,
  type OverlayTransport,
  type WakeRetryRequest,
} from "../transport.ts";
import { getHubDataClient } from "../workbench/hubDataClient.ts";
import {
  createIncomingFeedback,
  createNamedTimers,
  isDocumentVisible,
  createPendingDeletes,
} from "./incomingFeedback.ts";
import type { OverlayStore } from "./overlayStore.ts";

export { shouldSendThreadReadAck } from "./optimisticFeedback.ts";

export const revisionHref = (
  entry: OverlayRevisionEntry,
  latestRevision: number,
): string =>
  canonicalizeRevisionHref(entry.href, {
    revision: entry.revision,
    isLatest: entry.revision === latestRevision,
  });

export interface PastRevisionConsoleInfo {
  readonly currentRevision: number;
  readonly latestRevision: number;
  readonly latestHref: string;
  readonly prevHref: string | null;
  readonly nextHref: string | null;
}

export function shouldShowOutlineTrigger(
  config: OverlayConfig,
  liveOutline: OverlayOutlineConfig | undefined = config.outline,
): boolean {
  return config.hostOwnsNavigation !== true && Boolean(liveOutline);
}

export function buildPastRevisionConsoleInfo(
  outline: OverlayOutlineConfig | undefined,
): PastRevisionConsoleInfo | null {
  if (!outline || outline.currentRevision >= outline.latestRevision) {
    return null;
  }
  const latestHref = stripRevisionQuery(outline.latestHref);
  const page = outline.pages.find((p) => p.current) ?? outline.pages[0];
  const asc = (page?.revisions ?? []).toSorted(
    (a, b) => a.revision - b.revision,
  );
  const idx = asc.findIndex((r) => r.revision === outline.currentRevision);
  const toHref = (i: number): string | null => {
    const entry = asc[i];
    return entry ? revisionHref(entry, outline.latestRevision) : null;
  };
  return {
    currentRevision: outline.currentRevision,
    latestRevision: outline.latestRevision,
    latestHref,
    prevHref: idx > 0 ? toHref(idx - 1) : null,
    nextHref:
      (idx >= 0 ? toHref(idx + 1) : null) ??
      (outline.currentRevision + 1 === outline.latestRevision
        ? latestHref
        : null),
  };
}

const OUTLINE_SEEN_PREFIX = "pair-overlay:outline-seen:";

function readOutlineSeenRevisions(
  outlineId: string,
): Readonly<Record<string, number>> {
  const raw = outlineId
    ? toRecord(readStorageJson("local", `${OUTLINE_SEEN_PREFIX}${outlineId}`))
    : null;
  if (!raw) return {};
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === "number" && Number.isFinite(v) && v > 0) {
      out[k] = Math.floor(v);
    }
  }
  return out;
}

export function markOutlinePageSeen(
  outline: OverlayOutlineConfig | undefined,
): void {
  const current = outline?.pages.find((p) => p.current);
  if (!outline || !current) return;
  const viewedRev = Math.max(
    1,
    current.currentRevision || outline.currentRevision,
  );
  const seen = readOutlineSeenRevisions(outline.id);
  if ((seen[current.id] ?? 0) >= viewedRev) return;
  writeStorageJson("local", `${OUTLINE_SEEN_PREFIX}${outline.id}`, {
    ...seen,
    [current.id]: viewedRev,
  });
}

export function isOutlinePageNew(
  page: OverlayOutlinePage,
  seen: Readonly<Record<string, number>>,
): boolean {
  if (page.current === true) return false;
  const seenRev = seen[page.id];
  return seenRev === undefined || page.latestRevision > seenRev;
}

export function resolveOutlineBadgeState(
  outline: OverlayOutlineConfig | undefined,
): {
  readonly seen: Readonly<Record<string, number>>;
  readonly badgeCount: number;
} {
  if (!outline) return { seen: {}, badgeCount: 0 };
  const seen = readOutlineSeenRevisions(outline.id);
  const badgeCount =
    outline.pages.length <= 1
      ? 0
      : outline.pages.filter((page) => isOutlinePageNew(page, seen)).length;
  return { seen, badgeCount };
}

function threadTargetsPage(
  thread: Thread,
  page: OverlayOutlinePage,
  outlineId: string,
): boolean {
  if (thread.anchor.pageId) return thread.anchor.pageId === page.id;
  return Boolean(
    thread.anchor.route &&
    anchorMatchesRoute(thread.anchor, page.href, outlineId),
  );
}

export function countUnreadRepliesForPage(opts: {
  readonly page: OverlayOutlinePage;
  readonly outlineId: string;
  readonly threads: readonly Thread[];
  readonly unreadThreadIds: ReadonlySet<string>;
}): number {
  let localCount = 0;
  for (const thread of opts.threads) {
    if (
      !thread.resolved &&
      opts.unreadThreadIds.has(thread.id) &&
      thread.messages.at(-1)?.author === "agent" &&
      threadTargetsPage(thread, opts.page, opts.outlineId)
    ) {
      localCount += 1;
    }
  }
  const serverCount = readPositiveInt(toRecord(opts.page)?.unreadCount);
  return Math.max(localCount, serverCount ?? 0);
}

export function buildOutlineExportHref(
  outline: OverlayOutlineConfig,
  hubBase: string,
): string {
  const activePage = outline.pages.find((p) => p.current) ?? outline.pages[0];
  const explicitId = activePage
    ? readString(toRecord(activePage) ?? {}, "artifactId")
    : undefined;
  const exportId =
    explicitId ||
    (outline.kind === "collection" && activePage
      ? `${outline.id}--${activePage.id}`
      : outline.id);
  return `${hubBase.replace(/\/+$/, "")}/__pair/api/artifacts/${encodeURIComponent(exportId)}/export?rev=${outline.currentRevision}`;
}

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

const WAKE_RETRY_BACKOFF_MS = [250, 500, 1000, 2000] as const;

function createWakeResync(opts: {
  readonly artifactId: string;
  readonly hubBase: string;
  readonly transport: OverlayTransport;
  readonly applyFeedback: (raw: FeedbackState) => void;
}) {
  const { artifactId, hubBase, transport, applyFeedback } = opts;
  const retryTimer = createSingleTimer();
  let disposed = false;
  let hidden = !isDocumentVisible();
  let cycleId = 0;
  let inFlightCycleId = 0;
  let feedbackSynced = true;
  let inboxSynced = true;
  let attempt = 0;

  const scheduleRetry = (id: number): void => {
    const idx = Math.min(attempt, WAKE_RETRY_BACKOFF_MS.length - 1);
    const delayMs = WAKE_RETRY_BACKOFF_MS[idx] ?? 2000;
    attempt += 1;
    recordWakeSyncAttempt(attempt);
    retryTimer.start(() => {
      if (!disposed && !hidden && cycleId === id) void runAttempt(id);
    }, delayMs);
  };

  const syncFeedback = async (): Promise<boolean> => {
    if (feedbackSynced) return true;
    try {
      const raw = await transport.fetchFeedback();
      if (!disposed) applyFeedback(raw);
      return true;
    } catch {
      return false;
    }
  };

  const syncInbox = async (): Promise<boolean> => {
    if (inboxSynced) return true;
    const client = getHubDataClient(hubBase);
    return client.hasActiveInbox(artifactId)
      ? client.syncInboxNow(artifactId)
      : true;
  };

  const finishAttempt = (id: number, fbOk: boolean, inboxOk: boolean): void => {
    if (disposed || cycleId !== id) return;
    feedbackSynced = fbOk;
    inboxSynced = inboxOk;
    if (feedbackSynced && inboxSynced) completeWakeSync();
    else if (!hidden) scheduleRetry(id);
  };

  const runAttempt = async (id: number): Promise<void> => {
    if (disposed || hidden || cycleId !== id || inFlightCycleId === id) return;
    inFlightCycleId = id;
    try {
      const [fbOk, inboxOk] = await Promise.all([syncFeedback(), syncInbox()]);
      finishAttempt(id, fbOk, inboxOk);
    } finally {
      if (inFlightCycleId === id) inFlightCycleId = 0;
    }
  };

  return {
    trigger: (): void => {
      if (disposed) return;
      beginWakeSync();
      if (inFlightCycleId === cycleId && (!feedbackSynced || !inboxSynced)) {
        return;
      }
      retryTimer.clear();
      cycleId += 1;
      feedbackSynced = false;
      inboxSynced = false;
      attempt = 0;
      if (!hidden) void runAttempt(cycleId);
    },
    setHidden: (nextHidden: boolean, waking: boolean): void => {
      hidden = nextHidden;
      if (hidden) {
        retryTimer.clear();
        return;
      }
      if (
        !waking &&
        (!feedbackSynced || !inboxSynced) &&
        inFlightCycleId !== cycleId
      ) {
        retryTimer.clear();
        void runAttempt(cycleId);
      }
    },
    dispose: (): void => {
      disposed = true;
      retryTimer.clear();
    },
  };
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

  const publishInputs = (): void => {
    window.dispatchEvent(
      new CustomEvent("__pair_inputs__", {
        detail: store.getState().rawFeedback.inputs,
      }),
    );
  };

  const onStoreChange = (): (() => void) => {
    let prevInputs = store.getState().rawFeedback.inputs;
    return (): void => {
      const nextInputs = store.getState().rawFeedback.inputs;
      if (nextInputs === prevInputs) return;
      prevInputs = nextInputs;
      publishInputs();
    };
  };

  const start = (): (() => void) => {
    const wakeResync = createWakeResync({
      artifactId: config.artifactId,
      hubBase: resolveHubBase(config),
      transport,
      applyFeedback: (raw) => incoming.apply(raw),
    });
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
    store.patch({ docVisible: isDocumentVisible() });
    const unsubVisibility = onVisibilityChange(({ visible, waking }) => {
      store.patch({ docVisible: visible });
      wakeResync.setHidden(!visible, waking);
      if (!visible) return;
      const openId = store.getState().effectiveOpenThreadId;
      if (openId && incoming.isThreadUnread(openId)) markThreadSeen(openId);
    });
    const unsubBeforeUnload = onBeforeUnload(deletes.flushOnUnload);
    const unsubTheme = subscribeDocumentTheme((theme) =>
      store.patch({ theme }),
    );
    const unsubTransport = transport.subscribe(incoming.handleEvent, {
      onConnectionChange: (connectionState) => {
        store.patch({ connectionState });
        setLiveClockConnected(connectionState === "connected");
      },
      onWake: () => wakeResync.trigger(),
    });
    return (): void => {
      wakeResync.dispose();
      unsubVisibility();
      unsubBeforeUnload();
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
