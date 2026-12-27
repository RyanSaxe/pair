import { z } from "zod";
import { NamespaceSchema, OriginRelativeHrefSchema } from "./urls.ts";

/** Private-Use Unicode sentinels emitted by SQLite FTS5 snippet() so literal `[...]` text is never corrupted. */
export const SEARCH_SNIPPET_MARK_OPEN = "\uE000";
export const SEARCH_SNIPPET_MARK_CLOSE = "\uE001";

export const ArtifactKindSchema = z.enum(["html", "tsx", "url"]);
export type ArtifactKind = z.infer<typeof ArtifactKindSchema>;

export const LivenessStateSchema = z.enum(["live", "offline", "archived"]);
export type LivenessState = z.infer<typeof LivenessStateSchema>;

export const AgentLeaseSchema = z.object({
  holderId: z.string().min(1),
  cli: z.string().min(1),
  pid: z.number().int().positive().optional(),
  host: z.string().min(1).optional(),
  startedAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
});
export type AgentLease = z.infer<typeof AgentLeaseSchema>;

export interface DeriveLivenessInput {
  readonly archived?: boolean;
  /** A scratch target archives itself once unheld and no unread replies or drafts remain. */
  readonly scratch?: boolean;
  /** True when unread threads or unsent drafts keep a released scratch target visible. */
  readonly hasActiveReviewerState?: boolean;
  readonly lease?: AgentLease | null;
  readonly upstreamReachable?: boolean;
  readonly nowMs?: number;
}

function isLeaseHeld(
  lease: AgentLease | null | undefined,
  nowMs: number,
): boolean {
  const expiresMs = Date.parse(lease?.expiresAt ?? "");
  return Number.isFinite(expiresMs) && expiresMs > nowMs;
}

export function deriveLiveness(input: DeriveLivenessInput): LivenessState {
  if (input.archived) return "archived";
  const held = isLeaseHeld(input.lease, input.nowMs ?? Date.now());
  if (input.scratch && !held && !input.hasActiveReviewerState) {
    return "archived";
  }
  return held && input.upstreamReachable !== false ? "live" : "offline";
}

export const AnchorRectSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number().nonnegative(),
  height: z.number().nonnegative(),
  offsetY: z.number().optional(),
  pxHeight: z.number().nonnegative().optional(),
});

export const AnchorSchema = z.object({
  type: z.enum(["text", "element", "region", "page", "external"]),
  quote: z.string().optional(),
  prefix: z.string().optional(),
  suffix: z.string().optional(),
  selector: z.string().optional(),
  rect: AnchorRectSchema.optional(),
  route: z.string().optional(),
  pageId: z.string().optional(),
  source: z.string().optional(),
  label: z.string().optional(),
  branch: z.string().optional(),
  cwd: z.string().optional(),
  href: z.string().optional(),
});
export type Anchor = z.infer<typeof AnchorSchema>;

export const ThreadOptionSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  description: z.string().optional(),
});
export type ThreadOption = z.infer<typeof ThreadOptionSchema>;

export const AttachmentSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  mimeType: z.string().min(1),
  bytes: z.number().int().nonnegative(),
  path: z.string().min(1),
  kind: z.enum(["image", "file"]),
  createdAt: z.string().datetime(),
});
export type Attachment = z.infer<typeof AttachmentSchema>;

export const ThreadStateSchema = z.enum([
  "unread",
  "replying",
  "waiting",
  "resolved",
]);
export type ThreadState = z.infer<typeof ThreadStateSchema>;

export const ReactionSchema = z.string().regex(/^\p{RGI_Emoji}$/v);

export const ThreadMessageSchema = z.object({
  id: z.string().min(1),
  author: z.enum(["reviewer", "agent"]),
  text: z.string().optional(),
  html: z.string().optional(),
  tsx: z.string().optional(),
  ack: z.boolean().optional(),
  reactions: z
    .array(ReactionSchema)
    .refine((values) => new Set(values).size === values.length)
    .optional(),
  selectedOptionId: z.string().min(1).optional(),
  attachments: z.array(AttachmentSchema).optional(),
  createdAt: z.string().datetime(),
});
export type ThreadMessage = z.infer<typeof ThreadMessageSchema>;

