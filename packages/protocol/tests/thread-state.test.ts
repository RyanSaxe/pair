import assert from "node:assert/strict";
import test from "node:test";
import {
  resolveThreadIncludeInReview,
  ThreadSchema,
  transitionThread,
} from "@ryansaxe/pair-protocol";
import type { Thread } from "@ryansaxe/pair-protocol";
import { resolveThreadActiveStatus } from "../src/format.ts";

const T0 = "2026-01-01T00:00:00.000Z";
const T1 = "2026-01-01T00:01:00.000Z";
const T2 = "2026-01-01T00:02:00.000Z";

function makeThread(overrides?: Partial<Thread>): Thread {
  return ThreadSchema.parse({
    id: "thr-1",
    targetId: "art-1",
    revision: 1,
    anchor: { type: "page" },
    state: "waiting",
    messages: [{ id: "m1", author: "reviewer", text: "Hello", createdAt: T0 }],
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  });
}

void test("transitionThread appends agent and reviewer replies with proper states", () => {
  const base = makeThread();
  const afterAgent = transitionThread(base, {
    type: "append_message",
    message: { id: "m2", author: "agent", text: "Done", createdAt: T1 },
    now: T1,
  });
  assert.equal(afterAgent.state, "unread");
  assert.equal(afterAgent.messages.length, 2);
  assert.equal(afterAgent.updatedAt, T1);

  const afterAck = transitionThread(base, {
    type: "append_message",
    message: { id: "m2", author: "agent", ack: true, createdAt: T1 },
    now: T1,
  });
  assert.equal(afterAck.state, "waiting");
});

void test("transitionThread keeps emoji reactions quiet without resolving and rejects invalid emojis", () => {
  const unread = makeThread({
    state: "unread",
    messages: [
      { id: "m1", author: "reviewer", text: "Question", createdAt: T0 },
      { id: "m2", author: "agent", text: "Answer", createdAt: T1 },
    ],
    updatedAt: T1,
  });

  const reacted = transitionThread(unread, {
    type: "toggle_reaction",
    messageId: "m2",
    emoji: "👍",
    now: T2,
  });
  assert.equal(reacted.state, "waiting");
  assert.deepEqual(reacted.messages[1]?.reactions, ["👍"]);

  const removed = transitionThread(reacted, {
    type: "toggle_reaction",
    messageId: "m2",
    emoji: "👍",
    now: T2,
  });
  assert.equal(removed.state, "waiting");
  assert.deepEqual(removed.messages[1]?.reactions, []);

  assert.throws(() =>
    transitionThread(unread, {
      type: "add_reaction",
      messageId: "m2",
      emoji: "not-an-emoji",
      now: T2,
    }),
  );
});

void test("transitionThread handles edit, delete guard, resolve/reopen, mark_read, and pin", () => {
  const twoMsg = makeThread({
    state: "unread",
    messages: [
      { id: "m1", author: "reviewer", text: "Orig", createdAt: T0 },
      { id: "m2", author: "agent", text: "Reply", createdAt: T1 },
    ],
    updatedAt: T1,
  });

  const edited = transitionThread(twoMsg, {
    type: "edit_message",
    messageId: "m1",
    text: "Edited",
    now: T2,
  });
  assert.equal(edited.messages[0]?.text, "Edited");

  const deleted = transitionThread(edited, {
    type: "delete_message",
    messageId: "m2",
    now: T2,
  });
  assert.equal(deleted.messages.length, 1);
  assert.throws(
    () =>
      transitionThread(deleted, {
        type: "delete_message",
        messageId: "m1",
        now: T2,
      }),
    /only message/i,
  );

  const read = transitionThread(twoMsg, { type: "mark_read", now: T2 });
  assert.equal(read.state, "waiting");
  assert.equal(read.updatedAt, T1);

  const resolved = transitionThread(twoMsg, { type: "resolve", now: T2 });
  assert.equal(resolved.state, "resolved");

  const reopened = transitionThread(resolved, { type: "reopen", now: T2 });
  assert.equal(reopened.state, "unread");

  const pinned = transitionThread(twoMsg, {
    type: "pin",
    pinned: true,
    now: T2,
  });
  assert.equal(pinned.pinned, true);
  assert.equal(pinned.updatedAt, T2);
});

