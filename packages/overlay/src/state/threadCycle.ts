/**
 * Pure U (global) and Shift+U (current target) thread/notification jump
 * selector: strictly unread items first (newest first), then cycling open
 * waiting-on-you threads where the last message is an un-reacted agent reply.
 */
import type { NotificationItem } from "@ryansaxe/pair-protocol";
import type { Thread } from "@ryansaxe/pair-protocol/overlay-types";
import type { RemoteEnrichedThread } from "../workbench/workbenchModel.ts";
import { notificationMatchesThread } from "./notifications.ts";

export type UnreadJumpScope = "global" | "target";

type UnreadJumpPick =
  | { readonly kind: "notification"; readonly notification: NotificationItem }
  | {
      readonly kind: "thread";
      readonly threadId: string;
      readonly targetId: string;
      readonly href: string | null;
      readonly isLocal: boolean;
      readonly isExternal: boolean;
      readonly unread: boolean;
    };

interface CandidateThread {
  readonly id: string;
  readonly targetId: string;
  readonly href: string | null;
  readonly isLocal: boolean;
  readonly isExternal: boolean;
  readonly unread: boolean;
  readonly waitingOnYou: boolean;
  readonly updatedAt: string;
}

export function isWaitingOnYouMessages(
  messages: readonly {
    readonly id: string;
    readonly author: "reviewer" | "agent";
    readonly ack?: boolean;
    readonly reactions?: readonly string[];
  }[],
  agreedMessageId?: string,
): boolean {
  const last = messages.at(-1);
  if (!last || last.author !== "agent" || last.ack === true) return false;
  if (agreedMessageId && agreedMessageId === last.id) return false;
  return !last.reactions || last.reactions.length === 0;
}

const compareNewestFirst = (
  a: { readonly updatedAt: string; readonly id: string },
  b: { readonly updatedAt: string; readonly id: string },
): number => b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id);

const threadToPick = (t: CandidateThread): UnreadJumpPick => ({
  kind: "thread",
  threadId: t.id,
  targetId: t.targetId,
  href: t.href,
  isLocal: t.isLocal,
  isExternal: t.isExternal,
  unread: t.unread,
});

function toRemoteCandidate(
  remote: RemoteEnrichedThread,
  local: Thread | undefined,
  ctx: { currentTargetId: string; unreadThreadIds: ReadonlySet<string> },
): CandidateThread | null {
  if (local ? local.resolved : remote.state === "resolved") return null;
  return {
    id: remote.id,
    targetId: remote.targetId,
    href: remote.href || null,
    isLocal: remote.targetId === ctx.currentTargetId,
    isExternal: remote.anchorType === "external",
    unread: local
      ? ctx.unreadThreadIds.has(local.id)
      : remote.state === "unread",
    waitingOnYou: isWaitingOnYouMessages(
      local ? local.messages : remote.messages,
      local?.agreedMessageId ?? remote.agreedMessageId,
    ),
    updatedAt: local?.updatedAt ?? remote.updatedAt,
  };
}

function collectOpenThreads(options: {
  readonly remoteThreads: readonly RemoteEnrichedThread[];
  readonly localThreads: readonly Thread[];
  readonly unreadThreadIds: ReadonlySet<string>;
  readonly currentTargetId: string;
}) {
  const localById = new Map(options.localThreads.map((t) => [t.id, t]));
  const seenKeys = new Set<string>();
  const allThreadIds = new Set<string>();
  const threads: CandidateThread[] = [];
  for (const remote of options.remoteThreads) {
    seenKeys.add(`${remote.targetId}:${remote.id}`);
    allThreadIds.add(remote.id);
    const local =
      remote.targetId === options.currentTargetId
        ? localById.get(remote.id)
        : undefined;
    const candidate = toRemoteCandidate(remote, local, options);
    if (candidate) threads.push(candidate);
  }
  for (const local of options.localThreads) {
    allThreadIds.add(local.id);
    if (
      local.resolved ||
      seenKeys.has(`${options.currentTargetId}:${local.id}`)
    ) {
      continue;
    }
    threads.push({
      id: local.id,
      targetId: options.currentTargetId,
      href: null,
      isLocal: true,
      isExternal: false,
      unread: options.unreadThreadIds.has(local.id),
      waitingOnYou: isWaitingOnYouMessages(
        local.messages,
        local.agreedMessageId,
      ),
      updatedAt: local.updatedAt,
    });
  }
  return { threads, allThreadIds };
}

export function pickNextUnreadOrWaitingTarget(options: {
  readonly remoteThreads: readonly RemoteEnrichedThread[];
  readonly localThreads: readonly Thread[];
  readonly unreadThreadIds: ReadonlySet<string>;
  readonly notifications: readonly NotificationItem[];
  readonly currentTargetId: string;
  readonly currentThreadId: string | null;
  readonly scope: UnreadJumpScope;
}): UnreadJumpPick | null {
  const { threads, allThreadIds } = collectOpenThreads(options);
  const inScope = (targetId: string): boolean =>
    options.scope === "global" || targetId === options.currentTargetId;
  const unreadEntries = [
    ...threads
      .filter((t) => t.unread && inScope(t.targetId))
      .map((t) => ({
        id: t.id,
        updatedAt: t.updatedAt,
        pick: threadToPick(t),
      })),
    ...options.notifications
      .filter(
        (n) =>
          n.unread &&
          !notificationMatchesThread(n, allThreadIds) &&
          inScope(n.targetId),
      )
      .map((n) => ({
        id: n.id,
        updatedAt: n.createdAt,
        pick: {
          kind: "notification",
          notification: n,
        } satisfies UnreadJumpPick,
      })),
  ].toSorted(compareNewestFirst);
  if (unreadEntries.length > 0) {
    const other = options.currentThreadId
      ? unreadEntries.find((e) => e.id !== options.currentThreadId)
      : undefined;
    return (other ?? unreadEntries[0])?.pick ?? null;
  }
  const waiting = threads
    .filter((t) => t.waitingOnYou && inScope(t.targetId))
    .toSorted(compareNewestFirst);
  const first = waiting[0];
  if (!first) return null;
  const idx = options.currentThreadId
    ? waiting.findIndex((t) => t.id === options.currentThreadId)
    : -1;
  return threadToPick(
    idx < 0 ? first : (waiting[(idx + 1) % waiting.length] ?? first),
  );
}
