import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type {
  HubRpcHandler,
  HubRpcRequest,
  HubRpcResponse,
  PairServerHandle,
} from "@ryansaxe/pair-server";
import { getAncestorPids } from "@ryansaxe/pair-wake";
import { z } from "zod";
import { buildComponentReference } from "./component-reference.ts";
import { createToolHandlers } from "./tools.ts";
import {
  AskUserToolInputSchema,
  AttachUrlToolInputSchema,
  CreateArtifactToolInputSchema,
  CreateCollectionToolInputSchema,
  ListArtifactsToolInputSchema,
  ListCollectionsToolInputSchema,
  ReadArtifactToolInputSchema,
  ReadFeedbackToolInputSchema,
  ReadThreadToolInputSchema,
  ReplyFeedbackToolInputSchema,
  ReplyThreadToolInputSchema,
  SearchAllToolInputSchema,
  SetStatusToolInputSchema,
  UpdateArtifactToolInputSchema,
  UpdateCollectionToolInputSchema,
} from "./tool-schemas.ts";
import type { PairToolHandlers } from "./tool-schemas.ts";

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

function defaultReferencesDir(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(currentDir, "..", "references");
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code =
      typeof error === "object" && error !== null
        ? Reflect.get(error, "code")
        : undefined;
    return code === "EPERM";
  }
}

function serializeEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === "string") out[key] = value;
  }
  return out;
}

function toJsonCallResult(value: unknown): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
  };
}

type ToolInvoker = (
  handlers: PairToolHandlers,
  args: unknown,
) => Promise<CallToolResult>;

const TOOL_DISPATCH_TABLE: ReadonlyMap<string, ToolInvoker> = new Map<
  string,
  ToolInvoker
>([
  [
    "create_artifact",
    async (h, a) =>
      toJsonCallResult(
        await h.create_artifact(CreateArtifactToolInputSchema.parse(a)),
      ),
  ],
  [
    "update_artifact",
    async (h, a) =>
      toJsonCallResult(
        await h.update_artifact(UpdateArtifactToolInputSchema.parse(a)),
      ),
  ],
  [
    "create_collection",
    async (h, a) =>
      toJsonCallResult(
        await h.create_collection(CreateCollectionToolInputSchema.parse(a)),
      ),
  ],
  [
    "update_collection",
    async (h, a) =>
      toJsonCallResult(
        await h.update_collection(UpdateCollectionToolInputSchema.parse(a)),
      ),
  ],
  [
    "read_artifact",
    async (h, a) =>
      toJsonCallResult(
        await h.read_artifact(ReadArtifactToolInputSchema.parse(a)),
      ),
  ],
  [
    "attach_url",
    async (h, a) =>
      toJsonCallResult(await h.attach_url(AttachUrlToolInputSchema.parse(a))),
  ],
  [
    "read_feedback",
    async (h, a) => {
      const res = await h.read_feedback(ReadFeedbackToolInputSchema.parse(a));
      return { content: [...res.content] };
    },
  ],
  [
    "reply_feedback",
    async (h, a) =>
      toJsonCallResult(
        await h.reply_feedback(ReplyFeedbackToolInputSchema.parse(a)),
      ),
  ],
  [
    "read_thread",
    async (h, a) =>
      toJsonCallResult(await h.read_thread(ReadThreadToolInputSchema.parse(a))),
  ],
  [
    "reply_thread",
    async (h, a) =>
      toJsonCallResult(
        await h.reply_thread(ReplyThreadToolInputSchema.parse(a)),
      ),
  ],
  [
    "ask_user",
    async (h, a) =>
      toJsonCallResult(await h.ask_user(AskUserToolInputSchema.parse(a))),
  ],
  [
    "list_artifacts",
    async (h, a) =>
      toJsonCallResult(
        await h.list_artifacts(
          a === undefined ? undefined : ListArtifactsToolInputSchema.parse(a),
        ),
      ),
  ],
  [
    "list_collections",
    async (h, a) =>
      toJsonCallResult(
        await h.list_collections(
          a === undefined ? undefined : ListCollectionsToolInputSchema.parse(a),
        ),
      ),
  ],
  [
    "search_all",
    async (h, a) =>
      toJsonCallResult(
        await h.search_all(
          a === undefined ? undefined : SearchAllToolInputSchema.parse(a),
        ),
      ),
  ],
  [
    "set_status",
    async (h, a) =>
      toJsonCallResult(await h.set_status(SetStatusToolInputSchema.parse(a))),
  ],
]);

export function createDaemonMcpRpcHandler(
  options: CreateDaemonMcpRpcOptions,
): DaemonMcpRpcController {
  const sessions = new Map<string, DaemonRpcSession>();
  const referencesDir = options.referencesDir ?? defaultReferencesDir();
  const componentsPath = path.join(referencesDir, "components.md");

  const reapDeadSessions = (): void => {
    for (const [clientId, session] of sessions) {
      if (!isPidAlive(session.pid)) {
        session.handlers.releaseLeases();
        sessions.delete(clientId);
      }
    }
  };
  const reapTimer = setInterval(reapDeadSessions, SESSION_REAP_INTERVAL_MS);
  reapTimer.unref();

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
        const invoker = TOOL_DISPATCH_TABLE.get(parsed.tool);
        if (!invoker) {
          return {
            ok: false,
            statusCode: 200,
            error: `Unknown MCP RPC tool "${parsed.tool}".`,
          };
        }
        const session = getOrCreateSession(parsed.caller);
        const result = await invoker(session.handlers, parsed.args);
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
      sessions.clear();
    },
  };
}

interface RawHttpRpcResult {
  readonly statusCode: number;
  readonly body: unknown;
}

function postSystemRpc(options: {
  readonly baseUrl: string;
  readonly token?: string;
  readonly method: string;
  readonly params: unknown;
  readonly timeoutMs?: number;
}): Promise<RawHttpRpcResult> {
  const payload = JSON.stringify({
    method: options.method,
    params: options.params,
  });
  const targetUrl = new URL("/api/system/rpc", options.baseUrl);
  return new Promise((resolve, reject) => {
    const headers: Record<string, string | number> = {
      "content-type": "application/json",
      "content-length": Buffer.byteLength(payload),
    };
    if (options.token) headers["x-pair-rpc-token"] = options.token;

    const req = http.request(
      targetUrl,
      {
        method: "POST",
        timeout: options.timeoutMs ?? RPC_TIMEOUT_MS,
        headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer | string) => {
          chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
        });
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let parsed: unknown = null;
          try {
            parsed = text.length > 0 ? JSON.parse(text) : null;
          } catch {
            parsed = { ok: false, error: text || "Invalid JSON RPC response." };
          }
          resolve({ statusCode: res.statusCode ?? 500, body: parsed });
        });
        res.on("error", reject);
      },
    );
    req.on("timeout", () => {
      req.destroy(new Error(`Pair hub RPC "${options.method}" timed out.`));
    });
    req.on("error", reject);
    req.end(payload);
  });
}

function isRetryableRpcTransportError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = Reflect.get(error, "code");
  return (
    code === "ECONNREFUSED" ||
    code === "ECONNRESET" ||
    code === "EPIPE" ||
    code === "UND_ERR_SOCKET"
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
