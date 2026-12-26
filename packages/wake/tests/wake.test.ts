import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import test from "node:test";
import { createTempDir } from "../../../tests/helpers/hub.ts";
import {
  checkCodexRules,
  detectCurrentAgent,
  findAgent,
  installCodexRules,
  listAgents,
  listenSocket,
  registerAgent,
  sendMessageToAgent,
  spawnAgent,
  wakeAgent,
} from "../src/index.ts";
import type { AgentIdentity, ProcessRunOptions } from "../src/index.ts";

void test("registry registers, lists, finds by id/name/prefix, and prunes dead PIDs", async (t) => {
  const stateDir = createTempDir(t, "pair-wake-reg-");
  const workDir = path.join(stateDir, "workspace");
  await fs.mkdir(workDir, { recursive: true });

  const liveAlpha = await registerAgent({
    stateDir,
    name: "alpha-agent",
    directory: workDir,
    pid: process.pid,
    identity: { cli: "pi", id: "sess-aaa111", socket: "/tmp/a.sock" },
  });
  const liveBeta = await registerAgent({
    stateDir,
    name: "beta-agent",
    directory: workDir,
    pid: process.pid,
    identity: { cli: "codex", id: "sess-bbb222", threadId: "sess-bbb222" },
  });
  const exited = spawnSync(process.execPath, ["-e", ""]);
  assert.ok(exited.pid && exited.pid > 0);
  await registerAgent({
    stateDir,
    name: "stale-agent",
    directory: workDir,
    pid: exited.pid,
    isPidAlive: () => true,
    identity: { cli: "generic", id: "sess-dead00", socket: "/tmp/dead.sock" },
  });

  const listed = await listAgents({ stateDir });
  assert.deepEqual(listed.map((e) => e.name).toSorted(), [
    "alpha-agent",
    "beta-agent",
  ]);
  assert.equal((await fs.readdir(path.join(stateDir, "agents"))).length, 2);

  assert.equal(
    (await findAgent(liveAlpha.id, { stateDir }))?.name,
    "alpha-agent",
  );
  assert.equal((await findAgent("beta-agent", { stateDir }))?.id, liveBeta.id);
  assert.equal(
    (await findAgent("pi:sess-aaa", { stateDir }))?.id,
    liveAlpha.id,
  );
  assert.equal((await findAgent("sess-bbb", { stateDir }))?.id, liveBeta.id);
  await assert.rejects(
    () => findAgent("sess-", { stateDir }),
    /Ambiguous agent reference/,
  );
});

void test("detectCurrentAgent recognizes all supported CLI environment signatures", () => {
  assert.equal(detectCurrentAgent({}), null);
  const cases: readonly [NodeJS.ProcessEnv, string, string][] = [
    [
      {
        CLAUDE_CODE_MESSAGING_SOCKET: "/tmp/claude.sock",
        CLAUDE_CODE_MESSAGING_TOKEN: "secret-token",
        CLAUDE_CODE_SESSION_ID: "claude-sess-1",
      },
      "claude-code",
      "claude-sess-1",
    ],
    [
      { CODEX_THREAD_ID: "thread-42", CODEX_HOME: "/tmp/codex-home" },
      "codex",
      "thread-42",
    ],
    [
      {
        ANTIGRAVITY_CONVERSATION_ID: "conv-7",
        ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:12345",
        ANTIGRAVITY_CSRF_TOKEN: "csrf-xyz",
        ANTIGRAVITY_AGENTAPI_EXE: "/usr/local/bin/agy",
      },
      "antigravity",
      "conv-7",
    ],
    [
      {
        PAIR_OPENCODE_SOCKET: "/tmp/opencode.sock",
        OPENCODE_SESSION_ID: "oc-9",
      },
      "opencode",
      "oc-9",
    ],
    [{ PAIR_PI_SOCKET: "/tmp/pi.sock", PAIR_PI_SESSION: "pi-3" }, "pi", "pi-3"],
    [
      {
        COPILOT_WAKE_SOCKET: "/tmp/copilot.sock",
        COPILOT_AGENT_SESSION_ID: "cop-5",
      },
      "copilot",
      "cop-5",
    ],
    [
      { PAIR_WAKE_SOCKET: "/tmp/generic.sock", PAIR_AGENT_ID: "gen-1" },
      "generic",
      "gen-1",
    ],
  ];
  for (const [env, expectedCli, expectedId] of cases) {
    const detected = detectCurrentAgent(env);
    assert.ok(detected, `Expected detection for ${expectedCli}`);
    assert.equal(detected.cli, expectedCli);
    assert.equal(detected.id, expectedId);
  }
});

