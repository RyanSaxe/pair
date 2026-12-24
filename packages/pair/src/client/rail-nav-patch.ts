import {
  animateAccentWash,
  animateCollapseGhost,
  animateExpandIn,
  animateFlipY,
  cancelAnims,
  prefersReducedMotion,
} from "./motion.ts";

function navChildLink(el: Element): HTMLAnchorElement | null {
  if (
    el instanceof HTMLAnchorElement &&
    el.classList.contains("pair-nav-item")
  ) {
    return el;
  }
  const found = el.querySelector("a.pair-nav-item");
  return found instanceof HTMLAnchorElement ? found : null;
}

function navChildKey(el: Element): string {
  if (!(el instanceof HTMLElement)) return "";
  if (el.classList.contains("pair-nav-sep")) return "sep";
  const href = navChildLink(el)?.getAttribute("href") ?? "";
  if (!href) return "";
  try {
    return `path:${new URL(href, window.location.origin).pathname}`;
  } catch {
    return `path:${href}`;
  }
}

function navChildIsPending(el: Element): boolean {
  return Boolean(navChildLink(el)?.classList.contains("is-pending"));
}

function clearNavExitGhosts(container: Element): void {
  for (const ghost of container.querySelectorAll("[data-nav-exit-ghost]")) {
    cancelAnims(ghost);
    ghost.remove();
  }
}

function animateNavOpenSpace(el: HTMLElement, withWash: boolean): void {
  const target = el.matches("a.pair-nav-item")
    ? el
    : (el.querySelector(".pair-nav-row") ?? el);
  animateExpandIn(el, {
    duration: 200,
    withWash,
    washDuration: 850,
    washHold: 0.28,
    washTarget: target,
  });
}

function copyNonStyleAttributes(existing: Element, incoming: Element): void {
  existing.className = incoming.className;
  for (const attr of Array.from(existing.attributes)) {
    if (
      attr.name === "class" ||
      attr.name === "style" ||
      attr.name === "aria-current"
    ) {
      continue;
    }
    if (!incoming.hasAttribute(attr.name)) existing.removeAttribute(attr.name);
  }
  for (const attr of Array.from(incoming.attributes)) {
    if (attr.name === "class" || attr.name === "style") continue;
    existing.setAttribute(attr.name, attr.value);
  }
}

function readExpandedVersionState(el: HTMLElement): boolean | null {
  const btn = el.querySelector(".pair-nav-ver");
  const list = el.querySelector(".pair-nav-vers");
  if (!(btn instanceof HTMLElement) || !(list instanceof HTMLElement)) {
    return null;
  }
  return btn.getAttribute("aria-expanded") === "true" && !list.hidden;
}

function restoreExpandedVersionState(el: HTMLElement, expanded: boolean): void {
  const btn = el.querySelector(".pair-nav-ver");
  const list = el.querySelector(".pair-nav-vers");
  if (!(btn instanceof HTMLElement) || !(list instanceof HTMLElement)) return;
  btn.setAttribute("aria-expanded", expanded ? "true" : "false");
  list.hidden = !expanded;
}

function syncNavChildInPlace(
  existing: HTMLElement,
  incoming: HTMLElement,
): boolean {
  if (existing.tagName !== incoming.tagName) return false;
  if (existing.classList.contains("pair-nav-sep")) return true;
  const wasExpanded = readExpandedVersionState(existing);
  const becameCurrent =
    existing.querySelector(".pair-nav-row.is-current") === null &&
    incoming.querySelector(".pair-nav-row.is-current") !== null;
  copyNonStyleAttributes(existing, incoming);
  if (existing.innerHTML !== incoming.innerHTML) {
    existing.innerHTML = incoming.innerHTML;
  }
  if (wasExpanded !== null && !becameCurrent) {
    restoreExpandedVersionState(existing, wasExpanded);
  }
  return true;
}

interface PrevNavMeta {
  readonly index: number;
  readonly top: number;
  readonly height: number;
  readonly pending: boolean;
  readonly clone: HTMLElement;
}

function capturePrevNavState(navEl: HTMLElement): {
  readonly existingByKey: Map<string, HTMLElement>;
  readonly prevMeta: Map<string, PrevNavMeta>;
} {
  const existingByKey = new Map<string, HTMLElement>();
  const prevMeta = new Map<string, PrevNavMeta>();
  const children = Array.from(navEl.children).filter(
    (n): n is HTMLElement => n instanceof HTMLElement,
  );
  children.forEach((el, index) => {
    cancelAnims(el);
    const key = navChildKey(el);
    if (!key) return;
    existingByKey.set(key, el);
    const rect = el.getBoundingClientRect();
    const cloned = el.cloneNode(true);
    if (cloned instanceof HTMLElement) {
      prevMeta.set(key, {
        index,
        top: rect.top,
        height: rect.height,
        pending: navChildIsPending(el),
        clone: cloned,
      });
    }
  });
  return { existingByKey, prevMeta };
}

