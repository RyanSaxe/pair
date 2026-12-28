import {
  AgentLeaseSchema,
  ArtifactKindSchema,
  CollectionPageSchema,
  FeedbackBatchSchema,
  LiveRunStateSchema,
  NamespaceSchema,
  ThreadOptionSchema,
  ThreadStateSchema,
} from "@ryansaxe/pair-protocol";
import type {
  Artifact,
  FeedbackBatch,
  FeedbackItem,
  LivenessState,
  SearchHit,
  Thread,
  ThreadMessage,
} from "@ryansaxe/pair-protocol";
import type {
  LiveRun,
  StatusLine,
} from "@ryansaxe/pair-protocol/overlay-types";
import type { PairServerHandle } from "@ryansaxe/pair-server";
import { z } from "zod";

export const MAX_COLLECTION_PAGE_TITLE_CHARS = 40;
const MAX_TARGET_TITLE_CHARS = 60;

const PAGE_TITLE_TOO_LONG_MSG = `Collection page title must be at most ${MAX_COLLECTION_PAGE_TITLE_CHARS} characters. Keep sidebar/outline titles short and subject-first; put the full headline inside <Page title="...">.`;
const TARGET_TITLE_TOO_LONG_MSG = `Title must be at most ${MAX_TARGET_TITLE_CHARS} characters. Keep hub/outline titles concise; put the full headline inside <Page title="...">.`;

const nonEmpty = z.string().min(1);
const posInt = z.number().int().positive();
const HtmlOrTsxSchema = z.enum(["html", "tsx"]);
const PageStatusSchema = CollectionPageSchema.shape.status.removeDefault();
const FeedbackOutcomeSchema = FeedbackBatchSchema.shape.outcome.unwrap();

const COLLECTION_METADATA_HINT_ERROR_MAP: z.ZodErrorMap = (issue, ctx) => {
  if (issue.code === z.ZodIssueCode.unrecognized_keys) {
    const keys = issue.keys.map((key) => `"${key}"`).join(", ");
    return {
      message: `Unrecognized top-level key(s): ${keys}. Pass provider-specific or custom fields inside "metadata" instead.`,
    };
  }
  return { message: ctx.defaultError };
};

const TargetTitleSchema = nonEmpty
  .max(MAX_TARGET_TITLE_CHARS, TARGET_TITLE_TOO_LONG_MSG)
  .describe(
    `Short subject-first title (max ${MAX_TARGET_TITLE_CHARS} chars; ${MAX_COLLECTION_PAGE_TITLE_CHARS} chars when publishing a collection page). Put longer headlines inside <Page title="...">.`,
  );

const CollectionPageTitleSchema = nonEmpty
  .max(MAX_COLLECTION_PAGE_TITLE_CHARS, PAGE_TITLE_TOO_LONG_MSG)
  .describe(
    `Short subject-first sidebar/outline title (max ${MAX_COLLECTION_PAGE_TITLE_CHARS} chars). Put longer headlines inside <Page title="...">.`,
  );

const ScratchSchema = z
  .boolean()
  .optional()
  .describe(
    "Set true for throwaway targets (probes, tests, helper workspaces). Stays out of the main hub list and auto-archives when released with no unread replies or drafts.",
  );

const ParentTargetIdSchema = nonEmpty
  .optional()
  .describe(
    "Optional parent artifact or collection ID. Attached children stay grouped under their parent, never catch /, and archive with their parent.",
  );

const TargetCreateBase = {
  id: nonEmpty.optional(),
  title: TargetTitleSchema,
  summary: z.string().optional(),
  namespace: NamespaceSchema.optional(),
  scratch: ScratchSchema,
  parentTargetId: ParentTargetIdSchema,
  lease: AgentLeaseSchema.nullable().optional(),
};

export const CreateArtifactToolInputSchema = z
  .object({
    ...TargetCreateBase,
    kind: HtmlOrTsxSchema.default("html"),
    content: z.string(),
    data: z.unknown().optional(),
    providerId: nonEmpty.default("artifact"),
    collectionId: nonEmpty.optional(),
    pageId: nonEmpty.optional(),
    round: posInt.optional(),
    status: PageStatusSchema.optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (
      val.collectionId &&
      val.title.length > MAX_COLLECTION_PAGE_TITLE_CHARS
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["title"],
        message: PAGE_TITLE_TOO_LONG_MSG,
      });
    }
  });
