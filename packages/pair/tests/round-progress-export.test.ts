import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { createPairServer } from "@pair/server";
import type { PairServerHandle } from "@pair/server";
import { z } from "zod";
import {
  PAIR_SHELL_CSS,
  PairSessionStore,
  buildPairThemeCss,
  createPairPlugin,
} from "../src/index.ts";
import type { PairPluginHandle } from "../src/index.ts";

interface PairTestHarness {
  readonly rootDir: string;
  readonly stateDir: string;
  readonly configDir: string;
  readonly sessions: PairSessionStore;
  readonly plugin: PairPluginHandle;
  readonly server: PairServerHandle;
  readonly url: string;
  readonly port: number;
}

async function startPairHarness(t: TestContext): Promise<PairTestHarness> {
  const rootDir = mkdtempSync(path.join(os.tmpdir(), "pair-r38-test-"));
  const stateDir = path.join(rootDir, "state");
  const configDir = path.join(rootDir, "config");
  const sessions = new PairSessionStore({ stateDir });
  const plugin = createPairPlugin({ sessions, configDir });
  const server = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir,
    configDir,
    heartbeatMs: 0,
    overlayBundle: "window.__pairOverlayLoaded = true;",
    plugins: [plugin],
  });
  plugin.attachServer(server);
  const bound = await server.listen();

  t.after(async () => {
    await server.close();
    rmSync(rootDir, { recursive: true, force: true });
  });

  return {
    rootDir,
    stateDir,
    configDir,
    sessions,
    plugin,
    server,
    url: bound.url,
    port: bound.port,
  };
}

function makeActiveLease(cli: string): {
  holderId: string;
  cli: string;
  startedAt: string;
  expiresAt: string;
} {
  return {
    holderId: `holder-${cli}`,
    cli,
    startedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 120_000).toISOString(),
  };
}

function extractRailMarkup(html: string): string {
  const match = /<aside class="pair-rail"[\s\S]*?<\/aside>/.exec(html);
  assert.ok(match, 'Expected Quiet Left Rail <aside class="pair-rail">');
  return match[0];
}

function extractOverlayConfig(html: string): Record<string, unknown> {
  const match =
    /<script id="__pair_config__" type="application\/json">([\s\S]*?)<\/script>/.exec(
      html,
    );
  assert.ok(match?.[1], "Expected #__pair_config__ JSON payload");
  const parsed: unknown = JSON.parse(match[1]);
  assert.equal(typeof parsed, "object");
  assert.notEqual(parsed, null);
  return { ...Object(parsed) };
}

void test("Round 37/38 CSS: fluid .pair-doc width, .pair-rail matches --card, thin scrollbars, live theme overrides, no dead rail collapse", () => {
  const docRuleMatch = /\.pair-doc\s*\{([^}]*)\}/.exec(PAIR_SHELL_CSS);
  assert.ok(docRuleMatch, "Expected .pair-doc CSS rule");
  const docRule = docRuleMatch[1] ?? "";
  assert.match(docRule, /width:\s*100%/);
  assert.match(docRule, /max-width:\s*none/);
  assert.match(docRule, /box-sizing:\s*border-box/);
  assert.match(docRule, /padding:\s*36px 40px 112px/);
  assert.equal(docRule.includes("820px"), false);

  const railRuleMatch = /(?:^|\n)\.pair-rail\s*\{([^}]*)\}/.exec(
    PAIR_SHELL_CSS,
  );
  assert.ok(railRuleMatch, "Expected .pair-rail CSS rule");
  const railRule = railRuleMatch[1] ?? "";
  assert.match(railRule, /background:\s*var\(--card\)/);
  assert.equal(railRule.includes("var(--page)"), false);
  assert.match(railRule, /border-right:\s*1px solid var\(--line\)/);
  assert.equal(PAIR_SHELL_CSS.includes(".pair-rail-ic"), false);

  assert.match(PAIR_SHELL_CSS, /\.pair-scroll,\s*\.pair-nav,\s*\.pair-pop/);
  assert.match(PAIR_SHELL_CSS, /scrollbar-width:\s*thin/);
  assert.match(
    PAIR_SHELL_CSS,
    /scrollbar-color:\s*var\(--line-2\)\s+transparent/,
  );
  assert.match(PAIR_SHELL_CSS, /::-webkit-scrollbar/);
  assert.equal(PAIR_SHELL_CSS.includes(".pair-skeleton"), false);

  const themeCss = buildPairThemeCss({ preset: "catppuccin", mode: "light" });
  assert.match(
    themeCss,
    /:where\(:root\),\s*:where\(:root\[data-theme="light"\]\)/,
  );
  assert.match(themeCss, /:where\(:root\[data-theme="dark"\]\)/);
  assert.match(themeCss, /:where\(:root:not\(\[data-theme="light"\]\)\)/);
});

