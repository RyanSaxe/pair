import { AgentLeaseSchema } from "@ryansaxe/pair-protocol";
import type { AgentLease } from "@ryansaxe/pair-protocol";
import { z } from "zod";

export const AgentCliSchema = z.enum([
  "claude-code",
  "codex",
  "antigravity",
  "opencode",
  "pi",
  "copilot",
  "generic",
]);
export type AgentCli = z.infer<typeof AgentCliSchema>;

export const AgentIdentitySchema = z.object({
  cli: AgentCliSchema,
  id: z.string().min(1),
  sessionId: z.string().optional(),
  socket: z.string().optional(),
  token: z.string().optional(),
  url: z.string().optional(),
  conversationId: z.string().optional(),
  address: z.string().optional(),
  agentapi: z.string().optional(),
  threadId: z.string().optional(),
  port: z.number().int().positive().optional(),
  sdk: z.string().optional(),
  subagent: z.string().optional(),
  pid: z.number().int().positive().optional(),
  cwd: z.string().optional(),
  metadata: z.record(z.string(), z.string()).optional(),
});
export type AgentIdentity = z.infer<typeof AgentIdentitySchema>;

export const RegisteredAgentSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  cli: AgentCliSchema,
  directory: z.string().min(1),
  branch: z.string().nullable().default(null),
  pid: z.number().int().positive(),
  identity: AgentIdentitySchema,
  registeredAt: z.string().datetime(),
});
export type RegisteredAgent = z.infer<typeof RegisteredAgentSchema>;

export type WakeMode = "live" | "off";

export interface WakeResult {
  readonly ok: boolean;
  readonly mode: "delivered" | "logged" | "unavailable" | "failed";
  readonly cli?: AgentCli;
  readonly via?: string;
  readonly steerable?: boolean;
  readonly line?: string;
  readonly logPath?: string;
  readonly reason?: string;
}

export interface ProcessRunOptions {
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly timeoutMs?: number;
}

export interface ProcessRunResult {
  readonly stdout: string;
  readonly stderr: string;
}

export type ProcessRunner = (
  command: string,
  args: readonly string[],
  options?: ProcessRunOptions,
) => Promise<ProcessRunResult>;

export interface LaunchArgsOptions {
  readonly prompt: string;
  readonly name?: string;
  readonly args?: readonly string[];
}

export interface WakeOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly stateDir?: string;
  readonly configDir?: string;
  readonly provider?: readonly string[] | null;
  readonly wakeMode?: WakeMode;
  readonly adapters?: readonly WakeAdapter[];
  readonly runProcess?: ProcessRunner;
  readonly timeoutMs?: number;
}

export interface WakeAdapter {
  readonly cli: AgentCli;
  readonly name: string;
  readonly command: string;
  detectEnv(env: NodeJS.ProcessEnv, cwd?: string): AgentIdentity | null;
  launchArgs?(options: LaunchArgsOptions): readonly string[];
  wake(
    target: AgentIdentity,
    message: string,
    options?: WakeOptions,
  ): Promise<WakeResult>;
}

export interface SpawnAgentOptions {
  readonly cli: string;
  readonly prompt?: string;
  readonly name?: string;
  readonly dir?: string;
  readonly args?: readonly string[];
  readonly launchScript?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly stateDir?: string;
  readonly configDir?: string;
  readonly provider?: readonly string[] | null;
  readonly timeoutMs?: number;
  readonly runProcess?: ProcessRunner;
  readonly adapters?: readonly WakeAdapter[];
  readonly waitForRegistrationMs?: number;
  readonly pollIntervalMs?: number;
  readonly isPidAlive?: (pid: number) => boolean;
}

export interface SpawnAgentResult {
  readonly cli: AgentCli;
  readonly command: readonly string[];
  readonly directory: string;
  readonly agent: RegisteredAgent | null;
}

export interface SendMessageOptions {
  readonly to: string;
  readonly text?: string;
  readonly ack?: boolean;
  readonly from?: string;
  readonly stateDir?: string;
  readonly configDir?: string;
  readonly provider?: readonly string[] | null;
  readonly timeoutMs?: number;
  readonly env?: NodeJS.ProcessEnv;
  readonly wakeMode?: WakeMode;
  readonly adapters?: readonly WakeAdapter[];
  readonly runProcess?: ProcessRunner;
  readonly isPidAlive?: (pid: number) => boolean;
}

export interface SendMessageResult {
  readonly agent: RegisteredAgent;
  readonly subagent: string | null;
  readonly line: string;
  readonly wake: WakeResult;
}

export function toAgentLease(
  agent: RegisteredAgent,
  options?: {
    readonly ttlMs?: number;
    readonly nowMs?: number;
    readonly host?: string;
  },
): AgentLease {
  const nowMs = options?.nowMs ?? Date.now();
  const ttlMs = options?.ttlMs ?? 5 * 60_000;
  return AgentLeaseSchema.parse({
    holderId: agent.id,
    cli: agent.cli,
    pid: agent.pid,
    host: options?.host,
    startedAt: agent.registeredAt,
    expiresAt: new Date(nowMs + ttlMs).toISOString(),
  });
}
