import crypto from "node:crypto";
import net from "node:net";
import { z } from "zod";
import { getErrorMessage } from "./process.ts";
import type { WakeResult } from "./types.ts";

const RpcMsg = z.object({
  id: z.number().int().optional(),
  method: z.string().optional(),
  result: z.unknown().optional(),
  error: z.object({ message: z.string() }).optional(),
});
const ThreadRead = z.object({
  thread: z.object({ status: z.object({ type: z.string() }) }),
});
const TurnsList = z.object({
  data: z.array(z.object({ id: z.string().min(1), status: z.string() })),
});
const QueueAdd = z.object({
  queuedSubmission: z.object({ id: z.string().min(1) }),
});
const QueueList = z.object({ data: z.array(z.object({ id: z.string() })) });

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };
interface Daemon {
  request(method: string, params: Record<string, unknown>): Promise<unknown>;
  notify(method: string): void;
  close(): void;
}
export interface WakeCodexDaemonOptions {
  readonly threadId: string;
  readonly socketPath: string;
  readonly message: string;
  readonly timeoutMs?: number;
}

const okResult = (via: "steer" | "queue"): WakeResult => ({
  ok: true,
  mode: "delivered",
  cli: "codex",
  via,
  steerable: true,
});

function encodeWsFrame(message: unknown): Buffer {
  const payload = Buffer.from(JSON.stringify(message));
  const len = payload.length;
  let header: Buffer;
  if (len < 126) header = Buffer.from([0x81, 0x80 | len]);
  else if (len < 65536) {
    header = Buffer.from([0x81, 0x80 | 126, 0, 0]);
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header.set([0x81, 0x80 | 127]);
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  const mask = crypto.randomBytes(4);
  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i += 1) {
    masked[i] = (payload[i] ?? 0) ^ (mask[i % 4] ?? 0);
  }
  return Buffer.concat([header, mask, masked]);
}

function readWsFrames(input: Buffer): [Array<[number, Buffer]>, Buffer] {
  let bytes = input;
  const frames: Array<[number, Buffer]> = [];
  while (bytes.length >= 2) {
    const first = bytes[0];
    const second = bytes[1];
    if (first === undefined || second === undefined) break;
    const short = second & 0x7f;
    let start = 2;
    let len = short;
    if (short === 126) {
      if (bytes.length < 4) break;
      start = 4;
      len = bytes.readUInt16BE(2);
    } else if (short === 127) {
      if (bytes.length < 10) break;
      start = 10;
      len = Number(bytes.readBigUInt64BE(2));
    }
    if (bytes.length < start + len) break;
    frames.push([first & 0x0f, bytes.subarray(start, start + len)]);
    bytes = bytes.subarray(start + len);
  }
  return [frames, bytes];
}

function dispatchFrame(
  frame: [number, Buffer],
  pending: Map<number, Pending>,
): void {
  if (frame[0] !== 1) return;
  const parsed = RpcMsg.safeParse(JSON.parse(frame[1].toString("utf8")));
  if (!parsed.success) return;
  const { id, method, result, error } = parsed.data;
  if (id === undefined || method !== undefined) return;
  const waiting = pending.get(id);
  if (!waiting) return;
  pending.delete(id);
  if (error) waiting.reject(new Error(error.message));
  else waiting.resolve(result);
}

