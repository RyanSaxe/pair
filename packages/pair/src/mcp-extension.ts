import type {
  PairMcpExtension,
  PairMcpExtensionContext,
} from "@ryansaxe/pair-mcp";
import { NamespaceSchema } from "@ryansaxe/pair-protocol";
import type { LivenessState } from "@ryansaxe/pair-protocol";
import { z } from "zod";
import type { PairSessionStore } from "./session-store.ts";
import { SessionPhaseSchema } from "./workflow.ts";
import type { SessionPhase } from "./workflow.ts";

export interface CreatePairMcpExtensionOptions {
  readonly sessions: PairSessionStore;
}

export const GetPlanToolShape = {
  sessionId: z.string().min(1).optional(),
  collectionId: z.string().min(1).optional(),
};
export const GetPlanToolInputSchema = z.object(GetPlanToolShape);
export type GetPlanToolInput = z.input<typeof GetPlanToolInputSchema>;

export const ListPairSessionsToolShape = {
  namespace: NamespaceSchema.optional(),
  phase: SessionPhaseSchema.optional(),
  includeArchived: z.boolean().optional(),
};
export const ListPairSessionsToolInputSchema = z.object(
  ListPairSessionsToolShape,
);
export type ListPairSessionsToolInput = z.input<
  typeof ListPairSessionsToolInputSchema
>;

export interface ListedPairSessionSummary {
  readonly id: string;
  readonly collectionId: string;
  readonly title: string;
  readonly namespace: string;
  readonly round: number;
  readonly phase: SessionPhase;
  readonly liveness: LivenessState;
  readonly archived: boolean;
  readonly href: string;
  readonly url: string;
  readonly updatedAt: string;
}

interface TextToolResult {
  readonly [key: string]: unknown;
  readonly isError?: boolean;
  readonly content: Array<{ readonly type: "text"; readonly text: string }>;
}

function toJsonResult(value: unknown): TextToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
  };
}

function toErrorResult(error: unknown): TextToolResult {
  const message = error instanceof Error ? error.message : String(error);
  return {
    isError: true,
    content: [{ type: "text", text: message }],
  };
}

function listPairSessions(
  sessions: PairSessionStore,
  baseUrl: string,
  rawInput: ListPairSessionsToolInput,
): { readonly sessions: ListedPairSessionSummary[] } {
  const input = ListPairSessionsToolInputSchema.parse(rawInput);
  const cleanBase = baseUrl.replace(/\/+$/, "");
  const all = sessions.listSessions();
  const filtered: ListedPairSessionSummary[] = [];

  for (const session of all) {
    if (input.namespace && session.namespace !== input.namespace) continue;
    if (input.phase && session.phase !== input.phase) continue;
    if (session.archived && input.includeArchived !== true) continue;
    const href = `/s/${encodeURIComponent(session.id)}/agreed`;
    filtered.push({
      id: session.id,
      collectionId: session.id,
      title: session.title,
      namespace: session.namespace,
      round: session.round,
      phase: session.phase,
      liveness: sessions.getSessionLiveness(session),
      archived: session.archived,
      href,
      url: cleanBase ? `${cleanBase}${href}` : href,
      updatedAt: session.updatedAt,
    });
  }

  return { sessions: filtered };
}

function getPlanForSession(
  sessions: PairSessionStore,
  rawInput: GetPlanToolInput,
): TextToolResult {
  try {
    const input = GetPlanToolInputSchema.parse(rawInput);
    const id = input.sessionId ?? input.collectionId;
    if (!id) {
      throw new Error(
        'Provide "sessionId" (or "collectionId") when calling get_plan.',
      );
    }
    const result = sessions.buildPlanBundle(id);
    return toJsonResult(result);
  } catch (error) {
    return toErrorResult(error);
  }
}

export function createPairMcpExtension(
  options: CreatePairMcpExtensionOptions,
): PairMcpExtension {
  const { sessions } = options;

  return {
    id: "pair",
    register(ctx: PairMcpExtensionContext): void {
      ctx.mcpServer.registerTool(
        "get_plan",
        {
          title: "Get Plan Bundle",
          description:
            "Validate zero open decisions in a pair Plan-phase session and return the standalone PlanBundle plus handoff prompt.",
          inputSchema: GetPlanToolShape,
        },
        (args) => getPlanForSession(sessions, args),
      );

      ctx.mcpServer.registerTool(
        "list_pair_sessions",
        {
          title: "List Pair Sessions",
          description:
            "List pair review sessions with their round, phase, liveness, and browser URL.",
          inputSchema: ListPairSessionsToolShape,
        },
        (args) => {
          try {
            return toJsonResult(listPairSessions(sessions, ctx.baseUrl, args));
          } catch (error) {
            return toErrorResult(error);
          }
        },
      );
    },
  };
}
