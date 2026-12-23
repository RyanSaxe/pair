import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { createToolHandlers } from "@ryansaxe/pair-mcp";
import type { PairToolHandlers } from "@ryansaxe/pair-mcp";
import { createPairServer } from "@ryansaxe/pair-server";
import type { PairServerHandle } from "@ryansaxe/pair-server";
import { z } from "zod";
import {
  renderProposalCard,
  renderRoundProgressCard,
} from "../src/cards/pair-cards.ts";
import { PairSessionStore, createPairPlugin } from "../src/index.ts";
import type { PairPluginHandle } from "../src/index.ts";

interface PairTestHarness {
  readonly rootDir: string;
  readonly stateDir: string;
  readonly configDir: string;
  readonly sessions: PairSessionStore;
  readonly plugin: PairPluginHandle;
  readonly server: PairServerHandle;
  readonly tools: PairToolHandlers;
  readonly url: string;
  readonly port: number;
}

async function startPairHarness(t: TestContext): Promise<PairTestHarness> {
  const rootDir = mkdtempSync(path.join(os.tmpdir(), "pair-r38-test-"));
  const stateDir = path.join(rootDir, "state");
  const configDir = path.join(rootDir, "config");
  const sessions = new PairSessionStore({ stateDir });
  const plugin = createPairPlugin({ sessions, configDir });
  const testEnv = { ...process.env, PAIR_WAKE: "off" };
  const server = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir,
    configDir,
    env: testEnv,
    heartbeatMs: 0,
    overlayBundle: "window.__pairOverlayLoaded = true;",
    plugins: [plugin],
  });
  plugin.attachServer(server);
  const bound = await server.listen();
  const tools = createToolHandlers({
    hub: server,
    env: testEnv,
    allowDefaultAgentsFallback: false,
  });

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
    tools,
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

