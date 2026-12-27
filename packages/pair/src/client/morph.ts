/**
 * Patches live DOM to match freshly rendered server markup, keeping every node
 * whose key survives, so focus, scroll, and open menus are never rebuilt.
 *
 * Attributes merge three ways: one changes only when the server's value differs
 * from the server's previous value. Anything the client set since, such as an
 * opened disclosure or the selected tab, stays as the reader left it.
 */
export const EXIT_ATTR = "data-morph-exit";

const STATE_ATTRS = new Set([
  "data-state",
  "data-status",
  "data-work-status",
  "data-latest",
]);

export interface MorphHooks {
  /** Return true to keep the live attribute instead of the server's value. */
  readonly keepAttribute?: (name: string, next: string | null) => boolean;
  /** Return true to take over removing the element, such as to animate it. */
  readonly onRemove?: (el: Element) => boolean;
  /** Called when an element's status or its own text changed. */
  readonly onChange?: (el: Element) => void;
  /** Called when an element's attributes, text, or children were mutated. */
  readonly onMutate?: (el: Element) => void;
}

type AttributeMap = ReadonlyMap<string, string>;

const serverAttributes = new WeakMap<Element, AttributeMap>();

function readAttributes(el: Element): AttributeMap {
  return new Map(Array.from(el.attributes, (attr) => [attr.name, attr.value]));
}

/** Records markup exactly as the server rendered it, before the client edits it. */
export function rememberServerMarkup(root: Element | null): void {
  if (!root) return;
  for (const el of [root, ...root.querySelectorAll("*")]) {
    serverAttributes.set(el, readAttributes(el));
  }
}

export function replaceServerHtml(root: Element, html: string): void {
  root.innerHTML = html;
  for (const child of root.children) rememberServerMarkup(child);
}

function setAttribute(el: Element, name: string, value: string | null): void {
  if (value === null) el.removeAttribute(name);
  else el.setAttribute(name, value);
  if (name === "checked" && el instanceof HTMLInputElement) {
    el.checked = value !== null;
  }
}

function morphAttributes(
  live: Element,
  next: Element,
  hooks: MorphHooks,
): void {
  const before = serverAttributes.get(live) ?? new Map<string, string>();
  const after = readAttributes(next);
  serverAttributes.set(live, after);
  for (const name of new Set([...before.keys(), ...after.keys()])) {
    const value = after.get(name) ?? null;
    if (before.get(name) === after.get(name)) continue;
    if (hooks.keepAttribute?.(name, value)) continue;
    setAttribute(live, name, value);
    hooks.onMutate?.(live);
    if (STATE_ATTRS.has(name)) hooks.onChange?.(live);
  }
}

function baseKey(node: Node): string {
  if (!(node instanceof Element)) return `#${node.nodeType}`;
  const key =
    node.getAttribute("data-key") ??
    node.getAttribute("data-proposal") ??
    node.getAttribute("href") ??
    node.classList[0] ??
    "";
  return `${node.tagName} ${key}`;
}

/** Keys children by identity, numbering siblings that share the same key. */
function keyChildren(parent: Node): Map<string, ChildNode> {
  const counts = new Map<string, number>();
  const keyed = new Map<string, ChildNode>();
  for (const child of parent.childNodes) {
    if (child instanceof Element && child.hasAttribute(EXIT_ATTR)) continue;
    const base = baseKey(child);
    const nth = counts.get(base) ?? 0;
    counts.set(base, nth + 1);
    keyed.set(`${base} ${nth}`, child);
  }
  return keyed;
}

function isSkippable(node: ChildNode): boolean {
  return !(node instanceof Element) || node.hasAttribute(EXIT_ATTR);
}

function morphNode(live: ChildNode, next: ChildNode, hooks: MorphHooks): void {
  if (live instanceof Element && next instanceof Element) {
    morphAttributes(live, next, hooks);
    morphChildren(live, next, hooks);
    return;
  }
  if (live.nodeValue === next.nodeValue) return;
  live.nodeValue = next.nodeValue;
  if (live.parentElement) {
    hooks.onMutate?.(live.parentElement);
    hooks.onChange?.(live.parentElement);
  }
}

function removeUnwanted(
  current: ReadonlyMap<string, ChildNode>,
  wanted: ReadonlyMap<string, ChildNode>,
  hooks: MorphHooks,
): void {
  for (const [key, node] of current) {
    if (wanted.has(key)) continue;
    if (node.parentElement) hooks.onMutate?.(node.parentElement);
    if (node instanceof Element && hooks.onRemove?.(node)) continue;
    node.remove();
  }
}

