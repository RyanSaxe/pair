import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { NotificationItemSchema, SearchDocumentSchema } from "@pair/protocol";
import { createPairServer } from "@pair/server";
import type { PairServerHandle } from "@pair/server";
import { z } from "zod";
import {
  PairSessionStore,
  PlanBundleSchema,
  countOpenDecisions,
  createPairPlugin,
  getPhaseSendIntents,
  renderAgreedCard,
  renderLiveProgressCard,
  renderProposalCard,
  renderWorkCard,
  runPairCli,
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
  const rootDir = mkdtempSync(path.join(os.tmpdir(), "pair-pkg-test-"));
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

function createMemoryCliIo(options: {
  readonly env: NodeJS.ProcessEnv;
  readonly cwd?: string;
}): {
  readonly stdout: string[];
  readonly stderr: string[];
  readonly io: {
    stdout: (line: string) => void;
    stderr: (line: string) => void;
    env: NodeJS.ProcessEnv;
    cwd?: string;
    isPidAlive: () => boolean;
  };
} {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    stdout,
    stderr,
    io: {
      stdout: (line) => stdout.push(line),
      stderr: (line) => stderr.push(line),
      env: options.env,
      cwd: options.cwd,
      isPidAlive: () => true,
    },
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

function assertQuietRailOverlayConfig(
  overlayConfig: Record<string, unknown>,
): void {
  const dockActions = z
    .array(
      z.object({
        id: z.string(),
        icon: z.string(),
        position: z.string(),
        eventName: z.string(),
        shortcut: z.string(),
        priority: z.number(),
      }),
    )
    .parse(overlayConfig.dockActions);
  assert.deepEqual(dockActions[0], {
    id: "pair-sidebar",
    icon: "sidebar",
    position: "start",
    eventName: "pair:toggle-sidebar",
    shortcut: "\\",
    priority: 90,
  });

  const settingsSections = z
    .array(
      z.object({
        id: z.string(),
        label: z.string(),
        description: z.string(),
        eventName: z.string(),
        fields: z.array(
          z.object({
            id: z.string(),
            kind: z.string(),
            label: z.string(),
            actionLabel: z.string(),
          }),
        ),
      }),
    )
    .parse(overlayConfig.settingsSections);
  const layoutSection = settingsSections[0];
  assert.ok(layoutSection);
  assert.equal(layoutSection.id, "pair-layout");
  assert.equal(layoutSection.label, "Session");
  assert.equal(layoutSection.eventName, "pair:setting-action");
  assert.deepEqual(
    layoutSection.fields.map((field) => ({
      id: field.id,
      kind: field.kind,
      label: field.label,
      actionLabel: field.actionLabel,
    })),
    [
      {
        id: "reset-frame-width",
        kind: "action",
        label: "Reset frame and sidebar width",
        actionLabel: "Reset",
      },
      {
        id: "export-round",
        kind: "action",
        label: "Export current round HTML",
        actionLabel: "Export",
      },
    ],
  );
}

void test("decoupled pair-workflow cards render empty Agreed cleanly and read-only Work/Proposal/Progress cards", () => {
  const emptyAgreed = renderAgreedCard({ items: [] });
  assert.match(emptyAgreed, /No alignments recorded yet\./);
  assert.doesNotMatch(emptyAgreed, /class="pair-card/);

  const populatedAgreed = renderAgreedCard({
    task: { title: "Ship pair 1.0", summary: "Unified local hub." },
    items: [
      {
        title: "One Bell, in the dock",
        detail: "The rail has no Bell.",
        badge: "New",
      },
      { title: "Catppuccin default theme", badge: "Updated" },
    ],
  });
  assert.match(populatedAgreed, /class="pk-stack"/);
  assert.match(
    populatedAgreed,
    /class="pk-card pair-card pair-task-card" data-card="1"/,
  );
  assert.match(
    populatedAgreed,
    /class="pk-card pair-card pair-agreed-list" data-card="1"/,
  );
  assert.match(populatedAgreed, /<span class="pk-sig">New<\/span>/);
  assert.match(populatedAgreed, /<span class="pk-sig">Updated<\/span>/);

  const workHtml = renderWorkCard({
    title: "Build rail",
    steps: [
      { label: "Layout", status: "done" },
      { label: "Drawer", status: "running" },
      { label: "Polish", status: "queued" },
    ],
  });
  assert.doesNotMatch(workHtml, /<input\b/i);
  assert.match(workHtml, /Running<\/span>/);
  assert.match(workHtml, /data-status="done"/);
  assert.match(workHtml, /data-status="running"/);
  assert.match(workHtml, /data-status="queued"/);

  const idleWorkHtml = renderWorkCard({
    title: "Queued work",
    steps: [{ label: "Wait", status: "queued" }],
  });
  assert.doesNotMatch(idleWorkHtml, /Running<\/span>/);

  const propOpen = renderProposalCard({
    id: "prop-1",
    title: "Move sidebar toggle",
    steps: ["Wire dockActions", "Persist state"],
    planItFirst: true,
  });
  for (const re of [
    /class="pair-prop-foot"/,
    /<input type="checkbox" data-proposal-plan-first checked \/>/,
    /pair-prop-split-main" data-proposal-action="here">Plan here/,
    /data-proposal-menu-toggle="1"[^>]*aria-label="Other ways to start"/,
    /role="menuitemradio" aria-checked="true" data-proposal-action="here"[\s\S]*Plan here/,
    /data-proposal-action="sub"[\s\S]*Plan in a sub-session/,
    /data-proposal-action="agent"[\s\S]*Plan with a new agent/,
    /pair-btn-ghost" data-proposal-action="decline">Decline/,
  ]) {
    assert.match(propOpen, re);
  }

  const progressHtml = renderLiveProgressCard({
    title: "Round 34",
    rows: [
      {
        name: "Shell",
        detail: "Updating",
        status: "running",
        elapsedSeconds: 78,
      },
      { name: "CLI", detail: "Done", status: "done", elapsedSeconds: 42 },
    ],
  });
  assert.doesNotMatch(progressHtml, /<input\b/i);
  assert.match(progressHtml, /<time[^>]*>1m 18s<\/time>/);
  assert.match(progressHtml, /<time[^>]*>42s<\/time>/);
});

void test("Quiet Left Rail enforces Round 34 corrections: data-pair-ignore, dock sidebar toggle, no theme picker, no redundant pills", async (t) => {
  const harness = await startPairHarness(t);

  await fetch(`${harness.url}/api/pair/sessions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: "design-v1",
      title: "pair 1.0 design",
      phase: "iterate",
      lease: makeActiveLease("Claude Code"),
      pages: [
        {
          id: "shell-spec",
          title: "Shell layout",
          status: "published",
          content:
            "<h1>Shell layout</h1><p>Quiet rail and centered canvas.</p>",
        },
      ],
    }),
  });

  await fetch(`${harness.url}/api/pair/sessions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: "offline-ses",
      title: "Offline exploration",
    }),
  });

  const agreedRes = await fetch(`${harness.url}/s/design-v1/agreed`);
  assert.equal(agreedRes.headers.get("cache-control"), "no-store");
  assert.match(
    agreedRes.headers.get("set-cookie") ?? "",
    /pair-last=design-v1; Path=\/; HttpOnly; SameSite=Lax/,
  );
  const agreedHtml = await agreedRes.text();
  const railHtml = extractRailMarkup(agreedHtml);

  // Non-selectable sidebar, grips & scrim; zero floating reopen pill, zero rail bell, zero toast/copy modal
  assert.match(railHtml, /data-pair-ignore="1"/);
  assert.match(agreedHtml, /class="pair-scrim" data-pair-ignore="1"/);
  assert.match(agreedHtml, /class="pair-grip left" data-pair-ignore="1"/);
  assert.match(agreedHtml, /class="pair-grip right" data-pair-ignore="1"/);
  assert.match(agreedHtml, /class="pair-grip side" data-pair-ignore="1"/);
  assert.equal(agreedHtml.includes("pair-reopen"), false);
  assert.equal(agreedHtml.includes("pair-mobile-open"), false);
  assert.equal(agreedHtml.includes("pair-toast"), false);
  assert.equal(agreedHtml.includes("pair-copy-"), false);
  assert.equal(agreedHtml.includes("pair-plan-strip"), false);
  assert.equal(agreedHtml.includes("pair-snapshot-bar"), false);
  assert.equal(agreedHtml.includes('new EventSource("/api/events")'), false);
  assert.equal(agreedHtml.includes('getElementById("__pair_config__")'), false);
  assert.equal(railHtml.includes("data-rail-bell"), false);
  assert.equal(railHtml.includes('aria-label="Notifications"'), false);
  assert.equal(railHtml.includes('data-act="collapse"'), false);
  assert.equal(agreedHtml.includes('data-act="collapse"'), false);
  assert.equal(agreedHtml.includes("pair-rail-ic"), false);

  // Bounded centered frame pre-paint script & always-emitted importmap
  assert.match(agreedHtml, /localStorage\.getItem\("pair:sidebar"\)/);
  assert.match(agreedHtml, /localStorage\.getItem\("pair:page-width"\)/);
  assert.match(agreedHtml, /localStorage\.getItem\("pair:sidebar-width"\)/);
  assert.match(agreedHtml, /<script type="importmap">/);

  // Zero UI theme picker in rail or script
  assert.equal(agreedHtml.includes("pair-theme-row"), false);
  assert.equal(agreedHtml.includes("pairPresetPop"), false);
  assert.equal(agreedHtml.includes("data-theme-preset-opt"), false);
  assert.equal(agreedHtml.includes("data-theme-mode-opt"), false);

  // Quiet sidebar: zero redundant agent pills and zero bottom progress card
  assert.equal(railHtml.includes("Claude Code connected"), false);
  assert.equal(railHtml.includes("No live agent"), false);
  assert.equal(railHtml.includes("pair-badge"), false);
  assert.equal(railHtml.includes("pair-progress"), false);
  assert.doesNotMatch(railHtml, /All sessions &amp; artifacts/);

  // Empty Agreed shows clean empty-state line, never a hollow card box
  assert.match(agreedHtml, /No alignments recorded yet\./);

  // Real @pair/overlay config & module boot + unified overlay API bridge
  assert.match(agreedHtml, /window\.__PAIR_OVERLAY_CONFIG__\s*=/);
  assert.match(
    agreedHtml,
    /<script type="module" src="\/__pair\/overlay\/overlay\.js"><\/script>/,
  );
  assert.match(agreedHtml, /pair:sidebar/);
  assert.match(agreedHtml, /pair:toggle-sidebar/);
  assert.match(agreedHtml, /pair:setting-action/);
  assert.match(agreedHtml, /pair-overlay:set-dock-action/);
  assert.match(agreedHtml, /pair-overlay:set-dock-hidden/);
  assert.match(agreedHtml, /pair-overlay:push-status/);
  assert.match(agreedHtml, /pair-overlay:route-changed/);
  assert.match(agreedHtml, /setDockHidden/);
  assert.match(agreedHtml, /pushStatus/);

  const overlayConfig = extractOverlayConfig(agreedHtml);
  assert.equal(overlayConfig.artifactId, "design-v1");
  assert.equal(overlayConfig.apiBase, "/__pair/api/artifacts/design-v1");
  assert.equal(overlayConfig.hubBase, "");
  assert.equal(overlayConfig.liveness, "live");
  assert.equal(overlayConfig.namespace, "pair");
  assert.equal(overlayConfig.suppressStatusPill, false);
  assert.deepEqual(overlayConfig.ignoreSelectors, ["[data-pair-ignore]"]);

  // Session phase syncs into Collection.metadata on @pair/server
  const syncedCollection = harness.server.store.getCollection("design-v1");
  assert.deepEqual(syncedCollection?.metadata, { phase: "iterate" });
  assert.equal(getPhaseSendIntents("plan")[0]?.id, "update-plan");

  assertQuietRailOverlayConfig(overlayConfig);

  const sendIntents = z
    .array(z.object({ id: z.string(), label: z.string() }))
    .parse(overlayConfig.sendIntents);
  assert.equal(sendIntents[0]?.id, "keep-iterating");

  // Starting a page shows quiet pulsing dot in nav (no bottom .pair-progress card)
  await fetch(`${harness.url}/api/pair/sessions/design-v1/pages`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: "theme-spec",
      title: "Theme tokens",
      status: "started",
      content: "",
      progressNote: "Checking contrast",
    }),
  });
  const activeHtml = await (
    await fetch(`${harness.url}/s/design-v1/p/theme-spec`)
  ).text();
  const activeRail = extractRailMarkup(activeHtml);
  assert.equal(activeRail.includes("pair-progress"), false);
  assert.match(
    activeRail,
    /href="\/s\/design-v1\/p\/theme-spec"[\s\S]*pk-pulse/,
  );
  assert.match(activeHtml, /data-page-status="started"/);
  assert.match(activeHtml, /Checking contrast/);
  assert.equal(extractOverlayConfig(activeHtml).suppressStatusPill, false);
});

