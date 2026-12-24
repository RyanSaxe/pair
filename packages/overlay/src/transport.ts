/**
 * Overlay transport contract (send, subscribe, fetchFeedback, retryWake)
 * decoupling the browser UI from HTTP/SSE with ConnectionState tracking,
 * reconnect callbacks, binary uploads, and the window.__artifact bridge API.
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
  readFiniteOr,
  readFirstString,
  readOptionalFiniteNumber,
  toRecord,
} from "./lib/decode.ts";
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
const FORWARDED_HUB_EVENTS = [
  "collection:updated",
  "progress:updated",
  "feedback:created",
] as const;
const RECONNECT_BACKOFF_MS = [1000, 2000, 5000] as const;

function isServerEvent(value: unknown): value is ServerEvent {
  return (
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    typeof value.type === "string" &&
    VALID_EVENT_TYPES.has(value.type)
  );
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

function actionToHttp(apiBase: string, action: OverlayAction) {
  const route = ACTION_ROUTES[action.type];
  let id = "";
  if ("noteId" in action) id = encodeURIComponent(action.noteId);
  else if ("threadId" in action) id = encodeURIComponent(action.threadId);
  const path = route.path(apiBase, id);
  if (!route.body) return { path, method: route.method };
  const body =
    action.type === "merge_inputs"
      ? {
          inputs: action.inputs,
          ...(action.inputMeta ? { inputMeta: action.inputMeta } : {}),
        }
      : action;
  return { path, method: route.method, body };
}

function isDocumentHidden(): boolean {
  return (
    typeof document !== "undefined" && document.visibilityState === "hidden"
  );
}

function attachForwardedHubEvents(
  source: EventSource,
  isActive: () => boolean,
): () => void {
  const handlers = FORWARDED_HUB_EVENTS.map((name) => {
    const fn = (msg: Event): void => {
      if (!isActive() || !(msg instanceof MessageEvent)) return;
      if (typeof msg.data !== "string") return;
      try {
        window.dispatchEvent(
          new CustomEvent("pair:hub-event", {
            detail: { type: name, payload: JSON.parse(msg.data) },
          }),
        );
      } catch {
        // Ignore malformed hub event
      }
    };
    source.addEventListener(name, fn);
    return [name, fn] as const;
  });
  return (): void => {
    for (const [name, fn] of handlers) source.removeEventListener(name, fn);
  };
}

function createTimerSlot() {
  let id: number | null = null;
  return {
    get active(): boolean {
      return id !== null;
    },
    clear(): void {
      if (id !== null) {
        window.clearTimeout(id);
        id = null;
      }
    },
    schedule(fn: () => void, ms: number): void {
      if (id !== null) return;
      id = window.setTimeout(() => {
        id = null;
        fn();
      }, ms);
    },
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
  let lastResumeAt = Date.now();
  const reconnectTimer = createTimerSlot();
  const graceTimer = createTimerSlot();
  const hiddenTimer = createTimerSlot();

  const setState = (next: ConnectionState): void => {
    if (state === next) return;
    state = next;
    options?.onConnectionChange?.(next);
  };
  options?.onConnectionChange?.(state);

  const closeSource = (): void => {
    detachCurrent?.();
    detachCurrent = null;
    source = null;
  };
  const pauseForHidden = (): void => {
    hiddenTimer.clear();
    reconnectTimer.clear();
    graceTimer.clear();
    closeSource();
    pausedForHidden = true;
  };
  const notifyReconnect = (): void => {
    options?.onReconnect?.();
    window.dispatchEvent(new CustomEvent("pair:hub-reconnected"));
  };
  const scheduleReconnect = (): void => {
    if (closed || reconnectTimer.active) return;
    if (isDocumentHidden()) {
      pauseForHidden();
      return;
    }
    const delay =
      RECONNECT_BACKOFF_MS[
        Math.min(backoffIndex, RECONNECT_BACKOFF_MS.length - 1)
      ] ?? 5000;
    backoffIndex += 1;
    reconnectTimer.schedule(() => {
      if (!closed && !isDocumentHidden()) connectSource();
    }, delay);
  };

  function connectSource(): void {
    if (closed) return;
    hiddenTimer.clear();
    reconnectTimer.clear();
    closeSource();
    pausedForHidden = false;
    const next = new EventSource(`${apiBase}/events`);
    source = next;
    const isActive = (): boolean => !closed && source === next;

    const onMessage = (msg: Event): void => {
      if (!isActive()) return;
      graceTimer.clear();
      consecutiveErrors = 0;
      backoffIndex = 0;
      if (state !== "connected") setState("connected");
      if (!(msg instanceof MessageEvent) || typeof msg.data !== "string") {
        return;
      }
      try {
        const parsed: unknown = JSON.parse(msg.data);
        if (isServerEvent(parsed)) listener(parsed);
      } catch {
        // Ignore malformed event
      }
    };
    const onOpen = (): void => {
      if (!isActive()) return;
      reconnectTimer.clear();
      graceTimer.clear();
      backoffIndex = 0;
      const recovering = state === "reconnecting" || state === "offline";
      consecutiveErrors = 0;
      setState("connected");
      if (recovering) notifyReconnect();
    };
    const onError = (): void => {
      if (!isActive()) return;
      consecutiveErrors += 1;
      if (!navigator.onLine || consecutiveErrors >= 3) {
        graceTimer.clear();
        setState("offline");
      } else if (state === "connected") {
        graceTimer.schedule(() => {
          if (!closed && consecutiveErrors > 0 && state === "connected") {
            setState("reconnecting");
          }
        }, 1500);
      }
      if (next.readyState === EventSource.CLOSED) scheduleReconnect();
    };
    const onConfigUpdated = (msg: Event): void => {
      if (
        !isActive() ||
        !(msg instanceof MessageEvent) ||
        typeof msg.data !== "string"
      ) {
        return;
      }
      try {
        const overlay = parseOverlayPrefsFromConfigPayload(
          JSON.parse(msg.data),
        );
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
  }

  const ensureLive = (): boolean => {
    if (source && source.readyState !== EventSource.CLOSED) return false;
    backoffIndex = 0;
    if (state === "offline") setState("reconnecting");
    connectSource();
    return true;
  };
  const onNetworkChange = (ev: Event): void => {
    if (ev.type === "offline") {
      consecutiveErrors = 3;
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
    ensureLive();
  };
  const handleResume = (forceResync: boolean): void => {
    if (closed || isDocumentHidden()) return;
    hiddenTimer.clear();
    const reconnected = ensureLive() || pausedForHidden;
    pausedForHidden = false;
    const now = Date.now();
    const throttled = !forceResync && !reconnected && now - lastResumeAt < 800;
    if (throttled) return;
    lastResumeAt = now;
    options?.onReconnect?.();
    if (reconnected) {
      window.dispatchEvent(new CustomEvent("pair:hub-reconnected"));
    }
  };
  const onVisibility = (): void => {
    if (isDocumentHidden()) {
      if (!closed && !pausedForHidden) {
        hiddenTimer.schedule(() => {
          if (!closed && isDocumentHidden()) pauseForHidden();
        }, 2500);
      }
    } else {
      handleResume(false);
    }
  };
  const onPageShow = (ev: PageTransitionEvent): void => {
    if (
      ev.persisted ||
      pausedForHidden ||
      !source ||
      source.readyState === EventSource.CLOSED
    ) {
      handleResume(ev.persisted);
    }
  };

  if (isDocumentHidden()) pausedForHidden = true;
  else connectSource();
  window.addEventListener("offline", onNetworkChange);
  window.addEventListener("online", onNetworkChange);
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("pageshow", onPageShow);
  window.addEventListener("pagehide", pauseForHidden);
  window.addEventListener("beforeunload", pauseForHidden);
  return (): void => {
    closed = true;
    pauseForHidden();
    window.removeEventListener("offline", onNetworkChange);
    window.removeEventListener("online", onNetworkChange);
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("pageshow", onPageShow);
    window.removeEventListener("pagehide", pauseForHidden);
    window.removeEventListener("beforeunload", pauseForHidden);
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

async function fetchJsonOrThrow(
  url: string,
  init: RequestInit,
  label: string,
): Promise<unknown> {
  const res = await fetch(url, init);
  if (!res.ok) {
    const bodyText = await res.text();
    throw new HttpTransportError(`${label} (${res.status}): ${bodyText}`, {
      status: res.status,
      serverError: parseServerErrorText(bodyText),
    });
  }
  return res.json();
}

export function createHttpTransport(config: OverlayConfig): OverlayTransport {
  return {
    send(action) {
      const spec = actionToHttp(config.apiBase, action);
      return fetchJsonOrThrow(
        spec.path,
        {
          method: spec.method,
          headers:
            spec.body === undefined
              ? undefined
              : { "content-type": "application/json" },
          body: spec.body === undefined ? undefined : JSON.stringify(spec.body),
        },
        "Overlay request failed",
      );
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
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        },
        "Wake retry failed",
      );
      const rec = toRecord(parsed);
      if (!rec || !isDeliveryReceipt(rec.receipt)) {
        throw new Error("Invalid wake retry receipt payload");
      }
      return rec.receipt;
    },
    async pingRun(runId) {
      const res = await fetch(`${config.apiBase}/ping-run`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ runId }),
      });
      if (!res.ok) {
        const bodyText = await res.text();
        throw new HttpTransportError(
          `Ping run failed (${res.status}): ${bodyText}`,
          {
            status: res.status,
            serverError: parseServerErrorText(bodyText),
          },
        );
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
  return att.filePath.startsWith("/api/")
    ? att.filePath
    : `${apiBase}/assets/${encodeURIComponent(att.fileName)}`;
}

export function resolveReplyBase(apiBase: string): string {
  return apiBase
    .replace(/\/+$/, "")
    .replace(/\/__pair\/api\/(?:artifacts\/)?([^/]+)$/, "/__pair/reply/$1");
}

export function resolveArtifactsIndexUrl(apiBase: string): string {
  const trimmed = apiBase.replace(/\/+$/, "");
  const replaced = trimmed.replace(
    /(\/__pair\/api)(?:\/artifacts)?\/[^/]+$/,
    "$1/artifacts",
  );
  return replaced === trimmed
    ? `${trimmed.replace(/\/artifacts\/[^/]+$/, "")}/artifacts`
    : replaced;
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

function parseBinaryUploadResponse(raw: unknown): Attachment | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const att = toRecord(rec.attachment) ?? rec;
  const id = readFirstString(att, ["id"]);
  const fileName = readFirstString(att, ["name", "fileName"]);
  if (!id || !fileName) return null;
  const mimeType = readFirstString(
    att,
    ["mimeType"],
    "application/octet-stream",
  );
  return {
    id,
    kind:
      att.kind === "image" || mimeType.startsWith("image/") ? "image" : "file",
    mimeType,
    fileName,
    filePath:
      readFirstString(rec, ["url"]) ||
      readFirstString(att, ["path", "filePath"]),
    bytes: readOptionalFiniteNumber(att.bytes),
    width: readFiniteOr(att.width, 0),
    height: readFiniteOr(att.height, 0),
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

const LEGACY_IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/webp"]);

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
    LEGACY_IMAGE_MIMES.has(options.file.type)
  ) {
    return uploadImageFile(options.file, options.transport);
  }
  if (result.status < 200 || result.status >= 300) {
    throw new Error(`Upload failed (${result.status})`);
  }
  return parseBinaryUploadResponse(JSON.parse(result.body));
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