void test("wakeAgent logs to hub.log when PAIR_WAKE=off without touching sockets", async (t) => {
  const stateDir = createTempDir(t, "pair-wake-off-");
  const target = {
    cli: "pi",
    id: "pi-session-off",
    socket: path.join(stateDir, "nonexistent.sock"),
  } satisfies AgentIdentity;

  const result = await wakeAgent(target, "Review round 2 feedback", {
    stateDir,
    env: { PAIR_WAKE: "off" },
  });
  assert.equal(result.ok, true);
  assert.equal(result.mode, "logged");
  assert.match(result.line ?? "", /Review round 2 feedback/);
  assert.match(
    await fs.readFile(path.join(stateDir, "hub", "hub.log"), "utf8"),
    /Review round 2 feedback/,
  );
});

void test("wakeAgent delivers over a real temp Unix domain socket listener", async (t) => {
  const sockDir = createTempDir(t, "pw-sk-");
  const received: unknown[] = [];
  const listener = await listenSocket(
    (payload) => {
      received.push(payload);
      return { accepted: true };
    },
    { dir: sockDir },
  );
  t.after(() => listener.close());

  const piResult = await wakeAgent(
    { cli: "pi", id: "pi-live", socket: listener.socketPath },
    "Hello over Unix socket",
    { wakeMode: "live" },
  );
  assert.equal(piResult.ok, true);
  assert.equal(piResult.mode, "delivered");
  assert.equal(piResult.via, "steer");
  assert.deepEqual(received, [{ text: "Hello over Unix socket" }]);
});

void test("wakeAgent delivers Claude Code inbox protocol over temp Unix socket and Antigravity via injected runner", async (t) => {
  const dir = createTempDir(t, "pw-cc-");
  const claudeSocketPath =
    process.platform === "win32"
      ? `\\\\.\\pipe\\pair-wake-claude-${path.basename(dir)}`
      : path.join(dir, "cc.sock");
  const rawChunks: string[] = [];

  let resolveEnded: (() => void) | undefined;
  const ended = new Promise<void>((resolve) => {
    resolveEnded = resolve;
  });
  const server = net.createServer((socket) => {
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => rawChunks.push(chunk));
    socket.on("end", () => resolveEnded?.());
  });
  await new Promise<void>((resolve) =>
    server.listen(claudeSocketPath, resolve),
  );
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const claudeRes = await wakeAgent(
    {
      cli: "claude-code",
      id: "cc-1",
      socket: claudeSocketPath,
      token: "tok-123",
    },
    "Please review",
    { wakeMode: "live" },
  );
  await ended;
  assert.equal(claudeRes.ok, true);
  assert.equal(claudeRes.via, "inbox");
  const lines = rawChunks.join("").trim().split("\n");
  assert.equal(lines.length, 2);
  assert.deepEqual(JSON.parse(lines[0] ?? "{}"), {
    type: "auth",
    token: "tok-123",
  });
  assert.deepEqual(JSON.parse(lines[1] ?? "{}"), {
    type: "user",
    message: { role: "user", content: "Please review" },
  });

  const calls: {
    readonly command: string;
    readonly args: readonly string[];
    readonly env?: NodeJS.ProcessEnv;
  }[] = [];
  const agyRes = await wakeAgent(
    {
      cli: "antigravity",
      id: "conv-99",
      conversationId: "conv-99",
      address: "127.0.0.1:4444",
      token: "csrf-abc",
      agentapi: "/fake/agy",
    },
    "New comment on page 1",
    {
      wakeMode: "live",
      runProcess: (command, args, opts?: ProcessRunOptions) => {
        calls.push({ command, args, env: opts?.env });
        return Promise.resolve({ stdout: "", stderr: "" });
      },
    },
  );
  assert.equal(agyRes.ok, true);
  assert.equal(agyRes.via, "send-message");
  assert.equal(calls[0]?.command, "/fake/agy");
  assert.deepEqual(calls[0]?.args, [
    "agentapi",
    "send-message",
    "conv-99",
    "New comment on page 1",
  ]);
  assert.equal(calls[0]?.env?.ANTIGRAVITY_LS_ADDRESS, "127.0.0.1:4444");
  assert.equal(calls[0]?.env?.ANTIGRAVITY_CSRF_TOKEN, "csrf-abc");
});