void test("TSX session pages compile to ESM modules with importmap and clear Latest label on older rounds", async (t) => {
  const harness = await startPairHarness(t);

  await fetch(`${harness.url}/api/pair/sessions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: "tsx-ses",
      title: "TSX Review",
      lease: makeActiveLease("Codex"),
      pages: [
        {
          id: "intro",
          title: "Intro",
          content: "<h1>Round 1</h1>",
        },
      ],
    }),
  });

  // Publish Round 2 TSX page via upsertPage (tests both TSX compilation and Latest label bug!)
  const tsxSource = [
    'import { Page, CodeView } from "@/ui";',
    "export default function ReviewPage() {",
    '  return <Page title="Diff"><CodeView title="a.ts" code="const x = 1;" /></Page>;',
    "}",
  ].join("\n");

  const pubRes = await fetch(`${harness.url}/api/pair/sessions/tsx-ses/pages`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: "diff-view",
      title: "Diff View",
      kind: "tsx",
      round: 2,
      content: tsxSource,
    }),
  });
  assert.equal(pubRes.status, 200);

  // Verify ONLY Round 2 carries the "Latest" label
  const session = harness.sessions.getSession("tsx-ses");
  assert.ok(session);
  const r1 = session.rounds.find((r) => r.number === 1);
  const r2 = session.rounds.find((r) => r.number === 2);
  assert.equal(r1?.label, undefined);
  assert.equal(r2?.label, "Latest");

  // Verify TSX shell page renders import map + mount root + kit.css
  const tsxHtml = await (
    await fetch(`${harness.url}/s/tsx-ses/p/diff-view`)
  ).text();
  assert.match(
    tsxHtml,
    /<link rel="stylesheet" href="\/__pair\/vendor\/kit\.css"/,
  );
  assert.match(tsxHtml, /<script type="importmap">/);
  assert.match(tsxHtml, /"@\/ui":"\/__pair\/vendor\/kit\.js"/);
  assert.match(tsxHtml, /id="__pair_tsx_root__"/);
  assert.match(tsxHtml, /\/s\/tsx-ses\/p\/diff-view\/module\.js/);

  // Verify compiled JS module endpoint returns browser ESM keeping @/ui external
  const modRes = await fetch(`${harness.url}/s/tsx-ses/p/diff-view/module.js`);
  assert.equal(modRes.status, 200);
  assert.match(modRes.headers.get("content-type") ?? "", /javascript/);
  const modCode = await modRes.text();
  assert.match(modCode, /from\s*["']@\/ui["']/);

  // Verify eager TSX compilation rejects broken TSX with HTTP 400 before saving
  const brokenRes = await fetch(
    `${harness.url}/api/pair/sessions/tsx-ses/pages`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "broken-tsx",
        title: "Broken",
        kind: "tsx",
        content: "export default function Broken( { return <div /",
      }),
    },
  );
  assert.equal(brokenRes.status, 400);
  const brokenPayload = z
    .object({ error: z.string() })
    .parse(await brokenRes.json());
  assert.match(brokenPayload.error, /TSX compile error/i);
  const afterBroken = harness.sessions.getSession("tsx-ses");
  assert.equal(
    afterBroken?.rounds
      .find((r) => r.number === afterBroken.round)
      ?.pages.some((p) => p.id === "broken-tsx"),
    false,
  );

  // Verify shell still renders compile error cleanly if broken TSX already exists in store
  harness.sessions.upsertPage("tsx-ses", {
    id: "stored-broken-tsx",
    title: "Broken",
    kind: "tsx",
    content: "export default function Broken( { return <div /",
  });
  const errHtml = await (
    await fetch(`${harness.url}/s/tsx-ses/p/stored-broken-tsx`)
  ).text();
  assert.match(errHtml, /data-tsx-error="1"/);
  assert.match(errHtml, /TSX compile error/);
});

void test("Plan snapshot enforcement rejects HTML and TSX open decisions and exports validated PlanBundle", async (t) => {
  assert.equal(countOpenDecisions('<button data-choice="a">A</button>'), 1);
  assert.equal(
    countOpenDecisions(
      '<section data-choice-group="g1"><button data-choice="g1"></button><button data-choice="g1"></button></section>',
    ),
    1,
  );
  assert.equal(countOpenDecisions('<div class="card decision">Pick</div>'), 1);
  assert.equal(countOpenDecisions('<Decision id="db" label="DB" />'), 1);
  assert.equal(countOpenDecisions("<h1>Final plan</h1><p>Settled.</p>"), 0);

  const harness = await startPairHarness(t);

  await fetch(`${harness.url}/api/pair/sessions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: "plan-ses",
      title: "Auth refactor",
      phase: "plan",
      agreed: {
        task: { title: "Migrate session tokens" },
        items: [{ title: "Use opaque tokens", detail: "Rotate every 24h." }],
      },
      pages: [
        {
          id: "plan-doc",
          title: "Implementation plan",
          content:
            '<h1>Plan</h1><button type="button" data-choice="storage">SQLite</button>',
        },
      ],
    }),
  });

  const openRes = await fetch(`${harness.url}/api/pair/sessions/plan-ses/plan`);
  assert.equal(openRes.status, 409);

  await fetch(`${harness.url}/api/pair/sessions/plan-ses/pages`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: "plan-doc",
      title: "Implementation plan",
      content:
        "<h1>Implementation plan</h1><p>Store opaque tokens in SQLite.</p>",
    }),
  });

  const okRes = await fetch(`${harness.url}/api/pair/sessions/plan-ses/plan`);
  assert.equal(okRes.status, 200);
  const planPayload = z
    .object({
      bundle: PlanBundleSchema,
      handoffPrompt: z.string().min(20),
    })
    .parse(await okRes.json());
  assert.equal(planPayload.bundle.openDecisionCount, 0);

  const readyHtml = await (
    await fetch(`${harness.url}/s/plan-ses/p/plan-doc`)
  ).text();
  // Pure content canvas: zero injected plan handoff banners inside .pair-doc
  assert.equal(readyHtml.includes("data-plan-handoff"), false);
  assert.equal(readyHtml.includes("pair-plan-strip"), false);
  assert.match(
    readyHtml,
    /<article class="pair-doc" data-pair-canvas="1"><nav class="pg-strip" data-pair-ignore="1"[^>]*>[\s\S]*?<\/nav><h1>Implementation plan<\/h1>/,
  );
});

