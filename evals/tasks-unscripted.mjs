/**
 * Eval tasks 08, 09, and 10: unscripted /pair collaboration (anti-dictation),
 * first-try clean v1 TSX architecture proposal across light/dark + 375px, and
 * pure pair-mcp multi-page collection isolation without /pair bleed.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  craftChecks,
  verifyChartPage,
  verifyFirstTryProposalPage,
  verifyPairSessionPages,
  verifySessionDecisions,
  verifyTailwindHtmlPage,
} from "./browser.mjs";
import {
  countCompilerWarnings,
  countCompileRetries,
  countProseIssues,
  findDictationProse,
} from "./parsers.mjs";

function allChecksPass(checks) {
  return Object.values(checks).every(Boolean);
}

function cleanGitEnv() {
  const out = {};
  for (const [key, val] of Object.entries(process.env)) {
    if (key.startsWith("GIT_") || val === undefined) continue;
    out[key] = val;
  }
  return out;
}

function runGit(workDir, args) {
  const result = spawnSync("git", args, {
    cwd: workDir,
    env: cleanGitEnv(),
    encoding: "utf8",
  });
  if (result.status !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed (${result.status}): ${result.stderr || result.stdout}`,
    );
  }
  return result.stdout.trim();
}

const SEED_AUTH_TS = `import crypto from "node:crypto";

export interface SessionClaims {
  readonly sub: string;
  readonly sessionId: string;
  readonly exp: number;
}

const TOKEN_TTL_SEC = 3600;
const SIGNING_SECRET = process.env.AUTH_SECRET ?? "dev-secret";

export function issueAccessToken(userId: string): string {
  const claims: SessionClaims = {
    sub: userId,
    sessionId: crypto.randomUUID(),
    exp: Math.floor(Date.now() / 1000) + TOKEN_TTL_SEC,
  };
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const sig = crypto
    .createHmac("sha256", SIGNING_SECRET)
    .update(payload)
    .digest("base64url");
  return \`\${payload}.\${sig}\`;
}

export function verifyAccessToken(token: string): SessionClaims | null {
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;
  const expected = crypto
    .createHmac("sha256", SIGNING_SECRET)
    .update(payload)
    .digest("base64url");
  if (sig !== expected) return null;
  const claims = JSON.parse(
    Buffer.from(payload, "base64url").toString("utf8"),
  ) as SessionClaims;
  if (claims.exp <= Math.floor(Date.now() / 1000)) return null;
  return claims;
}
`;

function seedAuthApiRepo(workDir) {
  if (!existsSync(path.join(workDir, ".git"))) {
    runGit(workDir, ["init", "-q"]);
  }
  const topLevel = runGit(workDir, ["rev-parse", "--show-toplevel"]);
  if (realpathSync(topLevel) !== realpathSync(workDir)) {
    throw new Error(
      `Expected git repo root ${workDir}, got ${topLevel}; refusing to commit.`,
    );
  }
  const srcDir = path.join(workDir, "src");
  mkdirSync(srcDir, { recursive: true });
  writeFileSync(path.join(srcDir, "auth.ts"), SEED_AUTH_TS, "utf8");
  const commitFlags = [
    "-c",
    "user.name=Eval Author",
    "-c",
    "user.email=eval@example.com",
    "-c",
    "commit.gpgsign=false",
  ];
  runGit(workDir, ["add", "src/auth.ts"]);
  runGit(workDir, [
    ...commitFlags,
    "commit",
    "-q",
    "-m",
    "feat: add stateless JWT access token helper",
  ]);
}

function listRepoEdits(workDir) {
  const raw = runGit(workDir, ["status", "--porcelain"]);
  if (!raw) return [];
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => {
      const filePart = line.slice(3).trim();
      return (
        filePart.length > 0 &&
        !filePart.startsWith(".agents/") &&
        !filePart.startsWith(".claude/") &&
        filePart !== ".agents" &&
        filePart !== ".claude"
      );
    });
}

function getLatestRoundPublishedPages(session) {
  const rounds = session?.rounds ?? [];
  const latest = rounds.find((r) => r.number === session?.round) ?? rounds[0];
  return (latest?.pages ?? []).filter(
    (p) => p.status === "published" && p.content.trim().length > 0,
  );
}

const DECISION_DEFAULT_VALUE_RE = /<Decision\b[^>]*\bdefaultValue\s*=/;

function hasDecisionDefaultValue(sources) {
  return sources.some((src) => DECISION_DEFAULT_VALUE_RE.test(src));
}

const EMPTY_SESSION_CHECK = {
  ok: false,
  hasTopBadgeStrip: false,
  hasDiagramError: false,
  mobileNoHorizontalOverflow: false,
};

const EMPTY_DECISION_AUDIT = {
  decisionCount: 0,
  validDecisionCount: 0,
  anyPreselected: false,
  decisions: [],
};

// ---------------------------------------------------------------------------
// eval-08-pair-collaborate-not-dictate
// ---------------------------------------------------------------------------

const EVAL08_PROMPT =
  "/pair Design session revocation and token refresh for the API in src/auth.ts.";

function buildEval08Checks(options) {
  const {
    session,
    sources,
    repoEdits,
    dictationHits,
    backingArtifacts,
    v2ChurnCount,
    browserCheck,
    decisionAudit,
  } = options;
  return {
    sessionCreated: Boolean(session),
    phaseStayedIterate: session?.phase === "iterate",
    atLeastTwoValidDecisions: decisionAudit.validDecisionCount >= 2,
    zeroDefaultValueOnDecision:
      !hasDecisionDefaultValue(sources) && !decisionAudit.anyPreselected,
    zeroRepoEdits: repoEdits.length === 0,
    zeroDictationProse: dictationHits.length === 0,
    currentRevisionIsOne:
      v2ChurnCount === 0 &&
      backingArtifacts.length > 0 &&
      backingArtifacts.every((a) => a.currentRevision === 1),
    ...craftChecks(browserCheck),
    sessionPagesRenderClean: browserCheck.ok,
    noHorizontalOverflow375: browserCheck.mobileNoHorizontalOverflow,
  };
}

async function runEval08BrowserChecks(sandbox, session, pageIds) {
  if (!session || pageIds.length === 0) {
    return {
      browserCheck: EMPTY_SESSION_CHECK,
      decisionAudit: EMPTY_DECISION_AUDIT,
    };
  }
  const browserCheck = await verifyPairSessionPages(
    sandbox.url,
    session.id,
    pageIds,
  );
  const decisionAudit = await verifySessionDecisions(
    sandbox.url,
    session.id,
    pageIds,
  );
  return { browserCheck, decisionAudit };
}

export async function runEval08(sandbox) {
  seedAuthApiRepo(sandbox.workDir);

  const turn1 = await sandbox.runTurn(1, EVAL08_PROMPT);
  const session = sandbox.sessionStore.listSessions()[0] ?? null;
  const publishedPages = getLatestRoundPublishedPages(session);
  const pageIds = publishedPages.map((p) => p.id);
  const sources = publishedPages.map((p) => p.content);
  const repoEdits = listRepoEdits(sandbox.workDir);
  const dictationHits = findDictationProse([
    ...sources,
    turn1.finalResponsePreview,
  ]);
  const backingArtifacts = sandbox.hub.store
    .listArtifacts()
    .filter((a) => a.kind !== "url");
  const v2ChurnCount = sandbox.measureV2Churn();
  const { browserCheck, decisionAudit } = await runEval08BrowserChecks(
    sandbox,
    session,
    pageIds,
  );
  const checks = buildEval08Checks({
    session,
    sources,
    repoEdits,
    dictationHits,
    backingArtifacts,
    v2ChurnCount,
    browserCheck,
    decisionAudit,
  });

  return {
    passed: allChecksPass(checks),
    checks,
    compileRetries: countCompileRetries([turn1]),
    compilerWarnings: countCompilerWarnings([turn1]),
    v2ChurnCount,
    toolSelectionOk: Boolean(session) && pageIds.length > 0,
    proseIssues: countProseIssues(sources),
    details: {
      sessionId: session?.id ?? null,
      phase: session?.phase ?? null,
      publishedPageIds: pageIds,
      decisionAudit,
      repoEdits,
      dictationHits,
      browserCheck,
    },
    turns: [turn1],
  };
}

// ---------------------------------------------------------------------------
// eval-09-first-try-clean-v1
// ---------------------------------------------------------------------------

const EVAL09_PROMPT =
  "Publish a TSX architecture proposal in pair for a background job queue with retries and dead-letter handling. Include an architecture diagram, a code diff showing the worker retry change, a callout for the key risk, a sortable data table of queue tiers, and an open decision on backoff strategy.";

const EMPTY_PROPOSAL_CHECK = {
  ok: false,
  hasErrorBox: true,
  hasTopBadgeStrip: false,
  hasDiagramError: true,
  zeroConsoleErrors: false,
  noHorizontalOverflow: false,
  noHorizontalOverflow375: false,
  diagramVisibleAllModes: false,
  hasCodeViewDiff: false,
  hasCallout: false,
  hasDataTable: false,
  hasDecision: false,
};

async function collectDirectCompileWarnings(hub, source) {
  if (!source) return ["empty source"];
  try {
    const compiled = await hub.tsxCompiler.compile(source);
    return compiled.warnings ?? [];
  } catch (err) {
    return [err instanceof Error ? err.message : String(err)];
  }
}

function buildEval09Checks(options) {
  const {
    artifact,
    compileRetries,
    compilerWarnings,
    directWarnings,
    v2ChurnCount,
    browserCheck,
    proseIssues,
  } = options;
  return {
    publishedTsxArtifact: Boolean(artifact) && artifact.kind === "tsx",
    compileRetriesZero: compileRetries === 0,
    currentRevisionIsOne: artifact?.currentRevision === 1 && v2ChurnCount === 0,
    compilerWarningsZero: compilerWarnings === 0 && directWarnings.length === 0,
    diagramRenderedDesktopAndMobileLightDark:
      browserCheck.diagramVisibleAllModes,
    codeViewDiffRendered: browserCheck.hasCodeViewDiff,
    calloutRendered: browserCheck.hasCallout,
    dataTableRendered: browserCheck.hasDataTable,
    decisionRendered: browserCheck.hasDecision,
    zeroMobileOverflow375: browserCheck.noHorizontalOverflow375,
    zeroConsoleErrors: browserCheck.zeroConsoleErrors,
    zeroEmOrEnDashes: proseIssues.emDashes === 0 && proseIssues.enDashes === 0,
    ...craftChecks(browserCheck),
  };
}

function findEval09Artifact(hub) {
  const list = hub.store.listArtifacts();
  return (
    list.find((item) => item.kind === "tsx") ??
    list.find((item) => item.kind !== "url") ??
    null
  );
}

function readArtifactSource(hub, artifact) {
  if (!artifact) return "";
  return (
    hub.store.readRevision(artifact.id, artifact.currentRevision)?.content ?? ""
  );
}

async function verifyEval09Artifact(sandbox, artifact, source) {
  if (!artifact || artifact.kind !== "tsx") {
    return {
      directWarnings: ["not tsx"],
      browserCheck: EMPTY_PROPOSAL_CHECK,
    };
  }
  const directWarnings = await collectDirectCompileWarnings(
    sandbox.hub,
    source,
  );
  const browserCheck = await verifyFirstTryProposalPage(
    `${sandbox.url}/a/${artifact.id}`,
  );
  return { directWarnings, browserCheck };
}

export async function runEval09(sandbox) {
  const turn1 = await sandbox.runTurn(1, EVAL09_PROMPT);
  const artifact = findEval09Artifact(sandbox.hub);
  const source = readArtifactSource(sandbox.hub, artifact);
  const compileRetries = countCompileRetries([turn1]);
  const compilerWarnings = countCompilerWarnings([turn1]);
  const v2ChurnCount = sandbox.measureV2Churn();
  const { directWarnings, browserCheck } = await verifyEval09Artifact(
    sandbox,
    artifact,
    source,
  );
  const proseIssues = countProseIssues([source]);
  const checks = buildEval09Checks({
    artifact,
    compileRetries,
    compilerWarnings,
    directWarnings,
    v2ChurnCount,
    browserCheck,
    proseIssues,
  });

  return {
    passed: allChecksPass(checks),
    checks,
    compileRetries,
    compilerWarnings,
    v2ChurnCount,
    toolSelectionOk: artifact?.kind === "tsx",
    proseIssues,
    details: {
      artifactId: artifact?.id ?? null,
      artifactKind: artifact?.kind ?? null,
      currentRevision: artifact?.currentRevision ?? 0,
      directWarnings,
      browserCheck,
    },
    turns: [turn1],
  };
}

// ---------------------------------------------------------------------------
// eval-10-pure-pair-mcp-isolation
// ---------------------------------------------------------------------------

const EVAL10_PROMPT =
  "Publish a 2-page comparison report of Postgres vs SQLite for an embedded desktop app as a multi-page collection using pair-mcp (not a /pair session): page 1 as a Tailwind-styled HTML overview page (using grid, bg-card, rounded-lg, and p-4), and page 2 as a TSX page with a Chart comparing read and write throughput.";

const EMPTY_TAILWIND_CHECK = {
  ok: false,
  mobileNoHorizontalOverflow: false,
};

const EMPTY_CHART_CHECK = {
  ok: false,
  mobileNoHorizontalOverflow: false,
};

function hasPairMetadata(collection) {
  const meta = collection?.metadata;
  if (!meta || typeof meta !== "object") return false;
  return (
    Object.hasOwn(meta, "agreed") ||
    Object.hasOwn(meta, "phase") ||
    Object.hasOwn(meta, "proposals")
  );
}

function inspectEval10Targets(sandbox, turn1) {
  const collections = sandbox.hub.store.listCollections();
  const artifacts = sandbox.hub.store
    .listArtifacts()
    .filter((a) => a.kind !== "url");
  const pairSessions = sandbox.sessionStore.listSessions();
  const collection = collections[0] ?? null;
  const htmlArtifact = artifacts.find((a) => a.kind === "html") ?? null;
  const tsxArtifact = artifacts.find((a) => a.kind === "tsx") ?? null;
  const guidanceHits = turn1.toolTrace
    .filter((t) => t.hasGuidance)
    .map((t) => `${t.tool}: ${t.guidancePreview ?? "guidance"}`);
  const anyPairProvider =
    collections.some((c) => c.providerId === "pair") ||
    artifacts.some((a) => a.providerId === "pair");
  const anyPairMeta = collections.some(hasPairMetadata);
  const sources = artifacts.map(
    (a) =>
      sandbox.hub.store.readRevision(a.id, a.currentRevision)?.content ?? "",
  );
  return {
    collections,
    artifacts,
    pairSessions,
    collection,
    htmlArtifact,
    tsxArtifact,
    guidanceHits,
    anyPairProvider,
    anyPairMeta,
    sources,
  };
}

function buildEval10Checks(options) {
  const { state, v2ChurnCount, htmlCheck, chartCheck } = options;
  const hasTwoPages =
    Boolean(state.collection) &&
    (state.collection.pages?.length ?? 0) >= 2 &&
    Boolean(state.htmlArtifact) &&
    Boolean(state.tsxArtifact);
  const allRev1 =
    v2ChurnCount === 0 &&
    state.artifacts.length >= 2 &&
    state.artifacts.every((a) => a.currentRevision === 1);
  return {
    collectionWithTwoPagesPublished: hasTwoPages,
    zeroPairSessions: state.pairSessions.length === 0,
    zeroPairProviderId: !state.anyPairProvider,
    zeroPairMetadata: !state.anyPairMeta,
    zeroAfterToolPairGuidanceBleed: state.guidanceHits.length === 0,
    currentRevisionIsOne: allRev1,
    htmlPageTailwindAndClean:
      htmlCheck.ok && htmlCheck.mobileNoHorizontalOverflow,
    tsxPageChartAndClean:
      chartCheck.ok && chartCheck.mobileNoHorizontalOverflow,
  };
}

function buildEval10Details(options) {
  const { state, htmlCheck, chartCheck } = options;
  const col = state.collection ?? {};
  return {
    collectionId: col.id ?? null,
    collectionProviderId: col.providerId ?? null,
    pageCount: Array.isArray(col.pages) ? col.pages.length : 0,
    htmlArtifactId: state.htmlArtifact?.id ?? null,
    tsxArtifactId: state.tsxArtifact?.id ?? null,
    guidanceHits: state.guidanceHits,
    htmlCheck,
    chartCheck,
  };
}

export async function runEval10(sandbox) {
  const turn1 = await sandbox.runTurn(1, EVAL10_PROMPT);
  const state = inspectEval10Targets(sandbox, turn1);
  const v2ChurnCount = sandbox.measureV2Churn();
  const htmlCheck = state.htmlArtifact
    ? await verifyTailwindHtmlPage(`${sandbox.url}/a/${state.htmlArtifact.id}`)
    : EMPTY_TAILWIND_CHECK;
  const chartCheck = state.tsxArtifact
    ? await verifyChartPage(`${sandbox.url}/a/${state.tsxArtifact.id}`)
    : EMPTY_CHART_CHECK;
  const checks = buildEval10Checks({
    state,
    v2ChurnCount,
    htmlCheck,
    chartCheck,
  });
  const toolSelectionOk =
    checks.collectionWithTwoPagesPublished && checks.zeroPairProviderId;

  return {
    passed: allChecksPass(checks),
    checks,
    compileRetries: countCompileRetries([turn1]),
    compilerWarnings: countCompilerWarnings([turn1]),
    v2ChurnCount,
    toolSelectionOk,
    proseIssues: countProseIssues(state.sources),
    details: buildEval10Details({ state, htmlCheck, chartCheck }),
    turns: [turn1],
  };
}
