import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import {
  NotificationItemSchema,
  PlanBundleSchema,
  SearchDocumentSchema,
} from "@pair/protocol";
import { createPairServer } from "@pair/server";
import type { PairServerHandle } from "@pair/server";
import { z } from "zod";
import {
  PairSessionStore,
  countOpenDecisions,
  createPairPlugin,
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
  const plugin = createPairPlugin({ sessions });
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

void test("shell renders Quiet Left Rail (zero Rail Bell), 5 theme presets, overlay attrs, Agreed, Work proposals, and calm loading page", async (t) => {
  const harness = await startPairHarness(t);

  // Create live, offline, and archived sessions
  const liveRes = await fetch(`${harness.url}/api/pair/sessions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: "design-v1",
      title: "pair 1.0 design",
      phase: "iterate",
      lease: makeActiveLease("Claude Code"),
      agreed: {
        task: {
          title: "Ship Quiet Left Rail shell",
          summary: "Full-bleed canvas with zero top bar and zero rail bell.",
        },
        items: [
          {
            title: "One Bell, in the dock",
            detail: "The rail has no Bell.",
            badge: "New",
          },
          {
            title: "Catppuccin default theme",
            detail: "Five presets share twelve tokens.",
            badge: "Updated",
          },
        ],
      },
      pages: [
        {
          id: "shell-spec",
          title: "Shell layout",
          status: "published",
          content:
            "<h1>Shell layout</h1><p>Full-bleed canvas with collapsible rail.</p>",
        },
        {
          id: "theme-spec",
          title: "Theme tokens",
          status: "started",
          content: "",
          progressNote: "Checking dark mode contrast on cards",
        },
      ],
    }),
  });
  assert.equal(liveRes.status, 201);

  await fetch(`${harness.url}/api/pair/sessions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: "offline-ses",
      title: "Offline exploration",
    }),
  });
  await fetch(`${harness.url}/api/pair/sessions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: "archived-ses",
      title: "Archived release",
      archived: true,
    }),
  });

  // Add a work proposal with Plan it first
  const propCreateRes = await fetch(
    `${harness.url}/api/pair/sessions/design-v1/proposals`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "prop-rail",
        title: "Build left rail shell",
        delivers: "Responsive Quiet Left Rail with mobile drawer.",
        steps: ["Rail CSS and collapse", "Session switcher", "Theme switcher"],
        recommend: "sub-session",
        planItFirst: true,
      }),
    },
  );
  assert.equal(propCreateRes.status, 201);

  // Check /s/:id/agreed
  const agreedHtml = await (
    await fetch(`${harness.url}/s/design-v1/agreed`)
  ).text();
  const railHtml = extractRailMarkup(agreedHtml);
  assert.equal(railHtml.includes("data-rail-bell"), false);
  assert.equal(railHtml.includes('aria-label="Notifications"'), false);
  assert.match(railHtml, /Live/);
  assert.match(railHtml, /Offline/);
  assert.match(railHtml, /Archived/);
  assert.match(railHtml, /Catppuccin/);
  assert.match(railHtml, /Warm/);
  assert.match(railHtml, /Neutral/);
  assert.match(railHtml, /Tokyo Night/);
  assert.match(railHtml, /Rose Pine/);
  assert.match(agreedHtml, /One Bell, in the dock/);
  assert.match(agreedHtml, /Catppuccin default theme/);
  assert.match(agreedHtml, /data-pair-overlay="1"/);
  assert.match(agreedHtml, /data-pair-target-id="design-v1"/);
  assert.match(agreedHtml, /data-pair-phase="iterate"/);
  assert.match(agreedHtml, /data-pair-liveness="live"/);
  assert.match(agreedHtml, /data-pair-namespace="pair"/);
  assert.match(agreedHtml, /data-pair-handoff="/);
  assert.match(agreedHtml, /pair:theme/);

  // Check published page
  const pageHtml = await (
    await fetch(`${harness.url}/s/design-v1/p/shell-spec`)
  ).text();
  assert.match(pageHtml, /<h1>Shell layout<\/h1>/);

  // Check calm loading skeleton for started page
  const loadingHtml = await (
    await fetch(`${harness.url}/s/design-v1/p/theme-spec`)
  ).text();
  assert.match(loadingHtml, /data-page-status="started"/);
  assert.match(loadingHtml, /Checking dark mode contrast on cards/);

  // Check /s/:id/work renders read-only status rows and Plan it first switch
  const workHtml = await (
    await fetch(`${harness.url}/s/design-v1/work`)
  ).text();
  assert.match(workHtml, /data-proposal="prop-rail"/);
  assert.match(workHtml, /data-proposal-plan-first="true"/);
  assert.match(workHtml, /aria-checked="true"/);
  assert.match(workHtml, /data-status="queued"/);

  // Toggle Plan it first and start proposal via API
  const toggleRes = await fetch(
    `${harness.url}/api/pair/sessions/design-v1/proposals/prop-rail/action`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "toggle-plan" }),
    },
  );
  assert.equal(toggleRes.status, 200);
  const togglePayload = z
    .object({
      proposal: z.object({ planItFirst: z.boolean(), state: z.string() }),
    })
    .parse(await toggleRes.json());
  assert.equal(togglePayload.proposal.planItFirst, false);
  assert.equal(togglePayload.proposal.state, "open");

  const startPropRes = await fetch(
    `${harness.url}/api/pair/sessions/design-v1/proposals/prop-rail/action`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "here" }),
    },
  );
  assert.equal(startPropRes.status, 200);
  const startedWorkHtml = await (
    await fetch(`${harness.url}/s/design-v1/work`)
  ).text();
  assert.match(startedWorkHtml, /data-proposal-state="here"/);
  assert.match(startedWorkHtml, /data-status="running"/);
});

void test("Plan snapshot enforcement rejects open decisions and exports validated PlanBundle when settled", async (t) => {
  assert.equal(countOpenDecisions('<button data-choice="a">A</button>'), 1);
  assert.equal(
    countOpenDecisions(
      '<section data-choice-group="g1"><button data-choice="g1"></button><button data-choice="g1"></button></section>',
    ),
    1,
  );
  assert.equal(countOpenDecisions('<div class="card decision">Pick</div>'), 1);
  assert.equal(countOpenDecisions("<h1>Final plan</h1><p>Settled.</p>"), 0);

  const harness = await startPairHarness(t);

  await fetch(`${harness.url}/api/pair/sessions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: "plan-ses",
      title: "Auth refactor",
      phase: "iterate",
      agreed: {
        task: { title: "Migrate session tokens" },
        items: [{ title: "Use opaque tokens", detail: "Rotate every 24h." }],
      },
      pages: [
        {
          id: "plan-doc",
          title: "Implementation plan",
          content: "<h1>Draft</h1>",
        },
      ],
    }),
  });

  // Iterate phase refuses plan bundle
  const wrongPhase = await fetch(
    `${harness.url}/api/pair/sessions/plan-ses/plan`,
  );
  assert.equal(wrongPhase.status, 409);

  // Publish Plan round with an open decision control -> refused with 409
  await fetch(`${harness.url}/api/pair/sessions/plan-ses/rounds`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      phase: "plan",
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
  const openBody = z
    .object({ error: z.string(), openDecisionCount: z.number() })
    .parse(await openRes.json());
  assert.equal(openBody.openDecisionCount, 1);

  const blockedHtml = await (
    await fetch(`${harness.url}/s/plan-ses/p/plan-doc`)
  ).text();
  assert.equal(blockedHtml.includes('data-plan-handoff="1"'), false);

  // Remove open decision control -> 200 validated PlanBundle + handoff prompt
  await fetch(`${harness.url}/api/pair/sessions/plan-ses/pages`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: "plan-doc",
      title: "Implementation plan",
      content:
        "<h1>Implementation plan</h1><p>Store opaque tokens in SQLite with 24h rotation.</p>",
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
  assert.equal(planPayload.bundle.collectionId, "plan-ses");
  assert.match(planPayload.handoffPrompt, /Auth refactor/);
  assert.match(planPayload.handoffPrompt, /zero prior session context/i);

  const readyHtml = await (
    await fetch(`${harness.url}/s/plan-ses/p/plan-doc`)
  ).text();
  assert.match(readyHtml, /data-plan-handoff="1"/);
  assert.match(readyHtml, /Build here/);
  assert.match(readyHtml, /Spawn fresh builder/);
  assert.match(readyHtml, /Copy prompt/);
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
            "<h1>Ingest worker</h1><p>Nebula batching collector handles 10k spans per second.</p>",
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
            "<h1>Ingest worker</h1><p>Nebula batching collector handles 25k spans per second.</p>",
        },
      ],
    }),
  });

  const searchSchema = z.object({
    hits: z.array(
      z.object({
        document: SearchDocumentSchema,
        snippet: z.string(),
        score: z.number(),
      }),
    ),
  });
  const searchRes = await fetch(
    `${harness.url}/api/search?q=Nebula&namespace=pair`,
  );
  assert.equal(searchRes.status, 200);
  const searchData = searchSchema.parse(await searchRes.json());
  assert.ok(searchData.hits.length >= 1);
  const hit = searchData.hits[0];
  assert.ok(hit);
  assert.equal(hit.document.namespace, "pair");
  assert.equal(hit.document.href, "/s/search-ses/p/ingest");

  const notifSchema = z.object({
    items: z.array(NotificationItemSchema),
    here: z.array(NotificationItemSchema),
    elsewhere: z.array(NotificationItemSchema),
    unreadCount: z.number(),
  });
  const notifRes = await fetch(
    `${harness.url}/api/notifications?targetId=search-ses`,
  );
  assert.equal(notifRes.status, 200);
  const notifData = notifSchema.parse(await notifRes.json());
  assert.ok(notifData.here.length >= 1);
  assert.equal(notifData.here[0]?.href, "/s/search-ses/p/ingest");
});

