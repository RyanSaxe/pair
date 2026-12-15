/**
 * Zero-DOM-mutation inline diff & compare engine. Loads a baseline same-origin
 * revision inside a temporary hidden iframe (supporting both static HTML and
 * hydrated TSX via #__pair_tsx_root__), extracts visible text blocks, aligns
 * blocks and computes word-level LCS diffs, and paints highlights via the CSS
 * Custom Highlight API (::highlight(pair-cmp-ins) / ::highlight(pair-cmp-focus)).
 */
import type { OverlayOutlineConfig } from "@ryansaxe/pair-protocol/overlay-types";
import { OVERLAY_HOST_ID } from "./chromeIgnore.ts";

export type CompareChangeKind = "added" | "changed" | "removed";

export interface WasRun {
  readonly id: string;
  readonly text: string;
  readonly deleted: boolean;
}

export interface CompareChange {
  readonly id: string;
  readonly el: HTMLElement;
  readonly kind: CompareChangeKind;
  readonly ranges: readonly Range[];
  readonly wasRuns: readonly WasRun[];
}

export interface CompareRequest {
  readonly baseHref: string;
  readonly baseLabel: string;
}

interface WordToken {
  readonly word: string;
  readonly node: Node;
  readonly start: number;
  readonly end: number;
}

interface BaseBlock {
  readonly key: string | null;
  readonly tag: string;
  readonly text: string;
  readonly words: readonly string[];
}

interface LiveBlock extends BaseBlock {
  readonly el: HTMLElement;
  readonly tokens: readonly WordToken[];
}

const COMPARE_STYLE_ID = "__pair_cmp_hl_styles__";
const COMPARE_HL_INS = "pair-cmp-ins";
const COMPARE_HL_FOCUS = "pair-cmp-focus";
const COMPARE_TIMEOUT_MS = 2000;
const TSX_POLL_MS = 35;
const MAX_LCS_TOKENS = 400;

const BLOCK_SELECTOR =
  "h1, h2, h3, h4, h5, h6, p, li, tr, pre, blockquote, dt, dd, figcaption, [data-b]";
const SKIP_ANCESTOR_SELECTOR = [
  `#${OVERLAY_HOST_ID}`,
  "[data-pair-ignore]",
  "script",
  "style",
  "noscript",
  "template",
  "dialog:not([open])",
  "[hidden]",
  '[aria-hidden="true"]',
].join(", ");

const LIGHT_OK = "#40a02b";
const DARK_OK = "#a6e3a1";

