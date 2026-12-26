import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { z } from "zod";
import {
  LiveRunSchema,
  StatusLineSchema,
  formatThreadRunId,
  updateTargetStatus,
} from "../src/index.ts";
import type {
  PairServerHandle,
  TargetStatusUpdateInput,
  TargetStatusUpdateResult,
} from "../src/index.ts";
import {
  makeLiveLease,
  openSseProbe,
  startHub,
} from "../../../tests/helpers/hub.ts";

const OverlayFeedbackStatusSchema = z.object({
  status: StatusLineSchema.optional(),
  runs: z.record(LiveRunSchema).optional(),
});

function postStatus(
  server: PairServerHandle,
  targetId: string,
  body: TargetStatusUpdateInput,
): TargetStatusUpdateResult {
  return updateTargetStatus(server, targetId, {
    ...body,
    guardUnansweredThread: true,
  });
}

function replyAsAgent(options: {
  readonly server: PairServerHandle;
  readonly targetId: string;
  readonly threadId: string;
  readonly text?: string;
  readonly ack?: boolean;
}): void {
  const { server, targetId, threadId, text, ack } = options;
  const updated = server.store.addThreadMessage(targetId, threadId, {
    author: "agent",
    ...(text === undefined ? {} : { text }),
    ...(ack === undefined ? {} : { ack }),
  });
  assert.ok(updated);
  server.sse.broadcast("thread:updated", { targetId, thread: updated });
  if (text) {
    updateTargetStatus(server, targetId, {
      text: "Replied to thread",
      state: "done",
      runId: formatThreadRunId(threadId),
      threadId,
    });
  } else if (ack) {
    updateTargetStatus(server, targetId, {
      text: "Acknowledged",
      state: "done",
      runId: formatThreadRunId(threadId),
      threadId,
    });
  }
}

async function fetchFeedbackStatus(
  url: string,
  targetId: string,
): Promise<z.infer<typeof OverlayFeedbackStatusSchema>> {
  return OverlayFeedbackStatusSchema.parse(
    await (
      await fetch(`${url}/__pair/api/artifacts/${targetId}/feedback`)
    ).json(),
  );
}

async function createOverlayThread(
  url: string,
  targetId: string,
  text: string,
): Promise<string> {
  const res = await fetch(`${url}/__pair/api/artifacts/${targetId}/threads`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: url },
    body: JSON.stringify({ anchor: { kind: "page" }, markdown: text }),
  });
  assert.equal(res.status, 201);
  return z
    .object({ thread: z.object({ id: z.string() }) })
    .parse(await res.json()).thread.id;
}

async function fetchFeedbackRuns(
  url: string,
  targetId: string,
): Promise<Record<string, z.infer<typeof LiveRunSchema>>> {
  const state = await fetchFeedbackStatus(url, targetId);
  return state.runs ?? {};
}

async function assertAgentThreadReplyTracksOwnRun(options: {
  readonly server: PairServerHandle;
  readonly url: string;
  readonly targetId: string;
  readonly threadId: string;
}): Promise<void> {
  const { server, url, targetId, threadId } = options;
  const threadRunId = `thread:${threadId}`;
  replyAsAgent({ server, targetId, threadId, ack: true });
  const ackState = await fetchFeedbackStatus(url, targetId);
  assert.ok(ackState.status && ackState.runs);
  assert.equal(ackState.runs[threadRunId]?.state, "done");
  assert.equal(ackState.runs[threadRunId]?.steps.at(-1)?.text, "Acknowledged");
  assert.equal(ackState.runs.main?.state, "running");
  assert.equal(ackState.status.state, "running");

  replyAsAgent({ server, targetId, threadId, text: "Here is the update." });
  const repliedState = await fetchFeedbackStatus(url, targetId);
  assert.ok(repliedState.status && repliedState.runs);
  const threadRun = repliedState.runs[threadRunId];
  assert.ok(threadRun);
  assert.equal(threadRun.state, "done");
  assert.equal(threadRun.steps.at(-1)?.text, "Replied to thread");
  assert.equal(repliedState.runs.main?.state, "running");
  assert.equal(repliedState.status.state, "running");
}

