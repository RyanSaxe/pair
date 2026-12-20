/**
 * Earliest window-capture guard for the overlay host. Isolates:
 * - Radix FocusScope `focusout` when focus moves into the overlay host
 * - Earliest window-capture `Escape` when an overlay surface/shield is open
 * - Shield pointer/mouse/touch/click/contextmenu blocking while Pick or
 *   Screenshot mode is active so page & Radix listeners receive nothing.
 */

export interface PairOverlayGuard {
  hostId: string;
  shieldActive: boolean;
  onEscape: (() => boolean) | null;
}

declare global {
  interface Window {
    pairOverlayGuard?: PairOverlayGuard;
  }
}

const SHIELD_BLOCKED_EVENTS = [
  "pointerdown",
  "pointerup",
  "pointermove",
  "mousedown",
  "mouseup",
  "click",
  "touchstart",
  "touchend",
  "touchmove",
  "contextmenu",
] as const;

function isInsideHost(event: Event, host: HTMLElement | null): boolean {
  if (!host) return false;
  if (typeof event.composedPath === "function") {
    return event.composedPath().includes(host);
  }
  return event.target instanceof Node && host.contains(event.target);
}

export function ensureWindowGuard(hostId: string): PairOverlayGuard {
  const existing = window.pairOverlayGuard;
  if (existing) {
    existing.hostId = hostId;
    return existing;
  }
  const guard: PairOverlayGuard = {
    hostId,
    shieldActive: false,
    onEscape: null,
  };
  window.pairOverlayGuard = guard;

  const getHost = (): HTMLElement | null =>
    document.getElementById(guard.hostId);

  window.addEventListener(
    "focusout",
    (event: FocusEvent) => {
      const host = getHost();
      if (!host) return;
      const next = event.relatedTarget;
      if (next === host || (next instanceof Node && host.contains(next))) {
        event.stopImmediatePropagation();
      }
    },
    true,
  );

  window.addEventListener(
    "keydown",
    (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !guard.onEscape) return;
      if (guard.onEscape()) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
      }
    },
    true,
  );

  for (const type of SHIELD_BLOCKED_EVENTS) {
    const needsNonPassive = type === "touchstart" || type === "touchmove";
    window.addEventListener(
      type,
      (event: Event) => {
        if (!guard.shieldActive) return;
        if (isInsideHost(event, getHost())) return;
        if (event.cancelable) event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
      },
      needsNonPassive ? { capture: true, passive: false } : true,
    );
  }

  return guard;
}
