import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type {
  HubRpcHandler,
  HubRpcRequest,
  HubRpcResponse,
  PairServerHandle,
} from "@ryansaxe/pair-server";
import {
  getAncestorPids,
  getErrorCode,
  isProcessAlive,
} from "@ryansaxe/pair-wake";
import { z } from "zod";
import { buildComponentReference } from "./component-reference.ts";
import {
  HANDLER_TOOL_SPECS_BY_NAME,
  defaultReferencesDir,
} from "./tool-registry.ts";
import {
  LEASE_HEARTBEAT_INTERVAL_MS,
  renewRunningAgentLeases,
} from "./tool-helpers.ts";
import type { PairToolHandlers } from "./tool-schemas.ts";
import { createToolHandlers } from "./tools.ts";

const RPC_TIMEOUT_MS = 60_000;
const SESSION_REAP_INTERVAL_MS = 60_000;

const RpcCallerSchema = z.object({
  clientId: z.string().min(1),
  pid: z.number().int().positive(),
  cwd: z.string().min(1),
  ancestorPids: z.array(z.number().int().positive()),
  env: z.record(z.string(), z.string()),
  baseUrl: z.string().optional(),
  phoneBaseUrl: z.string().optional(),
});

const RpcToolCallParamsSchema = z.object({
  tool: z.string().min(1),
  args: z.unknown().optional(),
  caller: RpcCallerSchema,
});

const RpcCloseParamsSchema = z.object({
  clientId: z.string().min(1),
});

const RpcComponentRefParamsSchema = z.object({
  component: z.string().optional(),
});

const RpcContentBlockSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), text: z.string() }),
  z.object({
    type: z.literal("image"),
    data: z.string(),
    mimeType: z.string(),
  }),
]);

const RpcCallToolResultSchema = z.object({
  isError: z.boolean().optional(),
  content: z.array(RpcContentBlockSchema),
});

type RpcCallerContext = z.infer<typeof RpcCallerSchema>;

interface DaemonRpcSession {
  readonly pid: number;
  readonly handlers: PairToolHandlers;
}

export interface DaemonMcpRpcController {
  readonly rpcHandler: HubRpcHandler;
  readonly stop: () => void;
}

export interface CreateDaemonMcpRpcOptions {
  readonly hub: PairServerHandle;
  readonly referencesDir?: string;
  readonly upstreamTimeoutMs?: number;
  readonly unconfiguredWakeHint?: string;
}

export interface CreateDaemonProxyOptions {
  readonly baseUrl: string;
  readonly phoneBaseUrl?: string;
  readonly env: NodeJS.ProcessEnv;
  readonly ensureFreshDaemon: (force?: boolean) => Promise<void>;
  readonly getRpcToken: () => string | undefined;
  readonly ancestorPids?: readonly number[];
  readonly callerPid?: number;
  readonly callerCwd?: string;
}

export interface DaemonRpcExecutor {
  readonly callTool: (tool: string, args?: unknown) => Promise<CallToolResult>;
  readonly getComponentReference: (component?: string) => Promise<string>;
  readonly close: () => Promise<void> | void;
}

function serializeEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === "string") out[key] = value;
  }
  return out;
}

