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
  SearchDocumentSchema,
  SendIntentSchema,
  SessionPhaseSchema,
  ThreadMessageSchema,
  ThreadSchema,
  ThreadStateSchema,
  deriveLiveness,
  getPhaseSendIntents,
  resolveNamespace,
} from "@pair/protocol";
import type {
  AgentLease,
  Artifact,
  Attachment,
  Collection,
  FeedbackBatch,
  LivenessState,
  NotificationItem,
  Revision,
  SearchDocument,
  SearchTier,
  Thread,
  ThreadMessage,
  ThreadState,
} from "@pair/protocol";
import { z } from "zod";
import {
  assertSafeId,
  listDirNames,
  readJsonIfExists,
  readTextIfExists,
  writeFileAtomic,
  writeJsonAtomic,
} from "./fs-utils.ts";

const DEFAULT_LEASE_TTL_MS = 60_000;

export const CreateArtifactInputSchema = z.object({
  id: z.string().min(1).optional(),
  title: z.string().min(1),
  kind: ArtifactKindSchema.default("html"),
  content: z.string().default(""),
  data: z.unknown().optional(),
  summary: z.string().optional(),
  providerId: z.string().min(1).default("artifact"),
  namespace: NamespaceSchema.optional(),
  upstreamUrl: z.string().url().optional(),
  archived: z.boolean().default(false),
  lease: AgentLeaseSchema.nullable().default(null),
});
export type CreateArtifactInput = z.input<typeof CreateArtifactInputSchema>;

export const AddRevisionInputSchema = z.object({
  content: z.string(),
  data: z.unknown().optional(),
  summary: z.string().optional(),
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
  lease: AgentLeaseSchema.nullable().optional(),
});
export type UpdateArtifactInput = z.input<typeof UpdateArtifactInputSchema>;

export const CreateCollectionInputSchema = z.object({
  id: z.string().min(1).optional(),
  title: z.string().min(1),
  providerId: z.string().min(1).default("pair"),
  namespace: NamespaceSchema.optional(),
  round: z.number().int().positive().default(1),
  phase: SessionPhaseSchema.default("iterate"),
  archived: z.boolean().default(false),
  lease: AgentLeaseSchema.nullable().default(null),
  pages: z.array(CollectionPageSchema).default([]),
});
export type CreateCollectionInput = z.input<typeof CreateCollectionInputSchema>;

export const UpdateCollectionInputSchema = z.object({
  title: z.string().min(1).optional(),
  namespace: NamespaceSchema.optional(),
  round: z.number().int().positive().optional(),
  phase: SessionPhaseSchema.optional(),
  archived: z.boolean().optional(),
  lease: AgentLeaseSchema.nullable().optional(),
  pages: z.array(CollectionPageSchema).optional(),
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
  revision: z.number().int().positive().default(1),
  anchor: AnchorSchema,
  author: z.enum(["reviewer", "agent"]).default("reviewer"),
  text: z.string().optional(),
  html: z.string().optional(),
  tsx: z.string().optional(),
  ack: z.boolean().optional(),
  agreed: z.boolean().optional(),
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
  agreed: z.boolean().optional(),
  attachments: z.array(AttachmentSchema).optional(),
  state: ThreadStateSchema.optional(),
});
export type AddThreadMessageInput = z.input<typeof AddThreadMessageInputSchema>;

export const AgreeThreadInputSchema = z.object({
  messageId: z.string().min(1).optional(),
  text: z.string().optional(),
});
export type AgreeThreadInput = z.input<typeof AgreeThreadInputSchema>;

export const CreateFeedbackInputSchema = z.object({
  id: z.string().min(1).optional(),
  revision: z.number().int().positive().default(1),
  phase: SessionPhaseSchema.default("iterate"),
  intent: SendIntentSchema.optional(),
  summary: z.string().optional(),
  everythingElseLooksGood: z.boolean().default(false),
  items: z.array(FeedbackItemSchema).default([]),
  attachments: z.array(AttachmentSchema).default([]),
});
export type CreateFeedbackInput = z.input<typeof CreateFeedbackInputSchema>;

