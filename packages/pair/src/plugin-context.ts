import type { ThemeConfig } from "@ryansaxe/pair-protocol";
import type { OverlayConfig } from "@ryansaxe/pair-protocol/overlay-types";
import { HttpError, sendJson } from "@ryansaxe/pair-server";
import type {
  PairStore,
  PluginRouteContext,
  SseBroker,
  TsxCompiler,
} from "@ryansaxe/pair-server";
import { ZodError } from "zod";
import { PlanSnapshotError } from "./plan-bundle.ts";
import { RoundAdvanceError } from "./round-guards.ts";
import { ReviewerProposalError } from "./proposal-helpers.ts";
import type { PairSessionStore } from "./session-store.ts";
import type { PairSession } from "./session-types.ts";

export type PairMutationKind =
  | "session:created"
  | "agreed:updated"
  | "round:created"
  | "page:upserted"
  | "phase:updated"
  | "proposal:created"
  | "proposal:updated";

export interface PairMutationEvent {
  readonly kind: PairMutationKind;
  readonly session: PairSession;
}

export interface PluginState {
  readonly sessions: PairSessionStore;
  readonly overlayScriptUrl: string;
  readonly onMutate?: (event: PairMutationEvent) => void;
  configDir?: string;
  env?: NodeJS.ProcessEnv;
  tsxCompiler: TsxCompiler;
  pairStore: PairStore | null;
  sse: SseBroker | null;
  getTheme: () => Partial<ThemeConfig> | undefined;
  getOverlayPrefs: () => OverlayConfig["overlayPrefs"];
}

export function emitMutation(
  state: PluginState,
  kind: PairMutationKind,
  session: PairSession,
): void {
  state.sse?.broadcast("collection:updated", {
    collectionId: session.id,
    sessionId: session.id,
    round: session.round,
    phase: session.phase,
    kind,
  });
  state.onMutate?.({ kind, session });
}

export function announceLatestProposal(
  state: PluginState,
  session: PairSession,
): void {
  const latest = state.sessions
    .buildSessionNotifications(session)
    .find((item) => item.category === "proposal" && item.unread);
  if (latest) state.sse?.broadcast("notification:created", latest);
}

function statusForMessage(message: string): number {
  if (message.startsWith("Invalid sessionId")) return 400;
  return message.includes("not found") ? 404 : 500;
}

function toErrorResponse(error: unknown): {
  readonly status: number;
  readonly body: Readonly<Record<string, unknown>>;
} {
  if (error instanceof PlanSnapshotError) {
    const { statusCode, message, openDecisionCount, phase } = error;
    return {
      status: statusCode,
      body: { error: message, openDecisionCount, phase },
    };
  }
  if (
    error instanceof RoundAdvanceError ||
    error instanceof ReviewerProposalError ||
    error instanceof HttpError
  ) {
    return { status: error.statusCode, body: { error: error.message } };
  }
  if (error instanceof ZodError) {
    const message = error.issues[0]?.message ?? "Validation failed.";
    return { status: 400, body: { error: message } };
  }
  const message =
    error instanceof Error ? error.message : "Internal server error.";
  return {
    status: error instanceof SyntaxError ? 400 : statusForMessage(message),
    body: { error: message },
  };
}

/** Handles one route; `false` leaves the request to the hub's own routes. */
type RouteHandler = (
  state: PluginState,
  ctx: PluginRouteContext,
  params: readonly string[],
) => Promise<boolean | void> | boolean | void;

export interface PairRoute {
  readonly method: string;
  readonly pattern: RegExp;
  readonly handle: RouteHandler;
}

function decodeParams(match: RegExpExecArray): string[] {
  try {
    return match.slice(1).map((raw) => decodeURIComponent(raw ?? ""));
  } catch {
    throw new HttpError(400, "Malformed URL segment.");
  }
}

export async function dispatchRoutes(
  routes: readonly PairRoute[],
  state: PluginState,
  ctx: PluginRouteContext,
): Promise<boolean> {
  for (const { method, pattern, handle } of routes) {
    const match = method === ctx.method ? pattern.exec(ctx.pathname) : null;
    if (!match) continue;
    try {
      return (await handle(state, ctx, decodeParams(match))) !== false;
    } catch (error) {
      const { status, body } = toErrorResponse(error);
      sendJson(ctx.res, status, body);
      return true;
    }
  }
  return false;
}
