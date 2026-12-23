/**
 * CSS Custom Highlight API light/dark style injection, range painting, and
 * pointer hit-testing for anchored text notes and threads.
 */
import type {
  Anchor,
  Note,
  Thread,
} from "@ryansaxe/pair-protocol/overlay-types";
import type { HighlightColorTokens } from "@ryansaxe/pair-protocol/user-theme";
import { isAnchorVisibleInDom, resolveTextAnchor } from "./anchors.ts";
import { anchorMatchesRoute } from "./route.ts";
import { extractSearchTerms } from "./searchDomHighlight.ts";

export interface PaintedRange {
  itemType: "note" | "thread";
  itemId: string;
  range: Range;
}

type HighlightName =
  | "ov-note"
  | "ov-ask"
  | "ov-active-note"
  | "ov-active-ask"
  | "ov-done"
  | "ov-draft";

const HIGHLIGHT_NAMES: readonly HighlightName[] = [
  "ov-note",
  "ov-ask",
  "ov-active-note",
  "ov-active-ask",
  "ov-done",
  "ov-draft",
];

const DEFAULT_HL = {
  lightNote: "#8839ef",
  darkNote: "#cba6f7",
  lightAccent: "#1e66f5",
  darkAccent: "#89b4fa",
} as const;

export function ensureHighlightStyles(colors?: HighlightColorTokens): void {
  const existing = document.getElementById("__pair_hl_styles__");
  if (existing && !colors) return;
  const palette = { ...DEFAULT_HL, ...colors };
  const lightNote = `var(--note, ${palette.lightNote})`;
  const darkNote = `var(--note, ${palette.darkNote})`;
  const lightAsk = `var(--accent, ${palette.lightAccent})`;
  const darkAsk = `var(--accent, ${palette.darkAccent})`;
  const darkRingBase = "var(--page, #1e1e2e)";
  const style = existing ?? document.createElement("style");
  style.id = "__pair_hl_styles__";
  style.textContent = `
::highlight(ov-note) {
  background-color: color-mix(in srgb, ${lightNote} 26%, transparent);
  text-decoration: underline;
  text-decoration-color: ${lightNote};
  text-decoration-thickness: 1.5px;
  text-underline-offset: 3px;
}
::highlight(ov-ask) {
  background-color: color-mix(in srgb, ${lightAsk} 18%, transparent);
  text-decoration: underline;
  text-decoration-color: ${lightAsk};
  text-decoration-thickness: 1.5px;
  text-underline-offset: 3px;
}
::highlight(ov-active-note) {
  background-color: color-mix(in srgb, ${lightNote} 44%, transparent);
  text-decoration: underline;
  text-decoration-color: ${lightNote};
  text-decoration-thickness: 1.5px;
  text-underline-offset: 3px;
}
::highlight(ov-active-ask) {
  background-color: color-mix(in srgb, ${lightAsk} 32%, transparent);
  text-decoration: underline;
  text-decoration-color: ${lightAsk};
  text-decoration-thickness: 1.5px;
  text-underline-offset: 3px;
}
::highlight(ov-find) {
  background-color: #ff9632;
  color: #1a1105;
  text-decoration: underline;
  text-decoration-color: #d97706;
  text-decoration-thickness: 2px;
  text-underline-offset: 2px;
}
::highlight(ov-done) {
  text-decoration: underline dotted;
  text-decoration-color: #7c7f93;
  text-decoration-thickness: 1.5px;
  text-underline-offset: 3px;
}
::highlight(ov-draft) {
  text-decoration: underline dashed;
  text-decoration-color: #7c7f93;
  text-decoration-thickness: 1.5px;
  text-underline-offset: 3px;
}
[data-pair-active-target="note"] {
  outline: 1.5px solid ${lightNote} !important;
  outline-offset: 4px !important;
  border-radius: 10px;
}
[data-pair-active-target="note"]:not(button):not(a[href]):not(input):not(select):not(summary):not([role="button"]):not([role="link"]):not([role="tab"]):not([role="switch"]):not([role="menuitem"]):not([role="option"]):not([data-pair-active-control="true"]) {
  background-color: color-mix(in srgb, ${lightNote} 10%, transparent) !important;
}
[data-pair-active-target="ask"] {
  outline: 1.5px solid ${lightAsk} !important;
  outline-offset: 4px !important;
  border-radius: 10px;
}
[data-pair-active-target="ask"]:not(button):not(a[href]):not(input):not(select):not(summary):not([role="button"]):not([role="link"]):not([role="tab"]):not([role="switch"]):not([role="menuitem"]):not([role="option"]):not([data-pair-active-control="true"]) {
  background-color: color-mix(in srgb, ${lightAsk} 10%, transparent) !important;
}
[data-pair-active-target="note"][data-pair-active-control="true"],
button[data-pair-active-target="note"],
a[href][data-pair-active-target="note"],
[role="button"][data-pair-active-target="note"] {
  outline: 2px solid ${lightNote} !important;
  outline-offset: 3px !important;
  box-shadow: 0 0 0 2px #ffffff, 0 0 0 5px color-mix(in srgb, ${lightNote} 42%, transparent) !important;
}
[data-pair-active-target="ask"][data-pair-active-control="true"],
button[data-pair-active-target="ask"],
a[href][data-pair-active-target="ask"],
[role="button"][data-pair-active-target="ask"] {
  outline: 2px solid ${lightAsk} !important;
  outline-offset: 3px !important;
  box-shadow: 0 0 0 2px #ffffff, 0 0 0 5px color-mix(in srgb, ${lightAsk} 42%, transparent) !important;
}
@media (prefers-color-scheme: dark) {
  [data-pair-active-target="note"] {
    outline-color: ${darkNote} !important;
  }
  [data-pair-active-target="note"]:not(button):not(a[href]):not(input):not(select):not(summary):not([role="button"]):not([role="link"]):not([role="tab"]):not([role="switch"]):not([role="menuitem"]):not([role="option"]):not([data-pair-active-control="true"]) {
    background-color: color-mix(in srgb, ${darkNote} 12%, transparent) !important;
  }
  [data-pair-active-target="ask"] {
    outline-color: ${darkAsk} !important;
  }
  [data-pair-active-target="ask"]:not(button):not(a[href]):not(input):not(select):not(summary):not([role="button"]):not([role="link"]):not([role="tab"]):not([role="switch"]):not([role="menuitem"]):not([role="option"]):not([data-pair-active-control="true"]) {
    background-color: color-mix(in srgb, ${darkAsk} 12%, transparent) !important;
  }
  [data-pair-active-target="note"][data-pair-active-control="true"],
  button[data-pair-active-target="note"],
  a[href][data-pair-active-target="note"],
  [role="button"][data-pair-active-target="note"] {
    box-shadow: 0 0 0 2px ${darkRingBase}, 0 0 0 5px color-mix(in srgb, ${darkNote} 45%, transparent) !important;
  }
  [data-pair-active-target="ask"][data-pair-active-control="true"],
  button[data-pair-active-target="ask"],
  a[href][data-pair-active-target="ask"],
  [role="button"][data-pair-active-target="ask"] {
    box-shadow: 0 0 0 2px ${darkRingBase}, 0 0 0 5px color-mix(in srgb, ${darkAsk} 45%, transparent) !important;
  }
  ::highlight(ov-note) {
    background-color: color-mix(in srgb, ${darkNote} 22%, transparent);
    text-decoration-color: ${darkNote};
  }
  ::highlight(ov-ask) {
    background-color: color-mix(in srgb, ${darkAsk} 22%, transparent);
    text-decoration-color: ${darkAsk};
  }
  ::highlight(ov-active-note) {
    background-color: color-mix(in srgb, ${darkNote} 36%, transparent);
    text-decoration-color: ${darkNote};
  }
  ::highlight(ov-active-ask) {
    background-color: color-mix(in srgb, ${darkAsk} 34%, transparent);
    text-decoration-color: ${darkAsk};
  }
  ::highlight(ov-find) {
    background-color: #f59e0b;
    color: #17120a;
    text-decoration-color: #fde68a;
  }
  ::highlight(ov-done),
  ::highlight(ov-draft) {
    text-decoration-color: #9399b2;
  }
}
:root[data-theme="light" i] ::highlight(ov-note),
:root.light ::highlight(ov-note) {
  background-color: color-mix(in srgb, ${lightNote} 26%, transparent);
  text-decoration-color: ${lightNote};
}
:root[data-theme="light" i] ::highlight(ov-ask),
:root.light ::highlight(ov-ask) {
  background-color: color-mix(in srgb, ${lightAsk} 18%, transparent);
  text-decoration-color: ${lightAsk};
}
:root[data-theme="light" i] ::highlight(ov-active-note),
:root.light ::highlight(ov-active-note) {
  background-color: color-mix(in srgb, ${lightNote} 44%, transparent);
  text-decoration-color: ${lightNote};
}
:root[data-theme="light" i] ::highlight(ov-active-ask),
:root.light ::highlight(ov-active-ask) {
  background-color: color-mix(in srgb, ${lightAsk} 32%, transparent);
  text-decoration-color: ${lightAsk};
}
:root[data-theme="light" i] ::highlight(ov-done),
:root.light ::highlight(ov-done),
:root[data-theme="light" i] ::highlight(ov-draft),
:root.light ::highlight(ov-draft) {
  text-decoration-color: #7c7f93;
}
:root[data-theme="dark" i] ::highlight(ov-note),
:root.dark ::highlight(ov-note) {
  background-color: color-mix(in srgb, ${darkNote} 22%, transparent);
  text-decoration-color: ${darkNote};
}
:root[data-theme="dark" i] ::highlight(ov-ask),
:root.dark ::highlight(ov-ask) {
  background-color: color-mix(in srgb, ${darkAsk} 22%, transparent);
  text-decoration-color: ${darkAsk};
}
:root[data-theme="dark" i] ::highlight(ov-active-note),
:root.dark ::highlight(ov-active-note) {
  background-color: color-mix(in srgb, ${darkNote} 36%, transparent);
  text-decoration-color: ${darkNote};
}
:root[data-theme="dark" i] ::highlight(ov-active-ask),
:root.dark ::highlight(ov-active-ask) {
  background-color: color-mix(in srgb, ${darkAsk} 34%, transparent);
  text-decoration-color: ${darkAsk};
}
:root[data-theme="dark" i] ::highlight(ov-find),
:root.dark ::highlight(ov-find) {
  background-color: #f59e0b;
  color: #17120a;
  text-decoration-color: #fde68a;
}
:root[data-theme="dark" i] ::highlight(ov-done),
:root.dark ::highlight(ov-done),
:root[data-theme="dark" i] ::highlight(ov-draft),
:root.dark ::highlight(ov-draft) {
  text-decoration-color: #9399b2;
}
:root[data-theme="light" i] [data-pair-active-target="note"],
:root.light [data-pair-active-target="note"] {
  outline-color: ${lightNote} !important;
}
:root[data-theme="light" i] [data-pair-active-target="note"]:not(button):not(a[href]):not(input):not(select):not(summary):not([role="button"]):not([role="link"]):not([role="tab"]):not([role="switch"]):not([role="menuitem"]):not([role="option"]):not([data-pair-active-control="true"]),
:root.light [data-pair-active-target="note"]:not(button):not(a[href]):not(input):not(select):not(summary):not([role="button"]):not([role="link"]):not([role="tab"]):not([role="switch"]):not([role="menuitem"]):not([role="option"]):not([data-pair-active-control="true"]) {
  background-color: color-mix(in srgb, ${lightNote} 10%, transparent) !important;
}
:root[data-theme="light" i] [data-pair-active-target="ask"],
:root.light [data-pair-active-target="ask"] {
  outline-color: ${lightAsk} !important;
}
:root[data-theme="light" i] [data-pair-active-target="ask"]:not(button):not(a[href]):not(input):not(select):not(summary):not([role="button"]):not([role="link"]):not([role="tab"]):not([role="switch"]):not([role="menuitem"]):not([role="option"]):not([data-pair-active-control="true"]),
:root.light [data-pair-active-target="ask"]:not(button):not(a[href]):not(input):not(select):not(summary):not([role="button"]):not([role="link"]):not([role="tab"]):not([role="switch"]):not([role="menuitem"]):not([role="option"]):not([data-pair-active-control="true"]) {
  background-color: color-mix(in srgb, ${lightAsk} 10%, transparent) !important;
}
:root[data-theme="light" i] [data-pair-active-target="note"][data-pair-active-control="true"],
:root.light [data-pair-active-target="note"][data-pair-active-control="true"],
:root[data-theme="light" i] button[data-pair-active-target="note"],
:root.light button[data-pair-active-target="note"] {
  box-shadow: 0 0 0 2px #ffffff, 0 0 0 5px color-mix(in srgb, ${lightNote} 42%, transparent) !important;
}
:root[data-theme="light" i] [data-pair-active-target="ask"][data-pair-active-control="true"],
:root.light [data-pair-active-target="ask"][data-pair-active-control="true"],
:root[data-theme="light" i] button[data-pair-active-target="ask"],
:root.light button[data-pair-active-target="ask"] {
  box-shadow: 0 0 0 2px #ffffff, 0 0 0 5px color-mix(in srgb, ${lightAsk} 42%, transparent) !important;
}
:root[data-theme="dark" i] [data-pair-active-target="note"],
:root.dark [data-pair-active-target="note"] {
  outline-color: ${darkNote} !important;
}
:root[data-theme="dark" i] [data-pair-active-target="note"]:not(button):not(a[href]):not(input):not(select):not(summary):not([role="button"]):not([role="link"]):not([role="tab"]):not([role="switch"]):not([role="menuitem"]):not([role="option"]):not([data-pair-active-control="true"]),
:root.dark [data-pair-active-target="note"]:not(button):not(a[href]):not(input):not(select):not(summary):not([role="button"]):not([role="link"]):not([role="tab"]):not([role="switch"]):not([role="menuitem"]):not([role="option"]):not([data-pair-active-control="true"]) {
  background-color: color-mix(in srgb, ${darkNote} 12%, transparent) !important;
}
:root[data-theme="dark" i] [data-pair-active-target="ask"],
:root.dark [data-pair-active-target="ask"] {
  outline-color: ${darkAsk} !important;
}
:root[data-theme="dark" i] [data-pair-active-target="ask"]:not(button):not(a[href]):not(input):not(select):not(summary):not([role="button"]):not([role="link"]):not([role="tab"]):not([role="switch"]):not([role="menuitem"]):not([role="option"]):not([data-pair-active-control="true"]),
:root.dark [data-pair-active-target="ask"]:not(button):not(a[href]):not(input):not(select):not(summary):not([role="button"]):not([role="link"]):not([role="tab"]):not([role="switch"]):not([role="menuitem"]):not([role="option"]):not([data-pair-active-control="true"]) {
  background-color: color-mix(in srgb, ${darkAsk} 12%, transparent) !important;
}
:root[data-theme="dark" i] [data-pair-active-target="note"][data-pair-active-control="true"],
:root.dark [data-pair-active-target="note"][data-pair-active-control="true"],
:root[data-theme="dark" i] button[data-pair-active-target="note"],
:root.dark button[data-pair-active-target="note"] {
  box-shadow: 0 0 0 2px ${darkRingBase}, 0 0 0 5px color-mix(in srgb, ${darkNote} 45%, transparent) !important;
}
:root[data-theme="dark" i] [data-pair-active-target="ask"][data-pair-active-control="true"],
:root.dark [data-pair-active-target="ask"][data-pair-active-control="true"],
:root[data-theme="dark" i] button[data-pair-active-target="ask"],
:root.dark button[data-pair-active-target="ask"] {
  box-shadow: 0 0 0 2px ${darkRingBase}, 0 0 0 5px color-mix(in srgb, ${darkAsk} 45%, transparent) !important;
}
`;
  if (!existing) document.head.append(style);
}

