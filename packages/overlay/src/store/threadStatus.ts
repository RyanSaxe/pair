/** Status line and delivery-failure state shown under a thread. */
import {
  isDeliveredReviewerFallback,
  resolveThreadActiveStatus,
} from "@ryansaxe/pair-protocol/format";
import type {
  DeliveryReceipt,
  FeedbackState,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";
import { OPTIMISTIC_ID_PREFIX } from "./optimisticFeedback.ts";

interface DeliveredMessage {
  readonly author: "reviewer" | "agent";
  readonly delivery?: DeliveryReceipt;
}

/** Statuses that stop being news once the agent has replied. */
const AGENT_REPLIED_SUPPRESSED_STATUSES = new Set([
  "Sent to agent",
  "Woke agent",
  "Waiting for agent…",
]);

export function isWakeDeliveryFailed(
  msg: DeliveredMessage | undefined,
): boolean {
  const state = msg?.author === "reviewer" ? msg.delivery?.state : undefined;
  return state === "wake_failed" || state === "wake_unavailable";
}

export function resolveVisibleStatusText(
  messages: readonly DeliveredMessage[],
  statusText?: string,
): string | undefined {
  const lastMsg = messages.at(-1);
  if (!statusText || isWakeDeliveryFailed(lastMsg)) return undefined;
  return lastMsg?.author === "agent" &&
    AGENT_REPLIED_SUPPRESSED_STATUSES.has(statusText)
    ? undefined
    : statusText;
}

type StatusSource = Pick<
  NonNullable<FeedbackState["status"]>,
  "targetId" | "text" | "state"
>;
interface StatusContext {
  readonly artifactId?: string;
  readonly runs?: FeedbackState["runs"];
}

export function activeThreadStatus(
  target:
    | { readonly kind: "thread"; readonly thread: Thread }
    | { readonly kind: "new" | "note" }
    | null,
  status?: StatusSource,
  context?: StatusContext,
): string | undefined {
  return target?.kind === "thread"
    ? resolveThreadStatus(target.thread, status, context)
    : undefined;
}

function resolveThreadStatus(
  thread: Thread,
  status: StatusSource | undefined,
  context: StatusContext | undefined,
): string | undefined {
  if (thread.id.startsWith(OPTIMISTIC_ID_PREFIX)) return "Sending…";
  const lastMsg = thread.messages.at(-1);
  if (isWakeDeliveryFailed(lastMsg)) return undefined;
  const author = lastMsg?.author;
  const deliveryState = lastMsg?.delivery?.state;
  if (lastMsg?.id.startsWith(OPTIMISTIC_ID_PREFIX)) {
    return isDeliveredReviewerFallback(author, deliveryState)
      ? "Sent to agent"
      : undefined;
  }
  return resolveThreadActiveStatus({
    threadId: thread.id,
    lastAuthor: author,
    lastDeliveryState: deliveryState,
    status,
    ...context,
  });
}
