/**
 * Shared accessible dropdown filter menu (`.cw-fanchor` / `.cw-fbtn` /
 * `.cw-fmenu` / `.cw-fm-row`) with outside-click/Escape dismissal and full
 * ArrowDown/ArrowUp/Home/End keyboard navigation across Shadow DOM.
 */
import type { KeyboardEvent as ReactKeyboardEvent, ReactElement } from "react";
import { Fragment, useRef } from "react";
import { Check, ChevronDown } from "lucide-react";
import { useMenuDismiss } from "../hooks/useDismiss.ts";
import { useDropdownKeyboardFocus } from "../hooks/useSurfaceLifecycle.ts";
import { isCoarsePointer } from "../viewport.ts";

export interface DropdownMenuOption {
  readonly key: string;
  readonly label: string;
  readonly selected: boolean;
  readonly role?: "menuitemradio" | "menuitemcheckbox";
  readonly count?: number;
  readonly separatorBefore?: boolean;
  readonly onSelect: () => void;
}

export interface DropdownMenuProps {
  readonly label: string;
  readonly isSet: boolean;
  readonly open: boolean;
  readonly menuAriaLabel: string;
  readonly triggerDataAttrs?: Readonly<Record<string, string | undefined>>;
  readonly preventMouseSteal?: boolean;
  readonly items: readonly DropdownMenuOption[];
  readonly onToggle: () => void;
  readonly onDismiss: (viaKeyboard: boolean) => void;
}

function focusMenuItem(
  menu: HTMLElement | null,
  target: "selected" | "first" | "last",
): void {
  if (!menu) return;
  const items = Array.from(
    menu.querySelectorAll<HTMLButtonElement>("button.cw-fm-row"),
  );
  if (items.length === 0) return;
  if (target === "last") {
    items.at(-1)?.focus();
    return;
  }
  if (target === "selected") {
    const selected = items.find((btn) => btn.hasAttribute("data-selected"));
    (selected ?? items[0])?.focus();
    return;
  }
  items[0]?.focus();
}

function stepMenuFocus(menu: HTMLElement, delta: -1 | 1): void {
  const items = Array.from(
    menu.querySelectorAll<HTMLButtonElement>("button.cw-fm-row"),
  );
  if (items.length === 0) return;
  const root = menu.getRootNode();
  const active =
    root instanceof ShadowRoot ? root.activeElement : document.activeElement;
  const cur = active instanceof HTMLButtonElement ? items.indexOf(active) : -1;
  let next: number;
  if (cur < 0) {
    next = delta > 0 ? 0 : items.length - 1;
  } else {
    next = (cur + delta + items.length) % items.length;
  }
  items[next]?.focus();
}

function handleMenuKeyDown(
  ev: ReactKeyboardEvent<HTMLDivElement>,
  onDismiss: (viaKeyboard: boolean) => void,
): void {
  if (ev.key === "Escape") {
    ev.preventDefault();
    ev.stopPropagation();
    onDismiss(true);
    return;
  }
  if (ev.key === "Home" || ev.key === "End") {
    ev.preventDefault();
    ev.stopPropagation();
    focusMenuItem(ev.currentTarget, ev.key === "Home" ? "first" : "last");
    return;
  }
  if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
    ev.preventDefault();
    ev.stopPropagation();
    stepMenuFocus(ev.currentTarget, ev.key === "ArrowDown" ? 1 : -1);
  }
}

function preventStealOnDesktop(ev: { preventDefault: () => void }): void {
  if (!isCoarsePointer()) ev.preventDefault();
}

export function DropdownMenu(props: DropdownMenuProps): ReactElement {
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const keyboardOpenRef = useRef<"selected" | "last" | null>(null);

  useMenuDismiss(props.open, anchorRef, props.onDismiss);
  useDropdownKeyboardFocus(props.open, menuRef, keyboardOpenRef);

  const onMouseDown = props.preventMouseSteal
    ? preventStealOnDesktop
    : undefined;

  return (
    <div ref={anchorRef} className="cw-fanchor ov-min0">
      <button
        type="button"
        className={`cw-fbtn ov-inline ov-min0 ov-nowrap ov-fg-2 ov-gap-5${props.isSet ? " is-set" : ""}`}
        aria-expanded={props.open}
        aria-haspopup="menu"
        onMouseDown={onMouseDown}
        onKeyDown={(ev) => {
          if (ev.key !== "ArrowDown" && ev.key !== "ArrowUp") return;
          ev.preventDefault();
          ev.stopPropagation();
          const target = ev.key === "ArrowUp" ? "last" : "selected";
          if (props.open) {
            focusMenuItem(menuRef.current, target);
          } else {
            keyboardOpenRef.current = target;
            props.onToggle();
          }
        }}
        onClick={props.onToggle}
        {...props.triggerDataAttrs}
      >
        <span>{props.label}</span>
        <ChevronDown
          size={12}
          className="cw-fchev ov-fixed"
          aria-hidden="true"
        />
      </button>
      {props.open && (
        <div
          ref={menuRef}
          className="cw-fmenu"
          role="menu"
          tabIndex={-1}
          aria-label={props.menuAriaLabel}
          onKeyDown={(ev) => handleMenuKeyDown(ev, props.onDismiss)}
        >
          {props.items.map((opt) => (
            <Fragment key={opt.key}>
              {opt.separatorBefore && <div className="cw-fm-sep" />}
              <button
                type="button"
                role={opt.role ?? "menuitemradio"}
                aria-checked={opt.selected}
                className="cw-fm-row ov-split ov-block ov-fg"
                data-selected={opt.selected ? "" : undefined}
                onMouseDown={onMouseDown}
                onClick={opt.onSelect}
              >
                <span className="cw-fm-lbl ov-inline ov-min0 ov-gap-6">
                  <Check
                    size={12}
                    className="cw-fm-chk ov-fixed"
                    aria-hidden="true"
                  />
                  <span>{opt.label}</span>
                </span>
                {opt.count !== undefined && <b>{opt.count}</b>}
              </button>
            </Fragment>
          ))}
        </div>
      )}
    </div>
  );
}
