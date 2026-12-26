/**
 * Renders borderless, theme-synced, auto-sizing HTML documents for rich agent
 * thread replies (`tsx` using the full @/ui + @/components/<name> compiler
 * pipeline and arbitrary `html` with custom CSS, SVG, or scripts).
 */
import {
  ThemeConfigSchema,
  escapeInlineStyleCss,
} from "@ryansaxe/pair-protocol";
import { escapeHtml } from "@ryansaxe/pair-protocol/format";
import type { ArtifactMeta } from "@ryansaxe/pair-protocol/overlay-types";
import { formatInlineStyleTag } from "@ryansaxe/pair-protocol/user-theme";
import { formatPageThemeCss } from "../html.ts";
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

const TSX_SHELL_LOADING_STYLE = `<style id="__pair_tsx_loading__">
#__pair_tsx_root__[data-tsx-loading="1"]{min-height:48vh;display:grid;place-items:center}
#__pair_tsx_root__[data-tsx-loading="1"]::after{content:"";width:22px;height:22px;border-radius:999px;border:2px solid color-mix(in srgb,var(--fg,currentColor) 16%,transparent);border-top-color:var(--accent,currentColor);opacity:0;animation:__pair_tsx_reveal 180ms ease-out 120ms forwards,__pair_tsx_spin 0.8s linear 120ms infinite}
#__pair_tsx_root__[data-tsx-loaded="1"]{animation:__pair_tsx_in 160ms ease-out both}
@keyframes __pair_tsx_reveal{from{opacity:0}to{opacity:1}}
@keyframes __pair_tsx_spin{to{transform:rotate(360deg)}}
@keyframes __pair_tsx_in{from{opacity:0}to{opacity:1}}
@media (prefers-reduced-motion:reduce){#__pair_tsx_root__[data-tsx-loading="1"]::after,#__pair_tsx_root__[data-tsx-loaded="1"]{animation:none;opacity:1}}
</style>`;

const OVERLAY_SCRIPT_SRC_RE =
  /<script\b[^>]*\bsrc="([^"]+)"[^>]*\bdata-pair-overlay="1"/i;

function resolveOverlayPreloadUrl(
  overlayScriptUrl: string | undefined,
  overlayHtml: string | undefined,
): string | undefined {
  if (overlayScriptUrl) return overlayScriptUrl;
  if (!overlayHtml) return undefined;
  return OVERLAY_SCRIPT_SRC_RE.exec(overlayHtml)?.[1];
}

export function buildTsxShellHtml(options: {
  meta: ArtifactMeta;
  data: Record<string, unknown>;
  hasData?: boolean;
  rawData?: unknown;
  dataUrl?: string;
  moduleUrl: string;
  vendorEntries: ReadonlyArray<readonly [string, string]>;
  getAssetHash?: (relPath: string) => string | undefined;
  userKitCss?: string;
  tailwindCss?: string;
  htmlThemeAttrs?: string;
  overlayHtml?: string;
  overlayScriptUrl?: string;
  readOnly?: boolean;
  snapshotInputs?: Record<string, unknown>;
}): string {
  const importMapJson = escapeJsonForScript(
    buildImportMap(options.vendorEntries, options.getAssetHash),
  );
  const dataJson = escapeJsonForScript(options.data);
  const dataUrlAttr = options.dataUrl
    ? ` data-url="${escapeHtml(options.dataUrl)}"`
    : "";
  const revisionDataTag =
    options.hasData || options.dataUrl
      ? `<script id="pair-revision-data" type="application/json"${dataUrlAttr}>${escapeJsonForScript(options.hasData ? (options.rawData ?? options.data) : {})}</script>`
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

  const overlayPreloadUrl = resolveOverlayPreloadUrl(
    options.overlayScriptUrl,
    options.overlayHtml,
  );
  const overlayPreloadTag = overlayPreloadUrl
    ? `<link rel="modulepreload" href="${escapeHtml(overlayPreloadUrl)}" />`
    : undefined;

  return renderHtmlDocument({
    htmlAttrs,
    viewport: "width=device-width, initial-scale=1, viewport-fit=cover",
    title: options.meta.title,
    head: [
      `<script>${SUBRESOURCE_RETRY_JS}</script>`,
      `<link rel="stylesheet" href="${kitCssUrl}" />${themeStyle}${tailwindStyle}${TSX_SHELL_LOADING_STYLE}`,
      overlayPreloadTag,
      `<script type="importmap">${importMapJson}</script>`,
      revisionDataTag,
    ],
    body: [
      `<div id="__pair_tsx_root__" data-tsx-loading="1"></div>`,
      `<script id="__pair_data__" type="application/json">${dataJson}</script>`,
      snapshotInputsTag,
      options.overlayHtml,
      `<script type="module">
    import { mountTsxModule } from ${safeMountUrl};
    const rootEl = document.getElementById("__pair_tsx_root__");
    const dataEl = document.getElementById("__pair_data__");
    const data = dataEl?.textContent ? JSON.parse(dataEl.textContent) : {};
    const markLoaded = () => {
      if (!rootEl) return;
      delete rootEl.dataset.tsxLoading;
      rootEl.dataset.tsxLoaded = "1";
    };
    await mountTsxModule({
      rootEl,
      moduleUrl: ${safeModuleUrl},
      data,
      wrapInMain: true,
      onCommitted: markLoaded,
    });
  </script>`,
    ],
  });
}

