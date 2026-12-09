import {
  AttachmentSchema,
  FeedbackBatchSchema,
  LivenessStateSchema,
  NotificationItemSchema,
  SearchDocumentSchema,
  ThemeConfigSchema,
  ThreadSchema,
} from "@pair/protocol";
import type {
  Anchor,
  Attachment,
  FeedbackBatch,
  FeedbackItem,
  LivenessState,
  NotificationItem,
  SearchHit,
  SendIntent,
  SessionPhase,
  ThemeConfig,
  Thread,
} from "@pair/protocol";
import { z } from "zod";

const ConfigResponseSchema = z.object({
  config: z.object({
    theme: ThemeConfigSchema.optional(),
  }),
});

const NotificationListResponseSchema = z.object({
  items: z.array(NotificationItemSchema),
  here: z.array(NotificationItemSchema),
  elsewhere: z.array(NotificationItemSchema),
  unreadCount: z.number(),
});

const SearchHitSchema = z.object({
  document: SearchDocumentSchema,
  snippet: z.string(),
  score: z.number(),
});

const SearchResponseSchema = z.object({
  hits: z.array(SearchHitSchema),
});

const CurationResponseSchema = z.object({
  ok: z.boolean(),
  id: z.string(),
  tier: z.enum(["pinned", "excluded"]).nullable(),
});

const ThreadsResponseSchema = z.object({
  threads: z.array(ThreadSchema),
});

const SingleThreadResponseSchema = z.object({
  thread: ThreadSchema,
});

const FeedbackResponseSchema = z.object({
  feedback: FeedbackBatchSchema,
});

const UploadResponseSchema = z.object({
  attachment: AttachmentSchema,
  url: z.string(),
});

const SseConfigEventSchema = z.object({
  theme: ThemeConfigSchema.optional(),
});

const SseThreadEventSchema = z.object({
  targetId: z.string(),
  thread: ThreadSchema,
});

const SseLivenessEventSchema = z.object({
  liveness: LivenessStateSchema,
  artifact: z.object({ id: z.string() }).optional(),
  collection: z.object({ id: z.string() }).optional(),
});

export type NotificationListResponse = z.infer<
  typeof NotificationListResponseSchema
>;

export interface CreateThreadPayload {
  readonly revision?: number;
  readonly pageId?: string;
  readonly anchor: Anchor;
  readonly text: string;
  readonly attachments?: readonly Attachment[];
}

export interface SubmitFeedbackPayload {
  readonly revision: number;
  readonly phase: SessionPhase;
  readonly intent: SendIntent;
  readonly summary?: string;
  readonly everythingElseLooksGood: boolean;
  readonly items: readonly FeedbackItem[];
  readonly attachments: readonly Attachment[];
}

export interface UploadFileOptions {
  readonly targetId: string;
  readonly file: Blob;
  readonly filename: string;
  readonly mimeType?: string;
  readonly onProgress?: (percent: number) => void;
}

export interface OverlaySseHandlers {
  readonly onConfigUpdated?: (theme: ThemeConfig) => void;
  readonly onNotificationCreated?: (item: NotificationItem) => void;
  readonly onThreadUpdated?: (targetId: string, thread: Thread) => void;
  readonly onLivenessUpdated?: (
    targetId: string,
    liveness: LivenessState,
  ) => void;
}

export interface OverlayTransportOptions {
  readonly apiBase?: string;
  readonly fetchImpl?: typeof fetch;
  readonly eventSourceCtor?: typeof EventSource;
}

export interface OverlayTransport {
  getConfig(): Promise<ThemeConfig | null>;
  listNotifications(options?: {
    targetId?: string;
    namespace?: string;
    unreadOnly?: boolean;
  }): Promise<NotificationListResponse>;
  markNotificationRead(id: string): Promise<void>;
  search(options: {
    q: string;
    namespace?: string;
    includeExcluded?: boolean;
    limit?: number;
  }): Promise<SearchHit[]>;
  setSearchCuration(
    docId: string,
    action: "pin" | "exclude" | "clear",
  ): Promise<"pinned" | "excluded" | null>;
  listThreads(targetId: string): Promise<Thread[]>;
  createThread(targetId: string, payload: CreateThreadPayload): Promise<Thread>;
  addThreadMessage(
    targetId: string,
    threadId: string,
    text: string,
  ): Promise<Thread>;
  agreeThread(targetId: string, threadId: string): Promise<Thread>;
  submitFeedback(
    targetId: string,
    payload: SubmitFeedbackPayload,
  ): Promise<FeedbackBatch>;
  uploadFile(
    options: UploadFileOptions,
  ): Promise<{ attachment: Attachment; url: string }>;
  connectEvents(handlers: OverlaySseHandlers): () => void;
}

