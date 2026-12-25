import { readFileSync } from "node:fs";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { readPackageVersion } from "@ryansaxe/pair-server";
import type { PairServerHandle } from "@ryansaxe/pair-server";
import { buildComponentReference } from "./component-reference.ts";
import type { DaemonRpcExecutor } from "./daemon-rpc.ts";
import {
  GET_COMPONENT_REFERENCE_SPEC,
  HANDLER_TOOL_SPECS,
  defaultReferencesDir,
  toErrorToolResult,
} from "./tool-registry.ts";
import { GetComponentReferenceToolInputSchema } from "./tool-schemas.ts";
import type { PairToolHandlers } from "./tool-schemas.ts";
import { assertValidToolOptions, createToolHandlers } from "./tools.ts";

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
  readonly unconfiguredWakeHint?: string;
  readonly onBeforeToolCall?: () => Promise<void> | void;
  readonly remoteExecutor?: DaemonRpcExecutor;
}

export function getMcpPackageVersion(): string {
  return readPackageVersion(import.meta.url);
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

function registerHandlerTools(server: McpServer, runner: ToolRunner): void {
  for (const spec of HANDLER_TOOL_SPECS) {
    server.registerTool(
      spec.name,
      {
        title: spec.title,
        description: spec.description,
        inputSchema: spec.inputSchema,
      },
      (args) => runner.run(spec.name, args, (h) => spec.invoke(h, args)),
    );
  }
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
    GET_COMPONENT_REFERENCE_SPEC.name,
    {
      title: GET_COMPONENT_REFERENCE_SPEC.title,
      description: GET_COMPONENT_REFERENCE_SPEC.description,
      inputSchema: GetComponentReferenceToolInputSchema,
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
      unconfiguredWakeHint: options.unconfiguredWakeHint,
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

  registerHandlerTools(server, runner);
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
