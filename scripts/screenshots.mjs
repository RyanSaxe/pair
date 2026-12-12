/**
 * Captures 4 light and dark retina PNG pairs (8 total) of pair 1.0 sessions
 * and standalone pair-mcp artifacts (desktop-left + phone-right composite)
 * into assets/ and docs/assets/ using an isolated temporary hub and Chrome for
 * Testing.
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

const SELECTION_LAYOUT_CODE = [
  "export function computeDockSelectionPillPlacement(",
  "  dock: DockGeometry,",
  "  viewport: ViewportSize,",
  "): PillPlacement {",
  "  const gap = 10;",
  '  if (dock.side === "bottom" && !dock.folded) {',
  '    return { bottom: viewport.height - dock.top + gap, align: "center" };',
  "  }",
  '  if (dock.side === "top" && !dock.folded) {',
  '    return { top: dock.bottom + gap, align: "center" };',
  "  }",
  '  return { bottom: 20, align: "center" };',
  "}",
].join("\n");

const PAIR_OVERLAY_TSX = `
import { Callout, CodeView, Decision, Page, Section } from "@/ui";

const SELECTION_LAYOUT_CODE = ${JSON.stringify(SELECTION_LAYOUT_CODE)};

export default function OverlayDockPage() {
  return (
    <Page
      title="Dock & popovers"
      subtitle="Keep the floating review bar clear of page content across desktop and phone viewports."
    >
      <Callout tone="info" title="Shadow DOM isolation">
        The review overlay mounts inside one Shadow Root so host page styles
        never leak into popovers, threads, or the floating dock.
      </Callout>
      <Section title="Selection pill placement">
        <CodeView
          language="typescript"
          file="packages/overlay/src/selectionLayout.ts"
          code={SELECTION_LAYOUT_CODE}
        />
      </Section>
      <Section title="Mobile selection actions">
        <Decision
          id="mobile-sel-action"
          label="Where should Note and Ask appear on phones?"
          options={[
            {
              value: "dock-pill",
              label: "Floating pill beside the dock",
              description:
                "Leaves the dock stable and opens a compact Note | Ask pill above bottom docks.",
            },
            {
              value: "inline-callout",
              label: "Inline beside the highlighted line",
              description:
                "Tracks the text range directly when system copy menus are hidden.",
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

export default function OverlayTokenAuditArtifact() {
  return (
    <Page
      title="Overlay token audit"
      subtitle="Standalone interactive artifact published with pair-mcp and zero session chrome."
    >
      <MetricGrid columns={3}>
        <Metric label="Overlay Bundle" value="41 KB" delta="Single Shadow Root" tone="ok" />
        <Metric label="Theme Tokens" value="18 vars" delta="Latte & Mocha" tone="ok" />
        <Metric label="Browser Checks" value="4 / 4" delta="Chrome + iOS WebKit" />
      </MetricGrid>
      <Callout tone="info" title="Same overlay, zero session shell">
        Any MCP client can publish standalone HTML or TSX artifacts and get
        highlight notes, live threads, and calm status updates with no sidebar.
      </Callout>
      <Section title="Outer hairline contrast">
        <Decision
          id="hairline-contrast"
          label="Choose outer ring brightness on dark surfaces"
          options={[
            {
              value: "stepped",
              label: "Stepped dock, popover, and selection rings",
              description:
                "Keeps the resting dock subtle while lifting active popovers and selection pills.",
            },
            {
              value: "uniform",
              label: "Uniform hairline on all floating surfaces",
              description:
                "Applies the same border alpha across the dock and active cards.",
            },
          ]}
        />
      </Section>
      <Section title="Pre-release checks">
        <Checklist
          id="release-checks"
          label="Confirm before tagging v1"
          items={[
            {
              id: "shadow-css",
              label: "Verify overlay styles stay isolated inside the Shadow Root",
              detail: "Host Tailwind or reset sheets must not shift popover metrics.",
            },
            {
              id: "phone-safe",
              label: "Verify 375px iPhone WebKit safe-area clearance",
              detail: "Bottom dock and selection pill clear the home indicator.",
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
    id: "overlay-architecture",
    title: "Overlay architecture",
    phase: "iterate",
    namespace: "pair",
    lease,
    agreed: {
      task: {
        title: "Keep the review overlay decoupled from the pair session shell",
        summary:
          "Share one Shadow DOM overlay across full pair sessions and standalone pair-mcp artifacts.",
      },
      items: [
        {
          id: "shadow-root",
          title: "Mount all overlay UI inside one Shadow Root",
          detail:
            "Prevents host page styles from breaking popovers, threads, or the floating dock.",
          badge: "New",
        },
        {
          id: "zero-back-imports",
          title: "Keep core packages free of @ryansaxe/pair imports",
          detail:
            "Standalone pair-mcp runs on protocol, wake, overlay, ui, and server alone.",
        },
      ],
    },
  });

  await postJson(`${baseUrl}/api/pair/sessions/overlay-architecture/rounds`, {
    phase: "iterate",
    label: "Iterate",
    pages: [
      {
        id: "dock-popovers",
        title: "Dock & popovers",
        kind: "tsx",
        status: "published",
        updated: true,
        content: PAIR_OVERLAY_TSX,
      },
      {
        id: "wake-protocol",
        title: "Wake protocol",
        kind: "html",
        status: "published",
        content:
          "<p>Delivers browser feedback and thread replies back to the active agent over Unix sockets, Windows named pipes, or a custom wake provider.</p>",
      },
    ],
  });

  await postJson(
    `${baseUrl}/api/pair/sessions/overlay-architecture/proposals`,
    {
      id: "prop-mcp-artifact",
      title: "Ship standalone pair-mcp artifact tool",
      delivers:
        "Let any MCP-compatible agent publish interactive TSX or HTML artifacts without starting a full pair session.",
      steps: [
        "Expose publish_artifact, read_feedback, and set_status over stdio MCP",
        "Auto-lease artifacts so browser feedback wakes the publishing agent",
        "Render artifacts with zero sidebar chrome on desktop and phones",
      ],
      recommend: "sub-session",
      planItFirst: true,
    },
  );

  await postJson(
    `${baseUrl}/api/pair/sessions/overlay-architecture/proposals`,
    {
      id: "prop-windows-wake",
      title: "Verify cross-OS wake transport on Windows and macOS",
      delivers:
        "Ensure named pipes on Windows and short socket paths on macOS pass CI on every commit.",
      steps: [
        "Fallback to /tmp when macOS sun_path exceeds 96 bytes",
        "Use Windows named pipes for local wake socket tests",
      ],
      recommend: "new-agent",
      planItFirst: false,
    },
  );

  const seededThread = server.store.createThread("overlay-architecture", {
    revision: 1,
    anchor: { type: "page" },
    author: "reviewer",
    text: "Should the overlay remember its dock edge separately on phones?",
  });
  server.store.addThreadMessage("overlay-architecture", seededThread.id, {
    author: "agent",
    text: "Yes, phones default to bottom-center so the dock clears the side edges cleanly.",
  });

  const created = await postJson(`${baseUrl}/api/artifacts`, {
    title: "Overlay token audit",
    kind: "tsx",
    content: MCP_ARTIFACT_TSX,
    namespace: "mcp",
    summary: "Standalone pair-mcp token audit",
    lease,
  });
  const artifactId = created.artifact?.id ?? created.id;

  await postJson(
    `${baseUrl}/api/targets/${encodeURIComponent(artifactId)}/status`,
    {
      runId: "main",
      label: "Overlay audit",
      state: "running",
      text: "Checking ring contrast across Latte and Mocha",
    },
  );
  await postJson(
    `${baseUrl}/api/targets/${encodeURIComponent(artifactId)}/status`,
    {
      runId: "verifier",
      label: "WebKit check",
      state: "done",
      text: "Verified 375px iPhone safe-area clearance",
    },
  );

  return { sessionId: "overlay-architecture", artifactId };
}

async function captureMcpComposite(browser, ctxConfig, theme) {
  const { baseUrl, ids } = ctxConfig;
  let desktopPng;
  let mobilePng;

  // Capture standalone pair-mcp desktop viewport (zero sidebar + selected Decision + open status drawer)
  const desktopCtx = await browser.newContext({
    viewport: { width: 1280, height: 934 },
    deviceScaleFactor: 2,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  try {
    const page = await desktopCtx.newPage();
    await page.goto(`${baseUrl}/a/${ids.artifactId}`, { waitUntil: "load" });
    await page.waitForSelector('input[type="radio"][value="stepped"]', {
      timeout: 10_000,
    });
    await page.evaluate(() => {
      const opt = document.querySelector(
        'input[type="radio"][value="stepped"]',
      );
      if (opt instanceof HTMLElement) opt.click();
    });
    await page.waitForTimeout(200);
    await page.evaluate(() => {
      const sr = document.querySelector("#__pair_overlay_host__")?.shadowRoot;
      const btn = sr?.querySelector(".status-pill button");
      if (btn instanceof HTMLElement) btn.click();
    });
    await page.waitForTimeout(250);
    desktopPng = await page.screenshot();
  } finally {
    await desktopCtx.close();
  }

  // Capture standalone pair-mcp phone viewport (zero sidebar + compact status pill + bottom dock)
  const mobileCtx = await browser.newContext({
    viewport: { width: 375, height: 760 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  try {
    const page = await mobileCtx.newPage();
    await page.goto(`${baseUrl}/a/${ids.artifactId}`, { waitUntil: "load" });
    await page.waitForSelector('input[type="radio"][value="stepped"]', {
      timeout: 10_000,
    });
    await page.evaluate(() => {
      const opt = document.querySelector(
        'input[type="radio"][value="stepped"]',
      );
      if (opt instanceof HTMLElement) opt.click();
    });
    await page.waitForTimeout(300);
    mobilePng = await page.screenshot();
  } finally {
    await mobileCtx.close();
  }

  // Composite desktop (left, ~75%) and phone (right, ~25%) at matched height on a Catppuccin backdrop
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

    // 1. pair 1.0 session screenshot (Quiet Left Rail + Shiki-highlighted CodeView + single-line Note popover)
    await page.goto(`${baseUrl}/s/${ids.sessionId}/p/dock-popovers`, {
      waitUntil: "load",
    });
    await page.waitForFunction(
      () =>
        document.querySelectorAll('.pk-code span[style*="color"]').length > 8,
      { timeout: 10_000 },
    );
    await page.waitForTimeout(250);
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
    await page.waitForTimeout(200);
    await page.evaluate(() => {
      const sr = document.querySelector("#__pair_overlay_host__")?.shadowRoot;
      const btn = sr?.querySelector(".seltool button");
      if (btn instanceof HTMLElement) btn.click();
    });
    await page.waitForTimeout(200);
    await page.evaluate(() => {
      const sr = document.querySelector("#__pair_overlay_host__")?.shadowRoot;
      const ta = sr?.querySelector(".popover textarea");
      if (ta instanceof HTMLTextAreaElement) {
        ta.value = "Keep the pill above bottom docks.";
        ta.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
    await page.waitForTimeout(200);
    const pairPng = await page.screenshot();
    const pairPath = path.join(ROOT_DIR, `assets/pair-${theme}.png`);
    if (await writeIfChanged(pairPath, pairPng)) rewritten.push(pairPath);

    // 2. Work proposals page screenshot
    await page.setViewportSize({ width: 1440, height: 800 });
    await page.goto(`${baseUrl}/s/${ids.sessionId}/work`, {
      waitUntil: "load",
    });
    await page.waitForTimeout(400);
    const workPng = await page.screenshot();
    const workPath = path.join(ROOT_DIR, `assets/work-${theme}.png`);
    if (await writeIfChanged(workPath, workPng)) rewritten.push(workPath);

    // 3. Command Sheet (Cmd+K) search screenshot
    await page.setViewportSize({ width: 1440, height: 860 });
    await page.goto(`${baseUrl}/s/${ids.sessionId}/agreed`, {
      waitUntil: "load",
    });
    await page.waitForTimeout(400);
    await page.evaluate(() => {
      const sr = document.querySelector("#__pair_overlay_host__")?.shadowRoot;
      const btn = sr?.querySelector('[data-act="review"]');
      if (btn instanceof HTMLElement) btn.click();
    });
    await page.waitForTimeout(250);
    await page.evaluate(() => {
      const sr = document.querySelector("#__pair_overlay_host__")?.shadowRoot;
      const input = sr?.querySelector(
        ".sh-search input, .sheet input[type='search'], .sheet input",
      );
      if (input instanceof HTMLInputElement) {
        input.value = "overlay";
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
    await page.waitForTimeout(400);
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
    ...(await captureDesktopTheme(
      browser,
      { baseUrl: bound.url, ids },
      "light",
    )),
    ...(await captureDesktopTheme(
      browser,
      { baseUrl: bound.url, ids },
      "dark",
    )),
    ...(await captureMcpComposite(
      browser,
      { baseUrl: bound.url, ids },
      "light",
    )),
    ...(await captureMcpComposite(
      browser,
      { baseUrl: bound.url, ids },
      "dark",
    )),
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
