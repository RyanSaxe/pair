import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  computeDiskBuildHash,
  computeHubFingerprint,
  computeRuntimeBuildHash,
  createPairServer,
  getHubPackageVersion,
} from "@ryansaxe/pair-server";
import { z } from "zod";
import { runPairMcpCli, startPairMcpCli } from "../src/cli.ts";
import { COMPONENTS_RESOURCE_URI } from "../src/index.ts";
import {
  ensureDaemonHub,
  getDaemonStatus,
  probePairHealth,
  readHubStateFile,
  stopDaemonHub,
} from "../src/daemon.ts";

const CLI_ENTRYPOINT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../src/cli.ts",
);

async function pickFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr !== "object") {
        srv.close(() => reject(new Error("Failed to allocate ephemeral port")));
        return;
      }
      const port = addr.port;
      srv.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

function killPidBestEffort(pid: number | undefined): void {
  if (pid === undefined || pid <= 0 || pid === process.pid) return;
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    // Process already exited.
  }
}

interface IsolatedDaemonEnv {
  readonly rootDir: string;
  readonly stateDir: string;
  readonly configDir: string;
  readonly port: number;
  readonly baseUrl: string;
  readonly env: NodeJS.ProcessEnv;
  readonly trackPid: (pid: number | undefined) => void;
}

async function setupIsolatedDaemonEnv(
  t: TestContext,
  prefix: string,
  extraEnv: NodeJS.ProcessEnv = {},
): Promise<IsolatedDaemonEnv> {
  const rootDir = mkdtempSync(path.join(os.tmpdir(), prefix));
  const stateDir = path.join(rootDir, "state");
  const configDir = path.join(rootDir, "config");
  const port = await pickFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const trackedPids = new Set<number>();

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    XDG_STATE_HOME: path.join(rootDir, "xdg-state"),
    XDG_CONFIG_HOME: path.join(rootDir, "xdg-config"),
    PAIR_STATE_DIR: stateDir,
    PAIR_CONFIG_DIR: configDir,
    PAIR_HUB_HOST: "127.0.0.1",
    PAIR_HUB_PORT: String(port),
    PAIR_WAKE: "off",
    PAIR_HUB_IDLE_SECONDS: "0",
    ...extraEnv,
  };

  t.after(async () => {
    try {
      await stopDaemonHub({ baseUrl, stateDir, timeoutMs: 3000 });
    } catch {
      // Fall back to direct SIGTERM cleanup below.
    }
    const stateFile = readHubStateFile(stateDir);
    if (stateFile) trackedPids.add(stateFile.pid);
    for (const pid of trackedPids) {
      killPidBestEffort(pid);
    }
    rmSync(rootDir, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 50,
    });
  });

  return {
    rootDir,
    stateDir,
    configDir,
    port,
    baseUrl,
    env,
    trackPid: (pid) => {
      if (pid !== undefined) trackedPids.add(pid);
    },
  };
}

