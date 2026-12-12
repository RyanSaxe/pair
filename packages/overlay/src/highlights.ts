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
import { resolveAnchorElement, resolveTextAnchor } from "./anchors.ts";
import { anchorMatchesRoute } from "./route.ts";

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
  lightNote: "#df8e1d",
  darkNote: "#f9e2af",
  lightAccent: "#1e66f5",
  darkAccent: "#89b4fa",
} as const;

export function ensureHighlightStyles(colors?: HighlightColorTokens): void {
  const existing = document.getElementById("__pair_hl_styles__");
  if (existing && !colors) return;
  const palette = { ...DEFAULT_HL, ...colors };
  const lightNote = palette.lightNote;
  const darkNote = palette.darkNote;
  const lightAsk = palette.lightAccent;
  const darkAsk = palette.darkAccent;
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
  background-color: color-mix(in srgb, ${lightNote} 10%, transparent) !important;
  border-radius: 10px;
}
[data-pair-active-target="ask"] {
  outline: 1.5px solid ${lightAsk} !important;
  outline-offset: 4px !important;
  background-color: color-mix(in srgb, ${lightAsk} 10%, transparent) !important;
  border-radius: 10px;
}
@media (prefers-color-scheme: dark) {
  [data-pair-active-target="note"] {
    outline-color: ${darkNote} !important;
    background-color: color-mix(in srgb, ${darkNote} 12%, transparent) !important;
  }
  [data-pair-active-target="ask"] {
    outline-color: ${darkAsk} !important;
    background-color: color-mix(in srgb, ${darkAsk} 12%, transparent) !important;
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
:root[data-theme="dark" i] ::highlight(ov-done),
:root.dark ::highlight(ov-done),
:root[data-theme="dark" i] ::highlight(ov-draft),
:root.dark ::highlight(ov-draft) {
  text-decoration-color: #9399b2;
}
:root[data-theme="light" i] [data-pair-active-target="note"],
:root.light [data-pair-active-target="note"] {
  outline-color: ${lightNote} !important;
  background-color: color-mix(in srgb, ${lightNote} 10%, transparent) !important;
}
:root[data-theme="light" i] [data-pair-active-target="ask"],
:root.light [data-pair-active-target="ask"] {
  outline-color: ${lightAsk} !important;
  background-color: color-mix(in srgb, ${lightAsk} 10%, transparent) !important;
}
:root[data-theme="dark" i] [data-pair-active-target="note"],
:root.dark [data-pair-active-target="note"] {
  outline-color: ${darkNote} !important;
  background-color: color-mix(in srgb, ${darkNote} 12%, transparent) !important;
}
:root[data-theme="dark" i] [data-pair-active-target="ask"],
:root.dark [data-pair-active-target="ask"] {
  outline-color: ${darkAsk} !important;
  background-color: color-mix(in srgb, ${darkAsk} 12%, transparent) !important;
}
`;
  if (!existing) document.head.append(style);
}

/**
 * Applies a compositor-locked CSS outline directly on an active element target
 * so scrolling inside window or inner scroll panes never causes border drift.
 */
export function syncActiveElementTarget(
  anchor: Anchor | null,
  mode: "note" | "ask" | null,
): () => void {
  if (!anchor || anchor.kind !== "element" || !mode) {
    return () => undefined;
  }
  const el = resolveAnchorElement(anchor);
  if (!(el instanceof HTMLElement)) {
    return () => undefined;
  }
  el.dataset.pairActiveTarget = mode;
  return () => {
    if (el.dataset.pairActiveTarget === mode) {
      delete el.dataset.pairActiveTarget;
    }
  };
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

function classifyNote(
  note: Note,
  ranges: readonly Range[],
  ctx: { activeId: string | null; buckets: PaintBuckets },
): void {
  if (note.id === ctx.activeId) ctx.buckets.activeNote.push(...ranges);
  else if (note.draft) ctx.buckets.draft.push(...ranges);
  else if (note.submittedIn) ctx.buckets.done.push(...ranges);
  else ctx.buckets.note.push(...ranges);
}

function classifyThread(
  thread: Thread,
  ranges: readonly Range[],
  ctx: { activeId: string | null; buckets: PaintBuckets },
): void {
  if (thread.id === ctx.activeId) ctx.buckets.activeAsk.push(...ranges);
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
    !matchesOptionalRoute(anchor, currentRoute, artifactId)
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
  const ctx = { activeId: options.activeId, buckets };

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