void test("Snapshot state lives in rail chrome and GET /api/pair/sessions/:id/view serves SPA fragments", async (t) => {
  const harness = await startPairHarness(t);

  await fetch(`${harness.url}/api/pair/sessions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: "spa-ses",
      title: "SPA Demo",
      lease: makeActiveLease("Codex"),
      pages: [
        {
          id: "overview",
          title: "Overview",
          content: "<h1>Round 1 Overview</h1><p>Initial draft.</p>",
        },
      ],
    }),
  });

  await fetch(`${harness.url}/api/pair/sessions/spa-ses/rounds`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      phase: "iterate",
      pages: [
        {
          id: "overview",
          title: "Overview",
          content: "<h1>Round 2 Overview</h1><p>Refined.</p>",
        },
        {
          id: "chart",
          title: "Chart",
          kind: "tsx",
          content:
            "export default function Chart() { return <div>Chart</div>; }",
        },
      ],
    }),
  });

  // Older round HTML page keeps .pair-doc pure and renders Snapshot chrome on rail Round button
  const snapRes = await fetch(`${harness.url}/s/spa-ses/r/1/p/overview`);
  assert.equal(snapRes.status, 200);
  assert.equal(snapRes.headers.get("cache-control"), "no-store");
  assert.match(
    snapRes.headers.get("set-cookie") ?? "",
    /pair-last=spa-ses; Path=\/; HttpOnly; SameSite=Lax/,
  );
  const snapHtml = await snapRes.text();
  assert.equal(snapHtml.includes("pair-snapshot-bar"), false);
  assert.match(
    snapHtml,
    /<article class="pair-doc" data-pair-canvas="1"><nav class="pg-strip" data-pair-ignore="1"[^>]*>[\s\S]*?<\/nav><h1>Round 1 Overview<\/h1>/,
  );
  const snapRail = extractRailMarkup(snapHtml);
  assert.match(snapRail, /class="pair-round-btn is-snapshot"/);
  assert.match(snapRail, /id="pairSnapshotBadge">Snapshot<\/span>/);
  assert.match(snapRail, /Go to Latest \(Round 2\)/);

  const FragmentSchema = z.object({
    title: z.string(),
    documentTitle: z.string(),
    route: z.string(),
    round: z.number(),
    latestRound: z.number(),
    view: z.enum(["agreed", "work", "page"]),
    html: z.string(),
    tsxModuleUrl: z.string().nullable(),
    tsxCompileError: z.string().nullable(),
    isSnapshot: z.boolean(),
  });

  // Agreed view fragment
  const agreedFragRes = await fetch(
    `${harness.url}/api/pair/sessions/spa-ses/view?view=agreed`,
  );
  assert.equal(agreedFragRes.status, 200);
  assert.equal(agreedFragRes.headers.get("cache-control"), "no-store");
  const agreedFrag = FragmentSchema.parse(await agreedFragRes.json());
  assert.equal(agreedFrag.title, "Agreed");
  assert.equal(agreedFrag.documentTitle, "Agreed · SPA Demo");
  assert.equal(agreedFrag.route, "/s/spa-ses/agreed");
  assert.equal(agreedFrag.round, 2);
  assert.equal(agreedFrag.latestRound, 2);
  assert.equal(agreedFrag.isSnapshot, false);
  assert.equal(agreedFrag.tsxModuleUrl, null);
  assert.match(agreedFrag.html, /<h1>Agreed<\/h1>/);

  // TSX page fragment returns tsxModuleUrl + mount root
  const tsxFragRes = await fetch(
    `${harness.url}/api/pair/sessions/spa-ses/view?view=page&page=chart`,
  );
  assert.equal(tsxFragRes.status, 200);
  const tsxFrag = FragmentSchema.parse(await tsxFragRes.json());
  assert.equal(tsxFrag.route, "/s/spa-ses/p/chart");
  assert.equal(tsxFrag.isSnapshot, false);
  assert.match(
    tsxFrag.tsxModuleUrl ?? "",
    /^\/s\/spa-ses\/p\/chart\/module\.js\?v=/,
  );
  assert.equal(tsxFrag.tsxCompileError, null);
  assert.match(tsxFrag.html, /id="__pair_tsx_root__"/);

  // Older round snapshot fragment
  const snapFragRes = await fetch(
    `${harness.url}/api/pair/sessions/spa-ses/view?view=page&page=overview&round=1`,
  );
  assert.equal(snapFragRes.status, 200);
  const snapFrag = FragmentSchema.parse(await snapFragRes.json());
  assert.equal(snapFrag.route, "/s/spa-ses/r/1/p/overview");
  assert.equal(snapFrag.round, 1);
  assert.equal(snapFrag.latestRound, 2);
  assert.equal(snapFrag.isSnapshot, true);
  assert.match(snapFrag.html, /Round 1 Overview/);

  // Validation error cases
  const badView = await fetch(
    `${harness.url}/api/pair/sessions/spa-ses/view?view=unknown`,
  );
  assert.equal(badView.status, 400);
  const missingPage = await fetch(
    `${harness.url}/api/pair/sessions/spa-ses/view?view=page&page=nope`,
  );
  assert.equal(missingPage.status, 404);
});

void test("FTS5 search and notifications index pair session pages with origin-relative /s/... hrefs", async (t) => {
  const harness = await startPairHarness(t);

  await fetch(`${harness.url}/api/pair/sessions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: "search-ses",
      title: "Telemetry pipeline",
      lease: makeActiveLease("Codex"),
      pages: [
        {
          id: "ingest",
          title: "Ingest worker",
          content:
            "<h1>Ingest worker</h1><p>Nebula batching collector handles 10k spans.</p>",
        },
      ],
    }),
  });

  await fetch(`${harness.url}/api/pair/sessions/search-ses/rounds`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      phase: "iterate",
      pages: [
        {
          id: "ingest",
          title: "Ingest worker",
          content:
            "<h1>Ingest worker</h1><p>Nebula batching collector handles 25k spans.</p>",
        },
      ],
    }),
  });

  const searchRes = await fetch(
    `${harness.url}/api/search?q=Nebula&namespace=pair`,
  );
  assert.equal(searchRes.status, 200);
  const searchData = z
    .object({
      hits: z.array(
        z.object({
          document: SearchDocumentSchema,
          snippet: z.string(),
          score: z.number(),
        }),
      ),
    })
    .parse(await searchRes.json());
  assert.equal(searchData.hits[0]?.document.href, "/s/search-ses/p/ingest");

  const notifRes = await fetch(
    `${harness.url}/api/notifications?targetId=search-ses`,
  );
  assert.equal(notifRes.status, 200);
  const notifData = z
    .object({
      items: z.array(NotificationItemSchema),
      here: z.array(NotificationItemSchema),
    })
    .parse(await notifRes.json());
  assert.equal(notifData.here[0]?.href, "/s/search-ses/p/ingest");
});

