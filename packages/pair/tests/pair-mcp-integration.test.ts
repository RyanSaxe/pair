import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { PlanBundleSchema } from "../src/index.ts";
import { connectPairMcp } from "./helpers.ts";

function listFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)))
    .toSorted();
}

function assertNamedGuidesExist(guidance: unknown): void {
  const named = String(guidance).match(/(?:[A-Za-z]:\\|\/)[^\s,]+\.md/g) ?? [];
  assert.ok(named.length > 0, "Expected guidance to name a guide file");
  for (const filePath of named) {
    assert.ok(existsSync(filePath), `Missing guide: ${filePath}`);
  }
}

void test("pair-on-pair-mcp end-to-end: create_collection, create_artifact(collectionId), update_collection(agreed/proposals/plan/build), and afterTool + moments", async (t) => {
  const mcp = await connectPairMcp(t, {
    prefix: "pair-on-mcp-",
    prepareConfig: (configDir) => {
      const momentsDir = path.join(configDir, "moments");
      mkdirSync(momentsDir, { recursive: true });
      writeFileSync(
        path.join(momentsDir, "read-feedback.md"),
        "CUSTOM MOMENT: Always verify phone layout at 375px.",
        "utf8",
      );
    },
  });

  // 1. Standalone artifact gets ZERO guidance (complete isolation)
  const standalone = await mcp.callToolJson("create_artifact", {
    id: "standalone-chart",
    title: "Standalone Chart",
    kind: "html",
    content: "<p>Chart</p>",
  });
  assert.equal(standalone.guidance, undefined);

  // 2. create_collection({ providerId: "pair" }) starts a live pair session
  const created = await mcp.callToolJson("create_collection", {
    id: "rearch-ses",
    title: "Rearchitecture",
    providerId: "pair",
  });
  assert.equal(created.collectionId, "rearch-ses");
  assert.equal(created.providerId, "pair");
  assert.equal(created.href, "/s/rearch-ses/agreed");
  assert.match(String(created.guidance), /update_collection/);
  assertNamedGuidesExist(created.guidance);

  const agreedRes = await fetch(`${mcp.url}/s/rearch-ses/agreed`);
  assert.equal(agreedRes.status, 200);
  assert.match(await agreedRes.text(), /Rearchitecture/);

  // 3. create_artifact({ collectionId, pageId, kind: "tsx" }) compiles through server.tsxCompiler
  const brokenCall = await mcp.client.callTool({
    name: "create_artifact",
    arguments: {
      collectionId: "rearch-ses",
      pageId: "bad-tsx",
      title: "Bad TSX",
      kind: "tsx",
      content:
        'import { NonExistent } from "@/ui"; export default function Bad() { return <NonExistent />; }',
    },
  });
  assert.equal(brokenCall.isError, true);

  const pageCreated = await mcp.callToolJson("create_artifact", {
    collectionId: "rearch-ses",
    pageId: "arch",
    title: "Architecture",
    kind: "tsx",
    content: [
      'import { Page } from "@/ui";',
      "export default function ArchPage() {",
      '  return <Page title="Arch"><p>Fail-fast plugin loader settled.</p></Page>;',
      "}",
    ].join("\n"),
  });
  assert.equal(pageCreated.collectionId, "rearch-ses");
  assert.equal(pageCreated.pageId, "arch");
  assert.equal(pageCreated.href, "/s/rearch-ses/p/arch");
  assert.equal(typeof pageCreated.guidance, "string");

  const modRes = await fetch(`${mcp.url}/s/rearch-ses/p/arch/module.js`);
  assert.equal(modRes.status, 200);
  assert.match(await modRes.text(), /from\s*["']@\/ui["']/);

  // 4. Reviewer feedback -> read_feedback injects Agreed-first + writing rules + custom moment file
  mcp.server.store.createFeedback("rearch-ses", {
    revision: 1,
    summary: "Pick fail-fast loader",
    items: [
      { id: "d1", kind: "decision", label: "Loader", value: "fail-fast" },
    ],
  });
  const fbRead = await mcp.callToolJson("read_feedback", {
    targetId: "rearch-ses",
  });
  assert.equal(fbRead.pendingCount, 1);
  assert.match(
    String(fbRead.guidance),
    /already opened the next round \(check collection\.round\)/i,
  );
  assert.match(String(fbRead.guidance), /instead of incrementing it again/i);
  assert.doesNotMatch(String(fbRead.guidance), /round set one higher/i);
  assert.match(
    String(fbRead.guidance),
    /publish each page with create_artifact as soon as it is ready/i,
  );
  assert.match(String(fbRead.guidance), /em dashes/i);
  assert.match(
    String(fbRead.guidance),
    /CUSTOM MOMENT: Always verify phone layout at 375px\./,
  );
  assert.doesNotMatch(String(fbRead.guidance), /approved the build/);

  // Each send intent adds its own next step, until its batch is closed
  const sendIntent = async (intent: string): Promise<string> => {
    const batch = mcp.server.store.createFeedback("rearch-ses", {
      revision: 1,
      intent,
      items: [],
    });
    const read = await mcp.callToolJson("read_feedback", {
      targetId: "rearch-ses",
    });
    await mcp.client.callTool({
      name: "reply_feedback",
      arguments: {
        targetId: "rearch-ses",
        batchId: batch.id,
        outcome: "acknowledged",
      },
    });
    return String(read.guidance);
  };
  assert.match(await sendIntent("write-plan"), /Do not build yet/);
  const buildGuidance = await sendIntent("build");
  assert.match(buildGuidance, /approved the build/);
  assert.doesNotMatch(buildGuidance, /Do not build yet/);
  assert.match(await sendIntent("decline-proposal"), /Drop that work/);

  // 5. read_thread injects metadata.proposals reminder
  const thread = mcp.server.store.createThread("rearch-ses", {
    revision: 1,
    anchor: { type: "page" },
    author: "reviewer",
    text: "Should we also add plugin CLI commands?",
  });
  const thRead = await mcp.callToolJson("read_thread", {
    targetId: "rearch-ses",
    threadId: thread.id,
  });
  assert.match(String(thRead.guidance), /metadata\.proposals/);
  assertNamedGuidesExist(thRead.guidance);

  // 6. Unknown keys on metadata.agreed fail loudly instead of silently dropping
  const badAgreed = await mcp.client.callTool({
    name: "update_collection",
    arguments: {
      collectionId: "rearch-ses",
      metadata: { agreed: { html: "<p>wrong shape</p>" } },
    },
  });
  assert.equal(badAgreed.isError, true);

  // 7. update_collection updates Agreed and upserts Work proposals + returns set_status guidance
  const agreedUp = await mcp.callToolJson("update_collection", {
    collectionId: "rearch-ses",
    metadata: {
      agreed: {
        task: { title: "Ship pair-on-pair-mcp" },
        items: [
          {
            title: "Fail-fast plugin loader",
            detail: "Loud errors on bad plugins.",
          },
        ],
      },
      proposals: [
        {
          id: "prop-cli",
          title: "Add plugin CLI subcommands",
          delivers: "pair-mcp plugin add/remove/list.",
          steps: ["Edit settings.json", "Signal running hub"],
        },
      ],
    },
  });
  assert.match(String(agreedUp.guidance), /set_status/);
  assertNamedGuidesExist(agreedUp.guidance);
  assert.match(
    await (await fetch(`${mcp.url}/s/rearch-ses/work`)).text(),
    /Add plugin CLI subcommands/,
  );

  // 8. Entering phase: "plan" returns planBundle, handoffPrompt, and planUrl over MCP
  const planRes = await mcp.callToolJson("update_collection", {
    collectionId: "rearch-ses",
    metadata: { phase: "plan" },
  });
  const bundle = PlanBundleSchema.parse(planRes.planBundle);
  assert.equal(bundle.openDecisionCount, 0);
  assert.match(
    String(planRes.handoffPrompt),
    /Fail-fast plugin loader settled/,
  );
  assert.equal(planRes.planUrl, `${mcp.url}/s/rearch-ses/plan`);

  // 9. Entering phase: "build" injects inline build-review proof-of-work checklist
  const buildRes = await mcp.callToolJson("update_collection", {
    collectionId: "rearch-ses",
    metadata: { phase: "build" },
  });
  assert.match(
    String(buildRes.guidance),
    /Build-review proof-of-work checklist/i,
  );
  assert.match(String(buildRes.guidance), /CodeView/);
});

void test("skills/pair and packages/pair/skills/pair stay synced with explicit-only invocation metadata", () => {
  const repoRoot = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../..",
  );
  const rootDir = path.join(repoRoot, "skills/pair");
  const pkgDir = path.join(repoRoot, "packages/pair/skills/pair");
  const files = listFiles(rootDir);
  assert.deepEqual(files, listFiles(pkgDir));
  for (const file of files) {
    const text = readFileSync(path.join(rootDir, file), "utf8");
    assert.equal(text, readFileSync(path.join(pkgDir, file), "utf8"), file);
    if (!file.endsWith(".md")) continue;
    const prose = text.replace(/^```[\s\S]*?^```$/gm, "");
    assert.doesNotMatch(prose, /[\u2014;]/, file);
    assert.doesNotMatch(text, /pair (?:guide|start|publish|propose)\b/, file);
  }

  const rootSkill = readFileSync(path.join(rootDir, "SKILL.md"), "utf8");
  for (const [, named] of rootSkill.matchAll(/`([a-z-]+\.md)`/g)) {
    assert.ok(files.includes(String(named)), `Missing guide: ${named}`);
  }
  assert.match(rootSkill, /disable-model-invocation:\s*true/);
  assert.match(rootSkill, /create_collection/);
  assert.match(rootSkill, /providerId:\s*"pair"/);

  const rootOpenAi = readFileSync(
    path.join(rootDir, "agents/openai.yaml"),
    "utf8",
  );
  assert.match(rootOpenAi, /allow_implicit_invocation:\s*false/);
});

void test("MCP integration regressions: read_artifact page data, proposal merge & wake, rejected update atomicity, search dedup, and step check-in nudge", async (t) => {
  const mcp = await connectPairMcp(t, { prefix: "pair-vr1-int-" });

  // create_collection honors round, persists backing artifact and page.data
  const created = await mcp.callToolJson("create_collection", {
    id: "vr1-ses",
    title: "Verify R1 Session",
    providerId: "pair",
    round: 2,
    pages: [
      {
        id: "arch",
        title: "Architecture",
        kind: "html",
        content:
          '<div data-choice-group="g"><button data-choice="a">A</button></div>',
        data: { build: "b-481" },
      },
    ],
    metadata: {
      proposals: [
        {
          id: "w1",
          title: "Metrics",
          delivers: "Counters v1",
          steps: ["Add counters", "Wire dashboard"],
          recommend: "sub-session",
          planItFirst: true,
        },
      ],
    },
  });
  assert.equal(created.round, 2);

  // Batched pair page is readable via read_artifact with data
  const readArt = await mcp.callToolJson("read_artifact", {
    artifactId: "vr1-ses--arch",
  });
  assert.equal(readArt.artifactId, "vr1-ses--arch");
  assert.deepEqual(readArt.data, { build: "b-481" });

  // read_thread omits guidance when threads.length === 0
  const emptyThreads = await mcp.callToolJson("read_thread", {
    targetId: "vr1-ses",
  });
  assert.equal(emptyThreads.guidance, undefined);

  // Proposal Start wakes agent, creates pending feedback, and shows in list_collections
  const startRes = await fetch(
    `${mcp.url}/api/pair/sessions/vr1-ses/proposals/w1/action`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: mcp.url },
      body: JSON.stringify({ action: "here" }),
    },
  );
  assert.equal(startRes.status, 200);
  const hubLog = readFileSync(
    path.join(mcp.stateDir, "hub", "hub.log"),
    "utf8",
  );
  assert.match(hubLog, /Metrics/);

  const fbRes = await mcp.callToolJson("read_feedback", {
    targetId: "vr1-ses",
  });
  assert.equal(fbRes.pendingCount, 1);
  assert.match(String(fbRes.guidance), /started a proposal/);

  // Partial proposal resend preserves reviewer state, steps, recommend, planItFirst
  await mcp.callToolJson("update_collection", {
    collectionId: "vr1-ses",
    metadata: {
      proposals: [{ id: "w1", title: "Metrics", delivers: "Counters v2" }],
    },
  });
  const listed = await mcp.callToolJson("list_collections", {});
  const colSummary = z
    .object({
      collections: z.array(
        z.object({
          id: z.string(),
          collectionId: z.string(),
          metadata: z.object({
            proposals: z.array(
              z.object({
                id: z.string(),
                delivers: z.string(),
                state: z.string(),
                recommend: z.string(),
                planItFirst: z.boolean(),
                steps: z.array(z.object({ status: z.string() })),
              }),
            ),
          }),
        }),
      ),
    })
    .parse(listed)
    .collections.find((c) => c.id === "vr1-ses");
  assert.ok(colSummary);
  assert.equal(colSummary.collectionId, "vr1-ses");
  const prop = colSummary.metadata.proposals[0];
  assert.ok(prop);
  assert.equal(prop.delivers, "Counters v2");
  assert.equal(prop.state, "here");
  assert.equal(prop.recommend, "sub-session");
  assert.equal(prop.planItFirst, true);
  assert.equal(prop.steps[0]?.status, "running");

  mcp.hub.store.createFeedback("vr1-ses", {
    revision: 2,
    intent: "write-plan",
    items: [],
  });
  // Rejected update_collection leaves title and round unchanged (atomic rollback)
  const badPlanUp = await mcp.client.callTool({
    name: "update_collection",
    arguments: {
      collectionId: "vr1-ses",
      title: "Leaked Title",
      round: 3,
      metadata: {
        phase: "plan",
        agreed: { items: [{ title: "Leaked Agreed" }] },
      },
      pages: [
        {
          id: "arch",
          title: "Architecture",
          content:
            '<div data-choice-group="g"><button data-choice="a">A</button></div>',
        },
      ],
    },
  });
  assert.equal(badPlanUp.isError, true);
  const unchanged = mcp.hub.store.getCollection("vr1-ses");
  assert.equal(unchanged?.title, "Verify R1 Session");
  assert.equal(unchanged?.round, 2);

  // search_all has no duplicate artifact:<id>--<pageId> and updates round subtitle on advance
  await mcp.callToolJson("update_collection", {
    collectionId: "vr1-ses",
    round: 3,
    pages: [{ id: "arch", title: "Architecture", content: "<p>Settled</p>" }],
    metadata: { phase: "plan" },
  });
  const SearchHitsSchema = z.object({
    hits: z.array(
      z.object({
        document: z.object({
          id: z.string(),
          subtitle: z.string().optional(),
        }),
      }),
    ),
  });
  const hitIds = new Set(
    SearchHitsSchema.parse(
      await mcp.callToolJson("search_all", { text: "Architecture" }),
    ).hits.map((h) => h.document.id),
  );
  assert.equal(hitIds.has("artifact:vr1-ses--arch"), false);
  assert.equal(hitIds.has("pair:vr1-ses:page:arch"), true);
  const colDoc = SearchHitsSchema.parse(
    await mcp.callToolJson("search_all", { text: "Verify R1 Session" }),
  ).hits.find((h) => h.document.id === "collection:vr1-ses");
  assert.equal(colDoc?.document.subtitle, "round 3");

  // Proposal check-in nudge: all steps done while state is still "here" prompts agent; queued step or state "done" clears it
  const updateCheckin = (
    state: "here" | "done",
    steps: Array<{ id: string; label: string; status: "done" | "queued" }>,
  ) =>
    mcp.callToolJson("update_collection", {
      collectionId: "vr1-ses",
      metadata: {
        proposals: [
          {
            id: "checkin-item",
            title: "Check-in work item",
            delivers: "Verifies step completion check-in guidance.",
            state,
            steps,
          },
        ],
      },
    });
  const doneSteps = [
    { id: "s1", label: "First step", status: "done" as const },
    { id: "s2", label: "Second step", status: "done" as const },
  ];
  assert.match(
    String((await updateCheckin("here", doneSteps)).guidance),
    /Work item "checkin-item" has all 2 steps marked done while its state is still "here"/,
  );
  assert.doesNotMatch(
    String(
      (
        await updateCheckin("here", [
          ...doneSteps,
          { id: "s3", label: "Follow-up step", status: "queued" },
        ])
      ).guidance,
    ),
    /has all .* steps marked done/,
  );
  assert.doesNotMatch(
    String(
      (
        await updateCheckin("done", [
          ...doneSteps,
          { id: "s3", label: "Follow-up step", status: "done" },
        ])
      ).guidance,
    ),
    /has all .* steps marked done/,
  );
});

