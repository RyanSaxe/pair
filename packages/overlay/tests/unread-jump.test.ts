import assert from "node:assert/strict";
import test from "node:test";
import type { NotificationItem } from "@ryansaxe/pair-protocol";
import type { RemoteEnrichedThread } from "../src/hooks/workbenchTypes.ts";
import { countUnifiedInboxItems } from "../src/state/notifications.ts";
import {
  isWaitingOnYouMessages,
  pickNextUnreadOrWaitingTarget,
} from "../src/state/threadCycle.ts";

function makeRemoteThread(
  overrides: Partial<RemoteEnrichedThread> & {
    id: string;
    targetId: string;
    updatedAt: string;
  },
): RemoteEnrichedThread {
  return {
    targetTitle: overrides.targetId,
    namespace: "default",
    href: `/s/${overrides.targetId}#thread=${overrides.id}`,
    state: "waiting",
    anchorType: "page",
    revision: 1,
    options: [],
    messages: [],
    createdAt: overrides.updatedAt,
    ...overrides,
  };
}

function makeNotif(
  overrides: Partial<NotificationItem> & {
    id: string;
    targetId: string;
    createdAt: string;
  },
): NotificationItem {
  return {
    providerId: "pair",
    namespace: "default",
    title: "Update",
    summary: "Summary",
    category: "round",
    href: `/s/${overrides.targetId}`,
    fallbackHref: `/s/${overrides.targetId}`,
    unread: true,
    ...overrides,
  };
}

void test("U (global) and Shift+U (target) jump to newest unread first, then cycle read Waiting-on-you threads", () => {
  const remoteUnreadOther = makeRemoteThread({
    id: "t-other-unread",
    targetId: "ses-other",
    state: "unread",
    updatedAt: "2026-12-21T10:05:00Z",
    messages: [
      {
        id: "m1",
        author: "agent",
        text: "New reply elsewhere",
        attachments: [],
        createdAt: "2026-12-21T10:05:00Z",
      },
    ],
  });
  const localUnread = makeRemoteThread({
    id: "t-local-unread",
    targetId: "ses-cur",
    state: "unread",
    updatedAt: "2026-12-21T10:02:00Z",
    messages: [
      {
        id: "m2",
        author: "agent",
        text: "Local unread reply",
        attachments: [],
        createdAt: "2026-12-21T10:02:00Z",
      },
    ],
  });
  const waitingCurNewer = makeRemoteThread({
    id: "t-wait-1",
    targetId: "ses-cur",
    state: "waiting",
    updatedAt: "2026-12-21T10:04:00Z",
    messages: [
      {
        id: "m3",
        author: "agent",
        text: "Read, no emoji reaction",
        attachments: [],
        createdAt: "2026-12-21T10:04:00Z",
      },
    ],
  });
  const waitingCurOlder = makeRemoteThread({
    id: "t-wait-2",
    targetId: "ses-cur",
    state: "waiting",
    updatedAt: "2026-12-21T10:01:00Z",
    messages: [
      {
        id: "m4",
        author: "agent",
        text: "Older read reply",
        attachments: [],
        createdAt: "2026-12-21T10:01:00Z",
      },
    ],
  });
  const reactedThread = makeRemoteThread({
    id: "t-reacted",
    targetId: "ses-cur",
    state: "waiting",
    updatedAt: "2026-12-21T10:09:00Z",
    messages: [
      {
        id: "m5",
        author: "agent",
        text: "Reacted reply",
        reactions: ["👍"],
        attachments: [],
        createdAt: "2026-12-21T10:09:00Z",
      },
    ],
  });
  const ackedThread = makeRemoteThread({
    id: "t-acked",
    targetId: "ses-cur",
    state: "waiting",
    updatedAt: "2026-12-21T10:10:00Z",
    messages: [
      {
        id: "m6",
        author: "agent",
        text: "",
        ack: true,
        attachments: [],
        createdAt: "2026-12-21T10:10:00Z",
      },
    ],
  });

  // Global U picks newest unread across all targets
  const globalPick = pickNextUnreadOrWaitingTarget({
    remoteThreads: [
      remoteUnreadOther,
      localUnread,
      waitingCurNewer,
      reactedThread,
    ],
    localThreads: [],
    unreadThreadIds: new Set(["t-local-unread"]),
    notifications: [],
    currentTargetId: "ses-cur",
    currentThreadId: null,
    scope: "global",
  });
  assert.equal(globalPick?.kind, "thread");
  assert.equal(globalPick.threadId, "t-other-unread");

  // Target Shift+U picks unread strictly inside current target
  const targetPick = pickNextUnreadOrWaitingTarget({
    remoteThreads: [remoteUnreadOther, localUnread, waitingCurNewer],
    localThreads: [],
    unreadThreadIds: new Set(["t-local-unread"]),
    notifications: [],
    currentTargetId: "ses-cur",
    currentThreadId: null,
    scope: "target",
  });
  assert.equal(targetPick?.kind, "thread");
  assert.equal(targetPick.threadId, "t-local-unread");

  // With zero unread items in scope, cycles read Waiting-on-you threads (skipping reacted & acked)
  const fallbackFirst = pickNextUnreadOrWaitingTarget({
    remoteThreads: [
      waitingCurOlder,
      waitingCurNewer,
      reactedThread,
      ackedThread,
    ],
    localThreads: [],
    unreadThreadIds: new Set(),
    notifications: [],
    currentTargetId: "ses-cur",
    currentThreadId: null,
    scope: "target",
  });
  assert.equal(fallbackFirst?.kind, "thread");
  assert.equal(fallbackFirst.threadId, "t-wait-1");

  const fallbackSecond = pickNextUnreadOrWaitingTarget({
    remoteThreads: [
      waitingCurOlder,
      waitingCurNewer,
      reactedThread,
      ackedThread,
    ],
    localThreads: [],
    unreadThreadIds: new Set(),
    notifications: [],
    currentTargetId: "ses-cur",
    currentThreadId: "t-wait-1",
    scope: "target",
  });
  assert.equal(fallbackSecond?.kind, "thread");
  assert.equal(fallbackSecond.threadId, "t-wait-2");

  // Standalone unread notification beats older unread thread when global
  const notifPick = pickNextUnreadOrWaitingTarget({
    remoteThreads: [localUnread],
    localThreads: [],
    unreadThreadIds: new Set(["t-local-unread"]),
    notifications: [
      makeNotif({
        id: "n-new",
        targetId: "ses-other",
        createdAt: "2026-12-21T10:15:00Z",
      }),
    ],
    currentTargetId: "ses-cur",
    currentThreadId: null,
    scope: "global",
  });
  assert.equal(notifPick?.kind, "notification");
  assert.equal(notifPick.notification.id, "n-new");

  // Bell/Inbox count counts strictly unread items, never read Waiting-on-you threads
  assert.equal(isWaitingOnYouMessages(waitingCurNewer.messages), true);
  assert.equal(isWaitingOnYouMessages(reactedThread.messages), false);
  assert.equal(isWaitingOnYouMessages(ackedThread.messages), false);
  assert.equal(
    countUnifiedInboxItems({
      threads: [
        { id: "t-wait-1", targetId: "ses-cur", resolved: false, unread: false },
        { id: "t-wait-2", targetId: "ses-cur", resolved: false, unread: false },
      ],
      notifications: [],
    }),
    0,
  );
});