export function createDaemonMcpRpcHandler(
  options: CreateDaemonMcpRpcOptions,
): DaemonMcpRpcController {
  const sessions = new Map<string, DaemonRpcSession>();
  const referencesDir = options.referencesDir ?? defaultReferencesDir();
  const componentsPath = path.join(referencesDir, "components.md");

  const reapDeadSessions = (): void => {
    for (const [clientId, session] of sessions) {
      if (!isProcessAlive(session.pid)) {
        session.handlers.releaseLeases();
        sessions.delete(clientId);
      }
    }
  };
  const reapTimer = setInterval(reapDeadSessions, SESSION_REAP_INTERVAL_MS);
  reapTimer.unref();

  renewRunningAgentLeases(options.hub);
  const renewTimer = setInterval(
    () => renewRunningAgentLeases(options.hub),
    LEASE_HEARTBEAT_INTERVAL_MS,
  );
  renewTimer.unref();

  const getOrCreateSession = (caller: RpcCallerContext): DaemonRpcSession => {
    const existing = sessions.get(caller.clientId);
    if (existing) return existing;
    const handlers = createToolHandlers({
      hub: options.hub,
      baseUrl: caller.baseUrl ?? options.hub.url,
      phoneBaseUrl: caller.phoneBaseUrl,
      upstreamTimeoutMs: options.upstreamTimeoutMs,
      env: caller.env,
      ancestorPids: caller.ancestorPids,
      callerPid: caller.pid,
      callerCwd: caller.cwd,
      allowDefaultAgentsFallback: true,
      unconfiguredWakeHint: options.unconfiguredWakeHint,
    });
    const created: DaemonRpcSession = { pid: caller.pid, handlers };
    sessions.set(caller.clientId, created);
    return created;
  };

  const rpcHandler: HubRpcHandler = async (
    request: HubRpcRequest,
  ): Promise<HubRpcResponse> => {
    try {
      if (request.method === "mcp/call") {
        const parsed = RpcToolCallParamsSchema.parse(request.params);
        const spec = HANDLER_TOOL_SPECS_BY_NAME.get(parsed.tool);
        if (!spec) {
          return {
            ok: false,
            statusCode: 200,
            error: `Unknown MCP RPC tool "${parsed.tool}".`,
          };
        }
        const session = getOrCreateSession(parsed.caller);
        const result = await spec.invoke(session.handlers, parsed.args);
        return { ok: true, result };
      }
      if (request.method === "mcp/component_reference") {
        const parsed = RpcComponentRefParamsSchema.parse(request.params ?? {});
        const markdown = readFileSync(componentsPath, "utf8");
        return {
          ok: true,
          result: buildComponentReference(markdown, parsed.component),
        };
      }
      if (request.method === "mcp/close") {
        const parsed = RpcCloseParamsSchema.parse(request.params);
        const session = sessions.get(parsed.clientId);
        if (session) {
          session.handlers.releaseLeases();
          sessions.delete(parsed.clientId);
        }
        return { ok: true, result: { closed: true } };
      }
      return {
        ok: false,
        statusCode: 400,
        error: `Unknown RPC method "${request.method}".`,
      };
    } catch (error) {
      return {
        ok: false,
        statusCode: 200,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  };

  return {
    rpcHandler,
    stop: (): void => {
      clearInterval(reapTimer);
      clearInterval(renewTimer);
      sessions.clear();
    },
  };
}

interface RawHttpRpcResult {
  readonly statusCode: number;
  readonly body: unknown;
}

async function postSystemRpc(options: {
  readonly baseUrl: string;
  readonly token?: string;
  readonly method: string;
  readonly params: unknown;
  readonly timeoutMs?: number;
}): Promise<RawHttpRpcResult> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  if (options.token) headers["x-pair-rpc-token"] = options.token;

  let res: Response;
  try {
    res = await fetch(new URL("/api/system/rpc", options.baseUrl), {
      method: "POST",
      headers,
      body: JSON.stringify({
        method: options.method,
        params: options.params,
      }),
      signal: AbortSignal.timeout(options.timeoutMs ?? RPC_TIMEOUT_MS),
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "TimeoutError") {
      throw new Error(`Pair hub RPC "${options.method}" timed out.`, {
        cause: error,
      });
    }
    throw error;
  }

  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = text.length > 0 ? JSON.parse(text) : null;
  } catch {
    parsed = { ok: false, error: text || "Invalid JSON RPC response." };
  }
  return { statusCode: res.status, body: parsed };
}

function isRetryableRpcTransportError(error: unknown): boolean {
  const code =
    getErrorCode(error) ??
    getErrorCode(error instanceof Error ? error.cause : undefined);
  return (
    code === "ECONNREFUSED" ||
    code === "ECONNRESET" ||
    code === "EPIPE" ||
    code === "UND_ERR_SOCKET" ||
    code === "UND_ERR_CLOSED"
  );
}

function unwrapRpcResult(raw: RawHttpRpcResult): unknown {
  const rec = raw.body && typeof raw.body === "object" ? raw.body : null;
  if (raw.statusCode >= 400) {
    const errText = rec ? Reflect.get(rec, "error") : undefined;
    throw new Error(
      typeof errText === "string"
        ? errText
        : `Pair hub RPC failed with HTTP ${raw.statusCode}.`,
    );
  }
  if (!rec || Reflect.get(rec, "ok") !== true) {
    const errText = rec ? Reflect.get(rec, "error") : undefined;
    throw new Error(
      typeof errText === "string" ? errText : "Pair hub RPC failed.",
    );
  }
  return Reflect.get(rec, "result");
}

export function createDaemonProxyExecutor(
  options: CreateDaemonProxyOptions,
): DaemonRpcExecutor {
  const clientId = `rpc-${randomUUID().slice(0, 12)}`;
  const callerPid = options.callerPid ?? process.pid;
  const callerCwd = options.callerCwd ?? process.cwd();
  const ancestorPids = options.ancestorPids
    ? [...options.ancestorPids]
    : [...getAncestorPids(callerPid)];
  const caller: RpcCallerContext = {
    clientId,
    pid: callerPid,
    cwd: callerCwd,
    ancestorPids,
    env: serializeEnv(options.env),
    baseUrl: options.baseUrl,
    ...(options.phoneBaseUrl ? { phoneBaseUrl: options.phoneBaseUrl } : {}),
  };

  const executeRpc = async (
    method: string,
    params: unknown,
  ): Promise<unknown> => {
    await options.ensureFreshDaemon();
    const attempt = async (): Promise<RawHttpRpcResult> =>
      postSystemRpc({
        baseUrl: options.baseUrl,
        token: options.getRpcToken(),
        method,
        params,
      });

    try {
      const res = await attempt();
      if (res.statusCode === 401) {
        await options.ensureFreshDaemon(true);
        return unwrapRpcResult(await attempt());
      }
      return unwrapRpcResult(res);
    } catch (error) {
      if (!isRetryableRpcTransportError(error)) throw error;
      await options.ensureFreshDaemon(true);
      return unwrapRpcResult(await attempt());
    }
  };

  return {
    callTool: async (tool, args): Promise<CallToolResult> => {
      const raw = await executeRpc("mcp/call", { tool, args, caller });
      return RpcCallToolResultSchema.parse(raw);
    },
    getComponentReference: async (component): Promise<string> => {
      const raw = await executeRpc("mcp/component_reference", { component });
      return z.string().parse(raw);
    },
    close: async (): Promise<void> => {
      try {
        await postSystemRpc({
          baseUrl: options.baseUrl,
          token: options.getRpcToken(),
          method: "mcp/close",
          params: { clientId },
          timeoutMs: 1_500,
        });
      } catch {
        // Best-effort lease release on client close.
      }
    },
  };
}
