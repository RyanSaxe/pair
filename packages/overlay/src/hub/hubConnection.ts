/**
 * Single owner for the overlay's hub SSE connection, browser wake/visibility
 * lifecycle, user-engagement capture registry, shared `/__pair/api/config`
 * store, and coalesced task scheduler.
 */
import type {
  ConnectionState,
  ServerEvent,
} from "@ryansaxe/pair-protocol/overlay-types";
import { createSingleTimer } from "../hooks/useDomPrimitives.ts";
import { readFirstString, toRecord } from "../lib/decode.ts";
import { createListenerSet } from "../state/storeUtils.ts";

type HubConnectionPhase =
  | "offline"
  | "paused_hidden"
  | "connecting"
  | "connected"
  | "reconnecting";

interface VisibilityChangeEvent {
  readonly visible: boolean;
  readonly sleptMs: number;
  readonly waking: boolean;
}

export interface WakeEvent {
  readonly sleptMs: number;
  readonly reconnected: boolean;
}

interface HubSubscribeOptions {
  readonly hubBase?: string;
  readonly onConnectionChange?: (state: ConnectionState) => void;
  readonly onWake?: (event: WakeEvent) => void;
}

type CoalescedTaskPhase = "idle" | "in_flight" | "rerun_queued";

export interface CoalescedTaskController {
  readonly getPhase: () => CoalescedTaskPhase;
  readonly schedule: (immediate?: boolean) => void;
  readonly dispose: () => void;
}

const BURST_COALESCE_MS = 40;