export type ReplyTheme = "light" | "dark";

const DEFAULT_REPLY_THEME_CSS = formatPageThemeCss(ThemeConfigSchema.parse({}));

function formatReplyTokensTag(userKitCss?: string): string {
  const css = userKitCss?.trim() ? userKitCss : DEFAULT_REPLY_THEME_CSS;
  return `<style data-pair-reply-tokens="1">${escapeInlineStyleCss(css)}</style>`;
}

const REPLY_BASE_STYLE = `
  :root {
    --reply-bg-soft: color-mix(in srgb, var(--foreground) 6%, transparent);
    --reply-page: var(--page);
  }
  *, *::before, *::after { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: transparent !important;
    color: var(--foreground);
    font-family: var(--sans);
    font-size: 13px;
    line-height: 1.5;
    overflow: hidden;
    touch-action: pan-y;
    -webkit-font-smoothing: antialiased;
  }
  #__pair_reply_root__ {
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
    width: 100%;
    touch-action: pan-y;
  }
  #__pair_reply_root__ .pk-page {
    max-width: none;
    margin: 0;
    padding: 0;
  }
  #__pair_reply_root__ p { margin: 0; }
  #__pair_reply_root__ h3, #__pair_reply_root__ h4 {
    margin: 4px 0 0;
    font-size: 13px;
    font-weight: 600;
  }
  #__pair_reply_root__ pre {
    margin: 0;
    padding: 8px 10px;
    border-radius: 8px;
    background: var(--reply-page);
    border: 1px solid var(--border);
    font: 12px/1.45 ui-monospace, "SF Mono", "JetBrains Mono", Menlo, monospace;
    overflow-x: auto;
    -webkit-overflow-scrolling: touch;
    touch-action: pan-x pan-y;
  }
  #__pair_reply_root__ pre code {
    padding: 0;
    background: none;
  }
  #__pair_reply_root__ .pair-reply-table-wrap,
  #__pair_reply_root__ .pk-table-wrap {
    display: block;
    max-width: 100%;
    overflow-x: auto;
    -webkit-overflow-scrolling: touch;
    touch-action: pan-x pan-y;
    border: 1px solid var(--border);
    border-radius: 10px;
  }
  #__pair_reply_root__ table {
    display: block;
    width: max-content;
    min-width: 100%;
    max-width: 100%;
    overflow-x: auto;
    -webkit-overflow-scrolling: touch;
    touch-action: pan-x pan-y;
    border-collapse: collapse;
    font-size: 12px;
    line-height: 1.4;
    border: 1px solid var(--border);
    border-radius: 10px;
  }
  #__pair_reply_root__ .pair-reply-table-wrap > table,
  #__pair_reply_root__ .pk-table-wrap > table {
    display: table;
    max-width: none;
    overflow-x: visible;
    border: 0;
    border-radius: 0;
  }
  #__pair_reply_root__ th, #__pair_reply_root__ td {
    padding: 7px 10px;
    text-align: left;
    border-bottom: 1px solid var(--border);
    vertical-align: top;
  }
  #__pair_reply_root__ th {
    font-weight: 600;
    font-size: 11.5px;
    color: var(--muted-foreground);
    background: var(--reply-bg-soft);
    white-space: nowrap;
  }
  #__pair_reply_root__ tr:last-child td { border-bottom: 0; }
  #__pair_reply_root__ details {
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 6px 10px;
    background: var(--reply-page);
  }
  #__pair_reply_root__ details summary {
    cursor: pointer;
    font-size: 12px;
    font-weight: 500;
    color: var(--muted-foreground);
    user-select: none;
  }
  #__pair_reply_root__ details[open] summary {
    margin-bottom: 6px;
    color: var(--foreground);
  }
  #__pair_reply_root__ a[href] {
    color: var(--primary);
    text-decoration: underline;
    text-underline-offset: 2px;
  }
  #__pair_reply_root__ img, #__pair_reply_root__ svg, #__pair_reply_root__ video {
    max-width: 100%;
    height: auto;
  }
  #__pair_reply_root__ img:not(a img):not(button img):not([data-no-zoom]) {
    cursor: zoom-in;
  }
`;

