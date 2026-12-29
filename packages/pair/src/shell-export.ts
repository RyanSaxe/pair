import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ThemeConfig } from "@ryansaxe/pair-protocol";
import {
  escapeInlineStyleCss,
  formatFullThemeCss,
  formatInlineStyleTag,
  resolveThemePalettes,
} from "@ryansaxe/pair-protocol";
import { escapeHtml } from "@ryansaxe/pair-protocol/format";
import {
  DEFAULT_OVERLAY_SCRIPT_URL,
  VENDOR_IMPORT_ENTRIES,
  bundleTsxForOfflineExport,
  composeHtmlDocument,
  escapeJsonForScript,
  readUiKitCss,
  resolveHtmlThemeAttrs,
} from "@ryansaxe/pair-server";
import type { PlanBundleResult } from "./session-rules.ts";
import type { PairPage, PairRound, PairSession } from "./session-types.ts";

export interface RenderPairRoundExportOptions {
  readonly session: PairSession;
  readonly round: PairRound;
  readonly theme?: Partial<ThemeConfig>;
  readonly tailwindCss?: string;
  readonly snapshotInputs?: Record<string, unknown>;
}

export function buildPairThemeCss(theme?: Partial<ThemeConfig>): string {
  const base = formatFullThemeCss(theme, {
    zeroSpecificity: true,
    surfaceToken: "raise",
    includeLayerOrder: true,
  });
  return `${base}\n@layer base { html { background: var(--page); color: var(--fg); } }`;
}

export function buildHtmlThemeAttrs(theme?: Partial<ThemeConfig>): string {
  const { preset, mode } = resolveThemePalettes(theme);
  return resolveHtmlThemeAttrs({ preset, mode });
}

export function renderTailwindTag(css: string | undefined): string {
  return `<style id="__pair_tw__">${escapeInlineStyleCss(css ?? "")}</style>`;
}

export function renderSnapshotInputsTag(
  inputs: Record<string, unknown> | undefined,
): string {
  return `<script id="__pair_snapshot_inputs__" type="application/json">${escapeJsonForScript(inputs ?? {})}</script>`;
}

const EXPORT_DOC_CSS = `@layer base {
  *, *::before, *::after { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  img, video { max-width: 100%; height: auto; }
  body { font: 400 15px/1.65 ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; background: var(--page); color: var(--fg); -webkit-font-smoothing: antialiased; }
  .pair-export-wrap { max-width: 780px; margin: 0 auto; padding: 40px 24px 80px; }
  .pair-export-header { margin-bottom: 32px; padding-bottom: 18px; border-bottom: 1px solid var(--line); }
  .pair-export-eyebrow { margin: 0 0 6px; font-size: 12px; font-weight: 600; color: var(--fg-3); text-transform: uppercase; letter-spacing: 0.05em; }
  .pair-export-header h1 { margin: 0; font-size: 26px; line-height: 1.25; letter-spacing: -0.02em; }
  .pair-export-toc { display: flex; flex-wrap: wrap; gap: 8px 14px; margin-top: 14px; font-size: 13px; }
  .pair-export-toc a { color: var(--accent); text-decoration: none; }
  .pair-export-toc a:hover { text-decoration: underline; }
  .pair-export-page + .pair-export-page { margin-top: 40px; padding-top: 32px; border-top: 1px solid var(--line); }
  .pair-export-page-label { font-size: 12px; font-weight: 600; color: var(--fg-3); text-transform: uppercase; letter-spacing: 0.04em; margin-bottom: 10px; }
  .pair-export-empty { color: var(--fg-3); }
}`;

const PLAN_PANEL_CSS = `@layer components {
  .pair-plan-panel { margin: 24px 0; padding: 18px; border-radius: 10px; border: 1px solid var(--line); background: var(--card); }
  .pair-plan-handoff { background: var(--raise); }
  .pair-plan-handoff pre { white-space: pre-wrap; margin: 0; font: 400 13px/1.55 var(--mono); }
}`;

const HERE = path.dirname(fileURLToPath(import.meta.url));
let cachedCardsCss: string | null = null;

function readPlanCardsCss(): string {
  if (cachedCardsCss !== null) return cachedCardsCss;
  for (const rel of ["../dist/client/cards.css", "./styles/cards.css"]) {
    try {
      cachedCardsCss = readFileSync(path.resolve(HERE, rel), "utf8");
      return cachedCardsCss;
    } catch {
      // Try next path.
    }
  }
  return "";
}

function renderUrlMarkup(content: string): string {
  const href = content.trim();
  try {
    const parsed = new URL(href);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      const safe = escapeHtml(parsed.toString());
      return `<p><a href="${safe}" rel="noopener noreferrer">${safe}</a></p>`;
    }
  } catch {
    // Non-URL content renders as escaped text.
  }
  return `<p>${escapeHtml(href)}</p>`;
}

