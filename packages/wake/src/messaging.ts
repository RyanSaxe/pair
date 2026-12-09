import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { findAdapterByCliOrCommand } from "./adapters.ts";
import { defaultRunProcess } from "./process.ts";
import { findAgent, listAgents, validateAgentName } from "./registry.ts";
import type {
  AgentIdentity,
  RegisteredAgent,
  SendMessageOptions,
  SendMessageResult,
  SpawnAgentOptions,
  SpawnAgentResult,
} from "./types.ts";
import { wakeAgent } from "./wake.ts";

const MAX_MESSAGE_BYTES = 100_000;
const DEFAULT_SPAWN_TIMEOUT_MS = 10_000;
const DEFAULT_POLL_INTERVAL_MS = 100;

function parseReceiver(to: string): {
  readonly session: string;
  readonly subagent: string | null;
} {
  const trimmed = to.trim();
  const slash = trimmed.indexOf("/");
  if (slash < 0) {
    if (!trimmed) {
      throw new Error("Target agent reference cannot be empty.");
    }
    return { session: trimmed, subagent: null };
  }
  const session = trimmed.slice(0, slash);
  const subagent = trimmed.slice(slash + 1);
  if (!session || !subagent) {
    throw new Error(
      `Invalid target "${to}": expected NAME, ID, or NAME/SUBAGENT.`,
    );
  }
  return { session, subagent };
}

function validateMessageContent(options: SendMessageOptions): string | null {
  const hasAck = options.ack === true;
  const hasText = options.text !== undefined;
  if (hasAck && hasText) {
    throw new Error("Pass either text or ack, not both.");
  }
  if (!hasAck && !hasText) {
    throw new Error("A message requires non-empty text or ack: true.");
  }
  if (hasAck) return null;
  const text = options.text ?? "";
  if (!text.trim()) {
    throw new Error("The message text is empty.");
  }
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes > MAX_MESSAGE_BYTES) {
    throw new Error(
      `The message is ${Math.ceil(bytes / 1000)} KB, exceeding the ${MAX_MESSAGE_BYTES / 1000} KB limit.`,
    );
  }
  return text;
}

function formatMessageLine(input: {
  readonly from: string;
  readonly text: string | null;
  readonly subagent: string | null;
}): string {
  const header = `pair message from ${input.from}`;
  if (input.text === null) {
    return `${header} acknowledges your message. Don't answer it.`;
  }
  if (input.subagent) {
    return `${header} (for subagent ${input.subagent}):\n\n${input.text}`;
  }
  return `${header}:\n\n${input.text}`;
}

export async function sendMessageToAgent(
  options: SendMessageOptions,
): Promise<SendMessageResult> {
  const text = validateMessageContent(options);
  const { session, subagent } = parseReceiver(options.to);
  const env = options.env ?? process.env;
  const agent = await findAgent(session, {
    stateDir: options.stateDir,
    env,
    isPidAlive: options.isPidAlive,
  });
  if (!agent) {
    throw new Error(
      `No running agent matches "${session}". Register an agent first or check active agents.`,
    );
  }

  const from = options.from?.trim() || "pair";
  const line = formatMessageLine({ from, text, subagent });
  const targetIdentity: AgentIdentity = subagent
    ? { ...agent.identity, subagent }
    : agent.identity;

  const wake = await wakeAgent(targetIdentity, line, {
    stateDir: options.stateDir,
    env,
    wakeMode: options.wakeMode,
    adapters: options.adapters,
    runProcess: options.runProcess,
  });

  return { agent, subagent, line, wake };
}

function resolveDefaultLaunchScript(env: NodeJS.ProcessEnv): string {
  const configHome =
    env.XDG_CONFIG_HOME?.trim() || path.join(os.homedir(), ".config");
  const scriptName = process.platform === "win32" ? "spawn.ps1" : "spawn";
  return path.join(configHome, "pair", scriptName);
}

export function buildSpawnPrompt(name?: string, rest?: string): string {
  const registerStep = name
    ? `In your own shell, run pair register --name ${name} first. If another running session has that name, run pair register without --name.`
    : "In your own shell, run pair register first.";
  const trimmedRest = rest?.trim();
  return trimmedRest ? `${registerStep} ${trimmedRest}` : registerStep;
}

function buildLaunchInvocation(
  script: string,
  directory: string,
  command: readonly string[],
): { readonly file: string; readonly args: readonly string[] } {
  const launchArgs = [directory, ...command];
  if (process.platform === "win32") {
    return {
      file: "powershell.exe",
      args: [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        script,
        ...launchArgs,
      ],
    };
  }
  return { file: script, args: launchArgs };
}

async function waitForSpawnedAgent(input: {
  readonly cli: string;
  readonly name?: string;
  readonly directory: string;
  readonly beforeIds: ReadonlySet<string>;
  readonly options: SpawnAgentOptions;
}): Promise<RegisteredAgent | null> {
  const waitMs = input.options.waitForRegistrationMs ?? 0;
  const pollMs = input.options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const deadline = Date.now() + waitMs;
  const env = input.options.env ?? process.env;

  do {
    const running = await listAgents({
      stateDir: input.options.stateDir,
      env,
      isPidAlive: input.options.isPidAlive,
    });
    const matched = running.find((entry) => {
      if (input.beforeIds.has(entry.id) || entry.cli !== input.cli) {
        return false;
      }
      if (input.name !== undefined) return entry.name === input.name;
      return path.relative(entry.directory, input.directory) === "";
    });
    if (matched) return matched;
    if (Date.now() < deadline) await delay(pollMs);
  } while (Date.now() < deadline);

  return null;
}

export async function spawnAgent(
  options: SpawnAgentOptions,
): Promise<SpawnAgentResult> {
  const adapter = findAdapterByCliOrCommand(options.cli, options.adapters);
  if (!adapter || !adapter.launchArgs) {
    throw new Error(
      `Unsupported spawn CLI "${options.cli}". Supported CLIs: claude, codex, copilot, pi, opencode, agy.`,
    );
  }

  const env = options.env ?? process.env;
  const runningBefore = await listAgents({
    stateDir: options.stateDir,
    env,
    isPidAlive: options.isPidAlive,
  });

  if (options.name !== undefined) {
    validateAgentName(options.name);
    const conflict = runningBefore.find((entry) => entry.name === options.name);
    if (conflict) {
      throw new Error(
        `Agent name "${options.name}" is already in use by ${conflict.id}.`,
      );
    }
  }

  const directory = path.resolve(options.dir ?? process.cwd());
  const prompt = buildSpawnPrompt(options.name, options.prompt);
  const command = adapter.launchArgs({
    name: options.name,
    prompt,
    args: options.args,
  });
  const launchScript = options.launchScript ?? resolveDefaultLaunchScript(env);
  const invocation = buildLaunchInvocation(launchScript, directory, command);
  const run = options.runProcess ?? defaultRunProcess;

  await run(invocation.file, invocation.args, {
    cwd: directory,
    env,
    timeoutMs: DEFAULT_SPAWN_TIMEOUT_MS,
  });

  const beforeIds = new Set(runningBefore.map((entry) => entry.id));
  const agent = await waitForSpawnedAgent({
    cli: adapter.cli,
    name: options.name,
    directory,
    beforeIds,
    options,
  });

  return { cli: adapter.cli, command, directory, agent };
}
