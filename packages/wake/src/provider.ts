import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { getErrorCode, getErrorMessage } from "./process.ts";
import { AgentCliSchema, RegisteredAgentSchema } from "./types.ts";
import type { WakeResult } from "./types.ts";

export const WAKE_PROVIDER_PROTOCOL_VERSION = 1;
export const WAKE_PROVIDER_UNSUPPORTED_EXIT_CODE = 64;
export const DEFAULT_PROVIDER_TIMEOUT_MS = 15_000;
export const DEFAULT_SPAWN_PROVIDER_TIMEOUT_MS = 30_000;

export const WakeProviderVerbSchema = z.enum([
  "list",
  "register",
  "message",
  "spawn",
  "wake",
]);
export type WakeProviderVerb = z.infer<typeof WakeProviderVerbSchema>;

export const WakeProviderCommandSchema = z.array(z.string().min(1)).min(1);

const ConfigWakeFieldSchema = z.object({
  wake: z
    .object({
      provider: z.unknown().optional(),
    })
    .optional(),
});

export interface ResolveWakeProviderOptions {
  readonly configDir?: string;
  readonly provider?: readonly string[] | null;
  readonly env?: NodeJS.ProcessEnv;
}

export interface InvokeWakeProviderOptions {
  readonly provider: readonly string[];
  readonly verb: WakeProviderVerb;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly env?: NodeJS.ProcessEnv;
  readonly timeoutMs?: number;
}

export type WakeProviderCallResult =
  | { readonly kind: "ok"; readonly data: unknown }
  | { readonly kind: "unsupported" }
  | { readonly kind: "error"; readonly message: string };

export const ProviderListResponseSchema = z.object({
  agents: z.array(RegisteredAgentSchema),
});

export const ProviderRegisterResponseSchema = z.object({
  agent: RegisteredAgentSchema,
});

export const ProviderWakeResponseSchema = z.object({
  ok: z.boolean(),
  mode: z.enum(["delivered", "logged", "unavailable", "failed"]),
  cli: AgentCliSchema.optional(),
  via: z.string().optional(),
  steerable: z.boolean().optional(),
  line: z.string().optional(),
  logPath: z.string().optional(),
  reason: z.string().optional(),
});

export const ProviderMessageResponseSchema = z.object({
  agent: RegisteredAgentSchema,
  subagent: z.string().nullable().optional(),
  line: z.string().optional(),
  wake: ProviderWakeResponseSchema,
});

export const ProviderSpawnResponseSchema = z.object({
  cli: AgentCliSchema,
  command: z.array(z.string()).default([]),
  directory: z.string().min(1).optional(),
  agent: RegisteredAgentSchema.nullable().default(null),
});

export type ProviderListResponse = z.infer<typeof ProviderListResponseSchema>;
export type ProviderRegisterResponse = z.infer<
  typeof ProviderRegisterResponseSchema
>;
export type ProviderWakeResponse = WakeResult;
export type ProviderMessageResponse = z.infer<
  typeof ProviderMessageResponseSchema
>;
export type ProviderSpawnResponse = z.infer<typeof ProviderSpawnResponseSchema>;

export function resolveConfigDir(options?: {
  readonly configDir?: string;
  readonly env?: NodeJS.ProcessEnv;
}): string {
  const explicit = options?.configDir?.trim();
  if (explicit) return path.resolve(explicit);
  const env = options?.env ?? process.env;
  const explicitEnv = env.PAIR_CONFIG_DIR?.trim();
  if (explicitEnv) return path.resolve(explicitEnv);
  const xdgConfig = env.XDG_CONFIG_HOME?.trim();
  if (xdgConfig) return path.join(path.resolve(xdgConfig), "pair");
  return path.join(os.homedir(), ".config", "pair");
}

function parseProviderCommand(raw: unknown, source: string): readonly string[] {
  const parsed = WakeProviderCommandSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(
      `Invalid wake.provider in ${source}: expected a non-empty array of non-empty strings.`,
    );
  }
  return parsed.data;
}

async function readConfigJson(configPath: string): Promise<unknown> {
  let rawText: string;
  try {
    rawText = await fs.readFile(configPath, "utf8");
  } catch (err) {
    if (getErrorCode(err) === "ENOENT") return null;
    throw err;
  }
  try {
    return JSON.parse(rawText);
  } catch (err) {
    throw new Error(`Invalid JSON in ${configPath}: ${getErrorMessage(err)}`, {
      cause: err,
    });
  }
}

