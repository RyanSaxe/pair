/**
 * Overlay transport contract (send, subscribe, fetchFeedback, retryWake)
 * decoupling the browser UI from HTTP/SSE with ConnectionState tracking,
 * reconnect callbacks, and the window.__artifact bridge API.
 */
import type {
  Anchor,
  Attachment,
  ConnectionState,
  DeliveryReceipt,
  FeedbackState,
  InputDescriptor,
  OverlayConfig,
  PinOffset,
  ServerEvent,
} from "@ryansaxe/pair-protocol/overlay-types";
import {
  applyServerOverlayPrefs,
  parseOverlayPrefsFromConfigPayload,
} from "./state/overlayPrefs.ts";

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
    }
  | {
      type: "add_thread_message";
      threadId: string;
      markdown: string;
      attachments: Attachment[];
      selectedOptionId?: string;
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
  /** Target artifact/collection ID when retrying a cross-target thread from Inbox. */
  artifactId?: string;
}

export interface SubscribeOptions {
  onConnectionChange?: (state: ConnectionState) => void;
  onReconnect?: () => void;
}

export interface OverlayTransport {
  send(action: OverlayAction): Promise<unknown>;
  subscribe(
    listener: (event: ServerEvent) => void,
    options?: SubscribeOptions,
  ): () => void;
  fetchFeedback(): Promise<FeedbackState>;
  retryWake(body: WakeRetryRequest): Promise<DeliveryReceipt>;
  pingRun?(runId: string): Promise<void>;
}

interface HttpSpec {
  path: string;
  method: "POST" | "PATCH" | "DELETE";
  body?: unknown;
}

interface RouteEntry {
  method: "POST" | "PATCH" | "DELETE";
  path: (apiBase: string, id: string) => string;
  withBody?: boolean;
}

