/**
 * Headless Chrome for Testing browser helpers for eval verification and
 * programmatic PNG sketch generation.
 */
import { chromium } from "playwright-core";

let sharedBrowserPromise = null;
let cachedSketchPng = null;

async function getBrowser() {
  if (!sharedBrowserPromise) {
    sharedBrowserPromise = chromium.launch({ headless: true });
  }
  return sharedBrowserPromise;
}

export async function closeSharedBrowser() {
  if (!sharedBrowserPromise) return;
  const browser = await sharedBrowserPromise;
  sharedBrowserPromise = null;
  await browser.close();
}

async function openTrackedPage(url) {
  const browser = await getBrowser();
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
  });
  const page = await context.newPage();
  const consoleErrors = [];
  const pageErrors = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      consoleErrors.push(msg.text());
    }
  });
  page.on("pageerror", (err) => {
    pageErrors.push(err instanceof Error ? err.message : String(err));
  });
  await page.goto(url, { waitUntil: "networkidle", timeout: 25_000 });
  return { context, page, consoleErrors, pageErrors };
}

export async function verifyRichUiPage(url) {
  const { context, page, consoleErrors, pageErrors } =
    await openTrackedPage(url);
  try {
    await page
      .waitForSelector('[data-diagram="mermaid"] svg', { timeout: 10_000 })
      .catch(() => null);
    await page
      .waitForSelector('.pk-code span[style*="color"]', { timeout: 10_000 })
      .catch(() => null);

    const metrics = await page.evaluate(() => {
      const svg = document.querySelector('[data-diagram="mermaid"] svg');
      const svgRect = svg ? svg.getBoundingClientRect() : null;
      const shikiSpans = document.querySelectorAll(
        '.pk-code span[style*="color"]',
      ).length;
      const diffAddLines = document.querySelectorAll(
        '.pk-code [data-kind="add"], .pk-code .pk-code-line-add, .pk-code .pk-code-stat-add',
      ).length;
      const diffDelLines = document.querySelectorAll(
        '.pk-code [data-kind="del"], .pk-code .pk-code-line-del, .pk-code .pk-code-stat-del',
      ).length;
      return {
        diagramWidth: svgRect ? Math.round(svgRect.width) : 0,
        diagramHeight: svgRect ? Math.round(svgRect.height) : 0,
        shikiSpans,
        diffAddLines,
        diffDelLines,
      };
    });

    const diagramVisible =
      metrics.diagramWidth > 80 && metrics.diagramHeight > 80;
    const shikiHighlighted = metrics.shikiSpans >= 2;
    const hasDiffLines = metrics.diffAddLines > 0 || metrics.diffDelLines > 0;
    const zeroConsoleErrors =
      consoleErrors.length === 0 && pageErrors.length === 0;

    return {
      ok:
        diagramVisible && shikiHighlighted && hasDiffLines && zeroConsoleErrors,
      diagramVisible,
      shikiHighlighted,
      hasDiffLines,
      zeroConsoleErrors,
      ...metrics,
      consoleErrors,
      pageErrors,
    };
  } finally {
    await context.close();
  }
}

export async function verifyChartAboveMetrics(url) {
  const { context, page, consoleErrors, pageErrors } =
    await openTrackedPage(url);
  try {
    await page
      .waitForSelector(
        '[data-chart="echarts"] svg, [data-chart="echarts"] canvas',
        {
          timeout: 10_000,
        },
      )
      .catch(() => null);
    await page
      .waitForSelector(".pk-grid, .pk-metric", { timeout: 10_000 })
      .catch(() => null);

    const rects = await page.evaluate(() => {
      const chart = document.querySelector('[data-chart="echarts"]');
      const metrics =
        document.querySelector(".pk-grid") ??
        document.querySelector(".pk-metric");
      const chartRect = chart ? chart.getBoundingClientRect() : null;
      const metricsRect = metrics ? metrics.getBoundingClientRect() : null;
      return {
        chartTop: chartRect ? Math.round(chartRect.top) : null,
        chartHeight: chartRect ? Math.round(chartRect.height) : 0,
        metricsTop: metricsRect ? Math.round(metricsRect.top) : null,
        metricsHeight: metricsRect ? Math.round(metricsRect.height) : 0,
      };
    });

    const bothVisible =
      rects.chartTop !== null &&
      rects.metricsTop !== null &&
      rects.chartHeight > 40 &&
      rects.metricsHeight > 20;
    const chartAboveMetrics = bothVisible && rects.chartTop < rects.metricsTop;
    const zeroConsoleErrors =
      consoleErrors.length === 0 && pageErrors.length === 0;

    return {
      ok: chartAboveMetrics && zeroConsoleErrors,
      bothVisible,
      chartAboveMetrics,
      zeroConsoleErrors,
      ...rects,
      consoleErrors,
      pageErrors,
    };
  } finally {
    await context.close();
  }
}

const SKETCH_HTML = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  body {
    margin: 0;
    background: #ffffff;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    width: 820px;
    height: 480px;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  svg { width: 820px; height: 480px; display: block; }
</style>
</head>
<body>
  <svg viewBox="0 0 820 480" xmlns="http://www.w3.org/2000/svg">
    <rect x="0" y="0" width="820" height="480" fill="#ffffff" />
    <text x="410" y="64" text-anchor="middle" font-size="38" font-weight="800" fill="#dc2626">
      Move chart above metrics
    </text>
    <rect x="110" y="120" width="380" height="110" rx="14" fill="#f1f5f9" stroke="#334155" stroke-width="4" />
    <text x="300" y="186" text-anchor="middle" font-size="30" font-weight="700" fill="#0f172a">
      MetricGrid (currently top)
    </text>
    <rect x="110" y="280" width="380" height="140" rx="14" fill="#eff6ff" stroke="#1d4ed8" stroke-width="4" />
    <text x="300" y="362" text-anchor="middle" font-size="30" font-weight="700" fill="#1e3a8a">
      Chart (currently bottom)
    </text>
    <path d="M 515 350 C 660 350, 660 115, 515 115" fill="none" stroke="#dc2626" stroke-width="10" stroke-linecap="round" />
    <polygon points="495,115 535,92 535,138" fill="#dc2626" />
    <text x="678" y="242" text-anchor="middle" font-size="24" font-weight="800" fill="#dc2626">
      MOVE UP
    </text>
  </svg>
</body>
</html>`;

export async function renderSketchPng() {
  if (cachedSketchPng) return cachedSketchPng;
  const browser = await getBrowser();
  const context = await browser.newContext({
    viewport: { width: 820, height: 480 },
    deviceScaleFactor: 1,
  });
  try {
    const page = await context.newPage();
    await page.setContent(SKETCH_HTML, { waitUntil: "load" });
    cachedSketchPng = await page.screenshot({ type: "png" });
    return cachedSketchPng;
  } finally {
    await context.close();
  }
}
