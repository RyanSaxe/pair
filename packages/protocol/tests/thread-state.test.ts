import assert from "node:assert/strict";
import test from "node:test";
import { ThreadSchema, transitionThread } from "@ryansaxe/pair-protocol";
import type { Thread } from "@ryansaxe/pair-protocol";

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

void test("transitionThread handles edit, delete guard, agree/unagree, resolve/reopen, mark_read, and pin", () => {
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

  const agreed = transitionThread(twoMsg, { type: "agree", now: T2 });
  assert.equal(agreed.state, "resolved");
  assert.equal(agreed.messages[1]?.agreed, true);

  const unagreed = transitionThread(agreed, { type: "unagree", now: T2 });
  assert.equal(unagreed.state, "unread");
  assert.equal(unagreed.messages[1]?.agreed, undefined);

  const pinned = transitionThread(twoMsg, {
    type: "pin",
    pinned: true,
    now: T2,
  });
  assert.equal(pinned.pinned, true);
  assert.equal(pinned.updatedAt, T2);
});