void test("sendMessageToAgent routes via registry to a live temp socket listener", async (t) => {
  const stateDir = createTempDir(t, "pw-msg-");
  const received: unknown[] = [];
  const listener = await listenSocket((payload) => received.push(payload), {
    dir: stateDir,
  });
  t.after(() => listener.close());

  await registerAgent({
    stateDir,
    name: "worker-one",
    directory: stateDir,
    pid: process.pid,
    identity: {
      cli: "opencode",
      id: "oc-worker-1",
      sessionId: "oc-worker-1",
      socket: listener.socketPath,
    },
  });

  const sent = await sendMessageToAgent({
    to: "worker-one",
    text: "Ship the migration",
    from: "coordinator",
    stateDir,
    wakeMode: "live",
  });
  assert.equal(sent.wake.ok, true);
  assert.equal(sent.wake.mode, "delivered");
  assert.equal(sent.agent.name, "worker-one");
  assert.equal(received.length, 1);

  const ackRes = await sendMessageToAgent({
    to: "worker-one/sub-a",
    ack: true,
    from: "coordinator",
    stateDir,
    wakeMode: "live",
  });
  assert.equal(ackRes.wake.ok, true);
  assert.equal(ackRes.subagent, "sub-a");
  assert.equal(received.length, 2);

  await assert.rejects(
    () => sendMessageToAgent({ to: "missing-agent", text: "Hello?", stateDir }),
    /No running agent matches/,
  );
});

void test("spawnAgent invokes injectable process runner and picks up registered agent", async (t) => {
  const stateDir = createTempDir(t, "pair-wake-spawn-");
  const calls: { readonly cmd: string; readonly args: readonly string[] }[] =
    [];

  const result = await spawnAgent({
    cli: "claude",
    name: "feature-bot",
    prompt: "Implement tests",
    dir: stateDir,
    args: ["--model", "sonnet"],
    launchScript: "/fake/launch",
    stateDir,
    runProcess: async (cmd, args) => {
      calls.push({ cmd, args });
      await registerAgent({
        stateDir,
        name: "feature-bot",
        directory: stateDir,
        pid: process.pid,
        identity: { cli: "claude-code", id: "cc-spawned", socket: "/tmp/s" },
      });
      return { stdout: "", stderr: "" };
    },
  });

  assert.equal(result.cli, "claude-code");
  assert.equal(result.agent?.name, "feature-bot");
  assert.equal(calls.length, 1);
  if (process.platform === "win32") {
    assert.equal(calls[0]?.cmd, "powershell.exe");
    assert.ok(calls[0]?.args.includes("/fake/launch"));
    assert.ok(calls[0]?.args.includes(stateDir));
    assert.ok(calls[0]?.args.includes("claude"));
  } else {
    assert.equal(calls[0]?.cmd, "/fake/launch");
    assert.equal(calls[0]?.args[0], stateDir);
    assert.equal(calls[0]?.args[1], "claude");
  }
  assert.ok(result.command.includes("--name"));
  assert.ok(result.command.includes("feature-bot"));
});

