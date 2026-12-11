/**
 * Pure status pill priority selector, unread reply key derivation, wake
 * failure lookup, and harness display-name formatter. Resolves the single
 * highest-priority status pill from connection health, in-flight sends, action
 * errors, live agent status, reply banners (suppressing open/seen threads),
 * info/undo/draft toasts, dismissible wake delivery receipts, and waiting state.
 */
import type {
  ConnectionState,
  DeliveryReceipt,
  FeedbackState,
  Submission,
  Thread,
  ThreadMessage,
} from "@pair/protocol/overlay-types";
import type { HostStatusMessage } from "../dockActions.ts";
import { computeItemNumbers } from "../itemNumbers.ts";
import type { WakeRetryRequest } from "../transport.ts";

export type StatusPillTone = "warn" | "accent" | "ok" | "neutral" | "danger";

export type StatusPillAction =
  | { kind: "open_thread"; threadId: string }
  | { kind: "open_sheet" }
  | { kind: "reload_revision" }
  | { kind: "undo_delete"; noteId: string }
  | { kind: "reopen_draft"; noteId: string }
  | { kind: "cancel_capture" }
  | { kind: "host_action"; onAction: () => void };

export interface StatusPillModel {
  tone: StatusPillTone;
  text: string;
  busy?: boolean;
  copyText?: string;
  retryTarget?: WakeRetryRequest;
  actionLabel?: string;
  actionTone?: "accent" | "ok" | "neutral";
  action?: StatusPillAction;
  secondaryLabel?: string;
  secondaryAction?: StatusPillAction;
  dismissKey?: string;
}

export type StatusBanner =
  | { kind: "thread_reply"; threadId: string; threadNumber: number }
  | { kind: "revision_ready"; revision: number }
  | { kind: "submission_reply"; summary: string };

export interface UndoDeleteToast {
  noteId: string;
  noteNumber: number;
}

export interface DraftSavedToast {
  noteId: string;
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
  infoMessage?: string | null;
  banner?: StatusBanner | null;
  undoDelete?: UndoDeleteToast | null;
  draftSaved?: DraftSavedToast | null;
  dismissedWakeKey?: string | null;
  hostStatus?: HostStatusMessage | null;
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
      ? "Saved locally · Wake unavailable"
      : "Saved locally · Wake failed";
  return {
    tone: "warn",
    text,
    copyText: receipt?.fallbackPrompt,
    retryTarget: target.retryTarget,
    dismissKey: `${target.kind}:${target.retryTarget.targetId}:${target.timestamp}`,
  };
}

interface UnreadReplySummary {
  threadId: string;
  number: number;
  count: number;
}

function listUnreadReplies(input: StatusPillInput): UnreadReplySummary | null {
  const unreadIds = computeUnreadThreadIds(
    input.feedback,
    input.seenThreadReplyKeys ?? {},
    input.openThreadId,
  );
  if (unreadIds.size === 0) return null;
  const unreadThreads = input.feedback.threads
    .filter((t) => unreadIds.has(t.id))
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const first = unreadThreads[0];
  if (!first) return null;
  const numbers = computeItemNumbers(
    input.feedback.notes,
    input.feedback.threads,
    input.feedback.artifactId,
  );
  return {
    threadId: first.id,
    number: numbers.get(first.id) ?? 1,
    count: unreadThreads.length,
  };
}

function selectLiveStatusPill(
  feedback: FeedbackState,
  ctx: {
    latestFailure: PendingTarget | null;
    unread: UnreadReplySummary | null;
  },
): StatusPillModel | null {
  const { status } = feedback;
  if (!status?.text) return null;
  if (ctx.latestFailure) {
    if (status.text === "Waiting for agent…") return null;
    if (status.updatedAt < ctx.latestFailure.timestamp) return null;
  }
  const targetThread = feedback.threads.find((t) => t.id === status.targetId);
  const pill: StatusPillModel = {
    tone: "accent",
    text: status.text,
    busy: true,
    action: targetThread
      ? { kind: "open_thread", threadId: targetThread.id }
      : undefined,
  };
  if (ctx.unread && ctx.unread.threadId !== status.targetId) {
    pill.secondaryLabel = `#${ctx.unread.number} replied ↗`;
    pill.secondaryAction = {
      kind: "open_thread",
      threadId: ctx.unread.threadId,
    };
  }
  return pill;
}

function selectEffectiveBanner(input: StatusPillInput): StatusBanner | null {
  if (
    input.revision !== undefined &&
    input.loadedRevision !== undefined &&
    input.revision > input.loadedRevision
  ) {
    return { kind: "revision_ready", revision: input.revision };
  }
  return input.banner ?? null;
}

