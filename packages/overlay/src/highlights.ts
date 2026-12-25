/**
 * CSS Custom Highlight API light/dark style injection, range painting,
 * and pointer hit-testing for anchored text notes and threads.
 */
import type { Note, Thread } from "@ryansaxe/pair-protocol/overlay-types";
import type { HighlightColorTokens } from "@ryansaxe/pair-protocol/user-theme";
import { isAnchorVisibleInDom, resolveTextAnchor } from "./anchors.ts";
import { setHighlight } from "./highlightRegistry.ts";
import { anchorMatchesRoute } from "./route.ts";

export interface PaintedRange {
  itemType: "note" | "thread";
  itemId: string;
  range: Range;
}

const HIGHLIGHT_NAMES = [
  "ov-note",
  "ov-ask",
  "ov-active-note",
  "ov-active-ask",
  "ov-done",
  "ov-draft",
] as const;

type HighlightName = (typeof HIGHLIGHT_NAMES)[number];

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
  const tint = (name: string, color: string, pct: number): string =>
    `${sel(name)} { background-color: color-mix(in srgb, ${color} ${pct}%, transparent); text-decoration-color: ${color}; }`;
  const [n1, a1, n2, a2] = spec.pcts;
  return [
    tint("ov-note", spec.note, n1),
    tint("ov-ask", spec.ask, a1),
    tint("ov-active-note", spec.note, n2),
    tint("ov-active-ask", spec.ask, a2),
    `${sel("ov-done")}, ${sel("ov-draft")} { text-decoration-color: ${spec.muted}; }`,
    spec.findCss ? `${sel("ov-find")} { ${spec.findCss} }` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

const resolveColors = (colors: HighlightColorTokens = {}) => ({
  lightNote: colors.lightNote ?? DEFAULT_HL.lightNote,
  darkNote: colors.darkNote ?? DEFAULT_HL.darkNote,
  lightAccent: colors.lightAccent ?? DEFAULT_HL.lightAccent,
  darkAccent: colors.darkAccent ?? DEFAULT_HL.darkAccent,
});

export function ensureHighlightStyles(colors?: HighlightColorTokens): void {
  const existing = document.getElementById("__pair_hl_styles__");
  if (existing && !colors) return;
  const p = resolveColors(colors);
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

export function paintHighlights(options: {
  notes: readonly Note[];
  threads: readonly Thread[];
  activeId: string | null;
  hoveredId?: string | null;
  currentRoute?: string;
  artifactId?: string;
}): PaintedRange[] {
  const buckets = new Map<HighlightName, Range[]>();
  const painted: PaintedRange[] = [];
  const paint = (
    itemType: PaintedRange["itemType"],
    item: Note | Thread,
    bucket: HighlightName,
  ): void => {
    const ranges = resolveItemRanges(
      item.anchor,
      options.currentRoute,
      options.artifactId,
    );
    for (const range of ranges) {
      painted.push({ itemType, itemId: item.id, range });
    }
    buckets.set(bucket, [...(buckets.get(bucket) ?? []), ...ranges]);
  };
  const isEmph = (id: string): boolean =>
    id === options.activeId || id === options.hoveredId;

  for (const note of options.notes) {
    paint("note", note, noteHighlightBucket(note, isEmph(note.id)));
  }
  for (const thread of options.threads) {
    paint("thread", thread, threadHighlightBucket(thread, isEmph(thread.id)));
  }
  for (const name of HIGHLIGHT_NAMES) {
    setHighlight(name, buckets.get(name) ?? []);
  }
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
