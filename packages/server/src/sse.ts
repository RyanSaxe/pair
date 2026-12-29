import type { IncomingMessage, ServerResponse } from "node:http";
import type {
  Artifact,
  LivenessState,
  NotificationItem,
  Thread,
} from "@ryansaxe/pair-protocol";
import type {
  LiveRun,
  StatusLine,
} from "@ryansaxe/pair-protocol/overlay-types";
import type { ServerConfig } from "./config.ts";

export interface SseEventMap {
  readonly "artifact:updated": {
    readonly artifact: Pick<Artifact, "id" | "currentRevision" | "revisions">;
    readonly revision?: unknown;
    readonly liveness?: LivenessState;
    readonly collectionId?: string;
    readonly pageId?: string;
  };
  readonly "artifact:data-updated": {
    readonly targetId: string;
    readonly artifactId: string;
    readonly pageId?: string;
    readonly revision: number;
    readonly updatedAt: string;
  };
  readonly "collection:updated": {
    readonly collectionId?: string;
    readonly targetId?: string;
    readonly collection?: { readonly id: string; readonly round?: number };
    readonly revision?: number;
    readonly round?: number;
    readonly hasPrevious?: boolean;
    readonly liveness?: LivenessState;
    readonly kind?: string;
    readonly [extra: string]: unknown;
  };
  readonly "liveness:updated": {
    readonly targetId: string;
    readonly liveness: LivenessState;
  };
  readonly "thread:updated": {
    readonly targetId: string;
    readonly thread?: Pick<Thread, "id"> | null;
    readonly metadataOnly?: boolean;
    readonly deletedThreadId?: string;
  };
  readonly "feedback:created": {
    readonly targetId: string;
    readonly feedback?: { readonly id: string } | null;
    readonly silent?: boolean;
    readonly note?: unknown;
    readonly deletedNoteId?: string;
    readonly inputs?: Record<string, unknown>;
  };
  readonly "notification:created": NotificationItem;
  readonly "notification:read": {
    readonly id: string;
    readonly targetId?: string;
  };
  readonly "config:updated": ServerConfig;
  readonly "progress:updated": {
    readonly targetId: string;
    readonly status?: StatusLine;
    readonly runs?: Record<string, LiveRun>;
  };
}

export type SseEventName = keyof SseEventMap;

export type SseBroadcastArgs = {
  [K in SseEventName]: readonly [event: K, data: SseEventMap[K]];
}[SseEventName];

interface SseBrokerOptions {
  readonly heartbeatMs?: number;
}

const DEFAULT_HEARTBEAT_MS = 15_000;

type SseEventListener = (event: SseEventName, data: unknown) => void;
type SseTypedListener = (args: SseBroadcastArgs) => void;

export class SseBroker {
  private readonly clients = new Set<ServerResponse>();
  private readonly rawClients = new Set<ServerResponse>();
  private readonly listeners = new Set<SseEventListener>();
  private readonly typedListeners = new Set<SseTypedListener>();
  private readonly timer: NodeJS.Timeout | null;

  constructor(options: SseBrokerOptions = {}) {
    const heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
    if (heartbeatMs > 0) {
      this.timer = setInterval(() => this.sendHeartbeat(), heartbeatMs);
      this.timer.unref();
    } else {
      this.timer = null;
    }
  }

  trackRawClient(req: IncomingMessage, res: ServerResponse): void {
    this.rawClients.add(res);
    const cleanup = (): void => {
      this.rawClients.delete(res);
    };
    req.once("close", cleanup);
    res.once("close", cleanup);
    res.once("error", cleanup);
  }

  connect(req: IncomingMessage, res: ServerResponse): void {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.write(": connected\n\n");
    this.clients.add(res);
    const cleanup = (): void => {
      this.clients.delete(res);
    };
    req.once("close", cleanup);
    res.once("close", cleanup);
    res.once("error", cleanup);
  }

  subscribe(listener: SseEventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  subscribeTyped(listener: SseTypedListener): () => void {
    this.typedListeners.add(listener);
    return () => {
      this.typedListeners.delete(listener);
    };
  }

  broadcast(...args: SseBroadcastArgs): void {
    const [event, data] = args;
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of this.clients) this.writeSafe(client, payload);
    for (const listener of this.listeners) {
      try {
        listener(event, data);
      } catch {
        // Ignore failing listeners so other subscribers still receive events.
      }
    }
    for (const listener of this.typedListeners) {
      try {
        listener(args);
      } catch {
        // Ignore failing listeners so other subscribers still receive events.
      }
    }
  }

  clientCount(): number {
    return this.clients.size + this.rawClients.size;
  }

  close(): void {
    if (this.timer) clearInterval(this.timer);
    for (const set of [this.clients, this.rawClients]) {
      for (const client of set) {
        try {
          client.end();
        } catch {
          // Ignore already-closed sockets.
        }
      }
      set.clear();
    }
    this.listeners.clear();
    this.typedListeners.clear();
  }

  private sendHeartbeat(): void {
    for (const set of [this.clients, this.rawClients]) {
      for (const client of set) {
        this.writeSafe(client, ": heartbeat\n\n", set);
      }
    }
  }

  private writeSafe(
    client: ServerResponse,
    chunk: string,
    pool: Set<ServerResponse> = this.clients,
  ): void {
    if (client.writableEnded || client.destroyed) {
      pool.delete(client);
      return;
    }
    try {
      client.write(chunk);
    } catch {
      pool.delete(client);
    }
  }
}
