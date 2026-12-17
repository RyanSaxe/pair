import assert from "node:assert/strict";
import crypto from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { z } from "zod";
import { findAgent, listenSocket, wakeAgent } from "../src/index.ts";

const RpcRequestSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.number().int().optional(),
  method: z.string(),
  params: z.record(z.unknown()).optional(),
});
type RpcRequest = z.infer<typeof RpcRequestSchema>;

interface MockCodexDaemon {
  readonly socketPath: string;
  readonly calls: RpcRequest[];
  close(): Promise<void>;
}

function makeTempDir(t: test.TestContext, prefix: string): string {
  const base = process.platform === "win32" ? os.tmpdir() : "/tmp";
  const dir = mkdtempSync(path.join(base, prefix));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function encodeUnmaskedWsTextFrame(message: unknown): Buffer {
  const payload = Buffer.from(JSON.stringify(message));
  const { length } = payload;
  let header: Buffer;
  if (length < 126) {
    header = Buffer.from([0x81, length]);
  } else {
    header = Buffer.from([0x81, 126, 0, 0]);
    header.writeUInt16BE(length, 2);
  }
  return Buffer.concat([header, payload]);
}

function decodeMaskedWsFrames(input: Buffer): [string[], Buffer] {
  let bytes = input;
  const messages: string[] = [];
  while (bytes.length >= 6) {
    const second = bytes[1];
    if (second === undefined) break;
    const short = second & 0x7f;
    let offset = 2;
    let length = short;
    if (short === 126) {
      if (bytes.length < 8) break;
      length = bytes.readUInt16BE(2);
      offset = 4;
    }
    if (bytes.length < offset + 4 + length) break;
    const mask = bytes.subarray(offset, offset + 4);
    const payload = bytes.subarray(offset + 4, offset + 4 + length);
    const unmasked = Buffer.allocUnsafe(length);
    for (let i = 0; i < length; i += 1) {
      unmasked[i] = (payload[i] ?? 0) ^ (mask[i % 4] ?? 0);
    }
    messages.push(unmasked.toString("utf8"));
    bytes = bytes.subarray(offset + 4 + length);
  }
  return [messages, bytes];
}

function buildUpgradeResponse(requestText: string): string {
  const keyMatch = /^Sec-WebSocket-Key:\s*(.+)$/im.exec(requestText);
  const key = keyMatch?.[1]?.trim() ?? "";
  const accept = crypto
    .createHash("sha1")
    .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
    .digest("base64");
  return [
    "HTTP/1.1 101 Switching Protocols",
    "Upgrade: websocket",
    "Connection: Upgrade",
    `Sec-WebSocket-Accept: ${accept}`,
    "",
    "",
  ].join("\r\n");
}

async function startMockCodexDaemon(
  t: test.TestContext,
  handler: (req: RpcRequest) => unknown,
): Promise<MockCodexDaemon> {
  const dir = makeTempDir(t, "pw-cdx-");
  const socketPath =
    process.platform === "win32"
      ? `\\\\.\\pipe\\${path.basename(dir)}`
      : path.join(dir, "app-server-control.sock");
  const calls: RpcRequest[] = [];

  const server = net.createServer((socket) => {
    let buffer: Buffer = Buffer.alloc(0);
    let upgraded = false;
    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (!upgraded) {
        const end = buffer.indexOf("\r\n\r\n");
        if (end < 0) return;
        const headers = buffer.subarray(0, end).toString("utf8");
        buffer = buffer.subarray(end + 4);
        upgraded = true;
        socket.write(buildUpgradeResponse(headers));
      }
      const [messages, rest] = decodeMaskedWsFrames(buffer);
      buffer = rest;
      for (const raw of messages) {
        const req = RpcRequestSchema.parse(JSON.parse(raw));
        calls.push(req);
        if (req.id === undefined) continue;
        try {
          const result = handler(req);
          socket.write(
            encodeUnmaskedWsTextFrame({ jsonrpc: "2.0", id: req.id, result }),
          );
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          socket.write(
            encodeUnmaskedWsTextFrame({
              jsonrpc: "2.0",
              id: req.id,
              error: { code: -32000, message },
            }),
          );
        }
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => resolve());
  });
  const close = async (): Promise<void> => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  };
  t.after(close);
  return { socketPath, calls, close };
}