function connectDaemon(socketPath: string, timeoutMs: number): Promise<Daemon> {
  return new Promise((resolve, reject) => {
    const pending = new Map<number, Pending>();
    let nextId = 0;
    let buffer: Buffer = Buffer.alloc(0);
    let upgraded = false;
    let failure: Error | null = null;
    const socket = net.connect(socketPath);

    const fail = (err: Error): void => {
      failure ??= err;
      clearTimeout(timer);
      reject(failure);
      for (const waiting of pending.values()) waiting.reject(failure);
      pending.clear();
      socket.destroy();
    };

    const client: Daemon = {
      request(method, params) {
        if (failure) return Promise.reject(failure);
        const id = (nextId += 1);
        return new Promise((fulfill, failReq) => {
          pending.set(id, { resolve: fulfill, reject: failReq });
          socket.write(encodeWsFrame({ jsonrpc: "2.0", id, method, params }));
        });
      },
      notify: (method) => {
        if (!failure) socket.write(encodeWsFrame({ jsonrpc: "2.0", method }));
      },
      close: () => fail(new Error("closed")),
    };

    const timer = setTimeout(() => fail(new Error("timed out")), timeoutMs);
    socket.on("error", fail);
    socket.on("close", () => fail(new Error("the daemon closed the socket")));
    socket.on("data", (chunk: Buffer) => {
      try {
        buffer = Buffer.concat([buffer, chunk]);
        if (!upgraded) {
          const end = buffer.indexOf("\r\n\r\n");
          if (end < 0) return;
          const head = buffer.subarray(0, buffer.indexOf("\r\n")).toString();
          if (!head.startsWith("HTTP/1.1 101 ")) {
            throw new Error(`Codex daemon refused upgrade: ${head}`);
          }
          buffer = buffer.subarray(end + 4);
          upgraded = true;
          resolve(client);
        }
        const [frames, rest] = readWsFrames(buffer);
        buffer = rest;
        for (const frame of frames) dispatchFrame(frame, pending);
      } catch (err) {
        fail(err instanceof Error ? err : new Error(String(err)));
      }
    });
    const key = crypto.randomBytes(16).toString("base64");
    socket.write(
      `GET / HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
    );
  });
}

const readStatus = async (d: Daemon, threadId: string): Promise<string> =>
  ThreadRead.parse(await d.request("thread/read", { threadId })).thread.status
    .type;

async function deliverActive(d: Daemon, id: string, text: string) {
  const raw = await d.request("thread/turns/list", {
    threadId: id,
    limit: 1,
    itemsView: "notLoaded",
  });
  const turn = TurnsList.parse(raw).data[0];
  if (turn?.status !== "inProgress") return null;
  await d.request("turn/steer", {
    threadId: id,
    expectedTurnId: turn.id,
    input: [{ type: "text", text }],
  });
  return okResult("steer");
}

async function deliverIdle(d: Daemon, id: string, text: string) {
  const raw = await d.request("thread/queue/add", {
    threadId: id,
    input: [{ type: "text", text }],
    clientUserMessageId: crypto.randomUUID(),
  });
  const subId = QueueAdd.parse(raw).queuedSubmission.id;
  try {
    await d.request("thread/queue/start", {
      threadId: id,
      queuedSubmissionId: subId,
    });
  } catch (err) {
    const rawList = await d
      .request("thread/queue/list", { threadId: id })
      .catch(() => null);
    const status = await readStatus(d, id).catch(() => "idle");
    const list = rawList ? QueueList.safeParse(rawList) : null;
    const queued = list?.success
      ? list.data.data.some((item) => item.id === subId)
      : true;
    if (queued && status === "idle") {
      return {
        ok: false,
        mode: "failed",
        cli: "codex",
        reason: `Codex queued message without starting turn: ${getErrorMessage(err)}`,
      } satisfies WakeResult;
    }
  }
  return okResult("queue");
}

export async function wakeCodexDaemon(
  options: WakeCodexDaemonOptions,
): Promise<WakeResult | null> {
  const { threadId, socketPath, message, timeoutMs = 5000 } = options;
  let d: Daemon | undefined;
  try {
    d = await connectDaemon(socketPath, timeoutMs);
    await d.request("initialize", {
      clientInfo: { name: "pair", version: "1.0.0" },
      capabilities: { experimentalApi: true },
    });
    d.notify("initialized");
    const status = await readStatus(d, threadId);
    if (status === "active") return await deliverActive(d, threadId, message);
    if (status === "idle") return await deliverIdle(d, threadId, message);
    return null;
  } catch {
    return null;
  } finally {
    d?.close();
  }
}
