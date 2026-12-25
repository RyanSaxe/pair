/** Enter/exit phases for surfaces, folds, and focus left in a closing one. */
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { afterFirstPaint, prefersReducedMotion } from "./waapi.ts";

const EXIT_PROPERTIES = new Set(["transform", "opacity"]);

export function usePresencePhase(options: {
  readonly targets: readonly RefObject<HTMLElement | null>[];
  readonly present: boolean;
  readonly closing: boolean;
  readonly onBeforePhase?: () => void;
  readonly onExited: () => void;
}): void {
  const optionsRef = useRef(options);
  const openedRef = useRef<HTMLElement | null>(null);
  const { present, closing } = options;

  useLayoutEffect(() => {
    optionsRef.current = options;
  });

  useLayoutEffect(() => {
    const cur = optionsRef.current;
    const els = cur.targets.flatMap((r) => (r.current ? [r.current] : []));
    const lead = els[0];
    if (!present || !lead) {
      openedRef.current = null;
      if (closing) cur.onExited();
      return undefined;
    }
    cur.onBeforePhase?.();
    const wasOpened = openedRef.current === lead;
    const setOpen = (open: boolean): void => {
      for (const el of els) {
        if (open) el.dataset.phase = "open";
        else delete el.dataset.phase;
      }
    };
    if (!closing) {
      const open = (): void => {
        openedRef.current = lead;
        setOpen(true);
      };
      if (!wasOpened) return afterFirstPaint(open);
      open();
      return undefined;
    }
    setOpen(false);
    if (!wasOpened || prefersReducedMotion()) {
      cur.onExited();
      return undefined;
    }
    const done = (): void => optionsRef.current.onExited();
    const onEnd = (ev: TransitionEvent): void => {
      if (ev.target === lead && EXIT_PROPERTIES.has(ev.propertyName)) done();
    };
    lead.addEventListener("transitionend", onEnd);
    const timer = window.setTimeout(done, 600);
    return (): void => {
      lead.removeEventListener("transitionend", onEnd);
      window.clearTimeout(timer);
    };
  }, [present, closing]);
}

type FoldPresencePhase = "hidden" | "entering" | "open" | "exiting";
interface FoldPresenceResult<T> {
  readonly mounted: boolean;
  readonly open: boolean;
  readonly value: T | null;
}
interface FoldPresenceOptions {
  readonly animateOnMount?: boolean;
  readonly onExited?: () => void;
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
  state: { phase: FoldPresencePhase; exitValue: T | null },
  value: T | null,
): { phase: FoldPresencePhase; exitValue: T | null } {
  const nextPhase = nextFoldPhase(
    state.phase,
    value !== null,
    prefersReducedMotion(),
  );
  let nextExit = state.exitValue;
  if (value !== null) nextExit = value;
  else if (nextPhase === "hidden") nextExit = null;
  return nextPhase !== state.phase || nextExit !== state.exitValue
    ? { phase: nextPhase, exitValue: nextExit }
    : state;
}

export function useFoldPresence<T>(
  value: T | null,
  exitMs = 190,
  options?: FoldPresenceOptions,
): FoldPresenceResult<T> {
  const animateOnMount = options?.animateOnMount === true;
  const notifyExited = useEffectEvent(() => options?.onExited?.());

  const [state, setState] = useState<{
    phase: FoldPresencePhase;
    exitValue: T | null;
  }>(() =>
    value === null
      ? { phase: "hidden", exitValue: null }
      : {
          phase:
            animateOnMount && !prefersReducedMotion() ? "entering" : "open",
          exitValue: value,
        },
  );

  const current = syncFoldState(state, value);
  if (current !== state) setState(current);

  const prevPhaseRef = useRef<FoldPresencePhase>(current.phase);
  useEffect(() => {
    const prevPhase = prevPhaseRef.current;
    prevPhaseRef.current = current.phase;
    if (current.phase === "hidden" && prevPhase !== "hidden") {
      notifyExited();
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

export function useBlurOnClose(
  closing: boolean,
  dialogRef: RefObject<HTMLElement | null>,
): void {
  useEffect(() => {
    if (!closing) return;
    const container = dialogRef.current;
    if (!container) return;
    const root = container.getRootNode();
    const active =
      root instanceof ShadowRoot ? root.activeElement : document.activeElement;
    if (active instanceof HTMLElement && container.contains(active)) {
      active.blur();
    }
  }, [closing, dialogRef]);
}
