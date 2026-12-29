import assert from "node:assert/strict";
import test from "node:test";
import type { FeedbackState } from "@ryansaxe/pair-protocol/overlay-types";
import { openFeedbackSelection } from "../src/store/anchorReveal.ts";
import {
  coalesceActivity,
  countActionableActivity,
} from "../src/state/notifications.ts";
import {
  computeHubUnseenDelta,
  notificationMatchesThread,
  reconcileMarkedReadNotifications,
  shouldSendThreadReadAck,
} from "../src/state/seenStore.ts";
import type { OverlayAction, OverlayTransport } from "../src/transport.ts";
import { deriveHubs, pickBulkArchivable } from "../src/workbench/hubModel.ts";
import { summarizeUnifiedThreads } from "../src/workbench/workbenchModel.ts";

function makeTransport(send: OverlayTransport["send"]): OverlayTransport {
  return {
    send,
    subscribe: () => () => undefined,
    fetchFeedback: async () => ({
      artifactId: "art-1",
      lastEventId: 1,
      notes: [],
      threads: [],
      submissions: [],
      inputs: {},
    }),
    retryWake: async () => ({
      state: "delivered",
      updatedAt: "2026-12-12T10:00:00Z",
    }),
  };
}

void test("countActionableActivity deduplicates threads, respects attention semantics, and coalesces only explicit links", () => {
  const ts = "2026-12-12T10:00:00Z";
  const ts2 = "2026-12-12T10:01:00Z";
  const unifiedThreads = summarizeUnifiedThreads({
    remoteThreads: [
      {
        id: "th-ask-1",
        targetId: "ask-1",
        namespace: "payments",
        targetTitle: "Ask",
        href: "/?inbox=1&thread=th-ask-1",
        anchorType: "external",
        options: [{ id: "a", label: "Yes" }],
        state: "unread",
        updatedAt: ts,
        messages: [
          {
            id: "m1",
            author: "agent",
            markdown: "Ship?",
            attachments: [],
            createdAt: ts,
          },
        ],
      },
      {
        id: "th-local-1",
        targetId: "pair-1",
        namespace: "pair",
        targetTitle: "Pair",
        href: "/s/pair-1/p/overview#thread=th-local-1",
        anchorType: "text",
        options: [],
        state: "unread",
        updatedAt: ts,
        messages: [],
      },
    ],
    localThreads: [],
    artifactId: "pair-1",
    unreadThreadIds: new Set(["th-local-1"]),
  });

  const baseNotif = {
    providerId: "pair",
    namespace: "pair",
    targetId: "pair-1",
    summary: "Summary",
    fallbackHref: "/s/pair-1",
    unread: true,
    createdAt: ts,
  };
  const notifications = [
    {
      ...baseNotif,
      id: "n-1",
      title: "R",
      href: "/s/pair-1/p/overview#thread=th-local-1",
      category: "reply",
    },
    {
      ...baseNotif,
      id: "n-2",
      targetId: "ask-1",
      title: "A",
      href: "/?inbox=1&thread=th-ask-1",
      category: "reply",
    },
    {
      ...baseNotif,
      id: "n-review-read",
      title: "Needs review",
      href: "/s/pair-1/work",
      category: "status",
      attention: "review" as const,
      groupKey: "work:1",
      threadId: "th-local-1",
      statusLabel: "Ready",
      unread: false,
    },
    {
      ...baseNotif,
      id: "n-quiet",
      title: "Finished quietly",
      href: "/s/pair-1/work",
      category: "status",
      attention: "quiet" as const,
      statusLabel: "Done",
      unread: true,
    },
    {
      ...baseNotif,
      id: "n-linked-1",
      title: "Linked update 1",
      href: "/s/pair-1/work",
      category: "status",
      groupKey: "grp:a",
      threadId: "th-local-1",
      createdAt: ts,
    },
    {
      ...baseNotif,
      id: "n-unkeyed-1",
      title: "Standalone A",
      href: "/s/pair-1",
      category: "reply",
      createdAt: ts,
    },
    {
      ...baseNotif,
      id: "n-unkeyed-2",
      title: "Standalone B",
      href: "/s/pair-1",
      category: "reply",
      createdAt: ts2,
    },
  ];

  assert.equal(
    countActionableActivity({ threads: unifiedThreads, notifications }),
    4,
  );
  const unreadReviewNotifications = notifications.map((n) =>
    n.id === "n-review-read" ? { ...n, unread: true } : n,
  );
  assert.equal(
    countActionableActivity({
      threads: unifiedThreads,
      notifications: unreadReviewNotifications,
    }),
    5,
  );

  const coalesced = coalesceActivity({
    threads: unifiedThreads,
    notifications,
  });
  const localThread = coalesced.threads.find(
    (entry) => entry.thread.id === "th-local-1",
  );
  assert.deepEqual(
    localThread?.updates.map((u) => u.id),
    ["n-linked-1"],
  );
  assert.equal(
    coalesced.standalone.some((g) => g.latest.id === "n-review-read"),
    true,
  );
  assert.equal(
    coalesced.standalone.some((g) => g.latest.id === "n-unkeyed-1"),
    true,
  );
  assert.equal(
    coalesced.standalone.some((g) => g.latest.id === "n-unkeyed-2"),
    true,
  );
});

