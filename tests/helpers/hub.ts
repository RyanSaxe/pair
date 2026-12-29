import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after } from "node:test";
import type { TestContext } from "node:test";
import type { AgentLease } from "@ryansaxe/pair-protocol";
import { createPairServer } from "@ryansaxe/pair-server";
import type {
  PairServerHandle,
  PairServerOptions,
} from "@ryansaxe/pair-server";
import { z } from "zod";

const RM_OPTS = {
  recursive: true,
  force: true,
  maxRetries: 5,
  retryDelay: 50,
} as const;

const pendingTempDirs = new Set<string>();
let tempDirCleanupRegistered = false;

function flushPendingTempDirs(): void {
  for (const dir of pendingTempDirs) {
    try {
      rmSync(dir, RM_OPTS);
      pendingTempDirs.delete(dir);
    } catch {
      // Retry on process exit after remaining handles close.
    }
  }
}

function ensureTempDirCleanupHooks(): void {
  if (tempDirCleanupRegistered) return;
  tempDirCleanupRegistered = true;
  after(() => {
    flushPendingTempDirs();
  });
  process.on("exit", () => {
    flushPendingTempDirs();
  });
}

function removeDirOrDefer(dir: string): void {
  try {
    rmSync(dir, RM_OPTS);
  } catch {
    // On Windows, a later FIFO t.after() hook may still hold SQLite or a
    // detached process open. Never throw so later t.after() hooks still run.
    pendingTempDirs.add(dir);
  }
}

export function createTempDir(t: TestContext, prefix = "pair-test-"): string {
  ensureTempDirCleanupHooks();
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    removeDirOrDefer(dir);
  });
  return dir;
}

export interface StartHubOptions extends Partial<PairServerOptions> {
  readonly prefix?: string;
}

export interface TestHub {
  readonly rootDir: string;
  readonly stateDir: string;
  readonly configDir: string;
  readonly server: PairServerHandle;
  readonly hub: PairServerHandle;
  readonly url: string;
  readonly onBeforeClose: (fn: () => Promise<void> | void) => void;
}

export async function startHub(
  t: TestContext,
  opts: StartHubOptions = {},
): Promise<TestHub> {
  const { prefix = "pair-hub-", ...serverOpts } = opts;
  ensureTempDirCleanupHooks();
  const rootDir = mkdtempSync(path.join(os.tmpdir(), prefix));
  const stateDir = serverOpts.stateDir ?? path.join(rootDir, "state");
  const configDir = serverOpts.configDir ?? path.join(rootDir, "config");
  const server = createPairServer({
    port: 0,
    host: "127.0.0.1",
    heartbeatMs: 0,
    loadSettingsPlugins: false,
    ...serverOpts,
    stateDir,
    configDir,
  });
  const bound = await server.listen();
  const beforeCloseHooks: Array<() => Promise<void> | void> = [];
  t.after(async () => {
    for (const hook of beforeCloseHooks.toReversed()) {
      await hook();
    }
    await server.close();
    removeDirOrDefer(rootDir);
  });
  return {
    rootDir,
    stateDir,
    configDir,
    server,
    hub: server,
    url: bound.url,
    onBeforeClose: (fn) => {
      beforeCloseHooks.push(fn);
    },
  };
}

export interface LiveLeaseOptions {
  readonly holderId?: string;
  readonly pid?: number;
  readonly ttlMs?: number;
}

export function makeLiveLease(
  cli = "claude-code",
  opts: LiveLeaseOptions = {},
): AgentLease {
  const now = Date.now();
  return {
    holderId: opts.holderId ?? `${cli}:test-worker`,
    cli,
    ...(opts.pid === undefined ? {} : { pid: opts.pid }),
    startedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + (opts.ttlMs ?? 120_000)).toISOString(),
  };
}

export interface SseFrame {
  readonly event?: string;
  readonly data: string;
  readonly json?: unknown;
}

export type SseMatcher = string | ((frame: SseFrame) => boolean);

export interface SseProbe {
  readonly events: readonly SseFrame[];
  readonly raw: () => string;
  readonly waitForEvent: (
    matcher: SseMatcher,
    timeoutMs?: number,
  ) => Promise<SseFrame>;
  readonly close: () => void;
}

