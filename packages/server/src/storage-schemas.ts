import { randomUUID } from "node:crypto";
import {
  AgentLeaseSchema,
  AnchorSchema,
  ArtifactKindSchema,
  AttachmentSchema,
  CollectionPageSchema,
  CollectionSchema,
  FeedbackBatchSchema,
  FeedbackItemSchema,
  NamespaceSchema,
  OriginRelativeHrefSchema,
  ThreadMessageSchema,
  ThreadOptionSchema,
  ThreadStateSchema,
} from "@ryansaxe/pair-protocol";
import type {
  AgentLease,
  Artifact,
  Collection,
  LivenessState,
  Revision,
  ThreadMessage,
} from "@ryansaxe/pair-protocol";
import { z } from "zod";

export const CreateArtifactInputSchema = z.object({
  id: z.string().min(1).optional(),
  title: z.string().min(1),
  kind: ArtifactKindSchema.default("html"),
  content: z.string().default(""),
  data: z.unknown().optional(),
  summary: z.string().optional(),
  round: z.number().int().positive().optional(),
  providerId: z.string().min(1).default("artifact"),
  namespace: NamespaceSchema.optional(),
  upstreamUrl: z.string().url().optional(),
  archived: z.boolean().default(false),
  scratch: z.boolean().optional(),
  parentTargetId: z.string().min(1).optional(),
  lease: AgentLeaseSchema.nullable().default(null),
});
export type CreateArtifactInput = z.input<typeof CreateArtifactInputSchema>;

export const AddRevisionInputSchema = z.object({
  content: z.string(),
  data: z.unknown().optional(),
  summary: z.string().optional(),
  round: z.number().int().positive().optional(),
  kind: ArtifactKindSchema.optional(),
  title: z.string().min(1).optional(),
  upstreamUrl: z.string().url().optional(),
});
export type AddRevisionInput = z.input<typeof AddRevisionInputSchema>;

export const UpdateArtifactInputSchema = z.object({
  title: z.string().min(1).optional(),
  namespace: NamespaceSchema.optional(),
  upstreamUrl: z.string().url().optional(),
  archived: z.boolean().optional(),
  scratch: z.boolean().optional(),
  parentTargetId: z.string().min(1).optional(),
  lease: AgentLeaseSchema.nullable().optional(),
});
export type UpdateArtifactInput = z.input<typeof UpdateArtifactInputSchema>;

export const CreateCollectionInputSchema = z.object({
  id: z.string().min(1).optional(),
  title: z.string().min(1),
  providerId: z.string().min(1).default("collection"),
  namespace: NamespaceSchema.optional(),
  baseHref: OriginRelativeHrefSchema.optional(),
  round: z.number().int().positive().default(1),
  metadata: z.record(z.unknown()).optional(),
  archived: z.boolean().default(false),
  scratch: z.boolean().optional(),
  parentTargetId: z.string().min(1).optional(),
  lease: AgentLeaseSchema.nullable().default(null),
  pages: z.array(CollectionPageSchema).default([]),
});
export type CreateCollectionInput = z.input<typeof CreateCollectionInputSchema>;

export const UpdateCollectionInputSchema = z.object({
  title: z.string().min(1).optional(),
  namespace: NamespaceSchema.optional(),
  baseHref: OriginRelativeHrefSchema.optional(),
  round: z.number().int().positive().optional(),
  metadata: z.record(z.unknown()).optional(),
  archived: z.boolean().optional(),
  scratch: z.boolean().optional(),
  parentTargetId: z.string().min(1).optional(),
  lease: AgentLeaseSchema.nullable().optional(),
  pages: z.array(CollectionPageSchema).optional(),
  preserveContentUpdatedAt: z.boolean().optional(),
});
export type UpdateCollectionInput = z.input<typeof UpdateCollectionInputSchema>;

export const LeaseHeartbeatInputSchema = z.object({
  holderId: z.string().min(1),
  cli: z.string().min(1),
  pid: z.number().int().positive().optional(),
  host: z.string().min(1).optional(),
  ttlMs: z.number().int().positive().optional(),
  startedAt: z.string().datetime().optional(),
  expiresAt: z.string().datetime().optional(),
});
export type LeaseHeartbeatInput = z.input<typeof LeaseHeartbeatInputSchema>;

