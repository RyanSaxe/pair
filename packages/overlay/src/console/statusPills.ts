/**
 * One builder per console status: live runs, connection and notices, persistent
 * states, and replies. `statusModel.ts` decides which of them is shown.
 */
import type {
  ConnectionState,
  FeedbackState,
} from "@ryansaxe/pair-protocol/overlay-types";
import type { HostStatusMessage } from "../hostBridge.ts";
import { computeItemNumbers } from "../lib/itemNumbers.ts";
import {
  computeUnreadThreadIds,
  threadLatestAgentReplyKey,
} from "../state/notifications.ts";
import {
  latestAwaitingReply,
  pendingTargetKey,
  type PendingTarget,
} from "./pendingDelivery.ts";
import {
  DONE_PILL_DRAIN_MS,
  RUN_FALLBACK_STEP,
  deriveDoneWave,
  elapsedSinceFirstStart,
  formatHarness,
  groupRunsForDrawer,
  isWaitingForYouStatus,
  type CalmElapsed,
  type CalmRunSummary,
} from "./statusRuns.ts";
import {
  SENT_TOAST_DURATION_MS,
  UNDO_DELETE_DURATION_MS,
  type StatusPillAction,
  type StatusPillInput,
  type StatusPillModel,
  type StatusPillTone,
} from "./statusTypes.ts";

export interface UnreadReplySummary {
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

export const isOffline = (liveness: StatusPillInput["liveness"]): boolean =>
  liveness === "offline" || liveness === "archived";

/** Drops a dismissible notice the reviewer has already dismissed. */
const unlessDismissed = (
  input: StatusPillInput,
  pill: StatusPillModel & { readonly dismissKey: string },
): StatusPillModel | null =>
  input.dismissedStates?.has(pill.dismissKey) ? null : pill;

export function findUnreadReply(
  input: StatusPillInput,
): UnreadReplySummary | null {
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
    const many = running.length > 1;
    return calmPill(
      "accent",
      many ? `${running.length} agents working` : "Working",
      {
        mobile: many ? `${running.length} working` : undefined,
        elapsed: elapsedSinceFirstStart(running, nowMs),
        busy: true,
        runs,
      },
    );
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

export function selectLivePill(
  { feedback, nowMs = Date.now() }: StatusPillInput,
  failure: PendingTarget | null,
  unread: UnreadReplySummary | null,
): StatusPillModel | null {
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
export const selectBlockingPill = (
  input: StatusPillInput,
): StatusPillModel | null =>
  CONNECTION_PILLS[input.connectionState] ??
  (input.sending ? SENDING_PILL : null);

export const selectSentPill = (
  input: StatusPillInput,
): StatusPillModel | null =>
  input.banner?.kind === "feedback_sent" ? FEEDBACK_SENT_PILL : null;

export function selectNoticePill(
  input: StatusPillInput,
): StatusPillModel | null {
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

export function selectRevisionPill(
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

export const selectHostPill = (
  { hostStatus }: StatusPillInput,
  kind: "activity" | "event",
): StatusPillModel | null =>
  hostStatus && (hostStatus.kind ?? "event") === kind
    ? formatHostPill(hostStatus)
    : null;

export function selectHostStatePill(
  input: StatusPillInput,
): StatusPillModel | null {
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

export function selectFailurePill(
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

export function selectOfflinePill(
  input: StatusPillInput,
): StatusPillModel | null {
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

export function selectWaitingPill(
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

export function selectBannerPill(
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

export function selectUnreadCue(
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