function parseSseFrame(block: string): SseFrame | null {
  let event: string | undefined;
  const dataLines: string[] = [];
  for (const line of block.split("\n")) {
    if (line.startsWith("event:")) {
      event = line.slice("event:".length).trim();
    } else if (line.startsWith("data:")) {
      dataLines.push(line.slice("data:".length).trimStart());
    }
  }
  if (dataLines.length === 0) return null;
  const data = dataLines.join("\n");
  let json: unknown;
  try {
    json = JSON.parse(data);
  } catch {
    // Non-JSON SSE data payload.
  }
  return { ...(event === undefined ? {} : { event }), data, json };
}

function matchesSseFrame(frame: SseFrame, matcher: SseMatcher): boolean {
  if (typeof matcher === "function") return matcher(frame);
  if (frame.event === matcher) return true;
  return (
    typeof frame.json === "object" &&
    frame.json !== null &&
    Reflect.get(frame.json, "type") === matcher
  );
}

export function openSseProbe(url: string, t?: TestContext): Promise<SseProbe> {
  return new Promise((resolve, reject) => {
    const events: SseFrame[] = [];
    const waiters: Array<{
      matcher: SseMatcher;
      done: (frame: SseFrame) => void;
    }> = [];
    let buffer = "";
    let rawText = "";
    let resolved = false;
    let closed = false;
    let response: http.IncomingMessage | null = null;

    const close = (): void => {
      if (closed) return;
      closed = true;
      response?.destroy();
      req.destroy();
    };

    const dispatchFrame = (frame: SseFrame): void => {
      events.push(frame);
      for (let i = waiters.length - 1; i >= 0; i -= 1) {
        const waiter = waiters[i];
        if (waiter && matchesSseFrame(frame, waiter.matcher)) {
          waiters.splice(i, 1);
          waiter.done(frame);
        }
      }
    };

    const waitForEvent = (
      matcher: SseMatcher,
      timeoutMs = 5000,
    ): Promise<SseFrame> => {
      const existing = events.find((frame) => matchesSseFrame(frame, matcher));
      if (existing) return Promise.resolve(existing);
      return new Promise((res, rej) => {
        const timer = setTimeout(() => {
          const idx = waiters.findIndex((w) => w.done === onMatch);
          if (idx >= 0) waiters.splice(idx, 1);
          rej(new Error(`Timed out waiting for SSE event (${timeoutMs}ms)`));
        }, timeoutMs);
        const onMatch = (frame: SseFrame): void => {
          clearTimeout(timer);
          res(frame);
        };
        waiters.push({ matcher, done: onMatch });
      });
    };

    const probe: SseProbe = {
      events,
      raw: () => rawText,
      waitForEvent,
      close,
    };

    const req = http.get(url, (res) => {
      response = res;
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        rawText += chunk;
        buffer += chunk;
        const blocks = buffer.split("\n\n");
        buffer = blocks.pop() ?? "";
        for (const block of blocks) {
          const frame = parseSseFrame(block);
          if (frame) dispatchFrame(frame);
        }
        if (!resolved) {
          resolved = true;
          t?.after(close);
          resolve(probe);
        }
      });
    });

    req.on("error", (err) => {
      if (!resolved && !closed) {
        reject(err);
      }
    });
  });
}

export interface UpstreamServer {
  readonly url: string;
  readonly port: number;
  readonly server: http.Server;
  readonly close: () => Promise<void>;
}

const DEFAULT_UPSTREAM_HTML =
  "<!doctype html><html><body><h1>Live App</h1></body></html>";

export async function startUpstreamServer(
  t: TestContext,
  handler?: http.RequestListener,
): Promise<UpstreamServer> {
  const listener: http.RequestListener =
    handler ??
    ((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(DEFAULT_UPSTREAM_HTML);
    });
  const server = http.createServer(listener);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const close = (): Promise<void> =>
    new Promise((resolve) => {
      if (!server.listening) {
        resolve();
        return;
      }
      server.closeAllConnections();
      server.close(() => resolve());
    });
  t.after(close);
  return {
    url: `http://127.0.0.1:${addr.port}`,
    port: addr.port,
    server,
    close,
  };
}

export function extractOverlayConfig(html: string): Record<string, unknown> {
  const match =
    /<script id="__pair_config__" type="application\/json">([\s\S]*?)<\/script>/.exec(
      html,
    );
  assert.ok(match?.[1], "Expected #__pair_config__ JSON payload");
  return z.record(z.unknown()).parse(JSON.parse(match[1]));
}