function buildResizeAndThemeScript(
  frameId: string,
  wrapTables = false,
): string {
  const safeFrameId = escapeJsonForScript(frameId);
  const wrapHelper = wrapTables
    ? `
    function wrapLooseTables() {
      if (!root) return;
      const tables = root.querySelectorAll("table");
      for (const tbl of tables) {
        if (tbl.closest(".pair-reply-table-wrap, .pk-table-wrap")) continue;
        if (tbl.parentElement && tbl.parentElement.closest("table")) continue;
        const wrap = document.createElement("div");
        wrap.className = "pair-reply-table-wrap";
        tbl.parentNode.insertBefore(wrap, tbl);
        wrap.appendChild(tbl);
      }
    }
    wrapLooseTables();`
    : "";
  return `<script>
  (function () {
    const frameId = ${safeFrameId};
    const root = document.getElementById("__pair_reply_root__") || document.body;
    const READER_WINDOW_MS = 600;
    let lastHeight = 0;
    let lastInteractionAt = 0;${wrapHelper}

    function markInteraction() {
      lastInteractionAt = Date.now();
    }

    function reportHeight(force, cause) {
      if (!root) return;
      const rectH = root.getBoundingClientRect().height;
      const scrollH = root.scrollHeight;
      const h = Math.ceil(Math.max(rectH, scrollH));
      if (h > 0 && (force === true || Math.abs(h - lastHeight) >= 1)) {
        lastHeight = h;
        const msg = { type: "pair-reply-height", frameId, height: h };
        if (
          cause === "reader" ||
          (lastInteractionAt > 0 && Date.now() - lastInteractionAt < READER_WINDOW_MS)
        ) {
          msg.cause = "reader";
        }
        window.parent.postMessage(msg, "*");
      }
    }

    let initialReported = false;
    function measureChange() {
      if (!initialReported) return;
      reportHeight(false);
    }
    function waitForImages(capMs) {
      if (!root) return Promise.resolve();
      const pending = [];
      for (const img of root.querySelectorAll("img")) {
        if (img.complete && img.naturalWidth > 0) continue;
        if (typeof img.decode === "function") {
          pending.push(img.decode().catch(function () {}));
        } else {
          pending.push(
            new Promise(function (resolve) {
              img.addEventListener("load", resolve, { once: true });
              img.addEventListener("error", resolve, { once: true });
            }),
          );
        }
      }
      if (pending.length === 0) return Promise.resolve();
      return Promise.race([
        Promise.all(pending),
        new Promise(function (resolve) {
          setTimeout(resolve, capMs);
        }),
      ]);
    }
    function revealInitial() {
      if (initialReported) return;
      initialReported = true;
      reportHeight(true);
    }

    function applyTheme(theme, themeCss) {
      if (theme === "light" || theme === "dark") {
        document.documentElement.dataset.theme = theme;
        document.documentElement.style.colorScheme = theme;
      }
      if (typeof themeCss === "string" && themeCss.trim()) {
        let styleEl = document.querySelector('style[data-pair-reply-tokens="1"]');
        if (!styleEl) {
          styleEl = document.createElement("style");
          styleEl.setAttribute("data-pair-reply-tokens", "1");
          document.head.appendChild(styleEl);
        }
        styleEl.textContent = themeCss;
      }
    }

    window.addEventListener("message", function (ev) {
      const data = ev.data;
      if (!data || typeof data !== "object") return;
      if (data.type === "pair-reply-theme") {
        applyTheme(data.theme, data.themeCss);
      } else if (data.type === "pair-reply-measure") {
        reportHeight(true);
      }
    });

    function primeVideoFirstFrame(video) {
      if (!(video instanceof HTMLVideoElement) || video.dataset.pairPrimed) return;
      video.dataset.pairPrimed = "1";
      video.playsInline = true;
      if (!video.getAttribute("preload") || video.preload === "none") {
        video.preload = "metadata";
      }
      if (!video.poster) {
        const addFrag = (el) => {
          const raw = el.getAttribute("src");
          if (raw && !raw.includes("#") && !raw.startsWith("data:") && !raw.startsWith("blob:")) {
            el.setAttribute("src", raw + "#t=0.001");
          }
        };
        addFrag(video);
        for (const srcEl of video.querySelectorAll("source[src]")) addFrag(srcEl);
        video.addEventListener("loadedmetadata", function () {
          if (video.paused && video.currentTime === 0 && video.duration > 0.01) {
            try { video.currentTime = 0.001; } catch {}
          }
          measureChange();
        }, { once: true });
      }
    }
    function primeAllVideos() {
      if (!root) return;
      for (const v of root.querySelectorAll("video")) primeVideoFirstFrame(v);
    }
    primeAllVideos();
    document.addEventListener("load", measureChange, true);
    document.addEventListener("loadedmetadata", measureChange, true);
    if (typeof ResizeObserver === "function" && root) {
      new ResizeObserver(measureChange).observe(root);
    }
    if (typeof MutationObserver === "function" && root) {
      new MutationObserver(function () {
        primeAllVideos();
        measureChange();
      }).observe(root, {
        childList: true,
        subtree: true,
        attributes: true,
      });
    }
    for (const evtName of ["pointerdown", "click", "input", "change"]) {
      document.addEventListener(evtName, markInteraction, true);
    }
    document.addEventListener(
      "keydown",
      function (ev) {
        if (ev.key !== "Escape") markInteraction();
      },
      true,
    );
    window.addEventListener("keydown", function (ev) {
      if (ev.key === "Escape" && !ev.defaultPrevented) {
        window.parent.postMessage({ type: "pair-reply-escape", frameId }, "*");
      }
    });
    document.addEventListener(
      "toggle",
      function () {
        markInteraction();
        reportHeight(false, "reader");
      },
      true,
    );
    document.addEventListener("click", function (ev) {
      if (ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
      const img = ev.target && ev.target.tagName === "IMG" ? ev.target : null;
      if (!img || !img.complete) return;
      if (img.closest('a, button, [role="button"], [data-no-zoom]')) return;
      const rect = img.getBoundingClientRect();
      if (Math.max(img.naturalWidth || 0, rect.width) < 180 || rect.width < 100) return;
      const src = img.currentSrc || img.src || "";
      if (!src) return;
      const fig = img.closest("figure");
      const capEl = fig ? fig.querySelector("figcaption") : null;
      const caption = (capEl && capEl.textContent ? capEl.textContent.trim() : "") || (img.getAttribute("title") || "").trim() || undefined;
      window.parent.postMessage({ type: "pair-reply-zoom", frameId, src, alt: (img.alt || "").trim() || undefined, caption }, "*");
    });
    window.addEventListener("load", function () {
      revealInitial();
      measureChange();
    });
    waitForImages(220).then(function () {
      requestAnimationFrame(revealInitial);
    });
    setTimeout(revealInitial, 240);
    setTimeout(measureChange, 360);
  })();
  </script>`;
}

