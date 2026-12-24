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
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";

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

export type FoldPresencePhase = "hidden" | "entering" | "open" | "exiting";

export interface FoldPresenceResult<T> {
  readonly mounted: boolean;
  readonly open: boolean;
  readonly value: T | null;
}

interface FoldState<T> {
  readonly phase: FoldPresencePhase;
  readonly exitValue: T | null;
}

function nextFoldPhase(
  prev: FoldPresencePhase,
  present: boolean,
  reduced: boolean,
): FoldPresencePhase {
  if (present) {
    if (prev === "hidden" || prev === "exiting") {
      return reduced ? "open" : "entering";
    }
    return prev;
  }
  if (prev === "entering" || prev === "open") {
    return reduced ? "hidden" : "exiting";
  }
  return prev;
}

function syncFoldState<T>(
  state: FoldState<T>,
  value: T | null,
): FoldState<T> | null {
  const nextPhase = nextFoldPhase(
    state.phase,
    value !== null,
    prefersReducedMotion(),
  );
  let nextExit = state.exitValue;
  if (value !== null) nextExit = value;
  else if (nextPhase === "hidden") nextExit = null;
  if (nextPhase === state.phase && nextExit === state.exitValue) return null;
  return { phase: nextPhase, exitValue: nextExit };
}

export interface FoldPresenceOptions {
  readonly animateOnMount?: boolean;
  readonly onExited?: () => void;
}

export function useFoldPresence<T>(
  value: T | null,
  exitMs = 190,
  options?: FoldPresenceOptions,
): FoldPresenceResult<T> {
  const animateOnMount = options?.animateOnMount === true;
  const onExitedRef = useRef(options?.onExited);
  useEffect(() => {
    onExitedRef.current = options?.onExited;
  });

  const [state, setState] = useState<FoldState<T>>(() => {
    if (value === null) return { phase: "hidden", exitValue: null };
    return {
      phase: animateOnMount && !prefersReducedMotion() ? "entering" : "open",
      exitValue: value,
    };
  });

  const synced = syncFoldState(state, value);
  if (synced !== null) setState(synced);
  const current = synced ?? state;

  const prevPhaseRef = useRef<FoldPresencePhase>(current.phase);

  useEffect(() => {
    const prevPhase = prevPhaseRef.current;
    prevPhaseRef.current = current.phase;
    if (current.phase === "hidden" && prevPhase !== "hidden") {
      onExitedRef.current?.();
      return undefined;
    }
    if (current.phase === "entering") {
      return afterFirstPaint(() => {
        setState((prev) =>
          prev.phase === "entering" ? { ...prev, phase: "open" } : prev,
        );
      });
    }
    if (current.phase === "exiting") {
      const timer = window.setTimeout(
        () => setState({ phase: "hidden", exitValue: null }),
        exitMs,
      );
      return (): void => window.clearTimeout(timer);
    }
    return undefined;
  }, [current.phase, exitMs]);

  const activeValue = value ?? current.exitValue;
  const mounted = current.phase !== "hidden" && activeValue !== null;
  return {
    mounted,
    open: value !== null && current.phase === "open",
    value: mounted ? activeValue : null,
  };
}
