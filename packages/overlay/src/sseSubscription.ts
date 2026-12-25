/**
 * Live server events over SSE with reconnect backoff, a grace period before
 * showing trouble, and a paused connection while the tab is hidden.
 */
import type {
  ConnectionState,
  ServerEvent,
} from "@ryansaxe/pair-protocol/overlay-types";
import { createSingleTimer } from "./hooks/scheduling.ts";
import { toRecord } from "./lib/decode.ts";
import {
  applyServerOverlayPrefs,
  parseOverlayPrefsFromConfigPayload,
} from "./state/overlayPrefs.ts";

const VALID_EVENT_TYPES = new Set<unknown>([
  "snapshot",
  "feedback",
  "status",
  "updated",
  "thread_reply",
  "reply_feedback",
  "delivery",
  "inbox_changed",
  "hubs_changed",
]);
const FORWARDED_HUB_EVENTS = [
  "collection:updated",
  "progress:updated",
  "feedback:created",
] as const;
const RECONNECT_BACKOFF_MS = [1000, 2000, 5000] as const;
const MAX_BACKOFF_MS = 5000;
const OFFLINE_AFTER_ERRORS = 3;
const RECONNECTING_GRACE_MS = 1500;
const HIDDEN_PAUSE_MS = 2500;
const RESUME_THROTTLE_MS = 800;

export interface SubscribeOptions {
  onConnectionChange?: (state: ConnectionState) => void;
  onReconnect?: () => void;
}

const isServerEvent = (value: unknown): value is ServerEvent =>
  VALID_EVENT_TYPES.has(toRecord(value)?.type);

const isDocumentHidden = (): boolean => document.visibilityState === "hidden";

function readEventJson(event: Event): unknown {
  if (!(event instanceof MessageEvent) || typeof event.data !== "string") {
    return undefined;
  }
  try {
    return JSON.parse(event.data);
  } catch {
    return undefined;
  }
}

function forwardHubEvent(type: string, event: Event): void {
  const payload = readEventJson(event);
  if (payload === undefined) return;
  window.dispatchEvent(
    new CustomEvent("pair:hub-event", { detail: { type, payload } }),
  );
}

function applyConfigEvent(event: Event): void {
  const overlay = parseOverlayPrefsFromConfigPayload(readEventJson(event));
  if (overlay) applyServerOverlayPrefs(overlay);
}

function announceReconnect(): void {
  window.dispatchEvent(new CustomEvent("pair:hub-reconnected"));
}