/**
 * Kept as a no-op so element targets are highlighted strictly inside the
 * overlay Shadow DOM without mutating host page DOM attributes.
 */
export function syncActiveElementTarget(
  _anchor: Anchor | null,
  _mode: "note" | "ask" | null,
): () => void {
  return () => undefined;
}

interface PaintBuckets {
  note: Range[];
  ask: Range[];
  activeNote: Range[];
  activeAsk: Range[];
  done: Range[];
  draft: Range[];
}

export function splitCodeViewRanges(range: Range): Range[] {
  const ancestor = range.commonAncestorContainer;
  const el = ancestor instanceof Element ? ancestor : ancestor.parentElement;
  const codeBlock = el?.closest(".pk-code");
  if (!codeBlock) return [range];

  const cells = Array.from(codeBlock.querySelectorAll(".pk-code-text")).filter(
    (cell) => range.intersectsNode(cell),
  );
  if (cells.length === 0) return [range];

  const parts: Range[] = [];
  for (const cell of cells) {
    const sub = document.createRange();
    sub.selectNodeContents(cell);
    if (range.compareBoundaryPoints(Range.START_TO_START, sub) > 0) {
      sub.setStart(range.startContainer, range.startOffset);
    }
    if (range.compareBoundaryPoints(Range.END_TO_END, sub) < 0) {
      sub.setEnd(range.endContainer, range.endOffset);
    }
    if (!sub.collapsed) parts.push(sub);
  }
  return parts.length > 0 ? parts : [range];
}