export function ensureCompareHighlightStyles(): void {
  if (typeof document === "undefined") return;
  if (document.getElementById(COMPARE_STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = COMPARE_STYLE_ID;
  style.textContent = `
::highlight(${COMPARE_HL_INS}) {
  background-color: color-mix(in srgb, ${LIGHT_OK} 24%, transparent);
}
::highlight(${COMPARE_HL_FOCUS}) {
  background-color: color-mix(in srgb, ${LIGHT_OK} 44%, transparent);
}
@media (prefers-color-scheme: dark) {
  ::highlight(${COMPARE_HL_INS}) {
    background-color: color-mix(in srgb, ${DARK_OK} 24%, transparent);
  }
  ::highlight(${COMPARE_HL_FOCUS}) {
    background-color: color-mix(in srgb, ${DARK_OK} 44%, transparent);
  }
}
:root[data-theme="light" i] ::highlight(${COMPARE_HL_INS}),
:root.light ::highlight(${COMPARE_HL_INS}) {
  background-color: color-mix(in srgb, ${LIGHT_OK} 24%, transparent);
}
:root[data-theme="light" i] ::highlight(${COMPARE_HL_FOCUS}),
:root.light ::highlight(${COMPARE_HL_FOCUS}) {
  background-color: color-mix(in srgb, ${LIGHT_OK} 44%, transparent);
}
:root[data-theme="dark" i] ::highlight(${COMPARE_HL_INS}),
:root.dark ::highlight(${COMPARE_HL_INS}) {
  background-color: color-mix(in srgb, ${DARK_OK} 24%, transparent);
}
:root[data-theme="dark" i] ::highlight(${COMPARE_HL_FOCUS}),
:root.dark ::highlight(${COMPARE_HL_FOCUS}) {
  background-color: color-mix(in srgb, ${DARK_OK} 44%, transparent);
}
`;
  (document.head ?? document.documentElement).append(style);
}

function supportsCssHighlights(): boolean {
  return (
    typeof CSS !== "undefined" &&
    "highlights" in CSS &&
    typeof Highlight !== "undefined"
  );
}

export function clearCompareHighlights(): void {
  if (!supportsCssHighlights()) return;
  CSS.highlights.delete(COMPARE_HL_INS);
  CSS.highlights.delete(COMPARE_HL_FOCUS);
}

export function paintCompareHighlights(
  changes: readonly CompareChange[],
  activeIndex: number,
): void {
  if (!supportsCssHighlights()) return;
  ensureCompareHighlightStyles();
  clearCompareHighlights();
  if (changes.length === 0) return;
  const allRanges: Range[] = [];
  for (const change of changes) {
    for (const range of change.ranges) allRanges.push(range);
  }
  if (allRanges.length > 0) {
    const ins = new Highlight(...allRanges);
    ins.priority = 1;
    CSS.highlights.set(COMPARE_HL_INS, ins);
  }
  const active = changes[activeIndex];
  if (active && active.ranges.length > 0) {
    const focus = new Highlight(...active.ranges);
    focus.priority = 2;
    CSS.highlights.set(COMPARE_HL_FOCUS, focus);
  }
}

export function isSameOriginHref(href: string): string | null {
  try {
    const url = new URL(href, window.location.href);
    if (url.origin !== window.location.origin) return null;
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.href;
  } catch {
    return null;
  }
}

function sanitizeIframeHref(baseHref: string): string | null {
  const resolved = isSameOriginHref(baseHref);
  if (!resolved) return null;
  const url = new URL(resolved);
  url.searchParams.delete("compare");
  url.searchParams.delete("compare_href");
  url.searchParams.delete("compare_label");
  return url.href;
}

export function buildCompareQueryHref(
  targetHref: string,
  revision: number,
): string {
  try {
    const url = new URL(targetHref, window.location.href);
    url.searchParams.delete("rev");
    url.searchParams.set("compare", String(revision));
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    const sep = targetHref.includes("?") ? "&" : "?";
    return `${targetHref}${sep}compare=${revision}`;
  }
}

export function stripCompareQueryParams(): void {
  try {
    const url = new URL(window.location.href);
    const hadCompare =
      url.searchParams.has("compare") ||
      url.searchParams.has("compare_href") ||
      url.searchParams.has("compare_label");
    if (!hadCompare) return;
    url.searchParams.delete("compare");
    url.searchParams.delete("compare_href");
    url.searchParams.delete("compare_label");
    window.history.replaceState(
      window.history.state,
      "",
      `${url.pathname}${url.search}${url.hash}`,
    );
  } catch {
    // Ignore history API errors in restricted contexts
  }
}

function findRevisionHref(
  outline: OverlayOutlineConfig | undefined,
  revNum: number,
): string {
  const currentPage =
    outline?.pages.find((p) => p.current) ?? outline?.pages[0];
  const entry = currentPage?.revisions.find((r) => r.revision === revNum);
  if (entry) return entry.href;
  const url = new URL(window.location.href);
  url.searchParams.delete("compare");
  url.searchParams.delete("compare_href");
  url.searchParams.delete("compare_label");
  url.searchParams.set("rev", String(revNum));
  return `${url.pathname}${url.search}`;
}

export function resolveInitialCompareParams(
  search: string,
  outline?: OverlayOutlineConfig,
): CompareRequest | null {
  const params = new URLSearchParams(search);
  const rawHref = params.get("compare_href");
  if (rawHref) {
    const label = params.get("compare_label")?.trim() || "previous";
    return { baseHref: rawHref, baseLabel: label };
  }
  const rawRev = params.get("compare");
  if (!rawRev || !/^\d+$/.test(rawRev)) return null;
  const revNum = Number(rawRev);
  if (!Number.isSafeInteger(revNum) || revNum <= 0) return null;
  return {
    baseHref: findRevisionHref(outline, revNum),
    baseLabel: `v${revNum}`,
  };
}

function matchesAnySelector(
  el: Element,
  selectors: readonly string[],
): boolean {
  for (const sel of selectors) {
    try {
      if (el.closest(sel) !== null) return true;
    } catch {
      // Ignore invalid host ignore selectors
    }
  }
  return false;
}

function isHiddenByStyle(el: Element, win: Window | null): boolean {
  if (!win) return false;
  const cs = win.getComputedStyle(el);
  return cs.display === "none" || cs.visibility === "hidden";
}

function hasDirectTextContent(el: Element): boolean {
  for (const child of Array.from(el.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE && (child.textContent ?? "").trim()) {
      return true;
    }
  }
  return false;
}

function hasNestedBlockCandidate(el: Element): boolean {
  if (el.tagName === "TR") return false;
  return el.querySelector(BLOCK_SELECTOR) !== null;
}

function shouldSkipBlockElement(
  el: Element,
  win: Window | null,
  ignoreSelectors: readonly string[],
): boolean {
  if (el.closest(SKIP_ANCESTOR_SELECTOR) !== null) return true;
  if (ignoreSelectors.length > 0 && matchesAnySelector(el, ignoreSelectors)) {
    return true;
  }
  if (isHiddenByStyle(el, win)) return true;
  if (hasNestedBlockCandidate(el) && !hasDirectTextContent(el)) return true;
  return false;
}

function collectWordTokens(el: Element, doc: Document): WordToken[] {
  const tokens: WordToken[] = [];
  const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    const parent = node.parentElement;
    const skipped =
      parent !== null && parent.closest(SKIP_ANCESTOR_SELECTOR) !== null;
    if (node.nodeType === Node.TEXT_NODE && !skipped) {
      const text = node.nodeValue ?? "";
      for (const match of text.matchAll(/\S+/g)) {
        const start = match.index ?? 0;
        const word = match[0];
        tokens.push({ word, node, start, end: start + word.length });
      }
    }
    node = walker.nextNode();
  }
  return tokens;
}

function blockKey(el: Element): string | null {
  const dataB = el.getAttribute("data-b")?.trim();
  if (dataB) return `b:${dataB}`;
  const id = el.getAttribute("id")?.trim();
  if (id) return `id:${id}`;
  return null;
}

function extractBaseBlocks(
  doc: Document,
  ignoreSelectors: readonly string[],
): BaseBlock[] {
  const root = doc.body ?? doc.documentElement;
  if (!root) return [];
  const win = doc.defaultView;
  const blocks: BaseBlock[] = [];
  const candidates = Array.from(root.querySelectorAll(BLOCK_SELECTOR));
  for (const el of candidates) {
    if (shouldSkipBlockElement(el, win, ignoreSelectors)) continue;
    const tokens = collectWordTokens(el, doc);
    if (tokens.length === 0) continue;
    const words = tokens.map((t) => t.word);
    blocks.push({
      key: blockKey(el),
      tag: el.tagName,
      text: words.join(" "),
      words,
    });
  }
  return blocks;
}

function extractLiveBlocks(
  doc: Document,
  ignoreSelectors: readonly string[],
): LiveBlock[] {
  const root = doc.body ?? doc.documentElement;
  if (!root) return [];
  const win = doc.defaultView;
  const blocks: LiveBlock[] = [];
  const candidates = Array.from(root.querySelectorAll(BLOCK_SELECTOR));
  for (const el of candidates) {
    if (!(el instanceof HTMLElement)) continue;
    if (shouldSkipBlockElement(el, win, ignoreSelectors)) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) continue;
    const tokens = collectWordTokens(el, doc);
    if (tokens.length === 0) continue;
    const words = tokens.map((t) => t.word);
    blocks.push({
      el,
      key: blockKey(el),
      tag: el.tagName,
      text: words.join(" "),
      words,
      tokens,
    });
  }
  return blocks;
}

