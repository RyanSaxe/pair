import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { createToolHandlers } from "@ryansaxe/pair-mcp";
import type { PairToolHandlers } from "@ryansaxe/pair-mcp";
import { createPairServer } from "@ryansaxe/pair-server";
import type { PairServerHandle } from "@ryansaxe/pair-server";
import { z } from "zod";
import {
  PairSessionStore,
  ReviewerProposalError,
  countProposedWorkItems,
  createPairPlugin,
  partitionProposalsByTab,
  resolveDefaultWorkTab,
  resolveProposalWorkTab,
} from "../src/index.ts";
import type { PairProposal } from "../src/index.ts";

interface WorkTestHarness {
  readonly sessions: PairSessionStore;
  readonly server: PairServerHandle;
  readonly tools: PairToolHandlers;
  readonly url: string;
}

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
  "base64",
);

const UploadResponseSchema = z.object({
  id: z.string(),
  fileName: z.string(),
  mimeType: z.string(),
  url: z.string(),
});

const ListedProposalsSchema = z.array(
  z.object({
    id: z.string(),
    state: z.string(),
    origin: z.string().optional(),
    startedWords: z.string().optional(),
  }),
);

function makeActiveLease(cli = "Claude Code") {
  const now = new Date();
  return {
    holderId: "agent-work-1",
    cli,
    startedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + 60_000).toISOString(),
  };
}

function makeProposalFixture(
  overrides: Partial<PairProposal> & { readonly id: string },
): PairProposal {
  const now = "2026-12-20T00:00:00.000Z";
  return {
    title: overrides.id,
    delivers: `Delivers ${overrides.id}`,
    steps: [],
    recommend: "here",
    planItFirst: false,
    state: "open",
    origin: "agent",
    savedDraft: false,
    images: [],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

async function startWorkHarness(t: TestContext): Promise<WorkTestHarness> {
  const rootDir = mkdtempSync(path.join(os.tmpdir(), "pair-work-tabs-"));
  const stateDir = path.join(rootDir, "state");
  const configDir = path.join(rootDir, "config");
  const testEnv = { ...process.env, PAIR_WAKE: "off" };
  const sessions = new PairSessionStore({ stateDir });
  const plugin = createPairPlugin({ sessions, configDir, env: testEnv });
  const server = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir,
    configDir,
    env: testEnv,
    heartbeatMs: 0,
    overlayBundle: "window.__pairOverlayLoaded = true;",
    plugins: [plugin],
  });
  plugin.attachServer(server);
  const bound = await server.listen();
  const tools = createToolHandlers({
    hub: server,
    env: testEnv,
    allowDefaultAgentsFallback: false,
  });
  t.after(async () => {
    await server.close();
    rmSync(rootDir, { recursive: true, force: true });
  });
  return { server, sessions, tools, url: bound.url };
}

async function uploadTestImage(url: string, sessionId: string, name: string) {
  const res = await fetch(`${url}/__pair/api/artifacts/${sessionId}/assets`, {
    method: "POST",
    headers: { "Content-Type": "image/png", "X-Filename": name },
    body: PNG_1X1,
  });
  assert.equal(res.status, 201);
  const parsed = UploadResponseSchema.parse(await res.json());
  return {
    url: parsed.url,
    attachment: {
      id: parsed.id,
      name: parsed.fileName,
      mimeType: parsed.mimeType,
    },
  };
}

async function readAgentVisibleProposals(
  tools: PairToolHandlers,
  sessionId: string,
) {
  const listed = await tools.list_collections({});
  const col = listed.collections.find((c) => c.id === sessionId);
  assert.ok(col, `Collection ${sessionId} not found in list_collections`);
  return ListedProposalsSchema.parse(col.metadata?.proposals ?? []);
}

function extractRailMarkup(html: string): string {
  const match = /<aside class="pair-rail"[\s\S]*?<\/aside>/.exec(html);
  assert.ok(match, "Expected .pair-rail aside markup");
  return match[0];
}

