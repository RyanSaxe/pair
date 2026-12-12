/**
 * Captures light and dark retina PNG screenshots of pair 1.0 sessions and
 * standalone pair-mcp artifacts into assets/ and docs/assets/ using an
 * isolated temporary hub and Chrome for Testing.
 */
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";
import { createPairPlugin, PairSessionStore } from "@ryansaxe/pair";
import { createPairServer } from "@ryansaxe/pair-server";

if (
  process.platform !== "darwin" &&
  process.env.PAIR_ALLOW_NON_MAC_SCREENSHOTS !== "1"
) {
  console.error(
    "npm run screenshots runs on macOS so system font line breaks stay deterministic.",
  );
  process.exit(1);
}

const ROOT_DIR = path.resolve(import.meta.dirname, "..");

const RETRY_CODE = [
  "export async function chargeWithRetry(",
  "  gateway: GatewayClient,",
  "  req: ChargeRequest,",
  "): Promise<ChargeReceipt> {",
  "  const key = req.idempotencyKey;",
  "  for (let attempt = 1; attempt <= 2; attempt += 1) {",
  "    try {",
  "      return await gateway.charge({ ...req, idempotencyKey: key });",
  "    } catch (err) {",
  "      if (!isTransientTimeout(err) || attempt === 2) throw err;",
  "      await sleep(attempt * 800);",
  "    }",
  "  }",
  '  throw new Error("Unreachable");',
  "}",
].join("\n");

const PAIR_RETRY_TSX = `
import { Callout, CodeView, Decision, Page, Section } from "@/ui";

const RETRY_CODE = ${JSON.stringify(RETRY_CODE)};

export default function RetryPolicyPage() {
  return (
    <Page
      title="Retry strategy"
      subtitle="Handle brief payment gateway timeouts without double-charging orders."
    >
      <Callout tone="info" title="Why retry once">
        Gateway timeouts cluster in short 1 to 2 second spikes. One bounded retry
        with a stable idempotency key recovers 94% of transient drops without
        risking duplicate charges.
      </Callout>
      <Section title="Proposed client wrapper">
        <CodeView
          lang="typescript"
          title="src/billing/charge.ts"
          code={RETRY_CODE}
        />
      </Section>
      <Section title="Where should the retry run?">
        <Decision
          id="retry-location"
          question="Choose where retries wait"
          options={[
            {
              value: "checkout-handler",
              label: "Inline in checkout handler",
              description:
                "Keeps the user on the payment step for 800 ms and returns a receipt on the same request.",
              recommended: true,
            },
            {
              value: "background-job",
              label: "Async retry worker",
              description:
                "Returns a pending order immediately and settles via webhook after retry.",
            },
          ]}
        />
      </Section>
    </Page>
  );
}
`;

const MCP_ARTIFACT_TSX = String.raw`
import {
  Callout,
  Checklist,
  Decision,
  Metric,
  MetricGrid,
  Page,
  Section,
} from "@/ui";

export default function CacheRolloutArtifact() {
  return (
    <Page
      title="Cache rollout dashboard"
      subtitle="Standalone interactive artifact published directly via pair-mcp with zero session rail."
    >
      <MetricGrid columns={3}>
        <Metric label="p95 Latency" value="18 ms" delta="-62% vs origin" tone="ok" />
        <Metric label="Cache Hit Rate" value="94.2%" delta="+11.4 pts" tone="ok" />
        <Metric label="Error Budget" value="99.98%" delta="0 regressions" />
      </MetricGrid>
      <Callout tone="info" title="Rollback safety">
        Disabling the cache feature flag routes traffic straight back to the
        primary database with zero schema migration or cache drain required.
      </Callout>
      <Section title="Rollout pace">
        <Decision
          id="rollout-pace"
          question="Pick the initial traffic split"
          options={[
            {
              value: "canary-1",
              label: "Canary 1% for 30 minutes",
              description:
                "Validates hit ratio and tail latency on live read traffic first.",
              recommended: true,
            },
            {
              value: "gradual-10",
              label: "Gradual 10% ramp",
              description:
                "Faster ramp when shadow metrics already look steady.",
            },
          ]}
        />
      </Section>
      <Section title="Pre-flight checks">
        <Checklist
          id="preflight"
          title="Confirm before flipping the flag"
          items={[
            {
              id: "ttl",
              label: "Cap object TTL at 5 minutes on hot keys",
              description: "Prevents stale pricing data during rollout.",
            },
            {
              id: "alerts",
              label: "Verify p99 alert threshold fires above 80 ms",
              description: "Routes straight to on-call before expanding traffic.",
            },
          ]}
        />
      </Section>
    </Page>
  );
}
`;

async function postJson(url, body) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new Error(`POST ${url} failed (${res.status}): ${await res.text()}`);
  }
  return res.json();
}

