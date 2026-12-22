import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { PairServerHandle } from "@ryansaxe/pair-server";
import { buildComponentReference } from "./component-reference.ts";
import type { DaemonRpcExecutor } from "./daemon-rpc.ts";
import {
  AskUserToolShape,
  AttachUrlToolShape,
  CreateArtifactToolShape,
  CreateCollectionToolShape,
  GetComponentReferenceToolShape,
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
  UpdateCollectionToolShape,
  assertValidToolOptions,
  createToolHandlers,
} from "./tools.ts";
import type { PairToolHandlers } from "./tools.ts";

export const COMPONENTS_RESOURCE_URI = "pair://references/components.md";

export const PAIR_MCP_INSTRUCTIONS = [
  "Use pair-mcp whenever rendering any visual, diagram, chart, report, diff, mockup, page, or local web app for the user in the browser, unless the user asked for a static file to share elsewhere.",
  "Use create_artifact and update_artifact for single pages or visuals, attach_url for live local dev servers, and create_collection and update_collection for multi-page workspaces.",
  'Offline Tailwind v4 utility classes work in both HTML and TSX artifacts. For TSX artifacts or pages, import built-in UI components from "@/ui" (for example: Page, Card, Callout, Decision, DataTable, Dialog, CodeView, Formula) and call get_component_reference for exact component props and examples before writing TSX. Pass component (for example: "Diagram") to read one entry. The full text is also the resource pair://references/components.md. Callout tone must be accent, ok, warn, or danger.',
  "Write plain, direct sentences, and cut decoration that repeats nearby text, such as a row of Badge pills above a heading. Show visual choices as rendered options, screenshots, or working prototypes, never as walls of text or placeholder boxes. Label sample data as sample data, and never present invented results or progress as real.",
  "Always call read_artifact to fetch existing source and data before calling update_artifact.",
  "Call ask_user to ask the user a standalone or target-attached question with optional quick-pick options, and continue replies with read_thread and reply_thread.",
  "Call read_feedback or read_thread to inspect reviewer input, publish revisions with update_artifact or update_collection, and close batches with reply_feedback.",
  "When starting multi-step work that takes more than a few seconds, call set_status with `text` set to a short phase update (skip it for trivial edits) using an existing target ID or the same custom id passed to create_artifact, update `text` at each major phase, and set state to done when finished. For threads, pass threadId for running updates only and let reply_thread close the thread run automatically. Pass runId to track parallel workers.",
].join(" ");

export interface CreatePairMcpServerOptions {
  readonly hub?: PairServerHandle;
  readonly name?: string;
  readonly version?: string;
  readonly instructions?: string;
  readonly baseUrl?: string;
  readonly phoneBaseUrl?: string;
  readonly referencesDir?: string;
  readonly upstreamTimeoutMs?: number;
  readonly env?: NodeJS.ProcessEnv;
  readonly openBrowserUrl?: (url: string) => void;
  readonly ancestorPids?: readonly number[];
  readonly allowDefaultAgentsFallback?: boolean;
  readonly onBeforeToolCall?: () => Promise<void> | void;
  readonly remoteExecutor?: DaemonRpcExecutor;
}

let cachedMcpVersion: string | null = null;

export function getMcpPackageVersion(): string {
  if (cachedMcpVersion !== null) return cachedMcpVersion;
  try {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const pkgPath = path.resolve(here, "..", "package.json");
    const parsed: unknown = JSON.parse(readFileSync(pkgPath, "utf8"));
    if (typeof parsed === "object" && parsed !== null) {
      const version = Reflect.get(parsed, "version");
      if (typeof version === "string" && version.trim().length > 0) {
        cachedMcpVersion = version.trim();
        return cachedMcpVersion;
      }
    }
  } catch {
    // Fall back to default version string if package.json is unavailable.
  }
  cachedMcpVersion = "0.0.0-v1";
  return cachedMcpVersion;
}