export type CreateArtifactToolInput = z.input<
  typeof CreateArtifactToolInputSchema
>;

export const UpdateArtifactToolInputSchema = z
  .object({
    id: nonEmpty,
    content: nonEmpty.optional(),
    data: z.unknown().optional(),
    summary: z.string().optional(),
    title: TargetTitleSchema.optional(),
    kind: HtmlOrTsxSchema.optional(),
    collectionId: nonEmpty.optional(),
    pageId: nonEmpty.optional(),
    round: posInt.optional(),
    status: PageStatusSchema.optional(),
    archived: z
      .boolean()
      .optional()
      .describe(
        "Set true to archive this artifact or URL proxy, or false to restore it.",
      ),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (
      val.content === undefined &&
      val.data === undefined &&
      val.archived === undefined
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["content"],
        message:
          'update_artifact requires at least one of "content", "data", or "archived".',
      });
    }
    if (
      val.collectionId &&
      val.title &&
      val.title.length > MAX_COLLECTION_PAGE_TITLE_CHARS
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["title"],
        message: PAGE_TITLE_TOO_LONG_MSG,
      });
    }
  });
export type UpdateArtifactToolInput = z.input<
  typeof UpdateArtifactToolInputSchema
>;

export const CollectionPageInputSchema = z.object({
  id: nonEmpty,
  title: CollectionPageTitleSchema,
  kind: ArtifactKindSchema.default("html"),
  content: z.string().default(""),
  url: z.string().url().optional(),
  data: z.unknown().optional(),
  status: CollectionPageSchema.shape.status,
  progressNote: z.string().optional(),
  summary: z.string().optional(),
  updated: z.boolean().optional(),
});
export type CollectionPageInput = z.input<typeof CollectionPageInputSchema>;

export const CreateCollectionToolInputSchema = z
  .object(
    {
      title: TargetTitleSchema,
      id: nonEmpty.optional(),
      namespace: NamespaceSchema.optional(),
      providerId: nonEmpty.default("collection"),
      round: posInt.default(1),
      pages: z.array(CollectionPageInputSchema).default([]),
      metadata: z.record(z.unknown()).optional(),
      openBrowser: z.boolean().default(false),
      scratch: ScratchSchema,
      parentTargetId: ParentTargetIdSchema,
      lease: AgentLeaseSchema.nullable().optional(),
    },
    { errorMap: COLLECTION_METADATA_HINT_ERROR_MAP },
  )
  .strict();
export type CreateCollectionToolInput = z.input<
  typeof CreateCollectionToolInputSchema
>;

export const UpdateCollectionToolInputSchema = z
  .object(
    {
      collectionId: nonEmpty,
      title: TargetTitleSchema.optional(),
      round: posInt.optional(),
      pages: z.array(CollectionPageInputSchema).optional(),
      replacePages: z.boolean().optional(),
      metadata: z.record(z.unknown()).optional(),
      archived: z.boolean().optional(),
    },
    { errorMap: COLLECTION_METADATA_HINT_ERROR_MAP },
  )
  .strict();
export type UpdateCollectionToolInput = z.input<
  typeof UpdateCollectionToolInputSchema
>;

export const ReadArtifactToolInputSchema = z
  .object({ artifactId: nonEmpty, revision: posInt.optional() })
  .strict();
export type ReadArtifactToolInput = z.input<typeof ReadArtifactToolInputSchema>;

export const AttachUrlToolInputSchema = z
  .object({
    ...TargetCreateBase,
    url: z.string().url(),
    providerId: nonEmpty.default("artifact"),
  })
  .strict();
export type AttachUrlToolInput = z.input<typeof AttachUrlToolInputSchema>;

export const ReadFeedbackToolInputSchema = z
  .object({ targetId: nonEmpty, includeReplied: z.boolean().default(false) })
  .strict();
export type ReadFeedbackToolInput = z.input<typeof ReadFeedbackToolInputSchema>;

export const ReplyFeedbackToolInputSchema = z
  .object({
    targetId: nonEmpty,
    batchId: nonEmpty,
    outcome: FeedbackOutcomeSchema,
    text: z.string().optional(),
    summary: z.string().optional(),
  })
  .strict();
