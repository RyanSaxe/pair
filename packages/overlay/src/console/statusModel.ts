import type {
  ConnectionState,
  FeedbackState,
} from "@ryansaxe/pair-protocol/overlay-types";
import type { HostStatusMessage } from "../hostBridge.ts";
import { computeItemNumbers } from "../lib/dom.ts";
import { readLiveClock } from "../state/liveClock.ts";
import {
  computeUnreadThreadIds,
  threadLatestAgentReplyKey,
} from "../state/notifications.ts";
import {
  latestAwaitingReply,
  pendingTargetKey,
  type PendingTarget,
  collectPendingTargets,
  latestDeliveryFailure,
  DONE_PILL_DRAIN_MS,
  RUN_FALLBACK_STEP,
  deriveDoneWave,
  elapsedSinceFirstStart,
  formatHarness,
  groupRunsForDrawer,
  isWaitingForYouStatus,
  type CalmElapsed,
  type CalmRunSummary,
  SENT_TOAST_DURATION_MS,
  UNDO_DELETE_DURATION_MS,
  type StatusPillAction,
  type StatusPillInput,
  type StatusPillModel,
  type StatusPillTone,
} from "./statusTypes.ts";

export { latestWakeFailure } from "./statusTypes.ts";
export { nextCalmClockDelayMs } from "./statusTypes.ts";
export {
  SENT_TOAST_DURATION_MS,
  UNDO_DELETE_DURATION_MS,
  type StatusBanner,
  type StatusPillAction,
  type StatusPillModel,
  type UndoDeleteToast,
} from "./statusTypes.ts";

interface UnreadReplySummary {
  threadId: string;
  number: number;
  count: number;
  latestKey: string;
}

const openThread = (threadId: string): StatusPillAction => ({
  kind: "open_thread",
  threadId,
});

const readItemNumber = (feedback: FeedbackState, id: string) =>
  computeItemNumbers(feedback.notes, feedback.threads, feedback.artifactId).get(
    id,
  );

const isOffline = (liveness: StatusPillInput["liveness"]): boolean =>
  liveness === "offline" || liveness === "archived";

/** Drops a dismissible notice the reviewer has already dismissed. */
const unlessDismissed = (
  input: StatusPillInput,
  pill: StatusPillModel & { readonly dismissKey: string },
): StatusPillModel | null =>
  input.dismissedStates?.has(pill.dismissKey) ? null : pill;

function findUnreadReply(input: StatusPillInput): UnreadReplySummary | null {
  const { feedback } = input;
  const unreadIds = computeUnreadThreadIds(
    feedback,
    input.seenThreadReplyKeys ?? {},
    input.openThreadId,
  );
  const latest = feedback.threads
    .filter(
      (t) =>
        unreadIds.has(t.id) &&
        !t.resolved &&
        t.messages.at(-1)?.author === "agent" &&
        t.messages.some((m) => m.author === "reviewer"),
    )
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  if (!latest) return null;
  return {
    threadId: latest.id,
    number: readItemNumber(feedback, latest.id) ?? 1,
    count: unreadIds.size,
    latestKey: threadLatestAgentReplyKey(latest) ?? latest.updatedAt,
  };
}

const repliedShelf = (unread: UnreadReplySummary | null) =>
  unread
    ? {
        secondaryLabel: `#${unread.number} replied ↗`,
        secondaryAction: openThread(unread.threadId),
      }
    : {};

const formatReplyCueText = (num: number, count: number): string =>
  `Thread #${num} replied${count > 1 ? ` (${count} unread)` : ""}`;

// ── Live runs ──

