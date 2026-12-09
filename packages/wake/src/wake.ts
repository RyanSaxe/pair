import fs from "node:fs/promises";
import path from "node:path";
import { BUILTIN_ADAPTERS, getWakeAdapter } from "./adapters.ts";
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

function isWakeOff(env: NodeJS.ProcessEnv, options?: WakeOptions): boolean {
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
