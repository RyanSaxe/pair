/**
 * HTML shell, import-map emitter, and compile-error document builder for
 * compiled TSX artifacts.
 */
import { escapeHtml } from "@ryansaxe/pair-protocol/format";
import type { ArtifactMeta } from "@ryansaxe/pair-protocol/overlay-types";
import { formatInlineStyleTag } from "@ryansaxe/pair-protocol/user-theme";
import { SUBRESOURCE_RETRY_JS } from "../http-utils.ts";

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

export function safeJsonForScript(value: unknown): string {
  return JSON.stringify(value).replaceAll("<", "\\u003c");
}

export function buildTsxErrorHtml(
  title: string,
  message: string,
  getAssetHash?: (relPath: string) => string | undefined,
): string {
  const kitCssUrl = vendorAssetUrl("kit.css", getAssetHash);
  const cleanMessage = message.replace(/^TSX compile error:\s*/i, "");
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>${escapeHtml(title)}</title>
  <link rel="stylesheet" href="${kitCssUrl}" />
</head>
<body>
  <main class="pk-page">
    <section class="pk-callout" data-tone="danger">
      <div class="pk-callout-title">TSX compile error</div>
      <pre class="pk-error-pre">${escapeHtml(cleanMessage)}</pre>
    </section>
  </main>
</body>
</html>`;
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
  const importMapJson = safeJsonForScript(
    buildImportMap(options.vendorEntries, options.getAssetHash),
  );
  const dataJson = safeJsonForScript(options.data);
  const revisionDataTag = options.hasData
    ? `\n  <script id="pair-revision-data" type="application/json">${safeJsonForScript(options.rawData ?? options.data)}</script>`
    : "";
  const snapshotInputsTag =
    options.snapshotInputs === undefined
      ? ""
      : `\n  <script id="__pair_snapshot_inputs__" type="application/json">${safeJsonForScript(options.snapshotInputs)}</script>`;
  const safeModuleUrl = safeJsonForScript(options.moduleUrl);
  const safeMountUrl = safeJsonForScript(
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
  const themeAttrs = options.htmlThemeAttrs ? ` ${options.htmlThemeAttrs}` : "";
  const readOnlyAttr = options.readOnly ? ' data-pair-readonly="1"' : "";
  const overlayBlock = options.overlayHtml ? `\n  ${options.overlayHtml}` : "";

  return `<!doctype html>
<html lang="en"${themeAttrs}${readOnlyAttr}>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>${escapeHtml(options.meta.title)}</title>
  <script>${SUBRESOURCE_RETRY_JS}</script>
  <link rel="stylesheet" href="${kitCssUrl}" />${themeStyle}${tailwindStyle}
  <script type="importmap">${importMapJson}</script>${revisionDataTag}
</head>
<body>
  <div id="__pair_tsx_root__"></div>
  <script id="__pair_data__" type="application/json">${dataJson}</script>${snapshotInputsTag}
  <script type="module">
    import { mountTsxModule } from ${safeMountUrl};
    const dataEl = document.getElementById("__pair_data__");
    const data = dataEl?.textContent ? JSON.parse(dataEl.textContent) : {};
    await mountTsxModule({
      rootEl: document.getElementById("__pair_tsx_root__"),
      moduleUrl: ${safeModuleUrl},
      data,
      wrapInMain: true,
    });
  </script>${overlayBlock}
</body>
</html>`;
}