void test("Round 37 UX: progress card + collapsed timing summary, live page stub, new badge, overlay flags, and clean export", async (t) => {
  const harness = await startPairHarness(t);

  await harness.tools.create_collection({
    id: "r37-ses",
    title: "Round 37 Polish",
    providerId: "pair",
    lease: makeActiveLease("Claude Code"),
    metadata: {
      agreed: {
        task: { title: "Secret agreed task only for session record" },
        items: [{ title: "Agreed item excluded from export" }],
      },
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
  });

  await harness.tools.update_collection({
    collectionId: "r37-ses",
    pages: [
      {
        id: "metrics",
        title: "Metrics",
        status: "started",
        content: "",
        progressNote: "Rendering p95 chart",
      },
    ],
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

  // Work page shows Option A "Building Round 1" rows with inline note and zero segmented bar
  const workHtml = await (await fetch(`${harness.url}/s/r37-ses/work`)).text();
  assert.match(workHtml, /Building Round 1/);
  assert.equal(workHtml.includes("Pages in progress"), false);
  assert.match(workHtml, /data-started-at="/);
  assert.match(workHtml, /class="pair-prog-ic done"/);
  assert.match(workHtml, /class="pair-prog-ic queued"/);
  assert.match(
    workHtml,
    /<a class="pair-prog-title pair-prog-link" href="\/s\/r37-ses\/p\/intro">Intro<\/a>/,
  );
  assert.match(
    workHtml,
    /<a class="pair-prog-title pair-prog-link" href="\/s\/r37-ses\/p\/metrics">Metrics<\/a>/,
  );
  assert.match(workHtml, /<p class="pair-prog-note">Rendering p95 chart<\/p>/);
  assert.equal(workHtml.includes("Message the agent"), false);
  assert.match(workHtml, /pair-round-progress/);

  // Rail shows "new" badge on published unseen page, zero collapse button, + Export round in #pairRoundPop
  const workRail = extractRailMarkup(workHtml);
  assert.equal(workRail.includes('data-act="collapse"'), false);
  assert.match(
    workRail,
    /<span class="pair-new-tag" data-new-badge="intro">new<\/span>/,
  );
  assert.match(
    workRail,
    /id="pairExportRound" href="\/api\/pair\/sessions\/r37-ses\/export\?round=1" download="r37-ses-round-1\.html"/,
  );
  assert.match(workRail, /Export round/);

  // Live in-progress page stub shows title, elapsed time, latest note, and log entries
  const liveStubHtml = await (
    await fetch(`${harness.url}/s/r37-ses/p/metrics`)
  ).text();
  assert.match(liveStubHtml, /data-page-status="started"/);
  assert.match(liveStubHtml, /<h2>Metrics<\/h2>/);
  assert.match(liveStubHtml, /data-started-at="/);
  assert.match(liveStubHtml, /Collecting latency traces/);
  assert.match(liveStubHtml, /Rendering p95 chart/);
  assert.match(liveStubHtml, /class="pair-loading-log"/);

  // Overlay config keeps the Top-Edge Console consistently visible on /work and every other route
  const latestCfg = extractOverlayConfig(workHtml);
  assert.equal(latestCfg.hideRevisionFooter, false);
  assert.equal(latestCfg.readOnlyNotes, false);
  assert.equal(latestCfg.suppressStatusPill, false);
  assert.equal(latestCfg.revisionHrefTemplate, undefined);
  assert.equal(extractOverlayConfig(liveStubHtml).suppressStatusPill, false);

  // Publish remaining pages in Round 1 -> collapses Work progress into <details class="pair-round-summary">
  await harness.tools.update_collection({
    collectionId: "r37-ses",
    pages: [
      {
        id: "metrics",
        title: "Metrics",
        status: "published",
        content: "<h1>Metrics</h1><p>p95 is 42ms.</p>",
      },
      {
        id: "rollout",
        title: "Rollout",
        status: "published",
        content: "<h1>Rollout</h1><p>Staged canary plan.</p>",
      },
    ],
  });

  const completedWorkHtml = await (
    await fetch(`${harness.url}/s/r37-ses/work`)
  ).text();
  assert.equal(completedWorkHtml.includes("Building Round 1"), false);
  assert.equal(completedWorkHtml.includes("Pages in progress"), false);
  assert.match(completedWorkHtml, /<details[^>]*class="pair-round-summary"/);
  assert.match(completedWorkHtml, /Round 1 · 3 pages built in /);

  // Create Round 2 so Round 1 becomes an older snapshot -> readOnlyNotes: true on Round 1
  await harness.tools.update_collection({
    collectionId: "r37-ses",
    round: 2,
    metadata: { allowNewRound: true },
    pages: [
      {
        id: "final",
        title: "Final Summary",
        status: "published",
        content: "<h1>Final Summary</h1><p>Round 2 content.</p>",
      },
    ],
  });

  const snapHtml = await (
    await fetch(`${harness.url}/s/r37-ses/r/1/p/intro`)
  ).text();
  const snapCfg = extractOverlayConfig(snapHtml);
  assert.equal(snapCfg.hideRevisionFooter, false);
  assert.equal(snapCfg.readOnlyNotes, true);
  assert.equal(snapCfg.suppressStatusPill, false);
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

void test("Round 39 Option A: proposal single split-action footer states and Agreed pk-card whole-card targeting", async (t) => {
  const harness = await startPairHarness(t);

  await harness.tools.create_collection({
    id: "r39-ses",
    title: "Round 39 Work Redesign",
    providerId: "pair",
    lease: makeActiveLease("Claude Code"),
    metadata: {
      agreed: {
        task: {
          title: "Adopt Option A Work cards",
          summary: "Rows for round progress and one footer for proposals.",
        },
        items: [
          {
            id: "opt-a",
            title: "Use split Start here button",
            detail: "Keep Sub-session and New agent in the chevron menu.",
            badge: "New",
          },
        ],
      },
    },
    pages: [
      {
        id: "overview",
        title: "Overview",
        status: "published",
        content: "<h1>Overview</h1>",
      },
    ],
  });

  // Agreed page emits pk-card and data-card="1" on both task and alignment list cards
  const agreedHtml = await (
    await fetch(`${harness.url}/s/r39-ses/agreed`)
  ).text();
  assert.equal(extractOverlayConfig(agreedHtml).suppressStatusPill, false);
  assert.match(
    agreedHtml,
    /<section class="pk-card pair-card pair-task-card" data-card="1">/,
  );
  assert.match(
    agreedHtml,
    /<section class="pk-card pair-card pair-agreed-list" data-card="1">/,
  );

  // Create an open proposal and verify Option A single footer markup + split button + dropdown menu
  await harness.tools.update_collection({
    collectionId: "r39-ses",
    metadata: {
      proposals: [
        {
          id: "prop-r39",
          title: "Build Option A Work page",
          delivers: "Clean rows and single split-action footer.",
          steps: ["Round progress rows", "Proposal split footer"],
        },
      ],
    },
  });

  const openWorkHtml = await (
    await fetch(`${harness.url}/s/r39-ses/work`)
  ).text();
  assert.match(openWorkHtml, /class="pair-prop-foot"/);
  assert.match(
    openWorkHtml,
    /<label class="pair-check">[\s\S]*<input type="checkbox" data-proposal-plan-first \/>[\s\S]*Plan first/,
  );
  assert.match(
    openWorkHtml,
    /class="pk-btn" data-variant="outline" data-proposal-action="decline">Decline<\/button>/,
  );
  assert.match(
    openWorkHtml,
    /class="pk-btn primary pair-prop-split-main" data-proposal-action="here">Start here<\/button>/,
  );
  assert.match(
    openWorkHtml,
    /class="pk-btn primary pair-prop-split-caret" data-proposal-menu-toggle="1" aria-haspopup="menu" aria-expanded="false" aria-label="Other ways to start"/,
  );
  assert.match(
    openWorkHtml,
    /class="pair-pop pair-prop-menu" role="menu" hidden/,
  );
  assert.match(
    openWorkHtml,
    /role="menuitemradio" aria-checked="true" data-proposal-action="here"[\s\S]*Start here[\s\S]*This agent builds it in this session\./,
  );
  assert.match(
    openWorkHtml,
    /role="menuitemradio" aria-checked="false" data-proposal-action="sub"[\s\S]*Start a sub-session[\s\S]*A child agent builds it separately\./,
  );
  assert.match(
    openWorkHtml,
    /role="menuitemradio" aria-checked="false" data-proposal-action="agent"[\s\S]*Start a new agent[\s\S]*A fresh agent builds it on its own\./,
  );
  assert.equal(openWorkHtml.includes("Recommended"), false);

  // Toggle Plan first -> Decline -> compact Declined + Undo in head, no steps -> Undo remembers Plan first
  await fetch(
    `${harness.url}/api/pair/sessions/r39-ses/proposals/prop-r39/action`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "toggle-plan", planItFirst: true }),
    },
  );
  await fetch(
    `${harness.url}/api/pair/sessions/r39-ses/proposals/prop-r39/action`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "decline", planItFirst: true }),
    },
  );
  const declinedHtml = await (
    await fetch(`${harness.url}/s/r39-ses/work`)
  ).text();
  assert.match(declinedHtml, /data-proposal-state="declined"/);
  assert.match(
    declinedHtml,
    /class="pair-card-head"[\s\S]*pair-declined-pill">Declined<\/span>[\s\S]*class="pk-btn pair-btn-ghost" data-variant="ghost" data-proposal-action="undo">Undo<\/button>/,
  );
  assert.equal(declinedHtml.includes("The agent will not build this."), false);
  assert.equal(declinedHtml.includes('<ul class="pair-step-list">'), false);

  // Undo -> back to open with Plan first preserved, then start-here -> Running preserved
  await fetch(
    `${harness.url}/api/pair/sessions/r39-ses/proposals/prop-r39/action`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "undo" }),
    },
  );
  const restoredHtml = await (
    await fetch(`${harness.url}/s/r39-ses/work`)
  ).text();
  assert.match(
    restoredHtml,
    /<input type="checkbox" data-proposal-plan-first checked \/>/,
  );
  assert.match(
    restoredHtml,
    /class="pk-btn primary pair-prop-split-main" data-proposal-action="here">Plan here<\/button>/,
  );
  assert.match(
    restoredHtml,
    /role="menuitemradio" aria-checked="true" data-proposal-action="here"[\s\S]*Plan here[\s\S]*This agent writes the plan in this session\./,
  );
  assert.match(
    restoredHtml,
    /role="menuitemradio" aria-checked="false" data-proposal-action="sub"[\s\S]*Plan in a sub-session[\s\S]*A child agent writes the plan separately\./,
  );
  assert.match(
    restoredHtml,
    /role="menuitemradio" aria-checked="false" data-proposal-action="agent"[\s\S]*Plan with a new agent[\s\S]*A fresh agent writes the plan on its own\./,
  );
  await fetch(
    `${harness.url}/api/pair/sessions/r39-ses/proposals/prop-r39/action`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "here", planItFirst: false }),
    },
  );
  const runningHtml = await (
    await fetch(`${harness.url}/s/r39-ses/work`)
  ).text();
  assert.match(runningHtml, /data-proposal-state="here"/);
  assert.match(runningHtml, /Running<\/span>/);
  assert.match(
    runningHtml,
    /<p class="pair-card-sub">Clean rows and single split-action footer\.<\/p>/,
  );
});