export type ReplyFeedbackToolInput = z.input<
  typeof ReplyFeedbackToolInputSchema
>;

export const ReadThreadToolInputSchema = z
  .object({ targetId: nonEmpty, threadId: nonEmpty.optional() })
  .strict();
export type ReadThreadToolInput = z.input<typeof ReadThreadToolInputSchema>;

export const ReplyThreadToolInputSchema = z
  .object({
    targetId: nonEmpty,
    threadId: nonEmpty,
    ack: z.boolean().optional(),
    text: z.string().optional(),
    html: z.string().optional(),
    tsx: z.string().optional(),
    state: ThreadStateSchema.optional().describe(
      'Optional next thread state. Omit for normal replies: substantive agent replies automatically mark the thread "unread" for the reviewer (and "waiting" is ignored on substantive agent replies). Pass "resolved" only to close a settled thread.',
    ),
  })
  .strict();
export type ReplyThreadToolInput = z.input<typeof ReplyThreadToolInputSchema>;

export const ListArtifactsToolInputSchema = z
  .object({ namespace: NamespaceSchema.optional() })
  .strict();
export type ListArtifactsToolInput = z.input<
  typeof ListArtifactsToolInputSchema
>;

export const ListCollectionsToolInputSchema = z
  .object({ namespace: NamespaceSchema.optional() })
  .strict();
export type ListCollectionsToolInput = z.input<
  typeof ListCollectionsToolInputSchema
>;

export const SearchAllToolInputSchema = z
  .object({
    text: z.string().default(""),
    namespace: NamespaceSchema.optional(),
    includeExcluded: z.boolean().default(false),
    limit: posInt.optional(),
  })
  .strict();
export type SearchAllToolInput = z.input<typeof SearchAllToolInputSchema>;

export const GetComponentReferenceToolInputSchema = z
  .object({ component: z.string().trim().min(1).optional() })
  .strict();

export const AskUserContextSchema = z.object({
  source: nonEmpty,
  label: nonEmpty,
  branch: nonEmpty.optional(),
  cwd: nonEmpty.optional(),
  href: nonEmpty.optional(),
});

export const AskUserToolInputSchema = z
  .object({
    question: z.string().trim().min(1),
    title: z.string().trim().min(1).optional(),
    targetId: nonEmpty.optional(),
    context: AskUserContextSchema.optional(),
    namespace: NamespaceSchema.optional(),
    options: z.array(ThreadOptionSchema).optional(),
    html: z.string().optional(),
    tsx: z.string().optional(),
    openBrowser: z.boolean().default(true),
  })
  .strict();
export type AskUserToolInput = z.input<typeof AskUserToolInputSchema>;

export const SetStatusToolInputSchema = z
  .object({
    targetId: nonEmpty,
    text: z.string().nullable().optional(),
    runId: nonEmpty.optional(),
    label: nonEmpty.optional(),
    state: LiveRunStateSchema.optional(),
    threadId: nonEmpty.optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (
      val.state === "running" &&
      (val.text === undefined ||
        (typeof val.text === "string" && val.text.trim().length === 0))
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["text"],
        message:
          'Provide a short non-empty `text` progress update when setting state to "running".',
      });
    }
  });
export type SetStatusToolInput = z.input<typeof SetStatusToolInputSchema>;

export function unwrapToolObjectSchema(
  schema: z.AnyZodObject | z.ZodEffects<z.AnyZodObject>,
): z.AnyZodObject {
  return schema instanceof z.ZodEffects ? schema.innerType() : schema;
}

export interface CreateToolHandlersOptions {
  readonly hub: PairServerHandle;
  readonly baseUrl?: string;
  readonly phoneBaseUrl?: string;
  readonly upstreamTimeoutMs?: number;
  readonly env?: NodeJS.ProcessEnv;
  readonly openBrowserUrl?: (url: string) => void;
  readonly ancestorPids?: readonly number[];
  readonly callerPid?: number;
  readonly callerCwd?: string;
  readonly allowDefaultAgentsFallback?: boolean;
  readonly unconfiguredWakeHint?: string;
}

interface WakeMetaResult {
  readonly wakeStatus: "ready" | "unconfigured";
  readonly wakeHint?: string;
  readonly takenOverFrom?: string;
}

