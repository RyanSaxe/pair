/**
 * Shared highlight color token overrides and inline `<style>` tag formatter
 * used by the server HTML shells and Shadow DOM overlay.
 */

export interface HighlightColorTokens {
  lightAccent?: string;
  darkAccent?: string;
  lightNote?: string;
  darkNote?: string;
}

export function escapeInlineStyleCss(css: string): string {
  return css.replace(/<\/(style)/gi, "<\\/$1");
}

export function formatInlineStyleTag(
  css: string | undefined,
  id?: string,
): string {
  if (!css) return "";
  const idAttr = id ? ` id="${id}"` : "";
  return `<style${idAttr}>${escapeInlineStyleCss(css)}</style>`;
}