void test("read-state acknowledgements are sent only for unread threads, deduplicated per message, and retried after failed ack", async () => {
  const acked = new Map<string, string>();
  assert.equal(
    shouldSendThreadReadAck({
      threadId: "th-1",
      messageId: "m-2",
      isUnread: false,
      ackedByThread: acked,
    }),
    false,
  );
  assert.equal(
    shouldSendThreadReadAck({
      threadId: "th-1",
      messageId: "m-2",
      isUnread: true,
      ackedByThread: acked,
    }),
    true,
  );
  acked.set("th-1", "m-2");
  assert.equal(
    shouldSendThreadReadAck({
      threadId: "th-1",
      messageId: "m-2",
      isUnread: true,
      ackedByThread: acked,
    }),
    false,
  );
  assert.equal(
    shouldSendThreadReadAck({
      threadId: "th-1",
      messageId: "m-3",
      isUnread: true,
      ackedByThread: acked,
    }),
    true,
  );

  const sent: OverlayAction[] = [];
  const transport = makeTransport(async (action) => {
    sent.push(action);
    return {};
  });

  const ts = "2026-12-12T10:00:00Z";
  const readThread: FeedbackState["threads"][number] = {
    id: "th-read",
    anchor: { kind: "page" },
    messages: [
      {
        id: "m1",
        author: "agent",
        markdown: "Done",
        attachments: [],
        createdAt: ts,
      },
    ],
    includeInReview: true,
    resolved: false,
    unread: false,
    createdAt: ts,
    updatedAt: ts,
  };
  const unreadThread = { ...readThread, id: "th-unread", unread: true };

  openFeedbackSelection("thread", "th-read", {
    notes: [],
    threads: [readThread],
    transport,
  });
  assert.equal(sent.length, 0);

  openFeedbackSelection("thread", "th-unread", {
    notes: [],
    threads: [unreadThread],
    transport,
  });
  openFeedbackSelection("thread", "th-unread", {
    notes: [],
    threads: [unreadThread],
    transport,
  });
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0], {
    type: "update_thread",
    threadId: "th-unread",
    unread: false,
  });

  let attempts = 0;
  const retryTransport = makeTransport(async () => {
    attempts += 1;
    if (attempts === 1) throw new Error("network down");
    return {};
  });
  const retryThread = { ...readThread, id: "thr-retry", unread: true };
  openFeedbackSelection("thread", "thr-retry", {
    notes: [],
    threads: [retryThread],
    transport: retryTransport,
  });
  await Promise.resolve();
  await Promise.resolve();
  openFeedbackSelection("thread", "thr-retry", {
    notes: [],
    threads: [retryThread],
    transport: retryTransport,
  });
  assert.equal(attempts, 2);
});

void test("notificationMatchesThread uses exact thread IDs and reconcileMarkedReadNotifications preserves optimistic reads", () => {
  const threadIds = new Set(["thr-1"]);
  assert.equal(
    notificationMatchesThread(
      { id: "n-10", href: "/s/pair-1/p/overview#thread=thr-10" },
      threadIds,
    ),
    false,
  );
  assert.equal(
    notificationMatchesThread(
      { id: "n-10q", href: "/?inbox=1&thread=thr-10" },
      threadIds,
    ),
    false,
  );
  assert.equal(
    notificationMatchesThread(
      { id: "n-1h", href: "/s/pair-1/p/overview#thread=thr-1" },
      threadIds,
    ),
    true,
  );
  assert.equal(
    notificationMatchesThread(
      { id: "n-1q", href: "/?inbox=1&thread=thr-1" },
      threadIds,
    ),
    true,
  );

  const markedRead = new Set(["n-1"]);
  const baseItem = {
    id: "n-1",
    providerId: "pair",
    namespace: "pair",
    targetId: "art-1",
    title: "Reply",
    summary: "Updated",
    category: "reply" as const,
    href: "/a/art-1#thread=thr-1",
    fallbackHref: "/a/art-1",
    createdAt: "2026-12-20T00:00:00Z",
  };
  const staleRes = reconcileMarkedReadNotifications(
    [{ ...baseItem, unread: true }],
    markedRead,
  );
  assert.equal(staleRes[0]?.unread, false);
  assert.equal(markedRead.has("n-1"), true);

  const confirmedRes = reconcileMarkedReadNotifications(
    [{ ...baseItem, unread: false }],
    markedRead,
  );
  assert.equal(confirmedRes[0]?.unread, false);
  assert.equal(markedRead.has("n-1"), false);
});

