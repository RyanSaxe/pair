import { getErrorMessage } from "./process.ts";
import { sendSocketRequest } from "./socket.ts";
import type { SocketSendResult } from "./socket.ts";
import type {
  AgentCli,
  AgentIdentity,
  LaunchArgsOptions,
  WakeAdapter,
  WakeOptions,
  WakeResult,
} from "./types.ts";

export const DEFAULT_HTTP_TIMEOUT_MS = 3000;
export const DEFAULT_EXEC_TIMEOUT_MS = 15_000;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export type StringIdentityField =
  | "id"
  | "sessionId"
  | "threadId"
  | "conversationId"
  | "socket"
  | "url"
  | "token"
  | "address"
  | "agentapi";

export interface EnvDetectSpec {
  readonly fields: Partial<Record<StringIdentityField, readonly string[]>>;
  readonly pidVar?: string;
  readonly requireAll?: readonly StringIdentityField[];
  readonly requireAny?: readonly StringIdentityField[];
  readonly idFrom: readonly StringIdentityField[];
  readonly extra?: (
    found: Partial<Record<StringIdentityField, string>>,
    env: NodeJS.ProcessEnv,
  ) => Partial<AgentIdentity>;
}

export interface AdapterSpec {
  readonly cli: AgentCli;
  readonly name: string;
  readonly command: string;
  readonly env: EnvDetectSpec;
  readonly launchArgs?: (options: LaunchArgsOptions) => readonly string[];
  readonly wake: (
    target: AgentIdentity,
    message: string,
    options?: WakeOptions,
  ) => Promise<WakeResult>;
}

export function firstEnv(
  env: NodeJS.ProcessEnv,
  keys: readonly string[],
): string | undefined {
  for (const key of keys) {
    const value = env[key]?.trim();
    if (value) return value;
  }
  return undefined;
}

function parsePositivePid(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

export function endOptions(args?: readonly string[]): readonly string[] {
  return args && args.length > 0 ? [...args, "--"] : [];
}

export function wakeDelivered(
  cli: AgentCli,
  via: string,
  steerable = true,
): WakeResult {
  return { ok: true, mode: "delivered", cli, via, steerable };
}

export function wakeFailed(cli: AgentCli, reason: string): WakeResult {
  return { ok: false, mode: "failed", cli, reason };
}

export function wakeUnavailable(cli: AgentCli, reason: string): WakeResult {
  return { ok: false, mode: "unavailable", cli, reason };
}

export function socketToWake(
  cli: AgentCli,
  via: string,
  result: SocketSendResult,
): WakeResult {
  return result.ok
    ? wakeDelivered(cli, via, true)
    : wakeFailed(cli, result.reason);
}

export async function wakeSocket(
  cli: AgentCli,
  via: string,
  opts: {
    readonly socketPath: string;
    readonly payload: unknown;
    readonly timeoutMs?: number;
  },
): Promise<WakeResult> {
  const result = await sendSocketRequest(opts.socketPath, opts.payload, {
    timeoutMs: opts.timeoutMs,
  });
  return socketToWake(cli, via, result);
}

function collectEnvFields(
  fields: EnvDetectSpec["fields"],
  env: NodeJS.ProcessEnv,
): Partial<Record<StringIdentityField, string>> {
  const found: Partial<Record<StringIdentityField, string>> = {};
  for (const [field, keys] of Object.entries(fields)) {
    const value = keys ? firstEnv(env, keys) : undefined;
    if (value !== undefined) Reflect.set(found, field, value);
  }
  return found;
}

function detectFromEnvSpec(
  cli: AgentCli,
  spec: EnvDetectSpec,
  ctx: { readonly env: NodeJS.ProcessEnv; readonly cwd?: string },
): AgentIdentity | null {
  const found = collectEnvFields(spec.fields, ctx.env);
  if (spec.requireAll?.some((f) => !found[f])) return null;
  if (spec.requireAny && !spec.requireAny.some((f) => Boolean(found[f]))) {
    return null;
  }
  const id = spec.idFrom.map((f) => found[f]).find(Boolean);
  if (!id) return null;
  const pid = spec.pidVar
    ? parsePositivePid(ctx.env[spec.pidVar]?.trim())
    : undefined;
  return {
    ...found,
    ...spec.extra?.(found, ctx.env),
    cli,
    id,
    ...(pid === undefined ? {} : { pid }),
    cwd: ctx.cwd,
  };
}

export function defineWakeAdapter(spec: AdapterSpec): WakeAdapter {
  return {
    cli: spec.cli,
    name: spec.name,
    command: spec.command,
    detectEnv: (env, cwd) =>
      detectFromEnvSpec(spec.cli, spec.env, { env, cwd }),
    ...(spec.launchArgs ? { launchArgs: spec.launchArgs } : {}),
    wake: spec.wake,
  };
}

export async function postLoopbackJson(input: {
  readonly cli: AgentCli;
  readonly url: string;
  readonly body: Record<string, unknown>;
  readonly timeoutMs?: number;
}): Promise<WakeResult> {
  let targetUrl: string;
  try {
    const parsed = new URL(input.url);
    if (parsed.protocol !== "http:") {
      throw new Error(`Wake URL must use http:// loopback: ${input.url}`);
    }
    if (!LOOPBACK_HOSTS.has(parsed.hostname)) {
      throw new Error(`Wake URL must target loopback host: ${input.url}`);
    }
    targetUrl = parsed.toString();
  } catch (err) {
    return wakeFailed(input.cli, getErrorMessage(err));
  }
  try {
    const response = await fetch(targetUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input.body),
      signal: AbortSignal.timeout(input.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS),
    });
    return response.ok
      ? wakeDelivered(input.cli, "http", true)
      : wakeFailed(
          input.cli,
          `Wake endpoint returned HTTP ${response.status} (${targetUrl})`,
        );
  } catch (err) {
    return wakeFailed(input.cli, getErrorMessage(err));
  }
}

export function parseAgentApiError(raw: string): string {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === "object" && parsed !== null && "error" in parsed) {
      const value = Reflect.get(parsed, "error");
      if (typeof value === "string" && value.trim()) return value.trim();
    }
  } catch {
    // Fall back to the raw stderr/stdout message.
  }
  return raw;
}
