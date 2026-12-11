import assert from "node:assert/strict";
import test from "node:test";
import type { NotificationItem, SearchHit } from "@pair/protocol";
import type { FeedbackState, Thread } from "@pair/protocol/overlay-types";
import { partitionReviewQueue } from "../src/actions.ts";
import {
  COMMENT_MODE_CSS,
  isPageShellElement,
  pickHoverBlock,
} from "../src/hooks/commentTargeting.ts";
import {
  computePlaceCoord,
  estimateDockSize,
  ZERO_INSETS,
} from "../src/hooks/useDockPosition.ts";
import {
  buildArtifactRouteUrl,
  buildRevisionHref,
  countDistinctItemRoutes,
  groupItemsByRoute,
} from "../src/route.ts";
import {
  selectStatusPill,
  UNDO_DELETE_DURATION_MS,
} from "../src/state/status.ts";
import {
  selectEscapeAction,
  selectSurfaceFlags,
  SETTINGS_SURFACE,
} from "../src/state/surface.ts";
import {
  collectNamespaces,
  countBellUnread,
  createDockActionRegistry,
  cycleUnreadNotification,
  DEFAULT_DESKTOP_PLACE,
  DEFAULT_MOBILE_PLACE,
  defaultDockPlace,
  DOCK_ICON_PRIORITIES,
  formatActionTip,
  formatAnswersCount,
  formatNotesCount,
  formatThreadsCount,
  groupThreadsByStatus,
  isIgnoredElement,
  isOriginRelativeHref,
  MAX_MOBILE_DOCK_ICONS,
  OVERLAY_HOST_ID,
  parseDockActionConfig,
  parseSettingsSectionConfig,
  parseSnippetHighlights,
  partitionByPriority,
  partitionNotifications,
  readOverlayDistFile,
  readOverlayManifest,
  resolveArtifactsIndexUrl,
  resolveHubBase,
  resolveReplyBase,
  threadPreviewText,
} from "../src/index.ts";

interface MockNode {
  readonly nodeType: number;
  readonly id?: string;
  readonly attrs?: ReadonlySet<string>;
  readonly matchedSelectors?: ReadonlySet<string>;
  readonly parentElement: MockNode | null;
  hasAttribute(name: string): boolean;
  matches(selector: string): boolean;
}

function makeMockElement(options: {
  id?: string;
  attrs?: string[];
  matchedSelectors?: string[];
  parentElement?: MockNode | null;
}): MockNode {
  const attrSet = new Set(options.attrs ?? []);
  const selSet = new Set(options.matchedSelectors ?? []);
  return {
    nodeType: 1,
    id: options.id,
    attrs: attrSet,
    matchedSelectors: selSet,
    parentElement: options.parentElement ?? null,
    hasAttribute: (name: string) => attrSet.has(name),
    matches: (selector: string) => {
      if (selector === "[invalid") throw new SyntaxError("Invalid selector");
      return selSet.has(selector);
    },
  };
}

