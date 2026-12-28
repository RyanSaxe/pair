import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  BUILTIN_ADAPTERS,
  findAdapterByCliOrCommand,
  getWakeAdapter,
} from "./adapters.ts";
import { defaultRunProcess, getErrorMessage } from "./process.ts";
import {
  ProviderMessageResponseSchema,
  ProviderSpawnResponseSchema,
  ProviderWakeResponseSchema,
  tryWakeProvider,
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
  WakeAdapter,
  WakeOptions,
  WakeResult,
} from "./types.ts";

const MAX_MESSAGE_BYTES = 100_000;
const DEFAULT_SPAWN_TIMEOUT_MS = 10_000;
const DEFAULT_POLL_INTERVAL_MS = 100;

export interface DetectAgentOptions {
  readonly cwd?: string;
  readonly adapters?: readonly WakeAdapter[];
}

export function detectCurrentAgent(
  env: NodeJS.ProcessEnv = process.env,
  options?: DetectAgentOptions,
): AgentIdentity | null {
  const adapters = options?.adapters ?? BUILTIN_ADAPTERS;
  const cwd = options?.cwd ?? process.cwd();
  for (const adapter of adapters) {
    const detected = adapter.detectEnv(env, cwd);
    if (detected) return detected;
  }
  return null;
}

export function isWakeOff(
  env: NodeJS.ProcessEnv,
  options?: Pick<WakeOptions, "wakeMode">,
): boolean {
  if (options?.wakeMode === "off") return true;
  if (options?.wakeMode === "live") return false;
  return env.PAIR_WAKE?.trim().toLowerCase() === "off";
}

async function appendHubLog(stateDir: string, line: string): Promise<string> {
  const hubDir = path.join(stateDir, "hub");
  const logPath = path.join(hubDir, "hub.log");
  await fs.mkdir(hubDir, { recursive: true });
  await fs.appendFile(logPath, `${line}\n`, "utf8");
  return logPath;
}

async function wakeViaProvider(
  target: AgentIdentity | RegisteredAgent,
  payload: Readonly<Record<string, unknown>>,
  opts: {
    readonly identity: AgentIdentity;
    readonly env: NodeJS.ProcessEnv;
    readonly options?: WakeOptions;
  },
): Promise<WakeResult | null> {
  const { identity, env, options } = opts;
  try {
    const res = await tryWakeProvider({
      verb: "wake",
      schema: ProviderWakeResponseSchema,
      payload: {
        ...payload,
        ...("identity" in target ? { agent: target } : {}),
      },
      configDir: options?.configDir,
      provider: options?.provider,
      env,
      timeoutMs: options?.timeoutMs,
    });
    return res === null ? null : { cli: identity.cli, ...res };
  } catch (err) {
    return {
      ok: false,
      mode: "failed",
      cli: identity.cli,
      via: "provider",
      reason: getErrorMessage(err),
    };
  }
}

export async function wakeAgent(
  target: AgentIdentity | RegisteredAgent,
  message: string,
  options?: WakeOptions,
): Promise<WakeResult> {
  const identity = "identity" in target ? target.identity : target;
  const env = options?.env ?? process.env;
  const stateDir = resolveStateDir({ stateDir: options?.stateDir, env });

  if (isWakeOff(env, options)) {
    const line = `[${new Date().toISOString()}] wake off, not sent (${identity.cli}:${identity.id}): ${message}`;
    const logPath = await appendHubLog(stateDir, line);
    return { ok: true, mode: "logged", cli: identity.cli, line, logPath };
  }

  const fromProvider = await wakeViaProvider(
    target,
    { stateDir, target: identity, message },
    { identity, env, options },
  );
  if (fromProvider !== null) return fromProvider;

  const adapter = getWakeAdapter(identity.cli, options?.adapters);
  if (!adapter) {
    return {
      ok: false,
      mode: "unavailable",
      cli: identity.cli,
      reason: `No wake adapter registered for CLI "${identity.cli}"`,
    };
  }
  return adapter.wake(identity, message, { ...options, env });
}

