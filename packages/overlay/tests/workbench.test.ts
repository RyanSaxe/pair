import assert from "node:assert/strict";
import test from "node:test";
import type { Attachment } from "@ryansaxe/pair-protocol/overlay-types";
import {
  appendInboxThreadQuery,
  applyNamespaceCompletion,
  buildRowSubline,
  createDelayedSendQueue,
  DELAYED_SEND_MS,
  detectNamespaceCompletion,
  getWorkbenchItemPinDocId,
  groupWorkbenchListSections,
  isWorkbenchItemPinned,
  parseInboxLocationParams,
  parseOverlayHashTarget,
  parsePinnedIdsPayload,
  parseWorkbenchQuery,
  resolveNotificationTypeLabel,
  resolveTargetApiBase,
  resolveThreadTypeLabel,
  sortWorkbenchItems,
} from "../src/index.ts";
import { createBlankScene } from "../src/drawing/scene.ts";
import {
  parseEnrichedThread,
  summarizeLine,
  type WorkbenchItem,
  type WorkbenchNotificationItem,
  type WorkbenchPageItem,
  type WorkbenchThreadItem,
} from "../src/hooks/workbenchTypes.ts";
import type {
  DelayedSendEntry,
  DelayedSendTimers,
  TimerHandle,
} from "../src/state/delayedSend.ts";
import { overlayReducer, type OverlaySurface } from "../src/state/surface.ts";
import {
  collectAvailableRevisions,
  collectKindCounts,
  filterWorkbenchItems,
  hasNamespaceToken,
  setNamespaceInQuery,
} from "../src/state/workbenchFilters.ts";

