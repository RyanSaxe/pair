import { formatInlineStyleTag, formatThemeCss } from "@pair/protocol";
import type { LivenessState, ThemeConfig } from "@pair/protocol";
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
  align-items: baseline;
  justify-content: space-between;
  gap: 1rem;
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
  justify-content: space-between;
  align-items: center;
  gap: 1rem;
  padding: 0.9rem 1.1rem;
  border-radius: 10px;
  background: var(--card);
  color: var(--fg);
  text-decoration: none;
  border: 1px solid color-mix(in srgb, var(--fg-3) 25%, transparent);
}
li a:hover {
  background: var(--raise);
  border-color: var(--accent);
}
.meta {
  font-size: 0.85rem;
  color: var(--fg-2);
}
.empty {
  color: var(--fg-3);
  font-size: 0.9rem;
  margin: 0;
}
`;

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
  const themeStyle = formatInlineStyleTag(formatThemeCss(config.theme));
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

export function renderArtifactHtml(options: RenderArtifactHtmlOptions): string {
  const dataTag = options.hasData
    ? `<script type="application/json" id="pair-revision-data">${escapeJsonForScript(options.data)}</script>`
    : "";
  const injectedTags = dataTag
    ? `${dataTag}\n${options.overlayScriptTag}`
    : options.overlayScriptTag;

  if (isFullHtmlDocument(options.content)) {
    return injectOverlayBeforeBodyClose(options.content, injectedTags);
  }

  const themeStyle = formatInlineStyleTag(formatThemeCss(options.theme));
  const themeAttrs = resolveHtmlThemeAttrs(options.theme);
  return `<!doctype html>
<html lang="en" ${themeAttrs}>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(options.title)}</title>
${themeStyle}
</head>
<body>
${options.content}
${injectedTags}
</body>
</html>`;
}
