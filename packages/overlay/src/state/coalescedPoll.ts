/**
 * Explicit single-owner coalesced polling state machine (`idle` -> `in_flight`
 * -> `rerun_queued`) that deduplicates overlapping async fetches and coalesces
 * rapid refresh bursts within a minimum window.
 */

export type CoalescedPollPhase = "idle" | "in_flight" | "rerun_queued";

export interface CoalescedPollController {
  readonly getPhase: () => CoalescedPollPhase;
  readonly schedule: (immediate?: boolean) => void;
  readonly reset: () => void;
  readonly dispose: () => void;
}

export function createCoalescedPoll(options: {
  readonly coalesceMs: number;
  readonly run: () => Promise<void>;
  readonly shouldRun?: () => boolean;
}): CoalescedPollController {
  let phase: CoalescedPollPhase = "idle";
  let lastStartedAt = 0;
  let timerId: number | null = null;
  let generation = 0;

  const clearTimer = (): void => {
    if (timerId !== null && typeof window !== "undefined") {
      window.clearTimeout(timerId);
    }
    timerId = null;
  };

  const canRun = (): boolean => options.shouldRun?.() ?? true;

  const start = (): void => {
    clearTimer();
    if (!canRun()) {
      phase = "idle";
      return;
    }
    phase = "in_flight";
    lastStartedAt = Date.now();
    const runGen = generation;
    void options.run().finally(() => {
      if (runGen !== generation) return;
      const rerun = phase === "rerun_queued";
      phase = "idle";
      if (rerun && canRun()) schedule(false);
    });
  };

  const schedule = (immediate = false): void => {
    if (phase === "in_flight" || phase === "rerun_queued") {
      phase = "rerun_queued";
      return;
    }
    const elapsed = Date.now() - lastStartedAt;
    if (
      !immediate &&
      lastStartedAt > 0 &&
      elapsed < options.coalesceMs &&
      typeof window !== "undefined"
    ) {
      if (timerId === null) {
        timerId = window.setTimeout(
          () => {
            timerId = null;
            if (canRun()) start();
          },
          Math.max(10, options.coalesceMs - elapsed),
        );
      }
      return;
    }
    start();
  };

  const reset = (): void => {
    generation += 1;
    clearTimer();
    phase = "idle";
    lastStartedAt = 0;
  };

  return {
    getPhase: () => phase,
    schedule,
    reset,
    dispose: reset,
  };
}