void test("detached daemon persists across MCP client close, deduplicates attaches, and stops cleanly", async (t) => {
  const ctx = await setupIsolatedDaemonEnv(t, "pair-daemon-persist-");
  const expectedFingerprint = computeHubFingerprint(
    getHubPackageVersion(),
    [],
    computeRuntimeBuildHash(),
  );

  // First ensureDaemonHub spawns the detached daemon
  const first = await ensureDaemonHub({
    baseUrl: ctx.baseUrl,
    expectedFingerprint,
    stateDir: ctx.stateDir,
    configDir: ctx.configDir,
    env: ctx.env,
    entrypoint: CLI_ENTRYPOINT,
  });
  ctx.trackPid(first.pid);
  assert.equal(first.attached, true);
  assert.equal(first.restarted, false);
  assert.ok(first.pid && first.pid !== process.pid);

  // GET /health exposes ok, pid, and fingerprint; hub.json is written atomically
  const health = await probePairHealth(ctx.baseUrl);
  assert.ok(health);
  assert.equal(health.ok, true);
  assert.equal(health.pid, first.pid);
  assert.equal(health.fingerprint, expectedFingerprint);

  const stateFile = readHubStateFile(ctx.stateDir);
  assert.ok(stateFile);
  assert.equal(stateFile.pid, first.pid);
  assert.equal(stateFile.port, ctx.port);
  assert.equal(stateFile.url, ctx.baseUrl);
  assert.equal(stateFile.fingerprint, expectedFingerprint);

  // Second ensureDaemonHub attaches to the SAME PID without restarting
  const second = await ensureDaemonHub({
    baseUrl: ctx.baseUrl,
    expectedFingerprint,
    stateDir: ctx.stateDir,
    configDir: ctx.configDir,
    env: ctx.env,
    entrypoint: CLI_ENTRYPOINT,
  });
  assert.equal(second.attached, true);
  assert.equal(second.restarted, false);
  assert.equal(second.pid, first.pid);

  // Closing an attached daemon-mode MCP client does NOT stop the detached daemon
  // and does NOT unlink or recreate stateDir/cache/index.sqlite
  const sqlitePath = path.join(ctx.stateDir, "cache", "index.sqlite");
  const sqliteInoBefore = statSync(sqlitePath).ino;
  const [, serverTransport] = InMemoryTransport.createLinkedPair();
  const mcpClient = await startPairMcpCli({
    port: ctx.port,
    host: "127.0.0.1",
    stateDir: ctx.stateDir,
    configDir: ctx.configDir,
    env: ctx.env,
    transport: serverTransport,
    daemon: true,
    daemonEntrypoint: CLI_ENTRYPOINT,
    loadSettingsPlugins: false,
  });
  assert.equal(mcpClient.hub, undefined);
  assert.equal(statSync(sqlitePath).ino, sqliteInoBefore);
  assert.equal(mcpClient.attached, true);
  assert.equal(mcpClient.restarted, false);
  assert.equal(mcpClient.pid, first.pid);
  assert.equal(typeof mcpClient.ensureFreshDaemon, "function");
  await mcpClient.close();

  const stillAlive = await probePairHealth(ctx.baseUrl);
  assert.ok(stillAlive);
  assert.equal(stillAlive.pid, first.pid);

  // CLI status exits 0 while running and prints JSON when --json is passed
  const statusOut: string[] = [];
  const statusCode = await runPairMcpCli(["status", "--json"], {
    env: ctx.env,
    stateDir: ctx.stateDir,
    configDir: ctx.configDir,
    stdout: (line) => statusOut.push(line),
    stderr: () => undefined,
  });
  assert.equal(statusCode, 0);
  const parsedStatus = z
    .object({ running: z.literal(true), pid: z.number(), baseUrl: z.string() })
    .parse(JSON.parse(statusOut.join("\n")));
  assert.equal(parsedStatus.pid, first.pid);
  assert.equal(parsedStatus.baseUrl, ctx.baseUrl);

  // stopDaemonHub shuts it down cleanly and removes hub.json
  const stopResult = await stopDaemonHub({
    baseUrl: ctx.baseUrl,
    stateDir: ctx.stateDir,
  });
  assert.equal(stopResult.wasRunning, true);
  assert.equal(stopResult.stopped, true);
  assert.equal(stopResult.pid, first.pid);
  assert.equal(await probePairHealth(ctx.baseUrl), null);
  assert.equal(existsSync(path.join(ctx.stateDir, "hub.json")), false);

  // CLI status exits 1 after daemon stops
  const stoppedStatus = await getDaemonStatus({
    baseUrl: ctx.baseUrl,
    stateDir: ctx.stateDir,
  });
  assert.equal(stoppedStatus.running, false);
  const stoppedCode = await runPairMcpCli(["status"], {
    env: ctx.env,
    stateDir: ctx.stateDir,
    configDir: ctx.configDir,
    stdout: () => undefined,
    stderr: () => undefined,
  });
  assert.equal(stoppedCode, 1);
});