const VALID_EVENT_TYPES = new Set([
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

const VALID_DELIVERY_STATES = new Set([
  "waking",
  "delivered",
  "wake_unavailable",
  "wake_failed",
]);

const OFFLINE_ERROR_THRESHOLD = 3;
const RECONNECT_BACKOFF_MS = [1000, 2000, 5000] as const;
const RECONNECT_GRACE_MS = 1500;
const RESUME_RECONNECT_DEBOUNCE_MS = 800;

function isServerEvent(value: unknown): value is ServerEvent {
  if (typeof value !== "object" || value === null || !("type" in value)) {
    return false;
  }
  return typeof value.type === "string" && VALID_EVENT_TYPES.has(value.type);
}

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
  if (typeof value !== "object" || value === null) return false;
  return (
    "state" in value &&
    typeof value.state === "string" &&
    VALID_DELIVERY_STATES.has(value.state) &&
    "updatedAt" in value &&
    typeof value.updatedAt === "string"
  );
}

function extractReceipt(payload: unknown): DeliveryReceipt | null {
  if (
    typeof payload !== "object" ||
    payload === null ||
    !("receipt" in payload)
  ) {
    return null;
  }
  return isDeliveryReceipt(payload.receipt) ? payload.receipt : null;
}

const ACTION_ROUTES: Record<OverlayAction["type"], RouteEntry> = {
  create_note: {
    method: "POST",
    path: (b) => `${b}/notes`,
    withBody: true,
  },
  update_note: {
    method: "PATCH",
    path: (b, id) => `${b}/notes/${id}`,
    withBody: true,
  },
  delete_note: {
    method: "DELETE",
    path: (b, id) => `${b}/notes/${id}`,
  },
  create_thread: {
    method: "POST",
    path: (b) => `${b}/threads`,
    withBody: true,
  },
  add_thread_message: {
    method: "POST",
    path: (b, id) => `${b}/threads/${id}/messages`,
    withBody: true,
  },
  update_thread: {
    method: "PATCH",
    path: (b, id) => `${b}/threads/${id}`,
    withBody: true,
  },
  delete_thread: {
    method: "DELETE",
    path: (b, id) => `${b}/threads/${id}`,
  },
  create_submission: {
    method: "POST",
    path: (b) => `${b}/submissions`,
    withBody: true,
  },
  merge_inputs: {
    method: "POST",
    path: (b) => `${b}/inputs`,
    withBody: true,
  },
  upload_asset: {
    method: "POST",
    path: (b) => `${b}/assets`,
    withBody: true,
  },
};

function actionEntityId(action: OverlayAction): string {
  if ("noteId" in action) return encodeURIComponent(action.noteId);
  if ("threadId" in action) return encodeURIComponent(action.threadId);
  return "";
}

function buildActionBody(action: OverlayAction): unknown {
  if (action.type !== "merge_inputs") return action;
  if (action.inputMeta) {
    return { inputs: action.inputs, inputMeta: action.inputMeta };
  }
  return { inputs: action.inputs };
}

function actionToHttp(apiBase: string, action: OverlayAction): HttpSpec {
  const route = ACTION_ROUTES[action.type];
  const path = route.path(apiBase, actionEntityId(action));
  if (!route.withBody) return { path, method: route.method };
  return { path, method: route.method, body: buildActionBody(action) };
}

function parseSseEvent(msg: Event): ServerEvent | null {
  if (!(msg instanceof MessageEvent) || typeof msg.data !== "string") {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(msg.data);
    return isServerEvent(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

const FORWARDED_HUB_EVENTS = [
  "collection:updated",
  "progress:updated",
  "feedback:created",
] as const;

const HIDDEN_DISCONNECT_MS = 2_500;

function isDocumentHidden(): boolean {
  return (
    typeof document !== "undefined" && document.visibilityState === "hidden"
  );
}

function dispatchHubEvent(type: string, rawData: string): void {
  try {
    const payload: unknown = JSON.parse(rawData);
    window.dispatchEvent(
      new CustomEvent("pair:hub-event", { detail: { type, payload } }),
    );
  } catch {
    // Ignore malformed hub event
  }
}

function dispatchHubReconnected(): void {
  window.dispatchEvent(new CustomEvent("pair:hub-reconnected"));
}

function attachForwardedHubEvents(
  source: EventSource,
  isActive: () => boolean,
): () => void {
  const cleanups: Array<() => void> = [];
  for (const eventName of FORWARDED_HUB_EVENTS) {
    const handler = (msg: Event): void => {
      if (!isActive() || !(msg instanceof MessageEvent)) return;
      if (typeof msg.data === "string") {
        dispatchHubEvent(eventName, msg.data);
      }
    };
    source.addEventListener(eventName, handler);
    cleanups.push(() => source.removeEventListener(eventName, handler));
  }
  return (): void => {
    for (const cleanup of cleanups) cleanup();
  };
}

function subscribeSse(
  apiBase: string,
  listener: (event: ServerEvent) => void,
  options?: SubscribeOptions,
): () => void {
  let state: ConnectionState = navigator.onLine ? "connecting" : "offline";
  let consecutiveErrors = 0;
  let backoffIndex = 0;
  let closed = false;
  let pausedForHidden = false;
  let source: EventSource | null = null;
  let detachCurrent: (() => void) | null = null;
  let reconnectTimer: number | null = null;
  let reconnectGraceTimer: number | null = null;
  let hiddenDisconnectTimer: number | null = null;
  let lastResumeReconnectAt = Date.now();

  const setState = (next: ConnectionState): void => {
    if (state === next) return;
    state = next;
    options?.onConnectionChange?.(next);
  };
  options?.onConnectionChange?.(state);

  const clearHiddenDisconnectTimer = (): void => {
    if (hiddenDisconnectTimer !== null) {
      window.clearTimeout(hiddenDisconnectTimer);
      hiddenDisconnectTimer = null;
    }
  };

  const clearReconnectGraceTimer = (): void => {
    if (reconnectGraceTimer !== null) {
      window.clearTimeout(reconnectGraceTimer);
      reconnectGraceTimer = null;
    }
  };

  const scheduleReconnectingState = (): void => {
    if (closed || state !== "connected" || reconnectGraceTimer !== null) return;
    reconnectGraceTimer = window.setTimeout(() => {
      reconnectGraceTimer = null;
      if (!closed && consecutiveErrors > 0 && state === "connected") {
        setState("reconnecting");
      }
    }, RECONNECT_GRACE_MS);
  };

  const clearReconnectTimer = (): void => {
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  };

  const closeCurrentSource = (): void => {
    detachCurrent?.();
    detachCurrent = null;
    source = null;
  };

  const pauseForHidden = (): void => {
    clearHiddenDisconnectTimer();
    clearReconnectTimer();
    clearReconnectGraceTimer();
    closeCurrentSource();
    pausedForHidden = true;
  };

  const scheduleHiddenPause = (): void => {
    if (closed || pausedForHidden || hiddenDisconnectTimer !== null) return;
    hiddenDisconnectTimer = window.setTimeout(() => {
      hiddenDisconnectTimer = null;
      if (!closed && isDocumentHidden()) pauseForHidden();
    }, HIDDEN_DISCONNECT_MS);
  };

  const notifyReconnect = (): void => {
    options?.onReconnect?.();
    dispatchHubReconnected();
  };

  const scheduleReconnect = (): void => {
    if (closed || reconnectTimer !== null) return;
    if (isDocumentHidden()) {
      pauseForHidden();
      return;
    }
    const idx = Math.min(backoffIndex, RECONNECT_BACKOFF_MS.length - 1);
    const delay = RECONNECT_BACKOFF_MS[idx] ?? 5000;
    backoffIndex += 1;
    reconnectTimer = window.setTimeout(() => {
      reconnectTimer = null;
      if (!closed && !isDocumentHidden()) connectSource();
    }, delay);
  };

  const connectSource = (): void => {
    if (closed) return;
    clearHiddenDisconnectTimer();
    clearReconnectTimer();
    closeCurrentSource();
    pausedForHidden = false;
    const next = new EventSource(`${apiBase}/events`);
    source = next;
    const isActive = (): boolean => !closed && source === next;

    const onMessage = (msg: Event): void => {
      if (!isActive()) return;
      const parsed = parseSseEvent(msg);
      clearReconnectGraceTimer();
      consecutiveErrors = 0;
      backoffIndex = 0;
      if (state !== "connected") {
        setState("connected");
      }
      if (parsed) listener(parsed);
    };
    const onOpen = (): void => {
      if (!isActive()) return;
      clearReconnectTimer();
      clearReconnectGraceTimer();
      backoffIndex = 0;
      const recovering = state === "reconnecting" || state === "offline";
      consecutiveErrors = 0;
      setState("connected");
      if (recovering) notifyReconnect();
    };
    const onError = (): void => {
      if (!isActive()) return;
      consecutiveErrors += 1;
      const offline =
        !navigator.onLine || consecutiveErrors >= OFFLINE_ERROR_THRESHOLD;
      if (offline) {
        clearReconnectGraceTimer();
        setState("offline");
      } else {
        scheduleReconnectingState();
      }
      if (next.readyState === EventSource.CLOSED) scheduleReconnect();
    };

    const onConfigUpdated = (msg: Event): void => {
      if (!isActive() || !(msg instanceof MessageEvent)) return;
      if (typeof msg.data !== "string") return;
      try {
        const parsed: unknown = JSON.parse(msg.data);
        const overlay = parseOverlayPrefsFromConfigPayload(parsed);
        if (overlay) applyServerOverlayPrefs(overlay);
      } catch {
        // Ignore malformed config event
      }
    };

    const detachForwarded = attachForwardedHubEvents(next, isActive);
    next.addEventListener("message", onMessage);
    next.addEventListener("config:updated", onConfigUpdated);
    next.addEventListener("open", onOpen);
    next.addEventListener("error", onError);
    detachCurrent = (): void => {
      detachForwarded();
      next.removeEventListener("message", onMessage);
      next.removeEventListener("config:updated", onConfigUpdated);
      next.removeEventListener("open", onOpen);
      next.removeEventListener("error", onError);
      next.close();
    };
  };

  const ensureLiveSource = (): boolean => {
    if (!source || source.readyState === EventSource.CLOSED) {
      backoffIndex = 0;
      if (state === "offline") setState("reconnecting");
      connectSource();
      return true;
    }
    return false;
  };

  const onNetworkChange = (ev: Event): void => {
    if (ev.type === "offline") {
      consecutiveErrors = OFFLINE_ERROR_THRESHOLD;
      setState("offline");
      return;
    }
    consecutiveErrors = 0;
    if (isDocumentHidden()) {
      pausedForHidden = true;
      return;
    }
    if (source?.readyState === EventSource.OPEN) {
      const recovering = state !== "connected";
      setState("connected");
      if (recovering) notifyReconnect();
      return;
    }
    if (state === "offline") setState("reconnecting");
    ensureLiveSource();
  };

  const shouldThrottleResume = (now: number, forceSync: boolean): boolean =>
    !forceSync && now - lastResumeReconnectAt < RESUME_RECONNECT_DEBOUNCE_MS;

  const handleResume = (forceResync = false): void => {
    if (closed || isDocumentHidden()) return;
    clearHiddenDisconnectTimer();
    const wasPaused = pausedForHidden;
    pausedForHidden = false;
    const reconnected = ensureLiveSource() || wasPaused;
    const now = Date.now();
    if (shouldThrottleResume(now, forceResync || reconnected)) return;
    lastResumeReconnectAt = now;
    options?.onReconnect?.();
    if (reconnected) dispatchHubReconnected();
  };

  const onVisibilityChange = (): void => {
    if (isDocumentHidden()) {
      scheduleHiddenPause();
    } else {
      handleResume(false);
    }
  };

  const onPageShow = (ev: PageTransitionEvent): void => {
    if (
      !ev.persisted &&
      !pausedForHidden &&
      source &&
      source.readyState !== EventSource.CLOSED
    ) {
      return;
    }
    handleResume(ev.persisted);
  };

  const onPageHide = (): void => {
    pauseForHidden();
  };

  if (isDocumentHidden()) {
    pausedForHidden = true;
  } else {
    connectSource();
  }
  window.addEventListener("offline", onNetworkChange);
  window.addEventListener("online", onNetworkChange);
  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("pageshow", onPageShow);
  window.addEventListener("pagehide", onPageHide);
  window.addEventListener("beforeunload", onPageHide);
  return (): void => {
    closed = true;
    clearHiddenDisconnectTimer();
    clearReconnectTimer();
    clearReconnectGraceTimer();
    closeCurrentSource();
    window.removeEventListener("offline", onNetworkChange);
    window.removeEventListener("online", onNetworkChange);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    window.removeEventListener("pageshow", onPageShow);
    window.removeEventListener("pagehide", onPageHide);
    window.removeEventListener("beforeunload", onPageHide);
  };
}

export function createHttpTransport(config: OverlayConfig): OverlayTransport {
  return {
    async send(action: OverlayAction): Promise<unknown> {
      const spec = actionToHttp(config.apiBase, action);
      const response = await fetch(spec.path, {
        method: spec.method,
        headers:
          spec.body === undefined
            ? undefined
            : { "content-type": "application/json" },
        body: spec.body === undefined ? undefined : JSON.stringify(spec.body),
      });
      if (!response.ok) {
        const text = await response.text();
        throw new Error(`Overlay request failed (${response.status}): ${text}`);
      }
      return response.json();
    },

    subscribe(
      listener: (event: ServerEvent) => void,
      options?: SubscribeOptions,
    ): () => void {
      return subscribeSse(config.apiBase, listener, options);
    },

    async fetchFeedback(): Promise<FeedbackState> {
      const response = await fetch(`${config.apiBase}/feedback`, {
        cache: "no-store",
      });
      if (!response.ok) {
        const text = await response.text();
        throw new Error(`Fetch feedback failed (${response.status}): ${text}`);
      }
      const parsed: unknown = await response.json();
      if (!isFeedbackState(parsed)) {
        throw new Error("Invalid feedback payload");
      }
      return parsed;
    },

    async retryWake(body: WakeRetryRequest): Promise<DeliveryReceipt> {
      const { artifactId, ...payload } = body;
      const targetApiBase = artifactId
        ? config.apiBase.replace(
            /\/__pair\/api\/artifacts\/[^/]+$/,
            `/__pair/api/artifacts/${encodeURIComponent(artifactId)}`,
          )
        : config.apiBase;
      const response = await fetch(`${targetApiBase}/wake-retry`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!response.ok) {
        const text = await response.text();
        throw new Error(`Wake retry failed (${response.status}): ${text}`);
      }
      const parsed: unknown = await response.json();
      const receipt = extractReceipt(parsed);
      if (!receipt) {
        throw new Error("Invalid wake retry receipt payload");
      }
      return receipt;
    },

    async pingRun(runId: string): Promise<void> {
      const response = await fetch(`${config.apiBase}/ping-run`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ runId }),
      });
      if (!response.ok) {
        const text = await response.text();
        throw new Error(`Ping run failed (${response.status}): ${text}`);
      }
    },
  };
}

export interface ArtifactBridgeApi {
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
    async setInput(
      key: string,
      value: unknown,
      meta?: InputDescriptor,
    ): Promise<void> {
      if (meta) options.registerInput(key, meta);
      const effectiveMeta = meta ?? options.getInputMeta(key);
      await options.transport.send({
        type: "merge_inputs",
        inputs: { [key]: value },
        ...(effectiveMeta ? { inputMeta: { [key]: effectiveMeta } } : {}),
      });
    },
    getInput(key: string): unknown {
      return options.getInputs()[key];
    },
    registerInput(key: string, meta: InputDescriptor): void {
      if (!options.registerInput(key, meta)) return;
      void options.transport
        .send({
          type: "merge_inputs",
          inputs: {},
          inputMeta: { [key]: meta },
        })
        .catch(() => undefined);
    },
    getInputMeta(key: string): InputDescriptor | undefined {
      return options.getInputMeta(key);
    },
    annotate(selector: string, label?: string): void {
      options.onAnnotate(selector, label ?? selector);
    },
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
  if (att.filePath.startsWith("/api/")) return att.filePath;
  return `${apiBase}/assets/${encodeURIComponent(att.fileName)}`;
}

export function resolveReplyBase(apiBase: string): string {
  const trimmed = apiBase.replace(/\/+$/, "");
  return trimmed.replace(
    /\/__pair\/api\/(?:artifacts\/)?([^/]+)$/,
    "/__pair/reply/$1",
  );
}

export function resolveArtifactsIndexUrl(apiBase: string): string {
  const trimmed = apiBase.replace(/\/+$/, "");
  const replaced = trimmed.replace(
    /(\/__pair\/api)(?:\/artifacts)?\/[^/]+$/,
    "$1/artifacts",
  );
  if (replaced !== trimmed) return replaced;
  return `${trimmed.replace(/\/artifacts\/[^/]+$/, "")}/artifacts`;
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

function toRecord(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  return { ...raw };
}

function firstStr(
  rec: Record<string, unknown>,
  keys: readonly string[],
): string {
  for (const key of keys) {
    const val = rec[key];
    if (typeof val === "string" && val.length > 0) return val;
  }
  return "";
}

function numField(
  rec: Record<string, unknown>,
  key: string,
): number | undefined {
  const val = rec[key];
  return typeof val === "number" ? val : undefined;
}

function resolveAttachmentKind(
  att: Record<string, unknown>,
  mimeType: string,
): "image" | "file" {
  return att.kind === "image" || mimeType.startsWith("image/")
    ? "image"
    : "file";
}

function parseBinaryUploadResponse(raw: unknown): Attachment | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const att = toRecord(rec.attachment) ?? rec;
  const id = firstStr(att, ["id"]);
  const fileName = firstStr(att, ["name", "fileName"]);
  if (!id || !fileName) return null;
  const filePath =
    firstStr(rec, ["url"]) || firstStr(att, ["path", "filePath"]);
  const mimeType = firstStr(att, ["mimeType"]) || "application/octet-stream";
  return {
    id,
    kind: resolveAttachmentKind(att, mimeType),
    mimeType,
    fileName,
    filePath,
    bytes: numField(att, "bytes"),
    width: numField(att, "width") ?? 0,
    height: numField(att, "height") ?? 0,
  };
}

function sendBinaryXhr(options: {
  url: string;
  file: File;
  onProgress?: (pct: number) => void;
}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", options.url, true);
    xhr.setRequestHeader(
      "Content-Type",
      options.file.type || "application/octet-stream",
    );
    xhr.setRequestHeader("X-Filename", encodeURIComponent(options.file.name));
    xhr.upload.addEventListener("progress", (ev) => {
      if (ev.lengthComputable && ev.total > 0) {
        options.onProgress?.(
          Math.min(100, Math.round((ev.loaded / ev.total) * 100)),
        );
      }
    });
    xhr.addEventListener("load", () => {
      options.onProgress?.(100);
      resolve({ status: xhr.status, body: xhr.responseText });
    });
    xhr.addEventListener("error", () => reject(new Error("Upload failed")));
    xhr.addEventListener("abort", () => reject(new Error("Upload aborted")));
    xhr.send(options.file);
  });
}

