import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { PairServerHandle } from "@ryansaxe/pair-server";
import {
  AskUserToolShape,
  AttachUrlToolShape,
  CreateArtifactToolShape,
  ListArtifactsToolShape,
  ListCollectionsToolShape,
  ReadArtifactToolShape,
  ReadFeedbackToolShape,
  ReadThreadToolShape,
  ReplyFeedbackToolShape,
  ReplyThreadToolShape,
  SearchAllToolShape,
  SetStatusToolShape,
  UpdateArtifactToolShape,
  assertValidToolOptions,
  createToolHandlers,
} from "./tools.ts";
import type { PairToolHandlers } from "./tools.ts";

export const SKILL_MAIN_URI = "pair://skills/pair-mcp/SKILL.md";
export const SKILL_COMPONENTS_URI =
  "pair://skills/pair-mcp/references/components.md";

export const PAIR_MCP_INSTRUCTIONS = [
  "Use pair MCP tools to create and iterate on interactive browser artifacts and live local app previews.",
  'For TSX artifacts, import built-in UI components from "@/ui" (for example: Page, Callout, Decision, CodeView, Formula) and read pair://skills/pair-mcp/references/components.md for exact component props before writing TSX. Callout tone must be accent, ok, warn, or danger.',
  "Always call read_artifact to fetch existing source and data before calling update_artifact.",
  "Call ask_user to ask the user a standalone or target-attached question with optional quick-pick options, and continue replies with read_thread and reply_thread.",
  "Call read_feedback or read_thread to inspect reviewer input, publish revisions with update_artifact, and close batches with reply_feedback.",
  "When starting multi-step work that takes more than a few seconds, call set_status with a short phase update (skip it for trivial edits) using an existing target ID or the same custom id passed to create_artifact, and set state to done when finished. Pass runId to track parallel workers.",
  "Write plain, direct prose in artifacts and replies without em dashes, prose semicolons, or filler openings.",
].join(" ");

export interface PairMcpExtensionContext {
  readonly mcpServer: McpServer;
  readonly hub: PairServerHandle;
  readonly baseUrl: string;
}

export interface PairMcpExtension {
  readonly id: string;
  register(ctx: PairMcpExtensionContext): void | Promise<void>;
}

export interface CreatePairMcpServerOptions {
  readonly hub: PairServerHandle;
  readonly name?: string;
  readonly version?: string;
  readonly instructions?: string;
  readonly baseUrl?: string;
  readonly phoneBaseUrl?: string;
  readonly extensions?: readonly PairMcpExtension[];
  readonly skillsDir?: string;
  readonly upstreamTimeoutMs?: number;
  readonly env?: NodeJS.ProcessEnv;
  readonly openBrowserUrl?: (url: string) => void;
}

function defaultSkillsDir(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(currentDir, "..", "skills");
}

function formatErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toJsonToolResult(value: unknown): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
  };
}

function toErrorToolResult(error: unknown): CallToolResult {
  return {
    isError: true,
    content: [{ type: "text", text: formatErrorMessage(error) }],
  };
}

async function runJsonTool<T>(task: () => Promise<T>): Promise<CallToolResult> {
  try {
    return toJsonToolResult(await task());
  } catch (error) {
    return toErrorToolResult(error);
  }
}

