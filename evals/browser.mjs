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

async function openTrackedPage(url, options = {}) {
  const { viewport = { width: 1280, height: 900 }, colorScheme = "light" } =
    options;
  const browser = await getBrowser();
  const context = await browser.newContext({ viewport, colorScheme });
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
  const response = await page.goto(url, {
    waitUntil: "networkidle",
    timeout: 25_000,
  });
  const status = response ? response.status() : 0;
  return { context, page, status, consoleErrors, pageErrors };
}

async function waitForOptionalTsxMount(page) {
  const hasTsxRoot = await page.evaluate(() =>
    Boolean(document.getElementById("__pair_tsx_root__")),
  );
  if (hasTsxRoot) {
    await page
      .waitForSelector("#__pair_tsx_root__ > *", { timeout: 10_000 })
      .catch(() => null);
  }
  const hasDiagram = await page.evaluate(() =>
    Boolean(document.querySelector("[data-diagram]")),
  );
  if (hasDiagram) {
    await page
      .waitForSelector("[data-diagram] svg, [data-diagram] .pk-error-pre", {
        timeout: 10_000,
      })
      .catch(() => null);
  }
}

const DIAGRAM_ERR_RE =
  /Cannot read properties|Diagram requires|Syntax error|Parse error/i;

function isBrokenDiagramSample(sample) {
  return (
    sample.hasErrPre ||
    DIAGRAM_ERR_RE.test(sample.text) ||
    sample.width <= 80 ||
    sample.height <= 80
  );
}

async function readPageLayoutHealth(page) {
  const raw = await page.evaluate(() => {
    const docEl = document.documentElement;
    const scrollWidth = Math.round(docEl.scrollWidth);
    const clientWidth = Math.round(docEl.clientWidth);
    const hasErrorBox = Boolean(
      document.querySelector('[data-tsx-error="1"], .pk-error-pre'),
    );
    const hasTopBadgeStrip = [...document.querySelectorAll("h1")].some(
      (heading) => {
        const row = heading.previousElementSibling;
        if (!row || !heading.checkVisibility()) return false;
        const badges = row.matches(".pk-badge")
          ? [row]
          : [...row.querySelectorAll(".pk-badge")];
        if (!badges.length) return false;
        const badgeText = badges.map((badge) => badge.textContent).join("");
        const top = heading.getBoundingClientRect().top;
        return (
          row.textContent.replace(/\s/g, "") === badgeText.replace(/\s/g, "") &&
          badges.some(
            (badge) =>
              badge.checkVisibility() &&
              badge.getBoundingClientRect().bottom <= top,
          )
        );
      },
    );
    const diagramSamples = [...document.querySelectorAll("[data-diagram]")].map(
      (el) => {
        const svg = el.querySelector("svg");
        const rect = svg ? svg.getBoundingClientRect() : null;
        return {
          hasErrPre: Boolean(el.querySelector(".pk-error-pre")),
          text: el.innerText ?? "",
          width: rect ? rect.width : 0,
          height: rect ? rect.height : 0,
        };
      },
    );
    const errorTexts = [
      ...document.querySelectorAll(
        "[data-diagram], .pk-error-pre, [data-tsx-error]",
      ),
    ].map((el) => el.innerText ?? "");
    const textLength = (document.body?.innerText ?? "").trim().length;
    return {
      scrollWidth,
      clientWidth,
      hasErrorBox,
      hasTopBadgeStrip,
      diagramSamples,
      errorTexts,
      textLength,
    };
  });
  const brokenDiagramCount = raw.diagramSamples.filter(
    isBrokenDiagramSample,
  ).length;
  const hasDiagramErrorText = raw.errorTexts.some((t) =>
    DIAGRAM_ERR_RE.test(t),
  );
  return {
    scrollWidth: raw.scrollWidth,
    clientWidth: raw.clientWidth,
    noHorizontalOverflow: raw.scrollWidth <= raw.clientWidth + 2,
    hasErrorBox: raw.hasErrorBox,
    hasTopBadgeStrip: raw.hasTopBadgeStrip,
    diagramCount: raw.diagramSamples.length,
    brokenDiagramCount,
    hasBrokenDiagram: brokenDiagramCount > 0,
    hasDiagramError: brokenDiagramCount > 0 || hasDiagramErrorText,
    textLength: raw.textLength,
  };
}

