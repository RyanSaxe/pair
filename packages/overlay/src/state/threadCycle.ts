/**
 * Pure U (global) and Shift+U (current target) thread/notification jump
 * selector:
 * 1. Strictly unread items first (unread threads + standalone unread
 *    notifications), newest first.
 * 2. When no unread items exist in scope, cycles open threads where the last
 *    message is from the agent (not a bare ack) and has no emoji reaction.
 */
import type { NotificationItem } from "@ryansaxe/pair-protocol";
import type { Thread } from "@ryansaxe/pair-protocol/overlay-types";
import type { RemoteEnrichedThread } from "../hooks/workbenchTypes.ts";
import { notificationMatchesThread } from "./notifications.ts";

export type UnreadJumpScope = "global" | "target";

export interface WaitingOnYouMessageLike {
  readonly id: string;
  readonly author: "reviewer" | "agent";
  readonly ack?: boolean;
  readonly reactions?: readonly string[];
}

export function isWaitingOnYouMessages(
  messages: readonly WaitingOnYouMessageLike[],
  agreedMessageId?: string,
): boolean {
  const last = messages.at(-1);
  if (!last || last.author !== "agent") return false;
  if (last.ack === true) return false;
  if (agreedMessageId && agreedMessageId === last.id) return false;
  return !last.reactions || last.reactions.length === 0;
}

export type UnreadJumpPick =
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

interface UnifiedCandidateThread {
  readonly id: string;
  readonly targetId: string;
  readonly href: string | null;
  readonly isLocal: boolean;
  readonly isExternal: boolean;
  readonly unread: boolean;
  readonly waitingOnYou: boolean;
  readonly updatedAt: string;
}

function compareNewestFirst(
  a: { readonly updatedAt: string; readonly id: string },
  b: { readonly updatedAt: string; readonly id: string },
): number {
  const byTime = b.updatedAt.localeCompare(a.updatedAt);
  if (byTime !== 0) return byTime;
  return b.id.localeCompare(a.id);
}

function buildRemoteCandidate(
  remote: RemoteEnrichedThread,
  local: Thread | undefined,
  ctx: {
    readonly currentTargetId: string;
    readonly unreadThreadIds: ReadonlySet<string>;
  },
): UnifiedCandidateThread | null {
  const resolved = local ? local.resolved : remote.state === "resolved";
  if (resolved) return null;
  const isLocal = remote.targetId === ctx.currentTargetId;
  const unread = local
    ? ctx.unreadThreadIds.has(local.id)
    : remote.state === "unread";
  const messages = local ? local.messages : remote.messages;
  const agreedId = local?.agreedMessageId ?? remote.agreedMessageId;
  return {
    id: remote.id,
    targetId: remote.targetId,
    href: remote.href || null,
    isLocal,
    isExternal: remote.anchorType === "external",
    unread,
    waitingOnYou: isWaitingOnYouMessages(messages, agreedId),
    updatedAt: local?.updatedAt ?? remote.updatedAt,
  };
}

function buildLocalCandidate(
  local: Thread,
  ctx: {
    readonly currentTargetId: string;
    readonly unreadThreadIds: ReadonlySet<string>;
  },
): UnifiedCandidateThread | null {
  if (local.resolved) return null;
  return {
    id: local.id,
    targetId: ctx.currentTargetId,
    href: null,
    isLocal: true,
    isExternal: false,
    unread: ctx.unreadThreadIds.has(local.id),
    waitingOnYou: isWaitingOnYouMessages(local.messages, local.agreedMessageId),
    updatedAt: local.updatedAt,
  };
}

function collectOpenThreads(options: {
  readonly remoteThreads: readonly RemoteEnrichedThread[];
  readonly localThreads: readonly Thread[];
  readonly unreadThreadIds: ReadonlySet<string>;
  readonly currentTargetId: string;
}): {
  readonly threads: UnifiedCandidateThread[];
  readonly allThreadIds: Set<string>;
} {
  const localById = new Map(options.localThreads.map((t) => [t.id, t]));
  const seenKeys = new Set<string>();
  const allThreadIds = new Set<string>();
  const threads: UnifiedCandidateThread[] = [];
  const ctx = {
    currentTargetId: options.currentTargetId,
    unreadThreadIds: options.unreadThreadIds,
  };

  for (const remote of options.remoteThreads) {
    seenKeys.add(`${remote.targetId}:${remote.id}`);
    allThreadIds.add(remote.id);
    const local =
      remote.targetId === options.currentTargetId
        ? localById.get(remote.id)
        : undefined;
    const candidate = buildRemoteCandidate(remote, local, ctx);
    if (candidate) threads.push(candidate);
  }

  for (const local of options.localThreads) {
    allThreadIds.add(local.id);
    const key = `${options.currentTargetId}:${local.id}`;
    if (seenKeys.has(key)) continue;
    const candidate = buildLocalCandidate(local, ctx);
    if (candidate) threads.push(candidate);
  }

  return { threads, allThreadIds };
}

