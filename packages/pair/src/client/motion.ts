/** Motion shared by the sidebar, disclosures, and live server updates. */
import { EXIT_ATTR } from "./morph.ts";
import type { MorphHooks } from "./morph.ts";

const EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
const NOTE_SELECTOR =
  ".pair-prog-note, .pair-loading-note, .pair-work-live-text";

const layoutAnimations = new WeakMap<HTMLElement, Animation>();

export function prefersReducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function cancelLayout(el: HTMLElement): void {
  const running = layoutAnimations.get(el);
  if (!running) return;
  layoutAnimations.delete(el);
  running.cancel();
  el.style.overflow = "";
}

/** Runs one layout animation per element. A new one replaces the last. */
function runLayout(
  el: HTMLElement,
  frames: [Keyframe, Keyframe],
  onFinish?: () => void,
): void {
  cancelLayout(el);
  el.style.overflow = "hidden";
  const [from, to] = frames;
  const animation = el.animate(
    [
      { boxSizing: "border-box", ...from },
      { boxSizing: "border-box", ...to },
    ],
    { duration: 200, easing: EASE },
  );
  layoutAnimations.set(el, animation);
  animation.addEventListener("finish", () => {
    if (layoutAnimations.get(el) !== animation) return;
    layoutAnimations.delete(el);
    el.style.overflow = "";
    onFinish?.();
  });
}

function fullFrame(el: HTMLElement, height: number): Keyframe {
  const { paddingTop, paddingBottom, marginTop, marginBottom } =
    getComputedStyle(el);
  return {
    height: `${height}px`,
    opacity: 1,
    paddingTop,
    paddingBottom,
    marginTop,
    marginBottom,
  };
}

/** Takes no room at all, cancelling the gap a flex parent would still leave. */
function collapsedFrame(el: HTMLElement): Keyframe {
  const parent = el.parentElement;
  const gap = parent ? Number.parseFloat(getComputedStyle(parent).rowGap) : 0;
  return {
    height: "0px",
    opacity: 0,
    paddingTop: "0px",
    paddingBottom: "0px",
    marginTop: "0px",
    marginBottom: `${-(gap || 0)}px`,
  };
}

function fadeIn(el: Element, transform: string): void {
  el.animate([{ opacity: 0.2, transform }, { opacity: 1 }], {
    duration: 180,
    easing: EASE,
  });
}

function washAccent(el: Element): void {
  const { backgroundColor } = getComputedStyle(el);
  const accent = { backgroundColor: "var(--accent-soft)" };
  el.animate([accent, { ...accent, offset: 0.25 }, { backgroundColor }], {
    duration: 850,
    easing: "ease-out",
  });
}

function animateChange(el: Element): void {
  if (el.matches(NOTE_SELECTOR)) {
    fadeIn(el, "translateY(3px)");
  } else if (el.matches("[data-work-badge]")) {
    fadeIn(el, "scale(0.88)");
  } else if (el.matches("[data-status], [data-state]")) {
    washAccent(el.querySelector(".pair-nav-row") ?? el);
    const mark = el.querySelector(":scope > :is(.pk-pulse, [class*='-ic'])");
    if (mark) fadeIn(mark, "scale(0.88)");
  }
}

function queryHtml(root: Element, selector: string): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(selector));
}

/** Glides or resizes an item from where it was before the morph. */
function settle(el: HTMLElement, prev: DOMRect): void {
  const { top, height } = el.getBoundingClientRect();
  const shift = prev.top - top;
  if (height === 0) return;
  if (Math.abs(shift) <= 1 && Math.abs(prev.height - height) <= 1) return;
  runLayout(el, [
    { height: `${prev.height}px`, transform: `translateY(${shift}px)` },
    { height: `${height}px`, transform: "none" },
  ]);
}

function enter(el: HTMLElement): void {
  runLayout(el, [collapsedFrame(el), fullFrame(el, el.offsetHeight)]);
  washAccent(el.querySelector(".pair-nav-row") ?? el);
}