function renderExportBody(page: {
  readonly id: string;
  readonly title: string;
  readonly kind: PairPage["kind"];
  readonly content: string;
  readonly data?: unknown;
}): string {
  if (page.kind === "tsx") {
    return bundleTsxForOfflineExport({
      id: page.id,
      title: page.title,
      source: page.content,
      data: page.data,
    });
  }
  return page.kind === "url" ? renderUrlMarkup(page.content) : page.content;
}

export function renderPairRoundExportHtml(
  options: RenderPairRoundExportOptions,
): string {
  const { session, round, theme, tailwindCss, snapshotInputs } = options;
  const pages = round.pages.filter((p) => p.status === "published");
  const hasTsx = pages.some((p) => p.kind === "tsx");
  const hasMany = pages.length > 1;
  const toc = hasMany
    ? `<nav class="pair-export-toc" aria-label="Pages">${pages.map((p) => `<a href="#page-${escapeHtml(p.id)}">${escapeHtml(p.title)}</a>`).join("")}</nav>`
    : "";
  const sections =
    pages
      .map((page) => {
        const id = escapeHtml(page.id);
        const label = hasMany
          ? `<div class="pair-export-page-label">${escapeHtml(page.title)}</div>`
          : "";
        return `<section class="pair-export-page" id="page-${id}" data-page-id="${id}">\n${label}${renderExportBody(page)}\n</section>`;
      })
      .join("\n") ||
    `<p class="pair-export-empty">No published pages in Round ${round.number}.</p>`;

  return composeHtmlDocument({
    htmlAttrs: `${buildHtmlThemeAttrs(theme)} data-pair-readonly="1"`,
    title: `${session.title} · Round ${round.number}`,
    head: [
      formatInlineStyleTag(buildPairThemeCss(theme)),
      hasTsx
        ? `<style id="__pair_kit__">${escapeInlineStyleCss(readUiKitCss())}</style>`
        : undefined,
      formatInlineStyleTag(EXPORT_DOC_CSS),
      tailwindCss ? renderTailwindTag(tailwindCss) : undefined,
    ],
    body: [
      hasTsx ? renderSnapshotInputsTag(snapshotInputs) : undefined,
      `<main class="pair-export-wrap">
  <header class="pair-export-header">
    <p class="pair-export-eyebrow">Round ${round.number}</p>
    <h1>${escapeHtml(session.title)}</h1>
    ${toc}
  </header>
  ${sections}
</main>`,
    ],
  });
}

export function renderPlanSnapshotHtml(options: {
  readonly session: PairSession;
  readonly plan: PlanBundleResult;
  readonly theme?: Partial<ThemeConfig>;
  readonly tailwindCss?: string;
}): string {
  const { plan, theme, tailwindCss } = options;
  const title = escapeHtml(options.session.title);
  const hasTsx = plan.bundle.pages.some((p) => p.kind === "tsx");
  const pages = plan.bundle.pages.map(
    (
      page,
    ) => `<section class="pair-plan-panel" data-page-id="${escapeHtml(page.id)}">
<h2>${escapeHtml(page.title)}</h2>
${renderExportBody(page)}
</section>`,
  );
  return composeHtmlDocument({
    htmlAttrs: `${buildHtmlThemeAttrs(theme)} data-pair-readonly="1"`,
    title: `Plan · ${options.session.title}`,
    head: [
      formatInlineStyleTag(buildPairThemeCss(theme)),
      hasTsx
        ? `<style id="__pair_kit__">${escapeInlineStyleCss(readUiKitCss())}</style>`
        : undefined,
      formatInlineStyleTag(EXPORT_DOC_CSS),
      formatInlineStyleTag(`${readPlanCardsCss()}\n${PLAN_PANEL_CSS}`),
      tailwindCss?.trim() ? renderTailwindTag(tailwindCss) : undefined,
    ],
    body: [
      hasTsx ? renderSnapshotInputsTag(undefined) : undefined,
      `<main class="pair-export-wrap">
  <header class="pair-export-header">
    <p class="pair-export-eyebrow">Plan · Round ${plan.bundle.round}</p>
    <h1>${title}</h1>
  </header>
  <section style="margin:0 0 24px">${plan.bundle.agreedHtml}</section>
  ${pages.join("\n")}
  <section class="pair-plan-panel pair-plan-handoff">
    <h2 style="margin-top:0">Handoff Prompt</h2>
    <pre>${escapeHtml(plan.handoffPrompt)}</pre>
  </section>
</main>`,
    ],
  });
}

export type AssetHashLookup = (relPath: string) => string | undefined;