void test("stale build-hash fingerprint triggers clean daemon auto-reload onto a new PID", async (t) => {
  const ctx = await setupIsolatedDaemonEnv(t, "pair-daemon-reload-");
  const version = getHubPackageVersion();
  const fpA = computeHubFingerprint(version, [], "aaa111");
  const fpB = computeHubFingerprint(version, [], "bbb222");

  // Start daemon A with buildHash "aaa111"
  const envA: NodeJS.ProcessEnv = {
    ...ctx.env,
    PAIR_BUILD_HASH_OVERRIDE: "aaa111",
  };
  const daemonA = await ensureDaemonHub({
    baseUrl: ctx.baseUrl,
    expectedFingerprint: fpA,
    stateDir: ctx.stateDir,
    configDir: ctx.configDir,
    env: envA,
    entrypoint: CLI_ENTRYPOINT,
  });
  ctx.trackPid(daemonA.pid);
  assert.equal(daemonA.restarted, false);
  assert.ok(daemonA.pid);

  const healthA = await probePairHealth(ctx.baseUrl);
  assert.ok(healthA);
  assert.equal(healthA.buildHash, "aaa111");
  assert.equal(healthA.fingerprint, fpA);

  // Ensure with new buildHash "bbb222" -> gracefully replaces daemon A with daemon B
  const envB: NodeJS.ProcessEnv = {
    ...ctx.env,
    PAIR_BUILD_HASH_OVERRIDE: "bbb222",
  };
  const daemonB = await ensureDaemonHub({
    baseUrl: ctx.baseUrl,
    expectedFingerprint: fpB,
    stateDir: ctx.stateDir,
    configDir: ctx.configDir,
    env: envB,
    entrypoint: CLI_ENTRYPOINT,
  });
  ctx.trackPid(daemonB.pid);
  assert.equal(daemonB.attached, true);
  assert.equal(daemonB.restarted, true);
  assert.ok(daemonB.pid);
  assert.notEqual(daemonB.pid, daemonA.pid);

  const healthB = await probePairHealth(ctx.baseUrl);
  assert.ok(healthB);
  assert.equal(healthB.pid, daemonB.pid);
  assert.equal(healthB.buildHash, "bbb222");
  assert.equal(healthB.fingerprint, fpB);

  const stateFileB = readHubStateFile(ctx.stateDir);
  assert.ok(stateFileB);
  assert.equal(stateFileB.pid, daemonB.pid);
  assert.equal(stateFileB.buildHash, "bbb222");

  // CLI restart replaces daemon B with a fresh daemon PID
  const restartOut: string[] = [];
  const restartCode = await runPairMcpCli(["restart"], {
    env: envB,
    stateDir: ctx.stateDir,
    configDir: ctx.configDir,
    daemonEntrypoint: CLI_ENTRYPOINT,
    stdout: (line) => restartOut.push(line),
    stderr: () => undefined,
  });
  assert.equal(restartCode, 0);
  const healthC = await probePairHealth(ctx.baseUrl);
  assert.ok(healthC);
  ctx.trackPid(healthC.pid);
  assert.notEqual(healthC.pid, daemonB.pid);
  assert.equal(healthC.fingerprint, fpB);
  assert.match(restartOut.join("\n"), new RegExp(`PID ${healthC.pid}`));
});

void test("computeDiskBuildHash and computeRuntimeBuildHash detect dist/ asset changes and return empty string for .ts sources", (t) => {
  const rootDir = mkdtempSync(path.join(os.tmpdir(), "pair-build-hash-"));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));

  // Running from .ts source returns empty string
  assert.equal(computeDiskBuildHash(CLI_ENTRYPOINT), "");
  assert.equal(computeRuntimeBuildHash(pathToFileURL(CLI_ENTRYPOINT).href), "");

  // Built dist/ directory produces deterministic 12-char SHA-256 hex hash
  const distDir = path.join(rootDir, "pkg-a", "dist");
  const subDir = path.join(distDir, "chunks");
  mkdirSync(subDir, { recursive: true });
  const entryJs = path.join(distDir, "cli.js");
  const styleCss = path.join(subDir, "app.css");
  writeFileSync(entryJs, "export const v = 1;\n", "utf8");
  writeFileSync(styleCss, ".root { color: red; }\n", "utf8");

  const hash1 = computeDiskBuildHash(entryJs);
  const hash1Runtime = computeRuntimeBuildHash(pathToFileURL(entryJs).href);
  assert.match(hash1, /^[a-f0-9]{12}$/);
  assert.equal(hash1Runtime, hash1);

  // Modifying a .js or .css file changes the hash deterministically
  writeFileSync(entryJs, "export const v = 2;\n", "utf8");
  const hash2 = computeDiskBuildHash(entryJs);
  assert.match(hash2, /^[a-f0-9]{12}$/);
  assert.notEqual(hash2, hash1);

  writeFileSync(styleCss, ".root { color: blue; }\n", "utf8");
  const hash3 = computeDiskBuildHash(entryJs);
  assert.match(hash3, /^[a-f0-9]{12}$/);
  assert.notEqual(hash3, hash2);
});

