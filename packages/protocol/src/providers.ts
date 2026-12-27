import { z } from "zod";
import type { OverlayConfig, SnapshotSummary } from "./overlay-types.ts";
import type {
  AgentLease,
  Artifact,
  ArtifactKind,
  Collection,
  CollectionPage,
  FeedbackBatch,
  LivenessState,
  Thread,
  ThreadMessage,
} from "./domain.ts";
import { NamespaceSchema, OriginRelativeHrefSchema } from "./urls.ts";

export const NotificationCategorySchema = z.string().min(1);
export type NotificationCategory = z.infer<typeof NotificationCategorySchema>;

/**
 * `review` stays listed and counts on the Bell until settled by its provider or
 * action. `quiet` never counts on the Bell. Omitted uses standard unread rules.
 */
export const NotificationAttentionSchema = z.enum(["review", "quiet"]);
export type NotificationAttention = z.infer<typeof NotificationAttentionSchema>;

/** Optional generic attention and explicit-link coalescing fields. */
export const NotificationMetaShape = {
  attention: NotificationAttentionSchema.optional(),
  groupKey: z.string().min(1).optional(),
  threadId: z.string().min(1).optional(),
  statusLabel: z.string().min(1).optional(),
};

export const NotificationItemSchema = z.object({
  ...NotificationMetaShape,
  id: z.string().min(1),
  providerId: z.string().min(1),
  namespace: NamespaceSchema,
  targetId: z.string().min(1),
  title: z.string().min(1),
  summary: z.string().min(1),
  category: NotificationCategorySchema,
  href: OriginRelativeHrefSchema,
  fallbackHref: OriginRelativeHrefSchema,
  unread: z.boolean().default(true),
  createdAt: z.string().datetime(),
});
export type NotificationItem = z.infer<typeof NotificationItemSchema>;

export const SearchTierSchema = z.enum([
  "pinned",
  "live",
  "recent",
  "archived",
  "excluded",
]);
export type SearchTier = z.infer<typeof SearchTierSchema>;

export const SearchDocumentSchema = z.object({
  id: z.string().min(1),
  providerId: z.string().min(1),
  namespace: NamespaceSchema,
  targetId: z.string().min(1),
  title: z.string().min(1),
  subtitle: z.string().optional(),
  body: z.string(),
  href: OriginRelativeHrefSchema,
  tier: SearchTierSchema.default("live"),
  tags: z.array(z.string()).default([]),
  updatedAt: z.string().datetime(),
});
export type SearchDocument = z.infer<typeof SearchDocumentSchema>;

export interface SearchQuery {
  readonly text: string;
  readonly namespace?: string;
  readonly includeExcluded?: boolean;
  readonly limit?: number;
}

export interface SearchHit {
  readonly document: SearchDocument;
  readonly snippet: string;
  readonly score: number;
}

export interface NotificationProvider {
  readonly id: string;
  listNotifications():
    | Promise<readonly NotificationItem[]>
    | readonly NotificationItem[];
  markRead?(notificationId: string): Promise<void> | void;
}

export interface SearchAdapter {
  readonly id: string;
  listDocuments():
    | Promise<readonly SearchDocument[]>
    | readonly SearchDocument[];
}

export interface PluginCollectionPageInput {
  readonly id: string;
  readonly title: string;
  readonly kind?: ArtifactKind;
  readonly content?: string;
  readonly url?: string;
  readonly data?: unknown;
  readonly status?: CollectionPage["status"];
  readonly progressNote?: string;
  readonly summary?: string;
  readonly updated?: boolean;
}

export interface PluginCreateCollectionInput {
  readonly id?: string;
  readonly title: string;
  readonly providerId: string;
  readonly namespace?: string;
  readonly round?: number;
  readonly pages?: readonly PluginCollectionPageInput[];
  readonly metadata?: Record<string, unknown>;
  readonly scratch?: boolean;
  readonly parentTargetId?: string;
  readonly lease?: AgentLease | null;
}

export interface PluginUpdateCollectionInput {
  readonly collectionId: string;
  readonly title?: string;
  readonly round?: number;
  readonly pages?: readonly PluginCollectionPageInput[];
  readonly replacePages?: boolean;
  readonly metadata?: Record<string, unknown>;
  readonly archived?: boolean;
  readonly scratch?: boolean;
  readonly parentTargetId?: string;
  readonly lease?: AgentLease | null;
}

export interface PluginUpsertCollectionPageInput {
  readonly collectionId: string;
  readonly pageId: string;
  readonly title: string;
  readonly kind: "html" | "tsx";
  readonly content: string;
  readonly data?: unknown;
  readonly summary?: string;
  readonly round?: number;
  readonly status?: CollectionPage["status"];
  readonly artifactId: string;
}

export interface PluginCollectionMutationResult {
  readonly collection?: Collection;
  readonly href?: string;
  readonly extra?: Record<string, unknown>;
}

export interface PluginCollectionPageResult {
  readonly href?: string;
  readonly round?: number;
  readonly artifactId?: string;
  readonly revision?: number;
  readonly extra?: Record<string, unknown>;
}