export async function resolveWakeProvider(
  options?: ResolveWakeProviderOptions,
): Promise<readonly string[] | null> {
  if (options?.provider === null) return null;
  if (options?.provider !== undefined) {
    return parseProviderCommand(options.provider, "provider option");
  }
  const configPath = path.join(resolveConfigDir(options), "config.json");
  const rawJson = await readConfigJson(configPath);
  if (rawJson === null) return null;
  const top = ConfigWakeFieldSchema.safeParse(rawJson);
  if (!top.success || top.data.wake?.provider === undefined) {
    return null;
  }
  return parseProviderCommand(top.data.wake.provider, configPath);
}

function defaultTimeoutForVerb(verb: WakeProviderVerb): number {
  return verb === "spawn"
    ? DEFAULT_SPAWN_PROVIDER_TIMEOUT_MS
    : DEFAULT_PROVIDER_TIMEOUT_MS;
}

function parseProviderStdout(
  stdout: string,
  verb: WakeProviderVerb,
): WakeProviderCallResult {
  const trimmed = stdout.trim();
  if (!trimmed) {
    return {
      kind: "error",
      message: `Wake provider "${verb}" returned empty stdout.`,
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    return {
      kind: "error",
      message: `Wake provider "${verb}" returned malformed JSON: ${getErrorMessage(err)}`,
    };
  }
  if (
    typeof parsed === "object" &&
    parsed !== null &&
    Reflect.get(parsed, "unsupported") === true
  ) {
    return { kind: "unsupported" };
  }
  return { kind: "ok", data: parsed };
}

function interpretProviderClose(input: {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly verb: WakeProviderVerb;
}): WakeProviderCallResult {
  if (input.code === WAKE_PROVIDER_UNSUPPORTED_EXIT_CODE) {
    return { kind: "unsupported" };
  }
  if (input.code !== 0) {
    const detail = input.stderr.trim() || input.stdout.trim();
    const exitDesc =
      input.code === null
        ? `signal ${input.signal ?? "unknown"}`
        : `exit code ${input.code}`;
    const suffix = detail ? `: ${detail}` : "";
    return {
      kind: "error",
      message: `Wake provider "${input.verb}" failed (${exitDesc})${suffix}`,
    };
  }
  return parseProviderStdout(input.stdout, input.verb);
}

export function invokeWakeProvider(
  options: InvokeWakeProviderOptions,
): Promise<WakeProviderCallResult> {
  const command = options.provider[0];
  if (!command) {
    return Promise.resolve({
      kind: "error",
      message: "Wake provider command is empty.",
    });
  }
  const args = [...options.provider.slice(1), options.verb];
  const timeoutMs = options.timeoutMs ?? defaultTimeoutForVerb(options.verb);
  const env: NodeJS.ProcessEnv = {
    ...(options.env ?? process.env),
    PAIR_PROTOCOL_VERSION: String(WAKE_PROVIDER_PROTOCOL_VERSION),
  };
  const requestBody = `${JSON.stringify({
    protocolVersion: WAKE_PROVIDER_PROTOCOL_VERSION,
    verb: options.verb,
    ...options.payload,
  })}\n`;

  return new Promise<WakeProviderCallResult>((resolve) => {
    let settled = false;
    let stdout = "";
    let stderr = "";

    const child = spawn(command, args, {
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    const finish = (result: WakeProviderCallResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      finish({
        kind: "error",
        message: `Wake provider "${options.verb}" timed out after ${timeoutMs}ms.`,
      });
    }, timeoutMs);
    timer.unref();

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.stdin.on("error", () => undefined);
    child.once("error", (err) => {
      finish({
        kind: "error",
        message: `Failed to spawn wake provider "${command}": ${getErrorMessage(err)}`,
      });
    });
    child.once("close", (code, signal) => {
      finish(
        interpretProviderClose({
          code,
          signal,
          stdout,
          stderr,
          verb: options.verb,
        }),
      );
    });
    child.stdin.end(requestBody, "utf8");
  });
}

export interface TryWakeProviderInput<T> extends ResolveWakeProviderOptions {
  readonly verb: WakeProviderVerb;
  readonly schema: z.ZodType<T, z.ZodTypeDef, unknown>;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly timeoutMs?: number;
}

export async function tryWakeProvider<T>(
  input: TryWakeProviderInput<T>,
): Promise<T | null> {
  const provider = await resolveWakeProvider(input);
  if (!provider) return null;
  const result = await invokeWakeProvider({
    provider,
    verb: input.verb,
    payload: input.payload,
    env: input.env,
    timeoutMs: input.timeoutMs,
  });
  if (result.kind === "unsupported") return null;
  if (result.kind === "error") throw new Error(result.message);
  const parsed = input.schema.safeParse(result.data);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]?.message ?? "schema mismatch";
    throw new Error(
      `Wake provider "${input.verb}" returned invalid payload: ${issue}`,
    );
  }
  return parsed.data;
}
