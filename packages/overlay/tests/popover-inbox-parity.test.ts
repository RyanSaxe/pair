import assert from "node:assert/strict";
import test from "node:test";
import type {
  Attachment,
  OverlayConfig,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";
import { resolveLocalThreadStalledSinceMs } from "../src/state/runStatus.ts";
import { createOverlayCommands } from "../src/store/commands.ts";
import { bindBidirectionalThreadDraftSync } from "../src/store/draftSync.ts";
import { createOverlayStore } from "../src/store/overlayStore.ts";
import { createOverlaySyncRuntime } from "../src/store/syncEffects.ts";
import type { OverlayTransport } from "../src/transport.ts";
import { createWorkbenchStore } from "../src/workbench/workbenchStore.ts";

type TransportCommand = Parameters<OverlayTransport["send"]>[0];

const TEST_CONFIG: OverlayConfig = {
  artifactId: "art-parity",
  title: "Parity Doc",
  apiBase: "/__pair/api/artifacts/art-parity",
  revision: 1,
  hasPrevious: false,
};

function makeAttachment(id: string, fileName = `${id}.txt`): Attachment {
  return {
    id,
    kind: "file",
    mimeType: "text/plain",
    fileName,
    filePath: `/api/uploads/art-parity/${id}`,
    width: 0,
    height: 0,
  };
}

function makeFakeTransport(
  onSend: (cmd: TransportCommand) => Promise<unknown>,
): OverlayTransport {
  return {
    send: onSend,
    fetchFeedback: async () => ({
      artifactId: TEST_CONFIG.artifactId,
      lastEventId: 0,
      notes: [],
      threads: [],
      submissions: [],
      inputs: {},
    }),
    retryWake: async () => ({
      state: "delivered",
      updatedAt: new Date().toISOString(),
    }),
    subscribe: () => () => undefined,
  };
}

void test("optimistic threads queue Resolve, Include, Reaction, and Inbox replies without 404 and flush on real ID", async () => {
  const sent: TransportCommand[] = [];
  let resolveCreate!: (value: unknown) => void;
  const transport = makeFakeTransport((cmd) => {
    sent.push(cmd);
    if (cmd.type === "create_thread") {
      return new Promise((resolve) => {
        resolveCreate = resolve;
      });
    }
    if (cmd.type === "add_thread_message") {
      return Promise.resolve({ message: { id: "msg-reply-1" } });
    }
    return Promise.resolve({ ok: true });
  });

  const store = createOverlayStore(TEST_CONFIG);
  const workbenchStore = createWorkbenchStore();
  const runtime = createOverlaySyncRuntime({
    store,
    config: TEST_CONFIG,
    transport,
  });
  const commands = createOverlayCommands({
    store,
    runtime,
    config: TEST_CONFIG,
    transport,
    workbenchStore,
  });

  const anchor = { kind: "page" as const };
  const popover = {
    kind: "popover" as const,
    selection: {
      kind: "new" as const,
      mode: "ask" as const,
      anchor,
      rect: { left: 0, top: 0, width: 10, height: 10 },
    },
    draft: { text: "Optimistic ask", attachments: [] },
  };
  commands.submitPopover({
    target: {
      kind: "new",
      mode: "ask",
      anchor,
      rect: { left: 0, top: 0, width: 10, height: 10 },
    },
    popover,
    readOnlyNotes: false,
  });

  const optThread = store.getState().feedback.threads[0];
  assert.ok(optThread && optThread.id.startsWith("opt-thread-"));
  const optMsgId = optThread.messages[0]?.id ?? "";
  assert.ok(optMsgId.startsWith("opt-msg-"));
  workbenchStore.dispatch({
    type: "select_item",
    key: `thread:art-parity:${optThread.id}`,
  });

  // Mutations on the optimistic ID update local UI immediately and never send opt-* over the network.
  const resolvePromise = runtime.resolveThread(optThread.id, true);
  runtime.toggleThreadInclude(optThread.id, false, true);
  runtime.toggleReaction(optThread.id, optMsgId, "👍");
  const wbReplyPromise = commands.replyFromWorkbench({
    threadId: optThread.id,
    markdown: "Queued inbox follow-up",
    attachments: [],
    clientRequestId: "req-wb-opt",
  });

  const afterQueue = store.getState().feedback.threads[0];
  assert.equal(afterQueue?.resolved, true);
  assert.equal(afterQueue?.includeInReview, false);
  assert.deepEqual(
    sent.map((c) => c.type),
    ["create_thread"],
    "only create_thread should be in flight while ID is optimistic",
  );

  // Server responds with real thread and opening message IDs.
  resolveCreate({
    thread: { id: "thr-real-1", messages: [{ id: "msg-real-1" }] },
  });
  const [resolveOk, replyOk] = await Promise.all([
    resolvePromise,
    wbReplyPromise,
  ]);
  assert.equal(resolveOk, true);
  assert.equal(replyOk, true);
  assert.equal(
    workbenchStore.getState().selectedKey,
    "thread:art-parity:thr-real-1",
  );

  // Every flushed mutation used the real thread/message IDs (zero opt-* IDs).
  const flushed = sent.slice(1);
  assert.equal(
    flushed.some((c) => "threadId" in c && c.threadId.startsWith("opt-")),
    false,
  );
  assert.ok(
    flushed.some(
      (c) =>
        c.type === "update_thread" &&
        c.threadId === "thr-real-1" &&
        c.resolved === true,
    ),
  );
  assert.ok(
    flushed.some(
      (c) =>
        c.type === "update_thread" &&
        c.threadId === "thr-real-1" &&
        c.includeInReview === false,
    ),
  );
  assert.ok(
    flushed.some(
      (c) =>
        c.type === "update_thread" &&
        c.threadId === "thr-real-1" &&
        c.toggleReaction?.messageId === "msg-real-1" &&
        c.toggleReaction.emoji === "👍",
    ),
  );
  assert.ok(
    flushed.some(
      (c) =>
        c.type === "add_thread_message" &&
        c.threadId === "thr-real-1" &&
        c.markdown === "Queued inbox follow-up" &&
        c.clientRequestId === "req-wb-opt",
    ),
  );
});

void test("failed optimistic create_thread resolves queued Resolve and Inbox replies as false without sending 404s", async () => {
  const sent: TransportCommand[] = [];
  let rejectCreate!: (err: Error) => void;
  const transport = makeFakeTransport((cmd) => {
    sent.push(cmd);
    if (cmd.type === "create_thread") {
      return new Promise((_, reject) => {
        rejectCreate = reject;
      });
    }
    return Promise.resolve({ ok: true });
  });

  const store = createOverlayStore(TEST_CONFIG);
  const workbenchStore = createWorkbenchStore();
  const runtime = createOverlaySyncRuntime({
    store,
    config: TEST_CONFIG,
    transport,
  });
  const commands = createOverlayCommands({
    store,
    runtime,
    config: TEST_CONFIG,
    transport,
    workbenchStore,
  });

  const anchor = { kind: "page" as const };
  commands.submitPopover({
    target: {
      kind: "new",
      mode: "ask",
      anchor,
      rect: { left: 0, top: 0, width: 10, height: 10 },
    },
    popover: {
      kind: "popover",
      selection: {
        kind: "new",
        mode: "ask",
        anchor,
        rect: { left: 0, top: 0, width: 10, height: 10 },
      },
      draft: { text: "Will fail", attachments: [] },
    },
    readOnlyNotes: false,
  });

  const optId = store.getState().feedback.threads[0]?.id ?? "";
  assert.ok(optId.startsWith("opt-thread-"));
  const resolvePromise = runtime.resolveThread(optId, true);
  const replyPromise = commands.replyFromWorkbench({
    threadId: optId,
    markdown: "Queued reply",
    attachments: [],
  });

  rejectCreate(new Error("offline"));
  const [resolveOk, replyOk] = await Promise.all([
    resolvePromise,
    replyPromise,
  ]);
  assert.equal(resolveOk, false);
  assert.equal(replyOk, false);
  assert.deepEqual(
    sent.map((c) => c.type),
    ["create_thread"],
  );
  assert.equal(store.getState().pendingReplies.length, 0);
});

void test("bidirectional draft sync keeps Popover and Inbox text + attachments aligned and isolates new-ask and remote keys", () => {
  const overlayStore = createOverlayStore(TEST_CONFIG);
  const workbenchStore = createWorkbenchStore();
  const unbind = bindBidirectionalThreadDraftSync({
    artifactId: TEST_CONFIG.artifactId,
    overlayStore,
    workbenchStore,
  });
  const att1 = makeAttachment("att-1", "spec.pdf");
  const att2 = makeAttachment("att-2", "notes.txt");

  // Popover -> Inbox
  overlayStore.setSurface({
    kind: "popover",
    selection: { kind: "thread", threadId: "thr-sync" },
    draft: { text: "", attachments: [] },
  });
  overlayStore.dispatch({
    type: "popover_edit",
    edit: { kind: "set_text", text: "Draft from popover" },
  });
  overlayStore.dispatch({
    type: "popover_edit",
    edit: { kind: "add_attachment", attachment: att1 },
  });
  assert.equal(
    workbenchStore.getState().drafts["thread:art-parity:thr-sync"],
    "Draft from popover",
  );
  assert.deepEqual(
    workbenchStore.getState().draftAttachments["thread:art-parity:thr-sync"],
    [att1],
  );

  // Inbox -> Popover (edit + attachment + clear)
  workbenchStore.dispatch({
    type: "set_draft",
    key: "thread:art-parity:thr-sync",
    text: "Edited in inbox",
  });
  workbenchStore.dispatch({
    type: "add_attachment",
    key: "thread:art-parity:thr-sync",
    attachment: att2,
  });
  assert.deepEqual(overlayStore.getState().popoverDrafts.get("thr-sync"), {
    text: "Edited in inbox",
    attachments: [att1, att2],
  });

  // Remote target draft in Inbox never leaks into local popoverDrafts
  workbenchStore.dispatch({
    type: "set_draft",
    key: "thread:other-art:thr-remote",
    text: "Remote draft",
  });
  assert.equal(overlayStore.getState().popoverDrafts.has("thr-remote"), false);

  // Clearing draft in Inbox clears popoverDrafts too so stale text is never resurrected
  workbenchStore.dispatch({
    type: "clear_draft",
    key: "thread:art-parity:thr-sync",
  });
  assert.equal(overlayStore.getState().popoverDrafts.has("thr-sync"), false);

  // New-ask popover drafts stay local to Popover and never leak into Workbench
  overlayStore.dispatch({
    type: "set_popover_draft",
    key: "new-ask:/|page|",
    draft: { text: "New ask draft", attachments: [] },
  });
  assert.equal(
    Object.keys(workbenchStore.getState().drafts).some((k) =>
      k.includes("new-ask"),
    ),
    false,
  );
  unbind();
});

void test("Popover reply send failure keeps reply inline with Retry and preserves clientRequestId on retry", async () => {
  let shouldFail = true;
  const requestIds: string[] = [];
  const transport = makeFakeTransport((cmd) => {
    if (cmd.type === "add_thread_message") {
      if (cmd.clientRequestId) requestIds.push(cmd.clientRequestId);
      if (shouldFail) return Promise.reject(new Error("network down"));
      return Promise.resolve({ message: { id: "msg-saved-9" } });
    }
    return Promise.resolve({ ok: true });
  });

  const store = createOverlayStore(TEST_CONFIG);
  const thread: Thread = {
    id: "thr-retry",
    anchor: { kind: "page" },
    messages: [
      {
        id: "msg-0",
        author: "agent",
        markdown: "Question?",
        attachments: [],
        createdAt: "2026-12-20T00:00:00Z",
      },
    ],
    includeInReview: true,
    resolved: false,
    unread: false,
    createdAt: "2026-12-20T00:00:00Z",
    updatedAt: "2026-12-20T00:00:00Z",
  };
  store.dispatch({
    type: "apply_feedback",
    feedback: {
      artifactId: TEST_CONFIG.artifactId,
      lastEventId: 1,
      notes: [],
      threads: [thread],
      submissions: [],
      inputs: {},
    },
  });
  const runtime = createOverlaySyncRuntime({
    store,
    config: TEST_CONFIG,
    transport,
  });
  const commands = createOverlayCommands({
    store,
    runtime,
    config: TEST_CONFIG,
    transport,
  });

  const popover = {
    kind: "popover" as const,
    selection: { kind: "thread" as const, threadId: thread.id },
    draft: { text: "Inline failure reply", attachments: [] },
  };
  store.setSurface(popover);
  commands.submitPopover({
    target: { kind: "thread", thread, number: 1 },
    popover,
    readOnlyNotes: false,
  });
  await new Promise((r) => setTimeout(r, 10));

  // Composer stays cleared; failed reply remains inline in pendingReplies with no popoverError banner.
  const failedState = store.getState();
  assert.equal(failedState.popoverError, null);
  assert.equal(
    failedState.surface.kind === "popover"
      ? failedState.surface.draft.text
      : "",
    "",
  );
  assert.equal(failedState.pendingReplies.length, 1);
  const failed = failedState.pendingReplies[0];
  assert.ok(failed);
  assert.equal(failed.status, "failed");
  assert.equal(failed.text, "Inline failure reply");

  // Retrying reuses the exact same clientRequestId and commits cleanly.
  shouldFail = false;
  commands.retryThreadReply(failed.id);
  await new Promise((r) => setTimeout(r, 10));

  assert.equal(requestIds.length, 2);
  assert.equal(requestIds[0], requestIds[1]);
  assert.equal(store.getState().pendingReplies.length, 0);
  assert.equal(
    store.getState().feedback.threads[0]?.messages.at(-1)?.id,
    "msg-saved-9",
  );
});

void test("resolveLocalThreadStalledSinceMs matches Inbox stalled-waiting rules", () => {
  const baseMs = Date.parse("2026-12-20T12:00:00Z");
  const staleIso = new Date(baseMs - 8 * 60_000).toISOString();
  const waitingThread: Thread = {
    id: "thr-stalled",
    anchor: { kind: "page" },
    messages: [
      {
        id: "m1",
        author: "reviewer",
        markdown: "Waiting on agent",
        attachments: [],
        delivery: { state: "delivered", updatedAt: staleIso },
        createdAt: staleIso,
      },
    ],
    includeInReview: true,
    resolved: false,
    unread: false,
    createdAt: staleIso,
    updatedAt: staleIso,
  };
  const settledClock = {
    nowMs: baseMs,
    staleAllowed: true,
    phase: "settled" as const,
    connected: true,
    resyncAttempt: 0,
  };

  assert.equal(
    resolveLocalThreadStalledSinceMs({
      thread: waitingThread,
      staleRunMinutes: 5,
      clock: settledClock,
    }),
    Date.parse(staleIso),
  );
  assert.equal(
    resolveLocalThreadStalledSinceMs({
      thread: waitingThread,
      staleRunMinutes: 5,
      clock: { ...settledClock, staleAllowed: false },
    }),
    undefined,
  );
  assert.equal(
    resolveLocalThreadStalledSinceMs({
      thread: { ...waitingThread, resolved: true },
      staleRunMinutes: 5,
      clock: settledClock,
    }),
    undefined,
  );
});