function isEmphasized(
  id: string,
  ctx: {
    activeId: string | null;
    hoveredId?: string | null;
  },
): boolean {
  return id === ctx.activeId || id === ctx.hoveredId;
}

function classifyNote(
  note: Note,
  ranges: readonly Range[],
  ctx: {
    activeId: string | null;
    hoveredId?: string | null;
    buckets: PaintBuckets;
  },
): void {
  if (isEmphasized(note.id, ctx)) ctx.buckets.activeNote.push(...ranges);
  else if (note.draft) ctx.buckets.draft.push(...ranges);
  else if (note.submittedIn) ctx.buckets.done.push(...ranges);
  else ctx.buckets.note.push(...ranges);
}

function classifyThread(
  thread: Thread,
  ranges: readonly Range[],
  ctx: {
    activeId: string | null;
    hoveredId?: string | null;
    buckets: PaintBuckets;
  },
): void {
  if (isEmphasized(thread.id, ctx)) ctx.buckets.activeAsk.push(...ranges);
  else if (thread.resolved) ctx.buckets.done.push(...ranges);
  else ctx.buckets.ask.push(...ranges);
}

function applyCssHighlights(buckets: PaintBuckets): void {
  if (
    typeof CSS === "undefined" ||
    !("highlights" in CSS) ||
    typeof Highlight === "undefined"
  ) {
    return;
  }
  for (const name of HIGHLIGHT_NAMES) CSS.highlights.delete(name);
  const map: Record<HighlightName, Range[]> = {
    "ov-note": buckets.note,
    "ov-ask": buckets.ask,
    "ov-active-note": buckets.activeNote,
    "ov-active-ask": buckets.activeAsk,
    "ov-done": buckets.done,
    "ov-draft": buckets.draft,
  };
  for (const [name, ranges] of Object.entries(map)) {
    if (ranges.length > 0) CSS.highlights.set(name, new Highlight(...ranges));
  }
}