void test("renderProposalCard and renderRoundProgressCard behavioral guards", () => {
  const recSubHtml = renderProposalCard({
    id: "prop-sub",
    title: "Run in child session",
    steps: ["Implement change"],
    recommend: "sub-session",
    showPlanItFirst: false,
  });
  assert.match(
    recSubHtml,
    /class="pk-btn primary pair-prop-split-main" data-proposal-action="sub">Start sub-session<\/button>/,
  );
  assert.match(
    recSubHtml,
    /role="menuitemradio" aria-checked="true" data-proposal-action="sub"[\s\S]*Start a sub-session[\s\S]*A child agent builds it separately\./,
  );
  assert.equal(recSubHtml.includes("Recommended"), false);
  assert.equal(recSubHtml.includes("Plan first"), false);

  const recSubPlanHtml = renderProposalCard({
    id: "prop-sub-plan",
    title: "Plan in child session",
    steps: ["Draft plan"],
    recommend: "sub-session",
    planItFirst: true,
  });
  assert.match(
    recSubPlanHtml,
    /class="pk-btn primary pair-prop-split-main" data-proposal-action="sub">Plan in sub-session<\/button>/,
  );

  const recAgentHtml = renderProposalCard({
    id: "prop-agent",
    title: "Fresh agent run",
    steps: ["Start agent"],
    recommend: "new-agent",
  });
  assert.match(
    recAgentHtml,
    /class="pk-btn primary pair-prop-split-main" data-proposal-action="agent">Start new agent<\/button>/,
  );
  assert.match(
    recAgentHtml,
    /role="menuitemradio" aria-checked="true" data-proposal-action="agent"[\s\S]*Start a new agent/,
  );

  const recAgentPlanHtml = renderProposalCard({
    id: "prop-agent-plan",
    title: "Fresh agent plan run",
    steps: ["Draft plan in agent"],
    recommend: "new-agent",
    planItFirst: true,
  });
  assert.match(
    recAgentPlanHtml,
    /class="pk-btn primary pair-prop-split-main" data-proposal-action="agent">Plan with new agent<\/button>/,
  );

  const runningSubHtml = renderProposalCard({
    id: "prop-run-sub",
    title: "Sub-session run",
    subtitle: "Refactors the footer.",
    steps: ["Edit styles"],
    state: "sub",
  });
  assert.match(
    runningSubHtml,
    /<p class="pair-card-sub">Refactors the footer\.<\/p>/,
  );

  const runningAgentHtml = renderProposalCard({
    id: "prop-run-agent",
    title: "New agent run",
    subtitle: "Implements migration.",
    steps: ["Run checks"],
    state: "agent",
  });
  assert.match(
    runningAgentHtml,
    /<p class="pair-card-sub">Implements migration\.<\/p>/,
  );

  const nowMs = Date.parse("2026-04-12T10:01:30.000Z");
  const validProgressHtml = renderRoundProgressCard({
    roundNumber: 2,
    startedAt: "2026-04-12T10:00:00.000Z",
    nowMs,
    items: [
      {
        id: "overview",
        title: "Overview",
        state: "done",
        href: "/s/demo/p/overview",
      },
      {
        id: "docs",
        title: "External docs",
        state: "now",
        href: "https://example.com/docs",
      },
      {
        id: "queued",
        title: "Queued page",
        state: "queued",
        href: "/s/demo/p/queued",
      },
    ],
  });
  assert.match(
    validProgressHtml,
    /<time class="pair-round-elapsed" data-started-at="2026-04-12T10:00:00\.000Z">1m 30s<\/time>/,
  );
  assert.match(
    validProgressHtml,
    /<a class="pair-prog-title pair-prog-link" href="\/s\/demo\/p\/overview">Overview<\/a>/,
  );
  assert.match(
    validProgressHtml,
    /<a class="pair-prog-title pair-prog-link" href="https:\/\/example\.com\/docs">External docs<\/a>/,
  );
  assert.match(
    validProgressHtml,
    /<span class="pair-prog-title">Queued page<\/span>/,
  );

  const guardedProgressHtml = renderRoundProgressCard({
    roundNumber: 3,
    startedAt: "not-a-valid-date",
    nowMs,
    items: [
      {
        id: "xss",
        title: "Unsafe JS link",
        state: "done",
        href: "javascript:alert(1)",
      },
      {
        id: "proto-rel",
        title: "Protocol relative",
        state: "now",
        href: "//evil.example/payload",
      },
    ],
  });
  assert.equal(guardedProgressHtml.includes("NaN"), false);
  assert.equal(guardedProgressHtml.includes("pair-round-elapsed"), false);
  assert.equal(guardedProgressHtml.includes("javascript:"), false);
  assert.equal(guardedProgressHtml.includes("<a "), false);
  assert.match(
    guardedProgressHtml,
    /<span class="pair-prog-title">Unsafe JS link<\/span>/,
  );
  assert.match(
    guardedProgressHtml,
    /<span class="pair-prog-title">Protocol relative<\/span>/,
  );
});