void test("deriveHubs groups Scratch/Archived collapsed, hides child hubs until search, and filters bulk archive eligibility", () => {
  const base = {
    format: "tsx" as const,
    updatedAt: "2026-12-20T00:00:00Z",
    revision: 2,
    unreadCount: 0,
    draftCount: 0,
  };
  const scratchHub = {
    ...base,
    artifactId: "tmp-1",
    title: "Scratch Probe",
    url: "/a/tmp-1",
    liveness: "live" as const,
    scratch: true,
  };
  const childHub = {
    ...base,
    artifactId: "child-1",
    title: "Embedded Demo",
    url: "/a/child-1",
    liveness: "live" as const,
    parentTargetId: "main",
  };
  const hubs = [
    {
      ...base,
      artifactId: "main",
      title: "Main Hub",
      url: "/a/main",
      liveness: "live" as const,
    },
    {
      ...base,
      artifactId: "off-clean",
      title: "Old Clean",
      url: "/a/off-clean",
      liveness: "offline" as const,
    },
    {
      ...base,
      artifactId: "off-unread",
      title: "Old Unread",
      url: "/a/off-unread",
      liveness: "offline" as const,
      unreadCount: 1,
    },
    scratchHub,
    childHub,
    {
      ...base,
      artifactId: "arch-1",
      title: "Archived One",
      url: "/a/arch-1",
      liveness: "archived" as const,
      archived: true,
    },
  ];

  const top = deriveHubs({
    hubs,
    currentArtifactId: "main",
    lastVisitedId: null,
    query: "",
    statusFilter: "all",
    selectedKind: null,
    selectedHubId: null,
    expandedSections: [],
  });
  assert.equal(top.activeCount, 3);
  assert.deepEqual(top.openSections, ["live", "offline"]);
  assert.deepEqual(
    top.groups.live.map((h) => h.artifactId),
    ["main"],
  );
  assert.deepEqual(
    top.groups.scratch.map((h) => h.artifactId),
    ["tmp-1"],
  );
  assert.deepEqual(
    pickBulkArchivable("offline", top.groups.offline, {
      currentArtifactId: "main",
      isSearching: false,
    }).map((h) => h.artifactId),
    ["off-clean"],
  );
  assert.deepEqual(
    pickBulkArchivable("live", top.groups.live, {
      currentArtifactId: "main",
      isSearching: false,
    }),
    [],
  );

  assert.equal(computeHubUnseenDelta(scratchHub, {}, "main").deltaCount, 0);
  assert.equal(computeHubUnseenDelta(childHub, {}, "main").deltaCount, 0);

  const standaloneV3 = {
    ...base,
    artifactId: "solo-doc",
    title: "Solo Doc",
    url: "/a/solo-doc",
    revision: 3,
  };
  assert.equal(computeHubUnseenDelta(standaloneV3, {}, "main").deltaCount, 1);
  assert.equal(
    computeHubUnseenDelta({ ...standaloneV3, seenRevision: 2 }, {}, "main")
      .deltaCount,
    1,
  );
  assert.equal(
    computeHubUnseenDelta({ ...standaloneV3, seenRevision: 3 }, {}, "main")
      .deltaCount,
    0,
  );

  const searched = deriveHubs({
    hubs,
    currentArtifactId: "main",
    lastVisitedId: null,
    query: "Embedded",
    statusFilter: "all",
    selectedKind: null,
    selectedHubId: null,
    expandedSections: [],
  });
  assert.deepEqual(
    searched.ordered.map((h) => h.artifactId),
    ["child-1"],
  );
  assert.equal(searched.openSections.includes("scratch"), true);
  assert.equal(searched.openSections.includes("archived"), true);
});

void test("explicit preview URL suppresses client unread-clearing PATCH in openFeedbackSelection", () => {
  const prevWindow = globalThis.window;
  const sent: OverlayAction[] = [];
  const transport = makeTransport(async (action) => {
    sent.push(action);
    return {};
  });
  const ts = "2026-12-20T00:00:00Z";
  const unreadThread: FeedbackState["threads"][number] = {
    id: "thr-preview-1",
    anchor: { kind: "page" },
    messages: [
      {
        id: "m1",
        author: "agent",
        markdown: "Reply",
        attachments: [],
        createdAt: ts,
      },
    ],
    includeInReview: true,
    resolved: false,
    unread: true,
    createdAt: ts,
    updatedAt: ts,
  };
  Object.defineProperty(globalThis, "window", {
    value: { location: { search: "?__pair_preview=1" } },
    configurable: true,
    writable: true,
  });
  try {
    openFeedbackSelection("thread", "thr-preview-1", {
      notes: [],
      threads: [unreadThread],
      transport,
      skipScroll: true,
    });
    assert.equal(sent.length, 0);
  } finally {
    Object.defineProperty(globalThis, "window", {
      value: prevWindow,
      configurable: true,
      writable: true,
    });
  }
});