interface SseProbe {
  readonly events: string[];
  readonly waitForEvent: (name: string, timeoutMs?: number) => Promise<void>;
  readonly close: () => void;
}

function connectSseProbe(baseUrl: string): Promise<SseProbe> {
  return new Promise((resolve, reject) => {
    const events: string[] = [];
    const waiters: Array<{ name: string; done: () => void }> = [];
    let buffer = "";
    const req = http.get(`${baseUrl}/api/events`, (res) => {
      if (res.statusCode !== 200) {
        reject(
          new Error(`Expected 200 from /api/events, got ${res.statusCode}`),
        );
        req.destroy();
        return;
      }
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        buffer += chunk;
        const frames = buffer.split("\n\n");
        buffer = frames.pop() ?? "";
        for (const frame of frames) {
          const match = /^event:\s*(\S+)/m.exec(frame);
          if (!match?.[1]) continue;
          const ev = match[1];
          events.push(ev);
          for (let i = waiters.length - 1; i >= 0; i -= 1) {
            if (waiters[i]?.name === ev) {
              waiters.splice(i, 1)[0]?.done();
            }
          }
        }
      });
      resolve({
        events,
        waitForEvent: (name, timeoutMs = 4000) => {
          if (events.includes(name)) return Promise.resolve();
          return new Promise((done, fail) => {
            const timer = setTimeout(() => {
              fail(
                new Error(
                  `Timed out waiting for SSE "${name}" (seen: ${events.join(", ")})`,
                ),
              );
            }, timeoutMs);
            waiters.push({
              name,
              done: () => {
                clearTimeout(timer);
                done();
              },
            });
          });
        },
        close: () => {
          req.destroy();
        },
      });
    });
    req.on("error", reject);
  });
}

const ToolTextContentSchema = z.object({
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
});

function readFirstTextBlock(result: unknown): string {
  const parsed = ToolTextContentSchema.parse(result);
  const first = parsed.content[0];
  assert.equal(first?.type, "text");
  assert.equal(typeof first.text, "string");
  return first.text ?? "";
}

function parseFirstJsonBlock(result: unknown): unknown {
  return JSON.parse(readFirstTextBlock(result));
}

const ArtifactLeaseResponseSchema = z.object({
  artifact: z.object({
    lease: z.object({ pid: z.number() }).nullish(),
  }),
});

async function fetchArtifactLeasePid(
  baseUrl: string,
  artifactId: string,
): Promise<number | undefined> {
  const res = await fetch(`${baseUrl}/api/artifacts/${artifactId}`);
  const parsed = ArtifactLeaseResponseSchema.parse(await res.json());
  return parsed.artifact.lease?.pid;
}