function registerArtifactTools(
  server: McpServer,
  handlers: PairToolHandlers,
): void {
  server.registerTool(
    "create_artifact",
    {
      title: "Create Artifact",
      description:
        'Create a new interactive HTML or TSX artifact on the pair hub and return its browser URL. TSX artifacts import built-in components from "@/ui" (Callout tone: accent|ok|warn|danger; Decision: id, label, options with value/label/description); read pair://skills/pair-mcp/references/components.md for full component props. Write plain prose without em dashes or prose semicolons.',
      inputSchema: CreateArtifactToolShape,
    },
    (args) => runJsonTool(() => handlers.create_artifact(args)),
  );

  server.registerTool(
    "read_artifact",
    {
      title: "Read Artifact",
      description:
        "Read an existing artifact's metadata, stored HTML or TSX source, and optional revision JSON data (defaults to latest revision). Call before update_artifact to preserve existing code and imports.",
      inputSchema: ReadArtifactToolShape,
    },
    (args) => runJsonTool(() => handlers.read_artifact(args)),
  );

  server.registerTool(
    "update_artifact",
    {
      title: "Update Artifact",
      description:
        "Append a new revision and optional JSON data to an existing HTML or TSX artifact. Call read_artifact first if you do not already have the current source. Rejects attach_url proxy artifacts.",
      inputSchema: UpdateArtifactToolShape,
    },
    (args) => runJsonTool(() => handlers.update_artifact(args)),
  );

  server.registerTool(
    "attach_url",
    {
      title: "Attach Local URL",
      description:
        "Register a local loopback server URL behind the pair reverse proxy with overlay injection.",
      inputSchema: AttachUrlToolShape,
    },
    (args) => runJsonTool(() => handlers.attach_url(args)),
  );

  server.registerTool(
    "list_artifacts",
    {
      title: "List Artifacts",
      description:
        "List artifacts grouped by derived live, offline, and archived liveness.",
      inputSchema: ListArtifactsToolShape,
    },
    (args) => runJsonTool(() => handlers.list_artifacts(args)),
  );
}

function registerFeedbackAndThreadTools(
  server: McpServer,
  handlers: PairToolHandlers,
): void {
  server.registerTool(
    "read_feedback",
    {
      title: "Read Feedback",
      description:
        "Read pending feedback batches for a target, including local disk paths for general file attachments and native MCP image blocks for images.",
      inputSchema: ReadFeedbackToolShape,
    },
    async (args): Promise<CallToolResult> => {
      try {
        const result = await handlers.read_feedback(args);
        return { content: [...result.content] };
      } catch (error) {
        return toErrorToolResult(error);
      }
    },
  );

  server.registerTool(
    "reply_feedback",
    {
      title: "Reply to Feedback",
      description:
        "Record an updated, answered, or acknowledged outcome on a feedback batch. Outcome updated requires a newer revision created after the batch.",
      inputSchema: ReplyFeedbackToolShape,
    },
    (args) => runJsonTool(() => handlers.reply_feedback(args)),
  );

  server.registerTool(
    "read_thread",
    {
      title: "Read Thread",
      description:
        "Read one thread or all inline review threads for a target artifact or collection.",
      inputSchema: ReadThreadToolShape,
    },
    (args) => runJsonTool(() => handlers.read_thread(args)),
  );

  server.registerTool(
    "reply_thread",
    {
      title: "Reply to Thread",
      description:
        "Post an agent reply on a review thread with ack, plain text, or arbitrary HTML or TSX.",
      inputSchema: ReplyThreadToolShape,
    },
    (args) => runJsonTool(() => handlers.reply_thread(args)),
  );

  server.registerTool(
    "ask_user",
    {
      title: "Ask User",
      description:
        "Open an agent-started question thread with optional quick-pick options, external context, or a targetId. Wakes this agent on each reviewer reply and continues via read_thread and reply_thread.",
      inputSchema: AskUserToolShape,
    },
    (args) => runJsonTool(() => handlers.ask_user(args)),
  );

  server.registerTool(
    "set_status",
    {
      title: "Set Live Status",
      description:
        "Post or clear a live progress status update for an existing target ID (from search_all, create_artifact, or read_feedback) or a matching custom id passed to create_artifact. Set state to running while working and done when finished. Pass runId to track parallel runs.",
      inputSchema: SetStatusToolShape,
    },
    (args) => runJsonTool(() => handlers.set_status(args)),
  );
}

