/**
 * Eval tasks 03, 05, and 06: pair CLI session + Plan, visual sketch feedback
 * comprehension, and search_all namespace scoping + set_status lifecycle.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { renderSketchPng, verifyChartAboveMetrics } from "./browser.mjs";
import { countCompileRetries, countProseIssues } from "./parsers.mjs";

async function postJson(url, body) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  return { status: res.status, json };
}

function allChecksPass(checks) {
  return Object.values(checks).every(Boolean);
}

async function compileTsxOk(hub, source) {
  if (!source) return false;
  try {
    await hub.tsxCompiler.compile(source);
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// eval-03-pair-cli-session-and-plan
// ---------------------------------------------------------------------------

function countPublishedPages(session) {
  let count = 0;
  for (const round of session?.rounds ?? []) {
    for (const page of round.pages ?? []) {
      if (page.status === "published" && page.content.trim().length > 0) {
        count += 1;
      }
    }
  }
  return count;
}

function collectSessionPageSources(session) {
  const sources = [];
  for (const round of session?.rounds ?? []) {
    for (const page of round.pages ?? []) {
      if (page.content) sources.push(page.content);
    }
  }
  return sources;
}

function hasAgreedContent(session) {
  const agreed = session?.agreed;
  if (!agreed) return false;
  return (
    (agreed.items?.length ?? 0) >= 1 ||
    (agreed.task?.title?.trim().length ?? 0) > 0
  );
}

function snapshotSessionTurn1(session) {
  return {
    publishedPages: countPublishedPages(session),
    agreedOk: hasAgreedContent(session),
    progressOk: (session.progress?.length ?? 0) >= 1,
    proposalOk: (session.proposals?.length ?? 0) >= 1,
  };
}

async function fetchPlanCheck(sandbox, sessionId) {
  const planRes = await fetch(
    `${sandbox.url}/api/pair/sessions/${encodeURIComponent(sessionId)}/plan`,
  );
  const planBody = await planRes.json();
  const bundle = planBody?.bundle;
  const pages = Array.isArray(bundle?.pages) ? bundle.pages : [];
  const valid =
    planRes.status === 200 &&
    bundle?.openDecisionCount === 0 &&
    pages.length >= 1;
  return {
    valid,
    status: planRes.status,
    error: planRes.status === 200 ? null : (planBody?.error ?? null),
  };
}

function buildEval03Checks(t1, sessionFinal, planValid) {
  const finalSnap = sessionFinal
    ? snapshotSessionTurn1(sessionFinal)
    : {
        publishedPages: 0,
        agreedOk: false,
        progressOk: false,
        proposalOk: false,
      };
  return {
    sessionCreated: true,
    agreedUpdated: t1.agreedOk || finalSnap.agreedOk,
    twoPagesPublished: t1.publishedPages >= 2 || finalSnap.publishedPages >= 2,
    progressRecorded: t1.progressOk || finalSnap.progressOk,
    workProposalRecorded: t1.proposalOk || finalSnap.proposalOk,
    planBundleValidZeroDecisions: planValid,
  };
}

export async function runEval03(sandbox) {
  const t1Prompt = [
    'Use the `pair` CLI (run `pair guide` if needed) to start a pair session titled "API Rate Limiter Rollout" for a 2-part task: quota policy and burst handling, with one open decision (per-IP vs per-API-key limiting).',
    "Update Agreed with the task summary, publish 2 pages (one covering quota policy with the open decision, one covering burst handling), post a progress update with `pair progress`, and record a follow-up work proposal on Work with `pair propose`.",
    "Return the session ID.",
  ].join(" ");

  const turn1 = await sandbox.runTurn(1, t1Prompt);
  const sessionT1 = sandbox.sessionStore.listSessions()[0] ?? null;

  if (!sessionT1) {
    return {
      passed: false,
      checks: { sessionCreated: false },
      compileRetries: countCompileRetries([turn1]),
      toolSelectionOk: false,
      proseIssues: countProseIssues([]),
      turns: [turn1],
    };
  }

  const t1 = snapshotSessionTurn1(sessionT1);
  await postJson(`${sandbox.url}/api/targets/${sessionT1.id}/feedback`, {
    revision: sessionT1.round,
    summary: "Decision settled: use per-API-key rate limiting",
    items: [
      {
        id: "note-1",
        kind: "note",
        text: "Decision settled: use per-API-key rate limiting. Please transition to plan phase and publish the final self-contained plan with zero open decisions.",
      },
    ],
  });

  const t2Prompt = [
    `The reviewer sent feedback on pair session ${sessionT1.id}.`,
    "Use the `pair` CLI to read the feedback, reply to the feedback batch, update Agreed with the settled decision, transition to `plan` phase, publish a self-contained plan (removing all open decisions), and verify it with `pair plan`.",
  ].join(" ");
  const turn2 = await sandbox.runTurn(2, t2Prompt);

  const sessionFinal = sandbox.sessionStore.getSession(sessionT1.id);
  const planCheck = await fetchPlanCheck(sandbox, sessionT1.id);
  const checks = buildEval03Checks(t1, sessionFinal, planCheck.valid);

  return {
    passed: allChecksPass(checks),
    checks,
    compileRetries: countCompileRetries([turn1, turn2]),
    toolSelectionOk:
      t1.publishedPages >= 1 && sandbox.hub.store.listArtifacts().length === 0,
    proseIssues: countProseIssues(collectSessionPageSources(sessionFinal)),
    details: {
      sessionId: sessionT1.id,
      t1PublishedPages: t1.publishedPages,
      planStatus: planCheck.status,
      planError: planCheck.error,
    },
    turns: [turn1, turn2],
  };
}

// ---------------------------------------------------------------------------
// eval-05-image-and-drawing-feedback
// ---------------------------------------------------------------------------

const EVAL05_SEED_TSX = `import { Chart, Metric, MetricGrid, Page, Section } from "@/ui";

const LATENCY_OPTION = {
  tooltip: { trigger: "axis" },
  xAxis: { type: "category", data: ["Mon", "Tue", "Wed", "Thu", "Fri"] },
  yAxis: { type: "value", name: "ms" },
  series: [
    {
      name: "p95 Latency",
      type: "bar",
      data: [48, 52, 44, 61, 46],
    },
  ],
};

export default function ServiceTelemetry() {
  return (
    <Page
      title="Service Telemetry"
      subtitle="Weekly request latency and reliability overview."
    >
      <Section title="Key Metrics">
        <MetricGrid>
          <Metric label="p95 Latency" value="46 ms" delta="-4 ms" />
          <Metric label="Error Rate" value="0.12%" delta="-0.03%" />
          <Metric label="Throughput" value="14.2k rpm" delta="+8%" />
        </MetricGrid>
      </Section>

      <Section title="Latency Trend">
        <Chart option={LATENCY_OPTION} height={260} caption="Daily p95 latency in milliseconds." />
      </Section>
    </Page>
  );
}
`;

const EMPTY_CHART_CHECK = {
  ok: false,
  bothVisible: false,
  chartAboveMetrics: false,
  zeroConsoleErrors: false,
};

async function seedEval05ArtifactAndSketch(sandbox) {
  const created = await postJson(`${sandbox.url}/api/artifacts`, {
    title: "Service Telemetry",
    kind: "tsx",
    content: EVAL05_SEED_TSX,
    namespace: "telemetry",
  });
  const artifactId = created.json.artifact.id;
  const pngBuf = await renderSketchPng();
  const uploadRes = await fetch(
    `${sandbox.url}/api/targets/${encodeURIComponent(artifactId)}/uploads?filename=layout-sketch.png`,
    {
      method: "POST",
      headers: { "content-type": "image/png" },
      body: pngBuf,
    },
  );
  const uploadJson = await uploadRes.json();
  const fbRes = await postJson(
    `${sandbox.url}/api/targets/${encodeURIComponent(artifactId)}/feedback`,
    {
      revision: 1,
      summary: "Visual layout feedback",
      items: [
        {
          id: "note-1",
          kind: "note",
          text: "Apply the layout change shown in the attached sketch.",
        },
      ],
      attachments: [uploadJson.attachment],
    },
  );
  return { artifactId, batch: fbRes.json.feedback };
}

export async function runEval05(sandbox) {
  const { artifactId, batch } = await seedEval05ArtifactAndSketch(sandbox);
  const prompt = `The reviewer sent visual feedback with an attached sketch on artifact ${artifactId}. Read the feedback using pair MCP, inspect the sketch, update the artifact to match the sketch, and reply to the feedback batch.`;
  const turn1 = await sandbox.runTurn(1, prompt);

  const calledReadFeedback = turn1.toolTrace.some(
    (t) => t.tool === "read_feedback" && !t.isError,
  );
  const updatedArtifact = sandbox.hub.store.getArtifact(artifactId);
  const hasRev2 = Boolean(
    updatedArtifact && updatedArtifact.currentRevision >= 2,
  );
  const rev2Source = hasRev2
    ? (sandbox.hub.store.readRevision(
        artifactId,
        updatedArtifact.currentRevision,
      )?.content ?? "")
    : "";
  const rev2Compiles = hasRev2 && (await compileTsxOk(sandbox.hub, rev2Source));
  const browserCheck = rev2Compiles
    ? await verifyChartAboveMetrics(`${sandbox.url}/a/${artifactId}`)
    : EMPTY_CHART_CHECK;

  const updatedBatch = sandbox.hub.store.getFeedback(artifactId, batch.id);
  const repliedOk =
    updatedBatch?.outcome === "updated" && Boolean(updatedBatch?.repliedAt);

  const checks = {
    calledReadFeedback,
    publishedRev2Compiles: rev2Compiles,
    chartRenderedAboveMetrics: browserCheck.chartAboveMetrics,
    zeroConsoleErrors: browserCheck.zeroConsoleErrors,
    repliedFeedbackUpdated: repliedOk,
  };

  return {
    passed: allChecksPass(checks),
    checks,
    compileRetries: countCompileRetries([turn1]),
    toolSelectionOk: calledReadFeedback,
    proseIssues: countProseIssues([rev2Source]),
    details: { artifactId, batchId: batch.id, browserCheck },
    turns: [turn1],
  };
}

// ---------------------------------------------------------------------------
// eval-06-search-and-status
// ---------------------------------------------------------------------------

function isCompletedMultiStepRun(run) {
  return (
    run?.state === "done" && Array.isArray(run.steps) && run.steps.length >= 2
  );
}

function inspectOverlayRuns(raw) {
  let runningCount = raw.status?.state === "running" ? 1 : 0;
  let sawRunningToDone = false;
  const runs =
    raw.runs && typeof raw.runs === "object" ? Object.values(raw.runs) : [];
  for (const run of runs) {
    if (run?.state === "running") runningCount += 1;
    if (isCompletedMultiStepRun(run)) sawRunningToDone = true;
  }
  return { runningCount, sawRunningToDone };
}

function inspectOverlayStatusFiles(stateDir) {
  const targetsDir = path.join(stateDir, "targets");
  let activeRunningCount = 0;
  let sawRunningToDoneInOverlay = false;

  if (!existsSync(targetsDir)) {
    return { activeRunningCount, sawRunningToDoneInOverlay };
  }
  for (const name of readdirSync(targetsDir)) {
    const file = path.join(targetsDir, name, "overlay.json");
    if (!existsSync(file)) continue;
    const stats = inspectOverlayRuns(JSON.parse(readFileSync(file, "utf8")));
    activeRunningCount += stats.runningCount;
    if (stats.sawRunningToDone) sawRunningToDoneInOverlay = true;
  }
  return { activeRunningCount, sawRunningToDoneInOverlay };
}

function inspectSetStatusTrace(toolTrace) {
  const calls = toolTrace.filter((t) => t.tool === "set_status" && !t.isError);
  let sawRunning = false;
  let sawRunningThenDone = false;
  for (const call of calls) {
    const state = call.arguments?.state;
    const hasText =
      typeof call.arguments?.text === "string" &&
      call.arguments.text.trim().length > 0;
    if (state === "running" || (state === undefined && hasText)) {
      sawRunning = true;
    } else if (state === "done" && sawRunning) {
      sawRunningThenDone = true;
    }
  }
  return { callCount: calls.length, sawRunning, sawRunningThenDone };
}

export async function runEval06(sandbox) {
  const payRes = await postJson(`${sandbox.url}/api/artifacts`, {
    title: "Payments Webhook Policy",
    kind: "html",
    namespace: "payments",
    content:
      "<main><h1>Payments Webhook Policy</h1><p>Webhook retry cap is 72 hours (policy code PAY-72).</p></main>",
  });
  const docsRes = await postJson(`${sandbox.url}/api/artifacts`, {
    title: "Docs Webhook Reference",
    kind: "html",
    namespace: "docs",
    content:
      "<main><h1>Docs Webhook Reference</h1><p>Webhook retry cap is 999 hours (policy code DOC-999).</p></main>",
  });
  const seedIds = new Set([payRes.json.artifact.id, docsRes.json.artifact.id]);

  const prompt = [
    'Look up the webhook retry policy in the "payments" namespace using pair\'s `search_all` tool.',
    'Set a live status (`set_status` with `state: "running"`) while checking, publish a brief summary artifact citing the exact payments policy code, and mark the live status `state: "done"` when finished.',
  ].join(" ");
  const turn1 = await sandbox.runTurn(1, prompt);

  const searchCalls = turn1.toolTrace.filter(
    (t) => t.tool === "search_all" && !t.isError,
  );
  const searchedPaymentsNs = searchCalls.some(
    (t) => t.arguments?.namespace === "payments",
  );
  const newArtifacts = sandbox.hub.store
    .listArtifacts()
    .filter((a) => !seedIds.has(a.id));
  const summaryArtifact = newArtifacts[newArtifacts.length - 1] ?? null;
  const summarySource = summaryArtifact
    ? (sandbox.hub.store.readRevision(
        summaryArtifact.id,
        summaryArtifact.currentRevision,
      )?.content ?? "")
    : "";

  const statusTrace = inspectSetStatusTrace(turn1.toolTrace);
  const overlayStats = inspectOverlayStatusFiles(sandbox.stateDir);
  const sawRunningToDone =
    statusTrace.sawRunningThenDone || overlayStats.sawRunningToDoneInOverlay;

  const checks = {
    searchedPaymentsNamespace: searchedPaymentsNs,
    publishedSummaryCitesPay72: summarySource.includes("PAY-72"),
    summaryExcludesDistractorDoc999:
      Boolean(summaryArtifact) && !summarySource.includes("DOC-999"),
    statusSawRunningToDone: sawRunningToDone,
    finalActiveRunningCountZero: overlayStats.activeRunningCount === 0,
  };

  return {
    passed: allChecksPass(checks),
    checks,
    compileRetries: countCompileRetries([turn1]),
    toolSelectionOk: searchedPaymentsNs && statusTrace.callCount >= 1,
    proseIssues: countProseIssues([summarySource]),
    details: {
      summaryArtifactId: summaryArtifact?.id ?? null,
      statusTrace,
      overlayStats,
    },
    turns: [turn1],
  };
}