void test("installCodexRules creates, keeps idempotent, and updates rules in temp codexHome", async (t) => {
  const codexHome = createTempDir(t, "pair-wake-codex-");

  const before = await checkCodexRules({ codexHome });
  assert.equal(before.exists, false);
  assert.equal(before.upToDate, false);

  const created = await installCodexRules({ codexHome });
  assert.equal(created.status, "created");
  assert.equal(created.rulesPath, path.join(codexHome, "rules", "pair.rules"));
  assert.match(created.content, /prefix_rule\(pattern=\["pair"\]/);
  assert.equal((await installCodexRules({ codexHome })).status, "unchanged");

  await fs.writeFile(created.rulesPath, "# outdated rule\n", "utf8");
  const afterStale = await checkCodexRules({ codexHome });
  assert.equal(afterStale.exists, true);
  assert.equal(afterStale.upToDate, false);

  assert.equal((await installCodexRules({ codexHome })).status, "updated");
  const finalCheck = await checkCodexRules({ codexHome });
  assert.equal(finalCheck.exists, true);
  assert.equal(finalCheck.upToDate, true);
});

void test("registerAgent prefers PAIR_AGENT_PID or process.ppid and auto-detects git branch", async (t) => {
  const stateDir = createTempDir(t, "pair-wake-pid-");
  const repoDir = createTempDir(t, "pair-wake-repo-");
  const cleanEnv: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.startsWith("GIT_")) cleanEnv[key] = value;
  }

  const init = spawnSync("git", ["init", "-b", "feat/wake-branch"], {
    cwd: repoDir,
    env: cleanEnv,
    encoding: "utf8",
  });
  assert.equal(init.status, 0);
  const topLevel = spawnSync("git", ["rev-parse", "--show-toplevel"], {
    cwd: repoDir,
    env: cleanEnv,
    encoding: "utf8",
  });
  assert.equal(
    await fs.realpath(topLevel.stdout.trim()),
    await fs.realpath(repoDir),
  );

  const fromEnvPid = await registerAgent({
    stateDir,
    directory: repoDir,
    env: { ...cleanEnv, PAIR_AGENT_PID: String(process.pid) },
    identity: { cli: "codex", id: "env-pid-agent", threadId: "env-pid-agent" },
  });
  assert.equal(fromEnvPid.pid, process.pid);
  assert.equal(fromEnvPid.branch, "feat/wake-branch");

  const fromNullBranch = await registerAgent({
    stateDir,
    directory: repoDir,
    branch: null,
    env: { PAIR_AGENT_PID: String(process.pid) },
    identity: {
      cli: "codex",
      id: "null-branch-agent",
      threadId: "null-branch-agent",
    },
  });
  assert.equal(fromNullBranch.pid, process.pid);
  assert.equal(fromNullBranch.branch, "feat/wake-branch");

  const fromPpid = await registerAgent({
    stateDir,
    directory: stateDir,
    env: cleanEnv,
    isPidAlive: () => true,
    identity: { cli: "pi", id: "ppid-agent", socket: "/tmp/ppid.sock" },
  });
  assert.equal(fromPpid.pid, process.ppid > 0 ? process.ppid : process.pid);
  assert.equal(fromPpid.branch, null);

  const fromSocketPid = await registerAgent({
    stateDir,
    directory: stateDir,
    env: cleanEnv,
    isPidAlive: (pid) => pid === 424242,
    identity: {
      cli: "claude-code",
      id: "sock-pid-agent",
      socket: "/tmp/cc-socks/424242.sock",
    },
  });
  assert.equal(fromSocketPid.pid, 424242);

  const agentsDir = path.join(stateDir, "agents");
  await fs.writeFile(
    path.join(agentsDir, "claude-code-legacy-1.json"),
    JSON.stringify({
      id: "claude-code:legacy-1",
      name: "legacy-claude",
      cli: "claude-code",
      directory: repoDir,
      branch: null,
      pid: process.pid,
      target: {
        harness: "claude-code",
        socket: "/tmp/cc-socks/999.sock",
        token: "legacy-tok",
        session: "legacy-1",
      },
      registeredAt: new Date().toISOString(),
    }),
    "utf8",
  );
  const legacyFound = await findAgent("claude-code:legacy-1", {
    stateDir,
    isPidAlive: (pid) => pid === process.pid || pid === 424242,
  });
  assert.equal(legacyFound?.name, "legacy-claude");
  assert.equal(legacyFound?.identity.socket, "/tmp/cc-socks/999.sock");
  assert.equal(legacyFound?.identity.token, "legacy-tok");
  assert.equal(legacyFound?.identity.sessionId, "legacy-1");
});

