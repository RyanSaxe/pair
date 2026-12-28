/**
 * Single visibility-aware live clock and explicit wake-sync finite state
 * machine (`settled | syncing`). Freezes `nowMs` and locks `staleAllowed`
 * synchronously on wake until feedback and inbox sync actually succeed.
 */
import { useCallback, useSyncExternalStore } from "react";
import { onVisibilityChange } from "../hub/hubConnection.ts";
import { createListenerSet } from "./storeUtils.ts";

type LiveClockPhase = "settled" | "syncing";

export interface LiveClockSnapshot {
  readonly phase: LiveClockPhase;
  readonly staleAllowed: boolean;
  readonly nowMs: number;
  readonly resyncAttempt: number;
}

const SECOND_TICK_MS = 1000;
const MIN_CALM_TICK_MS = 50;

const listeners = createListenerSet();
const secondSubscribers = new Set<() => void>();
const calmDeadlines = new Map<() => void, number>();

let phase: LiveClockPhase = "settled";
let connected = true;
let hidden =
  typeof document !== "undefined" && document.visibilityState === "hidden";
let nowMs = Date.now();
let resyncAttempt = 0;

let secondTimer: ReturnType<typeof setInterval> | null = null;
let calmTimer: ReturnType<typeof setTimeout> | null = null;
let visibilityUnsub: (() => void) | null = null;

function buildSnapshot(): LiveClockSnapshot {
  return {
    phase,
    staleAllowed: phase === "settled" && connected,
    nowMs,
    resyncAttempt,
  };
}

let snapshot: LiveClockSnapshot = buildSnapshot();

function commitSnapshot(): void {
  const next = buildSnapshot();
  if (
    next.phase === snapshot.phase &&
    next.staleAllowed === snapshot.staleAllowed &&
    next.nowMs === snapshot.nowMs &&
    next.resyncAttempt === snapshot.resyncAttempt
  ) {
    return;
  }
  snapshot = next;
  listeners.emit();
}

function clearSecondTimer(): void {
  if (secondTimer === null) return;
  clearInterval(secondTimer);
  secondTimer = null;
}

function clearCalmTimer(): void {
  if (calmTimer === null) return;
  clearTimeout(calmTimer);
  calmTimer = null;
}

function earliestCalmDeadline(): number | null {
  let earliest: number | null = null;
  for (const deadline of calmDeadlines.values()) {
    if (earliest === null || deadline < earliest) earliest = deadline;
  }
  return earliest;
}

function tickClock(): void {
  if (hidden || phase !== "settled") return;
  nowMs = Date.now();
  commitSnapshot();
  syncTimers();
}

function syncTimers(): void {
  const canTick = !hidden && phase === "settled";
  if (canTick && secondSubscribers.size > 0) {
    secondTimer ??= setInterval(tickClock, SECOND_TICK_MS);
  } else {
    clearSecondTimer();
  }

  clearCalmTimer();
  if (!canTick) return;
  const earliest = earliestCalmDeadline();
  if (earliest === null) return;
  const current = Date.now();
  const isBehind = current - nowMs > 500 && current >= earliest;
  const delayMs = isBehind
    ? 0
    : Math.max(MIN_CALM_TICK_MS, earliest - current + MIN_CALM_TICK_MS);
  calmTimer = setTimeout(() => {
    calmTimer = null;
    tickClock();
  }, delayMs);
}

function ensureVisibilitySubscription(): void {
  const hasAny =
    listeners.size() > 0 ||
    secondSubscribers.size > 0 ||
    calmDeadlines.size > 0;
  if (!hasAny) {
    visibilityUnsub?.();
    visibilityUnsub = null;
    clearSecondTimer();
    clearCalmTimer();
    return;
  }
  if (visibilityUnsub) return;
  hidden =
    typeof document !== "undefined" && document.visibilityState === "hidden";
  visibilityUnsub = onVisibilityChange((ev) => {
    hidden = !ev.visible;
    if (hidden) {
      syncTimers();
      return;
    }
    if (ev.waking) {
      beginWakeSync();
      return;
    }
    if (phase === "settled") {
      nowMs = Date.now();
      commitSnapshot();
    }
    syncTimers();
  });
}

export function readLiveClock(): LiveClockSnapshot {
  return snapshot;
}

/** Synchronously freezes `nowMs` and locks `staleAllowed` on wake before paint. */
export function beginWakeSync(): void {
  clearSecondTimer();
  clearCalmTimer();
  phase = "syncing";
  resyncAttempt = 0;
  commitSnapshot();
}

export function recordWakeSyncAttempt(attempt: number): void {
  if (phase !== "syncing") return;
  resyncAttempt = Math.max(0, attempt);
  commitSnapshot();
}

/** Unlocks `staleAllowed` and snaps `nowMs` only after wake fetches succeed. */
export function completeWakeSync(): void {
  nowMs = Date.now();
  phase = "settled";
  resyncAttempt = 0;
  commitSnapshot();
  syncTimers();
}

export function setLiveClockConnected(isConnected: boolean): void {
  if (connected === isConnected) return;
  connected = isConnected;
  commitSnapshot();
  syncTimers();
}

export function computeElapsedSeconds(
  sinceMs: number | null,
  referenceNowMs: number,
): number {
  if (sinceMs === null) return 0;
  return Math.max(0, Math.floor((referenceNowMs - sinceMs) / 1000));
}

function subscribeLiveClock(listener: () => void): () => void {
  const unsub = listeners.subscribe(listener);
  ensureVisibilitySubscription();
  return (): void => {
    unsub();
    ensureVisibilitySubscription();
  };
}

function subscribeSecondClock(listener: () => void): () => void {
  const wasEmpty = secondSubscribers.size === 0;
  const unsub = listeners.subscribe(listener);
  secondSubscribers.add(listener);
  ensureVisibilitySubscription();
  if (wasEmpty && !hidden && phase === "settled") {
    nowMs = Date.now();
    snapshot = buildSnapshot();
  }
  syncTimers();
  return (): void => {
    secondSubscribers.delete(listener);
    unsub();
    syncTimers();
    ensureVisibilitySubscription();
  };
}

function subscribeCalmClock(
  listener: () => void,
  nextBoundaryMs: number | null,
): () => void {
  const unsub = listeners.subscribe(listener);
  if (nextBoundaryMs !== null && Number.isFinite(nextBoundaryMs)) {
    calmDeadlines.set(listener, nextBoundaryMs);
  }
  ensureVisibilitySubscription();
  syncTimers();
  return (): void => {
    calmDeadlines.delete(listener);
    unsub();
    syncTimers();
    ensureVisibilitySubscription();
  };
}

export function useLiveClock(): LiveClockSnapshot {
  return useSyncExternalStore(subscribeLiveClock, readLiveClock, readLiveClock);
}

export function useLiveSecondClock(enabled = true): LiveClockSnapshot {
  return useSyncExternalStore(
    enabled ? subscribeSecondClock : subscribeLiveClock,
    readLiveClock,
    readLiveClock,
  );
}

export function useCalmClock(nextBoundaryMs: number | null): LiveClockSnapshot {
  const subscribe = useCallback(
    (listener: () => void) => subscribeCalmClock(listener, nextBoundaryMs),
    [nextBoundaryMs],
  );
  return useSyncExternalStore(subscribe, readLiveClock, readLiveClock);
}
