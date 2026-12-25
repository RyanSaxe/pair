/** Coalesced animation-frame and single-shot timer helpers for hooks. */
import { useEffect, useMemo } from "react";

interface FrameTask {
  readonly schedule: () => void;
  readonly cancel: () => void;
}

/** Runs `task` once on the next frame however often it is scheduled. */
export function createFrameTask(task: () => void): FrameTask {
  let rafId: number | null = null;
  return {
    schedule: () => {
      rafId ??= window.requestAnimationFrame(() => {
        rafId = null;
        task();
      });
    },
    cancel: () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      rafId = null;
    },
  };
}

interface SingleTimer {
  readonly start: (task: () => void, ms: number) => void;
  readonly clear: () => void;
  readonly isPending: () => boolean;
}

/** Holds at most one pending timeout: starting another replaces it. */
export function createSingleTimer(): SingleTimer {
  let timerId: number | null = null;
  const clear = (): void => {
    if (timerId !== null) window.clearTimeout(timerId);
    timerId = null;
  };
  return {
    clear,
    isPending: () => timerId !== null,
    start: (task, ms) => {
      clear();
      timerId = window.setTimeout(() => {
        timerId = null;
        task();
      }, ms);
    },
  };
}

export function useSingleTimer(): SingleTimer {
  const timer = useMemo(() => createSingleTimer(), []);
  useEffect(() => timer.clear, [timer]);
  return timer;
}