function makeNotification(
  overrides: Partial<NotificationItem> & { id: string; targetId: string },
): NotificationItem {
  return {
    id: overrides.id,
    providerId: overrides.providerId ?? "hub",
    namespace: overrides.namespace ?? "default",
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

function makeThread(id: string, overrides: Partial<Thread> = {}): Thread {
  return {
    id,
    anchor: overrides.anchor ?? { kind: "page" },
    messages: overrides.messages ?? [
      {
        id: `msg-${id}`,
        author: "reviewer",
        markdown: `Question for ${id}`,
        attachments: [],
        createdAt: "2026-12-09T20:00:00.000Z",
      },
    ],
    includeInReview: overrides.includeInReview ?? true,
    resolved: overrides.resolved ?? false,
    unread: overrides.unread ?? false,
    acknowledgedAt: overrides.acknowledgedAt,
    acknowledgedMessageId: overrides.acknowledgedMessageId,
    agreedAt: overrides.agreedAt,
    agreedMessageId: overrides.agreedMessageId,
    createdAt: overrides.createdAt ?? "2026-12-09T20:00:00.000Z",
    updatedAt: overrides.updatedAt ?? "2026-12-09T20:00:00.000Z",
  };
}

function makeSearchHit(id: string, namespace: string): SearchHit {
  return {
    document: {
      id,
      providerId: "hub",
      namespace,
      targetId: id,
      title: `Doc ${id}`,
      body: "Body text",
      href: `/a/${id}`,
      tier: "live",
      tags: [],
      updatedAt: "2026-12-09T20:00:00.000Z",
    },
    snippet: "Context [matched] text",
    score: 100,
  };
}

void test("isIgnoredElement detects data-pair-ignore, overlay host, custom ignoreSelectors, and text node ancestors", () => {
  assert.equal(isIgnoredElement(null), false);

  const ignoredParent = makeMockElement({ attrs: ["data-pair-ignore"] });
  const childInsideIgnored = makeMockElement({ parentElement: ignoredParent });
  const textInsideIgnored = {
    nodeType: 3,
    parentElement: childInsideIgnored,
  };
  assert.equal(isIgnoredElement(ignoredParent), true);
  assert.equal(isIgnoredElement(childInsideIgnored), true);
  assert.equal(isIgnoredElement(textInsideIgnored), true);

  const hostNode = makeMockElement({ id: OVERLAY_HOST_ID });
  const insideHost = makeMockElement({ parentElement: hostNode });
  assert.equal(isIgnoredElement(insideHost), true);

  const customChrome = makeMockElement({ matchedSelectors: [".host-nav"] });
  const childInChrome = makeMockElement({ parentElement: customChrome });
  assert.equal(isIgnoredElement(childInChrome), false);
  assert.equal(
    isIgnoredElement(childInChrome, ["[invalid", ".host-nav"]),
    true,
  );

  const normal = makeMockElement({ matchedSelectors: [".article-body"] });
  assert.equal(isIgnoredElement(normal, [".host-nav"]), false);
});

void test("readOverlayDistFile rejects path traversal and reads built overlay bundle and manifest", () => {
  assert.equal(readOverlayDistFile(""), null);
  assert.equal(readOverlayDistFile("../package.json"), null);
  assert.equal(readOverlayDistFile("nonexistent-file.js"), null);

  const bundle = readOverlayDistFile("overlay.js");
  assert.ok(bundle && bundle.length > 1000, "Expected built overlay.js bundle");
  const manifest = readOverlayManifest();
  assert.equal(typeof manifest["overlay.js"], "string");
});

void test("partitionNotifications and countBellUnread split Here/Elsewhere and respect Focus mute", () => {
  const items: NotificationItem[] = [
    makeNotification({ id: "n-1", targetId: "target-a", unread: true }),
    makeNotification({ id: "n-2", targetId: "target-a", unread: false }),
    makeNotification({ id: "n-3", targetId: "target-b", unread: true }),
  ];

  const split = partitionNotifications(items, "target-a");
  assert.equal(split.here.length, 2);
  assert.equal(split.elsewhere.length, 1);

  assert.equal(
    countBellUnread({
      notifications: items,
      currentTargetId: "target-a",
      focusMute: false,
    }),
    2,
  );
  assert.equal(
    countBellUnread({
      notifications: items,
      currentTargetId: "target-a",
      focusMute: true,
    }),
    1,
  );
  assert.equal(
    countBellUnread({
      notifications: [],
      unreadThreadIds: new Set(["t-1", "t-2"]),
      currentTargetId: "target-a",
    }),
    2,
  );
});

void test("cycleUnreadNotification handles U and Shift+U wrapping plus Focus mute filtering", () => {
  const notifications: NotificationItem[] = [
    makeNotification({ id: "n-here-1", targetId: "here", unread: true }),
    makeNotification({ id: "n-read", targetId: "here", unread: false }),
    makeNotification({ id: "n-else-1", targetId: "other", unread: true }),
    makeNotification({ id: "n-here-2", targetId: "here", unread: true }),
  ];

  assert.equal(
    cycleUnreadNotification(notifications, null, "next")?.id,
    "n-here-1",
  );
  assert.equal(
    cycleUnreadNotification(notifications, "n-here-1", "next")?.id,
    "n-else-1",
  );
  assert.equal(
    cycleUnreadNotification(notifications, "n-else-1", "next")?.id,
    "n-here-2",
  );
  assert.equal(
    cycleUnreadNotification(notifications, "n-here-2", "next")?.id,
    "n-here-1",
  );
  assert.equal(
    cycleUnreadNotification(notifications, "n-here-1", "prev")?.id,
    "n-here-2",
  );
  assert.equal(
    cycleUnreadNotification(notifications, null, "prev")?.id,
    "n-here-2",
  );

  assert.equal(
    cycleUnreadNotification(notifications, "n-here-1", {
      direction: "next",
      currentTargetId: "here",
      focusMute: true,
    })?.id,
    "n-here-2",
  );
  assert.equal(
    cycleUnreadNotification(notifications, "n-here-2", {
      direction: "next",
      currentTargetId: "here",
      focusMute: true,
    })?.id,
    "n-here-1",
  );
});

void test("groupThreadsByStatus partitions into Unread, Replying, Waiting, and Resolved and formats attachment previews cleanly", () => {
  const unreadThread = makeThread("t-unread", {
    unread: true,
    messages: [
      {
        id: "m1",
        author: "reviewer",
        markdown: "Can you check this?",
        attachments: [],
        createdAt: "2026-12-09T20:00:00.000Z",
      },
      {
        id: "m2",
        author: "agent",
        markdown: "Checked and fixed.",
        attachments: [],
        createdAt: "2026-12-09T20:01:00.000Z",
      },
    ],
  });
  const replyingThread = makeThread("t-replying", {
    acknowledgedMessageId: "msg-t-replying",
  });
  const waitingThread = makeThread("t-waiting", {
    messages: [
      {
        id: "m-att",
        author: "reviewer",
        markdown: "",
        attachments: [
          {
            id: "att-1",
            kind: "file",
            mimeType: "application/pdf",
            fileName: "spec.pdf",
            filePath: "/api/uploads/t/att-1",
            width: 0,
            height: 0,
          },
        ],
        createdAt: "2026-12-09T20:00:00.000Z",
      },
    ],
  });
  const resolvedThread = makeThread("t-resolved", { resolved: true });
  const agreedThread = makeThread("t-agreed", {
    agreedAt: "2026-12-09T20:05:00.000Z",
    agreedMessageId: "m-ok",
  });
  const repliedReadThread = makeThread("t-replied", {
    unread: false,
    messages: [
      {
        id: "m-r1",
        author: "reviewer",
        markdown: "Is this fast?",
        attachments: [],
        createdAt: "2026-12-09T20:00:00.000Z",
      },
      {
        id: "m-r2",
        author: "agent",
        markdown: "Yes, O(n) single pass.",
        attachments: [],
        createdAt: "2026-12-09T20:02:00.000Z",
      },
    ],
  });
  const pureAckThread = makeThread("t-pure-ack", {
    unread: false,
    messages: [
      {
        id: "m-a1",
        author: "reviewer",
        markdown: "Please look",
        attachments: [],
        createdAt: "2026-12-09T20:00:00.000Z",
      },
      {
        id: "m-a2",
        author: "agent",
        markdown: "",
        attachments: [],
        createdAt: "2026-12-09T20:01:00.000Z",
      },
    ],
  });

  const groups = groupThreadsByStatus(
    [
      unreadThread,
      replyingThread,
      waitingThread,
      repliedReadThread,
      pureAckThread,
      resolvedThread,
      agreedThread,
    ],
    new Set(["t-unread"]),
  );
  assert.deepEqual(
    groups.unread.map((t) => t.id),
    ["t-unread"],
  );
  assert.deepEqual(groups.replying.map((t) => t.id).toSorted(), [
    "t-pure-ack",
    "t-replying",
  ]);
  assert.deepEqual(
    groups.waiting.map((t) => t.id),
    ["t-waiting"],
  );
  assert.deepEqual(
    groups.replied.map((t) => t.id),
    ["t-replied"],
  );
  assert.equal(groups.resolved.length, 2);

  const preview = threadPreviewText(waitingThread, "Fallback");
  assert.equal(preview, "spec.pdf");
  assert.doesNotMatch(preview, /\(attachment\)/i);
});

void test("parseSnippetHighlights strips FTS brackets into highlight segments and collectNamespaces keeps active filter visible", () => {
  const segments = parseSnippetHighlights(
    "Found [OAuth] token in [PKCE] flow...",
  );
  assert.deepEqual(segments, [
    { text: "Found ", match: false },
    { text: "OAuth", match: true },
    { text: " token in ", match: false },
    { text: "PKCE", match: true },
    { text: " flow...", match: false },
  ]);
  for (const seg of segments) {
    assert.doesNotMatch(seg.text, /[[\]]/);
  }

  const namespaces = collectNamespaces({
    hits: [makeSearchHit("d1", "docs")],
    activeNamespace: "empty-ns",
    knownNamespaces: ["alpha"],
  });
  assert.deepEqual(namespaces, ["alpha", "docs", "empty-ns"]);

  // Plain server snippets without [...] brackets highlight query terms cleanly
  const querySegs = parseSnippetHighlights(
    "Live Preview of components in preview mode",
    "preview",
  );
  assert.deepEqual(querySegs, [
    { text: "Live ", match: false },
    { text: "Preview", match: true },
    { text: " of components in ", match: false },
    { text: "preview", match: true },
    { text: " mode", match: false },
  ]);
});

void test("createDockActionRegistry, resolveHubBase, and isOriginRelativeHref behave cleanly", () => {
  const registry = createDockActionRegistry([
    { id: "nav", label: "Navigation", icon: "sidebar", position: "start" },
  ]);
  let notifyCount = 0;
  const unsub = registry.subscribe(() => {
    notifyCount += 1;
  });
  registry.setDockActionActive("nav", true);
  assert.equal(registry.getActions()[0]?.active, true);
  assert.equal(notifyCount, 1);

  let clickedId = "";
  registry.registerDockAction(
    { id: "extra", label: "Layers", icon: "layers", position: "end" },
    (id) => {
      clickedId = id;
    },
  );
  const extra = registry.getActions().find((a) => a.id === "extra");
  assert.ok(extra);
  registry.triggerAction(extra);
  assert.equal(clickedId, "extra");
  assert.equal(registry.isDockHidden(), false);
  registry.setDockHidden(true);
  assert.equal(registry.isDockHidden(), true);
  registry.setDockHidden(false);
  assert.equal(registry.isDockHidden(), false);
  unsub();

  assert.equal(
    resolveReplyBase("/__pair/api/artifacts/art-1"),
    "/__pair/reply/art-1",
  );
  assert.equal(resolveReplyBase("/__pair/api/ses-1"), "/__pair/reply/ses-1");
  assert.equal(
    resolveReplyBase("http://127.0.0.1:4747/__pair/api/ses-1/"),
    "http://127.0.0.1:4747/__pair/reply/ses-1",
  );
  assert.equal(
    resolveArtifactsIndexUrl("/__pair/api/artifacts/art-1"),
    "/__pair/api/artifacts",
  );
  assert.equal(
    resolveArtifactsIndexUrl("/__pair/api/ses-1"),
    "/__pair/api/artifacts",
  );
  assert.equal(
    resolveArtifactsIndexUrl("http://127.0.0.1:4747/__pair/api/ses-1"),
    "http://127.0.0.1:4747/__pair/api/artifacts",
  );

  assert.equal(
    resolveHubBase({
      apiBase: "/api/artifacts/a1",
      hubBase: "http://127.0.0.1:4747/",
    }),
    "http://127.0.0.1:4747",
  );
  assert.equal(
    resolveHubBase({ apiBase: "http://127.0.0.1:4880/api/artifacts/a1" }),
    "http://127.0.0.1:4880",
  );
  assert.equal(isOriginRelativeHref("/a/123#t1"), true);
  assert.equal(isOriginRelativeHref("//evil.example/x"), false);
  assert.equal(isOriginRelativeHref("https://evil.example/x"), false);
});

void test("route URLs, host status pill, unified review queue, and non-sticky thread banners work cleanly", () => {
  assert.equal(
    buildArtifactRouteUrl("ses-1", "/s/ses-1/p/design"),
    "/s/ses-1/p/design",
  );
  assert.equal(buildArtifactRouteUrl("art-1", "/a/art-1/sub"), "/a/art-1/sub");
  assert.equal(
    buildArtifactRouteUrl("art-1", "/settings"),
    "/a/art-1/settings",
  );
  assert.equal(
    buildRevisionHref("ses-1", 2, "/s/{id}/r/{revision}/p/agreed"),
    "/s/ses-1/r/2/p/agreed",
  );
  assert.equal(buildRevisionHref("art-1", 2), "/a/art-1/rev/2");

  const registry = createDockActionRegistry();
  registry.pushStatus({ kind: "state", tone: "ok", text: "Synced" });
  assert.equal(registry.getHostStatus()?.text, "Synced");
  registry.pushStatus(null);
  assert.equal(registry.getHostStatus(), null);

  const emptyFeedback: FeedbackState = {
    artifactId: "art-1",
    lastEventId: 1,
    notes: [
      {
        id: "n-draft",
        anchor: { kind: "page" },
        text: "Unfinished note",
        draft: true,
        attachments: [],
        createdAt: "2026-12-09T20:00:00.000Z",
        updatedAt: "2026-12-09T20:00:00.000Z",
      },
    ],
    threads: [
      makeThread("t-unread", {
        unread: true,
        messages: [
          {
            id: "m1",
            author: "agent",
            markdown: "Replied!",
            attachments: [],
            createdAt: "2026-12-09T20:01:00.000Z",
          },
        ],
      }),
    ],
    submissions: [],
    inputs: {},
  };

  assert.equal(partitionReviewQueue(emptyFeedback, "").canSend, true);
  assert.equal(
    partitionReviewQueue({ ...emptyFeedback, notes: [], threads: [] }, "", {
      hasIntent: true,
    }).canSend,
    true,
  );

  // Expired/absent banner must not re-emit permanent "Thread #N replied" pill
  assert.equal(
    selectStatusPill({
      connectionState: "connected",
      sending: false,
      feedback: emptyFeedback,
      banner: null,
    }),
    null,
  );
  // Host status flows through the unified dock status slot
  const hostPill = selectStatusPill({
    connectionState: "connected",
    sending: false,
    feedback: emptyFeedback,
    hostStatus: { kind: "event", tone: "ok", text: "Link copied" },
  });
  assert.equal(hostPill?.text, "Link copied");
  assert.equal(hostPill?.tone, "ok");
});

void test("status slot supports persistent dismiss, undo interrupt, and multi-state +N stack", () => {
  const feedback: FeedbackState = {
    artifactId: "art-1",
    lastEventId: 1,
    notes: [],
    threads: [],
    submissions: [],
    inputs: {},
  };

  const stacked = selectStatusPill({
    connectionState: "connected",
    sending: false,
    feedback,
    revision: 3,
    loadedRevision: 2,
    liveness: "offline",
    handoffText: "# Handoff",
  });
  assert.ok(stacked);
  assert.equal(stacked.text, "Updated to v3");
  assert.equal(stacked.persistent, true);
  assert.ok(stacked.dismissKey);
  assert.equal(stacked.extraStates?.length, 1);
  const second = stacked.extraStates?.[0];
  assert.ok(second);
  assert.equal(second.text, "No live agent · notes stay as drafts");
  assert.equal(second.copyLabel, "Copy handoff");
  assert.equal(second.copyFallback, true);

  const dismissed = new Set<string>([stacked.dismissKey]);
  const afterDismiss = selectStatusPill({
    connectionState: "connected",
    sending: false,
    feedback,
    revision: 3,
    loadedRevision: 2,
    liveness: "offline",
    handoffText: "# Handoff",
    dismissedStates: dismissed,
  });
  assert.ok(afterDismiss);
  assert.equal(afterDismiss.text, "No live agent · notes stay as drafts");
  assert.equal(afterDismiss.extraStates, undefined);

  const nextRev = selectStatusPill({
    connectionState: "connected",
    sending: false,
    feedback,
    revision: 4,
    loadedRevision: 2,
    liveness: "offline",
    handoffText: "# Handoff",
    dismissedStates: dismissed,
  });
  assert.ok(nextRev);
  assert.equal(nextRev.text, "Updated to v4");
  assert.equal(nextRev.extraStates?.length, 1);

  const undoPill = selectStatusPill({
    connectionState: "connected",
    sending: false,
    feedback,
    revision: 3,
    loadedRevision: 2,
    liveness: "offline",
    undoDelete: { noteId: "n-1", noteNumber: 2 },
  });
  assert.ok(undoPill);
  assert.equal(undoPill.text, "Note 2 deleted");
  assert.equal(undoPill.actionLabel, "Undo");
  assert.equal(undoPill.drainDurationMs, UNDO_DELETE_DURATION_MS);
  assert.equal(UNDO_DELETE_DURATION_MS, 3500);
});

void test("route grouping and scoped comment cursor behave cleanly", () => {
  const singleRouteNotes: Array<{ anchor: { kind: "page"; route: string } }> = [
    { anchor: { kind: "page", route: "/overview" } },
    { anchor: { kind: "page", route: "/overview/" } },
  ];
  assert.equal(countDistinctItemRoutes(singleRouteNotes, []), 1);

  const multiRouteNotes: Array<{
    id: string;
    anchor: { kind: "page"; route: string };
  }> = [
    { id: "a", anchor: { kind: "page", route: "/overview" } },
    { id: "b", anchor: { kind: "page", route: "/details" } },
    { id: "c", anchor: { kind: "page", route: "/overview" } },
  ];
  assert.equal(countDistinctItemRoutes(multiRouteNotes, []), 2);
  const grouped = groupItemsByRoute(multiRouteNotes, (n) => n.anchor.route);
  assert.deepEqual(
    grouped.map((g) => [g.route, g.items.map((i) => i.id)]),
    [
      ["/overview", ["a", "c"]],
      ["/details", ["b"]],
    ],
  );

  assert.doesNotMatch(
    COMMENT_MODE_CSS,
    /\[data-pair-comment-mode="true"\]\s*\{/,
  );
  assert.match(COMMENT_MODE_CSS, /\[data-pair-comment-target="true"\]/);
  assert.match(COMMENT_MODE_CSS, /:not\(\[data-pair-ignore\]\)/);
  assert.match(COMMENT_MODE_CSS, /cursor:\s*pointer\s*!important/);
  assert.match(COMMENT_MODE_CSS, /cursor:\s*text\s*!important/);
  assert.match(COMMENT_MODE_CSS, /cursor:\s*crosshair\s*!important/);
  assert.equal(COMMENT_MODE_CSS.includes("data:image/svg+xml"), false);
  assert.equal(COMMENT_MODE_CSS.includes("pair-rail"), false);
  assert.equal(COMMENT_MODE_CSS.includes("pair-grip"), false);
});

void test("defaultDockPlace, dock action shortcut/priority parsing, mobile priority overflow, settings sections, and Send section labels", () => {
  assert.equal(DEFAULT_DESKTOP_PLACE, "mr");
  assert.equal(DEFAULT_MOBILE_PLACE, "bc");
  assert.equal(defaultDockPlace(1280), "mr");
  assert.equal(defaultDockPlace(640), "bc");
  assert.equal(defaultDockPlace(375), "bc");

  const parsedAction = parseDockActionConfig({
    id: "sidebar",
    label: "Sidebar",
    icon: "sidebar",
    position: "start",
    shortcut: "[",
    priority: 90,
  });
  assert.ok(parsedAction);
  assert.equal(parsedAction.shortcut, "[");
  assert.equal(parsedAction.priority, 90);
  assert.equal(
    formatActionTip(parsedAction.label, parsedAction.shortcut),
    "Sidebar · [",
  );
  assert.equal(formatActionTip("Sidebar", "m"), "Sidebar · M");

  const dockIcons = [
    { id: "sidebar", priority: 90 },
    { id: "comment", priority: DOCK_ICON_PRIORITIES.comment },
    { id: "capture", priority: DOCK_ICON_PRIORITIES.capture },
    { id: "general", priority: DOCK_ICON_PRIORITIES.general },
    { id: "bell", priority: DOCK_ICON_PRIORITIES.bell },
    { id: "search", priority: DOCK_ICON_PRIORITIES.search },
    { id: "settings", priority: DOCK_ICON_PRIORITIES.settings },
  ];
  const desktop = partitionByPriority(dockIcons, false, MAX_MOBILE_DOCK_ICONS);
  assert.equal(desktop.visible.length, 7);
  assert.equal(desktop.overflow.length, 0);

  const mobile = partitionByPriority(dockIcons, true, MAX_MOBILE_DOCK_ICONS);
  assert.deepEqual(
    mobile.visible.map((i) => i.id),
    ["sidebar", "comment", "general", "bell", "search"],
  );
  assert.deepEqual(
    mobile.overflow.map((i) => i.id),
    ["settings", "capture"],
  );

  const section = parseSettingsSectionConfig({
    id: "workspace",
    label: "Workspace",
    description: "Host preferences",
    fields: [
      { id: "autosave", kind: "toggle", label: "Auto-save", value: false },
      {
        id: "density",
        kind: "select",
        label: "Density",
        value: "comfortable",
        options: [
          { value: "comfortable", label: "Comfortable" },
          { value: "compact", label: "Compact" },
        ],
      },
      {
        id: "reset",
        kind: "action",
        label: "Reset",
        actionLabel: "Reset now",
        tone: "danger",
      },
      { id: "version", kind: "info", label: "Version", value: "1.0" },
    ],
  });
  assert.ok(section);
  assert.equal(section.fields.length, 4);

  const registry = createDockActionRegistry();
  const changes: Array<[string, unknown]> = [];
  registry.registerSettingsSection(section, (fieldId, value) => {
    changes.push([fieldId, value]);
  });
  registry.triggerSettingChange(section, "autosave", true);
  registry.triggerSettingChange(section, "density", "compact");
  assert.deepEqual(changes, [
    ["autosave", true],
    ["density", "compact"],
  ]);
  const updatedSection = registry.getSettingsSections()[0];
  assert.equal(
    updatedSection?.fields[0]?.kind === "toggle" &&
      updatedSection.fields[0].value,
    true,
  );
  assert.equal(
    updatedSection?.fields[1]?.kind === "select" &&
      updatedSection.fields[1].value,
    "compact",
  );

  assert.equal(formatNotesCount(1), "1 note");
  assert.equal(formatNotesCount(3), "3 notes");
  assert.equal(formatThreadsCount(1, 1), "1 included");
  assert.equal(formatThreadsCount(1, 2), "1 of 2 included");
  assert.equal(formatAnswersCount(1), "1 answer");
  assert.equal(formatAnswersCount(4), "4 answers");

  assert.equal(selectSurfaceFlags(SETTINGS_SURFACE).dockVisible, false);
  assert.equal(selectSurfaceFlags(SETTINGS_SURFACE).pinsHidden, true);
  assert.deepEqual(selectEscapeAction(SETTINGS_SURFACE), {
    kind: "close_settings",
  });
});

function withMockViewport<T>(
  viewport: {
    innerWidth: number;
    innerHeight: number;
    getComputedStyle?: (el: FakeHoverEl) => Record<string, string>;
  },
  fn: () => T,
): T {
  const prevWindow: unknown = Reflect.get(globalThis, "window");
  Reflect.set(globalThis, "window", viewport);
  try {
    return fn();
  } finally {
    if (prevWindow === undefined) {
      Reflect.deleteProperty(globalThis, "window");
    } else {
      Reflect.set(globalThis, "window", prevWindow);
    }
  }
}

void test("mr and ml side rails fold with 0px vertical jump across default, custom height, touch, and pinned railY", () => {
  withMockViewport({ innerWidth: 1440, innerHeight: 900 }, () => {
    for (const place of ["mr", "ml"] as const) {
      const expanded = computePlaceCoord(
        place,
        estimateDockSize(place, false, false),
      );
      const folded = computePlaceCoord(
        place,
        estimateDockSize(place, true, false),
        { ...ZERO_INSETS, folded: true },
      );
      assert.equal(folded.y, expanded.y);
      if (place === "ml") assert.equal(folded.x, expanded.x);

      const customExpanded = computePlaceCoord(place, { w: 42, h: 348 });
      const customFolded = computePlaceCoord(
        place,
        estimateDockSize(place, true, false),
        { ...ZERO_INSETS, folded: true, expandedRailHeight: 348 },
      );
      assert.equal(customFolded.y, customExpanded.y);

      const pinnedExpanded = computePlaceCoord(
        place,
        estimateDockSize(place, false, false),
        { ...ZERO_INSETS, railY: 164 },
      );
      const pinnedFolded = computePlaceCoord(
        place,
        estimateDockSize(place, true, false),
        { ...ZERO_INSETS, railY: 164, folded: true },
      );
      assert.equal(pinnedExpanded.y, 164);
      assert.equal(pinnedFolded.y, 164);
    }
  });

  withMockViewport({ innerWidth: 390, innerHeight: 844 }, () => {
    const touchExpanded = computePlaceCoord(
      "mr",
      estimateDockSize("mr", false, true),
    );
    const touchFolded = computePlaceCoord(
      "mr",
      estimateDockSize("mr", true, true),
      { ...ZERO_INSETS, folded: true, compact: true },
    );
    assert.equal(touchFolded.y, touchExpanded.y);
  });
});

interface FakeHoverEl {
  cardChrome: boolean;
  parentElement: FakeHoverEl | null;
  childNodes: readonly never[];
  matches(s: string): boolean;
  closest(s: string): FakeHoverEl | null;
  contains(n: FakeHoverEl | null): boolean;
  querySelector(s: string): FakeHoverEl | null;
  querySelectorAll(s: string): FakeHoverEl[];
  getBoundingClientRect(): { width: number; height: number };
}

function makeFakeEl(
  tokens: string[],
  children: FakeHoverEl[] = [],
  opts: { w?: number; h?: number; chrome?: boolean } = {},
): FakeHoverEl {
  const tokenSet = new Set(tokens);
  const rect = { width: opts.w ?? 320, height: opts.h ?? 80 };
  const el: FakeHoverEl = {
    cardChrome: opts.chrome === true,
    parentElement: null,
    childNodes: [],
    matches: (s) => s.split(",").some((p) => tokenSet.has(p.trim())),
    closest(s) {
      for (let c: FakeHoverEl | null = el; c; c = c.parentElement) {
        if (c.matches(s)) return c;
      }
      return null;
    },
    contains(n) {
      for (let c = n; c; c = c.parentElement) if (c === el) return true;
      return false;
    },
    querySelector: (s) => el.querySelectorAll(s)[0] ?? null,
    querySelectorAll: (s) =>
      children.flatMap((c) => [
        ...(c.matches(s) ? [c] : []),
        ...c.querySelectorAll(s),
      ]),
    getBoundingClientRect: () => rect,
  };
  for (const child of children) child.parentElement = el;
  return el;
}

function fakeHtmlElCtor(): void {
  /* noop */
}
const shellOf = (el: FakeHoverEl): unknown =>
  Reflect.apply(isPageShellElement, undefined, [el]);
const hoverOf = (el: FakeHoverEl, alt = false): unknown =>
  Reflect.apply(pickHoverBlock, undefined, [el, alt]);
const restoreGlobal = (key: string, prev: unknown): void => {
  if (prev === undefined) Reflect.deleteProperty(globalThis, key);
  else Reflect.set(globalThis, key, prev);
};

void test("pickHoverBlock and isPageShellElement target cards while keeping inner headings/paragraphs individually targetable", () => {
  const prevDoc: unknown = Reflect.get(globalThis, "document");
  const prevHtml: unknown = Reflect.get(globalThis, "HTMLElement");
  const h2 = makeFakeEl(["h2"]);
  const p = makeFakeEl(["p"]);
  const btn = makeFakeEl(["button"]);
  const cardOpts = { w: 960, h: 780, chrome: true };
  const card = makeFakeEl(["section", "[data-card]"], [h2, p, btn], cardOpts);
  const pkCard = makeFakeEl(["div", ".pk-card"], [], cardOpts);
  const shell = makeFakeEl(["div"], [], { w: 1000, h: 800 });
  const body = makeFakeEl(["body"], [card, pkCard, shell]);
  Reflect.set(globalThis, "document", {
    body,
    documentElement: makeFakeEl(["html"], [body]),
  });
  Reflect.set(globalThis, "HTMLElement", fakeHtmlElCtor);
  try {
    withMockViewport(
      {
        innerWidth: 1200,
        innerHeight: 900,
        getComputedStyle: (t) => ({
          display: "block",
          borderTopWidth: t.cardChrome ? "1px" : "0px",
          borderLeftWidth: t.cardChrome ? "1px" : "0px",
          borderTopLeftRadius: t.cardChrome ? "12px" : "0px",
          backgroundColor: t.cardChrome ? "rgb(255, 255, 255)" : "",
          boxShadow: "none",
        }),
      },
      () => {
        assert.deepEqual(
          [shellOf(body), shellOf(shell), shellOf(card), shellOf(pkCard)],
          [true, true, false, false],
        );
        assert.deepEqual(
          [hoverOf(card), hoverOf(pkCard), hoverOf(h2), hoverOf(p)],
          [card, pkCard, h2, p],
        );
        assert.deepEqual([hoverOf(btn), hoverOf(btn, true)], [null, btn]);
      },
    );
  } finally {
    restoreGlobal("document", prevDoc);
    restoreGlobal("HTMLElement", prevHtml);
  }
});