export const CreateThreadInputSchema = z.object({
  id: z.string().min(1).optional(),
  pageId: z.string().min(1).optional(),
  namespace: NamespaceSchema.optional(),
  revision: z.number().int().positive().default(1),
  anchor: AnchorSchema,
  title: z.string().min(1).optional(),
  options: z.array(ThreadOptionSchema).optional(),
  lease: AgentLeaseSchema.optional(),
  author: z.enum(["reviewer", "agent"]).default("reviewer"),
  text: z.string().optional(),
  html: z.string().optional(),
  tsx: z.string().optional(),
  ack: z.boolean().optional(),
  selectedOptionId: z.string().min(1).optional(),
  attachments: z.array(AttachmentSchema).optional(),
});
export type CreateThreadInput = z.input<typeof CreateThreadInputSchema>;

export const AddThreadMessageInputSchema = z.object({
  id: z.string().min(1).optional(),
  author: z.enum(["reviewer", "agent"]),
  text: z.string().optional(),
  html: z.string().optional(),
  tsx: z.string().optional(),
  ack: z.boolean().optional(),
  selectedOptionId: z.string().min(1).optional(),
  attachments: z.array(AttachmentSchema).optional(),
  state: ThreadStateSchema.optional(),
});
export type AddThreadMessageInput = z.input<typeof AddThreadMessageInputSchema>;

export const CreateFeedbackInputSchema = z
  .object({
    id: z.string().min(1).optional(),
    revision: z.number().int().positive().default(1),
    intent: z.string().min(1).optional(),
    groupKey: z.string().min(1).optional(),
    summary: z.string().optional(),
    everythingElseLooksGood: z.boolean().default(false),
    threads: FeedbackBatchSchema.shape.threads,
    items: z.array(FeedbackItemSchema).default([]),
    attachments: z.array(AttachmentSchema).default([]),
  })
  .strict();
export type CreateFeedbackInput = z.input<typeof CreateFeedbackInputSchema>;

export const ReplyFeedbackInputSchema = z.object({
  outcome: z.enum(["updated", "answered", "acknowledged"]),
  repliedAt: z.string().datetime().optional(),
  text: z.string().optional(),
  summary: z.string().optional(),
});
export type ReplyFeedbackInput = z.input<typeof ReplyFeedbackInputSchema>;

export interface FeedbackReplyMeta {
  readonly outcome: "updated" | "answered" | "acknowledged";
  readonly repliedAt: string;
  readonly text?: string;
  readonly summary?: string;
}

export const FeedbackReplyMetaSchema = z.object({
  outcome: z.enum(["updated", "answered", "acknowledged"]),
  repliedAt: z.string().datetime(),
  text: z.string().optional(),
  summary: z.string().optional(),
});

export const RevisionMetaSidecarSchema = z.object({
  title: z.string().min(1),
});

export const CollectionContentMetaSchema = z.object({
  contentUpdatedAt: z.string().datetime(),
});

export function isLeaseOnlyArtifactPatch(
  patch: z.output<typeof UpdateArtifactInputSchema>,
): boolean {
  return (
    patch.lease !== undefined &&
    patch.title === undefined &&
    patch.namespace === undefined &&
    patch.upstreamUrl === undefined &&
    patch.archived === undefined &&
    patch.scratch === undefined &&
    patch.parentTargetId === undefined
  );
}

export function isLeaseOnlyCollectionPatch(
  patch: z.output<typeof UpdateCollectionInputSchema>,
): boolean {
  return (
    patch.lease !== undefined &&
    patch.title === undefined &&
    patch.namespace === undefined &&
    patch.baseHref === undefined &&
    patch.round === undefined &&
    patch.metadata === undefined &&
    patch.archived === undefined &&
    patch.scratch === undefined &&
    patch.parentTargetId === undefined &&
    patch.pages === undefined
  );
}

