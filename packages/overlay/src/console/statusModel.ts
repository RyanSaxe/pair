/**
 * Picks the console's status: one priority order over the pills that apply,
 * with the rest stacked under the primary pill as shelves.
 */
import type { FeedbackState } from "@ryansaxe/pair-protocol/overlay-types";
import {
  collectPendingTargets,
  latestDeliveryFailure,
  type PendingTarget,
} from "./pendingDelivery.ts";
import {
  findUnreadReply,
  isOffline,
  selectBannerPill,
  selectBlockingPill,
  selectFailurePill,
  selectHostPill,
  selectHostStatePill,
  selectLivePill,
  selectNoticePill,
  selectOfflinePill,
  selectRevisionPill,
  selectSentPill,
  selectUnreadCue,
  selectWaitingPill,
  type UnreadReplySummary,
} from "./statusPills.ts";
import { groupRunsForDrawer } from "./statusRuns.ts";
import type { StatusPillInput, StatusPillModel } from "./statusTypes.ts";

export { latestWakeFailure } from "./pendingDelivery.ts";
export { nextCalmClockDelayMs } from "./statusRuns.ts";
export {
  SENT_TOAST_DURATION_MS,
  UNDO_DELETE_DURATION_MS,
  type StatusBanner,
  type StatusPillAction,
  type StatusPillModel,
  type StatusShelfItem,
  type UndoDeleteToast,
} from "./statusTypes.ts";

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
  nowMs: number = Date.now(),
): StatusPillModel | null {
  if (isOffline(liveness)) return null;
  const recentDone = groupRunsForDrawer(feedback, nowMs)
    .filter((run) => run.state === "done")
    .slice(0, 6);
  return {
    tone: "neutral",
    text: "No agents working",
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
  if (live?.busy) {
    return stackPills([live, failurePill, hostState, revision, notice, sent]);
  }
  if (notice) return notice;
  const stopped = live?.tone === "danger" ? live : null;
  const offline = selectOfflinePill(input);
  const standing = stackPills([
    stopped,
    revision,
    failurePill,
    offline,
    hostState,
  ]);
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
