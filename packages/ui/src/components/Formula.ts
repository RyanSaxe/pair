import { createElement } from "react";
import type { ReactElement } from "react";
import temml from "temml";

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function renderFormulaToMathMl(
  tex: string,
  displayMode = false,
): string {
  try {
    return temml.renderToString(tex, {
      displayMode,
      throwOnError: true,
    });
  } catch {
    return `<code class="pk-formula-fallback" data-formula-error="true">${escapeHtml(tex)}</code>`;
  }
}

export interface FormulaProps {
  readonly tex: string;
  readonly display?: boolean;
  readonly className?: string;
}

export function Formula(props: FormulaProps): ReactElement {
  const display = Boolean(props.display);
  const mathMl = renderFormulaToMathMl(props.tex, display);
  const baseClass = display
    ? "pk-formula pk-formula-block"
    : "pk-formula pk-formula-inline";
  const className = props.className
    ? `${baseClass} ${props.className}`
    : baseClass;

  return createElement(display ? "div" : "span", {
    className,
    dangerouslySetInnerHTML: { __html: mathMl },
  });
}