export function hasCollectionContentChange(
  patch: z.output<typeof UpdateCollectionInputSchema>,
): boolean {
  return (
    patch.title !== undefined ||
    patch.baseHref !== undefined ||
    patch.round !== undefined ||
    patch.metadata !== undefined ||
    patch.pages !== undefined
  );
}

export function mergeCollectionUpdate(
  existing: Collection,
  patch: z.output<typeof UpdateCollectionInputSchema>,
  timestamp: string,
): Collection {
  const next: Record<string, unknown> = {
    ...existing,
    updatedAt: isLeaseOnlyCollectionPatch(patch)
      ? existing.updatedAt
      : timestamp,
  };
  for (const key of [
    "title",
    "namespace",
    "baseHref",
    "round",
    "metadata",
    "archived",
    "scratch",
    "parentTargetId",
    "lease",
    "pages",
  ] as const) {
    if (patch[key] !== undefined) next[key] = patch[key];
  }
  return CollectionSchema.parse(next);
}

export function buildThreadMessage(
  input: Omit<z.output<typeof AddThreadMessageInputSchema>, "state">,
  timestamp: string,
): ThreadMessage {
  return ThreadMessageSchema.parse({
    id: input.id ?? `msg-${randomUUID().slice(0, 12)}`,
    author: input.author,
    ...(input.text === undefined ? {} : { text: input.text }),
    ...(input.html === undefined ? {} : { html: input.html }),
    ...(input.tsx === undefined ? {} : { tsx: input.tsx }),
    ...(input.ack === undefined ? {} : { ack: input.ack }),
    ...(input.selectedOptionId === undefined
      ? {}
      : { selectedOptionId: input.selectedOptionId }),
    ...(input.attachments === undefined
      ? {}
      : { attachments: input.attachments }),
    createdAt: timestamp,
  });
}

const DEFAULT_LEASE_TTL_MS = 60_000;

export function buildLeaseFromHeartbeat(
  input: z.output<typeof LeaseHeartbeatInputSchema>,
): AgentLease {
  const nowMs = Date.now();
  const ttlMs = input.ttlMs ?? DEFAULT_LEASE_TTL_MS;
  const startedAt = input.startedAt ?? new Date(nowMs).toISOString();
  const expiresAt = input.expiresAt ?? new Date(nowMs + ttlMs).toISOString();
  return AgentLeaseSchema.parse({
    holderId: input.holderId,
    cli: input.cli,
    ...(input.pid === undefined ? {} : { pid: input.pid }),
    ...(input.host === undefined ? {} : { host: input.host }),
    startedAt,
    expiresAt,
  });
}

export interface RevisionReadResult {
  readonly artifact: Artifact;
  readonly revision: Revision;
  readonly title: string;
  readonly content: string;
  readonly data: unknown;
  readonly hasData: boolean;
}

export interface LeaseResult {
  readonly targetId: string;
  readonly targetKind: "artifact" | "collection";
  readonly lease: AgentLease;
  readonly liveness: LivenessState;
}

export function findLatestRevisionIndex(artifact: Artifact): number {
  const match = artifact.revisions.findIndex(
    (r) => r.number === artifact.currentRevision,
  );
  return match >= 0 ? match : artifact.revisions.length - 1;
}

export function buildReplacedRevisionEntry(options: {
  readonly existing: Artifact;
  readonly latestRev: Revision;
  readonly input: z.output<typeof AddRevisionInputSchema>;
  readonly files: { readonly contentPath: string; readonly dataPath?: string };
}): Revision {
  const { existing, latestRev, input, files } = options;
  const nextSummary = input.summary ?? latestRev.summary;
  const nextRound = input.round ?? latestRev.round;
  return {
    number: latestRev.number,
    kind: input.kind ?? existing.kind,
    ...(nextSummary ? { summary: nextSummary } : {}),
    ...(nextRound === undefined ? {} : { round: nextRound }),
    contentPath: files.contentPath,
    ...(files.dataPath ? { dataPath: files.dataPath } : {}),
    createdAt: latestRev.createdAt,
  };
}