void test("updateTargetStatus handles concurrent runIds, restores on reload, and forwards over overlay SSE", async (t) => {
  const env = await startHub(t, {
    prefix: "pair-live-status-",
    overlayBundle: "window.__pairTestOverlay = true;",
  });
  env.server.store.createArtifact({
    id: "live-art",
    title: "Live Artifact",
    kind: "html",
    content: "<p>Content</p>",
  });

  const sse = await openSseProbe(
    `${env.url}/__pair/api/artifacts/live-art/events`,
    t,
  );
  const waitDone = sse.waitForEvent(
    () =>
      sse.events.filter(
        (ev) =>
          typeof ev.json === "object" &&
          ev.json !== null &&
          Reflect.get(ev.json, "type") === "status",
      ).length >= 4,
  );

  const r1 = postStatus(env.server, "live-art", {
    runId: "worker-a",
    label: "API worker",
    text: "Inspecting routes",
  });
  assert.ok(r1.status);
  assert.equal(r1.status.state, "running");
  assert.equal(r1.status.text, "Inspecting routes");
  const runA1 = r1.runs["worker-a"];
  assert.ok(runA1);

  const r2 = postStatus(env.server, "live-art", {
    runId: "worker-b",
    label: "UI worker",
    text: "Building overlay",
  });
  assert.ok(r2.status);
  assert.equal(r2.status.state, "running");
  assert.equal(r2.status.startedAt, runA1.startedAt);
  assert.equal(Object.keys(r2.runs).length, 2);

  const r3 = postStatus(env.server, "live-art", {
    runId: "worker-a",
    text: "Routes ready",
    state: "done",
  });
  assert.ok(r3.status);
  assert.equal(r3.runs["worker-a"]?.state, "done");
  assert.equal(r3.runs["worker-b"]?.state, "running");
  assert.equal(r3.status.state, "running");
  assert.equal(r3.status.text, "Building overlay");

  const restored = await fetchFeedbackStatus(env.url, "live-art");
  assert.ok(restored.status && restored.runs);
  assert.equal(restored.status.state, "running");
  assert.equal(restored.runs["worker-b"]?.state, "running");

  const r4 = postStatus(env.server, "live-art", {
    runId: "worker-b",
    text: "Overlay built",
    state: "done",
  });
  assert.ok(r4.status);
  assert.equal(r4.status.state, "done");
  assert.equal(r4.status.text, "Overlay built");

  await waitDone;
  sse.close();
});

void test("updateTargetStatus deduplicates consecutive steps, caps at 20, and clears cleanly", async (t) => {
  const env = await startHub(t, { prefix: "pair-live-cap-" });
  env.server.store.createArtifact({
    id: "cap-art",
    title: "Cap Artifact",
    kind: "html",
    content: "<p>Cap</p>",
  });

  const first = postStatus(env.server, "cap-art", {
    runId: "capped",
    text: "Step 1",
  });
  const dup = postStatus(env.server, "cap-art", {
    runId: "capped",
    text: "Step 1",
  });
  const firstRun = first.runs.capped;
  const dupRun = dup.runs.capped;
  assert.ok(firstRun && dupRun);
  assert.equal(dupRun.steps.length, 1);
  assert.equal(dupRun.startedAt, firstRun.startedAt);

  for (let i = 2; i <= 25; i += 1) {
    postStatus(env.server, "cap-art", {
      runId: "capped",
      text: `Step ${i}`,
    });
  }
  const afterCap = await fetchFeedbackStatus(env.url, "cap-art");
  const capped = afterCap.runs?.capped;
  assert.ok(capped);
  assert.equal(capped.steps.length, 20);
  assert.deepEqual(
    [capped.steps[0]?.text, capped.steps[19]?.text],
    ["Step 6", "Step 25"],
  );
  assert.deepEqual(
    [capped.steps[18]?.status, capped.steps[19]?.status],
    ["done", "running"],
  );

  const cleared = postStatus(env.server, "cap-art", { text: null });
  assert.equal(cleared.status, undefined);
  assert.deepEqual(cleared.runs, {});
});