void test("Work tab partitioning, default tab selection, and sidebar Proposed badge", async (t) => {
  const running = makeProposalFixture({ id: "p-run", state: "here" });
  const open = makeProposalFixture({ id: "p-open", state: "open" });
  const draft = makeProposalFixture({
    id: "p-draft",
    state: "open",
    origin: "reviewer",
    savedDraft: true,
  });
  const sub = makeProposalFixture({ id: "p-sub", state: "sub" });
  const agent = makeProposalFixture({ id: "p-agent", state: "agent" });
  const done = makeProposalFixture({ id: "p-done", state: "done" });
  const declined = makeProposalFixture({ id: "p-dec", state: "declined" });

  assert.equal(resolveProposalWorkTab(running), "running");
  assert.equal(resolveProposalWorkTab(open), "proposed");
  assert.equal(resolveProposalWorkTab(draft), "proposed");
  assert.equal(resolveProposalWorkTab(sub), "done");
  assert.equal(resolveProposalWorkTab(agent), "done");
  assert.equal(resolveProposalWorkTab(done), "done");
  assert.equal(resolveProposalWorkTab(declined), "done");

  const grouped = partitionProposalsByTab([
    running,
    open,
    draft,
    sub,
    agent,
    done,
    declined,
  ]);
  assert.deepEqual(
    grouped.running.map((p) => p.id),
    ["p-run"],
  );
  assert.deepEqual(
    grouped.proposed.map((p) => p.id),
    ["p-open", "p-draft"],
  );
  assert.deepEqual(
    grouped.done.map((p) => p.id),
    ["p-sub", "p-agent", "p-done", "p-dec"],
  );
  assert.equal(
    countProposedWorkItems([running, open, draft, sub, agent, done, declined]),
    2,
  );

  // Default tab: Proposed if non-empty, else first non-empty (Running -> Done), else Proposed
  assert.equal(resolveDefaultWorkTab([running, open, done]), "proposed");
  assert.equal(resolveDefaultWorkTab([running, done]), "running");
  assert.equal(resolveDefaultWorkTab([sub, declined]), "done");
  assert.equal(resolveDefaultWorkTab([]), "proposed");

  // SSR Work view renders New work item toggle, live Round progress above tabs, and Proposed-only rail badge
  const h = await startWorkHarness(t);
  await h.tools.create_collection({
    id: "tabs-ses",
    title: "Work Tabs",
    providerId: "pair",
    lease: makeActiveLease(),
    pages: [
      { id: "p1", title: "Page 1", status: "started", content: "" },
      { id: "p2", title: "Page 2", status: "pending", content: "" },
    ],
    metadata: {
      proposals: [
        {
          id: "prop-run",
          title: "Active here",
          delivers: "Runs here",
          state: "here",
        },
        {
          id: "prop-open",
          title: "Waiting",
          delivers: "Open proposal",
          state: "open",
        },
        {
          id: "prop-done",
          title: "Finished",
          delivers: "Already done",
          state: "done",
        },
      ],
    },
  });

  const html = await (await fetch(`${h.url}/s/tabs-ses/work`)).text();
  assert.match(
    html,
    /data-work-new-toggle="1"[^>]*>(?:<svg[\s\S]*?<\/svg>)?<span>New work item<\/span><\/button>/,
  );
  assert.match(html, /data-work-active-tab="proposed"/);
  assert.match(html, /data-work-tab-count="running">\(1\)<\/span>/);
  assert.match(html, /data-work-tab-count="proposed">\(1\)<\/span>/);
  assert.match(html, /data-work-tab-count="done">\(1\)<\/span>/);

  const progressIdx = html.indexOf("pair-round-progress");
  const tabsIdx = html.indexOf("pair-work-tabs-wrap");
  assert.ok(progressIdx > 0 && tabsIdx > progressIdx);

  const rail = extractRailMarkup(html);
  assert.match(rail, /data-work-proposed-count="1"[^>]*>1<\/span>/);
});