void test("CLI --help has zero side effects, search --json works in any order, start is live, and agreed/read/reply/tsx work", async (t) => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), "pair-cli-test-"));
  t.after(() => rmSync(tempRoot, { recursive: true, force: true }));

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    XDG_STATE_HOME: path.join(tempRoot, "xdg-state"),
    XDG_CONFIG_HOME: path.join(tempRoot, "xdg-config"),
    CODEX_HOME: path.join(tempRoot, "codex-home"),
    PAIR_HUB_PORT: "0",
    PAIR_HUB_HOST: undefined,
    PAIR_HUB_URL: undefined,
    PAIR_HOST: "127.0.0.1",
    PAIR_WAKE: "off",
  };

  // --help on subcommands exits 0 with zero side effects
  const regHelp = createMemoryCliIo({ env, cwd: tempRoot });
  assert.equal(await runPairCli(["register", "--help"], regHelp.io), 0);
  assert.match(regHelp.stdout.join("\n"), /Usage: pair register/);

  const agentsAfterHelp = createMemoryCliIo({ env, cwd: tempRoot });
  assert.equal(await runPairCli(["agents"], agentsAfterHelp.io), 0);
  assert.match(agentsAfterHelp.stdout.join("\n"), /No registered agents/);

  const searchHelp = createMemoryCliIo({ env });
  assert.equal(await runPairCli(["search", "-h"], searchHelp.io), 0);
  assert.match(searchHelp.stdout.join("\n"), /Usage: pair search/);

  // guide files have zero em dashes and zero prose semicolons
  const guideRun = createMemoryCliIo({ env });
  assert.equal(await runPairCli(["guide"], guideRun.io), 0);
  const guideText = guideRun.stdout.join("\n");
  assert.equal(guideText.includes("\u2014"), false);
  assert.equal(guideText.includes(";"), false);

  // check honors PAIR_HOST
  const checkRun = createMemoryCliIo({ env });
  assert.equal(await runPairCli(["check"], checkRun.io), 0);
  assert.match(checkRun.stdout.join("\n"), /hub host: 127\.0\.0\.1/);

  // Connection refused prints actionable hub message
  const deadRun = createMemoryCliIo({
    env: { ...env, PAIR_HUB_PORT: "1" },
  });
  assert.equal(
    await runPairCli(["status", "--session", "none"], deadRun.io),
    1,
  );
  assert.match(deadRun.stderr.join("\n"), /pair hub/);

  // Hub-backed commands
  const harness = await startPairHarness(t);
  const hubEnv: NodeJS.ProcessEnv = {
    ...env,
    PAIR_HUB_PORT: String(harness.port),
    PAIR_HUB_HOST: "127.0.0.1",
  };

  // pair start creates a LIVE session by default
  const startRun = createMemoryCliIo({ env: hubEnv });
  assert.equal(
    await runPairCli(
      ["start", "--id", "cli-ses", "--title", "CLI Workflow"],
      startRun.io,
    ),
    0,
  );
  assert.match(startRun.stdout.join("\n"), /liveness: live/);

  const statusRun = createMemoryCliIo({ env: hubEnv });
  assert.equal(
    await runPairCli(["status", "--session", "cli-ses"], statusRun.io),
    0,
  );
  assert.match(statusRun.stdout.join("\n"), /cli-ses \(live\)/);

  // pair agreed updates Agreed
  const agreedRun = createMemoryCliIo({ env: hubEnv });
  assert.equal(
    await runPairCli(
      [
        "agreed",
        "--session",
        "cli-ses",
        "--task-title",
        "Ship CLI",
        "--item-title",
        "Auto-live lease",
        "--item-detail",
        "pair start starts live",
      ],
      agreedRun.io,
    ),
    0,
  );
  assert.match(agreedRun.stdout.join("\n"), /agreed updated: cli-ses \(1 item/);

  // pair publish auto-detects .tsx extension
  const tsxFile = path.join(tempRoot, "demo.tsx");
  writeFileSync(
    tsxFile,
    "export default function Demo() { return <div>Quasar TSX</div>; }",
    "utf8",
  );
  const pubRun = createMemoryCliIo({ env: hubEnv, cwd: tempRoot });
  assert.equal(
    await runPairCli(
      [
        "publish",
        "--session",
        "cli-ses",
        "--page",
        "demo",
        "--title",
        "Demo",
        "--file",
        tsxFile,
      ],
      pubRun.io,
    ),
    0,
  );
  assert.match(
    pubRun.stdout.join("\n"),
    /published \(tsx\): http:\/\/127\.0\.0\.1:\d+\/s\/cli-ses\/p\/demo/,
  );

  // pair search --json Quasar and pair search Quasar --json match identically
  const searchBefore = createMemoryCliIo({ env: hubEnv });
  assert.equal(
    await runPairCli(["search", "--json", "Quasar"], searchBefore.io),
    0,
  );
  const searchAfter = createMemoryCliIo({ env: hubEnv });
  assert.equal(
    await runPairCli(["search", "Quasar", "--json"], searchAfter.io),
    0,
  );
  assert.equal(searchBefore.stdout.join("\n"), searchAfter.stdout.join("\n"));
  assert.match(searchBefore.stdout.join("\n"), /\/s\/cli-ses\/p\/demo/);

  // pair read & pair reply against a thread
  const threadCreate = await fetch(
    `${harness.url}/api/targets/cli-ses/threads`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "th-1",
        anchor: { type: "page" },
        author: "reviewer",
        text: "Looks crisp, ship it?",
      }),
    },
  );
  assert.equal(threadCreate.status, 201);

  const readRun = createMemoryCliIo({ env: hubEnv });
  assert.equal(
    await runPairCli(
      ["read", "--session", "cli-ses", "--thread", "th-1"],
      readRun.io,
    ),
    0,
  );
  assert.match(readRun.stdout.join("\n"), /Looks crisp, ship it\?/);

  const replyRun = createMemoryCliIo({ env: hubEnv });
  assert.equal(
    await runPairCli(
      [
        "reply",
        "--session",
        "cli-ses",
        "--thread",
        "th-1",
        "--text",
        "Shipping now.",
      ],
      replyRun.io,
    ),
    0,
  );
  assert.match(replyRun.stdout.join("\n"), /replied: cli-ses\/th-1/);
});
