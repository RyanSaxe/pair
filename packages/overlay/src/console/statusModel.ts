/**
 * Pure status pill priority selector, calm run summarizer, elapsed clock
 * scheduling, unread reply tracking, and wake failure lookup.
 */
import type {
  ConnectionState,
  DeliveryReceipt,
  FeedbackState,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";
import type { HostStatusMessage } from "../hostBridge.ts";
import { computeItemNumbers } from "../lib/dom.ts";
import {
  computeUnreadThreadIds,
  threadLatestAgentReplyKey,
} from "../state/notifications.ts";
import type { WakeRetryRequest } from "../transport.ts";
import {
  DONE_PILL_DRAIN_MS,
  RUN_FALLBACK_STEP,
  deriveDoneWave,
  extremaTimestamp,
  extractThreadIdFromRunId,
  formatCalmElapsed,
  formatHarness,
  groupRunsForDrawer,
  isWaitingForYouStatus,
  nextCalmClockDelayMs,
  parseTs,
  type CalmElapsed,
  type CalmRunSummary,
} from "./statusRuns.ts";

export {
  extractThreadIdFromRunId,
  groupRunsForDrawer,
  nextCalmClockDelayMs,
  parseTs,
  type CalmElapsed,
  type CalmRunSummary,
};

export type StatusPillTone = "warn" | "accent" | "ok" | "neutral" | "danger";

export type StatusPillAction =
  | { kind: "open_thread"; threadId: string }
  | { kind: "open_sheet" }
  | { kind: "reload_revision" }
  | { kind: "undo_delete"; noteId: string }
  | { kind: "cancel_pick" }
  | { kind: "cancel_capture" }
  | { kind: "navigate_href"; href: string }
  | { kind: "host_action"; onAction: () => void };

export const UNDO_DELETE_DURATION_MS = 3500;
export const SENT_TOAST_DURATION_MS = 3000;

const CONNECTION_PILLS: Partial<Record<ConnectionState, StatusPillModel>> = {
  offline: { tone: "warn", text: "Disconnected · Reconnecting…", busy: true },
  reconnecting: { tone: "warn", text: "Reconnecting…", busy: true },
};

export interface StatusShelfItem {
  readonly tone: StatusPillTone;
  readonly text: string;
  readonly shortText?: string;
  readonly busy?: boolean;
  readonly copyText?: string;
  readonly copyLabel?: string;
  readonly copyFallback?: boolean;
  readonly retryTarget?: WakeRetryRequest;
  readonly actionLabel?: string;
  readonly actionTone?: "accent" | "ok" | "neutral";
  readonly action?: StatusPillAction;
  readonly dismissKey?: string;
  readonly bypassSuppress?: boolean;
  readonly drainDurationMs?: number;
}

export interface StatusPillModel extends StatusShelfItem {
  calmLabel?: string;
  elapsedText?: string;
  elapsedIsJustNow?: boolean;
  runs?: readonly CalmRunSummary[];
  drawerEnabled?: boolean;
  drawerOfflineHandoff?: boolean;
  idle?: boolean;
  secondaryLabel?: string;
  secondaryAction?: StatusPillAction;
  shelves?: readonly StatusShelfItem[];
}

export type StatusBanner =
  | { kind: "thread_reply"; threadId: string; threadNumber: number }
  | { kind: "revision_ready"; revision: number }
  | { kind: "submission_reply"; summary: string }
  | { kind: "feedback_sent" };

export interface UndoDeleteToast {
  noteId: string;
  noteNumber: number;
}

export interface WakeFailureSummary {
  key: string;
  receipt: DeliveryReceipt;
  retryTarget: WakeRetryRequest;
}

interface StatusPillInput {
  connectionState: ConnectionState;
  sending: boolean;
  feedback: FeedbackState;
  openThreadId?: string | null;
  seenThreadReplyKeys?: Readonly<Record<string, string>>;
  revision?: number;
  loadedRevision?: number;
  errorMessage?: string | null;
  banner?: StatusBanner | null;
  undoDelete?: UndoDeleteToast | null;
  dismissedStates?: ReadonlySet<string>;
  liveness?: "live" | "offline" | "archived";
  readOnlyNotes?: boolean;
  handoffText?: string;
  hostStatus?: HostStatusMessage | null;
  nowMs?: number;
}

interface PendingTarget {
  kind: "submission" | "thread";
  timestamp: string;
  receipt?: DeliveryReceipt;
  retryTarget: WakeRetryRequest;
}

interface UnreadReplySummary {
  threadId: string;
  number: number;
  count: number;
  latestKey: string;
}

// ── Pending targets, wake failure, & status pill selection ──

function toPendingThreadTarget(thread: Thread): PendingTarget | null {
  if (thread.resolved) return null;
  const last = thread.messages.at(-1);
  if (last?.author !== "reviewer" || thread.acknowledgedMessageId === last.id) {
    return null;
  }
  return {
    kind: "thread",
    timestamp: last.delivery?.updatedAt ?? last.createdAt,
    receipt: last.delivery,
    retryTarget: {
      targetKind: "thread",
      targetId: thread.id,
      messageId: last.id,
    },
  };
}

function collectPendingTargets(feedback: FeedbackState): PendingTarget[] {
  const targets: PendingTarget[] = [];
  const pendingSub = feedback.submissions.findLast((s) => !s.reply);
  if (pendingSub) {
    targets.push({
      kind: "submission",
      timestamp: pendingSub.delivery?.updatedAt ?? pendingSub.createdAt,
      receipt: pendingSub.delivery,
      retryTarget: { targetKind: "submission", targetId: pendingSub.id },
    });
  }
  for (const thread of feedback.threads) {
    const target = toPendingThreadTarget(thread);
    if (target) targets.push(target);
  }
  return targets;
}

function pickLatest(targets: readonly PendingTarget[]): PendingTarget | null {
  let latest: PendingTarget | null = null;
  for (const item of targets) {
    if (!latest || item.timestamp >= latest.timestamp) latest = item;
  }
  return latest;
}

const latestDeliveryFailure = (targets: readonly PendingTarget[]) =>
  pickLatest(
    targets.filter(
      (t) =>
        t.receipt?.state === "wake_unavailable" ||
        t.receipt?.state === "wake_failed",
    ),
  );

export function latestWakeFailure(
  feedback: FeedbackState,
): WakeFailureSummary | null {
  const failure = latestDeliveryFailure(collectPendingTargets(feedback));
  if (!failure?.receipt) return null;
  return {
    key: `${failure.kind}:${failure.retryTarget.targetId}:${failure.timestamp}`,
    receipt: failure.receipt,
    retryTarget: failure.retryTarget,
  };
}

function listUnreadReplies(input: StatusPillInput): UnreadReplySummary | null {
  const unreadIds = computeUnreadThreadIds(
    input.feedback,
    input.seenThreadReplyKeys ?? {},
    input.openThreadId,
  );
  if (unreadIds.size === 0) return null;
  const first = input.feedback.threads
    .filter(
      (t) =>
        unreadIds.has(t.id) &&
        !t.resolved &&
        t.unread &&
        t.messages.at(-1)?.author === "agent" &&
        t.messages.some((m) => m.author === "reviewer"),
    )
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  if (!first) return null;
  const numbers = computeItemNumbers(
    input.feedback.notes,
    input.feedback.threads,
    input.feedback.artifactId,
  );
  return {
    threadId: first.id,
    number: numbers.get(first.id) ?? 1,
    count: unreadIds.size,
    latestKey: threadLatestAgentReplyKey(first) ?? first.updatedAt,
  };
}

function formatCalmPill(
  tone: StatusPillTone,
  label: string,
  opts: {
    mobile?: string;
    elapsed?: CalmElapsed;
    busy?: boolean;
    drainDurationMs?: number;
    runs?: readonly CalmRunSummary[];
  },
): StatusPillModel {
  const mobile = opts.mobile ?? label;
  const { elapsed } = opts;
  const pill: StatusPillModel = {
    tone,
    text: elapsed ? `${label} · ${elapsed.text}` : label,
    shortText:
      elapsed && !elapsed.isJustNow ? `${mobile} · ${elapsed.text}` : mobile,
    busy: Boolean(opts.busy),
    drainDurationMs: opts.drainDurationMs,
    runs: opts.runs?.length ? opts.runs : undefined,
    drawerEnabled: Boolean(opts.runs?.length),
  };
  if (elapsed) {
    pill.calmLabel = label;
    pill.elapsedText = elapsed.text;
    pill.elapsedIsJustNow = elapsed.isJustNow;
  }
  return pill;
}

function isStatusSuperseded(
  feedback: FeedbackState,
  latestFailure: PendingTarget | null,
): boolean {
  if (!latestFailure) return false;
  if (
    Object.values(feedback.runs ?? {}).some(
      (run) =>
        run.state === "running" || run.updatedAt >= latestFailure.timestamp,
    )
  ) {
    return false;
  }
  const st = feedback.status;
  return (
    !st?.text ||
    st.text === "Waiting for agent…" ||
    st.updatedAt < latestFailure.timestamp
  );
}

function buildErrorRunPill(
  runs: readonly CalmRunSummary[],
): StatusPillModel | null {
  const errorRuns = runs.filter((r) => r.state === "error");
  if (errorRuns.length === 0) return null;
  const detail =
    errorRuns.length === 1 ? errorRuns[0]?.currentStep.trim() : undefined;
  const text =
    detail && detail !== RUN_FALLBACK_STEP.error
      ? `Agent stopped · ${detail}`
      : "Agent stopped";
  return formatCalmPill("danger", text, { mobile: text, runs });
}

function buildLiveRunPill(
  feedback: FeedbackState,
  nowMs: number,
): StatusPillModel | null {
  if (isWaitingForYouStatus(feedback)) {
    return formatCalmPill("warn", "Waiting for you", { mobile: "Waiting" });
  }
  const runs = groupRunsForDrawer(feedback, nowMs);
  if (runs.length === 0) return null;
  const running = runs.filter((r) => r.state === "running");
  if (running.length > 1) {
    const startMs = extremaTimestamp(running, "startedAt", "min");
    return formatCalmPill("accent", `${running.length} agents working`, {
      mobile: `${running.length} working`,
      elapsed: formatCalmElapsed(
        startMs === null ? 0 : Math.max(0, nowMs - startMs),
      ),
      busy: true,
      runs,
    });
  }
  if (running.length === 1) {
    return formatCalmPill("accent", "Working", {
      elapsed: running[0]?.elapsed ?? formatCalmElapsed(0),
      busy: true,
      runs,
    });
  }
  const errorPill = buildErrorRunPill(runs);
  if (errorPill) return errorPill;
  const done = deriveDoneWave(runs, nowMs);
  return done
    ? formatCalmPill("ok", "Done", {
        elapsed: done.elapsed,
        drainDurationMs: DONE_PILL_DRAIN_MS,
        runs: done.wave,
      })
    : null;
}

function selectLiveStatusPill(
  feedback: FeedbackState,
  ctx: {
    latestFailure: PendingTarget | null;
    unread: UnreadReplySummary | null;
    nowMs: number;
  },
): StatusPillModel | null {
  if (isStatusSuperseded(feedback, ctx.latestFailure)) return null;
  const pill = buildLiveRunPill(feedback, ctx.nowMs);
  if (!pill) return null;
  const suppressedByRun =
    feedback.status?.state === "running" &&
    ctx.unread?.threadId === feedback.status.targetId;
  if (ctx.unread && !suppressedByRun) {
    pill.secondaryLabel = `#${ctx.unread.number} replied ↗`;
    pill.secondaryAction = {
      kind: "open_thread",
      threadId: ctx.unread.threadId,
    };
  }
  return pill;
}

const isDismissed = (
  key: string | undefined,
  input: StatusPillInput,
): boolean => Boolean(key && input.dismissedStates?.has(key));

function resolveNewRevision(input: StatusPillInput): number | null {
  if (input.readOnlyNotes) return null;
  if (
    input.revision !== undefined &&
    input.loadedRevision !== undefined &&
    input.revision > input.loadedRevision
  ) {
    return input.revision;
  }
  if (input.banner?.kind !== "revision_ready") return null;
  return input.loadedRevision !== undefined &&
    input.banner.revision <= input.loadedRevision
    ? null
    : input.banner.revision;
}

function selectRevisionReadyState(
  input: StatusPillInput,
  unread: UnreadReplySummary | null,
): StatusPillModel | null {
  const rev = resolveNewRevision(input);
  if (rev === null) return null;
  const text = `Updated to v${rev}`;
  const dismissKey = `state:revision_ready:${text}`;
  if (isDismissed(dismissKey, input)) return null;
  return {
    tone: "ok",
    text,
    actionLabel: "Reload",
    actionTone: "ok",
    action: { kind: "reload_revision" },
    dismissKey,
    ...(unread
      ? {
          secondaryLabel: `#${unread.number} replied ↗`,
          secondaryAction: { kind: "open_thread", threadId: unread.threadId },
        }
      : {}),
  };
}

function formatHostStatusPill(msg: HostStatusMessage): StatusPillModel {
  const tone: StatusPillTone = msg.tone ?? "neutral";
  const actionTone =
    tone === "accent" || tone === "ok" || tone === "neutral" ? tone : undefined;
  return {
    tone,
    text: msg.text,
    busy: msg.kind === "activity",
    ...(msg.bypassSuppress ? { bypassSuppress: true } : {}),
    ...(msg.actionLabel && msg.onAction
      ? {
          actionLabel: msg.actionLabel,
          actionTone,
          action: { kind: "host_action", onAction: msg.onAction },
        }
      : {}),
  };
}

function selectFailurePill(
  input: StatusPillInput,
  latestFailure: PendingTarget | null,
): StatusPillModel | null {
  if (!latestFailure?.receipt) return null;
  if (
    latestFailure.kind === "thread" &&
    latestFailure.retryTarget.targetId === input.openThreadId
  ) {
    return null;
  }
  const dismissKey = `${latestFailure.kind}:${latestFailure.retryTarget.targetId}:${latestFailure.timestamp}`;
  if (isDismissed(dismissKey, input)) return null;
  return {
    tone: "warn",
    text:
      latestFailure.receipt.state === "wake_unavailable"
        ? "Saved · Agent not connected"
        : "Saved · Couldn't reach agent",
    copyText: latestFailure.receipt.fallbackPrompt,
    copyLabel: "Copy prompt",
    retryTarget: latestFailure.retryTarget,
    dismissKey,
  };
}

function selectOfflineState(input: StatusPillInput): StatusPillModel | null {
  if (input.liveness !== "offline" && input.liveness !== "archived") {
    return null;
  }
  const text = "No live agent · notes stay as drafts";
  const dismissKey = `state:offline:${input.liveness}:${text}`;
  if (isDismissed(dismissKey, input)) return null;
  return {
    tone: "danger",
    text,
    shortText: "No live agent",
    copyText: input.handoffText || undefined,
    copyLabel: "Copy for agent",
    copyFallback: true,
    drawerEnabled: true,
    drawerOfflineHandoff: true,
    dismissKey,
  };
}

function selectHostPersistentState(
  input: StatusPillInput,
): StatusPillModel | null {
  const msg = input.hostStatus;
  if (msg?.kind !== "state") return null;
  const dismissKey = msg.bypassSuppress
    ? undefined
    : `state:host:${msg.key ?? ""}:${msg.text}`;
  if (isDismissed(dismissKey, input)) return null;
  return {
    ...formatHostStatusPill(msg),
    ...(dismissKey ? { dismissKey } : {}),
  };
}

function selectWaitingPill(
  targets: readonly PendingTarget[],
  input: StatusPillInput,
): StatusPillModel | null {
  const latest = pickLatest(
    targets.filter((t) => {
      const s = t.receipt?.state;
      return (
        s === "waking" ||
        s === "delivered" ||
        (t.kind === "submission" && s === undefined)
      );
    }),
  );
  if (!latest) return null;
  const harness = latest.receipt?.harness;
  if (latest.kind !== "thread") {
    return {
      tone: "accent",
      text: harness
        ? `Sent to ${formatHarness(harness)} · Waiting for reply…`
        : "Waiting on agent · Review",
      shortText: "Waiting on agent · Review",
      busy: true,
    };
  }
  const threadId = latest.retryTarget.targetId;
  const num = computeItemNumbers(
    input.feedback.notes,
    input.feedback.threads,
    input.feedback.artifactId,
  ).get(threadId);
  const shortText =
    num === undefined ? "Waiting on agent" : `Waiting on agent · #${num}`;
  return {
    tone: "accent",
    text: harness
      ? `Sent to ${formatHarness(harness)} · Waiting on #${num ?? "thread"}`
      : shortText,
    shortText,
    busy: true,
    ...(input.openThreadId === threadId
      ? {}
      : {
          actionLabel: "Open ↗",
          actionTone: "accent",
          action: { kind: "open_thread", threadId },
        }),
  };
}

const formatReplyCueText = (num: number, count: number): string =>
  `Thread #${num} replied${count > 1 ? ` (${count} unread)` : ""}`;

function isSeenThreadBanner(
  banner: Extract<StatusBanner, { kind: "thread_reply" }>,
  input: StatusPillInput,
): boolean {
  if (input.openThreadId === banner.threadId) return true;
  const thread = input.feedback.threads.find((t) => t.id === banner.threadId);
  if (!thread?.unread) return true;
  const seenKey = input.seenThreadReplyKeys?.[banner.threadId];
  const latestKey = threadLatestAgentReplyKey(thread);
  return Boolean(seenKey && latestKey !== null && seenKey === latestKey);
}

function selectVisibleTransientBanner(
  input: StatusPillInput,
  unread: UnreadReplySummary | null,
): StatusPillModel | null {
  const { banner } = input;
  if (
    !banner ||
    banner.kind === "revision_ready" ||
    banner.kind === "feedback_sent"
  ) {
    return null;
  }
  if (banner.kind !== "thread_reply") {
    return { tone: "ok", text: banner.summary, action: { kind: "open_sheet" } };
  }
  if (isSeenThreadBanner(banner, input)) return null;
  return {
    tone: "accent",
    text: formatReplyCueText(banner.threadNumber, unread?.count ?? 1),
    actionLabel: `Jump to #${banner.threadNumber} ↗`,
    actionTone: "accent",
    action: { kind: "open_thread", threadId: banner.threadId },
  };
}

function attachShelves(
  primary: StatusPillModel,
  items: readonly (StatusShelfItem | null)[],
): StatusPillModel {
  const active = items.filter((item): item is StatusShelfItem => item !== null);
  if (active.length === 0) return primary;
  const bypassSuppress =
    Boolean(primary.bypassSuppress) ||
    active.some((item) => Boolean(item.bypassSuppress));
  return {
    ...primary,
    ...(bypassSuppress ? { bypassSuppress: true } : {}),
    shelves: [...(primary.shelves ?? []), ...active],
  };
}

const FEEDBACK_SENT_PILL: StatusPillModel = {
  tone: "ok",
  text: "Sent to agent",
  shortText: "Sent",
  bypassSuppress: true,
  drainDurationMs: SENT_TOAST_DURATION_MS,
};

const combineStates = (
  items: readonly (StatusPillModel | null)[],
): StatusPillModel | null => {
  const active = items.filter((s): s is StatusPillModel => s !== null);
  return active[0] ? attachShelves(active[0], active.slice(1)) : null;
};

export function buildIdleStatusPill(
  feedback: FeedbackState,
  liveness?: "live" | "offline" | "archived",
  nowMs: number = Date.now(),
): StatusPillModel | null {
  if (liveness === "offline" || liveness === "archived") return null;
  const recentDone = groupRunsForDrawer(feedback, nowMs)
    .filter((run) => run.state === "done")
    .slice(0, 6);
  return {
    tone: "neutral",
    text: "No agents working",
    shortText: "No agents working",
    busy: false,
    idle: true,
    ...(recentDone.length > 0 ? { runs: recentDone, drawerEnabled: true } : {}),
  };
}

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

function selectUnreadReplyCue(
  input: StatusPillInput,
  unread: UnreadReplySummary | null,
): StatusPillModel | null {
  if (!unread) return null;
  const dismissKey = `unread:${unread.threadId}:${unread.latestKey}`;
  if (isDismissed(dismissKey, input)) return null;
  return {
    tone: "accent",
    text: formatReplyCueText(unread.number, unread.count),
    actionLabel: "Open ↗",
    actionTone: "accent",
    action: { kind: "open_thread", threadId: unread.threadId },
    dismissKey,
  };
}

const isWaitingSuppressed = (
  input: StatusPillInput,
  latestFailure: PendingTarget | null,
): boolean =>
  input.liveness === "offline" ||
  input.liveness === "archived" ||
  latestFailure?.receipt?.state === "wake_unavailable";

function selectFallbackStatus(
  input: StatusPillInput,
  ctx: {
    readonly pending: readonly PendingTarget[];
    readonly latestFailure: PendingTarget | null;
    readonly unread: UnreadReplySummary | null;
    readonly urgent: readonly StatusPillModel[];
    readonly passive: readonly StatusPillModel[];
  },
): StatusPillModel | null {
  if (input.hostStatus && (input.hostStatus.kind ?? "event") === "event") {
    return formatHostStatusPill(input.hostStatus);
  }
  if (ctx.urgent.length > 0) {
    return combineStates([...ctx.urgent, ...ctx.passive]);
  }
  const waiting = isWaitingSuppressed(input, ctx.latestFailure)
    ? null
    : selectWaitingPill(ctx.pending, input);
  return (
    waiting ??
    combineStates(ctx.passive) ??
    selectUnreadReplyCue(input, ctx.unread)
  );
}

const nonNull = <T>(items: readonly (T | null)[]): T[] =>
  items.filter((x): x is T => x !== null);

const selectBlockingPill = (input: StatusPillInput): StatusPillModel | null =>
  CONNECTION_PILLS[input.connectionState] ??
  (input.sending ? { tone: "accent", text: "Sending…", busy: true } : null);

const selectHostActivity = (input: StatusPillInput): StatusPillModel | null =>
  input.hostStatus?.kind === "activity"
    ? formatHostStatusPill(input.hostStatus)
    : null;

function selectNonBusyStatus(
  input: StatusPillInput,
  ctx: {
    readonly pending: readonly PendingTarget[];
    readonly latestFailure: PendingTarget | null;
    readonly unread: UnreadReplySummary | null;
    readonly liveStatus: StatusPillModel | null;
    readonly feedbackSent: StatusPillModel | null;
  },
): StatusPillModel | null {
  const errorStatus = ctx.liveStatus?.tone === "danger" ? ctx.liveStatus : null;
  const revisionReady = selectRevisionReadyState(input, ctx.unread);
  const urgent = nonNull([
    errorStatus,
    revisionReady,
    selectFailurePill(input, ctx.latestFailure),
  ]);
  const passive = nonNull([
    selectOfflineState(input),
    selectHostPersistentState(input),
  ]);
  if (errorStatus || revisionReady) {
    return combineStates([...urgent, ...passive]);
  }
  const nonBusy = nonNull([
    selectVisibleTransientBanner(input, ctx.unread),
    ctx.feedbackSent,
    ctx.liveStatus,
    selectHostActivity(input),
  ])[0];
  return (
    nonBusy ??
    selectFallbackStatus(input, {
      pending: ctx.pending,
      latestFailure: ctx.latestFailure,
      unread: ctx.unread,
      urgent,
      passive,
    })
  );
}

export function selectStatusPill(
  input: StatusPillInput,
): StatusPillModel | null {
  const blocking = selectBlockingPill(input);
  if (blocking) return blocking;

  const notice = selectNoticePill(input);
  const unread = listUnreadReplies(input);
  const pending = collectPendingTargets(input.feedback);
  const latestFailure = latestDeliveryFailure(pending);
  const liveStatus = selectLiveStatusPill(input.feedback, {
    latestFailure,
    unread,
    nowMs: input.nowMs ?? Date.now(),
  });
  const feedbackSent =
    input.banner?.kind === "feedback_sent" ? FEEDBACK_SENT_PILL : null;
  if (liveStatus?.busy) {
    return attachShelves(liveStatus, [
      selectFailurePill(input, latestFailure),
      selectHostPersistentState(input),
      selectRevisionReadyState(input, unread),
      notice,
      feedbackSent,
    ]);
  }
  return (
    notice ??
    selectNonBusyStatus(input, {
      pending,
      latestFailure,
      unread,
      liveStatus,
      feedbackSent,
    })
  );
}