void test("standalone CLI (guide, check, register, agents) works with zero hub and hub-backed commands work against test server", async (t) => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), "pair-cli-test-"));
  t.after(() => rmSync(tempRoot, { recursive: true, force: true }));

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    XDG_STATE_HOME: path.join(tempRoot, "xdg-state"),
    XDG_CONFIG_HOME: path.join(tempRoot, "xdg-config"),
    CODEX_HOME: path.join(tempRoot, "codex-home"),
    PAIR_HUB_PORT: "0",
    PAIR_HUB_HOST: "127.0.0.1",
    PAIR_WAKE: "off",
  };

  // guide
  const guideRun = createMemoryCliIo({ env });
  assert.equal(await runPairCli(["guide"], guideRun.io), 0);
  const guideText = guideRun.stdout.join("\n");
  assert.match(guideText, /# pair 1\.0 guide/);
  assert.equal(guideText.includes("\u2014"), false);
  assert.equal(guideText.includes(";"), false);

  const buildGuideRun = createMemoryCliIo({ env });
  assert.equal(
    await runPairCli(["guide", "build-review.md"], buildGuideRun.io),
    0,
  );
  const buildGuideText = buildGuideRun.stdout.join("\n");
  assert.match(buildGuideText, /Build-round review pages/);
  assert.equal(buildGuideText.includes("\u2014"), false);
  assert.equal(buildGuideText.includes(";"), false);

  // check
  const checkRun = createMemoryCliIo({ env });
  assert.equal(await runPairCli(["check"], checkRun.io), 0);
  assert.match(checkRun.stdout.join("\n"), /hub port: 0 \(free\)/);

  // register + agents with zero hub
  const regRun = createMemoryCliIo({ env, cwd: tempRoot });
  assert.equal(
    await runPairCli(
      ["register", "--name", "alpha", "--cli", "generic", "--id", "agent-01"],
      regRun.io,
    ),
    0,
  );
  assert.match(regRun.stdout.join("\n"), /registered: alpha/);

  const listRun = createMemoryCliIo({ env, cwd: tempRoot });
  assert.equal(await runPairCli(["agents"], listRun.io), 0);
  assert.match(listRun.stdout.join("\n"), /alpha\tgeneric\tgeneric:agent-01/);

  // Hub-backed CLI commands against ephemeral test server
  const harness = await startPairHarness(t);
  const hubEnv: NodeJS.ProcessEnv = {
    ...env,
    PAIR_HUB_PORT: String(harness.port),
    PAIR_HUB_HOST: "127.0.0.1",
  };

  const startRun = createMemoryCliIo({ env: hubEnv });
  assert.equal(
    await runPairCli(
      ["start", "--id", "cli-ses", "--title", "CLI Workflow"],
      startRun.io,
    ),
    0,
  );
  assert.match(startRun.stdout.join("\n"), /session: cli-ses/);

  const pubRun = createMemoryCliIo({ env: hubEnv });
  assert.equal(
    await runPairCli(
      [
        "publish",
        "--session",
        "cli-ses",
        "--page",
        "overview",
        "--title",
        "Overview",
        "--html",
        "<h1>Overview</h1><p>Quasar CLI test page.</p>",
      ],
      pubRun.io,
    ),
    0,
  );

  const searchRun = createMemoryCliIo({ env: hubEnv });
  assert.equal(await runPairCli(["search", "Quasar"], searchRun.io), 0);
  assert.match(searchRun.stdout.join("\n"), /\/s\/cli-ses\/p\/overview/);
});
