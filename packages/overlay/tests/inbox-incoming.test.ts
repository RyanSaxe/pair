import assert from "node:assert/strict";
import test from "node:test";
import type {
  WorkbenchListSection,
  WorkbenchThreadItem,
} from "../src/hooks/workbenchTypes.ts";
import {
  createInboxOrderState,
  flushDeferredInboxUnread,
  INBOX_UNREAD_SECTION,
  projectInboxOrderSections,
  reconcileInboxOrderState,
} from "../src/state/inboxIncoming.ts";

function makeThreadItem(
  id: string,
  opts?: { readonly unread?: boolean },
): WorkbenchThreadItem {
  const now = "2026-12-22T00:00:00.000Z";
  return {
    kind: "thread",
    typeLabel: "Thread",
    key: `thread:art:${id}`,
    threadId: id,
    targetId: "art",
    isLocal: true,
    isExternal: false,
    isAsk: false,
    isOnCurrentRoute: true,
    anchorRoute: "/p/1",
    title: `Thread ${id}`,
    namespace: "pair",
    targetTitle: "Art",
    sourceLabel: null,
    sourceHref: null,
    anchorQuote: null,
    canLocateOnPage: false,
    options: [],
    messages: [],
    unread: Boolean(opts?.unread),
    resolved: false,
    isPinned: false,
    pinDocId: `thread:art:${id}`,
    revision: 1,
    updatedAt: now,
  };
}

function sectionKeys(
  sections: readonly WorkbenchListSection[],
  index: number,
): string[] {
  return sections[index]?.items.map((item) => item.key) ?? [];
}

void test("Option 3 Hybrid keeps unread->read frozen and promotes incoming unread at scrollTop=0", () => {
  const t1 = makeThreadItem("t1", { unread: true });
  const t2 = makeThreadItem("t2", { unread: false });
  const t3 = makeThreadItem("t3", { unread: false });
  const initial: WorkbenchListSection[] = [
    { title: INBOX_UNREAD_SECTION, items: [t1] },
    { title: "Waiting on you", items: [t2, t3] },
  ];

  const s0 = createInboxOrderState("inbox|1", initial);
  assert.equal(s0.deferredUnreadKeys.size, 0);

  // Reading t1 leaves it frozen in place (zero row teleport)
  const afterRead: WorkbenchListSection[] = [
    { title: "Waiting on you", items: [{ ...t1, unread: false }, t2, t3] },
  ];
  const r1 = reconcileInboxOrderState(s0, afterRead, {
    epochKey: "inbox|1",
    trackIncomingUnread: true,
    listScrolledDown: false,
  });
  assert.deepEqual(r1.surfacedKeys, []);
  const projAfterRead = projectInboxOrderSections(afterRead, r1.state);
  assert.equal(projAfterRead[0]?.title, INBOX_UNREAD_SECTION);
  assert.deepEqual(sectionKeys(projAfterRead, 0), [t1.key]);

  // At scrollTop=0, existing thread t3 flipping unread promotes directly to top of Unread
  const t3Unread = { ...t3, unread: true };
  const afterTopArrival: WorkbenchListSection[] = [
    { title: INBOX_UNREAD_SECTION, items: [t3Unread] },
    { title: "Waiting on you", items: [{ ...t1, unread: false }, t2] },
  ];
  const r2 = reconcileInboxOrderState(r1.state, afterTopArrival, {
    epochKey: "inbox|1",
    trackIncomingUnread: true,
    listScrolledDown: false,
  });
  assert.deepEqual(r2.surfacedKeys, [t3.key]);
  assert.equal(r2.state.deferredUnreadKeys.size, 0);
  const projTop = projectInboxOrderSections(afterTopArrival, r2.state);
  assert.equal(projTop[0]?.title, INBOX_UNREAD_SECTION);
  assert.deepEqual(sectionKeys(projTop, 0), [t3.key, t1.key]);
});

void test("Option 3 Hybrid locks rows while scrolled down, pulses pill on extra arrivals, and flushes to top on reveal", () => {
  const t1 = makeThreadItem("t1", { unread: false });
  const t2 = makeThreadItem("t2", { unread: false });
  const t3 = makeThreadItem("t3", { unread: true });
  const s0 = createInboxOrderState("inbox|2", [
    { title: INBOX_UNREAD_SECTION, items: [t3] },
    { title: "Waiting on you", items: [t1, t2] },
  ]);

  // First arrival while scrolled down locks existing rows and populates deferredUnreadKeys
  const t2Unread = { ...t2, unread: true };
  const afterScrolled1: WorkbenchListSection[] = [
    { title: INBOX_UNREAD_SECTION, items: [t2Unread, t3] },
    { title: "Waiting on you", items: [t1] },
  ];
  const r1 = reconcileInboxOrderState(s0, afterScrolled1, {
    epochKey: "inbox|2",
    trackIncomingUnread: true,
    listScrolledDown: true,
  });
  assert.deepEqual(r1.surfacedKeys, []);
  assert.equal(r1.state.deferredUnreadKeys.size, 1);
  assert.equal(r1.state.pillPulseSeq, 0);
  const proj1 = projectInboxOrderSections(afterScrolled1, r1.state);
  assert.deepEqual(sectionKeys(proj1, 0), [t3.key]);
  assert.deepEqual(sectionKeys(proj1, 1), [t1.key, t2.key]);

  // Second arrival while pill is visible bumps pillPulseSeq and parks brand-new item below
  const t4Unread = makeThreadItem("t4", { unread: true });
  const afterScrolled2: WorkbenchListSection[] = [
    { title: INBOX_UNREAD_SECTION, items: [t4Unread, t2Unread, t3] },
    { title: "Waiting on you", items: [t1] },
  ];
  const r2 = reconcileInboxOrderState(r1.state, afterScrolled2, {
    epochKey: "inbox|2",
    trackIncomingUnread: true,
    listScrolledDown: true,
  });
  assert.equal(r2.state.deferredUnreadKeys.size, 2);
  assert.equal(r2.state.pillPulseSeq, 1);
  assert.deepEqual(
    sectionKeys(projectInboxOrderSections(afterScrolled2, r2.state), 0),
    [t3.key],
  );

  // Clicking the pill promotes both deferred items to the top of Unread
  const flushed = flushDeferredInboxUnread(r2.state, afterScrolled2);
  assert.equal(flushed.state.deferredUnreadKeys.size, 0);
  const topKeys = sectionKeys(
    projectInboxOrderSections(afterScrolled2, flushed.state),
    0,
  ).slice(0, 2);
  assert.deepEqual(
    topKeys.toSorted((a, b) => a.localeCompare(b)),
    [t2.key, t4Unread.key].toSorted((a, b) => a.localeCompare(b)),
  );
});