/**
 * Finds where the walk continues. It steps over text and exiting nodes, so a
 * surviving element never moves (which would drop its focus) just because
 * whitespace shifted around it.
 */
function advanceTo(match: ChildNode, from: ChildNode | null): ChildNode | null {
  let cursor = from;
  if (!(match instanceof Element)) return cursor;
  while (cursor && cursor !== match && isSkippable(cursor)) {
    cursor = cursor.nextSibling;
  }
  return cursor;
}

function morphChildren(live: Element, next: Node, hooks: MorphHooks): void {
  const wanted = keyChildren(next);
  const current = keyChildren(live);
  removeUnwanted(current, wanted, hooks);
  let cursor = live.firstChild;
  for (const [key, want] of wanted) {
    const match = current.get(key);
    if (!match) {
      if (want instanceof Element) rememberServerMarkup(want);
      live.insertBefore(want, cursor);
      hooks.onMutate?.(live);
      continue;
    }
    cursor = advanceTo(match, cursor);
    if (cursor === match) cursor = cursor.nextSibling;
    else {
      live.insertBefore(match, cursor);
      hooks.onMutate?.(live);
    }
    morphNode(match, want, hooks);
  }
}

export function morphHtml(
  root: Element,
  html: string,
  hooks: MorphHooks = {},
): void {
  const template = document.createElement("template");
  template.innerHTML = html;
  const active = document.activeElement;
  morphChildren(root, template.content, hooks);
  // Only a reordered ancestor can blur a node that is still in the document.
  if (
    active instanceof HTMLElement &&
    active !== document.activeElement &&
    root.contains(active)
  ) {
    active.focus({ preventScroll: true });
  }
}

/* Motion shared by the sidebar, disclosures, and live server updates. */
const EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
const NOTE_SELECTOR =
  ".pair-prog-note, .pair-loading-note, .pair-work-live-text, .pair-work-activity-latest";

type LayoutKind = "enter" | "settle" | "leave" | "other";

interface LayoutAnimationEntry {
  readonly animation: Animation;
  readonly kind: LayoutKind;
  readonly onCancel?: () => void;
}

interface LayoutOptions {
  readonly duration?: number;
  readonly fill?: FillMode;
  readonly kind?: LayoutKind;
  readonly onFinish?: () => void;
  readonly onCancel?: () => void;
}

interface MotionBox {
  readonly top: number;
  readonly height: number;
}

const layoutAnimations = new WeakMap<HTMLElement, LayoutAnimationEntry>();

export function prefersReducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function readScrollOffset(root: Element): number {
  const pane = root.closest(".pair-scroll");
  if (pane instanceof HTMLElement) {
    const oy = getComputedStyle(pane).overflowY;
    if (oy === "auto" || oy === "scroll") return pane.scrollTop;
  }
  if (root instanceof HTMLElement && root.scrollTop > 0) {
    return root.scrollTop;
  }
  return window.scrollY;
}

function readMotionBox(el: Element, scrollOffset: number): MotionBox {
  const rect = el.getBoundingClientRect();
  return { top: rect.top + scrollOffset, height: rect.height };
}

function cancelLayout(el: HTMLElement): void {
  const running = layoutAnimations.get(el);
  if (!running) return;
  layoutAnimations.delete(el);
  running.animation.cancel();
  el.style.overflow = "";
  running.onCancel?.();
}