function calmPill(
  tone: StatusPillTone,
  label: string,
  opts: Pick<StatusPillModel, "busy" | "drainDurationMs" | "runs"> & {
    readonly mobile?: string;
    readonly elapsed?: CalmElapsed;
  } = {},
): StatusPillModel {
  const { mobile = label, elapsed, ...rest } = opts;
  const pill = { tone, ...rest, drawerEnabled: Boolean(rest.runs) };
  if (!elapsed) return { ...pill, text: label, shortText: mobile };
  return {
    ...pill,
    text: `${label} · ${elapsed.text}`,
    shortText: elapsed.isJustNow ? mobile : `${mobile} · ${elapsed.text}`,
    calmLabel: label,
    elapsedText: elapsed.text,
    elapsedIsJustNow: elapsed.isJustNow,
  };
}

function formatStoppedText(errorRuns: readonly CalmRunSummary[]): string {
  const detail = errorRuns.length === 1 ? errorRuns[0]?.currentStep.trim() : "";
  return detail && detail !== RUN_FALLBACK_STEP.error
    ? `Agent stopped · ${detail}`
    : "Agent stopped";
}

function pickNonFallback(text: string | undefined, fallback: string): string {
  const trimmed = text?.trim() ?? "";
  return trimmed && trimmed !== fallback ? trimmed : "";
}

function resolveRunningLabels(running: readonly CalmRunSummary[]): {
  readonly label: string;
  readonly mobile?: string;
} {
  if (running.length > 1) {
    return {
      label: `${running.length} active runs`,
      mobile: `${running.length} active`,
    };
  }
  const solo = running[0];
  const step = pickNonFallback(solo?.currentStep, RUN_FALLBACK_STEP.running);
  const runLabel = pickNonFallback(solo?.label, "Agent");
  return {
    label: step || runLabel || "Working",
    mobile: runLabel || "Working",
  };
}

function buildLiveRunPill(
  feedback: FeedbackState,
  nowMs: number,
): StatusPillModel | null {
  if (isWaitingForYouStatus(feedback)) {
    return calmPill("warn", "Waiting for you", { mobile: "Waiting" });
  }
  const runs = groupRunsForDrawer(feedback, nowMs);
  const running = runs.filter((r) => r.state === "running");
  if (running.length > 0) {
    const copy = resolveRunningLabels(running);
    return calmPill("accent", copy.label, {
      mobile: copy.mobile,
      elapsed: elapsedSinceFirstStart(running, nowMs),
      busy: true,
      runs,
    });
  }
  const errors = runs.filter((r) => r.state === "error");
  if (errors.length > 0) {
    return calmPill("danger", formatStoppedText(errors), { runs });
  }
  const done = deriveDoneWave(runs, nowMs);
  if (!done) return null;
  return calmPill("ok", "Done", {
    elapsed: done.elapsed,
    drainDurationMs: DONE_PILL_DRAIN_MS,
    runs: done.wave,
  });
}

/** A failed wake is newer than anything the agent last reported. */
function isStatusSuperseded(
  feedback: FeedbackState,
  failure: PendingTarget | null,
): boolean {
  if (!failure) return false;
  const reportedSince = Object.values(feedback.runs ?? {}).some(
    (run) => run.state === "running" || run.updatedAt >= failure.timestamp,
  );
  if (reportedSince) return false;
  const st = feedback.status;
  return (
    !st?.text ||
    st.text === "Waiting for agent…" ||
    st.updatedAt < failure.timestamp
  );
}

function selectLivePill(
  input: StatusPillInput,
  failure: PendingTarget | null,
  unread: UnreadReplySummary | null,
): StatusPillModel | null {
  if (isOffline(input.liveness)) return null;
  const { feedback, nowMs = readLiveClock().nowMs } = input;
  if (isStatusSuperseded(feedback, failure)) return null;
  const pill = buildLiveRunPill(feedback, nowMs);
  if (!pill) return null;
  const { status } = feedback;
  const runningOnUnread =
    status?.state === "running" && unread?.threadId === status.targetId;
  return { ...pill, ...repliedShelf(runningOnUnread ? null : unread) };
}

// ── Connection, notices, & persistent states ──