void test("thin MCP proxy routes tools and resources through the daemon, preserves caller PID on leases, survives daemon restart with rotated rpcToken, and releases leases on close", async (t) => {
  const ctx = await setupIsolatedDaemonEnv(t, "pair-daemon-rpc-");
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();

  const mcpCli = await startPairMcpCli({
    port: ctx.port,
    host: "127.0.0.1",
    stateDir: ctx.stateDir,
    configDir: ctx.configDir,
    env: ctx.env,
    transport: serverTransport,
    daemon: true,
    daemonEntrypoint: CLI_ENTRYPOINT,
    loadSettingsPlugins: false,
  });
  ctx.trackPid(mcpCli.pid);

  const client = new Client({ name: "rpc-proxy-test", version: "1.0.0" });
  await client.connect(clientTransport);
  t.after(async () => {
    await client.close().catch(() => undefined);
    await mcpCli.close().catch(() => undefined);
  });

  const stateBefore = readHubStateFile(ctx.stateDir);
  assert.ok(stateBefore?.rpcToken);
  assert.ok(stateBefore.rpcToken.length >= 32);
  if (process.platform !== "win32") {
    const mode = statSync(path.join(ctx.stateDir, "hub.json")).mode & 0o777;
    assert.equal(mode, 0o600);
  }
  const daemonPidBefore = stateBefore.pid;
  const tokenBefore = stateBefore.rpcToken;
  assert.notEqual(daemonPidBefore, process.pid);

  const sse = await connectSseProbe(ctx.baseUrl);
  t.after(() => sse.close());

  const createRes = await client.callTool({
    name: "create_artifact",
    arguments: {
      id: "rpc-doc",
      title: "RPC Doc",
      kind: "html",
      content: "<p>Rev 1 via daemon RPC</p>",
    },
  });
  const created = z
    .object({ id: z.string(), revision: z.number() })
    .parse(parseFirstJsonBlock(createRes));
  assert.equal(created.id, "rpc-doc");
  assert.equal(created.revision, 1);

  await sse.waitForEvent("artifact:updated");

  const statusRes = await client.callTool({
    name: "set_status",
    arguments: {
      targetId: "rpc-doc",
      state: "running",
      text: "Running through daemon",
    },
  });
  assert.equal(statusRes.isError, undefined);
  await sse.waitForEvent("progress:updated");

  assert.equal(
    await fetchArtifactLeasePid(ctx.baseUrl, "rpc-doc"),
    process.pid,
  );

  const refRes = await client.callTool({
    name: "get_component_reference",
    arguments: { component: "Card" },
  });
  assert.match(readFirstTextBlock(refRes), /Card/);

  const resourceRes = await client.readResource({
    uri: COMPONENTS_RESOURCE_URI,
  });
  const resourceText = resourceRes.contents[0];
  assert.ok(resourceText && "text" in resourceText);
  assert.match(resourceText.text, /@\/ui/);

  // Restart daemon onto a new PID + rotated rpcToken while the SAME MCP client stays open
  sse.close();
  const restartCode = await runPairMcpCli(["restart"], {
    env: ctx.env,
    stateDir: ctx.stateDir,
    configDir: ctx.configDir,
    daemonEntrypoint: CLI_ENTRYPOINT,
    stdout: () => undefined,
    stderr: () => undefined,
  });
  assert.equal(restartCode, 0);

  const stateAfter = readHubStateFile(ctx.stateDir);
  assert.ok(stateAfter?.rpcToken);
  ctx.trackPid(stateAfter.pid);
  assert.notEqual(stateAfter.pid, daemonPidBefore);
  assert.notEqual(stateAfter.rpcToken, tokenBefore);

  // Existing lease survives daemon restart
  assert.equal(
    await fetchArtifactLeasePid(ctx.baseUrl, "rpc-doc"),
    process.pid,
  );

  // Already-connected MCP client transparently recovers on the rotated rpcToken + new daemon PID
  const updateRes = await client.callTool({
    name: "update_artifact",
    arguments: {
      id: "rpc-doc",
      content: "<p>Rev 2 after daemon reload</p>",
      summary: "Updated after daemon restart",
    },
  });
  const updated = z
    .object({ revision: z.number() })
    .parse(parseFirstJsonBlock(updateRes));
  assert.equal(updated.revision, 2);

  // Closing the MCP client releases its lease on the daemon while keeping the daemon alive
  await client.close();
  await mcpCli.close();

  const healthAfterClose = await probePairHealth(ctx.baseUrl);
  assert.ok(healthAfterClose);
  assert.equal(healthAfterClose.pid, stateAfter.pid);
  assert.equal(await fetchArtifactLeasePid(ctx.baseUrl, "rpc-doc"), undefined);
});

