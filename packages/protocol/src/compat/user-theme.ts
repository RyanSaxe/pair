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

export function formatInlineStyleTag(
  css: string | undefined,
  id?: string,
): string {
  if (!css) return "";
  const idAttr = id ? ` id="${id}"` : "";
  const safeCss = css.replaceAll(/<\/style/gi, "<\\/style");
  return `\n  <style${idAttr}>${safeCss}</style>`;
}
