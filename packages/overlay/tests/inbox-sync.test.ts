import assert from "node:assert/strict";
import test from "node:test";
import type { FeedbackState } from "@ryansaxe/pair-protocol/overlay-types";
import { openFeedbackSelection } from "../src/actions.ts";
import { pickNextUnreadWorkbenchItem } from "../src/components/commandSheetHelpers.ts";
import {
  anchorMatchesRoute,
  buildRowSubline,
  countUnifiedInboxItems,
  createDelayedSendQueue,
  isNeedsAnswerItem,
  resolveAnchorRoute,
  resolveNotificationTypeLabel,
  summarizeUnifiedThreads,
} from "../src/index.ts";
import {
  applyOptimisticRemotePatch,
  cleanPagePreviewSnippet,
  parseEnrichedThread,
  resolveHubHitRevision,
  type WorkbenchNotificationItem,
  type WorkbenchThreadItem,
} from "../src/hooks/workbenchTypes.ts";
import type {
  DelayedSendEntry,
  DelayedSendTimers,
  TimerHandle,
} from "../src/state/delayedSend.ts";
import {
  notificationMatchesThread,
  reconcileMarkedReadNotifications,
} from "../src/state/notifications.ts";
import { selectStatusPill } from "../src/state/status.ts";
import { shouldSendThreadReadAck } from "../src/state/syncHelpers.ts";
import type { OverlayAction, OverlayTransport } from "../src/transport.ts";

function makeFakeTimers(): DelayedSendTimers {
  const scheduled = new Map<TimerHandle, () => void>();
  return {
    setTimeout(fn) {
      const handle: TimerHandle = globalThis.setTimeout(() => undefined, 0);
      globalThis.clearTimeout(handle);
      scheduled.set(handle, fn);
      return handle;
    },
    clearTimeout(id) {
      scheduled.delete(id);
    },
  };
}

void test("createDelayedSendQueue flushAll is idempotent across concurrent calls", async () => {
  let calls = 0;
  const releasers: Array<() => void> = [];
  const queue = createDelayedSendQueue({
    timers: makeFakeTimers(),
    onChange: () => undefined,
    onCommit: () => {
      calls += 1;
      return new Promise<boolean>((resolve) => {
        releasers.push(() => resolve(true));
      });
    },
  });

  queue.schedule({
    targetId: "ask-1",
    threadId: "th-1",
    text: "Ship it",
    previousDraft: "Ship it",
    toastLabel: "Sent reply",
  });

  const firstFlush = queue.flushAll();
  const secondFlush = queue.flushAll();
  assert.equal(calls, 1);

  let bothDone = false;
  const both = Promise.all([firstFlush, secondFlush]).then(() => {
    bothDone = true;
  });
  await Promise.resolve();
  assert.equal(bothDone, false);

  releasers[0]?.();
  await both;
  assert.equal(calls, 1);
  assert.equal(queue.getEntries().length, 0);
  queue.dispose();
});