const CONNECTION_PILLS: Partial<Record<ConnectionState, StatusPillModel>> = {
  offline: { tone: "warn", text: "Disconnected · Reconnecting…", busy: true },
  reconnecting: { tone: "warn", text: "Reconnecting…", busy: true },
};
const SENDING_PILL: StatusPillModel = {
  tone: "accent",
  text: "Sending…",
  busy: true,
};
const FEEDBACK_SENT_PILL: StatusPillModel = {
  tone: "ok",
  text: "Sent to agent",
  shortText: "Sent",
  bypassSuppress: true,
  drainDurationMs: SENT_TOAST_DURATION_MS,
};

/** A lost connection or a send in flight hides everything else. */
const selectBlockingPill = (input: StatusPillInput): StatusPillModel | null =>
  CONNECTION_PILLS[input.connectionState] ??
  (input.sending ? SENDING_PILL : null);

const selectSentPill = (input: StatusPillInput): StatusPillModel | null =>
  input.banner?.kind === "feedback_sent" ? FEEDBACK_SENT_PILL : null;

function selectNoticePill(input: StatusPillInput): StatusPillModel | null {
  if (input.errorMessage) return { tone: "warn", text: input.errorMessage };
  if (!input.undoDelete) return null;
  return {
    tone: "neutral",
    text: `Note ${input.undoDelete.noteNumber} deleted`,
    actionLabel: "Undo",
    action: { kind: "undo_delete", noteId: input.undoDelete.noteId },
    drainDurationMs: UNDO_DELETE_DURATION_MS,
  };
}

function selectRevisionPill(
  input: StatusPillInput,
  unread: UnreadReplySummary | null,
): StatusPillModel | null {
  const { banner, loadedRevision, revision } = input;
  const announced = banner?.kind === "revision_ready" ? banner.revision : null;
  const latest =
    loadedRevision !== undefined && (revision ?? 0) > loadedRevision
      ? revision
      : announced;
  if (input.readOnlyNotes || !latest || latest <= (loadedRevision ?? 0)) {
    return null;
  }
  const text = `Updated to v${latest}`;
  return unlessDismissed(input, {
    tone: "ok",
    text,
    actionLabel: "Reload",
    actionTone: "ok",
    action: { kind: "reload_revision" },
    dismissKey: `state:revision_ready:${text}`,
    ...repliedShelf(unread),
  });
}

function formatHostPill(msg: HostStatusMessage): StatusPillModel {
  const { tone = "neutral", actionLabel, onAction } = msg;
  return {
    tone,
    text: msg.text,
    busy: msg.kind === "activity",
    ...(msg.bypassSuppress ? { bypassSuppress: true } : {}),
    ...(actionLabel && onAction
      ? {
          actionLabel,
          actionTone: tone === "warn" || tone === "danger" ? undefined : tone,
          action: { kind: "host_action", onAction },
        }
      : {}),
  };
}

const selectHostPill = (
  { hostStatus }: StatusPillInput,
  kind: "activity" | "event",
): StatusPillModel | null =>
  hostStatus && (hostStatus.kind ?? "event") === kind
    ? formatHostPill(hostStatus)
    : null;

function selectHostStatePill(input: StatusPillInput): StatusPillModel | null {
  const msg = input.hostStatus;
  if (msg?.kind !== "state") return null;
  const pill = formatHostPill(msg);
  return msg.bypassSuppress
    ? pill
    : unlessDismissed(input, {
        ...pill,
        dismissKey: `state:host:${msg.key ?? ""}:${msg.text}`,
      });
}