export interface CreateArtifactResult extends WakeMetaResult {
  readonly id: string;
  readonly revision: number;
  readonly url: string;
  readonly phoneUrl?: string;
  readonly href: string;
  readonly namespace: string;
  readonly liveness: LivenessState;
  readonly collectionId?: string;
  readonly pageId?: string;
  readonly round?: number;
  readonly warnings?: readonly string[];
  readonly guidance?: string;
  readonly [key: string]: unknown;
}

export interface UpdateArtifactResult extends WakeMetaResult {
  readonly id: string;
  readonly revision: number;
  readonly url: string;
  readonly phoneUrl?: string;
  readonly revisionUrl: string;
  readonly dataUrl?: string;
  readonly createdAt: string;
  readonly updatedAt?: string;
  readonly dataOnly?: boolean;
  readonly archived?: boolean;
  readonly liveness?: LivenessState;
  readonly collectionId?: string;
  readonly pageId?: string;
  readonly round?: number;
  readonly warnings?: readonly string[];
  readonly guidance?: string;
  readonly [key: string]: unknown;
}

interface PublishedCollectionPageSummary {
  readonly id: string;
  readonly artifactId: string;
  readonly href: string;
  readonly url: string;
}

export interface CollectionResultBase extends WakeMetaResult {
  readonly id: string;
  readonly collectionId: string;
  readonly title: string;
  readonly providerId: string;
  readonly namespace: string;
  readonly round: number;
  readonly href: string;
  readonly url: string;
  readonly phoneUrl?: string;
  readonly liveness: LivenessState;
  readonly pageCount: number;
  readonly pages: readonly PublishedCollectionPageSummary[];
  readonly metadata?: Record<string, unknown>;
  readonly warnings?: readonly string[];
  readonly guidance?: string;
  readonly [key: string]: unknown;
}

export interface CreateCollectionResult extends CollectionResultBase {
  readonly openedBrowser: boolean;
}

export interface UpdateCollectionResult extends CollectionResultBase {
  readonly archived: boolean;
}

export interface ReadArtifactResult {
  readonly artifactId: string;
  readonly title: string;
  readonly kind: Artifact["kind"];
  readonly revision: number;
  readonly currentRevision: number;
  readonly content: string | null;
  readonly data?: unknown;
  readonly url: string;
  readonly phoneUrl?: string;
  readonly liveness: LivenessState;
  readonly upstreamUrl?: string;
}

export interface AttachUrlResult {
  readonly id: string;
  readonly revision: number;
  readonly url: string;
  readonly phoneUrl?: string;
  readonly href: string;
  readonly upstreamUrl: string;
  readonly reachable: boolean;
  readonly liveness: LivenessState;
  readonly wakeStatus: "ready" | "unconfigured";
  readonly wakeHint?: string;
}

export interface ResolvedAttachmentInfo {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly bytes: number;
  readonly kind: "image" | "file";
  readonly path: string;
  readonly relativePath: string;
  readonly createdAt: string;
}

export interface ResolvedFeedbackItem extends Omit<
  FeedbackItem,
  "attachments"
> {
  readonly attachments?: readonly ResolvedAttachmentInfo[];
}

export interface ResolvedFeedbackBatch extends Omit<
  FeedbackBatch,
  "items" | "attachments"
> {
  readonly items: readonly ResolvedFeedbackItem[];
  readonly attachments: readonly ResolvedAttachmentInfo[];
}

export interface McpTextContent {
  readonly type: "text";
  readonly text: string;
}

export interface McpImageContent {
  readonly type: "image";
  readonly data: string;
  readonly mimeType: string;
}

export type McpContentBlock = McpTextContent | McpImageContent;

export interface ReadFeedbackResult {
  readonly targetId: string;
  readonly pendingCount: number;
  readonly batches: readonly ResolvedFeedbackBatch[];
  readonly attachments: readonly ResolvedAttachmentInfo[];
  readonly imageBlocks: readonly McpImageContent[];
  readonly content: readonly McpContentBlock[];
  readonly guidance?: string;
}

export interface ReplyFeedbackResult {
  readonly feedback: FeedbackBatch;
  readonly text?: string;
  readonly summary?: string;
  readonly takenOverFrom?: string;
  readonly guidance?: string;
}