/** Runs async work without overlap, queueing at most one trailing rerun. */
export function createCoalescedTask(options: {
  readonly coalesceMs: number;
  readonly run: () => Promise<void>;
  readonly shouldRun?: () => boolean;
}): CoalescedTaskController {
  let phase: CoalescedTaskPhase = "idle";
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
    const now = Date.now();
    if (phase !== "idle") {
      if (
        immediate ||
        options.coalesceMs <= 0 ||
        now - lastStartedAt >= BURST_COALESCE_MS
      ) {
        phase = "rerun_queued";
      }
      return;
    }
    const waitMs = lastStartedAt + options.coalesceMs - now;
    if (immediate || options.coalesceMs <= 0 || lastStartedAt === 0) {
      start();
      return;
    }
    timer ??= setTimeout(start, Math.max(BURST_COALESCE_MS, waitMs));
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

// ── Shared HubConfigStore (single GET /__pair/api/config + SSE fan-out) ──

interface HubConfigSnapshot {
  readonly raw: unknown;
  readonly loaded: boolean;
  readonly version: number;
}

interface HubConfigStore {
  readonly getSnapshot: () => HubConfigSnapshot;
  readonly subscribe: (listener: () => void) => () => void;
  readonly ensureLoaded: () => Promise<unknown>;
  readonly applyServerPayload: (raw: unknown) => void;
  readonly patchConfig: (body: Record<string, unknown>) => Promise<unknown>;
}

function normalizeConfigPayload(raw: unknown): unknown {
  const rec = toRecord(raw);
  if (!rec) return null;
  return toRecord(rec.config) ? raw : { config: rec };
}

function createHubConfigStore(hubBase: string): HubConfigStore {
  const url = `${hubBase}/__pair/api/config`;
  const listeners = createListenerSet();
  let snapshot: HubConfigSnapshot = { raw: null, loaded: false, version: 0 };
  let inFlight: Promise<unknown> | null = null;

  const applyServerPayload = (raw: unknown): void => {
    const normalized = normalizeConfigPayload(raw);
    if (!normalized) return;
    snapshot = {
      raw: normalized,
      loaded: true,
      version: snapshot.version + 1,
    };
    listeners.emit();
  };

  const ensureLoaded = (): Promise<unknown> => {
    if (snapshot.loaded) return Promise.resolve(snapshot.raw);
    if (inFlight) return inFlight;
    if (typeof fetch !== "function") return Promise.resolve(null);
    inFlight = fetch(url, { headers: { Accept: "application/json" } })
      .then((res) => (res.ok ? res.json() : null))
      .then((raw: unknown) => {
        if (raw !== null) applyServerPayload(raw);
        return snapshot.raw;
      })
      .catch(() => null)
      .finally(() => {
        inFlight = null;
      });
    return inFlight;
  };

  const patchConfig = async (
    body: Record<string, unknown>,
  ): Promise<unknown> => {
    const res = await fetch(url, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const raw: unknown = await res.json().catch(() => null);
    if (raw !== null) applyServerPayload(raw);
    return raw;
  };

  return {
    getSnapshot: () => snapshot,
    subscribe: listeners.subscribe,
    ensureLoaded,
    applyServerPayload,
    patchConfig,
  };
}

const configStores = new Map<string, HubConfigStore>();

export function getHubConfigStore(hubBase = ""): HubConfigStore {
  const key = hubBase.replace(/\/+$/, "");
  const existing = configStores.get(key);
  if (existing) return existing;
  const created = createHubConfigStore(key);
  configStores.set(key, created);
  return created;
}

// ── Single user-engagement capture registry ──

const ENGAGEMENT_EVENTS = [
  "pointerdown",
  "keydown",
  "wheel",
  "touchstart",
] as const;

const engagementListeners = new Set<() => void>();
let engagementAbort: AbortController | null = null;

function onTrustedEngagement(event: Event): void {
  if (!event.isTrusted) return;
  for (const listener of engagementListeners) listener();
}

function attachEngagementListeners(): void {
  if (engagementAbort || typeof window === "undefined") return;
  engagementAbort = new AbortController();
  const { signal } = engagementAbort;
  for (const type of ENGAGEMENT_EVENTS) {
    window.addEventListener(type, onTrustedEngagement, {
      capture: true,
      passive: true,
      signal,
    });
  }
}

export function onUserEngaged(listener: () => void): () => void {
  engagementListeners.add(listener);
  attachEngagementListeners();
  return (): void => {
    engagementListeners.delete(listener);
    if (engagementListeners.size === 0) {
      engagementAbort?.abort();
      engagementAbort = null;
    }
  };
}

// ── Single browser visibility / wake / network lifecycle owner ──

const WAKE_RESYNC_THRESHOLD_MS = 2000;

interface ManagedConnection {
  readonly needsReconnect: () => boolean;
  readonly handleVisible: (sleptMs: number) => void;
  readonly handleHidden: () => void;
  readonly handlePageShow: (persisted: boolean, sleptMs: number) => void;
  readonly handlePageHide: () => void;
  readonly handleOnline: () => void;
  readonly handleOffline: () => void;
}

const visibilityListeners = new Set<(event: VisibilityChangeEvent) => void>();
const beforeUnloadListeners = new Set<() => void>();
const activeConnections = new Set<ManagedConnection>();
let lifecycleAbort: AbortController | null = null;
let hiddenAtMs: number | null = null;

const isDocumentHidden = (): boolean =>
  typeof document !== "undefined" && document.visibilityState === "hidden";

function consumeSleptMs(): number {
  const sleptMs =
    hiddenAtMs === null ? 0 : Math.max(0, Date.now() - hiddenAtMs);
  hiddenAtMs = null;
  return sleptMs;
}

function anyConnectionNeedsReconnect(): boolean {
  for (const conn of activeConnections) {
    if (conn.needsReconnect()) return true;
  }
  return false;
}

function emitVisibility(event: VisibilityChangeEvent): void {
  for (const listener of visibilityListeners) listener(event);
}

function handleDocumentVisibility(): void {
  if (isDocumentHidden()) {
    hiddenAtMs ??= Date.now();
    emitVisibility({ visible: false, sleptMs: 0, waking: false });
    for (const conn of activeConnections) conn.handleHidden();
    return;
  }
  const sleptMs = consumeSleptMs();
  const waking =
    sleptMs >= WAKE_RESYNC_THRESHOLD_MS || anyConnectionNeedsReconnect();
  emitVisibility({ visible: true, sleptMs, waking });
  for (const conn of activeConnections) conn.handleVisible(sleptMs);
}

function handleWindowPageShow(event: Event): void {
  const persisted =
    typeof PageTransitionEvent !== "undefined" &&
    event instanceof PageTransitionEvent
      ? event.persisted
      : Boolean(toRecord(event)?.persisted);
  const sleptMs = consumeSleptMs();
  const waking =
    persisted ||
    sleptMs >= WAKE_RESYNC_THRESHOLD_MS ||
    anyConnectionNeedsReconnect();
  if (waking && !isDocumentHidden()) {
    emitVisibility({ visible: true, sleptMs, waking: true });
  }
  for (const conn of activeConnections) {
    conn.handlePageShow(persisted, sleptMs);
  }
}

function handleWindowPageHide(): void {
  hiddenAtMs ??= Date.now();
  for (const conn of activeConnections) conn.handlePageHide();
}

function handleWindowBeforeUnload(): void {
  for (const conn of activeConnections) conn.handlePageHide();
  for (const listener of beforeUnloadListeners) listener();
}

function handleWindowOnline(): void {
  for (const conn of activeConnections) conn.handleOnline();
}

function handleWindowOffline(): void {
  for (const conn of activeConnections) conn.handleOffline();
}

function syncLifecycleListeners(): void {
  const needed =
    visibilityListeners.size > 0 ||
    beforeUnloadListeners.size > 0 ||
    activeConnections.size > 0;
  if (!needed) {
    lifecycleAbort?.abort();
    lifecycleAbort = null;
    hiddenAtMs = null;
    return;
  }
  if (
    lifecycleAbort ||
    typeof window === "undefined" ||
    typeof document === "undefined"
  ) {
    return;
  }
  hiddenAtMs = isDocumentHidden() ? Date.now() : null;
  lifecycleAbort = new AbortController();
  const { signal } = lifecycleAbort;
  document.addEventListener("visibilitychange", handleDocumentVisibility, {
    signal,
  });
  window.addEventListener("pageshow", handleWindowPageShow, { signal });
  window.addEventListener("pagehide", handleWindowPageHide, { signal });
  window.addEventListener("beforeunload", handleWindowBeforeUnload, { signal });
  window.addEventListener("online", handleWindowOnline, { signal });
  window.addEventListener("offline", handleWindowOffline, { signal });
}

export function onVisibilityChange(
  listener: (event: VisibilityChangeEvent) => void,
): () => void {
  visibilityListeners.add(listener);
  syncLifecycleListeners();
  return (): void => {
    visibilityListeners.delete(listener);
    syncLifecycleListeners();
  };
}

export function onBeforeUnload(listener: () => void): () => void {
  beforeUnloadListeners.add(listener);
  syncLifecycleListeners();
  return (): void => {
    beforeUnloadListeners.delete(listener);
    syncLifecycleListeners();
  };
}

// ── SSE Connection FSM ──

const VALID_EVENT_TYPES = new Set<unknown>([
  "snapshot",
  "feedback",
  "status",
  "updated",
  "artifact_data_updated",
  "liveness",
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

const isServerEvent = (value: unknown): value is ServerEvent =>
  VALID_EVENT_TYPES.has(toRecord(value)?.type);

const phaseToConnectionState = (phase: HubConnectionPhase): ConnectionState =>
  phase === "paused_hidden" ? "connecting" : phase;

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

function artifactDataEventKey(raw: unknown): string | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const updatedAt = readFirstString(rec, ["updatedAt"]);
  const artifactId = readFirstString(rec, ["artifactId", "targetId"]);
  const rev = typeof rec.revision === "number" ? String(rec.revision) : "";
  return updatedAt && artifactId ? `${artifactId}:${rev}:${updatedAt}` : null;
}

function dispatchArtifactHubEvent(
  type: "artifact:data-updated" | "artifact:updated",
  raw: unknown,
): void {
  const record = toRecord(raw);
  const detail = record
    ? { ...record, type, payload: record }
    : { type, payload: raw };
  window.dispatchEvent(new CustomEvent("pair:hub-event", { detail }));
}

function forwardHubEvent(type: string, event: Event): void {
  const payload = readEventJson(event);
  if (payload === undefined) return;
  window.dispatchEvent(
    new CustomEvent("pair:hub-event", { detail: { type, payload } }),
  );
}

function announceReconnect(): void {
  window.dispatchEvent(new CustomEvent("pair:hub-reconnected"));
}

function resolveInitialPhase(): HubConnectionPhase {
  if (typeof navigator !== "undefined" && !navigator.onLine) return "offline";
  return isDocumentHidden() ? "paused_hidden" : "connecting";
}

export function subscribeHubConnection(
  apiBase: string,
  listener: (event: ServerEvent) => void,
  options: HubSubscribeOptions = {},
): () => void {
  const configStore = getHubConfigStore(options.hubBase ?? "");
  let phase: HubConnectionPhase = resolveInitialPhase();
  let lastReportedState: ConnectionState = phaseToConnectionState(phase);
  let consecutiveErrors = 0;
  let backoffIndex = 0;
  let reconnectPending = false;
  let closed = false;
  let lastDataEventKey: string | null = null;
  let source: EventSource | null = null;
  let sourceListeners = new AbortController();
  const reconnectTimer = createSingleTimer();
  const graceTimer = createSingleTimer();
  const hiddenTimer = createSingleTimer();

  const setPhase = (next: HubConnectionPhase): void => {
    phase = next;
    const mapped = phaseToConnectionState(next);
    if (mapped === lastReportedState) return;
    lastReportedState = mapped;
    options.onConnectionChange?.(mapped);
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
    if (phase !== "offline") setPhase("paused_hidden");
  };
  const isSourceDead = (): boolean =>
    !source || source.readyState === EventSource.CLOSED;

  const markConnected = (): void => {
    const recovering = phase === "reconnecting" || phase === "offline";
    consecutiveErrors = 0;
    if (recovering) options.onWake?.({ sleptMs: 0, reconnected: true });
    setPhase("connected");
    if (recovering) announceReconnect();
  };

  const forwardDataUpdate = (payload: unknown): void => {
    const key = artifactDataEventKey(payload);
    if (key && key === lastDataEventKey) return;
    lastDataEventKey = key;
    dispatchArtifactHubEvent("artifact:data-updated", payload);
  };
  const onArtifactDataEvent = (event: Event): void => {
    const payload = readEventJson(event);
    if (payload !== undefined) forwardDataUpdate(payload);
  };
  const onConfigEvent = (event: Event): void => {
    const payload = readEventJson(event);
    if (payload !== undefined) configStore.applyServerPayload(payload);
  };
  const onMessage = (event: Event): void => {
    graceTimer.clear();
    consecutiveErrors = 0;
    backoffIndex = 0;
    setPhase("connected");
    const parsed = readEventJson(event);
    if (!isServerEvent(parsed)) return;
    listener(parsed);
    if (parsed.type === "artifact_data_updated") {
      forwardDataUpdate(parsed);
    } else if (parsed.type === "updated") {
      dispatchArtifactHubEvent("artifact:updated", parsed);
    }
  };
  const onOpen = (): void => {
    clearReconnect();
    graceTimer.clear();
    backoffIndex = 0;
    markConnected();
  };
  const scheduleReconnect = (): void => {
    if (closed || reconnectPending) return;
    if (isDocumentHidden()) {
      pauseForHidden();
      return;
    }
    const delay = RECONNECT_BACKOFF_MS[backoffIndex] ?? MAX_BACKOFF_MS;
    backoffIndex += 1;
    reconnectPending = true;
    reconnectTimer.start(() => {
      reconnectPending = false;
      if (!closed && !isDocumentHidden()) connectSource();
    }, delay);
  };
  const onError = (failed: EventSource): void => {
    consecutiveErrors += 1;
    if (
      (typeof navigator !== "undefined" && !navigator.onLine) ||
      consecutiveErrors >= OFFLINE_AFTER_ERRORS
    ) {
      graceTimer.clear();
      setPhase("offline");
    } else if (phase === "connected" && !graceTimer.isPending()) {
      graceTimer.start(() => {
        if (consecutiveErrors > 0 && phase === "connected") {
          setPhase("reconnecting");
        }
      }, RECONNECTING_GRACE_MS);
    }
    if (failed.readyState === EventSource.CLOSED) scheduleReconnect();
  };

  function connectSource(): void {
    if (closed) return;
    hiddenTimer.clear();
    clearReconnect();
    closeSource();
    setPhase(
      phase === "offline" || phase === "reconnecting"
        ? "reconnecting"
        : "connecting",
    );
    const next = new EventSource(`${apiBase}/events`);
    source = next;
    sourceListeners = new AbortController();
    const { signal } = sourceListeners;
    next.addEventListener("message", onMessage, { signal });
    next.addEventListener("config:updated", onConfigEvent, { signal });
    next.addEventListener("artifact_data_updated", onArtifactDataEvent, {
      signal,
    });
    next.addEventListener("artifact:data-updated", onArtifactDataEvent, {
      signal,
    });
    next.addEventListener(
      "updated",
      (event) => {
        const payload = readEventJson(event);
        if (payload !== undefined) {
          dispatchArtifactHubEvent("artifact:updated", payload);
        }
      },
      { signal },
    );
    next.addEventListener("open", onOpen, { signal });
    next.addEventListener("error", () => onError(next), { signal });
    for (const type of FORWARDED_HUB_EVENTS) {
      next.addEventListener(type, (event) => forwardHubEvent(type, event), {
        signal,
      });
    }
  }

  const ensureLive = (): boolean => {
    if (!isSourceDead()) return false;
    backoffIndex = 0;
    connectSource();
    return true;
  };
  const resume = (forceResync: boolean, sleptMs: number): void => {
    if (isDocumentHidden()) return;
    hiddenTimer.clear();
    const wasPaused = phase === "paused_hidden";
    const reconnected = ensureLive() || wasPaused;
    if (!forceResync && !reconnected && sleptMs < WAKE_RESYNC_THRESHOLD_MS) {
      return;
    }
    options.onWake?.({ sleptMs, reconnected });
    if (reconnected) announceReconnect();
  };

  const managed: ManagedConnection = {
    needsReconnect: () => phase === "paused_hidden" || isSourceDead(),
    handleVisible: (sleptMs) => resume(false, sleptMs),
    handleHidden: () => {
      if (phase === "paused_hidden") return;
      hiddenTimer.start(() => {
        if (isDocumentHidden()) pauseForHidden();
      }, HIDDEN_PAUSE_MS);
    },
    handlePageShow: (persisted, sleptMs) => {
      if (
        persisted ||
        phase === "paused_hidden" ||
        isSourceDead() ||
        sleptMs >= WAKE_RESYNC_THRESHOLD_MS
      ) {
        resume(persisted, sleptMs);
      }
    },
    handlePageHide: pauseForHidden,
    handleOffline: () => {
      consecutiveErrors = OFFLINE_AFTER_ERRORS;
      setPhase("offline");
    },
    handleOnline: () => {
      consecutiveErrors = 0;
      if (isDocumentHidden()) {
        setPhase("paused_hidden");
      } else if (source?.readyState === EventSource.OPEN) {
        markConnected();
      } else {
        setPhase("reconnecting");
        ensureLive();
      }
    },
  };

  options.onConnectionChange?.(lastReportedState);
  activeConnections.add(managed);
  syncLifecycleListeners();
  if (phase !== "paused_hidden" && phase !== "offline") connectSource();

  return (): void => {
    closed = true;
    activeConnections.delete(managed);
    syncLifecycleListeners();
    hiddenTimer.clear();
    clearReconnect();
    graceTimer.clear();
    closeSource();
  };
}