function computeLcsTable(
  aLen: number,
  bLen: number,
  isEqual: (ai: number, bi: number) => boolean,
): Uint16Array[] {
  const table = Array.from(
    { length: aLen + 1 },
    () => new Uint16Array(bLen + 1),
  );
  for (let i = aLen - 1; i >= 0; i -= 1) {
    const row = table[i];
    const nextRow = table[i + 1];
    if (!row || !nextRow) continue;
    for (let j = bLen - 1; j >= 0; j -= 1) {
      if (isEqual(i, j)) {
        row[j] = (nextRow[j + 1] ?? 0) + 1;
      } else {
        row[j] = Math.max(nextRow[j] ?? 0, row[j + 1] ?? 0);
      }
    }
  }
  return table;
}

function backtrackLcs(
  table: readonly Uint16Array[],
  dims: { aLen: number; bLen: number },
  isEqual: (ai: number, bi: number) => boolean,
): { keepA: Set<number>; keepB: Set<number>; pairs: Array<[number, number]> } {
  const keepA = new Set<number>();
  const keepB = new Set<number>();
  const pairs: Array<[number, number]> = [];
  let i = 0;
  let j = 0;
  while (i < dims.aLen && j < dims.bLen) {
    if (isEqual(i, j)) {
      keepA.add(i);
      keepB.add(j);
      pairs.push([i, j]);
      i += 1;
      j += 1;
    } else if ((table[i + 1]?.[j] ?? 0) >= (table[i]?.[j + 1] ?? 0)) {
      i += 1;
    } else {
      j += 1;
    }
  }
  return { keepA, keepB, pairs };
}

