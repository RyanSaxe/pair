import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { wakeCodexDaemon } from "./codex-daemon.ts";
import { defaultRunProcess, getErrorMessage } from "./process.ts";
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
const DEFAULT_EXEC_TIMEOUT_MS = 15_000;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

function trimEnv(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const value = env[key]?.trim();
  return value || undefined;
}

function parsePositivePid(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function endOptions(args?: readonly string[]): readonly string[] {
  if (!args || args.length === 0) return [];
  return [...args, "--"];
}

function socketResultToWake(
  cli: AgentCli,
  via: string,
  result: SocketSendResult,
): WakeResult {
  if (result.ok) {
    return { ok: true, mode: "delivered", cli, via, steerable: true };
  }
  return { ok: false, mode: "failed", cli, reason: result.reason };
}

function validateLoopbackHttpUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "http:") {
    throw new Error(`Wake URL must use http:// loopback: ${rawUrl}`);
  }
  if (!LOOPBACK_HOSTS.has(parsed.hostname)) {
    throw new Error(`Wake URL must target loopback host: ${rawUrl}`);
  }
  return parsed.toString();
}

async function postLoopbackJson(input: {
  readonly cli: AgentCli;
  readonly url: string;
  readonly body: Record<string, unknown>;
  readonly timeoutMs?: number;
}): Promise<WakeResult> {
  let targetUrl: string;
  try {
    targetUrl = validateLoopbackHttpUrl(input.url);
  } catch (err) {
    return {
      ok: false,
      mode: "failed",
      cli: input.cli,
      reason: getErrorMessage(err),
    };
  }
  try {
    const response = await fetch(targetUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input.body),
      signal: AbortSignal.timeout(input.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS),
    });
    if (response.ok) {
      return {
        ok: true,
        mode: "delivered",
        cli: input.cli,
        via: "http",
        steerable: true,
      };
    }
    return {
      ok: false,
      mode: "failed",
      cli: input.cli,
      reason: `Wake endpoint returned HTTP ${response.status} (${targetUrl})`,
    };
  } catch (err) {
    return {
      ok: false,
      mode: "failed",
      cli: input.cli,
      reason: getErrorMessage(err),
    };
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

export const claudeCodeAdapter: WakeAdapter = {
  cli: "claude-code",
  name: "Claude Code",
  command: "claude",

  detectEnv(env: NodeJS.ProcessEnv, cwd?: string): AgentIdentity | null {
    const messagingSocket = trimEnv(env, "CLAUDE_CODE_MESSAGING_SOCKET");
    const token = trimEnv(env, "CLAUDE_CODE_MESSAGING_TOKEN");
    const inboxSocket =
      trimEnv(env, "CLAUDE_CODE_INBOX_SOCKET") ??
      trimEnv(env, "PAIR_CLAUDE_SOCKET");
    const socket = messagingSocket ?? inboxSocket;
    if (!socket) return null;
    const sessionId =
      trimEnv(env, "CLAUDE_CODE_SESSION_ID") ??
      trimEnv(env, "CLAUDE_SESSION_ID");
    return {
      cli: "claude-code",
      id: sessionId ?? socket,
      sessionId,
      socket,
      token,
      cwd,
    };
  },

  launchArgs({ name, prompt, args }: LaunchArgsOptions): readonly string[] {
    const nameArgs = name ? ["--name", name] : [];
    return ["claude", ...nameArgs, ...endOptions(args), prompt];
  },

  async wake(
    target: AgentIdentity,
    message: string,
    options?: WakeOptions,
  ): Promise<WakeResult> {
    if (!target.socket) {
      return {
        ok: false,
        mode: "unavailable",
        cli: "claude-code",
        reason: "No Claude Code inbox socket configured",
      };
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
      return socketResultToWake("claude-code", "inbox", result);
    }
    const result = await sendSocketRequest(
      target.socket,
      {
        type: "message",
        sessionId: target.sessionId ?? "",
        text: message,
      },
      { timeoutMs: options?.timeoutMs },
    );
    return socketResultToWake("claude-code", "socket", result);
  },
};

function defaultCodexSocket(env: NodeJS.ProcessEnv): string {
  const codexHome =
    trimEnv(env, "CODEX_HOME") ?? path.join(os.homedir(), ".codex");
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
    return {
      ok: true,
      mode: "delivered",
      cli: "codex",
      via: "queue",
      steerable: false,
    };
  } catch (err) {
    return {
      ok: false,
      mode: "failed",
      cli: "codex",
      reason: getErrorMessage(err),
    };
  }
}