function leave(el: HTMLElement, height: number): void {
  runLayout(el, [fullFrame(el, height), collapsedFrame(el)], () => el.remove());
}

/** Walks in document order. Items inside a new item open with it. */
function animateItems(
  items: readonly HTMLElement[],
  before: ReadonlyMap<Element, DOMRect>,
): void {
  let entered: HTMLElement | null = null;
  for (const el of items) {
    const prev = before.get(el);
    if (prev) settle(el, prev);
    else if (el.offsetHeight > 0 && !entered?.contains(el)) {
      enter(el);
      entered = el;
    }
  }
}

export interface MorphMotion {
  readonly hooks: MorphHooks;
  readonly play: () => void;
}

/**
 * Measures `items` before a morph, then animates each one from where it was:
 * new items open up, removed ones close, and the rest glide or resize. Items
 * animate in document order, so each measures against its settled neighbours.
 */
export function trackMotion(root: Element, items: string): MorphMotion {
  for (const exiting of queryHtml(root, `[${EXIT_ATTR}]`)) exiting.remove();
  if (prefersReducedMotion()) return { hooks: {}, play: () => {} };
  const before = new Map<Element, DOMRect>();
  for (const el of queryHtml(root, items)) {
    const rect = el.getBoundingClientRect();
    if (rect.height > 0) before.set(el, rect);
  }
  const exiting: HTMLElement[] = [];
  const changed = new Set<Element>();

  return {
    hooks: {
      onChange: (el) => changed.add(el),
      onRemove(el) {
        if (!(el instanceof HTMLElement) || !before.has(el)) return false;
        el.setAttribute(EXIT_ATTR, "1");
        el.removeAttribute("id");
        el.inert = true;
        exiting.push(el);
        return true;
      },
    },
    play() {
      for (const el of exiting) leave(el, before.get(el)?.height ?? 0);
      const live = queryHtml(root, items).filter(
        (el) => !el.closest(`[${EXIT_ATTR}]`),
      );
      live.forEach(cancelLayout);
      animateItems(live, before);
      for (const el of changed) if (el.isConnected) animateChange(el);
    },
  };
}

/** Swaps a region's contents, easing from the height it had before. */
export function animateSwap(el: HTMLElement, fromHeight: number): void {
  cancelLayout(el);
  if (prefersReducedMotion() || fromHeight === 0) return;
  runLayout(el, [
    { height: `${fromHeight}px`, opacity: 0, transform: "translateY(4px)" },
    { height: `${el.offsetHeight}px`, opacity: 1, transform: "none" },
  ]);
}

export function toggleHeight(el: HTMLElement, open: boolean): void {
  const from = el.offsetHeight;
  el.hidden = false;
  cancelLayout(el);
  const setOpen = (): void => {
    el.hidden = !open;
  };
  if (prefersReducedMotion()) {
    setOpen();
    return;
  }
  runLayout(
    el,
    [
      { height: `${from}px`, opacity: open ? 0 : 1 },
      { height: `${open ? el.offsetHeight : 0}px`, opacity: open ? 1 : 0 },
    ],
    setOpen,
  );
}

/** Animates a `<details>` toggle. Returns false to let the browser do it. */
export function animateDetails(
  details: HTMLDetailsElement,
  summary: HTMLElement,
): boolean {
  if (prefersReducedMotion()) return false;
  const from = details.offsetHeight;
  const { animating } = details.dataset;
  const open = animating ? animating === "closing" : !details.open;
  cancelLayout(details);
  details.open = true;
  details.dataset.animating = open ? "opening" : "closing";
  const border = details.offsetHeight - details.clientHeight;
  const to = open ? details.offsetHeight : summary.offsetHeight + border;
  runLayout(details, [{ height: `${from}px` }, { height: `${to}px` }], () => {
    details.open = open;
    delete details.dataset.animating;
  });
  return true;
}
