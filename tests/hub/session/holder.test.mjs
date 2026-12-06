import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { buildPage } from "../../../src/cli/build.mjs";
import { hub, planData, sleep, task, waitUntil } from "../../support/hub.mjs";

const clock = (iso) =>
  [new Date(iso).getHours(), new Date(iso).getMinutes()]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");

test("start hands the session to its agent, and only the holder works on it and is woken", async (t) => {
  const h = await hub(t);
  const [one, two, three] = [await h.inbox(), await h.inbox(), await h.inbox()];
  const a = await h.session({ box: one });
  await a.publish(planData());
  const register = (box, start) =>
    h.register(a.directory, box.target, start ? { start } : {});
  // The holder may run start again, as after an interrupted turn, and stays the
  // holder.
  const first = (await a.status()).body.holder;
  assert.equal((await register(one, true)).code, 200);
  assert.equal((await a.status()).body.holder.at, first.at);
  assert.equal(
    (await a.action("ack", { agent: three.agent })).body.error,
    `Another agent has run this session since ${clock(first.at)}, so stop working on it. If the reviewer asks you to take it over, run pair start --session-dir ${a.directory}.`,
  );
  // The new holder may never have run pair guide, so the next step that the hub
  // returns to it begins with pair guide.
  await sleep(5);
  const took = await register(two, true);
  assert.equal(took.code, 200);
  assert.match(
    took.body.next,
    /^If you have not run pair guide in this conversation, run it first\. /,
  );
  const { holder, takeover } = (await a.status()).body;
  assert.equal(holder.harness, "claude-code");
  assert.notEqual(holder.at, first.at);
  assert.deepEqual(takeover, { name: "Claude Code", at: holder.at });
  // The hub refuses the former holder's next command, start included, with the
  // time it lost the session, so that agent stops instead of taking the session
  // back.
  const lost = await register(one, true);
  assert.equal(lost.code, 409);
  assert.equal(
    lost.body.error,
    `Another agent took this session over at ${clock(holder.at)}. Stop working on it.`,
  );
  for (const refused of [
    await a.action("ack"),
    await a.action("publish", { html: "" }),
  ]) {
    assert.equal(refused.code, 409);
    assert.match(
      refused.body.error,
      /^Another agent has run this session since /,
    );
  }
  assert.deepEqual((await a.status()).body.holder, holder);
  assert.equal((await a.action("ack", { agent: two.agent })).code, 200);
  assert.equal((await a.feedback(a.event())).code, 200);
  assert.equal(await waitUntil(() => two.wakes.length === 1), true);
  assert.equal(one.wakes.length, 0);
  assert.equal((await a.status()).body.takeover, null);
  // The first agent takes the session back by running the pair start command in
  // the handoff line.
  assert.equal((await register(one, true)).code, 200);
  assert.equal((await a.action("read")).code, 200);
  assert.equal((await a.action("ack", { agent: two.agent })).code, 409);
});

test("status answers any agent or none, and keeps the takeover notice", async (t) => {
  const h = await hub(t);
  const two = await h.inbox();
  const a = await h.session();
  await a.publish(planData());
  const took = await h.register(a.directory, two.target, { start: true });
  assert.equal(took.code, 200);
  // A command registers the session before it runs if the hub has exited since
  // the last command, as a hub does after 15 minutes with no live session.
  const { holder } = (await a.status()).body;
  const again = await h.register(a.directory, a.inbox.target);
  assert.equal(again.code, 200, again.body.error);
  assert.deepEqual((await a.status()).body.holder, holder);
  assert.equal((await a.action("status")).code, 200);
  assert.equal((await a.action("status", { agent: undefined })).code, 200);
  const lost = await a.action("ack");
  assert.equal(lost.code, 409);
  assert.match(lost.body.error, /^Another agent took this session over at /);
});

// The previous holder read the feedback that the open round answers before it
// published the round's Agreed. pair read prints nothing new to the agent that
// takes the round over, so the hub's answer to its start contains that
// submission's ID.
test("a start that takes over an open round names the submission the round answers", async (t) => {
  const h = await hub(t);
  const two = await h.inbox();
  const a = await h.session();
  assert.equal((await a.publish(planData())).code, 200);
  const feedback = a.event();
  assert.equal((await a.feedback(feedback)).code, 200);
  assert.equal((await a.action("read")).code, 200);
  const { name, title } = planData();
  const agreed = await buildPage(path.join(a.directory, "source.json"), {
    name,
    round: "2",
    title,
    page: { id: "agreed", title: "Agreed so far", task, agreements: [] },
  });
  const opened = await a.action("publish", {
    html: agreed,
    pages: [{ id: "overview", title: "Overview" }],
    start: ["overview"],
  });
  assert.equal(opened.code, 200, opened.body.error);
  const took = await h.register(a.directory, two.target, { start: true });
  assert.equal(took.code, 200);
  assert.equal(
    took.body.next,
    `If you have not run pair guide in this conversation, run it first. This round answers the reviewer's feedback in submission ${feedback.id}, which the previous agent read. Run pair read --session-dir ${a.directory} --submission ${feedback.id} to read it. You still have to publish these pages: overview (started). Run pair progress --session-dir ${a.directory} --page ID --note "…" at least every five minutes until you publish each page. Publish each page with pair publish as soon as pair build has built it, repeating --start ID for each page whose work starts next.`,
  );
});

