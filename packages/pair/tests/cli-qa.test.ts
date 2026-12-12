import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { createPairServer } from "@ryansaxe/pair-server";
import type { PairServerHandle } from "@ryansaxe/pair-server";
import { z } from "zod";
import {
  PairSessionStore,
  createPairPlugin,
  runPairCli,
} from "../src/index.ts";
import type { PairPluginHandle } from "../src/index.ts";

interface PairTestHarness {
  readonly rootDir: string;
  readonly sessions: PairSessionStore;
  readonly plugin: PairPluginHandle;
  readonly server: PairServerHandle;
  readonly url: string;
  readonly port: number;
}

async function startPairHarness(t: TestContext): Promise<PairTestHarness> {
  const rootDir = mkdtempSync(path.join(os.tmpdir(), "pair-cli-qa-harness-"));
  const stateDir = path.join(rootDir, "state");
  const configDir = path.join(rootDir, "config");
  const sessions = new PairSessionStore({ stateDir });
  const plugin = createPairPlugin({ sessions, configDir });
  const server = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir,
    configDir,
    heartbeatMs: 0,
    overlayBundle: "window.__pairOverlayLoaded = true;",
    plugins: [plugin],
  });
  plugin.attachServer(server);
  const bound = await server.listen();

  t.after(async () => {
    await server.close();
    rmSync(rootDir, { recursive: true, force: true });
  });

  return {
    rootDir,
    sessions,
    plugin,
    server,
    url: bound.url,
    port: bound.port,
  };
}

function createMemoryCliIo(options: {
  readonly env: NodeJS.ProcessEnv;
  readonly cwd?: string;
}): {
  readonly stdout: string[];
  readonly stderr: string[];
  readonly io: {
    stdout: (line: string) => void;
    stderr: (line: string) => void;
    env: NodeJS.ProcessEnv;
    cwd?: string;
    isPidAlive: () => boolean;
  };
} {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    stdout,
    stderr,
    io: {
      stdout: (line) => stdout.push(line),
      stderr: (line) => stderr.push(line),
      env: options.env,
      cwd: options.cwd,
      isPidAlive: () => true,
    },
  };
}