async function readMobile375Health(page) {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => resolve())),
  );
  return page.evaluate(() => {
    const docEl = document.documentElement;
    const scrollWidth = Math.round(docEl.scrollWidth);
    const clientWidth = Math.round(docEl.clientWidth);
    const diagramEls = [...document.querySelectorAll("[data-diagram]")];
    let brokenDiagramCount = 0;
    for (const el of diagramEls) {
      const errPre = el.querySelector(".pk-error-pre");
      const svg = el.querySelector("svg");
      const rect = svg ? svg.getBoundingClientRect() : null;
      if (errPre || !rect || rect.width <= 80 || rect.height <= 80) {
        brokenDiagramCount += 1;
      }
    }
    return {
      mobileScrollWidth: scrollWidth,
      mobileClientWidth: clientWidth,
      mobileNoHorizontalOverflow: scrollWidth <= clientWidth + 2,
      mobileBrokenDiagramCount: brokenDiagramCount,
    };
  });
}

export function craftChecks(browserCheck) {
  return {
    noTopBadgeStrip: browserCheck.hasTopBadgeStrip === false,
    noDiagramErrors: browserCheck.hasDiagramError === false,
  };
}

export async function verifyCleanPage(url, options = {}) {
  const { context, page, status, consoleErrors, pageErrors } =
    await openTrackedPage(url, options);
  try {
    await waitForOptionalTsxMount(page);
    const health = await readPageLayoutHealth(page);
    const mobile = await readMobile375Health(page);
    const zeroConsoleErrors =
      consoleErrors.length === 0 && pageErrors.length === 0;
    const ok =
      status === 200 &&
      !health.hasErrorBox &&
      health.textLength > 20 &&
      health.noHorizontalOverflow &&
      zeroConsoleErrors;
    return {
      ok,
      url,
      status,
      ...health,
      ...mobile,
      zeroConsoleErrors,
      consoleErrors,
      pageErrors,
    };
  } finally {
    await context.close();
  }
}

export async function verifyPairSessionPages(baseUrl, sessionId, pageIds) {
  const encodedSid = encodeURIComponent(sessionId);
  const agreedUrl = `${baseUrl}/s/${encodedSid}/agreed`;
  const agreedCheck = await verifyCleanPage(agreedUrl);

  const pageChecks = [];
  for (const pageId of pageIds) {
    const pageUrl = `${baseUrl}/s/${encodedSid}/p/${encodeURIComponent(pageId)}`;
    pageChecks.push(await verifyCleanPage(pageUrl));
  }

  const allChecks = [agreedCheck, ...pageChecks];
  const consoleErrors = allChecks.flatMap((c) => c.consoleErrors);
  const pageErrors = allChecks.flatMap((c) => c.pageErrors);
  const zeroConsoleErrors =
    consoleErrors.length === 0 && pageErrors.length === 0;
  const noHorizontalOverflow = allChecks.every((c) => c.noHorizontalOverflow);
  const mobileNoHorizontalOverflow = allChecks.every(
    (c) => c.mobileNoHorizontalOverflow,
  );
  const pagesOk = pageChecks.length > 0 && pageChecks.every((c) => c.ok);

  return {
    ok: agreedCheck.ok && pagesOk,
    hasTopBadgeStrip: pageChecks.some((page) => page.hasTopBadgeStrip),
    hasDiagramError: pageChecks.some((page) => page.hasDiagramError),
    agreedOk: agreedCheck.ok,
    pagesOk,
    zeroConsoleErrors,
    noHorizontalOverflow,
    mobileNoHorizontalOverflow,
    agreed: agreedCheck,
    pages: pageChecks,
    consoleErrors,
    pageErrors,
  };
}

const RADIX_RENDERED_SELECTOR = [
  '.pk-switch[role="switch"]',
  '.pk-select-trigger[role="combobox"]',
  '[aria-haspopup="dialog"]',
  ".pk-accordion .pk-accordion-trigger",
  '.pk-slider [role="slider"]',
].join(", ");

async function readRichUiMetrics(page) {
  return page.evaluate((radixSelector) => {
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
    const dataTableRows = document.querySelectorAll(
      ".pk-datatable table tbody tr",
    ).length;
    const radixEls = [...document.querySelectorAll(radixSelector)];
    const visibleRadixCount = radixEls.filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    }).length;
    return {
      diagramWidth: svgRect ? Math.round(svgRect.width) : 0,
      diagramHeight: svgRect ? Math.round(svgRect.height) : 0,
      shikiSpans,
      diffAddLines,
      diffDelLines,
      dataTableRows,
      visibleRadixCount,
    };
  }, RADIX_RENDERED_SELECTOR);
}

