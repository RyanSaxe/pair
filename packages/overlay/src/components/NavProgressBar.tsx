/**
 * Standardized top-edge progress hairline for overlay-initiated cross-page
 * navigations (`u` unread jumps, Bell, Search, Outline, or revision switches).
 */
import type { ReactElement } from "react";
import { useEffect, useState } from "react";

const SHOW_DELAY_MS = 80;
const SAFETY_CLEAR_MS = 10_000;

export function NavProgressBar(): ReactElement | null {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    let showTimer: number | null = null;
    let safetyTimer: number | null = null;

    const clearTimers = (): void => {
      if (showTimer !== null) {
        window.clearTimeout(showTimer);
        showTimer = null;
      }
      if (safetyTimer !== null) {
        window.clearTimeout(safetyTimer);
        safetyTimer = null;
      }
    };

    const stop = (): void => {
      clearTimers();
      setVisible(false);
    };

    const start = (): void => {
      clearTimers();
      showTimer = window.setTimeout(() => {
        showTimer = null;
        setVisible(true);
      }, SHOW_DELAY_MS);
      safetyTimer = window.setTimeout(stop, SAFETY_CLEAR_MS);
    };

    const onPending = (evt: Event): void => {
      const detail: unknown = evt instanceof CustomEvent ? evt.detail : null;
      const pending =
        typeof detail === "object" &&
        detail !== null &&
        Reflect.get(detail, "pending") === true;
      if (pending) start();
      else stop();
    };

    window.addEventListener("pair-overlay:nav-pending", onPending);
    window.addEventListener("pair-overlay:route-changed", stop);
    return (): void => {
      clearTimers();
      window.removeEventListener("pair-overlay:nav-pending", onPending);
      window.removeEventListener("pair-overlay:route-changed", stop);
    };
  }, []);

  return visible ? (
    <div className="ov-nav-progress" aria-hidden="true" />
  ) : null;
}