let cachedAssetManifest: Readonly<Record<string, string>> | null = null;
const serverRequire = createRequire(
  createRequire(import.meta.url).resolve("@ryansaxe/pair-server"),
);

function readOverlayAssetManifest(): Readonly<Record<string, string>> {
  if (cachedAssetManifest) return cachedAssetManifest;
  try {
    const overlay: {
      readonly getOverlayAssetManifest?: () => Readonly<Record<string, string>>;
    } = serverRequire("@ryansaxe/pair-overlay");
    const manifest = overlay.getOverlayAssetManifest?.() ?? {};
    if (Object.keys(manifest).length > 0) cachedAssetManifest = manifest;
    return manifest;
  } catch {
    return {};
  }
}

export function resolveVendorAssetUrl(
  fileName: string,
  getAssetHash?: AssetHashLookup,
): string {
  const key = `vendor/${fileName}`;
  const hash = getAssetHash?.(key) ?? readOverlayAssetManifest()[key];
  return hash
    ? `/__pair/vendor/${fileName}?v=${encodeURIComponent(hash)}`
    : `/__pair/vendor/${fileName}`;
}

export function resolveOverlayAssetUrl(
  scriptUrl: string,
  getAssetHash?: AssetHashLookup,
): string {
  if (scriptUrl !== DEFAULT_OVERLAY_SCRIPT_URL) return scriptUrl;
  const hash =
    getAssetHash?.("overlay.js") ?? readOverlayAssetManifest()["overlay.js"];
  return hash ? `${scriptUrl}?v=${encodeURIComponent(hash)}` : scriptUrl;
}

export function buildPairImportMapTag(getAssetHash?: AssetHashLookup): string {
  const imports: Record<string, string> = {};
  for (const [specifier, fileName] of VENDOR_IMPORT_ENTRIES) {
    imports[specifier] = resolveVendorAssetUrl(fileName, getAssetHash);
  }
  imports["@ryansaxe/pair-ui/mount"] ??= resolveVendorAssetUrl(
    "mount.js",
    getAssetHash,
  );
  return `<script type="importmap">${escapeJsonForScript({ imports })}</script>`;
}

export function buildTsxCompileErrorMarkup(message: string): string {
  const clean = message.replace(/^TSX compile error:\s*/i, "");
  return `<section class="pk-callout" data-tone="danger" data-tsx-error="1">
  <div class="pk-callout-title">TSX compile error</div>
  <pre class="pk-error-pre">${escapeHtml(clean)}</pre>
</section>`;
}

export function buildTsxRootMarkup(options?: {
  readonly pageId?: string;
  readonly data?: unknown;
  readonly dataUrl?: string;
}): string {
  const pageIdAttr = options?.pageId
    ? ` data-pair-page-id="${escapeHtml(options.pageId)}"`
    : "";
  const dataUrlAttr = options?.dataUrl
    ? ` data-url="${escapeHtml(options.dataUrl)}"`
    : "";
  const dataJson = escapeJsonForScript(options?.data ?? {});
  return `<div id="__pair_tsx_root__" data-tsx-page="1" data-tsx-loading="1" data-tsx-initial="1"${pageIdAttr}></div>
<script id="__pair_data__" type="application/json"${dataUrlAttr}>${dataJson}</script>
<script id="pair-revision-data" type="application/json"${dataUrlAttr}>${dataJson}</script>`;
}

const TSX_PRELOAD_VENDOR_FILES = [
  "react.js",
  "react-jsx-runtime.js",
  "react-dom-client.js",
  "kit.js",
  "mount.js",
] as const;

export function buildTsxModulePreloadTags(
  moduleUrl: string,
  getAssetHash?: AssetHashLookup,
): string {
  return [
    ...TSX_PRELOAD_VENDOR_FILES.map((file) =>
      resolveVendorAssetUrl(file, getAssetHash),
    ),
    moduleUrl,
  ]
    .filter(Boolean)
    .map((url) => `<link rel="modulepreload" href="${escapeHtml(url)}" />`)
    .join("\n");
}

export function buildTsxMountScript(
  moduleUrl: string,
  getAssetHash?: AssetHashLookup,
): string {
  const safeUrl = escapeJsonForScript(moduleUrl);
  const mountUrl = escapeJsonForScript(
    resolveVendorAssetUrl("mount.js", getAssetHash),
  );
  return `<script type="module">
  import { mountTsxModule } from ${mountUrl};
  const dataEl = document.getElementById("__pair_data__");
  const data = dataEl?.textContent ? JSON.parse(dataEl.textContent) : {};
  void mountTsxModule({
    rootEl: document.getElementById("__pair_tsx_root__"),
    moduleUrl: ${safeUrl},
    data,
    retry: false,
    storeGlobalRoot: true,
    settleMs: 250,
  });
</script>`;
}