function matchesScope(
  targetId: string,
  currentTargetId: string,
  scope: UnreadJumpScope,
): boolean {
  return scope === "global" || targetId === currentTargetId;
}

function threadToPick(thread: UnifiedCandidateThread): UnreadJumpPick {
  return {
    kind: "thread",
    threadId: thread.id,
    targetId: thread.targetId,
    href: thread.href,
    isLocal: thread.isLocal,
    isExternal: thread.isExternal,
    unread: thread.unread,
  };
}

interface RankedUnreadEntry {
  readonly id: string;
  readonly updatedAt: string;
  readonly pick: UnreadJumpPick;
}

function collectUnreadThreadEntries(
  threads: readonly UnifiedCandidateThread[],
  currentTargetId: string,
  scope: UnreadJumpScope,
): RankedUnreadEntry[] {
  return threads
    .filter(
      (thread) =>
        thread.unread && matchesScope(thread.targetId, currentTargetId, scope),
    )
    .map((thread) => ({
      id: thread.id,
      updatedAt: thread.updatedAt,
      pick: threadToPick(thread),
    }));
}

function collectUnreadNotificationEntries(options: {
  readonly notifications: readonly NotificationItem[];
  readonly allThreadIds: ReadonlySet<string>;
  readonly currentTargetId: string;
  readonly scope: UnreadJumpScope;
}): RankedUnreadEntry[] {
  return options.notifications
    .filter(
      (notif) =>
        notif.unread &&
        !notificationMatchesThread(notif, options.allThreadIds) &&
        matchesScope(notif.targetId, options.currentTargetId, options.scope),
    )
    .map((notif) => ({
      id: notif.id,
      updatedAt: notif.createdAt,
      pick: { kind: "notification", notification: notif },
    }));
}

function pickMostRecentUnread(options: {
  readonly threads: readonly UnifiedCandidateThread[];
  readonly notifications: readonly NotificationItem[];
  readonly allThreadIds: ReadonlySet<string>;
  readonly currentTargetId: string;
  readonly currentThreadId: string | null;
  readonly scope: UnreadJumpScope;
}): UnreadJumpPick | null {
  const entries = [
    ...collectUnreadThreadEntries(
      options.threads,
      options.currentTargetId,
      options.scope,
    ),
    ...collectUnreadNotificationEntries(options),
  ];
  if (entries.length === 0) return null;
  const sorted = entries.toSorted(compareNewestFirst);
  const other = options.currentThreadId
    ? sorted.find((entry) => entry.id !== options.currentThreadId)
    : undefined;
  return (other ?? sorted[0])?.pick ?? null;
}

function cycleWaitingOnYouThread(options: {
  readonly threads: readonly UnifiedCandidateThread[];
  readonly currentTargetId: string;
  readonly currentThreadId: string | null;
  readonly scope: UnreadJumpScope;
}): UnreadJumpPick | null {
  const waiting = options.threads
    .filter(
      (thread) =>
        thread.waitingOnYou &&
        matchesScope(thread.targetId, options.currentTargetId, options.scope),
    )
    .toSorted(compareNewestFirst);
  const first = waiting[0];
  if (!first) return null;
  if (!options.currentThreadId) return threadToPick(first);
  const curIdx = waiting.findIndex((t) => t.id === options.currentThreadId);
  if (curIdx < 0) return threadToPick(first);
  const next = waiting[(curIdx + 1) % waiting.length] ?? first;
  return threadToPick(next);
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
  const unreadPick = pickMostRecentUnread({
    threads,
    notifications: options.notifications,
    allThreadIds,
    currentTargetId: options.currentTargetId,
    currentThreadId: options.currentThreadId,
    scope: options.scope,
  });
  if (unreadPick) return unreadPick;
  return cycleWaitingOnYouThread({
    threads,
    currentTargetId: options.currentTargetId,
    currentThreadId: options.currentThreadId,
    scope: options.scope,
  });
}
