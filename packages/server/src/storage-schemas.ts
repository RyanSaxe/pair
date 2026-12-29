import { randomUUID } from "node:crypto";
import path from "node:path";
import {
  AgentLeaseSchema,
  AnchorSchema,
  ArtifactKindSchema,
  ArtifactSchema,
  AttachmentSchema,
  CollectionPageSchema,
  CollectionSchema,
  FeedbackBatchSchema,
  FeedbackItemSchema,
  NamespaceSchema,
  NotificationItemSchema,
  OriginRelativeHrefSchema,
  ThreadMessageSchema,
  ThreadOptionSchema,
  ThreadSchema,
  ThreadStateSchema,
  deriveInitialThreadState,
} from "@ryansaxe/pair-protocol";
import type {
  AgentLease,
  Artifact,
  Collection,
  FeedbackBatch,
  LivenessState,
  Revision,
  Thread,
  ThreadMessage,
} from "@ryansaxe/pair-protocol";
import { z } from "zod";
import { JsonFileCache, assertSafeId } from "./fs-utils.ts";

const optStr = z.string().min(1).optional();
const posInt = z.number().int().positive();

const TargetPatchFields = {
  title: optStr,
  namespace: NamespaceSchema.optional(),
  archived: z.boolean().optional(),
  scratch: z.boolean().optional(),
  parentTargetId: optStr,
  lease: AgentLeaseSchema.nullable().optional(),
};

const MessageFields = {
  id: optStr,
  text: z.string().optional(),
  html: z.string().optional(),
  tsx: z.string().optional(),
  ack: z.boolean().optional(),
  selectedOptionId: optStr,
  attachments: z.array(AttachmentSchema).optional(),
};

export const CreateArtifactInputSchema = z.object({
  id: optStr,
  title: z.string().min(1),
  kind: ArtifactKindSchema.default("html"),
  content: z.string().default(""),
  data: z.unknown().optional(),
  summary: z.string().optional(),
  round: posInt.optional(),
  providerId: z.string().min(1).default("artifact"),
  namespace: NamespaceSchema.optional(),
  upstreamUrl: z.string().url().optional(),
  archived: z.boolean().default(false),
  scratch: z.boolean().optional(),
  parentTargetId: optStr,
  lease: AgentLeaseSchema.nullable().default(null),
});
export type CreateArtifactInput = z.input<typeof CreateArtifactInputSchema>;

export const AddRevisionInputSchema = z.object({
  content: z.string(),
  data: z.unknown().optional(),
  summary: z.string().optional(),
  round: posInt.optional(),
  kind: ArtifactKindSchema.optional(),
  title: optStr,
  upstreamUrl: z.string().url().optional(),
});
export type AddRevisionInput = z.input<typeof AddRevisionInputSchema>;

export const UpdateArtifactInputSchema = z.object({
  ...TargetPatchFields,
  upstreamUrl: z.string().url().optional(),
});
export type UpdateArtifactInput = z.input<typeof UpdateArtifactInputSchema>;

export const CreateCollectionInputSchema = z.object({
  id: optStr,
  title: z.string().min(1),
  providerId: z.string().min(1).default("collection"),
  namespace: NamespaceSchema.optional(),
  baseHref: OriginRelativeHrefSchema.optional(),
  round: posInt.default(1),
  metadata: z.record(z.unknown()).optional(),
  archived: z.boolean().default(false),
  scratch: z.boolean().optional(),
  parentTargetId: optStr,
  lease: AgentLeaseSchema.nullable().default(null),
  pages: z.array(CollectionPageSchema).default([]),
});
export type CreateCollectionInput = z.input<typeof CreateCollectionInputSchema>;

export const UpdateCollectionInputSchema = z.object({
  ...TargetPatchFields,
  baseHref: OriginRelativeHrefSchema.optional(),
  round: posInt.optional(),
  metadata: z.record(z.unknown()).optional(),
  pages: z.array(CollectionPageSchema).optional(),
  preserveContentUpdatedAt: z.boolean().optional(),
});
export type UpdateCollectionInput = z.input<typeof UpdateCollectionInputSchema>;

