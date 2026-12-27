import assert from "node:assert/strict";
import test from "node:test";
import type { FeedbackState } from "@ryansaxe/pair-protocol/overlay-types";
import { openFeedbackSelection } from "../src/store/anchorReveal.ts";
import {
  appendInboxThreadQuery,
  parseOverlayHashTarget,
} from "../src/route.ts";
import {
  coalesceActivity,
  countActionableActivity,
} from "../src/state/activity.ts";
import {
  notificationMatchesThread,
  reconcileMarkedReadNotifications,
} from "../src/state/notifications.ts";
import { shouldSendThreadReadAck } from "../src/store/syncEffects.ts";
import type { OverlayAction, OverlayTransport } from "../src/transport.ts";
import {
  computeHubUnseenDelta,
  deriveHubs,
  pickBulkArchivable,
} from "../src/workbench/hubModel.ts";
import {
  applyNamespaceCompletion,
  detectNamespaceCompletion,
  isNeedsAnswerItem,
  parseWorkbenchQuery,
  setNamespaceInQuery,
  summarizeUnifiedThreads,
  type WorkbenchThreadItem,
} from "../src/workbench/workbenchModel.ts";
import {
  includeInitialThread,
  pickNeighbourKey,
  resolveSelectedWorkbenchItem,
  createInitialWorkbenchState,
  createWorkbenchStore,
  reduceWorkbenchState,
} from "../src/workbench/workbenchStore.ts";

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

void test("parseWorkbenchQuery extracts inline in:<ns>, preserves text, and flags unknown namespaces", () => {
  const known = ["ask", "docs", "payments"];

  const empty = parseWorkbenchQuery({ raw: "", knownNamespaces: known });
  assert.equal(empty.activeNamespace, null);
  assert.equal(empty.unknownNamespace, null);
  assert.equal(empty.searchText, "");
  assert.equal(empty.token, null);
  assert.deepEqual(empty.segments, []);

  const scoped = parseWorkbenchQuery({
    raw: "in:payments webhook retry",
    knownNamespaces: known,
    caret: 25,
  });
  assert.equal(scoped.activeNamespace, "payments");
  assert.equal(scoped.unknownNamespace, null);
  assert.equal(scoped.searchText, "webhook retry");
  assert.deepEqual(scoped.token, {
    raw: "in:payments",
    value: "payments",
    start: 0,
    end: 11,
    unknown: false,
  });
  assert.deepEqual(scoped.segments, [
    { kind: "token", text: "in:payments", unknown: false },
    { kind: "text", text: " webhook retry", unknown: false },
  ]);

  // Case-insensitive match resolves to canonical namespace
  const upper = parseWorkbenchQuery({
    raw: "webhook in:PAYMENTS",
    knownNamespaces: known,
  });
  assert.equal(upper.activeNamespace, "payments");
  assert.equal(upper.searchText, "webhook");

  // Unknown namespace is flagged and never silently broadens
  const unknown = parseWorkbenchQuery({
    raw: "in:paymnts webhook",
    knownNamespaces: known,
    caret: 10,
  });
  assert.equal(unknown.activeNamespace, null);
  assert.equal(unknown.unknownNamespace, "paymnts");
  assert.equal(unknown.token?.unknown, true);

  // Mid-typing valid prefix does not show error underline yet
  const typing = parseWorkbenchQuery({
    raw: "in:pa",
    knownNamespaces: known,
    caret: 5,
  });
  assert.equal(typing.activeNamespace, null);
  assert.equal(typing.unknownNamespace, null);
  assert.equal(typing.token?.unknown, false);

  // Moving past an incomplete prefix marks it unknown
  const abandoned = parseWorkbenchQuery({
    raw: "in:pa webhook",
    knownNamespaces: known,
    caret: 13,
  });
  assert.equal(abandoned.activeNamespace, null);
  assert.equal(abandoned.unknownNamespace, "pa");
  assert.equal(abandoned.token?.unknown, true);
});

