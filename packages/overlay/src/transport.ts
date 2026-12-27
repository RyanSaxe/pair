import type {
  ConnectionState,
  ServerEvent,
  Anchor,
  Attachment,
  DeliveryReceipt,
  FeedbackState,
  InputDescriptor,
  OverlayConfig,
  PinOffset,
} from "@ryansaxe/pair-protocol/overlay-types";
import { createSingleTimer } from "./hooks/useDomPrimitives.ts";
import { toRecord, readFirstString } from "./lib/decode.ts";
import {
  applyServerOverlayPrefs,
  parseOverlayPrefsFromConfigPayload,
} from "./state/overlayPrefs.ts";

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
const RESUME_THROTTLE_MS = 800;

interface SubscribeOptions {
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

function applyConfigEvent(event: Event): void {
  const overlay = parseOverlayPrefsFromConfigPayload(readEventJson(event));
  if (overlay) applyServerOverlayPrefs(overlay);
}

function announceReconnect(): void {
  window.dispatchEvent(new CustomEvent("pair:hub-reconnected"));
}

function subscribeSse(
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
  let lastDataEventKey: string | null = null;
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

  const onMessage = (event: Event): void => {
    graceTimer.clear();
    consecutiveErrors = 0;
    backoffIndex = 0;
    setState("connected");
    const parsed = readEventJson(event);
    if (isServerEvent(parsed)) {
      listener(parsed);
      if (parsed.type === "artifact_data_updated") {
        forwardDataUpdate(parsed);
      } else if (parsed.type === "updated") {
        dispatchArtifactHubEvent("artifact:updated", parsed);
      }
    }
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

export type OverlayAction =
  | {
      type: "create_note";
      anchor: Anchor;
      text: string;
      draft: boolean;
      attachments: Attachment[];
    }
  | {
      type: "update_note";
      noteId: string;
      text?: string;
      draft?: boolean;
      attachments?: Attachment[];
      pinOffset?: PinOffset;
    }
  | { type: "delete_note"; noteId: string }
  | {
      type: "create_thread";
      anchor: Anchor;
      markdown: string;
      attachments: Attachment[];
      includeInReview: boolean;
      clientRequestId?: string;
    }
  | {
      type: "add_thread_message";
      threadId: string;
      markdown: string;
      attachments: Attachment[];
      selectedOptionId?: string;
      clientRequestId?: string;
    }
  | {
      type: "update_thread";
      threadId: string;
      includeInReview?: boolean;
      resolved?: boolean;
      unread?: boolean;
      toggleReaction?: { messageId: string; emoji: string };
      pinOffset?: PinOffset;
    }
  | { type: "delete_thread"; threadId: string }
  | {
      type: "create_submission";
      summary: string;
      intent?: string;
      noteIds?: string[];
      threadIds?: string[];
      attachments?: Attachment[];
    }
  | {
      type: "merge_inputs";
      inputs: Record<string, unknown>;
      inputMeta?: Record<string, InputDescriptor>;
    }
  | {
      type: "upload_asset";
      kind: "image" | "drawing";
      mimeType: "image/png" | "image/jpeg" | "image/webp";
      dataBase64: string;
      width: number;
      height: number;
      scene?: unknown;
    };

export interface WakeRetryRequest {
  targetKind: "submission" | "thread";
  targetId: string;
  messageId?: string;
  artifactId?: string;
}
export interface OverlayTransport {
  send(action: OverlayAction): Promise<unknown>;
  subscribe(
    listener: (event: ServerEvent) => void,
    options?: SubscribeOptions,
  ): () => void;
  fetchFeedback(): Promise<FeedbackState>;
  retryWake(body: WakeRetryRequest): Promise<DeliveryReceipt>;
  pingRun?(runId: string, artifactId?: string): Promise<void>;
}

const VALID_DELIVERY_STATES = new Set([
  "waking",
  "delivered",
  "wake_unavailable",
  "wake_failed",
]);

function isFeedbackState(value: unknown): value is FeedbackState {
  return (
    typeof value === "object" &&
    value !== null &&
    "artifactId" in value &&
    typeof value.artifactId === "string" &&
    "notes" in value &&
    Array.isArray(value.notes) &&
    "threads" in value &&
    Array.isArray(value.threads) &&
    "submissions" in value &&
    Array.isArray(value.submissions)
  );
}

function isDeliveryReceipt(value: unknown): value is DeliveryReceipt {
  return (
    typeof value === "object" &&
    value !== null &&
    "state" in value &&
    typeof value.state === "string" &&
    VALID_DELIVERY_STATES.has(value.state) &&
    "updatedAt" in value &&
    typeof value.updatedAt === "string"
  );
}

const ACTION_ROUTES: Record<
  OverlayAction["type"],
  {
    method: "POST" | "PATCH" | "DELETE";
    path: (b: string, id: string) => string;
    body?: boolean;
  }
> = {
  create_note: { method: "POST", path: (b) => `${b}/notes`, body: true },
  update_note: {
    method: "PATCH",
    path: (b, id) => `${b}/notes/${id}`,
    body: true,
  },
  delete_note: { method: "DELETE", path: (b, id) => `${b}/notes/${id}` },
  create_thread: { method: "POST", path: (b) => `${b}/threads`, body: true },
  add_thread_message: {
    method: "POST",
    path: (b, id) => `${b}/threads/${id}/messages`,
    body: true,
  },
  update_thread: {
    method: "PATCH",
    path: (b, id) => `${b}/threads/${id}`,
    body: true,
  },
  delete_thread: { method: "DELETE", path: (b, id) => `${b}/threads/${id}` },
  create_submission: {
    method: "POST",
    path: (b) => `${b}/submissions`,
    body: true,
  },
  merge_inputs: { method: "POST", path: (b) => `${b}/inputs`, body: true },
  upload_asset: { method: "POST", path: (b) => `${b}/assets`, body: true },
};

const requestBody = (action: OverlayAction): unknown =>
  action.type === "merge_inputs"
    ? { inputs: action.inputs, inputMeta: action.inputMeta }
    : action;

function actionToRequest(
  apiBase: string,
  action: OverlayAction,
): { readonly path: string; readonly init: RequestInit } {
  const { method, path, body } = ACTION_ROUTES[action.type];
  let id = "";
  if ("noteId" in action) id = encodeURIComponent(action.noteId);
  else if ("threadId" in action) id = encodeURIComponent(action.threadId);
  return {
    path: path(apiBase, id),
    init: body ? jsonRequest(method, requestBody(action)) : { method },
  };
}

export class HttpTransportError extends Error {
  readonly status: number;
  readonly serverError?: string;

  constructor(
    message: string,
    options: { readonly status: number; readonly serverError?: string },
  ) {
    super(message);
    this.name = "HttpTransportError";
    this.status = options.status;
    this.serverError = options.serverError;
  }
}

function parseServerErrorText(bodyText: string): string | undefined {
  const trimmed = bodyText.trim();
  if (!trimmed) return undefined;
  try {
    const rec = toRecord(JSON.parse(trimmed));
    const err = rec ? readFirstString(rec, ["error", "message"]) : "";
    if (err) return err;
  } catch {
    // Plain text response body
  }
  return trimmed.length <= 200 ? trimmed : undefined;
}

const jsonRequest = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

async function fetchOrThrow(
  url: string,
  init: RequestInit,
  label: string,
): Promise<Response> {
  const res = await fetch(url, init);
  if (res.ok) return res;
  const bodyText = await res.text();
  throw new HttpTransportError(`${label} (${res.status}): ${bodyText}`, {
    status: res.status,
    serverError: parseServerErrorText(bodyText),
  });
}

async function fetchJsonOrThrow(
  url: string,
  init: RequestInit,
  label: string,
): Promise<unknown> {
  return (await fetchOrThrow(url, init, label)).json();
}

export function createHttpTransport(config: OverlayConfig): OverlayTransport {
  return {
    send(action) {
      const { path, init } = actionToRequest(config.apiBase, action);
      return fetchJsonOrThrow(path, init, "Overlay request failed");
    },
    subscribe: (listener, options) =>
      subscribeSse(config.apiBase, listener, options),
    async fetchFeedback() {
      const parsed = await fetchJsonOrThrow(
        `${config.apiBase}/feedback`,
        { cache: "no-store" },
        "Fetch feedback failed",
      );
      if (!isFeedbackState(parsed)) throw new Error("Invalid feedback payload");
      return parsed;
    },
    async retryWake(body) {
      const { artifactId, ...payload } = body;
      const base = artifactId
        ? config.apiBase.replace(
            /\/__pair\/api\/artifacts\/[^/]+$/,
            `/__pair/api/artifacts/${encodeURIComponent(artifactId)}`,
          )
        : config.apiBase;
      const parsed = await fetchJsonOrThrow(
        `${base}/wake-retry`,
        jsonRequest("POST", payload),
        "Wake retry failed",
      );
      const rec = toRecord(parsed);
      if (!rec || !isDeliveryReceipt(rec.receipt)) {
        throw new Error("Invalid wake retry receipt payload");
      }
      return rec.receipt;
    },
    async pingRun(runId, artifactId) {
      const base = artifactId
        ? resolveTargetApiBase(config.apiBase, artifactId)
        : config.apiBase;
      await fetchOrThrow(
        `${base}/ping-run`,
        jsonRequest("POST", { runId }),
        "Ping run failed",
      );
    },
  };
}

interface ArtifactBridgeApi {
  setInput(key: string, value: unknown, meta?: InputDescriptor): Promise<void>;
  getInput(key: string): unknown;
  registerInput(key: string, meta: InputDescriptor): void;
  getInputMeta(key: string): InputDescriptor | undefined;
  annotate(selector: string, label?: string): void;
}

export function installArtifactBridge(options: {
  transport: OverlayTransport;
  getInputs: () => Record<string, unknown>;
  registerInput: (key: string, meta: InputDescriptor) => boolean;
  getInputMeta: (key: string) => InputDescriptor | undefined;
  onAnnotate: (selector: string, label: string) => void;
}): void {
  const api: ArtifactBridgeApi = {
    async setInput(key, value, meta) {
      if (meta) options.registerInput(key, meta);
      const effectiveMeta = meta ?? options.getInputMeta(key);
      await options.transport.send({
        type: "merge_inputs",
        inputs: { [key]: value },
        ...(effectiveMeta ? { inputMeta: { [key]: effectiveMeta } } : {}),
      });
    },
    getInput: (key) => options.getInputs()[key],
    registerInput(key, meta) {
      if (!options.registerInput(key, meta)) return;
      void options.transport
        .send({ type: "merge_inputs", inputs: {}, inputMeta: { [key]: meta } })
        .catch(() => undefined);
    },
    getInputMeta: (key) => options.getInputMeta(key),
    annotate: (selector, label) =>
      options.onAnnotate(selector, label ?? selector),
  };
  Object.defineProperty(window, "__artifact", {
    value: api,
    configurable: true,
    writable: true,
  });
}

export function isAttachment(value: unknown): value is Attachment {
  return (
    typeof value === "object" &&
    value !== null &&
    "id" in value &&
    typeof value.id === "string" &&
    "fileName" in value &&
    typeof value.fileName === "string"
  );
}

export function attachmentUrl(att: Attachment, apiBase: string): string {
  if (att.filePath.startsWith("/api/uploads/")) {
    return `/__pair${att.filePath}`;
  }
  return att.filePath.startsWith("/__pair/api/") ||
    att.filePath.startsWith("/api/")
    ? att.filePath
    : `${apiBase}/assets/${encodeURIComponent(att.fileName)}`;
}

export function resolveReplyBase(apiBase: string): string {
  return apiBase
    .replace(/\/+$/, "")
    .replace(/\/__pair\/api\/(?:artifacts\/)?([^/]+)$/, "/__pair/reply/$1");
}

export function resolveTargetApiBase(
  apiBase: string,
  targetId: string,
): string {
  const trimmed = apiBase.replace(/\/+$/, "");
  const encoded = encodeURIComponent(targetId);
  const replaced = trimmed.replace(
    /(\/__pair\/api(?:\/artifacts)?)\/[^/]+$/,
    `$1/${encoded}`,
  );
  return replaced === trimmed ? `/__pair/api/artifacts/${encoded}` : replaced;
}

export async function fetchConditionalJson(
  url: string,
  etag?: string,
): Promise<{
  readonly ok: boolean;
  readonly status: number;
  readonly body: unknown;
  readonly etag?: string;
}> {
  try {
    const res = await fetch(url, {
      cache: "no-store",
      ...(etag ? { headers: { "if-none-match": etag } } : {}),
    });
    const nextEtag = res.headers.get("etag") ?? undefined;
    if (res.status === 304) {
      return { ok: true, status: 304, body: null, etag: nextEtag ?? etag };
    }
    const body: unknown = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, body, etag: nextEtag };
  } catch {
    return { ok: false, status: 0, body: null };
  }
}
