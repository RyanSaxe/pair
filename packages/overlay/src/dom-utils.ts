import { ICONS } from "./icons.ts";
import type { IconName } from "./icons.ts";

export interface ElementOptions {
  readonly className?: string;
  readonly text?: string;
  readonly attrs?: Readonly<Record<string, string>>;
  readonly children?: readonly (Node | string)[];
}

export function createEl<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  options: ElementOptions = {},
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  if (options.className) node.className = options.className;
  if (options.text !== undefined) node.textContent = options.text;
  if (options.attrs) {
    for (const [key, value] of Object.entries(options.attrs)) {
      node.setAttribute(key, value);
    }
  }
  if (options.children) {
    for (const child of options.children) {
      node.append(child);
    }
  }
  return node;
}

export function createIcon(doc: Document, name: IconName): HTMLSpanElement {
  const span = doc.createElement("span");
  span.className = "ic";
  span.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;
  return span;
}

export function createCloseButton(
  doc: Document,
  onClose: () => void,
): HTMLButtonElement {
  const btn = createEl(doc, "button", {
    className: "icon-close",
    attrs: { type: "button", "aria-label": "Close" },
    children: [createIcon(doc, "close")],
  });
  btn.addEventListener("click", onClose);
  return btn;
}

export function createLoadingRow(doc: Document, label: string): HTMLDivElement {
  return createEl(doc, "div", {
    className: "loading-row",
    children: [
      createEl(doc, "span", { className: "loading-dot" }),
      createEl(doc, "span", { text: label }),
    ],
  });
}

export function clearChildren(node: Element): void {
  while (node.firstChild) {
    node.firstChild.remove();
  }
}