export const ThreadSchema = z.object({
  id: z.string().min(1),
  targetId: z.string().min(1),
  pageId: z.string().optional(),
  namespace: NamespaceSchema.optional(),
  revision: z.number().int().positive(),
  anchor: AnchorSchema,
  title: z.string().optional(),
  options: z.array(ThreadOptionSchema).optional(),
  lease: AgentLeaseSchema.optional(),
  state: ThreadStateSchema,
  pinned: z.boolean().optional(),
  messages: z.array(ThreadMessageSchema).min(1),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type Thread = z.infer<typeof ThreadSchema>;

export const FeedbackItemSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(["note", "decision", "checklist", "question", "drawing"]),
  pageId: z.string().optional(),
  revision: z.number().int().positive().optional(),
  label: z.string().optional(),
  text: z.string().optional(),
  value: z.union([z.string(), z.array(z.string())]).optional(),
  anchor: AnchorSchema.optional(),
  attachments: z.array(AttachmentSchema).optional(),
});
export type FeedbackItem = z.infer<typeof FeedbackItemSchema>;

export const FeedbackBatchSchema = z.object({
  id: z.string().min(1),
  targetId: z.string().min(1),
  revision: z.number().int().positive(),
  intent: z.string().min(1).optional(),
  /** Optional explicit coalescing key carried onto notifications for this batch. */
  groupKey: z.string().min(1).optional(),
  summary: z.string().optional(),
  everythingElseLooksGood: z.boolean().default(false),
  threads: z
    .array(
      z.object({
        id: z.string().min(1),
        messages: z.array(ThreadMessageSchema),
        resolved: z.boolean().optional(),
      }),
    )
    .optional(),
  items: z.array(FeedbackItemSchema),
  attachments: z.array(AttachmentSchema).default([]),
  createdAt: z.string().datetime(),
  repliedAt: z.string().datetime().optional(),
  outcome: z.enum(["updated", "answered", "acknowledged"]).optional(),
});
export type FeedbackBatch = z.infer<typeof FeedbackBatchSchema>;

export const RevisionSchema = z.object({
  number: z.number().int().positive(),
  kind: ArtifactKindSchema,
  summary: z.string().optional(),
  round: z.number().int().positive().optional(),
  contentPath: z.string().min(1),
  dataPath: z.string().min(1).optional(),
  createdAt: z.string().datetime(),
});
export type Revision = z.infer<typeof RevisionSchema>;

export const ArtifactSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  kind: ArtifactKindSchema,
  providerId: z.string().min(1).default("artifact"),
  namespace: NamespaceSchema.optional(),
  upstreamUrl: z.string().url().optional(),
  archived: z.boolean().default(false),
  scratch: z.boolean().optional(),
  parentTargetId: z.string().min(1).optional(),
  lease: AgentLeaseSchema.nullable().default(null),
  currentRevision: z.number().int().positive(),
  revisions: z.array(RevisionSchema).min(1),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type Artifact = z.infer<typeof ArtifactSchema>;

export const CollectionPageSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  artifactId: z.string().min(1),
  href: OriginRelativeHrefSchema,
  status: z.enum(["pending", "started", "published"]).default("published"),
  progressNote: z.string().optional(),
  unseen: z.boolean().optional(),
});
export type CollectionPage = z.infer<typeof CollectionPageSchema>;

export const CollectionSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  providerId: z.string().min(1).default("collection"),
  namespace: NamespaceSchema.optional(),
  baseHref: OriginRelativeHrefSchema.optional(),
  round: z.number().int().positive(),
  metadata: z.record(z.unknown()).optional(),
  archived: z.boolean().default(false),
  scratch: z.boolean().optional(),
  parentTargetId: z.string().min(1).optional(),
  lease: AgentLeaseSchema.nullable().default(null),
  pages: z.array(CollectionPageSchema),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type Collection = z.infer<typeof CollectionSchema>;

export const ArchiveBatchRequestSchema = z
  .object({
    targetIds: z.array(z.string().min(1)).min(1).max(200),
    archived: z.boolean(),
    skipActive: z.boolean().optional(),
  })
  .strict();
export type ArchiveBatchRequest = z.infer<typeof ArchiveBatchRequestSchema>;

export const ArchiveBatchResponseSchema = z.object({
  ok: z.literal(true),
  archived: z.boolean(),
  updatedIds: z.array(z.string()),
  skippedIds: z.array(z.string()),
  cascadedIds: z.array(z.string()),
});
export type ArchiveBatchResponse = z.infer<typeof ArchiveBatchResponseSchema>;
