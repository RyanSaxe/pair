import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { wakeCodexDaemon } from "./codex-daemon.ts";
import {
  defaultRunProcess,
  getErrorMessage,
  isExecTimeoutError,
  isProcessAlive,
} from "./process.ts";
import { sendSocketLines, sendSocketRequest } from "./socket.ts";
import type { SocketSendResult } from "./socket.ts";
import type {
  AgentCli,
  AgentIdentity,
  LaunchArgsOptions,
  WakeAdapter,
  WakeOptions,
  WakeResult,
} from "./types.ts";

const DEFAULT_HTTP_TIMEOUT_MS = 3000;
const DEFAULT_EXEC_TIMEOUT_MS = 30_000;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

type StringIdentityField =
  | "id"
  | "sessionId"
  | "threadId"
  | "conversationId"
  | "socket"
  | "url"
  | "token"
  | "address"
  | "agentapi";

interface EnvDetectSpec {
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

interface AdapterSpec {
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

function firstEnv(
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

function extractSocketPid(socketPath: string | undefined): number | undefined {
  if (!socketPath) return undefined;
  const match = /(?:^|[\\/])(\d+)\.sock$/i.exec(socketPath.trim());
  return parsePositivePid(match?.[1]);
}

function endOptions(args?: readonly string[]): readonly string[] {
  return args && args.length > 0 ? [...args, "--"] : [];
}

function wakeDelivered(
  cli: AgentCli,
  via: string,
  steerable = true,
): WakeResult {
  return { ok: true, mode: "delivered", cli, via, steerable };
}

function wakeFailed(cli: AgentCli, reason: string): WakeResult {
  return { ok: false, mode: "failed", cli, reason };
}

function wakeUnavailable(cli: AgentCli, reason: string): WakeResult {
  return { ok: false, mode: "unavailable", cli, reason };
}

function socketToWake(
  cli: AgentCli,
  via: string,
  result: SocketSendResult,
): WakeResult {
  return result.ok
    ? wakeDelivered(cli, via, true)
    : wakeFailed(cli, result.reason);
}

async function wakeSocket(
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

function defineWakeAdapter(spec: AdapterSpec): WakeAdapter {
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

async function postLoopbackJson(input: {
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

function parseAgentApiError(raw: string): string {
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

const COPILOT_SDK_WAKE_SCRIPT = [
  'import { pathToFileURL } from "node:url";',
  "const [sdk, port, sessionId, mode, prompt] = process.argv.slice(1);",
  "const { CopilotClient, approveAll } = await import(pathToFileURL(sdk).href);",
  "const client = new CopilotClient({",
  '  connection: { kind: "uri", url: `http://127.0.0.1:${port}` },',
  '  logLevel: "error",',
  "});",
  "await client.start();",
  "try {",
  "  const session = await client.resumeSession(sessionId, {",
  "    onPermissionRequest: approveAll,",
  "  });",
  "  await session.send({ prompt, mode });",
  "} finally {",
  "  await client.stop();",
  "}",
].join("\n");

async function wakeCopilotSdk(
  config: {
    readonly sessionId: string;
    readonly port: number;
    readonly sdk: string;
  },
  message: string,
  options?: WakeOptions,
): Promise<WakeResult> {
  const run = options?.runProcess ?? defaultRunProcess;
  const runOpts = {
    env: options?.env ?? process.env,
    timeoutMs: options?.timeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS,
  };
  const send = (mode: "immediate" | "enqueue") =>
    run(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        COPILOT_SDK_WAKE_SCRIPT,
        "--",
        config.sdk,
        String(config.port),
        config.sessionId,
        mode,
        message,
      ],
      runOpts,
    );
  try {
    await send("immediate");
    return wakeDelivered("copilot", "immediate", true);
  } catch {
    try {
      await send("enqueue");
      return wakeDelivered("copilot", "enqueue", false);
    } catch (err) {
      return wakeFailed("copilot", getErrorMessage(err));
    }
  }
}

function defaultCodexSocket(env: NodeJS.ProcessEnv): string {
  const codexHome =
    firstEnv(env, ["CODEX_HOME"]) ?? path.join(os.homedir(), ".codex");
  return path.join(codexHome, "app-server-control", "app-server-control.sock");
}

async function wakeCodexQueue(
  threadId: string,
  message: string,
  options?: WakeOptions,
): Promise<WakeResult> {
  const run = options?.runProcess ?? defaultRunProcess;
  try {
    await run("codex", ["queue", "--thread", threadId, "--message", message], {
      env: options?.env ?? process.env,
      timeoutMs: options?.timeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS,
    });
    return wakeDelivered("codex", "queue", false);
  } catch (err) {
    return wakeFailed("codex", getErrorMessage(err));
  }
}

async function wakeCodexThread(
  target: AgentIdentity & { readonly threadId: string },
  message: string,
  options?: WakeOptions,
): Promise<WakeResult> {
  const tryDaemon =
    !options?.runProcess || Boolean(target.socket && existsSync(target.socket));
  if (tryDaemon) {
    const socketPath =
      target.socket ?? defaultCodexSocket(options?.env ?? process.env);
    const daemonResult = await wakeCodexDaemon({
      threadId: target.threadId,
      socketPath,
      message,
      timeoutMs: options?.timeoutMs,
    });
    if (daemonResult) return daemonResult;
  }
  return wakeCodexQueue(target.threadId, message, options);
}

export const claudeCodeAdapter = defineWakeAdapter({
  cli: "claude-code",
  name: "Claude Code",
  command: "claude",
  env: {
    fields: {
      socket: [
        "CLAUDE_CODE_MESSAGING_SOCKET",
        "CLAUDE_CODE_INBOX_SOCKET",
        "PAIR_CLAUDE_SOCKET",
      ],
      token: ["CLAUDE_CODE_MESSAGING_TOKEN"],
      sessionId: ["CLAUDE_CODE_SESSION_ID", "CLAUDE_SESSION_ID"],
    },
    requireAll: ["socket"],
    idFrom: ["sessionId", "socket"],
    extra: (found) => {
      const pid = extractSocketPid(found.socket);
      return pid !== undefined && isProcessAlive(pid) ? { pid } : {};
    },
  },
  launchArgs: ({ name, prompt, args }) => [
    "claude",
    ...(name ? ["--name", name] : []),
    ...endOptions(args),
    prompt,
  ],
  async wake(target, message, options) {
    if (!target.socket) {
      return wakeUnavailable(
        "claude-code",
        "No Claude Code inbox socket configured",
      );
    }
    if (target.token) {
      const result = await sendSocketLines(
        target.socket,
        [
          JSON.stringify({ type: "auth", token: target.token }),
          JSON.stringify({
            type: "user",
            message: { role: "user", content: message },
          }),
        ],
        { timeoutMs: options?.timeoutMs },
      );
      return socketToWake("claude-code", "inbox", result);
    }
    return wakeSocket("claude-code", "socket", {
      socketPath: target.socket,
      payload: {
        type: "message",
        sessionId: target.sessionId ?? "",
        text: message,
      },
      timeoutMs: options?.timeoutMs,
    });
  },
});

export const codexAdapter = defineWakeAdapter({
  cli: "codex",
  name: "Codex",
  command: "codex",
  env: {
    fields: {
      threadId: ["CODEX_THREAD_ID"],
      socket: ["CODEX_CONTROL_SOCKET", "CODEX_WAKE_SOCKET"],
      sessionId: ["CODEX_SESSION_ID", "CODEX_THREAD_ID"],
    },
    requireAny: ["threadId", "socket"],
    idFrom: ["threadId", "sessionId", "socket"],
    extra: (found, env) => ({
      socket: found.socket ?? defaultCodexSocket(env),
    }),
  },
  launchArgs: ({ prompt, args }) => ["codex", ...endOptions(args), prompt],
  wake(target, message, options) {
    if (target.threadId) {
      return wakeCodexThread(
        { ...target, threadId: target.threadId },
        message,
        options,
      );
    }
    if (!target.socket) {
      return Promise.resolve(
        wakeUnavailable(
          "codex",
          "No Codex thread ID or control socket configured",
        ),
      );
    }
    return wakeSocket("codex", "socket", {
      socketPath: target.socket,
      payload: {
        type: "user_message",
        session_id: target.sessionId ?? "",
        text: message,
      },
      timeoutMs: options?.timeoutMs,
    });
  },
});

function resolveAntigravityWakeFields(target: AgentIdentity): {
  readonly conversationId: string;
  readonly address: string;
  readonly token: string;
  readonly agentapi: string;
} | null {
  const conversationId = target.conversationId ?? target.id;
  const { address, token, agentapi } = target;
  if (!(conversationId && address && token && agentapi)) return null;
  return { conversationId, address, token, agentapi };
}

export const antigravityAdapter = defineWakeAdapter({
  cli: "antigravity",
  name: "Antigravity CLI",
  command: "agy",
  env: {
    fields: {
      conversationId: ["ANTIGRAVITY_CONVERSATION_ID"],
      address: ["ANTIGRAVITY_LS_ADDRESS"],
      token: ["ANTIGRAVITY_CSRF_TOKEN"],
      agentapi: ["ANTIGRAVITY_AGENTAPI_EXE"],
    },
    requireAll: ["conversationId", "address", "token", "agentapi"],
    idFrom: ["conversationId"],
  },
  launchArgs: ({ prompt, args }) => ["agy", ...(args ?? []), "-i", prompt],
  async wake(target, message, options) {
    const fields = resolveAntigravityWakeFields(target);
    if (!fields) {
      return wakeUnavailable(
        "antigravity",
        "Incomplete Antigravity wake identity",
      );
    }
    const { conversationId, address, token, agentapi } = fields;
    const opts = options ?? {};
    const run = opts.runProcess ?? defaultRunProcess;
    const runSend = (): Promise<unknown> =>
      run(agentapi, ["agentapi", "send-message", conversationId, message], {
        env: {
          ...(opts.env ?? process.env),
          ANTIGRAVITY_LS_ADDRESS: address,
          ANTIGRAVITY_CSRF_TOKEN: token,
        },
        timeoutMs: opts.timeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS,
      });
    try {
      try {
        await runSend();
      } catch (firstErr) {
        if (!isExecTimeoutError(firstErr)) throw firstErr;
        await runSend();
      }
      return wakeDelivered("antigravity", "send-message", true);
    } catch (err) {
      return wakeFailed(
        "antigravity",
        parseAgentApiError(getErrorMessage(err)),
      );
    }
  },
});

export const opencodeAdapter = defineWakeAdapter({
  cli: "opencode",
  name: "opencode",
  command: "opencode",
  env: {
    fields: {
      socket: ["PAIR_OPENCODE_SOCKET"],
      url: ["OPENCODE_SERVER_URL"],
      sessionId: ["PAIR_OPENCODE_SESSION", "OPENCODE_SESSION_ID"],
    },
    pidVar: "PAIR_OPENCODE_PID",
    requireAny: ["socket", "url"],
    idFrom: ["sessionId", "socket", "url"],
  },
  launchArgs: ({ prompt, args }) => [
    "opencode",
    ...(args ?? []),
    "--prompt",
    prompt,
  ],
  wake(target, message, options) {
    if (target.socket) {
      const payload = target.subagent
        ? {
            session: target.sessionId,
            text: message,
            subagent: target.subagent,
          }
        : { session: target.sessionId, text: message };
      return wakeSocket("opencode", "prompt", {
        socketPath: target.socket,
        payload,
        timeoutMs: options?.timeoutMs,
      });
    }
    if (target.url) {
      const sessionPath = target.sessionId
        ? `/session/${encodeURIComponent(target.sessionId)}/message`
        : "/message";
      return postLoopbackJson({
        cli: "opencode",
        url: `${target.url.replace(/\/$/, "")}${sessionPath}`,
        body: { text: message },
        timeoutMs: options?.timeoutMs,
      });
    }
    return Promise.resolve(
      wakeUnavailable(
        "opencode",
        "No opencode socket or server URL configured",
      ),
    );
  },
});

export const piAdapter = defineWakeAdapter({
  cli: "pi",
  name: "pi",
  command: "pi",
  env: {
    fields: {
      socket: ["PAIR_PI_SOCKET", "PI_SOCKET_PATH", "PI_WAKE_SOCKET"],
      sessionId: ["PAIR_PI_SESSION"],
    },
    pidVar: "PAIR_PI_PID",
    requireAll: ["socket"],
    idFrom: ["sessionId", "socket"],
    extra: (found) => {
      const pid = extractSocketPid(found.socket);
      return pid !== undefined && isProcessAlive(pid) ? { pid } : {};
    },
  },
  launchArgs: ({ name, prompt, args }) => [
    "pi",
    ...(name ? ["--name", name] : []),
    ...endOptions(args),
    prompt,
  ],
  wake(target, message, options) {
    if (!target.socket) {
      return Promise.resolve(
        wakeUnavailable("pi", "No pi wake socket configured"),
      );
    }
    return wakeSocket("pi", "steer", {
      socketPath: target.socket,
      payload: { text: message },
      timeoutMs: options?.timeoutMs,
    });
  },
});

export const copilotAdapter = defineWakeAdapter({
  cli: "copilot",
  name: "Copilot CLI",
  command: "copilot",
  env: {
    fields: {
      socket: ["COPILOT_WAKE_SOCKET"],
      sessionId: ["COPILOT_AGENT_SESSION_ID"],
    },
    requireAny: ["sessionId", "socket"],
    idFrom: ["sessionId", "socket"],
  },
  launchArgs: ({ prompt, args }) => [
    "copilot",
    "--ui-server",
    ...(args ?? []),
    "-i",
    prompt,
  ],
  wake(target, message, options) {
    if (target.sessionId && target.port && target.sdk) {
      return wakeCopilotSdk(
        { sessionId: target.sessionId, port: target.port, sdk: target.sdk },
        message,
        options,
      );
    }
    if (!target.socket) {
      return Promise.resolve(
        wakeUnavailable(
          "copilot",
          "No Copilot wake socket or SDK server configured",
        ),
      );
    }
    return wakeSocket("copilot", "socket", {
      socketPath: target.socket,
      payload: { text: message },
      timeoutMs: options?.timeoutMs,
    });
  },
});

export const genericAdapter = defineWakeAdapter({
  cli: "generic",
  name: "Generic Agent",
  command: "generic",
  env: {
    fields: {
      socket: ["PAIR_WAKE_SOCKET"],
      id: ["PAIR_AGENT_ID"],
    },
    requireAll: ["socket"],
    idFrom: ["id", "socket"],
  },
  wake(target, message, options) {
    if (!target.socket) {
      return Promise.resolve(
        wakeUnavailable("generic", "Agent cannot be reached for wake"),
      );
    }
    return wakeSocket("generic", "socket", {
      socketPath: target.socket,
      payload: { text: message },
      timeoutMs: options?.timeoutMs,
    });
  },
});

export const BUILTIN_ADAPTERS: readonly WakeAdapter[] = [
  claudeCodeAdapter,
  codexAdapter,
  antigravityAdapter,
  opencodeAdapter,
  piAdapter,
  copilotAdapter,
  genericAdapter,
];

export function getWakeAdapter(
  cli: AgentCli,
  adapters: readonly WakeAdapter[] = BUILTIN_ADAPTERS,
): WakeAdapter | undefined {
  return adapters.find((adapter) => adapter.cli === cli);
}

export function findAdapterByCliOrCommand(
  cliOrCommand: string,
  adapters: readonly WakeAdapter[] = BUILTIN_ADAPTERS,
): WakeAdapter | undefined {
  const normalized = cliOrCommand.trim().toLowerCase();
  return adapters.find(
    (adapter) => adapter.cli === normalized || adapter.command === normalized,
  );
}
