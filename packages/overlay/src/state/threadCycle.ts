/**
 * Three-tier priority thread cycling for N / Shift+N:
 * 1. Unread threads (agent replied since last viewed)
 * 2. Agent last responded (reviewer has not given thumbs-up on that reply)
 * 3. Reviewer last responded, or reviewer gave thumbs-up on the latest agent reply
 * Within each tier, newest updatedAt comes first.
 */
import type { Thread } from "@ryansaxe/pair-protocol/overlay-types";
import { anchorMatchesRoute } from "../route.ts";

export type ThreadPriorityTier = 1 | 2 | 3;

export function threadPriorityTier(
  thread: Thread,
  unreadThreadIds: ReadonlySet<string>,
): ThreadPriorityTier {
  if (unreadThreadIds.has(thread.id) || thread.unread) return 1;
  const last = thread.messages.at(-1);
  if (last?.author === "agent" && thread.agreedMessageId !== last.id) {
    return 2;
  }
  return 3;
}

export function sortThreadsByPriority(
  threads: readonly Thread[],
  unreadThreadIds: ReadonlySet<string>,
): Thread[] {
  const open = threads.filter((t) => !t.resolved);
  return open.toSorted((a, b) => {
    const ta = threadPriorityTier(a, unreadThreadIds);
    const tb = threadPriorityTier(b, unreadThreadIds);
    if (ta !== tb) return ta - tb;
    const byUpdated = b.updatedAt.localeCompare(a.updatedAt);
    if (byUpdated !== 0) return byUpdated;
    return b.id.localeCompare(a.id);
  });
}

function shouldJumpToUnread(
  first: Thread,
  current: Thread,
  unreadThreadIds: ReadonlySet<string>,
): boolean {
  if (first.id === current.id) return false;
  return (
    threadPriorityTier(first, unreadThreadIds) === 1 &&
    threadPriorityTier(current, unreadThreadIds) > 1
  );
}

function scopeThreadsToRoute(
  threads: readonly Thread[],
  currentRoute?: string,
  artifactId?: string,
): readonly Thread[] {
  if (currentRoute === undefined) return threads;
  return threads.filter((t) =>
    anchorMatchesRoute(t.anchor, currentRoute, artifactId),
  );
}

export function pickNextPriorityThread(options: {
  threads: readonly Thread[];
  unreadThreadIds: ReadonlySet<string>;
  currentThreadId: string | null;
  delta: 1 | -1;
  currentRoute?: string;
  artifactId?: string;
}): Thread | null {
  const scoped = scopeThreadsToRoute(
    options.threads,
    options.currentRoute,
    options.artifactId,
  );
  const ordered = sortThreadsByPriority(scoped, options.unreadThreadIds);
  const first = ordered[0];
  if (!first) return null;
  const idx = options.currentThreadId
    ? ordered.findIndex((t) => t.id === options.currentThreadId)
    : -1;
  if (idx < 0) return options.delta > 0 ? first : (ordered.at(-1) ?? first);
  const current = ordered[idx];
  if (
    options.delta > 0 &&
    current &&
    shouldJumpToUnread(first, current, options.unreadThreadIds)
  ) {
    return first;
  }
  const len = ordered.length;
  const nextIdx = (((idx + options.delta) % len) + len) % len;
  return ordered[nextIdx] ?? first;
}
