import assert from "node:assert/strict";
import test from "node:test";
import type { SearchHit } from "@ryansaxe/pair-protocol";
import type { FeedbackState } from "@ryansaxe/pair-protocol/overlay-types";
import {
  activeThreadStatus,
  formatSubmissionError,
  resolveVisibleStatusText,
  SAVE_ERROR_TEXT,
  STALE_SUBMISSION_ERROR_TEXT,
} from "../src/state/runStatus.ts";
import {
  countSendItems,
  formatInputEntry,
  listChangedFilledInputs,
  partitionReviewQueue,
} from "../src/store/presentation.ts";
import { readOverlayDistFile } from "../src/index.ts";
import {
  buildIdleStatusPill,
  nextCalmClockDelayMs,
  selectStatusPill,
  UNDO_DELETE_DURATION_MS,
} from "../src/console/statusModel.ts";
import {
  DOCK_ICON_PRIORITIES,
  partitionByPriority,
} from "../src/dock/dockGeometry.ts";
import {
  createBlankScene,
  EMPTY_SCENE_HISTORY,
  pushSceneHistory,
  redoSceneHistory,
  undoSceneHistory,
} from "../src/drawing/scene.ts";
import { closePopoverDraft } from "../src/state/threadActions.ts";
import type { PopoverSurface } from "../src/store/overlayStore.ts";
import {
  createHttpTransport,
  HttpTransportError,
  type OverlayAction,
  type OverlayTransport,
} from "../src/transport.ts";
import { collectNamespaces } from "../src/workbench/workbenchModel.ts";
import { parseSnippetHighlights } from "../src/workbench/workbenchSnippets.ts";
import { createCoalescedTask as createCoalescedPoll } from "../src/hub/hubConnection.ts";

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

void test("readOverlayDistFile rejects path traversal and reads built overlay bundle", () => {
  assert.equal(readOverlayDistFile(""), null);
  assert.equal(readOverlayDistFile("../package.json"), null);
  assert.equal(readOverlayDistFile("nonexistent-file.js"), null);

  const bundle = readOverlayDistFile("overlay.js");
  assert.ok(bundle && bundle.length > 1000, "Expected built overlay.js bundle");
});

