import path from "node:path";
import { fileURLToPath } from "node:url";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { PluginAfterToolName } from "@ryansaxe/pair-protocol";
import type { PairServerHandle } from "@ryansaxe/pair-server";
import type { z } from "zod";
import { runPluginAfterTool } from "./tool-helpers.ts";
import type { LeaseSessionManager } from "./tool-helpers.ts";
import {
  AskUserToolInputSchema,
  AskUserToolShape,
  AttachUrlToolInputSchema,
  AttachUrlToolShape,
  CreateArtifactToolInputSchema,
  CreateArtifactToolObjectSchema,
  CreateArtifactToolShape,
  CreateCollectionToolInputSchema,
  CreateCollectionToolShape,
  GetComponentReferenceToolInputSchema,
  GetComponentReferenceToolShape,
  ListArtifactsToolInputSchema,
  ListArtifactsToolShape,
  ListCollectionsToolInputSchema,
  ListCollectionsToolShape,
  ReadArtifactToolInputSchema,
  ReadArtifactToolShape,
  ReadFeedbackToolInputSchema,
  ReadFeedbackToolShape,
  ReadThreadToolInputSchema,
  ReadThreadToolShape,
  ReplyFeedbackToolInputSchema,
  ReplyFeedbackToolShape,
  ReplyThreadToolInputSchema,
  ReplyThreadToolShape,
  SearchAllToolInputSchema,
  SearchAllToolShape,
  SetStatusToolInputSchema,
  SetStatusToolObjectSchema,
  SetStatusToolShape,
  UpdateArtifactToolInputSchema,
  UpdateArtifactToolObjectSchema,
  UpdateArtifactToolShape,
  UpdateCollectionToolInputSchema,
  UpdateCollectionToolShape,
} from "./tool-schemas.ts";
import type { PairToolHandlers } from "./tool-schemas.ts";

export function defaultReferencesDir(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(currentDir, "..", "references");
}

export function toJsonToolResult(value: unknown): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
  };
}

export function toErrorToolResult(error: unknown): CallToolResult {
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: error instanceof Error ? error.message : String(error),
      },
    ],
  };
}

export type ToolLeaseMode = "register" | "refresh" | "none";

export interface ToolAfterHookMeta<TInput, TResult> {
  readonly tool: PluginAfterToolName;
  readonly targetId: (input: TInput, result: TResult) => string;
  readonly providerId?: (input: TInput, result: TResult) => string | undefined;
}

export function withToolLifecycle<
  TInput,
  TOutput extends Record<string, unknown>,
  TResult extends object,
>(options: {
  readonly hub: PairServerHandle;
  readonly leases: LeaseSessionManager;
  readonly schema: z.ZodType<TOutput, z.ZodTypeDef, TInput>;
  readonly leaseMode?: ToolLeaseMode;
  readonly afterTool?: ToolAfterHookMeta<TOutput, TResult>;
  readonly run: (input: TOutput) => Promise<TResult>;
}): (rawInput: TInput) => Promise<TResult> {
  const mode = options.leaseMode ?? "register";
  return async (rawInput) => {
    if (mode === "register") {
      await options.leases.ensureRegistered();
      options.leases.refreshAll();
    } else if (mode === "refresh") {
      options.leases.refreshAll();
    }
    const input = options.schema.parse(rawInput);
    const baseResult = await options.run(input);
    if (!options.afterTool) return baseResult;
    const guidance = await runPluginAfterTool({
      hub: options.hub,
      tool: options.afterTool.tool,
      targetId: options.afterTool.targetId(input, baseResult),
      providerId: options.afterTool.providerId?.(input, baseResult),
      input: { ...input },
      result: Object.fromEntries(Object.entries(baseResult)),
    });
    return guidance ? { ...baseResult, guidance } : baseResult;
  };
}

export interface ToolSpecBase {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly shape: z.ZodRawShape;
  readonly inputSchema: z.AnyZodObject;
}

export interface RegisteredHandlerToolSpec extends ToolSpecBase {
  readonly invoke: (
    handlers: PairToolHandlers,
    rawArgs: unknown,
  ) => Promise<CallToolResult>;
}

function defineHandlerTool<TInput, TOutput, TResult>(spec: {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly shape: z.ZodRawShape;
  readonly inputSchema: z.AnyZodObject;
  readonly schema: z.ZodType<TOutput, z.ZodTypeDef, TInput>;
  readonly optionalInput?: boolean;
  readonly run: (
    handlers: PairToolHandlers,
    input: TOutput,
  ) => Promise<TResult>;
  readonly rawResult?: (result: TResult) => CallToolResult;
}): RegisteredHandlerToolSpec {
  return {
    name: spec.name,
    title: spec.title,
    description: spec.description,
    shape: spec.shape,
    inputSchema: spec.inputSchema,
    invoke: async (handlers, rawArgs): Promise<CallToolResult> => {
      const parsed =
        spec.optionalInput && rawArgs === undefined
          ? spec.schema.parse({})
          : spec.schema.parse(rawArgs);
      const result = await spec.run(handlers, parsed);
      return spec.rawResult ? spec.rawResult(result) : toJsonToolResult(result);
    },
  };
}