void test("codexAdapter wakes an active Codex thread via app-server-control.sock turn/steer", async (t) => {
  const daemon = await startMockCodexDaemon(t, (req) => {
    if (req.method === "initialize") return { serverInfo: { name: "codex" } };
    if (req.method === "thread/read") {
      return { thread: { id: "thr-active", status: { type: "active" } } };
    }
    if (req.method === "thread/turns/list") {
      return { data: [{ id: "turn-99", status: "inProgress" }] };
    }
    if (req.method === "turn/steer") return { ok: true };
    throw new Error(`Unexpected RPC method: ${req.method}`);
  });

  const result = await wakeAgent(
    {
      cli: "codex",
      id: "thr-active",
      threadId: "thr-active",
      socket: daemon.socketPath,
    },
    "Steer into active turn",
    { wakeMode: "live" },
  );

  assert.equal(result.ok, true);
  assert.equal(result.mode, "delivered");
  assert.equal(result.cli, "codex");
  assert.equal(result.via, "steer");
  assert.equal(result.steerable, true);

  assert.deepEqual(
    daemon.calls.map((c) => c.method),
    [
      "initialize",
      "initialized",
      "thread/read",
      "thread/turns/list",
      "turn/steer",
    ],
  );
  assert.deepEqual(daemon.calls[0]?.params?.capabilities, {
    experimentalApi: true,
  });
  assert.deepEqual(daemon.calls[4]?.params, {
    threadId: "thr-active",
    expectedTurnId: "turn-99",
    input: [{ type: "text", text: "Steer into active turn" }],
  });
});

void test("codexAdapter wakes an idle Codex thread via thread/queue/add + thread/queue/start and falls back to codex queue when notLoaded", async (t) => {
  const idleDaemon = await startMockCodexDaemon(t, (req) => {
    if (req.method === "initialize") return { serverInfo: { name: "codex" } };
    if (req.method === "thread/read") {
      return { thread: { id: "thr-idle", status: { type: "idle" } } };
    }
    if (req.method === "thread/queue/add") {
      return { queuedSubmission: { id: "sub-123" } };
    }
    if (req.method === "thread/queue/start") return { started: true };
    throw new Error(`Unexpected RPC method: ${req.method}`);
  });

  const idleResult = await wakeAgent(
    {
      cli: "codex",
      id: "thr-idle",
      threadId: "thr-idle",
      socket: idleDaemon.socketPath,
    },
    "Wake idle thread",
    { wakeMode: "live" },
  );

  assert.equal(idleResult.ok, true);
  assert.equal(idleResult.mode, "delivered");
  assert.equal(idleResult.via, "queue");
  assert.equal(idleResult.steerable, true);
  assert.deepEqual(
    idleDaemon.calls.map((c) => c.method),
    [
      "initialize",
      "initialized",
      "thread/read",
      "thread/queue/add",
      "thread/queue/start",
    ],
  );
  assert.deepEqual(idleDaemon.calls[4]?.params, {
    threadId: "thr-idle",
    queuedSubmissionId: "sub-123",
  });

  // When thread is notLoaded on the daemon, cleanly fall back to codex queue CLI
  const unloadedDaemon = await startMockCodexDaemon(t, (req) => {
    if (req.method === "initialize") return { serverInfo: { name: "codex" } };
    if (req.method === "thread/read") {
      return { thread: { id: "thr-unloaded", status: { type: "notLoaded" } } };
    }
    throw new Error(`Unexpected RPC method: ${req.method}`);
  });

  const fallbackCalls: Array<{
    readonly command: string;
    readonly args: readonly string[];
  }> = [];
  const fallbackResult = await wakeAgent(
    {
      cli: "codex",
      id: "thr-unloaded",
      threadId: "thr-unloaded",
      socket: unloadedDaemon.socketPath,
    },
    "Fallback via CLI",
    {
      wakeMode: "live",
      runProcess: (command, args) => {
        fallbackCalls.push({ command, args });
        return Promise.resolve({ stdout: "", stderr: "" });
      },
    },
  );

  assert.equal(fallbackResult.ok, true);
  assert.equal(fallbackResult.mode, "delivered");
  assert.equal(fallbackResult.via, "queue");
  assert.equal(fallbackResult.steerable, false);
  assert.deepEqual(fallbackCalls, [
    {
      command: "codex",
      args: [
        "queue",
        "--thread",
        "thr-unloaded",
        "--message",
        "Fallback via CLI",
      ],
    },
  ]);
});

