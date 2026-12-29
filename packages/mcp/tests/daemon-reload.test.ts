import assert from "node:assert/strict";
import { existsSync, statSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  PairStore,
  computeHubFingerprint,
  getHubPackageVersion,
  resolveEffectiveBuildHash,
} from "@ryansaxe/pair-server";
import { z } from "zod";
import {
  createTempDir,
  openSseProbe,
  startHub,
} from "../../../tests/helpers/hub.ts";
import { parseToolJson } from "../../../tests/helpers/mcp.ts";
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
      const { port } = addr;
      srv.close((err) => (err ? reject(err) : resolve(port)));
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

async function setupIsolatedDaemonEnv(
  t: TestContext,
  prefix: string,
  extraEnv: NodeJS.ProcessEnv = {},
) {
  const rootDir = createTempDir(t, prefix);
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
    await stopDaemonHub({ baseUrl, stateDir, timeoutMs: 3000 }).catch(
      () => undefined,
    );
    const stateFile = readHubStateFile(stateDir);
    if (stateFile) trackedPids.add(stateFile.pid);
    for (const pid of trackedPids) killPidBestEffort(pid);
  });

  const trackPid = (pid: number | undefined): void => {
    if (pid !== undefined) trackedPids.add(pid);
  };

  const ensureDaemon = async (opts: {
    readonly expectedFingerprint: string;
    readonly env?: NodeJS.ProcessEnv;
    readonly entrypoint?: string;
  }) => {
    const res = await ensureDaemonHub({
      baseUrl,
      expectedFingerprint: opts.expectedFingerprint,
      stateDir,
      configDir,
      env: opts.env ?? env,
      entrypoint: opts.entrypoint ?? CLI_ENTRYPOINT,
    });
    trackPid(res.pid);
    return res;
  };

  const runCli = async (
    args: string[],
    opts: {
      readonly env?: NodeJS.ProcessEnv;
      readonly daemonEntrypoint?: string;
    } = {},
  ) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runPairMcpCli(args, {
      env: opts.env ?? env,
      stateDir,
      configDir,
      daemonEntrypoint: opts.daemonEntrypoint,
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line),
    });
    return { code, out: out.join("\n"), err: err.join("\n") };
  };

  return {
    rootDir,
    stateDir,
    configDir,
    port,
    baseUrl,
    env,
    trackPid,
    ensureDaemon,
    runCli,
  };
}

function readArtifactLeasePid(
  stateDir: string,
  artifactId: string,
): number | undefined {
  return new PairStore(stateDir).getArtifact(artifactId)?.lease?.pid;
}

void test("detached daemon persists across MCP client close, deduplicates attaches, and stops cleanly", async (t) => {
  const ctx = await setupIsolatedDaemonEnv(t, "pair-daemon-persist-");
  const expectedFingerprint = computeHubFingerprint(
    getHubPackageVersion(),
    [],
    resolveEffectiveBuildHash(),
  );

  const first = await ctx.ensureDaemon({ expectedFingerprint });
  assert.equal(first.attached, true);
  assert.equal(first.restarted, false);
  assert.ok(first.pid && first.pid !== process.pid);

  const health = await probePairHealth(ctx.baseUrl);
  assert.equal(health?.ok, true);
  assert.equal(health?.pid, first.pid);
  assert.equal(health?.fingerprint, expectedFingerprint);

  const stateFile = readHubStateFile(ctx.stateDir);
  assert.ok(stateFile);
  assert.equal(stateFile.pid, first.pid);
  assert.equal(stateFile.port, ctx.port);
  assert.equal(stateFile.url, ctx.baseUrl);
  assert.equal(stateFile.fingerprint, expectedFingerprint);

  // Second attach reuses the same PID without restarting
  const second = await ctx.ensureDaemon({ expectedFingerprint });
  assert.equal(second.attached, true);
  assert.equal(second.restarted, false);
  assert.equal(second.pid, first.pid);

  // Closing an attached daemon-mode MCP client keeps the daemon and sqlite file intact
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

  assert.equal((await probePairHealth(ctx.baseUrl))?.pid, first.pid);

  // CLI status exits 0 while running and omits rpcToken from --json output
  const status = await ctx.runCli(["status", "--json"]);
  assert.equal(status.code, 0);
  assert.doesNotMatch(status.out, /"rpcToken"/);
  const parsedStatus = z
    .object({ running: z.literal(true), pid: z.number(), baseUrl: z.string() })
    .parse(JSON.parse(status.out));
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

  assert.equal(
    (await getDaemonStatus({ baseUrl: ctx.baseUrl, stateDir: ctx.stateDir }))
      .running,
    false,
  );
  assert.equal((await ctx.runCli(["status"])).code, 1);
});