export function normalizeReplyTheme(raw: string | null): ReplyTheme {
  return raw === "dark" ? "dark" : "light";
}

export function buildHtmlReplyShellHtml(options: {
  html: string;
  theme: ReplyTheme;
  frameId: string;
  getAssetHash?: (relPath: string) => string | undefined;
  userKitCss?: string;
}): string {
  const trimmed = options.html.trim();
  const resizeScript = buildResizeAndThemeScript(options.frameId, true);
  const tokenStyle = formatReplyTokensTag(options.userKitCss);
  if (/^<!doctype\s|^<html[\s>]/i.test(trimmed)) {
    const withTheme = trimmed.replace(/<html(\s[^>]*)?>/i, (tag) =>
      tag.includes("data-theme=")
        ? tag
        : tag.replace(/>$/, ` data-theme="${options.theme}">`),
    );
    const headOpen = /<head(\s[^>]*)?>/i;
    const withTokens = headOpen.test(withTheme)
      ? withTheme.replace(headOpen, (match) => `${match}\n${tokenStyle}`)
      : `${tokenStyle}\n${withTheme}`;
    const bodyClose = /<\/body\s*>/i;
    return bodyClose.test(withTokens)
      ? withTokens.replace(bodyClose, `${resizeScript}\n</body>`)
      : `${withTokens}\n${resizeScript}`;
  }

  const kitCssUrl = vendorAssetUrl("kit.css", options.getAssetHash);
  return renderHtmlDocument({
    htmlAttrs: `data-theme="${options.theme}"`,
    head: [
      `<base target="_blank" />`,
      `<link rel="stylesheet" href="${kitCssUrl}" />`,
      tokenStyle,
      `<style>${REPLY_BASE_STYLE}</style>`,
    ],
    body: [`<div id="__pair_reply_root__">${options.html}</div>`, resizeScript],
  });
}

