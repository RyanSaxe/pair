import { mkdtempSync, rmSync } from "node:fs";
import { rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { getErrorCode, getErrorMessage } from "./process.ts";

const DEFAULT_SOCKET_TIMEOUT_MS = 5000;
const EXITED_CODES = new Set(["ENOENT", "ECONNREFUSED"]);
const MAX_UNIX_SOCKET_PATH_BYTES = 96;

export interface SocketListenerOptions {
  readonly socketPath?: string;
  readonly dir?: string;
}

export interface SocketListener {
  readonly socketPath: string;
  close(): Promise<void>;
}

export interface SocketSendOptions {
  readonly timeoutMs?: number;
}

export type SocketSendResult =
  | { readonly ok: true; readonly value?: unknown }
  | { readonly ok: false; readonly code?: string; readonly reason: string };

export type SocketDeliverHandler = (payload: unknown) => unknown;

function resolveSocketBaseDir(requestedDir?: string): string {
  const candidate = requestedDir ?? os.tmpdir();
  if (process.platform === "win32") return candidate;
  // macOS caps sun_path at 104 bytes; fall back to /tmp if candidate + "pw-XXXXXX/w.sock" would overflow.
  const projectedBytes = Buffer.byteLength(
    path.join(candidate, "pw-XXXXXX", "w.sock"),
  );
  return projectedBytes <= MAX_UNIX_SOCKET_PATH_BYTES ? candidate : "/tmp";
}

function allocateSocketPath(options?: SocketListenerOptions): {
  readonly socketPath: string;
  readonly ownedDir: string | null;
} {
  if (options?.socketPath) {
    return { socketPath: options.socketPath, ownedDir: null };
  }
  const ownedDir = mkdtempSync(
    path.join(resolveSocketBaseDir(options?.dir), "pw-"),
  );
  const socketPath =
    process.platform === "win32"
      ? `\\\\.\\pipe\\${path.basename(ownedDir)}`
      : path.join(ownedDir, "w.sock");
  return { socketPath, ownedDir };
}

function handleSocketConnection(
  connection: net.Socket,
  deliver: SocketDeliverHandler,
): void {
  let buffer = "";
  let handled = false;
  connection.setEncoding("utf8");
  connection.on("data", (chunk: string) => {
    if (handled) return;
    buffer += chunk;
    const newline = buffer.indexOf("\n");
    if (newline < 0) return;
    handled = true;
    void (async () => {
      try {
        const value = await deliver(JSON.parse(buffer.slice(0, newline)));
        connection.end(
          value === undefined ? "ok\n" : `ok ${JSON.stringify(value)}\n`,
        );
      } catch (err) {
        connection.end(`${getErrorMessage(err)}\n`);
      }
    })();
  });
}

export function listenSocket(
  deliver: SocketDeliverHandler,
  options?: SocketListenerOptions,
): Promise<SocketListener> {
  const { socketPath, ownedDir } = allocateSocketPath(options);
  const server = net.createServer((connection) => {
    handleSocketConnection(connection, deliver);
  });

  return new Promise((resolve, reject) => {
    server.once("error", (err) => {
      if (ownedDir) rmSync(ownedDir, { recursive: true, force: true });
      reject(err);
    });
    server.listen(socketPath, () => {
      resolve({
        socketPath,
        async close(): Promise<void> {
          await new Promise<void>((done) => {
            server.close(() => done());
          });
          if (ownedDir) {
            await rm(ownedDir, { recursive: true, force: true });
          } else if (process.platform !== "win32") {
            await rm(socketPath, { force: true });
          }
        },
      });
    });
  });
}

function describeSocketError(err: Error, socketPath: string): SocketSendResult {
  const code = getErrorCode(err);
  if (code && EXITED_CODES.has(code)) {
    return {
      ok: false,
      code,
      reason: `Agent listener unreachable (${code} ${socketPath})`,
    };
  }
  return {
    ok: false,
    code,
    reason: err.message || `Wake socket error (${socketPath})`,
  };
}

function parseReply(reply: string): SocketSendResult {
  const trimmed = reply.trim();
  const match = /^ok(?: (.*))?$/s.exec(trimmed);
  if (!match) {
    return {
      ok: false,
      reason: trimmed || "Wake listener closed without acknowledging",
    };
  }
  const rest = match[1];
  if (rest === undefined) return { ok: true };
  try {
    return { ok: true, value: JSON.parse(rest) };
  } catch {
    return { ok: true, value: rest };
  }
}

function runSocketClient(
  socketPath: string,
  options: SocketSendOptions | undefined,
  setup: (
    client: net.Socket,
    finish: (result: SocketSendResult) => void,
  ) => void,
): Promise<SocketSendResult> {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_SOCKET_TIMEOUT_MS;
  return new Promise((resolve) => {
    let settled = false;
    const client = net.connect(socketPath);
    const finish = (result: SocketSendResult): void => {
      if (settled) return;
      settled = true;
      client.destroy();
      resolve(result);
    };
    client.setTimeout(timeoutMs, () => {
      finish({
        ok: false,
        code: "ETIMEDOUT",
        reason: `Wake socket timed out after ${timeoutMs}ms (${socketPath})`,
      });
    });
    client.on("error", (err) => {
      finish(describeSocketError(err, socketPath));
    });
    setup(client, finish);
  });
}

export function sendSocketRequest(
  socketPath: string,
  payload: unknown,
  options?: SocketSendOptions,
): Promise<SocketSendResult> {
  return runSocketClient(socketPath, options, (client, finish) => {
    let reply = "";
    client.setEncoding("utf8");
    client.on("data", (chunk: string) => {
      reply += chunk;
    });
    client.on("end", () => {
      finish(parseReply(reply));
    });
    client.write(`${JSON.stringify(payload)}\n`);
  });
}

export function sendSocketLines(
  socketPath: string,
  lines: readonly string[],
  options?: SocketSendOptions,
): Promise<SocketSendResult> {
  return runSocketClient(socketPath, options, (client, finish) => {
    client.on("close", () => {
      finish({ ok: true });
    });
    client.end(`${lines.join("\n")}\n`);
  });
}