export function diffWordSequences(
  baseWords: readonly string[],
  currWords: readonly string[],
): { keepBase: Set<number>; keepCurr: Set<number> } {
  if (baseWords.length > MAX_LCS_TOKENS || currWords.length > MAX_LCS_TOKENS) {
    return { keepBase: new Set(), keepCurr: new Set() };
  }
  const eq = (i: number, j: number): boolean => baseWords[i] === currWords[j];
  const table = computeLcsTable(baseWords.length, currWords.length, eq);
  const { keepA, keepB } = backtrackLcs(
    table,
    { aLen: baseWords.length, bLen: currWords.length },
    eq,
  );
  return { keepBase: keepA, keepCurr: keepB };
}

export function buildWasRuns(
  baseWords: readonly string[],
  keepBase: ReadonlySet<number>,
): WasRun[] {
  const runs: WasRun[] = [];
  for (let i = 0; i < baseWords.length; i += 1) {
    const word = baseWords[i];
    if (word === undefined) continue;
    const deleted = !keepBase.has(i);
    const prev = runs.at(-1);
    if (prev && prev.deleted === deleted) {
      runs[runs.length - 1] = {
        id: prev.id,
        text: `${prev.text} ${word}`,
        deleted,
      };
    } else {
      runs.push({ id: `r-${runs.length}`, text: word, deleted });
    }
  }
  return runs;
}

function canExtendTokenGroup(
  prevGroup: readonly number[] | undefined,
  tokens: readonly WordToken[],
  index: number,
): boolean {
  const prevIdx = prevGroup?.at(-1);
  if (prevIdx !== index - 1) return false;
  const prevTok = tokens[prevIdx];
  const currTok = tokens[index];
  return (
    prevTok !== undefined &&
    currTok !== undefined &&
    prevTok.node === currTok.node
  );
}

