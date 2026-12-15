import { createRequire } from "node:module";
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

type TransformTsxFn = (source: string) => string;
type ReadVendorFileFn = (relPath: string) => Buffer | null;

let cachedTransformTsx: TransformTsxFn | null | undefined;
let cachedExportKitCss: string | null | undefined;
let cachedOfflineImportMap: string | null | undefined;

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function safeJsonForScript(value: unknown): string {
  return JSON.stringify(value).replaceAll("<", "\\u003c");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getCallable(
  obj: unknown,
  key: string,
): ((...args: unknown[]) => unknown) | null {
  if (!isRecord(obj)) return null;
  const candidate: unknown = Reflect.get(obj, key);
  if (typeof candidate !== "function") return null;
  return (...args: unknown[]): unknown => Reflect.apply(candidate, obj, args);
}

function loadServerRequire(): NodeRequire | null {
  try {
    const localReq = createRequire(import.meta.url);
    const serverEntry = localReq.resolve("@ryansaxe/pair-server");
    return createRequire(serverEntry);
  } catch {
    return null;
  }
}

function loadReadVendorFile(): ReadVendorFileFn | null {
  try {
    const serverReq = loadServerRequire();
    if (!serverReq) return null;
    const vendorMod: unknown = serverReq("@ryansaxe/pair-ui/vendor");
    const fn = getCallable(vendorMod, "readUiVendorFile");
    if (!fn) return null;
    return (relPath: string): Buffer | null => {
      const raw = fn(relPath);
      return Buffer.isBuffer(raw) ? raw : null;
    };
  } catch {
    return null;
  }
}

export function readExportKitCss(): string | null {
  if (cachedExportKitCss !== undefined) return cachedExportKitCss;
  const readVendor = loadReadVendorFile();
  const raw = readVendor ? readVendor("kit.css") : null;
  cachedExportKitCss = raw ? raw.toString("utf8") : null;
  return cachedExportKitCss;
}

export function buildOfflineExportImportMap(): string | null {
  if (cachedOfflineImportMap !== undefined) return cachedOfflineImportMap;
  const readVendor = loadReadVendorFile();
  if (!readVendor) {
    cachedOfflineImportMap = null;
    return null;
  }
  const fileDataUris = new Map<string, string>();
  const imports: Record<string, string> = {};
  for (const [specifier, fileName] of VENDOR_IMPORT_ENTRIES) {
    let uri = fileDataUris.get(fileName);
    if (!uri) {
      const buf = readVendor(fileName);
      if (!buf) {
        cachedOfflineImportMap = null;
        return null;
      }
      uri = `data:text/javascript;base64,${buf.toString("base64")}`;
      fileDataUris.set(fileName, uri);
    }
    imports[specifier] = uri;
  }
  cachedOfflineImportMap = `<script type="importmap">${safeJsonForScript({ imports })}</script>`;
  return cachedOfflineImportMap;
}

function getTransformTsx(): TransformTsxFn | null {
  if (cachedTransformTsx !== undefined) return cachedTransformTsx;
  try {
    const serverReq = loadServerRequire();
    if (!serverReq) {
      cachedTransformTsx = null;
      return null;
    }
    const esbuildMod: unknown = serverReq("esbuild");
    const transformSync = getCallable(esbuildMod, "transformSync");
    if (!transformSync) {
      cachedTransformTsx = null;
      return null;
    }
    cachedTransformTsx = (source: string): string => {
      const raw = transformSync(source, {
        loader: "tsx",
        format: "esm",
        jsx: "automatic",
        target: "es2022",
      });
      if (!isRecord(raw) || typeof Reflect.get(raw, "code") !== "string") {
        throw new Error("Invalid esbuild transform output.");
      }
      return String(Reflect.get(raw, "code"));
    };
    return cachedTransformTsx;
  } catch {
    cachedTransformTsx = null;
    return null;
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
  const transformTsx = getTransformTsx();
  if (!transformTsx) {
    return buildExportFallbackMarkup(options.title, "TSX compiler unavailable");
  }
  try {
    const compiledEsm = transformTsx(options.source);
    const moduleUri = `data:text/javascript;base64,${Buffer.from(compiledEsm, "utf8").toString("base64")}`;
    const safeId = options.pageId.replaceAll(/[^a-zA-Z0-9_-]/g, "_");
    const rootId = `pair-export-tsx-${safeId}`;
    const dataId = `pair-export-data-${safeId}`;
    const dataJson = safeJsonForScript(
      options.data === undefined ? {} : options.data,
    );
    return `<div id="${escapeHtml(rootId)}" class="pair-export-tsx-root" data-pair-page-id="${escapeHtml(options.pageId)}" data-pair-readonly="1"></div>
<script id="${escapeHtml(dataId)}" type="application/json">${dataJson}</script>
<script type="module">
  import { createElement } from "react";
  import { createRoot } from "react-dom/client";
  import * as Mod from ${safeJsonForScript(moduleUri)};
  const rootEl = document.getElementById(${safeJsonForScript(rootId)});
  const dataEl = document.getElementById(${safeJsonForScript(dataId)});
  const data = dataEl?.textContent ? JSON.parse(dataEl.textContent) : {};
  const View = Mod.default || Mod.Artifact || Mod.App;
  if (rootEl && typeof View === "function") {
    createRoot(rootEl).render(createElement(View, { data }));
  }
</script>`;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return buildExportFallbackMarkup(options.title, msg);
  }
}

export const EXPORT_DOC_CSS = `
@layer base {
*, *::before, *::after { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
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
  import { Component as ReactComponent, createElement } from "react";
  import { createRoot } from "react-dom/client";

  const rootEl = document.getElementById("__pair_tsx_root__");
  const dataEl = document.getElementById("__pair_data__");
  const data = dataEl?.textContent ? JSON.parse(dataEl.textContent) : {};

  function showError(err) {
    if (!rootEl) return;
    const msg = err instanceof Error ? (err.stack || err.message) : String(err);
    const box = document.createElement("section");
    box.className = "pk-callout";
    box.dataset.tone = "danger";
    const title = document.createElement("div");
    title.className = "pk-callout-title";
    title.textContent = "Page runtime error";
    const pre = document.createElement("pre");
    pre.className = "pk-error-pre";
    pre.textContent = msg;
    box.append(title, pre);
    rootEl.replaceChildren(box);
  }

  class PageErrorBoundary extends ReactComponent {
    constructor(props) {
      super(props);
      this.state = { error: null };
    }
    static getDerivedStateFromError(error) {
      return { error };
    }
    render() {
      if (this.state.error) {
        const msg = this.state.error instanceof Error
          ? (this.state.error.stack || this.state.error.message)
          : String(this.state.error);
        return createElement(
          "section",
          { className: "pk-callout", "data-tone": "danger" },
          createElement("div", { className: "pk-callout-title" }, "Page runtime error"),
          createElement("pre", { className: "pk-error-pre" }, msg),
        );
      }
      return this.props.children;
    }
  }

  try {
    const mod = await import(${safeUrl});
    const View = mod.default || mod.Artifact || mod.App;
    if (typeof View !== "function") {
      throw new Error("TSX page must export a default React component.");
    }
    const root = createRoot(rootEl);
    window.__PAIR_TSX_ROOT__ = root;
    root.render(
      createElement(PageErrorBoundary, null, createElement(View, { data })),
    );
  } catch (err) {
    showError(err);
  }
</script>`;
}
