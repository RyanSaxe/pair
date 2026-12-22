/**
 * Pure status pill priority selector, unread reply key derivation, wake
 * failure lookup, and harness display-name formatter. Resolves the single
 * highest-priority status pill from connection health, in-flight sends, action
 * errors, live agent status, reply banners (suppressing open/seen threads),
 * delete-undo toast, dismissible wake delivery receipts, and waiting state.
 */
import type {
  ConnectionState,
  DeliveryReceipt,
  FeedbackState,
  Submission,
  Thread,
  ThreadMessage,
} from "@ryansaxe/pair-protocol/overlay-types";
import type { HostStatusMessage } from "../dockActions.ts";
import { computeItemNumbers } from "../itemNumbers.ts";
import type { WakeRetryRequest } from "../transport.ts";
import {
  deriveCalmLiveStatus,
  DONE_PILL_DRAIN_MS,
  formatCalmMobileText,
  formatCalmPillText,
  groupRunsForDrawer,
  type CalmRunSummary,
  type CalmStatusSummary,
} from "./calmStatus.ts";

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

export interface StatusPillModel {
  tone: StatusPillTone;
  text: string;
  shortText?: string;
  calmLabel?: string;
  elapsedText?: string;
  elapsedIsJustNow?: boolean;
  elapsedIsHourScale?: boolean;
  runs?: readonly CalmRunSummary[];
  drawerEnabled?: boolean;
  drawerOfflineHandoff?: boolean;
  busy?: boolean;
  idle?: boolean;
  copyText?: string;
  copyLabel?: string;
  copyFallback?: boolean;
  retryTarget?: WakeRetryRequest;
  actionLabel?: string;
  actionTone?: "accent" | "ok" | "neutral";
  action?: StatusPillAction;
  secondaryLabel?: string;
  secondaryAction?: StatusPillAction;
  dismissKey?: string;
  persistent?: boolean;
  bypassSuppress?: boolean;
  drainDurationMs?: number;
  extraStates?: readonly StatusPillModel[];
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

export interface StatusPillInput {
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
  dismissedWakeKey?: string | null;
  dismissedStates?: ReadonlySet<string>;
  liveness?: "live" | "offline" | "archived";
  readOnlyNotes?: boolean;
  handoffText?: string;
  hostStatus?: HostStatusMessage | null;
  nowMs?: number;
}

export function threadLatestAgentReplyKey(thread: Thread): string | null {
  let agentCount = 0;
  let lastId = "";
  let lastAt = "";
  for (const msg of thread.messages) {
    if (msg.author === "agent") {
      agentCount += 1;
      lastId = msg.id;
      lastAt = msg.createdAt;
    }
  }
  return agentCount > 0 ? `${agentCount}:${lastId}:${lastAt}` : null;
}

export function latestSubmissionReplyId(
  feedback: FeedbackState,
): string | null {
  for (let i = feedback.submissions.length - 1; i >= 0; i -= 1) {
    const reply = feedback.submissions[i]?.reply;
    if (reply) return reply.id;
  }
  return null;
}

export interface SeenRepliesState {
  threads: Record<string, string>;
  submissionReplyId: string | null;
}

export function readSeenState(artifactId: string): SeenRepliesState {
  const empty: SeenRepliesState = { threads: {}, submissionReplyId: null };
  try {
    const raw = window.sessionStorage.getItem(`pair-mcp:seen:${artifactId}`);
    if (!raw) return empty;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return empty;
    const rawThreads: unknown = Reflect.get(parsed, "threads");
    const threads: Record<string, string> = {};
    if (typeof rawThreads === "object" && rawThreads !== null) {
      for (const [k, v] of Object.entries(rawThreads)) {
        if (typeof v === "string") threads[k] = v;
      }
    }
    const rawSub: unknown = Reflect.get(parsed, "submissionReplyId");
    return {
      threads,
      submissionReplyId: typeof rawSub === "string" ? rawSub : null,
    };
  } catch {
    return empty;
  }
}

export function writeSeenState(
  artifactId: string,
  next: SeenRepliesState,
): void {
  try {
    window.sessionStorage.setItem(
      `pair-mcp:seen:${artifactId}`,
      JSON.stringify(next),
    );
  } catch {
    // Ignore private-mode storage errors
  }
}

export function applyDeliveryEvent(
  prev: FeedbackState,
  target: WakeRetryRequest,
  receipt: DeliveryReceipt,
): FeedbackState {
  const patched =
    target.targetKind === "submission"
      ? {
          ...prev,
          submissions: prev.submissions.map((sub) =>
            sub.id === target.targetId ? { ...sub, delivery: receipt } : sub,
          ),
        }
      : {
          ...prev,
          threads: prev.threads.map((thread) =>
            thread.id === target.targetId
              ? patchThreadDelivery(thread, receipt, target.messageId)
              : thread,
          ),
        };
  const failed =
    receipt.state === "wake_failed" || receipt.state === "wake_unavailable";
  if (
    failed &&
    patched.status?.targetId === target.targetId &&
    patched.status.text === "Waiting for agent…"
  ) {
    return { ...patched, status: undefined };
  }
  return patched;
}

function patchThreadDelivery(
  thread: Thread,
  receipt: DeliveryReceipt,
  messageId?: string,
): Thread {
  let msgIndex = -1;
  if (messageId) {
    msgIndex = thread.messages.findIndex((m) => m.id === messageId);
  } else {
    for (let i = thread.messages.length - 1; i >= 0; i -= 1) {
      if (thread.messages[i]?.author === "reviewer") {
        msgIndex = i;
        break;
      }
    }
  }
  if (msgIndex === -1) return thread;
  return {
    ...thread,
    messages: thread.messages.map((msg, i) =>
      i === msgIndex ? { ...msg, delivery: receipt } : msg,
    ),
  };
}

export function computeUnreadThreadIds(
  feedback: FeedbackState,
  seenThreadReplyKeys: Readonly<Record<string, string>>,
  openThreadId?: string | null,
): Set<string> {
  const unread = new Set<string>();
  for (const thread of feedback.threads) {
    if (thread.id === openThreadId || !thread.unread) continue;
    const key = threadLatestAgentReplyKey(thread);
    if (key !== null && seenThreadReplyKeys[thread.id] === key) continue;
    unread.add(thread.id);
  }
  return unread;
}

interface PendingTarget {
  kind: "submission" | "thread";
  timestamp: string;
  receipt?: DeliveryReceipt;
  retryTarget: WakeRetryRequest;
}

const HARNESS_LABELS: Readonly<Record<string, string>> = {
  codex: "Codex",
  "claude-code": "Claude Code",
  antigravity: "Antigravity",
  copilot: "Copilot",
  opencode: "OpenCode",
  pi: "Pi",
  mcp: "MCP",
};

export function formatHarness(harness: string): string {
  const key = harness.trim().toLowerCase();
  const known = HARNESS_LABELS[key];
  if (known) return known;
  return harness
    .trim()
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function latestPendingSubmission(
  submissions: readonly Submission[],
): PendingTarget | null {
  for (let i = submissions.length - 1; i >= 0; i -= 1) {
    const sub = submissions[i];
    if (sub && !sub.reply) {
      return {
        kind: "submission",
        timestamp: sub.delivery?.updatedAt ?? sub.createdAt,
        receipt: sub.delivery,
        retryTarget: { targetKind: "submission", targetId: sub.id },
      };
    }
  }
  return null;
}

function unansweredThreadMessage(thread: Thread): ThreadMessage | null {
  if (thread.resolved) return null;
  const last = thread.messages.at(-1);
  if (!last || last.author !== "reviewer") return null;
  if (thread.acknowledgedMessageId === last.id) return null;
  return last;
}

function collectPendingTargets(feedback: FeedbackState): PendingTarget[] {
  const targets: PendingTarget[] = [];
  const pendingSub = latestPendingSubmission(feedback.submissions);
  if (pendingSub) targets.push(pendingSub);

  for (const thread of feedback.threads) {
    const msg = unansweredThreadMessage(thread);
    if (!msg) continue;
    targets.push({
      kind: "thread",
      timestamp: msg.delivery?.updatedAt ?? msg.createdAt,
      receipt: msg.delivery,
      retryTarget: {
        targetKind: "thread",
        targetId: thread.id,
        messageId: msg.id,
      },
    });
  }
  return targets;
}

function pickLatest(targets: readonly PendingTarget[]): PendingTarget | null {
  let latest: PendingTarget | null = null;
  for (const item of targets) {
    if (!latest || item.timestamp >= latest.timestamp) {
      latest = item;
    }
  }
  return latest;
}

function selectConnectionPill(
  connectionState: ConnectionState,
): StatusPillModel | null {
  if (connectionState === "offline") {
    return {
      tone: "warn",
      text: "Disconnected · Reconnecting…",
      busy: true,
    };
  }
  if (connectionState === "reconnecting") {
    return { tone: "warn", text: "Reconnecting…", busy: true };
  }
  return null;
}

function latestDeliveryFailure(
  targets: readonly PendingTarget[],
): PendingTarget | null {
  const failed = targets.filter(
    (t) =>
      t.receipt?.state === "wake_unavailable" ||
      t.receipt?.state === "wake_failed",
  );
  return pickLatest(failed);
}

export interface WakeFailureSummary {
  key: string;
  receipt: DeliveryReceipt;
  retryTarget: WakeRetryRequest;
}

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

function formatDeliveryFailurePill(target: PendingTarget): StatusPillModel {
  const receipt = target.receipt;
  const text =
    receipt?.state === "wake_unavailable"
      ? "Saved · Agent not connected"
      : "Saved · Couldn't reach agent";
  return {
    tone: "warn",
    text,
    copyText: receipt?.fallbackPrompt,
    copyLabel: "Copy prompt",
    retryTarget: target.retryTarget,
    dismissKey: `${target.kind}:${target.retryTarget.targetId}:${target.timestamp}`,
    persistent: true,
  };
}

interface UnreadReplySummary {
  threadId: string;
  number: number;
  count: number;
  latestKey: string;
}

function hasAgentReplyAfterReviewer(thread: Thread): boolean {
  if (thread.resolved || !thread.unread) return false;
  const last = thread.messages.at(-1);
  if (!last || last.author !== "agent") return false;
  return thread.messages.some((msg) => msg.author === "reviewer");
}

function listUnreadReplies(input: StatusPillInput): UnreadReplySummary | null {
  const unreadIds = computeUnreadThreadIds(
    input.feedback,
    input.seenThreadReplyKeys ?? {},
    input.openThreadId,
  );
  if (unreadIds.size === 0) return null;
  const unreadThreads = input.feedback.threads
    .filter((t) => unreadIds.has(t.id) && hasAgentReplyAfterReviewer(t))
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const first = unreadThreads[0];
  if (!first) return null;
  const latestKey = threadLatestAgentReplyKey(first) ?? first.updatedAt;
  const numbers = computeItemNumbers(
    input.feedback.notes,
    input.feedback.threads,
    input.feedback.artifactId,
  );
  return {
    threadId: first.id,
    number: numbers.get(first.id) ?? 1,
    count: unreadThreads.length,
    latestKey,
  };
}

function isStatusSupersededByFailure(
  feedback: FeedbackState,
  latestFailure: PendingTarget | null,
): boolean {
  if (!latestFailure) return false;
  const hasNewerRun = Object.values(feedback.runs ?? {}).some(
    (run) => run.updatedAt >= latestFailure.timestamp,
  );
  if (hasNewerRun) return false;
  const { status } = feedback;
  if (!status?.text) return true;
  if (status.text === "Waiting for agent…") return true;
  return status.updatedAt < latestFailure.timestamp;
}

function toneForCalmStatus(kind: CalmStatusSummary["kind"]): StatusPillTone {
  if (kind === "done") return "ok";
  if (kind === "waiting_for_you") return "warn";
  if (kind === "error") return "danger";
  return "accent";
}

function buildCalmStatusPill(summary: CalmStatusSummary): StatusPillModel {
  const isBusy = summary.kind === "working" || summary.kind === "multi_working";
  const elapsed = summary.elapsed;
  return {
    tone: toneForCalmStatus(summary.kind),
    text: formatCalmPillText(summary.label, elapsed),
    shortText: formatCalmMobileText(summary.mobileLabel, elapsed),
    ...(elapsed
      ? {
          calmLabel: summary.label,
          elapsedText: elapsed.text,
          elapsedIsJustNow: elapsed.isJustNow,
          elapsedIsHourScale: elapsed.isHourScale,
        }
      : {}),
    busy: isBusy,
    ...(summary.kind === "done" ? { drainDurationMs: DONE_PILL_DRAIN_MS } : {}),
    ...(summary.runs.length > 0 ? { runs: summary.runs } : {}),
    ...(summary.hasDrawer ? { drawerEnabled: true } : {}),
  };
}

function selectLiveStatusPill(
  feedback: FeedbackState,
  ctx: {
    latestFailure: PendingTarget | null;
    unread: UnreadReplySummary | null;
    nowMs: number;
  },
): StatusPillModel | null {
  if (isStatusSupersededByFailure(feedback, ctx.latestFailure)) return null;
  const summary = deriveCalmLiveStatus(feedback, ctx.nowMs);
  if (!summary) return null;
  const pill = buildCalmStatusPill(summary);
  const suppressedByRunningStatus =
    feedback.status?.state === "running" &&
    ctx.unread?.threadId === feedback.status.targetId;
  if (ctx.unread && !suppressedByRunningStatus) {
    pill.secondaryLabel = `#${ctx.unread.number} replied ↗`;
    pill.secondaryAction = {
      kind: "open_thread",
      threadId: ctx.unread.threadId,
    };
  }
  return pill;
}

function isStateDismissed(
  key: string | undefined,
  input: StatusPillInput,
): boolean {
  if (!key) return false;
  if (input.dismissedWakeKey === key) return true;
  return input.dismissedStates?.has(key) === true;
}

function resolveRevisionReadyNumber(input: StatusPillInput): number | null {
  if (input.readOnlyNotes) return null;
  if (
    input.revision !== undefined &&
    input.loadedRevision !== undefined &&
    input.revision > input.loadedRevision
  ) {
    return input.revision;
  }
  if (input.banner?.kind !== "revision_ready") return null;
  if (
    input.loadedRevision !== undefined &&
    input.banner.revision <= input.loadedRevision
  ) {
    return null;
  }
  return input.banner.revision;
}

function selectRevisionReadyState(
  input: StatusPillInput,
  unread: UnreadReplySummary | null,
): StatusPillModel | null {
  const rev = resolveRevisionReadyNumber(input);
  if (rev === null) return null;
  const text = `Updated to v${rev}`;
  const dismissKey = `state:revision_ready:${text}`;
  if (isStateDismissed(dismissKey, input)) return null;
  const pill: StatusPillModel = {
    tone: "ok",
    text,
    actionLabel: "Reload",
    actionTone: "ok",
    action: { kind: "reload_revision" },
    dismissKey,
    persistent: true,
  };
  if (unread) {
    pill.secondaryLabel = `#${unread.number} replied ↗`;
    pill.secondaryAction = { kind: "open_thread", threadId: unread.threadId };
  }
  return pill;
}

function isWaitingTarget(target: PendingTarget): boolean {
  const state = target.receipt?.state;
  if (state === "waking" || state === "delivered") return true;
  return target.kind === "submission" && state === undefined;
}

function selectWaitingPill(
  targets: readonly PendingTarget[],
  input: StatusPillInput,
): StatusPillModel | null {
  const latest = pickLatest(targets.filter(isWaitingTarget));
  if (!latest) return null;
  const harness = latest.receipt?.harness;
  if (latest.kind === "thread") {
    const threadId = latest.retryTarget.targetId;
    const numbers = computeItemNumbers(
      input.feedback.notes,
      input.feedback.threads,
      input.feedback.artifactId,
    );
    const num = numbers.get(threadId);
    const shortText =
      num === undefined ? "Waiting on agent" : `Waiting on agent · #${num}`;
    const text = harness
      ? `Sent to ${formatHarness(harness)} · Waiting on #${num ?? "thread"}`
      : shortText;
    const openAction =
      input.openThreadId === threadId
        ? {}
        : {
            actionLabel: "Open ↗",
            actionTone: "accent" as const,
            action: { kind: "open_thread" as const, threadId },
          };
    return {
      tone: "accent",
      text,
      shortText,
      busy: true,
      ...openAction,
    };
  }
  const text = harness
    ? `Sent to ${formatHarness(harness)} · Waiting for reply…`
    : "Waiting on agent · Review";
  return {
    tone: "accent",
    text,
    shortText: "Waiting on agent · Review",
    busy: true,
  };
}

function selectTransientBannerPill(
  banner: StatusBanner | null | undefined,
  unread: UnreadReplySummary | null,
): StatusPillModel | null {
  if (
    !banner ||
    banner.kind === "revision_ready" ||
    banner.kind === "feedback_sent"
  ) {
    return null;
  }
  if (banner.kind === "thread_reply") {
    const countSuffix =
      unread && unread.count > 1 ? ` (${unread.count} unread)` : "";
    return {
      tone: "accent",
      text: `Thread #${banner.threadNumber} replied${countSuffix}`,
      actionLabel: `Jump to #${banner.threadNumber} ↗`,
      actionTone: "accent",
      action: { kind: "open_thread", threadId: banner.threadId },
    };
  }
  return {
    tone: "ok",
    text: banner.summary,
    action: { kind: "open_sheet" },
  };
}

function selectUndoDeletePill(
  undoDelete: UndoDeleteToast | null | undefined,
): StatusPillModel | null {
  if (!undoDelete) return null;
  return {
    tone: "neutral",
    text: `Note ${undoDelete.noteNumber} deleted`,
    actionLabel: "Undo",
    action: { kind: "undo_delete", noteId: undoDelete.noteId },
    drainDurationMs: UNDO_DELETE_DURATION_MS,
  };
}

function isSeenThreadBanner(
  banner: StatusBanner,
  input: StatusPillInput,
): boolean {
  if (banner.kind !== "thread_reply") return false;
  if (input.openThreadId === banner.threadId) return true;
  const thread = input.feedback.threads.find((t) => t.id === banner.threadId);
  if (!thread || !thread.unread) return true;
  const seenKey = input.seenThreadReplyKeys?.[banner.threadId];
  if (!seenKey) return false;
  const latestKey = threadLatestAgentReplyKey(thread);
  return latestKey !== null && seenKey === latestKey;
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

function selectVisibleTransientBanner(
  input: StatusPillInput,
  unread: UnreadReplySummary | null,
): StatusPillModel | null {
  const banner = input.banner;
  if (!banner || banner.kind === "revision_ready") return null;
  if (isSeenThreadBanner(banner, input)) return null;
  return selectTransientBannerPill(banner, unread);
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
  const pill = formatDeliveryFailurePill(latestFailure);
  return isStateDismissed(pill.dismissKey, input) ? null : pill;
}

function selectOfflineState(input: StatusPillInput): StatusPillModel | null {
  if (input.liveness !== "offline" && input.liveness !== "archived") {
    return null;
  }
  const text = "No live agent · notes stay as drafts";
  const dismissKey = `state:offline:${input.liveness}:${text}`;
  if (isStateDismissed(dismissKey, input)) return null;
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
    persistent: true,
  };
}

function selectHostPersistentState(
  input: StatusPillInput,
): StatusPillModel | null {
  const msg = input.hostStatus;
  if (!msg || msg.kind !== "state") return null;
  const dismissKey = msg.bypassSuppress
    ? undefined
    : `state:host:${msg.key ?? ""}:${msg.text}`;
  if (isStateDismissed(dismissKey, input)) return null;
  return {
    ...formatHostStatusPill(msg),
    ...(dismissKey ? { dismissKey } : {}),
    persistent: true,
  };
}

function selectHostStatusByKind(
  msg: HostStatusMessage | null | undefined,
  expected: "event" | "state" | "activity",
): StatusPillModel | null {
  if (!msg) return null;
  const kind = msg.kind ?? "event";
  return kind === expected ? formatHostStatusPill(msg) : null;
}

function combinePersistentStates(
  states: readonly StatusPillModel[],
): StatusPillModel | null {
  const first = states[0];
  if (!first) return null;
  return states.length > 1 ? { ...first, extraStates: states.slice(1) } : first;
}

function collectPersistentStates(
  input: StatusPillInput,
  ctx: {
    latestFailure: PendingTarget | null;
    unread: UnreadReplySummary | null;
  },
): { urgent: StatusPillModel[]; passive: StatusPillModel[] } {
  const urgent: StatusPillModel[] = [];
  const passive: StatusPillModel[] = [];
  const rev = selectRevisionReadyState(input, ctx.unread);
  if (rev) urgent.push(rev);
  const fail = selectFailurePill(input, ctx.latestFailure);
  if (fail) urgent.push(fail);
  const offline = selectOfflineState(input);
  if (offline) passive.push(offline);
  const hostState = selectHostPersistentState(input);
  if (hostState) passive.push(hostState);
  return { urgent, passive };
}

function selectUnreadReplyCue(
  input: StatusPillInput,
  unread: UnreadReplySummary | null,
): StatusPillModel | null {
  if (!unread) return null;
  const dismissKey = `unread:${unread.threadId}:${unread.latestKey}`;
  if (isStateDismissed(dismissKey, input)) return null;
  const countSuffix = unread.count > 1 ? ` (${unread.count} unread)` : "";
  return {
    tone: "accent",
    text: `Thread #${unread.number} replied${countSuffix}`,
    actionLabel: "Open ↗",
    actionTone: "accent",
    action: { kind: "open_thread", threadId: unread.threadId },
    dismissKey,
    persistent: true,
  };
}

function shouldSuppressWaiting(
  input: StatusPillInput,
  latestFailure: PendingTarget | null,
): boolean {
  return (
    input.liveness === "offline" ||
    input.liveness === "archived" ||
    latestFailure?.receipt?.state === "wake_unavailable"
  );
}

function selectAfterLiveStatus(
  input: StatusPillInput,
  pendingTargets: readonly PendingTarget[],
  ctx: {
    latestFailure: PendingTarget | null;
    unread: UnreadReplySummary | null;
  },
): StatusPillModel | null {
  const transient =
    selectHostStatusByKind(input.hostStatus, "event") ??
    selectVisibleTransientBanner(input, ctx.unread);
  if (transient) return transient;

  const { urgent, passive } = collectPersistentStates(input, ctx);
  if (urgent.length > 0) {
    return combinePersistentStates([...urgent, ...passive]);
  }
  const waiting = shouldSuppressWaiting(input, ctx.latestFailure)
    ? null
    : selectWaitingPill(pendingTargets, input);
  return (
    waiting ??
    combinePersistentStates(passive) ??
    selectUnreadReplyCue(input, ctx.unread)
  );
}

function selectFeedbackSentPill(
  banner: StatusBanner | null | undefined,
): StatusPillModel | null {
  if (banner?.kind !== "feedback_sent") return null;
  return {
    tone: "ok",
    text: "Sent to agent",
    shortText: "Sent",
    bypassSuppress: true,
    drainDurationMs: SENT_TOAST_DURATION_MS,
  };
}

function selectPendingRevisionPill(
  input: StatusPillInput,
  ctx: {
    latestFailure: PendingTarget | null;
    unread: UnreadReplySummary | null;
  },
): StatusPillModel | null {
  if (!selectRevisionReadyState(input, ctx.unread)) return null;
  const { urgent, passive } = collectPersistentStates(input, ctx);
  return combinePersistentStates([...urgent, ...passive]);
}

function selectNonBusyPriorityPill(
  input: StatusPillInput,
  ctx: {
    latestFailure: PendingTarget | null;
    unread: UnreadReplySummary | null;
  },
): StatusPillModel | null {
  return (
    selectPendingRevisionPill(input, ctx) ??
    selectVisibleTransientBanner(input, ctx.unread)
  );
}

export function buildIdleStatusPill(
  feedback: FeedbackState,
  liveness?: "live" | "offline" | "archived",
  nowMs: number = Date.now(),
): StatusPillModel | null {
  if (liveness === "offline" || liveness === "archived") {
    return null;
  }
  const recentDone = groupRunsForDrawer(feedback, nowMs)
    .filter((run) => run.state === "done")
    .slice(0, 6);
  return {
    tone: "neutral",
    text: "No agents working",
    shortText: "No agents working",
    busy: false,
    idle: true,
    persistent: true,
    ...(recentDone.length > 0 ? { runs: recentDone, drawerEnabled: true } : {}),
  };
}

function attachShelvesToBusyLive(
  liveStatus: StatusPillModel,
  shelves: readonly (StatusPillModel | null)[],
): StatusPillModel {
  const active = shelves.filter(
    (item): item is StatusPillModel => item !== null,
  );
  if (active.length === 0) return liveStatus;
  const bypassSuppress =
    Boolean(liveStatus.bypassSuppress) ||
    active.some((item) => Boolean(item.bypassSuppress));
  return {
    ...liveStatus,
    ...(bypassSuppress ? { bypassSuppress: true } : {}),
    extraStates: [...(liveStatus.extraStates ?? []), ...active],
  };
}

function selectImmediateBlockingPill(
  input: StatusPillInput,
): StatusPillModel | null {
  const connectionPill = selectConnectionPill(input.connectionState);
  if (connectionPill) return connectionPill;
  if (input.sending) {
    return { tone: "accent", text: "Sending…", busy: true };
  }
  return null;
}

function selectTransientNoticePill(
  input: StatusPillInput,
): StatusPillModel | null {
  if (input.errorMessage) {
    return { tone: "warn", text: input.errorMessage };
  }
  return selectUndoDeletePill(input.undoDelete);
}

export function selectStatusPill(
  input: StatusPillInput,
): StatusPillModel | null {
  const blocking = selectImmediateBlockingPill(input);
  if (blocking) return blocking;

  const unread = listUnreadReplies(input);
  const pendingTargets = collectPendingTargets(input.feedback);
  const latestFailure = latestDeliveryFailure(pendingTargets);
  const liveStatus = selectLiveStatusPill(input.feedback, {
    latestFailure,
    unread,
    nowMs: input.nowMs ?? Date.now(),
  });
  const transientNotice = selectTransientNoticePill(input);
  if (liveStatus?.busy) {
    return attachShelvesToBusyLive(liveStatus, [
      selectHostPersistentState(input),
      selectRevisionReadyState(input, unread),
      transientNotice,
      selectFeedbackSentPill(input.banner),
    ]);
  }
  if (transientNotice) return transientNotice;

  const priority = selectNonBusyPriorityPill(input, {
    latestFailure,
    unread,
  });
  if (priority) return priority;

  return (
    selectFeedbackSentPill(input.banner) ??
    liveStatus ??
    selectHostStatusByKind(input.hostStatus, "activity") ??
    selectAfterLiveStatus(input, pendingTargets, { latestFailure, unread })
  );
}
