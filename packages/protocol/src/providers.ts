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

type MaybePromise<T> = Promise<T> | T;
const nonEmpty = z.string().min(1);

export const NotificationCategorySchema = nonEmpty;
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
  groupKey: nonEmpty.optional(),
  threadId: nonEmpty.optional(),
  statusLabel: nonEmpty.optional(),
};

export const NotificationItemSchema = z.object({
  ...NotificationMetaShape,
  id: nonEmpty,
  providerId: nonEmpty,
  namespace: NamespaceSchema,
  targetId: nonEmpty,
  title: nonEmpty,
  summary: nonEmpty,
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
  id: nonEmpty,
  providerId: nonEmpty,
  namespace: NamespaceSchema,
  targetId: nonEmpty,
  title: nonEmpty,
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
  listNotifications(): MaybePromise<readonly NotificationItem[]>;
  markRead?(notificationId: string): MaybePromise<void>;
}

export interface SearchAdapter {
  readonly id: string;
  listDocuments(): MaybePromise<readonly SearchDocument[]>;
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

interface PluginCollectionTargetFields {
  readonly round?: number;
  readonly pages?: readonly PluginCollectionPageInput[];
  readonly metadata?: Record<string, unknown>;
  readonly scratch?: boolean;
  readonly parentTargetId?: string;
  readonly lease?: AgentLease | null;
}

export interface PluginCreateCollectionInput extends PluginCollectionTargetFields {
  readonly id?: string;
  readonly title: string;
  readonly providerId: string;
  readonly namespace?: string;
}

export interface PluginUpdateCollectionInput extends PluginCollectionTargetFields {
  readonly collectionId: string;
  readonly title?: string;
  readonly replacePages?: boolean;
  readonly archived?: boolean;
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

interface PluginThreadEventBase {
  readonly targetId: string;
  readonly collection?: Collection;
  readonly artifact?: Artifact;
  readonly thread: Thread;
}

export interface PluginThreadCreatedInput extends PluginThreadEventBase {
  readonly message: ThreadMessage;
}

export type PluginThreadRepliedInput = PluginThreadCreatedInput;

export interface PluginThreadResolvedInput extends PluginThreadEventBase {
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
  register(context: PairPluginContext): MaybePromise<void>;
  onCreateCollection?(
    input: PluginCreateCollectionInput,
  ): MaybePromise<PluginCollectionMutationResult | void>;
  onUpdateCollection?(
    input: PluginUpdateCollectionInput,
  ): MaybePromise<PluginCollectionMutationResult | void>;
  onUpsertCollectionPage?(
    input: PluginUpsertCollectionPageInput,
  ): MaybePromise<PluginCollectionPageResult | void>;
  getOverlayConfig?(
    input: PluginOverlayConfigInput,
  ): MaybePromise<Partial<OverlayConfig> | undefined>;
  getCollectionSnapshots?(
    input: PluginSnapshotQueryInput,
  ): readonly SnapshotSummary[] | undefined;
  validateSubmission?(
    input: PluginValidateSubmissionInput,
  ): MaybePromise<PluginValidateSubmissionResult | void>;
  onFeedbackSubmitted?(input: PluginFeedbackSubmittedInput): MaybePromise<void>;
  shouldNotifyFeedbackReply?(
    input: PluginFeedbackReplyNotificationInput,
  ): MaybePromise<
    boolean | PluginFeedbackReplyNotificationDecision | undefined
  >;
  allowUnfinishedOnUpdatedReply?(input: {
    readonly collection: Collection;
    readonly batch: FeedbackBatch;
  }): boolean;
  onThreadCreated?(input: PluginThreadCreatedInput): MaybePromise<void>;
  onThreadReplied?(input: PluginThreadRepliedInput): MaybePromise<void>;
  onThreadResolved?(input: PluginThreadResolvedInput): MaybePromise<void>;
  afterTool?(event: PluginAfterToolEvent): MaybePromise<string | undefined>;
}