function matchesOptionalRoute(
  anchor: Note["anchor"],
  currentRoute: string | undefined,
  artifactId?: string,
): boolean {
  return (
    currentRoute === undefined ||
    anchorMatchesRoute(anchor, currentRoute, artifactId)
  );
}

function resolveItemRanges(
  anchor: Note["anchor"],
  currentRoute: string | undefined,
  artifactId?: string,
): Range[] {
  if (
    anchor.kind !== "text" ||
    !matchesOptionalRoute(anchor, currentRoute, artifactId) ||
    !isAnchorVisibleInDom(anchor)
  ) {
    return [];
  }
  const range = resolveTextAnchor(anchor);
  return range ? splitCodeViewRanges(range) : [];
}

export function paintHighlights(options: {
  notes: Note[];
  threads: Thread[];
  activeId: string | null;
  hoveredId?: string | null;
  currentRoute?: string;
  artifactId?: string;
}): PaintedRange[] {
  const buckets: PaintBuckets = {
    note: [],
    ask: [],
    activeNote: [],
    activeAsk: [],
    done: [],
    draft: [],
  };
  const painted: PaintedRange[] = [];
  const ctx = {
    activeId: options.activeId,
    hoveredId: options.hoveredId,
    buckets,
  };

  for (const note of options.notes) {
    const subRanges = resolveItemRanges(
      note.anchor,
      options.currentRoute,
      options.artifactId,
    );
    if (subRanges.length === 0) continue;
    for (const range of subRanges) {
      painted.push({ itemType: "note", itemId: note.id, range });
    }
    classifyNote(note, subRanges, ctx);
  }
  for (const thread of options.threads) {
    const subRanges = resolveItemRanges(
      thread.anchor,
      options.currentRoute,
      options.artifactId,
    );
    if (subRanges.length === 0) continue;
    for (const range of subRanges) {
      painted.push({ itemType: "thread", itemId: thread.id, range });
    }
    classifyThread(thread, subRanges, ctx);
  }
  applyCssHighlights(buckets);
  return painted;
}

