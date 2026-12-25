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
import type {
  AskUserToolInput,
  AttachUrlToolInput,
  CreateArtifactToolInput,
  CreateCollectionToolInput,
  ListArtifactsToolInput,
  ListCollectionsToolInput,
  ReadArtifactToolInput,
  ReadFeedbackToolInput,
  ReadThreadToolInput,
  ReplyFeedbackToolInput,
  ReplyThreadToolInput,
  SearchAllToolInput,
  SetStatusToolInput,
  UpdateArtifactToolInput,
  UpdateCollectionToolInput,
} from "./tool-schemas.ts";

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
  readonly threads: readonly Thread[];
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
