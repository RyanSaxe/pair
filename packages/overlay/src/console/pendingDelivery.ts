/**
 * Feedback still waiting on the agent: which submissions and threads are
 * pending, which wake failed last, and which one the console waits on.
 */
import type {
  DeliveryReceipt,
  FeedbackState,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";
import type { WakeRetryRequest } from "../transport.ts";

export interface PendingTarget {
  readonly kind: "submission" | "thread";
  readonly timestamp: string;
  readonly receipt?: DeliveryReceipt;
  readonly retryTarget: WakeRetryRequest;
}

function toPendingThread(thread: Thread): PendingTarget | null {
  const last = thread.messages.at(-1);
  if (
    thread.resolved ||
    last?.author !== "reviewer" ||
    thread.acknowledgedMessageId === last.id
  ) {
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

export function collectPendingTargets(
  feedback: FeedbackState,
): PendingTarget[] {
  const threads = feedback.threads
    .map(toPendingThread)
    .filter((target) => target !== null);
  const sub = feedback.submissions.findLast((s) => !s.reply);
  if (!sub) return threads;
  return [
    {
      kind: "submission",
      timestamp: sub.delivery?.updatedAt ?? sub.createdAt,
      receipt: sub.delivery,
      retryTarget: { targetKind: "submission", targetId: sub.id },
    },
    ...threads,
  ];
}

/** The newest match. Ties go to the later target, so threads beat reviews. */
function findLatest(
  targets: readonly PendingTarget[],
  matches: (target: PendingTarget) => boolean,
): PendingTarget | null {
  let latest: PendingTarget | null = null;
  for (const target of targets) {
    if (!matches(target)) continue;
    if (!latest || target.timestamp >= latest.timestamp) latest = target;
  }
  return latest;
}

export const latestDeliveryFailure = (targets: readonly PendingTarget[]) =>
  findLatest(
    targets,
    ({ receipt }) =>
      receipt?.state === "wake_unavailable" || receipt?.state === "wake_failed",
  );

export const latestAwaitingReply = (targets: readonly PendingTarget[]) =>
  findLatest(
    targets,
    ({ kind, receipt }) =>
      receipt?.state === "waking" ||
      receipt?.state === "delivered" ||
      (kind === "submission" && receipt === undefined),
  );

export const pendingTargetKey = (target: PendingTarget): string =>
  `${target.kind}:${target.retryTarget.targetId}:${target.timestamp}`;

export function latestWakeFailure(feedback: FeedbackState): {
  readonly key: string;
  readonly receipt: DeliveryReceipt;
  readonly retryTarget: WakeRetryRequest;
} | null {
  const failure = latestDeliveryFailure(collectPendingTargets(feedback));
  if (!failure?.receipt) return null;
  return {
    key: pendingTargetKey(failure),
    receipt: failure.receipt,
    retryTarget: failure.retryTarget,
  };
}