export interface ReadThreadResult {
  readonly targetId: string;
  readonly thread?: Thread;
  readonly threads?: readonly Thread[];
  readonly guidance?: string;
}

export interface ReplyThreadResult {
  readonly targetId: string;
  readonly thread: Thread;
  readonly message: ThreadMessage;
  readonly takenOverFrom?: string;
  readonly guidance?: string;
}

export interface ListedArtifactSummary {
  readonly id: string;
  readonly title: string;
  readonly kind: Artifact["kind"];
  readonly namespace: string;
  readonly revision: number;
  readonly liveness: LivenessState;
  readonly href: string;
  readonly url: string;
  readonly phoneUrl?: string;
  readonly upstreamUrl?: string;
  readonly updatedAt: string;
}

export interface ListArtifactsResult {
  readonly live: readonly ListedArtifactSummary[];
  readonly offline: readonly ListedArtifactSummary[];
  readonly archived: readonly ListedArtifactSummary[];
  readonly total: number;
}

export interface ListedCollectionSummary {
  readonly id: string;
  readonly collectionId: string;
  readonly title: string;
  readonly namespace: string;
  readonly round: number;
  readonly metadata?: Record<string, unknown>;
  readonly liveness: LivenessState;
  readonly href: string;
  readonly url: string;
  readonly phoneUrl?: string;
  readonly pageCount: number;
  readonly pages: ReadonlyArray<{
    readonly id: string;
    readonly artifactId: string;
    readonly title: string;
    readonly kind: Artifact["kind"];
    readonly status: "pending" | "started" | "published";
  }>;
  readonly updatedAt: string;
}

export interface ListCollectionsResult {
  readonly collections: readonly ListedCollectionSummary[];
  readonly total: number;
}

export interface SearchAllResult {
  readonly query: string;
  readonly namespace?: string;
  readonly includeExcluded: boolean;
  readonly total: number;
  readonly hits: readonly SearchHit[];
}

export interface AskUserResult {
  readonly threadId: string;
  readonly targetId: string;
  readonly url: string;
  readonly phoneUrl?: string;
  readonly openedBrowser: boolean;
}

export interface SetStatusResult {
  readonly ok: true;
  readonly targetId: string;
  readonly status?: StatusLine;
  readonly runs: Record<string, LiveRun>;
  readonly warning?: string;
}

export interface PairToolHandlers {
  readonly create_artifact: (
    rawInput: CreateArtifactToolInput,
  ) => Promise<CreateArtifactResult>;
  readonly update_artifact: (
    rawInput: UpdateArtifactToolInput,
  ) => Promise<UpdateArtifactResult>;
  readonly create_collection: (
    rawInput: CreateCollectionToolInput,
  ) => Promise<CreateCollectionResult>;
  readonly update_collection: (
    rawInput: UpdateCollectionToolInput,
  ) => Promise<UpdateCollectionResult>;
  readonly read_artifact: (
    rawInput: ReadArtifactToolInput,
  ) => Promise<ReadArtifactResult>;
  readonly attach_url: (
    rawInput: AttachUrlToolInput,
  ) => Promise<AttachUrlResult>;
  readonly read_feedback: (
    rawInput: ReadFeedbackToolInput,
  ) => Promise<ReadFeedbackResult>;
  readonly reply_feedback: (
    rawInput: ReplyFeedbackToolInput,
  ) => Promise<ReplyFeedbackResult>;
  readonly read_thread: (
    rawInput: ReadThreadToolInput,
  ) => Promise<ReadThreadResult>;
  readonly reply_thread: (
    rawInput: ReplyThreadToolInput,
  ) => Promise<ReplyThreadResult>;
  readonly ask_user: (rawInput: AskUserToolInput) => Promise<AskUserResult>;
  readonly list_artifacts: (
    rawInput?: ListArtifactsToolInput,
  ) => Promise<ListArtifactsResult>;
  readonly list_collections: (
    rawInput?: ListCollectionsToolInput,
  ) => Promise<ListCollectionsResult>;
  readonly search_all: (
    rawInput?: SearchAllToolInput,
  ) => Promise<SearchAllResult>;
  readonly set_status: (
    rawInput: SetStatusToolInput,
  ) => Promise<SetStatusResult>;
  readonly releaseLeases: () => void;
}