void test("detectNamespaceCompletion and applyNamespaceCompletion handle prefix matching, unknown rows, and single-namespace replacement", () => {
  const known = ["ask", "docs", "payments"];

  const openAll = detectNamespaceCompletion({
    raw: "in:",
    caret: 3,
    knownNamespaces: known,
  });
  assert.ok(openAll);
  assert.deepEqual(openAll.matches, ["ask", "docs", "payments"]);
  assert.equal(openAll.unknownPrefix, null);

  const filtered = detectNamespaceCompletion({
    raw: "webhook in:pa",
    caret: 13,
    knownNamespaces: known,
  });
  assert.ok(filtered);
  assert.deepEqual(filtered.matches, ["payments"]);
  assert.equal(filtered.tokenStart, 8);
  assert.equal(filtered.tokenEnd, 13);

  const missing = detectNamespaceCompletion({
    raw: "in:paymnts",
    caret: 10,
    knownNamespaces: known,
  });
  assert.ok(missing);
  assert.deepEqual(missing.matches, []);
  assert.equal(missing.unknownPrefix, "paymnts");

  const completed = applyNamespaceCompletion({
    raw: "webhook in:pa",
    tokenStart: 8,
    tokenEnd: 13,
    namespace: "payments",
  });
  assert.equal(completed.query, "webhook in:payments ");
  assert.equal(completed.caret, 20);

  // Selecting a second namespace replaces any prior in: token
  const replaced = applyNamespaceCompletion({
    raw: "in:docs in:pa webhook",
    tokenStart: 8,
    tokenEnd: 13,
    namespace: "payments",
  });
  assert.equal(replaced.query, "in:payments webhook");
});

void test("parseOverlayHashTarget and appendInboxThreadQuery handle #thread=, #note=, and #element fragments cleanly", () => {
  assert.deepEqual(parseOverlayHashTarget("#thread=thr-123"), {
    kind: "thread",
    id: "thr-123",
  });
  assert.deepEqual(
    parseOverlayHashTarget("/s/pair-1/p/cards#thread=thr%2F42"),
    { kind: "thread", id: "thr/42" },
  );
  assert.deepEqual(parseOverlayHashTarget("#note=note-7"), {
    kind: "note",
    id: "note-7",
  });
  assert.deepEqual(parseOverlayHashTarget("/a/doc-1#section-2"), {
    kind: "element",
    id: "section-2",
  });
  assert.equal(parseOverlayHashTarget("/a/doc-1"), null);
  assert.equal(parseOverlayHashTarget("#"), null);
  assert.equal(parseOverlayHashTarget("#thread="), null);

  assert.equal(
    appendInboxThreadQuery("/s/webhook/p/failure-cases", "thr-99"),
    "/s/webhook/p/failure-cases?inbox=1&thread=thr-99",
  );
  assert.equal(
    appendInboxThreadQuery("/a/doc-1?tab=diff#sec-1", "thr-99"),
    "/a/doc-1?tab=diff&inbox=1&thread=thr-99#sec-1",
  );
});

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

  // Two open unread threads + 2 unkeyed items = 4; read review-attention item clears count,
  // quiet item never counts, and linked non-review item folds onto th-local-1.
  assert.equal(
    countActionableActivity({ threads: unifiedThreads, notifications }),
    4,
  );
  // An unread review-attention item counts until marked read.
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
  // Standalone review item is never folded; unkeyed items 1 minute apart stay separate.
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