void test("Round 37 UX: progress card + collapsed timing summary, live page stub, new badge, overlay flags, and clean export", async (t) => {
  const harness = await startPairHarness(t);

  await fetch(`${harness.url}/api/pair/sessions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: "r37-ses",
      title: "Round 37 Polish",
      lease: makeActiveLease("Claude Code"),
      agreed: {
        task: { title: "Secret agreed task only for session record" },
        items: [{ title: "Agreed item excluded from export" }],
      },
      pages: [
        {
          id: "intro",
          title: "Intro",
          status: "published",
          content: "<h1>Intro</h1><p>Round 1 intro body.</p>",
        },
        {
          id: "metrics",
          title: "Metrics",
          status: "started",
          content: "",
          progressNote: "Collecting latency traces",
        },
        {
          id: "rollout",
          title: "Rollout",
          status: "pending",
          content: "",
        },
      ],
    }),
  });

  await fetch(`${harness.url}/api/pair/sessions/r37-ses/progress`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      pageId: "metrics",
      detail: "Rendering p95 chart",
      status: "running",
    }),
  });

  const savedSession = harness.sessions.getSession("r37-ses");
  assert.ok(savedSession);
  const round1 = savedSession.rounds.find((r) => r.number === 1);
  assert.ok(round1);
  const metricsPage = round1.pages.find((p) => p.id === "metrics");
  assert.ok(metricsPage);
  assert.ok(round1.startedAt);
  assert.equal(round1.completedAt, undefined);
  assert.ok(metricsPage.startedAt);
  assert.equal(metricsPage.publishedAt, undefined);
  assert.equal(metricsPage.progressLog?.length, 2);

  // Work page shows segmented "Pages in progress" card with NO "Message the agent" button
  const workHtml = await (await fetch(`${harness.url}/s/r37-ses/work`)).text();
  assert.match(workHtml, /Pages in progress/);
  assert.match(workHtml, /data-started-at="/);
  assert.match(workHtml, /class="pair-progress-segments"/);
  assert.match(
    workHtml,
    /<i class="done"><\/i><i class="now"><\/i><i class="queued"><\/i>/,
  );
  assert.match(workHtml, /Rendering p95 chart/);
  assert.equal(workHtml.includes("Message the agent"), false);

  // Zero "Plan it first enabled/disabled" or "Proposal updated" noise pills; keeps collapsed-rail progress
  assert.equal(workHtml.includes("Plan it first enabled"), false);
  assert.equal(workHtml.includes("Plan it first disabled"), false);
  assert.equal(workHtml.includes("Proposal updated"), false);
  assert.match(workHtml, /pair-round-progress/);
  assert.match(workHtml, /pair:seen:/);

  // Rail shows "new" badge on published unseen page, zero collapse button, + Export round in #pairRoundPop
  const workRail = extractRailMarkup(workHtml);
  assert.equal(workRail.includes('data-act="collapse"'), false);
  assert.match(
    workRail,
    /<span class="pair-new-tag" data-new-badge="intro">new<\/span>/,
  );
  assert.equal(workRail.includes("pair-new-dot"), false);
  assert.match(
    workRail,
    /id="pairExportRound" href="\/api\/pair\/sessions\/r37-ses\/export\?round=1" download="r37-ses-round-1\.html"/,
  );
  assert.match(workRail, /Export round/);

  // Live in-progress page stub shows title, elapsed time, latest note, log entries, and ZERO grey skeleton
  const liveStubHtml = await (
    await fetch(`${harness.url}/s/r37-ses/p/metrics`)
  ).text();
  assert.match(liveStubHtml, /data-page-status="started"/);
  assert.match(liveStubHtml, /<h2>Metrics<\/h2>/);
  assert.match(liveStubHtml, /data-started-at="/);
  assert.match(liveStubHtml, /Collecting latency traces/);
  assert.match(liveStubHtml, /Rendering p95 chart/);
  assert.match(liveStubHtml, /class="pair-loading-log"/);
  assert.equal(liveStubHtml.includes("pair-skeleton"), false);
  assert.equal(liveStubHtml.includes("pair-skel-line"), false);

  // Overlay config on latest round sets hideRevisionFooter: true, readOnlyNotes: false, shortcut/priority, and settingsSections
  const latestCfg = extractOverlayConfig(workHtml);
  assert.equal(latestCfg.hideRevisionFooter, true);
  assert.equal(latestCfg.readOnlyNotes, false);
  assert.equal(latestCfg.revisionHrefTemplate, undefined);
  const dockActions = z
    .array(
      z.object({
        id: z.string(),
        shortcut: z.string(),
        priority: z.number(),
      }),
    )
    .parse(latestCfg.dockActions);
  assert.deepEqual(dockActions, [
    { id: "pair-sidebar", shortcut: "[", priority: 90 },
  ]);
  const settingsSections = z
    .array(
      z.object({
        id: z.string(),
        label: z.string(),
        eventName: z.string(),
      }),
    )
    .parse(latestCfg.settingsSections);
  assert.deepEqual(settingsSections, [
    {
      id: "pair-layout",
      label: "Session",
      eventName: "pair:setting-action",
    },
  ]);

  // Publish remaining pages in Round 1 -> collapses Work progress into <details class="pair-round-summary">
  await fetch(`${harness.url}/api/pair/sessions/r37-ses/pages`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: "metrics",
      title: "Metrics",
      status: "published",
      content: "<h1>Metrics</h1><p>p95 is 42ms.</p>",
    }),
  });
  await fetch(`${harness.url}/api/pair/sessions/r37-ses/pages`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: "rollout",
      title: "Rollout",
      status: "published",
      content: "<h1>Rollout</h1><p>Staged canary plan.</p>",
    }),
  });

  const completedWorkHtml = await (
    await fetch(`${harness.url}/s/r37-ses/work`)
  ).text();
  assert.equal(completedWorkHtml.includes("Pages in progress"), false);
  assert.match(completedWorkHtml, /<details class="pair-round-summary">/);
  assert.match(completedWorkHtml, /Round 1 · 3 pages built in /);

  // Create Round 2 so Round 1 becomes an older snapshot -> readOnlyNotes: true on Round 1
  await fetch(`${harness.url}/api/pair/sessions/r37-ses/rounds`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      pages: [
        {
          id: "final",
          title: "Final Summary",
          status: "published",
          content: "<h1>Final Summary</h1><p>Round 2 content.</p>",
        },
      ],
    }),
  });

  const snapHtml = await (
    await fetch(`${harness.url}/s/r37-ses/r/1/p/intro`)
  ).text();
  const snapCfg = extractOverlayConfig(snapHtml);
  assert.equal(snapCfg.hideRevisionFooter, true);
  assert.equal(snapCfg.readOnlyNotes, true);
  assert.equal(snapCfg.revisionHrefTemplate, undefined);

  // GET /api/pair/sessions/:id/export (default latest + ?round=1)
  const latestExportRes = await fetch(
    `${harness.url}/api/pair/sessions/r37-ses/export`,
  );
  assert.equal(latestExportRes.status, 200);
  assert.equal(latestExportRes.headers.get("cache-control"), "no-store");
  assert.equal(
    latestExportRes.headers.get("content-disposition"),
    'attachment; filename="r37-ses-round-2.html"',
  );
  const latestExportHtml = await latestExportRes.text();
  assert.match(latestExportHtml, /Round 2 content\./);
  assert.equal(
    latestExportHtml.includes("Agreed item excluded from export"),
    false,
  );
  assert.equal(latestExportHtml.includes("Secret agreed task"), false);
  assert.equal(latestExportHtml.includes("pair-rail"), false);
  assert.equal(latestExportHtml.includes("__PAIR_OVERLAY_CONFIG__"), false);
  assert.equal(latestExportHtml.includes("overlay.js"), false);
  assert.equal(latestExportHtml.includes("esm.sh"), false);
  assert.equal(latestExportHtml.includes("/__pair/vendor/"), false);

  const r1ExportRes = await fetch(
    `${harness.url}/api/pair/sessions/r37-ses/export?round=1`,
  );
  assert.equal(r1ExportRes.status, 200);
  assert.equal(
    r1ExportRes.headers.get("content-disposition"),
    'attachment; filename="r37-ses-round-1.html"',
  );
  const r1ExportHtml = await r1ExportRes.text();
  assert.match(r1ExportHtml, /Round 1 intro body\./);
  assert.match(r1ExportHtml, /p95 is 42ms\./);
  assert.match(r1ExportHtml, /Staged canary plan\./);
  assert.equal(r1ExportHtml.includes("Round 2 content."), false);

  const badRoundExport = await fetch(
    `${harness.url}/api/pair/sessions/r37-ses/export?round=0`,
  );
  assert.equal(badRoundExport.status, 400);
  const missingRoundExport = await fetch(
    `${harness.url}/api/pair/sessions/r37-ses/export?round=99`,
  );
  assert.equal(missingRoundExport.status, 404);
});