export const GET_COMPONENT_REFERENCE_SPEC: ToolSpecBase = {
  name: "get_component_reference",
  title: "Get Component Reference",
  description:
    'Read exact props, examples, and craft rules for the built-in "@/ui" components and hooks. Call before writing TSX for create_artifact, update_artifact, or a collection page. Pass component (for example: "Diagram" or "Decision", in any case) for one entry, or omit it for the component list and the full reference, including theme tokens and Tailwind utilities.',
  shape: GetComponentReferenceToolShape,
  inputSchema: GetComponentReferenceToolInputSchema,
};

export const HANDLER_TOOL_SPECS: readonly RegisteredHandlerToolSpec[] = [
  defineHandlerTool({
    name: "create_artifact",
    title: "Create Artifact",
    description:
      'Create a new HTML or TSX artifact on the pair hub and return its browser URL. Offline Tailwind v4 utility classes (including theme tokens and dark: variants) work in both HTML and TSX with zero CDN. Pass collectionId and optional pageId to publish or update a page inside a collection. TSX artifacts import built-in components from "@/ui" (and synchronous Radix primitives from "@/ui/radix"). Call get_component_reference (or read pair://references/components.md) for exact props and examples before writing TSX.',
    shape: CreateArtifactToolShape,
    inputSchema: CreateArtifactToolObjectSchema,
    schema: CreateArtifactToolInputSchema,
    run: (h, input) => h.create_artifact(input),
  }),
  defineHandlerTool({
    name: "read_artifact",
    title: "Read Artifact",
    description:
      "Read an existing artifact's metadata, stored HTML or TSX source, and optional revision JSON data (defaults to latest revision). Call before update_artifact to preserve existing code and imports.",
    shape: ReadArtifactToolShape,
    inputSchema: ReadArtifactToolInputSchema,
    schema: ReadArtifactToolInputSchema,
    run: (h, input) => h.read_artifact(input),
  }),
  defineHandlerTool({
    name: "update_artifact",
    title: "Update Artifact",
    description:
      'Append a new revision and optional JSON data to an existing HTML or TSX artifact, or omit content and pass only data to update the latest revision\'s data.json in place without incrementing the revision or recompiling TSX (for live dashboards). Syncs its collection page when linked or when collectionId/pageId is provided. Call read_artifact first if you do not already have the current source, and get_component_reference for exact "@/ui" props and examples before adding a component. Rejects attach_url proxy artifacts.',
    shape: UpdateArtifactToolShape,
    inputSchema: UpdateArtifactToolObjectSchema,
    schema: UpdateArtifactToolInputSchema,
    run: (h, input) => h.update_artifact(input),
  }),
  defineHandlerTool({
    name: "create_collection",
    title: "Create Collection",
    description:
      'Create a multi-page collection workspace on the pair hub (defaults to generic providerId: collection, or delegates to a registered hub plugin matching providerId). Pages support kind: "html", "tsx", or "url" (mixing live proxied local apps with HTML/TSX pages in one collection).',
    shape: CreateCollectionToolShape,
    inputSchema: CreateCollectionToolInputSchema,
    schema: CreateCollectionToolInputSchema,
    run: (h, input) => h.create_collection(input),
  }),
  defineHandlerTool({
    name: "update_collection",
    title: "Update Collection",
    description:
      'Update a collection\'s title, round, pages (including kind: "html", "tsx", or "url" proxied local apps), metadata, or archived state. Automatically inherits providerId from the stored collection and delegates to its owning hub plugin when present.',
    shape: UpdateCollectionToolShape,
    inputSchema: UpdateCollectionToolInputSchema,
    schema: UpdateCollectionToolInputSchema,
    run: (h, input) => h.update_collection(input),
  }),
  defineHandlerTool({
    name: "attach_url",
    title: "Attach Local URL",
    description:
      "Register a local loopback server URL behind the pair reverse proxy with overlay injection.",
    shape: AttachUrlToolShape,
    inputSchema: AttachUrlToolInputSchema,
    schema: AttachUrlToolInputSchema,
    run: (h, input) => h.attach_url(input),
  }),
  defineHandlerTool({
    name: "list_artifacts",
    title: "List Artifacts",
    description:
      "List artifacts grouped by derived live, offline, and archived liveness.",
    shape: ListArtifactsToolShape,
    inputSchema: ListArtifactsToolInputSchema,
    schema: ListArtifactsToolInputSchema,
    optionalInput: true,
    run: (h, input) => h.list_artifacts(input),
  }),
  defineHandlerTool({
    name: "read_feedback",
    title: "Read Feedback",
    description:
      "Read pending feedback batches for a target, including local disk paths for general file attachments and native MCP image blocks for images.",
    shape: ReadFeedbackToolShape,
    inputSchema: ReadFeedbackToolInputSchema,
    schema: ReadFeedbackToolInputSchema,
    run: (h, input) => h.read_feedback(input),
    rawResult: (result) => ({ content: [...result.content] }),
  }),
  defineHandlerTool({
    name: "reply_feedback",
    title: "Reply to Feedback",
    description:
      "Record an updated, answered, or acknowledged outcome on a feedback batch. Outcome updated requires a newer revision created after the batch.",
    shape: ReplyFeedbackToolShape,
    inputSchema: ReplyFeedbackToolInputSchema,
    schema: ReplyFeedbackToolInputSchema,
    run: (h, input) => h.reply_feedback(input),
  }),
  defineHandlerTool({
    name: "read_thread",
    title: "Read Thread",
    description:
      "Read one thread or all inline review threads for a target artifact or collection.",
    shape: ReadThreadToolShape,
    inputSchema: ReadThreadToolInputSchema,
    schema: ReadThreadToolInputSchema,
    run: (h, input) => h.read_thread(input),
  }),
  defineHandlerTool({
    name: "reply_thread",
    title: "Reply to Thread",
    description:
      "Post an agent reply on a review thread with ack, plain text, or arbitrary HTML or TSX.",
    shape: ReplyThreadToolShape,
    inputSchema: ReplyThreadToolInputSchema,
    schema: ReplyThreadToolInputSchema,
    run: (h, input) => h.reply_thread(input),
  }),
  defineHandlerTool({
    name: "ask_user",
    title: "Ask User",
    description:
      "Open an agent-started question thread with optional quick-pick options, external context, or a targetId. Wakes this agent on each reviewer reply and continues via read_thread and reply_thread.",
    shape: AskUserToolShape,
    inputSchema: AskUserToolInputSchema,
    schema: AskUserToolInputSchema,
    run: (h, input) => h.ask_user(input),
  }),
  defineHandlerTool({
    name: "set_status",
    title: "Set Live Status",
    description:
      "Post or clear a live progress status update for an existing target ID (from search_all, create_artifact, create_collection, or read_feedback) or a matching custom id passed to create_artifact. Set state to running while working and done when finished. Pass threadId to update a thread's own run directly, or pass runId to track parallel runs.",
    shape: SetStatusToolShape,
    inputSchema: SetStatusToolObjectSchema,
    schema: SetStatusToolInputSchema,
    run: (h, input) => h.set_status(input),
  }),
  defineHandlerTool({
    name: "search_all",
    title: "Search All",
    description:
      "Search across indexed pair artifacts and collections with optional namespace and excluded filtering.",
    shape: SearchAllToolShape,
    inputSchema: SearchAllToolInputSchema,
    schema: SearchAllToolInputSchema,
    optionalInput: true,
    run: (h, input) => h.search_all(input),
  }),
  defineHandlerTool({
    name: "list_collections",
    title: "List Collections",
    description:
      "List collections with their round, liveness, and collectionId.",
    shape: ListCollectionsToolShape,
    inputSchema: ListCollectionsToolInputSchema,
    schema: ListCollectionsToolInputSchema,
    optionalInput: true,
    run: (h, input) => h.list_collections(input),
  }),
];