void test("stale build-hash fingerprint triggers clean daemon auto-reload onto a new PID", async (t) => {
  const ctx = await setupIsolatedDaemonEnv(t, "pair-daemon-reload-");
  const version = getHubPackageVersion();
  const fpA = computeHubFingerprint(version, [], "aaa111");
  const fpB = computeHubFingerprint(version, [], "bbb222");

  const daemonA = await ctx.ensureDaemon({
    expectedFingerprint: fpA,
    env: { ...ctx.env, PAIR_BUILD_HASH_OVERRIDE: "aaa111" },
  });
  assert.equal(daemonA.restarted, false);
  assert.ok(daemonA.pid);
  const healthA = await probePairHealth(ctx.baseUrl);
  assert.equal(healthA?.buildHash, "aaa111");
  assert.equal(healthA?.fingerprint, fpA);

  const envB = { ...ctx.env, PAIR_BUILD_HASH_OVERRIDE: "bbb222" };
  const daemonB = await ctx.ensureDaemon({
    expectedFingerprint: fpB,
    env: envB,
  });
  assert.equal(daemonB.attached, true);
  assert.equal(daemonB.restarted, true);
  assert.ok(daemonB.pid && daemonB.pid !== daemonA.pid);

  const healthB = await probePairHealth(ctx.baseUrl);
  assert.equal(healthB?.pid, daemonB.pid);
  assert.equal(healthB?.buildHash, "bbb222");
  assert.equal(healthB?.fingerprint, fpB);

  const stateFileB = readHubStateFile(ctx.stateDir);
  assert.equal(stateFileB?.pid, daemonB.pid);
  assert.equal(stateFileB?.buildHash, "bbb222");

  // CLI restart replaces daemon B with a fresh daemon PID
  const restart = await ctx.runCli(["restart"], {
    env: envB,
    daemonEntrypoint: CLI_ENTRYPOINT,
  });
  assert.equal(restart.code, 0);
  const healthC = await probePairHealth(ctx.baseUrl);
  assert.ok(healthC);
  ctx.trackPid(healthC.pid);
  assert.notEqual(healthC.pid, daemonB.pid);
  assert.equal(healthC.fingerprint, fpB);
  assert.match(restart.out, new RegExp(`PID ${healthC.pid}`));
});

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
  assert.ok(stateBefore?.rpcToken && stateBefore.rpcToken.length >= 32);
  if (process.platform !== "win32") {
    assert.equal(
      statSync(path.join(ctx.stateDir, "hub.json")).mode & 0o777,
      0o600,
    );
  }
  assert.notEqual(stateBefore.pid, process.pid);

  const sse = await openSseProbe(`${ctx.baseUrl}/api/events`, t);

  const created = parseToolJson(
    await client.callTool({
      name: "create_artifact",
      arguments: {
        id: "rpc-doc",
        title: "RPC Doc",
        kind: "html",
        content: "<p>Rev 1 via daemon RPC</p>",
      },
    }),
  );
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
  assert.equal(readArtifactLeasePid(ctx.stateDir, "rpc-doc"), process.pid);

  const refRes = await client.callTool({
    name: "get_component_reference",
    arguments: { component: "Card" },
  });
  const refBlock = Array.isArray(refRes.content) ? refRes.content[0] : null;
  assert.ok(refBlock && refBlock.type === "text");
  assert.match(refBlock.text, /Card/);

  const resourceRes = await client.readResource({
    uri: COMPONENTS_RESOURCE_URI,
  });
  const resourceText = resourceRes.contents[0];
  assert.ok(resourceText && "text" in resourceText);
  assert.match(resourceText.text, /@\/ui/);

  // Restart daemon onto a new PID + rotated rpcToken while the SAME MCP client stays open
  sse.close();
  assert.equal(
    (await ctx.runCli(["restart"], { daemonEntrypoint: CLI_ENTRYPOINT })).code,
    0,
  );

  const stateAfter = readHubStateFile(ctx.stateDir);
  assert.ok(stateAfter?.rpcToken);
  ctx.trackPid(stateAfter.pid);
  assert.notEqual(stateAfter.pid, stateBefore.pid);
  assert.notEqual(stateAfter.rpcToken, stateBefore.rpcToken);
  assert.equal(readArtifactLeasePid(ctx.stateDir, "rpc-doc"), process.pid);

  const updated = parseToolJson(
    await client.callTool({
      name: "update_artifact",
      arguments: {
        id: "rpc-doc",
        content: "<p>Rev 2 after daemon reload</p>",
        summary: "Updated after daemon restart",
      },
    }),
  );
  assert.equal(updated.revision, 2);

  await client.close();
  await mcpCli.close();
  assert.equal((await probePairHealth(ctx.baseUrl))?.pid, stateAfter.pid);
  assert.equal(readArtifactLeasePid(ctx.stateDir, "rpc-doc"), undefined);
});