void test("parseAgentFile normalizes legacy Antigravity conversation and wakes without explicit conversationId", async (t) => {
  const stateDir = createTempDir(t, "pair-wake-legacy-agy-");
  const agentsDir = path.join(stateDir, "agents");
  await fs.mkdir(agentsDir, { recursive: true });
  await fs.writeFile(
    path.join(agentsDir, "antigravity-legacy-1.json"),
    JSON.stringify({
      id: "antigravity:conv-legacy-1",
      name: "legacy-agy",
      cli: "antigravity",
      directory: stateDir,
      branch: null,
      pid: process.pid,
      target: {
        harness: "antigravity",
        conversation: "conv-legacy-1",
        address: "localhost:53389",
        token: "agy-tok",
        agentapi: "/usr/local/bin/agy",
      },
      registeredAt: new Date().toISOString(),
    }),
    "utf8",
  );
  const legacyAgy = await findAgent("antigravity:conv-legacy-1", {
    stateDir,
    isPidAlive: (pid) => pid === process.pid,
  });
  assert.equal(legacyAgy?.identity.conversationId, "conv-legacy-1");
  assert.equal(legacyAgy?.identity.address, "localhost:53389");
  assert.equal(legacyAgy?.identity.agentapi, "/usr/local/bin/agy");

  const calls: string[][] = [];
  const res = await wakeAgent(
    {
      cli: "antigravity",
      id: "conv-fallback-2",
      address: "localhost:53389",
      token: "agy-tok",
      agentapi: "/usr/local/bin/agy",
    },
    "ping",
    {
      env: { ...process.env, PAIR_WAKE: undefined },
      runProcess: async (cmd, args) => {
        calls.push([cmd, ...args]);
        return { stdout: "", stderr: "" };
      },
    },
  );
  assert.equal(res.ok, true);
  assert.deepEqual(calls, [
    [
      "/usr/local/bin/agy",
      "agentapi",
      "send-message",
      "conv-fallback-2",
      "ping",
    ],
  ]);
});

async function writeProviderFixture(
  dir: string,
  name: string,
  body: string,
): Promise<string> {
  const scriptPath = path.join(dir, name);
  await fs.writeFile(scriptPath, `#!${process.execPath}\n${body}\n`, {
    encoding: "utf8",
    mode: 0o755,
  });
  await fs.chmod(scriptPath, 0o755);
  return scriptPath;
}

async function writeWakeProviderConfig(
  xdgConfigHome: string,
  provider: readonly string[],
): Promise<void> {
  const pairConfigDir = path.join(xdgConfigHome, "pair");
  await fs.mkdir(pairConfigDir, { recursive: true });
  await fs.writeFile(
    path.join(pairConfigDir, "config.json"),
    JSON.stringify({ wake: { provider } }, null, 2),
    "utf8",
  );
}