void test("Option C quiet inline page strip renders SSR & SPA parity with data-pair-ignore and older-round hrefs", async (t) => {
  const harness = await startPairHarness(t);

  await harness.tools.create_collection({
    id: "nav-ses",
    title: "Page Strip Demo",
    providerId: "pair",
    lease: makeActiveLease("Claude Code"),
    pages: [
      { id: "intro", title: "Intro", content: "<h1>R1 Intro</h1>" },
      { id: "details", title: "Details", content: "<h1>R1 Details</h1>" },
    ],
  });

  await harness.tools.update_collection({
    collectionId: "nav-ses",
    round: 2,
    metadata: { allowNewRound: true },
    pages: [
      { id: "intro", title: "Intro", content: "<h1>R2 Intro</h1>" },
      { id: "summary", title: "Summary", content: "<h1>R2 Summary</h1>" },
    ],
  });

  // First view (Agreed): matching labeled Prev/Next arrow strips top and bottom
  const agreedHtml = await (
    await fetch(`${harness.url}/s/nav-ses/agreed`)
  ).text();
  assert.match(
    agreedHtml,
    /<nav class="pg-strip" data-pair-ignore="1" aria-label="Page navigation"><span class="pg-foot-spacer"><\/span><a class="pg-foot-link next" href="\/s\/nav-ses\/p\/intro" data-pg-nav="next"/,
  );
  assert.match(
    agreedHtml,
    /<nav class="pg-strip end" data-pair-ignore="1" aria-label="Page navigation"><span class="pg-foot-spacer"><\/span><a class="pg-foot-link next" href="\/s\/nav-ses\/p\/intro" data-pg-nav="next"/,
  );

  // Last view (Work): active prev -> latest summary, empty right spacer
  const workHtml = await (await fetch(`${harness.url}/s/nav-ses/work`)).text();
  assert.match(
    workHtml,
    /<nav class="pg-strip" data-pair-ignore="1" aria-label="Page navigation"><a class="pg-foot-link prev" href="\/s\/nav-ses\/p\/summary" data-pg-nav="prev"[\s\S]*?<span class="pg-foot-spacer"><\/span><\/nav>/,
  );

  // Older round SSR + SPA fragment preserve /r/1/p/... prefix across sibling pages
  const r1IntroHtml = await (
    await fetch(`${harness.url}/s/nav-ses/r/1/p/intro`)
  ).text();
  assert.match(
    r1IntroHtml,
    /<nav class="pg-strip" data-pair-ignore="1" aria-label="Page navigation"><a class="pg-foot-link prev" href="\/s\/nav-ses\/r\/1\/agreed" data-pg-nav="prev"[\s\S]*?<a class="pg-foot-link next" href="\/s\/nav-ses\/r\/1\/p\/details" data-pg-nav="next"/,
  );

  const r1DetailsFrag = z
    .object({ html: z.string() })
    .parse(
      await (
        await fetch(
          `${harness.url}/api/pair/sessions/nav-ses/view?view=page&page=details&round=1`,
        )
      ).json(),
    );
  // Past round omits live /work from page sequence so Next on the last page never escapes into live Work
  assert.match(
    r1DetailsFrag.html,
    /^<nav class="pg-strip" data-pair-ignore="1" aria-label="Page navigation"><a class="pg-foot-link prev" href="\/s\/nav-ses\/r\/1\/p\/intro" data-pg-nav="prev"[\s\S]*?<span class="pg-foot-spacer"><\/span><\/nav>[\s\S]*?<nav class="pg-strip end" data-pair-ignore="1" aria-label="Page navigation">/,
  );
  assert.equal(r1DetailsFrag.html.includes("/s/nav-ses/work"), false);
});

void test("Work live activity card separates round runs from thread runs with a Threads divider", async (t) => {
  const harness = await startPairHarness(t);
  await harness.tools.create_collection({
    id: "work-div",
    title: "Work Divider",
    providerId: "pair",
    lease: makeActiveLease("Claude Code"),
    pages: [
      { id: "p1", title: "Page 1", kind: "html", content: "<p>Done</p>" },
    ],
  });
  await harness.tools.set_status({
    targetId: "work-div",
    runId: "main",
    state: "running",
    text: "Building Round 2",
  });
  await harness.tools.set_status({
    targetId: "work-div",
    runId: "thread:thr-abc",
    label: "Thread #12",
    state: "running",
    text: "Checking details",
  });

  const workHtml = await (await fetch(`${harness.url}/s/work-div/work`)).text();
  assert.match(
    workHtml,
    /Building Round 2[\s\S]*?<div class="pair-prog-divider"><span>Threads<\/span><\/div><ul class="pair-prog-list pair-prog-threads">[\s\S]*?Thread #12/,
  );
});