function selectFailurePill(
  input: StatusPillInput,
  failure: PendingTarget | null,
): StatusPillModel | null {
  if (!failure?.receipt) return null;
  const { kind, receipt, retryTarget } = failure;
  if (kind === "thread" && retryTarget.targetId === input.openThreadId) {
    return null;
  }
  return unlessDismissed(input, {
    tone: "warn",
    text:
      receipt.state === "wake_unavailable"
        ? "Saved · Agent not connected"
        : "Saved · Couldn't reach agent",
    copyText: receipt.fallbackPrompt,
    copyLabel: "Copy prompt",
    retryTarget,
    dismissKey: pendingTargetKey(failure),
  });
}

function selectOfflinePill(input: StatusPillInput): StatusPillModel | null {
  if (!isOffline(input.liveness)) return null;
  const text = "No live agent · notes stay as drafts";
  return unlessDismissed(input, {
    tone: "danger",
    text,
    shortText: "No live agent",
    copyText: input.handoffText || undefined,
    copyLabel: "Copy for agent",
    copyFallback: true,
    drawerEnabled: true,
    drawerOfflineHandoff: true,
    dismissKey: `state:offline:${input.liveness}:${text}`,
  });
}

// ── Replies & waiting on the agent ──

function selectWaitingPill(
  input: StatusPillInput,
  pending: readonly PendingTarget[],
): StatusPillModel | null {
  const latest = latestAwaitingReply(pending);
  if (!latest) return null;
  const harness = latest.receipt?.harness;
  const sentTo = harness ? `Sent to ${formatHarness(harness)}` : null;
  const pill = { tone: "accent", busy: true } as const;
  if (latest.kind === "submission") {
    const shortText = "Waiting on agent · Review";
    const text = sentTo ? `${sentTo} · Waiting for reply…` : shortText;
    return { ...pill, text, shortText };
  }
  const threadId = latest.retryTarget.targetId;
  const num = readItemNumber(input.feedback, threadId);
  const shortText = `Waiting on agent${num === undefined ? "" : ` · #${num}`}`;
  return {
    ...pill,
    text: sentTo ? `${sentTo} · Waiting on #${num ?? "thread"}` : shortText,
    shortText,
    ...(input.openThreadId === threadId
      ? {}
      : {
          actionLabel: "Open ↗",
          actionTone: "accent",
          action: openThread(threadId),
        }),
  };
}

function isReplySeen(threadId: string, input: StatusPillInput): boolean {
  if (input.openThreadId === threadId) return true;
  const thread = input.feedback.threads.find((t) => t.id === threadId);
  if (!thread?.unread) return true;
  const seenKey = input.seenThreadReplyKeys?.[threadId];
  return Boolean(seenKey) && seenKey === threadLatestAgentReplyKey(thread);
}

function selectBannerPill(
  input: StatusPillInput,
  unread: UnreadReplySummary | null,
): StatusPillModel | null {
  const { banner } = input;
  if (banner?.kind === "submission_reply") {
    return { tone: "ok", text: banner.summary, action: { kind: "open_sheet" } };
  }
  if (banner?.kind !== "thread_reply" || isReplySeen(banner.threadId, input)) {
    return null;
  }
  return {
    tone: "accent",
    text: formatReplyCueText(banner.threadNumber, unread?.count ?? 1),
    actionLabel: `Jump to #${banner.threadNumber} ↗`,
    actionTone: "accent",
    action: openThread(banner.threadId),
  };
}

function selectUnreadCue(
  input: StatusPillInput,
  unread: UnreadReplySummary | null,
): StatusPillModel | null {
  if (!unread) return null;
  return unlessDismissed(input, {
    tone: "accent",
    text: formatReplyCueText(unread.number, unread.count),
    actionLabel: "Open ↗",
    actionTone: "accent",
    action: openThread(unread.threadId),
    dismissKey: `unread:${unread.threadId}:${unread.latestKey}`,
  });
}

/** First item is the primary pill, and the rest become its shelves. */
function stackPills(
  items: readonly (StatusPillModel | null)[],
): StatusPillModel | null {
  const [primary, ...shelves] = items.filter((item) => item !== null);
  if (!primary || shelves.length === 0) return primary ?? null;
  const bypassSuppress = [primary, ...shelves].some((s) => s.bypassSuppress);
  return { ...primary, ...(bypassSuppress ? { bypassSuppress } : {}), shelves };
}