void test("reduceWorkbenchState owns tab, scope, sticky keys, drafts, replies, and direct cycleUnread", () => {
  let state = createInitialWorkbenchState({ initialTab: "updates" });
  assert.equal(state.view, "inbox");

  state = reduceWorkbenchState(state, {
    type: "set_scope",
    localOnly: true,
    namespace: null,
  });
  assert.equal(state.localOnly, true);

  // Typing in:<ns> clears localOnly so scope never conflicts.
  state = reduceWorkbenchState(state, {
    type: "set_query",
    query: "in:docs deploy",
    caret: 14,
  });
  assert.equal(state.localOnly, false);
  assert.equal(state.query, "in:docs deploy");

  // Sticky key stays retained when selecting rows so unread->read never teleports.
  state = reduceWorkbenchState(state, {
    type: "add_sticky_key",
    key: "thread:art-1:t-1",
  });
  state = reduceWorkbenchState(state, {
    type: "select_item",
    key: "thread:art-1:t-1",
  });
  assert.equal(state.selectedKey, "thread:art-1:t-1");
  assert.equal(state.stickyKeys.has("thread:art-1:t-1"), true);

  // Per-item draft and pending reply lifecycle.
  state = reduceWorkbenchState(state, {
    type: "set_draft",
    key: "thread:art-1:t-1",
    text: "Ship it",
  });
  assert.equal(state.drafts["thread:art-1:t-1"], "Ship it");
  state = reduceWorkbenchState(state, {
    type: "enqueue_reply",
    entry: {
      id: "wb-send-1",
      targetId: "art-1",
      threadId: "t-1",
      text: "Ship it",
      attachments: [],
      status: "sending",
      createdAt: "2026-12-20T00:00:00Z",
    },
  });
  assert.equal(state.pendingReplies.length, 1);
  state = reduceWorkbenchState(state, {
    type: "set_reply_status",
    id: "wb-send-1",
    status: "failed",
  });
  assert.equal(state.pendingReplies[0]?.status, "failed");
  state = reduceWorkbenchState(state, {
    type: "set_reply_status",
    id: "wb-send-1",
    status: "done",
  });
  assert.equal(state.pendingReplies.length, 0);

  // Direct store cycleUnread replaces the legacy DOM CustomEvent bounce.
  const store = createWorkbenchStore();
  let notifications = 0;
  store.subscribe(() => {
    notifications += 1;
  });
  store.patch({ matchTotal: 0, matchIndex: 0 });
  assert.equal(notifications, 0);
  store.patch({ matchTotal: 2, matchIndex: 0 });
  assert.equal(notifications, 1);

  // latch_selection, set_draft, and enqueue_reply lock selectedKey only when unset.
  store.patch({ openFilterMenu: "kind" });
  store.dispatch({ type: "latch_selection", key: "thread:art-1:t-1" });
  assert.equal(store.getState().selectedKey, "thread:art-1:t-1");
  assert.equal(store.getState().openFilterMenu, "kind");
  store.dispatch({ type: "latch_selection", key: "thread:art-1:t-2" });
  assert.equal(store.getState().selectedKey, "thread:art-1:t-1");

  const draftLatched = reduceWorkbenchState(
    createInitialWorkbenchState({ initialTab: "updates" }),
    { type: "set_draft", key: "thread:art-1:t-9", text: "Hi" },
  );
  assert.equal(draftLatched.selectedKey, "thread:art-1:t-9");

  const replyLatched = reduceWorkbenchState(
    createInitialWorkbenchState({ initialTab: "updates" }),
    {
      type: "enqueue_reply",
      entry: {
        id: "wb-send-2",
        targetId: "art-1",
        threadId: "t-8",
        text: "Go",
        attachments: [],
        status: "sending",
        createdAt: "2026-12-20T00:00:00Z",
      },
    },
  );
  assert.equal(replyLatched.selectedKey, "thread:art-1:t-8");

  const seenScopes: string[] = [];
  store.bindCycleUnreadHandler((scope) => seenScopes.push(scope));
  store.triggerCycleUnread("target");
  store.triggerCycleUnread("global");
  assert.deepEqual(seenScopes, ["target", "global"]);
});

function makeThreadItem(id: string): WorkbenchThreadItem {
  const ts = "2026-12-20T00:00:00Z";
  return {
    kind: "thread",
    typeLabel: "Thread",
    key: `thread:art-1:${id}`,
    threadId: id,
    targetId: "art-1",
    isLocal: true,
    isExternal: false,
    isOnCurrentRoute: true,
    anchorRoute: "/",
    title: `Thread ${id}`,
    namespace: "default",
    targetTitle: "Doc",
    sourceLabel: null,
    sourceHref: null,
    anchorQuote: null,
    options: [],
    messages: [],
    unread: true,
    resolved: false,
    isPinned: false,
    updates: [],
    updatedAt: ts,
  };
}