function isWaitingTarget(target: PendingTarget): boolean {
  const state = target.receipt?.state;
  if (state === "waking" || state === "delivered") return true;
  return target.kind === "submission" && state === undefined;
}

function selectWaitingPill(
  targets: readonly PendingTarget[],
): StatusPillModel | null {
  const latest = pickLatest(targets.filter(isWaitingTarget));
  if (!latest) return null;
  const harness = latest.receipt?.harness;
  const text = harness
    ? `Sent to ${formatHarness(harness)} · Waiting for reply…`
    : "Sent · Waiting for reply…";
  return { tone: "accent", text, busy: true };
}

function selectBannerPill(
  banner: StatusBanner | null | undefined,
  unread: UnreadReplySummary | null,
): StatusPillModel | null {
  if (!banner) return null;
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
  if (banner.kind === "revision_ready") {
    const pill: StatusPillModel = {
      tone: "ok",
      text: `Updated to v${banner.revision}`,
      actionLabel: "Reload",
      actionTone: "ok",
      action: { kind: "reload_revision" },
    };
    if (unread) {
      pill.secondaryLabel = `#${unread.number} replied ↗`;
      pill.secondaryAction = { kind: "open_thread", threadId: unread.threadId };
    }
    return pill;
  }
  return {
    tone: "ok",
    text: banner.summary,
    action: { kind: "open_sheet" },
  };
}

function selectToastPill(
  undoDelete: UndoDeleteToast | null | undefined,
  draftSaved: DraftSavedToast | null | undefined,
): StatusPillModel | null {
  if (undoDelete) {
    return {
      tone: "neutral",
      text: `Note ${undoDelete.noteNumber} deleted`,
      actionLabel: "Undo",
      action: { kind: "undo_delete", noteId: undoDelete.noteId },
    };
  }
  if (draftSaved) {
    return {
      tone: "neutral",
      text: "Draft saved",
      actionLabel: "Reopen",
      action: { kind: "reopen_draft", noteId: draftSaved.noteId },
    };
  }
  return null;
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
    ...(msg.actionLabel && msg.onAction
      ? {
          actionLabel: msg.actionLabel,
          actionTone,
          action: { kind: "host_action", onAction: msg.onAction },
        }
      : {}),
  };
}

function selectVisibleBannerPill(
  input: StatusPillInput,
  unread: UnreadReplySummary | null,
): StatusPillModel | null {
  const effectiveBanner = selectEffectiveBanner(input);
  if (effectiveBanner && !isSeenThreadBanner(effectiveBanner, input)) {
    return selectBannerPill(effectiveBanner, unread);
  }
  return null;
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
  return pill.dismissKey && pill.dismissKey === input.dismissedWakeKey
    ? null
    : pill;
}

function selectHostStatusByKind(
  msg: HostStatusMessage | null | undefined,
  expected: "event" | "state" | "activity",
): StatusPillModel | null {
  if (!msg) return null;
  const kind = msg.kind ?? "event";
  return kind === expected ? formatHostStatusPill(msg) : null;
}

function selectAfterLiveStatus(
  input: StatusPillInput,
  pendingTargets: readonly PendingTarget[],
  ctx: {
    latestFailure: PendingTarget | null;
    unread: UnreadReplySummary | null;
  },
): StatusPillModel | null {
  return (
    selectToastPill(input.undoDelete, input.draftSaved) ??
    selectHostStatusByKind(input.hostStatus, "event") ??
    selectVisibleBannerPill(input, ctx.unread) ??
    (input.infoMessage ? { tone: "neutral", text: input.infoMessage } : null) ??
    selectFailurePill(input, ctx.latestFailure) ??
    selectWaitingPill(pendingTargets) ??
    selectHostStatusByKind(input.hostStatus, "state")
  );
}

export function selectStatusPill(
  input: StatusPillInput,
): StatusPillModel | null {
  const connectionPill = selectConnectionPill(input.connectionState);
  if (connectionPill) return connectionPill;
  if (input.sending) {
    return { tone: "accent", text: "Sending…", busy: true };
  }
  if (input.errorMessage) {
    return { tone: "warn", text: input.errorMessage };
  }

  const unread = listUnreadReplies(input);
  const pendingTargets = collectPendingTargets(input.feedback);
  const latestFailure = latestDeliveryFailure(pendingTargets);
  const liveStatus = selectLiveStatusPill(input.feedback, {
    latestFailure,
    unread,
  });
  if (liveStatus) return liveStatus;
  if (input.hostStatus?.kind === "activity") {
    return formatHostStatusPill(input.hostStatus);
  }

  return selectAfterLiveStatus(input, pendingTargets, {
    latestFailure,
    unread,
  });
}