void test("overlay submission, new thread, and /wake-retry wake agent and only report Woke agent when wake succeeds", async (t) => {
  const env = await startHub(t, {
    prefix: "pair-live-wake-",
    env: { PAIR_WAKE: "off" },
  });

  env.server.store.createArtifact({
    id: "live-owned",
    title: "Live Owned",
    kind: "html",
    content: "<p>Live</p>",
    lease: makeLiveLease("codex", { holderId: "holder-1" }),
  });
  env.server.store.createArtifact({
    id: "offline-owned",
    title: "Offline Owned",
    kind: "html",
    content: "<p>Offline</p>",
  });

  const liveSub = await fetch(
    `${env.url}/__pair/api/artifacts/live-owned/submissions`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: env.url },
      body: JSON.stringify({ summary: "Check layout" }),
    },
  );
  assert.equal(liveSub.status, 201);
  const liveState = await fetchFeedbackStatus(env.url, "live-owned");
  assert.equal(liveState.status?.state, "running");
  assert.equal(liveState.status?.text, "Sent to agent");
  assert.equal(liveState.runs?.main?.state, "running");

  const wakeOffRuns = await fetchFeedbackRuns(env.url, "live-owned");
  const threadId = await createOverlayThread(
    env.url,
    "live-owned",
    "Need info",
  );
  const afterWakeOffThread = await fetchFeedbackRuns(env.url, "live-owned");
  assert.equal(afterWakeOffThread[`thread:${threadId}`], undefined);
  assert.equal(wakeOffRuns.main?.state, "running");
  await assertAgentThreadReplyTracksOwnRun({
    server: env.server,
    url: env.url,
    targetId: "live-owned",
    threadId,
  });

  const retryRes = await fetch(
    `${env.url}/__pair/api/artifacts/live-owned/wake-retry`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: env.url },
      body: JSON.stringify({ targetKind: "submission" }),
    },
  );
  assert.equal(retryRes.status, 200);
  const retryBody = z
    .object({ receipt: z.object({ state: z.string() }) })
    .parse(await retryRes.json());
  assert.equal(retryBody.receipt.state, "delivered");

  const hubLog = readFileSync(
    path.join(env.stateDir, "hub", "hub.log"),
    "utf8",
  );
  assert.match(hubLog, /Check layout/);
  assert.match(hubLog, /Need info/);

  const offlineSub = await fetch(
    `${env.url}/__pair/api/artifacts/offline-owned/submissions`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: env.url },
      body: JSON.stringify({ summary: "Offline note" }),
    },
  );
  assert.equal(offlineSub.status, 201);
  assert.equal(
    (await fetchFeedbackStatus(env.url, "offline-owned")).status,
    undefined,
  );

  const offlineRetry = await fetch(
    `${env.url}/__pair/api/artifacts/offline-owned/wake-retry`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: env.url },
      body: JSON.stringify({ targetKind: "submission" }),
    },
  );
  const offlineRetryBody = z
    .object({ receipt: z.object({ state: z.string() }) })
    .parse(await offlineRetry.json());
  assert.equal(offlineRetryBody.receipt.state, "wake_unavailable");

  const unavailEnv = await startHub(t, {
    prefix: "pair-live-unavail-",
    env: {},
  });
  unavailEnv.server.store.createArtifact({
    id: "generic-live",
    title: "Generic Live",
    kind: "html",
    content: "<p>Generic</p>",
    lease: makeLiveLease("generic", { holderId: "generic-1" }),
  });
  const unavailSub = await fetch(
    `${unavailEnv.url}/__pair/api/artifacts/generic-live/submissions`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: unavailEnv.url },
      body: JSON.stringify({ summary: "Cannot wake generic" }),
    },
  );
  assert.equal(unavailSub.status, 201);
  assert.equal(
    (await fetchFeedbackStatus(unavailEnv.url, "generic-live")).status,
    undefined,
  );
});