export const ReplyFeedbackInputSchema = z.object({
  outcome: z.enum(["updated", "answered", "acknowledged"]),
  repliedAt: z.string().datetime().optional(),
});
export type ReplyFeedbackInput = z.input<typeof ReplyFeedbackInputSchema>;

export interface RevisionReadResult {
  readonly artifact: Artifact;
  readonly revision: Revision;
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

function nowIso(): string {
  return new Date().toISOString();
}

function generateId(prefix: string): string {
  return `${prefix}-${randomUUID().slice(0, 12)}`;
}

function stripHtmlTags(raw: string): string {
  return raw
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function livenessToSearchTier(liveness: LivenessState): SearchTier {
  if (liveness === "live") return "live";
  if (liveness === "archived") return "archived";
  return "recent";
}

function resolveDefaultIntent(
  phase: "iterate" | "plan" | "build",
): z.infer<typeof SendIntentSchema> {
  const options = getPhaseSendIntents(phase);
  const found = options.find((opt) => opt.isDefault);
  return found ? found.id : "keep-iterating";
}

function deriveNextThreadState(
  input: z.output<typeof AddThreadMessageInputSchema>,
): ThreadState {
  if (input.state) return input.state;
  if (input.author === "reviewer") {
    return input.agreed ? "resolved" : "unread";
  }
  const hasBody = Boolean(input.text || input.html || input.tsx);
  if (input.ack && !hasBody) {
    return "replying";
  }
  return "waiting";
}

function buildLeaseFromHeartbeat(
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

function updateAgreedMessages(
  messages: readonly ThreadMessage[],
  input: z.output<typeof AgreeThreadInputSchema>,
  timestamp: string,
): ThreadMessage[] {
  const targetId = input.messageId;
  if (targetId) {
    return messages.map((msg) =>
      msg.id === targetId ? { ...msg, agreed: true } : msg,
    );
  }
  for (let idx = messages.length - 1; idx >= 0; idx -= 1) {
    const current = messages[idx];
    if (current && current.author === "agent") {
      return messages.map((msg, i) =>
        i === idx ? { ...msg, agreed: true } : msg,
      );
    }
  }
  const agreedMsg = ThreadMessageSchema.parse({
    id: generateId("msg"),
    author: "reviewer",
    agreed: true,
    ...(input.text ? { text: input.text } : {}),
    createdAt: timestamp,
  });
  return [...messages, agreedMsg];
}

export class PairStore {
  readonly stateDir: string;

  constructor(stateDir: string) {
    this.stateDir = path.resolve(stateDir);
  }

  private artifactDir(id: string): string {
    return path.join(
      this.stateDir,
      "artifacts",
      assertSafeId(id, "artifactId"),
    );
  }

  private artifactMetaPath(id: string): string {
    return path.join(this.artifactDir(id), "meta.json");
  }

  private collectionMetaPath(id: string): string {
    return path.join(
      this.stateDir,
      "collections",
      assertSafeId(id, "collectionId"),
      "meta.json",
    );
  }

  private threadsDir(targetId: string): string {
    return path.join(
      this.stateDir,
      "targets",
      assertSafeId(targetId, "targetId"),
      "threads",
    );
  }

  private threadPath(targetId: string, threadId: string): string {
    return path.join(
      this.threadsDir(targetId),
      `${assertSafeId(threadId, "threadId")}.json`,
    );
  }

  private feedbackDir(targetId: string): string {
    return path.join(
      this.stateDir,
      "targets",
      assertSafeId(targetId, "targetId"),
      "feedback",
    );
  }

  private feedbackPath(targetId: string, batchId: string): string {
    return path.join(
      this.feedbackDir(targetId),
      `${assertSafeId(batchId, "batchId")}.json`,
    );
  }

  private uploadMetaPath(targetId: string, attachmentId: string): string {
    return path.join(
      this.stateDir,
      "uploads",
      assertSafeId(targetId, "targetId"),
      `${assertSafeId(attachmentId, "attachmentId")}.meta.json`,
    );
  }

  private notificationPath(id: string): string {
    return path.join(
      this.stateDir,
      "notifications",
      `${assertSafeId(id, "notificationId")}.json`,
    );
  }

  private writeRevisionFiles(options: {
    artifactId: string;
    revNum: number;
    content: string;
    data?: unknown;
  }): { contentPath: string; dataPath?: string } {
    const revRelContent = path.join("revisions", `${options.revNum}.content`);
    const absContent = path.join(
      this.artifactDir(options.artifactId),
      revRelContent,
    );
    writeFileAtomic(absContent, options.content);
    if (options.data === undefined) {
      return { contentPath: revRelContent };
    }
    const revRelData = path.join("revisions", `${options.revNum}.data.json`);
    const absData = path.join(this.artifactDir(options.artifactId), revRelData);
    writeJsonAtomic(absData, options.data);
    return { contentPath: revRelContent, dataPath: revRelData };
  }

  createArtifact(rawInput: CreateArtifactInput): Artifact {
    const input = CreateArtifactInputSchema.parse(rawInput);
    const id = assertSafeId(input.id ?? generateId("art"), "artifactId");
    const timestamp = nowIso();
    const files = this.writeRevisionFiles({
      artifactId: id,
      revNum: 1,
      content: input.content,
      data: input.data,
    });
    const artifact = ArtifactSchema.parse({
      id,
      title: input.title,
      kind: input.kind,
      providerId: input.providerId,
      ...(input.namespace ? { namespace: input.namespace } : {}),
      ...(input.upstreamUrl ? { upstreamUrl: input.upstreamUrl } : {}),
      archived: input.archived,
      lease: input.lease,
      currentRevision: 1,
      revisions: [
        {
          number: 1,
          kind: input.kind,
          ...(input.summary ? { summary: input.summary } : {}),
          contentPath: files.contentPath,
          ...(files.dataPath ? { dataPath: files.dataPath } : {}),
          createdAt: timestamp,
        },
      ],
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    writeJsonAtomic(this.artifactMetaPath(id), artifact);
    return artifact;
  }

  getArtifact(id: string): Artifact | null {
    const raw = readJsonIfExists(this.artifactMetaPath(id));
    if (raw === null) return null;
    return ArtifactSchema.parse(raw);
  }

  listArtifacts(): Artifact[] {
    const root = path.join(this.stateDir, "artifacts");
    const ids = listDirNames(root);
    const items: Artifact[] = [];
    for (const id of ids) {
      const raw = readJsonIfExists(path.join(root, id, "meta.json"));
      if (raw !== null) {
        items.push(ArtifactSchema.parse(raw));
      }
    }
    return items.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  addRevision(id: string, rawInput: AddRevisionInput): Artifact | null {
    const existing = this.getArtifact(id);
    if (!existing) return null;
    const input = AddRevisionInputSchema.parse(rawInput);
    const nextNum = existing.currentRevision + 1;
    const nextKind = input.kind ?? existing.kind;
    const timestamp = nowIso();
    const files = this.writeRevisionFiles({
      artifactId: existing.id,
      revNum: nextNum,
      content: input.content,
      data: input.data,
    });
    const nextRevision: Revision = {
      number: nextNum,
      kind: nextKind,
      ...(input.summary ? { summary: input.summary } : {}),
      contentPath: files.contentPath,
      ...(files.dataPath ? { dataPath: files.dataPath } : {}),
      createdAt: timestamp,
    };
    const updated = ArtifactSchema.parse({
      ...existing,
      kind: nextKind,
      title: input.title ?? existing.title,
      upstreamUrl: input.upstreamUrl ?? existing.upstreamUrl,
      currentRevision: nextNum,
      revisions: [...existing.revisions, nextRevision],
      updatedAt: timestamp,
    });
    writeJsonAtomic(this.artifactMetaPath(existing.id), updated);
    return updated;
  }

  readRevision(id: string, revisionNumber?: number): RevisionReadResult | null {
    const artifact = this.getArtifact(id);
    if (!artifact) return null;
    const targetNum = revisionNumber ?? artifact.currentRevision;
    const revision = artifact.revisions.find((r) => r.number === targetNum);
    if (!revision) return null;
    const dir = this.artifactDir(artifact.id);
    const content = readTextIfExists(path.join(dir, revision.contentPath));
    if (content === null) return null;
    if (!revision.dataPath) {
      return { artifact, revision, content, data: undefined, hasData: false };
    }
    const rawData = readJsonIfExists(path.join(dir, revision.dataPath));
    return {
      artifact,
      revision,
      content,
      data: rawData,
      hasData: rawData !== null,
    };
  }

  updateArtifact(id: string, rawPatch: UpdateArtifactInput): Artifact | null {
    const existing = this.getArtifact(id);
    if (!existing) return null;
    const patch = UpdateArtifactInputSchema.parse(rawPatch);
    const updated = ArtifactSchema.parse({
      ...existing,
      ...(patch.title === undefined ? {} : { title: patch.title }),
      ...(patch.namespace === undefined ? {} : { namespace: patch.namespace }),
      ...(patch.upstreamUrl === undefined
        ? {}
        : { upstreamUrl: patch.upstreamUrl }),
      ...(patch.archived === undefined ? {} : { archived: patch.archived }),
      ...(patch.lease === undefined ? {} : { lease: patch.lease }),
      updatedAt: nowIso(),
    });
    writeJsonAtomic(this.artifactMetaPath(existing.id), updated);
    return updated;
  }

  createCollection(rawInput: CreateCollectionInput): Collection {
    const input = CreateCollectionInputSchema.parse(rawInput);
    const id = assertSafeId(input.id ?? generateId("col"), "collectionId");
    const timestamp = nowIso();
    const collection = CollectionSchema.parse({
      id,
      title: input.title,
      providerId: input.providerId,
      ...(input.namespace ? { namespace: input.namespace } : {}),
      round: input.round,
      phase: input.phase,
      archived: input.archived,
      lease: input.lease,
      pages: input.pages,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    writeJsonAtomic(this.collectionMetaPath(id), collection);
    return collection;
  }

  getCollection(id: string): Collection | null {
    const raw = readJsonIfExists(this.collectionMetaPath(id));
    if (raw === null) return null;
    return CollectionSchema.parse(raw);
  }

  listCollections(): Collection[] {
    const root = path.join(this.stateDir, "collections");
    const ids = listDirNames(root);
    const items: Collection[] = [];
    for (const id of ids) {
      const raw = readJsonIfExists(path.join(root, id, "meta.json"));
      if (raw !== null) {
        items.push(CollectionSchema.parse(raw));
      }
    }
    return items.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  updateCollection(
    id: string,
    rawPatch: UpdateCollectionInput,
  ): Collection | null {
    const existing = this.getCollection(id);
    if (!existing) return null;
    const patch = UpdateCollectionInputSchema.parse(rawPatch);
    const updated = CollectionSchema.parse({
      ...existing,
      ...(patch.title === undefined ? {} : { title: patch.title }),
      ...(patch.namespace === undefined ? {} : { namespace: patch.namespace }),
      ...(patch.round === undefined ? {} : { round: patch.round }),
      ...(patch.phase === undefined ? {} : { phase: patch.phase }),
      ...(patch.archived === undefined ? {} : { archived: patch.archived }),
      ...(patch.lease === undefined ? {} : { lease: patch.lease }),
      ...(patch.pages === undefined ? {} : { pages: patch.pages }),
      updatedAt: nowIso(),
    });
    writeJsonAtomic(this.collectionMetaPath(existing.id), updated);
    return updated;
  }

  heartbeatLease(
    targetId: string,
    rawInput: LeaseHeartbeatInput,
  ): LeaseResult | null {
    const input = LeaseHeartbeatInputSchema.parse(rawInput);
    const lease = buildLeaseFromHeartbeat(input);
    const artifact = this.getArtifact(targetId);
    if (artifact) {
      const updated = this.updateArtifact(targetId, { lease });
      if (!updated) return null;
      return {
        targetId,
        targetKind: "artifact",
        lease,
        liveness: deriveLiveness({
          archived: updated.archived,
          lease: updated.lease,
        }),
      };
    }
    const collection = this.getCollection(targetId);
    if (collection) {
      const updated = this.updateCollection(targetId, { lease });
      if (!updated) return null;
      return {
        targetId,
        targetKind: "collection",
        lease,
        liveness: deriveLiveness({
          archived: updated.archived,
          lease: updated.lease,
        }),
      };
    }
    return null;
  }

  getTargetLiveness(
    targetId: string,
    options?: { upstreamReachable?: boolean; nowMs?: number },
  ): LivenessState | null {
    const artifact = this.getArtifact(targetId);
    if (artifact) {
      return deriveLiveness({
        archived: artifact.archived,
        lease: artifact.lease,
        upstreamReachable: options?.upstreamReachable,
        nowMs: options?.nowMs,
      });
    }
    const collection = this.getCollection(targetId);
    if (collection) {
      return deriveLiveness({
        archived: collection.archived,
        lease: collection.lease,
        upstreamReachable: options?.upstreamReachable,
        nowMs: options?.nowMs,
      });
    }
    return null;
  }

  listThreads(targetId: string): Thread[] {
    const dir = this.threadsDir(targetId);
    const files = listDirNames(dir).filter((name) => name.endsWith(".json"));
    const threads: Thread[] = [];
    for (const file of files) {
      const raw = readJsonIfExists(path.join(dir, file));
      if (raw !== null) {
        threads.push(ThreadSchema.parse(raw));
      }
    }
    return threads.toSorted((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  getThread(targetId: string, threadId: string): Thread | null {
    const raw = readJsonIfExists(this.threadPath(targetId, threadId));
    if (raw === null) return null;
    return ThreadSchema.parse(raw);
  }

  createThread(targetId: string, rawInput: CreateThreadInput): Thread {
    const safeTarget = assertSafeId(targetId, "targetId");
    const input = CreateThreadInputSchema.parse(rawInput);
    const id = assertSafeId(input.id ?? generateId("thr"), "threadId");
    const timestamp = nowIso();
    const firstMsg = ThreadMessageSchema.parse({
      id: generateId("msg"),
      author: input.author,
      ...(input.text === undefined ? {} : { text: input.text }),
      ...(input.html === undefined ? {} : { html: input.html }),
      ...(input.tsx === undefined ? {} : { tsx: input.tsx }),
      ...(input.ack === undefined ? {} : { ack: input.ack }),
      ...(input.agreed === undefined ? {} : { agreed: input.agreed }),
      ...(input.attachments === undefined
        ? {}
        : { attachments: input.attachments }),
      createdAt: timestamp,
    });
    const initialState: ThreadState =
      input.author === "reviewer" ? "unread" : "waiting";
    const thread = ThreadSchema.parse({
      id,
      targetId: safeTarget,
      ...(input.pageId ? { pageId: input.pageId } : {}),
      revision: input.revision,
      anchor: input.anchor,
      state: initialState,
      messages: [firstMsg],
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    writeJsonAtomic(this.threadPath(safeTarget, id), thread);
    return thread;
  }

  addThreadMessage(
    targetId: string,
    threadId: string,
    rawInput: AddThreadMessageInput,
  ): Thread | null {
    const existing = this.getThread(targetId, threadId);
    if (!existing) return null;
    const input = AddThreadMessageInputSchema.parse(rawInput);
    const timestamp = nowIso();
    const message = ThreadMessageSchema.parse({
      id: input.id ?? generateId("msg"),
      author: input.author,
      ...(input.text === undefined ? {} : { text: input.text }),
      ...(input.html === undefined ? {} : { html: input.html }),
      ...(input.tsx === undefined ? {} : { tsx: input.tsx }),
      ...(input.ack === undefined ? {} : { ack: input.ack }),
      ...(input.agreed === undefined ? {} : { agreed: input.agreed }),
      ...(input.attachments === undefined
        ? {}
        : { attachments: input.attachments }),
      createdAt: timestamp,
    });
    const updated = ThreadSchema.parse({
      ...existing,
      state: deriveNextThreadState(input),
      messages: [...existing.messages, message],
      updatedAt: timestamp,
    });
    writeJsonAtomic(this.threadPath(targetId, threadId), updated);
    return updated;
  }

  agreeThread(
    targetId: string,
    threadId: string,
    rawInput?: AgreeThreadInput,
  ): Thread | null {
    const existing = this.getThread(targetId, threadId);
    if (!existing) return null;
    const input = AgreeThreadInputSchema.parse(rawInput ?? {});
    const timestamp = nowIso();
    const nextMessages = updateAgreedMessages(
      existing.messages,
      input,
      timestamp,
    );
    const updated = ThreadSchema.parse({
      ...existing,
      state: "resolved",
      messages: nextMessages,
      updatedAt: timestamp,
    });
    writeJsonAtomic(this.threadPath(targetId, threadId), updated);
    return updated;
  }

  listFeedback(targetId: string): FeedbackBatch[] {
    const dir = this.feedbackDir(targetId);
    const files = listDirNames(dir).filter((name) => name.endsWith(".json"));
    const batches: FeedbackBatch[] = [];
    for (const file of files) {
      const raw = readJsonIfExists(path.join(dir, file));
      if (raw !== null) {
        batches.push(FeedbackBatchSchema.parse(raw));
      }
    }
    return batches.toSorted((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  getFeedback(targetId: string, batchId: string): FeedbackBatch | null {
    const raw = readJsonIfExists(this.feedbackPath(targetId, batchId));
    if (raw === null) return null;
    return FeedbackBatchSchema.parse(raw);
  }

  createFeedback(
    targetId: string,
    rawInput: CreateFeedbackInput,
  ): FeedbackBatch {
    const safeTarget = assertSafeId(targetId, "targetId");
    const input = CreateFeedbackInputSchema.parse(rawInput);
    const id = assertSafeId(input.id ?? generateId("fb"), "batchId");
    const intent = input.intent ?? resolveDefaultIntent(input.phase);
    const batch = FeedbackBatchSchema.parse({
      id,
      targetId: safeTarget,
      revision: input.revision,
      phase: input.phase,
      intent,
      ...(input.summary === undefined ? {} : { summary: input.summary }),
      everythingElseLooksGood: input.everythingElseLooksGood,
      items: input.items,
      attachments: input.attachments,
      createdAt: nowIso(),
    });
    writeJsonAtomic(this.feedbackPath(safeTarget, id), batch);
    return batch;
  }

  replyFeedback(
    targetId: string,
    batchId: string,
    rawInput: ReplyFeedbackInput,
  ): FeedbackBatch | null {
    const existing = this.getFeedback(targetId, batchId);
    if (!existing) return null;
    const input = ReplyFeedbackInputSchema.parse(rawInput);
    const updated = FeedbackBatchSchema.parse({
      ...existing,
      outcome: input.outcome,
      repliedAt: input.repliedAt ?? nowIso(),
    });
    writeJsonAtomic(this.feedbackPath(targetId, batchId), updated);
    return updated;
  }

  saveAttachment(targetId: string, attachment: Attachment): Attachment {
    const validated = AttachmentSchema.parse(attachment);
    writeJsonAtomic(this.uploadMetaPath(targetId, validated.id), validated);
    return validated;
  }

  getAttachment(targetId: string, attachmentId: string): Attachment | null {
    const raw = readJsonIfExists(this.uploadMetaPath(targetId, attachmentId));
    if (raw === null) return null;
    return AttachmentSchema.parse(raw);
  }

  listAttachments(targetId: string): Attachment[] {
    const dir = path.join(
      this.stateDir,
      "uploads",
      assertSafeId(targetId, "targetId"),
    );
    const files = listDirNames(dir).filter((name) =>
      name.endsWith(".meta.json"),
    );
    const items: Attachment[] = [];
    for (const file of files) {
      const raw = readJsonIfExists(path.join(dir, file));
      if (raw !== null) {
        items.push(AttachmentSchema.parse(raw));
      }
    }
    return items.toSorted((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  saveNotification(item: NotificationItem): NotificationItem {
    const validated = NotificationItemSchema.parse(item);
    writeJsonAtomic(this.notificationPath(validated.id), validated);
    return validated;
  }

  listNotifications(): NotificationItem[] {
    const dir = path.join(this.stateDir, "notifications");
    const files = listDirNames(dir).filter((name) => name.endsWith(".json"));
    const items: NotificationItem[] = [];
    for (const file of files) {
      const raw = readJsonIfExists(path.join(dir, file));
      if (raw !== null) {
        items.push(NotificationItemSchema.parse(raw));
      }
    }
    return items.toSorted((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  markNotificationRead(id: string): NotificationItem | null {
    const raw = readJsonIfExists(this.notificationPath(id));
    if (raw === null) return null;
    const existing = NotificationItemSchema.parse(raw);
    const updated = NotificationItemSchema.parse({
      ...existing,
      unread: false,
    });
    writeJsonAtomic(this.notificationPath(id), updated);
    return updated;
  }

  buildArtifactSearchDocument(
    artifact: Artifact,
    nowMs?: number,
  ): SearchDocument {
    const rev = this.readRevision(artifact.id, artifact.currentRevision);
    const rawText = rev ? stripHtmlTags(rev.content) : "";
    const liveness = deriveLiveness({
      archived: artifact.archived,
      lease: artifact.lease,
      nowMs,
    });
    const namespace = resolveNamespace(artifact.namespace, artifact.providerId);
    const subtitle =
      rev?.revision.summary ??
      `${artifact.kind} rev ${artifact.currentRevision}`;
    return SearchDocumentSchema.parse({
      id: `artifact:${artifact.id}`,
      providerId: artifact.providerId,
      namespace,
      targetId: artifact.id,
      title: artifact.title,
      subtitle,
      body: rawText || artifact.title,
      href: `/a/${artifact.id}`,
      tier: livenessToSearchTier(liveness),
      tags: [artifact.kind, namespace, liveness],
      updatedAt: artifact.updatedAt,
    });
  }

  buildCollectionSearchDocument(
    collection: Collection,
    nowMs?: number,
  ): SearchDocument {
    const liveness = deriveLiveness({
      archived: collection.archived,
      lease: collection.lease,
      nowMs,
    });
    const namespace = resolveNamespace(
      collection.namespace,
      collection.providerId,
    );
    const pageTitles = collection.pages.map((p) => p.title).join(" ");
    return SearchDocumentSchema.parse({
      id: `collection:${collection.id}`,
      providerId: collection.providerId,
      namespace,
      targetId: collection.id,
      title: collection.title,
      subtitle: `round ${collection.round} (${collection.phase})`,
      body: pageTitles || collection.title,
      href: `/s/${collection.id}`,
      tier: livenessToSearchTier(liveness),
      tags: [collection.phase, namespace, liveness],
      updatedAt: collection.updatedAt,
    });
  }

  buildSearchDocuments(options?: { nowMs?: number }): SearchDocument[] {
    const docs: SearchDocument[] = [];
    for (const artifact of this.listArtifacts()) {
      docs.push(this.buildArtifactSearchDocument(artifact, options?.nowMs));
    }
    for (const collection of this.listCollections()) {
      docs.push(this.buildCollectionSearchDocument(collection, options?.nowMs));
    }
    return docs;
  }
}
