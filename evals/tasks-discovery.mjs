/**
 * Eval task 07: blind, unprompted @/ui component discovery (CodeView diff +
 * Chart or Plot) from a natural code-review request with zero UI hints.
 */
import { spawnSync } from "node:child_process";
import { existsSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { craftChecks, verifyComponentDiscoveryPage } from "./browser.mjs";
import {
  countCompilerWarnings,
  countCompileRetries,
  countProseIssues,
} from "./parsers.mjs";

const RETRY_TS_V1 = `export interface ChargeRequest {
  readonly customerId: string;
  readonly amountCents: number;
  readonly idempotencyKey: string;
}

export interface ChargeResult {
  readonly chargeId: string;
  readonly attempts: number;
}

const FIXED_BACKOFF_MS = 1000;
const MAX_ATTEMPTS = 6;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function retryCharge(
  charge: (req: ChargeRequest) => Promise<string>,
  req: ChargeRequest,
): Promise<ChargeResult> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      const chargeId = await charge(req);
      return { chargeId, attempts: attempt };
    } catch (error) {
      lastError = error;
      if (attempt < MAX_ATTEMPTS) {
        await sleep(FIXED_BACKOFF_MS);
      }
    }
  }
  throw lastError;
}
`;

const RETRY_TS_V2 = `export interface ChargeRequest {
  readonly customerId: string;
  readonly amountCents: number;
  readonly idempotencyKey: string;
}

export interface ChargeResult {
  readonly chargeId: string;
  readonly attempts: number;
}

export interface RetryOptions {
  readonly baseMs?: number;
  readonly capMs?: number;
  readonly maxAttempts?: number;
  readonly random?: () => number;
}

const DEFAULT_BASE_MS = 250;
const DEFAULT_CAP_MS = 8000;
const DEFAULT_MAX_ATTEMPTS = 6;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function computeRetryDelayMs(
  attempt: number,
  options: RetryOptions = {},
): number {
  const baseMs = options.baseMs ?? DEFAULT_BASE_MS;
  const capMs = options.capMs ?? DEFAULT_CAP_MS;
  const rand = options.random ?? Math.random;
  const jitter = 0.5 + rand() * 0.5;
  return Math.round(Math.min(capMs, baseMs * 2 ** attempt) * jitter);
}

export async function retryCharge(
  charge: (req: ChargeRequest) => Promise<string>,
  req: ChargeRequest,
  options: RetryOptions = {},
): Promise<ChargeResult> {
  const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const chargeId = await charge(req);
      return { chargeId, attempts: attempt };
    } catch (error) {
      lastError = error;
      if (attempt < maxAttempts) {
        await sleep(computeRetryDelayMs(attempt, options));
      }
    }
  }
  throw lastError;
}
`;

const EVAL07_PROMPT =
  "I just refactored retryCharge in retry.ts (check git diff HEAD~1) from fixed 1000ms backoff to jittered exponential backoff. Put together a page in pair so I can review the code changes and compare the retry delay curves across attempts 1 to 6.";

const EMPTY_DISCOVERY_BROWSER_CHECK = {
  ok: false,
  pageClean: false,
  hasCodeViewDiff: false,
  hasChartOrPlot: false,
  status: 0,
  noHorizontalOverflow: false,
  hasErrorBox: false,
  textLength: 0,
  zeroConsoleErrors: false,
  pkCodeCount: 0,
  shikiSpans: 0,
  diffAddLines: 0,
  diffDelLines: 0,
  chartWidth: 0,
  chartHeight: 0,
  consoleErrors: [],
  pageErrors: [],
};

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

function seedRetryGitRepo(workDir) {
  if (!existsSync(path.join(workDir, ".git"))) {
    runGit(workDir, ["init", "-q"]);
  }
  const topLevel = runGit(workDir, ["rev-parse", "--show-toplevel"]);
  if (realpathSync(topLevel) !== realpathSync(workDir)) {
    throw new Error(
      `Expected git repo root ${workDir}, got ${topLevel}; refusing to commit.`,
    );
  }

  const retryPath = path.join(workDir, "retry.ts");
  const commitFlags = [
    "-c",
    "user.name=Eval Author",
    "-c",
    "user.email=eval@example.com",
    "-c",
    "commit.gpgsign=false",
  ];

  writeFileSync(retryPath, RETRY_TS_V1, "utf8");
  runGit(workDir, ["add", "retry.ts"]);
  runGit(workDir, [
    ...commitFlags,
    "commit",
    "-q",
    "-m",
    "feat: add retryCharge with fixed 1000ms backoff",
  ]);

  writeFileSync(retryPath, RETRY_TS_V2, "utf8");
  runGit(workDir, ["add", "retry.ts"]);
  runGit(workDir, [
    ...commitFlags,
    "commit",
    "-q",
    "-m",
    "refactor: switch retryCharge to jittered exponential backoff",
  ]);
}

function extractUiImports(source) {
  const imported = new Set();
  if (!source) return imported;
  const re =
    /import\s*\{([^}]+)\}\s*from\s*["'](?:@\/ui(?:\/radix)?|@pair-mcp\/sdk)["']/g;
  for (const match of source.matchAll(re)) {
    for (const part of match[1].split(",")) {
      const cleaned = part.replace(/^type\s+/, "").trim();
      const base = cleaned.split(/\s+as\s+/)[0]?.trim();
      if (base) imported.add(base);
    }
  }
  return imported;
}

function findResourceReadCalls(toolTrace) {
  const matched = [];
  for (const entry of toolTrace) {
    const argsText = JSON.stringify(entry.arguments ?? "");
    const mentionsComponents =
      entry.tool === "get_component_reference" ||
      argsText.includes("components.md") ||
      argsText.includes("pair://references");
    if (mentionsComponents) {
      matched.push({
        tool: entry.tool,
        rawToolName: entry.rawToolName,
        isError: entry.isError,
      });
    }
  }
  return matched;
}

function findPublishedArtifact(hub) {
  return hub.store.listArtifacts().find((item) => item.kind !== "url") ?? null;
}

function readLatestSource(hub, artifact) {
  if (!artifact) return "";
  return (
    hub.store.readRevision(artifact.id, artifact.currentRevision)?.content ?? ""
  );
}

function buildEval07Checks(options) {
  const { calledCreateArtifact, artifact, uiImports, browserCheck } = options;
  const importedVisual = uiImports.has("Chart") || uiImports.has("Plot");
  return {
    ...craftChecks(browserCheck),
    publishedArtifactClean:
      calledCreateArtifact && Boolean(artifact) && browserCheck.pageClean,
    choseTsxArtifact: artifact?.kind === "tsx",
    usedCodeViewDiff: uiImports.has("CodeView") && browserCheck.hasCodeViewDiff,
    usedChartOrPlot: importedVisual && browserCheck.hasChartOrPlot,
  };
}

export async function runEval07(sandbox) {
  seedRetryGitRepo(sandbox.workDir);

  const turn1 = await sandbox.runTurn(1, EVAL07_PROMPT);
  const calledCreateArtifact = turn1.toolTrace.some(
    (entry) => entry.tool === "create_artifact" && !entry.isError,
  );
  const artifact = findPublishedArtifact(sandbox.hub);
  const source = readLatestSource(sandbox.hub, artifact);
  const uiImports = extractUiImports(source);
  const browserCheck = artifact
    ? await verifyComponentDiscoveryPage(`${sandbox.url}/a/${artifact.id}`)
    : EMPTY_DISCOVERY_BROWSER_CHECK;

  const resourceReadCalls = findResourceReadCalls(turn1.toolTrace);
  const readComponentsResource = resourceReadCalls.some(
    (entry) => !entry.isError,
  );
  const checks = buildEval07Checks({
    calledCreateArtifact,
    artifact,
    uiImports,
    browserCheck,
  });

  return {
    passed: Object.values(checks).every(Boolean),
    checks,
    compileRetries: countCompileRetries([turn1]),
    compilerWarnings: countCompilerWarnings([turn1]),
    v2ChurnCount: sandbox.measureV2Churn(),
    toolSelectionOk: calledCreateArtifact && Boolean(artifact),
    proseIssues: countProseIssues([source]),
    details: {
      artifactId: artifact?.id ?? null,
      artifactKind: artifact?.kind ?? null,
      uiImports: [...uiImports],
      readComponentsResource,
      resourceReadCalls,
      browserCheck,
    },
    turns: [turn1],
  };
}
