/**
 * Runs an element's enter and exit as CSS transitions between two resting
 * states, the way an always-mounted drawer moves.
 *
 * The stylesheet holds an element without `data-phase="open"` in its closed
 * state. A new element therefore mounts closed, paints once, and only then
 * transitions open, so the motion never starts on the frame that is busy
 * building the element. Closing removes the attribute and reports when the
 * transition back has finished.
 */
import { useLayoutEffect, useRef, type RefObject } from "react";

const EXIT_FALLBACK_MS = 600;
const EXIT_PROPERTIES = new Set(["transform", "opacity"]);

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

export interface PresencePhaseOptions {
  /** Elements that carry `data-phase`. The first one reports the exit. */
  readonly targets: readonly RefObject<HTMLElement | null>[];
  /** Whether the targets are rendered at all. */
  readonly present: boolean;
  readonly closing: boolean;
  /** Runs before each phase change, while the layout is still at rest. */
  readonly onBeforePhase?: () => void;
  readonly onExited: () => void;
}

function setOpen(elements: readonly HTMLElement[], open: boolean): void {
  for (const el of elements) {
    if (open) el.dataset.phase = "open";
    else delete el.dataset.phase;
  }
}

function afterFirstPaint(run: () => void): () => void {
  let second = 0;
  const first = requestAnimationFrame(() => {
    second = requestAnimationFrame(run);
  });
  return (): void => {
    cancelAnimationFrame(first);
    cancelAnimationFrame(second);
  };
}

function onExitTransitionEnd(lead: HTMLElement, done: () => void): () => void {
  const onEnd = (event: TransitionEvent): void => {
    if (event.target === lead && EXIT_PROPERTIES.has(event.propertyName)) {
      done();
    }
  };
  lead.addEventListener("transitionend", onEnd);
  const timer = window.setTimeout(done, EXIT_FALLBACK_MS);
  return (): void => {
    lead.removeEventListener("transitionend", onEnd);
    window.clearTimeout(timer);
  };
}

export function usePresencePhase(options: PresencePhaseOptions): void {
  const optionsRef = useRef(options);
  const openedRef = useRef<HTMLElement | null>(null);
  const { present, closing } = options;

  useLayoutEffect(() => {
    optionsRef.current = options;
  });

  useLayoutEffect(() => {
    const current = optionsRef.current;
    const elements = current.targets.flatMap((ref) =>
      ref.current ? [ref.current] : [],
    );
    const lead = elements[0];
    if (!present || !lead) {
      openedRef.current = null;
      if (closing) current.onExited();
      return undefined;
    }
    current.onBeforePhase?.();
    const wasOpened = openedRef.current === lead;

    if (!closing) {
      const open = (): void => {
        openedRef.current = lead;
        setOpen(elements, true);
      };
      if (!wasOpened) return afterFirstPaint(open);
      open();
      return undefined;
    }

    setOpen(elements, false);
    if (!wasOpened || prefersReducedMotion()) {
      current.onExited();
      return undefined;
    }
    return onExitTransitionEnd(lead, () => optionsRef.current.onExited());
  }, [present, closing]);
}