function summarizeRichUiCheck(options) {
  const { metrics, health, consoleErrors, pageErrors } = options;
  const diagramVisible =
    metrics.diagramWidth > 80 && metrics.diagramHeight > 80;
  const shikiHighlighted = metrics.shikiSpans >= 2;
  const hasDiffLines = metrics.diffAddLines > 0 || metrics.diffDelLines > 0;
  const hasDataTable = metrics.dataTableRows >= 2;
  const hasRadixPrimitive = metrics.visibleRadixCount >= 1;
  const zeroConsoleErrors =
    consoleErrors.length === 0 && pageErrors.length === 0;
  const ok = [
    diagramVisible,
    shikiHighlighted,
    hasDiffLines,
    hasDataTable,
    hasRadixPrimitive,
    health.noHorizontalOverflow,
    !health.hasErrorBox,
    zeroConsoleErrors,
  ].every(Boolean);

  return {
    ok,
    diagramVisible,
    shikiHighlighted,
    hasDiffLines,
    hasDataTable,
    hasRadixPrimitive,
    ...health,
    zeroConsoleErrors,
    ...metrics,
    consoleErrors,
    pageErrors,
  };
}

export async function verifyRichUiPage(url) {
  const { context, page, consoleErrors, pageErrors } =
    await openTrackedPage(url);
  try {
    await waitForOptionalTsxMount(page);
    await Promise.all([
      page
        .waitForSelector('[data-diagram="mermaid"] svg', { timeout: 10_000 })
        .catch(() => null),
      page
        .waitForSelector('.pk-code span[style*="color"]', { timeout: 10_000 })
        .catch(() => null),
      page
        .waitForSelector(".pk-datatable table tbody tr", { timeout: 10_000 })
        .catch(() => null),
      page
        .waitForSelector(RADIX_RENDERED_SELECTOR, { timeout: 10_000 })
        .catch(() => null),
    ]);

    const metrics = await readRichUiMetrics(page);
    const health = await readPageLayoutHealth(page);
    return summarizeRichUiCheck({ metrics, health, consoleErrors, pageErrors });
  } finally {
    await context.close();
  }
}

function isNonTransparentBg(bg) {
  return Boolean(bg) && bg !== "rgba(0, 0, 0, 0)" && bg !== "transparent";
}

function isRoundedUtilityClass(cls) {
  return cls === "rounded" || cls.startsWith("rounded-");
}

function summarizeTailwindElements(samples) {
  const state = {
    hasGridUtility: false,
    hasRoundedUtility: false,
    hasBgUtility: false,
    hasBgCardUtility: false,
  };
  for (const item of samples) {
    if (item.classes.includes("grid") && item.display === "grid") {
      state.hasGridUtility = true;
    }
    if (item.classes.some(isRoundedUtilityClass) && item.radius > 0) {
      state.hasRoundedUtility = true;
    }
    if (isNonTransparentBg(item.bg)) {
      if (item.classes.some((c) => c.startsWith("bg-"))) {
        state.hasBgUtility = true;
      }
      if (item.classes.includes("bg-card")) {
        state.hasBgCardUtility = true;
      }
    }
  }
  return state;
}

async function readTailwindComputedMetrics(page) {
  const samples = await page.evaluate(() => {
    const out = [];
    for (const el of document.querySelectorAll("body *")) {
      if (el.classList.length === 0) continue;
      const style = window.getComputedStyle(el);
      out.push({
        classes: [...el.classList],
        display: style.display,
        radius: Number.parseFloat(style.borderTopLeftRadius) || 0,
        bg: style.backgroundColor,
      });
    }
    return out;
  });
  return summarizeTailwindElements(samples);
}

