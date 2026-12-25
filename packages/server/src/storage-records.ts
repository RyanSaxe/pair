import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import path from "node:path";
import {
  AttachmentSchema,
  FeedbackBatchSchema,
  NotificationItemSchema,
  ThreadSchema,
  deriveInitialThreadState,
  transitionThread,
} from "@ryansaxe/pair-protocol";
import type {
  Attachment,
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
  CreateFeedbackInputSchema,
  CreateThreadInputSchema,
  FeedbackReplyMetaSchema,
  ReplyFeedbackInputSchema,
  buildThreadMessage,
} from "./storage-schemas.ts";
import type {
  AddThreadMessageInput,
  CreateFeedbackInput,
  CreateThreadInput,
  FeedbackReplyMeta,
  ReplyFeedbackInput,
} from "./storage-schemas.ts";
import { ensureTargetItemSeqs } from "./target-sidecar.ts";

function nowIso(): string {
  return new Date().toISOString();
}

function generateId(prefix: string): string {
  return `${prefix}-${randomUUID().slice(0, 12)}`;
}

function threadsDir(stateDir: string, targetId: string): string {
  return path.join(
    stateDir,
    "targets",
    assertSafeId(targetId, "targetId"),
    "threads",
  );
}

function threadPath(
  stateDir: string,
  targetId: string,
  threadId: string,
): string {
  return path.join(
    threadsDir(stateDir, targetId),
    `${assertSafeId(threadId, "threadId")}.json`,
  );
}

function feedbackDir(stateDir: string, targetId: string): string {
  return path.join(
    stateDir,
    "targets",
    assertSafeId(targetId, "targetId"),
    "feedback",
  );
}

function feedbackPath(
  stateDir: string,
  targetId: string,
  batchId: string,
): string {
  return path.join(
    feedbackDir(stateDir, targetId),
    `${assertSafeId(batchId, "batchId")}.json`,
  );
}

function feedbackReplyMetaPath(
  stateDir: string,
  targetId: string,
  batchId: string,
): string {
  return path.join(
    feedbackDir(stateDir, targetId),
    `${assertSafeId(batchId, "batchId")}.reply.json`,
  );
}