function groupChangedTokenIndices(
  tokens: readonly WordToken[],
  keepCurr: ReadonlySet<number>,
): number[][] {
  const groups: number[][] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    if (keepCurr.has(i)) continue;
    const prevGroup = groups.at(-1);
    if (prevGroup && canExtendTokenGroup(prevGroup, tokens, i)) {
      prevGroup.push(i);
    } else {
      groups.push([i]);
    }
  }
  return groups;
}

function rangeForTokenGroup(
  tokens: readonly WordToken[],
  group: readonly number[],
): Range | null {
  const first = group[0];
  const last = group.at(-1);
  const a = first === undefined ? undefined : tokens[first];
  const z = last === undefined ? undefined : tokens[last];
  if (!a || !z) return null;
  const range = document.createRange();
  range.setStart(a.node, a.start);
  range.setEnd(z.node, z.end);
  return range;
}

function buildRangesFromTokens(
  tokens: readonly WordToken[],
  keepCurr: ReadonlySet<number>,
): Range[] {
  const ranges: Range[] = [];
  for (const group of groupChangedTokenIndices(tokens, keepCurr)) {
    const range = rangeForTokenGroup(tokens, group);
    if (range) ranges.push(range);
  }
  return ranges;
}

function buildFallbackRanges(tokens: readonly WordToken[]): Range[] {
  return buildRangesFromTokens(tokens, new Set());
}

function buildChangedEntry(
  base: BaseBlock,
  live: LiveBlock,
  idx: number,
): CompareChange {
  const { keepBase, keepCurr } = diffWordSequences(base.words, live.words);
  const diffRanges = buildRangesFromTokens(live.tokens, keepCurr);
  const ranges =
    diffRanges.length > 0 ? diffRanges : buildFallbackRanges(live.tokens);
  return {
    id: `chg-${idx}`,
    el: live.el,
    kind: "changed",
    ranges,
    wasRuns: buildWasRuns(base.words, keepBase),
  };
}

function wordSimilarity(a: readonly string[], b: readonly string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const setA = new Set(a);
  let overlap = 0;
  for (const w of b) {
    if (setA.has(w)) overlap += 1;
  }
  return (2 * overlap) / (a.length + b.length);
}

function findBestSimilarityMatch(
  base: BaseBlock,
  liveSlice: readonly LiveBlock[],
  usedLive: ReadonlySet<number>,
): number {
  let bestIdx = -1;
  let bestScore = 0.25;
  for (let j = 0; j < liveSlice.length; j += 1) {
    if (usedLive.has(j)) continue;
    const cand = liveSlice[j];
    if (!cand) continue;
    const bonus = cand.tag === base.tag ? 0.1 : 0;
    const score = wordSimilarity(base.words, cand.words) + bonus;
    if (score > bestScore) {
      bestScore = score;
      bestIdx = j;
    }
  }
  return bestIdx;
}

function collectUnpairedAdded(
  liveSlice: readonly LiveBlock[],
  usedLive: ReadonlySet<number>,
): CompareChange[] {
  const added: CompareChange[] = [];
  for (let j = 0; j < liveSlice.length; j += 1) {
    if (usedLive.has(j)) continue;
    const live = liveSlice[j];
    if (!live) continue;
    added.push({
      id: `add-${j}`,
      el: live.el,
      kind: "added",
      ranges: buildFallbackRanges(live.tokens),
      wasRuns: [],
    });
  }
  return added;
}