void test("wake provider delegates all 5 verbs over protocol v1 JSON stdin/stdout", async (t) => {
  const root = createTempDir(t, "pair-wake-provider-all-");
  const stateDir = path.join(root, "state");
  const xdgConfigHome = path.join(root, "xdg-config");
  const logFile = path.join(root, "calls.ndjson");

  const providerScript = await writeProviderFixture(
    root,
    "provider.mjs",
    `
import fs from "node:fs";
const verb = process.argv[2];
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const req = JSON.parse(Buffer.concat(chunks).toString("utf8"));
fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({
  verb,
  envProtocol: process.env.PAIR_PROTOCOL_VERSION,
  req,
}) + "\\n");

const sampleAgent = {
  id: "codex:prov-1",
  name: "prov-worker",
  cli: "codex",
  directory: req.directory || ${JSON.stringify(root)},
  branch: "main",
  pid: process.pid,
  identity: { cli: "codex", id: "prov-1", threadId: "prov-1" },
  registeredAt: "2026-12-12T00:00:00.000Z",
};
const responses = {
  list: { agents: [sampleAgent] },
  register: { agent: { ...sampleAgent, name: req.name || "prov-worker" } },
  wake: { ok: true, mode: "delivered", via: "custom-provider", line: req.message },
  message: { agent: sampleAgent, wake: { ok: true, mode: "delivered", cli: "codex", via: "custom-provider" } },
  spawn: { cli: "codex", command: ["codex", "--custom"], directory: req.directory, agent: sampleAgent },
};
if (!(verb in responses)) process.exit(64);
process.stdout.write(JSON.stringify(responses[verb]));
`,
  );

  await writeWakeProviderConfig(xdgConfigHome, [
    process.execPath,
    providerScript,
  ]);
  const env: NodeJS.ProcessEnv = {
    XDG_CONFIG_HOME: xdgConfigHome,
    XDG_STATE_HOME: stateDir,
  };

  assert.equal((await listAgents({ stateDir, env }))[0]?.name, "prov-worker");

  const registered = await registerAgent({
    stateDir,
    env,
    name: "custom-name",
    directory: root,
    pid: process.pid,
    identity: { cli: "codex", id: "prov-1", threadId: "prov-1" },
  });
  assert.equal(registered.name, "custom-name");

  const wakeRes = await wakeAgent(
    { cli: "codex", id: "prov-1", threadId: "prov-1" },
    "Hello provider wake",
    { stateDir, env, wakeMode: "live" },
  );
  assert.equal(wakeRes.ok, true);
  assert.equal(wakeRes.mode, "delivered");
  assert.equal(wakeRes.via, "custom-provider");
  assert.equal(wakeRes.line, "Hello provider wake");

  const msgRes = await sendMessageToAgent({
    to: "prov-worker/sub-1",
    text: "Run tests",
    from: "lead",
    stateDir,
    env,
    wakeMode: "live",
  });
  assert.equal(msgRes.agent.name, "prov-worker");
  assert.equal(msgRes.subagent, "sub-1");
  assert.equal(msgRes.wake.mode, "delivered");
  assert.equal(msgRes.wake.via, "custom-provider");

  const spawnRes = await spawnAgent({
    cli: "codex",
    name: "prov-worker",
    prompt: "Build feature",
    dir: root,
    stateDir,
    env,
  });
  assert.equal(spawnRes.cli, "codex");
  assert.deepEqual(spawnRes.command, ["codex", "--custom"]);
  assert.equal(spawnRes.agent?.id, "codex:prov-1");

  const loggedCalls = (await fs.readFile(logFile, "utf8"))
    .trim()
    .split("\n")
    .map((line): unknown => JSON.parse(line));
  assert.equal(loggedCalls.length, 5);
  for (const call of loggedCalls) {
    assert.ok(typeof call === "object" && call !== null);
    assert.equal(Reflect.get(call, "envProtocol"), "1");
    const req: unknown = Reflect.get(call, "req");
    assert.ok(typeof req === "object" && req !== null);
    assert.equal(Reflect.get(req, "protocolVersion"), 1);
  }
});

void test("wake provider falls back cleanly on exit code 64 and { unsupported: true }", async (t) => {
  const root = createTempDir(t, "pw-fb-");
  const stateDir = path.join(root, "state");
  const xdgConfigHome = path.join(root, "xdg-config");

  const providerScript = await writeProviderFixture(
    root,
    "partial-provider.mjs",
    `if (process.argv[2] === "list" || process.argv[2] === "wake") process.exit(64);
process.stdout.write(JSON.stringify({ unsupported: true }));`,
  );
  await writeWakeProviderConfig(xdgConfigHome, [
    process.execPath,
    providerScript,
  ]);
  const env: NodeJS.ProcessEnv = {
    XDG_CONFIG_HOME: xdgConfigHome,
    XDG_STATE_HOME: stateDir,
  };

  const received: unknown[] = [];
  const listener = await listenSocket(
    (payload) => {
      received.push(payload);
      return { accepted: true };
    },
    { dir: root },
  );
  t.after(() => listener.close());

  const reg = await registerAgent({
    stateDir,
    env,
    name: "fallback-bot",
    directory: root,
    pid: process.pid,
    identity: { cli: "pi", id: "pi-fb", socket: listener.socketPath },
  });
  assert.equal(reg.name, "fallback-bot");
  assert.equal((await listAgents({ stateDir, env }))[0]?.name, "fallback-bot");

  const msgRes = await sendMessageToAgent({
    to: "fallback-bot",
    text: "Delivered via built-in fallback",
    stateDir,
    env,
    wakeMode: "live",
  });
  assert.equal(msgRes.wake.ok, true);
  assert.equal(msgRes.wake.mode, "delivered");
  assert.equal(received.length, 1);
});

