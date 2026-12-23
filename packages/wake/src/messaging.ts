import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { findAdapterByCliOrCommand } from "./adapters.ts";
import { defaultRunProcess } from "./process.ts";
import {
  ProviderMessageResponseSchema,
  ProviderSpawnResponseSchema,
  tryWakeProvider,
} from "./provider.ts";
import type { ProviderMessageResponse } from "./provider.ts";
import {
  findAgent,
  listAgents,
  resolveStateDir,
  validateAgentName,
} from "./registry.ts";
import type {
  AgentIdentity,
  RegisteredAgent,
  SendMessageOptions,
  SendMessageResult,
  SpawnAgentOptions,
  SpawnAgentResult,
} from "./types.ts";
import { isWakeOff, wakeAgent } from "./wake.ts";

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

function toProviderMessageResult(
  res: ProviderMessageResponse,
  subagent: string | null,
  line: string,
): SendMessageResult {
  return {
    agent: res.agent,
    subagent: res.subagent === undefined ? subagent : res.subagent,
    line: res.line ?? line,
    wake: res.wake,
  };
}

export async function sendMessageToAgent(
  options: SendMessageOptions,
): Promise<SendMessageResult> {
  const text = validateMessageContent(options);
  const { session, subagent } = parseReceiver(options.to);
  const env = options.env ?? process.env;
  const from = options.from?.trim() || "pair";
  const line = formatMessageLine({ from, text, subagent });
  const wakeOff = isWakeOff(env, options);
  const providerOpt = wakeOff ? null : options.provider;
  const shared = {
    stateDir: options.stateDir,
    configDir: options.configDir,
    provider: providerOpt,
    timeoutMs: options.timeoutMs,
    env,
  };

  if (!wakeOff) {
    const fromProvider = await tryWakeProvider({
      verb: "message",
      schema: ProviderMessageResponseSchema,
      payload: {
        stateDir: resolveStateDir({ stateDir: options.stateDir, env }),
        to: options.to,
        session,
        subagent,
        text,
        ack: options.ack === true,
        from,
        line,
      },
      ...shared,
    });
    if (fromProvider !== null) {
      return toProviderMessageResult(fromProvider, subagent, line);
    }
  }

  const agent = await findAgent(session, {
    ...shared,
    isPidAlive: options.isPidAlive,
  });
  if (!agent) {
    throw new Error(
      `No running agent matches "${session}". Register an agent first or check active agents.`,
    );
  }
  const targetIdentity: AgentIdentity = subagent
    ? { ...agent.identity, subagent }
    : agent.identity;
  const wake = await wakeAgent(targetIdentity, line, {
    ...shared,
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
      configDir: input.options.configDir,
      provider: input.options.provider,
      timeoutMs: input.options.timeoutMs,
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

function buildSpawnProviderPayload(input: {
  readonly options: SpawnAgentOptions;
  readonly env: NodeJS.ProcessEnv;
  readonly directory: string;
  readonly fullPrompt: string;
  readonly cli: string;
  readonly command?: readonly string[];
}): Record<string, unknown> {
  return {
    stateDir: resolveStateDir({
      stateDir: input.options.stateDir,
      env: input.env,
    }),
    cli: input.cli,
    directory: input.directory,
    fullPrompt: input.fullPrompt,
    ...(input.options.name === undefined ? {} : { name: input.options.name }),
    ...(input.options.prompt === undefined
      ? {}
      : { prompt: input.options.prompt }),
    ...(input.options.args === undefined
      ? {}
      : { args: [...input.options.args] }),
    ...(input.command === undefined ? {} : { command: [...input.command] }),
  };
}

function assertUniqueSpawnName(
  name: string | undefined,
  running: readonly RegisteredAgent[],
): void {
  if (name === undefined) return;
  const conflict = running.find((entry) => entry.name === name);
  if (conflict) {
    throw new Error(
      `Agent name "${name}" is already in use by ${conflict.id}.`,
    );
  }
}

async function spawnAgentBuiltin(input: {
  readonly options: SpawnAgentOptions;
  readonly env: NodeJS.ProcessEnv;
  readonly directory: string;
  readonly cli: SpawnAgentResult["cli"];
  readonly command: readonly string[];
}): Promise<SpawnAgentResult> {
  const { options, env, directory, cli, command } = input;
  const runningBefore = await listAgents({
    stateDir: options.stateDir,
    configDir: options.configDir,
    provider: options.provider,
    timeoutMs: options.timeoutMs,
    env,
    isPidAlive: options.isPidAlive,
  });
  assertUniqueSpawnName(options.name, runningBefore);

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
    cli,
    name: options.name,
    directory,
    beforeIds,
    options,
  });
  return { cli, command, directory, agent };
}

function resolveSpawnContext(options: SpawnAgentOptions) {
  if (options.name !== undefined) validateAgentName(options.name);
  const env = options.env ?? process.env;
  const directory = path.resolve(options.dir ?? process.cwd());
  const adapter = findAdapterByCliOrCommand(options.cli, options.adapters);
  const fullPrompt = buildSpawnPrompt(options.name, options.prompt);
  const command = adapter?.launchArgs?.({
    name: options.name,
    prompt: fullPrompt,
    args: options.args,
  });
  return { env, directory, adapter, fullPrompt, command };
}

export async function spawnAgent(
  options: SpawnAgentOptions,
): Promise<SpawnAgentResult> {
  const { env, directory, adapter, fullPrompt, command } =
    resolveSpawnContext(options);
  const fromProvider = await tryWakeProvider({
    verb: "spawn",
    schema: ProviderSpawnResponseSchema,
    payload: buildSpawnProviderPayload({
      options,
      env,
      directory,
      fullPrompt,
      cli: adapter?.cli ?? options.cli,
      command,
    }),
    configDir: options.configDir,
    provider: options.provider,
    env,
    timeoutMs: options.timeoutMs,
  });
  if (fromProvider !== null) {
    return { ...fromProvider, directory: fromProvider.directory ?? directory };
  }
  if (!adapter || !command) {
    throw new Error(
      `Unsupported spawn CLI "${options.cli}". Supported CLIs: claude, codex, copilot, pi, opencode, agy.`,
    );
  }
  return spawnAgentBuiltin({
    options,
    env,
    directory,
    cli: adapter.cli,
    command,
  });
}
