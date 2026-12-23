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
import { createToolHandlers } from "@ryansaxe/pair-mcp";
import { createPairServer } from "@ryansaxe/pair-server";
import {
  FAILURE_MODES_HTML,
  HUB_WAKE_FLOW_TSX,
  SOCKET_RETRY_TSX,
} from "./screenshots-fixtures.mjs";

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

async function seedHeroArtifact(baseUrl, server) {
  const lease = {
    holderId: "demo-agent",
    cli: "Claude Code",
    startedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 24 * 3_600_000).toISOString(),
  };

  const created = await postJson(`${baseUrl}/api/artifacts`, {
    title: "pair-mcp: TSX compiler & overlay pipeline",
    kind: "tsx",
    content: HUB_WAKE_FLOW_TSX,
    namespace: "mcp",
    summary:
      "Local esbuild TSX compilation, lazy vendor import-map bundle sizes, and Shadow DOM overlay isolation",
    lease,
  });
  const artifactId = created.artifact?.id ?? created.id;

  await postJson(
    `${baseUrl}/api/targets/${encodeURIComponent(artifactId)}/status`,
    {
      runId: "eval-suite",
      label: "Eval suite",
      state: "done",
      text: "18/18 across 3 CLIs",
    },
  );
  await postJson(
    `${baseUrl}/api/targets/${encodeURIComponent(artifactId)}/status`,
    {
      runId: "browser-qa",
      label: "Browser QA",
      state: "running",
      text: "8/8 Chrome + WebKit",
    },
  );

  const heroThread = server.store.createThread(artifactId, {
    revision: 1,
    title: "Shadow DOM style isolation",
    anchor: {
      type: "text",
      quote: "Shadow DOM review overlay",
      prefix: "and injects the ",
      suffix: ".",
    },
    author: "reviewer",
    text: "Does overlay CSS ever leak into an agent's TSX page or attached localhost app?",
  });
  server.store.addThreadMessage(artifactId, heroThread.id, {
    author: "agent",
    text: "No. The overlay mounts inside a Shadow DOM host (#__pair_overlay_host__) so page styles stay isolated.",
  });

  server.indexDb.rebuild();

  return {
    sessionId: "wake-delivery",
    artifactId,
    heroThreadId: heroThread.id,
    lease,
  };
}

async function seedSessionAndWorkbench(server, lease) {
  const tools = createToolHandlers({ hub: server });

  // 1. Wake delivery session (pair namespace)
  await tools.create_collection({
    id: "wake-delivery",
    title: "Wake delivery",
    providerId: "pair",
    namespace: "pair",
    lease,
    metadata: {
      phase: "iterate",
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
    },
  });

  // 2. Round 2 pages + matching Work continuation proposals
  await tools.update_collection({
    collectionId: "wake-delivery",
    round: 2,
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
    metadata: {
      phase: "iterate",
      allowNewRound: true,
      proposals: [
        {
          id: "prop-windows-pipes",
          title: "Test wake retries on Windows named pipes",
          delivers:
            "Tests covering wake retries and cleanup on Windows named pipes.",
          steps: [
            "Open a named pipe listener with listenSocket on Windows.",
            "Reset the first connection and verify deliverWake succeeds on retry.",
            "Confirm closed pipes return ECONNREFUSED without waiting for a retry.",
          ],
          recommend: "new-agent",
          planItFirst: false,
        },
        {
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
        },
      ],
    },
  });

  // 3. Seed pair threads and agent asks for the Split Command Workbench (in:pair wake)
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
  return retryLimitThread.id;
}

async function waitForHeroVisuals(page, requireDesktop = true) {
  await page.waitForFunction(
    (needDesktop) => {
      const chart = document.querySelector('[data-chart="echarts"] svg');
      if (!chart) return false;
      const cRect = chart.getBoundingClientRect();
      if (cRect.width <= 80 || cRect.height <= 80) return false;
      if (needDesktop) {
        const diagram = document.querySelector('[data-diagram="mermaid"] svg');
        const shiki = document.querySelectorAll(
          '.pk-code span[style*="color"]',
        );
        if (!diagram || shiki.length < 6) return false;
        const dRect = diagram.getBoundingClientRect();
        if (dRect.width <= 80 || dRect.height <= 80) return false;
      }
      return true;
    },
    requireDesktop,
    { timeout: 15_000 },
  );
}

async function captureMcpComposite(browser, ctxConfig, theme) {
  const { baseUrl, ids } = ctxConfig;
  let desktopPng;
  let mobilePng;

  // Capture standalone pair-mcp desktop viewport (1280x914 matches 1022x730 inner frame 1:1)
  const desktopCtx = await browser.newContext({
    viewport: { width: 1280, height: 914 },
    deviceScaleFactor: 2,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  try {
    const page = await desktopCtx.newPage();
    await page.goto(`${baseUrl}/a/${ids.artifactId}`, { waitUntil: "load" });
    await waitForHeroVisuals(page, true);
    await page.waitForSelector('input[type="radio"][value="server-jit"]', {
      timeout: 10_000,
    });
    await page.click('input[type="radio"][value="server-jit"]');
    await page.waitForFunction(
      () => {
        const el = document.querySelector(
          'input[type="radio"][value="server-jit"]',
        );
        return el instanceof HTMLInputElement && el.checked;
      },
      { timeout: 5_000 },
    );
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.evaluate(() => {
      const sr = document.querySelector("#__pair_overlay_host__")?.shadowRoot;
      const btn = sr?.querySelector(".tec-left-trigger");
      if (btn instanceof HTMLElement) btn.click();
    });
    await page.waitForFunction(
      () => {
        const sr = document.querySelector("#__pair_overlay_host__")?.shadowRoot;
        return Boolean(sr?.querySelector(".tec-drawer"));
      },
      { timeout: 5_000 },
    );
    await page.waitForTimeout(150);
    desktopPng = await page.screenshot();
  } finally {
    await desktopCtx.close();
  }

  // Capture standalone pair-mcp phone viewport at 390x844 showing live two-way thread modal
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
    await page.goto(
      `${baseUrl}/a/${ids.artifactId}#thread=${encodeURIComponent(ids.heroThreadId)}`,
      { waitUntil: "load" },
    );
    await waitForHeroVisuals(page, false);
    await page.waitForFunction(
      () => {
        const sr = document.querySelector("#__pair_overlay_host__")?.shadowRoot;
        return Boolean(
          sr?.textContent?.includes("mounts inside a Shadow DOM host"),
        );
      },
      undefined,
      { timeout: 10_000 },
    );
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
    });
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
    width: 1024px;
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
    object-fit: contain;
  }
  .phone {
    width: 346px;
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
    object-fit: contain;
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
    const ids = await seedHeroArtifact(bound.url, server);
    const mcpFiles = await captureMcpComposite(
      browser,
      { baseUrl: bound.url, ids },
      theme,
    );
    ids.retryLimitThreadId = await seedSessionAndWorkbench(server, ids.lease);
    const desktopFiles = await captureDesktopTheme(
      browser,
      { baseUrl: bound.url, ids },
      theme,
    );
    return [...desktopFiles, ...mcpFiles];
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
