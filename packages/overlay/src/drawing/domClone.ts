/**
 * Clones the host DOM near a captured region with computed styles inlined, and
 * swaps offscreen branches for same-size placeholders.
 */
import { OVERLAY_HOST_ID } from "../lib/dom.ts";
import { imageToPng } from "./canvasImage.ts";

const props = (list: string): readonly string[] => list.trim().split(/\s+/);

const STYLE_PROPS = props(`
  display position top right bottom left box-sizing width height
  min-width max-width min-height max-height
  margin-top margin-right margin-bottom margin-left
  padding-top padding-right padding-bottom padding-left
  border-top-width border-top-style border-top-color
  border-right-width border-right-style border-right-color
  border-bottom-width border-bottom-style border-bottom-color
  border-left-width border-left-style border-left-color
  border-top-left-radius border-top-right-radius
  border-bottom-right-radius border-bottom-left-radius
  border-collapse border-spacing
  background-color background-image background-size
  background-position background-repeat background-attachment
  color font-family font-size font-weight font-style line-height letter-spacing
  text-align text-decoration text-overflow text-transform
  white-space word-break overflow-wrap vertical-align list-style-type
  overflow overflow-x overflow-y opacity visibility z-index box-shadow
  object-fit object-position
  gap row-gap column-gap grid-template-columns grid-template-rows
  grid-column-start grid-column-end grid-row-start grid-row-end
  justify-self align-self align-items align-content justify-content
  flex-direction flex-wrap flex-grow flex-shrink flex-basis
  fill stroke stroke-width transform transform-origin translate scale rotate
`);

const SCROLL_LAYOUT_PROPS = props(`
  display flex-direction flex-wrap gap row-gap column-gap
  align-items align-content justify-content
  grid-template-columns grid-template-rows
`);

const CODE_SPAN_STYLE_PROPS = props(
  "color font-style font-weight text-decoration background-color",
);

const SVG_STYLE_PROPS = props(`
  display opacity visibility fill stroke stroke-width color
  font-family font-size font-weight font-style transform transform-origin
`);

const MATH_STYLE_PROPS = props(`
  display color font-family font-size font-weight font-style line-height
  letter-spacing margin-top margin-right margin-bottom margin-left
  padding-top padding-right padding-bottom padding-left background-color
  border-radius opacity visibility flex-grow flex-shrink flex-basis
`);

const MATHML_NS = "http://www.w3.org/1998/Math/MathML";
const SKIP_TAGS = new Set(["SCRIPT", "NOSCRIPT", "TEMPLATE"]);
const TABLE_TAGS = new Set([
  "TABLE",
  "THEAD",
  "TBODY",
  "TFOOT",
  "TR",
  "TD",
  "TH",
]);
const FLEX_GRID_DISPLAYS = new Set([
  "flex",
  "inline-flex",
  "grid",
  "inline-grid",
]);
export const CAPTURE_MARGIN = 24;

interface Bounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface CloneContext {
  readonly bounds: Bounds;
  readonly bodyDocLeft: number;
  readonly bodyDocTop: number;
  readonly inCode?: boolean;
  readonly inShikiLine?: boolean;
  readonly inSvg?: boolean;
  readonly inMath?: boolean;
}

type PruneDecision =
  | { pruned: true; node: Element | null }
  | { pruned: false; computed: CSSStyleDeclaration | null };

function overlapsBounds(box: Bounds, bounds: Bounds): boolean {
  return (
    box.right >= bounds.left &&
    box.left <= bounds.right &&
    box.bottom >= bounds.top &&
    box.top <= bounds.bottom
  );
}

function copyStyleProps(
  computed: CSSStyleDeclaration,
  dest: Element,
  propList: readonly string[],
): void {
  const styleTarget =
    dest instanceof HTMLElement ||
    dest instanceof SVGElement ||
    (typeof MathMLElement !== "undefined" && dest instanceof MathMLElement)
      ? dest.style
      : null;
  if (!styleTarget) return;
  for (const prop of propList) {
    const val = computed.getPropertyValue(prop);
    if (val) styleTarget.setProperty(prop, val);
  }
}

function createPrunedPlaceholder(
  src: Element,
  rect: DOMRect,
  computed: CSSStyleDeclaration,
): HTMLElement {
  const tag = TABLE_TAGS.has(src.tagName) ? src.tagName.toLowerCase() : "div";
  const el = document.createElement(tag);
  Object.assign(el.style, {
    display: computed.display,
    position: computed.position,
    boxSizing: "border-box",
    width: `${rect.width}px`,
    height: `${rect.height}px`,
    minWidth: `${rect.width}px`,
    minHeight: `${rect.height}px`,
    margin: computed.margin,
    flexGrow: "0",
    flexShrink: "0",
    flexBasis: "auto",
  });
  if (computed.gridColumn && computed.gridColumn !== "auto") {
    el.style.gridColumn = computed.gridColumn;
  }
  if (computed.gridRow && computed.gridRow !== "auto") {
    el.style.gridRow = computed.gridRow;
  }
  return el;
}

