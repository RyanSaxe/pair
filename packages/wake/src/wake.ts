import fs from "node:fs/promises";
import path from "node:path";
import { BUILTIN_ADAPTERS, getWakeAdapter } from "./adapters.ts";
import { getErrorMessage } from "./process.ts";
import {
  ProviderWakeResponseSchema,
  invokeWakeProvider,
  resolveWakeProvider,
} from "./provider.ts";
import { resolveStateDir } from "./registry.ts";
import type {
  AgentIdentity,
  RegisteredAgent,
  WakeAdapter,
  WakeOptions,
  WakeResult,
} from "./types.ts";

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

function resolveTargetIdentity(
  target: AgentIdentity | RegisteredAgent,
): AgentIdentity {
  return "identity" in target ? target.identity : target;
}

function formatWakeLogLine(identity: AgentIdentity, message: string): string {
  const timestamp = new Date().toISOString();
  return `[${timestamp}] wake off, not sent (${identity.cli}:${identity.id}): ${message}`;
}

async function appendHubLog(stateDir: string, line: string): Promise<string> {
  const hubDir = path.join(stateDir, "hub");
  const logPath = path.join(hubDir, "hub.log");
  await fs.mkdir(hubDir, { recursive: true });
  await fs.appendFile(logPath, `${line}\n`, "utf8");
  return logPath;
}

function providerWakeFailure(
  identity: AgentIdentity,
  reason: string,
): WakeResult {
  return {
    ok: false,
    mode: "failed",
    cli: identity.cli,
    via: "provider",
    reason,
  };
}

function parseProviderWakeResponse(
  identity: AgentIdentity,
  data: unknown,
): WakeResult {
  const parsed = ProviderWakeResponseSchema.safeParse(data);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]?.message ?? "schema mismatch";
    return providerWakeFailure(
      identity,
      `Wake provider "wake" returned invalid payload: ${issue}`,
    );
  }
  return { cli: identity.cli, ...parsed.data };
}

async function tryProviderWake(input: {
  readonly target: AgentIdentity | RegisteredAgent;
  readonly identity: AgentIdentity;
  readonly message: string;
  readonly env: NodeJS.ProcessEnv;
  readonly options?: WakeOptions;
}): Promise<WakeResult | null> {
  const { target, identity, message, env, options } = input;
  let provider: readonly string[] | null;
  try {
    provider = await resolveWakeProvider({
      configDir: options?.configDir,
      provider: options?.provider,
      env,
    });
  } catch (err) {
    return providerWakeFailure(identity, getErrorMessage(err));
  }
  if (!provider) return null;
  const result = await invokeWakeProvider({
    provider,
    verb: "wake",
    payload: {
      stateDir: resolveStateDir({ stateDir: options?.stateDir, env }),
      target: identity,
      ...("identity" in target ? { agent: target } : {}),
      message,
    },
    env,
    timeoutMs: options?.timeoutMs,
  });
  if (result.kind === "unsupported") return null;
  if (result.kind === "error") {
    return providerWakeFailure(identity, result.message);
  }
  return parseProviderWakeResponse(identity, result.data);
}

export async function wakeAgent(
  target: AgentIdentity | RegisteredAgent,
  message: string,
  options?: WakeOptions,
): Promise<WakeResult> {
  const identity = resolveTargetIdentity(target);
  const env = options?.env ?? process.env;

  if (isWakeOff(env, options)) {
    const stateDir = resolveStateDir({ stateDir: options?.stateDir, env });
    const line = formatWakeLogLine(identity, message);
    const logPath = await appendHubLog(stateDir, line);
    return {
      ok: true,
      mode: "logged",
      cli: identity.cli,
      line,
      logPath,
    };
  }

  const fromProvider = await tryProviderWake({
    target,
    identity,
    message,
    env,
    options,
  });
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