function collectUnpairedRemoved(
  baseSlice: readonly BaseBlock[],
  pairedBase: ReadonlySet<number>,
  fallbackAnchor: HTMLElement | null,
): CompareChange[] {
  if (!fallbackAnchor) return [];
  const removed: CompareChange[] = [];
  for (let i = 0; i < baseSlice.length; i += 1) {
    if (pairedBase.has(i)) continue;
    const base = baseSlice[i];
    if (!base) continue;
    removed.push({
      id: `rem-${i}`,
      el: fallbackAnchor,
      kind: "removed",
      ranges: [],
      wasRuns: buildWasRuns(base.words, new Set()),
    });
  }
  return removed;
}

function alignGapBlocks(
  baseSlice: readonly BaseBlock[],
  liveSlice: readonly LiveBlock[],
  anchorEl: HTMLElement | null,
): CompareChange[] {
  const out: CompareChange[] = [];
  const usedLive = new Set<number>();
  const pairedBase = new Set<number>();
  const sameShape =
    baseSlice.length === liveSlice.length &&
    baseSlice.every((b, idx) => liveSlice[idx]?.tag === b.tag);

  for (let i = 0; i < baseSlice.length; i += 1) {
    const base = baseSlice[i];
    if (!base) continue;
    const matchIdx = sameShape
      ? i
      : findBestSimilarityMatch(base, liveSlice, usedLive);
    const live = matchIdx >= 0 ? liveSlice[matchIdx] : undefined;
    if (!live) continue;
    pairedBase.add(i);
    usedLive.add(matchIdx);
    out.push(buildChangedEntry(base, live, out.length));
  }

  out.push(...collectUnpairedAdded(liveSlice, usedLive));
  out.push(
    ...collectUnpairedRemoved(
      baseSlice,
      pairedBase,
      liveSlice[0]?.el ?? anchorEl,
    ),
  );
  return out;
}

function blocksAnchorMatch(a: BaseBlock, b: LiveBlock): boolean {
  if (a.key !== null && b.key !== null) return a.key === b.key;
  return a.tag === b.tag && a.text === b.text;
}

function pickGapAnchor(
  liveBlocks: readonly LiveBlock[],
  prevL: number,
  nextL: number,
): HTMLElement | null {
  return (
    liveBlocks[prevL - 1]?.el ??
    liveBlocks[nextL]?.el ??
    liveBlocks[0]?.el ??
    null
  );
}

function finalizeChanges(changes: readonly CompareChange[]): CompareChange[] {
  const sorted = changes.toSorted(
    (a, b) =>
      a.el.getBoundingClientRect().top - b.el.getBoundingClientRect().top,
  );
  return sorted.map((item, idx) => ({
    id: `cmp-${idx}`,
    el: item.el,
    kind: item.kind,
    ranges: item.ranges,
    wasRuns: item.wasRuns,
  }));
}

function diffBlocks(
  baseBlocks: readonly BaseBlock[],
  liveBlocks: readonly LiveBlock[],
): CompareChange[] {
  const eq = (i: number, j: number): boolean => {
    const a = baseBlocks[i];
    const b = liveBlocks[j];
    return a !== undefined && b !== undefined && blocksAnchorMatch(a, b);
  };
  const table = computeLcsTable(baseBlocks.length, liveBlocks.length, eq);
  const { pairs } = backtrackLcs(
    table,
    { aLen: baseBlocks.length, bLen: liveBlocks.length },
    eq,
  );

  const changes: CompareChange[] = [];
  let prevB = 0;
  let prevL = 0;
  const sentinel: Array<[number, number]> = [
    ...pairs,
    [baseBlocks.length, liveBlocks.length],
  ];

  for (const [nextB, nextL] of sentinel) {
    const baseGap = baseBlocks.slice(prevB, nextB);
    const liveGap = liveBlocks.slice(prevL, nextL);
    if (baseGap.length > 0 || liveGap.length > 0) {
      const anchorEl = pickGapAnchor(liveBlocks, prevL, nextL);
      changes.push(...alignGapBlocks(baseGap, liveGap, anchorEl));
    }
    const baseAnchor = baseBlocks[nextB];
    const liveAnchor = liveBlocks[nextL];
    if (baseAnchor && liveAnchor && baseAnchor.text !== liveAnchor.text) {
      changes.push(buildChangedEntry(baseAnchor, liveAnchor, changes.length));
    }
    prevB = nextB + 1;
    prevL = nextL + 1;
  }

  return finalizeChanges(changes);
}

