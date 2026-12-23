import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { escapeHtml } from "@ryansaxe/pair-protocol/format";
import { VENDOR_IMPORT_ENTRIES } from "@ryansaxe/pair-server";

export interface TsxMountOptions {
  readonly pageId?: string;
  readonly data?: unknown;
}

export interface RenderTsxExportOptions {
  readonly title: string;
  readonly source: string;
  readonly pageId: string;
  readonly data?: unknown;
}

type BundleTsxFn = (source: string) => string;

let cachedBundleTsx: BundleTsxFn | null | undefined;
let cachedExportKitCss: string | null | undefined;
let cachedVendorDistDir: string | null | undefined;

function safeJsonForScript(value: unknown): string {
  return JSON.stringify(value).replaceAll("<", "\\u003c");
}

function safeInlineScript(code: string): string {
  return code.replaceAll(/<\/(script)/gi, "<\\/$1");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function loadServerRequire(): NodeRequire | null {
  try {
    const localReq = createRequire(import.meta.url);
    return createRequire(localReq.resolve("@ryansaxe/pair-server"));
  } catch {
    return null;
  }
}

function resolveVendorDistDir(): string | null {
  if (cachedVendorDistDir !== undefined) return cachedVendorDistDir;
  try {
    const serverReq = loadServerRequire();
    if (!serverReq) return (cachedVendorDistDir = null);
    const vendorDir = path.dirname(
      serverReq.resolve("@ryansaxe/pair-ui/vendor"),
    );
    cachedVendorDistDir =
      [
        path.join(vendorDir, "vendor"),
        path.resolve(vendorDir, "..", "dist", "vendor"),
      ].find((dir) => existsSync(path.join(dir, "react.js"))) ?? null;
    return cachedVendorDistDir;
  } catch {
    return (cachedVendorDistDir = null);
  }
}

export function readExportKitCss(): string | null {
  if (cachedExportKitCss !== undefined) return cachedExportKitCss;
  try {
    const serverReq = loadServerRequire();
    const vendorMod: unknown = serverReq?.("@ryansaxe/pair-ui/vendor");
    const fn: unknown = isRecord(vendorMod)
      ? Reflect.get(vendorMod, "readUiVendorFile")
      : null;
    const raw: unknown =
      typeof fn === "function"
        ? Reflect.apply(fn, vendorMod, ["kit.css"])
        : null;
    cachedExportKitCss = Buffer.isBuffer(raw) ? raw.toString("utf8") : null;
  } catch {
    cachedExportKitCss = null;
  }
  return cachedExportKitCss;
}

function buildVendorAliasMap(vendorDir: string): Record<string, string> {
  const alias: Record<string, string> = {};
  for (const [specifier, fileName] of VENDOR_IMPORT_ENTRIES) {
    alias[specifier] = path.join(vendorDir, fileName);
  }
  return alias;
}

function extractBundledText(raw: unknown): string {
  const files: unknown = isRecord(raw) ? Reflect.get(raw, "outputFiles") : null;
  const first: unknown = Array.isArray(files) ? files[0] : null;
  const text: unknown = isRecord(first) ? Reflect.get(first, "text") : null;
  if (typeof text !== "string") {
    throw new Error("esbuild produced no output files.");
  }
  return text;
}

function getBundleTsx(): BundleTsxFn | null {
  if (cachedBundleTsx !== undefined) return cachedBundleTsx;
  try {
    const serverReq = loadServerRequire();
    const vendorDir = resolveVendorDistDir();
    const esbuildMod: unknown =
      serverReq && vendorDir ? serverReq("esbuild") : null;
    const buildSync: unknown = isRecord(esbuildMod)
      ? Reflect.get(esbuildMod, "buildSync")
      : null;
    if (!vendorDir || typeof buildSync !== "function") {
      return (cachedBundleTsx = null);
    }
    const alias = buildVendorAliasMap(vendorDir);
    cachedBundleTsx = (source: string): string => {
      const entrySource = [
        source,
        "",
        'export { createElement as __pairCreateElement } from "react";',
        'export { createRoot as __pairCreateRoot } from "react-dom/client";',
      ].join("\n");
      const raw: unknown = Reflect.apply(buildSync, esbuildMod, [
        {
          stdin: {
            contents: entrySource,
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
          alias,
        },
      ]);
      return extractBundledText(raw);
    };
    return cachedBundleTsx;
  } catch {
    return (cachedBundleTsx = null);
  }
}

function buildExportFallbackMarkup(title: string, reason: string): string {
  return `<section class="pk-callout" data-tone="warn">
  <div class="pk-callout-title">${escapeHtml(title)}</div>
  <p>This interactive page could not be prepared for offline export (${escapeHtml(reason)}).</p>
</section>`;
}

export function renderTsxPageForOfflineExport(
  options: RenderTsxExportOptions,
): string {
  const bundleTsx = getBundleTsx();
  if (!bundleTsx) {
    return buildExportFallbackMarkup(options.title, "TSX compiler unavailable");
  }
  try {
    const bundledIife = safeInlineScript(bundleTsx(options.source));
    const safeId = options.pageId.replaceAll(/[^a-zA-Z0-9_-]/g, "_");
    const rootId = `pair-export-tsx-${safeId}`;
    const dataId = `pair-export-data-${safeId}`;
    const dataJson = safeJsonForScript(
      options.data === undefined ? {} : options.data,
    );
    return `<div id="${escapeHtml(rootId)}" class="pair-export-tsx-root" data-pair-page-id="${escapeHtml(options.pageId)}" data-pair-readonly="1"></div>
<script id="${escapeHtml(dataId)}" type="application/json">${dataJson}</script>
<script>(function(){
${bundledIife}
const __rootEl = document.getElementById(${safeJsonForScript(rootId)});
const __dataEl = document.getElementById(${safeJsonForScript(dataId)});
try {
  const __data = __dataEl && __dataEl.textContent ? JSON.parse(__dataEl.textContent) : {};
  const __mod = typeof __pairExportMod === "object" && __pairExportMod ? __pairExportMod : {};
  const __View = __mod.default || __mod.Artifact || __mod.App;
  if (__rootEl && typeof __View === "function" && typeof __mod.__pairCreateRoot === "function" && typeof __mod.__pairCreateElement === "function") {
    __mod.__pairCreateRoot(__rootEl).render(__mod.__pairCreateElement(__View, { data: __data }));
  }
} catch (err) {
  if (__rootEl) {
    const pre = document.createElement("pre");
    pre.className = "pk-error-pre";
    pre.textContent = err instanceof Error ? err.message : String(err);
    __rootEl.replaceChildren(pre);
  }
}
})();</script>`;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return buildExportFallbackMarkup(options.title, msg);
  }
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

export function buildPairImportMapTag(): string {
  const imports: Record<string, string> = {};
  for (const [specifier, fileName] of VENDOR_IMPORT_ENTRIES) {
    imports[specifier] = `/__pair/vendor/${fileName}`;
  }
  imports["@ryansaxe/pair-ui/mount"] ??= "/__pair/vendor/mount.js";
  return `<script type="importmap">${safeJsonForScript({ imports })}</script>`;
}

export function buildTsxCompileErrorMarkup(message: string): string {
  const clean = message.replace(/^TSX compile error:\s*/i, "");
  return `<section class="pk-callout" data-tone="danger" data-tsx-error="1">
  <div class="pk-callout-title">TSX compile error</div>
  <pre class="pk-error-pre">${escapeHtml(clean)}</pre>
</section>`;
}

export function buildTsxMountMarkup(
  moduleUrl: string,
  options?: TsxMountOptions,
): string {
  const safeUrl = safeJsonForScript(moduleUrl);
  const pageIdAttr = options?.pageId
    ? ` data-pair-page-id="${escapeHtml(options.pageId)}"`
    : "";
  const dataJson = safeJsonForScript(
    options?.data === undefined ? {} : options.data,
  );
  return `<div id="__pair_tsx_root__" data-tsx-page="1"${pageIdAttr}></div>
<script id="__pair_data__" type="application/json">${dataJson}</script>
<script type="module">
  import { mountTsxModule } from "/__pair/vendor/mount.js";
  const dataEl = document.getElementById("__pair_data__");
  const data = dataEl?.textContent ? JSON.parse(dataEl.textContent) : {};
  await mountTsxModule({
    rootEl: document.getElementById("__pair_tsx_root__"),
    moduleUrl: ${safeUrl},
    data,
    retry: false,
    storeGlobalRoot: true,
  });
</script>`;
}
