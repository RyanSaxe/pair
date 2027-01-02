import assert from "node:assert/strict";
import test from "node:test";
import type { PairToolHandlers } from "@ryansaxe/pair-mcp";
import { z } from "zod";
import { ReviewerProposalError } from "../src/index.ts";
import { resolveWorkCardStatus } from "../src/shared/work-copy.ts";
import {
  extractRailMarkup,
  fetchText,
  makeLiveLease,
  postJson,
  pressSend,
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

void test("Work SSR renders tabs, default Proposed tab, live Round progress inside Activity tab, and Proposed-only rail badge", async (t) => {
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
    /data-work-new-toggle="1"[^>]*>(?:<svg[\s\S]*?<\/svg>)?<span>New item<\/span><\/button>/,
  );
  assert.match(html, /data-work-active-tab="proposed"/);
  assert.match(
    html,
    /data-work-tab-btn="running"><span>Active<\/span><span class="pair-work-count" data-work-tab-count="running">\(1\)<\/span>/,
  );
  assert.doesNotMatch(
    html,
    /data-work-tab-btn="running"><span>Running<\/span>/,
  );
  assert.match(html, /data-work-tab-count="proposed">\(1\)<\/span>/);
  assert.match(html, /data-work-tab-count="done">\(1\)<\/span>/);

  const progressIdx = html.indexOf("pair-round-progress");
  const tabsIdx = html.indexOf("pair-work-tabs-wrap");
  assert.ok(tabsIdx > 0 && progressIdx > tabsIdx);
  assert.match(html, /data-work-tab-btn="activity"/);
  assert.match(html, /data-work-tab-count="activity">\(2\)<\/span>/);
  assert.match(html, /data-work-activity-panel="1"[^>]*hidden/);

  const rail = extractRailMarkup(html);
  assert.match(rail, /data-work-proposed-count="1"[^>]*>1<\/span>/);

  // Agreed preparing banner for an empty next round links directly to Work's Activity tab
  pressSend(h, "tabs-ses");
  await h.tools.update_collection({
    collectionId: "tabs-ses",
    round: 2,
    pages: [],
  });
  const agreedHtml = await fetchText(`${h.url}/s/tabs-ses/agreed`);
  assert.match(
    agreedHtml,
    /data-agreed-preparing="1"[^>]*href="\/s\/tabs-ses\/work#tab=activity"/,
  );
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
  assert.match(
    workHtml,
    /pair-card-head[\s\S]*Refactor billing retries[\s\S]*pair-draft-pill">Draft<\/span>/,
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

void test("Direct agent-started cards land in Active (here, sub) and Done (agent)", async (t) => {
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
  assert.match(html, /data-work-tab-count="running">\(2\)<\/span>/);
  assert.match(html, /data-work-tab-count="proposed">\(0\)<\/span>/);
  assert.match(html, /data-work-tab-count="done">\(1\)<\/span>/);
  assert.match(
    html,
    /data-proposal="run-here" data-proposal-state="here" data-work-tab="running"/,
  );
  assert.match(
    html,
    /data-proposal="run-sub" data-proposal-state="sub" data-work-tab="running"/,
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

void test("Active work cards reflect honest plan-approval, idle, and live work:<id> run status over HTTP", async (t) => {
  const h = await startWorkHarness(t);
  await h.tools.create_collection({
    id: "honest-work-ses",
    title: "Honest Work Status",
    providerId: "pair",
    lease: makeActiveLease(),
    pages: [
      {
        id: "overview",
        title: "Overview",
        status: "published",
        content: "<p>Plan overview</p>",
      },
    ],
    metadata: {
      phase: "plan",
      proposals: [
        {
          id: "plan-item",
          title: "Plan-first migration",
          delivers: "Write plan before touching storage.",
          state: "here",
          planItFirst: true,
        },
        {
          id: "idle-item",
          title: "Queued cleanup",
          delivers: "Remove stale fixtures.",
          state: "here",
          planItFirst: false,
        },
      ],
    },
  });

  // With zero live runs: planItFirst in phase "plan" shows Awaiting plan approval, plain here shows Idle (never Running)
  const initialHtml = await fetchText(`${h.url}/s/honest-work-ses/work`);
  assert.match(initialHtml, /data-work-tab-btn="running"><span>Active<\/span>/);
  const planCardStart = initialHtml.indexOf('data-proposal="plan-item"');
  const idleCardStart = initialHtml.indexOf('data-proposal="idle-item"');
  assert.ok(planCardStart > 0 && idleCardStart > planCardStart);
  const planCardHtml = initialHtml.slice(planCardStart, idleCardStart);
  const idleCardHtml = initialHtml.slice(idleCardStart);

  assert.match(
    planCardHtml,
    /data-work-badge="1" data-work-status="awaiting-plan">Awaiting plan approval<\/span>/,
  );
  assert.doesNotMatch(planCardHtml, /pair-running-pill|>Running<\/span>/);
  assert.match(
    idleCardHtml,
    /data-work-badge="1" data-work-status="idle">Idle<\/span>/,
  );
  assert.doesNotMatch(idleCardHtml, /pair-running-pill|>Running<\/span>/);

  // Start a dedicated live run for work:idle-item with multiple steps
  await h.tools.set_status({
    targetId: "honest-work-ses",
    runId: "work:idle-item",
    text: "Scanning legacy fixtures",
    state: "running",
  });
  await h.tools.set_status({
    targetId: "honest-work-ses",
    runId: "work:idle-item",
    text: "Deleting unused snapshots",
    state: "running",
  });

  const liveHtml = await fetchText(`${h.url}/s/honest-work-ses/work`);
  const livePlanStart = liveHtml.indexOf('data-proposal="plan-item"');
  const liveIdleStart = liveHtml.indexOf('data-proposal="idle-item"');
  const livePlanHtml = liveHtml.slice(livePlanStart, liveIdleStart);
  const liveRunCardHtml = liveHtml.slice(liveIdleStart);

  // plan-item stays Awaiting plan approval because only work:idle-item is running
  assert.match(
    livePlanHtml,
    /data-work-badge="1" data-work-status="awaiting-plan">Awaiting plan approval<\/span>/,
  );

  // idle-item now shows pulsing Running badge and unified activity disclosure (omitting standalone .pair-work-live)
  assert.match(
    liveRunCardHtml,
    /class="pair-running-pill" data-work-badge="1" data-work-status="running">[\s\S]*Running<\/span>/,
  );
  assert.equal(liveRunCardHtml.includes('data-work-live="1"'), false);
  assert.match(
    liveRunCardHtml,
    /data-work-live-text="1" data-latest="Deleting unused snapshots"/,
  );
  assert.match(
    liveRunCardHtml,
    /class="pair-work-live-elapsed" data-started-at="/,
  );
  assert.match(
    liveRunCardHtml,
    /<details class="pair-work-activity" data-work-activity="1">[\s\S]*data-work-activity-count="1">2 steps<\/span>[\s\S]*Scanning legacy fixtures[\s\S]*Deleting unused snapshots/,
  );

  // Finish the work run -> card returns to Idle, idle round-progress card renders disclosure chevron for recent item
  await h.tools.set_status({
    targetId: "honest-work-ses",
    runId: "work:idle-item",
    text: "Snapshots removed",
    state: "done",
  });
  const doneHtml = await fetchText(`${h.url}/s/honest-work-ses/work`);
  assert.match(
    doneHtml,
    /data-round-progress="idle"[\s\S]*No agents currently working[\s\S]*1 recent[\s\S]*class="pair-disclosure-chevron"/,
  );
  const afterIdleCardHtml = doneHtml.slice(
    doneHtml.indexOf('data-proposal="idle-item"'),
  );
  assert.match(
    afterIdleCardHtml,
    /data-work-badge="1" data-work-status="idle">Idle<\/span>/,
  );
  assert.match(afterIdleCardHtml, /Snapshots removed/);

  // Switching back to phase "iterate" keeps planItFirst active proposal as "Awaiting plan approval"
  await h.tools.update_collection({
    collectionId: "honest-work-ses",
    metadata: { phase: "iterate" },
  });
  const iterateHtml = await fetchText(`${h.url}/s/honest-work-ses/work`);
  const iteratePlanStart = iterateHtml.indexOf('data-proposal="plan-item"');
  const iterateIdleStart = iterateHtml.indexOf('data-proposal="idle-item"');
  assert.ok(iteratePlanStart > 0 && iterateIdleStart > iteratePlanStart);
  assert.match(
    iterateHtml.slice(iteratePlanStart, iterateIdleStart),
    /data-work-badge="1" data-work-status="awaiting-plan">Awaiting plan approval<\/span>/,
  );
  assert.match(
    iterateHtml.slice(iterateIdleStart),
    /data-work-badge="1" data-work-status="idle">Idle<\/span>/,
  );

  // Switching to phase "build" moves planItFirst active proposal out of awaiting-plan to Idle
  await h.tools.update_collection({
    collectionId: "honest-work-ses",
    metadata: { phase: "build" },
  });
  const buildHtml = await fetchText(`${h.url}/s/honest-work-ses/work`);
  const buildPlanStart = buildHtml.indexOf('data-proposal="plan-item"');
  const buildIdleStart = buildHtml.indexOf('data-proposal="idle-item"');
  assert.match(
    buildHtml.slice(buildPlanStart, buildIdleStart),
    /data-work-badge="1" data-work-status="idle">Idle<\/span>/,
  );
});

void test("Proposal partial updates, auto-closing work runs, errored run display, idle step dots, and replacePages", async (t) => {
  const h = await startWorkHarness(t);
  await h.tools.create_collection({
    id: "polish-work-ses",
    title: "Work Polish",
    providerId: "pair",
    lease: makeActiveLease(),
    pages: [
      {
        id: "keep",
        title: "Keep",
        status: "published",
        content: "<p>Keep</p>",
      },
      { id: "stale", title: "Stale", status: "pending", content: "" },
    ],
    metadata: {
      proposals: [
        {
          id: "auth-fix",
          title: "Fix auth token refresh",
          delivers: "Refresh expired tokens automatically.",
          state: "here",
          steps: [{ label: "Add retry", status: "running" }],
        },
      ],
    },
  });

  // Idle card with a stored "running" step must NOT render a pulsing dot
  const idleHtml = await fetchText(`${h.url}/s/polish-work-ses/work`);
  const cardStart = idleHtml.indexOf('data-proposal="auth-fix"');
  assert.ok(cardStart > 0);
  const idleCard = idleHtml.slice(cardStart);
  assert.match(idleCard, /data-work-status="idle">Idle<\/span>/);
  assert.equal(idleCard.includes("pk-pulse"), false);

  // Errored work:<id> run shows proposal title (not raw work:<id>), surfaces error on summary & card
  await h.tools.set_status({
    targetId: "polish-work-ses",
    runId: "work:auth-fix",
    text: "Token test suite failed",
    state: "error",
  });
  const errHtml = await fetchText(`${h.url}/s/polish-work-ses/work`);
  assert.equal(errHtml.includes("No agents currently working"), false);
  assert.equal(errHtml.includes(">work:auth-fix<"), false);
  assert.match(errHtml, /Fix auth token refresh/);
  const errCard = errHtml.slice(errHtml.indexOf('data-proposal="auth-fix"'));
  assert.match(errCard, /data-work-status="error">Error<\/span>/);
  assert.equal(errCard.includes('data-work-live="1"'), false);
  assert.match(
    errCard,
    /pair-work-activity is-error[\s\S]*data-work-live-text="1" data-latest="Token test suite failed"/,
  );

  // Even while another session run is running AND the card has a stored "running" step,
  // a crashed work:<id> run stays Error and never disguises as Running.
  await h.tools.set_status({
    targetId: "polish-work-ses",
    runId: "work:other-task",
    text: "Working on unrelated task",
    state: "running",
  });
  const errWithConcurrentRunHtml = await fetchText(
    `${h.url}/s/polish-work-ses/work`,
  );
  const errWithConcurrentCard = errWithConcurrentRunHtml.slice(
    errWithConcurrentRunHtml.indexOf('data-proposal="auth-fix"'),
  );
  assert.match(errWithConcurrentCard, /data-work-status="error">Error<\/span>/);
  assert.doesNotMatch(errWithConcurrentCard, /data-work-status="running"/);
  assert.equal(
    resolveWorkCardStatus({
      state: "here",
      planItFirst: false,
      sessionPhase: "build",
      hasRunningStep: true,
      hasAnySessionRunRunning: true,
      workRunState: "error",
    }),
    "error",
  );
  await h.tools.set_status({
    targetId: "polish-work-ses",
    runId: "work:other-task",
    text: "Done",
    state: "done",
  });

  // Running work:<id> closes automatically when proposal is marked done via partial update (no title/delivers echo)
  await h.tools.set_status({
    targetId: "polish-work-ses",
    runId: "work:auth-fix",
    text: "Retrying tests",
    state: "running",
  });
  await h.tools.update_collection({
    collectionId: "polish-work-ses",
    metadata: {
      proposals: [{ id: "auth-fix", state: "done" }],
    },
  });
  const updatedProp = h.sessions
    .getSession("polish-work-ses")
    ?.proposals.find((p) => p.id === "auth-fix");
  assert.equal(updatedProp?.state, "done");
  assert.equal(updatedProp?.title, "Fix auth token refresh");
  assert.equal(updatedProp?.delivers, "Refresh expired tokens automatically.");

  // Brand-new proposal without title/delivers still fails validation
  await assert.rejects(() =>
    h.tools.update_collection({
      collectionId: "polish-work-ses",
      metadata: {
        proposals: [{ id: "brand-new-missing-fields", state: "open" }],
      },
    }),
  );

  // replacePages: true removes stale planned pages from the active round
  await h.tools.update_collection({
    collectionId: "polish-work-ses",
    replacePages: true,
    pages: [
      {
        id: "keep",
        title: "Keep",
        status: "published",
        content: "<p>Keep</p>",
      },
    ],
  });
  const col = h.server.store.getCollection("polish-work-ses");
  assert.deepEqual(
    col?.pages.map((p) => p.id),
    ["keep"],
  );
  const afterDoneWork = await fetchText(`${h.url}/s/polish-work-ses/work`);
  assert.match(afterDoneWork, /No agents currently working/);
});
