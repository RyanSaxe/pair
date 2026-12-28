/**
 * Single-owner Ping, Wake-Retry, and stalled-run eligibility controller shared
 * across Popover, Workbench, and Top-Edge Console. Every staleness and retry
 * decision derives exclusively from `LiveClockSnapshot`.
 */
import { useState } from "react";
import { useSingleTimer } from "../hooks/useDomPrimitives.ts";
import { HttpTransportError } from "../transport.ts";
import { computeElapsedSeconds, type LiveClockSnapshot } from "./liveClock.ts";

/** Empirical pickup threshold: normal mid-turn waits are 40-55s; offer Ping at 60s. */
const SENT_PING_THRESHOLD_SEC = 60;
export const DEFAULT_STALE_WAIT_MINUTES = 5;
export const PING_CONFIRM_MS = 2500;
export const PING_ERROR_MS = 4500;

type RunActionKind = "ping" | "retry";
export type RunActionPhase = "idle" | "sending" | "done" | "error";

export interface RunActionController {
  readonly kind: RunActionKind;
  readonly phase: RunActionPhase;
  readonly busy: boolean;
  readonly done: boolean;
  readonly failed: boolean;
  readonly errorMessage: string | null;
  readonly trigger: (event?: { stopPropagation?: () => void }) => void;
}

export function resolveStaleRunMinutes(
  configuredMinutes: number,
  clock: LiveClockSnapshot,
): number {
  return clock.staleAllowed ? configuredMinutes : 0;
}

export function canOfferSentPing(opts: {
  readonly clock: LiveClockSnapshot;
  readonly sinceMs: number | null;
  readonly settled?: boolean;
}): boolean {
  if (!opts.clock.staleAllowed || opts.settled === false) return false;
  if (opts.sinceMs === null) return false;
  return (
    computeElapsedSeconds(opts.sinceMs, opts.clock.nowMs) >=
    SENT_PING_THRESHOLD_SEC
  );
}

export function isQuietRunStale(opts: {
  readonly lastActivityMs: number;
  readonly staleRunMinutes: number;
  readonly clock: LiveClockSnapshot;
}): boolean {
  if (
    !opts.clock.staleAllowed ||
    opts.staleRunMinutes <= 0 ||
    opts.lastActivityMs <= 0
  ) {
    return false;
  }
  return (
    opts.clock.nowMs - opts.lastActivityMs >= opts.staleRunMinutes * 60_000
  );
}

/** Suppresses pre-sleep wake-retry banners while a post-wake resync is in flight. */
export const canShowWakeRetry = (clock: LiveClockSnapshot): boolean =>
  clock.phase === "settled";

function resolveRunActionErrorMessage(
  kind: RunActionKind,
  err: unknown,
): string {
  if (kind === "retry") return "Couldn't reach agent.";
  if (err instanceof HttpTransportError && err.serverError) {
    return `Could not ping agent: ${err.serverError}`;
  }
  if (err instanceof Error) {
    const trimmed = err.message.trim();
    if (trimmed.length > 0 && !trimmed.startsWith("Ping run failed (")) {
      return trimmed;
    }
  }
  return "Could not ping agent.";
}

export function useRunAction(options: {
  readonly kind: RunActionKind;
  readonly run?: () => Promise<unknown> | void;
  readonly holdDone?: boolean;
  readonly resetAfterDoneMs?: number;
  readonly resetAfterErrorMs?: number;
}): RunActionController {
  const [phase, setPhase] = useState<RunActionPhase>("idle");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const timer = useSingleTimer();

  const trigger = (event?: { stopPropagation?: () => void }): void => {
    event?.stopPropagation?.();
    if (!options.run || phase === "sending") return;
    if (options.holdDone && phase === "done") return;
    timer.clear();
    setPhase("sending");
    setErrorMessage(null);
    void Promise.resolve(options.run()).then(
      () => {
        if (options.holdDone || options.resetAfterDoneMs !== undefined) {
          setPhase("done");
          if (options.resetAfterDoneMs !== undefined) {
            timer.start(() => setPhase("idle"), options.resetAfterDoneMs);
          }
        } else {
          setPhase("idle");
        }
      },
      (err: unknown) => {
        if (options.resetAfterErrorMs === undefined) {
          setPhase("idle");
          return;
        }
        setPhase("error");
        setErrorMessage(resolveRunActionErrorMessage(options.kind, err));
        timer.start(() => {
          setPhase("idle");
          setErrorMessage(null);
        }, options.resetAfterErrorMs);
      },
    );
  };

  return {
    kind: options.kind,
    phase,
    busy: phase === "sending",
    done: phase === "done",
    failed: phase === "error",
    errorMessage,
    trigger,
  };
}