async function writeIfChanged(outPath, nextBytes) {
  await mkdir(path.dirname(outPath), { recursive: true });
  if (existsSync(outPath)) {
    const prev = await readFile(outPath);
    if (prev.equals(nextBytes)) {
      return false;
    }
  }
  await writeFile(outPath, nextBytes);
  return true;
}

async function seedDemoData(baseUrl, server) {
  const lease = {
    holderId: "demo-agent",
    cli: "Claude Code",
    startedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 24 * 3_600_000).toISOString(),
  };

  await postJson(`${baseUrl}/api/pair/sessions`, {
    id: "payment-retries",
    title: "Payment retry policy",
    phase: "iterate",
    namespace: "billing",
    lease,
    agreed: {
      task: {
        title: "Retry transient payment gateway timeouts safely",
        summary:
          "Add one idempotent retry on gateway timeout without changing checkout latency budgets.",
      },
      items: [
        {
          id: "idem-key",
          title: "Keep one idempotency key per checkout attempt",
          detail:
            "Generated before the first charge call and reused across retries.",
          badge: "New",
        },
        {
          id: "no-decline-retry",
          title: "Never retry HTTP 402 or card declines",
          detail: "Only network timeouts and 502/503 responses are eligible.",
        },
      ],
    },
  });

  await postJson(`${baseUrl}/api/pair/sessions/payment-retries/rounds`, {
    phase: "iterate",
    label: "Round 1",
    pages: [
      {
        id: "retry-strategy",
        title: "Retry strategy",
        kind: "tsx",
        status: "published",
        updated: true,
        content: PAIR_RETRY_TSX,
      },
      {
        id: "rollout-checks",
        title: "Rollout checks",
        kind: "html",
        status: "published",
        content:
          "<p>Monitor gateway timeout recovery rate and p99 checkout latency for 24 hours after enabling retries.</p>",
      },
    ],
  });

  await postJson(`${baseUrl}/api/pair/sessions/payment-retries/proposals`, {
    id: "prop-idempotency",
    title: "Add idempotency keys to gateway requests",
    delivers:
      "Persist one stable idempotency key per checkout intent so retries never double-charge.",
    steps: [
      "Add idempotency_key column with unique index",
      "Thread key through chargeWithRetry wrapper",
      "Add timeout replay integration test",
    ],
    recommend: "sub-session",
    planItFirst: true,
  });

  await postJson(`${baseUrl}/api/pair/sessions/payment-retries/proposals`, {
    id: "prop-metrics",
    title: "Add retry latency and recovery metrics",
    delivers:
      "Emit structured counters for retry attempts, recovered charges, and exhausted timeouts.",
    steps: [
      "Record attempt count on gateway client metrics",
      "Add alert panel for retry rate above 3%",
    ],
    recommend: "new-agent",
    planItFirst: false,
  });

  const seededThread = server.store.createThread("payment-retries", {
    revision: 1,
    anchor: { type: "page" },
    author: "reviewer",
    text: "Should timeouts retry on HTTP 429 rate limits too?",
  });
  server.store.addThreadMessage("payment-retries", seededThread.id, {
    author: "agent",
    text: "Only when the gateway returns a Retry-After header, capped at 5 seconds.",
  });

  const created = await postJson(`${baseUrl}/api/artifacts`, {
    title: "Cache rollout dashboard",
    kind: "tsx",
    content: MCP_ARTIFACT_TSX,
    namespace: "infra",
    summary: "Initial rollout dashboard",
    lease,
  });
  const artifactId = created.artifact?.id ?? created.id;

  await postJson(
    `${baseUrl}/api/targets/${encodeURIComponent(artifactId)}/status`,
    {
      runId: "main",
      label: "Rollout agent",
      state: "running",
      text: "Running load test against 1% canary",
    },
  );
  await postJson(
    `${baseUrl}/api/targets/${encodeURIComponent(artifactId)}/status`,
    {
      runId: "verifier",
      label: "Rollback check",
      state: "done",
      text: "Verified instant flag-off fallback",
    },
  );

  return { sessionId: "payment-retries", artifactId };
}