void test("POST /api/system/rpc rejects missing or invalid token, browser Origin headers, and hubs without RPC enabled", async (t) => {
  const ctx = await setupIsolatedDaemonEnv(t, "pair-daemon-rpc-sec-");
  const expectedFingerprint = computeHubFingerprint(
    getHubPackageVersion(),
    [],
    computeRuntimeBuildHash(),
  );
  const started = await ensureDaemonHub({
    baseUrl: ctx.baseUrl,
    expectedFingerprint,
    stateDir: ctx.stateDir,
    configDir: ctx.configDir,
    env: ctx.env,
    entrypoint: CLI_ENTRYPOINT,
  });
  ctx.trackPid(started.pid);

  const token = readHubStateFile(ctx.stateDir)?.rpcToken;
  assert.ok(token);

  const payload = JSON.stringify({ method: "mcp/unknown", params: {} });

  const missingToken = await fetch(`${ctx.baseUrl}/api/system/rpc`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: payload,
  });
  assert.equal(missingToken.status, 401);

  const wrongToken = await fetch(`${ctx.baseUrl}/api/system/rpc`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-pair-rpc-token": "wrong-token",
    },
    body: payload,
  });
  assert.equal(wrongToken.status, 401);

  const browserOrigin = await fetch(`${ctx.baseUrl}/api/system/rpc`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-pair-rpc-token": token,
      origin: "http://evil.example",
    },
    body: payload,
  });
  assert.equal(browserOrigin.status, 403);

  const validTokenUnknownMethod = await fetch(`${ctx.baseUrl}/api/system/rpc`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-pair-rpc-token": token,
    },
    body: payload,
  });
  assert.equal(validTokenUnknownMethod.status, 400);

  // Plain server without RPC handler returns 404
  const plainHub = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir: path.join(ctx.rootDir, "plain-state"),
    configDir: path.join(ctx.rootDir, "plain-config"),
    heartbeatMs: 0,
    env: ctx.env,
  });
  const bound = await plainHub.listen();
  try {
    const disabledRes = await fetch(`${bound.url}/api/system/rpc`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-pair-rpc-token": token,
      },
      body: payload,
    });
    assert.equal(disabledRes.status, 404);
  } finally {
    await plainHub.close();
  }
});

void test("broken entrypoint preflight leaves existing hub running and surfaces startup error", async (t) => {
  const ctx = await setupIsolatedDaemonEnv(t, "pair-daemon-preflight-");
  const version = getHubPackageVersion();
  const fpA = computeHubFingerprint(version, [], "aaa111");
  const fpB = computeHubFingerprint(version, [], "bbb222");

  const daemonA = await ensureDaemonHub({
    baseUrl: ctx.baseUrl,
    expectedFingerprint: fpA,
    stateDir: ctx.stateDir,
    configDir: ctx.configDir,
    env: { ...ctx.env, PAIR_BUILD_HASH_OVERRIDE: "aaa111" },
    entrypoint: CLI_ENTRYPOINT,
  });
  ctx.trackPid(daemonA.pid);
  assert.ok(daemonA.pid);

  const brokenEntrypoint = path.join(ctx.rootDir, "broken-hub.mjs");
  writeFileSync(
    brokenEntrypoint,
    'console.error("SyntaxError: simulated broken build"); process.exit(1);\n',
    "utf8",
  );

  await assert.rejects(
    () =>
      ensureDaemonHub({
        baseUrl: ctx.baseUrl,
        expectedFingerprint: fpB,
        stateDir: ctx.stateDir,
        configDir: ctx.configDir,
        env: { ...ctx.env, PAIR_BUILD_HASH_OVERRIDE: "bbb222" },
        entrypoint: brokenEntrypoint,
      }),
    /existing hub left running.*SyntaxError: simulated broken build/s,
  );

  const stillAlive = await probePairHealth(ctx.baseUrl);
  assert.ok(stillAlive);
  assert.equal(stillAlive.pid, daemonA.pid);

  const restartErr: string[] = [];
  const restartCode = await runPairMcpCli(["restart"], {
    env: { ...ctx.env, PAIR_BUILD_HASH_OVERRIDE: "aaa111" },
    stateDir: ctx.stateDir,
    configDir: ctx.configDir,
    daemonEntrypoint: brokenEntrypoint,
    stdout: () => undefined,
    stderr: (line) => restartErr.push(line),
  });
  assert.equal(restartCode, 1);
  assert.match(restartErr.join("\n"), /SyntaxError: simulated broken build/);

  const stillAliveAfterRestart = await probePairHealth(ctx.baseUrl);
  assert.ok(stillAliveAfterRestart);
  assert.equal(stillAliveAfterRestart.pid, daemonA.pid);

  // Cold-start failure surfaces log excerpt and hub.log path
  await stopDaemonHub({ baseUrl: ctx.baseUrl, stateDir: ctx.stateDir });
  await assert.rejects(
    () =>
      ensureDaemonHub({
        baseUrl: ctx.baseUrl,
        expectedFingerprint: fpB,
        stateDir: ctx.stateDir,
        configDir: ctx.configDir,
        env: { ...ctx.env, PAIR_BUILD_HASH_OVERRIDE: "bbb222" },
        entrypoint: brokenEntrypoint,
      }),
    /SyntaxError: simulated broken build.*hub\.log/s,
  );
});