void test("Save for later hides draft from agents, refuses agent overwrite, and supports Delete", async (t) => {
  const h = await startWorkHarness(t);
  await h.tools.create_collection({
    id: "draft-ses",
    title: "Draft Privacy",
    providerId: "pair",
    lease: makeActiveLease(),
    pages: [
      {
        id: "overview",
        title: "Overview",
        status: "published",
        content: "<p>Ok</p>",
      },
    ],
    metadata: {
      proposals: [
        {
          id: "agent-prop",
          title: "Agent idea",
          delivers: "Agent deliverable",
        },
      ],
    },
  });

  const uploaded = await uploadTestImage(h.url, "draft-ses", "mockup.png");
  const saveRes = await fetch(
    `${h.url}/api/pair/sessions/draft-ses/work-items`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "my-secret-draft",
        title: "Refactor billing retries",
        delivers: "Backoff with jitter and idempotency keys.",
        place: "sub",
        planItFirst: true,
        mode: "save",
        images: [
          {
            id: uploaded.attachment.id,
            name: uploaded.attachment.name,
            mimeType: uploaded.attachment.mimeType,
            url: uploaded.url,
          },
        ],
      }),
    },
  );
  assert.equal(saveRes.status, 201);

  const workHtml = await (await fetch(`${h.url}/s/draft-ses/work`)).text();
  assert.match(
    workHtml,
    /data-proposal="my-secret-draft"[^>]*data-saved-draft="1"/,
  );
  assert.match(workHtml, /data-proposal-delete="1">Delete<\/button>/);
  assert.match(workHtml, new RegExp(uploaded.url.replaceAll("/", "\\/")));
  assert.match(extractRailMarkup(workHtml), /data-work-proposed-count="2"/);

  // Strictly hidden from agents in list_collections metadata.proposals & search docs
  assert.deepEqual(
    (await readAgentVisibleProposals(h.tools, "draft-ses")).map((p) => p.id),
    ["agent-prop"],
  );
  const searchDocs = h.sessions.buildAllSearchDocuments();
  assert.equal(
    searchDocs.some((doc) => doc.body.includes("Refactor billing retries")),
    false,
  );
  assert.equal(h.server.store.listFeedback("draft-ses").length, 0);

  // Toggling Plan first on saved draft keeps it hidden from agents
  const toggleRes = await fetch(
    `${h.url}/api/pair/sessions/draft-ses/proposals/my-secret-draft/action`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "toggle-plan", planItFirst: false }),
    },
  );
  assert.equal(toggleRes.status, 200);
  assert.deepEqual(
    (await readAgentVisibleProposals(h.tools, "draft-ses")).map((p) => p.id),
    ["agent-prop"],
  );

  // Agent attempting to overwrite or decline the reviewer's saved draft is refused
  await assert.rejects(async () => {
    await h.tools.update_collection({
      collectionId: "draft-ses",
      metadata: {
        proposals: [
          {
            id: "my-secret-draft",
            title: "Overwritten by agent",
            delivers: "Tampered",
            state: "declined",
          },
        ],
      },
    });
  }, ReviewerProposalError);
  const preserved = h.sessions
    .getSession("draft-ses")
    ?.proposals.find((p) => p.id === "my-secret-draft");
  assert.equal(preserved?.title, "Refactor billing retries");
  assert.equal(preserved?.state, "open");
  assert.equal(preserved?.savedDraft, true);

  // Agent proposal cannot be deleted via work-items DELETE (409)
  const badDel = await fetch(
    `${h.url}/api/pair/sessions/draft-ses/work-items/agent-prop`,
    { method: "DELETE" },
  );
  assert.equal(badDel.status, 409);

  // Deleting the saved draft succeeds and drops Proposed count back to 1
  const delRes = await fetch(
    `${h.url}/api/pair/sessions/draft-ses/work-items/my-secret-draft`,
    { method: "DELETE" },
  );
  assert.equal(delRes.status, 200);
  const afterDelHtml = await (await fetch(`${h.url}/s/draft-ses/work`)).text();
  assert.equal(afterDelHtml.includes("my-secret-draft"), false);
  assert.match(extractRailMarkup(afterDelHtml), /data-work-proposed-count="1"/);
});

void test("Starting a saved draft exposes it to agents, creates wake feedback with image, and protects reviewer text", async (t) => {
  const h = await startWorkHarness(t);
  await h.tools.create_collection({
    id: "start-draft-ses",
    title: "Start Saved Draft",
    providerId: "pair",
    lease: makeActiveLease(),
    pages: [
      {
        id: "overview",
        title: "Overview",
        status: "published",
        content: "<p>Ok</p>",
      },
    ],
  });

  const uploaded = await uploadTestImage(h.url, "start-draft-ses", "shot.png");
  const saveRes = await fetch(
    `${h.url}/api/pair/sessions/start-draft-ses/work-items`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "draft-to-start",
        title: "Fix sticky header",
        delivers: "Keep header pinned without horizontal overflow.",
        place: "here",
        planItFirst: false,
        mode: "save",
        images: [
          {
            id: uploaded.attachment.id,
            name: uploaded.attachment.name,
            mimeType: uploaded.attachment.mimeType,
            url: uploaded.url,
          },
        ],
      }),
    },
  );
  assert.equal(saveRes.status, 201);

  const startRes = await fetch(
    `${h.url}/api/pair/sessions/start-draft-ses/proposals/draft-to-start/action`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "here", planItFirst: false }),
    },
  );
  assert.equal(startRes.status, 200);

  const visibleProps = await readAgentVisibleProposals(
    h.tools,
    "start-draft-ses",
  );
  assert.deepEqual(visibleProps, [
    {
      id: "draft-to-start",
      state: "here",
      origin: "reviewer",
      startedWords: "Keep header pinned without horizontal overflow.",
    },
  ]);

  const [batch] = h.server.store.listFeedback("start-draft-ses");
  assert.ok(batch);
  assert.equal(batch.intent, "start-proposal");
  assert.match(
    batch.summary ?? "",
    /Keep header pinned without horizontal overflow\./,
  );
  assert.equal(batch.items[0]?.value, "start-here");
  assert.equal(batch.attachments.length, 1);
  assert.equal(batch.attachments[0]?.id, uploaded.attachment.id);

  // Agent cannot revise or decline a started reviewer card, but can update steps and mark done
  await assert.rejects(async () => {
    await h.tools.update_collection({
      collectionId: "start-draft-ses",
      metadata: {
        proposals: [
          {
            id: "draft-to-start",
            title: "Renamed by agent",
            delivers: "Keep header pinned without horizontal overflow.",
          },
        ],
      },
    });
  }, ReviewerProposalError);

  await h.tools.update_collection({
    collectionId: "start-draft-ses",
    metadata: {
      proposals: [
        {
          id: "draft-to-start",
          title: "Fix sticky header",
          delivers: "Keep header pinned without horizontal overflow.",
          state: "done",
          steps: [{ label: "Fix CSS", status: "done" }],
        },
      ],
    },
  });
  const doneProp = h.sessions
    .getSession("start-draft-ses")
    ?.proposals.find((p) => p.id === "draft-to-start");
  assert.equal(doneProp?.state, "done");
  assert.equal(doneProp?.origin, "reviewer");
});