void test("resolveThreadActiveStatus surfaces thread error runs and ignores stale done runs after newer reviewer message", () => {
  assert.equal(
    resolveThreadActiveStatus({
      threadId: "thr-err",
      artifactId: "art-1",
      lastAuthor: "reviewer",
      runs: {
        "thread:thr-err": {
          label: "Err thread",
          state: "error",
          updatedAt: T1,
          steps: [{ text: "Build failed" }],
        },
      },
    }),
    "Build failed",
  );

  assert.equal(
    resolveThreadActiveStatus({
      threadId: "thr-followup",
      artifactId: "art-1",
      lastAuthor: "reviewer",
      lastMessageAt: T2,
      lastDeliveryState: "delivered",
      runs: {
        "thread:thr-followup": {
          label: "Follow-up",
          state: "done",
          updatedAt: T1,
          steps: [{ text: "Replied to thread" }],
        },
      },
    }),
    "Sent to agent",
  );

  assert.equal(
    resolveThreadActiveStatus({
      threadId: "thr-done",
      artifactId: "art-1",
      lastAuthor: "reviewer",
      lastMessageAt: T0,
      lastDeliveryState: "delivered",
      runs: {
        "thread:thr-done": {
          label: "Already done",
          state: "done",
          updatedAt: T1,
          steps: [{ text: "Replied to thread" }],
        },
      },
    }),
    undefined,
  );
});

void test("resolveThreadIncludeInReview requires reviewer messages and newer reviewer replies after sentAt", () => {
  const agentOnly = makeThread({
    state: "unread",
    messages: [{ id: "m1", author: "agent", text: "Question?", createdAt: T0 }],
  });
  assert.equal(resolveThreadIncludeInReview(agentOnly, undefined), false);

  const agentOnlyAfterSent = makeThread({
    state: "unread",
    messages: [
      { id: "m1", author: "agent", text: "Question?", createdAt: T0 },
      { id: "m2", author: "agent", text: "Follow-up", createdAt: T1 },
    ],
  });
  assert.equal(
    resolveThreadIncludeInReview(agentOnlyAfterSent, { lastSentAt: T0 }),
    false,
  );

  const reviewerAnswered = makeThread({
    state: "waiting",
    messages: [
      { id: "m1", author: "agent", text: "Question?", createdAt: T0 },
      { id: "m2", author: "reviewer", text: "Use Postgres", createdAt: T1 },
    ],
  });
  assert.equal(resolveThreadIncludeInReview(reviewerAnswered, undefined), true);

  const sentWithOnlyAgentReply = makeThread({
    state: "unread",
    messages: [
      { id: "m1", author: "reviewer", text: "Initial", createdAt: T0 },
      { id: "m2", author: "agent", text: "Replied", createdAt: T2 },
    ],
  });
  assert.equal(
    resolveThreadIncludeInReview(sentWithOnlyAgentReply, { lastSentAt: T1 }),
    false,
  );

  const sentWithNewReviewerReply = makeThread({
    state: "waiting",
    messages: [
      { id: "m1", author: "reviewer", text: "Initial", createdAt: T0 },
      { id: "m2", author: "reviewer", text: "One more tweak", createdAt: T2 },
    ],
  });
  assert.equal(
    resolveThreadIncludeInReview(sentWithNewReviewerReply, { lastSentAt: T1 }),
    true,
  );

  const resolvedThread = makeThread({
    state: "resolved",
    messages: [
      { id: "m1", author: "reviewer", text: "Initial", createdAt: T0 },
    ],
  });
  assert.equal(
    resolveThreadIncludeInReview(resolvedThread, {
      resolvedAt: T2,
      lastSentAt: T1,
    }),
    true,
  );
  assert.equal(
    resolveThreadIncludeInReview(resolvedThread, {
      resolvedAt: T2,
      lastSentAt: T1,
      includeInReview: false,
    }),
    false,
  );
  assert.equal(
    resolveThreadIncludeInReview(resolvedThread, {
      resolvedAt: T1,
      lastSentAt: T2,
      includeInReview: true,
    }),
    true,
  );
  assert.equal(
    resolveThreadIncludeInReview(resolvedThread, {
      resolvedAt: T1,
      lastSentAt: T2,
      includeInReview: false,
    }),
    false,
  );
});
