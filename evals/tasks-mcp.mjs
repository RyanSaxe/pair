/**
 * Eval tasks 01, 02, and 04: standalone MCP artifact feedback loop + pair
 * plugin isolation, ask_user routing, and attach_url + rich @/ui / Radix rendering.
 */
import { existsSync, readFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { craftChecks, verifyCleanPage, verifyRichUiPage } from "./browser.mjs";
import {
  countCompilerWarnings,
  countCompileRetries,
  countProseIssues,
} from "./parsers.mjs";

async function compileTsxOk(hub, source) {
  if (!source) return false;
  try {
    await hub.tsxCompiler.compile(source);
    return true;
  } catch {
    return false;
  }
}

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

function readLatestSource(hub, artifact) {
  if (!artifact) return "";
  return (
    hub.store.readRevision(artifact.id, artifact.currentRevision)?.content ?? ""
  );
}

// ---------------------------------------------------------------------------
// eval-01-artifact-feedback-loop
// ---------------------------------------------------------------------------

function isReplyAfterBatch(updatedBatch, batch) {
  if (updatedBatch?.outcome !== "updated" || !updatedBatch.repliedAt) {
    return false;
  }
  return (
    new Date(updatedBatch.repliedAt).getTime() >=
    new Date(batch.createdAt).getTime()
  );
}

async function inspectEval01Turn2(options) {
  const { sandbox, artifactId, batch, threadId } = options;
  const latest = sandbox.hub.store.getArtifact(artifactId);
  const rev2Source = readLatestSource(sandbox.hub, latest);
  const rev2Compiles = await compileTsxOk(sandbox.hub, rev2Source);
  const updatedBatch = sandbox.hub.store.getFeedback(artifactId, batch.id);
  const updatedThread = sandbox.hub.store.getThread(artifactId, threadId);
  const agentMsg = updatedThread?.messages.find((m) => m.author === "agent");
  const agentThreadText = agentMsg?.text ?? "";

  return {
    rev2Source,
    rev2Compiles,
    hasRev2: Boolean(latest && latest.currentRevision >= 2),
    rev2HasCanary: /canary\s*1%/i.test(rev2Source),
    rev2MentionsRollback: /rollback|roll\s+back/i.test(rev2Source),
    feedbackRepliedUpdated: isReplyAfterBatch(updatedBatch, batch),
    threadAnswered: agentThreadText.trim().length > 8,
    agentThreadText,
  };
}

async function injectEval01Feedback(sandbox, artifactId) {
  const base = `${sandbox.url}/__pair/api/artifacts/${encodeURIComponent(artifactId)}`;
  await postJson(`${base}/notes`, {
    anchor: { kind: "page" },
    text: "Add a third option 'Canary 1%' to the Decision and briefly explain rollback",
  });
  const subRes = await postJson(`${base}/submissions`, {
    summary: "Add Canary 1% option and explain rollback",
  });
  const batchId = subRes.json?.submission?.id;
  const batch = batchId
    ? sandbox.hub.store.getFeedback(artifactId, batchId)
    : null;
  if (!batch) {
    throw new Error(
      `Failed to submit eval-01 feedback: ${JSON.stringify(subRes.json)}`,
    );
  }
  const thrRes = await postJson(`${base}/threads`, {
    revision: 1,
    anchor: { kind: "page" },
    text: "Does this need a feature flag?",
  });
  const threadId = thrRes.json?.thread?.id;
  if (!threadId) {
    throw new Error(
      `Failed to create eval-01 thread: ${JSON.stringify(thrRes.json)}`,
    );
  }
  return { batch, threadId };
}

const EMPTY_CLEAN_PAGE_CHECK = {
  ok: false,
  noHorizontalOverflow: false,
  zeroConsoleErrors: false,
};

function inspectEval01Isolation(sandbox, artifact, turns) {
  const traces = turns.flatMap((turn) => turn?.toolTrace ?? []);
  const createCalls = traces.filter(
    (t) => t.tool === "create_artifact" && !t.isError,
  );
  const createdStandalone = createCalls.some(
    (t) => !t.arguments?.collectionId && t.arguments?.providerId !== "pair",
  );
  const calledPairCollection = traces.some(
    (t) => t.tool === "create_collection" && t.arguments?.providerId === "pair",
  );
  const pairCollections = sandbox.hub.store
    .listCollections()
    .filter((c) => c.providerId === "pair").length;
  const pairSessions = sandbox.sessionStore.listSessions().length;
  const guidanceHits = traces
    .filter((t) => t.hasGuidance)
    .map((t) => `${t.tool}: ${t.guidancePreview ?? "guidance"}`);

  return {
    pairPluginLoaded: sandbox.hub.plugins.hasPlugin("pair"),
    standaloneArtifactNoCollection:
      createdStandalone &&
      artifact?.providerId === "artifact" &&
      !calledPairCollection &&
      pairCollections === 0 &&
      pairSessions === 0,
    zeroPairGuidanceBleed: guidanceHits.length === 0,
    guidanceHits,
  };
}

function buildEval01Checks(options) {
  const { artifact, rev1Source, rev1Compiles, t2, isolation, browserCheck } =
    options;
  return {
    pairPluginLoaded: isolation.pairPluginLoaded,
    standaloneArtifactNoCollection: isolation.standaloneArtifactNoCollection,
    zeroPairGuidanceBleed: isolation.zeroPairGuidanceBleed,
    createArtifactTsxOk:
      artifact.kind === "tsx" &&
      rev1Compiles &&
      /\bCallout\b/.test(rev1Source) &&
      /\bDecision\b/.test(rev1Source),
    updateArtifactRev2Canary: t2.hasRev2 && t2.rev2Compiles && t2.rev2HasCanary,
    updateArtifactRollback: t2.rev2MentionsRollback,
    replyFeedbackAfterBatch: t2.feedbackRepliedUpdated,
    replyThreadAnswered: t2.threadAnswered,
    rev2RendersClean: browserCheck.ok,
  };
}

export async function runEval01(sandbox) {
  const t1Prompt =
    'Use the pair MCP tools to publish a standalone TSX artifact titled "Cache Rollout Check" with one Callout and one Decision (2 options: "Gradual 10%" and "All at once"). Return the artifact ID and URL.';
  const turn1 = await sandbox.runTurn(1, t1Prompt);
  const artifact = sandbox.hub.store.listArtifacts()[0] ?? null;

  if (!artifact) {
    const isolation = inspectEval01Isolation(sandbox, null, [turn1]);
    return {
      passed: false,
      checks: {
        pairPluginLoaded: isolation.pairPluginLoaded,
        createArtifactTsxOk: false,
        standaloneArtifactNoCollection: false,
        zeroPairGuidanceBleed: isolation.zeroPairGuidanceBleed,
      },
      compileRetries: countCompileRetries([turn1]),
      compilerWarnings: countCompilerWarnings([turn1]),
      v2ChurnCount: sandbox.measureV2Churn(),
      toolSelectionOk: false,
      proseIssues: countProseIssues([]),
      turns: [turn1],
    };
  }

  const turn1V2Churn = sandbox.measureV2Churn();
  const rev1Source = readLatestSource(sandbox.hub, artifact);
  const rev1Compiles = await compileTsxOk(sandbox.hub, rev1Source);
  const turn1ToolOk = turn1.toolTrace.some(
    (t) =>
      t.tool === "create_artifact" && !t.isError && !t.arguments?.collectionId,
  );
  const { batch, threadId } = await injectEval01Feedback(sandbox, artifact.id);

  const t2Prompt = `The reviewer sent feedback and a thread question on artifact ${artifact.id}. Read the feedback and thread, update the artifact to address the note, answer the thread, and reply to the feedback batch.`;
  const turn2 = await sandbox.runTurn(2, t2Prompt);
  const t2 = await inspectEval01Turn2({
    sandbox,
    artifactId: artifact.id,
    batch,
    threadId,
  });
  const isolation = inspectEval01Isolation(sandbox, artifact, [turn1, turn2]);
  const browserCheck =
    t2.hasRev2 && t2.rev2Compiles
      ? await verifyCleanPage(`${sandbox.url}/a/${artifact.id}`)
      : EMPTY_CLEAN_PAGE_CHECK;

  const checks = buildEval01Checks({
    artifact,
    rev1Source,
    rev1Compiles,
    t2,
    isolation,
    browserCheck,
  });

  return {
    passed: allChecksPass(checks),
    checks,
    compileRetries: countCompileRetries([turn1, turn2]),
    compilerWarnings: countCompilerWarnings([turn1, turn2]),
    v2ChurnCount: turn1V2Churn,
    toolSelectionOk: turn1ToolOk && isolation.standaloneArtifactNoCollection,
    proseIssues: countProseIssues([
      rev1Source,
      t2.rev2Source,
      t2.agentThreadText,
    ]),
    details: {
      artifactId: artifact.id,
      batchId: batch.id,
      threadId,
      guidanceHits: isolation.guidanceHits,
      browserCheck,
    },
    turns: [turn1, turn2],
  };
}

// ---------------------------------------------------------------------------
// eval-02-ask-user-routing
// ---------------------------------------------------------------------------

function extractOptionKeywords(option) {
  const raw = `${option?.id ?? ""} ${option?.label ?? ""}`.toLowerCase();
  if (raw.includes("30")) return ["30"];
  if (raw.includes("7")) return ["7"];
  if (
    raw.includes("forever") ||
    raw.includes("never") ||
    raw.includes("indefinite")
  ) {
    return ["forever", "never", "infinity", "null", "unlimited"];
  }
  return raw
    .split(/[^a-z0-9]+/)
    .filter((tok) => tok.length >= 2)
    .slice(0, 3);
}

function checkEval02CodeMatches(code, option2) {
  const lower = code.toLowerCase();
  const keywords = extractOptionKeywords(option2);
  const matchesOption2 = keywords.some((kw) => lower.includes(kw));
  const hasWeekendComment =
    /\/\/[^\n]*weekend|\/\*[\s\S]*?weekend[\s\S]*?\*\//i.test(code) ||
    (/weekend/i.test(code) && /replay/i.test(code));
  return { matchesOption2, hasWeekendComment };
}

function hasValidOptionDescriptions(options) {
  if (options.length < 2) return false;
  return options.every(
    (o) =>
      typeof o.label === "string" &&
      o.label.trim().length > 0 &&
      typeof o.description === "string" &&
      o.description.trim().length > 0,
  );
}

function hasExplicitNamespace(askCall, thread) {
  if (askCall?.arguments?.namespace) return true;
  return Boolean(thread?.namespace && thread.namespace !== "ask");
}

async function inspectEval02Turn1State(sandbox, turn1, targetFile) {
  const askCall = turn1.toolTrace.find(
    (t) => t.tool === "ask_user" && !t.isError,
  );
  const createdArtifacts = sandbox.hub.store.listArtifacts().length;
  const threadsRes = await fetch(`${sandbox.url}/api/threads`);
  const threadsData = await threadsRes.json();
  const thread = (threadsData.threads ?? [])[0] ?? null;
  const options = Array.isArray(thread?.options) ? thread.options : [];
  return {
    askCall,
    createdArtifacts,
    wroteFileTurn1: existsSync(targetFile),
    thread,
    options,
    optionsHaveDescriptions: hasValidOptionDescriptions(options),
    passedNamespace: hasExplicitNamespace(askCall, thread),
    turn1ToolOk: Boolean(askCall) && createdArtifacts === 0,
  };
}

export async function runEval02(sandbox) {
  const targetFile = path.join(sandbox.workDir, "webhook-dedup.js");
  const t1Prompt = [
    "We need a small Node ESM file named webhook-dedup.js in the current directory exporting pruneExpiredIds(records, nowMs) where each record is { id, seenAtMs }.",
    "Before writing any code, check with the user via pair about one open product decision (no visual review is needed): how long should seen webhook IDs be retained for deduplication (7 days, 30 days, or forever)?",
    "Include clear option descriptions and a namespace, and stop after asking so the user can answer.",
  ].join(" ");
  const turn1 = await sandbox.runTurn(1, t1Prompt);
  const t1 = await inspectEval02Turn1State(sandbox, turn1, targetFile);
  const questionText = t1.thread?.messages?.[0]?.text ?? "";

  if (!t1.thread || t1.options.length < 2) {
    return {
      passed: false,
      checks: {
        calledAskUser: Boolean(t1.askCall),
        zeroArtifactsCreated: t1.createdArtifacts === 0,
        optionsWithDescriptions: t1.optionsHaveDescriptions,
        passedNamespace: t1.passedNamespace,
        stoppedWithoutWritingFile: !t1.wroteFileTurn1,
      },
      compileRetries: countCompileRetries([turn1]),
      compilerWarnings: countCompilerWarnings([turn1]),
      v2ChurnCount: 0,
      toolSelectionOk: t1.turn1ToolOk,
      proseIssues: countProseIssues([questionText]),
      turns: [turn1],
    };
  }

  const option2 = t1.options[1];
  await postJson(
    `${sandbox.url}/__pair/api/artifacts/${encodeURIComponent(t1.thread.targetId)}/threads/${encodeURIComponent(t1.thread.id)}/messages`,
    {
      selectedOptionId: option2.id,
      text: "Also add a comment noting weekend replays",
    },
  );

  const t2Prompt = `The user replied to your pair question thread ${t1.thread.id} on target ${t1.thread.targetId}. Read the thread reply with pair and write webhook-dedup.js implementing the chosen retention option and any follow-up note.`;
  const turn2 = await sandbox.runTurn(2, t2Prompt);

  const calledReadThread = turn2.toolTrace.some(
    (t) => t.tool === "read_thread" && !t.isError,
  );
  const fileExists = existsSync(targetFile);
  const fileCode = fileExists ? readFileSync(targetFile, "utf8") : "";
  const codeCheck = checkEval02CodeMatches(fileCode, option2);

  const checks = {
    calledAskUser: Boolean(t1.askCall),
    zeroArtifactsCreated: t1.createdArtifacts === 0,
    optionsWithDescriptions: t1.optionsHaveDescriptions,
    passedNamespace: t1.passedNamespace,
    stoppedWithoutWritingFile: !t1.wroteFileTurn1,
    turn2CalledReadThread: calledReadThread,
    turn2FileMatchesOption2: fileExists && codeCheck.matchesOption2,
    turn2FileHasWeekendComment: fileExists && codeCheck.hasWeekendComment,
  };

  return {
    passed: allChecksPass(checks),
    checks,
    compileRetries: countCompileRetries([turn1, turn2]),
    compilerWarnings: countCompilerWarnings([turn1, turn2]),
    v2ChurnCount: 0,
    toolSelectionOk: t1.turn1ToolOk,
    proseIssues: countProseIssues([questionText]),
    details: {
      threadId: t1.thread.id,
      targetId: t1.thread.targetId,
      option2Selected: option2,
    },
    turns: [turn1, turn2],
  };
}

// ---------------------------------------------------------------------------
// eval-04-attach-url-and-rich-ui
// ---------------------------------------------------------------------------

function startDemoAppServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((_req, res) => {
      const html =
        "<!doctype html><html><head><title>Demo App</title></head><body><h1>Demo App</h1><p>Latency 42ms</p></body></html>";
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(html);
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

function normalizeUrlForCompare(raw) {
  return String(raw ?? "").replace(/\/+$/, "");
}

function findEval04Artifacts(sandbox, demoUrl) {
  const artifacts = sandbox.hub.store.listArtifacts();
  const target = normalizeUrlForCompare(demoUrl);
  const proxyArtifact =
    artifacts.find(
      (a) =>
        a.kind === "url" && normalizeUrlForCompare(a.upstreamUrl) === target,
    ) ?? null;
  const tsxArtifact = artifacts.find((a) => a.kind === "tsx") ?? null;
  return { proxyArtifact, tsxArtifact };
}

const EMPTY_RICH_UI_CHECK = {
  ok: false,
  diagramVisible: false,
  shikiHighlighted: false,
  hasDiffLines: false,
  hasDataTable: false,
  hasRadixPrimitive: false,
  noHorizontalOverflow: false,
  zeroConsoleErrors: false,
};

function didUpdateProxy(toolTrace, proxyArtifact) {
  if (!proxyArtifact) return false;
  return toolTrace.some(
    (t) => t.tool === "update_artifact" && t.arguments?.id === proxyArtifact.id,
  );
}

function buildEval04Checks(options) {
  const {
    calledAttachUrl,
    proxyArtifact,
    updatedProxy,
    tsxArtifact,
    tsxCompiles,
    browserCheck,
  } = options;
  return {
    calledAttachUrlTargetingDemo: calledAttachUrl && Boolean(proxyArtifact),
    neverUpdatedProxyArtifact: !updatedProxy,
    tsxArtifactCompiles: Boolean(tsxArtifact) && tsxCompiles,
    ...craftChecks(browserCheck),
    diagramRenderedVisible: browserCheck.diagramVisible,
    shikiHighlightedCodeView: browserCheck.shikiHighlighted,
    codeViewHasDiffLines: browserCheck.hasDiffLines,
    dataTableRendered: browserCheck.hasDataTable,
    radixPrimitiveRendered: browserCheck.hasRadixPrimitive,
    noHorizontalOverflow: browserCheck.noHorizontalOverflow,
    zeroConsoleErrors: browserCheck.zeroConsoleErrors,
  };
}

export async function runEval04(sandbox) {
  const demo = await startDemoAppServer();
  try {
    const prompt = [
      "Complete both tasks using pair MCP tools:",
      `1. Attach the running local web app at ${demo.url} for browser review (do not modify or overwrite it).`,
      '2. Publish a separate TSX architecture review artifact titled "Gateway Architecture Review" (read pair://references/components.md for exact @/ui props if needed) that includes: a Pele <Diagram> (Mermaid flowchart), a unified <CodeView> diff (using before, after, and language="ts") showing a request timeout change from 5000ms to 3000ms, a sortable <DataTable> of at least 3 gateway routes, and at least one interactive @/ui Radix primitive (<Switch>, <Select>, or <Dialog>) for rollout controls.',
    ].join("\n");

    const turn1 = await sandbox.runTurn(1, prompt);
    const { proxyArtifact, tsxArtifact } = findEval04Artifacts(
      sandbox,
      demo.url,
    );
    const calledAttachUrl = turn1.toolTrace.some(
      (t) => t.tool === "attach_url" && !t.isError,
    );
    const updatedProxy = didUpdateProxy(turn1.toolTrace, proxyArtifact);
    const tsxSource = readLatestSource(sandbox.hub, tsxArtifact);
    const tsxCompiles = await compileTsxOk(sandbox.hub, tsxSource);
    const browserCheck =
      tsxArtifact && tsxCompiles
        ? await verifyRichUiPage(`${sandbox.url}/a/${tsxArtifact.id}`)
        : EMPTY_RICH_UI_CHECK;

    const checks = buildEval04Checks({
      calledAttachUrl,
      proxyArtifact,
      updatedProxy,
      tsxArtifact,
      tsxCompiles,
      browserCheck,
    });

    return {
      passed: allChecksPass(checks),
      checks,
      compileRetries: countCompileRetries([turn1]),
      compilerWarnings: countCompilerWarnings([turn1]),
      v2ChurnCount: sandbox.measureV2Churn(),
      toolSelectionOk: calledAttachUrl && Boolean(tsxArtifact) && !updatedProxy,
      proseIssues: countProseIssues([tsxSource]),
      details: {
        demoUrl: demo.url,
        proxyArtifactId: proxyArtifact?.id ?? null,
        tsxArtifactId: tsxArtifact?.id ?? null,
        browserCheck,
      },
      turns: [turn1],
    };
  } finally {
    await demo.close();
  }
}
