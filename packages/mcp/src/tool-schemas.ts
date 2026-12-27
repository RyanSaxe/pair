import {
  AgentLeaseSchema,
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
export const MAX_TARGET_TITLE_CHARS = 60;

const PAGE_TITLE_TOO_LONG_MSG = `Collection page title must be at most ${MAX_COLLECTION_PAGE_TITLE_CHARS} characters. Keep sidebar/outline titles short and subject-first; put the full headline inside <Page title="...">.`;
const TARGET_TITLE_TOO_LONG_MSG = `Title must be at most ${MAX_TARGET_TITLE_CHARS} characters. Keep hub/outline titles concise; put the full headline inside <Page title="...">.`;

const COLLECTION_METADATA_HINT_ERROR_MAP: z.ZodErrorMap = (issue, ctx) => {
  if (issue.code === z.ZodIssueCode.unrecognized_keys) {
    const keys = issue.keys.map((key) => `"${key}"`).join(", ");
    return {
      message: `Unrecognized top-level key(s): ${keys}. Pass provider-specific or custom fields inside "metadata" instead.`,
    };
  }
  return { message: ctx.defaultError };
};

const TargetTitleSchema = z
  .string()
  .min(1)
  .max(MAX_TARGET_TITLE_CHARS, TARGET_TITLE_TOO_LONG_MSG)
  .describe(
    `Short subject-first title (max ${MAX_TARGET_TITLE_CHARS} chars; ${MAX_COLLECTION_PAGE_TITLE_CHARS} chars when publishing a collection page). Put longer headlines inside <Page title="...">.`,
  );

const CollectionPageTitleSchema = z
  .string()
  .min(1)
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

const ParentTargetIdSchema = z
  .string()
  .min(1)
  .optional()
  .describe(
    "Optional parent artifact or collection ID. Attached children stay grouped under their parent, never catch /, and archive with their parent.",
  );

export const CreateArtifactToolShape = {
  id: z.string().min(1).optional(),
  title: TargetTitleSchema,
  kind: z.enum(["html", "tsx"]).default("html"),
  content: z.string(),
  data: z.unknown().optional(),
  summary: z.string().optional(),
  namespace: NamespaceSchema.optional(),
  providerId: z.string().min(1).default("artifact"),
  collectionId: z.string().min(1).optional(),
  pageId: z.string().min(1).optional(),
  round: z.number().int().positive().optional(),
  status: z.enum(["pending", "started", "published"]).optional(),
  scratch: ScratchSchema,
  parentTargetId: ParentTargetIdSchema,
  lease: AgentLeaseSchema.nullable().optional(),
};
export const CreateArtifactToolObjectSchema = z
  .object(CreateArtifactToolShape)
  .strict();
export const CreateArtifactToolInputSchema =
  CreateArtifactToolObjectSchema.superRefine((val, ctx) => {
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

export const UpdateArtifactToolShape = {
  id: z.string().min(1),
  content: z.string().min(1).optional(),
  data: z.unknown().optional(),
  summary: z.string().optional(),
  title: TargetTitleSchema.optional(),
  kind: z.enum(["html", "tsx"]).optional(),
  collectionId: z.string().min(1).optional(),
  pageId: z.string().min(1).optional(),
  round: z.number().int().positive().optional(),
  status: z.enum(["pending", "started", "published"]).optional(),
  archived: z
    .boolean()
    .optional()
    .describe(
      "Set true to archive this artifact or URL proxy, or false to restore it.",
    ),
};
export const UpdateArtifactToolObjectSchema = z
  .object(UpdateArtifactToolShape)
  .strict();
export const UpdateArtifactToolInputSchema =
  UpdateArtifactToolObjectSchema.superRefine((val, ctx) => {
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
  id: z.string().min(1),
  title: CollectionPageTitleSchema,
  kind: z.enum(["html", "tsx", "url"]).default("html"),
  content: z.string().default(""),
  url: z.string().url().optional(),
  data: z.unknown().optional(),
  status: z.enum(["pending", "started", "published"]).default("published"),
  progressNote: z.string().optional(),
  summary: z.string().optional(),
  updated: z.boolean().optional(),
});
export type CollectionPageInput = z.input<typeof CollectionPageInputSchema>;

export const CreateCollectionToolShape = {
  title: TargetTitleSchema,
  id: z.string().min(1).optional(),
  namespace: NamespaceSchema.optional(),
  providerId: z.string().min(1).default("collection"),
  round: z.number().int().positive().default(1),
  pages: z.array(CollectionPageInputSchema).default([]),
  metadata: z.record(z.unknown()).optional(),
  openBrowser: z.boolean().default(false),
  scratch: ScratchSchema,
  parentTargetId: ParentTargetIdSchema,
  lease: AgentLeaseSchema.nullable().optional(),
};
export const CreateCollectionToolInputSchema = z
  .object(CreateCollectionToolShape, {
    errorMap: COLLECTION_METADATA_HINT_ERROR_MAP,
  })
  .strict();
export type CreateCollectionToolInput = z.input<
  typeof CreateCollectionToolInputSchema
>;

export const UpdateCollectionToolShape = {
  collectionId: z.string().min(1),
  title: TargetTitleSchema.optional(),
  round: z.number().int().positive().optional(),
  pages: z.array(CollectionPageInputSchema).optional(),
  replacePages: z.boolean().optional(),
  metadata: z.record(z.unknown()).optional(),
  archived: z.boolean().optional(),
};
export const UpdateCollectionToolInputSchema = z
  .object(UpdateCollectionToolShape, {
    errorMap: COLLECTION_METADATA_HINT_ERROR_MAP,
  })
  .strict();
export type UpdateCollectionToolInput = z.input<
  typeof UpdateCollectionToolInputSchema
>;

export const ReadArtifactToolShape = {
  artifactId: z.string().min(1),
  revision: z.number().int().positive().optional(),
};
export const ReadArtifactToolInputSchema = z
  .object(ReadArtifactToolShape)
  .strict();
export type ReadArtifactToolInput = z.input<typeof ReadArtifactToolInputSchema>;

export const AttachUrlToolShape = {
  id: z.string().min(1).optional(),
  title: TargetTitleSchema,
  url: z.string().url(),
  summary: z.string().optional(),
  namespace: NamespaceSchema.optional(),
  providerId: z.string().min(1).default("artifact"),
  scratch: ScratchSchema,
  parentTargetId: ParentTargetIdSchema,
  lease: AgentLeaseSchema.nullable().optional(),
};
export const AttachUrlToolInputSchema = z.object(AttachUrlToolShape).strict();
export type AttachUrlToolInput = z.input<typeof AttachUrlToolInputSchema>;

export const ReadFeedbackToolShape = {
  targetId: z.string().min(1),
  includeReplied: z.boolean().default(false),
};
export const ReadFeedbackToolInputSchema = z
  .object(ReadFeedbackToolShape)
  .strict();
export type ReadFeedbackToolInput = z.input<typeof ReadFeedbackToolInputSchema>;

export const ReplyFeedbackToolShape = {
  targetId: z.string().min(1),
  batchId: z.string().min(1),
  outcome: z.enum(["updated", "answered", "acknowledged"]),
  text: z.string().optional(),
  summary: z.string().optional(),
};
export const ReplyFeedbackToolInputSchema = z
  .object(ReplyFeedbackToolShape)
  .strict();
export type ReplyFeedbackToolInput = z.input<
  typeof ReplyFeedbackToolInputSchema
>;

export const ReadThreadToolShape = {
  targetId: z.string().min(1),
  threadId: z.string().min(1).optional(),
};
export const ReadThreadToolInputSchema = z.object(ReadThreadToolShape).strict();
export type ReadThreadToolInput = z.input<typeof ReadThreadToolInputSchema>;

export const ReplyThreadToolShape = {
  targetId: z.string().min(1),
  threadId: z.string().min(1),
  ack: z.boolean().optional(),
  text: z.string().optional(),
  html: z.string().optional(),
  tsx: z.string().optional(),
  state: ThreadStateSchema.optional().describe(
    'Optional next thread state. Omit for normal replies: substantive agent replies automatically mark the thread "unread" for the reviewer (and "waiting" is ignored on substantive agent replies). Pass "resolved" only to close a settled thread.',
  ),
};
export const ReplyThreadToolInputSchema = z
  .object(ReplyThreadToolShape)
  .strict();
export type ReplyThreadToolInput = z.input<typeof ReplyThreadToolInputSchema>;

export const ListArtifactsToolShape = {
  namespace: NamespaceSchema.optional(),
};
export const ListArtifactsToolInputSchema = z
  .object(ListArtifactsToolShape)
  .strict();
export type ListArtifactsToolInput = z.input<
  typeof ListArtifactsToolInputSchema
>;

export const ListCollectionsToolShape = {
  namespace: NamespaceSchema.optional(),
};
export const ListCollectionsToolInputSchema = z
  .object(ListCollectionsToolShape)
  .strict();
export type ListCollectionsToolInput = z.input<
  typeof ListCollectionsToolInputSchema
>;

export const SearchAllToolShape = {
  text: z.string().default(""),
  namespace: NamespaceSchema.optional(),
  includeExcluded: z.boolean().default(false),
  limit: z.number().int().positive().optional(),
};
export const SearchAllToolInputSchema = z.object(SearchAllToolShape).strict();
export type SearchAllToolInput = z.input<typeof SearchAllToolInputSchema>;

export const GetComponentReferenceToolShape = {
  component: z.string().trim().min(1).optional(),
};
export const GetComponentReferenceToolInputSchema = z
  .object(GetComponentReferenceToolShape)
  .strict();

export const AskUserContextSchema = z.object({
  source: z.string().min(1),
  label: z.string().min(1),
  branch: z.string().min(1).optional(),
  cwd: z.string().min(1).optional(),
  href: z.string().min(1).optional(),
});

export const AskUserToolShape = {
  question: z.string().trim().min(1),
  title: z.string().trim().min(1).optional(),
  targetId: z.string().min(1).optional(),
  context: AskUserContextSchema.optional(),
  namespace: NamespaceSchema.optional(),
  options: z.array(ThreadOptionSchema).optional(),
  html: z.string().optional(),
  tsx: z.string().optional(),
  openBrowser: z.boolean().default(true),
};
export const AskUserToolInputSchema = z.object(AskUserToolShape).strict();
export type AskUserToolInput = z.input<typeof AskUserToolInputSchema>;

export const SetStatusToolShape = {
  targetId: z.string().min(1),
  text: z.string().nullable().optional(),
  runId: z.string().min(1).optional(),
  label: z.string().min(1).optional(),
  state: z.enum(["running", "done", "error"]).optional(),
  threadId: z.string().min(1).optional(),
};
export const SetStatusToolObjectSchema = z.object(SetStatusToolShape).strict();
export const SetStatusToolInputSchema = SetStatusToolObjectSchema.superRefine(
  (val, ctx) => {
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
  },
);
export type SetStatusToolInput = z.input<typeof SetStatusToolInputSchema>;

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

export interface CreateArtifactResult {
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
  readonly wakeStatus: "ready" | "unconfigured";
  readonly wakeHint?: string;
  readonly takenOverFrom?: string;
  readonly warnings?: readonly string[];
  readonly guidance?: string;
  readonly [key: string]: unknown;
}

export interface UpdateArtifactResult {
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
  readonly wakeStatus: "ready" | "unconfigured";
  readonly wakeHint?: string;
  readonly takenOverFrom?: string;
  readonly warnings?: readonly string[];
  readonly guidance?: string;
  readonly [key: string]: unknown;
}

export interface PublishedCollectionPageSummary {
  readonly id: string;
  readonly artifactId: string;
  readonly href: string;
  readonly url: string;
}

export interface CreateCollectionResult {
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
  readonly openedBrowser: boolean;
  readonly wakeStatus: "ready" | "unconfigured";
  readonly wakeHint?: string;
  readonly takenOverFrom?: string;
  readonly warnings?: readonly string[];
  readonly guidance?: string;
  readonly [key: string]: unknown;
}

export interface UpdateCollectionResult {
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
  readonly archived: boolean;
  readonly wakeStatus: "ready" | "unconfigured";
  readonly wakeHint?: string;
  readonly takenOverFrom?: string;
  readonly warnings?: readonly string[];
  readonly guidance?: string;
  readonly [key: string]: unknown;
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

export interface ListedCollectionPageSummary {
  readonly id: string;
  readonly artifactId: string;
  readonly title: string;
  readonly kind: Artifact["kind"];
  readonly status: "pending" | "started" | "published";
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
  readonly pages: readonly ListedCollectionPageSummary[];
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