function makeFakeTimers(): {
  timers: DelayedSendTimers;
  pendingCount: () => number;
  fireNext: () => void;
  lastDelayMs: () => number | null;
} {
  let seq = 0;
  let lastDelay: number | null = null;
  const scheduled = new Map<TimerHandle, () => void>();
  const timers: DelayedSendTimers = {
    setTimeout(fn, ms) {
      seq += 1;
      lastDelay = ms;
      const handle: TimerHandle = globalThis.setTimeout(() => undefined, 0);
      globalThis.clearTimeout(handle);
      scheduled.set(handle, fn);
      return handle;
    },
    clearTimeout(id) {
      scheduled.delete(id);
    },
  };
  return {
    timers,
    pendingCount: () => scheduled.size,
    fireNext: () => {
      const first = scheduled.entries().next().value;
      if (!first) return;
      const [id, fn] = first;
      scheduled.delete(id);
      fn();
    },
    lastDelayMs: () => lastDelay,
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

void test("parseInboxLocationParams reads ?inbox=1 and ?thread=<id>", () => {
  assert.deepEqual(parseInboxLocationParams(""), {
    openInbox: false,
    threadId: null,
  });
  assert.deepEqual(parseInboxLocationParams("?foo=1&thread=th-1"), {
    openInbox: false,
    threadId: null,
  });
  assert.deepEqual(parseInboxLocationParams("?inbox=1"), {
    openInbox: true,
    threadId: null,
  });
  assert.deepEqual(parseInboxLocationParams("?inbox=1&thread=th-abc"), {
    openInbox: true,
    threadId: "th-abc",
  });
});

void test("createDelayedSendQueue holds sends for 3.5s, supports real Undo, flushes on second send or close, and retries failures", async () => {
  assert.equal(DELAYED_SEND_MS, 3500);
  const fake = makeFakeTimers();
  const committed: DelayedSendEntry[] = [];
  let shouldSucceed = true;
  let changeCount = 0;

  const queue = createDelayedSendQueue({
    timers: fake.timers,
    onChange: () => {
      changeCount += 1;
    },
    onCommit: async (entry) => {
      committed.push(entry);
      return shouldSucceed;
    },
  });

  // 1. Schedule holds client-side for 3500ms; Undo cancels before any commit
  const first = queue.schedule({
    targetId: "ask-1",
    threadId: "th-1",
    text: "Keep IDs for 7 days",
    selectedOptionId: "opt-7d",
    previousDraft: "",
    toastLabel: "Answered “Keep IDs for 7 days”",
  });
  assert.equal(fake.lastDelayMs(), 3500);
  assert.equal(committed.length, 0);
  assert.equal(queue.getActiveToast()?.id, first.id);
  assert.ok(changeCount >= 1);

  const undone = queue.undo(first.id);
  assert.ok(undone);
  assert.equal(undone.threadId, "th-1");
  assert.equal(queue.getEntries().length, 0);
  assert.equal(fake.pendingCount(), 0);
  assert.equal(committed.length, 0);

  // 2. Scheduling a second send flushes the first pending send immediately
  queue.schedule({
    targetId: "ask-1",
    threadId: "th-1",
    text: "First reply",
    previousDraft: "First reply",
    toastLabel: "Sent reply",
  });
  assert.equal(committed.length, 0);
  queue.schedule({
    targetId: "ask-2",
    threadId: "th-2",
    text: "Second reply",
    previousDraft: "Second reply",
    toastLabel: "Sent reply",
  });
  await Promise.resolve();
  assert.equal(committed.length, 1);
  assert.equal(committed[0]?.text, "First reply");
  assert.equal(queue.getActiveToast()?.text, "Second reply");

  // 3. flushAll commits immediately (e.g. sheet close / pagehide)
  await queue.flushAll();
  assert.equal(committed.length, 2);
  assert.equal(committed[1]?.text, "Second reply");
  assert.equal(queue.getEntries().length, 0);

  // 4. Failed commit stays visible as failed and Retry re-commits
  shouldSucceed = false;
  const third = queue.schedule({
    targetId: "ask-3",
    threadId: "th-3",
    text: "Will fail once",
    previousDraft: "Will fail once",
    toastLabel: "Sent reply",
  });
  fake.fireNext();
  await Promise.resolve();
  assert.equal(queue.getEntries()[0]?.status, "failed");

  shouldSucceed = true;
  await queue.retry(third.id);
  assert.equal(queue.getEntries().length, 0);
  assert.equal(committed.length, 4);

  queue.dispose();
});

void test("createDelayedSendQueue preserves attachments across schedule, Undo, and commit", async () => {
  const fake = makeFakeTimers();
  const committed: DelayedSendEntry[] = [];
  const queue = createDelayedSendQueue({
    timers: fake.timers,
    onChange: () => undefined,
    onCommit: async (entry) => {
      committed.push(entry);
      return true;
    },
  });

  const sampleAtt: Attachment = {
    id: "att-1",
    kind: "image",
    mimeType: "image/png",
    fileName: "mockup.png",
    filePath: "/api/targets/ask-1/uploads/att-1",
    width: 400,
    height: 300,
  };
  const withAtt = queue.schedule({
    targetId: "ask-1",
    threadId: "th-att",
    text: "",
    attachments: [sampleAtt],
    previousDraft: "",
    previousAttachments: [sampleAtt],
    toastLabel: "Sent attachment",
  });
  const undoneAtt = queue.undo(withAtt.id);
  assert.ok(undoneAtt);
  assert.equal(undoneAtt.restoredAttachments.length, 1);
  assert.equal(undoneAtt.restoredAttachments[0]?.id, "att-1");

  queue.schedule({
    targetId: "ask-1",
    threadId: "th-att",
    text: "See sketch",
    attachments: [sampleAtt],
    previousDraft: "See sketch",
    previousAttachments: [sampleAtt],
    toastLabel: "Sent reply",
  });
  await queue.flushAll();
  assert.equal(committed.at(-1)?.attachments?.length, 1);
  assert.equal(committed.at(-1)?.attachments?.[0]?.id, "att-1");

  queue.dispose();
});

function makePageItem(
  overrides: Partial<WorkbenchPageItem> & { docId: string; title: string },
): WorkbenchPageItem {
  return {
    kind: "page",
    typeLabel: "Page",
    key: `page:${overrides.docId}`,
    pinDocId: overrides.docId,
    targetId: overrides.docId,
    subtitle: null,
    snippet: "",
    namespace: "docs",
    href: `/a/${overrides.docId}`,
    isCurrent: false,
    isPinned: false,
    revision: null,
    hubHit: null,
    unread: false,
    updatedAt: "2026-12-12T10:00:00Z",
    ...overrides,
  };
}

function makeThreadItem(
  overrides: Partial<WorkbenchThreadItem> & {
    targetId: string;
    threadId: string;
    title: string;
  },
): WorkbenchThreadItem {
  const pinDocId = `thread:${overrides.targetId}:${overrides.threadId}`;
  const isAsk = overrides.isAsk ?? true;
  return {
    kind: "thread",
    typeLabel: overrides.typeLabel ?? (isAsk ? "Ask" : "Thread"),
    key: pinDocId,
    pinDocId,
    isLocal: false,
    isExternal: true,
    isAsk,
    isOnCurrentRoute: false,
    anchorRoute: null,
    namespace: "payments",
    targetTitle: "Payments",
    sourceLabel: null,
    sourceHref: null,
    anchorQuote: null,
    canLocateOnPage: false,
    options: [],
    messages: [],
    unread: false,
    resolved: false,
    isPinned: false,
    revision: null,
    updatedAt: "2026-12-12T10:00:00Z",
    ...overrides,
  };
}

function makeNotifItem(overrides: {
  id: string;
  title: string;
  summary: string;
  category?: "proposal" | "round" | "reply";
  namespace?: string;
  unread?: boolean;
  updatedAt?: string;
}): WorkbenchNotificationItem {
  const notif = {
    id: overrides.id,
    providerId: "pair",
    namespace: overrides.namespace ?? "pair",
    targetId: "sess-1",
    title: overrides.title,
    summary: overrides.summary,
    category: overrides.category ?? "round",
    href: "/s/sess-1/work",
    fallbackHref: "/s/sess-1/work",
    unread: overrides.unread ?? true,
    createdAt: overrides.updatedAt ?? "2026-12-12T11:00:00Z",
  };
  return {
    kind: "notification",
    typeLabel: resolveNotificationTypeLabel(notif),
    key: `notif:${notif.id}`,
    notification: notif,
    title: notif.title,
    namespace: notif.namespace,
    unread: notif.unread,
    updatedAt: notif.createdAt,
  };
}

void test("pinning sorts pinned pages and threads to the top and exposes pinDocId on both", () => {
  const unreadThread = makeThreadItem({
    targetId: "ask-1",
    threadId: "th-unread",
    title: "Unread question",
    unread: true,
    updatedAt: "2026-12-12T12:00:00Z",
  });
  const pinnedPage = makePageItem({
    docId: "artifact:guide",
    title: "Architecture Guide",
    isPinned: true,
    updatedAt: "2026-12-12T08:00:00Z",
  });
  const pinnedThread = makeThreadItem({
    targetId: "ask-2",
    threadId: "th-pinned",
    title: "Pinned webhook spec",
    unread: true,
    isPinned: true,
    updatedAt: "2026-12-12T09:00:00Z",
  });
  const plainPage = makePageItem({
    docId: "artifact:plain",
    title: "Plain doc",
    updatedAt: "2026-12-12T13:00:00Z",
  });

  assert.equal(
    getWorkbenchItemPinDocId(pinnedThread),
    "thread:ask-2:th-pinned",
  );
  assert.equal(getWorkbenchItemPinDocId(pinnedPage), "artifact:guide");
  assert.equal(isWorkbenchItemPinned(pinnedThread), true);
  assert.equal(isWorkbenchItemPinned(unreadThread), false);

  const items: WorkbenchItem[] = [
    plainPage,
    unreadThread,
    pinnedPage,
    pinnedThread,
  ];
  const sorted = sortWorkbenchItems(items);
  assert.deepEqual(
    sorted.map((item) => item.key),
    [pinnedThread.key, pinnedPage.key, unreadThread.key, plainPage.key],
  );
  assert.deepEqual(
    parsePinnedIdsPayload({
      hits: [],
      pinnedIds: ["artifact:guide", "thread:ask-2:th-pinned"],
    }),
    ["artifact:guide", "thread:ask-2:th-pinned"],
  );
});

void test("overlayReducer preserves Workbench thread draft and attachments across DrawingStage Done/Cancel and Lightbox Close", () => {
  const existingAtt: Attachment = {
    id: "att-existing",
    kind: "image",
    mimeType: "image/png",
    fileName: "existing.png",
    filePath: "/api/targets/ask-1/uploads/att-existing",
    width: 100,
    height: 100,
  };
  const drawnAtt: Attachment = {
    id: "att-drawn",
    kind: "drawing",
    mimeType: "image/png",
    fileName: "sketch.png",
    filePath: "uploads/ask-1/att-drawn-sketch.png",
    width: 520,
    height: 320,
  };
  const scene = createBlankScene({ width: 520, height: 320 });
  const stageSurface: OverlaySurface = {
    kind: "stage",
    mode: "blank",
    scene,
    scenes: { blank: scene },
    origin: {
      kind: "sheet",
      initialTab: "updates",
      threadKey: "thread:ask-1:th-1",
      threadId: "th-1",
      targetId: "ask-1",
      draftText: "Here is my sketch",
      attachments: [existingAtt],
    },
  };

  // Cancel returns cleanly to sheet without losing draft or existing attachments
  const cancelled = overlayReducer(stageSurface, {
    type: "stage_edit",
    edit: { kind: "cancel" },
  });
  assert.equal(cancelled.kind, "sheet");
  assert.equal(cancelled.initialTab, "updates");
  assert.equal(cancelled.initialThreadId, "th-1");
  assert.equal(cancelled.pendingReplyDraft?.text, "Here is my sketch");
  assert.deepEqual(
    cancelled.pendingReplyDraft?.attachments.map((a) => a.id),
    ["att-existing"],
  );

  // Done attaches the new drawing and returns to the same thread & draft
  const attached = overlayReducer(stageSurface, {
    type: "stage_attached",
    origin: stageSurface.origin,
    attachment: drawnAtt,
  });
  assert.equal(attached.kind, "sheet");
  assert.equal(attached.initialThreadId, "th-1");
  assert.equal(attached.pendingReplyDraft?.text, "Here is my sketch");
  assert.deepEqual(
    attached.pendingReplyDraft?.attachments.map((a) => a.id),
    ["att-existing", "att-drawn"],
  );

  // Lightbox Close restores the sheet thread + pending draft
  const lightboxSurface: OverlaySurface = {
    kind: "lightbox",
    attachment: drawnAtt,
    returnTo: {
      kind: "sheet",
      initialTab: "updates",
      initialThreadId: "th-1",
      targetId: "ask-1",
      pendingReplyDraft: {
        threadKey: "thread:ask-1:th-1",
        text: "Still typing",
        attachments: [existingAtt, drawnAtt],
      },
      editable: true,
    },
  };
  const closed = overlayReducer(lightboxSurface, { type: "close_lightbox" });
  assert.equal(closed.kind, "sheet");
  assert.equal(closed.initialThreadId, "th-1");
  assert.equal(closed.pendingReplyDraft?.text, "Still typing");
  assert.equal(closed.pendingReplyDraft?.attachments.length, 2);

  assert.equal(
    resolveTargetApiBase("/__pair/api/artifacts/doc-1", "ask-9"),
    "/__pair/api/artifacts/ask-9",
  );
});

void test("buildRowSubline formats quiet 2-line metadata with type taxonomy without duplicating title or namespace", () => {
  const ask = makeThreadItem({
    targetId: "ask-1",
    threadId: "th-1",
    title: "Webhook retry policy",
    namespace: "payments",
    messages: [
      {
        id: "m-1",
        author: "agent",
        text: "Keep claimed event IDs for 7 days?",
        attachments: [],
        createdAt: "2026-12-12T10:00:00Z",
      },
    ],
  });
  assert.equal(
    buildRowSubline(ask, null),
    "Ask · payments · Keep claimed event IDs for 7 days?",
  );
  // Scoped namespace hides the redundant namespace prefix while keeping type word
  assert.equal(
    buildRowSubline(ask, "payments"),
    "Ask · Keep claimed event IDs for 7 days?",
  );

  // Fallback "ask" namespace is not duplicated beside "Ask" typeLabel
  const defaultAsk = makeThreadItem({
    targetId: "ask-2",
    threadId: "th-2",
    title: "Ship migration now?",
    namespace: "ask",
    messages: [
      {
        id: "m-2",
        author: "agent",
        text: "Ready to run on staging?",
        attachments: [],
        createdAt: "2026-12-12T10:00:00Z",
      },
    ],
  });
  assert.equal(
    buildRowSubline(defaultAsk, null),
    "Ask · Ready to run on staging?",
  );

  const reviewerThread = makeThreadItem({
    targetId: "sess-1",
    threadId: "th-3",
    title: "Ledger write failure",
    isAsk: false,
    isExternal: false,
    namespace: "pair",
    messages: [
      {
        id: "m-3",
        author: "reviewer",
        text: "If the ledger write fails, should we retry?",
        attachments: [],
        createdAt: "2026-12-12T10:00:00Z",
      },
    ],
  });
  assert.equal(
    buildRowSubline(reviewerThread, null),
    "Thread · pair · If the ledger write fails, should we retry?",
  );

  const proposal = makeNotifItem({
    id: "prop-1",
    title: "Proposal: Bounded DLQ",
    summary: "Proposes a bounded DLQ for failed webhooks.",
    category: "proposal",
  });
  assert.equal(
    buildRowSubline(proposal, null),
    "Proposal · pair · Proposes a bounded DLQ for failed webhooks.",
  );

  // Duplicate snippet matching title verbatim is never repeated
  const dupPage = makePageItem({
    docId: "artifact:dup",
    title: "Billing Runbook",
    namespace: "payments",
    snippet: "Billing Runbook",
  });
  assert.equal(buildRowSubline(dupPage, null), "Page · payments");

  // Leading repeated title in FTS fallback body snippet is stripped cleanly
  const prefixedPage = makePageItem({
    docId: "artifact:prefixed",
    title: "Billing Incident Runbook",
    namespace: "payments",
    snippet: "Billing Incident Runbook Check dead-letter queue first.",
  });
  assert.equal(
    buildRowSubline(prefixedPage, null),
    "Page · payments · Check dead-letter queue first.",
  );

  assert.equal(
    resolveThreadTypeLabel({
      isExternal: true,
      firstAuthor: "agent",
      optionCount: 0,
      resolved: false,
    }),
    "Ask",
  );
  assert.equal(
    resolveThreadTypeLabel({
      isExternal: false,
      firstAuthor: "reviewer",
      optionCount: 0,
      resolved: false,
    }),
    "Thread",
  );
});

void test("sortWorkbenchItems and groupWorkbenchListSections keep Needs answer, Pinned, and Unread ahead of Recent and preserve search relevance", () => {
  const unreadAsk = makeThreadItem({
    targetId: "ask-1",
    threadId: "th-ask",
    title: "Retention window?",
    isAsk: true,
    unread: true,
    updatedAt: "2026-12-12T10:00:00Z",
  });
  const unreadNotif = makeNotifItem({
    id: "n-1",
    title: "Proposal: DLQ",
    summary: "Add dead-letter queue",
    category: "proposal",
    unread: true,
    updatedAt: "2026-12-12T12:00:00Z",
  });
  const pinnedPage = makePageItem({
    docId: "artifact:pinned",
    title: "Pinned Runbook",
    isPinned: true,
    updatedAt: "2026-12-12T08:00:00Z",
  });
  const recentPageA = makePageItem({
    docId: "artifact:a",
    title: "First search match",
    updatedAt: "2026-12-12T07:00:00Z",
  });
  const recentPageB = makePageItem({
    docId: "artifact:b",
    title: "Second search match",
    updatedAt: "2026-12-12T13:00:00Z",
  });

  const waitingThread = makeThreadItem({
    targetId: "ask-1",
    threadId: "th-waiting",
    title: "Ready for review?",
    unread: false,
    updatedAt: "2026-12-12T11:00:00Z",
    messages: [
      {
        id: "m-w1",
        author: "agent",
        text: "Looks good?",
        attachments: [],
        createdAt: "2026-12-12T11:00:00Z",
      },
    ],
  });

  // Inbox view groups Unread ahead of Waiting on you (keeping unread Asks first inside Unread)
  const inboxSorted = sortWorkbenchItems(
    [waitingThread, unreadNotif, unreadAsk],
    { mode: "inbox" },
  );
  assert.deepEqual(
    inboxSorted.map((item) => item.key),
    [unreadAsk.key, unreadNotif.key, waitingThread.key],
  );
  const inboxSections = groupWorkbenchListSections(inboxSorted, {
    view: "inbox",
    isSearching: false,
  });
  assert.deepEqual(
    inboxSections.map((s) => s.title),
    ["Unread", "Waiting on you"],
  );

  // All view sorts Pinned -> Unread (Asks first) -> Recent (newest first)
  const allSorted = sortWorkbenchItems([
    recentPageA,
    unreadNotif,
    unreadAsk,
    pinnedPage,
    recentPageB,
  ]);
  assert.deepEqual(
    allSorted.map((item) => item.key),
    [
      pinnedPage.key,
      unreadAsk.key,
      unreadNotif.key,
      recentPageB.key,
      recentPageA.key,
    ],
  );
  const allSections = groupWorkbenchListSections(allSorted, {
    view: "search",
    isSearching: false,
  });
  assert.deepEqual(
    allSections.map((s) => s.title),
    ["Pinned", "Unread", "Recent"],
  );

  // Search mode sorts Pinned -> Unread -> Read while preserving relevance order within each group
  const searchSorted = sortWorkbenchItems(
    [recentPageA, recentPageB, unreadNotif, pinnedPage],
    { mode: "search" },
  );
  assert.deepEqual(
    searchSorted.map((item) => item.key),
    [pinnedPage.key, unreadNotif.key, recentPageA.key, recentPageB.key],
  );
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

void test("WorkbenchFilterBar helpers filter by local scope, revision, dynamic kinds, and sync in: namespace queries", () => {
  const localThread = makeThreadItem({
    targetId: "doc-1",
    threadId: "t-local",
    title: "Local thread",
    isLocal: true,
    isAsk: false,
    revision: 2,
  });
  const remoteAsk = makeThreadItem({
    targetId: "doc-2",
    threadId: "t-remote",
    title: "Remote question",
    isLocal: false,
    isAsk: true,
    revision: 1,
  });
  const pageRev2: WorkbenchPageItem = {
    ...makePageItem({ docId: "p-2", title: "Latest page" }),
    targetId: "doc-1",
    revision: 2,
  };
  const pageRev1: WorkbenchPageItem = {
    ...makePageItem({ docId: "p-1", title: "Older page" }),
    targetId: "doc-2",
    revision: 1,
  };
  const proposal = makeNotifItem({
    id: "n-prop",
    title: "Add caching",
    summary: "Proposal summary",
    category: "proposal",
  });
  const all: WorkbenchItem[] = [
    localThread,
    remoteAsk,
    pageRev2,
    pageRev1,
    proposal,
  ];

  // Dynamic kind counts respect core order then alphabetical plugin kinds
  assert.deepEqual(
    collectKindCounts(all).map((k) => [k.label, k.plural, k.count]),
    [
      ["Thread", "Threads", 1],
      ["Ask", "Questions", 1],
      ["Page", "Pages", 2],
      ["Proposal", "Proposals", 1],
    ],
  );

  // Available revisions sorted descending
  assert.deepEqual(collectAvailableRevisions(all), [2, 1]);

  // Local scope keeps only items belonging to current artifactId
  const localOnly = filterWorkbenchItems(
    all,
    { localOnly: true, selectedKinds: [], revisionFilter: null },
    "doc-1",
  );
  assert.deepEqual(
    localOnly.map((item) => item.key),
    [localThread.key, pageRev2.key],
  );

  // Multi-select kinds filter composes with scope
  const threadsAndProposals = filterWorkbenchItems(
    all,
    {
      localOnly: false,
      selectedKinds: ["Thread", "Proposal"],
      revisionFilter: null,
    },
    "doc-1",
  );
  assert.deepEqual(
    threadsAndProposals.map((item) => item.key),
    [localThread.key, proposal.key],
  );

  // Revision filter retains both threads and pages belonging to the selected revision
  const rev1Only = filterWorkbenchItems(
    all,
    { localOnly: false, selectedKinds: [], revisionFilter: 1 },
    "doc-1",
  );
  assert.deepEqual(
    rev1Only.map((item) => item.key),
    [remoteAsk.key, pageRev1.key],
  );
  const rev2Only = filterWorkbenchItems(
    all,
    { localOnly: false, selectedKinds: [], revisionFilter: 2 },
    "doc-1",
  );
  assert.deepEqual(
    rev2Only.map((item) => item.key),
    [localThread.key, pageRev2.key],
  );

  // Scope dropdown <-> in:<ns> search syntax stays cleanly in sync
  assert.equal(
    setNamespaceInQuery("auth flow", "payments"),
    "in:payments auth flow",
  );
  assert.equal(
    setNamespaceInQuery("in:old auth flow", "payments"),
    "in:payments auth flow",
  );
  assert.equal(setNamespaceInQuery("in:payments auth flow", null), "auth flow");
  assert.equal(setNamespaceInQuery("in:payments", null), "");
  assert.equal(hasNamespaceToken("in:payments"), true);
  assert.equal(hasNamespaceToken("auth in:payments"), true);
  assert.equal(hasNamespaceToken("login"), false);

  // parseEnrichedThread preserves revision and summarizeLine strips inline Markdown cleanly
  const parsedRev = parseEnrichedThread({
    id: "th-r2",
    targetId: "doc-1",
    revision: 2,
    href: "/a/doc-1#thread=th-r2",
    state: "unread",
    messages: [],
  });
  assert.equal(parsedRev?.revision, 2);
  assert.equal(
    summarizeLine(
      "Use **Expo** with *React Native*, __strict__ types, `eas_build`, and [docs](https://expo.dev) [hit]",
      "fallback",
    ),
    "Use Expo with React Native, strict types, eas_build, and docs [hit]",
  );
});
