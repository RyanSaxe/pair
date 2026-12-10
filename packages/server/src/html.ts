import {
  THEME_TOKEN_KEYS,
  formatInlineStyleTag,
  formatThemeCss,
  resolveThemePalettes,
} from "@pair/protocol";
import type { LivenessState, ThemeConfig, ThemeTokens } from "@pair/protocol";
import type { ServerConfig } from "./config.ts";
import { escapeHtml, escapeJsonForScript } from "./http-utils.ts";
import { injectOverlayBeforeBodyClose } from "./proxy.ts";

export interface IndexEntry {
  readonly id: string;
  readonly title: string;
  readonly href: string;
  readonly kind: string;
  readonly namespace: string;
  readonly liveness: LivenessState;
  readonly updatedAt: string;
}

const VIEWPORT_META_TAG = `<meta name="viewport" content="width=device-width, initial-scale=1" />`;
const HAS_VIEWPORT_META_RE = /<meta\b[^>]*\bname\s*=\s*["']?viewport["']?/i;

const INDEX_LAYOUT_CSS = `
* { box-sizing: border-box; }
body {
  margin: 0;
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  background: var(--page);
  color: var(--fg);
  line-height: 1.5;
}
main {
  max-width: 880px;
  margin: 0 auto;
  padding: 2rem 1.25rem 4rem;
}
header {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.5rem 1rem;
  margin-bottom: 2rem;
}
h1 { margin: 0; font-size: 1.5rem; }
h2 {
  font-size: 0.9rem;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--fg-2);
  margin: 1.75rem 0 0.75rem;
}
ul {
  list-style: none;
  padding: 0;
  margin: 0;
  display: grid;
  gap: 0.75rem;
}
li a {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 0.4rem 1rem;
  padding: 0.9rem 1.1rem;
  border-radius: 10px;
  background: var(--card);
  color: var(--fg);
  text-decoration: none;
  border: 1px solid color-mix(in srgb, var(--fg-3) 25%, transparent);
}
li a strong {
  min-width: 0;
  overflow-wrap: anywhere;
}
li a:hover {
  background: var(--raise);
  border-color: var(--accent);
}
.meta {
  font-size: 0.85rem;
  color: var(--fg-2);
  max-width: 100%;
  overflow-wrap: anywhere;
}
.empty {
  color: var(--fg-3);
  font-size: 0.9rem;
  margin: 0;
}
@media (max-width: 520px) {
  main {
    padding: 1.25rem 0.9rem 3rem;
  }
  li a {
    flex-direction: column;
    align-items: flex-start;
  }
}
`;

function formatTokenDecls(tokens: ThemeTokens): string {
  return THEME_TOKEN_KEYS.map((key) => `    --${key}: ${tokens[key]};`).join(
    "\n",
  );
}

export function formatPageThemeCss(theme: ThemeConfig): string {
  const baseCss = formatThemeCss(theme);
  if (theme.mode !== "system") return baseCss;
  const palettes = resolveThemePalettes(theme);
  const systemDarkRule = [
    "@media (prefers-color-scheme: dark) {",
    '  :root:not([data-theme="light"]) {',
    formatTokenDecls(palettes.dark),
    "    color-scheme: dark;",
    "  }",
    "}",
  ].join("\n");
  return `${baseCss}\n${systemDarkRule}`;
}

function renderEntryItem(entry: IndexEntry): string {
  const title = escapeHtml(entry.title);
  const href = escapeHtml(entry.href);
  const meta = escapeHtml(`${entry.namespace} · ${entry.kind}`);
  return `<li><a href="${href}"><strong>${title}</strong><span class="meta">${meta}</span></a></li>`;
}

function renderGroupSection(options: {
  key: LivenessState;
  heading: string;
  entries: readonly IndexEntry[];
}): string {
  const { key, heading, entries } = options;
  const body =
    entries.length > 0
      ? `<ul>${entries.map(renderEntryItem).join("")}</ul>`
      : `<p class="empty">None</p>`;
  return `<section data-group="${key}"><h2>${heading} (${entries.length})</h2>${body}</section>`;
}

function resolveHtmlThemeAttrs(theme: ThemeConfig): string {
  const attrs = [
    `data-theme-preset="${escapeHtml(theme.preset)}"`,
    `data-theme-mode="${escapeHtml(theme.mode)}"`,
  ];
  if (theme.mode === "light" || theme.mode === "dark") {
    attrs.push(`data-theme="${theme.mode}"`);
  }
  return attrs.join(" ");
}

export function renderIndexHtml(options: {
  config: ServerConfig;
  entries: readonly IndexEntry[];
}): string {
  const { config, entries } = options;
  const live = entries.filter((item) => item.liveness === "live");
  const offline = entries.filter((item) => item.liveness === "offline");
  const archived = entries.filter((item) => item.liveness === "archived");
  const themeStyle = formatInlineStyleTag(formatPageThemeCss(config.theme));
  const layoutStyle = formatInlineStyleTag(INDEX_LAYOUT_CSS);
  const themeAttrs = resolveHtmlThemeAttrs(config.theme);

  return `<!doctype html>
<html lang="en" ${themeAttrs}>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>pair</title>
${themeStyle}
${layoutStyle}
</head>
<body>
<main>
<header>
<h1>pair</h1>
<span class="meta">${escapeHtml(config.theme.preset)} · ${escapeHtml(config.theme.mode)}</span>
</header>
${renderGroupSection({ key: "live", heading: "Live", entries: live })}
${renderGroupSection({ key: "offline", heading: "Offline", entries: offline })}
${renderGroupSection({ key: "archived", heading: "Archived", entries: archived })}
</main>
</body>
</html>`;
}

export interface RenderArtifactHtmlOptions {
  readonly content: string;
  readonly title: string;
  readonly overlayScriptTag: string;
  readonly data?: unknown;
  readonly hasData: boolean;
  readonly theme: ThemeConfig;
}

function isFullHtmlDocument(content: string): boolean {
  return /<!doctype\s+html|<html[\s>]|<body[\s>]/i.test(content);
}

function injectIntoHead(html: string, snippet: string): string {
  const headClose = /<\/head\s*>/i.exec(html);
  if (headClose) {
    return `${html.slice(0, headClose.index)}${snippet}\n${html.slice(headClose.index)}`;
  }
  const headOpen = /<head\b[^>]*>/i.exec(html);
  if (headOpen) {
    const insertAt = headOpen.index + headOpen[0].length;
    return `${html.slice(0, insertAt)}\n${snippet}${html.slice(insertAt)}`;
  }
  const bodyOpen = /<body\b[^>]*>/i.exec(html);
  if (bodyOpen) {
    return `${html.slice(0, bodyOpen.index)}<head>${snippet}</head>\n${html.slice(bodyOpen.index)}`;
  }
  const htmlOpen = /<html\b[^>]*>/i.exec(html);
  if (htmlOpen) {
    const insertAt = htmlOpen.index + htmlOpen[0].length;
    return `${html.slice(0, insertAt)}\n<head>${snippet}</head>${html.slice(insertAt)}`;
  }
  return `${snippet}\n${html}`;
}

function ensureViewportMeta(html: string): string {
  if (HAS_VIEWPORT_META_RE.test(html)) {
    return html;
  }
  return injectIntoHead(html, VIEWPORT_META_TAG);
}

export function renderArtifactHtml(options: RenderArtifactHtmlOptions): string {
  const dataTag = options.hasData
    ? `<script type="application/json" id="pair-revision-data">${escapeJsonForScript(options.data)}</script>`
    : "";

  if (isFullHtmlDocument(options.content)) {
    let doc = ensureViewportMeta(options.content);
    if (dataTag) {
      doc = injectIntoHead(doc, dataTag);
    }
    return injectOverlayBeforeBodyClose(doc, options.overlayScriptTag);
  }

  const themeStyle = formatInlineStyleTag(formatPageThemeCss(options.theme));
  const themeAttrs = resolveHtmlThemeAttrs(options.theme);
  const headData = dataTag ? `\n${dataTag}` : "";
  return `<!doctype html>
<html lang="en" ${themeAttrs}>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(options.title)}</title>
${themeStyle}${headData}
</head>
<body>
${options.content}
${options.overlayScriptTag}
</body>
</html>`;
}
