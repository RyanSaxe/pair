import assert from "node:assert/strict";
import test from "node:test";
import type { FeedbackState } from "@ryansaxe/pair-protocol/overlay-types";
import {
  anchorMatchesRoute,
  countUnifiedInboxItems,
  createDelayedSendQueue,
  isNeedsAnswerItem,
  resolveAnchorRoute,
  summarizeUnifiedThreads,
} from "../src/index.ts";
import type { WorkbenchThreadItem } from "../src/hooks/workbenchTypes.ts";
import type {
  DelayedSendTimers,
  TimerHandle,
} from "../src/state/delayedSend.ts";
import { selectStatusPill } from "../src/state/status.ts";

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
