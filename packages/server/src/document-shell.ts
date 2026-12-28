/**
 * Unified, generic HTML/TSX document shell composer, theme CSS helpers,
 * HTML validator, and offline artifact export builder.
 */
import {
  escapeInlineStyleCss,
  formatFullThemeCss,
  formatInlineStyleTag,
  formatOverlayThemeCss,
} from "@ryansaxe/pair-protocol";
import type { ThemeConfig } from "@ryansaxe/pair-protocol";
import type {
  ArtifactMeta,
  OverlayConfig,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  bundleTsxForOfflineExport,
  readUiKitCss,
} from "./compiler/tsx-export.ts";
import {
  SUBRESOURCE_RETRY_JS,
  buildOverlayInjectionHtml,
  escapeHtml,
  escapeJsonForScript,
} from "./http-utils.ts";

export { formatOverlayThemeCss };

export function injectOverlayBeforeBodyClose(
  html: string,
  scriptTag: string,
): string {
  const match = /<\/body>/i.exec(html);
  if (!match) return `${html}\n${scriptTag}`;
  return `${html.slice(0, match.index)}${scriptTag}\n${html.slice(match.index)}`;
}

export interface ComposeHtmlDocumentOptions {
  readonly htmlAttrs?: string;
  readonly viewport?: string;
  readonly title?: string;
  readonly head?: readonly (string | undefined)[];
  readonly body: readonly (string | undefined)[];
}

/** Generic HTML5 document shell composer shared across artifacts, TSX shells, replies, and error pages. */
export function composeHtmlDocument(
  options: ComposeHtmlDocumentOptions,
): string {
  const attrs = options.htmlAttrs?.trim() ? ` ${options.htmlAttrs.trim()}` : "";
  const viewport = options.viewport ?? "width=device-width, initial-scale=1";
  const headLines = [
    `<meta charset="utf-8" />`,
    `<meta name="viewport" content="${viewport}" />`,
    options.title === undefined
      ? undefined
      : `<title>${escapeHtml(options.title)}</title>`,
    ...(options.head ?? []),
  ].filter((part): part is string => Boolean(part && part.length > 0));
  const bodyLines = options.body.filter((part): part is string =>
    Boolean(part && part.length > 0),
  );
  return `<!doctype html>
<html lang="en"${attrs}>
<head>
${headLines.join("\n")}
</head>
<body>
${bodyLines.join("\n")}
</body>
</html>`;
}

export function vendorAssetUrl(
  fileName: string,
  getAssetHash?: (relPath: string) => string | undefined,
): string {
  const hash = getAssetHash?.(`vendor/${fileName}`);
  return hash
    ? `/__pair/vendor/${fileName}?v=${encodeURIComponent(hash)}`
    : `/__pair/vendor/${fileName}`;
}