function applyOrderedChildren(
  navEl: HTMLElement,
  ordered: readonly HTMLElement[],
): void {
  for (let i = 0; i < ordered.length; i += 1) {
    const node = ordered[i];
    if (!node) continue;
    const current = navEl.children[i] ?? null;
    if (current !== node) navEl.insertBefore(node, current);
  }
  while (navEl.children.length > ordered.length) {
    navEl.lastElementChild?.remove();
  }
}

interface NavReconcilePlan {
  readonly addedNodes: HTMLElement[];
  readonly publishedNodes: HTMLElement[];
  readonly surviving: Array<{ node: HTMLElement; key: string }>;
  readonly orderedNodes: HTMLElement[];
}

function collectIncomingNavKeys(
  incoming: readonly HTMLElement[],
  existingByKey: ReadonlyMap<string, HTMLElement>,
): { readonly keys: Set<string>; readonly sharedPages: number } {
  const keys = new Set<string>();
  let sharedPages = 0;
  for (const inc of incoming) {
    const key = navChildKey(inc);
    if (!key) continue;
    keys.add(key);
    if (key !== "sep" && existingByKey.has(key)) sharedPages += 1;
  }
  return { keys, sharedPages };
}

function reconcileOneNavNode(
  inc: HTMLElement,
  state: {
    readonly existingByKey: ReadonlyMap<string, HTMLElement>;
    readonly prevMeta: ReadonlyMap<string, PrevNavMeta>;
    readonly plan: NavReconcilePlan;
  },
): void {
  const key = navChildKey(inc);
  const existing = state.existingByKey.get(key);
  if (existing && syncNavChildInPlace(existing, inc)) {
    if (state.prevMeta.get(key)?.pending && !navChildIsPending(existing)) {
      state.plan.publishedNodes.push(existing);
    }
    state.plan.surviving.push({ node: existing, key });
    state.plan.orderedNodes.push(existing);
    return;
  }
  const cloned = inc.cloneNode(true);
  if (!(cloned instanceof HTMLElement)) return;
  state.plan.orderedNodes.push(cloned);
  if (existing) state.plan.surviving.push({ node: cloned, key });
  else if (key && key !== "sep") state.plan.addedNodes.push(cloned);
}

function reconcileIncomingNavNodes(
  incoming: readonly HTMLElement[],
  existingByKey: ReadonlyMap<string, HTMLElement>,
  prevMeta: ReadonlyMap<string, PrevNavMeta>,
): NavReconcilePlan {
  const plan: NavReconcilePlan = {
    addedNodes: [],
    publishedNodes: [],
    surviving: [],
    orderedNodes: [],
  };
  for (const inc of incoming) {
    reconcileOneNavNode(inc, { existingByKey, prevMeta, plan });
  }
  return plan;
}

function animateRemovedNavGhosts(
  navEl: HTMLElement,
  prevMeta: ReadonlyMap<string, PrevNavMeta>,
  opts: {
    readonly incomingKeys: ReadonlySet<string>;
    readonly orderedNodes: readonly HTMLElement[];
  },
): boolean {
  let usedExitGhost = false;
  for (const [key, meta] of prevMeta.entries()) {
    if (opts.incomingKeys.has(key) || key === "sep") continue;
    const beforeNode = opts.orderedNodes[meta.index] ?? null;
    if (
      animateCollapseGhost({
        clone: meta.clone,
        parent: navEl,
        beforeNode,
        prevHeight: meta.height,
        ghostAttr: "data-nav-exit-ghost",
        duration: 180,
      })
    ) {
      usedExitGhost = true;
    }
  }
  return usedExitGhost;
}

function animateNavReconcileMotion(
  plan: NavReconcilePlan,
  prevMeta: ReadonlyMap<string, PrevNavMeta>,
  usedExitGhost: boolean,
): void {
  for (const node of plan.addedNodes) animateNavOpenSpace(node, true);
  for (const node of plan.publishedNodes) {
    const target = node.matches("a.pair-nav-item")
      ? node
      : (node.querySelector(".pair-nav-row") ?? node);
    animateAccentWash(target, 850, 0.28);
  }
  if (usedExitGhost || plan.addedNodes.length > 0) return;
  for (const entry of plan.surviving) {
    const meta = prevMeta.get(entry.key);
    if (meta) {
      animateFlipY(entry.node, meta.top, {
        duration: 200,
        minDelta: 0.5,
        cancelPrior: true,
      });
    }
  }
}

interface NavFocusSnapshot {
  readonly kind: "item" | "ver-link" | "ver-toggle";
  readonly key: string;
}

function normalizeNavHrefKey(href: string): string {
  try {
    const parsed = new URL(href, window.location.origin);
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return href;
  }
}

function snapshotNavAnchorFocus(
  active: HTMLAnchorElement,
): NavFocusSnapshot | null {
  const href = active.getAttribute("href");
  if (!href) return null;
  if (active.classList.contains("pair-nav-item")) {
    return { kind: "item", key: normalizeNavHrefKey(href) };
  }
  if (active.classList.contains("pair-nav-ver-link")) {
    return { kind: "ver-link", key: normalizeNavHrefKey(href) };
  }
  return null;
}