void test("POST /api/system/rpc rejects missing or invalid token, browser Origin headers, and hubs without RPC enabled", async (t) => {
  const ctx = await setupIsolatedDaemonEnv(t, "pair-daemon-rpc-sec-");
  await ctx.ensureDaemon({
    expectedFingerprint: computeHubFingerprint(
      getHubPackageVersion(),
      [],
      resolveEffectiveBuildHash(),
    ),
  });
  const token = readHubStateFile(ctx.stateDir)?.rpcToken;
  assert.ok(token);

  const payload = JSON.stringify({ method: "mcp/unknown", params: {} });
  const postRpc = (url: string, headers: Record<string, string>) =>
    fetch(`${url}/api/system/rpc`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: payload,
    });

  assert.equal((await postRpc(ctx.baseUrl, {})).status, 401);
  assert.equal(
    (await postRpc(ctx.baseUrl, { "x-pair-rpc-token": "wrong-token" })).status,
    401,
  );
  assert.equal(
    (
      await postRpc(ctx.baseUrl, {
        "x-pair-rpc-token": token,
        origin: "http://evil.example",
      })
    ).status,
    403,
  );
  assert.equal(
    (await postRpc(ctx.baseUrl, { "x-pair-rpc-token": token })).status,
    400,
  );

  // Plain server without RPC handler returns 404
  const plain = await startHub(t, { env: ctx.env });
  assert.equal(
    (await postRpc(plain.url, { "x-pair-rpc-token": token })).status,
    404,
  );
});