void test("resolveSelectedWorkbenchItem stays strictly within visibleItems and setNamespaceInQuery appends trailing space", () => {
  const t1 = makeThreadItem("t-1");
  const t2 = makeThreadItem("t-2");

  // Switching to a tab or filter that excludes selectedKey must fall back to visibleItems[0] or null
  assert.equal(
    resolveSelectedWorkbenchItem({
      visibleItems: [t2],
      selectedKey: t1.key,
    })?.key,
    t2.key,
  );
  assert.equal(
    resolveSelectedWorkbenchItem({
      visibleItems: [],
      selectedKey: t1.key,
    }),
    null,
  );

  // Active search must not re-inject initialThreadId when filtered out
  assert.deepEqual(
    includeInitialThread({
      visibleItems: [],
      allItems: [t1],
      effectiveView: "inbox",
      isSearching: true,
      initialThreadId: "t-1",
    }),
    [],
  );

  // Scope menu pick appends trailing space matching Tab completion
  assert.equal(setNamespaceInQuery("", "docs"), "in:docs ");
  assert.equal(setNamespaceInQuery("webhook", "docs"), "in:docs webhook");
  assert.equal(setNamespaceInQuery("in:old webhook", null), "webhook");
});

void test("isNeedsAnswerItem clears after the reviewer replies even when the agent follows up", () => {
  const ts = "2026-12-20T00:00:00Z";
  const unanswered: WorkbenchThreadItem = {
    ...makeThreadItem("ask-1"),
    typeLabel: "Ask",
    unread: true,
    messages: [
      {
        id: "m1",
        author: "agent",
        markdown: "Which format?",
        attachments: [],
        createdAt: ts,
      },
    ],
  };
  assert.equal(isNeedsAnswerItem(unanswered), true);

  const answeredWithFollowUp: WorkbenchThreadItem = {
    ...unanswered,
    messages: [
      ...unanswered.messages,
      {
        id: "m2",
        author: "reviewer",
        markdown: "CSV",
        attachments: [],
        createdAt: ts,
      },
      {
        id: "m3",
        author: "agent",
        markdown: "Got it, switched to CSV.",
        attachments: [],
        createdAt: ts,
      },
    ],
  };
  assert.equal(isNeedsAnswerItem(answeredWithFollowUp), false);
});

void test("pickNeighbourKey and workbench reveal flags keep selection steady on removal and tap", () => {
  const keys = ["k1", "k2", "k3"];
  assert.equal(pickNeighbourKey(keys, new Set(["k2"]), "k2"), "k3");
  assert.equal(pickNeighbourKey(keys, new Set(["k3"]), "k3"), "k2");
  assert.equal(pickNeighbourKey(keys, new Set(["k1", "k2", "k3"]), "k2"), null);
  assert.equal(pickNeighbourKey(keys, new Set(["k1"]), "k3"), "k3");

  let state = createInitialWorkbenchState({ initialTab: "updates" });
  state = reduceWorkbenchState(state, { type: "select_item", key: "k2" });
  assert.equal(state.revealSeq, 0);
  state = reduceWorkbenchState(state, {
    type: "select_item",
    key: "k3",
    reveal: true,
  });
  assert.equal(state.revealSeq, 1);
  state = reduceWorkbenchState(state, {
    type: "select_after_removal",
    nextKey: "k2",
  });
  assert.equal(state.selectedKey, "k2");
  assert.equal(state.revealSeq, 1);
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
  // Top-level excludes child hubs; Scratch & Archived start collapsed; activeCount excludes scratch, child, archived.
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

  // Scratch and attached child hubs never produce unseen delta.
  assert.equal(computeHubUnseenDelta(scratchHub, {}, "main").deltaCount, 0);
  assert.equal(computeHubUnseenDelta(childHub, {}, "main").deltaCount, 0);

  // Standalone artifact honors server-side seenRevision even with empty localStorage.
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

  // Searching surfaces attached child hubs and auto-expands Scratch & Archived.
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
