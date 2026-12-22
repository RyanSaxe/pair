/**
 * Renders borderless, theme-synced, auto-sizing HTML documents for rich agent
 * thread replies (`tsx` using the full @/ui + @/components/<name> compiler
 * pipeline and arbitrary `html` with custom CSS, SVG, or scripts).
 */
import { buildImportMap, safeJsonForScript, vendorAssetUrl } from "./shell.ts";
import { formatInlineStyleTag } from "@ryansaxe/pair-protocol/user-theme";

export type ReplyTheme = "light" | "dark";

const REPLY_THEME_TOKENS_STYLE = `
  :root {
    --sans: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", system-ui, sans-serif;
    --mono: ui-monospace, "SF Mono", "JetBrains Mono", Menlo, monospace;
  }
  :root[data-theme="light"] {
    color-scheme: light;
    --background: #fdfdfe;
    --page: #eff1f5;
    --card: #f8f9fb;
    --raise: #ffffff;
    --ink: #fdfdfe;
    --foreground: #4c4f69;
    --fg: #4c4f69;
    --muted-foreground: #5c5f77;
    --fg-2: #5c5f77;
    --fg-3: #6c6f85;
    --border: rgba(76, 79, 105, 0.13);
    --line: rgba(76, 79, 105, 0.13);
    --line-2: rgba(76, 79, 105, 0.24);
    --wash: rgba(30, 102, 245, 0.1);
    --wash-2: rgba(76, 79, 105, 0.08);
    --primary: #1e66f5;
    --accent: #1e66f5;
    --accent-soft: rgba(30, 102, 245, 0.12);
    --primary-foreground: #ffffff;
    --on-accent: #ffffff;
    --ok: #40a02b;
    --note: #8839ef;
    --note-fg: color-mix(in srgb, var(--note) 70%, var(--fg));
    --warn: #df8e1d;
    --warn-fg: color-mix(in srgb, var(--warn) 62%, #3d2200);
    --red: #d20f39;
    --reply-bg-soft: color-mix(in srgb, var(--foreground) 5%, transparent);
    --reply-page: #eff1f5;
  }
  :root[data-theme="dark"] {
    color-scheme: dark;
    --background: #262637;
    --page: #1e1e2e;
    --card: #252638;
    --raise: #2e3047;
    --ink: #2b2c3d;
    --foreground: #cdd6f4;
    --fg: #cdd6f4;
    --muted-foreground: #a6adc8;
    --fg-2: #a6adc8;
    --fg-3: #868ba3;
    --border: rgba(205, 214, 244, 0.13);
    --line: rgba(205, 214, 244, 0.13);
    --line-2: rgba(205, 214, 244, 0.24);
    --wash: rgba(137, 180, 250, 0.14);
    --wash-2: rgba(205, 214, 244, 0.09);
    --primary: #89b4fa;
    --accent: #89b4fa;
    --accent-soft: rgba(137, 180, 250, 0.15);
    --primary-foreground: #1e1e2e;
    --on-accent: #1e1e2e;
    --ok: #a6e3a1;
    --note: #cba6f7;
    --note-fg: var(--note);
    --warn: #f9e2af;
    --warn-fg: var(--warn);
    --red: #f38ba8;
    --reply-bg-soft: color-mix(in srgb, var(--foreground) 7%, transparent);
    --reply-page: #1a1a27;
  }
`;

