import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { findAdapterByCliOrCommand } from "./adapters.ts";
import { defaultRunProcess } from "./process.ts";
import {
  ProviderMessageResponseSchema,
  ProviderSpawnResponseSchema,
  invokeWakeProvider,
  resolveWakeProvider,
} from "./provider.ts";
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

async function tryProviderSendMessage(input: {
  readonly options: SendMessageOptions;
  readonly env: NodeJS.ProcessEnv;
  readonly session: string;
  readonly subagent: string | null;
  readonly text: string | null;
  readonly from: string;
  readonly line: string;
}): Promise<SendMessageResult | null> {
  const { options, env, session, subagent, text, from, line } = input;
  const provider = await resolveWakeProvider({
    configDir: options.configDir,
    provider: options.provider,
    env,
  });
  if (!provider) return null;
  const result = await invokeWakeProvider({
    provider,
    verb: "message",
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
    env,
    timeoutMs: options.timeoutMs,
  });
  if (result.kind === "unsupported") return null;
  if (result.kind === "error") throw new Error(result.message);
  const parsed = ProviderMessageResponseSchema.safeParse(result.data);
  if (!parsed.success) {
    throw new Error(
      `Wake provider "message" returned invalid payload: ${parsed.error.issues[0]?.message ?? "schema mismatch"}`,
    );
  }
  return {
    agent: parsed.data.agent,
    subagent:
      parsed.data.subagent === undefined ? subagent : parsed.data.subagent,
    line: parsed.data.line ?? line,
    wake: parsed.data.wake,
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

  if (!wakeOff) {
    const fromProvider = await tryProviderSendMessage({
      options,
      env,
      session,
      subagent,
      text,
      from,
      line,
    });
    if (fromProvider !== null) return fromProvider;
  }

  const providerOpt = wakeOff ? null : options.provider;
  const agent = await findAgent(session, {
    stateDir: options.stateDir,
    configDir: options.configDir,
    provider: providerOpt,
    timeoutMs: options.timeoutMs,
    env,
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
    stateDir: options.stateDir,
    configDir: options.configDir,
    provider: providerOpt,
    timeoutMs: options.timeoutMs,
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
  const payload: Record<string, unknown> = {
    stateDir: resolveStateDir({
      stateDir: input.options.stateDir,
      env: input.env,
    }),
    cli: input.cli,
    directory: input.directory,
    fullPrompt: input.fullPrompt,
  };
  if (input.options.name !== undefined) payload.name = input.options.name;
  if (input.options.prompt !== undefined) payload.prompt = input.options.prompt;
  if (input.options.args !== undefined) payload.args = [...input.options.args];
  if (input.command !== undefined) payload.command = [...input.command];
  return payload;
}

async function tryProviderSpawnAgent(input: {
  readonly options: SpawnAgentOptions;
  readonly env: NodeJS.ProcessEnv;
  readonly directory: string;
  readonly fullPrompt: string;
  readonly cli: string;
  readonly command?: readonly string[];
}): Promise<SpawnAgentResult | null> {
  const { options, env, directory } = input;
  const provider = await resolveWakeProvider({
    configDir: options.configDir,
    provider: options.provider,
    env,
  });
  if (!provider) return null;
  const result = await invokeWakeProvider({
    provider,
    verb: "spawn",
    payload: buildSpawnProviderPayload(input),
    env,
    timeoutMs: options.timeoutMs,
  });
  if (result.kind === "unsupported") return null;
  if (result.kind === "error") throw new Error(result.message);
  const parsed = ProviderSpawnResponseSchema.safeParse(result.data);
  if (!parsed.success) {
    throw new Error(
      `Wake provider "spawn" returned invalid payload: ${parsed.error.issues[0]?.message ?? "schema mismatch"}`,
    );
  }
  return {
    cli: parsed.data.cli,
    command: parsed.data.command,
    directory: parsed.data.directory ?? directory,
    agent: parsed.data.agent,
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

export async function spawnAgent(
  options: SpawnAgentOptions,
): Promise<SpawnAgentResult> {
  if (options.name !== undefined) validateAgentName(options.name);
  const env = options.env ?? process.env;
  const directory = path.resolve(options.dir ?? process.cwd());
  const adapter = findAdapterByCliOrCommand(options.cli, options.adapters);
  const prompt = buildSpawnPrompt(options.name, options.prompt);
  const command = adapter?.launchArgs?.({
    name: options.name,
    prompt,
    args: options.args,
  });

  const fromProvider = await tryProviderSpawnAgent({
    options,
    env,
    directory,
    fullPrompt: prompt,
    cli: adapter ? adapter.cli : options.cli,
    command,
  });
  if (fromProvider !== null) return fromProvider;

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
