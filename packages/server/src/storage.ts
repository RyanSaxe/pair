import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import path from "node:path";
import {
  AgentLeaseSchema,
  ArtifactSchema,
  AttachmentSchema,
  CollectionSchema,
  FeedbackBatchSchema,
  NotificationItemSchema,
  SearchDocumentSchema,
  ThreadSchema,
  deriveLiveness,
  resolveNamespace,
} from "@ryansaxe/pair-protocol";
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
  Thread,
  ThreadState,
} from "@ryansaxe/pair-protocol";
import type { z } from "zod";
import {
  assertSafeId,
  isSafeId,
  listDirNames,
  readJsonIfExists,
  readTextIfExists,
  writeFileAtomic,
  writeJsonAtomic,
} from "./fs-utils.ts";
import {
  AddRevisionInputSchema,
  AddThreadMessageInputSchema,
  AgreeThreadInputSchema,
  CollectionContentMetaSchema,
  CreateArtifactInputSchema,
  CreateCollectionInputSchema,
  CreateFeedbackInputSchema,
  CreateThreadInputSchema,
  FeedbackReplyMetaSchema,
  LeaseHeartbeatInputSchema,
  ReplyFeedbackInputSchema,
  RevisionMetaSidecarSchema,
  UpdateArtifactInputSchema,
  UpdateCollectionInputSchema,
  buildThreadMessage,
  hasCollectionContentChange,
  isLeaseOnlyArtifactPatch,
  mergeCollectionUpdate,
  updateAgreedMessages,
} from "./storage-schemas.ts";
import type {
  AddRevisionInput,
  AddThreadMessageInput,
  AgreeThreadInput,
  CreateArtifactInput,
  CreateCollectionInput,
  CreateFeedbackInput,
  CreateThreadInput,
  FeedbackReplyMeta,
  LeaseHeartbeatInput,
  LeaseResult,
  ReplyFeedbackInput,
  RevisionReadResult,
  UpdateArtifactInput,
  UpdateCollectionInput,
} from "./storage-schemas.ts";

import {
  readStoredRevisionInputs,
  snapshotCurrentInputsForRevision,
} from "./revision-inputs.ts";
import {
  extractIndexableText,
  extractJsonIndexableText,
} from "./text-extract.ts";
import {
  applyPlainCollectionPageLink,
  buildCollectionSearchDoc,
  buildPlainCollectionPageMap,
  buildThreadSearchDocument,
  collectPluginPageArtifactIds,
  livenessToSearchTier,
  shouldIndexThread,
} from "./thread-meta.ts";

export { extractIndexableText } from "./text-extract.ts";
export {
  AddRevisionInputSchema,
  AddThreadMessageInputSchema,
  AgreeThreadInputSchema,
  CreateArtifactInputSchema,
  CreateCollectionInputSchema,
  CreateFeedbackInputSchema,
  CreateThreadInputSchema,
  LeaseHeartbeatInputSchema,
  ReplyFeedbackInputSchema,
  UpdateArtifactInputSchema,
  UpdateCollectionInputSchema,
} from "./storage-schemas.ts";
export type {
  AddRevisionInput,
  AddThreadMessageInput,
  AgreeThreadInput,
  CreateArtifactInput,
  CreateCollectionInput,
  CreateFeedbackInput,
  CreateThreadInput,
  FeedbackReplyMeta,
  LeaseHeartbeatInput,
  LeaseResult,
  ReplyFeedbackInput,
  RevisionReadResult,
  UpdateArtifactInput,
  UpdateCollectionInput,
} from "./storage-schemas.ts";

const DEFAULT_LEASE_TTL_MS = 60_000;

function nowIso(): string {
  return new Date().toISOString();
}

function generateId(prefix: string): string {
  return `${prefix}-${randomUUID().slice(0, 12)}`;
}

