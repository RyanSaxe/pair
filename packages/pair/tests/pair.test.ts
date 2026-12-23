import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { createToolHandlers } from "@ryansaxe/pair-mcp";
import type { PairToolHandlers } from "@ryansaxe/pair-mcp";
import {
  NotificationItemSchema,
  SearchDocumentSchema,
} from "@ryansaxe/pair-protocol";
import { createPairServer } from "@ryansaxe/pair-server";
import type { PairServerHandle } from "@ryansaxe/pair-server";
import { z } from "zod";
import {
  PairSessionStore,
  PlanBundleSchema,
  countOpenDecisions,
  createPairPlugin,
  getPhaseSendIntents,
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
  readonly tools: PairToolHandlers;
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
  const tools = createToolHandlers({ hub: server });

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
  assert.equal(overlayConfig.hostOwnsNavigation, true);
  const dockActions = z
    .array(
      z.object({
        id: z.string(),
        icon: z.string(),
        position: z.string(),
        eventName: z.string(),
        shortcut: z.string(),
        priority: z.number(),
        active: z.boolean().optional(),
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
  assert.equal(dockActions[0]?.active, undefined);

  const settingsSections = z
    .array(
      z.object({
        id: z.string(),
        label: z.string(),
        description: z.string().optional(),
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

void test("Quiet Left Rail enforces Round 34 corrections: data-pair-ignore, dock sidebar toggle, no theme picker, no redundant pills", async (t) => {
  const harness = await startPairHarness(t);

  await harness.tools.create_collection({
    id: "design-v1",
    title: "pair 1.0 design",
    providerId: "pair",
    lease: makeActiveLease("Claude Code"),
    metadata: { phase: "iterate" },
    pages: [
      {
        id: "shell-spec",
        title: "Shell layout",
        status: "published",
        content: "<h1>Shell layout</h1><p>Quiet rail and centered canvas.</p>",
      },
    ],
  });

  await harness.tools.create_collection({
    id: "offline-ses",
    title: "Offline exploration",
    providerId: "pair",
    lease: null,
  });

  const agreedRes = await fetch(`${harness.url}/s/design-v1/agreed`);
  assert.equal(agreedRes.headers.get("cache-control"), "no-store");
  assert.match(
    agreedRes.headers.get("set-cookie") ?? "",
    /pair-last=design-v1; Path=\/; HttpOnly; SameSite=Lax/,
  );
  const agreedHtml = await agreedRes.text();
  const railHtml = extractRailMarkup(agreedHtml);

  // Non-selectable sidebar, grips & scrim, and always-emitted importmap
  assert.match(railHtml, /data-pair-ignore="1"/);
  assert.match(agreedHtml, /class="pair-scrim" data-pair-ignore="1"/);
  assert.match(agreedHtml, /class="pair-grip left" data-pair-ignore="1"/);
  assert.match(agreedHtml, /class="pair-grip right" data-pair-ignore="1"/);
  assert.match(agreedHtml, /class="pair-grip side" data-pair-ignore="1"/);
  assert.match(agreedHtml, /<script type="importmap">/);

  // Quiet sidebar: zero redundant agent pills and zero bottom progress card
  assert.equal(railHtml.includes("Claude Code connected"), false);
  assert.equal(railHtml.includes("No live agent"), false);
  assert.equal(railHtml.includes("pair-badge"), false);
  assert.equal(railHtml.includes("pair-progress"), false);
  assert.doesNotMatch(railHtml, /All sessions &amp; artifacts/);

  // Empty Agreed shows clean empty-state line, never a hollow card box
  assert.match(agreedHtml, /No alignments recorded yet\./);

  // Real @ryansaxe/pair-overlay config & module boot
  assert.match(agreedHtml, /window\.__PAIR_OVERLAY_CONFIG__\s*=/);
  assert.match(
    agreedHtml,
    /<script type="module" src="\/__pair\/overlay\/overlay\.js"[^>]*><\/script>/,
  );

  const overlayConfig = extractOverlayConfig(agreedHtml);
  assert.equal(overlayConfig.artifactId, "design-v1");
  assert.equal(overlayConfig.apiBase, "/__pair/api/artifacts/design-v1");
  assert.equal(overlayConfig.hubBase, "");
  assert.equal(overlayConfig.liveness, "live");
  assert.equal(overlayConfig.namespace, "pair");
  assert.equal(overlayConfig.suppressStatusPill, false);
  assert.deepEqual(overlayConfig.ignoreSelectors, ["[data-pair-ignore]"]);

  // Session phase + metadata sync into Collection.metadata on @ryansaxe/pair-server
  const syncedCollection = harness.server.store.getCollection("design-v1");
  assert.deepEqual(syncedCollection?.metadata, {
    phase: "iterate",
    searchSubtitle: "round 1",
    agreedCount: 0,
    proposals: [],
  });
  assert.equal(getPhaseSendIntents("plan")[0]?.id, "update-plan");

  assertQuietRailOverlayConfig(overlayConfig);

  const sendIntents = z
    .array(z.object({ id: z.string(), label: z.string() }))
    .parse(overlayConfig.sendIntents);
  assert.equal(sendIntents[0]?.id, "keep-iterating");

  // Starting a page shows quiet pulsing dot in nav (no bottom .pair-progress card)
  await harness.tools.update_collection({
    collectionId: "design-v1",
    pages: [
      {
        id: "theme-spec",
        title: "Theme tokens",
        status: "started",
        content: "",
        progressNote: "Checking contrast",
      },
    ],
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

  await harness.tools.create_collection({
    id: "tsx-ses",
    title: "TSX Review",
    providerId: "pair",
    lease: makeActiveLease("Codex"),
    pages: [
      {
        id: "intro",
        title: "Intro",
        content: "<h1>Round 1</h1>",
      },
    ],
  });

  // Reviewer submits feedback on Round 1 so Round 2 can be published via create_artifact
  harness.server.store.createFeedback("tsx-ses", {
    revision: 1,
    intent: "keep-iterating",
    summary: "Add TSX diff view",
    items: [],
  });

  // Publish Round 2 TSX page via create_artifact(collectionId, pageId, round: 2)
  const tsxSource = [
    'import { Page, CodeView } from "@/ui";',
    "export default function ReviewPage() {",
    '  return <Page title="Diff"><CodeView title="a.ts" code="const x = 1;" /></Page>;',
    "}",
  ].join("\n");

  const pubRes = await harness.tools.create_artifact({
    collectionId: "tsx-ses",
    pageId: "diff-view",
    title: "Diff View",
    kind: "tsx",
    round: 2,
    content: tsxSource,
  });
  assert.equal(pubRes.href, "/s/tsx-ses/p/diff-view");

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

  // Verify eager TSX compilation rejects broken TSX before saving
  await assert.rejects(
    () =>
      harness.tools.create_artifact({
        collectionId: "tsx-ses",
        pageId: "broken-tsx",
        title: "Broken",
        kind: "tsx",
        content: "export default function Broken( { return <div /",
      }),
    /TSX compile error/i,
  );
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

  await assert.rejects(
    () =>
      harness.tools.create_collection({
        id: "plan-ses-rejected",
        title: "Auth refactor",
        providerId: "pair",
        metadata: { phase: "plan" },
        pages: [
          {
            id: "plan-doc",
            title: "Implementation plan",
            content:
              '<h1>Plan</h1><button type="button" data-choice="storage">SQLite</button>',
          },
        ],
      }),
    /Cannot enter "plan" phase/,
  );

  await harness.tools.create_collection({
    id: "plan-ses",
    title: "Auth refactor",
    providerId: "pair",
    metadata: {
      phase: "iterate",
      agreed: {
        task: { title: "Migrate session tokens" },
        items: [{ title: "Use opaque tokens", detail: "Rotate every 24h." }],
      },
    },
    pages: [
      {
        id: "plan-doc",
        title: "Implementation plan",
        content:
          '<h1>Plan</h1><button type="button" data-choice="storage">SQLite</button>',
      },
    ],
  });

  const openRes = await fetch(`${harness.url}/api/pair/sessions/plan-ses/plan`);
  assert.equal(openRes.status, 409);

  await harness.tools.update_collection({
    collectionId: "plan-ses",
    metadata: { phase: "plan" },
    pages: [
      {
        id: "plan-doc",
        title: "Implementation plan",
        content:
          '<h1>Implementation plan</h1><div class="bg-card grid grid-cols-2 p-6"><p>Store opaque tokens in SQLite.</p></div>',
      },
    ],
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

  // GET /s/:id/plan HTML injects compiled Tailwind v4 utilities
  const planHtmlRes = await fetch(`${harness.url}/s/plan-ses/plan`);
  assert.equal(planHtmlRes.status, 200);
  const planHtml = await planHtmlRes.text();
  assert.match(planHtml, /@layer theme, base, components, utilities;/);
  assert.match(planHtml, /<style id="__pair_tw__">[^<]*\.grid-cols-2\{/);
  assert.match(planHtml, /\.bg-card\{background-color:var\(--card\)\}/);

  const readyHtml = await (
    await fetch(`${harness.url}/s/plan-ses/p/plan-doc`)
  ).text();
  // Pure content canvas: zero injected plan handoff banners inside .pair-doc
  assert.equal(readyHtml.includes("data-plan-handoff"), false);
  assert.equal(readyHtml.includes("pair-plan-strip"), false);
  assert.match(
    readyHtml,
    /<article class="pair-doc" data-pair-canvas="1"(?: data-pair-page-id="[^"]*")?><nav class="pg-strip" data-pair-ignore="1"[^>]*>[\s\S]*?<\/nav><h1>Implementation plan<\/h1>/,
  );
});

void test("Snapshot state lives in rail chrome and GET /api/pair/sessions/:id/view serves SPA fragments", async (t) => {
  const harness = await startPairHarness(t);

  await harness.tools.create_collection({
    id: "spa-ses",
    title: "SPA Demo",
    providerId: "pair",
    lease: makeActiveLease("Codex"),
    pages: [
      {
        id: "overview",
        title: "Overview",
        content: "<h1>Round 1 Overview</h1><p>Initial draft.</p>",
      },
    ],
  });

  await harness.tools.update_collection({
    collectionId: "spa-ses",
    round: 2,
    metadata: { phase: "iterate", allowNewRound: true },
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
        content: "export default function Chart() { return <div>Chart</div>; }",
      },
    ],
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
    /<article class="pair-doc" data-pair-canvas="1"(?: data-pair-page-id="[^"]*")?><nav class="pg-strip" data-pair-ignore="1"[^>]*>[\s\S]*?<\/nav><h1>Round 1 Overview<\/h1>/,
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

  // Legacy CLI HTTP write & list routes are removed (404)
  for (const [method, endpoint] of [
    ["GET", "/api/pair/sessions"],
    ["POST", "/api/pair/sessions"],
    ["GET", "/api/pair/sessions/spa-ses"],
    ["POST", "/api/pair/sessions/spa-ses/agreed"],
    ["POST", "/api/pair/sessions/spa-ses/rounds"],
    ["POST", "/api/pair/sessions/spa-ses/pages"],
    ["POST", "/api/pair/sessions/spa-ses/phase"],
    ["POST", "/api/pair/sessions/spa-ses/progress"],
    ["POST", "/api/pair/sessions/spa-ses/proposals"],
  ] as const) {
    const res = await fetch(`${harness.url}${endpoint}`, { method });
    assert.equal(res.status, 404, `${method} ${endpoint} should return 404`);
  }
});

void test("FTS5 search and notifications index pair session pages with origin-relative /s/... hrefs", async (t) => {
  const harness = await startPairHarness(t);

  await harness.tools.create_collection({
    id: "search-ses",
    title: "Telemetry pipeline",
    providerId: "pair",
    lease: makeActiveLease("Codex"),
    pages: [
      {
        id: "ingest",
        title: "Ingest worker",
        content:
          "<h1>Ingest worker</h1><p>Nebula batching collector handles 10k spans.</p>",
      },
    ],
  });

  await harness.tools.update_collection({
    collectionId: "search-ses",
    round: 2,
    metadata: { phase: "iterate", allowNewRound: true },
    pages: [
      {
        id: "ingest",
        title: "Ingest worker",
        content:
          "<h1>Ingest worker</h1><p>Nebula batching collector handles 25k spans.</p>",
      },
    ],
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
  assert.equal(notifData.here.length, 0);
});

void test("pair CLI exposes only the 5 OS/terminal commands with zero side effects on --help", async (t) => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), "pair-cli-test-"));
  t.after(() => rmSync(tempRoot, { recursive: true, force: true }));

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    XDG_STATE_HOME: path.join(tempRoot, "xdg-state"),
    XDG_CONFIG_HOME: path.join(tempRoot, "xdg-config"),
    CODEX_HOME: path.join(tempRoot, "codex-home"),
    PAIR_WAKE: "off",
  };

  // Top-level --help lists only the 5 OS commands and points browser sessions to pair-mcp
  const topHelp = createMemoryCliIo({ env, cwd: tempRoot });
  assert.equal(await runPairCli(["--help"], topHelp.io), 0);
  const helpOut = topHelp.stdout.join("\n");
  for (const cmd of ["register", "agents", "message", "spawn", "setup-codex"]) {
    assert.match(helpOut, new RegExp(`\\b${cmd}\\b`));
  }
  assert.match(helpOut, /pair-mcp/);

  // --help on subcommands exits 0 with zero side effects
  const regHelp = createMemoryCliIo({ env, cwd: tempRoot });
  assert.equal(await runPairCli(["register", "--help"], regHelp.io), 0);
  assert.match(regHelp.stdout.join("\n"), /Usage: pair register/);

  const agentsAfterHelp = createMemoryCliIo({ env, cwd: tempRoot });
  assert.equal(await runPairCli(["agents"], agentsAfterHelp.io), 0);
  assert.match(agentsAfterHelp.stdout.join("\n"), /No registered agents/);

  // Removed session/guide/hub/check commands fail clearly as unknown commands
  for (const removed of [
    "start",
    "status",
    "phase",
    "agreed",
    "publish",
    "progress",
    "propose",
    "read",
    "reply",
    "plan",
    "search",
    "guide",
    "hub",
    "check",
  ]) {
    const run = createMemoryCliIo({ env, cwd: tempRoot });
    assert.equal(await runPairCli([removed], run.io), 1);
    assert.match(
      run.stderr.join("\n"),
      new RegExp(`Unknown command "${removed}"`),
    );
  }

  // setup-codex installs and verifies rules cleanly
  const setupRun = createMemoryCliIo({ env, cwd: tempRoot });
  assert.equal(await runPairCli(["setup-codex"], setupRun.io), 0);
  const checkRun = createMemoryCliIo({ env, cwd: tempRoot });
  assert.equal(await runPairCli(["setup-codex", "--check"], checkRun.io), 0);
  assert.match(checkRun.stdout.join("\n"), /installed:/);
});

void test("Concept A Outline rail: hostOwnsNavigation, clean round labels without iterate leak, and plain v1 vs expandable v2 rows", async (t) => {
  const harness = await startPairHarness(t);

  await harness.tools.create_collection({
    id: "outline-ses",
    title: "Rate limits RFC",
    providerId: "pair",
    lease: makeActiveLease("Codex"),
    metadata: { phase: "iterate" },
    pages: [
      {
        id: "proposal",
        title: "Proposal",
        status: "published",
        content: "<h1>Proposal v1</h1><p>Fixed window.</p>",
      },
    ],
  });

  await harness.tools.update_collection({
    collectionId: "outline-ses",
    round: 2,
    metadata: { phase: "iterate", allowNewRound: true },
    pages: [
      {
        id: "proposal",
        title: "Proposal",
        status: "published",
        content: "<h1>Proposal v2</h1><p>GCRA algorithm.</p>",
      },
      {
        id: "benchmarks",
        title: "Benchmarks",
        status: "published",
        content: "<h1>Benchmarks</h1><p>p99 1.9 ms.</p>",
      },
    ],
  });

  // Latest round viewing multi-version page ("proposal")
  const latestHtml = await (
    await fetch(`${harness.url}/s/outline-ses/p/proposal`)
  ).text();
  const latestConfig = extractOverlayConfig(latestHtml);
  assertQuietRailOverlayConfig(latestConfig);

  const latestRail = extractRailMarkup(latestHtml);
  // Zero raw "iterate" phase leak in rail chrome or round popover
  assert.equal(latestRail.includes("iterate"), false);
  assert.match(
    latestRail,
    /<small class="pair-round-meta" id="pairRoundMeta">Latest<\/small>/,
  );
  assert.match(
    latestRail,
    /Round 1[\s\S]*?<span class="pair-s">1 page<\/span>/,
  );

  // Single-version page ("benchmarks") renders plain title row: zero v1 tag, zero chevron
  assert.match(
    latestRail,
    /<a class="pair-nav-item" href="\/s\/outline-ses\/p\/benchmarks" data-page-id="benchmarks"><span>Benchmarks<\/span>/,
  );
  assert.equal(latestRail.includes('data-nav-ver="benchmarks"'), false);
  assert.equal(latestRail.includes('data-nav-vers="benchmarks"'), false);

  // Multi-version page ("proposal") renders expandable v2 toggle + inline timeline (no inline Compare)
  assert.match(latestRail, /class="pair-nav-row is-current"/);
  assert.match(
    latestRail,
    /<button type="button" class="pair-nav-ver" data-nav-ver="proposal" aria-expanded="true"[^>]*><span>v2<\/span>/,
  );
  assert.match(
    latestRail,
    /<ol class="pair-nav-vers" id="pair-nav-vers-0" data-nav-vers="proposal">/,
  );
  assert.match(latestRail, /<b>v2<\/b> · Round 2, latest/);
  assert.match(latestRail, /<b>v1<\/b> · Round 1/);
  assert.equal(
    latestRail.includes("pair-nav-cmp"),
    false,
    "Outline timeline must not render inline Compare buttons",
  );

  // Latest round viewing single-version page ("benchmarks"): proposal timeline starts collapsed
  const benchHtml = await (
    await fetch(`${harness.url}/s/outline-ses/p/benchmarks`)
  ).text();
  const benchRail = extractRailMarkup(benchHtml);
  assert.match(benchRail, /data-nav-ver="proposal" aria-expanded="false"/);
  assert.match(
    benchRail,
    /<ol class="pair-nav-vers" id="pair-nav-vers-0" data-nav-vers="proposal" hidden>/,
  );
  assert.equal(benchRail.includes('data-nav-ver="benchmarks"'), false);

  // Past round snapshot: empty round meta is hidden (no "iterate" leak), v1 marked is-past
  const r1Html = await (
    await fetch(`${harness.url}/s/outline-ses/r/1/p/proposal`)
  ).text();
  const r1Rail = extractRailMarkup(r1Html);
  assert.equal(r1Rail.includes("iterate"), false);
  assert.match(
    r1Rail,
    /<small class="pair-round-meta" id="pairRoundMeta" hidden><\/small>/,
  );
  assert.match(
    r1Rail,
    /<button type="button" class="pair-nav-ver is-past" data-nav-ver="proposal" aria-expanded="true"[^>]*><span>v1<\/span>/,
  );

  // SPA view fragments emit clean roundLabel ("Latest" on latest, "" on past)
  const FragRoundSchema = z.object({
    round: z.number(),
    latestRound: z.number(),
    roundLabel: z.string(),
    navHtml: z.string(),
  });
  const latestFrag = FragRoundSchema.parse(
    await (
      await fetch(
        `${harness.url}/api/pair/sessions/outline-ses/view?view=page&page=proposal`,
      )
    ).json(),
  );
  assert.equal(latestFrag.roundLabel, "Latest");
  assert.equal(latestFrag.navHtml.includes('data-nav-ver="benchmarks"'), false);
  assert.match(latestFrag.navHtml, /data-nav-ver="proposal"/);

  const pastFrag = FragRoundSchema.parse(
    await (
      await fetch(
        `${harness.url}/api/pair/sessions/outline-ses/view?view=page&page=proposal&round=1`,
      )
    ).json(),
  );
  assert.equal(pastFrag.roundLabel, "");
  assert.equal(pastFrag.roundLabel.includes("iterate"), false);

  // Explicit custom round label is preserved in round chrome, popover, and version timeline
  harness.sessions.createRound("outline-ses", {
    number: 3,
    label: "Final polish",
    pages: [
      {
        id: "proposal",
        title: "Proposal",
        status: "published",
        content: "<h1>Proposal v3</h1><p>Final polish.</p>",
      },
    ],
  });
  const r3Html = await (
    await fetch(`${harness.url}/s/outline-ses/p/proposal`)
  ).text();
  const r3Rail = extractRailMarkup(r3Html);
  assert.equal(r3Rail.includes("iterate"), false);
  assert.match(
    r3Rail,
    /<small class="pair-round-meta" id="pairRoundMeta">Final polish<\/small>/,
  );
  assert.match(r3Rail, /<span class="pair-nav-ver-sub">Final polish<\/span>/);
  assert.match(r3Rail, /<b>v3<\/b> · Round 3, latest/);

  // Older-round page links without /r/<n> fall back to the most recent round that had the page
  const oldPageRes = await fetch(`${harness.url}/s/outline-ses/p/benchmarks`);
  assert.equal(oldPageRes.status, 200);
  const oldPageHtml = await oldPageRes.text();
  assert.match(oldPageHtml, /<h1>Benchmarks<\/h1>/);
});