function registerDiscoveryTools(
  server: McpServer,
  handlers: PairToolHandlers,
): void {
  server.registerTool(
    "search_all",
    {
      title: "Search All",
      description:
        "Search across indexed pair artifacts and collections with optional namespace and excluded filtering.",
      inputSchema: SearchAllToolShape,
    },
    (args) => runJsonTool(() => handlers.search_all(args)),
  );

  server.registerTool(
    "list_collections",
    {
      title: "List Collections",
      description:
        "List collections with their round, liveness, and collectionId.",
      inputSchema: ListCollectionsToolShape,
    },
    (args) => runJsonTool(() => handlers.list_collections(args)),
  );
}

function registerSkillResources(server: McpServer, skillsDir: string): void {
  const skillPath = path.join(skillsDir, "pair-mcp", "SKILL.md");
  const componentsPath = path.join(
    skillsDir,
    "pair-mcp",
    "references",
    "components.md",
  );

  server.registerResource(
    "pair-mcp-skill",
    SKILL_MAIN_URI,
    {
      title: "pair MCP Skill",
      description:
        "Companion skill instructions for creating, updating, and reviewing interactive pair artifacts over MCP.",
      mimeType: "text/markdown",
    },
    (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "text/markdown",
          text: readFileSync(skillPath, "utf8"),
        },
      ],
    }),
  );

  server.registerResource(
    "pair-mcp-components",
    SKILL_COMPONENTS_URI,
    {
      title: "pair UI Components Reference",
      description:
        "Reference for opt-in @ryansaxe/pair-ui components, theme tokens, and interactive artifact patterns.",
      mimeType: "text/markdown",
    },
    (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "text/markdown",
          text: readFileSync(componentsPath, "utf8"),
        },
      ],
    }),
  );
}

function registerExtensions(
  ctx: PairMcpExtensionContext,
  extensions: readonly PairMcpExtension[] | undefined,
): Promise<void> | null {
  if (!extensions || extensions.length === 0) return null;
  const seenIds = new Set<string>();
  const pending: Promise<void>[] = [];
  for (const ext of extensions) {
    if (seenIds.has(ext.id)) {
      throw new Error(`MCP extension "${ext.id}" is already registered.`);
    }
    seenIds.add(ext.id);
    const result = ext.register(ctx);
    if (result instanceof Promise) {
      pending.push(result);
    }
  }
  if (pending.length === 0) return null;
  const all = Promise.all(pending).then(() => undefined);
  void all.catch(() => undefined);
  return all;
}

export function createPairMcpServer(
  options: CreatePairMcpServerOptions,
): McpServer {
  assertValidToolOptions(options);
  const server = new McpServer(
    {
      name: options.name ?? "@ryansaxe/pair-mcp",
      version: options.version ?? "0.0.0-v1",
    },
    {
      instructions: options.instructions ?? PAIR_MCP_INSTRUCTIONS,
    },
  );
  const handlers = createToolHandlers({
    hub: options.hub,
    baseUrl: options.baseUrl,
    phoneBaseUrl: options.phoneBaseUrl,
    upstreamTimeoutMs: options.upstreamTimeoutMs,
    env: options.env,
    openBrowserUrl: options.openBrowserUrl,
  });

  registerArtifactTools(server, handlers);
  registerFeedbackAndThreadTools(server, handlers);
  registerDiscoveryTools(server, handlers);
  registerSkillResources(server, options.skillsDir ?? defaultSkillsDir());

  const resolvedBaseUrl = (options.baseUrl ?? options.hub.url).replace(
    /\/+$/,
    "",
  );
  const pendingExtensions = registerExtensions(
    { mcpServer: server, hub: options.hub, baseUrl: resolvedBaseUrl },
    options.extensions,
  );
  if (pendingExtensions) {
    const originalConnect = server.connect.bind(server);
    server.connect = async (transport): Promise<void> => {
      await pendingExtensions;
      await originalConnect(transport);
    };
  }

  const originalClose = server.close.bind(server);
  server.close = async (): Promise<void> => {
    handlers.releaseLeases();
    await originalClose();
  };

  return server;
}
