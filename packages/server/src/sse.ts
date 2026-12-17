import type { IncomingMessage, ServerResponse } from "node:http";

export type SseEventName =
  | "artifact:updated"
  | "collection:updated"
  | "thread:updated"
  | "feedback:created"
  | "notification:created"
  | "notification:read"
  | "config:updated"
  | "progress:updated";

export interface SseBrokerOptions {
  readonly heartbeatMs?: number;
}

const DEFAULT_HEARTBEAT_MS = 15_000;

export type SseEventListener = (event: SseEventName, data: unknown) => void;

export class SseBroker {
  private readonly clients = new Set<ServerResponse>();
  private readonly rawClients = new Set<ServerResponse>();
  private readonly listeners = new Set<SseEventListener>();
  private readonly timer: NodeJS.Timeout | null;

  constructor(options: SseBrokerOptions = {}) {
    const heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
    if (heartbeatMs > 0) {
      this.timer = setInterval(() => {
        this.sendHeartbeat();
      }, heartbeatMs);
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
    return (): void => {
      this.listeners.delete(listener);
    };
  }

  broadcast(event: SseEventName, data: unknown): void {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of this.clients) {
      this.writeSafe(client, payload);
    }
    for (const listener of this.listeners) {
      try {
        listener(event, data);
      } catch {
        // Ignore failing listeners so other subscribers still receive events.
      }
    }
  }

  clientCount(): number {
    return this.clients.size + this.rawClients.size;
  }

  close(): void {
    if (this.timer) {
      clearInterval(this.timer);
    }
    for (const client of this.clients) {
      try {
        client.end();
      } catch {
        // Ignore already-closed sockets.
      }
    }
    for (const client of this.rawClients) {
      try {
        client.end();
      } catch {
        // Ignore already-closed sockets.
      }
    }
    this.clients.clear();
    this.rawClients.clear();
    this.listeners.clear();
  }

  private sendHeartbeat(): void {
    for (const client of this.clients) {
      this.writeSafe(client, ": heartbeat\n\n");
    }
    for (const client of this.rawClients) {
      if (client.writableEnded || client.destroyed) {
        this.rawClients.delete(client);
        continue;
      }
      try {
        client.write(": heartbeat\n\n");
      } catch {
        this.rawClients.delete(client);
      }
    }
  }

  private writeSafe(client: ServerResponse, chunk: string): void {
    if (client.writableEnded || client.destroyed) {
      this.clients.delete(client);
      return;
    }
    try {
      client.write(chunk);
    } catch {
      this.clients.delete(client);
    }
  }
}