void test("parseSnippetHighlights uses FTS sentinels without corrupting literal brackets and collectNamespaces keeps active filter visible", () => {
  const segments = parseSnippetHighlights(
    "Found \uE000OAuth\uE001 token in items[0] and \uE000PKCE\uE001 flow...",
  );
  assert.deepEqual(segments, [
    { text: "Found ", match: false },
    { text: "OAuth", match: true },
    { text: " token in items[0] and ", match: false },
    { text: "PKCE", match: true },
    { text: " flow...", match: false },
  ]);

  // Plain text with literal brackets preserves every character verbatim
  const literalBrackets = parseSnippetHighlights(
    "Check [TODO] and arr[idx] in config",
    "config",
  );
  assert.deepEqual(literalBrackets, [
    { text: "Check [TODO] and arr[idx] in ", match: false },
    { text: "config", match: true },
  ]);

  // Stray unmatched sentinel characters are stripped on both matched and fallback paths
  const strayFallback = parseSnippetHighlights(
    "Stray \uE000mark in config",
    "config",
  );
  assert.deepEqual(strayFallback, [
    { text: "Stray mark in ", match: false },
    { text: "config", match: true },
  ]);

  const namespaces = collectNamespaces({
    hits: [makeSearchHit("d1", "docs")],
    activeNamespace: "empty-ns",
    knownNamespaces: ["alpha"],
  });
  assert.deepEqual(namespaces, ["alpha", "docs", "empty-ns"]);

  // Plain server snippets without sentinels highlight query terms cleanly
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

void test("structured input envelopes unwrap cleanly for Send display, diff counting, and draft note exclusion", () => {
  assert.deepEqual(
    formatInputEntry("overview::mobile-stack", {
      value: "expo",
      label: "Mobile stack",
      valueLabel: "Expo (Managed)",
      kind: "decision",
      pageId: "overview",
    }),
    { label: "Mobile stack", display: "Expo (Managed)" },
  );

  assert.deepEqual(
    formatInputEntry(
      "overview::checks",
      { value: ["a", "b"], kind: "checklist", pageId: "overview" },
      { label: "Checks", options: { a: "Tests", b: "Lint" } },
    ),
    { label: "Checks", display: "Tests · Lint" },
  );

  assert.deepEqual(
    formatInputEntry("overview::notes", { value: "Ship Friday", kind: "text" }),
    { label: "notes", display: "Ship Friday" },
  );

  const feedback: FeedbackState = {
    artifactId: "art-1",
    lastEventId: 2,
    notes: [],
    threads: [],
    submissions: [
      {
        id: "sub-1",
        eventId: "ev-1",
        summary: "",
        noteIds: [],
        threadIds: [],
        inputs: {
          "overview::stack": {
            value: "expo",
            label: "Stack",
            kind: "decision",
          },
        },
        createdAt: "2026-12-15T10:00:00Z",
      },
    ],
    inputs: {
      "overview::stack": {
        value: "expo",
        label: "Stack",
        valueLabel: "Expo",
        kind: "decision",
      },
      "overview::checks": {
        value: ["tests"],
        label: "Checks",
        valueLabel: "Tests",
        kind: "checklist",
      },
      "overview::empty": { value: [], label: "Empty", kind: "checklist" },
      "overview::blank": { value: "", label: "Blank", kind: "text" },
    },
  };
  assert.deepEqual(
    listChangedFilledInputs(feedback).map(([k]) => k),
    ["overview::checks"],
  );
  assert.equal(countSendItems(feedback), 1);

  const draftOnlyFeedback: FeedbackState = {
    artifactId: "art-1",
    lastEventId: 1,
    notes: [
      {
        id: "n-draft",
        anchor: { kind: "page" },
        text: "Aborted draft",
        draft: true,
        attachments: [],
        createdAt: "2026-12-09T20:00:00.000Z",
        updatedAt: "2026-12-09T20:00:00.000Z",
      },
    ],
    threads: [],
    submissions: [],
    inputs: {},
  };
  assert.equal(countSendItems(draftOnlyFeedback), 0);
  assert.equal(partitionReviewQueue(draftOnlyFeedback, "").canSend, false);
});

void test("closePopoverDraft persists edits to reopened draft notes without touching saved notes", () => {
  const sent: OverlayAction[] = [];
  const transport: OverlayTransport = {
    send: async (action) => {
      sent.push(action);
      return {};
    },
    subscribe: () => () => undefined,
    fetchFeedback: async () => feedback,
    retryWake: async () => ({ state: "delivered", updatedAt: "" }),
  };
  const feedback: FeedbackState = {
    artifactId: "art-1",
    lastEventId: 1,
    notes: [
      {
        id: "n-draft",
        anchor: { kind: "page" },
        text: "Initial draft",
        draft: true,
        attachments: [],
        createdAt: "2026-12-15T10:00:00Z",
        updatedAt: "2026-12-15T10:00:00Z",
      },
      {
        id: "n-saved",
        anchor: { kind: "page" },
        text: "Saved note",
        draft: false,
        attachments: [],
        createdAt: "2026-12-15T10:00:00Z",
        updatedAt: "2026-12-15T10:00:00Z",
      },
    ],
    threads: [],
    submissions: [],
    inputs: {},
  };
  const env = {
    artifactId: "art-1",
    apiBase: "/api/artifacts/art-1",
    theme: "light" as const,
    feedback,
    transport,
    dispatch: () => undefined,
    readOnlyNotes: false,
  };

  const reopenedDraft: PopoverSurface = {
    kind: "popover",
    selection: { kind: "note", noteId: "n-draft" },
    draft: { text: "Updated draft text", attachments: [] },
  };
  closePopoverDraft(reopenedDraft, env);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0], {
    type: "update_note",
    noteId: "n-draft",
    text: "Updated draft text",
    draft: true,
    attachments: [],
  });

  const reopenedSaved: PopoverSurface = {
    kind: "popover",
    selection: { kind: "note", noteId: "n-saved" },
    draft: { text: "Cancelled edit", attachments: [] },
  };
  closePopoverDraft(reopenedSaved, env);
  assert.equal(sent.length, 1);
});

void test("createCoalescedPoll transitions idle -> in_flight -> rerun_queued -> idle and coalesces overlapping schedules", async () => {
  const runs: number[] = [];
  const resolvers: Array<() => void> = [];

  const poll = createCoalescedPoll({
    coalesceMs: 0,
    run: () => {
      runs.push(runs.length + 1);
      return new Promise<void>((resolve) => {
        resolvers.push(resolve);
      });
    },
  });

  assert.equal(poll.getPhase(), "idle");
  poll.schedule(true);
  assert.equal(poll.getPhase(), "in_flight");
  assert.deepEqual(runs, [1]);

  poll.schedule(true);
  poll.schedule(true);
  assert.equal(poll.getPhase(), "rerun_queued");
  assert.deepEqual(runs, [1]);

  resolvers.shift()?.();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(poll.getPhase(), "in_flight");
  assert.deepEqual(runs, [1, 2]);

  resolvers.shift()?.();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(poll.getPhase(), "idle");
  poll.dispose();
});

