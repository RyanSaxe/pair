import {
  THEME_TOKEN_KEYS,
  formatInlineStyleTag,
  resolveThemePalettes,
} from "@ryansaxe/pair-protocol";
import type { ThemeConfig, ThemeTokens } from "@ryansaxe/pair-protocol";
import type { OverlayConfig } from "@ryansaxe/pair-protocol/overlay-types";
import {
  buildOverlayInjectionHtml,
  escapeHtml,
  escapeJsonForScript,
} from "./http-utils.ts";
import { injectOverlayBeforeBodyClose } from "./proxy.ts";

const VIEWPORT_META_TAG = `<meta name="viewport" content="width=device-width, initial-scale=1" />`;
const HAS_VIEWPORT_META_RE = /<meta\b[^>]*\bname\s*=\s*["']?viewport["']?/i;

const EMPTY_ROOT_CSS = `
* { box-sizing: border-box; }
body {
  margin: 0;
  min-height: 100vh;
  display: grid;
  place-items: center;
  padding: 2rem 1.25rem;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
  background: var(--page);
  color: var(--fg-2);
  font-size: 0.95rem;
}
`;

function formatTokenDecls(tokens: ThemeTokens, indent = "  "): string {
  const base = THEME_TOKEN_KEYS.map(
    (key) => `${indent}--${key}: ${tokens[key]};`,
  );
  const kit = [
    `${indent}--pk-bg: ${tokens.page};`,
    `${indent}--pk-surface: ${tokens.card};`,
    `${indent}--pk-fg: ${tokens.fg};`,
    `${indent}--pk-muted: ${tokens["fg-2"]};`,
    `${indent}--pk-accent: ${tokens.accent};`,
    `${indent}--pk-accent-fg: ${tokens["on-accent"]};`,
    `${indent}--pk-warn: ${tokens.note};`,
    `${indent}--pk-ok: ${tokens.ok};`,
    `${indent}--pk-danger: ${tokens.red};`,
  ];
  return [...base, ...kit].join("\n");
}

export function formatPageThemeCss(theme: ThemeConfig): string {
  const palettes = resolveThemePalettes(theme);
  const lightBlock = `:root, :root[data-theme="light"], [data-theme="light"] {\n${formatTokenDecls(palettes.light)}\n  color-scheme: light;\n}`;
  const darkBlock = `:root[data-theme="dark"], [data-theme="dark"] {\n${formatTokenDecls(palettes.dark)}\n  color-scheme: dark;\n}`;
  if (theme.mode !== "system") return `${lightBlock}\n${darkBlock}`;
  const systemDarkRule = [
    "@media (prefers-color-scheme: dark) {",
    '  :root:not([data-theme="light"]) {',
    formatTokenDecls(palettes.dark, "    "),
    "    color-scheme: dark;",
    "  }",
    "}",
  ].join("\n");
  return `${lightBlock}\n${systemDarkRule}\n${darkBlock}`;
}

export function formatOverlayThemeCss(theme: ThemeConfig): string {
  const palettes = resolveThemePalettes(theme);
  const lightDecls = [
    ...THEME_TOKEN_KEYS.map((key) => `  --${key}: ${palettes.light[key]};`),
    `  --blue: ${palettes.light.accent};`,
    "  color-scheme: light;",
  ].join("\n");
  const darkDecls = [
    ...THEME_TOKEN_KEYS.map((key) => `  --${key}: ${palettes.dark[key]};`),
    `  --blue: ${palettes.dark.accent};`,
    "  color-scheme: dark;",
  ].join("\n");
  return [
    `.ov-root[data-theme="light"] {\n${lightDecls}\n}`,
    `.ov-root[data-theme="dark"] {\n${darkDecls}\n}`,
  ].join("\n");
}

export function resolveHtmlThemeAttrs(theme: ThemeConfig): string {
  const attrs = [
    `data-theme-preset="${escapeHtml(theme.preset)}"`,
    `data-theme-mode="${escapeHtml(theme.mode)}"`,
  ];
  if (theme.mode === "light" || theme.mode === "dark") {
    attrs.push(`data-theme="${theme.mode}"`);
  }
  return attrs.join(" ");
}

export function renderEmptyRootHtml(theme: ThemeConfig): string {
  const themeStyle = formatInlineStyleTag(formatPageThemeCss(theme));
  const layoutStyle = formatInlineStyleTag(EMPTY_ROOT_CSS);
  const themeAttrs = resolveHtmlThemeAttrs(theme);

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
<p>No live sessions or artifacts yet.</p>
</body>
</html>`;
}

export function renderInboxRootHtml(
  theme: ThemeConfig,
  overlayScriptTag: string,
): string {
  const themeStyle = formatInlineStyleTag(formatPageThemeCss(theme));
  const layoutStyle = formatInlineStyleTag(EMPTY_ROOT_CSS);
  const themeAttrs = resolveHtmlThemeAttrs(theme);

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
<p>Open the inbox to review questions and replies.</p>
${overlayScriptTag}
</body>
</html>`;
}

export function renderInboxPageForTarget(options: {
  readonly theme: ThemeConfig;
  readonly targetId?: string;
  readonly threadId?: string | null;
  readonly listAllThreads?: () => readonly {
    readonly id: string;
    readonly targetId: string;
  }[];
  readonly overlayScriptUrl: string;
}): string {
  const { theme, overlayScriptUrl, threadId, listAllThreads } = options;
  const matched =
    threadId && listAllThreads
      ? listAllThreads().find((t) => t.id === threadId)
      : undefined;
  const targetId = options.targetId ?? matched?.targetId ?? "__inbox__";
  const overlayConfig: OverlayConfig = {
    artifactId: targetId,
    title: "Inbox",
    apiBase: `/__pair/api/artifacts/${encodeURIComponent(targetId)}`,
    revision: 1,
    hasPrevious: false,
    liveness: "live",
    namespace: "ask",
    themeCss: formatOverlayThemeCss(theme),
    hideRevisionFooter: true,
    readOnlyNotes: true,
  };
  const overlayScriptTag = buildOverlayInjectionHtml(overlayConfig, {
    scriptUrl: overlayScriptUrl,
  });
  return renderInboxRootHtml(theme, overlayScriptTag);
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