void test("CLI QA fixes: register PID/branch, unknown flags, and standalone hub plugin check", async (t) => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), "pair-cli-qa-"));
  t.after(() => rmSync(tempRoot, { recursive: true, force: true }));

  const repoDir = path.join(tempRoot, "repo");
  const cleanGitEnv: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!k.startsWith("GIT_")) cleanGitEnv[k] = v;
  }
  execFileSync("git", ["init", "-b", "feat/qa-branch", repoDir], {
    env: cleanGitEnv,
    stdio: "ignore",
  });
  const topLevel = execFileSync(
    "git",
    ["-C", repoDir, "rev-parse", "--show-toplevel"],
    { env: cleanGitEnv, encoding: "utf8" },
  ).trim();
  assert.equal(path.basename(topLevel), "repo");

  const baseEnv: NodeJS.ProcessEnv = {
    ...cleanGitEnv,
    XDG_STATE_HOME: path.join(tempRoot, "xdg-state"),
    XDG_CONFIG_HOME: path.join(tempRoot, "xdg-config"),
    PAIR_AGENT_PID: "39123",
    PAIR_WAKE: "off",
  };

  const regRun = createMemoryCliIo({ env: baseEnv, cwd: repoDir });
  assert.equal(
    await runPairCli(["register", "--name", "qa-agent"], regRun.io),
    0,
  );

  const regExplicit = createMemoryCliIo({ env: baseEnv, cwd: repoDir });
  assert.equal(
    await runPairCli(
      [
        "register",
        "--name",
        "qa-explicit",
        "--id",
        "custom-id",
        "--pid",
        "42424",
      ],
      regExplicit.io,
    ),
    0,
  );

  const agentsRun = createMemoryCliIo({ env: baseEnv, cwd: repoDir });
  assert.equal(await runPairCli(["agents", "--json"], agentsRun.io), 0);
  const agents = z
    .array(
      z.object({
        name: z.string(),
        pid: z.number(),
        branch: z.string().nullable(),
      }),
    )
    .parse(JSON.parse(agentsRun.stdout.join("\n")));
  const qaAgent = agents.find((a) => a.name === "qa-agent");
  assert.equal(qaAgent?.pid, 39123);
  assert.notEqual(qaAgent?.pid, process.pid);
  assert.equal(qaAgent?.branch, "feat/qa-branch");
  const explicitAgent = agents.find((a) => a.name === "qa-explicit");
  assert.equal(explicitAgent?.pid, 42424);

  const hookRun = createMemoryCliIo({ env: baseEnv, cwd: repoDir });
  assert.equal(
    await runPairCli(["register", "--hook", "--name", "qa-hook"], {
      ...hookRun.io,
      stdinText: JSON.stringify({ session_id: "hook-sess-1", cwd: repoDir }),
    }),
    0,
  );
  assert.equal(hookRun.stdout.length, 0);
  const hookAgents = createMemoryCliIo({ env: baseEnv, cwd: repoDir });
  assert.equal(await runPairCli(["agents", "--json"], hookAgents.io), 0);
  assert.ok(hookAgents.stdout.join("\n").includes("hook-sess-1"));

  const failingHook = createMemoryCliIo({ env: baseEnv, cwd: repoDir });
  assert.equal(
    await runPairCli(["register", "--hook", "--pid", "not-a-pid"], {
      ...failingHook.io,
      stdinText: "{bad json",
    }),
    0,
  );

  const bogusRun = createMemoryCliIo({ env: baseEnv });
  assert.equal(
    await runPairCli(["start", "--title", "Bad", "--bogus-flag"], bogusRun.io),
    1,
  );
  assert.equal(
    bogusRun.stderr.join("\n"),
    'Unknown flag "--bogus-flag" for "pair start". Run "pair start --help".',
  );

  const standaloneDir = path.join(tempRoot, "standalone");
  const standaloneServer = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir: path.join(standaloneDir, "state"),
    configDir: path.join(standaloneDir, "config"),
    heartbeatMs: 0,
  });
  try {
    const standaloneBound = await standaloneServer.listen();
    const standaloneEnv: NodeJS.ProcessEnv = {
      ...baseEnv,
      PAIR_HUB_HOST: "127.0.0.1",
      PAIR_HUB_PORT: String(standaloneBound.port),
    };
    const standaloneStart = createMemoryCliIo({ env: standaloneEnv });
    assert.equal(
      await runPairCli(["start", "--title", "No plugin"], standaloneStart.io),
      1,
    );
    assert.match(
      standaloneStart.stderr.join("\n"),
      /standalone artifact hub is running.*without the pair session plugin/,
    );
  } finally {
    await standaloneServer.close();
  }
});

