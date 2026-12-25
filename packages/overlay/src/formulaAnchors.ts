/** Quoting and finding rendered math by its LaTeX source. */
import { nodeToElement } from "./anchorSelector.ts";

const FORMULA_SELECTOR =
  "[data-formula-tex], .pk-formula-stage, .pk-math, math";
const RENDERED_MATH_SELECTOR = "math, .pk-formula-stage, .pk-math";

function readBraceGroup(
  src: string,
  openIdx: number,
): { body: string; end: number } | null {
  if (src[openIdx] !== "{") return null;
  let depth = 0;
  for (let i = openIdx; i < src.length; i += 1) {
    if (src[i] === "\\") i += 1;
    else if (src[i] === "{") depth += 1;
    else if (src[i] === "}") {
      depth -= 1;
      if (depth === 0) return { body: src.slice(openIdx + 1, i), end: i + 1 };
    }
  }
  return null;
}

/** Drops the `\part{id}{body}` wrappers pages use to address a sub-formula. */
function stripFormulaPartWrappers(tex: string): string {
  let out = "";
  let i = 0;
  while (i < tex.length) {
    if (tex.startsWith("\\part{", i)) {
      const idGroup = readBraceGroup(tex, i + 5);
      const bodyGroup = idGroup ? readBraceGroup(tex, idGroup.end) : null;
      if (bodyGroup) {
        out += stripFormulaPartWrappers(bodyGroup.body);
        i = bodyGroup.end;
        continue;
      }
    }
    out += tex[i] ?? "";
    i += 1;
  }
  return out.trim();
}

export function readFormulaTex(el: Element): string | null {
  const attrTex = el
    .closest("[data-formula-tex]")
    ?.getAttribute("data-formula-tex")
    ?.trim();
  const math = el.closest("math") ?? el.querySelector("math");
  const tex =
    attrTex ||
    math
      ?.querySelector('annotation[encoding="application/x-tex"]')
      ?.textContent?.trim();
  return tex ? stripFormulaPartWrappers(tex) : null;
}

/** The outer of two hosts when one contains the other, otherwise null. */
function commonHost(
  a: Element | null | undefined,
  b: Element | null | undefined,
): Element | null {
  if (!a || !b) return null;
  if (a.contains(b)) return a;
  return b.contains(a) ? b : null;
}

function formulaHostOf(node: Node): Element | null {
  const el = nodeToElement(node);
  return !el || el.closest("figcaption") ? null : el.closest(FORMULA_SELECTOR);
}

export const findFormulaRangeHost = (range: Range): Element | null =>
  commonHost(
    formulaHostOf(range.startContainer),
    formulaHostOf(range.endContainer),
  );

export const isRangeInsideMath = (range: Range): boolean =>
  commonHost(
    nodeToElement(range.startContainer)?.closest(RENDERED_MATH_SELECTOR),
    nodeToElement(range.endContainer)?.closest(RENDERED_MATH_SELECTOR),
  ) !== null;

export const closestFormula = (el: Element): Element | null =>
  el.closest(`${FORMULA_SELECTOR}, .pk-formula`);

export function resolveFormulaAnchor(
  container: Element | null,
  quote: string,
): Range | null {
  const el = [
    ...(container ? [container] : []),
    ...document.querySelectorAll("[data-formula-tex], math"),
  ].find((candidate) => readFormulaTex(candidate) === quote);
  if (!el) return null;
  const range = document.createRange();
  range.selectNodeContents(
    el.tagName.toLowerCase() === "math" ? el : (el.querySelector("math") ?? el),
  );
  return range;
}
