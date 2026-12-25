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
  assertSafeId,
  isSafeId,
  listDirNames,
  readJsonIfExists,
  readJsonRecords,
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
    return readJsonRecords(
      dir,
      (name) => (name.endsWith(".json") ? path.join(dir, name) : null),
      (raw) => ThreadSchema.parse(raw),
    ).toSorted((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  listAllThreads(): Thread[] {
    const threads: Thread[] = [];
    for (const targetId of listDirNames(path.join(this.stateDir, "targets"))) {
      if (isSafeId(targetId)) threads.push(...this.listThreads(targetId));
    }
    return threads.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  getThread(targetId: string, threadId: string): Thread | null {
    const raw = readJsonIfExists(this.threadPath(targetId, threadId));
    return raw === null ? null : ThreadSchema.parse(raw);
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
    writeJsonAtomic(this.threadPath(safeTarget, id), thread);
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
    writeJsonAtomic(this.threadPath(targetId, threadId), updated);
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
    const updated = transitionThread(existing, {
      type: "set_state",
      state,
      now: nowIso(),
    });
    writeJsonAtomic(this.threadPath(targetId, threadId), updated);
    return updated;
  }

  deleteThread(targetId: string, threadId: string): boolean {
    const filePath = this.threadPath(targetId, threadId);
    if (readJsonIfExists(filePath) === null) return false;
    rmSync(filePath, { force: true });
    return true;
  }

  listFeedback(targetId: string): FeedbackBatch[] {
    const dir = this.targetPath(targetId, "feedback");
    return readJsonRecords(
      dir,
      (name) =>
        name.endsWith(".json") && !name.endsWith(".reply.json")
          ? path.join(dir, name)
          : null,
      (raw) => FeedbackBatchSchema.parse(raw),
    ).toSorted((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  getFeedback(targetId: string, batchId: string): FeedbackBatch | null {
    const raw = readJsonIfExists(this.feedbackPath(targetId, batchId));
    return raw === null ? null : FeedbackBatchSchema.parse(raw);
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
    writeJsonAtomic(this.feedbackPath(targetId, batchId, ".reply.json"), meta);
    return updated;
  }

  getFeedbackReplyMeta(
    targetId: string,
    batchId: string,
  ): FeedbackReplyMeta | null {
    const raw = readJsonIfExists(
      this.feedbackPath(targetId, batchId, ".reply.json"),
    );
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
    return raw === null ? null : AttachmentSchema.parse(raw);
  }

  listAttachments(targetId: string): Attachment[] {
    const dir = path.join(
      this.stateDir,
      "uploads",
      assertSafeId(targetId, "targetId"),
    );
    return readJsonRecords(
      dir,
      (name) => (name.endsWith(".meta.json") ? path.join(dir, name) : null),
      (raw) => AttachmentSchema.parse(raw),
    ).toSorted((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  saveNotification(item: NotificationItem): NotificationItem {
    const validated = NotificationItemSchema.parse(item);
    writeJsonAtomic(this.notificationPath(validated.id), validated);
    return validated;
  }

  listNotifications(): NotificationItem[] {
    const dir = path.join(this.stateDir, "notifications");
    return readJsonRecords(
      dir,
      (name) => (name.endsWith(".json") ? path.join(dir, name) : null),
      (raw) => NotificationItemSchema.parse(raw),
    ).toSorted((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  markNotificationRead(id: string): NotificationItem | null {
    if (!isSafeId(id)) return null;
    const raw = readJsonIfExists(this.notificationPath(id));
    if (raw === null) return null;
    const updated = NotificationItemSchema.parse({
      ...NotificationItemSchema.parse(raw),
      unread: false,
    });
    writeJsonAtomic(this.notificationPath(id), updated);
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
      lease: input.lease,
      pages: input.pages,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    writeJsonAtomic(this.collectionPath(id, "meta.json"), collection);
    writeJsonAtomic(this.collectionPath(id, "content-meta.json"), {
      contentUpdatedAt: timestamp,
    });
    return collection;
  }

  getCollection(id: string): Collection | null {
    const raw = readJsonIfExists(this.collectionPath(id, "meta.json"));
    return raw === null ? null : CollectionSchema.parse(raw);
  }

  getCollectionContentUpdatedAt(id: string): string | null {
    const raw = readJsonIfExists(this.collectionPath(id, "content-meta.json"));
    if (raw !== null) {
      const parsed = CollectionContentMetaSchema.safeParse(raw);
      if (parsed.success) return parsed.data.contentUpdatedAt;
    }
    return this.getCollection(id)?.updatedAt ?? null;
  }

  listCollections(): Collection[] {
    const root = path.join(this.stateDir, "collections");
    const items: Collection[] = [];
    for (const id of listDirNames(root)) {
      const raw = readJsonIfExists(path.join(root, id, "meta.json"));
      if (raw !== null) items.push(CollectionSchema.parse(raw));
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
    writeJsonAtomic(this.collectionPath(existing.id, "meta.json"), updated);
    if (!patch.preserveContentUpdatedAt && hasCollectionContentChange(patch)) {
      writeJsonAtomic(this.collectionPath(existing.id, "content-meta.json"), {
        contentUpdatedAt: timestamp,
      });
    }
    return updated;
  }

  readCollectionPluginState(collectionId: string, pluginId: string): unknown {
    return readJsonIfExists(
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
    writeJsonAtomic(
      this.collectionPath(
        collectionId,
        `plugin-${assertSafeId(pluginId, "pluginId")}.json`,
      ),
      state,
    );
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
