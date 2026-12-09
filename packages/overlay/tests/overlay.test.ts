import assert from "node:assert/strict";
import test from "node:test";
import { getPhaseSendIntents } from "@pair/protocol";
import type { NotificationItem, Thread } from "@pair/protocol";
import {
  buildOverlayBundle,
  buildOverlayCss,
  clampDockPosition,
  clearOverlayBundleCache,
  createInitialState,
  cycleUnreadNotification,
  getBellUnreadCount,
  getSendDraftCount,
  groupThreadsByState,
  readCommentOnStorage,
  reduceOverlayState,
  splitCodeViewSelection,
  writeCommentOnStorage,
} from "../src/index.ts";
import type { SelectionNodeLike } from "../src/index.ts";

function makeNotification(
  overrides: Partial<NotificationItem> & { id: string; targetId: string },
): NotificationItem {
  return {
    id: overrides.id,
    providerId: overrides.providerId ?? "pair",
    namespace: overrides.namespace ?? "pair",
    targetId: overrides.targetId,
    title: overrides.title ?? `Title ${overrides.id}`,
    summary: overrides.summary ?? `Summary ${overrides.id}`,
    category: overrides.category ?? "reply",
    href: overrides.href ?? `/a/${overrides.targetId}#${overrides.id}`,
    fallbackHref: overrides.fallbackHref ?? `/a/${overrides.targetId}`,
    unread: overrides.unread ?? true,
    createdAt: overrides.createdAt ?? "2026-12-09T20:00:00.000Z",
  };
}

function makeThread(
  id: string,
  state: Thread["state"],
  targetId = "art-1",
): Thread {
  return {
    id,
    targetId,
    revision: 1,
    anchor: { type: "text", quote: `Anchor for ${id}` },
    state,
    messages: [
      {
        id: `msg-${id}`,
        author: "reviewer",
        text: `Message for ${id}`,
        createdAt: "2026-12-09T20:00:00.000Z",
      },
    ],
    createdAt: "2026-12-09T20:00:00.000Z",
    updatedAt: "2026-12-09T20:00:00.000Z",
  };
}

