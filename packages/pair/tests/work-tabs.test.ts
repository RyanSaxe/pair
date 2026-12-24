import assert from "node:assert/strict";
import test from "node:test";
import type { PairToolHandlers } from "@ryansaxe/pair-mcp";
import { z } from "zod";
import { ReviewerProposalError } from "../src/index.ts";
import {
  extractRailMarkup,
  fetchText,
  makeLiveLease,
  postJson,
  startPairHarness,
} from "./helpers.ts";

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

const makeActiveLease = (cli = "Claude Code") => makeLiveLease(cli);
const startWorkHarness = (t: Parameters<typeof startPairHarness>[0]) =>
  startPairHarness(t, "pair-work-tabs-");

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

void test("Work SSR renders tabs, default Proposed tab, live Round progress above tabs, and Proposed-only rail badge", async (t) => {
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

async function createBasicSession(
  tools: PairToolHandlers,
  id: string,
  proposals?: ReadonlyArray<Record<string, unknown>>,
): Promise<void> {
  await tools.create_collection({
    id,
    title: id,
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
    ...(proposals ? { metadata: { proposals } } : {}),
  });
}

void test("Save for later hides draft from agents, refuses agent overwrite, and supports Delete", async (t) => {
  const h = await startWorkHarness(t);
  await createBasicSession(h.tools, "draft-ses", [
    { id: "agent-prop", title: "Agent idea", delivers: "Agent deliverable" },
  ]);

  const uploaded = await uploadTestImage(h.url, "draft-ses", "mockup.png");
  const saveRes = await postJson(
    `${h.url}/api/pair/sessions/draft-ses/work-items`,
    {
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
    },
  );
  assert.equal(saveRes.status, 201);

  const workHtml = await fetchText(`${h.url}/s/draft-ses/work`);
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
  const toggleRes = await postJson(
    `${h.url}/api/pair/sessions/draft-ses/proposals/my-secret-draft/action`,
    { action: "toggle-plan", planItFirst: false },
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
  await createBasicSession(h.tools, "start-draft-ses");

  const uploaded = await uploadTestImage(h.url, "start-draft-ses", "shot.png");
  const saveRes = await postJson(
    `${h.url}/api/pair/sessions/start-draft-ses/work-items`,
    {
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
    },
  );
  assert.equal(saveRes.status, 201);

  const startRes = await postJson(
    `${h.url}/api/pair/sessions/start-draft-ses/proposals/draft-to-start/action`,
    { action: "here", planItFirst: false },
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
  await createBasicSession(h.tools, "direct-start-ses");

  const directRes = await postJson(
    `${h.url}/api/pair/sessions/direct-start-ses/work-items`,
    {
      id: "direct-agent-work",
      title: "Migrate metrics exporter",
      delivers: "Switch exporter to OTLP.",
      place: "agent",
      planItFirst: true,
      mode: "start",
    },
  );
  assert.equal(directRes.status, 201);

  const html = await fetchText(`${h.url}/s/direct-start-ses/work`);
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
  await createBasicSession(h.tools, "agent-direct-ses");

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