function snapshotNavFocus(navEl: HTMLElement): NavFocusSnapshot | null {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || !navEl.contains(active)) return null;
  if (active instanceof HTMLAnchorElement) {
    return snapshotNavAnchorFocus(active);
  }
  if (
    active instanceof HTMLButtonElement &&
    active.classList.contains("pair-nav-ver")
  ) {
    const key =
      active.getAttribute("data-nav-ver") ??
      active.getAttribute("aria-controls") ??
      "";
    return key ? { kind: "ver-toggle", key } : null;
  }
  return null;
}

function findNavLinkByKey(
  navEl: HTMLElement,
  selector: string,
  key: string,
): HTMLAnchorElement | null {
  for (const el of navEl.querySelectorAll(selector)) {
    if (!(el instanceof HTMLAnchorElement)) continue;
    const href = el.getAttribute("href");
    if (href && normalizeNavHrefKey(href) === key) return el;
  }
  return null;
}

function resolveNavVerLinkFocusTarget(
  el: HTMLAnchorElement,
): HTMLElement | null {
  if (!el.closest(".pair-nav-vers[hidden]")) return el;
  const group = el.closest(".pair-nav-group");
  const fallback =
    group?.querySelector(".pair-nav-ver") ??
    group?.querySelector("a.pair-nav-item");
  return fallback instanceof HTMLElement ? fallback : null;
}

function findNavFocusTarget(
  navEl: HTMLElement,
  snap: NavFocusSnapshot,
): HTMLElement | null {
  if (snap.kind === "item") {
    return findNavLinkByKey(navEl, "a.pair-nav-item", snap.key);
  }
  if (snap.kind === "ver-link") {
    const found = findNavLinkByKey(navEl, "a.pair-nav-ver-link", snap.key);
    return found ? resolveNavVerLinkFocusTarget(found) : null;
  }
  for (const el of navEl.querySelectorAll("button.pair-nav-ver")) {
    if (!(el instanceof HTMLButtonElement)) continue;
    const key =
      el.getAttribute("data-nav-ver") ?? el.getAttribute("aria-controls") ?? "";
    if (key === snap.key) return el;
  }
  return null;
}

function restoreNavFocus(
  navEl: HTMLElement,
  snap: NavFocusSnapshot | null,
): void {
  if (!snap) return;
  const active = document.activeElement;
  if (active instanceof HTMLElement && navEl.contains(active)) return;
  findNavFocusTarget(navEl, snap)?.focus({ preventScroll: true });
}

export function patchNavElementSmooth(
  navEl: HTMLElement,
  nextHtml: string,
): void {
  const focusSnap = snapshotNavFocus(navEl);
  clearNavExitGhosts(navEl);
  if (prefersReducedMotion() || navEl.children.length === 0) {
    navEl.innerHTML = nextHtml;
    restoreNavFocus(navEl, focusSnap);
    return;
  }
  const tpl = document.createElement("template");
  tpl.innerHTML = nextHtml;
  const incoming = Array.from(tpl.content.children).filter(
    (n): n is HTMLElement => n instanceof HTMLElement,
  );
  const { existingByKey, prevMeta } = capturePrevNavState(navEl);
  const { keys: incomingKeys, sharedPages } = collectIncomingNavKeys(
    incoming,
    existingByKey,
  );
  if (sharedPages === 0) {
    navEl.innerHTML = nextHtml;
    restoreNavFocus(navEl, focusSnap);
    return;
  }
  const plan = reconcileIncomingNavNodes(incoming, existingByKey, prevMeta);
  applyOrderedChildren(navEl, plan.orderedNodes);
  const usedExitGhost = animateRemovedNavGhosts(navEl, prevMeta, {
    incomingKeys,
    orderedNodes: plan.orderedNodes,
  });
  animateNavReconcileMotion(plan, prevMeta, usedExitGhost);
  restoreNavFocus(navEl, focusSnap);
}

function collectHrefTops(container: HTMLElement): Map<string, number> {
  const prevTops = new Map<string, number>();
  for (const row of container.querySelectorAll("a[href]")) {
    const href = row.getAttribute("href");
    if (href) prevTops.set(href, row.getBoundingClientRect().top);
  }
  return prevTops;
}

export function patchRoundPopElementSmooth(
  roundPop: HTMLElement,
  nextHtml: string,
): void {
  clearNavExitGhosts(roundPop);
  if (
    roundPop.hidden ||
    prefersReducedMotion() ||
    roundPop.children.length === 0
  ) {
    roundPop.innerHTML = nextHtml;
    return;
  }
  const prevTops = collectHrefTops(roundPop);
  roundPop.innerHTML = nextHtml;
  for (const row of roundPop.querySelectorAll("a[href]")) {
    if (!(row instanceof HTMLElement)) continue;
    const href = row.getAttribute("href");
    if (!href) continue;
    const prevTop = prevTops.get(href);
    if (prevTop === undefined) {
      animateNavOpenSpace(row, true);
    } else {
      animateFlipY(row, prevTop, {
        duration: 200,
        minDelta: 0.5,
        cancelPrior: true,
      });
    }
  }
}