void test("broken entrypoint preflight leaves existing hub running and surfaces startup error", async (t) => {
  const ctx = await setupIsolatedDaemonEnv(t, "pair-daemon-preflight-");
  const version = getHubPackageVersion();
  const fpA = computeHubFingerprint(version, [], "aaa111");
  const fpB = computeHubFingerprint(version, [], "bbb222");

  const daemonA = await ctx.ensureDaemon({
    expectedFingerprint: fpA,
    env: { ...ctx.env, PAIR_BUILD_HASH_OVERRIDE: "aaa111" },
  });
  assert.ok(daemonA.pid);

  const brokenEntrypoint = path.join(ctx.rootDir, "broken-hub.mjs");
  writeFileSync(
    brokenEntrypoint,
    'console.error("SyntaxError: simulated broken build"); process.exit(1);\n',
    "utf8",
  );

  await assert.rejects(
    () =>
      ctx.ensureDaemon({
        expectedFingerprint: fpB,
        env: { ...ctx.env, PAIR_BUILD_HASH_OVERRIDE: "bbb222" },
        entrypoint: brokenEntrypoint,
      }),
    /existing hub left running.*SyntaxError: simulated broken build/s,
  );
  assert.equal((await probePairHealth(ctx.baseUrl))?.pid, daemonA.pid);

  const restart = await ctx.runCli(["restart"], {
    env: { ...ctx.env, PAIR_BUILD_HASH_OVERRIDE: "aaa111" },
    daemonEntrypoint: brokenEntrypoint,
  });
  assert.equal(restart.code, 1);
  assert.match(restart.err, /SyntaxError: simulated broken build/);
  assert.equal((await probePairHealth(ctx.baseUrl))?.pid, daemonA.pid);

  await stopDaemonHub({ baseUrl: ctx.baseUrl, stateDir: ctx.stateDir });
  await assert.rejects(
    () =>
      ctx.ensureDaemon({
        expectedFingerprint: fpB,
        env: { ...ctx.env, PAIR_BUILD_HASH_OVERRIDE: "bbb222" },
        entrypoint: brokenEntrypoint,
      }),
    /SyntaxError: simulated broken build.*hub\.log/s,
  );
});

void test("a restarted hub keeps an idle agent's session live, but not one whose process ID was reused", async (t) => {
  const ctx = await setupIsolatedDaemonEnv(t, "pair-daemon-idle-");
  const expiredAt = new Date(Date.now() - 60_000).toISOString();
  const store = new PairStore(ctx.stateDir);
  const claimedAt = {
    "idle-agent": new Date(),
    "reused-pid": new Date("2020-01-01T00:00:00Z"),
  };
  for (const [id, startedAt] of Object.entries(claimedAt)) {
    store.createCollection({
      id,
      title: id,
      lease: {
        holderId: "claude-code:idle",
        cli: "claude-code",
        pid: process.pid,
        startedAt: startedAt.toISOString(),
        expiresAt: expiredAt,
      },
    });
  }

  await ctx.ensureDaemon({
    expectedFingerprint: computeHubFingerprint(
      getHubPackageVersion(),
      [],
      resolveEffectiveBuildHash(),
    ),
  });

  const leaseExpiry = (id: string): string | undefined =>
    new PairStore(ctx.stateDir).getCollection(id)?.lease?.expiresAt;
  assert.ok(Date.parse(leaseExpiry("idle-agent") ?? "") > Date.now());
  assert.equal(leaseExpiry("reused-pid"), expiredAt);
});

void test("thin MCP proxy reuses running loopback hub URL even when caller env sets a non-loopback PAIR_HUB_HOST", async (t) => {
  const ctx = await setupIsolatedDaemonEnv(t, "pair-daemon-nonloopback-host-");
  await ctx.ensureDaemon({
    expectedFingerprint: computeHubFingerprint(
      getHubPackageVersion(),
      [],
      resolveEffectiveBuildHash(),
    ),
  });

  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const mcpCli = await startPairMcpCli({
    stateDir: ctx.stateDir,
    configDir: ctx.configDir,
    env: { ...ctx.env, PAIR_HUB_HOST: "198.51.100.10" },
    daemon: true,
    daemonEntrypoint: CLI_ENTRYPOINT,
    transport: serverTransport,
    loadSettingsPlugins: false,
  });
  const client = new Client({ name: "nonloopback-client", version: "1.0.0" });
  await client.connect(clientTransport);
  t.after(async () => {
    await client.close();
    await mcpCli.close();
  });

  assert.equal(mcpCli.baseUrl, ctx.baseUrl);
  const res = await client.callTool({ name: "list_artifacts", arguments: {} });
  assert.equal(res.isError, undefined);
});
