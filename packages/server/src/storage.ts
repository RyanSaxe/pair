import path from "node:path";
import { deriveLiveness } from "@ryansaxe/pair-protocol";
import type {
  Artifact,
  Attachment,
  Collection,
  FeedbackBatch,
  LivenessState,
  NotificationItem,
  SearchDocument,
  Thread,
  ThreadState,
} from "@ryansaxe/pair-protocol";
import { readStoredRevisionInputs } from "./revision-inputs.ts";
import {
  addArtifactRevision,
  createArtifactRecord,
  getArtifactRecord,
  listArtifactRecords,
  readArtifactRevision,
  readArtifactRevisionTitle,
  replaceLatestArtifactRevision,
  updateArtifactRecord,
} from "./storage-artifacts.ts";
import {
  createCollectionRecord,
  getCollectionContentUpdatedAtRecord,
  getCollectionRecord,
  listCollectionIdsWithPluginStateRecord,
  listCollectionRecords,
  readCollectionPluginStateRecord,
  updateCollectionRecord,
  writeCollectionPluginStateRecord,
} from "./storage-collections.ts";
import {
  addThreadMessageRecord,
  createFeedbackRecord,
  createThreadRecord,
  deleteThreadRecord,
  getAttachmentRecord,
  getFeedbackRecord,
  getFeedbackReplyMetaRecord,
  getThreadRecord,
  listAllThreadRecords,
  listAttachmentRecords,
  listFeedbackRecords,
  listNotificationRecords,
  listThreadRecords,
  markNotificationReadRecord,
  replyFeedbackRecord,
  saveAttachmentRecord,
  saveNotificationRecord,
  toggleThreadReactionRecord,
  updateThreadStateRecord,
} from "./storage-records.ts";
import {
  LeaseHeartbeatInputSchema,
  buildLeaseFromHeartbeat,
} from "./storage-schemas.ts";
import type {
  AddRevisionInput,
  AddThreadMessageInput,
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
  buildArtifactSearchDoc,
  buildCollectionSearchDoc,
  buildPlainCollectionPageMap,
  collectPluginPageArtifactIds,
  collectStoreSearchDocuments,
} from "./search-docs.ts";

