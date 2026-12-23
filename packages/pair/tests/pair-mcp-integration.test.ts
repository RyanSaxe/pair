import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createPairMcpServer } from "@ryansaxe/pair-mcp";
import { createPairServer } from "@ryansaxe/pair-server";
import { z } from "zod";
import { PlanBundleSchema, createPairAppPlugin } from "../src/index.ts";

function parseToolJson(
  callResult: Awaited<ReturnType<Client["callTool"]>>,
): Record<string, unknown> {
  assert.notEqual(callResult.isError, true, JSON.stringify(callResult.content));
  const blocks = z
    .array(z.object({ type: z.string(), text: z.string().optional() }))
    .parse(callResult.content);
  const firstText = blocks.find((b) => b.type === "text")?.text;
  assert.ok(firstText, "Expected JSON text content block");
  return z.record(z.unknown()).parse(JSON.parse(firstText));
}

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
  const rootDir = mkdtempSync(path.join(os.tmpdir(), "pair-on-mcp-"));
  const stateDir = path.join(rootDir, "state");
  const configDir = path.join(rootDir, "config");
  const momentsDir = path.join(configDir, "moments");
  mkdirSync(momentsDir, { recursive: true });
  writeFileSync(
    path.join(momentsDir, "read-feedback.md"),
    "CUSTOM MOMENT: Always verify phone layout at 375px.",
    "utf8",
  );

  // Load via createPairAppPlugin factory — zero manual attachServer() call!
  const plugin = createPairAppPlugin({
    stateDir,
    configDir,
    env: { ...process.env, PAIR_WAKE: "off" },
  });
  const server = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir,
    configDir,
    heartbeatMs: 0,
    overlayBundle: "window.__pairOverlayLoaded = true;",
    plugins: [plugin],
    loadSettingsPlugins: false,
  });
  const bound = await server.listen();
  const mcpServer = createPairMcpServer({ hub: server });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await mcpServer.connect(serverTransport);
  const client = new Client({ name: "pair-mcp-test", version: "1.0.0" });
  await client.connect(clientTransport);

  t.after(async () => {
    await client.close();
    await mcpServer.close();
    await server.close();
    rmSync(rootDir, { recursive: true, force: true });
  });

  // 1. Standalone artifact gets ZERO guidance (complete isolation!)
  const standalone = parseToolJson(
    await client.callTool({
      name: "create_artifact",
      arguments: {
        id: "standalone-chart",
        title: "Standalone Chart",
        kind: "html",
        content: "<p>Chart</p>",
      },
    }),
  );
  assert.equal(standalone.guidance, undefined);

  // 2. create_collection({ providerId: "pair" }) starts a live pair session
  const created = parseToolJson(
    await client.callTool({
      name: "create_collection",
      arguments: {
        id: "rearch-ses",
        title: "Rearchitecture",
        providerId: "pair",
      },
    }),
  );
  assert.equal(created.collectionId, "rearch-ses");
  assert.equal(created.providerId, "pair");
  assert.equal(created.href, "/s/rearch-ses/agreed");
  assert.equal(typeof created.guidance, "string");
  assert.match(String(created.guidance), /update_collection/);
  assertNamedGuidesExist(created.guidance);

  const agreedRes = await fetch(`${bound.url}/s/rearch-ses/agreed`);
  assert.equal(agreedRes.status, 200);
  assert.match(await agreedRes.text(), /Rearchitecture/);

  // 3. create_artifact({ collectionId, pageId, kind: "tsx" }) compiles through server.tsxCompiler
  const brokenCall = await client.callTool({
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

  const openPlanTsx = [
    'import { Page, Decision } from "@/ui";',
    "export default function ArchPage() {",
    '  return <Page title="Arch"><Decision id="loader" label="Loader" options={[{ value: "fail-fast", label: "Fail fast" }]} /></Page>;',
    "}",
  ].join("\n");

  const pageCreated = parseToolJson(
    await client.callTool({
      name: "create_artifact",
      arguments: {
        collectionId: "rearch-ses",
        pageId: "arch",
        title: "Architecture",
        kind: "tsx",
        content: openPlanTsx,
      },
    }),
  );
  assert.equal(pageCreated.collectionId, "rearch-ses");
  assert.equal(pageCreated.pageId, "arch");
  assert.equal(pageCreated.href, "/s/rearch-ses/p/arch");
  assert.equal(typeof pageCreated.guidance, "string");

  // Module compiles & serves through server.tsxCompiler
  const modRes = await fetch(`${bound.url}/s/rearch-ses/p/arch/module.js`);
  assert.equal(modRes.status, 200);
  assert.match(await modRes.text(), /from\s*["']@\/ui["']/);

  // 4. Reviewer feedback -> read_feedback injects Agreed-first + writing rules + custom moment file!
  server.store.createFeedback("rearch-ses", {
    revision: 1,
    summary: "Pick fail-fast loader",
    items: [
      { id: "d1", kind: "decision", label: "Loader", value: "fail-fast" },
    ],
  });
  const fbRead = parseToolJson(
    await client.callTool({
      name: "read_feedback",
      arguments: { targetId: "rearch-ses" },
    }),
  );
  assert.equal(fbRead.pendingCount, 1);
  assert.match(
    String(fbRead.guidance),
    /call update_collection with round set one higher/i,
  );
  assert.match(
    String(fbRead.guidance),
    /Publish each page with create_artifact as soon as it is ready/i,
  );
  assert.match(String(fbRead.guidance), /em dashes/i);
  assert.match(
    String(fbRead.guidance),
    /CUSTOM MOMENT: Always verify phone layout at 375px\./,
  );
  assert.doesNotMatch(String(fbRead.guidance), /approved the build/);

  // Each send intent adds its own next step, until its batch is closed
  const sendIntent = async (intent: string): Promise<string> => {
    const batch = server.store.createFeedback("rearch-ses", {
      revision: 1,
      intent,
      items: [],
    });
    assert.ok(batch);
    const read = parseToolJson(
      await client.callTool({
        name: "read_feedback",
        arguments: { targetId: "rearch-ses" },
      }),
    );
    await client.callTool({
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

  // 5. read_thread injects answer concisely + metadata.proposals reminder
  const thread = server.store.createThread("rearch-ses", {
    revision: 1,
    anchor: { type: "page" },
    author: "reviewer",
    text: "Should we also add plugin CLI commands?",
  });
  const thRead = parseToolJson(
    await client.callTool({
      name: "read_thread",
      arguments: { targetId: "rearch-ses", threadId: thread.id },
    }),
  );
  assert.match(String(thRead.guidance), /metadata\.proposals/);
  assertNamedGuidesExist(thRead.guidance);

  // 6. Unknown keys on metadata.agreed fail loudly instead of silently dropping
  const badAgreed = await client.callTool({
    name: "update_collection",
    arguments: {
      collectionId: "rearch-ses",
      metadata: {
        agreed: { html: "<p>wrong shape</p>" },
      },
    },
  });
  assert.equal(badAgreed.isError, true);

  // 7. update_collection updates Agreed and upserts Work proposals + returns publish/set_status guidance
  const agreedUp = parseToolJson(
    await client.callTool({
      name: "update_collection",
      arguments: {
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
      },
    }),
  );
  assert.match(String(agreedUp.guidance), /set_status/);
  assertNamedGuidesExist(agreedUp.guidance);
  const workHtml = await (await fetch(`${bound.url}/s/rearch-ses/work`)).text();
  assert.match(workHtml, /Add plugin CLI subcommands/);

  // 7. Entering phase: "plan" fails while open Decision remains
  const refusedPlan = await client.callTool({
    name: "update_collection",
    arguments: {
      collectionId: "rearch-ses",
      metadata: { phase: "plan" },
    },
  });
  assert.equal(refusedPlan.isError, true);
  assert.match(JSON.stringify(refusedPlan.content), /open decision/i);

  // 8. update_artifact settles the page -> entering phase: "plan" succeeds with planBundle, handoffPrompt, and /s/:id/plan URL!
  const settledTsx = [
    'import { Page } from "@/ui";',
    "export default function ArchPage() {",
    '  return <Page title="Arch"><p>Fail-fast plugin loader settled.</p></Page>;',
    "}",
  ].join("\n");
  await client.callTool({
    name: "update_artifact",
    arguments: {
      id: String(pageCreated.id),
      content: settledTsx,
    },
  });

  const planRes = parseToolJson(
    await client.callTool({
      name: "update_collection",
      arguments: {
        collectionId: "rearch-ses",
        metadata: { phase: "plan" },
      },
    }),
  );
  const bundle = PlanBundleSchema.parse(planRes.planBundle);
  assert.equal(bundle.openDecisionCount, 0);
  assert.match(
    String(planRes.handoffPrompt),
    /Fail-fast plugin loader settled/,
  );
  assert.equal(planRes.planUrl, `${bound.url}/s/rearch-ses/plan`);

  const planPageRes = await fetch(`${bound.url}/s/rearch-ses/plan`);
  assert.equal(planPageRes.status, 200);
  assert.match(await planPageRes.text(), /Handoff Prompt/);

  // 9. Entering phase: "build" injects inline build-review proof-of-work checklist
  const buildRes = parseToolJson(
    await client.callTool({
      name: "update_collection",
      arguments: {
        collectionId: "rearch-ses",
        metadata: { phase: "build" },
      },
    }),
  );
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

void test("B02 + B03 + B05 + B06 + B10 + B11 + B13 + B16: pair plugin end-to-end fixes", async (t) => {
  const rootDir = mkdtempSync(path.join(os.tmpdir(), "pair-vr1-int-"));
  const stateDir = path.join(rootDir, "state");
  const configDir = path.join(rootDir, "config");
  const env: NodeJS.ProcessEnv = { PAIR_WAKE: "off" };

  const pairPlugin = createPairAppPlugin({ stateDir, configDir, env });
  const hub = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir,
    configDir,
    env,
    heartbeatMs: 0,
    plugins: [pairPlugin],
    loadSettingsPlugins: false,
  });
  const bound = await hub.listen();
  const mcpServer = createPairMcpServer({ hub, baseUrl: bound.url, env });
  const client = new Client({ name: "vr1-client", version: "1.0.0" });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await mcpServer.connect(serverTransport);
  await client.connect(clientTransport);
  t.after(async () => {
    await client.close();
    await mcpServer.close();
    await hub.close();
    rmSync(rootDir, { recursive: true, force: true });
  });

  // B13: create_collection rejects plan phase when open decision exists
  const badPlanCreate = await client.callTool({
    name: "create_collection",
    arguments: {
      id: "bad-plan",
      title: "Bad Plan",
      providerId: "pair",
      metadata: { phase: "plan" },
      pages: [
        {
          id: "p1",
          title: "Open",
          content:
            '<div data-choice-group="g"><button data-choice="a">A</button></div>',
        },
      ],
    },
  });
  assert.equal(badPlanCreate.isError, true);
  assert.equal(hub.store.getCollection("bad-plan"), null);

  // B05 + B11 + B13: create_collection honors round, persists backing artifact and page.data
  const created = parseToolJson(
    await client.callTool({
      name: "create_collection",
      arguments: {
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
      },
    }),
  );
  assert.equal(created.round, 2);

  // B05 + B11: batched pair page is readable via read_artifact with data
  const readArt = parseToolJson(
    await client.callTool({
      name: "read_artifact",
      arguments: { artifactId: "vr1-ses--arch" },
    }),
  );
  assert.equal(readArt.artifactId, "vr1-ses--arch");
  assert.deepEqual(readArt.data, { build: "b-481" });

  // B16: read_thread omits guidance when threads.length === 0
  const emptyThreads = parseToolJson(
    await client.callTool({
      name: "read_thread",
      arguments: { targetId: "vr1-ses" },
    }),
  );
  assert.equal(emptyThreads.guidance, undefined);

  // B02 + B03: proposal Start wakes agent, creates pending feedback, and shows in list_collections
  const startRes = await fetch(
    `${bound.url}/api/pair/sessions/vr1-ses/proposals/w1/action`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: bound.url },
      body: JSON.stringify({ action: "here" }),
    },
  );
  assert.equal(startRes.status, 200);
  const hubLog = readFileSync(path.join(stateDir, "hub", "hub.log"), "utf8");
  assert.match(hubLog, /Metrics/);

  const fbRes = parseToolJson(
    await client.callTool({
      name: "read_feedback",
      arguments: { targetId: "vr1-ses" },
    }),
  );
  assert.equal(fbRes.pendingCount, 1);
  assert.match(String(fbRes.guidance), /started a proposal/);

  // B06: partial proposal resend preserves reviewer state, steps, recommend, planItFirst
  await client.callTool({
    name: "update_collection",
    arguments: {
      collectionId: "vr1-ses",
      metadata: {
        proposals: [{ id: "w1", title: "Metrics", delivers: "Counters v2" }],
      },
    },
  });
  const listed = parseToolJson(
    await client.callTool({ name: "list_collections", arguments: {} }),
  );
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

  // B13: rejected update_collection leaves title, Agreed, round unchanged
  const badPlanUp = await client.callTool({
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
  const unchanged = hub.store.getCollection("vr1-ses");
  assert.equal(unchanged?.title, "Verify R1 Session");
  assert.equal(unchanged?.round, 2);

  // B10: search_all has no duplicate artifact:<id>--<pageId> and updates round on advance
  await client.callTool({
    name: "update_collection",
    arguments: {
      collectionId: "vr1-ses",
      round: 3,
      pages: [{ id: "arch", title: "Architecture", content: "<p>Settled</p>" }],
      metadata: { phase: "plan" },
    },
  });
  const searchRes = parseToolJson(
    await client.callTool({
      name: "search_all",
      arguments: { text: "Architecture" },
    }),
  );
  const hitIds = new Set(
    z
      .object({
        hits: z.array(z.object({ document: z.object({ id: z.string() }) })),
      })
      .parse(searchRes)
      .hits.map((h) => h.document.id),
  );
  assert.equal(hitIds.has("artifact:vr1-ses--arch"), false);
  assert.equal(hitIds.has("pair:vr1-ses:page:arch"), true);
  const colSearch = parseToolJson(
    await client.callTool({
      name: "search_all",
      arguments: { text: "Verify R1 Session" },
    }),
  );
  const colDoc = z
    .object({
      hits: z.array(
        z.object({
          document: z.object({
            id: z.string(),
            subtitle: z.string().optional(),
          }),
        }),
      ),
    })
    .parse(colSearch)
    .hits.find((h) => h.document.id === "collection:vr1-ses");
  assert.equal(colDoc?.document.subtitle, "round 3");

  // B13: adding a page with open decision to a plan-phase session is rejected
  const openIntoPlan = await client.callTool({
    name: "create_artifact",
    arguments: {
      collectionId: "vr1-ses",
      pageId: "extra",
      title: "Extra",
      content:
        '<div data-choice-group="x"><button data-choice="y">Y</button></div>',
    },
  });
  assert.equal(openIntoPlan.isError, true);

  // Proposal check-in nudge: all steps done while state is still "here" prompts agent
  const allStepsDone = parseToolJson(
    await client.callTool({
      name: "update_collection",
      arguments: {
        collectionId: "vr1-ses",
        metadata: {
          proposals: [
            {
              id: "checkin-item",
              title: "Check-in work item",
              delivers: "Verifies step completion check-in guidance.",
              state: "here",
              steps: [
                { id: "s1", label: "First step", status: "done" },
                { id: "s2", label: "Second step", status: "done" },
              ],
            },
          ],
        },
      },
    }),
  );
  assert.match(
    String(allStepsDone.guidance),
    /Work item "checkin-item" has all 2 steps marked done while its state is still "here"/,
  );

  // Adding a new queued step or flipping state to "done" clears the nudge
  const addedStep = parseToolJson(
    await client.callTool({
      name: "update_collection",
      arguments: {
        collectionId: "vr1-ses",
        metadata: {
          proposals: [
            {
              id: "checkin-item",
              title: "Check-in work item",
              delivers: "Verifies step completion check-in guidance.",
              state: "here",
              steps: [
                { id: "s1", label: "First step", status: "done" },
                { id: "s2", label: "Second step", status: "done" },
                { id: "s3", label: "Follow-up step", status: "queued" },
              ],
            },
          ],
        },
      },
    }),
  );
  assert.doesNotMatch(
    String(addedStep.guidance),
    /has all .* steps marked done/,
  );

  const markedDone = parseToolJson(
    await client.callTool({
      name: "update_collection",
      arguments: {
        collectionId: "vr1-ses",
        metadata: {
          proposals: [
            {
              id: "checkin-item",
              title: "Check-in work item",
              delivers: "Verifies step completion check-in guidance.",
              state: "done",
              steps: [
                { id: "s1", label: "First step", status: "done" },
                { id: "s2", label: "Second step", status: "done" },
                { id: "s3", label: "Follow-up step", status: "done" },
              ],
            },
          ],
        },
      },
    }),
  );
  assert.doesNotMatch(
    String(markedDone.guidance),
    /has all .* steps marked done/,
  );
});

void test("streaming plan rounds: open Work progress, plugin guidance without generic next, multi-moment guidance, and reply_feedback unfinished guard", async (t) => {
  const rootDir = mkdtempSync(path.join(os.tmpdir(), "pair-w41-stream-"));
  const stateDir = path.join(rootDir, "state");
  const configDir = path.join(rootDir, "config");
  const env: NodeJS.ProcessEnv = { PAIR_WAKE: "off" };

  const pairPlugin = createPairAppPlugin({ stateDir, configDir, env });
  const hub = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir,
    configDir,
    env,
    heartbeatMs: 0,
    plugins: [pairPlugin],
    loadSettingsPlugins: false,
  });
  const bound = await hub.listen();
  const mcpServer = createPairMcpServer({ hub, baseUrl: bound.url, env });
  const client = new Client({ name: "w41-client", version: "1.0.0" });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await mcpServer.connect(serverTransport);
  await client.connect(clientTransport);
  t.after(async () => {
    await client.close();
    await mcpServer.close();
    await hub.close();
    rmSync(rootDir, { recursive: true, force: true });
  });

  await client.callTool({
    name: "create_collection",
    arguments: {
      id: "stream-plan",
      title: "Streaming Plan Session",
      providerId: "pair",
      pages: [{ id: "overview", title: "Overview", content: "<p>Draft</p>" }],
    },
  });

  // Reviewer submits feedback so Round 2 can open
  const batch = hub.store.createFeedback("stream-plan", {
    revision: 1,
    intent: "write-plan",
    summary: "Write the final plan",
    items: [],
  });

  // 2. read_feedback suppresses generic `next` when plugin guidance is present
  const fb = parseToolJson(
    await client.callTool({
      name: "read_feedback",
      arguments: { targetId: "stream-plan" },
    }),
  );
  assert.equal(fb.pendingCount, 1);
  assert.equal(fb.next, undefined);
  assert.ok(typeof fb.guidance === "string" && fb.guidance.length > 0);

  // 3 + 4. Open Round 2 in `plan` phase with `started`/`pending` page slots + agreed
  const openedPlan = parseToolJson(
    await client.callTool({
      name: "update_collection",
      arguments: {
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
      },
    }),
  );
  assert.equal(openedPlan.phase, "plan");
  assert.equal(openedPlan.streaming, true);
  assert.match(String(openedPlan.guidance), /planUrl/);
  assert.match(String(openedPlan.guidance), /Agreed/i);

  // 1. Active Work progress card renders `<details ... open>` while pages are in progress
  const workHtml = await (
    await fetch(`${bound.url}/s/stream-plan/work`)
  ).text();
  assert.match(
    workHtml,
    /<details[^>]*data-round-progress="active"[^>]*\bopen\b/,
  );

  // 5. reply_feedback(outcome: "updated") is blocked while any page is started/pending
  const blockedReply = await client.callTool({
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
  await client.callTool({
    name: "create_artifact",
    arguments: {
      collectionId: "stream-plan",
      pageId: "arch",
      title: "Architecture",
      content: "<h1>Architecture</h1><p>Settled.</p>",
    },
  });
  await client.callTool({
    name: "create_artifact",
    arguments: {
      collectionId: "stream-plan",
      pageId: "rollout",
      title: "Rollout",
      content: "<h1>Rollout</h1><p>Settled.</p>",
    },
  });

  const okReply = parseToolJson(
    await client.callTool({
      name: "reply_feedback",
      arguments: {
        targetId: "stream-plan",
        batchId: batch.id,
        outcome: "updated",
        text: "Published both plan pages.",
      },
    }),
  );
  assert.ok(typeof okReply.feedback === "object" && okReply.feedback !== null);
  assert.equal(Reflect.get(okReply.feedback, "outcome"), "updated");

  const planRes = await fetch(`${bound.url}/s/stream-plan/plan`);
  assert.equal(planRes.status, 200);
});
