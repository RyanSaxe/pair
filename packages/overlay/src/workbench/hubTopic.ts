/** Plumbing behind the hub client: subscribable snapshots, requests, and polling. */
import { useSyncExternalStore } from "react";

export function createTopic<T>(initial: T) {
  let snapshot = initial;
  const listeners = new Set<() => void>();
  const get = (): T => snapshot;
  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return (): void => {
      listeners.delete(listener);
    };
  };
  return {
    get,
    hasListeners: (): boolean => listeners.size > 0,
    patch: (partial: Partial<T>): void => {
      snapshot = { ...snapshot, ...partial };
      for (const listener of listeners) listener();
    },
    useSnapshot: (): T => useSyncExternalStore(subscribe, get, get),
  };
}

interface HubResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly body: unknown;
}

export async function requestHub(
  url: string,
  method: "GET" | "POST" | "PATCH" = "GET",
  payload?: object,
): Promise<HubResponse> {
  try {
    const res = await fetch(url, {
      method,
      cache: "no-store",
      ...(payload && {
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      }),
    });
    const body: unknown = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, body };
  } catch {
    return { ok: false, status: 0, body: null };
  }
}

// ── Coalesced polling: runs never overlap, and at most one rerun is queued ──

export type CoalescedPollPhase = "idle" | "in_flight" | "rerun_queued";

export interface CoalescedPollController {
  readonly getPhase: () => CoalescedPollPhase;
  readonly schedule: (immediate?: boolean) => void;
  readonly dispose: () => void;
}

export function createCoalescedPoll(options: {
  readonly coalesceMs: number;
  readonly run: () => Promise<void>;
  readonly shouldRun?: () => boolean;
}): CoalescedPollController {
  let phase: CoalescedPollPhase = "idle";
  let lastStartedAt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;

  const clearTimer = (): void => {
    clearTimeout(timer);
    timer = undefined;
  };
  const start = (): void => {
    clearTimer();
    if (!(options.shouldRun?.() ?? true)) return;
    phase = "in_flight";
    lastStartedAt = Date.now();
    const runGeneration = generation;
    void options.run().finally(() => {
      if (runGeneration !== generation) return;
      const rerun = phase === "rerun_queued";
      phase = "idle";
      if (rerun) schedule();
    });
  };
  const schedule = (immediate = false): void => {
    if (phase !== "idle") {
      phase = "rerun_queued";
      return;
    }
    const waitMs = lastStartedAt + options.coalesceMs - Date.now();
    if (immediate || waitMs <= 0) start();
    else timer ??= setTimeout(start, Math.max(10, waitMs));
  };

  return {
    getPhase: () => phase,
    schedule,
    dispose: (): void => {
      generation += 1;
      clearTimer();
      phase = "idle";
      lastStartedAt = 0;
    },
  };
}
