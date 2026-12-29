import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { readPackageVersion } from "@ryansaxe/pair-server";
import type { PairServerHandle } from "@ryansaxe/pair-server";
import type { z } from "zod";
import { assertValidToolOptions, createToolRuntime } from "./artifact-tools.ts";
import type { ToolRuntime } from "./artifact-tools.ts";
import {
  AskUserToolInputSchema,
  AttachUrlToolInputSchema,
  CreateArtifactToolInputSchema,
  CreateCollectionToolInputSchema,
  GetComponentReferenceToolInputSchema,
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
  unwrapToolObjectSchema,
} from "./tool-schemas.ts";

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

export interface DaemonRpcExecutor {
  readonly callTool: (tool: string, args?: unknown) => Promise<CallToolResult>;
  readonly getComponentReference: (component?: string) => Promise<string>;
  readonly close: () => Promise<void> | void;
}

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

export const getMcpPackageVersion = (): string =>
  readPackageVersion(import.meta.url);

export const defaultReferencesDir = (): string =>
  path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "..",
    "references",
  );

const toErrorToolResult = (error: unknown): CallToolResult => ({
  isError: true,
  content: [
    {
      type: "text",
      text: error instanceof Error ? error.message : String(error),
    },
  ],
});

interface RegisteredToolSpec {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: z.AnyZodObject;
}

const HANDLER_TOOL_SPECS: readonly RegisteredToolSpec[] = [
  {
    name: "create_artifact",
    title: "Create Artifact",
    description:
      'Create a new HTML or TSX artifact on the pair hub and return its browser URL. Offline Tailwind v4 utility classes (including theme tokens and dark: variants) work in both HTML and TSX with zero CDN. Pass collectionId and optional pageId to publish or update a page inside a collection. TSX artifacts import built-in components from "@/ui" (and synchronous Radix primitives from "@/ui/radix"). Call get_component_reference (or read pair://references/components.md) for exact props and examples before writing TSX.',
    inputSchema: unwrapToolObjectSchema(CreateArtifactToolInputSchema),
  },
  {
    name: "read_artifact",
    title: "Read Artifact",
    description:
      "Read an existing artifact's metadata, stored HTML or TSX source, and optional revision JSON data (defaults to latest revision). Call before update_artifact to preserve existing code and imports.",
    inputSchema: ReadArtifactToolInputSchema,
  },
  {
    name: "update_artifact",
    title: "Update Artifact",
    description:
      'Append a new revision and optional JSON data to an existing HTML or TSX artifact, omit content and pass only data to update data.json in place, or pass archived to archive or restore any artifact including attach_url proxies. Syncs its collection page when linked or when collectionId/pageId is provided. Call read_artifact first before editing content, and get_component_reference before adding "@/ui" components.',
    inputSchema: unwrapToolObjectSchema(UpdateArtifactToolInputSchema),
  },
  {
    name: "create_collection",
    title: "Create Collection",
    description:
      'Create a multi-page collection workspace on the pair hub (defaults to generic providerId: collection, or delegates to a registered hub plugin matching providerId). Pages support kind: "html", "tsx", or "url" (mixing live proxied local apps with HTML/TSX pages in one collection).',
    inputSchema: CreateCollectionToolInputSchema,
  },
  {
    name: "update_collection",
    title: "Update Collection",
    description:
      'Update a collection\'s title, round, pages (including kind: "html", "tsx", or "url" proxied local apps), metadata, or archived state. Automatically inherits providerId from the stored collection and delegates to its owning hub plugin when present.',
    inputSchema: UpdateCollectionToolInputSchema,
  },
  {
    name: "attach_url",
    title: "Attach Local URL",
    description:
      "Register a local loopback server URL behind the pair reverse proxy with overlay injection.",
    inputSchema: AttachUrlToolInputSchema,
  },
  {
    name: "list_artifacts",
    title: "List Artifacts",
    description:
      "List artifacts grouped by derived live, offline, and archived liveness.",
    inputSchema: ListArtifactsToolInputSchema,
  },
  {
    name: "read_feedback",
    title: "Read Feedback",
    description:
      "Read pending feedback batches for a target, including local disk paths for general file attachments and native MCP image blocks for images.",
    inputSchema: ReadFeedbackToolInputSchema,
  },
  {
    name: "reply_feedback",
    title: "Reply to Feedback",
    description:
      "Record an updated, answered, or acknowledged outcome on a feedback batch. Outcome updated requires a newer revision created after the batch.",
    inputSchema: ReplyFeedbackToolInputSchema,
  },
  {
    name: "read_thread",
    title: "Read Thread",
    description:
      "Read one thread or all inline review threads for a target artifact or collection.",
    inputSchema: ReadThreadToolInputSchema,
  },
  {
    name: "reply_thread",
    title: "Reply to Thread",
    description:
      "Post an agent reply on a review thread with ack, plain text, or arbitrary HTML or TSX.",
    inputSchema: ReplyThreadToolInputSchema,
  },
  {
    name: "ask_user",
    title: "Ask User",
    description:
      "Open an agent-started question thread with optional quick-pick options, external context, or a targetId. Wakes this agent on each reviewer reply and continues via read_thread and reply_thread.",
    inputSchema: AskUserToolInputSchema,
  },
  {
    name: "set_status",
    title: "Set Live Status",
    description:
      "Post or clear a live progress status update for an existing target ID (from search_all, create_artifact, create_collection, or read_feedback) or a matching custom id passed to create_artifact. Set state to running while working and done when finished. Pass threadId to update a thread's own run directly, or pass runId to track parallel runs.",
    inputSchema: unwrapToolObjectSchema(SetStatusToolInputSchema),
  },
  {
    name: "search_all",
    title: "Search All",
    description:
      "Search across indexed pair artifacts and collections with optional namespace and excluded filtering.",
    inputSchema: SearchAllToolInputSchema,
  },
  {
    name: "list_collections",
    title: "List Collections",
    description:
      "List collections with their round, liveness, and collectionId.",
    inputSchema: ListCollectionsToolInputSchema,
  },
];