function parseReceiver(to: string): {
  readonly session: string;
  readonly subagent: string | null;
} {
  const trimmed = to.trim();
  const slash = trimmed.indexOf("/");
  if (slash < 0) {
    if (!trimmed) throw new Error("Target agent reference cannot be empty.");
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
  if (hasAck && hasText) throw new Error("Pass either text or ack, not both.");
  if (!hasAck && !hasText) {
    throw new Error("A message requires non-empty text or ack: true.");
  }
  if (hasAck) return null;
  const text = options.text ?? "";
  if (!text.trim()) throw new Error("The message text is empty.");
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
  const header = `message from ${input.from}`;
  if (input.text === null) {
    return `${header} acknowledges your message. Don't answer it.`;
  }
  if (input.subagent) {
    return `${header} (for subagent ${input.subagent}):\n\n${input.text}`;
  }
  return `${header}:\n\n${input.text}`;
}

async function sendViaProvider(
  options: SendMessageOptions,
  ctx: {
    readonly env: NodeJS.ProcessEnv;
    readonly session: string;
    readonly subagent: string | null;
    readonly text: string | null;
    readonly from: string;
    readonly line: string;
  },
): Promise<SendMessageResult | null> {
  const res = await tryWakeProvider({
    verb: "message",
    schema: ProviderMessageResponseSchema,
    payload: {
      stateDir: resolveStateDir({ stateDir: options.stateDir, env: ctx.env }),
      to: options.to,
      session: ctx.session,
      subagent: ctx.subagent,
      text: ctx.text,
      ack: options.ack === true,
      from: ctx.from,
      line: ctx.line,
    },
    configDir: options.configDir,
    provider: options.provider,
    timeoutMs: options.timeoutMs,
    env: ctx.env,
  });
  return res === null
    ? null
    : {
        agent: res.agent,
        subagent: res.subagent === undefined ? ctx.subagent : res.subagent,
        line: res.line ?? ctx.line,
        wake: res.wake,
      };
}

export async function sendMessageToAgent(
  options: SendMessageOptions,
): Promise<SendMessageResult> {
  const text = validateMessageContent(options);
  const { session, subagent } = parseReceiver(options.to);
  const env = options.env ?? process.env;
  const from = options.from?.trim() || "pair-mcp";
  const line = formatMessageLine({ from, text, subagent });
  const wakeOff = isWakeOff(env, options);
  if (!wakeOff) {
    const fromProvider = await sendViaProvider(options, {
      env,
      session,
      subagent,
      text,
      from,
      line,
    });
    if (fromProvider !== null) return fromProvider;
  }
  const shared = {
    stateDir: options.stateDir,
    configDir: options.configDir,
    provider: wakeOff ? null : options.provider,
    timeoutMs: options.timeoutMs,
    env,
  };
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
  return path.join(configHome, "pair-mcp", scriptName);
}

export function buildSpawnPrompt(
  name?: string,
  rest?: string,
  registerCommand = "pair-mcp register",
): string {
  const registerStep = name
    ? `In your own shell, run ${registerCommand} --name ${name} first. If another running session has that name, run ${registerCommand} without --name.`
    : `In your own shell, run ${registerCommand} first.`;
  const trimmedRest = rest?.trim();
  return trimmedRest ? `${registerStep} ${trimmedRest}` : registerStep;
}

function buildLaunchInvocation(
  script: string,
  directory: string,
  command: readonly string[],
): { readonly file: string; readonly args: readonly string[] } {
  const launchArgs = [directory, ...command];
  return process.platform === "win32"
    ? {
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
      }
    : { file: script, args: launchArgs };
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
      return input.name === undefined
        ? path.relative(entry.directory, input.directory) === ""
        : entry.name === input.name;
    });
    if (matched) return matched;
    if (Date.now() < deadline) await delay(pollMs);
  } while (Date.now() < deadline);
  return null;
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
  if (options.name !== undefined) {
    const conflict = runningBefore.find((entry) => entry.name === options.name);
    if (conflict) {
      throw new Error(
        `Agent name "${options.name}" is already in use by ${conflict.id}.`,
      );
    }
  }
  const launchScript = options.launchScript ?? resolveDefaultLaunchScript(env);
  const invocation = buildLaunchInvocation(launchScript, directory, command);
  const run = options.runProcess ?? defaultRunProcess;
  await run(invocation.file, invocation.args, {
    cwd: directory,
    env,
    timeoutMs: DEFAULT_SPAWN_TIMEOUT_MS,
  });
  const agent = await waitForSpawnedAgent({
    cli,
    name: options.name,
    directory,
    beforeIds: new Set(runningBefore.map((entry) => entry.id)),
    options,
  });
  return { cli, command, directory, agent };
}

function buildSpawnProviderPayload(input: {
  readonly options: SpawnAgentOptions;
  readonly env: NodeJS.ProcessEnv;
  readonly directory: string;
  readonly fullPrompt: string;
  readonly cli: string;
  readonly command?: readonly string[];
}): Record<string, unknown> {
  const { options, env, directory, fullPrompt, cli, command } = input;
  return {
    stateDir: resolveStateDir({ stateDir: options.stateDir, env }),
    cli,
    directory,
    fullPrompt,
    ...(options.name === undefined ? {} : { name: options.name }),
    ...(options.prompt === undefined ? {} : { prompt: options.prompt }),
    ...(options.args === undefined ? {} : { args: [...options.args] }),
    ...(command === undefined ? {} : { command: [...command] }),
  };
}

function resolveSpawnContext(options: SpawnAgentOptions) {
  if (options.name !== undefined) validateAgentName(options.name);
  const env = options.env ?? process.env;
  const directory = path.resolve(options.dir ?? process.cwd());
  const adapter = findAdapterByCliOrCommand(options.cli, options.adapters);
  const fullPrompt = buildSpawnPrompt(
    options.name,
    options.prompt,
    options.registerCommand,
  );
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
