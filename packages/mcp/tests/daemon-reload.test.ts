import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  computeDiskBuildHash,
  computeHubFingerprint,
  computeRuntimeBuildHash,
  getHubPackageVersion,
} from "@ryansaxe/pair-server";
import { z } from "zod";
import { runPairMcpCli, startPairMcpCli } from "../src/cli.ts";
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
    rmSync(rootDir, { recursive: true, force: true });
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
