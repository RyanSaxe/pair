import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { buildPage } from "../../../src/cli/build.mjs";
import {
  quietItems,
  quietStep,
  quietWake,
} from "../../../src/hub/session/quiet.mjs";
import { hub, literal, sleep, task, waitUntil } from "../../support/hub.mjs";

const minute = 60_000;
const tenMinutes = 10 * minute;
const now = Date.parse("2026-10-06T12:00:00.000Z");
const ago = (ms) => new Date(now - ms).toISOString();
const directory = "/state/pair/sessions/s1";

test("a started page and a card started here are quiet after 10 minutes with no update", () => {
  const state = {
    openRound: {
      pages: [
        {
          id: "ci-flakes",
          state: "active",
          startedAt: ago(30 * minute),
          note: { text: "Reading logs", at: ago(14 * minute) },
        },
        {
          id: "fresh",
          state: "active",
          startedAt: ago(30 * minute),
          note: { text: "x", at: ago(tenMinutes) },
        },
        { id: "unnoted", state: "active", startedAt: ago(tenMinutes + 1) },
        { id: "published", state: "ready", startedAt: ago(30 * minute) },
        { id: "listed", state: "ready" },
      ],
    },
    proposals: [
      {
        id: "node20-hang",
        started: { where: "here", at: ago(30 * minute) },
        status: {
          at: ago(12 * minute),
          parts: [
            { text: "Repro", state: "done" },
            { text: "Fix", state: "left" },
          ],
        },
        done: null,
      },
      {
        id: "no-parts",
        started: { where: "here", at: ago(11 * minute) },
        done: null,
      },
      {
        id: "all-parts-done",
        started: { where: "here", at: ago(30 * minute) },
        status: {
          at: ago(20 * minute),
          parts: [
            { text: "Build", state: "done" },
            { text: "Chart", state: "dropped" },
          ],
        },
        done: null,
      },
      {
        id: "recent",
        started: { where: "here", at: ago(30 * minute) },
        status: { at: ago(minute) },
        done: null,
      },
      {
        id: "finished",
        started: { where: "here", at: ago(30 * minute) },
        done: { at: ago(20 * minute) },
      },
      {
        id: "elsewhere",
        started: { where: "sub-session", at: ago(30 * minute) },
        done: null,
      },
      { id: "proposed", started: null, done: null },
    ],
  };
  assert.deepEqual(
    quietItems(state, now, tenMinutes).map(({ kind, id, updated }) => [
      kind,
      id,
      updated,
    ]),
    [
      ["page", "ci-flakes", true],
      ["page", "unnoted", false],
      ["proposal", "node20-hang", true],
      ["proposal", "no-parts", false],
    ],
  );
  assert.deepEqual(
    quietItems({ openRound: null, proposals: [] }, now, tenMinutes),
    [],
  );
});

test("the next-step line and the wake line name the quiet work and the commands that update it", () => {
  const both = [
    { kind: "page", id: "ci-flakes", updated: true, at: ago(14 * minute) },
    {
      kind: "proposal",
      id: "node20-hang",
      updated: true,
      at: ago(12 * minute),
    },
  ];
  assert.equal(
    quietStep(both, { now, ms: tenMinutes, directory }),
    `No update in 10 minutes: page ci-flakes (last note 14 minutes ago), proposal node20-hang (parts last changed 12 minutes ago). Post a note on each page you are still working on with pair progress --session-dir ${directory} --page ID --note "…", and mark each finished part with pair propose --session-dir ${directory} --id ID --status-done "…".`,
  );
  assert.equal(
    quietWake(both, { ms: tenMinutes, directory }),
    `pair: no pair command has run in session ${directory} for 10 minutes, and these have had no update in that time: page ci-flakes, proposal node20-hang. Between your current steps, post a note on each page you are still working on with pair progress --session-dir ${directory} --page ID --note "…", and mark each finished part with pair propose --session-dir ${directory} --id ID --status-done "…", then go on with your work. Leave a card that waits for the reviewer as it is.`,
  );
  const card = [
    {
      kind: "proposal",
      id: "node20-hang",
      updated: false,
      at: ago(11 * minute),
    },
  ];
  assert.equal(
    quietStep(card, { now, ms: tenMinutes, directory }),
    `No update in 10 minutes: proposal node20-hang (started 11 minutes ago). For each proposal with no parts yet, record its parts with pair propose --session-dir ${directory} --id ID --status-left "…", with one flag for each part.`,
  );
  const mixed = [{ ...both[1] }, { ...card[0], id: "docs-pass" }];
  assert.equal(
    quietWake(mixed, { ms: tenMinutes, directory }),
    `pair: no pair command has run in session ${directory} for 10 minutes, and these have had no update in that time: proposal node20-hang, proposal docs-pass. Between your current steps, mark each finished part with pair propose --session-dir ${directory} --id ID --status-done "…", and for each proposal with no parts yet, record its parts with pair propose --session-dir ${directory} --id ID --status-left "…", with one flag for each part, then go on with your work. Leave a card that waits for the reviewer as it is.`,
  );
  const page = [
    { kind: "page", id: "ci-flakes", updated: false, at: ago(11 * minute) },
  ];
  assert.equal(
    quietWake(page, { ms: tenMinutes, directory, queued: ["docs-pass"] }),
    `pair: no pair command has run in session ${directory} for 10 minutes, and these have had no update in that time: page ci-flakes. Between your current steps, post a note on each page you are still working on with pair progress --session-dir ${directory} --page ID --note "…", then go on with your work. Still queued: docs-pass. If you, a subagent or a spawned agent have started work on any of them, run pair progress --session-dir ${directory} --page ID --note "…" for it too.`,
  );
});

