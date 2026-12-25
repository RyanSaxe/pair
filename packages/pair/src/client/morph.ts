/**
 * Patches live DOM to match freshly rendered server markup, keeping every node
 * whose key survives, so focus, scroll, and open menus are never rebuilt.
 *
 * Attributes merge three ways: one changes only when the server's value differs
 * from the server's previous value. Anything the client set since, such as an
 * opened disclosure or the selected tab, stays as the reader left it.
 */
export const EXIT_ATTR = "data-morph-exit";

const STATE_ATTRS = new Set(["data-state", "data-status", "data-work-status"]);

export interface MorphHooks {
  /** Return true to keep the live attribute instead of the server's value. */
  readonly keepAttribute?: (name: string, next: string | null) => boolean;
  /** Return true to take over removing the element, such as to animate it. */
  readonly onRemove?: (el: Element) => boolean;
  /** Called when an element's status or its own text changed. */
  readonly onChange?: (el: Element) => void;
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
  if (live.parentElement) hooks.onChange?.(live.parentElement);
}

function removeUnwanted(
  current: ReadonlyMap<string, ChildNode>,
  wanted: ReadonlyMap<string, ChildNode>,
  hooks: MorphHooks,
): void {
  for (const [key, node] of current) {
    if (wanted.has(key)) continue;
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
      continue;
    }
    cursor = advanceTo(match, cursor);
    if (cursor === match) cursor = cursor.nextSibling;
    else live.insertBefore(match, cursor);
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

let activeViewTransition: ViewTransition | null = null;

/** Replaces what is on screen, crossfading from the old pixels to the new. */
export async function swapView(update: () => void): Promise<void> {
  const prior = activeViewTransition;
  activeViewTransition = null;
  try {
    prior?.skipTransition();
  } catch {}
  if (
    prefersReducedMotion() ||
    typeof document.startViewTransition !== "function"
  ) {
    update();
    return;
  }
  const transition = document.startViewTransition(update);
  activeViewTransition = transition;
  const clear = (): void => {
    if (activeViewTransition === transition) activeViewTransition = null;
  };
  transition.ready.catch(() => {});
  transition.finished.then(clear, clear);
  await transition.updateCallbackDone.catch(() => {});
}

/** Animates a region's height in either direction from its live rendered state. */
export function animateSwap(el: HTMLElement, fromHeight: number): void {
  const liveOpacity = Number.parseFloat(getComputedStyle(el).opacity);
  const startOpacity = Number.isFinite(liveOpacity) ? liveOpacity : 1;
  cancelLayout(el);
  if (prefersReducedMotion() || fromHeight <= 0) return;
  const toHeight = el.getBoundingClientRect().height;
  if (Math.abs(toHeight - fromHeight) <= 1 && startOpacity >= 0.99) return;
  runLayout(el, [
    { height: `${fromHeight}px`, opacity: startOpacity },
    { height: `${toHeight}px`, opacity: 1 },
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