function defaultReferencesDir(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(currentDir, "..", "references");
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

type BeforeToolCallHook = () => Promise<void> | void;

interface ToolRunner {
  readonly run: (
    tool: string,
    args: unknown,
    localTask: (handlers: PairToolHandlers) => Promise<CallToolResult>,
  ) => Promise<CallToolResult>;
}

function createToolRunner(options: {
  readonly handlers: PairToolHandlers | null;
  readonly remoteExecutor?: DaemonRpcExecutor;
  readonly onBeforeToolCall?: BeforeToolCallHook;
}): ToolRunner {
  const { handlers, remoteExecutor, onBeforeToolCall } = options;
  return {
    run: async (tool, args, localTask): Promise<CallToolResult> => {
      try {
        if (remoteExecutor) {
          return await remoteExecutor.callTool(tool, args);
        }
        if (!handlers) {
          throw new Error("Local tool handlers are unavailable.");
        }
        if (onBeforeToolCall) await onBeforeToolCall();
        return await localTask(handlers);
      } catch (error) {
        return toErrorToolResult(error);
      }
    },
  };
}

function registerArtifactTools(server: McpServer, runner: ToolRunner): void {
  server.registerTool(
    "create_artifact",
    {
      title: "Create Artifact",
      description:
        'Create a new HTML or TSX artifact on the pair hub and return its browser URL. Offline Tailwind v4 utility classes (including theme tokens and dark: variants) work in both HTML and TSX with zero CDN. Pass collectionId and optional pageId to publish or update a page inside a collection. TSX artifacts import built-in components from "@/ui" (and synchronous Radix primitives from "@/ui/radix"). Call get_component_reference (or read pair://references/components.md) for exact props and examples before writing TSX.',
      inputSchema: CreateArtifactToolShape,
    },
    (args) =>
      runner.run("create_artifact", args, async (h) =>
        toJsonToolResult(await h.create_artifact(args)),
      ),
  );

  server.registerTool(
    "read_artifact",
    {
      title: "Read Artifact",
      description:
        "Read an existing artifact's metadata, stored HTML or TSX source, and optional revision JSON data (defaults to latest revision). Call before update_artifact to preserve existing code and imports.",
      inputSchema: ReadArtifactToolShape,
    },
    (args) =>
      runner.run("read_artifact", args, async (h) =>
        toJsonToolResult(await h.read_artifact(args)),
      ),
  );

  server.registerTool(
    "update_artifact",
    {
      title: "Update Artifact",
      description:
        'Append a new revision and optional JSON data to an existing HTML or TSX artifact (syncing its collection page when linked or when collectionId/pageId is provided). Call read_artifact first if you do not already have the current source, and get_component_reference for exact "@/ui" props and examples before adding a component. Rejects attach_url proxy artifacts.',
      inputSchema: UpdateArtifactToolShape,
    },
    (args) =>
      runner.run("update_artifact", args, async (h) =>
        toJsonToolResult(await h.update_artifact(args)),
      ),
  );

  server.registerTool(
    "create_collection",
    {
      title: "Create Collection",
      description:
        "Create a multi-page collection workspace on the pair hub (defaults to generic providerId: collection, or delegates to a registered hub plugin matching providerId).",
      inputSchema: CreateCollectionToolShape,
    },
    (args) =>
      runner.run("create_collection", args, async (h) =>
        toJsonToolResult(await h.create_collection(args)),
      ),
  );

  server.registerTool(
    "update_collection",
    {
      title: "Update Collection",
      description:
        "Update a collection's title, round, pages, metadata, or archived state. Automatically inherits providerId from the stored collection and delegates to its owning hub plugin when present.",
      inputSchema: UpdateCollectionToolShape,
    },
    (args) =>
      runner.run("update_collection", args, async (h) =>
        toJsonToolResult(await h.update_collection(args)),
      ),
  );

  server.registerTool(
    "attach_url",
    {
      title: "Attach Local URL",
      description:
        "Register a local loopback server URL behind the pair reverse proxy with overlay injection.",
      inputSchema: AttachUrlToolShape,
    },
    (args) =>
      runner.run("attach_url", args, async (h) =>
        toJsonToolResult(await h.attach_url(args)),
      ),
  );

  server.registerTool(
    "list_artifacts",
    {
      title: "List Artifacts",
      description:
        "List artifacts grouped by derived live, offline, and archived liveness.",
      inputSchema: ListArtifactsToolShape,
    },
    (args) =>
      runner.run("list_artifacts", args, async (h) =>
        toJsonToolResult(await h.list_artifacts(args)),
      ),
  );
}

function registerFeedbackAndThreadTools(
  server: McpServer,
  runner: ToolRunner,
): void {
  server.registerTool(
    "read_feedback",
    {
      title: "Read Feedback",
      description:
        "Read pending feedback batches for a target, including local disk paths for general file attachments and native MCP image blocks for images.",
      inputSchema: ReadFeedbackToolShape,
    },
    (args) =>
      runner.run("read_feedback", args, async (h) => {
        const result = await h.read_feedback(args);
        return { content: [...result.content] };
      }),
  );

  server.registerTool(
    "reply_feedback",
    {
      title: "Reply to Feedback",
      description:
        "Record an updated, answered, or acknowledged outcome on a feedback batch. Outcome updated requires a newer revision created after the batch.",
      inputSchema: ReplyFeedbackToolShape,
    },
    (args) =>
      runner.run("reply_feedback", args, async (h) =>
        toJsonToolResult(await h.reply_feedback(args)),
      ),
  );

  server.registerTool(
    "read_thread",
    {
      title: "Read Thread",
      description:
        "Read one thread or all inline review threads for a target artifact or collection.",
      inputSchema: ReadThreadToolShape,
    },
    (args) =>
      runner.run("read_thread", args, async (h) =>
        toJsonToolResult(await h.read_thread(args)),
      ),
  );

  server.registerTool(
    "reply_thread",
    {
      title: "Reply to Thread",
      description:
        "Post an agent reply on a review thread with ack, plain text, or arbitrary HTML or TSX.",
      inputSchema: ReplyThreadToolShape,
    },
    (args) =>
      runner.run("reply_thread", args, async (h) =>
        toJsonToolResult(await h.reply_thread(args)),
      ),
  );

  server.registerTool(
    "ask_user",
    {
      title: "Ask User",
      description:
        "Open an agent-started question thread with optional quick-pick options, external context, or a targetId. Wakes this agent on each reviewer reply and continues via read_thread and reply_thread.",
      inputSchema: AskUserToolShape,
    },
    (args) =>
      runner.run("ask_user", args, async (h) =>
        toJsonToolResult(await h.ask_user(args)),
      ),
  );

  server.registerTool(
    "set_status",
    {
      title: "Set Live Status",
      description:
        "Post or clear a live progress status update for an existing target ID (from search_all, create_artifact, create_collection, or read_feedback) or a matching custom id passed to create_artifact. Set state to running while working and done when finished. Pass threadId to update a thread's own run directly, or pass runId to track parallel runs.",
      inputSchema: SetStatusToolShape,
    },
    (args) =>
      runner.run("set_status", args, async (h) =>
        toJsonToolResult(await h.set_status(args)),
      ),
  );
}

function registerDiscoveryTools(server: McpServer, runner: ToolRunner): void {
  server.registerTool(
    "search_all",
    {
      title: "Search All",
      description:
        "Search across indexed pair artifacts and collections with optional namespace and excluded filtering.",
      inputSchema: SearchAllToolShape,
    },
    (args) =>
      runner.run("search_all", args, async (h) =>
        toJsonToolResult(await h.search_all(args)),
      ),
  );

  server.registerTool(
    "list_collections",
    {
      title: "List Collections",
      description:
        "List collections with their round, liveness, and collectionId.",
      inputSchema: ListCollectionsToolShape,
    },
    (args) =>
      runner.run("list_collections", args, async (h) =>
        toJsonToolResult(await h.list_collections(args)),
      ),
  );
}

function registerComponentReference(
  server: McpServer,
  referencesDir: string,
  options: {
    readonly onBeforeToolCall?: BeforeToolCallHook;
    readonly remoteExecutor?: DaemonRpcExecutor;
  },
): void {
  const componentsPath = path.join(referencesDir, "components.md");

  server.registerTool(
    "get_component_reference",
    {
      title: "Get Component Reference",
      description:
        'Read exact props, examples, and craft rules for the built-in "@/ui" components and hooks. Call before writing TSX for create_artifact, update_artifact, or a collection page. Pass component (for example: "Diagram" or "Decision", in any case) for one entry, or omit it for the component list and the full reference, including theme tokens and Tailwind utilities.',
      inputSchema: GetComponentReferenceToolShape,
    },
    async ({ component }): Promise<CallToolResult> => {
      try {
        if (options.remoteExecutor) {
          const text =
            await options.remoteExecutor.getComponentReference(component);
          return { content: [{ type: "text", text }] };
        }
        if (options.onBeforeToolCall) await options.onBeforeToolCall();
        const markdown = readFileSync(componentsPath, "utf8");
        const text = buildComponentReference(markdown, component);
        return { content: [{ type: "text", text }] };
      } catch (error) {
        return toErrorToolResult(error);
      }
    },
  );

  server.registerResource(
    "pair-mcp-components",
    COMPONENTS_RESOURCE_URI,
    {
      title: "pair UI Components Reference",
      description:
        "Reference for opt-in @ryansaxe/pair-ui components, theme tokens, and interactive artifact patterns.",
      mimeType: "text/markdown",
    },
    async (uri) => {
      const text = options.remoteExecutor
        ? await options.remoteExecutor.getComponentReference()
        : readFileSync(componentsPath, "utf8");
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "text/markdown",
            text,
          },
        ],
      };
    },
  );
}