export const HANDLER_TOOL_NAMES: ReadonlySet<string> = new Set(
  HANDLER_TOOL_SPECS.map((spec) => spec.name),
);

const COMPONENTS_HEADING = "## `@/ui` components for TSX artifacts";
const GUIDELINES_HEADING = "## Authoring guidelines";

interface ComponentEntry {
  readonly names: readonly string[];
  readonly group: string;
  readonly text: string;
}

function sliceSection(markdown: string, heading: string): string {
  const start = markdown.indexOf(`${heading}\n`);
  if (start === -1) {
    throw new Error(`Component reference has no "${heading}" section.`);
  }
  const body = markdown.slice(start + heading.length + 1);
  const end = body.search(/^## /m);
  return end === -1 ? body : body.slice(0, end);
}

const extractBullets = (section: string): string[] =>
  section.match(/^- .*(?:\n {2}.*)*/gm) ?? [];

function parseEntryNames(bullet: string): string[] {
  const lead = /^- (`[^`]+`(?: and `[^`]+`)*):/.exec(bullet)?.[1] ?? "";
  return [...lead.matchAll(/`(\w+)[^`]*`/g)].flatMap((m) => m[1] ?? []);
}

function parseComponentEntries(markdown: string): ComponentEntry[] {
  return sliceSection(markdown, COMPONENTS_HEADING)
    .split(/^### /m)
    .slice(1)
    .flatMap((part) => {
      const group = part.slice(0, part.indexOf("\n"));
      return extractBullets(part)
        .map((text) => ({ names: parseEntryNames(text), group, text }))
        .filter((entry) => entry.names.length > 0);
    });
}

function formatComponentIndex(entries: readonly ComponentEntry[]): string {
  const groups = [...new Set(entries.map((e) => e.group))];
  return groups
    .map((group) => {
      const names = entries
        .filter((e) => e.group === group)
        .flatMap((e) => e.names);
      return `- ${group}: ${names.map((name) => `\`${name}\``).join(", ")}`;
    })
    .join("\n");
}

function formatComponentEntry(markdown: string, entry: ComponentEntry): string {
  const usesComponent = new RegExp(`\\b(?:${entry.names.join("|")})\\b`);
  const examples = (
    sliceSection(markdown, COMPONENTS_HEADING).match(
      /^```tsx\n[\s\S]*?^```$/gm,
    ) ?? []
  ).filter((example) => usesComponent.test(example));
  const rules = extractBullets(
    sliceSection(markdown, GUIDELINES_HEADING),
  ).filter((rule) => entry.names.some((name) => rule.includes(`\`${name}\``)));
  return [
    `# ${entry.names.join(" and ")}`,
    `\`import { ${entry.names.join(", ")} } from "@/ui";\``,
    entry.text,
    ...(examples.length > 0 ? ["## Examples", ...examples] : []),
    ...(rules.length > 0 ? ["## Craft rules", rules.join("\n")] : []),
    "Call `get_component_reference` without `component` for every component, theme token, and authoring guideline.",
  ].join("\n\n");
}