test("a start that takes over before the next Agreed names the feedback the previous holder read", async (t) => {
  const h = await hub(t);
  const two = await h.inbox();
  const a = await h.session();
  assert.equal((await a.publish(planData())).code, 200);
  const feedback = a.event();
  assert.equal((await a.feedback(feedback)).code, 200);
  assert.equal((await a.action("read")).code, 200);
  const took = await h.register(a.directory, two.target, { start: true });
  assert.equal(took.code, 200);
  assert.equal(
    took.body.next,
    `If you have not run pair guide in this conversation, run it first. The next round answers the reviewer's feedback in submission ${feedback.id}, which the previous agent read. Run pair read --session-dir ${a.directory} --submission ${feedback.id} to read it. Edit Agreed's task and alignments to match this feedback. Then publish Agreed with the round's page list, using pair publish, within a few minutes and before you research or write any other page.`,
  );
});

test("a start that takes over names no submission after a complete round, or for feedback no agent has read", async (t) => {
  const h = await hub(t);
  const [two, three] = [await h.inbox(), await h.inbox()];
  const a = await h.session();
  assert.equal((await a.publish(planData())).code, 200);
  assert.equal((await a.feedback(a.event())).code, 200);
  assert.equal((await a.action("read")).code, 200);
  assert.equal((await a.publish(planData("2"))).code, 200);
  const complete = await h.register(a.directory, two.target, { start: true });
  assert.doesNotMatch(complete.body.next, /--submission/);
  assert.equal((await a.feedback(a.event("feedback-only", "2"))).code, 200);
  const unread = await h.register(a.directory, three.target, { start: true });
  assert.equal(
    unread.body.next,
    `If you have not run pair guide in this conversation, run it first. Run pair read --session-dir ${a.directory} to see what your user sent.`,
  );
});

test("a non-holder helper may report page progress, while a former holder is refused", async (t) => {
  const h = await hub(t);
  const [one, two, helper] = [
    await h.inbox(),
    await h.inbox(),
    await h.inbox(),
  ];
  const a = await h.session({ box: one });
  const { name, title } = planData();
  const agreed = await buildPage(path.join(a.directory, "source.json"), {
    name,
    round: "1",
    title,
    page: { id: "agreed", title: "Agreed so far", task, agreements: [] },
  });
  const opened = await a.action("publish", {
    html: agreed,
    pages: [
      { id: "alpha", title: "Alpha" },
      { id: "beta", title: "Beta" },
      { id: "gamma", title: "Gamma" },
    ],
    start: ["alpha"],
  });
  assert.equal(opened.code, 200, opened.body.error);
  const holderBefore = (await a.status()).body.holder;

  // A spawned agent or subagent with another identity can start and note a page
  // via progress, without taking over, changing holder.commandAt, or receiving
  // the holder's next step.
  const started = await a.action("progress", {
    agent: helper.agent,
    wake: helper.target,
    start: ["beta"],
    note: "Inspecting beta module in spawned helper",
  });
  assert.equal(started.code, 200, started.body.error);
  assert.equal(started.body.next, undefined);
  const statusAfterHelper = (await a.status()).body;
  assert.deepEqual(statusAfterHelper.holder, holderBefore);
  const beta = statusAfterHelper.openRound.pages.find((p) => p.id === "beta");
  assert.equal(beta.state, "active");
  assert.equal(beta.note.text, "Inspecting beta module in spawned helper");
  const gamma = statusAfterHelper.openRound.pages.find((p) => p.id === "gamma");
  assert.equal(gamma.state, "queued");

  // A helper can also post a page note via ack with page, and an unwakeable
  // helper with no agent identity can report page progress too.
  const updated = await a.action("ack", {
    agent: undefined,
    page: "beta",
    note: "Drafting beta page source",
  });
  assert.equal(updated.code, 200, updated.body.error);
  assert.equal(updated.body.next, undefined);
  assert.equal(
    (await a.status()).body.openRound.pages.find((p) => p.id === "beta").note
      .text,
    "Drafting beta page source",
  );

  // Round-level ack without a page remains holder-only.
  assert.equal(
    (await a.action("ack", { agent: helper.agent, note: "Round note" })).code,
    409,
  );

  // A former holder that lost takeover is refused on its first and every later
  // page progress call until it takes the session back with pair start.
  assert.equal(
    (await h.register(a.directory, two.target, { start: true })).code,
    200,
  );
  const formerFirst = await a.action("progress", {
    agent: one.agent,
    start: ["gamma"],
    note: "Stale holder note 1",
  });
  assert.equal(formerFirst.code, 409);
  assert.match(
    formerFirst.body.error,
    /^Another agent took this session over at /,
  );
  const formerSecond = await a.action("progress", {
    agent: one.agent,
    start: ["gamma"],
    note: "Stale holder note 2",
  });
  assert.equal(formerSecond.code, 409);
  assert.match(
    formerSecond.body.error,
    /^Another agent has run this session since /,
  );
  const formerAckPage = await a.action("ack", {
    agent: one.agent,
    page: "gamma",
    note: "Stale holder ack note",
  });
  assert.equal(formerAckPage.code, 409);
  assert.equal(
    (await a.status()).body.openRound.pages.find((p) => p.id === "gamma").state,
    "queued",
  );
  // Once the former holder explicitly takes the session back via pair start,
  // it can report page progress again.
  assert.equal(
    (await h.register(a.directory, one.target, { start: true })).code,
    200,
  );
  const reclaimed = await a.action("progress", {
    agent: one.agent,
    start: ["gamma"],
    note: "Reclaimed holder note",
  });
  assert.equal(reclaimed.code, 200, reclaimed.body.error);
  assert.equal(
    (await a.status()).body.openRound.pages.find((p) => p.id === "gamma").state,
    "active",
  );
});