export function buildTsxReplyShellHtml(options: {
  moduleUrl: string;
  vendorEntries: ReadonlyArray<readonly [string, string]>;
  theme: ReplyTheme;
  frameId: string;
  getAssetHash?: (relPath: string) => string | undefined;
  userKitCss?: string;
}): string {
  const importMapJson = escapeJsonForScript(
    buildImportMap(options.vendorEntries, options.getAssetHash),
  );
  const safeModuleUrl = escapeJsonForScript(options.moduleUrl);
  const safeMountUrl = escapeJsonForScript(
    vendorAssetUrl("mount.js", options.getAssetHash),
  );
  const kitCssUrl = vendorAssetUrl("kit.css", options.getAssetHash);
  const resizeScript = buildResizeAndThemeScript(options.frameId);
  const tokenStyle = formatReplyTokensTag(options.userKitCss);

  return renderHtmlDocument({
    htmlAttrs: `data-theme="${options.theme}"`,
    head: [
      `<base target="_blank" />`,
      `<link rel="stylesheet" href="${kitCssUrl}" />`,
      tokenStyle,
      `<style>${REPLY_BASE_STYLE}</style>`,
      `<script type="importmap">${importMapJson}</script>`,
    ],
    body: [
      `<div id="__pair_reply_root__"></div>`,
      `<script type="module">
    import { mountTsxModule } from ${safeMountUrl};
    await mountTsxModule({
      rootEl: document.getElementById("__pair_reply_root__"),
      moduleUrl: ${safeModuleUrl},
      exportNames: ["default", "Reply", "Artifact", "App"],
      title: null,
      retry: false,
    });
  </script>`,
      resizeScript,
    ],
  });
}
