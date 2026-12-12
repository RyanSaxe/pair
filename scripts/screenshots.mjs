/**
 * Captures four light and dark PNG pairs (eight files) into assets/ and
 * docs/assets/ against a temporary hub in Chrome for Testing: a pair session,
 * a standalone pair-mcp artifact on desktop and phone, the Work page, and the
 * Split Command Workbench.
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

const WAKE_DELIVER_BEFORE = [
  "export async function deliverWake(",
  "  socketPath: string,",
  "  payload: WakePayload,",
  "  timeoutMs = 5000,",
  "): Promise<SocketSendResult> {",
  "  const result = await sendSocketRequest(socketPath, payload, { timeoutMs });",
  "  if (result.ok) return result;",
  "  return {",
  "    ok: false,",
  "    code: result.code,",
  "    reason: result.reason,",
  "  };",
  "}",
].join("\n");

const WAKE_DELIVER_AFTER = [
  'const RETRYABLE_CODES = new Set(["EAGAIN", "ECONNRESET"]);',
  "",
  "export async function deliverWake(",
  "  socketPath: string,",
  "  payload: WakePayload,",
  "  timeoutMs = 5000,",
  "): Promise<SocketSendResult> {",
  "  const first = await sendSocketRequest(socketPath, payload, { timeoutMs });",
  "  if (first.ok || !first.code || !RETRYABLE_CODES.has(first.code)) {",
  "    return first;",
  "  }",
  "  await delay(200);",
  "  return sendSocketRequest(socketPath, payload, { timeoutMs });",
  "}",
].join("\n");

const SOCKET_RETRY_TSX = `
import { Callout, Checklist, CodeView, Decision, Page, Section } from "@/ui";

const BEFORE = ${JSON.stringify(WAKE_DELIVER_BEFORE)};
const AFTER = ${JSON.stringify(WAKE_DELIVER_AFTER)};

export default function SocketRetryPage() {
  return (
    <Page
      title="Retry failed wake deliveries"
      subtitle="The wake client returns a failure on the first transient socket error."
    >
      <Callout tone="warn">
        When an agent restarts its listener, the hub sends one socket write and
        fails on ECONNRESET.
      </Callout>
      <p>
        The wake helper retries once after 200 ms when a socket write fails with
        EAGAIN or ECONNRESET. If the listener exited with ENOENT or
        ECONNREFUSED, the helper returns the failure right away.
      </p>
      <Section title="Retry policy">
        <CodeView
          before={BEFORE}
          after={AFTER}
          language="typescript"
          file="packages/wake/src/deliver.ts"
          mode="unified"
        />
      </Section>
      <Section title="Retry scope">
        <Decision
          id="wake-retry-scope"
          label="Which socket errors should trigger one retry?"
          options={[
            {
              value: "transient",
              label: "EAGAIN and ECONNRESET only",
              description:
                "Retry busy or reset sockets once, and fail immediately on closed listeners.",
            },
            {
              value: "all",
              label: "All non-timeout socket errors",
              description:
                "Also retry ECONNREFUSED in case the agent is restarting.",
            },
          ]}
        />
      </Section>
      <Section title="Checks">
        <Checklist
          id="wake-checks"
          items={[
            {
              id: "econnreset",
              label: "deliverWake retries once after ECONNRESET and succeeds",
            },
            {
              id: "enoent",
              label: "deliverWake does not retry ENOENT or ECONNREFUSED",
            },
          ]}
        />
      </Section>
    </Page>
  );
}
`;

const FAILURE_MODES_HTML = [
  "<h1>Wake failure cases</h1>",
  "<p>What the hub does when a wake attempt cannot reach the agent listener.</p>",
  '<table style="width:100%;border-collapse:collapse;margin-top:16px">',
  '<thead><tr><th style="text-align:left;padding:8px 10px;border-bottom:1px solid rgba(128,128,128,.25)">Case</th><th style="text-align:left;padding:8px 10px;border-bottom:1px solid rgba(128,128,128,.25)">Hub behavior</th></tr></thead>',
  "<tbody>",
  '<tr><td style="padding:8px 10px;border-bottom:1px solid rgba(128,128,128,.16)">Socket busy (EAGAIN)</td><td style="padding:8px 10px;border-bottom:1px solid rgba(128,128,128,.16)">Wait 200 ms and send the wake payload one more time.</td></tr>',
  '<tr><td style="padding:8px 10px;border-bottom:1px solid rgba(128,128,128,.16)">Closed socket (ENOENT or ECONNREFUSED)</td><td style="padding:8px 10px;border-bottom:1px solid rgba(128,128,128,.16)">Skip retries, log the failure, and show the copy handoff.</td></tr>',
  '<tr><td style="padding:8px 10px">Missing lease</td><td style="padding:8px 10px">Save the feedback batch on disk without sending a wake.</td></tr>',
  "</tbody></table>",
].join("");

const WAKE_FLOW_DIAGRAM = [
  "flowchart LR",
  '  A["Browser sends feedback"] --> B["Local hub saves batch"]',
  '  B --> C{"Agent leased?"}',
  '  C -->|Yes| D["Wake over socket"]',
  '  C -->|No| E["Show copy handoff"]',
].join("\n");

const HUB_WAKE_FLOW_TSX = `
import { Decision, Diagram, Metric, MetricGrid, Page, Section } from "@/ui";

const SOURCE = ${JSON.stringify(WAKE_FLOW_DIAGRAM)};

export default function HubWakeFlowArtifact() {
  return (
    <Page
      title="How the hub wakes an agent"
      subtitle="Feedback stays on disk even if the agent socket is closed."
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
        caption="The hub stores each batch before it tries to wake the agent."
      />

      <MetricGrid>
        <Metric label="Hub port" value="4747" />
        <Metric label="Socket timeout" value="5 s" />
        <Metric label="Lease limit" value="30 min" />
      </MetricGrid>

      <Section title="Wake timeout">
        <Decision
          id="wake-timeout"
          label="How long should the hub wait for a socket reply?"
          options={[
            {
              value: "5s",
              label: "Keep the 5-second timeout",
              description:
                "Match sendSocketRequest defaults and avoid cutting off slow hosts.",
            },
            {
              value: "2s",
              label: "Lower the timeout to 2 seconds",
              description:
                "Fall back to the copy handoff sooner when a listener stalls.",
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

  // 1. Wake delivery session (pair namespace)
  await postJson(`${baseUrl}/api/pair/sessions`, {
    id: "wake-delivery",
    title: "Wake delivery",
    phase: "iterate",
    namespace: "pair",
    lease,
    agreed: {
      task: {
        title: "Retry transient wake socket errors once",
        summary:
          "Retry once on EAGAIN or ECONNRESET before returning a wake failure.",
      },
      items: [
        {
          id: "retry-once",
          title: "Retry EAGAIN and ECONNRESET once",
          detail:
            "Wait 200 ms before the second socket attempt, and do not retry ENOENT or ECONNREFUSED.",
          badge: "New",
        },
        {
          id: "keep-feedback-on-disk",
          title: "Keep feedback stored when wakes fail",
          detail:
            "The hub saves the batch before calling the wake adapter, so the copy handoff still delivers it.",
        },
      ],
    },
  });

  await postJson(`${baseUrl}/api/pair/sessions/wake-delivery/rounds`, {
    phase: "iterate",
    label: "Iterate",
    pages: [
      {
        id: "socket-retry",
        title: "Retry failed wake deliveries",
        kind: "tsx",
        status: "published",
        updated: true,
        content: SOCKET_RETRY_TSX,
      },
      {
        id: "failure-modes",
        title: "Failure cases",
        kind: "html",
        status: "published",
        content: FAILURE_MODES_HTML,
      },
    ],
  });

  // 2. Matching Work continuation proposals
  await postJson(`${baseUrl}/api/pair/sessions/wake-delivery/proposals`, {
    id: "prop-windows-pipes",
    title: "Test wake retries on Windows named pipes",
    delivers: "Tests covering wake retries and cleanup on Windows named pipes.",
    steps: [
      "Open a named pipe listener with listenSocket on Windows.",
      "Reset the first connection and verify deliverWake succeeds on retry.",
      "Confirm closed pipes return ECONNREFUSED without waiting for a retry.",
    ],
    recommend: "new-agent",
    planItFirst: false,
  });

  await postJson(`${baseUrl}/api/pair/sessions/wake-delivery/proposals`, {
    id: "prop-copy-handoff",
    title: "Fall back to copy handoff after failed wakes",
    delivers:
      "A browser notice with the copy handoff command when a wake fails.",
    steps: [
      "Return the wake failure reason from the feedback submission route.",
      "Show the copy handoff button in the overlay when no agent woke.",
      "Keep the feedback batch unread until an agent reads it.",
    ],
    recommend: "sub-session",
    planItFirst: true,
  });

  // 3. Standalone pair-mcp artifact (mcp namespace)
  const created = await postJson(`${baseUrl}/api/artifacts`, {
    title: "How the hub wakes an agent",
    kind: "tsx",
    content: HUB_WAKE_FLOW_TSX,
    namespace: "mcp",
    summary:
      "How the local hub stores feedback and wakes a leased agent over its socket",
    lease,
  });
  const artifactId = created.artifact?.id ?? created.id;

  await postJson(
    `${baseUrl}/api/targets/${encodeURIComponent(artifactId)}/status`,
    {
      runId: "socket-check",
      label: "Socket check",
      state: "running",
      text: "Testing wake delivery on macOS and Windows.",
    },
  );
  await postJson(
    `${baseUrl}/api/targets/${encodeURIComponent(artifactId)}/status`,
    {
      runId: "lease-check",
      label: "Lease check",
      state: "done",
      text: "Verified copy handoff when no lease is active.",
    },
  );

  // 4. Seed pair threads and agent asks for the Split Command Workbench (in:pair wake)
  const pathLengthThread = server.store.createThread("wake-delivery", {
    revision: 1,
    title: "Socket path length on macOS",
    anchor: {
      type: "external",
      source: "pair",
      label: "Retry failed wake deliveries",
      href: "/s/wake-delivery/p/socket-retry",
    },
    author: "reviewer",
    text: "macOS caps sun_path at 104 bytes. Does wake socket allocation fall back to /tmp?",
  });
  server.store.addThreadMessage("wake-delivery", pathLengthThread.id, {
    author: "agent",
    text: "Yes. resolveSocketBaseDir falls back to /tmp when the projected path exceeds 96 bytes.",
  });
  await tick();

  const pipeCleanupThread = server.store.createThread("wake-delivery", {
    revision: 1,
    title: "Named pipe cleanup on Windows",
    anchor: {
      type: "external",
      source: "pair",
      label: "Retry failed wake deliveries",
      href: "/s/wake-delivery/p/socket-retry",
    },
    author: "reviewer",
    text: "Does closing a Windows wake pipe leave the temp directory behind?",
  });
  server.store.addThreadMessage("wake-delivery", pipeCleanupThread.id, {
    author: "agent",
    text: "listenSocket deletes ownedDir on close, so the temporary directory is removed.",
  });
  await tick();

  server.store.createThread("wake-delivery", {
    revision: 1,
    title: "Log failed wake payloads",
    anchor: {
      type: "external",
      source: "pair",
      label: "Failure cases",
      href: "/s/wake-delivery/p/failure-modes",
    },
    author: "agent",
    text: "Should hub.log record the full wake message or only the target CLI and error code?",
    options: [
      {
        id: "summary",
        label: "CLI and error code only",
        description: "Keep feedback text out of hub.log.",
      },
      {
        id: "full",
        label: "Include wake message text",
        description: "Write the full wake line to hub.log for debugging.",
      },
    ],
    lease,
  });
  await tick();

  const retryLimitThread = server.store.createThread("wake-delivery", {
    revision: 1,
    title: "Wake retry limit",
    anchor: {
      type: "external",
      source: "pair",
      label: "Failure cases",
      href: "/s/wake-delivery/p/failure-modes",
    },
    author: "agent",
    text: "How many retries should deliverWake make when a wake socket returns EAGAIN or ECONNRESET?\n\nUntil answered, deliverWake retries once after 200 ms and then falls back to the copy handoff.",
    options: [
      {
        id: "once",
        label: "Retry once after 200 ms",
        description:
          "Cover brief listener restarts without delaying failed wakes.",
      },
      {
        id: "twice",
        label: "Retry twice with backoff",
        description: "Wait 200 ms, then 500 ms before returning a failure.",
      },
      {
        id: "none",
        label: "Do not retry",
        description:
          "Show the copy handoff immediately after the first socket error.",
      },
    ],
    lease,
  });

  server.indexDb.rebuild();

  return {
    sessionId: "wake-delivery",
    artifactId,
    retryLimitThreadId: retryLimitThread.id,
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

  // Capture standalone pair-mcp desktop viewport (Pele diagram + 3 settings + selected Decision + open status drawer)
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
    await page.waitForSelector('input[type="radio"][value="5s"]', {
      timeout: 10_000,
    });
    await page.click('input[type="radio"][value="5s"]');
    await page.waitForFunction(
      () => {
        const el = document.querySelector('input[type="radio"][value="5s"]');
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
    await page.waitForSelector('input[type="radio"][value="5s"]', {
      timeout: 10_000,
    });
    await page.click('input[type="radio"][value="5s"]');
    await page.waitForFunction(
      () => {
        const el = document.querySelector('input[type="radio"][value="5s"]');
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

    // 1. pair session screenshot (Wake delivery + unified CodeView diff + Note popover)
    await page.goto(`${baseUrl}/s/${ids.sessionId}/p/socket-retry`, {
      waitUntil: "load",
    });
    await page.waitForFunction(
      () =>
        document.querySelectorAll('.pk-code span[style*="color"]').length > 12,
      { timeout: 10_000 },
    );
    await page.evaluate(() => {
      const phrase = "retries once after 200 ms";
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
        ta.value = "Add a test for ECONNRESET on the first write.";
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
          "Test wake retries on Windows named pipes",
        ) &&
        document.body.textContent?.includes(
          "Fall back to copy handoff after failed wakes",
        ),
      { timeout: 10_000 },
    );
    await page.waitForTimeout(150);
    const workPng = await page.screenshot();
    const workPath = path.join(ROOT_DIR, `assets/work-${theme}.png`);
    if (await writeIfChanged(workPath, workPng)) rewritten.push(workPath);

    // 3. Split Command Workbench screenshot (in:pair wake)
    await page.setViewportSize({ width: 1440, height: 860 });
    await page.goto(`${baseUrl}/s/${ids.sessionId}/p/socket-retry`, {
      waitUntil: "load",
    });
    await page.waitForFunction(
      () =>
        document.querySelectorAll('.pk-code span[style*="color"]').length > 12,
      { timeout: 10_000 },
    );
    await page.keyboard.press("Meta+k");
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
    await searchInput.fill("in:pair wake");
    await page.waitForFunction(
      () => {
        const sr = document.querySelector("#__pair_overlay_host__")?.shadowRoot;
        const rows = sr?.querySelectorAll(".cw-row") ?? [];
        return (
          rows.length >= 4 &&
          Array.from(rows).some((r) =>
            r.textContent?.includes("Wake retry limit"),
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
        r.textContent?.includes("Wake retry limit"),
      );
      if (target instanceof HTMLElement) target.click();
    });
    await page.waitForFunction(
      () => {
        const sr = document.querySelector("#__pair_overlay_host__")?.shadowRoot;
        const pane = sr?.querySelector(".cw-pane");
        const composer = sr?.querySelector(".cw-reply textarea");
        return Boolean(
          pane?.textContent?.includes("Retry once after 200 ms") && composer,
        );
      },
      undefined,
      { timeout: 5_000 },
    );
    const replyComposer = page.locator(
      "#__pair_overlay_host__ .cw-reply textarea",
    );
    await replyComposer.click();
    await replyComposer.fill("Should this retry on ECONNREFUSED too?");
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
