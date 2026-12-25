/**
 * Serialized optimistic write queue and stale-echo filter for artifact feedback
 * inputs so rapid local edits never flicker back to superseded server echoes.
 */

const SETTLE_WINDOW_MS = 2000;

export interface InputSyncController<T> {
  write: (
    next: T,
    payload: unknown,
    send: (payload: unknown) => Promise<void>,
  ) => void;
  shouldApplyRemote: (incoming: T) => boolean;
  dispose: () => void;
}

function serializeValueKey(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

export function valuesEqual(a: unknown, b: unknown): boolean {
  return Object.is(a, b) || serializeValueKey(a) === serializeValueKey(b);
}

export function createInputSyncController<T>(
  initialValue: T,
  settleMs = SETTLE_WINDOW_MS,
): InputSyncController<T> {
  let inFlight = false;
  let dirty = false;
  let currentKey = serializeValueKey(initialValue);
  let pendingPayload: unknown = undefined;
  let pendingSend: ((payload: unknown) => Promise<void>) | null = null;
  let pendingEchoKey: string | null = null;
  const staleKeys = new Set<string>();
  let settleTimer: ReturnType<typeof setTimeout> | null = null;

  const clearSettleTimer = (): void => {
    if (settleTimer !== null) {
      clearTimeout(settleTimer);
      settleTimer = null;
    }
  };

  const scheduleSettle = (): void => {
    clearSettleTimer();
    settleTimer = setTimeout(() => {
      settleTimer = null;
      pendingEchoKey = null;
      staleKeys.clear();
    }, settleMs);
  };

  const flush = (): void => {
    if (inFlight || !dirty || !pendingSend) return;
    inFlight = true;
    dirty = false;
    const payload = pendingPayload;
    const send = pendingSend;
    void Promise.resolve()
      .then(() => send(payload))
      .catch(() => undefined)
      .finally(() => {
        inFlight = false;
        if (dirty) {
          flush();
        } else {
          scheduleSettle();
        }
      });
  };

  return {
    write(next, payload, send): void {
      clearSettleTimer();
      staleKeys.add(currentKey);
      const nextKey = serializeValueKey(next);
      currentKey = nextKey;
      staleKeys.delete(nextKey);
      pendingEchoKey = nextKey;
      pendingPayload = payload;
      pendingSend = send;
      dirty = true;
      flush();
    },
    shouldApplyRemote(incoming): boolean {
      if (inFlight || dirty) return false;
      const incomingKey = serializeValueKey(incoming);
      if (pendingEchoKey !== null) {
        if (incomingKey === pendingEchoKey) {
          pendingEchoKey = null;
          staleKeys.clear();
          clearSettleTimer();
          currentKey = incomingKey;
          return true;
        }
        if (staleKeys.has(incomingKey)) return false;
      }
      currentKey = incomingKey;
      return true;
    },
    dispose(): void {
      clearSettleTimer();
    },
  };
}