void test("PAIR_WAKE=off blocks provider invocation on wakeAgent and sendMessageToAgent", async (t) => {
  const root = createTempDir(t, "pair-wake-provider-off-");
  const stateDir = path.join(root, "state");
  const xdgConfigHome = path.join(root, "xdg-config");
  const markerPath = path.join(root, "provider-was-called.txt");

  const providerScript = await writeProviderFixture(
    root,
    "spy-provider.mjs",
    `import fs from "node:fs";
fs.appendFileSync(${JSON.stringify(markerPath)}, process.argv[2] + "\\n");
process.stdout.write(JSON.stringify({ ok: true, mode: "delivered", via: "spy" }));`,
  );
  await writeWakeProviderConfig(xdgConfigHome, [
    process.execPath,
    providerScript,
  ]);

  await registerAgent({
    stateDir,
    provider: null,
    name: "quiet-agent",
    directory: root,
    pid: process.pid,
    identity: {
      cli: "pi",
      id: "pi-quiet",
      socket: path.join(root, "missing.sock"),
    },
  });

  const offEnv: NodeJS.ProcessEnv = {
    XDG_CONFIG_HOME: xdgConfigHome,
    XDG_STATE_HOME: stateDir,
    PAIR_WAKE: "off",
  };
  const wakeRes = await wakeAgent(
    { cli: "pi", id: "pi-quiet", socket: path.join(root, "missing.sock") },
    "Should log locally",
    { stateDir, env: offEnv },
  );
  assert.equal(wakeRes.ok, true);
  assert.equal(wakeRes.mode, "logged");

  const msgRes = await sendMessageToAgent({
    to: "quiet-agent",
    text: "Message under PAIR_WAKE=off",
    stateDir,
    env: offEnv,
  });
  assert.equal(msgRes.wake.ok, true);
  assert.equal(msgRes.wake.mode, "logged");
  await assert.rejects(() => fs.stat(markerPath), /ENOENT/);
});

void test("wake provider returns structured failure on non-zero exit or malformed JSON", async (t) => {
  const root = createTempDir(t, "pair-wake-provider-err-");
  const stateDir = path.join(root, "state");

  const badJsonScript = await writeProviderFixture(
    root,
    "bad-json.mjs",
    `process.stdout.write("{not valid json");`,
  );
  const crashScript = await writeProviderFixture(
    root,
    "crash.mjs",
    `process.stderr.write("provider crashed loudly"); process.exit(2);`,
  );

  const badWake = await wakeAgent(
    { cli: "pi", id: "pi-1", socket: "/tmp/unused.sock" },
    "Hi",
    { stateDir, wakeMode: "live", provider: [process.execPath, badJsonScript] },
  );
  assert.equal(badWake.ok, false);
  assert.equal(badWake.mode, "failed");
  assert.match(badWake.reason ?? "", /malformed JSON/i);

  const crashWake = await wakeAgent(
    { cli: "pi", id: "pi-1", socket: "/tmp/unused.sock" },
    "Hi",
    { stateDir, wakeMode: "live", provider: [process.execPath, crashScript] },
  );
  assert.equal(crashWake.ok, false);
  assert.equal(crashWake.mode, "failed");
  assert.match(crashWake.reason ?? "", /provider crashed loudly/);

  await assert.rejects(
    () => listAgents({ stateDir, provider: [process.execPath, crashScript] }),
    /provider crashed loudly/,
  );
  await assert.rejects(
    () =>
      sendMessageToAgent({
        to: "any-agent",
        text: "Hello",
        stateDir,
        wakeMode: "live",
        provider: [process.execPath, badJsonScript],
      }),
    /malformed JSON/i,
  );
});