function buildUrl(apiBase: string, path: string): string {
  const base = apiBase.endsWith("/") ? apiBase.slice(0, -1) : apiBase;
  return `${base}${path}`;
}

async function fetchJson(
  fetchImpl: typeof fetch,
  url: string,
  init?: RequestInit,
): Promise<unknown> {
  const res = await fetchImpl(url, init);
  if (!res.ok) {
    throw new Error(`Request failed (${res.status}) for ${url}`);
  }
  return res.json();
}

function uploadWithXhr(options: {
  url: string;
  file: Blob;
  filename: string;
  mimeType: string;
  onProgress?: (percent: number) => void;
}): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", options.url, true);
    xhr.setRequestHeader("Content-Type", options.mimeType);
    xhr.setRequestHeader("X-Filename", encodeURIComponent(options.filename));
    xhr.upload.addEventListener("progress", (evt) => {
      if (evt.lengthComputable && evt.total > 0) {
        options.onProgress?.(Math.round((evt.loaded / evt.total) * 100));
      }
    });
    xhr.addEventListener("load", () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve(JSON.parse(xhr.responseText));
        } catch {
          reject(new Error("Invalid JSON from upload endpoint."));
        }
        return;
      }
      reject(new Error(`Upload failed (${xhr.status}).`));
    });
    xhr.addEventListener("error", () => {
      reject(new Error("Network error during upload."));
    });
    xhr.send(options.file);
  });
}