function delayMs(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = window.setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        window.clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

function isBlankIframeDoc(iframe: HTMLIFrameElement): boolean {
  try {
    const href = iframe.contentWindow?.location.href;
    return !href || href === "about:blank";
  } catch {
    return false;
  }
}

function waitForIframeLoad(
  iframe: HTMLIFrameElement,
  deadlineMs: number,
  signal?: AbortSignal,
): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve(false);
      return;
    }
    const remaining = Math.max(50, deadlineMs - Date.now());
    let settled = false;
    const finish = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      iframe.removeEventListener("load", onLoad);
      iframe.removeEventListener("error", onError);
      resolve(ok);
    };
    const onLoad = (): void => {
      if (isBlankIframeDoc(iframe)) return;
      finish(true);
    };
    const onError = (): void => finish(false);
    const timer = window.setTimeout(() => finish(true), remaining);
    iframe.addEventListener("load", onLoad);
    iframe.addEventListener("error", onError, { once: true });
    signal?.addEventListener("abort", () => finish(false), { once: true });
  });
}

async function waitForTsxHydration(
  doc: Document,
  deadlineMs: number,
  signal?: AbortSignal,
): Promise<void> {
  const tsxRoot = doc.getElementById("__pair_tsx_root__");
  if (!tsxRoot) return;
  while (tsxRoot.children.length === 0 && Date.now() < deadlineMs) {
    if (signal?.aborted) return;
    await delayMs(TSX_POLL_MS, signal);
  }
  if (!signal?.aborted && Date.now() < deadlineMs) {
    await delayMs(20, signal);
  }
}

async function loadBaselineBlocks(options: {
  href: string;
  mountRoot: ShadowRoot | HTMLElement;
  ignoreSelectors: readonly string[];
  signal?: AbortSignal;
}): Promise<BaseBlock[]> {
  const iframe = document.createElement("iframe");
  iframe.setAttribute("aria-hidden", "true");
  iframe.tabIndex = -1;
  iframe.style.cssText =
    "position:fixed;left:-9999px;top:0;width:1024px;height:800px;opacity:0;pointer-events:none;border:0;";
  const deadlineMs = Date.now() + COMPARE_TIMEOUT_MS;
  const loadPromise = waitForIframeLoad(iframe, deadlineMs, options.signal);
  iframe.src = options.href;
  options.mountRoot.append(iframe);
  try {
    const loaded = await loadPromise;
    if (!loaded || options.signal?.aborted) return [];
    const doc = iframe.contentDocument;
    if (!doc) return [];
    await waitForTsxHydration(doc, deadlineMs, options.signal);
    if (options.signal?.aborted) return [];
    return extractBaseBlocks(doc, options.ignoreSelectors);
  } finally {
    iframe.remove();
  }
}

export async function runInlineCompare(options: {
  baseHref: string;
  hostElement?: HTMLElement;
  ignoreSelectors?: readonly string[];
  signal?: AbortSignal;
}): Promise<CompareChange[]> {
  const safeHref = sanitizeIframeHref(options.baseHref);
  if (!safeHref) return [];
  const mountRoot =
    options.hostElement?.shadowRoot ??
    document.documentElement ??
    document.body;
  const ignoreSelectors = options.ignoreSelectors ?? [];
  const baseBlocks = await loadBaselineBlocks({
    href: safeHref,
    mountRoot,
    ignoreSelectors,
    signal: options.signal,
  });
  if (options.signal?.aborted) return [];
  const liveBlocks = extractLiveBlocks(document, ignoreSelectors);
  return diffBlocks(baseBlocks, liveBlocks);
}