export function subscribeSse(
  apiBase: string,
  listener: (event: ServerEvent) => void,
  options: SubscribeOptions = {},
): () => void {
  let state: ConnectionState = navigator.onLine ? "connecting" : "offline";
  let consecutiveErrors = 0;
  let backoffIndex = 0;
  let pausedForHidden = isDocumentHidden();
  let reconnectPending = false;
  let lastResumeAt = Date.now();
  let source: EventSource | null = null;
  let sourceListeners = new AbortController();
  const lifetime = new AbortController();
  const isClosed = (): boolean => lifetime.signal.aborted;
  const reconnectTimer = createSingleTimer();
  const graceTimer = createSingleTimer();
  const hiddenTimer = createSingleTimer();

  const setState = (next: ConnectionState): void => {
    if (state === next) return;
    state = next;
    options.onConnectionChange?.(next);
  };
  const clearReconnect = (): void => {
    reconnectPending = false;
    reconnectTimer.clear();
  };
  const closeSource = (): void => {
    sourceListeners.abort();
    source?.close();
    source = null;
  };
  const pauseForHidden = (): void => {
    hiddenTimer.clear();
    clearReconnect();
    graceTimer.clear();
    closeSource();
    pausedForHidden = true;
  };
  const markConnected = (): void => {
    const recovering = state === "reconnecting" || state === "offline";
    consecutiveErrors = 0;
    setState("connected");
    if (!recovering) return;
    options.onReconnect?.();
    announceReconnect();
  };
  const scheduleReconnect = (): void => {
    if (isClosed() || reconnectPending) return;
    if (isDocumentHidden()) {
      pauseForHidden();
      return;
    }
    const delay = RECONNECT_BACKOFF_MS[backoffIndex] ?? MAX_BACKOFF_MS;
    backoffIndex += 1;
    reconnectPending = true;
    reconnectTimer.start(() => {
      reconnectPending = false;
      if (!isClosed() && !isDocumentHidden()) connectSource();
    }, delay);
  };

  const onMessage = (event: Event): void => {
    graceTimer.clear();
    consecutiveErrors = 0;
    backoffIndex = 0;
    setState("connected");
    const parsed = readEventJson(event);
    if (isServerEvent(parsed)) listener(parsed);
  };
  const onOpen = (): void => {
    clearReconnect();
    graceTimer.clear();
    backoffIndex = 0;
    markConnected();
  };
  const onError = (failed: EventSource): void => {
    consecutiveErrors += 1;
    if (!navigator.onLine || consecutiveErrors >= OFFLINE_AFTER_ERRORS) {
      graceTimer.clear();
      setState("offline");
    } else if (state === "connected" && !graceTimer.isPending()) {
      graceTimer.start(() => {
        if (consecutiveErrors > 0 && state === "connected") {
          setState("reconnecting");
        }
      }, RECONNECTING_GRACE_MS);
    }
    if (failed.readyState === EventSource.CLOSED) scheduleReconnect();
  };

  function connectSource(): void {
    if (isClosed()) return;
    hiddenTimer.clear();
    clearReconnect();
    closeSource();
    pausedForHidden = false;
    const next = new EventSource(`${apiBase}/events`);
    source = next;
    sourceListeners = new AbortController();
    const { signal } = sourceListeners;
    next.addEventListener("message", onMessage, { signal });
    next.addEventListener("config:updated", applyConfigEvent, { signal });
    next.addEventListener("open", onOpen, { signal });
    next.addEventListener("error", () => onError(next), { signal });
    for (const type of FORWARDED_HUB_EVENTS) {
      next.addEventListener(type, (event) => forwardHubEvent(type, event), {
        signal,
      });
    }
  }

  const isSourceDead = (): boolean =>
    !source || source.readyState === EventSource.CLOSED;
  const ensureLive = (): boolean => {
    if (!isSourceDead()) return false;
    backoffIndex = 0;
    if (state === "offline") setState("reconnecting");
    connectSource();
    return true;
  };
  const onOffline = (): void => {
    consecutiveErrors = OFFLINE_AFTER_ERRORS;
    setState("offline");
  };
  const onOnline = (): void => {
    consecutiveErrors = 0;
    if (isDocumentHidden()) {
      pausedForHidden = true;
    } else if (source?.readyState === EventSource.OPEN) {
      markConnected();
    } else {
      if (state === "offline") setState("reconnecting");
      ensureLive();
    }
  };
  const resume = (forceResync: boolean): void => {
    if (isDocumentHidden()) return;
    hiddenTimer.clear();
    const reconnected = ensureLive() || pausedForHidden;
    pausedForHidden = false;
    const now = Date.now();
    const justResumed = now - lastResumeAt < RESUME_THROTTLE_MS;
    if (justResumed && !forceResync && !reconnected) return;
    lastResumeAt = now;
    options.onReconnect?.();
    if (reconnected) announceReconnect();
  };
  const onVisibility = (): void => {
    if (!isDocumentHidden()) {
      resume(false);
    } else if (!pausedForHidden) {
      hiddenTimer.start(() => {
        if (isDocumentHidden()) pauseForHidden();
      }, HIDDEN_PAUSE_MS);
    }
  };

  options.onConnectionChange?.(state);
  if (!pausedForHidden) connectSource();
  const { signal } = lifetime;
  window.addEventListener("offline", onOffline, { signal });
  window.addEventListener("online", onOnline, { signal });
  document.addEventListener("visibilitychange", onVisibility, { signal });
  window.addEventListener(
    "pageshow",
    ({ persisted }) => {
      if (persisted || pausedForHidden || isSourceDead()) resume(persisted);
    },
    { signal },
  );
  window.addEventListener("pagehide", pauseForHidden, { signal });
  window.addEventListener("beforeunload", pauseForHidden, { signal });
  return (): void => {
    lifetime.abort();
    pauseForHidden();
  };
}
