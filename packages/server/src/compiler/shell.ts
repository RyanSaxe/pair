/**
 * HTML shell, import-map emitter, and compile-error document builder for
 * compiled TSX artifacts.
 */
import { escapeHtml } from "@pair/protocol/format";
import type { ArtifactMeta } from "@pair/protocol/overlay-types";
import { formatInlineStyleTag } from "@pair/protocol/user-theme";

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
  overlayHtml?: string;
}): string {
  const importMapJson = safeJsonForScript(
    buildImportMap(options.vendorEntries, options.getAssetHash),
  );
  const dataJson = safeJsonForScript(options.data);
  const revisionDataTag = options.hasData
    ? `\n  <script id="pair-revision-data" type="application/json">${safeJsonForScript(options.rawData ?? options.data)}</script>`
    : "";
  const safeModuleUrl = safeJsonForScript(options.moduleUrl);
  const kitCssUrl = vendorAssetUrl("kit.css", options.getAssetHash);
  const themeStyle = formatInlineStyleTag(
    options.userKitCss,
    "__pair_user_theme__",
  );
  const overlayBlock = options.overlayHtml ? `\n  ${options.overlayHtml}` : "";

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>${escapeHtml(options.meta.title)}</title>
  <link rel="stylesheet" href="${kitCssUrl}" />${themeStyle}
  <script type="importmap">${importMapJson}</script>${revisionDataTag}
</head>
<body>
  <div id="__pair_tsx_root__"></div>
  <script id="__pair_data__" type="application/json">${dataJson}</script>
  <script type="module">
    import { Component as ReactComponent, createElement } from "react";
    import { createRoot } from "react-dom/client";

    const rootEl = document.getElementById("__pair_tsx_root__");
    const dataEl = document.getElementById("__pair_data__");
    const data = dataEl?.textContent ? JSON.parse(dataEl.textContent) : {};

    function showRuntimeError(err) {
      if (!rootEl) return;
      const msg = err instanceof Error ? (err.stack || err.message) : String(err);
      const wrap = document.createElement("main");
      wrap.className = "pk-page";
      const box = document.createElement("section");
      box.className = "pk-callout";
      box.dataset.tone = "danger";
      const heading = document.createElement("div");
      heading.className = "pk-callout-title";
      heading.textContent = "Artifact runtime error";
      const pre = document.createElement("pre");
      pre.className = "pk-error-pre";
      pre.textContent = msg;
      box.append(heading, pre);
      wrap.append(box);
      rootEl.replaceChildren(wrap);
    }

    class ArtifactErrorBoundary extends ReactComponent {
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
            "main",
            { className: "pk-page" },
            createElement(
              "section",
              { className: "pk-callout", "data-tone": "danger" },
              createElement("div", { className: "pk-callout-title" }, "Artifact runtime error"),
              createElement("pre", { className: "pk-error-pre" }, msg),
            ),
          );
        }
        return this.props.children;
      }
    }

    try {
      const mod = await import(${safeModuleUrl});
      const ArtifactView = mod.default || mod.Artifact || mod.App;
      if (typeof ArtifactView !== "function") {
        throw new Error("TSX artifact must export a default React component.");
      }
      createRoot(rootEl).render(
        createElement(
          ArtifactErrorBoundary,
          null,
          createElement(ArtifactView, { data }),
        ),
      );
    } catch (err) {
      showRuntimeError(err);
    }
  </script>${overlayBlock}
</body>
</html>`;
}

export interface TsxPageFragmentOptions {
  readonly moduleUrl: string;
  readonly rootId?: string;
  readonly data?: Record<string, unknown>;
  readonly vendorEntries: ReadonlyArray<readonly [string, string]>;
  readonly getAssetHash?: (relPath: string) => string | undefined;
  readonly userKitCss?: string;
  readonly includeImportMap?: boolean;
}

export function buildTsxPageFragment(options: TsxPageFragmentOptions): string {
  const rootId = options.rootId ?? "__pair_tsx_root__";
  const dataId = `${rootId}__data`;
  const kitCssUrl = vendorAssetUrl("kit.css", options.getAssetHash);
  const themeStyle = formatInlineStyleTag(
    options.userKitCss,
    "__pair_user_theme__",
  );
  const importMapTag =
    options.includeImportMap === false
      ? ""
      : `<script type="importmap">${safeJsonForScript(
          buildImportMap(options.vendorEntries, options.getAssetHash),
        )}</script>\n`;
  const dataJson = safeJsonForScript(options.data ?? {});
  const safeModuleUrl = safeJsonForScript(options.moduleUrl);
  const safeRootId = safeJsonForScript(rootId);
  const safeDataId = safeJsonForScript(dataId);

  return `${importMapTag}<link rel="stylesheet" href="${kitCssUrl}" />${themeStyle}
<div id="${escapeHtml(rootId)}"></div>
<script id="${escapeHtml(dataId)}" type="application/json">${dataJson}</script>
<script type="module">
  import { createElement } from "react";
  import { createRoot } from "react-dom/client";
  const rootEl = document.getElementById(${safeRootId});
  const dataEl = document.getElementById(${safeDataId});
  const data = dataEl?.textContent ? JSON.parse(dataEl.textContent) : {};
  try {
    const mod = await import(${safeModuleUrl});
    const View = mod.default || mod.Artifact || mod.App;
    if (typeof View !== "function") {
      throw new Error("TSX page must export a default React component.");
    }
    if (rootEl) createRoot(rootEl).render(createElement(View, { data }));
  } catch (err) {
    if (rootEl) {
      const pre = document.createElement("pre");
      pre.className = "pk-error-pre";
      pre.textContent = err instanceof Error ? (err.stack || err.message) : String(err);
      rootEl.replaceChildren(pre);
    }
  }
</script>`;
}
