import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_EXEC_TIMEOUT_MS,
  defineWakeAdapter,
  endOptions,
  firstEnv,
  parseAgentApiError,
  postLoopbackJson,
  socketToWake,
  wakeDelivered,
  wakeFailed,
  wakeSocket,
  wakeUnavailable,
} from "./adapter-core.ts";
import { wakeCodexDaemon } from "./codex-daemon.ts";
import { wakeCopilotSdk } from "./copilot-sdk.ts";
import { defaultRunProcess, getErrorMessage } from "./process.ts";
import { sendSocketLines } from "./socket.ts";
import type {
  AgentCli,
  AgentIdentity,
  WakeAdapter,
  WakeOptions,
  WakeResult,
} from "./types.ts";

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
    const { conversationId, address, token, agentapi } = target;
    if (!(conversationId && address && token && agentapi)) {
      return wakeUnavailable(
        "antigravity",
        "Incomplete Antigravity wake identity",
      );
    }
    const opts = options ?? {};
    const run = opts.runProcess ?? defaultRunProcess;
    try {
      await run(
        agentapi,
        ["agentapi", "send-message", conversationId, message],
        {
          env: {
            ...(opts.env ?? process.env),
            ANTIGRAVITY_LS_ADDRESS: address,
            ANTIGRAVITY_CSRF_TOKEN: token,
          },
          timeoutMs: opts.timeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS,
        },
      );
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
        wakeUnavailable("generic", "No generic wake socket configured"),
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
