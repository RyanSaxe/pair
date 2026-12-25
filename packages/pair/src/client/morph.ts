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
