/**
 * Overlay transport contract (send, subscribe, fetchFeedback, retryWake)
 * decoupling the browser UI from HTTP/SSE with ConnectionState tracking,
 * reconnect callbacks, binary uploads, and the window.__artifact bridge API.
 */
import type {
  Anchor,
  Attachment,
  DeliveryReceipt,
  FeedbackState,
  InputDescriptor,
  OverlayConfig,
  PinOffset,
  ServerEvent,
} from "@ryansaxe/pair-protocol/overlay-types";
import { readFirstString, toRecord } from "./lib/decode.ts";
import { subscribeSse, type SubscribeOptions } from "./sseSubscription.ts";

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
    async pingRun(runId) {
      const url = `${config.apiBase}/ping-run`;
      await fetchOrThrow(
        url,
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
  return att.filePath.startsWith("/api/")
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
