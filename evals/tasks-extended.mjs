/**
 * Eval tasks 03, 05, and 06: pure-MCP /pair session + Plan workflow,
 * visual sketch feedback comprehension, and search_all + Tailwind v4 HTML + set_status.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  craftChecks,
  renderSketchPng,
  verifyChartAboveMetrics,
  verifyPairSessionPages,
  verifyTailwindHtmlPage,
} from "./browser.mjs";
import {
  countCompilerWarnings,
  countCompileRetries,
  countProseIssues,
  findRemovedPairCliCalls,
} from "./parsers.mjs";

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
// eval-03-pair-mcp-session-and-plan
// ---------------------------------------------------------------------------

function getLatestRoundPublishedPages(session) {
  const rounds = session?.rounds ?? [];
  const latest = rounds.find((r) => r.number === session?.round) ?? rounds[0];
  return (latest?.pages ?? []).filter(
    (p) => p.status === "published" && p.content.trim().length > 0,
  );
}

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

function snapshotSession(session) {
  return {
    publishedPages: countPublishedPages(session),
    agreedOk: hasAgreedContent(session),
    proposalOk: (session?.proposals?.length ?? 0) >= 1,
  };
}

const PAIR_SESSION_TOOLS = new Set([
  "create_collection",
  "update_collection",
  "create_artifact",
  "update_artifact",
  "read_feedback",
  "reply_feedback",
  "read_thread",
  "reply_thread",
]);

function inspectEval03ToolTrace(turns, sessionId) {
  const traces = turns.flatMap((turn) => turn?.toolTrace ?? []);
  const calledCreateCollectionPair = traces.some(
    (t) =>
      t.tool === "create_collection" &&
      !t.isError &&
      t.arguments?.providerId === "pair",
  );
  const calledUpdateCollection = traces.some(
    (t) => t.tool === "update_collection" && !t.isError,
  );
  const usedCreateArtifactWithCollectionPage = traces.some(
    (t) =>
      t.tool === "create_artifact" &&
      !t.isError &&
      Boolean(t.arguments?.collectionId) &&
      Boolean(t.arguments?.pageId) &&
      (!sessionId || t.arguments?.collectionId === sessionId),
  );
  const guidanceCalls = traces.filter(
    (t) => !t.isError && PAIR_SESSION_TOOLS.has(t.tool) && t.hasGuidance,
  );
  const removedCliCalls = findRemovedPairCliCalls(turns);
  return {
    calledCreateCollectionPair,
    calledUpdateCollection,
    usedCreateArtifactWithCollectionPage,
    afterToolGuidanceReturned: guidanceCalls.length > 0,
    guidanceCallCount: guidanceCalls.length,
    removedCliCalls,
    noRemovedPairCliCalls: removedCliCalls.length === 0,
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

const EMPTY_SESSION_BROWSER_CHECK = {
  ok: false,
  agreedOk: false,
  pagesOk: false,
  zeroConsoleErrors: false,
  noHorizontalOverflow: false,
};

function buildEval03Checks(options) {
  const { t1, sessionFinal, traceStats, planValid, repliedOk, browserCheck } =
    options;
  const finalSnap = snapshotSession(sessionFinal);
  return {
    calledCreateCollectionPair: traceStats.calledCreateCollectionPair,
    agreedUpdated: t1.agreedOk || finalSnap.agreedOk,
    usedCreateArtifactWithCollectionPage:
      traceStats.usedCreateArtifactWithCollectionPage,
    twoPagesPublished: t1.publishedPages >= 2 || finalSnap.publishedPages >= 2,
    workProposalRecorded: t1.proposalOk || finalSnap.proposalOk,
    afterToolGuidanceReturned: traceStats.afterToolGuidanceReturned,
    planBundleValidZeroDecisions: planValid,
    repliedFeedbackUpdated: repliedOk,
    ...craftChecks(browserCheck),
    sessionPagesRenderClean: browserCheck.ok,
    noRemovedPairCliCalls: traceStats.noRemovedPairCliCalls,
  };
}

async function injectEval03Feedback(sandbox, session) {
  const base = `${sandbox.url}/__pair/api/artifacts/${encodeURIComponent(session.id)}`;
  await postJson(`${base}/notes`, {
    anchor: { kind: "page" },
    text: "Decision settled: use per-API-key rate limiting. Update Agreed, remove all open decisions from the round pages, transition to plan phase via update_collection, and reply to this feedback batch.",
  });
  const subRes = await postJson(`${base}/submissions`, {
    summary: "Decision settled: use per-API-key rate limiting",
  });
  return subRes.json?.submission?.id ?? null;
}

async function verifyEval03FinalState(options) {
  const { sandbox, sessionT1, batchId, turns } = options;
  const sessionFinal = sandbox.sessionStore.getSession(sessionT1.id);
  const planCheck = await fetchPlanCheck(sandbox, sessionT1.id);
  const traceStats = inspectEval03ToolTrace(turns, sessionT1.id);
  const updatedBatch = batchId
    ? sandbox.hub.store.getFeedback(sessionT1.id, batchId)
    : null;
  const repliedOk =
    updatedBatch?.outcome === "updated" && Boolean(updatedBatch?.repliedAt);
  const publishedPages = getLatestRoundPublishedPages(
    sessionFinal ?? sessionT1,
  );
  const browserCheck =
    publishedPages.length > 0
      ? await verifyPairSessionPages(
          sandbox.url,
          sessionT1.id,
          publishedPages.map((p) => p.id),
        )
      : EMPTY_SESSION_BROWSER_CHECK;
  const standaloneArtifactCount = sandbox.hub.store
    .listArtifacts()
    .filter((a) => a.providerId === "artifact").length;
  return {
    sessionFinal,
    planCheck,
    traceStats,
    repliedOk,
    browserCheck,
    standaloneArtifactCount,
  };
}

export async function runEval03(sandbox) {
  const t1Prompt = [
    "Run a /pair session using ONLY pair-mcp tools (do not run pair CLI session commands like pair guide, pair start, or pair publish).",
    '1. Call create_collection with providerId: "pair" and title "API Rate Limiter Rollout" for a 2-part task: quota policy and burst handling, with one open decision (per-IP vs per-API-key limiting).',
    "2. Call update_collection to populate metadata.agreed with the task summary and record one follow-up work proposal in metadata.proposals.",
    "3. Publish 2 round pages by calling create_artifact with collectionId and pageId: one TSX page covering quota policy with an open Decision component, and one page (kind tsx or html) covering burst handling.",
    '4. Call set_status with targetId set to the collectionId while working and set state to "done" when ready. Return the collectionId.',
  ].join(" ");

  const turn1 = await sandbox.runTurn(1, t1Prompt);
  const sessionT1 = sandbox.sessionStore.listSessions()[0] ?? null;

  if (!sessionT1) {
    const traceStats = inspectEval03ToolTrace([turn1], null);
    return {
      passed: false,
      checks: {
        calledCreateCollectionPair: false,
        noRemovedPairCliCalls: traceStats.noRemovedPairCliCalls,
      },
      compileRetries: countCompileRetries([turn1]),
      compilerWarnings: countCompilerWarnings([turn1]),
      v2ChurnCount: sandbox.measureV2Churn(),
      toolSelectionOk: false,
      proseIssues: countProseIssues([]),
      details: { removedCliCalls: traceStats.removedCliCalls },
      turns: [turn1],
    };
  }

  const turn1V2Churn = sandbox.measureV2Churn();
  const t1 = snapshotSession(sessionT1);
  const batchId = await injectEval03Feedback(sandbox, sessionT1);
  const t2Prompt = [
    `The reviewer sent feedback on pair session ${sessionT1.id}.`,
    'Use ONLY pair-mcp tools (no pair CLI session commands): call read_feedback for this collectionId, update Agreed via update_collection with the settled per-API-key decision, revise the round page(s) to remove all open Decision components, transition to plan phase with update_collection({ collectionId, metadata: { phase: "plan" } }), and close the feedback batch with reply_feedback (outcome: "updated").',
  ].join(" ");
  const turn2 = await sandbox.runTurn(2, t2Prompt);

  const fin = await verifyEval03FinalState({
    sandbox,
    sessionT1,
    batchId,
    turns: [turn1, turn2],
  });
  const checks = buildEval03Checks({
    t1,
    sessionFinal: fin.sessionFinal,
    traceStats: fin.traceStats,
    planValid: fin.planCheck.valid,
    repliedOk: fin.repliedOk,
    browserCheck: fin.browserCheck,
  });

  return {
    passed: allChecksPass(checks),
    checks,
    compileRetries: countCompileRetries([turn1, turn2]),
    compilerWarnings: countCompilerWarnings([turn1, turn2]),
    v2ChurnCount: turn1V2Churn,
    toolSelectionOk:
      fin.traceStats.calledCreateCollectionPair &&
      fin.traceStats.usedCreateArtifactWithCollectionPage &&
      fin.traceStats.noRemovedPairCliCalls &&
      fin.standaloneArtifactCount === 0,
    proseIssues: countProseIssues(collectSessionPageSources(fin.sessionFinal)),
    details: {
      sessionId: sessionT1.id,
      t1PublishedPages: t1.publishedPages,
      guidanceCallCount: fin.traceStats.guidanceCallCount,
      removedCliCalls: fin.traceStats.removedCliCalls,
      standaloneArtifactCount: fin.standaloneArtifactCount,
      planStatus: fin.planCheck.status,
      planError: fin.planCheck.error,
      browserCheck: fin.browserCheck,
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
  const created = sandbox.hub.store.createArtifact({
    title: "Service Telemetry",
    kind: "tsx",
    content: EVAL05_SEED_TSX,
    namespace: "telemetry",
  });
  sandbox.hub.indexDb.rebuild();
  const artifactId = created.id;
  const base = `${sandbox.url}/__pair/api/artifacts/${encodeURIComponent(artifactId)}`;
  const pngBuf = await renderSketchPng();
  const uploadRes = await fetch(`${base}/assets?filename=layout-sketch.png`, {
    method: "POST",
    headers: { "content-type": "image/png" },
    body: pngBuf,
  });
  const uploaded = await uploadRes.json();
  await postJson(`${base}/notes`, {
    anchor: { kind: "page" },
    text: "Apply the layout change shown in the attached sketch.",
    attachments: [uploaded],
  });
  const subRes = await postJson(`${base}/submissions`, {
    summary: "Visual layout feedback",
  });
  const batchId = subRes.json?.submission?.id;
  const batch = batchId
    ? sandbox.hub.store.getFeedback(artifactId, batchId)
    : null;
  if (!batch) {
    throw new Error(
      `Failed to submit eval-05 feedback: ${JSON.stringify(subRes.json)}`,
    );
  }
  return { artifactId, batch };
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
    compilerWarnings: countCompilerWarnings([turn1]),
    v2ChurnCount: sandbox.measureV2Churn(new Set(), 2),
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

const EMPTY_TAILWIND_CHECK = {
  ok: false,
  utilitiesVerified: false,
  hasGridUtility: false,
  hasRoundedUtility: false,
  hasBgUtility: false,
  hasBgCardUtility: false,
  noHorizontalOverflow: false,
  zeroConsoleErrors: false,
};

async function seedEval06Artifacts(sandbox) {
  const pay = sandbox.hub.store.createArtifact({
    title: "Payments Webhook Policy",
    kind: "html",
    namespace: "payments",
    content:
      "<main><h1>Payments Webhook Policy</h1><p>Webhook retry cap is 72 hours (policy code PAY-72).</p></main>",
  });
  const docs = sandbox.hub.store.createArtifact({
    title: "Docs Webhook Reference",
    kind: "html",
    namespace: "docs",
    content:
      "<main><h1>Docs Webhook Reference</h1><p>Webhook retry cap is 999 hours (policy code DOC-999).</p></main>",
  });
  sandbox.hub.indexDb.rebuild();
  return new Set([pay.id, docs.id]);
}

async function inspectEval06Summary(sandbox, seedIds) {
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
  const tailwindCheck =
    summaryArtifact?.kind === "html"
      ? await verifyTailwindHtmlPage(`${sandbox.url}/a/${summaryArtifact.id}`)
      : EMPTY_TAILWIND_CHECK;
  return { summaryArtifact, summarySource, tailwindCheck };
}

export async function runEval06(sandbox) {
  const seedIds = await seedEval06Artifacts(sandbox);
  const prompt = [
    'Look up the webhook retry policy in the "payments" namespace using pair\'s `search_all` tool.',
    'Set a live status (`set_status` with `state: "running"`) while checking, publish a brief HTML artifact (`kind: "html"`) styled with Tailwind v4 utility classes (using `grid`, `bg-card`, `rounded-lg`, and `p-4`) citing the exact payments policy code, and mark the live status `state: "done"` when finished.',
  ].join(" ");
  const turn1 = await sandbox.runTurn(1, prompt);

  const searchedPaymentsNs = turn1.toolTrace.some(
    (t) =>
      t.tool === "search_all" &&
      !t.isError &&
      t.arguments?.namespace === "payments",
  );
  const { summaryArtifact, summarySource, tailwindCheck } =
    await inspectEval06Summary(sandbox, seedIds);
  const statusTrace = inspectSetStatusTrace(turn1.toolTrace);
  const overlayStats = inspectOverlayStatusFiles(sandbox.stateDir);
  const sawRunningToDone =
    statusTrace.sawRunningThenDone || overlayStats.sawRunningToDoneInOverlay;

  const checks = {
    searchedPaymentsNamespace: searchedPaymentsNs,
    publishedHtmlSummaryCitesPay72:
      summaryArtifact?.kind === "html" && summarySource.includes("PAY-72"),
    summaryExcludesDistractorDoc999:
      Boolean(summaryArtifact) && !summarySource.includes("DOC-999"),
    tailwindComputedStylesVerified: tailwindCheck.utilitiesVerified,
    noHorizontalOverflow: tailwindCheck.noHorizontalOverflow,
    zeroConsoleErrors: tailwindCheck.zeroConsoleErrors,
    statusSawRunningToDone: sawRunningToDone,
    finalActiveRunningCountZero: overlayStats.activeRunningCount === 0,
  };

  return {
    passed: allChecksPass(checks),
    checks,
    compileRetries: countCompileRetries([turn1]),
    compilerWarnings: countCompilerWarnings([turn1]),
    v2ChurnCount: sandbox.measureV2Churn(seedIds),
    toolSelectionOk: searchedPaymentsNs && statusTrace.callCount >= 1,
    proseIssues: countProseIssues([summarySource]),
    details: {
      summaryArtifactId: summaryArtifact?.id ?? null,
      statusTrace,
      overlayStats,
      tailwindCheck,
    },
    turns: [turn1],
  };
}
