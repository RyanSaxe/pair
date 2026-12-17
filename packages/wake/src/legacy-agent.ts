import { z } from "zod";
import { RegisteredAgentSchema } from "./types.ts";
import type { AgentCli, AgentIdentity, RegisteredAgent } from "./types.ts";

const LegacyHarnessSchema = z.enum([
  "antigravity",
  "claude-code",
  "claude",
  "codex",
  "opencode",
  "pi",
  "copilot",
  "generic",
]);
type LegacyHarness = z.infer<typeof LegacyHarnessSchema>;

const LegacyTargetSchema = z.object({
  harness: LegacyHarnessSchema,
  conversation: z.string().min(1).optional(),
  address: z.string().min(1).optional(),
  token: z.string().min(1).optional(),
  agentapi: z.string().min(1).optional(),
  socket: z.string().min(1).optional(),
  thread: z.string().min(1).optional(),
  session: z.string().min(1).optional(),
  sessionId: z.string().min(1).optional(),
  url: z.string().min(1).optional(),
  port: z.number().int().positive().optional(),
  sdk: z.string().min(1).optional(),
  subagent: z.string().min(1).optional(),
  id: z.string().min(1).optional(),
});
type LegacyTarget = z.infer<typeof LegacyTargetSchema>;

const LegacyRegisteredAgentSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  cli: LegacyHarnessSchema.optional(),
  directory: z.string().min(1),
  branch: z.string().nullable().optional().default(null),
  pid: z.number().int().positive(),
  processStart: z.string().optional(),
  target: LegacyTargetSchema,
  registeredAt: z.string().datetime(),
});

export function canonicalAgentId(identity: AgentIdentity): string {
  const prefix = `${identity.cli}:`;
  return identity.id.startsWith(prefix)
    ? identity.id
    : `${prefix}${identity.id}`;
}

function normalizeLegacyCli(harness: LegacyHarness): AgentCli {
  return harness === "claude" ? "claude-code" : harness;
}

interface LegacyIdentityContext {
  readonly target: LegacyTarget;
  readonly pid: number;
  readonly cwd: string;
}

type LegacyIdentityBuilder = (
  ctx: LegacyIdentityContext,
) => AgentIdentity | null;

const LEGACY_IDENTITY_BUILDERS: Record<AgentCli, LegacyIdentityBuilder> = {
  antigravity: ({ target, pid, cwd }) => {
    if (!target.conversation) return null;
    return {
      cli: "antigravity",
      id: target.conversation,
      conversationId: target.conversation,
      address: target.address,
      token: target.token,
      agentapi: target.agentapi,
      pid,
      cwd,
    };
  },
  "claude-code": ({ target, pid, cwd }) => {
    const sessionId = target.session ?? target.sessionId;
    const id = sessionId ?? target.socket;
    if (!id) return null;
    return {
      cli: "claude-code",
      id,
      sessionId,
      socket: target.socket,
      token: target.token,
      pid,
      cwd,
    };
  },
  codex: ({ target, pid, cwd }) => {
    const threadId = target.thread;
    const sessionId = target.session ?? target.sessionId ?? threadId;
    const id = threadId ?? sessionId ?? target.socket;
    if (!id) return null;
    return {
      cli: "codex",
      id,
      sessionId,
      threadId,
      socket: target.socket,
      pid,
      cwd,
    };
  },
  opencode: ({ target, pid, cwd }) => {
    const sessionId = target.session ?? target.sessionId;
    const id = sessionId ?? target.socket ?? target.url;
    if (!id) return null;
    return {
      cli: "opencode",
      id,
      sessionId,
      socket: target.socket,
      url: target.url,
      subagent: target.subagent,
      pid,
      cwd,
    };
  },
  pi: ({ target, pid, cwd }) => {
    const sessionId = target.session ?? target.sessionId;
    const id = sessionId ?? target.socket;
    if (!id) return null;
    return {
      cli: "pi",
      id,
      sessionId,
      socket: target.socket,
      pid,
      cwd,
    };
  },
  copilot: ({ target, pid, cwd }) => {
    const sessionId = target.sessionId ?? target.session;
    const id = sessionId ?? target.socket;
    if (!id) return null;
    return {
      cli: "copilot",
      id,
      sessionId,
      port: target.port,
      sdk: target.sdk,
      socket: target.socket,
      pid,
      cwd,
    };
  },
  generic: ({ target, pid, cwd }) => {
    const id = target.id ?? target.session ?? target.socket;
    if (!id) return null;
    return {
      cli: "generic",
      id,
      socket: target.socket,
      pid,
      cwd,
    };
  },
};

function parseLegacyV0Agent(raw: unknown): RegisteredAgent | null {
  const parsed = LegacyRegisteredAgentSchema.safeParse(raw);
  if (!parsed.success) return null;

  const legacy = parsed.data;
  const cli = normalizeLegacyCli(legacy.target.harness);
  if (legacy.cli !== undefined && normalizeLegacyCli(legacy.cli) !== cli) {
    return null;
  }

  const identity = LEGACY_IDENTITY_BUILDERS[cli]({
    target: legacy.target,
    pid: legacy.pid,
    cwd: legacy.directory,
  });
  if (!identity) return null;

  const normalized = RegisteredAgentSchema.safeParse({
    id: canonicalAgentId(identity),
    name: legacy.name,
    cli,
    directory: legacy.directory,
    branch: legacy.branch ?? null,
    pid: legacy.pid,
    identity,
    registeredAt: legacy.registeredAt,
  });
  return normalized.success ? normalized.data : null;
}

export function parseRegisteredAgentData(raw: unknown): RegisteredAgent | null {
  const v1 = RegisteredAgentSchema.safeParse(raw);
  if (v1.success) return v1.data;
  return parseLegacyV0Agent(raw);
}
