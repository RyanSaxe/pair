import { randomUUID } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import path from "node:path";
import {
  AttachmentSchema,
  CollectionSchema,
  FeedbackBatchSchema,
  NotificationItemSchema,
  ThreadSchema,
  deriveInitialThreadState,
  transitionThread,
} from "@ryansaxe/pair-protocol";
import type {
  Attachment,
  Collection,
  FeedbackBatch,
  NotificationItem,
  Thread,
  ThreadState,
} from "@ryansaxe/pair-protocol";
import {
  JsonFileCache,
  assertSafeId,
  isSafeId,
  listDirNames,
  readJsonIfExists,
  writeJsonAtomic,
} from "./fs-utils.ts";
import {
  AddThreadMessageInputSchema,
  CollectionContentMetaSchema,
  CreateCollectionInputSchema,
  CreateFeedbackInputSchema,
  CreateThreadInputSchema,
  FeedbackReplyMetaSchema,
  ReplyFeedbackInputSchema,
  UpdateCollectionInputSchema,
  buildThreadMessage,
  hasCollectionContentChange,
  mergeCollectionUpdate,
} from "./storage-schemas.ts";
import type {
  AddThreadMessageInput,
  CreateCollectionInput,
  CreateFeedbackInput,
  CreateThreadInput,
  FeedbackReplyMeta,
  ReplyFeedbackInput,
  UpdateCollectionInput,
} from "./storage-schemas.ts";
import { ensureTargetItemSeqs } from "./target-state.ts";

function nowIso(): string {
  return new Date().toISOString();
}

