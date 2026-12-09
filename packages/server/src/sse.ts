import type { IncomingMessage, ServerResponse } from "node:http";

export type SseEventName =
  | "artifact:updated"
  | "collection:updated"
  | "thread:updated"
  | "feedback:created"
  | "notification:created"
  | "config:updated"
  | "progress:updated";

export interface SseBrokerOptions {
  readonly heartbeatMs?: number;
}

const DEFAULT_HEARTBEAT_MS = 15_000;

export class SseBroker {
  private readonly clients = new Set<ServerResponse>();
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

  broadcast(event: SseEventName, data: unknown): void {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of this.clients) {
      this.writeSafe(client, payload);
    }
  }

  clientCount(): number {
    return this.clients.size;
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
    this.clients.clear();
  }

  private sendHeartbeat(): void {
    for (const client of this.clients) {
      this.writeSafe(client, ": heartbeat\n\n");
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