export const LeaseHeartbeatInputSchema = z.object({
  holderId: z.string().min(1),
  cli: z.string().min(1),
  pid: posInt.optional(),
  host: optStr,
  ttlMs: posInt.optional(),
  startedAt: z.string().datetime().optional(),
  expiresAt: z.string().datetime().optional(),
});
export type LeaseHeartbeatInput = z.input<typeof LeaseHeartbeatInputSchema>;

export const CreateThreadInputSchema = z.object({
  ...MessageFields,
  pageId: optStr,
  namespace: NamespaceSchema.optional(),
  revision: posInt.default(1),
  anchor: AnchorSchema,
  title: optStr,
  options: z.array(ThreadOptionSchema).optional(),
  lease: AgentLeaseSchema.optional(),
  author: z.enum(["reviewer", "agent"]).default("reviewer"),
});
export type CreateThreadInput = z.input<typeof CreateThreadInputSchema>;

export const AddThreadMessageInputSchema = z.object({
  ...MessageFields,
  author: z.enum(["reviewer", "agent"]),
  state: ThreadStateSchema.optional(),
});
export type AddThreadMessageInput = z.input<typeof AddThreadMessageInputSchema>;

export const CreateFeedbackInputSchema = z
  .object({
    id: optStr,
    revision: posInt.default(1),
    intent: optStr,
    groupKey: optStr,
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

export const FeedbackReplyMetaSchema = z.object({
  outcome: z.enum(["updated", "answered", "acknowledged"]),
  repliedAt: z.string().datetime(),
  text: z.string().optional(),
  summary: z.string().optional(),
});
export type FeedbackReplyMeta = z.output<typeof FeedbackReplyMetaSchema>;

export const RevisionMetaSidecarSchema = z.object({ title: z.string().min(1) });
export const CollectionContentMetaSchema = z.object({
  contentUpdatedAt: z.string().datetime(),
});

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

function isLeaseOnlyPatch(patch: Record<string, unknown>): boolean {
  if (patch.lease === undefined) return false;
  for (const [k, v] of Object.entries(patch)) {
    if (k !== "lease" && k !== "preserveContentUpdatedAt" && v !== undefined) {
      return false;
    }
  }
  return true;
}

function omitUndefined(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) out[k] = v;
  }
  return out;
}

export function buildRevisionRecord(opts: {
  readonly num: number;
  readonly kind: Artifact["kind"];
  readonly files: { readonly contentPath: string; readonly dataPath?: string };
  readonly createdAt: string;
  readonly summary?: string;
  readonly round?: number;
}): Revision {
  return {
    number: opts.num,
    kind: opts.kind,
    ...(opts.summary ? { summary: opts.summary } : {}),
    ...(opts.round === undefined ? {} : { round: opts.round }),
    ...opts.files,
    createdAt: opts.createdAt,
  };
}

export function buildNewArtifactRecord(opts: {
  readonly id: string;
  readonly input: z.output<typeof CreateArtifactInputSchema>;
  readonly files: { readonly contentPath: string; readonly dataPath?: string };
  readonly ts: string;
}): Artifact {
  const { id, input, files, ts } = opts;
  return ArtifactSchema.parse(
    omitUndefined({
      id,
      title: input.title,
      kind: input.kind,
      providerId: input.providerId,
      namespace: input.namespace,
      upstreamUrl: input.upstreamUrl,
      archived: input.archived,
      scratch: input.scratch ? true : undefined,
      parentTargetId: input.parentTargetId,
      lease: input.lease,
      currentRevision: 1,
      revisions: [
        buildRevisionRecord({
          num: 1,
          kind: input.kind,
          files,
          createdAt: ts,
          summary: input.summary,
          round: input.round,
        }),
      ],
      createdAt: ts,
      updatedAt: ts,
    }),
  );
}