function deriveNextThreadState(
  input: z.output<typeof AddThreadMessageInputSchema>,
): ThreadState {
  if (input.author === "reviewer") {
    if (input.state) return input.state;
    return input.agreed ? "resolved" : "waiting";
  }
  const hasBody = Boolean(input.text || input.html || input.tsx);
  if (hasBody) {
    return input.state === "resolved" ? "resolved" : "unread";
  }
  if (input.state) return input.state;
  if (input.ack) {
    return "waiting";
  }
  return "unread";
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

  private collectionContentMetaPath(id: string): string {
    return path.join(
      this.stateDir,
      "collections",
      assertSafeId(id, "collectionId"),
      "content-meta.json",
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

  private feedbackReplyMetaPath(targetId: string, batchId: string): string {
    return path.join(
      this.feedbackDir(targetId),
      `${assertSafeId(batchId, "batchId")}.reply.json`,
    );
  }

  private revisionMetaPath(artifactId: string, revNum: number): string {
    return path.join(
      this.artifactDir(artifactId),
      "revisions",
      `${revNum}.meta.json`,
    );
  }

  private writeRevisionFiles(options: {
    artifactId: string;
    revNum: number;
    title: string;
    content: string;
    data?: unknown;
  }): { contentPath: string; dataPath?: string } {
    const revRelContent = path.join("revisions", `${options.revNum}.content`);
    const absContent = path.join(
      this.artifactDir(options.artifactId),
      revRelContent,
    );
    writeFileAtomic(absContent, options.content);
    writeJsonAtomic(this.revisionMetaPath(options.artifactId, options.revNum), {
      title: options.title,
    });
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
      title: input.title,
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
          ...(input.round === undefined ? {} : { round: input.round }),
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
    snapshotCurrentInputsForRevision({
      stateDir: this.stateDir,
      artifactId: existing.id,
      revNum: existing.currentRevision,
      collections: this.listCollections(),
    });
    const input = AddRevisionInputSchema.parse(rawInput);
    const nextNum = existing.currentRevision + 1;
    const nextKind = input.kind ?? existing.kind;
    const nextTitle = input.title ?? existing.title;
    const timestamp = nowIso();
    const files = this.writeRevisionFiles({
      artifactId: existing.id,
      revNum: nextNum,
      title: nextTitle,
      content: input.content,
      data: input.data,
    });
    const nextRevision: Revision = {
      number: nextNum,
      kind: nextKind,
      ...(input.summary ? { summary: input.summary } : {}),
      ...(input.round === undefined ? {} : { round: input.round }),
      contentPath: files.contentPath,
      ...(files.dataPath ? { dataPath: files.dataPath } : {}),
      createdAt: timestamp,
    };
    const updated = ArtifactSchema.parse({
      ...existing,
      kind: nextKind,
      title: nextTitle,
      upstreamUrl: input.upstreamUrl ?? existing.upstreamUrl,
      currentRevision: nextNum,
      revisions: [...existing.revisions, nextRevision],
      updatedAt: timestamp,
    });
    writeJsonAtomic(this.artifactMetaPath(existing.id), updated);
    return updated;
  }

  readRevisionInputs(
    artifactId: string,
    revNum: number,
  ): Record<string, unknown> | null {
    return readStoredRevisionInputs(this.stateDir, artifactId, revNum);
  }

  readRevisionTitle(artifact: Artifact, revNum: number): string {
    const rawMeta = readJsonIfExists(
      this.revisionMetaPath(artifact.id, revNum),
    );
    if (rawMeta !== null) {
      const parsed = RevisionMetaSidecarSchema.safeParse(rawMeta);
      if (parsed.success) return parsed.data.title;
    }
    return artifact.title;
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
    const title = this.readRevisionTitle(artifact, revision.number);
    if (!revision.dataPath) {
      return {
        artifact,
        revision,
        title,
        content,
        data: undefined,
        hasData: false,
      };
    }
    const rawData = readJsonIfExists(path.join(dir, revision.dataPath));
    return {
      artifact,
      revision,
      title,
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
      updatedAt: isLeaseOnlyArtifactPatch(patch)
        ? existing.updatedAt
        : nowIso(),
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
      ...(input.baseHref ? { baseHref: input.baseHref } : {}),
      round: input.round,
      ...(input.metadata === undefined ? {} : { metadata: input.metadata }),
      archived: input.archived,
      lease: input.lease,
      pages: input.pages,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    writeJsonAtomic(this.collectionMetaPath(id), collection);
    writeJsonAtomic(this.collectionContentMetaPath(id), {
      contentUpdatedAt: timestamp,
    });
    return collection;
  }

  getCollectionContentUpdatedAt(id: string): string | null {
    const raw = readJsonIfExists(this.collectionContentMetaPath(id));
    if (raw !== null) {
      const parsed = CollectionContentMetaSchema.safeParse(raw);
      if (parsed.success) return parsed.data.contentUpdatedAt;
    }
    return this.getCollection(id)?.updatedAt ?? null;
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
    const timestamp = nowIso();
    const updated = mergeCollectionUpdate(existing, patch, timestamp);
    writeJsonAtomic(this.collectionMetaPath(existing.id), updated);
    if (hasCollectionContentChange(patch)) {
      writeJsonAtomic(this.collectionContentMetaPath(existing.id), {
        contentUpdatedAt: timestamp,
      });
    }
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

  listAllThreads(): Thread[] {
    const targetsRoot = path.join(this.stateDir, "targets");
    const targetIds = listDirNames(targetsRoot);
    const threads: Thread[] = [];
    for (const targetId of targetIds) {
      if (!isSafeId(targetId)) continue;
      threads.push(...this.listThreads(targetId));
    }
    return threads.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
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
    const firstMsg = buildThreadMessage({ ...input, id: undefined }, timestamp);
    const initialState: ThreadState =
      input.author === "reviewer" ? "waiting" : "unread";
    const thread = ThreadSchema.parse({
      id,
      targetId: safeTarget,
      ...(input.pageId ? { pageId: input.pageId } : {}),
      ...(input.namespace ? { namespace: input.namespace } : {}),
      revision: input.revision,
      anchor: input.anchor,
      ...(input.title === undefined ? {} : { title: input.title }),
      ...(input.options === undefined ? {} : { options: input.options }),
      ...(input.lease === undefined ? {} : { lease: input.lease }),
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
    const message = buildThreadMessage(input, timestamp);
    const updated = ThreadSchema.parse({
      ...existing,
      state: deriveNextThreadState(input),
      messages: [...existing.messages, message],
      updatedAt: timestamp,
    });
    writeJsonAtomic(this.threadPath(targetId, threadId), updated);
    return updated;
  }

  toggleReaction(
    targetId: string,
    threadId: string,
    input: { messageId: string; emoji: string },
  ): Thread | null {
    const thread = this.getThread(targetId, threadId);
    const message = thread?.messages.find((m) => m.id === input.messageId);
    if (!thread || !message) return null;
    const reactions = new Set(message.reactions);
    if (!reactions.delete(input.emoji)) reactions.add(input.emoji);
    message.reactions = [...reactions];
    if (
      thread.state === "unread" &&
      message === thread.messages.at(-1) &&
      message.author === "agent"
    ) {
      thread.state = "waiting";
    }
    thread.updatedAt = nowIso();
    const updated = ThreadSchema.parse(thread);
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

  updateThreadState(
    targetId: string,
    threadId: string,
    state: ThreadState,
  ): Thread | null {
    const existing = this.getThread(targetId, threadId);
    if (!existing) return null;
    const preserveTimestamp =
      existing.state === state ||
      (existing.state === "unread" && state === "waiting");
    const updated = ThreadSchema.parse({
      ...existing,
      state,
      updatedAt: preserveTimestamp ? existing.updatedAt : nowIso(),
    });
    writeJsonAtomic(this.threadPath(targetId, threadId), updated);
    return updated;
  }

  unagreeThread(targetId: string, threadId: string): Thread | null {
    const existing = this.getThread(targetId, threadId);
    if (!existing) return null;
    const nextMessages = existing.messages.map((msg) => {
      const { agreed: _agreed, ...rest } = msg;
      return rest;
    });
    const lastMessage = existing.messages.at(-1);
    const reopenState: ThreadState =
      lastMessage?.author === "agent" ? "unread" : "waiting";
    const nextState: ThreadState =
      existing.state === "resolved" ? reopenState : existing.state;
    const updated = ThreadSchema.parse({
      ...existing,
      state: nextState,
      messages: nextMessages,
      updatedAt: nowIso(),
    });
    writeJsonAtomic(this.threadPath(targetId, threadId), updated);
    return updated;
  }

  deleteThread(targetId: string, threadId: string): boolean {
    const filePath = this.threadPath(targetId, threadId);
    const existing = readJsonIfExists(filePath);
    if (existing === null) return false;
    rmSync(filePath, { force: true });
    return true;
  }

  listFeedback(targetId: string): FeedbackBatch[] {
    const dir = this.feedbackDir(targetId);
    const files = listDirNames(dir).filter(
      (name) => name.endsWith(".json") && !name.endsWith(".reply.json"),
    );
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
    const batch = FeedbackBatchSchema.parse({
      id,
      targetId: safeTarget,
      revision: input.revision,
      ...(input.intent === undefined ? {} : { intent: input.intent }),
      ...(input.summary === undefined ? {} : { summary: input.summary }),
      everythingElseLooksGood: input.everythingElseLooksGood,
      threads: input.threads,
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
    const repliedAt = input.repliedAt ?? nowIso();
    const updated = FeedbackBatchSchema.parse({
      ...existing,
      outcome: input.outcome,
      repliedAt,
    });
    writeJsonAtomic(this.feedbackPath(targetId, batchId), updated);
    const replySummary = input.summary ?? input.text;
    const meta: FeedbackReplyMeta = {
      outcome: input.outcome,
      repliedAt,
      ...(input.text === undefined ? {} : { text: input.text }),
      ...(replySummary === undefined ? {} : { summary: replySummary }),
    };
    writeJsonAtomic(this.feedbackReplyMetaPath(targetId, batchId), meta);
    return updated;
  }

  getFeedbackReplyMeta(
    targetId: string,
    batchId: string,
  ): FeedbackReplyMeta | null {
    const raw = readJsonIfExists(this.feedbackReplyMetaPath(targetId, batchId));
    if (raw === null) return null;
    const parsed = FeedbackReplyMetaSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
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
    if (!isSafeId(id)) return null;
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
    plainPageMap?: ReadonlyMap<
      string,
      { readonly id: string; readonly pageId: string }
    >,
  ): SearchDocument {
    const rev = this.readRevision(artifact.id, artifact.currentRevision);
    let rawText = "";
    if (rev) {
      const contentText =
        rev.revision.kind === "url"
          ? rev.content.trim()
          : extractIndexableText(rev.content, rev.revision.kind);
      const dataText = extractJsonIndexableText(rev.data);
      rawText = [contentText, dataText].filter(Boolean).join(" ").trim();
    }
    const liveness = deriveLiveness({
      archived: artifact.archived,
      lease: artifact.lease,
      nowMs,
    });
    const namespace = resolveNamespace(artifact.namespace, artifact.providerId);
    const subtitle =
      rev?.revision.summary ??
      `${artifact.kind} rev ${artifact.currentRevision}`;
    const doc = SearchDocumentSchema.parse({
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
    const pageMap =
      plainPageMap ?? buildPlainCollectionPageMap(this.listCollections());
    return applyPlainCollectionPageLink(doc, pageMap);
  }

  buildCollectionSearchDocument(
    collection: Collection,
    nowMs?: number,
  ): SearchDocument {
    return buildCollectionSearchDoc(collection, nowMs);
  }

  isPluginManagedPageArtifact(artifactId: string): boolean {
    return collectPluginPageArtifactIds(this.listCollections()).has(artifactId);
  }

  buildSearchDocuments(options?: { nowMs?: number }): SearchDocument[] {
    const docs: SearchDocument[] = [];
    const collections = this.listCollections();
    const pluginPageIds = collectPluginPageArtifactIds(collections);
    const plainPageMap = buildPlainCollectionPageMap(collections);
    for (const artifact of this.listArtifacts()) {
      if (pluginPageIds.has(artifact.id)) continue;
      docs.push(
        this.buildArtifactSearchDocument(
          artifact,
          options?.nowMs,
          plainPageMap,
        ),
      );
    }
    for (const collection of collections) {
      docs.push(this.buildCollectionSearchDocument(collection, options?.nowMs));
    }
    for (const thread of this.listAllThreads()) {
      if (shouldIndexThread(thread)) {
        docs.push(buildThreadSearchDocument(this, thread));
      }
    }
    return docs;
  }
}