void test("streaming plan rounds: open Work progress, plugin guidance without generic next, and reply_feedback unfinished guard", async (t) => {
  const mcp = await connectPairMcp(t, { prefix: "pair-w41-stream-" });

  await mcp.callToolJson("create_collection", {
    id: "stream-plan",
    title: "Streaming Plan Session",
    providerId: "pair",
    pages: [{ id: "overview", title: "Overview", content: "<p>Draft</p>" }],
  });

  const batch = mcp.hub.store.createFeedback("stream-plan", {
    revision: 1,
    intent: "write-plan",
    summary: "Write the final plan",
    items: [],
  });

  // read_feedback suppresses generic `next` when plugin guidance is present
  const fb = await mcp.callToolJson("read_feedback", {
    targetId: "stream-plan",
  });
  assert.equal(fb.pendingCount, 1);
  assert.equal(fb.next, undefined);
  assert.ok(typeof fb.guidance === "string" && fb.guidance.length > 0);

  // Open Round 2 in `plan` phase with `started`/`pending` page slots + agreed
  const openedPlan = await mcp.callToolJson("update_collection", {
    collectionId: "stream-plan",
    round: 2,
    metadata: {
      phase: "plan",
      agreed: {
        items: [{ title: "Streaming rounds", detail: "Keep slots live" }],
      },
    },
    pages: [
      { id: "arch", title: "Architecture", status: "started" },
      { id: "rollout", title: "Rollout", status: "pending" },
    ],
  });
  assert.equal(openedPlan.phase, "plan");
  assert.equal(openedPlan.streaming, true);
  assert.match(String(openedPlan.guidance), /planUrl/);
  assert.match(String(openedPlan.guidance), /Agreed/i);

  const workHtml = await (await fetch(`${mcp.url}/s/stream-plan/work`)).text();
  assert.match(
    workHtml,
    /<details[^>]*data-round-progress="active"[^>]*\bopen\b/,
  );

  // reply_feedback(outcome: "updated") is blocked while any page is started/pending
  const blockedReply = await mcp.client.callTool({
    name: "reply_feedback",
    arguments: {
      targetId: "stream-plan",
      batchId: batch.id,
      outcome: "updated",
      text: "Tried closing too early",
    },
  });
  assert.equal(blockedReply.isError, true);
  assert.match(
    JSON.stringify(blockedReply),
    /unpublished page\(s\) in progress/i,
  );

  // Publish both pages -> reply_feedback succeeds and /plan exports cleanly
  await mcp.callToolJson("create_artifact", {
    collectionId: "stream-plan",
    pageId: "arch",
    title: "Architecture",
    content: "<h1>Architecture</h1><p>Settled.</p>",
  });
  await mcp.callToolJson("create_artifact", {
    collectionId: "stream-plan",
    pageId: "rollout",
    title: "Rollout",
    content: "<h1>Rollout</h1><p>Settled.</p>",
  });

  const okReply = await mcp.callToolJson("reply_feedback", {
    targetId: "stream-plan",
    batchId: batch.id,
    outcome: "updated",
    text: "Published both plan pages.",
  });
  assert.ok(typeof okReply.feedback === "object" && okReply.feedback !== null);
  assert.equal(Reflect.get(okReply.feedback, "outcome"), "updated");
  assert.equal((await fetch(`${mcp.url}/s/stream-plan/plan`)).status, 200);
});