export function buildNewCollectionRecord(opts: {
  readonly id: string;
  readonly input: z.output<typeof CreateCollectionInputSchema>;
  readonly ts: string;
}): Collection {
  const { id, input, ts } = opts;
  return CollectionSchema.parse(
    omitUndefined({
      id,
      title: input.title,
      providerId: input.providerId,
      namespace: input.namespace,
      baseHref: input.baseHref,
      round: input.round,
      metadata: input.metadata,
      archived: input.archived,
      scratch: input.scratch ? true : undefined,
      parentTargetId: input.parentTargetId,
      lease: input.lease,
      pages: input.pages,
      createdAt: ts,
      updatedAt: ts,
    }),
  );
}

export function buildNewThreadRecord(opts: {
  readonly id: string;
  readonly targetId: string;
  readonly input: z.output<typeof CreateThreadInputSchema>;
  readonly ts: string;
}): Thread {
  const { id, targetId, input, ts } = opts;
  return ThreadSchema.parse(
    omitUndefined({
      id,
      targetId,
      pageId: input.pageId,
      namespace: input.namespace,
      revision: input.revision,
      anchor: input.anchor,
      title: input.title,
      options: input.options,
      lease: input.lease,
      state: deriveInitialThreadState(input.author),
      messages: [buildThreadMessage({ ...input, id: undefined }, ts)],
      createdAt: ts,
      updatedAt: ts,
    }),
  );
}

export function buildNewFeedbackRecord(opts: {
  readonly id: string;
  readonly targetId: string;
  readonly input: z.output<typeof CreateFeedbackInputSchema>;
  readonly ts: string;
}): FeedbackBatch {
  const { id, targetId, input, ts } = opts;
  return FeedbackBatchSchema.parse(
    omitUndefined({
      id,
      targetId,
      revision: input.revision,
      intent: input.intent,
      groupKey: input.groupKey,
      summary: input.summary,
      everythingElseLooksGood: input.everythingElseLooksGood,
      threads: input.threads,
      items: input.items,
      attachments: input.attachments,
      createdAt: ts,
    }),
  );
}

export function applyArtifactPatch(
  existing: Artifact,
  patch: z.output<typeof UpdateArtifactInputSchema>,
  timestamp: string,
): Artifact {
  return ArtifactSchema.parse({
    ...existing,
    ...omitUndefined(patch),
    updatedAt: isLeaseOnlyPatch(patch) ? existing.updatedAt : timestamp,
  });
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
  const { preserveContentUpdatedAt: _p, ...rest } = patch;
  return CollectionSchema.parse({
    ...existing,
    ...omitUndefined(rest),
    updatedAt: isLeaseOnlyPatch(patch) ? existing.updatedAt : timestamp,
  });
}

export function buildThreadMessage(
  input: Omit<z.output<typeof AddThreadMessageInputSchema>, "state">,
  timestamp: string,
): ThreadMessage {
  return ThreadMessageSchema.parse(
    omitUndefined({
      id: input.id ?? `msg-${randomUUID().slice(0, 12)}`,
      author: input.author,
      text: input.text,
      html: input.html,
      tsx: input.tsx,
      ack: input.ack,
      selectedOptionId: input.selectedOptionId,
      attachments: input.attachments,
      createdAt: timestamp,
    }),
  );
}

export function buildLeaseFromHeartbeat(
  input: z.output<typeof LeaseHeartbeatInputSchema>,
): AgentLease {
  const nowMs = Date.now();
  const ttlMs = input.ttlMs ?? 60_000;
  return AgentLeaseSchema.parse(
    omitUndefined({
      holderId: input.holderId,
      cli: input.cli,
      pid: input.pid,
      host: input.host,
      startedAt: input.startedAt ?? new Date(nowMs).toISOString(),
      expiresAt: input.expiresAt ?? new Date(nowMs + ttlMs).toISOString(),
    }),
  );
}

export function findLatestRevisionIndex(artifact: Artifact): number {
  const idx = artifact.revisions.findIndex(
    (r) => r.number === artifact.currentRevision,
  );
  return idx >= 0 ? idx : artifact.revisions.length - 1;
}