export const TOOL_REGISTRY: readonly ToolSpecBase[] = [
  ...HANDLER_TOOL_SPECS,
  GET_COMPONENT_REFERENCE_SPEC,
];

export const HANDLER_TOOL_SPECS_BY_NAME: ReadonlyMap<
  string,
  RegisteredHandlerToolSpec
> = new Map(HANDLER_TOOL_SPECS.map((spec) => [spec.name, spec]));

/**
 * Builds the get_component_reference tool text from references/components.md,
 * so the MCP tool and the MCP resource share one source.
 */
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

function extractBullets(section: string): string[] {
  return section.match(/^- .*(?:\n {2}.*)*/gm) ?? [];
}

function parseEntryNames(bullet: string): string[] {
  const lead = /^- (`[^`]+`(?: and `[^`]+`)*):/.exec(bullet)?.[1] ?? "";
  return [...lead.matchAll(/`(\w+)[^`]*`/g)].flatMap((match) => match[1] ?? []);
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

function formatIndex(entries: readonly ComponentEntry[]): string {
  const groups = [...new Set(entries.map((entry) => entry.group))];
  return groups
    .map((group) => {
      const names = entries
        .filter((entry) => entry.group === group)
        .flatMap((entry) => entry.names);
      return `- ${group}: ${names.map((name) => `\`${name}\``).join(", ")}`;
    })
    .join("\n");
}

function formatFullReference(
  markdown: string,
  entries: readonly ComponentEntry[],
): string {
  return [
    '# Available `"@/ui"` components',
    "Pass `component` with one of these names to read only its props, examples, and craft rules.",
    formatIndex(entries),
    markdown.trim(),
  ].join("\n\n");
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
  if (component === undefined) return formatFullReference(markdown, entries);

  const wanted = component.toLowerCase();
  const entry = entries.find((candidate) =>
    candidate.names.some((name) => name.toLowerCase() === wanted),
  );
  if (!entry) {
    const validNames = entries.flatMap((candidate) => candidate.names);
    throw new Error(
      `Unknown "@/ui" component "${component}". Valid names: ${validNames.join(", ")}.`,
    );
  }
  return formatComponentEntry(markdown, entry);
}
