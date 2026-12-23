import fs from "node:fs/promises";
import path from "node:path";
import { BUILTIN_ADAPTERS, getWakeAdapter } from "./adapters.ts";
import { getErrorMessage } from "./process.ts";
import { ProviderWakeResponseSchema, tryWakeProvider } from "./provider.ts";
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