export function createPairMcpServer(
  options: CreatePairMcpServerOptions,
): McpServer {
  const remoteExecutor = options.remoteExecutor;
  let handlers: PairToolHandlers | null = null;
  if (!remoteExecutor) {
    if (!options.hub) {
      throw new Error(
        "createToolHandlers requires options.hub (a PairServerHandle from createPairServer).",
      );
    }
    const localOptions = { ...options, hub: options.hub };
    assertValidToolOptions(localOptions);
    handlers = createToolHandlers({
      hub: options.hub,
      baseUrl: options.baseUrl,
      phoneBaseUrl: options.phoneBaseUrl,
      upstreamTimeoutMs: options.upstreamTimeoutMs,
      env: options.env,
      openBrowserUrl: options.openBrowserUrl,
      ancestorPids: options.ancestorPids,
      allowDefaultAgentsFallback: options.allowDefaultAgentsFallback,
    });
  }
  const server = new McpServer(
    {
      name: options.name ?? "@ryansaxe/pair-mcp",
      version: options.version ?? getMcpPackageVersion(),
    },
    {
      instructions: options.instructions ?? PAIR_MCP_INSTRUCTIONS,
    },
  );
  const runner = createToolRunner({
    handlers,
    remoteExecutor,
    onBeforeToolCall: options.onBeforeToolCall,
  });

  registerArtifactTools(server, runner);
  registerFeedbackAndThreadTools(server, runner);
  registerDiscoveryTools(server, runner);
  registerComponentReference(
    server,
    options.referencesDir ?? defaultReferencesDir(),
    { onBeforeToolCall: options.onBeforeToolCall, remoteExecutor },
  );

  const originalClose = server.close.bind(server);
  server.close = async (): Promise<void> => {
    if (remoteExecutor) await remoteExecutor.close();
    else handlers?.releaseLeases();
    await originalClose();
  };

  return server;
}
