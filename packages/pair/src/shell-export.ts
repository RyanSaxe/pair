import type { ThemeConfig } from "@ryansaxe/pair-protocol";
import {
  escapeInlineStyleCss,
  formatFullThemeCss,
  formatInlineStyleTag,
  resolveThemePalettes,
} from "@ryansaxe/pair-protocol";
import { escapeHtml } from "@ryansaxe/pair-protocol/format";
import { escapeJsonForScript } from "@ryansaxe/pair-server";
import { readExportKitCss, renderTsxPageForExport } from "./export-bundle.ts";
import type { PlanBundleResult } from "./plan-bundle.ts";
import type { PairPage, PairRound, PairSession } from "./session-types.ts";

export interface RenderPairRoundExportOptions {
  readonly session: PairSession;
  readonly round: PairRound;
  readonly theme?: Partial<ThemeConfig>;
  readonly tailwindCss?: string;
  readonly snapshotInputs?: Record<string, unknown>;
}

export function buildPairThemeCss(theme?: Partial<ThemeConfig>): string {
  return formatFullThemeCss(theme, {
    zeroSpecificity: true,
    surfaceToken: "raise",
    includeLayerOrder: true,
  });
}

export function buildHtmlThemeAttrs(theme?: Partial<ThemeConfig>): string {
  const { preset, mode } = resolveThemePalettes(theme);
  const forced =
    mode === "light" || mode === "dark" ? ` data-theme="${mode}"` : "";
  return `data-theme-preset="${escapeHtml(preset)}" data-theme-mode="${escapeHtml(mode)}"${forced}`;
}

export function renderTailwindTag(css: string | undefined): string {
  return `<style id="__pair_tw__">${escapeInlineStyleCss(css ?? "")}</style>`;
}

export function renderSnapshotInputsTag(
  inputs: Record<string, unknown> | undefined,
): string {
  return `<script id="__pair_snapshot_inputs__" type="application/json">${escapeJsonForScript(inputs ?? {})}</script>`;
}

export const EXPORT_DOC_CSS = `
@layer base {
*, *::before, *::after { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
img, video { max-width: 100%; height: auto; }
body {
  font: 400 15px/1.65 ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
  background: var(--page);
  color: var(--fg);
  -webkit-font-smoothing: antialiased;
}
.pair-export-wrap {
  max-width: 780px;
  margin: 0 auto;
  padding: 40px 24px 80px;
}
.pair-export-header {
  margin-bottom: 32px;
  padding-bottom: 18px;
  border-bottom: 1px solid var(--line);
}
.pair-export-eyebrow {
  margin: 0 0 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--fg-3);
  text-transform: uppercase;
  letter-spacing: 0.05em;
}
.pair-export-header h1 {
  margin: 0;
  font-size: 26px;
  line-height: 1.25;
  letter-spacing: -0.02em;
}
.pair-export-toc {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 14px;
  margin-top: 14px;
  font-size: 13px;
}
.pair-export-toc a {
  color: var(--accent);
  text-decoration: none;
}
.pair-export-toc a:hover {
  text-decoration: underline;
}
.pair-export-page + .pair-export-page {
  margin-top: 40px;
  padding-top: 32px;
  border-top: 1px solid var(--line);
}
.pair-export-page-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--fg-3);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  margin-bottom: 10px;
}
.pair-export-empty {
  color: var(--fg-3);
}
}
`;

function renderExportPage(page: PairPage, showLabel: boolean): string {
  const { title, content, data } = page;
  const id = escapeHtml(page.id);
  const label = showLabel
    ? `<div class="pair-export-page-label">${escapeHtml(title)}</div>`
    : "";
  const body =
    page.kind === "tsx"
      ? renderTsxPageForExport({ id: page.id, title, source: content, data })
      : content;
  return `<section class="pair-export-page" id="page-${id}" data-page-id="${id}">
${label}${body}
</section>`;
}

export function renderPairRoundExportHtml(
  options: RenderPairRoundExportOptions,
): string {
  const { session, round, theme, tailwindCss, snapshotInputs } = options;
  const pages = round.pages.filter((p) => p.status === "published");
  const hasTsx = pages.some((p) => p.kind === "tsx");
  const hasMany = pages.length > 1;
  const links = pages.map(
    (p) => `<a href="#page-${escapeHtml(p.id)}">${escapeHtml(p.title)}</a>`,
  );
  const toc = hasMany
    ? `<nav class="pair-export-toc" aria-label="Pages">${links.join("")}</nav>`
    : "";
  const sections =
    pages.map((page) => renderExportPage(page, hasMany)).join("\n") ||
    `<p class="pair-export-empty">No published pages in Round ${round.number}.</p>`;

  return `<!doctype html>
<html lang="en" ${buildHtmlThemeAttrs(theme)} data-pair-readonly="1">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(session.title)} · Round ${round.number}</title>
${formatInlineStyleTag(buildPairThemeCss(theme))}
${hasTsx ? `<style id="__pair_kit__">${escapeInlineStyleCss(readExportKitCss())}</style>` : ""}
${formatInlineStyleTag(EXPORT_DOC_CSS)}
${tailwindCss ? renderTailwindTag(tailwindCss) : ""}
</head>
<body>${hasTsx ? renderSnapshotInputsTag(snapshotInputs) : ""}
<main class="pair-export-wrap">
  <header class="pair-export-header">
    <p class="pair-export-eyebrow">Round ${round.number}</p>
    <h1>${escapeHtml(session.title)}</h1>
    ${toc}
  </header>
  ${sections}
</main>
</body>
</html>`;
}

export function renderPlanSnapshotHtml(options: {
  readonly session: PairSession;
  readonly plan: PlanBundleResult;
  readonly theme?: Partial<ThemeConfig>;
  readonly tailwindCss?: string;
}): string {
  const { plan, theme, tailwindCss } = options;
  const title = escapeHtml(options.session.title);
  const panel =
    "margin:24px 0;padding:18px;border-radius:10px;border:1px solid var(--line)";
  const pages = plan.bundle.pages.map(({ title: name, kind, content }) => {
    const body =
      kind === "tsx"
        ? `<pre style="overflow-x:auto;padding:12px;border-radius:8px;background:var(--raise)"><code>${escapeHtml(content)}</code></pre>`
        : content;
    return `<section style="${panel};background:var(--card)">
<h2>${escapeHtml(name)}</h2>
${body}
</section>`;
  });
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Plan · ${title}</title>
${formatInlineStyleTag(buildPairThemeCss(theme))}
${tailwindCss?.trim() ? renderTailwindTag(tailwindCss) : ""}
</head>
<body style="background:var(--page);color:var(--fg);font-family:system-ui,-apple-system,sans-serif;margin:0;padding:32px 20px">
<main style="max-width:860px;margin:0 auto">
  <p style="color:var(--fg-3);margin:0 0 6px;font-size:13px">Plan · Round ${plan.bundle.round}</p>
  <h1 style="margin:0 0 20px">${title}</h1>
  <section style="margin:0 0 24px">${plan.bundle.agreedHtml}</section>
  ${pages.join("\n")}
  <section style="${panel};background:var(--raise)">
    <h2 style="margin-top:0">Handoff Prompt</h2>
    <pre style="white-space:pre-wrap;margin:0">${escapeHtml(plan.handoffPrompt)}</pre>
  </section>
</main>
</body>
</html>`;
}
