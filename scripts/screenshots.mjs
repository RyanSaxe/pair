/**
 * Captures 4 light and dark retina PNG pairs (8 total) of pair 1.0 sessions,
 * standalone pair-mcp artifacts (desktop-left + phone-right composite), Work
 * proposals, and the Split Command Workbench into assets/ and docs/assets/
 * using an isolated temporary hub and Chrome for Testing.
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

function tick() {
  return new Promise((resolve) => setTimeout(resolve, 5));
}

const WEBHOOK_BEFORE = [
  "export async function applyWebhook(event: InvoicePaid) {",
  '  const key = { provider: "stripe", eventId: event.id };',
  "  const seen = await db.webhookEvent.findUnique({",
  "    where: { provider_eventId: key },",
  "  });",
  "  if (seen) return;",
  "  await db.$transaction(async (tx) => {",
  "    await tx.ledgerEntry.create({",
  "      data: { invoiceId: event.invoiceId, cents: event.cents },",
  "    });",
  "  });",
  "  await db.webhookEvent.create({ data: key });",
  "}",
].join("\n");

const WEBHOOK_AFTER = [
  "export async function applyWebhook(event: InvoicePaid) {",
  '  const key = { provider: "stripe", eventId: event.id };',
  "  await db.$transaction(async (tx) => {",
  "    const claim = await tx.webhookEvent.createMany({",
  "      data: [key],",
  "      skipDuplicates: true,",
  "    });",
  "    if (claim.count === 0) return;",
  "    await tx.ledgerEntry.create({",
  "      data: { invoiceId: event.invoiceId, cents: event.cents },",
  "    });",
  "  });",
  "}",
].join("\n");

const WEBHOOK_FIX_TSX = `
import { Callout, Checklist, CodeView, Decision, Page, Section } from "@/ui";

const BEFORE = ${JSON.stringify(WEBHOOK_BEFORE)};
const AFTER = ${JSON.stringify(WEBHOOK_AFTER)};

export default function WebhookIdempotencyPage() {
  return (
    <Page
      title="One event, one ledger entry"
      subtitle="Concurrent deliveries currently pass the same existence check."
    >
      <Callout tone="warn">
        Two deliveries can both pass "seen?" before either records the event.
      </Callout>
      <p>
        Claiming the unique event row inside the same transaction ensures the
        ledger write and event claim commit together, while a failed write rolls
        back cleanly so retries succeed.
      </p>
      <Section title="Claim the event before writing">
        <CodeView
          before={BEFORE}
          after={AFTER}
          language="typescript"
          file="src/billing/applyWebhook.ts"
          mode="unified"
        />
      </Section>
      <Section title="Arbitration">
        <Decision
          id="webhook-claim"
          label="Use the database constraint to arbitrate duplicates?"
          options={[
            {
              value: "atomic",
              label: "Atomic claim + ledger transaction",
              description:
                "Enforce uniqueness in PostgreSQL inside the ledger transaction.",
            },
            {
              value: "exists",
              label: "Keep the existence check",
              description:
                "Rely on application-level lookups before recording the event.",
            },
          ]}
        />
      </Section>
      <Section title="Verification">
        <Checklist
          id="webhook-verification"
          items={[
            {
              id: "concurrent",
              label: "Two concurrent deliveries create one entry",
            },
            {
              id: "retryable",
              label: "A failed ledger write leaves the event retryable",
            },
          ]}
        />
      </Section>
    </Page>
  );
}
`;

const FAILURE_CASES_HTML = [
  "<h1>Webhook failure cases</h1>",
  "<p>Expected outcomes for duplicate deliveries, transaction failures, and replays after event retention expires.</p>",
  '<table style="width:100%;border-collapse:collapse;margin-top:16px">',
  '<thead><tr><th style="text-align:left;padding:8px 10px;border-bottom:1px solid rgba(128,128,128,.25)">Case</th><th style="text-align:left;padding:8px 10px;border-bottom:1px solid rgba(128,128,128,.25)">Expected behavior</th></tr></thead>',
  "<tbody>",
  '<tr><td style="padding:8px 10px;border-bottom:1px solid rgba(128,128,128,.16)">Concurrent delivery</td><td style="padding:8px 10px;border-bottom:1px solid rgba(128,128,128,.16)">One ledger entry and one claimed webhook event.</td></tr>',
  '<tr><td style="padding:8px 10px;border-bottom:1px solid rgba(128,128,128,.16)">Transaction failure</td><td style="padding:8px 10px;border-bottom:1px solid rgba(128,128,128,.16)">Claim rolls back with the ledger write so retry succeeds.</td></tr>',
  '<tr><td style="padding:8px 10px">Replay after retention</td><td style="padding:8px 10px">Operational replay policy required before pruning event IDs.</td></tr>',
  "</tbody></table>",
].join("");

const CACHE_DIAGRAM = [
  "flowchart LR",
  '  A["Product API"] --> B{"Redis hit?"}',
  '  B -->|Hit| E["Response"]',
  '  B -->|Miss or error| C["Postgres"]',
  '  C --> D["Cache description"]',
  "  D --> E",
].join("\n");

const DESCRIPTION_CACHE_TSX = `
import { Decision, Diagram, Metric, MetricGrid, Page, Section } from "@/ui";

const SOURCE = ${JSON.stringify(CACHE_DIAGRAM)};

export default function DescriptionCacheArtifact() {
  return (
    <Page
      title="Cache product descriptions for 60 seconds"
      subtitle="Price and stock stay live. Redis failure falls through to Postgres."
    >
      <style>{\`
        .pk-grid {
          display: grid !important;
          grid-template-columns: repeat(3, minmax(0, 1fr)) !important;
          gap: 10px !important;
        }
        .pk-figure {
          margin: 14px 0 !important;
        }
        .pk-figure-stage svg {
          width: 100%;
          max-height: 240px;
          height: auto;
          margin: 0 auto;
        }
        @media (max-width: 520px) {
          .pk-page {
            padding: 20px 16px 88px !important;
          }
          .pk-title {
            font-size: 20px !important;
            line-height: 1.24 !important;
          }
          .pk-sub {
            font-size: 13px !important;
          }
          .pk-metric {
            padding: 9px 10px !important;
          }
          .pk-metric-label {
            font-size: 11px !important;
          }
          .pk-metric-val {
            font-size: 16px !important;
          }
          .pk-figure-stage svg {
            max-height: 180px;
          }
        }
      \`}</style>

      <Diagram
        source={SOURCE}
        caption="Cache-aside reads; Postgres remains authoritative."
      />

      <MetricGrid>
        <Metric label="TTL" value="60 s" />
        <Metric label="Redis timeout" value="25 ms" />
        <Metric label="Max entry" value="64 KiB" />
      </MetricGrid>

      <Section title="Freshness policy">
        <Decision
          id="description-cache-policy"
          label="How should descriptions expire?"
          options={[
            {
              value: "ttl",
              label: "Use a 60-second TTL",
              description:
                "Accept up to one minute of stale description text.",
            },
            {
              value: "invalidate",
              label: "Invalidate after each edit",
              description:
                "Add reliable invalidation delivery before enabling.",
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

  // 1. Webhook delivery session (payments namespace)
  await postJson(`${baseUrl}/api/pair/sessions`, {
    id: "webhook-delivery",
    title: "Webhook delivery",
    phase: "iterate",
    namespace: "payments",
    lease,
    agreed: {
      task: {
        title: "Guarantee one ledger entry per Stripe webhook event",
        summary:
          "Claim the event inside the ledger transaction and verify concurrent delivery safety.",
      },
      items: [
        {
          id: "atomic-claim",
          title: "Claim event IDs inside the ledger transaction",
          detail:
            "Uses PostgreSQL unique (provider, eventId) with skipDuplicates so retries cannot double-post.",
          badge: "New",
        },
        {
          id: "retryable-failure",
          title: "Keep failed ledger writes retryable",
          detail:
            "Rolling back the transaction removes the claim so the next delivery can succeed.",
        },
      ],
    },
  });

  await postJson(`${baseUrl}/api/pair/sessions/webhook-delivery/rounds`, {
    phase: "iterate",
    label: "Iterate",
    pages: [
      {
        id: "idempotency-fix",
        title: "Idempotency fix",
        kind: "tsx",
        status: "published",
        updated: true,
        content: WEBHOOK_FIX_TSX,
      },
      {
        id: "failure-cases",
        title: "Failure cases",
        kind: "html",
        status: "published",
        content: FAILURE_CASES_HTML,
      },
    ],
  });

  // 2. Matching Work continuation proposals
  await postJson(`${baseUrl}/api/pair/sessions/webhook-delivery/proposals`, {
    id: "prop-concurrent-regression",
    title: "Prove duplicate deliveries are safe",
    delivers:
      "A regression suite proving retries cannot create a second ledger entry.",
    steps: [
      "Send the same event concurrently through two database connections.",
      "Assert one ledger entry and one event claim.",
      "Fail the ledger write; retry and assert one successful entry.",
    ],
    recommend: "new-agent",
    planItFirst: false,
  });

  await postJson(`${baseUrl}/api/pair/sessions/webhook-delivery/proposals`, {
    id: "prop-event-retention",
    title: "Bound webhook event retention",
    delivers:
      "A cleanup policy that bounds storage without shortening the retry window.",
    steps: [
      "Confirm the provider retry window and manual replay policy.",
      "Delete expired claims in bounded batches.",
      "Document how operators replay events older than retention.",
    ],
    recommend: "sub-session",
    planItFirst: true,
  });

  // 3. Standalone architecture artifact (catalog namespace)
  const created = await postJson(`${baseUrl}/api/artifacts`, {
    title: "Description cache policy",
    kind: "tsx",
    content: DESCRIPTION_CACHE_TSX,
    namespace: "catalog",
    summary: "Cache product descriptions for 60 seconds with Redis fallback",
    lease,
  });
  const artifactId = created.artifact?.id ?? created.id;

  await postJson(
    `${baseUrl}/api/targets/${encodeURIComponent(artifactId)}/status`,
    {
      runId: "fallback",
      label: "Fallback check",
      state: "running",
      text: "Checking reads while Redis is unavailable.",
    },
  );
  await postJson(
    `${baseUrl}/api/targets/${encodeURIComponent(artifactId)}/status`,
    {
      runId: "expiry",
      label: "Expiry check",
      state: "done",
      text: "Verified the entry expires after 60 seconds.",
    },
  );

  // 4. Seed real payments threads for the Split Command Workbench (in:payments webhook)
  const concurrentThread = server.store.createThread("webhook-delivery", {
    revision: 1,
    title: "Concurrent webhook deliveries",
    anchor: {
      type: "external",
      source: "payments",
      label: "Idempotency fix",
      href: "/s/webhook-delivery/p/idempotency-fix",
    },
    author: "reviewer",
    text: "Exercise two connections, not two calls sharing one transaction.",
  });
  server.store.addThreadMessage("webhook-delivery", concurrentThread.id, {
    author: "agent",
    text: "Added the proposal under Work.",
  });
  await tick();

  const rollbackThread = server.store.createThread("webhook-delivery", {
    revision: 1,
    title: "Webhook rollback safety",
    anchor: {
      type: "external",
      source: "payments",
      label: "Idempotency fix",
      href: "/s/webhook-delivery/p/idempotency-fix",
    },
    author: "reviewer",
    text: "If the ledger write fails, can the retry still claim this event?",
  });
  server.store.addThreadMessage("webhook-delivery", rollbackThread.id, {
    author: "agent",
    text: "Yes. The claim rolls back with the ledger write; the retry can insert it again.",
  });
  await tick();

  server.store.createThread("webhook-delivery", {
    revision: 1,
    title: "Webhook payload logging",
    anchor: {
      type: "external",
      source: "payments",
      label: "Webhook failure cases",
      href: "/s/webhook-delivery/p/failure-cases",
    },
    author: "agent",
    text: "Do we need payloads for incident debugging, or only event IDs and outcomes?",
    options: [
      { id: "meta", label: "Metadata only" },
      { id: "enc24h", label: "Encrypted payloads for 24 hours" },
    ],
    lease,
  });
  await tick();

  const retentionThread = server.store.createThread("webhook-delivery", {
    revision: 1,
    title: "Webhook ID retention",
    anchor: {
      type: "external",
      source: "payments",
      label: "Webhook failure cases",
      href: "/s/webhook-delivery/p/failure-cases",
    },
    author: "agent",
    text: "The provider may retry for 72 hours. How long should we retain processed event IDs?\n\nUntil answered, cleanup stays disabled so no retried webhook can slip past the unique claim table.",
    options: [
      { id: "7d", label: "Keep IDs for 7 days" },
      { id: "30d", label: "Keep IDs for 30 days" },
      { id: "forever", label: "Keep IDs indefinitely" },
    ],
    lease,
  });

  server.indexDb.rebuild();

  return {
    sessionId: "webhook-delivery",
    artifactId,
    retentionThreadId: retentionThread.id,
  };
}

async function waitForDiagramSvg(page) {
  await page.waitForFunction(
    () => {
      const svg = document.querySelector('[data-diagram="mermaid"] svg');
      if (!svg) return false;
      const rect = svg.getBoundingClientRect();
      return rect.width > 80 && rect.height > 80;
    },
    { timeout: 15_000 },
  );
}

async function captureMcpComposite(browser, ctxConfig, theme) {
  const { baseUrl, ids } = ctxConfig;
  let desktopPng;
  let mobilePng;

  // Capture standalone pair-mcp desktop viewport (Pele diagram + 3 limits + selected Decision + open status drawer)
  const desktopCtx = await browser.newContext({
    viewport: { width: 1280, height: 934 },
    deviceScaleFactor: 2,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  try {
    const page = await desktopCtx.newPage();
    await page.goto(`${baseUrl}/a/${ids.artifactId}`, { waitUntil: "load" });
    await waitForDiagramSvg(page);
    await page.waitForSelector('input[type="radio"][value="ttl"]', {
      timeout: 10_000,
    });
    await page.click('input[type="radio"][value="ttl"]');
    await page.waitForFunction(
      () => {
        const el = document.querySelector('input[type="radio"][value="ttl"]');
        return el instanceof HTMLInputElement && el.checked;
      },
      { timeout: 5_000 },
    );
    await page.evaluate(() => {
      const sr = document.querySelector("#__pair_overlay_host__")?.shadowRoot;
      const btn = sr?.querySelector(".status-pill button");
      if (btn instanceof HTMLElement) btn.click();
    });
    await page.waitForFunction(
      () => {
        const sr = document.querySelector("#__pair_overlay_host__")?.shadowRoot;
        return Boolean(sr?.querySelector(".status-drawer"));
      },
      { timeout: 5_000 },
    );
    await page.waitForTimeout(150);
    desktopPng = await page.screenshot();
  } finally {
    await desktopCtx.close();
  }

  // Capture standalone pair-mcp phone viewport at 390x844 (same artifact + compact status pill + bottom dock)
  const mobileCtx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  try {
    const page = await mobileCtx.newPage();
    await page.goto(`${baseUrl}/a/${ids.artifactId}`, { waitUntil: "load" });
    await waitForDiagramSvg(page);
    await page.waitForSelector('input[type="radio"][value="ttl"]', {
      timeout: 10_000,
    });
    await page.click('input[type="radio"][value="ttl"]');
    await page.waitForFunction(
      () => {
        const el = document.querySelector('input[type="radio"][value="ttl"]');
        return el instanceof HTMLInputElement && el.checked;
      },
      undefined,
      { timeout: 5_000 },
    );
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(150);
    mobilePng = await page.screenshot();
  } finally {
    await mobileCtx.close();
  }

  const isDark = theme === "dark";
  const palette = isDark
    ? {
        bg: "#11111b",
        desktopBg: "#1a1a27",
        desktopBorder: "rgba(205, 214, 244, 0.13)",
        desktopShadow:
          "0 20px 44px rgba(0, 0, 0, 0.48), 0 2px 8px rgba(0, 0, 0, 0.28)",
        phoneShellBg: "#181825",
        phoneBorder: "rgba(205, 214, 244, 0.18)",
        phoneInnerBorder: "rgba(205, 214, 244, 0.08)",
        phoneShadow:
          "0 20px 44px rgba(0, 0, 0, 0.52), 0 2px 8px rgba(0, 0, 0, 0.32)",
      }
    : {
        bg: "#e6e9ef",
        desktopBg: "#eff1f5",
        desktopBorder: "rgba(76, 79, 105, 0.14)",
        desktopShadow:
          "0 18px 40px rgba(76, 79, 105, 0.11), 0 2px 6px rgba(76, 79, 105, 0.06)",
        phoneShellBg: "#dce0e8",
        phoneBorder: "rgba(76, 79, 105, 0.18)",
        phoneInnerBorder: "rgba(76, 79, 105, 0.09)",
        phoneShadow:
          "0 18px 40px rgba(76, 79, 105, 0.13), 0 2px 6px rgba(76, 79, 105, 0.07)",
      };

  const desktopSrc = `data:image/png;base64,${desktopPng.toString("base64")}`;
  const mobileSrc = `data:image/png;base64,${mobilePng.toString("base64")}`;

  const compCtx = await browser.newContext({
    viewport: { width: 1440, height: 780 },
    deviceScaleFactor: 2,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  try {
    const page = await compCtx.newPage();
    await page.setContent(
      `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    width: 1440px;
    height: 780px;
    overflow: hidden;
    background: ${palette.bg};
  }
  .stage {
    width: 1440px;
    height: 780px;
    padding: 24px;
    display: flex;
    align-items: stretch;
    gap: 22px;
  }
  .desktop {
    width: 1003px;
    height: 732px;
    border-radius: 14px;
    overflow: hidden;
    background: ${palette.desktopBg};
    border: 1px solid ${palette.desktopBorder};
    box-shadow: ${palette.desktopShadow};
    flex: none;
  }
  .desktop img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .phone {
    width: 367px;
    height: 732px;
    padding: 6px;
    border-radius: 32px;
    background: ${palette.phoneShellBg};
    border: 1px solid ${palette.phoneBorder};
    box-shadow: ${palette.phoneShadow};
    flex: none;
  }
  .phone-screen {
    width: 100%;
    height: 100%;
    border-radius: 26px;
    overflow: hidden;
    border: 1px solid ${palette.phoneInnerBorder};
    background: ${palette.desktopBg};
  }
  .phone-screen img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
</style>
</head>
<body>
  <div class="stage">
    <div class="desktop"><img src="${desktopSrc}" alt="Desktop pair-mcp artifact" /></div>
    <div class="phone"><div class="phone-screen"><img src="${mobileSrc}" alt="Phone pair-mcp artifact" /></div></div>
  </div>
</body>
</html>`,
      { waitUntil: "load" },
    );
    await page.evaluate(async () => {
      const imgs = [...document.querySelectorAll("img")];
      await Promise.all(imgs.map((img) => img.decode()));
    });
    const compositePng = await page.screenshot();
    const mcpPath = path.join(ROOT_DIR, `assets/pair-mcp-${theme}.png`);
    return (await writeIfChanged(mcpPath, compositePng)) ? [mcpPath] : [];
  } finally {
    await compCtx.close();
  }
}

async function captureDesktopTheme(browser, ctxConfig, theme) {
  const { baseUrl, ids } = ctxConfig;
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 860 },
    deviceScaleFactor: 2,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  const rewritten = [];
  try {
    const page = await ctx.newPage();

    // 1. pair 1.0 session screenshot (Webhook delivery + unified CodeView diff + Note popover)
    await page.goto(`${baseUrl}/s/${ids.sessionId}/p/idempotency-fix`, {
      waitUntil: "load",
    });
    await page.waitForFunction(
      () =>
        document.querySelectorAll('.pk-code span[style*="color"]').length > 12,
      { timeout: 10_000 },
    );
    await page.evaluate(() => {
      const phrase = "ledger write and event claim commit together";
      const walker = document.createTreeWalker(
        document.querySelector(".pair-doc") ?? document.body,
        NodeFilter.SHOW_TEXT,
      );
      let node;
      while ((node = walker.nextNode())) {
        const text = node.textContent ?? "";
        const idx = text.indexOf(phrase);
        if (idx >= 0) {
          const range = document.createRange();
          range.setStart(node, idx);
          range.setEnd(node, idx + phrase.length);
          const sel = window.getSelection();
          sel?.removeAllRanges();
          sel?.addRange(range);
          document.dispatchEvent(new Event("selectionchange"));
          return;
        }
      }
    });
    await page.waitForFunction(
      () => {
        const sr = document.querySelector("#__pair_overlay_host__")?.shadowRoot;
        return Boolean(sr?.querySelector(".seltool button"));
      },
      { timeout: 5_000 },
    );
    await page.evaluate(() => {
      const sr = document.querySelector("#__pair_overlay_host__")?.shadowRoot;
      const btn = sr?.querySelector(".seltool button");
      if (btn instanceof HTMLElement) btn.click();
    });
    await page.waitForFunction(
      () => {
        const sr = document.querySelector("#__pair_overlay_host__")?.shadowRoot;
        return Boolean(sr?.querySelector(".popover textarea"));
      },
      { timeout: 5_000 },
    );
    await page.evaluate(() => {
      const sr = document.querySelector("#__pair_overlay_host__")?.shadowRoot;
      const ta = sr?.querySelector(".popover textarea");
      if (ta instanceof HTMLTextAreaElement) {
        ta.value = "Add a concurrent-delivery regression test.";
        ta.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
    await page.waitForTimeout(150);
    const pairPng = await page.screenshot();
    const pairPath = path.join(ROOT_DIR, `assets/pair-${theme}.png`);
    if (await writeIfChanged(pairPath, pairPng)) rewritten.push(pairPath);

    // 2. Work proposals page screenshot
    await page.setViewportSize({ width: 1440, height: 800 });
    await page.goto(`${baseUrl}/s/${ids.sessionId}/work`, {
      waitUntil: "load",
    });
    await page.waitForFunction(
      () =>
        document.body.textContent?.includes(
          "Prove duplicate deliveries are safe",
        ) &&
        document.body.textContent?.includes("Bound webhook event retention"),
      { timeout: 10_000 },
    );
    await page.waitForTimeout(150);
    const workPng = await page.screenshot();
    const workPath = path.join(ROOT_DIR, `assets/work-${theme}.png`);
    if (await writeIfChanged(workPath, workPng)) rewritten.push(workPath);

    // 3. Linear-grade Split Command Workbench screenshot (in:payments webhook)
    await page.setViewportSize({ width: 1440, height: 860 });
    await page.goto(`${baseUrl}/s/${ids.sessionId}/p/idempotency-fix`, {
      waitUntil: "load",
    });
    await page.waitForFunction(
      () =>
        document.querySelectorAll('.pk-code span[style*="color"]').length > 12,
      { timeout: 10_000 },
    );
    await page.evaluate(() => {
      const sr = document.querySelector("#__pair_overlay_host__")?.shadowRoot;
      const btn = sr?.querySelector('[data-act="review"]');
      if (btn instanceof HTMLElement) btn.click();
    });
    await page.waitForFunction(
      () => {
        const sr = document.querySelector("#__pair_overlay_host__")?.shadowRoot;
        return Boolean(sr?.querySelector('.cw-q input[role="combobox"]'));
      },
      undefined,
      { timeout: 5_000 },
    );
    const searchInput = page.locator(
      '#__pair_overlay_host__ .cw-q input[role="combobox"]',
    );
    await searchInput.click();
    await searchInput.fill("in:payments webhook");
    await page.waitForFunction(
      () => {
        const sr = document.querySelector("#__pair_overlay_host__")?.shadowRoot;
        const rows = sr?.querySelectorAll(".cw-row") ?? [];
        return (
          rows.length >= 4 &&
          Array.from(rows).some((r) =>
            r.textContent?.includes("Webhook ID retention"),
          )
        );
      },
      undefined,
      { timeout: 10_000 },
    );
    await page.evaluate(() => {
      const sr = document.querySelector("#__pair_overlay_host__")?.shadowRoot;
      const rows = Array.from(sr?.querySelectorAll(".cw-row") ?? []);
      const target = rows.find((r) =>
        r.textContent?.includes("Webhook ID retention"),
      );
      if (target instanceof HTMLElement) target.click();
    });
    await page.waitForFunction(
      () => {
        const sr = document.querySelector("#__pair_overlay_host__")?.shadowRoot;
        const pane = sr?.querySelector(".cw-pane");
        const composer = sr?.querySelector(".cw-reply textarea");
        return Boolean(
          pane?.textContent?.includes("Keep IDs for 7 days") && composer,
        );
      },
      undefined,
      { timeout: 5_000 },
    );
    const replyComposer = page.locator(
      "#__pair_overlay_host__ .cw-reply textarea",
    );
    await replyComposer.click();
    await replyComposer.fill("Does this cover manual replays too?");
    await replyComposer.blur();
    await page.waitForTimeout(200);
    const searchPng = await page.screenshot();
    const searchPath = path.join(ROOT_DIR, `docs/assets/search-${theme}.png`);
    if (await writeIfChanged(searchPath, searchPng)) rewritten.push(searchPath);
  } finally {
    await ctx.close();
  }
  return rewritten;
}

async function captureThemeSuite(browser, theme) {
  const workDir = await mkdtemp(
    path.join(tmpdir(), `pair-v1-screenshots-${theme}-`),
  );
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
  try {
    const ids = await seedDemoData(bound.url, server);
    return [
      ...(await captureDesktopTheme(
        browser,
        { baseUrl: bound.url, ids },
        theme,
      )),
      ...(await captureMcpComposite(
        browser,
        { baseUrl: bound.url, ids },
        theme,
      )),
    ];
  } finally {
    await server.close();
    await rm(workDir, { recursive: true, force: true });
  }
}

const browser = await chromium.launch({ headless: true });
try {
  const rewritten = [
    ...(await captureThemeSuite(browser, "light")),
    ...(await captureThemeSuite(browser, "dark")),
  ];
  console.log(
    rewritten.length === 0
      ? "All 8 screenshots unchanged."
      : `Wrote ${rewritten.length} screenshots:\n${rewritten.map((p) => `  - ${path.relative(ROOT_DIR, p)}`).join("\n")}`,
  );
} finally {
  await browser.close();
}
