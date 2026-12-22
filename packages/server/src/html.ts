import {
  THEME_TOKEN_KEYS,
  escapeInlineStyleCss,
  formatDesignScaleCssDecls,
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

const FRAGMENT_BASE_CSS = `
@layer base {
  *, *::before, *::after { box-sizing: border-box; }
  html { -webkit-text-size-adjust: 100%; }
  body {
    margin: 0;
    padding: 24px 20px;
    background: var(--page);
    color: var(--fg);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
    font-size: 15px;
    line-height: 1.6;
    -webkit-font-smoothing: antialiased;
  }
  h1, h2, h3, h4, h5, h6 {
    color: var(--fg);
    line-height: 1.25;
    font-weight: 650;
    margin: 1.25em 0 0.5em;
  }
  h1 { font-size: 1.75rem; margin-top: 0; letter-spacing: -0.02em; }
  h2 { font-size: 1.35rem; letter-spacing: -0.015em; }
  h3 { font-size: 1.125rem; }
  p { margin: 0 0 0.85em; }
  a { color: var(--accent); text-underline-offset: 2px; }
  a:hover { text-decoration: underline; }
  hr { border: 0; border-top: 1px solid var(--line); margin: 1.5rem 0; }
  blockquote {
    margin: 1rem 0;
    padding: 0.5rem 1rem;
    border-left: 3px solid var(--accent);
    background: var(--wash);
    color: var(--fg-2);
    border-radius: 0 8px 8px 0;
  }
  code, pre {
    font-family: ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace;
  }
  code {
    font-size: 0.88em;
    padding: 0.15em 0.35em;
    border-radius: 4px;
    background: var(--wash);
  }
  pre {
    margin: 1rem 0;
    padding: 12px 14px;
    border-radius: 8px;
    background: var(--card);
    border: 1px solid var(--line);
    overflow-x: auto;
    font-size: 0.875rem;
    line-height: 1.5;
  }
  pre code { padding: 0; background: none; font-size: inherit; }
  table {
    width: 100%;
    border-collapse: collapse;
    margin: 1rem 0;
    font-size: 0.92rem;
  }
  th, td {
    padding: 8px 12px;
    text-align: left;
    border-bottom: 1px solid var(--line);
    vertical-align: top;
  }
  th {
    font-weight: 600;
    color: var(--fg-2);
    background: var(--wash);
  }
  details {
    border: 1px solid var(--line);
    border-radius: 8px;
    padding: 8px 12px;
    background: var(--card);
    margin: 0.75rem 0;
  }
  summary {
    cursor: pointer;
    font-weight: 550;
  }
  img, svg, video, canvas { max-width: 100%; height: auto; }
  input, textarea, select, button { font: inherit; color: inherit; }
  input, textarea, select {
    padding: 6px 10px;
    border-radius: 6px;
    border: 1px solid var(--line-2);
    background: var(--raise);
  }
  @media (pointer: coarse), (max-width: 768px) {
    input, textarea, select, [contenteditable] {
      font-size: 16px;
    }
  }
  @media (max-width: 768px) {
    table {
      display: block;
      overflow-x: auto;
      max-width: 100%;
    }
  }
}
`.trim();

function formatTokenDecls(
  tokens: ThemeTokens,
  mode: "light" | "dark",
  indent = "  ",
): string {
  const base = THEME_TOKEN_KEYS.map(
    (key) => `${indent}--${key}: ${tokens[key]};`,
  );
  const derived = [
    formatDesignScaleCssDecls(indent),
    `${indent}--sans: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", system-ui, sans-serif;`,
    `${indent}--mono: ui-monospace, "SF Mono", "JetBrains Mono", Menlo, monospace;`,
    `${indent}--wash: color-mix(in srgb, var(--fg) 5%, transparent);`,
    `${indent}--wash-2: color-mix(in srgb, var(--fg) 9%, transparent);`,
    `${indent}--accent-soft: color-mix(in srgb, var(--accent) 12%, transparent);`,
    `${indent}--note-fg: ${mode === "dark" ? "var(--note)" : "color-mix(in srgb, var(--note) 70%, var(--fg))"};`,
    `${indent}--warn-fg: ${mode === "dark" ? "var(--warn)" : "color-mix(in srgb, var(--warn) 62%, #3d2200)"};`,
  ];
  const kit = [
    `${indent}--pk-bg: ${tokens.page};`,
    `${indent}--pk-surface: ${tokens.card};`,
    `${indent}--pk-surface-2: var(--wash);`,
    `${indent}--pk-fg: ${tokens.fg};`,
    `${indent}--pk-muted: ${tokens["fg-2"]};`,
    `${indent}--pk-border: var(--line);`,
    `${indent}--pk-border-strong: var(--line-2);`,
    `${indent}--pk-accent: ${tokens.accent};`,
    `${indent}--pk-accent-fg: ${tokens["on-accent"]};`,
    `${indent}--pk-accent-soft: var(--accent-soft);`,
    `${indent}--pk-warn: var(--warn, light-dark(#df8e1d, #f9e2af));`,
    `${indent}--pk-ok: ${tokens.ok};`,
    `${indent}--pk-danger: ${tokens.red};`,
    `${indent}--pk-radius: 12px;`,
    `${indent}--pk-radius-sm: 8px;`,
  ];
  const shadcn = [
    `${indent}--background: ${tokens.page};`,
    `${indent}--foreground: ${tokens.fg};`,
    `${indent}--card-foreground: ${tokens.fg};`,
    `${indent}--popover: ${tokens.raise};`,
    `${indent}--popover-foreground: ${tokens.fg};`,
    `${indent}--primary: ${tokens.accent};`,
    `${indent}--primary-foreground: ${tokens["on-accent"]};`,
    `${indent}--secondary: var(--wash);`,
    `${indent}--secondary-foreground: ${tokens.fg};`,
    `${indent}--muted: var(--wash);`,
    `${indent}--muted-foreground: ${tokens["fg-2"]};`,
    `${indent}--border: var(--line);`,
    `${indent}--input: var(--line-2);`,
    `${indent}--ring: ${tokens.accent};`,
    `${indent}--destructive: ${tokens.red};`,
    `${indent}--destructive-foreground: ${tokens["on-accent"]};`,
    `${indent}--radius: 8px;`,
  ];
  return [...base, ...derived, ...kit, ...shadcn].join("\n");
}

function formatThemeBlocks(
  theme: ThemeConfig,
  selectors: {
    readonly light: string;
    readonly systemDark: string;
    readonly dark: string;
  },
): string {
  const palettes = resolveThemePalettes(theme);
  const lightBlock = `${selectors.light} {\n${formatTokenDecls(palettes.light, "light")}\n  color-scheme: light;\n}`;
  const darkBlock = `${selectors.dark} {\n${formatTokenDecls(palettes.dark, "dark")}\n  color-scheme: dark;\n}`;
  if (theme.mode !== "system") return `${lightBlock}\n${darkBlock}`;
  const systemDarkRule = [
    "@media (prefers-color-scheme: dark) {",
    `  ${selectors.systemDark} {`,
    formatTokenDecls(palettes.dark, "dark", "    "),
    "    color-scheme: dark;",
    "  }",
    "}",
  ].join("\n");
  return `${lightBlock}\n${systemDarkRule}\n${darkBlock}`;
}

export function formatPageThemeCss(theme: ThemeConfig): string {
  return formatThemeBlocks(theme, {
    light: ':root, :root[data-theme="light"], [data-theme="light"]',
    systemDark: ':root:not([data-theme="light"])',
    dark: ':root[data-theme="dark"], [data-theme="dark"]',
  });
}

export function formatZeroSpecificityThemeCss(theme: ThemeConfig): string {
  return formatThemeBlocks(theme, {
    light:
      ':where(:root), :where(:root[data-theme="light"]), :where([data-theme="light"])',
    systemDark: ':where(:root:not([data-theme="light"]))',
    dark: ':where(:root[data-theme="dark"]), :where([data-theme="dark"])',
  });
}

export function formatOverlayThemeCss(theme: ThemeConfig): string {
  const palettes = resolveThemePalettes(theme);
  const scaleDecls = formatDesignScaleCssDecls("  ");
  const lightDecls = [
    ...THEME_TOKEN_KEYS.map((key) => `  --${key}: ${palettes.light[key]};`),
    scaleDecls,
    `  --blue: ${palettes.light.accent};`,
    "  color-scheme: light;",
  ].join("\n");
  const darkDecls = [
    ...THEME_TOKEN_KEYS.map((key) => `  --${key}: ${palettes.dark[key]};`),
    scaleDecls,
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

function formatTailwindStyleTag(tailwindCss: string | undefined): string {
  if (!tailwindCss || tailwindCss.trim().length === 0) return "";
  return `<style id="__pair_tw__">${escapeInlineStyleCss(tailwindCss)}</style>`;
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
  readonly overlayPrefs?: OverlayConfig["overlayPrefs"];
}): string {
  const { theme, overlayScriptUrl, overlayPrefs, threadId, listAllThreads } =
    options;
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
    overlayPrefs,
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
  readonly tailwindCss?: string;
  readonly readOnly?: boolean;
  readonly snapshotInputs?: Record<string, unknown>;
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

function ensureHtmlThemeAttrs(
  html: string,
  theme: ThemeConfig,
  readOnly?: boolean,
): string {
  return html.replace(/<html(?:\s[^>]*)?>/i, (tag) => {
    const missing: string[] = [];
    if (!/\bdata-theme-preset\s*=/i.test(tag)) {
      missing.push(`data-theme-preset="${escapeHtml(theme.preset)}"`);
    }
    if (!/\bdata-theme-mode\s*=/i.test(tag)) {
      missing.push(`data-theme-mode="${escapeHtml(theme.mode)}"`);
    }
    if (
      (theme.mode === "light" || theme.mode === "dark") &&
      !/\bdata-theme\s*=/i.test(tag)
    ) {
      missing.push(`data-theme="${theme.mode}"`);
    }
    if (readOnly && !/\bdata-pair-readonly\s*=/i.test(tag)) {
      missing.push('data-pair-readonly="1"');
    }
    if (missing.length === 0) return tag;
    return `${tag.slice(0, -1)} ${missing.join(" ")}>`;
  });
}

function isTagNameBoundary(ch: string | undefined): boolean {
  return ch === undefined || ch === ">" || ch === "/" || /\s/.test(ch);
}

function scanTagClose(html: string, start: number): number {
  let quote = "";
  for (let i = start; i < html.length; i += 1) {
    const ch = html[i] ?? "";
    if (quote.length > 0) {
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ">") {
      return i;
    }
  }
  return -1;
}

function matchRawTagOpen(
  lower: string,
  pos: number,
): "script" | "style" | null {
  if (lower.startsWith("<script", pos) && isTagNameBoundary(lower[pos + 7])) {
    return "script";
  }
  if (lower.startsWith("<style", pos) && isTagNameBoundary(lower[pos + 6])) {
    return "style";
  }
  return null;
}

function findRawTagCloseEnd(
  lower: string,
  tagName: "script" | "style",
  start: number,
): number {
  const needle = `</${tagName}`;
  let idx = lower.indexOf(needle, start);
  while (idx !== -1) {
    const afterName = idx + needle.length;
    if (isTagNameBoundary(lower[afterName])) {
      const closeGt = lower.indexOf(">", afterName);
      if (closeGt !== -1) return closeGt + 1;
    }
    idx = lower.indexOf(needle, idx + 2);
  }
  return -1;
}

function consumeRawElement(options: {
  readonly content: string;
  readonly lower: string;
  readonly pos: number;
  readonly rawTag: "script" | "style";
}): number {
  const { content, lower, pos, rawTag } = options;
  const openEnd = scanTagClose(content, pos + rawTag.length + 1);
  const closeEnd =
    openEnd === -1 ? -1 : findRawTagCloseEnd(lower, rawTag, openEnd + 1);
  if (closeEnd === -1) {
    throw new Error(
      `Invalid HTML: unclosed <${rawTag}> tag. Add a matching </${rawTag}> closing tag.`,
    );
  }
  return closeEnd;
}

function advanceHtmlToken(content: string, lower: string, pos: number): number {
  if (lower.startsWith("<!--", pos)) {
    const end = lower.indexOf("-->", pos + 4);
    return end === -1 ? content.length : end + 3;
  }
  const rawTag = matchRawTagOpen(lower, pos);
  if (rawTag !== null) {
    return consumeRawElement({ content, lower, pos, rawTag });
  }
  if (content[pos] === "<" && /[a-z]/i.test(content[pos + 1] ?? "")) {
    const end = scanTagClose(content, pos + 2);
    return end === -1 ? pos + 1 : end + 1;
  }
  return pos + 1;
}

const MUTED_TEXT_COLOR_RE =
  /(?:^|[;{\s])color\s*:\s*var\(\s*--muted\s*(?:,|\))/i;

export function validateHtmlContent(content: string): void {
  if (content.trim().length === 0) {
    throw new Error("Invalid HTML: content must not be empty.");
  }
  if (MUTED_TEXT_COLOR_RE.test(content)) {
    throw new Error(
      "Invalid HTML: do not use `color: var(--muted)` for text (`--muted` is a surface background fill and renders dark-on-dark). Use `var(--fg-2)` or `var(--muted-foreground)` instead.",
    );
  }
  const lower = content.toLowerCase();
  let i = 0;
  while (i < content.length) {
    i = advanceHtmlToken(content, lower, i);
  }
}

export function buildArtifactExportContent(options: {
  readonly kind: string;
  readonly title: string;
  readonly content: string;
  readonly upstreamUrl?: string;
}): string {
  if (options.kind === "tsx") {
    return `<main style="max-width:860px;margin:0 auto;padding:36px 24px;font-family:system-ui,-apple-system,sans-serif">
<h1>${escapeHtml(options.title)}</h1>
<pre style="padding:16px;border-radius:8px;overflow-x:auto;background:var(--raise);border:1px solid var(--line)"><code>${escapeHtml(options.content)}</code></pre>
</main>`;
  }
  if (options.kind === "url") {
    const href = options.upstreamUrl ?? options.content.trim();
    let safeLink = false;
    try {
      const parsed = new URL(href);
      safeLink = parsed.protocol === "http:" || parsed.protocol === "https:";
    } catch {
      safeLink = false;
    }
    const body = safeLink
      ? `<a href="${escapeHtml(href)}" rel="noopener noreferrer">${escapeHtml(href)}</a>`
      : escapeHtml(href);
    return `<main style="max-width:860px;margin:0 auto;padding:36px 24px;font-family:system-ui,-apple-system,sans-serif">
<h1>${escapeHtml(options.title)}</h1>
<p>${body}</p>
</main>`;
  }
  return options.content;
}

export function renderArtifactHtml(options: RenderArtifactHtmlOptions): string {
  const dataTag = options.hasData
    ? `<script type="application/json" id="pair-revision-data">${escapeJsonForScript(options.data)}</script>`
    : "";
  const snapshotInputsTag =
    options.snapshotInputs === undefined
      ? ""
      : `<script id="__pair_snapshot_inputs__" type="application/json">${escapeJsonForScript(options.snapshotInputs)}</script>`;
  const tailwindStyle = formatTailwindStyleTag(options.tailwindCss);

  if (isFullHtmlDocument(options.content)) {
    let doc = ensureHtmlThemeAttrs(
      options.content,
      options.theme,
      options.readOnly,
    );
    doc = ensureViewportMeta(doc);
    const themeStyle = formatInlineStyleTag(
      formatZeroSpecificityThemeCss(options.theme),
    );
    const headParts = [
      themeStyle,
      tailwindStyle,
      dataTag,
      snapshotInputsTag,
    ].filter((part) => part.length > 0);
    if (headParts.length > 0) {
      doc = injectIntoHead(doc, headParts.join("\n"));
    }
    return injectOverlayBeforeBodyClose(doc, options.overlayScriptTag);
  }

  const fragmentStyle = formatInlineStyleTag(
    `@layer theme, base, components, utilities;\n${formatPageThemeCss(options.theme)}\n${FRAGMENT_BASE_CSS}`,
  );
  const themeAttrs = resolveHtmlThemeAttrs(options.theme);
  const readOnlyAttr = options.readOnly ? ' data-pair-readonly="1"' : "";
  const headExtras = [tailwindStyle, dataTag, snapshotInputsTag]
    .filter((part) => part.length > 0)
    .join("\n");
  const extraBlock = headExtras.length > 0 ? `\n${headExtras}` : "";
  return `<!doctype html>
<html lang="en" ${themeAttrs}${readOnlyAttr}>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(options.title)}</title>
${fragmentStyle}${extraBlock}
</head>
<body>
${options.content}
${options.overlayScriptTag}
</body>
</html>`;
}
