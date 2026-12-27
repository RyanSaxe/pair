import { useLayoutEffect, type RefObject } from "react";

const ALLOWED_TAGS = new Set([
  "a",
  "abbr",
  "article",
  "aside",
  "b",
  "blockquote",
  "br",
  "caption",
  "cite",
  "code",
  "col",
  "colgroup",
  "dd",
  "del",
  "details",
  "div",
  "dl",
  "dt",
  "em",
  "figcaption",
  "figure",
  "footer",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hr",
  "i",
  "img",
  "ins",
  "kbd",
  "li",
  "main",
  "mark",
  "nav",
  "ol",
  "p",
  "picture",
  "pre",
  "q",
  "s",
  "samp",
  "section",
  "small",
  "source",
  "span",
  "strong",
  "sub",
  "summary",
  "sup",
  "table",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "time",
  "tr",
  "u",
  "ul",
  "video",
]);

const ALLOWED_SVG_TAGS = new Set([
  "svg",
  "path",
  "circle",
  "rect",
  "line",
  "polyline",
  "polygon",
  "g",
  "text",
  "defs",
  "lineargradient",
  "stop",
  "clippath",
]);

const BLOCKED_TAGS = new Set([
  "script",
  "style",
  "iframe",
  "object",
  "embed",
  "form",
  "link",
  "meta",
]);

