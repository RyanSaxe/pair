import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import {
  NotificationItemSchema,
  SearchDocumentSchema,
} from "@ryansaxe/pair-protocol";
import { z } from "zod";
import { renderRoundProgressCard } from "../src/cards/pair-cards.ts";
import { PairSessionSchema } from "../src/session-types.ts";
import { renderWorkProgressSection } from "../src/shell-work.ts";
import {
  PlanBundleSchema,
  countOpenDecisions,
  getPhaseSendIntents,
  runPairCli,
} from "../src/index.ts";
import {
  createTempDir,
  extractOverlayConfig,
  extractRailMarkup,
  fetchText,
  makeLiveLease,
  startPairHarness,
} from "./helpers.ts";

async function runCli(
  args: readonly string[],
  options: {
    readonly env: NodeJS.ProcessEnv;
    readonly cwd?: string;
    readonly stdinText?: string;
  },
): Promise<{
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await runPairCli(args, {
    stdout: (line) => stdout.push(line),
    stderr: (line) => stderr.push(line),
    env: options.env,
    cwd: options.cwd,
    stdinText: options.stdinText,
    isPidAlive: () => true,
  });
  return { code, stdout: stdout.join("\n"), stderr: stderr.join("\n") };
}

void test("Quiet Left Rail overlay contract: non-selectable chrome, dock sidebar toggle, phase metadata sync, and live page stub", async (t) => {
  const harness = await startPairHarness(t);

  await harness.tools.create_collection({
    id: "design-v1",
    title: "pair 1.0 design",
    providerId: "pair",
    lease: makeLiveLease("Claude Code"),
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

  // Non-selectable sidebar chrome, always-emitted importmap, zero redundant pills or raw "iterate" leak
  assert.match(railHtml, /data-pair-ignore="1"/);
  assert.match(agreedHtml, /<script type="importmap">/);
  assert.equal(railHtml.includes("Claude Code connected"), false);
  assert.equal(railHtml.includes("No live agent"), false);
  assert.equal(railHtml.includes("pair-badge"), false);
  assert.equal(railHtml.includes("pair-progress"), false);
  assert.equal(railHtml.includes("iterate"), false);
  assert.match(agreedHtml, /No alignments recorded yet\./);

  // Overlay config contract
  assert.match(agreedHtml, /\/__pair\/overlay\/overlay\.js/);
  const overlayConfig = extractOverlayConfig(agreedHtml);
  assert.equal(overlayConfig.artifactId, "design-v1");
  assert.equal(overlayConfig.apiBase, "/__pair/api/artifacts/design-v1");
  assert.equal(overlayConfig.hubBase, "");
  assert.equal(overlayConfig.liveness, "live");
  assert.equal(overlayConfig.namespace, "pair");
  assert.equal(overlayConfig.suppressStatusPill, false);
  assert.equal(overlayConfig.hostOwnsNavigation, true);
  assert.deepEqual(overlayConfig.ignoreSelectors, ["[data-pair-ignore]"]);

  const dockActions = z
    .array(
      z.object({
        id: z.string(),
        eventName: z.string(),
        active: z.boolean().optional(),
      }),
    )
    .parse(overlayConfig.dockActions);
  assert.equal(dockActions[0]?.id, "pair-sidebar");
  assert.equal(dockActions[0]?.eventName, "pair:toggle-sidebar");
  assert.equal(dockActions[0]?.active, undefined);

  const sendIntents = z
    .array(z.object({ id: z.string(), label: z.string() }))
    .parse(overlayConfig.sendIntents);
  assert.equal(sendIntents[0]?.id, "keep-iterating");
  assert.equal(getPhaseSendIntents("plan")[0]?.id, "update-plan");

  // Session phase + metadata sync into Collection.metadata on @ryansaxe/pair-server
  const syncedCollection = harness.server.store.getCollection("design-v1");
  assert.deepEqual(syncedCollection?.metadata, {
    phase: "iterate",
    searchSubtitle: "round 1",
    agreedCount: 0,
    proposals: [],
  });

  // Starting a page shows pulsing indicator in nav and live stub on the page route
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
  const activeHtml = await fetchText(`${harness.url}/s/design-v1/p/theme-spec`);
  const activeRail = extractRailMarkup(activeHtml);
  assert.equal(activeRail.includes("pair-progress"), false);
  assert.match(activeRail, /\/s\/design-v1\/p\/theme-spec[\s\S]*pk-pulse/);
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
    lease: makeLiveLease("Codex"),
    pages: [{ id: "intro", title: "Intro", content: "<h1>Round 1</h1>" }],
  });

  harness.server.store.createFeedback("tsx-ses", {
    revision: 1,
    intent: "keep-iterating",
    summary: "Add TSX diff view",
    items: [],
  });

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

  // Only Round 2 carries the "Latest" label
  const session = harness.sessions.getSession("tsx-ses");
  assert.ok(session);
  assert.equal(session.rounds.find((r) => r.number === 1)?.label, undefined);
  assert.equal(session.rounds.find((r) => r.number === 2)?.label, "Latest");

  const tsxHtml = await fetchText(`${harness.url}/s/tsx-ses/p/diff-view`);
  assert.match(tsxHtml, /\/__pair\/vendor\/kit\.css/);
  assert.match(
    tsxHtml,
    /"@\/ui":"\/__pair\/vendor\/kit\.js(?:\?v=[a-f0-9]+)?"/,
  );
  assert.match(tsxHtml, /id="__pair_tsx_root__"/);
  assert.match(tsxHtml, /\/s\/tsx-ses\/p\/diff-view\/module\.js/);

  const modRes = await fetch(`${harness.url}/s/tsx-ses/p/diff-view/module.js`);
  assert.equal(modRes.status, 200);
  assert.match(modRes.headers.get("content-type") ?? "", /javascript/);
  assert.match(await modRes.text(), /from\s*["']@\/ui["']/);

  // Eager TSX compilation rejects broken TSX before saving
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

  // Shell renders compile error cleanly if broken TSX already exists in store
  harness.sessions.upsertPage("tsx-ses", {
    id: "stored-broken-tsx",
    title: "Broken",
    kind: "tsx",
    content: "export default function Broken( { return <div /",
  });
  const errHtml = await fetchText(
    `${harness.url}/s/tsx-ses/p/stored-broken-tsx`,
  );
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
  assert.equal(
    countOpenDecisions(
      `import { Page, CodeView } from "@/ui";
// <Decision id="line-comment" />
/* <Decision id="block-comment" /> */
const sample = \`const tag = <Decision id="tpl-str" />;\`;
export default function Plan() {
  return (
    <Page title="Plan">
      {/* <Decision id="jsx-comment" /> */}
      <CodeView code={'<Decision id="codeview-prop" />'} />
      <CodeView code="<Decision id='double-quoted' />" />
    </Page>
  );
}`,
      "tsx",
    ),
    0,
  );

  const harness = await startPairHarness(t);

  // TSX page referencing <Decision> only inside CodeView strings/comments must NOT block phase: "plan"
  await harness.tools.create_collection({
    id: "plan-tsx-codeview",
    title: "JSX decision lexer check",
    providerId: "pair",
    metadata: { phase: "plan" },
    pages: [
      {
        id: "plan-tsx",
        title: "Plan TSX",
        kind: "tsx",
        content: `import { Page, CodeView } from "@/ui";
export default function Plan() {
  return (
    <Page title="Settled plan">
      {/* <Decision id="ignored" /> */}
      <CodeView code={'<Decision id="doc-example" />'} />
    </Page>
  );
}`,
      },
    ],
  });
  const tsxPlanRes = await fetch(
    `${harness.url}/api/pair/sessions/plan-tsx-codeview/plan`,
  );
  assert.equal(tsxPlanRes.status, 200);

  // Real JSX <Decision /> still blocks phase: "plan"
  await assert.rejects(
    () =>
      harness.tools.create_collection({
        id: "plan-tsx-rejected",
        title: "Open TSX decision",
        providerId: "pair",
        metadata: { phase: "plan" },
        pages: [
          {
            id: "plan-tsx",
            title: "Plan TSX",
            kind: "tsx",
            content: `import { Page, Decision } from "@/ui";
export default function Plan() {
  return <Page title="Open"><Decision id="db" options={[]} /></Page>;
}`,
          },
        ],
      }),
    /Cannot enter "plan" phase/,
  );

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

  // Pure content canvas: zero injected plan handoff banners inside page body
  const readyHtml = await fetchText(`${harness.url}/s/plan-ses/p/plan-doc`);
  assert.equal(readyHtml.includes("data-plan-handoff"), false);
  assert.equal(readyHtml.includes("pair-plan-strip"), false);
  assert.match(readyHtml, /<h1>Implementation plan<\/h1>/);
});

void test("Snapshot state, SPA view fragments, older-round page fallback, no raw iterate leak, and removed legacy routes", async (t) => {
  const harness = await startPairHarness(t);

  await harness.tools.create_collection({
    id: "spa-ses",
    title: "SPA Demo",
    providerId: "pair",
    lease: makeLiveLease("Codex"),
    metadata: { phase: "iterate" },
    pages: [
      {
        id: "overview",
        title: "Overview",
        content: "<h1>Round 1 Overview</h1><p>Initial draft.</p>",
      },
      {
        id: "benchmarks",
        title: "Benchmarks",
        content: "<h1>Round 1 Benchmarks</h1><p>p99 1.9 ms.</p>",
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

  // Older round HTML page keeps canvas pure, marks readOnlyNotes, and never leaks raw "iterate"
  const snapRes = await fetch(`${harness.url}/s/spa-ses/r/1/p/overview`);
  assert.equal(snapRes.status, 200);
  assert.equal(snapRes.headers.get("cache-control"), "no-store");
  assert.match(
    snapRes.headers.get("set-cookie") ?? "",
    /pair-last=spa-ses; Path=\/; HttpOnly; SameSite=Lax/,
  );
  const snapHtml = await snapRes.text();
  assert.equal(snapHtml.includes("pair-snapshot-bar"), false);
  assert.match(snapHtml, /<h1>Round 1 Overview<\/h1>/);
  assert.equal(extractOverlayConfig(snapHtml).readOnlyNotes, true);
  const snapRail = extractRailMarkup(snapHtml);
  assert.equal(snapRail.includes("iterate"), false);
  assert.match(snapRail, /Snapshot/);
  assert.match(snapRail, /Go to Latest \(Round 2\)/);

  // Latest SSR also never leaks raw "iterate" in rail chrome
  const latestHtml = await fetchText(`${harness.url}/s/spa-ses/p/overview`);
  assert.equal(extractRailMarkup(latestHtml).includes("iterate"), false);

  // Older-round page links without /r/<n> fall back to the most recent round that had the page
  const oldPageRes = await fetch(`${harness.url}/s/spa-ses/p/benchmarks`);
  assert.equal(oldPageRes.status, 200);
  assert.match(await oldPageRes.text(), /<h1>Round 1 Benchmarks<\/h1>/);

  const FragmentSchema = z.object({
    title: z.string(),
    documentTitle: z.string(),
    route: z.string(),
    round: z.number(),
    latestRound: z.number(),
    roundLabel: z.string(),
    view: z.enum(["agreed", "work", "page"]),
    html: z.string(),
    tsxModuleUrl: z.string().nullable(),
    tsxCompileError: z.string().nullable(),
    isSnapshot: z.boolean(),
  });

  const fetchFrag = async (query: string) => {
    const res = await fetch(
      `${harness.url}/api/pair/sessions/spa-ses/view?${query}`,
    );
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    return FragmentSchema.parse(await res.json());
  };

  const agreedFrag = await fetchFrag("view=agreed");
  assert.deepEqual(
    [
      agreedFrag.title,
      agreedFrag.documentTitle,
      agreedFrag.route,
      agreedFrag.round,
      agreedFrag.latestRound,
      agreedFrag.isSnapshot,
      agreedFrag.tsxModuleUrl,
    ],
    ["Agreed", "Agreed · SPA Demo", "/s/spa-ses/agreed", 2, 2, false, null],
  );
  assert.match(agreedFrag.html, /<h1>Agreed<\/h1>/);

  const tsxFrag = await fetchFrag("view=page&page=chart");
  assert.equal(tsxFrag.route, "/s/spa-ses/p/chart");
  assert.match(
    tsxFrag.tsxModuleUrl ?? "",
    /^\/s\/spa-ses\/p\/chart\/module\.js\?v=/,
  );
  assert.equal(tsxFrag.tsxCompileError, null);
  assert.match(tsxFrag.html, /id="__pair_tsx_root__"/);

  const snapFrag = await fetchFrag("view=page&page=overview&round=1");
  assert.deepEqual(
    [snapFrag.route, snapFrag.round, snapFrag.isSnapshot],
    ["/s/spa-ses/r/1/p/overview", 1, true],
  );
  assert.equal(snapFrag.roundLabel.includes("iterate"), false);
  assert.match(snapFrag.html, /Round 1 Overview/);

  assert.equal(
    (await fetch(`${harness.url}/api/pair/sessions/spa-ses/view?view=unknown`))
      .status,
    400,
  );
  assert.equal(
    (
      await fetch(
        `${harness.url}/api/pair/sessions/spa-ses/view?view=page&page=nope`,
      )
    ).status,
    404,
  );

  // Legacy CLI HTTP write & list routes are removed (404)
  for (const spec of [
    "GET /api/pair/sessions",
    "POST /api/pair/sessions",
    "GET /api/pair/sessions/spa-ses",
    "POST /api/pair/sessions/spa-ses/agreed",
    "POST /api/pair/sessions/spa-ses/rounds",
    "POST /api/pair/sessions/spa-ses/pages",
    "POST /api/pair/sessions/spa-ses/phase",
    "POST /api/pair/sessions/spa-ses/progress",
    "POST /api/pair/sessions/spa-ses/proposals",
  ]) {
    const [method, endpoint] = spec.split(" ");
    assert.equal(
      (await fetch(`${harness.url}${endpoint}`, { method })).status,
      404,
      spec,
    );
  }
});

void test("GET /api/pair/sessions/:id/export serves standalone round HTML and renderRoundProgressCard sanitizes unsafe hrefs", async (t) => {
  const harness = await startPairHarness(t);

  await harness.tools.create_collection({
    id: "export-ses",
    title: "Export Check",
    providerId: "pair",
    lease: makeLiveLease("Claude Code"),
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
        status: "published",
        content: "<h1>Metrics</h1><p>p95 is 42ms.</p>",
      },
    ],
  });
  await harness.tools.update_collection({
    collectionId: "export-ses",
    round: 2,
    metadata: { allowNewRound: true },
    pages: [
      {
        id: "final",
        title: "Final",
        status: "published",
        content: "<h1>Final</h1><p>Round 2 content.</p>",
      },
    ],
  });

  const latestRes = await fetch(
    `${harness.url}/api/pair/sessions/export-ses/export`,
  );
  assert.equal(latestRes.status, 200);
  assert.equal(latestRes.headers.get("cache-control"), "no-store");
  assert.equal(
    latestRes.headers.get("content-disposition"),
    'attachment; filename="export-ses-round-2.html"',
  );
  const latestHtml = await latestRes.text();
  assert.match(latestHtml, /Round 2 content\./);
  for (const forbidden of [
    "Agreed item excluded from export",
    "Secret agreed task",
    "pair-rail",
    "__PAIR_OVERLAY_CONFIG__",
    "overlay.js",
    "esm.sh",
    "/__pair/vendor/",
  ]) {
    assert.equal(latestHtml.includes(forbidden), false, forbidden);
  }

  const r1Res = await fetch(
    `${harness.url}/api/pair/sessions/export-ses/export?round=1`,
  );
  assert.equal(r1Res.status, 200);
  assert.equal(
    r1Res.headers.get("content-disposition"),
    'attachment; filename="export-ses-round-1.html"',
  );
  const r1Html = await r1Res.text();
  assert.match(r1Html, /Round 1 intro body\.[\s\S]*p95 is 42ms\./);
  assert.equal(r1Html.includes("Round 2 content."), false);
  assert.equal(
    (await fetch(`${harness.url}/api/pair/sessions/export-ses/export?round=0`))
      .status,
    400,
  );
  assert.equal(
    (await fetch(`${harness.url}/api/pair/sessions/export-ses/export?round=99`))
      .status,
    404,
  );

  const nowMs = Date.parse("2026-04-12T10:01:30.000Z");
  const safeHtml = renderRoundProgressCard({
    roundNumber: 2,
    startedAt: "2026-04-12T10:00:00.000Z",
    nowMs,
    items: [
      { id: "o", title: "Overview", state: "done", href: "/s/demo/p/overview" },
      {
        id: "d",
        title: "Docs",
        state: "now",
        href: "https://example.com/docs",
      },
      { id: "q", title: "Queued", state: "queued", href: "/s/demo/p/queued" },
    ],
  });
  assert.match(safeHtml, /1m 30s/);
  assert.match(
    safeHtml,
    /href="\/s\/demo\/p\/overview"[\s\S]*href="https:\/\/example\.com\/docs"/,
  );
  assert.equal(safeHtml.includes('href="/s/demo/p/queued"'), false);

  const guardedHtml = renderRoundProgressCard({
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
        id: "proto",
        title: "Protocol relative",
        state: "now",
        href: "//evil.example/payload",
      },
    ],
  });
  assert.equal(guardedHtml.includes("NaN"), false);
  assert.equal(guardedHtml.includes("javascript:"), false);
  assert.equal(guardedHtml.includes("<a "), false);
  assert.match(guardedHtml, /Unsafe JS link[\s\S]*Protocol relative/);

  // Pending-only round must show queued (open), never a green done checkmark.
  const queuedOnlyHtml = renderRoundProgressCard({
    roundNumber: 8,
    nowMs,
    items: [
      { id: "p1", title: "Published page", state: "done" },
      { id: "p2", title: "Queued page", state: "queued" },
    ],
  });
  assert.match(
    queuedOnlyHtml,
    /<details id="round-progress-r8"[^>]* open>\s*<summary[^>]*>\s*<span class="pair-prog-ic queued"/,
  );
  assert.doesNotMatch(
    queuedOnlyHtml,
    /<summary[^>]*>[\s\S]*pair-prog-ic done[\s\S]*<\/summary>/,
  );

  // Active non-page set_status runs keep the building card running and visible.
  const workSession = PairSessionSchema.parse({
    id: "ses-work-runs",
    title: "Work Runs",
    round: 8,
    agreed: { items: [], updatedAt: "2026-04-12T10:00:00.000Z" },
    rounds: [
      {
        number: 8,
        createdAt: "2026-04-12T10:00:00.000Z",
        updatedAt: "2026-04-12T10:01:00.000Z",
        pages: [
          {
            id: "p1",
            title: "Published page",
            status: "published",
            updatedAt: "2026-04-12T10:01:00.000Z",
          },
          {
            id: "p2",
            title: "Queued page",
            status: "pending",
            updatedAt: "2026-04-12T10:00:00.000Z",
          },
        ],
      },
    ],
    createdAt: "2026-04-12T10:00:00.000Z",
    updatedAt: "2026-04-12T10:01:00.000Z",
  });
  const round = workSession.rounds[0];
  assert.ok(round);
  const buildingWithRunsHtml = renderWorkProgressSection(workSession, round, {
    liveRuns: {
      "proto-slopes": {
        runId: "proto-slopes",
        label: "Slopes prototype",
        state: "running",
        startedAt: "2026-04-12T10:00:30.000Z",
        updatedAt: "2026-04-12T10:01:10.000Z",
        steps: [
          {
            text: "Sampling terrain normals",
            at: "2026-04-12T10:01:10.000Z",
            status: "running",
          },
        ],
      },
    },
  });
  assert.match(buildingWithRunsHtml, /<summary[^>]*>\s*<span class="pk-pulse"/);
  assert.match(buildingWithRunsHtml, /Active runs/);
  assert.match(buildingWithRunsHtml, /Slopes prototype/);
});

void test("FTS5 search and notifications index pair session pages with origin-relative /s/... hrefs", async (t) => {
  const harness = await startPairHarness(t);
  await harness.tools.create_collection({
    id: "search-ses",
    title: "Telemetry pipeline",
    providerId: "pair",
    lease: makeLiveLease("Codex"),
    pages: [
      {
        id: "ingest",
        title: "Ingest",
        content: "<h1>Ingest</h1><p>Nebula batching 10k spans.</p>",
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
        title: "Ingest",
        content: "<h1>Ingest</h1><p>Nebula batching 25k spans.</p>",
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
  assert.equal(notifData.here.length, 1);
  assert.equal(notifData.here[0]?.title, "Round 2 is ready");
  assert.equal(notifData.here[0]?.unread, true);
  assert.equal(notifData.here[0]?.href, "/s/search-ses/p/ingest");
});

void test("pair CLI: OS commands, --help/--version, removed commands, and setup-codex", async (t) => {
  const tempRoot = createTempDir(t, "pair-cli-help-");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PAIR_STATE_DIR: path.join(tempRoot, "state"),
    XDG_CONFIG_HOME: path.join(tempRoot, "xdg-config"),
    CODEX_HOME: path.join(tempRoot, "codex-home"),
    PAIR_WAKE: "off",
  };

  const topHelp = await runCli(["--help"], { env, cwd: tempRoot });
  assert.equal(topHelp.code, 0);
  for (const cmd of "register agents message spawn setup-codex".split(" ")) {
    assert.match(topHelp.stdout, new RegExp(`\\b${cmd}\\b`));
  }
  assert.match(topHelp.stdout, /pair-mcp/);

  const ver = await runCli(["--version"], { env: {} });
  assert.equal(ver.code, 0);
  assert.match(ver.stdout, /^\d+\.\d+\.\d+/);

  const spawnHelp = await runCli(["spawn", "--help"], { env: {} });
  assert.equal(spawnHelp.code, 0);
  assert.match(spawnHelp.stdout, /claude.*codex.*copilot.*pi.*opencode.*agy/i);

  const regHelp = await runCli(["register", "--help"], { env, cwd: tempRoot });
  assert.equal(regHelp.code, 0);
  assert.match(regHelp.stdout, /Usage: pair register/);
  const agentsAfter = await runCli(["agents"], { env, cwd: tempRoot });
  assert.equal(agentsAfter.code, 0);
  assert.match(agentsAfter.stdout, /No registered agents/);

  for (const removed of "start status phase agreed publish progress propose read reply plan search guide hub check".split(
    " ",
  )) {
    const res = await runCli([removed], { env, cwd: tempRoot });
    assert.equal(res.code, 1);
    assert.match(res.stderr, new RegExp(`Unknown command "${removed}"`));
  }

  assert.equal((await runCli(["setup-codex"], { env })).code, 0);
  const check = await runCli(["setup-codex", "--check"], { env });
  assert.equal(check.code, 0);
  assert.match(check.stdout, /installed:/);
});

void test("pair CLI: PAIR_STATE_DIR isolation, identity/token redaction, --hook, and flag parsing", async (t) => {
  const tempRoot = createTempDir(t, "pair-cli-state-");
  const cleanGitEnv = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")),
  );
  const repoDir = path.join(tempRoot, "repo");
  execFileSync("git", ["init", "-b", "feat/qa-branch", repoDir], {
    env: cleanGitEnv,
    stdio: "ignore",
  });

  const baseEnv: NodeJS.ProcessEnv = {
    ...cleanGitEnv,
    PAIR_STATE_DIR: path.join(tempRoot, "state-a"),
    XDG_STATE_HOME: path.join(tempRoot, "unused-xdg-state"),
    XDG_CONFIG_HOME: path.join(tempRoot, "xdg-config"),
    PAIR_AGENT_PID: "39123",
    PAIR_WAKE: "off",
    CLAUDE_CODE_SESSION_ID: "caller-claude-ses",
    PAIR_CLAUDE_SOCKET: "/tmp/caller-secret.sock",
    PAIR_CLAUDE_TOKEN: "super-secret-token-123",
  };
  const ctx = { env: baseEnv, cwd: repoDir };

  assert.equal((await runCli(["register", "--name", "qa-agent"], ctx)).code, 0);
  assert.equal(
    (
      await runCli(
        [
          "register",
          "--name",
          "other-agent",
          "--cli",
          "claude-code",
          "--id",
          "other-ses",
          "--pid",
          "50002",
        ],
        ctx,
      )
    ).code,
    0,
  );

  // --json=true redacts identity.token and isolates caller identity
  const jsonRun = await runCli(["agents", "--json=true"], ctx);
  assert.equal(jsonRun.code, 0);
  assert.equal(jsonRun.stdout.includes("super-secret-token-123"), false);
  const parsedAgents = z
    .array(
      z.object({
        name: z.string(),
        pid: z.number(),
        branch: z.string().nullable(),
        identity: z.record(z.unknown()),
      }),
    )
    .parse(JSON.parse(jsonRun.stdout));
  const qaAgent = parsedAgents.find((a) => a.name === "qa-agent");
  assert.equal(qaAgent?.pid, 39123);
  assert.equal(qaAgent?.branch, "feat/qa-branch");
  const otherEntry = parsedAgents.find((a) => a.name === "other-agent");
  assert.equal(otherEntry?.pid, 50002);
  assert.equal(otherEntry?.identity.socket, undefined);
  assert.equal(otherEntry?.identity.sessionId, undefined);
  assert.equal(otherEntry?.identity.token, undefined);

  // Separate PAIR_STATE_DIR sees zero agents
  const otherState = await runCli(["agents"], {
    env: { PAIR_STATE_DIR: path.join(tempRoot, "state-b"), PAIR_WAKE: "off" },
    cwd: repoDir,
  });
  assert.equal(otherState.code, 0);
  assert.match(otherState.stdout, /No registered agents/);

  // --hook registers silently from stdin JSON and exits 0 on malformed hook payloads
  const hookRun = await runCli(["register", "--hook", "--name", "qa-hook"], {
    ...ctx,
    stdinText: JSON.stringify({ session_id: "hook-sess-1", cwd: repoDir }),
  });
  assert.equal(hookRun.code, 0);
  assert.equal(hookRun.stdout, "");
  assert.ok(
    (await runCli(["agents", "--json"], ctx)).stdout.includes("hook-sess-1"),
  );
  assert.equal(
    (
      await runCli(["register", "--hook", "--pid", "bad"], {
        ...ctx,
        stdinText: "{bad",
      })
    ).code,
    0,
  );

  // Flag parsing: leading dashes in --text, unknown flag, missing flag value
  const dashMsg = await runCli(
    ["message", "--to", "qa-agent", "--text", "--dashes first"],
    ctx,
  );
  assert.equal(dashMsg.code, 0);
  assert.match(dashMsg.stdout, /sent \(logged\) to qa-agent/);

  const bogus = await runCli(["register", "--name", "Bad", "--bogus-flag"], {
    env: baseEnv,
  });
  assert.equal(bogus.code, 1);
  assert.match(bogus.stderr, /Unknown flag "--bogus-flag"/);

  const missing = await runCli(["register", "--name"], ctx);
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /requires a value/i);
});