export type PluginAfterToolName =
  | "create_collection"
  | "update_collection"
  | "create_artifact"
  | "update_artifact"
  | "read_feedback"
  | "reply_feedback"
  | "read_thread"
  | "reply_thread";

export interface PluginAfterToolEvent {
  readonly tool: PluginAfterToolName;
  readonly targetId: string;
  readonly providerId: string;
  readonly input: Record<string, unknown>;
  readonly result: Record<string, unknown>;
}

export interface PairPluginContext {
  registerNotificationProvider(provider: NotificationProvider): void;
  registerSearchAdapter(adapter: SearchAdapter): void;
}

export interface PluginOverlayConfigInput {
  readonly collection: Collection;
  readonly pageId?: string;
  readonly revision: number;
  readonly liveness: LivenessState;
  readonly baseConfig: OverlayConfig;
}

export interface PluginSnapshotQueryInput {
  readonly collection: Collection;
  readonly pageId?: string;
  readonly route?: string;
}

export interface PluginValidateSubmissionInput {
  readonly collection: Collection;
  readonly intent?: string;
  readonly summary?: string;
  readonly noteCount?: number;
  readonly inputs?: Record<string, unknown>;
  readonly attachmentCount?: number;
}

export interface PluginValidateSubmissionResult {
  readonly allowed: boolean;
  readonly reason?: string;
  readonly statusCode?: number;
}

export interface PluginFeedbackSubmittedInput {
  readonly collection: Collection;
  readonly batch: FeedbackBatch;
}

export interface PluginThreadCreatedInput {
  readonly targetId: string;
  readonly collection?: Collection;
  readonly artifact?: Artifact;
  readonly thread: Thread;
  readonly message: ThreadMessage;
}

export interface PluginThreadRepliedInput {
  readonly targetId: string;
  readonly collection?: Collection;
  readonly artifact?: Artifact;
  readonly thread: Thread;
  readonly message: ThreadMessage;
}

export interface PluginThreadResolvedInput {
  readonly targetId: string;
  readonly collection?: Collection;
  readonly artifact?: Artifact;
  readonly thread: Thread;
  readonly resolved: boolean;
}

export interface PluginFeedbackReplyNotificationInput {
  readonly targetId: string;
  readonly collection?: Collection;
  readonly artifact?: Artifact;
  readonly batch: FeedbackBatch;
  readonly outcome: "updated" | "answered" | "acknowledged";
  readonly text?: string;
  readonly summary?: string;
}

export interface PluginFeedbackReplyNotificationDecision {
  readonly notify: boolean;
  readonly title?: string;
  readonly summary?: string;
  readonly category?: NotificationCategory;
  readonly attention?: NotificationAttention;
  readonly groupKey?: string;
  readonly threadId?: string;
  readonly statusLabel?: string;
}

export const PLUGIN_API_VERSION = 1;

export interface PairPlugin {
  readonly id: string;
  readonly version?: string;
  readonly pluginApiVersion?: number;
  readonly minHubVersion?: string;
  readonly namespace?: string;
  readonly kindLabel?: string;
  register(context: PairPluginContext): Promise<void> | void;
  onCreateCollection?(
    input: PluginCreateCollectionInput,
  ):
    | Promise<PluginCollectionMutationResult | void>
    | PluginCollectionMutationResult
    | void;
  onUpdateCollection?(
    input: PluginUpdateCollectionInput,
  ):
    | Promise<PluginCollectionMutationResult | void>
    | PluginCollectionMutationResult
    | void;
  onUpsertCollectionPage?(
    input: PluginUpsertCollectionPageInput,
  ):
    | Promise<PluginCollectionPageResult | void>
    | PluginCollectionPageResult
    | void;
  getOverlayConfig?(
    input: PluginOverlayConfigInput,
  ):
    | Promise<Partial<OverlayConfig> | undefined>
    | Partial<OverlayConfig>
    | undefined;
  getCollectionSnapshots?(
    input: PluginSnapshotQueryInput,
  ): readonly SnapshotSummary[] | undefined;
  validateSubmission?(
    input: PluginValidateSubmissionInput,
  ):
    | Promise<PluginValidateSubmissionResult | void>
    | PluginValidateSubmissionResult
    | void;
  onFeedbackSubmitted?(
    input: PluginFeedbackSubmittedInput,
  ): Promise<void> | void;
  shouldNotifyFeedbackReply?(
    input: PluginFeedbackReplyNotificationInput,
  ):
    | Promise<boolean | PluginFeedbackReplyNotificationDecision | undefined>
    | boolean
    | PluginFeedbackReplyNotificationDecision
    | undefined;
  onThreadCreated?(input: PluginThreadCreatedInput): Promise<void> | void;
  onThreadReplied?(input: PluginThreadRepliedInput): Promise<void> | void;
  onThreadResolved?(input: PluginThreadResolvedInput): Promise<void> | void;
  afterTool?(
    event: PluginAfterToolEvent,
  ): Promise<string | undefined> | string | undefined;
}
