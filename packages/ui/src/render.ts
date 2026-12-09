import { formatInlineStyleTag, resolveThemePalettes } from "@pair/protocol";
import type { ThemeConfig } from "@pair/protocol";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { UI_BASE_CSS, buildUiThemeCss } from "./theme.ts";

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function buildHtmlThemeAttrs(config?: Partial<ThemeConfig>): string {
  const palettes = resolveThemePalettes(config);
  const attrs = [
    `data-theme-preset="${escapeHtml(palettes.preset)}"`,
    `data-theme-mode="${escapeHtml(palettes.mode)}"`,
  ];
  if (palettes.mode === "light" || palettes.mode === "dark") {
    attrs.push(`data-theme="${palettes.mode}"`);
  }
  return attrs.join(" ");
}

export interface RenderUiHtmlOptions {
  readonly title: string;
  readonly element: ReactElement;
  readonly theme?: Partial<ThemeConfig>;
  readonly overlayScriptUrl?: string;
  readonly headExtra?: string;
  readonly extraCss?: string;
}

export function renderUiHtml(options: RenderUiHtmlOptions): string {
  const themeAttrs = buildHtmlThemeAttrs(options.theme);
  const themeStyle = formatInlineStyleTag(buildUiThemeCss(options.theme));
  const baseStyle = formatInlineStyleTag(UI_BASE_CSS);
  const extraStyle = options.extraCss
    ? `\n${formatInlineStyleTag(options.extraCss)}`
    : "";
  const headExtra = options.headExtra ? `\n${options.headExtra}` : "";
  const bodyHtml = renderToStaticMarkup(options.element);
  const overlayScript = options.overlayScriptUrl
    ? `\n<script src="${escapeHtml(options.overlayScriptUrl)}" defer></script>`
    : "";

  return `<!doctype html>
<html lang="en" ${themeAttrs}>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(options.title)}</title>
${themeStyle}
${baseStyle}${extraStyle}${headExtra}
</head>
<body>
${bodyHtml}${overlayScript}
</body>
</html>`;
}