async function captureTheme(browser, ctxConfig, theme) {
  const { baseUrl, ids } = ctxConfig;
  const ctx = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 2,
    colorScheme: theme,
  });
  const rewritten = [];
  try {
    const page = await ctx.newPage();

    // 1. pair 1.0 session screenshot (Quiet Left Rail + Retry strategy + open Note popover)
    await page.goto(`${baseUrl}/s/${ids.sessionId}/p/retry-strategy`, {
      waitUntil: "load",
    });
    await page.waitForTimeout(600);
    await page.evaluate(() => {
      const p = document.querySelector(".pair-doc p");
      if (!p) return;
      const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
      const node = walker.nextNode();
      if (!node || !node.textContent) return;
      const range = document.createRange();
      range.setStart(node, 0);
      range.setEnd(node, Math.min(28, node.textContent.length));
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
    });
    await page.waitForTimeout(250);
    await page.evaluate(() => {
      const sr = document.querySelector("#__pair_overlay_host__")?.shadowRoot;
      const btn = sr?.querySelector(".seltool button");
      if (btn instanceof HTMLElement) btn.click();
    });
    await page.waitForTimeout(300);
    await page.evaluate(() => {
      const sr = document.querySelector("#__pair_overlay_host__")?.shadowRoot;
      const ta = sr?.querySelector(".popover textarea");
      if (ta instanceof HTMLTextAreaElement) {
        ta.value = "Cap the backoff at 500 ms so checkout stays snappy.";
        ta.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
    await page.waitForTimeout(200);
    const pairPng = await page.screenshot();
    const pairPath = path.join(ROOT_DIR, `assets/pair-${theme}.png`);
    if (await writeIfChanged(pairPath, pairPng)) rewritten.push(pairPath);

    // 2. Standalone pair-mcp artifact screenshot (zero rail + selected Decision + open Option C status drawer)
    await page.goto(`${baseUrl}/a/${ids.artifactId}`, { waitUntil: "load" });
    await page.waitForTimeout(600);
    await page.evaluate(() => {
      const opt = document.querySelector('[data-value="canary-1"]');
      if (opt instanceof HTMLElement) opt.click();
    });
    await page.waitForTimeout(200);
    await page.evaluate(() => {
      const sr = document.querySelector("#__pair_overlay_host__")?.shadowRoot;
      const btn = sr?.querySelector(".status-pill button, .status-pill");
      if (btn instanceof HTMLElement) btn.click();
    });
    await page.waitForTimeout(300);
    const mcpPng = await page.screenshot();
    const mcpPath = path.join(ROOT_DIR, `assets/pair-mcp-${theme}.png`);
    if (await writeIfChanged(mcpPath, mcpPng)) rewritten.push(mcpPath);

    // 3. Work proposals page screenshot
    await page.setViewportSize({ width: 1280, height: 760 });
    await page.goto(`${baseUrl}/s/${ids.sessionId}/work`, {
      waitUntil: "load",
    });
    await page.waitForTimeout(550);
    const workPng = await page.screenshot();
    const workPath = path.join(ROOT_DIR, `assets/work-${theme}.png`);
    if (await writeIfChanged(workPath, workPng)) rewritten.push(workPath);

    // 4. Command Sheet (Cmd+K) search screenshot
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`${baseUrl}/s/${ids.sessionId}/agreed`, {
      waitUntil: "load",
    });
    await page.waitForTimeout(500);
    await page.evaluate(() => {
      const sr = document.querySelector("#__pair_overlay_host__")?.shadowRoot;
      const btn = sr?.querySelector('[data-act="review"]');
      if (btn instanceof HTMLElement) btn.click();
    });
    await page.waitForTimeout(350);
    await page.evaluate(() => {
      const sr = document.querySelector("#__pair_overlay_host__")?.shadowRoot;
      const input = sr?.querySelector(
        ".sh-search input, .sheet input[type='search'], .sheet input",
      );
      if (input instanceof HTMLInputElement) {
        input.value = "retry";
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
    await page.waitForTimeout(450);
    const searchPng = await page.screenshot();
    const searchPath = path.join(ROOT_DIR, `docs/assets/search-${theme}.png`);
    if (await writeIfChanged(searchPath, searchPng)) rewritten.push(searchPath);
  } finally {
    await ctx.close();
  }
  return rewritten;
}

const workDir = await mkdtemp(path.join(tmpdir(), "pair-v1-screenshots-"));
const stateDir = path.join(workDir, "state");
const configDir = path.join(workDir, "config");
const sessions = new PairSessionStore({ stateDir });
const plugin = createPairPlugin({ sessions, configDir });
const server = createPairServer({
  port: 0,
  host: "127.0.0.1",
  stateDir,
  configDir,
  heartbeatMs: 0,
  env: { ...process.env, PAIR_WAKE: "off" },
  plugins: [plugin],
});
plugin.attachServer(server);
const bound = await server.listen();

const browser = await chromium.launch({ headless: true });
try {
  const ids = await seedDemoData(bound.url, server);
  const rewritten = [
    ...(await captureTheme(browser, { baseUrl: bound.url, ids }, "light")),
    ...(await captureTheme(browser, { baseUrl: bound.url, ids }, "dark")),
  ];
  console.log(
    rewritten.length === 0
      ? "All 8 screenshots unchanged."
      : `Wrote ${rewritten.length} screenshots:\n${rewritten.map((p) => `  - ${path.relative(ROOT_DIR, p)}`).join("\n")}`,
  );
} finally {
  await browser.close();
  await server.close();
  await rm(workDir, { recursive: true, force: true });
}