export function buildIdleStatusPill(
  feedback: FeedbackState,
  liveness?: "live" | "offline" | "archived",
  nowMs: number = readLiveClock().nowMs,
): StatusPillModel | null {
  if (isOffline(liveness)) return null;
  const recentDone = groupRunsForDrawer(feedback, nowMs)
    .filter((run) => run.state === "done")
    .slice(0, 6);
  return {
    tone: "neutral",
    text: "No active runs",
    idle: true,
    ...(recentDone.length > 0 ? { runs: recentDone, drawerEnabled: true } : {}),
  };
}

/** With nothing live or new: a failed wake, the wait for a reply, or the rest. */
function selectRestingPill(
  input: StatusPillInput,
  failure: PendingTarget | null,
  ctx: {
    readonly pending: readonly PendingTarget[];
    readonly unread: UnreadReplySummary | null;
    readonly failurePill: StatusPillModel | null;
    readonly standing: StatusPillModel | null;
  },
): StatusPillModel | null {
  const canWait =
    !ctx.failurePill &&
    !isOffline(input.liveness) &&
    failure?.receipt?.state !== "wake_unavailable";
  return (
    (canWait ? selectWaitingPill(input, ctx.pending) : null) ??
    ctx.standing ??
    selectUnreadCue(input, ctx.unread)
  );
}

const primaryShowsSent = (pill: StatusPillModel): boolean =>
  pill.calmLabel === "Sent to agent" ||
  pill.text === "Sent to agent" ||
  pill.text.startsWith("Sent to agent ·");

function selectPriorityPill(
  input: StatusPillInput,
  ctx: {
    readonly live: StatusPillModel | null;
    readonly notice: StatusPillModel | null;
    readonly revision: StatusPillModel | null;
    readonly sent: StatusPillModel | null;
    readonly failurePill: StatusPillModel | null;
    readonly hostState: StatusPillModel | null;
  },
): StatusPillModel | null {
  const { live, notice, revision, sent, failurePill, hostState } = ctx;
  const offline = selectOfflinePill(input);
  if (offline) {
    return notice ?? stackPills([offline, revision, failurePill, hostState]);
  }
  if (live?.busy) {
    const sentShelf = primaryShowsSent(live) ? null : sent;
    return stackPills([
      live,
      failurePill,
      hostState,
      revision,
      notice,
      sentShelf,
    ]);
  }
  return notice;
}

export function selectStatusPill(
  input: StatusPillInput,
): StatusPillModel | null {
  const blocking = selectBlockingPill(input);
  if (blocking) return blocking;

  const pending = collectPendingTargets(input.feedback);
  const failure = latestDeliveryFailure(pending);
  const unread = findUnreadReply(input);
  const live = selectLivePill(input, failure, unread);
  const notice = selectNoticePill(input);
  const revision = selectRevisionPill(input, unread);
  const sent = selectSentPill(input);
  const failurePill = selectFailurePill(input, failure);
  const hostState = selectHostStatePill(input);
  const priority = selectPriorityPill(input, {
    live,
    notice,
    revision,
    sent,
    failurePill,
    hostState,
  });
  if (priority) return priority;
  const stopped = live?.tone === "danger" ? live : null;
  const standing = stackPills([stopped, revision, failurePill, hostState]);
  if (stopped || revision) return standing;
  const candidates = [
    selectBannerPill(input, unread),
    sent,
    live,
    selectHostPill(input, "activity"),
    selectHostPill(input, "event"),
    selectRestingPill(input, failure, {
      pending,
      unread,
      failurePill,
      standing,
    }),
  ];
  return candidates.find((pill) => pill !== null) ?? null;
}
