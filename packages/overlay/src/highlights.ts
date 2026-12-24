/**
 * CSS Custom Highlight API light/dark style injection, range painting,
 * pointer hit-testing for anchored text notes/threads, and find-query pulse.
 */
import type { Note, Thread } from "@ryansaxe/pair-protocol/overlay-types";
import type { HighlightColorTokens } from "@ryansaxe/pair-protocol/user-theme";
import { isAnchorVisibleInDom, resolveTextAnchor } from "./anchors.ts";
import { subscribeHostMutations } from "./lib/hostObserver.ts";
import { anchorMatchesRoute } from "./route.ts";
import { extractSearchTerms } from "./workbench/domHighlight.ts";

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

interface HighlightThemeSpec {
  readonly note: string;
  readonly ask: string;
  readonly pcts: readonly [number, number, number, number];
  readonly muted: string;
  readonly findCss?: string;
}

function buildThemedHighlightRules(
  prefix: string,
  spec: HighlightThemeSpec,
): string {
  const sel = (name: string): string =>
    prefix ? `${prefix} ::highlight(${name})` : `::highlight(${name})`;
  const sel2 = (a: string, b: string): string =>
    prefix
      ? `${prefix} ::highlight(${a}), ${prefix} ::highlight(${b})`
      : `::highlight(${a}), ::highlight(${b})`;
  const [n1, a1, n2, a2] = spec.pcts;
  return [
    `${sel("ov-note")} { background-color: color-mix(in srgb, ${spec.note} ${n1}%, transparent); text-decoration-color: ${spec.note}; }`,
    `${sel("ov-ask")} { background-color: color-mix(in srgb, ${spec.ask} ${a1}%, transparent); text-decoration-color: ${spec.ask}; }`,
    `${sel("ov-active-note")} { background-color: color-mix(in srgb, ${spec.note} ${n2}%, transparent); text-decoration-color: ${spec.note}; }`,
    `${sel("ov-active-ask")} { background-color: color-mix(in srgb, ${spec.ask} ${a2}%, transparent); text-decoration-color: ${spec.ask}; }`,
    `${sel2("ov-done", "ov-draft")} { text-decoration-color: ${spec.muted}; }`,
    spec.findCss ? `${sel("ov-find")} { ${spec.findCss} }` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

export function ensureHighlightStyles(colors?: HighlightColorTokens): void {
  const existing = document.getElementById("__pair_hl_styles__");
  if (existing && !colors) return;
  const p = { ...DEFAULT_HL, ...colors };
  const light: HighlightThemeSpec = {
    note: `var(--note, ${p.lightNote})`,
    ask: `var(--accent, ${p.lightAccent})`,
    pcts: [26, 18, 44, 32],
    muted: "#7c7f93",
  };
  const dark: HighlightThemeSpec = {
    note: `var(--note, ${p.darkNote})`,
    ask: `var(--accent, ${p.darkAccent})`,
    pcts: [22, 22, 36, 34],
    muted: "#9399b2",
    findCss:
      "background-color: #f59e0b; color: #17120a; text-decoration-color: #fde68a;",
  };
  const baseUnderline =
    "text-decoration: underline; text-decoration-thickness: 1.5px; text-underline-offset: 3px;";
  const style = existing ?? document.createElement("style");
  style.id = "__pair_hl_styles__";
  style.textContent = [
    `::highlight(ov-note), ::highlight(ov-ask), ::highlight(ov-active-note), ::highlight(ov-active-ask) { ${baseUnderline} }`,
    "::highlight(ov-done) { text-decoration: underline dotted; text-decoration-thickness: 1.5px; text-underline-offset: 3px; }",
    "::highlight(ov-draft) { text-decoration: underline dashed; text-decoration-thickness: 1.5px; text-underline-offset: 3px; }",
    "::highlight(ov-find) { background-color: #ff9632; color: #1a1105; text-decoration: underline; text-decoration-color: #d97706; text-decoration-thickness: 2px; text-underline-offset: 2px; }",
    buildThemedHighlightRules("", light),
    `@media (prefers-color-scheme: dark) {\n${buildThemedHighlightRules("", dark)}\n}`,
    buildThemedHighlightRules(':root[data-theme="light" i]', light),
    buildThemedHighlightRules(":root.light", light),
    buildThemedHighlightRules(':root[data-theme="dark" i]', dark),
    buildThemedHighlightRules(":root.dark", dark),
  ].join("\n");
  if (!existing) document.head.append(style);
}

export function splitCodeViewRanges(range: Range): Range[] {
  const anc = range.commonAncestorContainer;
  const codeBlock = (anc instanceof Element ? anc : anc.parentElement)?.closest(
    ".pk-code",
  );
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

function resolveItemRanges(
  anchor: Note["anchor"],
  currentRoute: string | undefined,
  artifactId?: string,
): Range[] {
  if (
    anchor.kind !== "text" ||
    (currentRoute !== undefined &&
      !anchorMatchesRoute(anchor, currentRoute, artifactId)) ||
    !isAnchorVisibleInDom(anchor)
  ) {
    return [];
  }
  const range = resolveTextAnchor(anchor);
  return range ? splitCodeViewRanges(range) : [];
}

function noteHighlightBucket(note: Note, emphasized: boolean): HighlightName {
  if (emphasized) return "ov-active-note";
  if (note.draft) return "ov-draft";
  return note.submittedIn ? "ov-done" : "ov-note";
}

function threadHighlightBucket(
  thread: Thread,
  emphasized: boolean,
): HighlightName {
  if (emphasized) return "ov-active-ask";
  return thread.resolved ? "ov-done" : "ov-ask";
}

function applyHighlightBuckets(buckets: Record<HighlightName, Range[]>): void {
  if (
    typeof CSS === "undefined" ||
    !("highlights" in CSS) ||
    typeof Highlight === "undefined"
  ) {
    return;
  }
  for (const name of HIGHLIGHT_NAMES) {
    const ranges = buckets[name];
    if (ranges.length > 0) CSS.highlights.set(name, new Highlight(...ranges));
    else CSS.highlights.delete(name);
  }
}

export function paintHighlights(options: {
  notes: readonly Note[];
  threads: readonly Thread[];
  activeId: string | null;
  hoveredId?: string | null;
  currentRoute?: string;
  artifactId?: string;
}): PaintedRange[] {
  const buckets: Record<HighlightName, Range[]> = {
    "ov-note": [],
    "ov-ask": [],
    "ov-active-note": [],
    "ov-active-ask": [],
    "ov-done": [],
    "ov-draft": [],
  };
  const painted: PaintedRange[] = [];
  const isEmph = (id: string): boolean =>
    id === options.activeId || id === options.hoveredId;

  const pushItem = (entry: {
    itemType: "note" | "thread";
    itemId: string;
    ranges: readonly Range[];
    bucket: HighlightName;
  }): void => {
    for (const range of entry.ranges) {
      painted.push({ itemType: entry.itemType, itemId: entry.itemId, range });
    }
    buckets[entry.bucket].push(...entry.ranges);
  };

  for (const note of options.notes) {
    const ranges = resolveItemRanges(
      note.anchor,
      options.currentRoute,
      options.artifactId,
    );
    if (ranges.length > 0) {
      pushItem({
        itemType: "note",
        itemId: note.id,
        ranges,
        bucket: noteHighlightBucket(note, isEmph(note.id)),
      });
    }
  }
  for (const thread of options.threads) {
    const ranges = resolveItemRanges(
      thread.anchor,
      options.currentRoute,
      options.artifactId,
    );
    if (ranges.length > 0) {
      pushItem({
        itemType: "thread",
        itemId: thread.id,
        ranges,
        bucket: threadHighlightBucket(thread, isEmph(thread.id)),
      });
    }
  }
  applyHighlightBuckets(buckets);
  return painted;
}

export function hitTestPaintedRange(
  painted: readonly PaintedRange[],
  clientX: number,
  clientY: number,
): PaintedRange | null {
  for (let i = painted.length - 1; i >= 0; i -= 1) {
    const item = painted[i];
    if (!item) continue;
    for (const rect of item.range.getClientRects()) {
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
const FIND_SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE"]);
let activeFindCleanup: (() => void) | null = null;

function isSkippedFindNode(
  node: Node,
  hostElement: HTMLElement | null,
): boolean {
  if (hostElement?.contains(node)) return true;
  for (let el = node.parentElement; el; el = el.parentElement) {
    if (
      FIND_SKIP_TAGS.has(el.tagName) ||
      el.hidden ||
      el.getAttribute("aria-hidden") === "true"
    ) {
      return true;
    }
  }
  return false;
}

function findTextRangeForNeedle(
  needle: string,
  hostElement: HTMLElement | null,
): Range | null {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (isSkippedFindNode(node, hostElement)) continue;
    const idx = (node.nodeValue ?? "").toLowerCase().indexOf(needle);
    const rect = idx >= 0 ? node.parentElement?.getBoundingClientRect() : null;
    if (rect && rect.width > 0 && rect.height > 0) {
      const range = document.createRange();
      range.setStart(node, idx);
      range.setEnd(node, idx + needle.length);
      return range;
    }
  }
  return null;
}

function findMatchingDocumentRange(
  query: string,
  hostElement: HTMLElement | null,
): Range | null {
  if (typeof document === "undefined" || !document.body) return null;
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return null;
  const needles = [trimmed];
  for (const term of extractSearchTerms(trimmed)) {
    const lower = term.toLowerCase();
    if (lower.length >= 2 && !needles.includes(lower)) needles.push(lower);
  }
  for (const needle of needles) {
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
    return window.setTimeout(clearFindPulse, 2800);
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
  let unsubMutations: (() => void) | null = null;
  let waitTimer: number | null = null;
  let pulseTimer: number | null = null;
  let rafId: number | null = null;

  const stopWaiting = (): void => {
    unsubMutations?.();
    unsubMutations = null;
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
  unsubMutations = subscribeHostMutations(
    () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        attempt();
      });
    },
    { scope: "body", types: ["childList"] },
  );
  waitTimer = window.setTimeout(() => {
    waitTimer = null;
    attempt();
    stopWaiting();
  }, 2400);
}
