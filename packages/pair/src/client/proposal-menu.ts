import {
  PROPOSAL_MENU_OPTIONS,
  PROPOSAL_PRIMARY_LABELS,
  isProposalPrimaryAction,
} from "../shared/work-copy.ts";
import { readShellViewportBox } from "./dom.ts";
import { prefersReducedMotion } from "./motion.ts";

const TOGGLE = "[data-proposal-menu-toggle]";
const OPEN_MENU = '.pair-prop-menu:not([hidden]):not([data-closing="true"])';
const CLOSE_MS = 160;
const EDGE_PX = 12;

type RowFocus = "first" | "last";

function menuFor(toggle: Element): HTMLElement | null {
  return (
    toggle
      .closest(".pair-prop-split")
      ?.querySelector<HTMLElement>(".pair-prop-menu") ?? null
  );
}

function menuRows(menu: HTMLElement): HTMLElement[] {
  return Array.from(
    menu.querySelectorAll<HTMLElement>('[role="menuitemradio"]'),
  );
}

function focusRow(menu: HTMLElement, which: RowFocus): void {
  const rows = menuRows(menu);
  const checked = rows.find((row) => row.ariaChecked === "true");
  (which === "last" ? rows.at(-1) : (checked ?? rows[0]))?.focus();
}

const openMenu = (): HTMLElement | null =>
  document.querySelector<HTMLElement>(OPEN_MENU);

function hide(menu: HTMLElement): void {
  if (menu.dataset.closing === "true") menu.hidden = true;
  delete menu.dataset.closing;
}

function place(menu: HTMLElement, toggle: HTMLElement): void {
  delete menu.dataset.flip;
  delete menu.dataset.align;
  const anchor = toggle.getBoundingClientRect();
  const split = toggle.closest(".pair-prop-split");
  const { left, right } = (split ?? toggle).getBoundingClientRect();
  const { width, height } = menu.getBoundingClientRect();
  const vp = readShellViewportBox();
  const roomBelow = vp.top + vp.height - anchor.bottom;
  const roomAbove = anchor.top - vp.top;
  if (
    roomBelow < height + vp.bottomClear &&
    roomAbove >= height + vp.topClear
  ) {
    menu.dataset.flip = "up";
  }
  const min = vp.left + EDGE_PX;
  const max = Math.max(min, vp.left + vp.width - width - EDGE_PX);
  const x = Math.min(max, Math.max(min, right - width));
  menu.style.left = `${Math.round(x - left)}px`;
  menu.style.right = "auto";
  if (x <= left + 8) menu.dataset.align = "start";
}

/** Renames the start button and menu rows when "Plan first" is toggled. */
export function syncStartLabels(card: Element, planFirst: boolean): void {
  const main = card.querySelector<HTMLElement>(".pair-prop-split-main");
  const action = main?.dataset.proposalAction;
  if (main && isProposalPrimaryAction(action)) {
    main.textContent = PROPOSAL_PRIMARY_LABELS[action][planFirst ? 1 : 0];
  }
  for (const option of PROPOSAL_MENU_OPTIONS) {
    const row = `.pair-prop-menu [data-proposal-action="${option.action}"]`;
    const setText = (part: string, text: string): void => {
      card.querySelector(`${row} ${part}`)?.replaceChildren(text);
    };
    setText(".pair-t", planFirst ? option.planTitle : option.title);
    setText(".pair-s", planFirst ? option.planDescription : option.description);
  }
}

function handleRowKey(key: string, active: Element): boolean {
  const menu = openMenu();
  if (!menu?.contains(active)) return false;
  const rows = menuRows(menu);
  const index = rows.findIndex((row) => row === active);
  const last = rows.length - 1;
  const targets: Readonly<Record<string, number>> = {
    Home: 0,
    End: last,
    ArrowDown: index === last ? 0 : index + 1,
    ArrowUp: index <= 0 ? last : index - 1,
  };
  const target = targets[key];
  if (target === undefined) return false;
  rows[target]?.focus();
  return true;
}

/** The menu of other ways to start a proposal. At most one is open. */
export function createProposalMenu(deps: { readonly onToggle: () => void }) {
  let openedAtY = 0;

  function close(returnFocus = false): void {
    const menu = openMenu();
    if (!menu) return;
    const toggle = menu
      .closest(".pair-prop-split")
      ?.querySelector<HTMLElement>(TOGGLE);
    toggle?.setAttribute("aria-expanded", "false");
    if (returnFocus) toggle?.focus();
    menu.dataset.closing = "true";
    if (prefersReducedMotion()) hide(menu);
    else window.setTimeout(() => hide(menu), CLOSE_MS);
    deps.onToggle();
  }

  function open(toggle: HTMLElement, focus?: RowFocus): void {
    const menu = menuFor(toggle);
    if (!menu) return;
    close();
    delete menu.dataset.closing;
    menu.hidden = false;
    openedAtY = window.scrollY;
    place(menu, toggle);
    toggle.setAttribute("aria-expanded", "true");
    deps.onToggle();
    if (focus) focusRow(menu, focus);
  }

  function handleToggleKey(evt: KeyboardEvent, toggle: HTMLElement): boolean {
    if (evt.key !== "ArrowDown" && evt.key !== "ArrowUp") return false;
    const which = evt.key === "ArrowUp" ? "last" : "first";
    const menu = openMenu();
    if (menu && menu === menuFor(toggle)) focusRow(menu, which);
    else open(toggle, which);
    return true;
  }

  return {
    isOpen: () => openMenu() !== null,
    close,
    toggle(toggle: HTMLElement): void {
      if (openMenu() === menuFor(toggle)) close();
      else open(toggle);
    },
    handleKeydown(evt: KeyboardEvent): void {
      const active = document.activeElement;
      if (!active) return;
      const toggle = active.closest<HTMLElement>(TOGGLE);
      const handled = toggle
        ? handleToggleKey(evt, toggle)
        : handleRowKey(evt.key, active);
      if (!handled) return;
      evt.preventDefault();
      evt.stopPropagation();
    },
    handleScroll(): void {
      if (Math.abs(window.scrollY - openedAtY) >= 12) close();
    },
  };
}