const UNSAFE_STYLE_RE =
  /expression\s*\(|javascript:|vbscript:|@import|url\s*\(\s*['"]?\s*data:text/i;
const SAFE_URL_RE = /^(?:https?:|mailto:|\/(?!\/)|#|data:image\/)/i;

const ALLOWED_ATTRS = new Set([
  "alt",
  "aria-hidden",
  "aria-label",
  "class",
  "colspan",
  "controls",
  "datetime",
  "decoding",
  "height",
  "href",
  "id",
  "loop",
  "muted",
  "open",
  "playsinline",
  "poster",
  "preload",
  "rowspan",
  "src",
  "style",
  "title",
  "type",
  "width",
  "viewbox",
  "fill",
  "stroke",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
  "d",
  "cx",
  "cy",
  "r",
  "x",
  "y",
  "x1",
  "y1",
  "x2",
  "y2",
  "rx",
  "ry",
  "points",
  "transform",
  "opacity",
]);

function rewriteMediaUrl(raw: string): string {
  const trimmed = raw.trim();
  return trimmed.startsWith("/api/uploads/") ? `/__pair${trimmed}` : trimmed;
}

function sanitizeAttrValue(name: string, rawValue: string): string | null {
  if (name === "style") {
    return UNSAFE_STYLE_RE.test(rawValue) ? null : rawValue;
  }
  if (name === "href" || name === "src" || name === "poster") {
    const trimmed = rawValue.trim();
    if (!SAFE_URL_RE.test(trimmed)) return null;
    return name === "href" ? trimmed : rewriteMediaUrl(trimmed);
  }
  return rawValue;
}

function copySafeAttributes(src: Element, dst: Element): void {
  for (const attr of Array.from(src.attributes)) {
    const lower = attr.name.toLowerCase();
    if (lower.startsWith("on")) continue;
    if (!lower.startsWith("data-") && !ALLOWED_ATTRS.has(lower)) continue;
    const clean = sanitizeAttrValue(lower, attr.value);
    if (clean !== null) dst.setAttribute(attr.name, clean);
  }
}

function appendVideoFirstFrameFrag(node: Element): void {
  const raw = node.getAttribute("src");
  if (
    raw &&
    !raw.includes("#") &&
    !raw.startsWith("data:") &&
    !raw.startsWith("blob:")
  ) {
    node.setAttribute("src", `${raw}#t=0.001`);
  }
}

function primeVideoElement(video: HTMLVideoElement): void {
  video.playsInline = true;
  if (!video.getAttribute("preload") || video.preload === "none") {
    video.preload = "metadata";
  }
  if (video.poster) return;
  appendVideoFirstFrameFrag(video);
  for (const src of video.querySelectorAll("source[src]")) {
    appendVideoFirstFrameFrag(src);
  }
}

function enhanceSanitizedElement(tag: string, el: Element): void {
  if (tag === "a" && el.hasAttribute("href")) {
    el.setAttribute("target", "_blank");
    el.setAttribute("rel", "noopener noreferrer");
    return;
  }
  if (tag === "video" && el instanceof HTMLVideoElement) {
    primeVideoElement(el);
  }
}

function cloneSanitizedElement(el: Element, doc: Document): Node | null {
  const tag = el.tagName.toLowerCase();
  if (BLOCKED_TAGS.has(tag)) return null;
  const isSvg = ALLOWED_SVG_TAGS.has(tag);
  if (!isSvg && !ALLOWED_TAGS.has(tag)) {
    const frag = doc.createDocumentFragment();
    for (const child of Array.from(el.childNodes)) {
      const cleaned = sanitizeNode(child, doc);
      if (cleaned) frag.appendChild(cleaned);
    }
    return frag;
  }
  const next = isSvg
    ? doc.createElementNS("http://www.w3.org/2000/svg", el.tagName)
    : doc.createElement(tag);
  copySafeAttributes(el, next);
  for (const child of Array.from(el.childNodes)) {
    const cleaned = sanitizeNode(child, doc);
    if (cleaned) next.appendChild(cleaned);
  }
  enhanceSanitizedElement(tag, next);
  return next;
}

function sanitizeNode(node: Node, doc: Document): Node | null {
  if (node.nodeType === Node.TEXT_NODE) {
    return doc.createTextNode(node.textContent ?? "");
  }
  if (node instanceof Element) return cloneSanitizedElement(node, doc);
  return null;
}

function wrapLooseTables(container: Element, doc: Document): void {
  for (const tbl of Array.from(container.querySelectorAll("table"))) {
    if (tbl.closest(".pair-reply-table-wrap, .pk-table-wrap")) continue;
    if (tbl.parentElement?.closest("table")) continue;
    const wrap = doc.createElement("div");
    wrap.className = "pair-reply-table-wrap";
    tbl.parentNode?.insertBefore(wrap, tbl);
    wrap.appendChild(tbl);
  }
}

function buildSanitizedFragment(html: string, doc: Document): DocumentFragment {
  const parsed = new DOMParser().parseFromString(html, "text/html");
  const frag = doc.createDocumentFragment();
  for (const child of Array.from(parsed.body.childNodes)) {
    const cleaned = sanitizeNode(child, doc);
    if (cleaned) frag.appendChild(cleaned);
  }
  return frag;
}

function isPlainLeftClick(ev: MouseEvent): boolean {
  return (
    !ev.defaultPrevented &&
    ev.button === 0 &&
    !ev.metaKey &&
    !ev.ctrlKey &&
    !ev.shiftKey &&
    !ev.altKey
  );
}

function resolveZoomableImage(ev: MouseEvent): HTMLImageElement | null {
  if (!isPlainLeftClick(ev)) return null;
  const target = ev.target;
  if (!(target instanceof HTMLImageElement) || !target.complete) return null;
  if (target.closest('a, button, [role="button"], [data-no-zoom]')) return null;
  const rect = target.getBoundingClientRect();
  const wideEnough =
    Math.max(target.naturalWidth || 0, rect.width) >= 180 && rect.width >= 100;
  return wideEnough ? target : null;
}

function readImageCaption(img: HTMLImageElement): string | undefined {
  const figCap = img.closest("figure")?.querySelector("figcaption");
  return (
    figCap?.textContent?.trim() ||
    img.getAttribute("title")?.trim() ||
    undefined
  );
}

function onInlineReplyClick(ev: MouseEvent): void {
  const img = resolveZoomableImage(ev);
  if (!img) return;
  const src = img.currentSrc || img.src || "";
  if (!src) return;
  window.postMessage(
    {
      type: "pair-reply-zoom",
      src,
      alt: img.alt.trim() || undefined,
      caption: readImageCaption(img),
    },
    "*",
  );
}

export function useInlineHtmlReply(
  hostRef: RefObject<HTMLDivElement | null>,
  html: string,
): void {
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;
    const doc = host.ownerDocument;
    host.replaceChildren(buildSanitizedFragment(html, doc));
    wrapLooseTables(host, doc);
    host.addEventListener("click", onInlineReplyClick);
    return (): void => host.removeEventListener("click", onInlineReplyClick);
  }, [hostRef, html]);
}