const REPLY_BASE_STYLE = `${REPLY_THEME_TOKENS_STYLE}
  *, *::before, *::after { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: transparent !important;
    color: var(--foreground);
    font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", system-ui, sans-serif;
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
  #__pair_reply_root__ img, #__pair_reply_root__ svg {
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
  const safeFrameId = safeJsonForScript(frameId);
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
    let lastHeight = 0;${wrapHelper}

    function reportHeight(force) {
      if (!root) return;
      const rectH = root.getBoundingClientRect().height;
      const scrollH = root.scrollHeight;
      const h = Math.ceil(Math.max(rectH, scrollH));
      if (h > 0 && (force || Math.abs(h - lastHeight) >= 1)) {
        lastHeight = h;
        window.parent.postMessage({ type: "pair-reply-height", frameId, height: h }, "*");
      }
    }

    function applyTheme(theme) {
      if (theme !== "light" && theme !== "dark") return;
      document.documentElement.dataset.theme = theme;
      document.documentElement.style.colorScheme = theme;
    }

    window.addEventListener("message", function (ev) {
      const data = ev.data;
      if (!data || typeof data !== "object") return;
      if (data.type === "pair-reply-theme") {
        applyTheme(data.theme);
      } else if (data.type === "pair-reply-measure") {
        reportHeight(true);
      }
    });

    if (typeof ResizeObserver === "function" && root) {
      new ResizeObserver(reportHeight).observe(root);
    }
    if (typeof MutationObserver === "function" && root) {
      new MutationObserver(reportHeight).observe(root, {
        childList: true,
        subtree: true,
        attributes: true,
      });
    }
    document.addEventListener("toggle", reportHeight, true);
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
    window.addEventListener("load", reportHeight);
    requestAnimationFrame(reportHeight);
    setTimeout(reportHeight, 60);
    setTimeout(reportHeight, 250);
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
  const userCss = formatInlineStyleTag(options.userKitCss);
  if (/^<!doctype\s|^<html[\s>]/i.test(trimmed)) {
    const withTheme = trimmed.replace(/<html(\s[^>]*)?>/i, (tag) =>
      tag.includes("data-theme=")
        ? tag
        : tag.replace(/>$/, ` data-theme="${options.theme}">`),
    );
    const tokenStyle = `<style data-pair-reply-tokens="1">${REPLY_THEME_TOKENS_STYLE}</style>${userCss}`;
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
  return `<!doctype html>
<html lang="en" data-theme="${options.theme}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <base target="_blank" />
  <link rel="stylesheet" href="${kitCssUrl}" />
  <style>${REPLY_BASE_STYLE}</style>${userCss}
</head>
<body>
  <div id="__pair_reply_root__">${options.html}</div>
  ${resizeScript}
</body>
</html>`;
}

export function buildTsxReplyShellHtml(options: {
  moduleUrl: string;
  vendorEntries: ReadonlyArray<readonly [string, string]>;
  theme: ReplyTheme;
  frameId: string;
  getAssetHash?: (relPath: string) => string | undefined;
  userKitCss?: string;
}): string {
  const importMapJson = safeJsonForScript(
    buildImportMap(options.vendorEntries, options.getAssetHash),
  );
  const safeModuleUrl = safeJsonForScript(options.moduleUrl);
  const kitCssUrl = vendorAssetUrl("kit.css", options.getAssetHash);
  const resizeScript = buildResizeAndThemeScript(options.frameId);
  const userCss = formatInlineStyleTag(options.userKitCss);

  return `<!doctype html>
<html lang="en" data-theme="${options.theme}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <base target="_blank" />
  <link rel="stylesheet" href="${kitCssUrl}" />
  <style>${REPLY_BASE_STYLE}</style>${userCss}
  <script type="importmap">${importMapJson}</script>
</head>
<body>
  <div id="__pair_reply_root__"></div>
  <script type="module">
    import { Component as ReactComponent, createElement } from "react";
    import { createRoot } from "react-dom/client";

    const rootEl = document.getElementById("__pair_reply_root__");

    function showError(err) {
      if (!rootEl) return;
      const msg = err instanceof Error ? (err.stack || err.message) : String(err);
      const box = document.createElement("section");
      box.className = "pk-callout";
      box.dataset.tone = "danger";
      const pre = document.createElement("pre");
      pre.className = "pk-error-pre";
      pre.textContent = msg;
      box.append(pre);
      rootEl.replaceChildren(box);
    }

    class ReplyErrorBoundary extends ReactComponent {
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
            createElement("pre", { className: "pk-error-pre" }, msg),
          );
        }
        return this.props.children;
      }
    }

    try {
      const mod = await import(${safeModuleUrl});
      const ReplyView = mod.default || mod.Reply || mod.Artifact || mod.App;
      if (typeof ReplyView !== "function") {
        throw new Error("TSX reply must export a default React component.");
      }
      createRoot(rootEl).render(
        createElement(ReplyErrorBoundary, null, createElement(ReplyView)),
      );
    } catch (err) {
      showError(err);
    }
  </script>
  ${resizeScript}
</body>
</html>`;
}