export function listThreadRecords(
  stateDir: string,
  targetId: string,
): Thread[] {
  const dir = threadsDir(stateDir, targetId);
  return readJsonRecords(
    dir,
    (name) => (name.endsWith(".json") ? path.join(dir, name) : null),
    (raw) => ThreadSchema.parse(raw),
  ).toSorted((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export function listAllThreadRecords(stateDir: string): Thread[] {
  const targetsRoot = path.join(stateDir, "targets");
  const threads: Thread[] = [];
  for (const targetId of listDirNames(targetsRoot)) {
    if (!isSafeId(targetId)) continue;
    threads.push(...listThreadRecords(stateDir, targetId));
  }
  return threads.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function getThreadRecord(
  stateDir: string,
  targetId: string,
  threadId: string,
): Thread | null {
  const raw = readJsonIfExists(threadPath(stateDir, targetId, threadId));
  return raw === null ? null : ThreadSchema.parse(raw);
}

export function createThreadRecord(
  stateDir: string,
  targetId: string,
  rawInput: CreateThreadInput,
): Thread {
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
  writeJsonAtomic(threadPath(stateDir, safeTarget, id), thread);
  ensureTargetItemSeqs(
    stateDir,
    safeTarget,
    listThreadRecords(stateDir, safeTarget),
  );
  return thread;
}

export function addThreadMessageRecord(options: {
  readonly stateDir: string;
  readonly targetId: string;
  readonly threadId: string;
  readonly rawInput: AddThreadMessageInput;
}): Thread | null {
  const { stateDir, targetId, threadId, rawInput } = options;
  const existing = getThreadRecord(stateDir, targetId, threadId);
  if (!existing) return null;
  const input = AddThreadMessageInputSchema.parse(rawInput);
  const timestamp = nowIso();
  const updated = transitionThread(existing, {
    type: "append_message",
    message: buildThreadMessage(input, timestamp),
    ...(input.state ? { state: input.state } : {}),
    now: timestamp,
  });
  writeJsonAtomic(threadPath(stateDir, targetId, threadId), updated);
  return updated;
}

export function toggleThreadReactionRecord(options: {
  readonly stateDir: string;
  readonly targetId: string;
  readonly threadId: string;
  readonly input: { messageId: string; emoji: string };
}): Thread | null {
  const { stateDir, targetId, threadId, input } = options;
  const existing = getThreadRecord(stateDir, targetId, threadId);
  if (!existing?.messages.some((m) => m.id === input.messageId)) return null;
  const updated = transitionThread(existing, {
    type: "toggle_reaction",
    messageId: input.messageId,
    emoji: input.emoji,
    now: nowIso(),
  });
  writeJsonAtomic(threadPath(stateDir, targetId, threadId), updated);
  return updated;
}

export function updateThreadStateRecord(options: {
  readonly stateDir: string;
  readonly targetId: string;
  readonly threadId: string;
  readonly state: ThreadState;
}): Thread | null {
  const { stateDir, targetId, threadId, state } = options;
  const existing = getThreadRecord(stateDir, targetId, threadId);
  if (!existing) return null;
  const updated = transitionThread(existing, {
    type: "set_state",
    state,
    now: nowIso(),
  });
  writeJsonAtomic(threadPath(stateDir, targetId, threadId), updated);
  return updated;
}

export function deleteThreadRecord(
  stateDir: string,
  targetId: string,
  threadId: string,
): boolean {
  const filePath = threadPath(stateDir, targetId, threadId);
  if (readJsonIfExists(filePath) === null) return false;
  rmSync(filePath, { force: true });
  return true;
}

export function listFeedbackRecords(
  stateDir: string,
  targetId: string,
): FeedbackBatch[] {
  const dir = feedbackDir(stateDir, targetId);
  return readJsonRecords(
    dir,
    (name) =>
      name.endsWith(".json") && !name.endsWith(".reply.json")
        ? path.join(dir, name)
        : null,
    (raw) => FeedbackBatchSchema.parse(raw),
  ).toSorted((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export function getFeedbackRecord(
  stateDir: string,
  targetId: string,
  batchId: string,
): FeedbackBatch | null {
  const raw = readJsonIfExists(feedbackPath(stateDir, targetId, batchId));
  return raw === null ? null : FeedbackBatchSchema.parse(raw);
}

export function createFeedbackRecord(
  stateDir: string,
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
  writeJsonAtomic(feedbackPath(stateDir, safeTarget, id), batch);
  return batch;
}

export function replyFeedbackRecord(options: {
  readonly stateDir: string;
  readonly targetId: string;
  readonly batchId: string;
  readonly rawInput: ReplyFeedbackInput;
}): FeedbackBatch | null {
  const { stateDir, targetId, batchId, rawInput } = options;
  const existing = getFeedbackRecord(stateDir, targetId, batchId);
  if (!existing) return null;
  const input = ReplyFeedbackInputSchema.parse(rawInput);
  const repliedAt = input.repliedAt ?? nowIso();
  const updated = FeedbackBatchSchema.parse({
    ...existing,
    outcome: input.outcome,
    repliedAt,
  });
  writeJsonAtomic(feedbackPath(stateDir, targetId, batchId), updated);
  const replySummary = input.summary ?? input.text;
  const meta: FeedbackReplyMeta = {
    outcome: input.outcome,
    repliedAt,
    ...(input.text === undefined ? {} : { text: input.text }),
    ...(replySummary === undefined ? {} : { summary: replySummary }),
  };
  writeJsonAtomic(feedbackReplyMetaPath(stateDir, targetId, batchId), meta);
  return updated;
}

export function getFeedbackReplyMetaRecord(
  stateDir: string,
  targetId: string,
  batchId: string,
): FeedbackReplyMeta | null {
  const raw = readJsonIfExists(
    feedbackReplyMetaPath(stateDir, targetId, batchId),
  );
  if (raw === null) return null;
  const parsed = FeedbackReplyMetaSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

function uploadMetaPath(
  stateDir: string,
  targetId: string,
  attachmentId: string,
): string {
  return path.join(
    stateDir,
    "uploads",
    assertSafeId(targetId, "targetId"),
    `${assertSafeId(attachmentId, "attachmentId")}.meta.json`,
  );
}

function notificationPath(stateDir: string, id: string): string {
  return path.join(
    stateDir,
    "notifications",
    `${assertSafeId(id, "notificationId")}.json`,
  );
}

export function saveAttachmentRecord(
  stateDir: string,
  targetId: string,
  attachment: Attachment,
): Attachment {
  const validated = AttachmentSchema.parse(attachment);
  writeJsonAtomic(uploadMetaPath(stateDir, targetId, validated.id), validated);
  return validated;
}

export function getAttachmentRecord(
  stateDir: string,
  targetId: string,
  attachmentId: string,
): Attachment | null {
  const raw = readJsonIfExists(
    uploadMetaPath(stateDir, targetId, attachmentId),
  );
  return raw === null ? null : AttachmentSchema.parse(raw);
}

export function listAttachmentRecords(
  stateDir: string,
  targetId: string,
): Attachment[] {
  const dir = path.join(
    stateDir,
    "uploads",
    assertSafeId(targetId, "targetId"),
  );
  return readJsonRecords(
    dir,
    (name) => (name.endsWith(".meta.json") ? path.join(dir, name) : null),
    (raw) => AttachmentSchema.parse(raw),
  ).toSorted((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export function saveNotificationRecord(
  stateDir: string,
  item: NotificationItem,
): NotificationItem {
  const validated = NotificationItemSchema.parse(item);
  writeJsonAtomic(notificationPath(stateDir, validated.id), validated);
  return validated;
}

export function listNotificationRecords(stateDir: string): NotificationItem[] {
  const dir = path.join(stateDir, "notifications");
  return readJsonRecords(
    dir,
    (name) => (name.endsWith(".json") ? path.join(dir, name) : null),
    (raw) => NotificationItemSchema.parse(raw),
  ).toSorted((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function markNotificationReadRecord(
  stateDir: string,
  id: string,
): NotificationItem | null {
  if (!isSafeId(id)) return null;
  const raw = readJsonIfExists(notificationPath(stateDir, id));
  if (raw === null) return null;
  const updated = NotificationItemSchema.parse({
    ...NotificationItemSchema.parse(raw),
    unread: false,
  });
  writeJsonAtomic(notificationPath(stateDir, id), updated);
  return updated;
}