function parseSseJson(raw: unknown): unknown {
  if (typeof raw !== "string") return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function attachSseListeners(
  source: EventSource,
  handlers: OverlaySseHandlers,
): void {
  source.addEventListener("config:updated", (evt) => {
    if (!(evt instanceof MessageEvent)) return;
    const parsed = SseConfigEventSchema.safeParse(parseSseJson(evt.data));
    if (parsed.success && parsed.data.theme) {
      handlers.onConfigUpdated?.(parsed.data.theme);
    }
  });
  source.addEventListener("notification:created", (evt) => {
    if (!(evt instanceof MessageEvent)) return;
    const parsed = NotificationItemSchema.safeParse(parseSseJson(evt.data));
    if (parsed.success) {
      handlers.onNotificationCreated?.(parsed.data);
    }
  });
  source.addEventListener("thread:updated", (evt) => {
    if (!(evt instanceof MessageEvent)) return;
    const parsed = SseThreadEventSchema.safeParse(parseSseJson(evt.data));
    if (parsed.success) {
      handlers.onThreadUpdated?.(parsed.data.targetId, parsed.data.thread);
    }
  });
  const onLiveness = (evt: Event): void => {
    if (!(evt instanceof MessageEvent)) return;
    const parsed = SseLivenessEventSchema.safeParse(parseSseJson(evt.data));
    if (!parsed.success) return;
    const id = parsed.data.artifact?.id ?? parsed.data.collection?.id;
    if (id) handlers.onLivenessUpdated?.(id, parsed.data.liveness);
  };
  source.addEventListener("artifact:updated", onLiveness);
  source.addEventListener("collection:updated", onLiveness);
}

export function createOverlayTransport(
  options: OverlayTransportOptions = {},
): OverlayTransport {
  const apiBase = options.apiBase ?? "";
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const EventSourceImpl = options.eventSourceCtor ?? globalThis.EventSource;

  return {
    async getConfig(): Promise<ThemeConfig | null> {
      const raw = await fetchJson(fetchImpl, buildUrl(apiBase, "/api/config"));
      const parsed = ConfigResponseSchema.safeParse(raw);
      return parsed.success ? (parsed.data.config.theme ?? null) : null;
    },

    async listNotifications(params = {}): Promise<NotificationListResponse> {
      const qs = new URLSearchParams();
      if (params.targetId) qs.set("targetId", params.targetId);
      if (params.namespace) qs.set("namespace", params.namespace);
      if (params.unreadOnly) qs.set("unreadOnly", "true");
      const suffix = qs.size > 0 ? `?${qs.toString()}` : "";
      const raw = await fetchJson(
        fetchImpl,
        buildUrl(apiBase, `/api/notifications${suffix}`),
      );
      return NotificationListResponseSchema.parse(raw);
    },

    async markNotificationRead(id: string): Promise<void> {
      await fetchJson(
        fetchImpl,
        buildUrl(apiBase, `/api/notifications/${encodeURIComponent(id)}/read`),
        { method: "POST" },
      );
    },

    async search(params): Promise<SearchHit[]> {
      const qs = new URLSearchParams({ q: params.q });
      if (params.namespace) qs.set("namespace", params.namespace);
      if (params.includeExcluded) qs.set("includeExcluded", "true");
      if (params.limit) qs.set("limit", String(params.limit));
      const raw = await fetchJson(
        fetchImpl,
        buildUrl(apiBase, `/api/search?${qs.toString()}`),
      );
      return SearchResponseSchema.parse(raw).hits;
    },

    async setSearchCuration(
      docId: string,
      action: "pin" | "exclude" | "clear",
    ): Promise<"pinned" | "excluded" | null> {
      const raw = await fetchJson(
        fetchImpl,
        buildUrl(apiBase, `/api/search/${encodeURIComponent(docId)}/curation`),
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action }),
        },
      );
      return CurationResponseSchema.parse(raw).tier;
    },

    async listThreads(targetId: string): Promise<Thread[]> {
      const raw = await fetchJson(
        fetchImpl,
        buildUrl(
          apiBase,
          `/api/targets/${encodeURIComponent(targetId)}/threads`,
        ),
      );
      return ThreadsResponseSchema.parse(raw).threads;
    },

    async createThread(
      targetId: string,
      payload: CreateThreadPayload,
    ): Promise<Thread> {
      const raw = await fetchJson(
        fetchImpl,
        buildUrl(
          apiBase,
          `/api/targets/${encodeURIComponent(targetId)}/threads`,
        ),
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...payload, author: "reviewer" }),
        },
      );
      return SingleThreadResponseSchema.parse(raw).thread;
    },

    async addThreadMessage(
      targetId: string,
      threadId: string,
      text: string,
    ): Promise<Thread> {
      const url = buildUrl(
        apiBase,
        `/api/targets/${encodeURIComponent(targetId)}/threads/${encodeURIComponent(threadId)}/messages`,
      );
      const raw = await fetchJson(fetchImpl, url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ author: "reviewer", text }),
      });
      return SingleThreadResponseSchema.parse(raw).thread;
    },

    async agreeThread(targetId: string, threadId: string): Promise<Thread> {
      const url = buildUrl(
        apiBase,
        `/api/targets/${encodeURIComponent(targetId)}/threads/${encodeURIComponent(threadId)}/agree`,
      );
      const raw = await fetchJson(fetchImpl, url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      return SingleThreadResponseSchema.parse(raw).thread;
    },

    async submitFeedback(
      targetId: string,
      payload: SubmitFeedbackPayload,
    ): Promise<FeedbackBatch> {
      const raw = await fetchJson(
        fetchImpl,
        buildUrl(
          apiBase,
          `/api/targets/${encodeURIComponent(targetId)}/feedback`,
        ),
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
      );
      return FeedbackResponseSchema.parse(raw).feedback;
    },

    async uploadFile(
      uploadOpts: UploadFileOptions,
    ): Promise<{ attachment: Attachment; url: string }> {
      const url = buildUrl(
        apiBase,
        `/api/targets/${encodeURIComponent(uploadOpts.targetId)}/uploads`,
      );
      const mimeType =
        uploadOpts.mimeType ||
        uploadOpts.file.type ||
        "application/octet-stream";
      if (typeof XMLHttpRequest !== "undefined" && uploadOpts.onProgress) {
        const raw = await uploadWithXhr({
          url,
          file: uploadOpts.file,
          filename: uploadOpts.filename,
          mimeType,
          onProgress: uploadOpts.onProgress,
        });
        return UploadResponseSchema.parse(raw);
      }
      const raw = await fetchJson(fetchImpl, url, {
        method: "POST",
        headers: {
          "Content-Type": mimeType,
          "X-Filename": encodeURIComponent(uploadOpts.filename),
        },
        body: uploadOpts.file,
      });
      uploadOpts.onProgress?.(100);
      return UploadResponseSchema.parse(raw);
    },

    connectEvents(handlers: OverlaySseHandlers): () => void {
      if (typeof EventSourceImpl !== "function") {
        return () => {};
      }
      const source = new EventSourceImpl(buildUrl(apiBase, "/api/events"));
      attachSseListeners(source, handlers);
      return () => {
        source.close();
      };
    },
  };
}