void test("concurrent thread wakes use isolated thread:<id> runs and prune completed non-main runs on new feedback or accumulation", async (t) => {
  const env = await startHub(t, {
    prefix: "pair-live-multi-",
    env: { ...process.env, PAIR_WAKE: "on" },
  });
  const mockWake = path.join(env.rootDir, "mock-wake.mjs");
  writeFileSync(
    mockWake,
    `import { readFileSync } from "node:fs";
const raw = readFileSync(0, "utf8").trim();
const input = raw ? JSON.parse(raw) : {};
if (input.verb === "list") {
  process.stdout.write(JSON.stringify({ agents: [] }));
} else {
  process.stdout.write(JSON.stringify({ ok: true, mode: "delivered", cli: "codex" }));
}
`,
    "utf8",
  );
  await fetch(`${env.url}/api/config`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Origin: env.url },
    body: JSON.stringify({
      wake: { provider: [process.execPath, mockWake] },
    }),
  });
  env.server.store.createArtifact({
    id: "multi-thread",
    title: "Multi Thread",
    kind: "html",
    content: "<p>Content</p>",
    lease: makeLiveLease("codex", { holderId: "holder-1" }),
  });

  const t1 = await createOverlayThread(
    env.url,
    "multi-thread",
    "First question",
  );
  const t2 = await createOverlayThread(
    env.url,
    "multi-thread",
    "Second question",
  );
  const runs1 = await fetchFeedbackRuns(env.url, "multi-thread");
  assert.equal(runs1.main, undefined);
  assert.deepEqual(
    [runs1[`thread:${t1}`]?.label, runs1[`thread:${t2}`]?.label],
    ["First question", "Second question"],
  );

  replyAsAgent({
    server: env.server,
    targetId: "multi-thread",
    threadId: t1,
    text: "Answer 1",
  });
  const runs2 = await fetchFeedbackRuns(env.url, "multi-thread");
  assert.equal(runs2[`thread:${t1}`]?.state, "done");
  assert.equal(runs2[`thread:${t2}`]?.state, "running");

  const subRes = await fetch(
    `${env.url}/__pair/api/artifacts/multi-thread/submissions`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: env.url },
      body: JSON.stringify({ summary: "Round 2 feedback" }),
    },
  );
  assert.equal(subRes.status, 201);
  const runs3 = await fetchFeedbackRuns(env.url, "multi-thread");
  assert.equal(runs3.main?.state, "running");
  assert.equal(runs3[`thread:${t1}`], undefined);
  assert.equal(runs3[`thread:${t2}`]?.state, "running");

  replyAsAgent({
    server: env.server,
    targetId: "multi-thread",
    threadId: t2,
    ack: true,
  });
  const runsAfterAck = await fetchFeedbackRuns(env.url, "multi-thread");
  assert.equal(runsAfterAck[`thread:${t2}`]?.state, "done");

  for (let i = 1; i <= 8; i += 1) {
    postStatus(env.server, "multi-thread", {
      runId: `worker-${i}`,
      text: `Done ${i}`,
      state: "done",
    });
  }
  const runs4 = await fetchFeedbackRuns(env.url, "multi-thread");
  const completedWorkers = Object.values(runs4).filter(
    (run) => run.runId.startsWith("worker-") && run.state === "done",
  );
  assert.ok(completedWorkers.length <= 7);
  assert.equal(runs4["worker-1"], undefined);
  assert.ok(runs4["worker-8"]);
});

void test("completing a thread run while a parallel job is running never stamps the threadId onto the unrelated job status", async (t) => {
  const env = await startHub(t, { prefix: "pair-live-parallel-" });
  env.server.store.createArtifact({
    id: "parallel-ci-art",
    title: "Parallel CI Artifact",
    kind: "html",
    content: "<p>diff</p>",
  });
  const thread = env.server.store.createThread("parallel-ci-art", {
    anchor: { type: "page" },
    text: "Check edge case",
  });

  updateTargetStatus(env.server, "parallel-ci-art", {
    runId: "ci-lint",
    label: "CI Lint",
    state: "running",
    text: "Checking overlay rules",
  });
  updateTargetStatus(env.server, "parallel-ci-art", {
    runId: `thread:${thread.id}`,
    threadId: thread.id,
    state: "done",
    text: "Replied to thread",
  });

  const live = await fetchFeedbackStatus(env.url, "parallel-ci-art");
  assert.equal(live.status?.state, "running");
  assert.equal(live.status?.text, "Checking overlay rules");
  assert.equal(live.status?.targetId, "parallel-ci-art");
  assert.notEqual(live.status?.targetId, thread.id);
});