void test("uniform active-phase guidance: Round 1 and Round 2 iterate calls receive identical iterate guidance and accurate post-Send round guidance", async (t) => {
  const mcp = await connectPairMcp(t, { prefix: "pair-uniform-guidance-" });

  const created = await mcp.callToolJson("create_collection", {
    id: "uniform-ses",
    title: "Uniform Phase Guidance",
    providerId: "pair",
  });
  assert.match(String(created.guidance), /Share the session URL/i);
  assert.match(
    String(created.guidance),
    /keep prose above each Decision neutral/i,
  );
  assert.match(String(created.guidance), /Do not build\./);

  const r1Plan = await mcp.callToolJson("update_collection", {
    collectionId: "uniform-ses",
    metadata: {
      agreed: { task: { title: "Uniform phase test" }, items: [] },
    },
    pages: [
      { id: "options", title: "Options", kind: "html", status: "started" },
    ],
  });
  assert.match(
    String(r1Plan.guidance),
    /keep prose above each Decision neutral/i,
  );
  assert.match(String(r1Plan.guidance), /40 characters/i);
  assert.match(String(r1Plan.guidance), /Do not build\./);

  await mcp.callToolJson("create_artifact", {
    collectionId: "uniform-ses",
    pageId: "options",
    title: "Options",
    kind: "html",
    content: "<h1>Options</h1><p>Comparing two paths.</p>",
  });

  // Reviewer clicks Send via overlay endpoint -> hub opens Round 2 automatically
  const submitRes = await fetch(
    `${mcp.url}/__pair/api/artifacts/uniform-ses/submissions`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        summary: "Explore option B further",
        intent: "keep-iterating",
      }),
    },
  );
  assert.equal(submitRes.status, 201);
  assert.equal(mcp.server.store.getCollection("uniform-ses")?.round, 2);

  const fbRead = await mcp.callToolJson("read_feedback", {
    targetId: "uniform-ses",
  });
  assert.match(
    String(fbRead.guidance),
    /already opened the next round \(check collection\.round\)/i,
  );
  assert.match(String(fbRead.guidance), /instead of incrementing it again/i);

  // Round 2 update_collection without explicit metadata.phase receives identical iterate guidance
  const r2Plan = await mcp.callToolJson("update_collection", {
    collectionId: "uniform-ses",
    round: 2,
    metadata: {
      agreed: {
        task: { title: "Uniform phase test" },
        items: [{ id: "g1", title: "Explore option B" }],
      },
    },
    pages: [
      { id: "options", title: "Options", kind: "html", status: "started" },
    ],
  });
  assert.equal(r2Plan.guidance, r1Plan.guidance);
});