void test("v0 Copilot agent parses port/sdk cleanly and copilotAdapter wakes via SDK child process with immediate-to-enqueue fallback", async (t) => {
  const root = makeTempDir(t, "pw-cop-");
  const stateDir = path.join(root, "state");
  const agentsDir = path.join(stateDir, "agents");
  const fakeSdkPath = path.join(root, "copilot-sdk", "index.js");
  const callsLogPath = path.join(root, "sdk-calls.ndjson");

  await fs.mkdir(path.dirname(fakeSdkPath), { recursive: true });
  await fs.writeFile(
    fakeSdkPath,
    `
import fs from "node:fs";
export const approveAll = () => true;
export class CopilotClient {
  constructor(opts) {
    this.opts = opts;
    this.started = false;
    this.stopped = false;
  }
  async start() {
    this.started = true;
  }
  async resumeSession(sessionId, opts) {
    return {
      send: async ({ prompt, mode }) => {
        fs.appendFileSync(
          ${JSON.stringify(callsLogPath)},
          JSON.stringify({
            url: this.opts.connection.url,
            logLevel: this.opts.logLevel,
            started: this.started,
            sessionId,
            hasApproveAll: opts.onPermissionRequest === approveAll,
            prompt,
            mode,
          }) + "\\n",
        );
        if (process.env.REJECT_IMMEDIATE === "1" && mode === "immediate") {
          throw new Error("Session busy: immediate rejected");
        }
      },
    };
  }
  async stop() {
    this.stopped = true;
  }
}
`,
    "utf8",
  );

  await fs.mkdir(agentsDir, { recursive: true });
  await fs.writeFile(
    path.join(agentsDir, "copilot-v0.json"),
    `${JSON.stringify(
      {
        id: "copilot:cop-sess-42",
        name: "copilot-42",
        cli: "copilot",
        directory: root,
        branch: null,
        pid: process.pid,
        target: {
          harness: "copilot",
          sessionId: "cop-sess-42",
          port: 43210,
          sdk: fakeSdkPath,
        },
        registeredAt: "2026-12-16T03:00:00.000Z",
      },
      null,
      2,
    )}\n`,
    "utf8",
  );

  const parsed = await findAgent("copilot:cop-sess-42", {
    stateDir,
    isPidAlive: () => true,
  });
  assert.ok(parsed);
  assert.equal(parsed.cli, "copilot");
  assert.equal(parsed.identity.sessionId, "cop-sess-42");
  assert.equal(parsed.identity.port, 43210);
  assert.equal(parsed.identity.sdk, fakeSdkPath);

  // Real child process: immediate succeeds
  const immediateRes = await wakeAgent(parsed, "Review feedback ready", {
    wakeMode: "live",
  });
  assert.equal(immediateRes.ok, true);
  assert.equal(immediateRes.mode, "delivered");
  assert.equal(immediateRes.cli, "copilot");
  assert.equal(immediateRes.via, "immediate");
  assert.equal(immediateRes.steerable, true);

  // Real child process: immediate fails -> falls back to enqueue
  const enqueueRes = await wakeAgent(parsed, "Fallback prompt", {
    wakeMode: "live",
    env: { ...process.env, REJECT_IMMEDIATE: "1" },
  });
  assert.equal(enqueueRes.ok, true);
  assert.equal(enqueueRes.mode, "delivered");
  assert.equal(enqueueRes.cli, "copilot");
  assert.equal(enqueueRes.via, "enqueue");
  assert.equal(enqueueRes.steerable, false);

  const sdkRecords = (await fs.readFile(callsLogPath, "utf8"))
    .trim()
    .split("\n")
    .map((line): unknown => JSON.parse(line));
  assert.deepEqual(sdkRecords, [
    {
      url: "http://127.0.0.1:43210",
      logLevel: "error",
      started: true,
      sessionId: "cop-sess-42",
      hasApproveAll: true,
      prompt: "Review feedback ready",
      mode: "immediate",
    },
    {
      url: "http://127.0.0.1:43210",
      logLevel: "error",
      started: true,
      sessionId: "cop-sess-42",
      hasApproveAll: true,
      prompt: "Fallback prompt",
      mode: "immediate",
    },
    {
      url: "http://127.0.0.1:43210",
      logLevel: "error",
      started: true,
      sessionId: "cop-sess-42",
      hasApproveAll: true,
      prompt: "Fallback prompt",
      mode: "enqueue",
    },
  ]);

  // Socket wake remains intact when target.socket is set without port/sdk
  const received: unknown[] = [];
  const listener = await listenSocket(
    (payload) => {
      received.push(payload);
    },
    { dir: root },
  );
  t.after(() => listener.close());

  const socketRes = await wakeAgent(
    { cli: "copilot", id: "cop-sock", socket: listener.socketPath },
    "Socket hello",
    { wakeMode: "live" },
  );
  assert.equal(socketRes.ok, true);
  assert.equal(socketRes.via, "socket");
  assert.deepEqual(received, [{ text: "Socket hello" }]);
});