function generateId(prefix: string): string {
  return `${prefix}-${randomUUID().slice(0, 12)}`;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export class StoreRecordOps {
  private readonly stateDir: string;
  private readonly threadCache = new JsonFileCache<Thread>((raw) =>
    ThreadSchema.parse(raw),
  );
  private readonly feedbackCache = new JsonFileCache<FeedbackBatch>((raw) =>
    FeedbackBatchSchema.parse(raw),
  );
  private readonly feedbackReplyMetaCache =
    new JsonFileCache<FeedbackReplyMeta | null>((raw) => {
      const parsed = FeedbackReplyMetaSchema.safeParse(raw);
      return parsed.success ? parsed.data : null;
    });
  private readonly attachmentCache = new JsonFileCache<Attachment>((raw) =>
    AttachmentSchema.parse(raw),
  );
  private readonly notificationCache = new JsonFileCache<NotificationItem>(
    (raw) => NotificationItemSchema.parse(raw),
  );
  private readonly collectionCache = new JsonFileCache<Collection>((raw) =>
    CollectionSchema.parse(raw),
  );
  private readonly collectionContentMetaCache = new JsonFileCache<
    string | null
  >((raw) => {
    const parsed = CollectionContentMetaSchema.safeParse(raw);
    return parsed.success ? parsed.data.contentUpdatedAt : null;
  });
  private readonly pluginStateCache = new JsonFileCache<unknown>((raw) => raw);

  constructor(stateDir: string) {
    this.stateDir = stateDir;
  }

  private targetPath(targetId: string, ...parts: string[]): string {
    return path.join(
      this.stateDir,
      "targets",
      assertSafeId(targetId, "targetId"),
      ...parts,
    );
  }

  private threadPath(targetId: string, threadId: string): string {
    return this.targetPath(
      targetId,
      "threads",
      `${assertSafeId(threadId, "threadId")}.json`,
    );
  }

  private feedbackPath(
    targetId: string,
    batchId: string,
    suffix = ".json",
  ): string {
    return this.targetPath(
      targetId,
      "feedback",
      `${assertSafeId(batchId, "batchId")}${suffix}`,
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

  private collectionPath(id: string, fileName: string): string {
    return path.join(
      this.stateDir,
      "collections",
      assertSafeId(id, "collectionId"),
      fileName,
    );
  }

  private revisionInputsPath(artifactId: string, revNum: number): string {
    return path.join(
      this.stateDir,
      "artifacts",
      assertSafeId(artifactId, "artifactId"),
      "revisions",
      `${revNum}.inputs.json`,
    );
  }

  private readTargetOverlayInputs(targetId: string): Record<string, unknown> {
    const raw = readJsonIfExists(this.targetPath(targetId, "overlay.json"));
    if (!isPlainRecord(raw)) return {};
    const inputs = Reflect.get(raw, "inputs");
    return isPlainRecord(inputs) ? { ...inputs } : {};
  }

  listThreads(targetId: string): Thread[] {
    const dir = this.targetPath(targetId, "threads");
    return this.threadCache
      .readRecords(dir, (name) =>
        name.endsWith(".json") ? path.join(dir, name) : null,
      )
      .toSorted((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  listAllThreads(): Thread[] {
    const threads: Thread[] = [];
    for (const targetId of listDirNames(path.join(this.stateDir, "targets"))) {
      if (isSafeId(targetId)) threads.push(...this.listThreads(targetId));
    }
    return threads.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  getThread(targetId: string, threadId: string): Thread | null {
    return this.threadCache.read(this.threadPath(targetId, threadId));
  }

  createThread(targetId: string, rawInput: CreateThreadInput): Thread {
    const safeTarget = assertSafeId(targetId, "targetId");
    const input = CreateThreadInputSchema.parse(rawInput);
    const id = assertSafeId(input.id ?? generateId("thr"), "threadId");
    const timestamp = nowIso();
    const firstMsg = buildThreadMessage({ ...input, id: undefined }, timestamp);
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
      state: deriveInitialThreadState(input.author),
      messages: [firstMsg],
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    const filePath = this.threadPath(safeTarget, id);
    writeJsonAtomic(filePath, thread);
    this.threadCache.invalidate(filePath);
    ensureTargetItemSeqs(
      this.stateDir,
      safeTarget,
      this.listThreads(safeTarget),
    );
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
    const updated = transitionThread(existing, {
      type: "append_message",
      message: buildThreadMessage(input, timestamp),
      ...(input.state ? { state: input.state } : {}),
      now: timestamp,
    });
    const filePath = this.threadPath(targetId, threadId);
    writeJsonAtomic(filePath, updated);
    this.threadCache.invalidate(filePath);
    return updated;
  }

  toggleReaction(
    targetId: string,
    threadId: string,
    input: { messageId: string; emoji: string },
  ): Thread | null {
    const existing = this.getThread(targetId, threadId);
    if (!existing?.messages.some((m) => m.id === input.messageId)) return null;
    const updated = transitionThread(existing, {
      type: "toggle_reaction",
      messageId: input.messageId,
      emoji: input.emoji,
      now: nowIso(),
    });
    const filePath = this.threadPath(targetId, threadId);
    writeJsonAtomic(filePath, updated);
    this.threadCache.invalidate(filePath);
    return updated;
  }

  updateThreadState(
    targetId: string,
    threadId: string,
    state: ThreadState,
  ): Thread | null {
    const existing = this.getThread(targetId, threadId);
    if (!existing) return null;
    const updated = transitionThread(existing, {
      type: "set_state",
      state,
      now: nowIso(),
    });
    const filePath = this.threadPath(targetId, threadId);
    writeJsonAtomic(filePath, updated);
    this.threadCache.invalidate(filePath);
    return updated;
  }

  deleteThread(targetId: string, threadId: string): boolean {
    const filePath = this.threadPath(targetId, threadId);
    if (this.threadCache.read(filePath) === null) return false;
    rmSync(filePath, { force: true });
    this.threadCache.invalidate(filePath);
    return true;
  }

  listFeedback(targetId: string): FeedbackBatch[] {
    const dir = this.targetPath(targetId, "feedback");
    return this.feedbackCache
      .readRecords(dir, (name) =>
        name.endsWith(".json") && !name.endsWith(".reply.json")
          ? path.join(dir, name)
          : null,
      )
      .toSorted((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  getFeedback(targetId: string, batchId: string): FeedbackBatch | null {
    return this.feedbackCache.read(this.feedbackPath(targetId, batchId));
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
      ...(input.groupKey === undefined ? {} : { groupKey: input.groupKey }),
      ...(input.summary === undefined ? {} : { summary: input.summary }),
      everythingElseLooksGood: input.everythingElseLooksGood,
      threads: input.threads,
      items: input.items,
      attachments: input.attachments,
      createdAt: nowIso(),
    });
    const filePath = this.feedbackPath(safeTarget, id);
    writeJsonAtomic(filePath, batch);
    this.feedbackCache.invalidate(filePath);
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
    const batchPath = this.feedbackPath(targetId, batchId);
    writeJsonAtomic(batchPath, updated);
    this.feedbackCache.invalidate(batchPath);
    const replySummary = input.summary ?? input.text;
    const meta: FeedbackReplyMeta = {
      outcome: input.outcome,
      repliedAt,
      ...(input.text === undefined ? {} : { text: input.text }),
      ...(replySummary === undefined ? {} : { summary: replySummary }),
    };
    const replyPath = this.feedbackPath(targetId, batchId, ".reply.json");
    writeJsonAtomic(replyPath, meta);
    this.feedbackReplyMetaCache.invalidate(replyPath);
    return updated;
  }

  getFeedbackReplyMeta(
    targetId: string,
    batchId: string,
  ): FeedbackReplyMeta | null {
    return this.feedbackReplyMetaCache.read(
      this.feedbackPath(targetId, batchId, ".reply.json"),
    );
  }

  saveAttachment(targetId: string, attachment: Attachment): Attachment {
    const validated = AttachmentSchema.parse(attachment);
    const filePath = this.uploadMetaPath(targetId, validated.id);
    writeJsonAtomic(filePath, validated);
    this.attachmentCache.invalidate(filePath);
    return validated;
  }

  getAttachment(targetId: string, attachmentId: string): Attachment | null {
    return this.attachmentCache.read(
      this.uploadMetaPath(targetId, attachmentId),
    );
  }

  listAttachments(targetId: string): Attachment[] {
    const dir = path.join(
      this.stateDir,
      "uploads",
      assertSafeId(targetId, "targetId"),
    );
    return this.attachmentCache
      .readRecords(dir, (name) =>
        name.endsWith(".meta.json") ? path.join(dir, name) : null,
      )
      .toSorted((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  saveNotification(item: NotificationItem): NotificationItem {
    const validated = NotificationItemSchema.parse(item);
    const filePath = this.notificationPath(validated.id);
    writeJsonAtomic(filePath, validated);
    this.notificationCache.invalidate(filePath);
    return validated;
  }

  listNotifications(): NotificationItem[] {
    const dir = path.join(this.stateDir, "notifications");
    return this.notificationCache
      .readRecords(dir, (name) =>
        name.endsWith(".json") ? path.join(dir, name) : null,
      )
      .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  markNotificationRead(id: string): NotificationItem | null {
    if (!isSafeId(id)) return null;
    const filePath = this.notificationPath(id);
    const existing = this.notificationCache.read(filePath);
    if (existing === null) return null;
    const updated = NotificationItemSchema.parse({
      ...existing,
      unread: false,
    });
    writeJsonAtomic(filePath, updated);
    this.notificationCache.invalidate(filePath);
    return updated;
  }

  readRevisionInputs(
    artifactId: string,
    revNum: number,
  ): Record<string, unknown> | null {
    const raw = readJsonIfExists(this.revisionInputsPath(artifactId, revNum));
    return isPlainRecord(raw) ? { ...raw } : null;
  }

  snapshotCurrentInputsForRevision(
    artifactId: string,
    revNum: number,
    collections: readonly Collection[],
  ): void {
    if (this.readRevisionInputs(artifactId, revNum) !== null) return;
    const direct = this.readTargetOverlayInputs(artifactId);
    const owner = collections.find((col) =>
      col.pages.some((p) => p.artifactId === artifactId),
    );
    const collectionInputs = owner
      ? this.readTargetOverlayInputs(owner.id)
      : {};
    writeJsonAtomic(this.revisionInputsPath(artifactId, revNum), {
      ...collectionInputs,
      ...direct,
    });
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
      ...(input.scratch ? { scratch: true } : {}),
      ...(input.parentTargetId ? { parentTargetId: input.parentTargetId } : {}),
      lease: input.lease,
      pages: input.pages,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    const metaPath = this.collectionPath(id, "meta.json");
    const contentMetaPath = this.collectionPath(id, "content-meta.json");
    writeJsonAtomic(metaPath, collection);
    writeJsonAtomic(contentMetaPath, {
      contentUpdatedAt: timestamp,
    });
    this.collectionCache.invalidate(metaPath);
    this.collectionContentMetaCache.invalidate(contentMetaPath);
    return collection;
  }

  getCollection(id: string): Collection | null {
    return this.collectionCache.read(this.collectionPath(id, "meta.json"));
  }

  getCollectionContentUpdatedAt(id: string): string | null {
    const cached = this.collectionContentMetaCache.read(
      this.collectionPath(id, "content-meta.json"),
    );
    if (cached !== null) return cached;
    return this.getCollection(id)?.updatedAt ?? null;
  }

  listCollections(): Collection[] {
    const root = path.join(this.stateDir, "collections");
    const items: Collection[] = [];
    for (const id of listDirNames(root)) {
      const col = this.collectionCache.read(path.join(root, id, "meta.json"));
      if (col !== null) items.push(col);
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
    const metaPath = this.collectionPath(existing.id, "meta.json");
    writeJsonAtomic(metaPath, updated);
    this.collectionCache.invalidate(metaPath);
    if (!patch.preserveContentUpdatedAt && hasCollectionContentChange(patch)) {
      const contentMetaPath = this.collectionPath(
        existing.id,
        "content-meta.json",
      );
      writeJsonAtomic(contentMetaPath, {
        contentUpdatedAt: timestamp,
      });
      this.collectionContentMetaCache.invalidate(contentMetaPath);
    }
    return updated;
  }

  readCollectionPluginState(collectionId: string, pluginId: string): unknown {
    return this.pluginStateCache.read(
      this.collectionPath(
        collectionId,
        `plugin-${assertSafeId(pluginId, "pluginId")}.json`,
      ),
    );
  }

  writeCollectionPluginState<T>(
    collectionId: string,
    pluginId: string,
    state: T,
  ): T {
    const filePath = this.collectionPath(
      collectionId,
      `plugin-${assertSafeId(pluginId, "pluginId")}.json`,
    );
    writeJsonAtomic(filePath, state);
    this.pluginStateCache.invalidate(filePath);
    return state;
  }

  listCollectionIdsWithPluginState(pluginId: string): string[] {
    const fileName = `plugin-${assertSafeId(pluginId, "pluginId")}.json`;
    const root = path.join(this.stateDir, "collections");
    return listDirNames(root).filter((id) =>
      existsSync(path.join(root, id, fileName)),
    );
  }
}