function hasOverflowIntoBounds(
  src: Element,
  rect: DOMRect,
  bounds: Bounds,
): boolean {
  if (!(src instanceof HTMLElement)) return false;
  const overflowX = src.scrollWidth > src.clientWidth + CAPTURE_MARGIN;
  const overflowY = src.scrollHeight > src.clientHeight + CAPTURE_MARGIN;
  if (!overflowX && !overflowY) return false;
  return overlapsBounds(
    {
      left: rect.left,
      top: rect.top,
      right: rect.left + Math.max(rect.width, src.scrollWidth),
      bottom: rect.top + Math.max(rect.height, src.scrollHeight),
    },
    bounds,
  );
}

function isFlowMarginSafe(
  src: Element,
  computed: CSSStyleDeclaration,
): boolean {
  if (
    computed.display !== "block" ||
    computed.overflow !== "visible" ||
    src.childElementCount === 0
  ) {
    return true;
  }
  return (
    (computed.paddingTop !== "0px" || computed.borderTopWidth !== "0px") &&
    (computed.paddingBottom !== "0px" || computed.borderBottomWidth !== "0px")
  );
}

function classifyOffscreenElement(
  src: Element,
  rect: DOMRect,
  bounds: Bounds,
): PruneDecision {
  const computed = getComputedStyle(src);
  if (computed.display === "none") return { pruned: true, node: null };
  if (
    computed.display === "contents" ||
    computed.display === "inline" ||
    (computed.overflow === "visible" &&
      hasOverflowIntoBounds(src, rect, bounds))
  ) {
    return { pruned: false, computed };
  }
  if (computed.position === "fixed" || computed.position === "absolute") {
    return { pruned: true, node: null };
  }
  if (rect.bottom < bounds.top && !isFlowMarginSafe(src, computed)) {
    return { pruned: false, computed };
  }
  return { pruned: true, node: createPrunedPlaceholder(src, rect, computed) };
}

function tryPruneOffscreen(src: Element, ctx: CloneContext): PruneDecision {
  if (ctx.inSvg || ctx.inMath || src === document.body) {
    return { pruned: false, computed: null };
  }
  const isVisualFormula =
    (src instanceof SVGElement || src.namespaceURI === MATHML_NS) &&
    Boolean(
      src.closest(
        "[data-diagram], [data-chart], [data-plot], figure, .pk-formula",
      ),
    );
  if (isVisualFormula) return { pruned: false, computed: null };
  const rect = src.getBoundingClientRect();
  if (
    (rect.width === 0 && rect.height === 0) ||
    overlapsBounds(rect, ctx.bounds)
  ) {
    return { pruned: false, computed: null };
  }
  return classifyOffscreenElement(src, rect, ctx.bounds);
}

function cloneCanvasElement(
  src: HTMLCanvasElement,
  computed: CSSStyleDeclaration | null,
): Element | null {
  try {
    const img = document.createElement("img");
    copyStyleProps(computed ?? getComputedStyle(src), img, STYLE_PROPS);
    img.src = src.toDataURL("image/png");
    img.style.width = `${src.clientWidth}px`;
    img.style.height = `${src.clientHeight}px`;
    return img;
  } catch {
    return null;
  }
}

function inlineImageElement(src: HTMLImageElement, dest: Element): void {
  if (
    !(dest instanceof HTMLImageElement) ||
    dest.src.startsWith("data:") ||
    !src.complete ||
    src.naturalWidth === 0 ||
    src.naturalHeight === 0
  ) {
    return;
  }
  try {
    dest.src =
      imageToPng(src, {
        width: src.naturalWidth,
        height: src.naturalHeight,
      }) ?? dest.src;
  } catch {
    // Keep original src if cross-origin canvas is tainted
  }
}

function createScrollOffsetWrapper(
  src: HTMLElement,
  dest: HTMLElement,
  computed: CSSStyleDeclaration,
): HTMLElement {
  Object.assign(dest.style, {
    overflow: "hidden",
    overflowX: "hidden",
    overflowY: "hidden",
  });
  const wrapper = document.createElement("div");
  if (FLEX_GRID_DISPLAYS.has(computed.display)) {
    copyStyleProps(computed, wrapper, SCROLL_LAYOUT_PROPS);
    dest.style.display = "block";
  } else {
    wrapper.style.display = "flow-root";
  }
  Object.assign(wrapper.style, {
    margin: "0",
    padding: "0",
    border: "0",
    boxSizing: "border-box",
    width: src.scrollLeft === 0 ? "100%" : `${src.scrollWidth}px`,
    minWidth: "100%",
    transform: `translate(${-src.scrollLeft}px, ${-src.scrollTop}px)`,
  });
  dest.appendChild(wrapper);
  return wrapper;
}

