/**
 * HTML shell, import-map emitter, and compile-error document builder for
 * compiled TSX artifacts.
 */
import { escapeHtml } from "@ryansaxe/pair-protocol/format";
import type { ArtifactMeta } from "@ryansaxe/pair-protocol/overlay-types";
import { formatInlineStyleTag } from "@ryansaxe/pair-protocol/user-theme";
import {
  SUBRESOURCE_RETRY_JS,
  escapeJsonForScript,
  renderHtmlDocument,
} from "../http-utils.ts";

export function vendorAssetUrl(
  fileName: string,
  getAssetHash?: (relPath: string) => string | undefined,
): string {
  const hash = getAssetHash?.(`vendor/${fileName}`);
  return hash
    ? `/__pair/vendor/${fileName}?v=${encodeURIComponent(hash)}`
    : `/__pair/vendor/${fileName}`;
}

export function buildImportMap(
  vendorEntries: ReadonlyArray<readonly [string, string]>,
  getAssetHash?: (relPath: string) => string | undefined,
): { imports: Record<string, string> } {
  const imports: Record<string, string> = {};
  for (const [specifier, fileName] of vendorEntries) {
    imports[specifier] = vendorAssetUrl(fileName, getAssetHash);
  }
  imports["@ryansaxe/pair-ui/mount"] ??= vendorAssetUrl(
    "mount.js",
    getAssetHash,
  );
  return { imports };
}

export function buildTsxErrorHtml(
  title: string,
  message: string,
  getAssetHash?: (relPath: string) => string | undefined,
): string {
  const kitCssUrl = vendorAssetUrl("kit.css", getAssetHash);
  const cleanMessage = message.replace(/^TSX compile error:\s*/i, "");
  return renderHtmlDocument({
    viewport: "width=device-width, initial-scale=1, viewport-fit=cover",
    title,
    head: [`<link rel="stylesheet" href="${kitCssUrl}" />`],
    body: [
      `<main class="pk-page">
    <section class="pk-callout" data-tone="danger">
      <div class="pk-callout-title">TSX compile error</div>
      <pre class="pk-error-pre">${escapeHtml(cleanMessage)}</pre>
    </section>
  </main>`,
    ],
  });
}

export function buildTsxShellHtml(options: {
  meta: ArtifactMeta;
  data: Record<string, unknown>;
  hasData?: boolean;
  rawData?: unknown;
  moduleUrl: string;
  vendorEntries: ReadonlyArray<readonly [string, string]>;
  getAssetHash?: (relPath: string) => string | undefined;
  userKitCss?: string;
  tailwindCss?: string;
  htmlThemeAttrs?: string;
  overlayHtml?: string;
  readOnly?: boolean;
  snapshotInputs?: Record<string, unknown>;
}): string {
  const importMapJson = escapeJsonForScript(
    buildImportMap(options.vendorEntries, options.getAssetHash),
  );
  const dataJson = escapeJsonForScript(options.data);
  const revisionDataTag = options.hasData
    ? `<script id="pair-revision-data" type="application/json">${escapeJsonForScript(options.rawData ?? options.data)}</script>`
    : undefined;
  const snapshotInputsTag =
    options.snapshotInputs === undefined
      ? undefined
      : `<script id="__pair_snapshot_inputs__" type="application/json">${escapeJsonForScript(options.snapshotInputs)}</script>`;
  const safeModuleUrl = escapeJsonForScript(options.moduleUrl);
  const safeMountUrl = escapeJsonForScript(
    vendorAssetUrl("mount.js", options.getAssetHash),
  );
  const kitCssUrl = vendorAssetUrl("kit.css", options.getAssetHash);
  const themeStyle = formatInlineStyleTag(
    options.userKitCss,
    "__pair_user_theme__",
  );
  const tailwindStyle = formatInlineStyleTag(
    options.tailwindCss,
    "__pair_tw__",
  );
  const htmlAttrs = [
    options.htmlThemeAttrs?.trim(),
    options.readOnly ? 'data-pair-readonly="1"' : undefined,
  ]
    .filter(Boolean)
    .join(" ");

  return renderHtmlDocument({
    htmlAttrs,
    viewport: "width=device-width, initial-scale=1, viewport-fit=cover",
    title: options.meta.title,
    head: [
      `<script>${SUBRESOURCE_RETRY_JS}</script>`,
      `<link rel="stylesheet" href="${kitCssUrl}" />${themeStyle}${tailwindStyle}`,
      `<script type="importmap">${importMapJson}</script>`,
      revisionDataTag,
    ],
    body: [
      `<div id="__pair_tsx_root__"></div>`,
      `<script id="__pair_data__" type="application/json">${dataJson}</script>`,
      snapshotInputsTag,
      `<script type="module">
    import { mountTsxModule } from ${safeMountUrl};
    const dataEl = document.getElementById("__pair_data__");
    const data = dataEl?.textContent ? JSON.parse(dataEl.textContent) : {};
    await mountTsxModule({
      rootEl: document.getElementById("__pair_tsx_root__"),
      moduleUrl: ${safeModuleUrl},
      data,
      wrapInMain: true,
    });
  </script>`,
      options.overlayHtml,
    ],
  });
}
