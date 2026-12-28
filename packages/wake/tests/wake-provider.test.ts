import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { createTempDir } from "../../../tests/helpers/hub.ts";
import {
  listAgents,
  listenSocket,
  registerAgent,
  sendMessageToAgent,
  spawnAgent,
  wakeAgent,
} from "../src/index.ts";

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