function isLegacyImageFile(file: File): boolean {
  return (
    file.type === "image/png" ||
    file.type === "image/jpeg" ||
    file.type === "image/webp"
  );
}

export async function uploadBinaryFile(options: {
  file: File;
  hubBase: string;
  artifactId: string;
  transport?: OverlayTransport;
  onProgress?: (pct: number) => void;
}): Promise<Attachment | null> {
  const url = `${options.hubBase}/__pair/api/artifacts/${encodeURIComponent(options.artifactId)}/assets`;
  const result = await sendBinaryXhr({
    url,
    file: options.file,
    onProgress: options.onProgress,
  });
  if (
    result.status === 404 &&
    options.transport &&
    isLegacyImageFile(options.file)
  ) {
    return uploadImageFile(options.file, options.transport);
  }
  if (result.status < 200 || result.status >= 300) {
    throw new Error(`Upload failed (${result.status})`);
  }
  const parsed: unknown = JSON.parse(result.body);
  return parseBinaryUploadResponse(parsed);
}

export async function uploadImageFile(
  file: File,
  transport: OverlayTransport,
): Promise<Attachment | null> {
  const dataBase64 = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const comma = result.indexOf(",");
      resolve(comma === -1 ? result : result.slice(comma + 1));
    });
    reader.addEventListener("error", () =>
      reject(new Error("Failed to read file")),
    );
    reader.readAsDataURL(file);
  });
  let mimeType: "image/png" | "image/jpeg" | "image/webp" = "image/png";
  if (file.type === "image/jpeg") mimeType = "image/jpeg";
  else if (file.type === "image/webp") mimeType = "image/webp";

  const res = await transport.send({
    type: "upload_asset",
    kind: "image",
    mimeType,
    dataBase64,
    width: 0,
    height: 0,
  });
  return isAttachment(res) ? res : null;
}
