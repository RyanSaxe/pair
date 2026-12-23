import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { z } from "zod";
import {
  LiveRunSchema,
  StatusLineSchema,
  createPairServer,
  formatThreadRunId,
  pruneCompletedRuns,
  updateTargetStatus,
} from "../src/index.ts";
import type {
  PairServerHandle,
  TargetStatusUpdateInput,
  TargetStatusUpdateResult,
} from "../src/index.ts";

const OverlayFeedbackStatusSchema = z.object({
  status: StatusLineSchema.optional(),
  runs: z.record(LiveRunSchema).optional(),
});

async function startTestServer(
  t: TestContext,
  envOverrides?: NodeJS.ProcessEnv,
): Promise<{
  readonly root: string;
  readonly stateDir: string;
  readonly configDir: string;
  readonly server: PairServerHandle;
  readonly url: string;
}> {
  const root = mkdtempSync(path.join(os.tmpdir(), "pair-live-status-"));
  const stateDir = path.join(root, "state");
  const configDir = path.join(root, "config");
  const server = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir,
    configDir,
    env: envOverrides,
    heartbeatMs: 0,
    overlayBundle: "window.__pairTestOverlay = true;",
  });
  const bound = await server.listen();
  t.after(async () => {
    await server.close();
    rmSync(root, { recursive: true, force: true });
  });
  return { root, stateDir, configDir, server, url: bound.url };
}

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

function isStatusEvent(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    Reflect.get(value, "type") === "status"
  );
}

function collectOverlayStatusEvents(
  sseUrl: string,
  expectedCount: number,
): Promise<unknown[]> {
  return new Promise<unknown[]>((resolve, reject) => {
    const statusEvents: unknown[] = [];
    const req = http.get(sseUrl, (res) => {
      let buf = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        buf += chunk;
        const frames = buf.split("\n\n");
        buf = frames.pop() ?? "";
        for (const frame of frames) {
          if (!frame.startsWith("data: ")) continue;
          const ev: unknown = JSON.parse(frame.slice("data: ".length));
          if (isStatusEvent(ev)) statusEvents.push(ev);
          if (statusEvents.length >= expectedCount) {
            req.destroy();
            resolve(statusEvents);
          }
        }
      });
    });
    req.on("error", (err) => {
      if (!err.message.includes("socket hang up")) reject(err);
    });
  });
}

void test("updateTargetStatus handles concurrent runIds, restores on reload, and forwards over overlay SSE", async (t) => {
  const env = await startTestServer(t);
  env.server.store.createArtifact({
    id: "live-art",
    title: "Live Artifact",
    kind: "html",
    content: "<p>Content</p>",
  });

  const ssePromise = collectOverlayStatusEvents(
    `${env.url}/__pair/api/artifacts/live-art/events`,
    4,
  );
  await new Promise((r) => setTimeout(r, 30));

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

  const restored = OverlayFeedbackStatusSchema.parse(
    await (
      await fetch(`${env.url}/__pair/api/artifacts/live-art/feedback`)
    ).json(),
  );
  assert.ok(restored.status);
  assert.ok(restored.runs);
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

  const statusEvents = await ssePromise;
  assert.equal(statusEvents.length, 4);
});