export function buildComponentReference(
  markdown: string,
  component?: string,
): string {
  const entries = parseComponentEntries(markdown);
  if (component === undefined) {
    return [
      '# Available `"@/ui"` components',
      "Pass `component` with one of these names to read only its props, examples, and craft rules.",
      formatComponentIndex(entries),
      markdown.trim(),
    ].join("\n\n");
  }
  const wanted = component.toLowerCase();
  const entry = entries.find((c) =>
    c.names.some((name) => name.toLowerCase() === wanted),
  );
  if (!entry) {
    const valid = entries.flatMap((c) => c.names);
    throw new Error(
      `Unknown "@/ui" component "${component}". Valid names: ${valid.join(", ")}.`,
    );
  }
  return formatComponentEntry(markdown, entry);
}

type BeforeToolCallHook = () => Promise<void> | void;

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
        const text = buildComponentReference(
          readFileSync(componentsPath, "utf8"),
          component,
        );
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
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "text/markdown",
          text: options.remoteExecutor
            ? await options.remoteExecutor.getComponentReference()
            : readFileSync(componentsPath, "utf8"),
        },
      ],
    }),
  );
}

function initLocalToolRuntime(
  options: CreatePairMcpServerOptions,
): ToolRuntime {
  if (!options.hub) {
    throw new Error(
      "createToolHandlers requires options.hub (a PairServerHandle from createPairServer).",
    );
  }
  const localOptions = { ...options, hub: options.hub };
  assertValidToolOptions(localOptions);
  return createToolRuntime({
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

export function createPairMcpServer(
  options: CreatePairMcpServerOptions,
): McpServer {
  const remoteExecutor = options.remoteExecutor;
  const runtime = remoteExecutor ? null : initLocalToolRuntime(options);
  const server = new McpServer(
    {
      name: options.name ?? "@ryansaxe/pair-mcp",
      version: options.version ?? getMcpPackageVersion(),
    },
    { instructions: options.instructions ?? PAIR_MCP_INSTRUCTIONS },
  );
  for (const spec of HANDLER_TOOL_SPECS) {
    server.registerTool(
      spec.name,
      {
        title: spec.title,
        description: spec.description,
        inputSchema: spec.inputSchema,
      },
      async (args): Promise<CallToolResult> => {
        try {
          if (remoteExecutor) {
            return await remoteExecutor.callTool(spec.name, args);
          }
          if (!runtime) throw new Error("Local tool handlers are unavailable.");
          if (options.onBeforeToolCall) await options.onBeforeToolCall();
          return await runtime.invoke(spec.name, args);
        } catch (error) {
          return toErrorToolResult(error);
        }
      },
    );
  }
  registerComponentReference(
    server,
    options.referencesDir ?? defaultReferencesDir(),
    { onBeforeToolCall: options.onBeforeToolCall, remoteExecutor },
  );
  const originalClose = server.close.bind(server);
  server.close = async (): Promise<void> => {
    if (remoteExecutor) await remoteExecutor.close();
    else runtime?.handlers.releaseLeases();
    await originalClose();
  };
  return server;
}