void test("unified inbox count deduplicates thread notifications, drops answered Asks from Needs answer, and isolates anchor pageId routes", () => {
  const ts = "2026-12-12T10:00:00Z";
  const unifiedThreads = summarizeUnifiedThreads({
    remoteThreads: [
      {
        id: "th-ask-1",
        targetId: "ask-1",
        namespace: "payments",
        targetTitle: "Ask",
        href: "/?inbox=1&thread=th-ask-1",
        anchorType: "external",
        revision: 1,
        options: [{ id: "a", label: "Yes" }],
        state: "unread",
        createdAt: ts,
        updatedAt: ts,
        messages: [
          {
            id: "m1",
            author: "agent",
            text: "Ship?",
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
        revision: 1,
        options: [],
        state: "unread",
        createdAt: ts,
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
  const count = countUnifiedInboxItems({
    threads: unifiedThreads,
    notifications: [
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
        id: "n-3",
        title: "P",
        href: "/s/pair-1/agreed",
        category: "proposal",
      },
    ],
  });
  assert.equal(count, 3);

  const answeredAsk: WorkbenchThreadItem = {
    kind: "thread",
    typeLabel: "Ask",
    key: "thread:ask-1:th-ask-answered",
    threadId: "th-ask-answered",
    targetId: "ask-1",
    isLocal: false,
    isExternal: true,
    isAsk: true,
    isOnCurrentRoute: false,
    anchorRoute: null,
    title: "Question?",
    namespace: "payments",
    targetTitle: "Ask",
    sourceLabel: "Checkout",
    sourceHref: null,
    anchorQuote: null,
    canLocateOnPage: false,
    options: [{ id: "a", label: "Yes" }],
    messages: [
      {
        id: "m1",
        author: "agent",
        text: "Question?",
        attachments: [],
        createdAt: ts,
      },
      {
        id: "m2",
        author: "reviewer",
        text: "Answer",
        attachments: [],
        createdAt: ts,
      },
    ],
    unread: true,
    resolved: false,
    isPinned: false,
    pinDocId: "thread:ask-1:th-ask-answered",
    revision: 1,
    updatedAt: ts,
  };
  assert.equal(isNeedsAnswerItem(answeredAsk), false);

  const overviewAnchor = {
    kind: "element" as const,
    selector: "#arch",
    label: "Architecture",
    pageId: "overview",
  };
  assert.equal(
    resolveAnchorRoute(overviewAnchor, "pair-1"),
    "/s/pair-1/p/overview",
  );
  assert.equal(
    anchorMatchesRoute(overviewAnchor, "/s/pair-1/p/overview", "pair-1"),
    true,
  );
  assert.equal(
    anchorMatchesRoute(overviewAnchor, "/s/pair-1/agreed", "pair-1"),
    false,
  );
});

void test("selectStatusPill never shows false #N replied on new reviewer threads or unanswered Asks", () => {
  const ts = "2026-12-12T10:00:00Z";
  const baseFeedback: FeedbackState = {
    artifactId: "art-1",
    lastEventId: 1,
    inputs: {},
    notes: [],
    submissions: [],
    status: {
      text: "Woke agent",
      state: "running",
      targetId: "th-new",
      updatedAt: ts,
    },
    threads: [
      {
        id: "th-new",
        seq: 1,
        anchor: { kind: "page" },
        messages: [
          {
            id: "m1",
            author: "reviewer",
            markdown: "New question",
            attachments: [],
            createdAt: ts,
          },
        ],
        unread: true,
        resolved: false,
        includeInReview: false,
        createdAt: ts,
        updatedAt: ts,
      },
      {
        id: "th-agent-ask",
        seq: 2,
        anchor: { kind: "page" },
        messages: [
          {
            id: "m2",
            author: "agent",
            markdown: "Unanswered ask",
            attachments: [],
            createdAt: ts,
          },
        ],
        unread: true,
        resolved: false,
        includeInReview: false,
        createdAt: ts,
        updatedAt: ts,
      },
    ],
  };

  const pillNoReply = selectStatusPill({
    feedback: baseFeedback,
    connectionState: "connected",
    sending: false,
    nowMs: Date.parse(ts) + 2000,
  });
  assert.ok(pillNoReply);
  assert.equal(pillNoReply.secondaryLabel, undefined);

  const repliedFeedback: FeedbackState = {
    ...baseFeedback,
    threads: [
      ...baseFeedback.threads,
      {
        id: "th-replied",
        seq: 3,
        anchor: { kind: "page" },
        messages: [
          {
            id: "m3",
            author: "reviewer",
            markdown: "Reviewer question",
            attachments: [],
            createdAt: ts,
          },
          {
            id: "m4",
            author: "agent",
            markdown: "Agent reply",
            attachments: [],
            createdAt: "2026-12-12T10:00:05Z",
          },
        ],
        unread: true,
        resolved: false,
        includeInReview: false,
        createdAt: ts,
        updatedAt: "2026-12-12T10:00:05Z",
      },
    ],
  };
  const pillWithReply = selectStatusPill({
    feedback: repliedFeedback,
    connectionState: "connected",
    sending: false,
    nowMs: Date.parse(ts) + 6000,
  });
  assert.ok(pillWithReply);
  assert.equal(pillWithReply.secondaryLabel, "#3 replied ↗");
});

void test("selectStatusPill keeps Updated to v2 visible over Done/feedback_sent and suppresses waiting pill when offline", () => {
  const ts = "2026-12-12T10:00:00Z";
  const doneAtMs = Date.parse(ts);
  const doneFeedback: FeedbackState = {
    artifactId: "art-1",
    lastEventId: 1,
    notes: [],
    threads: [
      {
        id: "th-stale",
        seq: 1,
        anchor: { kind: "page" },
        messages: [
          {
            id: "m1",
            author: "reviewer",
            markdown: "Question before disconnect",
            attachments: [],
            delivery: {
              state: "delivered",
              harness: "antigravity",
              updatedAt: ts,
            },
            createdAt: ts,
          },
        ],
        unread: false,
        resolved: false,
        includeInReview: false,
        createdAt: ts,
        updatedAt: ts,
      },
    ],
    submissions: [],
    inputs: {},
    runs: {
      main: {
        runId: "main",
        label: "Agent",
        state: "done",
        startedAt: ts,
        updatedAt: ts,
        steps: [{ text: "Updated artifact", at: ts, status: "done" }],
      },
    },
  };

  const revOverDone = selectStatusPill({
    connectionState: "connected",
    sending: false,
    feedback: doneFeedback,
    loadedRevision: 1,
    revision: 2,
    banner: { kind: "feedback_sent" },
    nowMs: doneAtMs + 1_000,
  });
  assert.ok(revOverDone);
  assert.equal(revOverDone.text, "Updated to v2");
  assert.equal(revOverDone.actionLabel, "Reload");

  const offlinePill = selectStatusPill({
    connectionState: "connected",
    sending: false,
    liveness: "offline",
    feedback: { ...doneFeedback, runs: {} },
    nowMs: doneAtMs + 10_000,
  });
  assert.ok(offlinePill);
  assert.equal(offlinePill.shortText, "No live agent");

  // Even when a live tab has stale liveness: "live" after an agent exits,
  // a wake_unavailable receipt on the open thread must never fall through to
  // a contradictory Waiting pill from an older delivered thread.
  const staleLiveAfterDisconnect = selectStatusPill({
    connectionState: "connected",
    sending: false,
    liveness: "live",
    openThreadId: "th-failed",
    feedback: {
      ...doneFeedback,
      runs: {},
      threads: [
        ...doneFeedback.threads,
        {
          id: "th-failed",
          seq: 2,
          anchor: { kind: "page" },
          messages: [
            {
              id: "m2",
              author: "reviewer",
              markdown: "Follow-up after disconnect",
              attachments: [],
              delivery: {
                state: "wake_unavailable",
                updatedAt: "2026-12-12T10:00:05Z",
              },
              createdAt: "2026-12-12T10:00:05Z",
            },
          ],
          unread: false,
          resolved: false,
          includeInReview: false,
          createdAt: "2026-12-12T10:00:05Z",
          updatedAt: "2026-12-12T10:00:05Z",
        },
      ],
    },
    nowMs: doneAtMs + 10_000,
  });
  assert.equal(staleLiveAfterDisconnect, null);
});

void test("read-state acknowledgements are sent only for unread threads and deduplicated per message", () => {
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
  const transport: OverlayTransport = {
    send: async (action) => {
      sent.push(action);
      return {};
    },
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

  const ts = "2026-12-12T10:00:00Z";
  const readThread = {
    id: "th-read",
    anchor: { kind: "page" as const },
    messages: [
      {
        id: "m1",
        author: "agent" as const,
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
});

void test("createDelayedSendQueue replaces pending option picks on the same thread without flushing discarded choices", async () => {
  const committed: DelayedSendEntry[] = [];
  const queue = createDelayedSendQueue({
    timers: makeFakeTimers(),
    onChange: () => undefined,
    onCommit: async (entry) => {
      committed.push(entry);
      return true;
    },
  });

  queue.schedule({
    targetId: "ask-1",
    threadId: "th-ask",
    text: "Ship now",
    selectedOptionId: "yes",
    previousDraft: "",
    toastLabel: "Answered “Ship now”",
  });
  queue.schedule({
    targetId: "ask-1",
    threadId: "th-ask",
    text: "Delay launch",
    selectedOptionId: "no",
    previousDraft: "",
    toastLabel: "Answered “Delay launch”",
  });
  await Promise.resolve();
  assert.equal(committed.length, 0);
  assert.equal(queue.getEntries().length, 1);
  assert.equal(queue.getActiveToast()?.selectedOptionId, "no");

  const undone = queue.undo();
  assert.equal(undone?.selectedOptionId, "no");
  assert.equal(queue.getEntries().length, 0);
  assert.equal(committed.length, 0);

  queue.schedule({
    targetId: "ask-1",
    threadId: "th-ask",
    text: "Ship now",
    selectedOptionId: "yes",
    previousDraft: "",
    toastLabel: "Answered “Ship now”",
  });
  queue.schedule({
    targetId: "ask-1",
    threadId: "th-ask",
    text: "Delay launch",
    selectedOptionId: "no",
    previousDraft: "",
    toastLabel: "Answered “Delay launch”",
  });
  await queue.flushAll();
  assert.equal(committed.length, 1);
  assert.equal(committed[0]?.selectedOptionId, "no");
  queue.dispose();
});

void test("parseEnrichedThread, legacy agreement on reopen, revision parsing, notification labels, snippet cleanup, and unread cycling work cleanly", () => {
  const ts = "2026-12-12T10:00:00Z";
  const parsed = parseEnrichedThread({
    id: "th-1",
    targetId: "ask-1",
    targetTitle: "Ask",
    namespace: "ask",
    href: "/?inbox=1&thread=th-1",
    state: "resolved",
    anchor: { type: "external" },
    options: [],
    messages: [
      {
        id: "m-ack",
        author: "agent",
        text: "",
        ack: true,
        createdAt: ts,
      },
      {
        id: "m-html",
        author: "agent",
        text: "",
        html: "<strong>Retry approved</strong>",
        agreed: true,
        reactions: ["👀"],
        createdAt: "2026-12-12T10:01:00Z",
      },
    ],
    createdAt: ts,
    updatedAt: "2026-12-12T10:01:00Z",
  });
  assert.ok(parsed);
  assert.equal(parsed.agreedMessageId, "m-html");
  assert.equal(parsed.messages[0]?.ack, true);
  assert.equal(parsed.messages[1]?.html, "<strong>Retry approved</strong>");

  const reopened = applyOptimisticRemotePatch(parsed, { resolved: false });
  assert.equal(reopened.state, "waiting");
  assert.equal(reopened.agreedMessageId, "m-html");
  assert.deepEqual(reopened.messages[1]?.reactions, ["👀"]);

  assert.equal(
    resolveHubHitRevision(
      { targetId: "art-1", subtitle: "Custom summary", href: "/a/art-1" },
      new Map([["art-1", 3]]),
    ),
    3,
  );
  assert.equal(
    resolveHubHitRevision(
      { targetId: "art-2", subtitle: "html rev 2", href: "/a/art-2" },
      new Map(),
    ),
    2,
  );
  assert.equal(
    resolveHubHitRevision(
      { targetId: "sess-1", subtitle: "round 4", href: "/s/sess-1" },
      new Map(),
    ),
    4,
  );

  assert.equal(
    resolveNotificationTypeLabel({ category: "proposal", title: "Ship" }),
    "Proposal",
  );
  assert.equal(
    resolveNotificationTypeLabel({ category: "round", title: "Round 2" }),
    "Round",
  );
  assert.equal(
    resolveNotificationTypeLabel({ category: "status", title: "Deployed" }),
    "Update",
  );
  assert.equal(
    resolveNotificationTypeLabel({ category: "progress", title: "Building" }),
    "Update",
  );

  assert.equal(
    cleanPagePreviewSnippet(
      "Retry Backoff Demo Check retry cap before rollout ...",
      "Retry Backoff Demo",
    ),
    "Check retry cap before rollout…",
  );

  const makeAsk = (id: string, unread: boolean): WorkbenchThreadItem => ({
    kind: "thread",
    typeLabel: "Ask",
    key: `thread:ask:${id}`,
    threadId: id,
    targetId: "ask",
    isLocal: false,
    isExternal: true,
    isAsk: true,
    isOnCurrentRoute: false,
    anchorRoute: null,
    title: `Ask ${id}`,
    namespace: "payments",
    targetTitle: "Payments",
    sourceLabel: null,
    sourceHref: null,
    anchorQuote: null,
    canLocateOnPage: false,
    options: [],
    messages: [
      {
        id: "m1",
        author: "agent",
        text: "Check `Math.random() * base` before deploying",
        attachments: [],
        createdAt: ts,
      },
    ],
    unread,
    resolved: false,
    isPinned: false,
    pinDocId: `thread:ask:${id}`,
    revision: 1,
    updatedAt: ts,
  });
  const u1 = makeAsk("t1", true);
  assert.equal(
    buildRowSubline(u1, null),
    "Ask · payments · Check Math.random() * base before deploying",
  );
  const s1: WorkbenchNotificationItem = {
    kind: "notification",
    typeLabel: "Update",
    key: "notif:s1",
    notification: {
      id: "s1",
      providerId: "artifact",
      namespace: "infra",
      targetId: "infra",
      title: "Deployed",
      summary: "Done",
      category: "status",
      href: "/a/infra",
      fallbackHref: "/a/infra",
      unread: false,
      createdAt: ts,
    },
    title: "Deployed",
    namespace: "infra",
    unread: false,
    updatedAt: ts,
  };
  const u2 = makeAsk("t2", true);
  assert.equal(
    pickNextUnreadWorkbenchItem([u1, s1, u2], u1.key, {
      scope: "global",
      currentTargetId: "ask",
    })?.key,
    u2.key,
  );
  assert.equal(
    pickNextUnreadWorkbenchItem([u1, s1, u2], s1.key, {
      scope: "global",
      currentTargetId: "other",
    })?.key,
    u1.key,
  );
  assert.equal(
    pickNextUnreadWorkbenchItem([u1, s1, u2], s1.key, {
      scope: "target",
      currentTargetId: "other",
    }),
    null,
  );
  assert.equal(
    pickNextUnreadWorkbenchItem([u1, s1, u2], u1.key, {
      scope: "target",
      currentTargetId: "ask",
    })?.key,
    u2.key,
  );
});

void test("notificationMatchesThread uses exact thread IDs, reconcileMarkedReadNotifications preserves optimistic reads, and openFeedbackSelection retries after failed ack", async () => {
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
  const baseItem: {
    id: string;
    providerId: string;
    namespace: string;
    targetId: string;
    title: string;
    summary: string;
    category: "reply";
    href: string;
    fallbackHref: string;
    createdAt: string;
  } = {
    id: "n-1",
    providerId: "pair",
    namespace: "pair",
    targetId: "art-1",
    title: "Reply",
    summary: "Updated",
    category: "reply",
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

  let attempts = 0;
  const retryTransport: OverlayTransport = {
    send: async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("network down");
      return {};
    },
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
      updatedAt: "2026-12-20T00:00:00Z",
    }),
  };
  const unreadThread: FeedbackState["threads"][number] = {
    id: "thr-retry",
    anchor: { kind: "page" },
    messages: [
      {
        id: "m-1",
        author: "agent",
        markdown: "Reply",
        attachments: [],
        createdAt: "2026-12-20T00:00:00Z",
      },
    ],
    includeInReview: true,
    resolved: false,
    unread: true,
    createdAt: "2026-12-20T00:00:00Z",
    updatedAt: "2026-12-20T00:00:00Z",
  };
  openFeedbackSelection("thread", "thr-retry", {
    notes: [],
    threads: [unreadThread],
    transport: retryTransport,
  });
  await Promise.resolve();
  await Promise.resolve();
  openFeedbackSelection("thread", "thr-retry", {
    notes: [],
    threads: [unreadThread],
    transport: retryTransport,
  });
  assert.equal(attempts, 2);
});