void test("buildOverlayBundle compiles cleanly with esbuild into a browser IIFE bundle", async () => {
  clearOverlayBundleCache();
  const bundle = await buildOverlayBundle();
  assert.ok(bundle.length > 2000, "Expected substantial compiled bundle");
  assert.match(bundle, /\(\(\) => \{|^\s*!\s*function|\(\s*function/);
  assert.match(bundle, /__pair_overlay_host__/);
  assert.match(bundle, /pair-jump-pulse/);

  const cached = await buildOverlayBundle();
  assert.equal(cached, bundle, "Expected in-memory memoized bundle");
});

void test("draft count stays exclusively on Send and never on Bell unread count", () => {
  let state = createInitialState({ targetId: "target-a" });
  assert.equal(getSendDraftCount(state), 0);
  assert.equal(getBellUnreadCount(state), 0);

  state = reduceOverlayState(state, {
    type: "add-draft",
    draft: { id: "d-1", kind: "note", text: "Fix spacing" },
  });
  state = reduceOverlayState(state, {
    type: "add-draft",
    draft: { id: "d-2", kind: "drawing", text: "Highlighted box" },
  });

  assert.equal(getSendDraftCount(state), 2);
  assert.equal(getBellUnreadCount(state), 0);

  state = reduceOverlayState(state, {
    type: "set-notifications",
    notifications: [
      makeNotification({ id: "n-1", targetId: "target-a", unread: true }),
      makeNotification({ id: "n-2", targetId: "target-a", unread: false }),
    ],
  });
  assert.equal(getSendDraftCount(state), 2);
  assert.equal(getBellUnreadCount(state), 1);
});

void test("cycleUnreadNotification handles U and Shift+U wrapping plus Focus mute filtering", () => {
  const notifications: NotificationItem[] = [
    makeNotification({ id: "n-here-1", targetId: "here", unread: true }),
    makeNotification({ id: "n-read", targetId: "here", unread: false }),
    makeNotification({ id: "n-else-1", targetId: "other", unread: true }),
    makeNotification({ id: "n-here-2", targetId: "here", unread: true }),
  ];

  const first = cycleUnreadNotification(notifications, null, "next");
  assert.equal(first?.id, "n-here-1");

  const second = cycleUnreadNotification(notifications, "n-here-1", "next");
  assert.equal(second?.id, "n-else-1");

  const third = cycleUnreadNotification(notifications, "n-else-1", "next");
  assert.equal(third?.id, "n-here-2");

  const wrappedNext = cycleUnreadNotification(
    notifications,
    "n-here-2",
    "next",
  );
  assert.equal(wrappedNext?.id, "n-here-1");

  const wrappedPrev = cycleUnreadNotification(
    notifications,
    "n-here-1",
    "prev",
  );
  assert.equal(wrappedPrev?.id, "n-here-2");

  const fromNullPrev = cycleUnreadNotification(notifications, null, "prev");
  assert.equal(fromNullPrev?.id, "n-here-2");

  const focusNext = cycleUnreadNotification(notifications, "n-here-1", {
    direction: "next",
    currentTargetId: "here",
    focusMute: true,
  });
  assert.equal(focusNext?.id, "n-here-2");

  const focusWrap = cycleUnreadNotification(notifications, "n-here-2", {
    direction: "next",
    currentTargetId: "here",
    focusMute: true,
  });
  assert.equal(focusWrap?.id, "n-here-1");
});

void test("getPhaseSendIntents and phase transitions switch defaults across iterate, plan, and build", () => {
  let state = createInitialState({ phase: "iterate" });
  assert.equal(state.selectedIntent, "keep-iterating");
  assert.equal(getPhaseSendIntents("iterate").length, 3);

  state = reduceOverlayState(state, { type: "set-phase", phase: "plan" });
  assert.equal(state.selectedIntent, "update-plan");
  assert.equal(getPhaseSendIntents("plan").length, 3);

  state = reduceOverlayState(state, { type: "set-phase", phase: "build" });
  assert.equal(state.selectedIntent, "keep-building");
  assert.equal(getPhaseSendIntents("build").length, 3);
});

void test("clampDockPosition constrains dock drag offsets to viewport bounds", () => {
  const clampedDesktop = clampDockPosition({
    position: { x: 2000, y: -2000 },
    viewport: { width: 1280, height: 800 },
  });
  assert.ok(clampedDesktop.x <= (1280 - 275) / 2);
  assert.ok(clampedDesktop.y >= -(800 - 42 - 28));
  assert.ok(clampedDesktop.y <= 0);

  const clampedBelow = clampDockPosition({
    position: { x: -2000, y: 120 },
    viewport: { width: 375, height: 667 },
  });
  assert.equal(clampedBelow.y, 0);
  assert.ok(clampedBelow.x >= -((375 - 283) / 2));
});

void test("commentOn storage persistence and pending drawing preservation across composer close", () => {
  const store = new Map<string, string>();
  const fakeStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
  };
  assert.equal(readCommentOnStorage(fakeStorage), true);
  writeCommentOnStorage(fakeStorage, false);
  assert.equal(readCommentOnStorage(fakeStorage), false);

  let state = createInitialState();
  state = reduceOverlayState(state, {
    type: "set-pending-drawing",
    drawing: { dataUrl: "data:image/png;base64,AAA", width: 300, height: 200 },
  });
  state = reduceOverlayState(state, { type: "open-composer", mode: "note" });
  state = reduceOverlayState(state, { type: "set-modal", modal: "none" });
  assert.equal(state.pendingDrawing?.dataUrl, "data:image/png;base64,AAA");
});

void test("groupThreadsByState partitions threads into unread, replying, waiting, and resolved", () => {
  const groups = groupThreadsByState([
    makeThread("t-1", "unread"),
    makeThread("t-2", "replying"),
    makeThread("t-3", "waiting"),
    makeThread("t-4", "resolved"),
    makeThread("t-5", "unread"),
  ]);
  assert.equal(groups.unread.length, 2);
  assert.equal(groups.replying.length, 1);
  assert.equal(groups.waiting.length, 1);
  assert.equal(groups.resolved.length, 1);
});

void test("buildOverlayCss includes Catppuccin tokens, prefers-reduced-motion, and jump pulse animation", () => {
  const css = buildOverlayCss();
  assert.match(css, /--page:\s*#eff1f5;/);
  assert.match(css, /--accent:\s*#1e66f5;/);
  assert.match(css, /--page:\s*#1a1a27;/);
  assert.match(css, /--accent:\s*#89b4fa;/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(css, /@keyframes pair-jump-pulse/);
  assert.match(css, /width:\s*275px;/);
  assert.match(css, /width:\s*283px;/);
});

void test("splitCodeViewSelection excludes .pk-code-ln and .pk-code-sign gutter nodes", () => {
  const selectionTree: SelectionNodeLike = {
    childNodes: [
      {
        className: "pk-code-line",
        childNodes: [
          { className: "pk-code-ln", textContent: "41" },
          { className: "pk-code-sign", textContent: "-" },
          { className: "pk-code-src", textContent: "const oldVal = 1;" },
        ],
      },
      {
        className: "pk-code-line",
        childNodes: [
          { className: "pk-code-ln", textContent: "42" },
          { className: "pk-code-sign", textContent: "+" },
          { className: "pk-code-src", textContent: "const newVal = 2;" },
        ],
      },
    ],
  };

  const result = splitCodeViewSelection(selectionTree);
  assert.deepEqual(result.lines, ["const oldVal = 1;", "const newVal = 2;"]);
  assert.equal(result.text, "const oldVal = 1;\nconst newVal = 2;");
  assert.doesNotMatch(result.text, /41|42|\+|-/);
});