void test("updateTargetStatus deduplicates consecutive steps, caps at 20, and clears cleanly", async (t) => {
  const env = await startTestServer(t);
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
  const afterCap = OverlayFeedbackStatusSchema.parse(
    await (
      await fetch(`${env.url}/__pair/api/artifacts/cap-art/feedback`)
    ).json(),
  );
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

void test("overlay submission, new thread, and /wake-retry wake agent and only report Woke agent when wake succeeds", async (t) => {
  const env = await startTestServer(t, { PAIR_WAKE: "off" });
  const futureExpiry = new Date(Date.now() + 10 * 60_000).toISOString();

  env.server.store.createArtifact({
    id: "live-owned",
    title: "Live Owned",
    kind: "html",
    content: "<p>Live</p>",
    lease: {
      holderId: "holder-1",
      cli: "codex",
      startedAt: new Date().toISOString(),
      expiresAt: futureExpiry,
    },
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
  const liveState = OverlayFeedbackStatusSchema.parse(
    await (
      await fetch(`${env.url}/__pair/api/artifacts/live-owned/feedback`)
    ).json(),
  );
  assert.equal(liveState.status?.state, "running");
  assert.equal(liveState.status?.text, "Sent to agent");
  assert.equal(liveState.runs?.main?.state, "running");

  const threadRes = await fetch(
    `${env.url}/__pair/api/artifacts/live-owned/threads`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: env.url },
      body: JSON.stringify({ anchor: { kind: "page" }, markdown: "Need info" }),
    },
  );
  assert.equal(threadRes.status, 201);
  const createdThread = z
    .object({ thread: z.object({ id: z.string() }) })
    .parse(await threadRes.json());
  await assertAgentThreadReplyTracksOwnRun({
    server: env.server,
    url: env.url,
    targetId: "live-owned",
    threadId: createdThread.thread.id,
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
  const offlineState = OverlayFeedbackStatusSchema.parse(
    await (
      await fetch(`${env.url}/__pair/api/artifacts/offline-owned/feedback`)
    ).json(),
  );
  assert.equal(offlineState.status, undefined);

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

  // When wake fails/unavailable on a live target, status must NOT claim "Woke agent"
  const unavailEnv = await startTestServer(t, {});
  unavailEnv.server.store.createArtifact({
    id: "generic-live",
    title: "Generic Live",
    kind: "html",
    content: "<p>Generic</p>",
    lease: {
      holderId: "generic-1",
      cli: "generic",
      startedAt: new Date().toISOString(),
      expiresAt: futureExpiry,
    },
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
  const unavailState = OverlayFeedbackStatusSchema.parse(
    await (
      await fetch(
        `${unavailEnv.url}/__pair/api/artifacts/generic-live/feedback`,
      )
    ).json(),
  );
  assert.equal(unavailState.status, undefined);
});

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

void test("concurrent thread wakes use isolated thread:<id> runs and prune completed non-main runs on new feedback or accumulation", async (t) => {
  const env = await startTestServer(t, { PAIR_WAKE: "off" });
  env.server.store.createArtifact({
    id: "multi-thread",
    title: "Multi Thread",
    kind: "html",
    content: "<p>Content</p>",
    lease: {
      holderId: "holder-1",
      cli: "codex",
      startedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
    },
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

async function assertIsolatedThreadRunRunning(
  url: string,
  targetId: string,
  runId: string,
): Promise<void> {
  const state = await fetchFeedbackStatus(url, targetId);
  assert.ok(state.status);
  assert.ok(state.runs);
  assert.equal(state.status.state, "running");
  assert.equal(state.status.text, "Sent to agent");
  assert.equal(state.runs.main, undefined);
  const run = state.runs[runId];
  assert.ok(run);
  assert.equal(run.state, "running");
  assert.equal(run.label, "Can we tighten the retry cap?");
}

void test("overlay thread creation and follow-up replies record isolated thread:<id> live runs for reviewer messages", async (t) => {
  const env = await startTestServer(t, { PAIR_WAKE: "off" });
  const futureExpiry = new Date(Date.now() + 10 * 60_000).toISOString();

  env.server.store.createArtifact({
    id: "api-thread-live",
    title: "API Thread Live",
    kind: "html",
    content: "<p>Content</p>",
    lease: {
      holderId: "holder-1",
      cli: "codex",
      startedAt: new Date().toISOString(),
      expiresAt: futureExpiry,
    },
  });
  env.server.store.createArtifact({
    id: "api-thread-offline",
    title: "API Thread Offline",
    kind: "html",
    content: "<p>Offline</p>",
  });

  const createdId = await createOverlayThread(
    env.url,
    "api-thread-live",
    "Can we tighten the retry cap?",
  );
  const runId = `thread:${createdId}`;
  await assertIsolatedThreadRunRunning(env.url, "api-thread-live", runId);

  replyAsAgent({
    server: env.server,
    targetId: "api-thread-live",
    threadId: createdId,
    text: "Capped at 3 retries.",
  });
  const afterAgentReply = await fetchFeedbackRuns(env.url, "api-thread-live");
  assert.equal(afterAgentReply[runId]?.state, "done");

  const followUpRes = await fetch(
    `${env.url}/__pair/api/artifacts/api-thread-live/threads/${createdId}/messages`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: env.url },
      body: JSON.stringify({
        markdown: "Also add jitter to each retry.",
      }),
    },
  );
  assert.equal(followUpRes.status, 200);
  await assertIsolatedThreadRunRunning(env.url, "api-thread-live", runId);

  await createOverlayThread(env.url, "api-thread-offline", "Offline note");
  const offlineState = await fetchFeedbackStatus(env.url, "api-thread-offline");
  assert.equal(offlineState.status, undefined);
  assert.deepEqual(offlineState.runs ?? {}, {});
});

void test("completing a thread run while a parallel job is running never stamps the threadId onto the unrelated job status", async (t) => {
  const env = await startTestServer(t);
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

void test("pruneCompletedRuns drops stale terminal main runs while keeping active or freshly kept runs", () => {
  const nowMs = Date.parse("2026-12-20T12:00:00.000Z");
  const twoHoursAgo = new Date(nowMs - 2 * 60 * 60_000).toISOString();
  const oneMinAgo = new Date(nowMs - 60_000).toISOString();

  const staleErrorMain = {
    runId: "main",
    label: "Agent",
    state: "error" as const,
    startedAt: twoHoursAgo,
    updatedAt: twoHoursAgo,
    steps: [
      { text: "Agent stopped", at: twoHoursAgo, status: "error" as const },
    ],
  };
  const recentWorker = {
    runId: "worker-1",
    label: "Worker",
    state: "done" as const,
    startedAt: oneMinAgo,
    updatedAt: oneMinAgo,
    steps: [{ text: "Done", at: oneMinAgo, status: "done" as const }],
  };

  const pruned = pruneCompletedRuns(
    { main: staleErrorMain, "worker-1": recentWorker },
    { keepRunId: "worker-1", nowMs },
  );
  assert.equal(pruned.main, undefined);
  assert.ok(pruned["worker-1"]);

  const keptActive = pruneCompletedRuns(
    {
      main: { ...staleErrorMain, state: "running" as const },
      "worker-1": recentWorker,
    },
    { keepRunId: "worker-1", nowMs },
  );
  assert.ok(keptActive.main);

  const keptSelf = pruneCompletedRuns(
    { main: staleErrorMain },
    { keepRunId: "main", nowMs },
  );
  assert.ok(keptSelf.main);
});

void test("reviewer follow-up after agent disconnects clears stale done thread run", async (t) => {
  const env = await startTestServer(t, { PAIR_WAKE: "off" });
  const futureExpiry = new Date(Date.now() + 10 * 60_000).toISOString();
  env.server.store.createArtifact({
    id: "stale-thread-art",
    title: "Stale Thread Artifact",
    kind: "html",
    content: "<p>Hello</p>",
    lease: {
      holderId: "holder-1",
      cli: "codex",
      startedAt: new Date().toISOString(),
      expiresAt: futureExpiry,
    },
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

  // Agent disconnects; reviewer posts follow-up -> stale done thread run must be removed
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