void test("CLI QA fixes: read checks existence, preserves full JSON/text fields, and reply supports --tsx-file and --feedback", async (t) => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), "pair-cli-read-"));
  t.after(() => rmSync(tempRoot, { recursive: true, force: true }));

  const harness = await startPairHarness(t);
  const hubEnv: NodeJS.ProcessEnv = {
    ...process.env,
    XDG_STATE_HOME: path.join(tempRoot, "xdg-state"),
    XDG_CONFIG_HOME: path.join(tempRoot, "xdg-config"),
    PAIR_HUB_HOST: "127.0.0.1",
    PAIR_HUB_PORT: String(harness.port),
    PAIR_WAKE: "off",
  };

  const missingRead = createMemoryCliIo({ env: hubEnv });
  assert.equal(
    await runPairCli(["read", "--session", "no-such-session"], missingRead.io),
    1,
  );
  assert.match(
    missingRead.stderr.join("\n"),
    /Session "no-such-session" not found/,
  );

  harness.sessions.createSession({
    id: "qa-ses",
    title: "QA Session",
    pages: [{ id: "overview", title: "Overview", content: "<p>Hello</p>" }],
  });

  const fbCreate = await fetch(`${harness.url}/api/targets/qa-ses/feedback`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: "fb-1",
      revision: 1,
      intent: "keep-iterating",
      summary: "Needs color tweak",
      items: [
        {
          id: "item-dec",
          kind: "decision",
          pageId: "overview",
          label: "Theme preset",
          value: "catppuccin",
        },
        {
          id: "item-note",
          kind: "note",
          pageId: "overview",
          text: "Tighten header padding",
          anchor: { type: "text", quote: "Hello" },
        },
      ],
      attachments: [
        {
          id: "att-1",
          name: "mockup.png",
          mimeType: "image/png",
          bytes: 128,
          path: "uploads/qa-ses/att-1.png",
          kind: "image",
          createdAt: new Date().toISOString(),
        },
      ],
    }),
  });
  assert.equal(fbCreate.status, 201);

  const thCreate = await fetch(`${harness.url}/api/targets/qa-ses/threads`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: "th-qa",
      pageId: "overview",
      revision: 1,
      anchor: { type: "text", quote: "Hello" },
      author: "reviewer",
      text: "Can you show a TSX widget?",
    }),
  });
  assert.equal(thCreate.status, 201);

  const tsxReplyFile = path.join(tempRoot, "reply-widget.tsx");
  writeFileSync(
    tsxReplyFile,
    "export default function ReplyWidget() { return <div>Widget</div>; }",
    "utf8",
  );
  const replyTsxRun = createMemoryCliIo({ env: hubEnv, cwd: tempRoot });
  assert.equal(
    await runPairCli(
      [
        "reply",
        "--session",
        "qa-ses",
        "--thread",
        "th-qa",
        "--text",
        "Here is a preview",
        "--tsx-file",
        tsxReplyFile,
      ],
      replyTsxRun.io,
    ),
    0,
  );
  assert.match(replyTsxRun.stdout.join("\n"), /replied: qa-ses\/th-qa/);

  const readJsonRun = createMemoryCliIo({ env: hubEnv });
  assert.equal(
    await runPairCli(["read", "--session", "qa-ses", "--json"], readJsonRun.io),
    0,
  );
  const readJson = z
    .object({
      feedback: z.array(
        z.object({
          id: z.string(),
          createdAt: z.string(),
          attachments: z.array(z.object({ name: z.string() })),
          items: z.array(
            z.object({
              id: z.string(),
              kind: z.string(),
              pageId: z.string().optional(),
              label: z.string().optional(),
              value: z.union([z.string(), z.array(z.string())]).optional(),
              text: z.string().optional(),
              anchor: z.object({ quote: z.string().optional() }).optional(),
            }),
          ),
        }),
      ),
      threads: z.array(
        z.object({
          id: z.string(),
          revision: z.number(),
          anchor: z.object({ quote: z.string().optional() }),
          messages: z.array(
            z.object({
              author: z.string(),
              text: z.string().optional(),
              tsx: z.string().optional(),
            }),
          ),
        }),
      ),
    })
    .parse(JSON.parse(readJsonRun.stdout.join("\n")));
  const firstBatch = readJson.feedback[0];
  const firstThread = readJson.threads[0];
  assert.ok(firstBatch && firstThread);
  assert.equal(firstBatch.items[0]?.value, "catppuccin");
  assert.equal(firstBatch.items[0]?.pageId, "overview");
  assert.equal(firstBatch.items[1]?.anchor?.quote, "Hello");
  assert.equal(firstBatch.attachments[0]?.name, "mockup.png");
  assert.equal(firstThread.anchor.quote, "Hello");
  assert.match(firstThread.messages[1]?.tsx ?? "", /ReplyWidget/);

  const readTextRun = createMemoryCliIo({ env: hubEnv });
  assert.equal(
    await runPairCli(["read", "--session", "qa-ses"], readTextRun.io),
    0,
  );
  const readText = readTextRun.stdout.join("\n");
  assert.match(readText, /Theme preset: catppuccin/);
  assert.match(readText, /Tighten header padding/);
  assert.match(readText, /\[overview\]/);
  assert.match(readText, /mockup\.png/);
  assert.match(readText, /anchor: text "Hello"/);
  assert.match(readText, /\(tsx\)/);

  const replyFbRun = createMemoryCliIo({ env: hubEnv });
  assert.equal(
    await runPairCli(
      [
        "reply",
        "--session",
        "qa-ses",
        "--feedback",
        "fb-1",
        "--outcome",
        "answered",
        "--summary",
        "Switched to Catppuccin",
      ],
      replyFbRun.io,
    ),
    0,
  );
  assert.match(
    replyFbRun.stdout.join("\n"),
    /replied feedback \(answered\): qa-ses\/fb-1/,
  );

  const readAfterReply = createMemoryCliIo({ env: hubEnv });
  assert.equal(
    await runPairCli(
      ["read", "--session", "qa-ses", "--json"],
      readAfterReply.io,
    ),
    0,
  );
  const afterData = z
    .object({ feedback: z.array(z.unknown()) })
    .parse(JSON.parse(readAfterReply.stdout.join("\n")));
  assert.equal(afterData.feedback.length, 0);

  const readAllAfterReply = createMemoryCliIo({ env: hubEnv });
  assert.equal(
    await runPairCli(
      ["read", "--session", "qa-ses", "--all", "--json"],
      readAllAfterReply.io,
    ),
    0,
  );
  const allData = z
    .object({
      feedback: z.array(z.object({ id: z.string(), outcome: z.string() })),
    })
    .parse(JSON.parse(readAllAfterReply.stdout.join("\n")));
  assert.equal(allData.feedback[0]?.outcome, "answered");

  // CLI phase transition flow strictly through runPairCli (no raw HTTP)
  const startPhaseSes = createMemoryCliIo({ env: hubEnv });
  assert.equal(
    await runPairCli(
      ["start", "--id", "phase-ses", "--title", "Phase Flow"],
      startPhaseSes.io,
    ),
    0,
  );
  const agreedPhaseSes = createMemoryCliIo({ env: hubEnv });
  assert.equal(
    await runPairCli(
      [
        "agreed",
        "--session",
        "phase-ses",
        "--task-title",
        "Ship phase CLI",
        "--item-title",
        "Transition cleanly",
      ],
      agreedPhaseSes.io,
    ),
    0,
  );
  const pubIterPage = createMemoryCliIo({ env: hubEnv });
  assert.equal(
    await runPairCli(
      [
        "publish",
        "--session",
        "phase-ses",
        "--page",
        "spec",
        "--title",
        "Spec",
        "--html",
        "<h1>Spec</h1><p>Settled decisions only.</p>",
      ],
      pubIterPage.io,
    ),
    0,
  );
  const planBeforePhase = createMemoryCliIo({ env: hubEnv });
  assert.equal(
    await runPairCli(["plan", "--session", "phase-ses"], planBeforePhase.io),
    1,
  );
  assert.match(planBeforePhase.stderr.join("\n"), /not "plan" phase/);

  const badPhase = createMemoryCliIo({ env: hubEnv });
  assert.equal(
    await runPairCli(["phase", "--session", "phase-ses", "bogus"], badPhase.io),
    1,
  );
  assert.match(
    badPhase.stderr.join("\n"),
    /Expected "iterate", "plan", or "build"/,
  );

  const toPlan = createMemoryCliIo({ env: hubEnv });
  assert.equal(
    await runPairCli(["phase", "--session", "phase-ses", "plan"], toPlan.io),
    0,
  );
  const toPlanOut = toPlan.stdout.join("\n");
  assert.match(toPlanOut, /phase: plan/);
  assert.match(toPlanOut, /round: 1/);
  assert.match(
    toPlanOut,
    /url: http:\/\/127\.0\.0\.1:\d+\/s\/phase-ses\/agreed/,
  );

  const planAfterPhase = createMemoryCliIo({ env: hubEnv });
  assert.equal(
    await runPairCli(["plan", "--session", "phase-ses"], planAfterPhase.io),
    0,
  );
  assert.match(planAfterPhase.stdout.join("\n"), /Session ID: phase-ses/);
  assert.match(planAfterPhase.stdout.join("\n"), /## Spec \(spec\)/);

  const pubBuildRound = createMemoryCliIo({ env: hubEnv });
  assert.equal(
    await runPairCli(
      [
        "publish",
        "--session",
        "phase-ses",
        "--page",
        "build-log",
        "--title",
        "Build Log",
        "--html",
        "<h1>Built</h1><p>Verified.</p>",
        "--round",
        "2",
        "--phase",
        "build",
      ],
      pubBuildRound.io,
    ),
    0,
  );
  const statusBuild = createMemoryCliIo({ env: hubEnv });
  assert.equal(
    await runPairCli(["status", "--session", "phase-ses"], statusBuild.io),
    0,
  );
  assert.match(statusBuild.stdout.join("\n"), /round 2 \[build\]/);

  const toIterateJson = createMemoryCliIo({ env: hubEnv });
  assert.equal(
    await runPairCli(
      ["phase", "--session", "phase-ses", "--phase", "iterate", "--json"],
      toIterateJson.io,
    ),
    0,
  );
  const phaseJson = z
    .object({
      session: z.object({
        id: z.string(),
        round: z.number(),
        phase: z.string(),
      }),
      href: z.string(),
    })
    .parse(JSON.parse(toIterateJson.stdout.join("\n")));
  assert.equal(phaseJson.session.phase, "iterate");
  assert.equal(phaseJson.session.round, 2);
  assert.equal(phaseJson.href, "/s/phase-ses/agreed");
});