void test("createHttpTransport.retryWake routes cross-target Inbox retries to thread.targetId", async () => {
  const calls: Array<{ url: string; body: string }> = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    let url: string;
    if (typeof input === "string") {
      url = input;
    } else if (input instanceof URL) {
      url = input.href;
    } else {
      url = input.url;
    }
    calls.push({
      url,
      body: typeof init?.body === "string" ? init.body : "",
    });
    return new Response(
      JSON.stringify({
        receipt: { state: "delivered", updatedAt: "2026-12-23T12:00:00.000Z" },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
  try {
    const transport = createHttpTransport({
      artifactId: "art-host",
      title: "Host",
      apiBase: "http://127.0.0.1:4886/__pair/api/artifacts/art-host",
      revision: 1,
      hasPrevious: false,
    });
    await transport.retryWake({
      targetKind: "thread",
      targetId: "thr-standalone",
      messageId: "m-2",
      artifactId: "ask-remote",
    });
    assert.equal(calls.length, 1);
    assert.equal(
      calls[0]?.url,
      "http://127.0.0.1:4886/__pair/api/artifacts/ask-remote/wake-retry",
    );
    assert.deepEqual(JSON.parse(calls[0]?.body ?? "{}"), {
      targetKind: "thread",
      targetId: "thr-standalone",
      messageId: "m-2",
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

void test("partitionByPriority always pins neverOverflow dock items outside overflow while preserving dock slot order", () => {
  const items = [
    {
      id: "outline",
      priority: DOCK_ICON_PRIORITIES.outline,
      neverOverflow: true,
    },
    { id: "switcher", priority: DOCK_ICON_PRIORITIES.switcher },
    { id: "comment", priority: DOCK_ICON_PRIORITIES.comment },
    { id: "comments", priority: DOCK_ICON_PRIORITIES.comments },
    { id: "capture", priority: DOCK_ICON_PRIORITIES.capture },
    { id: "general", priority: DOCK_ICON_PRIORITIES.general },
    { id: "bell", priority: DOCK_ICON_PRIORITIES.bell, neverOverflow: true },
    { id: "settings", priority: DOCK_ICON_PRIORITIES.settings },
  ];

  // Tight phone capacity (4 slots): 2 pinned items + highest remaining tools (general, switcher)
  const tight = partitionByPriority(items, 4);
  assert.deepEqual(
    tight.visible.map((it) => it.id),
    ["outline", "switcher", "general", "bell"],
  );
  assert.deepEqual(
    tight.overflow.map((it) => it.id),
    ["capture", "comments", "comment", "settings"],
  );

  // Extreme capacity smaller than pinned count still keeps every neverOverflow item visible
  const extreme = partitionByPriority(items, 1);
  assert.deepEqual(
    extreme.visible.map((it) => it.id),
    ["outline", "bell"],
  );
  assert.ok(
    extreme.overflow.every((it) => !it.neverOverflow),
    "No neverOverflow item should appear in overflow",
  );
});

void test("selectStatusPill preserves active running runs alongside wake_unavailable and surfaces error runs alongside revision_ready", () => {
  const baseFeedback: FeedbackState = {
    artifactId: "art-1",
    lastEventId: 5,
    notes: [],
    threads: [
      {
        id: "thr-1",
        anchor: { kind: "page" },
        messages: [
          {
            id: "m-1",
            author: "reviewer",
            markdown: "Need help",
            attachments: [],
            delivery: {
              state: "wake_unavailable",
              updatedAt: "2026-12-24T12:05:00Z",
            },
            createdAt: "2026-12-24T12:05:00Z",
          },
        ],
        includeInReview: true,
        resolved: false,
        unread: false,
        createdAt: "2026-12-24T12:05:00Z",
        updatedAt: "2026-12-24T12:05:00Z",
      },
    ],
    submissions: [],
    inputs: {},
    runs: {
      "run-active": {
        runId: "run-active",
        label: "Builder",
        state: "running",
        startedAt: "2026-12-24T12:00:00Z",
        updatedAt: "2026-12-24T12:01:00Z",
        steps: [{ text: "Building bundle", at: "2026-12-24T12:01:00Z" }],
      },
    },
  };

  // B2: active running run must stay visible alongside wake_unavailable shelf
  const runningWithWake = selectStatusPill({
    connectionState: "connected",
    sending: false,
    feedback: baseFeedback,
    nowMs: Date.parse("2026-12-24T12:06:00Z"),
  });
  assert.ok(runningWithWake);
  assert.equal(runningWithWake.busy, true);
  assert.equal(runningWithWake.runs?.[0]?.runId, "run-active");
  assert.ok(
    runningWithWake.shelves?.some((s) =>
      s.text.includes("Agent not connected"),
    ),
  );

  // B3: unrelated active artifact status must not mask a thread's failed wake delivery
  const thread = baseFeedback.threads[0];
  assert.ok(thread);
  assert.equal(
    activeThreadStatus(
      { kind: "thread", thread },
      { targetId: "art-1", text: "Refactoring auth…", state: "running" },
      { artifactId: "art-1", runs: baseFeedback.runs },
    ),
    undefined,
  );
  assert.equal(
    resolveVisibleStatusText(thread.messages, "Refactoring auth…"),
    undefined,
  );

  // B4: revision_ready must not hide a state:"error" run
  const crashedFeedback: FeedbackState = {
    ...baseFeedback,
    threads: [],
    runs: {
      "run-err": {
        runId: "run-err",
        label: "Builder",
        state: "error",
        startedAt: "2026-12-24T12:00:00Z",
        updatedAt: "2026-12-24T12:02:00Z",
        steps: [{ text: "crashed: disk full", at: "2026-12-24T12:02:00Z" }],
      },
    },
  };
  const errorWithRev = selectStatusPill({
    connectionState: "connected",
    sending: false,
    feedback: crashedFeedback,
    revision: 2,
    loadedRevision: 1,
    nowMs: Date.parse("2026-12-24T12:03:00Z"),
  });
  assert.ok(errorWithRev);
  assert.equal(errorWithRev.tone, "danger");
  assert.match(errorWithRev.text, /crashed: disk full/);
  assert.ok(
    errorWithRev.shelves?.some((s) => s.action?.kind === "reload_revision"),
  );
});

void test("selectStatusPill omits transient green Done pill when runs finish while keeping RunDrawer history and active/waiting/undo pills", () => {
  const startedAt = "2026-12-24T12:00:00.000Z";
  const doneAt = "2026-12-24T12:01:00.000Z";
  const rightAfterDoneMs = Date.parse("2026-12-24T12:01:00.500Z");

  const emptyFeedback: FeedbackState = {
    artifactId: "art-1",
    lastEventId: 1,
    notes: [],
    threads: [],
    submissions: [],
    inputs: {},
  };

  const runningFeedback: FeedbackState = {
    ...emptyFeedback,
    runs: {
      main: {
        runId: "main",
        label: "Builder",
        state: "running",
        startedAt,
        updatedAt: startedAt,
        steps: [{ text: "Building bundle", at: startedAt, status: "running" }],
      },
    },
  };
  const runningPill = selectStatusPill({
    connectionState: "connected",
    sending: false,
    feedback: runningFeedback,
    nowMs: Date.parse("2026-12-24T12:00:10.000Z"),
  });
  assert.ok(runningPill);
  assert.equal(runningPill.tone, "accent");
  assert.equal(runningPill.busy, true);
  assert.equal(
    nextCalmClockDelayMs(
      runningFeedback,
      Date.parse("2026-12-24T12:00:10.000Z"),
    ),
    50_000,
  );

  // Transitioning running -> done must not show a green Done pill or schedule a calm clock wakeup
  const doneFeedback: FeedbackState = {
    ...emptyFeedback,
    status: {
      targetId: "art-1",
      text: "Done",
      startedAt,
      updatedAt: doneAt,
      state: "done",
    },
    runs: {
      main: {
        runId: "main",
        label: "Builder",
        state: "done",
        startedAt,
        updatedAt: doneAt,
        steps: [
          { text: "Building bundle", at: startedAt, status: "done" },
          { text: "Done", at: doneAt, status: "done" },
        ],
      },
    },
  };
  assert.equal(
    selectStatusPill({
      connectionState: "connected",
      sending: false,
      feedback: doneFeedback,
      nowMs: rightAfterDoneMs,
    }),
    null,
  );
  assert.equal(nextCalmClockDelayMs(doneFeedback, rightAfterDoneMs), null);

  // Single-status fallback with state:"done" also produces no Done pill
  const doneStatusOnly: FeedbackState = {
    ...emptyFeedback,
    status: doneFeedback.status,
  };
  assert.equal(
    selectStatusPill({
      connectionState: "connected",
      sending: false,
      feedback: doneStatusOnly,
      nowMs: rightAfterDoneMs,
    }),
    null,
  );
  assert.equal(nextCalmClockDelayMs(doneStatusOnly, rightAfterDoneMs), null);

  // RunDrawer history on the idle pill still retains completed runs
  const idlePill = buildIdleStatusPill(doneFeedback, "live", rightAfterDoneMs);
  assert.ok(idlePill);
  assert.equal(idlePill.idle, true);
  assert.equal(idlePill.drawerEnabled, true);
  assert.equal(idlePill.runs?.length, 1);
  assert.equal(idlePill.runs?.[0]?.state, "done");
  assert.equal(idlePill.runs?.[0]?.runId, "main");

  // Waiting for you and undo delete (with drain rail) still work cleanly
  const waitingPill = selectStatusPill({
    connectionState: "connected",
    sending: false,
    feedback: {
      ...emptyFeedback,
      status: {
        targetId: "art-1",
        text: "Waiting for you to review",
        updatedAt: doneAt,
      },
    },
    nowMs: rightAfterDoneMs,
  });
  assert.ok(waitingPill);
  assert.equal(waitingPill.tone, "warn");
  assert.equal(waitingPill.text, "Waiting for you");

  const undoPill = selectStatusPill({
    connectionState: "connected",
    sending: false,
    feedback: doneFeedback,
    undoDelete: { noteId: "n-1", noteNumber: 3 },
    nowMs: rightAfterDoneMs,
  });
  assert.ok(undoPill);
  assert.equal(undoPill.tone, "neutral");
  assert.equal(undoPill.text, "Note 3 deleted");
  assert.equal(undoPill.actionLabel, "Undo");
  assert.equal(undoPill.drainDurationMs, UNDO_DELETE_DURATION_MS);
});

void test("HttpTransportError parses server JSON errors for pingRun and formatSubmissionError distinguishes HTTP 409 conflicts", async () => {
  assert.equal(
    formatSubmissionError(
      new HttpTransportError("Overlay request failed (409)", {
        status: 409,
        serverError: "Round 2 is being prepared.",
      }),
    ),
    "Round 2 is being prepared.",
  );
  assert.equal(
    formatSubmissionError(
      new HttpTransportError("Overlay request failed (409)", { status: 409 }),
    ),
    STALE_SUBMISSION_ERROR_TEXT,
  );
  assert.equal(
    formatSubmissionError(new Error("network offline")),
    SAVE_ERROR_TEXT,
  );

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({ ok: false, error: "No active agent connected." }),
      { status: 409, headers: { "content-type": "application/json" } },
    );
  try {
    const transport = createHttpTransport({
      artifactId: "art-1",
      title: "Doc",
      apiBase: "http://127.0.0.1:4886/__pair/api/artifacts/art-1",
      revision: 1,
      hasPrevious: false,
    });
    await assert.rejects(
      () => transport.pingRun?.("run-1") ?? Promise.resolve(),
      (err: unknown) =>
        err instanceof HttpTransportError &&
        err.status === 409 &&
        err.serverError === "No active agent connected.",
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

void test("SceneHistory undoes and redoes moves, renames, and clears, and clears redo on new mutations", () => {
  const box = {
    id: "box-1",
    type: "rectangle" as const,
    x: 10,
    y: 20,
    width: 100,
    height: 40,
    strokeColor: "#1e66f5",
    text: "Start",
  };
  const s0 = createBlankScene({ width: 400, height: 300, elements: [box] });
  const movedBox = { ...box, x: 80, y: 90 };
  const s1 = { ...s0, elements: [movedBox] };
  const s2 = { ...s1, elements: [{ ...movedBox, text: "Renamed" }] };

  let history = pushSceneHistory(EMPTY_SCENE_HISTORY, s0);
  history = pushSceneHistory(history, s1);

  const u1 = undoSceneHistory(history, s2);
  assert.ok(u1);
  assert.equal(u1.scene.elements[0]?.text, "Start");
  assert.equal(u1.scene.elements[0]?.x, 80);

  const u2 = undoSceneHistory(u1.history, u1.scene);
  assert.ok(u2);
  assert.equal(u2.scene.elements[0]?.x, 10);

  const r1 = redoSceneHistory(u2.history, u2.scene);
  assert.ok(r1);
  assert.equal(r1.scene.elements[0]?.x, 80);

  // New mutation clears redo stack
  const afterNew = pushSceneHistory(r1.history, r1.scene);
  assert.equal(afterNew.redo.length, 0);
});
