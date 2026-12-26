#!/usr/bin/env node
/**
 * Cross-harness live eval runner for pair 1.0 (Claude Code, Codex, Antigravity).
 * Usage:
 *   node evals/run.mjs [--cli claude,codex,agy] [--task eval-01,...]
 *                      [--out path.json] [--concurrency 3] [--timeout 120]
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { closeSharedBrowser } from "./browser.mjs";
import { createEvalSandbox } from "./harness.mjs";
import { runEval07 } from "./tasks-discovery.mjs";
import { runEval03, runEval05, runEval06 } from "./tasks-extended.mjs";
import { runEval01, runEval02, runEval04 } from "./tasks-mcp.mjs";
import { runEval08, runEval09, runEval10 } from "./tasks-unscripted.mjs";

const ALL_CLIS = ["claude", "codex", "agy"];

const TASK_REGISTRY = [
  { id: "eval-01-artifact-feedback-loop", run: runEval01 },
  { id: "eval-02-ask-user-routing", run: runEval02 },
  { id: "eval-03-pair-mcp-session-and-plan", run: runEval03 },
  { id: "eval-04-attach-url-and-rich-ui", run: runEval04 },
  { id: "eval-05-image-and-drawing-feedback", run: runEval05 },
  { id: "eval-06-search-and-status", run: runEval06 },
  { id: "eval-07-unprompted-component-discovery", run: runEval07 },
  { id: "eval-08-pair-collaborate-not-dictate", run: runEval08 },
  { id: "eval-09-first-try-clean-v1", run: runEval09 },
  { id: "eval-10-pure-pair-mcp-isolation", run: runEval10 },
];

function matchTasks(rawList) {
  if (!rawList) return TASK_REGISTRY;
  const filters = rawList
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const matched = TASK_REGISTRY.filter((task) =>
    filters.some((f) => task.id === f || task.id.startsWith(f)),
  );
  if (matched.length === 0) {
    throw new Error(`No eval tasks matched --task "${rawList}".`);
  }
  return matched;
}

function matchClis(rawList) {
  if (!rawList) return [...ALL_CLIS];
  const requested = rawList
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  for (const cli of requested) {
    if (!ALL_CLIS.includes(cli)) {
      throw new Error(
        `Unknown CLI "${cli}". Valid values: ${ALL_CLIS.join(", ")}.`,
      );
    }
  }
  return requested;
}

function parseFlagValue(argv, idx, name) {
  const val = argv[idx + 1];
  if (!val || val.startsWith("--")) {
    throw new Error(`Missing value for ${name}.`);
  }
  return val;
}

const VALUE_FLAG_HANDLERS = {
  "--cli": (opts, val) => {
    opts.clis = matchClis(val);
  },
  "--task": (opts, val) => {
    opts.tasks = matchTasks(val);
  },
  "--out": (opts, val) => {
    opts.outPath = path.resolve(val);
  },
  "--concurrency": (opts, val) => {
    opts.concurrency = Math.max(1, Number(val) || 1);
  },
  "--timeout": (opts, val) => {
    opts.timeoutMs = Math.max(30, Number(val) || 120) * 1000;
  },
};

function parseArgs(argv) {
  const opts = {
    clis: [...ALL_CLIS],
    tasks: TASK_REGISTRY,
    outPath: "",
    concurrency: 3,
    timeoutMs: 120_000,
    keepTmp: false,
    list: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      opts.help = true;
    } else if (arg === "--list") {
      opts.list = true;
    } else if (arg === "--keep-tmp") {
      opts.keepTmp = true;
    } else if (Object.hasOwn(VALUE_FLAG_HANDLERS, arg)) {
      VALUE_FLAG_HANDLERS[arg](opts, parseFlagValue(argv, i, arg));
      i += 1;
    } else {
      throw new Error(`Unknown argument "${arg}". Use --help for usage.`);
    }
  }
  return opts;
}

function printHelp() {
  console.log(
    [
      "Usage: node evals/run.mjs [options]",
      "",
      "Options:",
      "  --cli LIST         Comma-separated CLIs: claude,codex,agy (default: all)",
      "  --task LIST        Comma-separated task prefixes or full IDs (default: all 10)",
      "  --out PATH         Write full JSON results report to PATH",
      "  --concurrency N    Max parallel eval runs (default: 3)",
      "  --timeout SEC      Per-turn timeout in seconds (default: 120)",
      "  --keep-tmp         Keep temporary eval sandboxes for debugging",
      "  --list             List matching eval task IDs and exit",
      "  -h, --help         Show this help message",
      "",
      "Tasks:",
      ...TASK_REGISTRY.map((t) => `  ${t.id}`),
    ].join("\n"),
  );
}

async function executeSingleJob(job, opts) {
  const startedAt = Date.now();
  const sandbox = await createEvalSandbox({
    cli: job.cli,
    taskId: job.task.id,
    timeoutMs: opts.timeoutMs,
    keepTmp: opts.keepTmp,
  });
  console.log(`[eval] START ${job.task.id} (${job.cli}) port=${sandbox.port}`);
  try {
    const result = await job.task.run(sandbox);
    const elapsedMs = Date.now() - startedAt;
    const status = result.passed ? "PASS" : "FAIL";
    const failedChecks = Object.entries(result.checks)
      .filter(([, ok]) => !ok)
      .map(([name]) => name);
    const failNote =
      failedChecks.length > 0 ? ` failed=[${failedChecks.join(",")}]` : "";
    console.log(
      `[eval] ${status}  ${job.task.id} (${job.cli}) ${(elapsedMs / 1000).toFixed(1)}s retries=${result.compileRetries} warn=${result.compilerWarnings ?? 0} v2=${result.v2ChurnCount ?? 0} prose=${result.proseIssues.total}${failNote}`,
    );
    return {
      taskId: job.task.id,
      cli: job.cli,
      elapsedMs,
      compilerWarnings: result.compilerWarnings ?? 0,
      v2ChurnCount: result.v2ChurnCount ?? 0,
      ...result,
    };
  } catch (error) {
    const elapsedMs = Date.now() - startedAt;
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[eval] ERROR ${job.task.id} (${job.cli}): ${message}`);
    return {
      taskId: job.task.id,
      cli: job.cli,
      passed: false,
      checks: { runnerException: false },
      compileRetries: 0,
      compilerWarnings: 0,
      v2ChurnCount: 0,
      toolSelectionOk: false,
      proseIssues: {
        total: 0,
        emDashes: 0,
        enDashes: 0,
        proseSemicolons: 0,
        fillerOpenings: 0,
      },
      elapsedMs,
      error: message,
      turns: [],
    };
  } finally {
    await sandbox.cleanup();
  }
}

async function runWithConcurrency(jobs, limit, worker) {
  const results = Array.from({ length: jobs.length });
  let nextIdx = 0;

  async function pull() {
    while (nextIdx < jobs.length) {
      const idx = nextIdx;
      nextIdx += 1;
      results[idx] = await worker(jobs[idx]);
    }
  }

  const workers = Array.from({ length: Math.min(limit, jobs.length) }, () =>
    pull(),
  );
  await Promise.all(workers);
  return results;
}

function summarizeResults(results, clis) {
  const passed = results.filter((r) => r.passed).length;
  const compileRetries = results.reduce((acc, r) => acc + r.compileRetries, 0);
  const compilerWarnings = results.reduce(
    (acc, r) => acc + (r.compilerWarnings ?? 0),
    0,
  );
  const v2ChurnCount = results.reduce(
    (acc, r) => acc + (r.v2ChurnCount ?? 0),
    0,
  );
  const byCli = {};
  for (const cli of clis) {
    const subset = results.filter((r) => r.cli === cli);
    byCli[cli] = {
      passed: subset.filter((r) => r.passed).length,
      total: subset.length,
      compileRetries: subset.reduce((acc, r) => acc + r.compileRetries, 0),
      compilerWarnings: subset.reduce(
        (acc, r) => acc + (r.compilerWarnings ?? 0),
        0,
      ),
      v2ChurnCount: subset.reduce((acc, r) => acc + (r.v2ChurnCount ?? 0), 0),
      toolSelectionOk: subset.filter((r) => r.toolSelectionOk).length,
      proseIssues: subset.reduce((acc, r) => acc + r.proseIssues.total, 0),
    };
  }
  return {
    passed,
    total: results.length,
    passRate:
      results.length > 0 ? Number((passed / results.length).toFixed(4)) : 0,
    compileRetries,
    compilerWarnings,
    v2ChurnCount,
    byCli,
  };
}

function printSummaryTable(results, summary) {
  console.log("\n=== Pair 1.0 Cross-Harness Eval Summary ===");
  for (const r of results) {
    const mark = r.passed ? "PASS" : "FAIL";
    const sec = `${(r.elapsedMs / 1000).toFixed(1)}s`;
    console.log(
      `${mark.padEnd(5)} ${r.cli.padEnd(7)} ${r.taskId.padEnd(36)} ${sec.padStart(6)}  retries=${r.compileRetries}  warn=${r.compilerWarnings ?? 0}  v2=${r.v2ChurnCount ?? 0}  toolOk=${r.toolSelectionOk}  prose=${r.proseIssues.total}`,
    );
  }
  console.log(
    `\nOverall: ${summary.passed}/${summary.total} passed (${Math.round(summary.passRate * 100)}%)  retries=${summary.compileRetries}  warn=${summary.compilerWarnings}  v2=${summary.v2ChurnCount}`,
  );
  for (const [cli, stats] of Object.entries(summary.byCli)) {
    console.log(
      `  ${cli.padEnd(7)} ${stats.passed}/${stats.total}  retries=${stats.compileRetries}  warn=${stats.compilerWarnings}  v2=${stats.v2ChurnCount}  toolOk=${stats.toolSelectionOk}/${stats.total}  prose=${stats.proseIssues}`,
    );
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }
  if (opts.list) {
    for (const task of opts.tasks) {
      console.log(task.id);
    }
    return;
  }

  const jobs = [];
  for (const task of opts.tasks) {
    for (const cli of opts.clis) {
      jobs.push({ task, cli });
    }
  }

  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  try {
    const results = await runWithConcurrency(jobs, opts.concurrency, (job) =>
      executeSingleJob(job, opts),
    );
    const summary = summarizeResults(results, opts.clis);
    const report = {
      startedAt,
      finishedAt: new Date().toISOString(),
      totalElapsedMs: Date.now() - t0,
      clis: opts.clis,
      tasks: opts.tasks.map((t) => t.id),
      summary,
      results,
    };
    if (opts.outPath) {
      mkdirSync(path.dirname(opts.outPath), { recursive: true });
      writeFileSync(
        opts.outPath,
        `${JSON.stringify(report, null, 2)}\n`,
        "utf8",
      );
      console.log(`\nWrote eval report to ${opts.outPath}`);
    }
    printSummaryTable(results, summary);
    process.exitCode = summary.passed === summary.total ? 0 : 1;
  } finally {
    await closeSharedBrowser();
  }
}

await main();