export { extractIndexableText } from "./text-extract.ts";
export {
  AddRevisionInputSchema,
  AddThreadMessageInputSchema,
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

export class PairStore {
  readonly stateDir: string;

  constructor(stateDir: string) {
    this.stateDir = path.resolve(stateDir);
  }

  createArtifact(rawInput: CreateArtifactInput): Artifact {
    return createArtifactRecord(this.stateDir, rawInput);
  }

  getArtifact(id: string): Artifact | null {
    return getArtifactRecord(this.stateDir, id);
  }

  listArtifacts(): Artifact[] {
    return listArtifactRecords(this.stateDir);
  }

  addRevision(id: string, rawInput: AddRevisionInput): Artifact | null {
    return addArtifactRevision(this.stateDir, id, rawInput);
  }

  replaceLatestRevision(
    id: string,
    rawInput: AddRevisionInput,
  ): Artifact | null {
    return replaceLatestArtifactRevision(this.stateDir, id, rawInput);
  }

  readRevisionInputs(
    artifactId: string,
    revNum: number,
  ): Record<string, unknown> | null {
    return readStoredRevisionInputs(this.stateDir, artifactId, revNum);
  }

  readRevisionTitle(artifact: Artifact, revNum: number): string {
    return readArtifactRevisionTitle(this.stateDir, artifact, revNum);
  }

  readRevision(id: string, revisionNumber?: number): RevisionReadResult | null {
    return readArtifactRevision(this.stateDir, id, revisionNumber);
  }

  updateArtifact(id: string, rawPatch: UpdateArtifactInput): Artifact | null {
    return updateArtifactRecord(this.stateDir, id, rawPatch);
  }

  createCollection(rawInput: CreateCollectionInput): Collection {
    return createCollectionRecord(this.stateDir, rawInput);
  }

  getCollectionContentUpdatedAt(id: string): string | null {
    return getCollectionContentUpdatedAtRecord(this.stateDir, id);
  }

  getCollection(id: string): Collection | null {
    return getCollectionRecord(this.stateDir, id);
  }

  listCollections(): Collection[] {
    return listCollectionRecords(this.stateDir);
  }

  updateCollection(
    id: string,
    rawPatch: UpdateCollectionInput,
  ): Collection | null {
    return updateCollectionRecord(this.stateDir, id, rawPatch);
  }

  readCollectionPluginState(collectionId: string, pluginId: string): unknown;
  readCollectionPluginState<T>(
    collectionId: string,
    pluginId: string,
    parse: (raw: unknown) => T,
  ): T | null;
  readCollectionPluginState<T>(
    collectionId: string,
    pluginId: string,
    parse?: (raw: unknown) => T,
  ): unknown {
    const raw = readCollectionPluginStateRecord(
      this.stateDir,
      collectionId,
      pluginId,
    );
    if (raw === null) return null;
    return parse ? parse(raw) : raw;
  }

  writeCollectionPluginState<T>(
    collectionId: string,
    pluginId: string,
    state: T,
  ): T {
    return writeCollectionPluginStateRecord({
      stateDir: this.stateDir,
      collectionId,
      pluginId,
      state,
    });
  }

  listCollectionIdsWithPluginState(pluginId: string): string[] {
    return listCollectionIdsWithPluginStateRecord(this.stateDir, pluginId);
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
    const target = this.getArtifact(targetId) ?? this.getCollection(targetId);
    if (!target) return null;
    return deriveLiveness({
      archived: target.archived,
      lease: target.lease,
      upstreamReachable: options?.upstreamReachable,
      nowMs: options?.nowMs,
    });
  }

  listThreads(targetId: string): Thread[] {
    return listThreadRecords(this.stateDir, targetId);
  }

  listAllThreads(): Thread[] {
    return listAllThreadRecords(this.stateDir);
  }

  getThread(targetId: string, threadId: string): Thread | null {
    return getThreadRecord(this.stateDir, targetId, threadId);
  }

  createThread(targetId: string, rawInput: CreateThreadInput): Thread {
    return createThreadRecord(this.stateDir, targetId, rawInput);
  }

  addThreadMessage(
    targetId: string,
    threadId: string,
    rawInput: AddThreadMessageInput,
  ): Thread | null {
    return addThreadMessageRecord({
      stateDir: this.stateDir,
      targetId,
      threadId,
      rawInput,
    });
  }

  toggleReaction(
    targetId: string,
    threadId: string,
    input: { messageId: string; emoji: string },
  ): Thread | null {
    return toggleThreadReactionRecord({
      stateDir: this.stateDir,
      targetId,
      threadId,
      input,
    });
  }

  updateThreadState(
    targetId: string,
    threadId: string,
    state: ThreadState,
  ): Thread | null {
    return updateThreadStateRecord({
      stateDir: this.stateDir,
      targetId,
      threadId,
      state,
    });
  }

  deleteThread(targetId: string, threadId: string): boolean {
    return deleteThreadRecord(this.stateDir, targetId, threadId);
  }

  listFeedback(targetId: string): FeedbackBatch[] {
    return listFeedbackRecords(this.stateDir, targetId);
  }

  getFeedback(targetId: string, batchId: string): FeedbackBatch | null {
    return getFeedbackRecord(this.stateDir, targetId, batchId);
  }

  createFeedback(
    targetId: string,
    rawInput: CreateFeedbackInput,
  ): FeedbackBatch {
    return createFeedbackRecord(this.stateDir, targetId, rawInput);
  }

  replyFeedback(
    targetId: string,
    batchId: string,
    rawInput: ReplyFeedbackInput,
  ): FeedbackBatch | null {
    return replyFeedbackRecord({
      stateDir: this.stateDir,
      targetId,
      batchId,
      rawInput,
    });
  }

  getFeedbackReplyMeta(
    targetId: string,
    batchId: string,
  ): FeedbackReplyMeta | null {
    return getFeedbackReplyMetaRecord(this.stateDir, targetId, batchId);
  }

  saveAttachment(targetId: string, attachment: Attachment): Attachment {
    return saveAttachmentRecord(this.stateDir, targetId, attachment);
  }

  getAttachment(targetId: string, attachmentId: string): Attachment | null {
    return getAttachmentRecord(this.stateDir, targetId, attachmentId);
  }

  listAttachments(targetId: string): Attachment[] {
    return listAttachmentRecords(this.stateDir, targetId);
  }

  saveNotification(item: NotificationItem): NotificationItem {
    return saveNotificationRecord(this.stateDir, item);
  }

  listNotifications(): NotificationItem[] {
    return listNotificationRecords(this.stateDir);
  }

  markNotificationRead(id: string): NotificationItem | null {
    return markNotificationReadRecord(this.stateDir, id);
  }

  buildArtifactSearchDocument(
    artifact: Artifact,
    nowMs?: number,
    plainPageMap?: ReadonlyMap<
      string,
      { readonly id: string; readonly pageId: string }
    >,
  ): SearchDocument {
    return buildArtifactSearchDoc({
      artifact,
      rev: this.readRevision(artifact.id, artifact.currentRevision),
      nowMs,
      plainPageMap:
        plainPageMap ?? buildPlainCollectionPageMap(this.listCollections()),
    });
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
    return collectStoreSearchDocuments({
      artifacts: this.listArtifacts(),
      collections: this.listCollections(),
      threads: this.listAllThreads(),
      store: this,
      readLatestRevision: (artifact) =>
        this.readRevision(artifact.id, artifact.currentRevision),
      nowMs: options?.nowMs,
    });
  }
}