void test("Direct New work item Start wakes agent and lands in its target tab", async (t) => {
  const h = await startWorkHarness(t);
  await h.tools.create_collection({
    id: "direct-start-ses",
    title: "Direct Start",
    providerId: "pair",
    lease: makeActiveLease(),
    pages: [
      {
        id: "overview",
        title: "Overview",
        status: "published",
        content: "<p>Ok</p>",
      },
    ],
  });

  const directRes = await fetch(
    `${h.url}/api/pair/sessions/direct-start-ses/work-items`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "direct-agent-work",
        title: "Migrate metrics exporter",
        delivers: "Switch exporter to OTLP.",
        place: "agent",
        planItFirst: true,
        mode: "start",
      }),
    },
  );
  assert.equal(directRes.status, 201);

  const html = await (await fetch(`${h.url}/s/direct-start-ses/work`)).text();
  assert.match(html, /data-work-active-tab="done"/);
  assert.match(
    html,
    /data-proposal="direct-agent-work" data-proposal-state="agent" data-work-tab="done"/,
  );
  assert.equal(
    (await readAgentVisibleProposals(h.tools, "direct-start-ses"))[0]?.id,
    "direct-agent-work",
  );

  const [batch] = h.server.store.listFeedback("direct-start-ses");
  assert.ok(batch);
  assert.equal(batch.intent, "start-proposal");
  assert.equal(batch.items[0]?.value, "start-new-agent");
  assert.match(
    batch.summary ?? "",
    /\[plan first\].*Switch exporter to OTLP\./,
  );
});

void test("Direct agent-started cards land in Running (here) and Done (sub, agent)", async (t) => {
  const h = await startWorkHarness(t);
  await h.tools.create_collection({
    id: "agent-direct-ses",
    title: "Agent Direct Start",
    providerId: "pair",
    lease: makeActiveLease(),
    pages: [
      {
        id: "overview",
        title: "Overview",
        status: "published",
        content: "<p>Ok</p>",
      },
    ],
  });

  await h.tools.update_collection({
    collectionId: "agent-direct-ses",
    metadata: {
      proposals: [
        {
          id: "run-here",
          title: "Run directly here",
          delivers: "Runs in this session.",
          state: "here",
          steps: [{ label: "Edit module", status: "running" }],
        },
        {
          id: "run-sub",
          title: "Run in sub-session",
          delivers: "Runs in a child session.",
          state: "sub",
        },
        {
          id: "run-agent",
          title: "Run in new agent",
          delivers: "Runs in a fresh agent.",
          state: "agent",
        },
      ],
    },
  });

  const html = await (await fetch(`${h.url}/s/agent-direct-ses/work`)).text();
  assert.match(html, /data-work-active-tab="running"/);
  assert.match(html, /data-work-tab-count="running">\(1\)<\/span>/);
  assert.match(html, /data-work-tab-count="proposed">\(0\)<\/span>/);
  assert.match(html, /data-work-tab-count="done">\(2\)<\/span>/);
  assert.match(
    html,
    /data-proposal="run-here" data-proposal-state="here" data-work-tab="running"/,
  );
  assert.match(
    html,
    /data-proposal="run-sub" data-proposal-state="sub" data-work-tab="done"/,
  );
  assert.match(
    html,
    /data-proposal="run-agent" data-proposal-state="agent" data-work-tab="done"/,
  );
  assert.equal(
    extractRailMarkup(html).includes("data-work-proposed-count"),
    false,
  );
});