void test("reviewer follow-up after agent disconnects clears stale done thread run", async (t) => {
  const env = await startHub(t, {
    prefix: "pair-live-stale-",
    env: { PAIR_WAKE: "off" },
  });
  env.server.store.createArtifact({
    id: "stale-thread-art",
    title: "Stale Thread Artifact",
    kind: "html",
    content: "<p>Hello</p>",
    lease: makeLiveLease("codex", { holderId: "holder-1" }),
  });

  const threadId = await createOverlayThread(
    env.url,
    "stale-thread-art",
    "Initial question",
  );
  const runId = `thread:${threadId}`;
  replyAsAgent({
    server: env.server,
    targetId: "stale-thread-art",
    threadId,
    text: "Answered.",
  });
  const afterReply = await fetchFeedbackStatus(env.url, "stale-thread-art");
  assert.equal(afterReply.runs?.[runId]?.state, "done");

  env.server.store.updateArtifact("stale-thread-art", { lease: null });
  const followUpRes = await fetch(
    `${env.url}/__pair/api/artifacts/stale-thread-art/threads/${threadId}/messages`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: env.url },
      body: JSON.stringify({ markdown: "One more question" }),
    },
  );
  assert.equal(followUpRes.status, 200);
  const afterFollowUp = await fetchFeedbackStatus(env.url, "stale-thread-art");
  assert.equal(afterFollowUp.runs?.[runId], undefined);
  assert.equal(afterFollowUp.status, undefined);
});

void test("handleCreateSubmission preserves concurrent sidecar status updates written during wake", async (t) => {
  const env = await startHub(t, {
    prefix: "pair-sub-race-",
    env: { ...process.env, PAIR_WAKE: "" },
  });
  const helperScript = path.join(env.rootDir, "wake-helper.mjs");
  writeFileSync(
    helperScript,
    `const url = process.argv[2];
const res = await fetch(url, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    method: "set_status",
    params: { targetId: "race-art", text: "Agent started during wake", state: "running", runId: "worker-wake" },
  }),
});
if (!res.ok) process.exit(1);
process.stdout.write(JSON.stringify({ ok: true }));
`,
    "utf8",
  );
  env.server.setRpcHandler((req) => {
    if (req.method === "set_status") {
      updateTargetStatus(env.server, "race-art", {
        text: "Agent started during wake",
        state: "running",
        runId: "worker-wake",
      });
      return { ok: true };
    }
    return { ok: false, statusCode: 404, error: "Unknown method" };
  });

  const cfgRes = await fetch(`${env.url}/api/config`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Origin: env.url },
    body: JSON.stringify({
      wake: {
        provider: [process.execPath, helperScript, `${env.url}/api/system/rpc`],
      },
    }),
  });
  assert.equal(cfgRes.status, 200);

  env.server.store.createArtifact({
    id: "race-art",
    title: "Race Art",
    kind: "html",
    content: "<p>hello</p>",
    lease: makeLiveLease("codex", { holderId: "agent-race" }),
  });

  const subRes = await fetch(
    `${env.url}/__pair/api/artifacts/race-art/submissions`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: env.url },
      body: JSON.stringify({ summary: "Review submitted" }),
    },
  );
  assert.equal(subRes.status, 201);
  const fb = await fetchFeedbackStatus(env.url, "race-art");
  const wakeRun = fb.runs?.["worker-wake"];
  assert.ok(wakeRun);
  assert.equal(wakeRun.state, "running");
  assert.equal(wakeRun.steps.at(-1)?.text, "Agent started during wake");
});