const parseWith = <T>(schema: { parse(r: unknown): T }) =>
  new JsonFileCache((r) => schema.parse(r));

const optionalWith = <T, R>(
  schema: {
    safeParse(r: unknown): { success: true; data: T } | { success: false };
  },
  pick: (data: T) => R,
) =>
  new JsonFileCache<R | null>((r) => {
    const parsed = schema.safeParse(r);
    return parsed.success ? pick(parsed.data) : null;
  });

export function createStorePaths(stateDir: string) {
  const artifact = (id: string, ...parts: string[]) =>
    path.join(stateDir, "artifacts", assertSafeId(id, "artifactId"), ...parts);
  const target = (id: string, ...parts: string[]) =>
    path.join(stateDir, "targets", assertSafeId(id, "targetId"), ...parts);
  const collection = (id: string, fileName: string) =>
    path.join(
      stateDir,
      "collections",
      assertSafeId(id, "collectionId"),
      fileName,
    );
  return {
    artifact,
    target,
    thread: (targetId: string, threadId: string) =>
      target(targetId, "threads", `${assertSafeId(threadId, "threadId")}.json`),
    feedback: (targetId: string, batchId: string, suffix = ".json") =>
      target(
        targetId,
        "feedback",
        `${assertSafeId(batchId, "batchId")}${suffix}`,
      ),
    collection,
    pluginState: (collectionId: string, pluginId: string) =>
      collection(
        collectionId,
        `plugin-${assertSafeId(pluginId, "pluginId")}.json`,
      ),
    uploadMeta: (targetId: string, attachmentId: string) =>
      path.join(
        stateDir,
        "uploads",
        assertSafeId(targetId, "targetId"),
        `${assertSafeId(attachmentId, "attachmentId")}.meta.json`,
      ),
    notification: (id: string) =>
      path.join(
        stateDir,
        "notifications",
        `${assertSafeId(id, "notificationId")}.json`,
      ),
  };
}

export function createStoreCaches() {
  return {
    artifact: parseWith(ArtifactSchema),
    revisionTitle: optionalWith(RevisionMetaSidecarSchema, (d) => d.title),
    thread: parseWith(ThreadSchema),
    feedback: parseWith(FeedbackBatchSchema),
    feedbackReplyMeta: optionalWith(FeedbackReplyMetaSchema, (d) => d),
    attachment: parseWith(AttachmentSchema),
    notification: parseWith(NotificationItemSchema),
    collection: parseWith(CollectionSchema),
    collectionContentMeta: optionalWith(
      CollectionContentMetaSchema,
      (d) => d.contentUpdatedAt,
    ),
    pluginState: new JsonFileCache<unknown>((r) => r),
  };
}

export function applyArtifactRevision(opts: {
  readonly existing: Artifact;
  readonly input: z.output<typeof AddRevisionInputSchema>;
  readonly revNum: number;
  readonly files: { readonly contentPath: string; readonly dataPath?: string };
  readonly createdAt: string;
  readonly summary?: string;
  readonly round?: number;
  readonly replaceIdx?: number;
  readonly ts: string;
}): Artifact {
  const { existing, input, revNum, files, replaceIdx, ts } = opts;
  const kind = input.kind ?? existing.kind;
  const title = input.title ?? existing.title;
  const rev = buildRevisionRecord({
    num: revNum,
    kind,
    files,
    createdAt: opts.createdAt,
    summary: opts.summary,
    round: opts.round,
  });
  const isReplace = replaceIdx !== undefined;
  const revisions = isReplace
    ? existing.revisions.map((r, i) => (i === replaceIdx ? rev : r))
    : [...existing.revisions, rev];
  return ArtifactSchema.parse({
    ...existing,
    kind,
    title,
    upstreamUrl: input.upstreamUrl ?? existing.upstreamUrl,
    currentRevision: isReplace ? existing.currentRevision : revNum,
    revisions,
    updatedAt: ts,
  });
}