export function hitTestPaintedRange(
  painted: PaintedRange[],
  clientX: number,
  clientY: number,
): PaintedRange | null {
  for (let i = painted.length - 1; i >= 0; i -= 1) {
    const item = painted[i];
    if (!item) continue;
    const rects = item.range.getClientRects();
    for (const rect of rects) {
      if (
        clientX >= rect.left - 2 &&
        clientX <= rect.right + 2 &&
        clientY >= rect.top - 2 &&
        clientY <= rect.bottom + 2
      ) {
        return item;
      }
    }
  }
  return null;
}

const FIND_HIGHLIGHT_NAME = "ov-find";
const FIND_WAIT_TIMEOUT_MS = 2400;
const FIND_PULSE_MS = 2800;
const FIND_SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE"]);
let activeFindCleanup: (() => void) | null = null;

function buildFindNeedles(rawQuery: string): string[] {
  const trimmed = rawQuery.trim().toLowerCase();
  if (!trimmed) return [];
  const out = [trimmed];
  for (const term of extractSearchTerms(trimmed)) {
    const lower = term.toLowerCase();
    if (lower.length >= 2 && !out.includes(lower)) out.push(lower);
  }
  return out;
}

function isSkippedFindNode(
  node: Node,
  hostElement: HTMLElement | null,
): boolean {
  if (hostElement?.contains(node)) return true;
  let el = node.parentElement;
  while (el) {
    if (
      FIND_SKIP_TAGS.has(el.tagName) ||
      el.hidden ||
      el.getAttribute("aria-hidden") === "true"
    ) {
      return true;
    }
    el = el.parentElement;
  }
  return false;
}