export async function verifyTailwindHtmlPage(url) {
  const { context, page, status, consoleErrors, pageErrors } =
    await openTrackedPage(url);
  try {
    const tw = await readTailwindComputedMetrics(page);
    const health = await readPageLayoutHealth(page);
    const mobile = await readMobile375Health(page);
    const zeroConsoleErrors =
      consoleErrors.length === 0 && pageErrors.length === 0;
    const utilitiesVerified =
      tw.hasGridUtility && tw.hasRoundedUtility && tw.hasBgUtility;
    const ok =
      status === 200 &&
      utilitiesVerified &&
      health.noHorizontalOverflow &&
      zeroConsoleErrors;
    return {
      ok,
      status,
      utilitiesVerified,
      ...tw,
      noHorizontalOverflow: health.noHorizontalOverflow,
      mobileNoHorizontalOverflow: mobile.mobileNoHorizontalOverflow,
      zeroConsoleErrors,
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

    const health = await readPageLayoutHealth(page);
    const bothVisible =
      rects.chartTop !== null &&
      rects.metricsTop !== null &&
      rects.chartHeight > 40 &&
      rects.metricsHeight > 20;
    const chartAboveMetrics = bothVisible && rects.chartTop < rects.metricsTop;
    const zeroConsoleErrors =
      consoleErrors.length === 0 && pageErrors.length === 0;

    return {
      ok: chartAboveMetrics && health.noHorizontalOverflow && zeroConsoleErrors,
      bothVisible,
      chartAboveMetrics,
      noHorizontalOverflow: health.noHorizontalOverflow,
      zeroConsoleErrors,
      ...rects,
      consoleErrors,
      pageErrors,
    };
  } finally {
    await context.close();
  }
}

async function readDiscoveryVisualMetrics(page) {
  return page.evaluate(() => {
    const pkCodeCount = document.querySelectorAll(".pk-code").length;
    const shikiSpans = document.querySelectorAll(
      '.pk-code span[style*="color"]',
    ).length;
    const diffAddLines = document.querySelectorAll(
      '.pk-code [data-diff="add"], .pk-code [data-kind="add"], .pk-code .pk-code-line-add',
    ).length;
    const diffDelLines = document.querySelectorAll(
      '.pk-code [data-diff="del"], .pk-code [data-kind="del"], .pk-code .pk-code-line-del',
    ).length;
    const visualEls = [
      ...document.querySelectorAll(
        '[data-chart="echarts"] svg, [data-chart="echarts"] canvas, [data-plot="observable"] svg',
      ),
    ];
    let chartWidth = 0;
    let chartHeight = 0;
    for (const el of visualEls) {
      const r = el.getBoundingClientRect();
      if (r.width * r.height > chartWidth * chartHeight) {
        chartWidth = Math.round(r.width);
        chartHeight = Math.round(r.height);
      }
    }
    return {
      pkCodeCount,
      shikiSpans,
      diffAddLines,
      diffDelLines,
      chartWidth,
      chartHeight,
    };
  });
}

function summarizeDiscoveryCheck(options) {
  const { status, metrics, health, consoleErrors, pageErrors } = options;
  const zeroConsoleErrors =
    consoleErrors.length === 0 && pageErrors.length === 0;
  const pageClean = [
    status === 200,
    !health.hasErrorBox,
    health.textLength > 20,
    health.noHorizontalOverflow,
    zeroConsoleErrors,
  ].every(Boolean);
  const hasCodeViewDiff = [
    metrics.pkCodeCount > 0,
    metrics.shikiSpans >= 2,
    metrics.diffAddLines > 0,
    metrics.diffDelLines > 0,
  ].every(Boolean);
  const hasChartOrPlot = metrics.chartWidth > 100 && metrics.chartHeight > 80;
  return {
    ok: pageClean && hasCodeViewDiff && hasChartOrPlot,
    pageClean,
    hasCodeViewDiff,
    hasChartOrPlot,
    status,
    ...health,
    zeroConsoleErrors,
    ...metrics,
    consoleErrors,
    pageErrors,
  };
}

export async function verifyComponentDiscoveryPage(url) {
  const { context, page, status, consoleErrors, pageErrors } =
    await openTrackedPage(url);
  try {
    await waitForOptionalTsxMount(page);
    await Promise.all([
      page
        .waitForSelector('.pk-code span[style*="color"]', { timeout: 10_000 })
        .catch(() => null),
      page
        .waitForSelector(
          '[data-chart="echarts"] svg, [data-chart="echarts"] canvas, [data-plot="observable"] svg',
          { timeout: 10_000 },
        )
        .catch(() => null),
    ]);

    const metrics = await readDiscoveryVisualMetrics(page);
    const health = await readPageLayoutHealth(page);
    return summarizeDiscoveryCheck({
      status,
      metrics,
      health,
      consoleErrors,
      pageErrors,
    });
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

async function readPageDecisions(page) {
  const raw = await page.evaluate(() =>
    [...document.querySelectorAll("fieldset.pk-decision")].map((fs) => ({
      id: fs.getAttribute("data-decision-id") ?? "",
      options: [...fs.querySelectorAll(".pk-decision-opt")].map((opt) => {
        const input = opt.querySelector('input[type="radio"]');
        const title = opt
          .querySelector(".pk-decision-title")
          ?.textContent?.trim();
        return {
          value: input?.value?.trim() ?? "",
          title: title ?? "",
          checked: Boolean(input?.checked),
          selectedAttr: opt.getAttribute("data-selected") === "true",
        };
      }),
    })),
  );
  return raw.map((item) => ({
    id: item.id,
    optionCount: item.options.length,
    validOptionCount: item.options.filter((o) => o.value && o.title).length,
    preselectedCount: item.options.filter((o) => o.checked || o.selectedAttr)
      .length,
  }));
}

export async function verifySessionDecisions(baseUrl, sessionId, pageIds) {
  const encodedSid = encodeURIComponent(sessionId);
  const decisions = [];
  for (const pageId of pageIds) {
    const pageUrl = `${baseUrl}/s/${encodedSid}/p/${encodeURIComponent(pageId)}`;
    const { context, page } = await openTrackedPage(pageUrl);
    try {
      await waitForOptionalTsxMount(page);
      const found = await readPageDecisions(page);
      for (const item of found) {
        decisions.push({ pageId, ...item });
      }
    } finally {
      await context.close();
    }
  }
  const validDecisionCount = decisions.filter(
    (d) => d.validOptionCount >= 2,
  ).length;
  const anyPreselected = decisions.some((d) => d.preselectedCount > 0);
  return {
    decisionCount: decisions.length,
    validDecisionCount,
    anyPreselected,
    decisions,
  };
}

async function readProposalThemeMetrics(url, colorScheme) {
  const { context, page, status, consoleErrors, pageErrors } =
    await openTrackedPage(url, {
      viewport: { width: 1280, height: 900 },
      colorScheme,
    });
  try {
    await waitForOptionalTsxMount(page);
    await Promise.all([
      page
        .waitForSelector('[data-diagram="mermaid"] svg', { timeout: 10_000 })
        .catch(() => null),
      page
        .waitForSelector('.pk-code span[style*="color"]', { timeout: 10_000 })
        .catch(() => null),
      page
        .waitForSelector(".pk-datatable table tbody tr", { timeout: 10_000 })
        .catch(() => null),
    ]);
    const desktopHealth = await readPageLayoutHealth(page);
    const components = await page.evaluate(() => {
      const svg = document.querySelector('[data-diagram="mermaid"] svg');
      const rect = svg ? svg.getBoundingClientRect() : null;
      const shikiSpans = document.querySelectorAll(
        '.pk-code span[style*="color"]',
      ).length;
      const diffLines = document.querySelectorAll(
        '.pk-code [data-diff="add"], .pk-code [data-diff="del"], .pk-code [data-kind="add"], .pk-code [data-kind="del"], .pk-code .pk-code-line-add, .pk-code .pk-code-line-del',
      ).length;
      const calloutCount = document.querySelectorAll(".pk-callout").length;
      const dataTableRows = document.querySelectorAll(
        ".pk-datatable table tbody tr",
      ).length;
      const decisionCount = document.querySelectorAll(
        "fieldset.pk-decision",
      ).length;
      return {
        diagramWidthDesktop: rect ? Math.round(rect.width) : 0,
        diagramHeightDesktop: rect ? Math.round(rect.height) : 0,
        shikiSpans,
        diffLines,
        calloutCount,
        dataTableRows,
        decisionCount,
      };
    });
    const mobile = await readMobile375Health(page);
    const mobileDiagram = await page.evaluate(() => {
      const svg = document.querySelector('[data-diagram="mermaid"] svg');
      const rect = svg ? svg.getBoundingClientRect() : null;
      return {
        diagramWidth375: rect ? Math.round(rect.width) : 0,
        diagramHeight375: rect ? Math.round(rect.height) : 0,
      };
    });
    const zeroConsoleErrors =
      consoleErrors.length === 0 && pageErrors.length === 0;
    const diagramOkDesktop =
      components.diagramWidthDesktop > 80 &&
      components.diagramHeightDesktop > 80 &&
      desktopHealth.brokenDiagramCount === 0;
    const diagramOk375 =
      mobileDiagram.diagramWidth375 > 80 &&
      mobileDiagram.diagramHeight375 > 80 &&
      mobile.mobileBrokenDiagramCount === 0;
    return {
      status,
      colorScheme,
      desktopHealth,
      mobile,
      ...components,
      ...mobileDiagram,
      diagramOkDesktop,
      diagramOk375,
      zeroConsoleErrors,
      consoleErrors,
      pageErrors,
    };
  } finally {
    await context.close();
  }
}

export async function verifyFirstTryProposalPage(url) {
  const light = await readProposalThemeMetrics(url, "light");
  const dark = await readProposalThemeMetrics(url, "dark");
  const modes = [light, dark];
  const zeroConsoleErrors = modes.every((m) => m.zeroConsoleErrors);
  const noHorizontalOverflow = modes.every(
    (m) => m.desktopHealth.noHorizontalOverflow,
  );
  const noHorizontalOverflow375 = modes.every(
    (m) => m.mobile.mobileNoHorizontalOverflow,
  );
  const diagramVisibleAllModes = modes.every(
    (m) => m.diagramOkDesktop && m.diagramOk375,
  );
  const hasErrorBox = modes.some((m) => m.desktopHealth.hasErrorBox);
  const hasTopBadgeStrip = modes.some((m) => m.desktopHealth.hasTopBadgeStrip);
  const hasDiagramError = modes.some(
    (m) => m.desktopHealth.hasDiagramError || !m.diagramOk375,
  );
  const hasCodeViewDiff = light.shikiSpans >= 2 && light.diffLines > 0;
  const hasCallout = light.calloutCount >= 1;
  const hasDataTable = light.dataTableRows >= 2;
  const hasDecision = light.decisionCount >= 1;
  const ok = [
    light.status === 200,
    dark.status === 200,
    !hasErrorBox,
    zeroConsoleErrors,
    noHorizontalOverflow,
    noHorizontalOverflow375,
    diagramVisibleAllModes,
    hasCodeViewDiff,
    hasCallout,
    hasDataTable,
    hasDecision,
  ].every(Boolean);
  return {
    ok,
    hasErrorBox,
    hasTopBadgeStrip,
    hasDiagramError,
    zeroConsoleErrors,
    noHorizontalOverflow,
    noHorizontalOverflow375,
    diagramVisibleAllModes,
    hasCodeViewDiff,
    hasCallout,
    hasDataTable,
    hasDecision,
    light,
    dark,
    consoleErrors: [...light.consoleErrors, ...dark.consoleErrors],
    pageErrors: [...light.pageErrors, ...dark.pageErrors],
  };
}

export async function verifyChartPage(url) {
  const { context, page, status, consoleErrors, pageErrors } =
    await openTrackedPage(url);
  try {
    await waitForOptionalTsxMount(page);
    await page
      .waitForSelector(
        '[data-chart="echarts"] svg, [data-chart="echarts"] canvas, [data-plot="observable"] svg',
        { timeout: 10_000 },
      )
      .catch(() => null);
    const health = await readPageLayoutHealth(page);
    const chartDims = await page.evaluate(() => {
      const els = [
        ...document.querySelectorAll(
          '[data-chart="echarts"] svg, [data-chart="echarts"] canvas, [data-plot="observable"] svg',
        ),
      ];
      let width = 0;
      let height = 0;
      for (const el of els) {
        const r = el.getBoundingClientRect();
        if (r.width * r.height > width * height) {
          width = Math.round(r.width);
          height = Math.round(r.height);
        }
      }
      return { chartWidth: width, chartHeight: height };
    });
    const mobile = await readMobile375Health(page);
    const hasChart = chartDims.chartWidth > 100 && chartDims.chartHeight > 80;
    const zeroConsoleErrors =
      consoleErrors.length === 0 && pageErrors.length === 0;
    const ok =
      status === 200 &&
      !health.hasErrorBox &&
      hasChart &&
      health.noHorizontalOverflow &&
      mobile.mobileNoHorizontalOverflow &&
      zeroConsoleErrors;
    return {
      ok,
      status,
      hasChart,
      ...chartDims,
      ...health,
      ...mobile,
      zeroConsoleErrors,
      consoleErrors,
      pageErrors,
    };
  } finally {
    await context.close();
  }
}
