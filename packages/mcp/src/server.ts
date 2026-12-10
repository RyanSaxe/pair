import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { PairServerHandle } from "@pair/server";
import {
  AttachUrlToolShape,
  CreateArtifactToolShape,
  GetPlanToolShape,
  ListArtifactsToolShape,
  ListCollectionsToolShape,
  ReadFeedbackToolShape,
  ReadThreadToolShape,
  ReplyFeedbackToolShape,
  ReplyThreadToolShape,
  SearchAllToolShape,
  UpdateArtifactToolShape,
  assertValidToolOptions,
  createToolHandlers,
} from "./tools.ts";
import type { PairToolHandlers, PlanBundleProvider } from "./tools.ts";

export const SKILL_MAIN_URI = "pair://skills/pair-mcp/SKILL.md";
export const SKILL_COMPONENTS_URI =
  "pair://skills/pair-mcp/references/components.md";

export interface CreatePairMcpServerOptions {
  readonly hub: PairServerHandle;
  readonly name?: string;
  readonly version?: string;
  readonly baseUrl?: string;
  readonly phoneBaseUrl?: string;
  readonly getPlanBundle?: PlanBundleProvider;
  readonly skillsDir?: string;
  readonly upstreamTimeoutMs?: number;
  readonly env?: NodeJS.ProcessEnv;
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
        "Create a new interactive HTML or TSX artifact on the pair hub and return its browser URL.",
      inputSchema: CreateArtifactToolShape,
    },
    (args) => runJsonTool(() => handlers.create_artifact(args)),
  );

  server.registerTool(
    "update_artifact",
    {
      title: "Update Artifact",
      description:
        "Append a new revision and optional JSON data to an existing HTML or TSX artifact. Rejects attach_url proxy artifacts.",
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
}

function registerDiscoveryAndPlanTools(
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
        "List review collections/sessions with their round, phase, liveness, and collectionId.",
      inputSchema: ListCollectionsToolShape,
    },
    (args) => runJsonTool(() => handlers.list_collections(args)),
  );

  server.registerTool(
    "get_plan",
    {
      title: "Get Plan Bundle",
      description:
        "Validate and return a zero-context PlanBundle with zero open decisions plus a copy-ready standalone builder handoff prompt.",
      inputSchema: GetPlanToolShape,
    },
    (args) => runJsonTool(() => handlers.get_plan(args)),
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
        "Reference for opt-in @pair/ui components, theme tokens, and interactive artifact patterns.",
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

export function createPairMcpServer(
  options: CreatePairMcpServerOptions,
): McpServer {
  assertValidToolOptions(options);
  const server = new McpServer({
    name: options.name ?? "@pair/mcp",
    version: options.version ?? "0.0.0-v1",
  });
  const handlers = createToolHandlers({
    hub: options.hub,
    baseUrl: options.baseUrl,
    phoneBaseUrl: options.phoneBaseUrl,
    getPlanBundle: options.getPlanBundle,
    upstreamTimeoutMs: options.upstreamTimeoutMs,
    env: options.env,
  });

  registerArtifactTools(server, handlers);
  registerFeedbackAndThreadTools(server, handlers);
  registerDiscoveryAndPlanTools(server, handlers);
  registerSkillResources(server, options.skillsDir ?? defaultSkillsDir());

  const originalClose = server.close.bind(server);
  server.close = async (): Promise<void> => {
    handlers.releaseLeases();
    await originalClose();
  };

  return server;
}