function findTextRangeForNeedle(
  needle: string,
  hostElement: HTMLElement | null,
): Range | null {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    if (!isSkippedFindNode(node, hostElement)) {
      const idx = (node.nodeValue ?? "").toLowerCase().indexOf(needle);
      const rect =
        idx >= 0 ? node.parentElement?.getBoundingClientRect() : null;
      if (rect && rect.width > 0 && rect.height > 0) {
        const range = document.createRange();
        range.setStart(node, idx);
        range.setEnd(node, idx + needle.length);
        return range;
      }
    }
    node = walker.nextNode();
  }
  return null;
}

function findMatchingDocumentRange(
  query: string,
  hostElement: HTMLElement | null,
): Range | null {
  if (typeof document === "undefined" || !document.body) return null;
  for (const needle of buildFindNeedles(query)) {
    const found = findTextRangeForNeedle(needle, hostElement);
    if (found) return found;
  }
  return null;
}

function clearFindPulse(): void {
  const reg = typeof CSS === "undefined" ? undefined : CSS.highlights;
  if (reg && typeof reg.delete === "function") reg.delete(FIND_HIGHLIGHT_NAME);
}

function pulseFindRange(range: Range): number | null {
  ensureHighlightStyles();
  const targetEl =
    range.startContainer instanceof Element
      ? range.startContainer
      : range.startContainer.parentElement;
  targetEl?.scrollIntoView({ behavior: "smooth", block: "center" });
  const reg = typeof CSS === "undefined" ? undefined : CSS.highlights;
  if (
    reg &&
    typeof reg.set === "function" &&
    typeof Highlight !== "undefined"
  ) {
    reg.set(FIND_HIGHLIGHT_NAME, new Highlight(range));
    return window.setTimeout(clearFindPulse, FIND_PULSE_MS);
  }
  return null;
}

export function scrollAndPulseFindQuery(
  query: string,
  hostElement: HTMLElement | null,
): void {
  if (typeof window === "undefined") return;
  activeFindCleanup?.();
  activeFindCleanup = null;

  let done = false;
  let observer: MutationObserver | null = null;
  let waitTimer: number | null = null;
  let pulseTimer: number | null = null;
  let rafId: number | null = null;

  const stopWaiting = (): void => {
    observer?.disconnect();
    observer = null;
    if (waitTimer !== null) window.clearTimeout(waitTimer);
    if (rafId !== null) window.cancelAnimationFrame(rafId);
    waitTimer = null;
    rafId = null;
  };

  activeFindCleanup = (): void => {
    done = true;
    stopWaiting();
    if (pulseTimer !== null) window.clearTimeout(pulseTimer);
    pulseTimer = null;
    clearFindPulse();
  };

  const attempt = (): void => {
    if (done) return;
    const range = findMatchingDocumentRange(query, hostElement);
    if (!range) return;
    done = true;
    stopWaiting();
    pulseTimer = pulseFindRange(range);
  };

  attempt();
  if (done) return;
  if (typeof MutationObserver !== "undefined" && document.body) {
    observer = new MutationObserver(() => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        attempt();
      });
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }
  waitTimer = window.setTimeout(() => {
    waitTimer = null;
    attempt();
    stopWaiting();
  }, FIND_WAIT_TIMEOUT_MS);
}