function shouldTryCodexDaemon(
  target: AgentIdentity,
  options?: WakeOptions,
): boolean {
  if (!options?.runProcess) return true;
  return Boolean(target.socket && existsSync(target.socket));
}

async function wakeCodexThread(
  target: AgentIdentity & { readonly threadId: string },
  message: string,
  options?: WakeOptions,
): Promise<WakeResult> {
  if (shouldTryCodexDaemon(target, options)) {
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

export const codexAdapter: WakeAdapter = {
  cli: "codex",
  name: "Codex",
  command: "codex",

  detectEnv(env: NodeJS.ProcessEnv, cwd?: string): AgentIdentity | null {
    const threadId = trimEnv(env, "CODEX_THREAD_ID");
    const explicitSocket =
      trimEnv(env, "CODEX_CONTROL_SOCKET") ?? trimEnv(env, "CODEX_WAKE_SOCKET");
    if (!threadId && !explicitSocket) return null;
    const sessionId = trimEnv(env, "CODEX_SESSION_ID") ?? threadId;
    const socket = explicitSocket ?? defaultCodexSocket(env);
    return {
      cli: "codex",
      id: threadId ?? sessionId ?? socket,
      sessionId,
      threadId,
      socket,
      cwd,
    };
  },

  launchArgs({ prompt, args }: LaunchArgsOptions): readonly string[] {
    return ["codex", ...endOptions(args), prompt];
  },

  async wake(
    target: AgentIdentity,
    message: string,
    options?: WakeOptions,
  ): Promise<WakeResult> {
    if (target.threadId) {
      return wakeCodexThread(
        { ...target, threadId: target.threadId },
        message,
        options,
      );
    }
    if (!target.socket) {
      return {
        ok: false,
        mode: "unavailable",
        cli: "codex",
        reason: "No Codex thread ID or control socket configured",
      };
    }
    const result = await sendSocketRequest(
      target.socket,
      {
        type: "user_message",
        session_id: target.sessionId ?? "",
        text: message,
      },
      { timeoutMs: options?.timeoutMs },
    );
    return socketResultToWake("codex", "socket", result);
  },
};

interface AntigravityConfig {
  readonly conversationId: string;
  readonly address: string;
  readonly token: string;
  readonly agentapi: string;
}

function readAntigravityConfig(
  target: AgentIdentity,
): AntigravityConfig | null {
  const { conversationId, address, token, agentapi } = target;
  if (!conversationId || !address || !token || !agentapi) return null;
  return { conversationId, address, token, agentapi };
}

export const antigravityAdapter: WakeAdapter = {
  cli: "antigravity",
  name: "Antigravity CLI",
  command: "agy",

  detectEnv(env: NodeJS.ProcessEnv, cwd?: string): AgentIdentity | null {
    const conversationId = trimEnv(env, "ANTIGRAVITY_CONVERSATION_ID");
    const address = trimEnv(env, "ANTIGRAVITY_LS_ADDRESS");
    const token = trimEnv(env, "ANTIGRAVITY_CSRF_TOKEN");
    const agentapi = trimEnv(env, "ANTIGRAVITY_AGENTAPI_EXE");
    if (!conversationId || !address || !token || !agentapi) return null;
    return {
      cli: "antigravity",
      id: conversationId,
      conversationId,
      address,
      token,
      agentapi,
      cwd,
    };
  },

  launchArgs({ prompt, args }: LaunchArgsOptions): readonly string[] {
    return ["agy", ...(args ?? []), "-i", prompt];
  },

  async wake(
    target: AgentIdentity,
    message: string,
    options?: WakeOptions,
  ): Promise<WakeResult> {
    const config = readAntigravityConfig(target);
    if (!config) {
      return {
        ok: false,
        mode: "unavailable",
        cli: "antigravity",
        reason: "Incomplete Antigravity wake identity",
      };
    }
    const run = options?.runProcess ?? defaultRunProcess;
    const baseEnv = options?.env ?? process.env;
    try {
      await run(
        config.agentapi,
        ["agentapi", "send-message", config.conversationId, message],
        {
          env: {
            ...baseEnv,
            ANTIGRAVITY_LS_ADDRESS: config.address,
            ANTIGRAVITY_CSRF_TOKEN: config.token,
          },
          timeoutMs: options?.timeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS,
        },
      );
      return {
        ok: true,
        mode: "delivered",
        cli: "antigravity",
        via: "send-message",
        steerable: true,
      };
    } catch (err) {
      return {
        ok: false,
        mode: "failed",
        cli: "antigravity",
        reason: parseAgentApiError(getErrorMessage(err)),
      };
    }
  },
};

export const opencodeAdapter: WakeAdapter = {
  cli: "opencode",
  name: "opencode",
  command: "opencode",

  detectEnv(env: NodeJS.ProcessEnv, cwd?: string): AgentIdentity | null {
    const socket = trimEnv(env, "PAIR_OPENCODE_SOCKET");
    const url = trimEnv(env, "OPENCODE_SERVER_URL");
    if (!socket && !url) return null;
    const sessionId =
      trimEnv(env, "PAIR_OPENCODE_SESSION") ??
      trimEnv(env, "OPENCODE_SESSION_ID");
    const pid = parsePositivePid(trimEnv(env, "PAIR_OPENCODE_PID"));
    const id = sessionId ?? socket ?? url;
    if (!id) return null;
    return {
      cli: "opencode",
      id,
      sessionId,
      socket,
      url,
      pid,
      cwd,
    };
  },

  launchArgs({ prompt, args }: LaunchArgsOptions): readonly string[] {
    return ["opencode", ...(args ?? []), "--prompt", prompt];
  },

  async wake(
    target: AgentIdentity,
    message: string,
    options?: WakeOptions,
  ): Promise<WakeResult> {
    if (target.socket) {
      const payload = target.subagent
        ? {
            session: target.sessionId,
            text: message,
            subagent: target.subagent,
          }
        : { session: target.sessionId, text: message };
      const result = await sendSocketRequest(target.socket, payload, {
        timeoutMs: options?.timeoutMs,
      });
      return socketResultToWake("opencode", "prompt", result);
    }
    if (target.url) {
      const sessionPath = target.sessionId
        ? `/session/${encodeURIComponent(target.sessionId)}/message`
        : "/message";
      const endpoint = `${target.url.replace(/\/$/, "")}${sessionPath}`;
      return postLoopbackJson({
        cli: "opencode",
        url: endpoint,
        body: { text: message },
        timeoutMs: options?.timeoutMs,
      });
    }
    return {
      ok: false,
      mode: "unavailable",
      cli: "opencode",
      reason: "No opencode socket or server URL configured",
    };
  },
};

export const piAdapter: WakeAdapter = {
  cli: "pi",
  name: "pi",
  command: "pi",

  detectEnv(env: NodeJS.ProcessEnv, cwd?: string): AgentIdentity | null {
    const socket =
      trimEnv(env, "PAIR_PI_SOCKET") ??
      trimEnv(env, "PI_SOCKET_PATH") ??
      trimEnv(env, "PI_WAKE_SOCKET");
    if (!socket) return null;
    const sessionId = trimEnv(env, "PAIR_PI_SESSION");
    const pid = parsePositivePid(trimEnv(env, "PAIR_PI_PID"));
    return {
      cli: "pi",
      id: sessionId ?? socket,
      sessionId,
      socket,
      pid,
      cwd,
    };
  },

  launchArgs({ name, prompt, args }: LaunchArgsOptions): readonly string[] {
    const nameArgs = name ? ["--name", name] : [];
    return ["pi", ...nameArgs, ...endOptions(args), prompt];
  },

  async wake(
    target: AgentIdentity,
    message: string,
    options?: WakeOptions,
  ): Promise<WakeResult> {
    if (!target.socket) {
      return {
        ok: false,
        mode: "unavailable",
        cli: "pi",
        reason: "No pi wake socket configured",
      };
    }
    const result = await sendSocketRequest(
      target.socket,
      { text: message },
      { timeoutMs: options?.timeoutMs },
    );
    return socketResultToWake("pi", "steer", result);
  },
};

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

interface CopilotSdkConfig {
  readonly sessionId: string;
  readonly port: number;
  readonly sdk: string;
}

function readCopilotSdkConfig(target: AgentIdentity): CopilotSdkConfig | null {
  const { sessionId, port, sdk } = target;
  if (!sessionId || !port || !sdk) return null;
  return { sessionId, port, sdk };
}

async function wakeCopilotSdk(
  config: CopilotSdkConfig,
  message: string,
  options?: WakeOptions,
): Promise<WakeResult> {
  const opts = options ?? {};
  const run = opts.runProcess ?? defaultRunProcess;
  const runOpts = {
    env: opts.env ?? process.env,
    timeoutMs: opts.timeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS,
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
    return {
      ok: true,
      mode: "delivered",
      cli: "copilot",
      via: "immediate",
      steerable: true,
    };
  } catch {
    try {
      await send("enqueue");
      return {
        ok: true,
        mode: "delivered",
        cli: "copilot",
        via: "enqueue",
        steerable: false,
      };
    } catch (err) {
      return {
        ok: false,
        mode: "failed",
        cli: "copilot",
        reason: getErrorMessage(err),
      };
    }
  }
}

export const copilotAdapter: WakeAdapter = {
  cli: "copilot",
  name: "Copilot CLI",
  command: "copilot",

  detectEnv(env: NodeJS.ProcessEnv, cwd?: string): AgentIdentity | null {
    const socket = trimEnv(env, "COPILOT_WAKE_SOCKET");
    const sessionId = trimEnv(env, "COPILOT_AGENT_SESSION_ID");
    const id = sessionId ?? socket;
    if (!id) return null;
    return {
      cli: "copilot",
      id,
      sessionId,
      socket,
      cwd,
    };
  },

  launchArgs({ prompt, args }: LaunchArgsOptions): readonly string[] {
    return ["copilot", "--ui-server", ...(args ?? []), "-i", prompt];
  },

  async wake(
    target: AgentIdentity,
    message: string,
    options?: WakeOptions,
  ): Promise<WakeResult> {
    const sdkConfig = readCopilotSdkConfig(target);
    if (sdkConfig) {
      return wakeCopilotSdk(sdkConfig, message, options);
    }
    if (!target.socket) {
      return {
        ok: false,
        mode: "unavailable",
        cli: "copilot",
        reason: "No Copilot wake socket or SDK server configured",
      };
    }
    const result = await sendSocketRequest(
      target.socket,
      { text: message },
      { timeoutMs: options?.timeoutMs },
    );
    return socketResultToWake("copilot", "socket", result);
  },
};

export const genericAdapter: WakeAdapter = {
  cli: "generic",
  name: "Generic Agent",
  command: "generic",

  detectEnv(env: NodeJS.ProcessEnv, cwd?: string): AgentIdentity | null {
    const socket = trimEnv(env, "PAIR_WAKE_SOCKET");
    if (!socket) return null;
    const id = trimEnv(env, "PAIR_AGENT_ID") ?? socket;
    return {
      cli: "generic",
      id,
      socket,
      cwd,
    };
  },

  async wake(
    target: AgentIdentity,
    message: string,
    options?: WakeOptions,
  ): Promise<WakeResult> {
    if (!target.socket) {
      return {
        ok: false,
        mode: "unavailable",
        cli: "generic",
        reason: "No generic wake socket configured",
      };
    }
    const result = await sendSocketRequest(
      target.socket,
      { text: message },
      { timeoutMs: options?.timeoutMs },
    );
    return socketResultToWake("generic", "socket", result);
  },
};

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
