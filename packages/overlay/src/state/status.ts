/**
 * Pure status pill priority selector, unread reply key derivation, wake
 * failure lookup, and harness display-name formatter.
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
} from "./consoleModel.ts";
import { readStorageJson, writeStorageJson } from "./storage.ts";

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

/** Flat, non-recursive shelf notice attached beneath the primary console row. */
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
  readonly persistent?: boolean;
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

export interface SeenRepliesState {
  threads: Record<string, string>;
  submissionReplyId: string | null;
}

export interface WakeFailureSummary {
  key: string;
  receipt: DeliveryReceipt;
  retryTarget: WakeRetryRequest;
}

// ── Seen replies & delivery receipts ──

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

export function readSeenState(artifactId: string): SeenRepliesState {
  const empty: SeenRepliesState = { threads: {}, submissionReplyId: null };
  const parsed = readStorageJson("session", `pair-mcp:seen:${artifactId}`);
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
}

export function writeSeenState(
  artifactId: string,
  next: SeenRepliesState,
): void {
  writeStorageJson("session", `pair-mcp:seen:${artifactId}`, next);
}

function patchThreadDelivery(
  thread: Thread,
  receipt: DeliveryReceipt,
  messageId?: string,
): Thread {
  let idx = messageId
    ? thread.messages.findIndex((m) => m.id === messageId)
    : -1;
  if (idx === -1 && !messageId) {
    for (let i = thread.messages.length - 1; i >= 0; i -= 1) {
      if (thread.messages[i]?.author === "reviewer") {
        idx = i;
        break;
      }
    }
  }
  if (idx === -1) return thread;
  return {
    ...thread,
    messages: thread.messages.map((msg, i) =>
      i === idx ? { ...msg, delivery: receipt } : msg,
    ),
  };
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
  return (
    HARNESS_LABELS[key] ??
    harness
      .trim()
      .split(/[-_\s]+/)
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(" ")
  );
}

// ── Pending targets & wake failure ──

interface PendingTarget {
  kind: "submission" | "thread";
  timestamp: string;
  receipt?: DeliveryReceipt;
  retryTarget: WakeRetryRequest;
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
  return thread.acknowledgedMessageId === last.id ? null : last;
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
    if (!latest || item.timestamp >= latest.timestamp) latest = item;
  }
  return latest;
}

