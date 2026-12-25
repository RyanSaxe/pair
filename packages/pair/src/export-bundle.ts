import { createRequire } from "node:module";
import path from "node:path";
import { escapeHtml } from "@ryansaxe/pair-protocol/format";
import {
  VENDOR_IMPORT_ENTRIES,
  escapeJsonForScript,
} from "@ryansaxe/pair-server";

export interface TsxExportPage {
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
export function readExportKitCss(): string {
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
export function renderTsxPageForExport(page: TsxExportPage): string {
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
