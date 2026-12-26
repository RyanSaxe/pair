import { createRequire } from "node:module";
import path from "node:path";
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
  escapeJsonForScript,
} from "@ryansaxe/pair-server";
import type { PlanBundleResult } from "./session-helpers.ts";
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

function renderUrlMarkup(content: string): string {
  const href = content.trim();
  try {
    const parsed = new URL(href);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return `<p><a href="${escapeHtml(parsed.toString())}" rel="noopener noreferrer">${escapeHtml(parsed.toString())}</a></p>`;
    }
  } catch {
    // Fall through to escaped text for non-URL content.
  }
  return `<p>${escapeHtml(href)}</p>`;
}

function renderExportPage(page: PairPage, showLabel: boolean): string {
  const { title, content, data } = page;
  const id = escapeHtml(page.id);
  const label = showLabel
    ? `<div class="pair-export-page-label">${escapeHtml(title)}</div>`
    : "";
  let body: string;
  if (page.kind === "tsx") {
    body = renderTsxPageForExport({
      id: page.id,
      title,
      source: content,
      data,
    });
  } else if (page.kind === "url") {
    body = renderUrlMarkup(content);
  } else {
    body = content;
  }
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
    let body: string;
    if (kind === "tsx") {
      body = `<pre style="overflow-x:auto;padding:12px;border-radius:8px;background:var(--raise)"><code>${escapeHtml(content)}</code></pre>`;
    } else if (kind === "url") {
      body = renderUrlMarkup(content);
    } else {
      body = content;
    }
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

export type AssetHashLookup = (relPath: string) => string | undefined;

export interface TsxMountOptions {
  readonly pageId?: string;
  readonly data?: unknown;
  readonly dataUrl?: string;
  readonly getAssetHash?: AssetHashLookup;
}

let cachedAssetManifest: Readonly<Record<string, string>> | null = null;

function parseManifestMap(raw: unknown): Record<string, string> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "string" && value.length > 0) out[key] = value;
  }
  return out;
}

function readOverlayAssetManifest(): Readonly<Record<string, string>> {
  if (cachedAssetManifest) return cachedAssetManifest;
  try {
    const overlay: {
      readonly readOverlayDistFile?: (relPath: string) => Buffer | null;
      readonly getOverlayAssetManifest?: () => Readonly<Record<string, string>>;
    } = serverRequire("@ryansaxe/pair-overlay");
    if (typeof overlay.getOverlayAssetManifest === "function") {
      const manifest = overlay.getOverlayAssetManifest();
      if (Object.keys(manifest).length > 0) cachedAssetManifest = manifest;
      return manifest;
    }
    const raw = overlay.readOverlayDistFile?.("manifest.json");
    if (!raw) return {};
    const out = parseManifestMap(JSON.parse(raw.toString("utf8")));
    if (Object.keys(out).length > 0) cachedAssetManifest = out;
    return out;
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

export function buildTsxRootMarkup(options?: TsxMountOptions): string {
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
  const urls = [
    ...TSX_PRELOAD_VENDOR_FILES.map((file) =>
      resolveVendorAssetUrl(file, getAssetHash),
    ),
    moduleUrl,
  ];
  return urls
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

export function buildTsxMountMarkup(
  moduleUrl: string,
  options?: TsxMountOptions,
): string {
  return `${buildTsxRootMarkup(options)}\n${buildTsxMountScript(moduleUrl, options?.getAssetHash)}`;
}

interface TsxExportPage {
  readonly id: string;
  readonly title: string;
  readonly source: string;
  readonly data?: unknown;
}

// esbuild and the UI kit are pair-server's dependencies, not pair's, so both
// resolve from there.
const serverRequire = createRequire(
  createRequire(import.meta.url).resolve("@ryansaxe/pair-server"),
);

/** The UI kit stylesheet, inlined so an exported page needs no network. */
function readExportKitCss(): string {
  const vendor: typeof import("@ryansaxe/pair-ui/vendor") = serverRequire(
    "@ryansaxe/pair-ui/vendor",
  );
  return vendor.readUiVendorFile("kit.css")?.toString("utf8") ?? "";
}

function bundlePage(source: string): string {
  const esbuild: typeof import("esbuild") = serverRequire("esbuild");
  const vendorDir = path.resolve(
    path.dirname(serverRequire.resolve("@ryansaxe/pair-ui/vendor")),
    "vendor",
  );
  const { outputFiles } = esbuild.buildSync({
    stdin: {
      contents: `${source}
export { createElement as __pairCreateElement } from "react";
export { createRoot as __pairCreateRoot } from "react-dom/client";`,
      loader: "tsx",
      resolveDir: vendorDir,
      sourcefile: "page.tsx",
    },
    bundle: true,
    write: false,
    format: "iife",
    globalName: "__pairExportMod",
    platform: "browser",
    jsx: "automatic",
    target: "es2022",
    minify: true,
    logLevel: "silent",
    define: { "process.env.NODE_ENV": '"production"' },
    alias: Object.fromEntries(
      VENDOR_IMPORT_ENTRIES.map(([specifier, file]) => [
        specifier,
        path.join(vendorDir, file),
      ]),
    ),
  });
  return (outputFiles[0]?.text ?? "").replaceAll(/<\/(script)/gi, "<\\/$1");
}

/** Bundles one TSX page with React and the kit so it runs from a saved file. */
function renderTsxPageForExport(page: TsxExportPage): string {
  let bundle: string;
  try {
    bundle = bundlePage(page.source);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return `<section class="pk-callout" data-tone="warn">
  <div class="pk-callout-title">${escapeHtml(page.title)}</div>
  <p>This interactive page could not be prepared for offline export (${escapeHtml(reason)}).</p>
</section>`;
  }
  const rootId = `pair-export-tsx-${page.id.replaceAll(/[^a-zA-Z0-9_-]/g, "_")}`;
  return `<div id="${rootId}" class="pair-export-tsx-root" data-pair-page-id="${escapeHtml(page.id)}" data-pair-readonly="1"></div>
<script>(function(){
${bundle}
const root = document.getElementById("${rootId}");
try {
  const mod = __pairExportMod;
  const View = mod.default || mod.Artifact || mod.App;
  if (typeof View === "function") {
    mod.__pairCreateRoot(root).render(mod.__pairCreateElement(View, { data: ${escapeJsonForScript(page.data ?? {})} }));
  }
} catch (err) {
  const pre = document.createElement("pre");
  pre.className = "pk-error-pre";
  pre.textContent = err instanceof Error ? err.message : String(err);
  root.replaceChildren(pre);
}
})();</script>`;
}
