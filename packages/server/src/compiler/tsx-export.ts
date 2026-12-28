/**
 * Offline self-contained TSX bundler for standalone HTML export.
 * Bundles a TSX page together with React and @ryansaxe/pair-ui vendor files
 * into an inline IIFE so exported HTML runs offline with zero network calls.
 */
import { createRequire } from "node:module";
import path from "node:path";
import { escapeHtml } from "@ryansaxe/pair-protocol/format";
import { readUiVendorFile } from "@ryansaxe/pair-ui/vendor";
import { escapeJsonForScript } from "../http-utils.ts";
import { VENDOR_IMPORT_ENTRIES } from "./tsx-ui-manifest.ts";

const requireFromHere = createRequire(import.meta.url);

export function readUiKitCss(): string {
  return readUiVendorFile("kit.css")?.toString("utf8") ?? "";
}

export interface BundleTsxOfflineOptions {
  readonly id: string;
  readonly title: string;
  readonly source: string;
  readonly data?: unknown;
}

function bundleTsxSync(source: string): string {
  const esbuild: typeof import("esbuild") = requireFromHere("esbuild");
  const vendorDir = path.resolve(
    path.dirname(requireFromHere.resolve("@ryansaxe/pair-ui/vendor")),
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

/** Bundles one TSX view with React and the UI kit into inline HTML markup that runs offline. */
export function bundleTsxForOfflineExport(
  options: BundleTsxOfflineOptions,
): string {
  let bundle: string;
  try {
    bundle = bundleTsxSync(options.source);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return `<section class="pk-callout" data-tone="warn">
  <div class="pk-callout-title">${escapeHtml(options.title)}</div>
  <p>This interactive page could not be prepared for offline export (${escapeHtml(reason)}).</p>
</section>`;
  }
  const rootId = `pair-export-tsx-${options.id.replaceAll(/[^a-zA-Z0-9_-]/g, "_")}`;
  return `<div id="${rootId}" class="pair-export-tsx-root" data-pair-page-id="${escapeHtml(options.id)}" data-pair-readonly="1"></div>
<script>(function(){
${bundle}
const root = document.getElementById("${rootId}");
try {
  const mod = __pairExportMod;
  const View = mod.default || mod.Artifact || mod.App;
  if (typeof View === "function") {
    mod.__pairCreateRoot(root).render(mod.__pairCreateElement(View, { data: ${escapeJsonForScript(options.data ?? {})} }));
  }
} catch (err) {
  const pre = document.createElement("pre");
  pre.className = "pk-error-pre";
  pre.textContent = err instanceof Error ? err.message : String(err);
  root.replaceChildren(pre);
}
})();</script>`;
}
