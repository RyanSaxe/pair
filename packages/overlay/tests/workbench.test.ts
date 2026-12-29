import assert from "node:assert/strict";
import test from "node:test";
import {
  appendInboxThreadQuery,
  parseOverlayHashTarget,
} from "../src/route.ts";
import { deriveWorkbench } from "../src/workbench/workbenchItems.ts";
import {
  applyNamespaceCompletion,
  detectNamespaceCompletion,
  isNeedsAnswerItem,
  parseWorkbenchQuery,
  setNamespaceInQuery,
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

void test("empty Search sorts strictly reverse-chronologically below Pinned without location or unread priority buckets", () => {
  const feedback = {
    artifactId: "art-1",
    lastEventId: 1,
    notes: [],
    submissions: [],
    inputs: {},
    threads: [
      {
        id: "t-old-unread",
        anchor: { kind: "page" as const, route: "/a/art-1" },
        messages: [
          {
            id: "m1",
            author: "agent" as const,
            markdown: "Older unread question on current page?",
            attachments: [],
            createdAt: "2026-12-20T09:00:00Z",
          },
        ],
        includeInReview: true,
        resolved: false,
        unread: true,
        createdAt: "2026-12-20T09:00:00Z",
        updatedAt: "2026-12-20T09:00:00Z",
      },
      {
        id: "t-pinned-old",
        anchor: { kind: "page" as const, route: "/a/art-1" },
        messages: [
          {
            id: "m2",
            author: "reviewer" as const,
            markdown: "Old pinned thread",
            attachments: [],
            createdAt: "2026-12-20T08:00:00Z",
          },
        ],
        includeInReview: true,
        resolved: true,
        unread: false,
        createdAt: "2026-12-20T08:00:00Z",
        updatedAt: "2026-12-20T08:00:00Z",
      },
      {
        id: "t-new-resolved",
        anchor: { kind: "page" as const, route: "/a/art-1" },
        messages: [
          {
            id: "m3",
            author: "reviewer" as const,
            markdown: "Recently resolved thread",
            attachments: [],
            createdAt: "2026-12-20T11:00:00Z",
          },
        ],
        includeInReview: false,
        resolved: true,
        unread: false,
        createdAt: "2026-12-20T11:00:00Z",
        updatedAt: "2026-12-20T11:00:00Z",
      },
    ],
  };
  const remoteThreads = [
    {
      id: "t-remote-newest",
      targetId: "art-other",
      targetTitle: "Other doc",
      namespace: "default",
      href: "/a/art-other#thread=t-remote-newest",
      anchorType: "page" as const,
      anchorLabel: "Other doc",
      anchorRoute: "/a/art-other",
      title: "Most recent responded thread elsewhere",
      options: [],
      messages: [
        {
          id: "m4",
          author: "agent" as const,
          markdown: "Done!",
          attachments: [],
          createdAt: "2026-12-20T12:00:00Z",
        },
      ],
      resolved: false,
      state: "replying" as const,
      unread: false,
      createdAt: "2026-12-20T12:00:00Z",
      updatedAt: "2026-12-20T12:00:00Z",
    },
  ];
  const baseInput = {
    artifactId: "art-1",
    artifactTitle: "Current Doc",
    currentRoute: "/a/art-1",
    namespace: "default",
    feedback,
    unreadThreadIds: new Set(["t-old-unread"]),
    notifications: [],
    remoteThreads,
    hubs: [],
    search: {
      available: false,
      loading: false,
      hits: [],
      namespaces: ["default"],
      pinnedDocIds: new Set(["thread:art-1:t-pinned-old"]),
    },
    view: "search" as const,
    query: "",
    caret: 0,
    localOnly: false,
    selectedKinds: [],
    stickyKeys: new Set<string>(),
  };

  const withPinned = deriveWorkbench(baseInput);
  assert.deepEqual(
    withPinned.sections.map((s) => s.title),
    ["Pinned", "Recent"],
  );
  assert.deepEqual(
    withPinned.sections.flatMap((s) => s.items.map((i) => i.key)),
    [
      "thread:art-1:t-pinned-old",
      "thread:art-other:t-remote-newest",
      "thread:art-1:t-new-resolved",
      "thread:art-1:t-old-unread",
    ],
  );

  // Without pinned items, empty Search is a single flat reverse-chronological section
  const withoutPinned = deriveWorkbench({
    ...baseInput,
    search: { ...baseInput.search, pinnedDocIds: new Set<string>() },
  });
  assert.deepEqual(
    withoutPinned.sections.map((s) => s.title),
    [null],
  );
  assert.deepEqual(
    withoutPinned.sections[0]?.items.map((i) => i.key),
    [
      "thread:art-other:t-remote-newest",
      "thread:art-1:t-new-resolved",
      "thread:art-1:t-old-unread",
      "thread:art-1:t-pinned-old",
    ],
  );
});
