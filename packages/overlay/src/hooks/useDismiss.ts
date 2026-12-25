/** Outside-click and Escape dismissal for menus, pickers, and open drawers. */
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type RefObject,
} from "react";

/**
 * While `active`, calls `onDismiss` for a pointer press outside `container`
 * (and outside `trigger`, when given) or for Escape anywhere in the window.
 */
export function useDismissOnOutsideOrEscape(opts: {
  readonly active: boolean;
  readonly container: RefObject<HTMLElement | null>;
  readonly trigger?: RefObject<HTMLElement | null>;
  readonly onDismiss: (viaKeyboard: boolean) => void;
}): void {
  const { active, container, trigger } = opts;
  const dismiss = useEffectEvent(opts.onDismiss);
  useEffect(() => {
    if (!active) return undefined;
    const listeners = new AbortController();
    const capture = { capture: true, signal: listeners.signal };
    window.addEventListener(
      "pointerdown",
      (event) => {
        const el = container.current;
        const path = event.composedPath();
        const triggerEl = trigger?.current;
        if (!el || path.includes(el)) return;
        if (triggerEl && path.includes(triggerEl)) return;
        dismiss(false);
      },
      capture,
    );
    window.addEventListener(
      "keydown",
      (event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        dismiss(true);
      },
      capture,
    );
    return (): void => listeners.abort();
  }, [active, container, trigger]);
}

export function useMenuDismiss(
  open: boolean,
  containerRef: RefObject<HTMLElement | null>,
  onDismiss: (viaKeyboard: boolean) => void,
): void {
  useDismissOnOutsideOrEscape({
    active: open,
    container: containerRef,
    onDismiss,
  });
}

/** Open state of a popup menu that returns focus to its trigger on Escape. */
export function usePopupMenu() {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const close = (restoreFocus: boolean): void => {
    if (open && restoreFocus) {
      triggerRef.current?.focus({ preventScroll: true });
    }
    setOpen(false);
  };
  useMenuDismiss(open, rootRef, close);
  return {
    open,
    rootRef,
    triggerRef,
    close,
    toggle: (): void => setOpen((prev) => !prev),
  };
}