function nextCloneContext(src: Element, ctx: CloneContext): CloneContext {
  const inShikiLine = ctx.inShikiLine || src.classList.contains("pk-code-text");
  const isCodeTag = src.tagName === "CODE" || src.tagName === "PRE";
  return {
    ...ctx,
    inCode: ctx.inCode || inShikiLine || isCodeTag,
    inShikiLine,
    inSvg: ctx.inSvg || src instanceof SVGElement,
    inMath: ctx.inMath || src.namespaceURI === MATHML_NS,
  };
}

function appendClonedChildren(
  src: Element,
  dest: Element,
  ctx: CloneContext,
): void {
  const nextCtx = nextCloneContext(src, ctx);
  for (const child of src.childNodes) {
    if (child.nodeType === Node.TEXT_NODE) {
      dest.appendChild(document.createTextNode(child.nodeValue ?? ""));
    } else if (child instanceof Element) {
      const cloned = clonePrunedElement(child, nextCtx);
      if (cloned) dest.appendChild(cloned);
    }
  }
}

function stylePropsFor(src: Element, ctx: CloneContext): readonly string[] {
  if (ctx.inCode && src.tagName === "SPAN") return CODE_SPAN_STYLE_PROPS;
  if (ctx.inMath || src.namespaceURI === MATHML_NS) return MATH_STYLE_PROPS;
  return ctx.inSvg ? SVG_STYLE_PROPS : STYLE_PROPS;
}

function normalizeFixedPosition(
  src: Element,
  dest: HTMLElement,
  ctx: CloneContext,
): void {
  const rect = src.getBoundingClientRect();
  Object.assign(dest.style, {
    position: "absolute",
    left: `${rect.left + window.scrollX - ctx.bodyDocLeft}px`,
    top: `${rect.top + window.scrollY - ctx.bodyDocTop}px`,
    right: "auto",
    bottom: "auto",
    transform: "none",
    translate: "none",
  });
}

function hasInnerScroll(src: Element, dest: Element): src is HTMLElement {
  return (
    src instanceof HTMLElement &&
    dest instanceof HTMLElement &&
    src !== document.body &&
    (src.scrollTop !== 0 || src.scrollLeft !== 0)
  );
}

function isShikiTokenSpan(src: Element, ctx: CloneContext): boolean {
  if (!ctx.inCode || src.tagName !== "SPAN") return false;
  if (!(src instanceof HTMLElement) || src.className !== "") return false;
  return Boolean(ctx.inShikiLine) || src.style.color !== "";
}

function finalizeClonedElement(opts: {
  src: Element;
  dest: Element;
  computed: CSSStyleDeclaration;
  ctx: CloneContext;
}): Element {
  const { src, dest, computed, ctx } = opts;
  copyStyleProps(computed, dest, stylePropsFor(src, ctx));
  if (src instanceof HTMLImageElement) inlineImageElement(src, dest);
  if (
    dest instanceof HTMLElement &&
    src !== document.body &&
    computed.position === "fixed"
  ) {
    normalizeFixedPosition(src, dest, ctx);
  }
  const childTarget =
    hasInnerScroll(src, dest) && dest instanceof HTMLElement
      ? createScrollOffsetWrapper(src, dest, computed)
      : dest;
  appendClonedChildren(src, childTarget, ctx);
  return dest;
}

export function clonePrunedElement(
  src: Element,
  ctx: CloneContext,
): Element | null {
  if (src.id === OVERLAY_HOST_ID || SKIP_TAGS.has(src.tagName)) {
    return null;
  }
  if (isShikiTokenSpan(src, ctx)) {
    const shallow = src.cloneNode(src.childElementCount === 0);
    if (!(shallow instanceof Element)) return null;
    if (src.childElementCount > 0) appendClonedChildren(src, shallow, ctx);
    return shallow;
  }
  const decision = tryPruneOffscreen(src, ctx);
  if (decision.pruned) return decision.node;
  if (src instanceof HTMLCanvasElement) {
    return cloneCanvasElement(src, decision.computed);
  }
  const dest = src.cloneNode(false);
  if (!(dest instanceof Element)) return null;
  return finalizeClonedElement({
    src,
    dest,
    computed: decision.computed ?? getComputedStyle(src),
    ctx,
  });
}