/** Runs one layout animation per element. A new one replaces the last. */
function runLayout(
  el: HTMLElement,
  frames: [Keyframe, Keyframe],
  options: LayoutOptions = {},
): void {
  cancelLayout(el);
  el.style.overflow = "hidden";
  const [from, to] = frames;
  const animation = el.animate(
    [
      { boxSizing: "border-box", ...from },
      { boxSizing: "border-box", ...to },
    ],
    {
      duration: options.duration ?? 260,
      easing: EASE,
      ...(options.fill ? { fill: options.fill } : {}),
    },
  );
  layoutAnimations.set(el, {
    animation,
    kind: options.kind ?? "other",
    onCancel: options.onCancel,
  });
  const finish = (cancelled: boolean): void => {
    if (layoutAnimations.get(el)?.animation !== animation) return;
    layoutAnimations.delete(el);
    el.style.overflow = "";
    if (cancelled) options.onCancel?.();
    else options.onFinish?.();
  };
  animation.addEventListener("finish", () => finish(false), { once: true });
  animation.addEventListener("cancel", () => finish(true), { once: true });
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
function settle(el: HTMLElement, prev: MotionBox, scrollOffset: number): void {
  const { top, height } = readMotionBox(el, scrollOffset);
  const shift = prev.top - top;
  if (height === 0) return;
  if (Math.abs(shift) <= 1 && Math.abs(prev.height - height) <= 1) return;
  runLayout(
    el,
    [
      { height: `${prev.height}px`, transform: `translateY(${shift}px)` },
      { height: `${height}px`, transform: "none" },
    ],
    { kind: "settle" },
  );
}

function enter(el: HTMLElement): void {
  runLayout(el, [collapsedFrame(el), fullFrame(el, el.offsetHeight)], {
    kind: "enter",
  });
  washAccent(el.querySelector(".pair-nav-row") ?? el);
}

function leave(el: HTMLElement, height: number, duration = 200): void {
  runLayout(el, [fullFrame(el, height), collapsedFrame(el)], {
    duration,
    fill: "forwards",
    kind: "leave",
    onFinish: () => el.remove(),
  });
}

function hasDescendantMutation(
  el: HTMLElement,
  mutated: ReadonlySet<Element>,
): boolean {
  for (const node of mutated) {
    if (el.contains(node)) return true;
  }
  return false;
}

function shouldKeepEnter(
  el: HTMLElement,
  prev: MotionBox | undefined,
  context: {
    readonly scrollOffset: number;
    readonly mutated: ReadonlySet<Element>;
  },
): boolean {
  if (layoutAnimations.get(el)?.kind !== "enter") return false;
  if (!prev || hasDescendantMutation(el, context.mutated)) return false;
  const cur = readMotionBox(el, context.scrollOffset);
  return Math.abs(prev.top - cur.top) <= 1;
}

/** Walks in document order. Items inside a new item open with it. */
function animateItems(
  items: readonly HTMLElement[],
  before: ReadonlyMap<Element, MotionBox>,
  context: {
    readonly scrollOffset: number;
    readonly kept: ReadonlySet<HTMLElement>;
  },
): void {
  let entered: HTMLElement | null = null;
  for (const el of items) {
    if (context.kept.has(el)) continue;
    const prev = before.get(el);
    if (prev) settle(el, prev, context.scrollOffset);
    else if (el.offsetHeight > 0 && !entered?.contains(el)) {
      enter(el);
      entered = el;
    }
  }
}

function partitionExiting(
  exiting: readonly HTMLElement[],
  live: readonly HTMLElement[],
): {
  readonly topExiting: HTMLElement[];
  readonly nestedExiting: HTMLElement[];
} {
  const topExiting: HTMLElement[] = [];
  const nestedExiting: HTMLElement[] = [];
  for (const ex of exiting) {
    const insideLive = live.some((item) => item !== ex && item.contains(ex));
    if (insideLive) nestedExiting.push(ex);
    else topExiting.push(ex);
  }
  return { topExiting, nestedExiting };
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
  const beforeScroll = readScrollOffset(root);
  const before = new Map<Element, MotionBox>();
  for (const el of queryHtml(root, items)) {
    const box = readMotionBox(el, beforeScroll);
    if (box.height > 0) before.set(el, box);
  }
  const exiting: HTMLElement[] = [];
  const changed = new Set<Element>();
  const mutated = new Set<Element>();

  return {
    hooks: {
      onChange: (el) => changed.add(el),
      onMutate: (el) => mutated.add(el),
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
      const live = queryHtml(root, items).filter(
        (el) => !el.closest(`[${EXIT_ATTR}]`),
      );
      const { topExiting, nestedExiting } = partitionExiting(exiting, live);
      for (const el of topExiting) leave(el, before.get(el)?.height ?? 0);
      const savedDisplays = nestedExiting.map((el) => {
        const prev = el.style.display;
        el.style.display = "none";
        return prev;
      });
      const afterScroll = readScrollOffset(root);
      const kept = new Set<HTMLElement>();
      for (const el of live) {
        if (
          shouldKeepEnter(el, before.get(el), {
            scrollOffset: afterScroll,
            mutated,
          })
        ) {
          kept.add(el);
        } else {
          cancelLayout(el);
        }
      }
      animateItems(live, before, { scrollOffset: afterScroll, kept });
      nestedExiting.forEach((el, index) => {
        el.style.display = savedDisplays[index] ?? "";
        leave(el, before.get(el)?.height ?? 0, 220);
      });
      for (const el of changed) if (el.isConnected) animateChange(el);
    },
  };
}

let activeSwapAnim: Animation | null = null;

/**
 * Replaces the active document view in place and runs a lightweight
 * compositor-only opacity fade on `.pair-doc` without entering the browser
 * Top Layer (avoiding `::view-transition` clashes with the overlay dock).
 */
export function swapView(update: () => void): Promise<void> {
  activeSwapAnim?.cancel();
  activeSwapAnim = null;
  update();
  if (prefersReducedMotion()) return Promise.resolve();
  const docEl = document.querySelector(".pair-doc");
  if (docEl instanceof HTMLElement && typeof docEl.animate === "function") {
    const anim = docEl.animate([{ opacity: 0.35 }, { opacity: 1 }], {
      duration: 200,
      easing: "cubic-bezier(0.25, 0.46, 0.45, 0.94)",
    });
    activeSwapAnim = anim;
    const clear = (): void => {
      if (activeSwapAnim === anim) activeSwapAnim = null;
    };
    anim.addEventListener("finish", clear, { once: true });
    anim.addEventListener("cancel", clear, { once: true });
  }
  return Promise.resolve();
}

/** Animates a region's height and fades newly swapped content in smoothly. */
export function animateSwap(el: HTMLElement, fromHeight: number): void {
  const liveOpacity = Number.parseFloat(getComputedStyle(el).opacity);
  const startOpacity = Number.isFinite(liveOpacity)
    ? Math.min(liveOpacity, 0.25)
    : 0.25;
  cancelLayout(el);
  if (prefersReducedMotion() || fromHeight <= 0) return;
  const toHeight = el.getBoundingClientRect().height;
  if (Math.abs(toHeight - fromHeight) > 1) {
    runLayout(el, [
      { height: `${fromHeight}px`, opacity: startOpacity },
      { height: `${toHeight}px`, opacity: 1 },
    ]);
    return;
  }
  el.animate([{ opacity: startOpacity }, { opacity: 1 }], {
    duration: 220,
    easing: EASE,
  });
}

export function toggleHeight(
  el: HTMLElement,
  open: boolean,
  onDone?: () => void,
): void {
  const from = el.offsetHeight;
  el.hidden = false;
  cancelLayout(el);
  const setOpen = (): void => {
    el.hidden = !open;
    onDone?.();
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
    { onFinish: setOpen },
  );
}

/** Computes a `<details>` element's border-box height when collapsed to its summary. */
function measureClosedDetailsHeight(
  details: HTMLDetailsElement,
  summary: HTMLElement,
): number {
  const cs = getComputedStyle(details);
  const summaryStyle = getComputedStyle(summary);
  const padY =
    (Number.parseFloat(cs.paddingTop) || 0) +
    (Number.parseFloat(cs.paddingBottom) || 0);
  const borderY =
    (Number.parseFloat(cs.borderTopWidth) || 0) +
    (Number.parseFloat(cs.borderBottomWidth) || 0);
  const marginY =
    (Number.parseFloat(summaryStyle.marginTop) || 0) +
    (Number.parseFloat(summaryStyle.marginBottom) || 0);
  return summary.getBoundingClientRect().height + marginY + padY + borderY;
}

/** Animates a `<details>` toggle. Returns false to let the browser do it. */
export function animateDetails(
  details: HTMLDetailsElement,
  summary: HTMLElement,
): boolean {
  if (prefersReducedMotion()) return false;
  const from = details.getBoundingClientRect().height;
  const { animating } = details.dataset;
  const open = animating ? animating === "closing" : !details.open;
  cancelLayout(details);
  details.open = true;
  details.dataset.animating = open ? "opening" : "closing";
  const to = open
    ? details.getBoundingClientRect().height
    : measureClosedDetailsHeight(details, summary);
  const settleDetails = (): void => {
    details.open = open;
    delete details.dataset.animating;
  };
  runLayout(details, [{ height: `${from}px` }, { height: `${to}px` }], {
    onFinish: settleDetails,
    onCancel: settleDetails,
  });
  return true;
}