export function buildVendorImportMap(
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

export function formatPageThemeCss(
  theme: ThemeConfig,
  options?: { readonly surfaceToken?: "card" | "raise" },
): string {
  return formatFullThemeCss(theme, {
    surfaceToken: options?.surfaceToken ?? "card",
    resolveKitTokens: true,
  });
}

function formatZeroSpecificityThemeCss(theme: ThemeConfig): string {
  return formatFullThemeCss(theme, {
    zeroSpecificity: true,
    surfaceToken: "card",
    resolveKitTokens: true,
  });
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

const isTagBoundary = (ch: string | undefined): boolean =>
  ch === undefined || ch === ">" || ch === "/" || /\s/.test(ch);

function scanTagClose(html: string, start: number): number {
  let quote = "";
  for (let i = start; i < html.length; i += 1) {
    const ch = html[i] ?? "";
    if (quote) {
      if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ">") {
      return i;
    }
  }
  return -1;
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
    if (isTagBoundary(lower[afterName])) {
      const closeGt = lower.indexOf(">", afterName);
      if (closeGt !== -1) return closeGt + 1;
    }
    idx = lower.indexOf(needle, idx + 2);
  }
  return -1;
}

function matchRawHtmlTag(
  lower: string,
  pos: number,
): "script" | "style" | null {
  if (lower.startsWith("<script", pos) && isTagBoundary(lower[pos + 7])) {
    return "script";
  }
  if (lower.startsWith("<style", pos) && isTagBoundary(lower[pos + 6])) {
    return "style";
  }
  return null;
}

function advanceHtmlToken(content: string, lower: string, pos: number): number {
  if (lower.startsWith("<!--", pos)) {
    const end = lower.indexOf("-->", pos + 4);
    return end === -1 ? content.length : end + 3;
  }
  const rawTag = matchRawHtmlTag(lower, pos);
  if (rawTag !== null) {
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
  if (content[pos] === "<" && /[a-z]/i.test(content[pos + 1] ?? "")) {
    const end = scanTagClose(content, pos + 2);
    return end === -1 ? pos + 1 : end + 1;
  }
  return pos + 1;
}

const MUTED_TEXT_COLOR_RE =
  /(?:^|[;{\s])color\s*:\s*var\(\s*--muted\s*(?:,|\))/i;
const HTML_NON_PROSE_BLOCKS_RE =
  /<!--[\s\S]*?-->|<script\b[^>]*>[\s\S]*?<\/script\s*>|<style\b[^>]*>[\s\S]*?<\/style\s*>|<pre\b[^>]*>[\s\S]*?<\/pre\s*>|<code\b[^>]*>[\s\S]*?<\/code\s*>/gi;
const TSX_IMPORT_AS_HTML_RE =
  /(?:^|[;\n])\s*import\s+(?:type\s+)?(?:\*\s+as\s+[\w$]+|[\w$]+(?:\s*,\s*\{[^}]*\})?|\{[^}]*\})\s+from\s+["'](?:@\/ui(?:\/radix)?|@ryansaxe\/pair-ui(?:\/radix)?|@pair-mcp\/sdk|react|lucide-react|echarts|@observablehq\/plot|pele|temml|@\/components\/[^"']+)["']/;
const TSX_EXPORT_AS_HTML_RE =
  /(?:^|[;\n])\s*export\s+(?:default\s+(?:async\s+)?(?:function|class)\b|default\s*\(|(?:async\s+)?function\s+[A-Z][\w$]*\s*\()/;

export function validateHtmlContent(content: string): void {
  if (content.trim().length === 0) {
    throw new Error("Invalid HTML: content must not be empty.");
  }
  const topLevel = content.replace(HTML_NON_PROSE_BLOCKS_RE, "");
  if (
    TSX_IMPORT_AS_HTML_RE.test(topLevel) ||
    TSX_EXPORT_AS_HTML_RE.test(topLevel)
  ) {
    throw new Error(
      'Invalid HTML: content contains TSX module syntax. Pass kind: "tsx" instead of kind: "html".',
    );
  }
  if (MUTED_TEXT_COLOR_RE.test(content)) {
    throw new Error(
      "Invalid HTML: do not use `color: var(--muted)` for text (`--muted` is a surface background fill and renders dark-on-dark). Use `var(--fg-2)` or `var(--muted-foreground)` instead.",
    );
  }
  const lower = content.toLowerCase();
  let i = 0;
  while (i < content.length) i = advanceHtmlToken(content, lower, i);
}

const EMPTY_ROOT_CSS = `
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:2rem 1.25rem;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;background:var(--page);color:var(--fg-2);font-size:.95rem}
`.trim();

const FRAGMENT_BASE_CSS = `
@layer base {
  *, *::before, *::after { box-sizing: border-box; }
  html { -webkit-text-size-adjust: 100%; background: var(--page); color: var(--fg); }
  body { margin: 0; padding: 24px 20px; background: var(--page); color: var(--fg); font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; font-size: 15px; line-height: 1.6; -webkit-font-smoothing: antialiased; }
  h1, h2, h3, h4, h5, h6 { color: var(--fg); line-height: 1.25; font-weight: 600; margin: 1.25em 0 0.5em; }
  h1 { font-size: 1.75rem; margin-top: 0; letter-spacing: -0.02em; }
  h2 { font-size: 1.35rem; letter-spacing: -0.015em; }
  h3 { font-size: 1.125rem; }
  p { margin: 0 0 0.85em; }
  a { color: var(--accent); text-underline-offset: 2px; }
  a:hover { text-decoration: underline; }
  hr { border: 0; border-top: 1px solid var(--line); margin: 1.5rem 0; }
  blockquote { margin: 1rem 0; padding: 0.5rem 1rem; border-left: 3px solid var(--accent); background: var(--wash); color: var(--fg-2); border-radius: 0 8px 8px 0; }
  code, pre { font-family: ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace; }
  code { font-size: 0.88em; padding: 0.15em 0.35em; border-radius: 4px; background: var(--wash); }
  pre { margin: 1rem 0; padding: 12px 14px; border-radius: 8px; background: var(--card); border: 1px solid var(--line); overflow-x: auto; font-size: 0.875rem; line-height: 1.5; }
  pre code { padding: 0; background: none; font-size: inherit; }
  table { width: 100%; border-collapse: collapse; margin: 1rem 0; font-size: 0.92rem; }
  th, td { padding: 8px 12px; text-align: left; border-bottom: 1px solid var(--line); vertical-align: top; }
  th { font-weight: 600; color: var(--fg-2); background: var(--wash); }
  details { border: 1px solid var(--line); border-radius: 8px; padding: 8px 12px; background: var(--card); margin: 0.75rem 0; }
  summary { cursor: pointer; font-weight: 500; }
  img, svg, video, canvas { max-width: 100%; height: auto; }
  input, textarea, select, button { font: inherit; color: inherit; }
  input, textarea, select { padding: 6px 10px; border-radius: 6px; border: 1px solid var(--line-2); background: var(--raise); }
  @media (pointer: coarse), (max-width: 768px) { input, textarea, select, [contenteditable] { font-size: 16px; } }
  @media (max-width: 768px) { table { display: block; overflow-x: auto; max-width: 100%; } }
}`.trim();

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

export function buildTsxErrorHtml(
  title: string,
  message: string,
  getAssetHash?: (relPath: string) => string | undefined,
): string {
  const kitCssUrl = vendorAssetUrl("kit.css", getAssetHash);
  const cleanMessage = message.replace(/^TSX compile error:\s*/i, "");
  return composeHtmlDocument({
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

function buildRevisionDataTag(options: {
  readonly hasData?: boolean;
  readonly data?: unknown;
  readonly dataUrl?: string;
}): string | undefined {
  if (!options.hasData && !options.dataUrl) return undefined;
  const attr = options.dataUrl
    ? ` data-url="${escapeHtml(options.dataUrl)}"`
    : "";
  return `<script id="pair-revision-data" type="application/json"${attr}>${escapeJsonForScript(options.hasData ? options.data : {})}</script>`;
}

function buildSnapshotInputsTag(
  snapshotInputs: Record<string, unknown> | undefined,
): string | undefined {
  return snapshotInputs === undefined
    ? undefined
    : `<script id="__pair_snapshot_inputs__" type="application/json">${escapeJsonForScript(snapshotInputs)}</script>`;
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
    buildVendorImportMap(options.vendorEntries, options.getAssetHash),
  );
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
  const overlayPreloadUrl =
    options.overlayScriptUrl ??
    (options.overlayHtml
      ? OVERLAY_SCRIPT_SRC_RE.exec(options.overlayHtml)?.[1]
      : undefined);

  return composeHtmlDocument({
    htmlAttrs: [
      options.htmlThemeAttrs?.trim(),
      options.readOnly ? 'data-pair-readonly="1"' : undefined,
    ]
      .filter(Boolean)
      .join(" "),
    viewport: "width=device-width, initial-scale=1, viewport-fit=cover",
    title: options.meta.title,
    head: [
      `<script>${SUBRESOURCE_RETRY_JS}</script>`,
      `<link rel="stylesheet" href="${kitCssUrl}" />${themeStyle}${tailwindStyle}${TSX_SHELL_LOADING_STYLE}`,
      overlayPreloadUrl
        ? `<link rel="modulepreload" href="${escapeHtml(overlayPreloadUrl)}" />`
        : undefined,
      `<script type="importmap">${importMapJson}</script>`,
      buildRevisionDataTag({
        hasData: options.hasData,
        data: options.rawData ?? options.data,
        dataUrl: options.dataUrl,
      }),
    ],
    body: [
      `<div id="__pair_tsx_root__" data-tsx-loading="1"></div>`,
      `<script id="__pair_data__" type="application/json">${escapeJsonForScript(options.data)}</script>`,
      buildSnapshotInputsTag(options.snapshotInputs),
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
      moduleUrl: ${escapeJsonForScript(options.moduleUrl)},
      data,
      wrapInMain: true,
      onCommitted: markLoaded,
    });
  </script>`,
    ],
  });
}

export function renderEmptyRootHtml(theme: ThemeConfig): string {
  return composeHtmlDocument({
    htmlAttrs: resolveHtmlThemeAttrs(theme),
    title: "pair",
    head: [
      formatInlineStyleTag(formatPageThemeCss(theme)),
      formatInlineStyleTag(EMPTY_ROOT_CSS),
    ],
    body: ["<p>No live workspaces or artifacts yet.</p>"],
  });
}

function renderInboxRootHtml(
  theme: ThemeConfig,
  overlayScriptTag: string,
): string {
  return composeHtmlDocument({
    htmlAttrs: resolveHtmlThemeAttrs(theme),
    title: "pair",
    head: [
      formatInlineStyleTag(formatPageThemeCss(theme)),
      formatInlineStyleTag(EMPTY_ROOT_CSS),
    ],
    body: [
      "<p>Open the inbox to review questions and replies.</p>",
      overlayScriptTag,
    ],
  });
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
  const overlayScriptTag = buildOverlayInjectionHtml(
    {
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
    },
    { scriptUrl: overlayScriptUrl, overlayPrefs },
  );
  return renderInboxRootHtml(theme, overlayScriptTag);
}

interface RenderArtifactHtmlOptions {
  readonly content: string;
  readonly title: string;
  readonly overlayScriptTag: string;
  readonly data?: unknown;
  readonly hasData: boolean;
  readonly dataUrl?: string;
  readonly theme: ThemeConfig;
  readonly tailwindCss?: string;
  readonly extraHeadStyles?: readonly string[];
  readonly readOnly?: boolean;
  readonly snapshotInputs?: Record<string, unknown>;
}

function injectIntoHead(html: string, snippet: string): string {
  const headClose = /<\/head\s*>/i.exec(html);
  if (headClose) {
    return `${html.slice(0, headClose.index)}${snippet}\n${html.slice(headClose.index)}`;
  }
  const headOpen = /<head\b[^>]*>/i.exec(html);
  if (headOpen) {
    const at = headOpen.index + headOpen[0].length;
    return `${html.slice(0, at)}\n${snippet}${html.slice(at)}`;
  }
  const bodyOpen = /<body\b[^>]*>/i.exec(html);
  if (bodyOpen) {
    return `${html.slice(0, bodyOpen.index)}<head>${snippet}</head>\n${html.slice(bodyOpen.index)}`;
  }
  const htmlOpen = /<html\b[^>]*>/i.exec(html);
  if (htmlOpen) {
    const at = htmlOpen.index + htmlOpen[0].length;
    return `${html.slice(0, at)}\n<head>${snippet}</head>${html.slice(at)}`;
  }
  return `${snippet}\n${html}`;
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
    return missing.length === 0
      ? tag
      : `${tag.slice(0, -1)} ${missing.join(" ")}>`;
  });
}

export function buildArtifactExportContent(options: {
  readonly id?: string;
  readonly kind: string;
  readonly title: string;
  readonly content: string;
  readonly data?: unknown;
  readonly upstreamUrl?: string;
}): { readonly body: string; readonly extraHeadStyles?: readonly string[] } {
  if (options.kind === "tsx") {
    const kitCss = readUiKitCss();
    return {
      body: `<main class="pk-page">${bundleTsxForOfflineExport({
        id: options.id ?? "artifact",
        title: options.title,
        source: options.content,
        data: options.data,
      })}</main>`,
      extraHeadStyles: kitCss ? [formatInlineStyleTag(kitCss)] : undefined,
    };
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
    return {
      body: `<main style="max-width:860px;margin:0 auto;padding:36px 24px;font-family:system-ui,-apple-system,sans-serif">
<h1>${escapeHtml(options.title)}</h1>
<p>${body}</p>
</main>`,
    };
  }
  return { body: options.content };
}

export function renderArtifactHtml(options: RenderArtifactHtmlOptions): string {
  const dataTag = buildRevisionDataTag(options);
  const snapshotInputsTag = buildSnapshotInputsTag(options.snapshotInputs);
  const tailwindStyle = options.tailwindCss?.trim()
    ? `<style id="__pair_tw__">${escapeInlineStyleCss(options.tailwindCss)}</style>`
    : undefined;
  const extraHead = options.extraHeadStyles ?? [];

  if (/<!doctype\s+html|<html[\s>]|<body[\s>]/i.test(options.content)) {
    let doc = ensureHtmlThemeAttrs(
      options.content,
      options.theme,
      options.readOnly,
    );
    if (!/<meta\b[^>]*\bname\s*=\s*["']?viewport["']?/i.test(doc)) {
      doc = injectIntoHead(
        doc,
        `<meta name="viewport" content="width=device-width, initial-scale=1" />`,
      );
    }
    const headParts = [
      formatInlineStyleTag(formatZeroSpecificityThemeCss(options.theme)),
      ...extraHead,
      tailwindStyle,
      dataTag,
      snapshotInputsTag,
    ].filter(Boolean);
    if (headParts.length > 0) doc = injectIntoHead(doc, headParts.join("\n"));
    return injectOverlayBeforeBodyClose(doc, options.overlayScriptTag);
  }

  const fragmentStyle = formatInlineStyleTag(
    `@layer theme, base, components, utilities;\n${formatPageThemeCss(options.theme)}\n${FRAGMENT_BASE_CSS}`,
  );
  const themeAttrs = resolveHtmlThemeAttrs(options.theme);
  return composeHtmlDocument({
    htmlAttrs: options.readOnly
      ? `${themeAttrs} data-pair-readonly="1"`
      : themeAttrs,
    title: options.title,
    head: [
      fragmentStyle,
      ...extraHead,
      tailwindStyle,
      dataTag,
      snapshotInputsTag,
    ],
    body: [options.content, options.overlayScriptTag],
  });
}