function latestDeliveryFailure(
  targets: readonly PendingTarget[],
): PendingTarget | null {
  return pickLatest(
    targets.filter(
      (t) =>
        t.receipt?.state === "wake_unavailable" ||
        t.receipt?.state === "wake_failed",
    ),
  );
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

// ── Priority status pill selection ──

interface UnreadReplySummary {
  threadId: string;
  number: number;
  count: number;
  latestKey: string;
}

function hasAgentReplyAfterReviewer(thread: Thread): boolean {
  if (thread.resolved || !thread.unread) return false;
  const last = thread.messages.at(-1);
  return (
    last?.author === "agent" &&
    thread.messages.some((msg) => msg.author === "reviewer")
  );
}

function listUnreadReplies(input: StatusPillInput): UnreadReplySummary | null {
  const unreadIds = computeUnreadThreadIds(
    input.feedback,
    input.seenThreadReplyKeys ?? {},
    input.openThreadId,
  );
  if (unreadIds.size === 0) return null;
  const first = input.feedback.threads
    .filter((t) => unreadIds.has(t.id) && hasAgentReplyAfterReviewer(t))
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

function isStatusSupersededByFailure(
  feedback: FeedbackState,
  latestFailure: PendingTarget | null,
): boolean {
  if (!latestFailure) return false;
  if (
    Object.values(feedback.runs ?? {}).some(
      (run) => run.updatedAt >= latestFailure.timestamp,
    )
  ) {
    return false;
  }
  const { status } = feedback;
  if (!status?.text || status.text === "Waiting for agent…") return true;
  return status.updatedAt < latestFailure.timestamp;
}

function toneForCalmStatus(kind: CalmStatusSummary["kind"]): StatusPillTone {
  if (kind === "done") return "ok";
  if (kind === "waiting_for_you") return "warn";
  return kind === "error" ? "danger" : "accent";
}

function buildCalmPill(summary: CalmStatusSummary): StatusPillModel {
  const { elapsed } = summary;
  return {
    tone: toneForCalmStatus(summary.kind),
    text: formatCalmPillText(summary.label, elapsed),
    shortText: formatCalmMobileText(summary.mobileLabel, elapsed),
    ...(elapsed
      ? {
          calmLabel: summary.label,
          elapsedText: elapsed.text,
          elapsedIsJustNow: elapsed.isJustNow,
        }
      : {}),
    busy: summary.kind === "working" || summary.kind === "multi_working",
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
  const pill = buildCalmPill(summary);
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

function isDismissed(key: string | undefined, input: StatusPillInput): boolean {
  if (!key) return false;
  return (
    input.dismissedWakeKey === key || input.dismissedStates?.has(key) === true
  );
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
  if (isDismissed(dismissKey, input)) return null;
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
    persistent: true,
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
  if (isDismissed(dismissKey, input)) return null;
  return {
    ...formatHostStatusPill(msg),
    ...(dismissKey ? { dismissKey } : {}),
    persistent: true,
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
  if (latest.kind === "thread") {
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
            actionTone: "accent" as const,
            action: { kind: "open_thread" as const, threadId },
          }),
    };
  }
  return {
    tone: "accent",
    text: harness
      ? `Sent to ${formatHarness(harness)} · Waiting for reply…`
      : "Waiting on agent · Review",
    shortText: "Waiting on agent · Review",
    busy: true,
  };
}

function isSeenThreadBanner(
  banner: Extract<StatusBanner, { kind: "thread_reply" }>,
  input: StatusPillInput,
): boolean {
  if (input.openThreadId === banner.threadId) return true;
  const thread = input.feedback.threads.find((t) => t.id === banner.threadId);
  if (!thread || !thread.unread) return true;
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
  if (banner.kind === "thread_reply") {
    if (isSeenThreadBanner(banner, input)) return null;
    const suffix =
      unread && unread.count > 1 ? ` (${unread.count} unread)` : "";
    return {
      tone: "accent",
      text: `Thread #${banner.threadNumber} replied${suffix}`,
      actionLabel: `Jump to #${banner.threadNumber} ↗`,
      actionTone: "accent",
      action: { kind: "open_thread", threadId: banner.threadId },
    };
  }
  return { tone: "ok", text: banner.summary, action: { kind: "open_sheet" } };
}

function selectUnreadReplyCue(
  input: StatusPillInput,
  unread: UnreadReplySummary | null,
): StatusPillModel | null {
  if (!unread) return null;
  const dismissKey = `unread:${unread.threadId}:${unread.latestKey}`;
  if (isDismissed(dismissKey, input)) return null;
  const suffix = unread.count > 1 ? ` (${unread.count} unread)` : "";
  return {
    tone: "accent",
    text: `Thread #${unread.number} replied${suffix}`,
    actionLabel: "Open ↗",
    actionTone: "accent",
    action: { kind: "open_thread", threadId: unread.threadId },
    dismissKey,
    persistent: true,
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

function combineStates(
  states: readonly StatusPillModel[],
): StatusPillModel | null {
  const [first, ...rest] = states;
  return first ? attachShelves(first, rest) : null;
}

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
    persistent: true,
    ...(recentDone.length > 0 ? { runs: recentDone, drawerEnabled: true } : {}),
  };
}

function selectBlockingStatus(input: StatusPillInput): StatusPillModel | null {
  if (input.connectionState === "offline") {
    return { tone: "warn", text: "Disconnected · Reconnecting…", busy: true };
  }
  if (input.connectionState === "reconnecting") {
    return { tone: "warn", text: "Reconnecting…", busy: true };
  }
  return input.sending
    ? { tone: "accent", text: "Sending…", busy: true }
    : null;
}

function selectNoticeStatus(input: StatusPillInput): StatusPillModel | null {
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

function selectPersistentGroups(
  input: StatusPillInput,
  ctx: {
    readonly latestFailure: PendingTarget | null;
    readonly unread: UnreadReplySummary | null;
  },
): {
  readonly revisionReady: StatusPillModel | null;
  readonly urgent: readonly StatusPillModel[];
  readonly passive: readonly StatusPillModel[];
} {
  const revisionReady = selectRevisionReadyState(input, ctx.unread);
  const urgent = [
    revisionReady,
    selectFailurePill(input, ctx.latestFailure),
  ].filter((s): s is StatusPillModel => s !== null);
  const passive = [
    selectOfflineState(input),
    selectHostPersistentState(input),
  ].filter((s): s is StatusPillModel => s !== null);
  return { revisionReady, urgent, passive };
}

function isWaitingSuppressed(
  input: StatusPillInput,
  latestFailure: PendingTarget | null,
): boolean {
  return (
    input.liveness === "offline" ||
    input.liveness === "archived" ||
    latestFailure?.receipt?.state === "wake_unavailable"
  );
}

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

export function selectStatusPill(
  input: StatusPillInput,
): StatusPillModel | null {
  const blocking = selectBlockingStatus(input);
  if (blocking) return blocking;

  const notice = selectNoticeStatus(input);
  const unread = listUnreadReplies(input);
  const pending = collectPendingTargets(input.feedback);
  const latestFailure = latestDeliveryFailure(pending);
  const liveStatus = selectLiveStatusPill(input.feedback, {
    latestFailure,
    unread,
    nowMs: input.nowMs ?? Date.now(),
  });
  const feedbackSent = selectFeedbackSentPill(input.banner);

  if (liveStatus?.busy) {
    return attachShelves(liveStatus, [
      selectHostPersistentState(input),
      selectRevisionReadyState(input, unread),
      notice,
      feedbackSent,
    ]);
  }
  if (notice) return notice;

  const { revisionReady, urgent, passive } = selectPersistentGroups(input, {
    latestFailure,
    unread,
  });
  if (revisionReady) return combineStates([...urgent, ...passive]);

  const nonBusy = [
    selectVisibleTransientBanner(input, unread),
    feedbackSent,
    liveStatus,
    input.hostStatus?.kind === "activity"
      ? formatHostStatusPill(input.hostStatus)
      : null,
  ].find((item) => item !== null);
  return (
    nonBusy ??
    selectFallbackStatus(input, {
      pending,
      latestFailure,
      unread,
      urgent,
      passive,
    })
  );
}