// openRound starts a hub that counts work as quiet after quietMs, and a session
// with round 1's Agreed published with two pages in its page list, the first
// of them started.
async function openRound(t, quietMs) {
  const h = await hub(t, {}, { quietMs, quietCheckMs: 20 });
  const a = await h.session();
  const agreed = await a.action("publish", {
    html: await buildPage(path.join(a.directory, "source.json"), {
      name: "example",
      round: "1",
      title: "Example work",
      page: { id: "agreed", title: "Agreed so far", task, agreements: [] },
    }),
    pages: [
      { id: "ci-flakes", title: "CI flakes" },
      { id: "docs-pass", title: "Docs pass" },
    ],
    start: ["ci-flakes"],
  });
  assert.equal(agreed.code, 200, agreed.body.error);
  const run = async (action, data) => {
    const result = await a.action(action, data);
    assert.equal(result.code, 200, result.body.error);
    return result.body;
  };
  const wakeLines = () =>
    a.inbox.wakes.map((wake) => wake.message.message.content);
  return { a, agreed: agreed.body, run, wakeLines };
}

// Each check reads the next step of the command that updated the work, so the
// check holds however long the machine takes between two commands.
test("every next step names quiet pages and cards until each gets an update", async (t) => {
  const quietMs = 300;
  const { a, agreed, run } = await openRound(t, quietMs);
  assert.equal(agreed.next.includes("\n"), false);
  await run("propose", {
    id: "node20-hang",
    title: "Fix the Node 20 hang",
    delivers: "CI passes on Node 20.",
    recommend: "here",
  });
  await run("propose", { id: "node20-hang", start: "here", quote: "Fix it" });
  // The card started last, so the line names the page too once it names the
  // card.
  const next = async () => (await run("status")).next;
  assert.equal(
    await waitUntil(async () =>
      (await next()).includes("proposal node20-hang"),
    ),
    true,
  );
  const dir = literal(a.directory);
  assert.match(
    await next(),
    new RegExp(
      `\\nNo update in 0 minutes: page ci-flakes \\(started 0 minutes ago\\), proposal node20-hang \\(started 0 minutes ago\\)\\. Post a note on each page you are still working on with pair progress --session-dir ${dir} --page ID --note "…", and for each proposal with no parts yet, record its parts with pair propose --session-dir ${dir} --id ID --status-left "…", with one flag for each part\\.$`,
    ),
  );
  const noted = await run("ack", { page: "ci-flakes", note: "Reading logs" });
  assert.match(
    noted.next,
    /\nNo update in 0 minutes: proposal node20-hang \(started 0 minutes ago\)\. For each proposal with no parts yet, record its parts/,
  );
  // The hub accepts the command that the line gives for a card with no parts.
  const parts = await run("propose", {
    id: "node20-hang",
    statusLeft: ["Reproduced the hang", "Fix it"],
  });
  assert.doesNotMatch(parts.next, /proposal node20-hang/);
  // A card with no part left is named in every next step until it is done.
  const finished = await run("propose", {
    id: "node20-hang",
    statusDone: "Reproduced the hang",
    statusDrop: "Fix it",
  });
  const line = `\nProposal node20-hang has no part left. After you publish the page that shows its work, run pair propose --session-dir ${a.directory} --id node20-hang --done.`;
  assert.ok(finished.next.includes(line), finished.next);
  assert.ok((await next()).includes(line));
  const done = await run("propose", { id: "node20-hang", done: true });
  assert.doesNotMatch(done.next, /no part left/);
});

test("the hub wakes the holder once for quiet work when no command runs, and again only for an update or new work", async (t) => {
  // A busy CI runner has paused more than 200ms between two commands, so the
  // gap between commands is kept far below quietMs.
  const quietMs = 1000;
  const { a, run, wakeLines } = await openRound(t, quietMs);
  // The hub sends no quiet wake while commands keep running, even after the
  // page has had no update for quietMs.
  for (let elapsed = 0; elapsed < 2 * quietMs; elapsed += 100) {
    await run("status");
    await sleep(100);
  }
  assert.deepEqual(wakeLines(), []);

  assert.equal(await waitUntil(() => wakeLines().length === 1), true);
  assert.match(
    wakeLines()[0],
    new RegExp(
      `^pair: no pair command has run in session ${literal(a.directory)} for 0 minutes, and these have had no update in that time: page ci-flakes\\. Between your current steps, post a note`,
    ),
  );
  // A command that updates nothing does not make the hub wake again for the
  // same quiet page.
  await run("status");
  await sleep(3 * quietMs);
  assert.equal(wakeLines().length, 1);

  await run("progress", { start: ["docs-pass"] });
  assert.equal(await waitUntil(() => wakeLines().length === 2), true);
  assert.match(
    wakeLines()[1],
    /had no update in that time: page ci-flakes, page docs-pass\./,
  );

  // A note on a page counts as an update, so the hub can name that page in a
  // wake again once it is quiet.
  await run("ack", { page: "ci-flakes", note: "Reading logs" });
  assert.equal(await waitUntil(() => wakeLines().length === 3), true);
  assert.match(
    wakeLines()[2],
    /had no update in that time: page ci-flakes, page docs-pass\./,
  );
});
