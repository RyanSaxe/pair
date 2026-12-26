import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import path from "node:path";
import { ArtifactSchema } from "@ryansaxe/pair-protocol";
import type {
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
import { deriveTargetLiveness } from "./archive-targets.ts";
import {
  JsonFileCache,
  assertSafeId,
  listDirNames,
  readJsonIfExists,
  readTextIfExists,
  writeFileAtomic,
  writeJsonAtomic,
} from "./fs-utils.ts";
import { StoreRecordOps } from "./storage-records.ts";
import {
  AddRevisionInputSchema,
  CreateArtifactInputSchema,
  LeaseHeartbeatInputSchema,
  RevisionMetaSidecarSchema,
  UpdateArtifactInputSchema,
  buildLeaseFromHeartbeat,
  buildReplacedRevisionEntry,
  findLatestRevisionIndex,
  isLeaseOnlyArtifactPatch,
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
} from "./thread-meta.ts";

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

function nowIso(): string {
  return new Date().toISOString();
}

export class PairStore {
  readonly stateDir: string;
  private readonly records: StoreRecordOps;
  private readonly artifactCache = new JsonFileCache<Artifact>((raw) =>
    ArtifactSchema.parse(raw),
  );
  private readonly revisionTitleCache = new JsonFileCache<string | null>(
    (raw) => {
      const parsed = RevisionMetaSidecarSchema.safeParse(raw);
      return parsed.success ? parsed.data.title : null;
    },
  );

  constructor(stateDir: string) {
    this.stateDir = path.resolve(stateDir);
    this.records = new StoreRecordOps(this.stateDir);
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

  private revisionMetaPath(artifactId: string, revNum: number): string {
    return path.join(
      this.artifactDir(artifactId),
      "revisions",
      `${revNum}.meta.json`,
    );
  }

  private writeRevisionFiles(options: {
    readonly artifactId: string;
    readonly revNum: number;
    readonly title: string;
    readonly content: string;
    readonly data?: unknown;
  }): { contentPath: string; dataPath?: string } {
    const dir = this.artifactDir(options.artifactId);
    const revRelContent = path.join("revisions", `${options.revNum}.content`);
    writeFileAtomic(path.join(dir, revRelContent), options.content);
    const revMetaPath = this.revisionMetaPath(
      options.artifactId,
      options.revNum,
    );
    writeJsonAtomic(revMetaPath, {
      title: options.title,
    });
    this.revisionTitleCache.invalidate(revMetaPath);
    if (options.data === undefined) return { contentPath: revRelContent };
    const revRelData = path.join("revisions", `${options.revNum}.data.json`);
    writeJsonAtomic(path.join(dir, revRelData), options.data);
    return { contentPath: revRelContent, dataPath: revRelData };
  }

  createArtifact(rawInput: CreateArtifactInput): Artifact {
    const input = CreateArtifactInputSchema.parse(rawInput);
    const id = assertSafeId(
      input.id ?? `art-${randomUUID().slice(0, 12)}`,
      "artifactId",
    );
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
      ...(input.scratch ? { scratch: true } : {}),
      ...(input.parentTargetId ? { parentTargetId: input.parentTargetId } : {}),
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
    const metaPath = this.artifactMetaPath(id);
    writeJsonAtomic(metaPath, artifact);
    this.artifactCache.invalidate(metaPath);
    return artifact;
  }

  getArtifact(id: string): Artifact | null {
    return this.artifactCache.read(this.artifactMetaPath(id));
  }

  listArtifacts(): Artifact[] {
    const root = path.join(this.stateDir, "artifacts");
    const items: Artifact[] = [];
    for (const id of listDirNames(root)) {
      const artifact = this.artifactCache.read(
        path.join(root, id, "meta.json"),
      );
      if (artifact !== null) items.push(artifact);
    }
    return items.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  addRevision(id: string, rawInput: AddRevisionInput): Artifact | null {
    const existing = this.getArtifact(id);
    if (!existing) return null;
    this.records.snapshotCurrentInputsForRevision(
      existing.id,
      existing.currentRevision,
      this.listCollections(),
    );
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
    const metaPath = this.artifactMetaPath(existing.id);
    writeJsonAtomic(metaPath, updated);
    this.artifactCache.invalidate(metaPath);
    return updated;
  }

  replaceLatestRevision(
    id: string,
    rawInput: AddRevisionInput,
  ): Artifact | null {
    const existing = this.getArtifact(id);
    if (!existing) return null;
    const idx = findLatestRevisionIndex(existing);
    const latestRev = existing.revisions[idx];
    if (!latestRev) return null;
    const input = AddRevisionInputSchema.parse(rawInput);
    const nextKind = input.kind ?? existing.kind;
    const nextTitle = input.title ?? existing.title;
    const files = this.writeRevisionFiles({
      artifactId: existing.id,
      revNum: latestRev.number,
      title: nextTitle,
      content: input.content,
      data: input.data,
    });
    if (latestRev.dataPath && !files.dataPath) {
      rmSync(path.join(this.artifactDir(existing.id), latestRev.dataPath), {
        force: true,
      });
    }
    const replacedRev = buildReplacedRevisionEntry({
      existing,
      latestRev,
      input,
      files,
    });
    const updated = ArtifactSchema.parse({
      ...existing,
      kind: nextKind,
      title: nextTitle,
      upstreamUrl: input.upstreamUrl ?? existing.upstreamUrl,
      revisions: existing.revisions.map((r, i) =>
        i === idx ? replacedRev : r,
      ),
      updatedAt: nowIso(),
    });
    const metaPath = this.artifactMetaPath(existing.id);
    writeJsonAtomic(metaPath, updated);
    this.artifactCache.invalidate(metaPath);
    return updated;
  }

  readRevisionInputs(
    artifactId: string,
    revNum: number,
  ): Record<string, unknown> | null {
    return this.records.readRevisionInputs(artifactId, revNum);
  }

  readRevisionTitle(artifact: Artifact, revNum: number): string {
    return (
      this.revisionTitleCache.read(
        this.revisionMetaPath(artifact.id, revNum),
      ) ?? artifact.title
    );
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
      ...(patch.scratch === undefined ? {} : { scratch: patch.scratch }),
      ...(patch.parentTargetId === undefined
        ? {}
        : { parentTargetId: patch.parentTargetId }),
      ...(patch.lease === undefined ? {} : { lease: patch.lease }),
      updatedAt: isLeaseOnlyArtifactPatch(patch)
        ? existing.updatedAt
        : nowIso(),
    });
    const metaPath = this.artifactMetaPath(existing.id);
    writeJsonAtomic(metaPath, updated);
    this.artifactCache.invalidate(metaPath);
    return updated;
  }

  updateArtifactData(id: string, data: unknown): Artifact | null {
    const existing = this.getArtifact(id);
    if (!existing) return null;
    if (existing.kind === "url") {
      throw new Error(
        `Cannot update data for URL proxy artifact "${existing.id}".`,
      );
    }
    const idx = findLatestRevisionIndex(existing);
    const latestRev = existing.revisions[idx];
    if (!latestRev) return null;
    const dataPath =
      latestRev.dataPath ??
      path.join("revisions", `${latestRev.number}.data.json`);
    writeJsonAtomic(path.join(this.artifactDir(existing.id), dataPath), data);
    const nextRevisions = latestRev.dataPath
      ? existing.revisions
      : existing.revisions.map((rev, i) =>
          i === idx ? { ...rev, dataPath } : rev,
        );
    const updated = ArtifactSchema.parse({
      ...existing,
      revisions: nextRevisions,
      updatedAt: nowIso(),
    });
    const metaPath = this.artifactMetaPath(existing.id);
    writeJsonAtomic(metaPath, updated);
    this.artifactCache.invalidate(metaPath);
    return updated;
  }

  createCollection(rawInput: CreateCollectionInput): Collection {
    return this.records.createCollection(rawInput);
  }

  getCollectionContentUpdatedAt(id: string): string | null {
    return this.records.getCollectionContentUpdatedAt(id);
  }

  getCollection(id: string): Collection | null {
    return this.records.getCollection(id);
  }

  listCollections(): Collection[] {
    return this.records.listCollections();
  }

  updateCollection(
    id: string,
    rawPatch: UpdateCollectionInput,
  ): Collection | null {
    return this.records.updateCollection(id, rawPatch);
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
    const raw = this.records.readCollectionPluginState(collectionId, pluginId);
    if (raw === null) return null;
    return parse ? parse(raw) : raw;
  }

  writeCollectionPluginState<T>(
    collectionId: string,
    pluginId: string,
    state: T,
  ): T {
    return this.records.writeCollectionPluginState(
      collectionId,
      pluginId,
      state,
    );
  }

  listCollectionIdsWithPluginState(pluginId: string): string[] {
    return this.records.listCollectionIdsWithPluginState(pluginId);
  }

  heartbeatLease(
    targetId: string,
    rawInput: LeaseHeartbeatInput,
  ): LeaseResult | null {
    const input = LeaseHeartbeatInputSchema.parse(rawInput);
    const lease = buildLeaseFromHeartbeat(input);
    const updatedArtifact = this.updateArtifact(targetId, { lease });
    const updated =
      updatedArtifact ?? this.updateCollection(targetId, { lease });
    if (!updated) return null;
    return {
      targetId,
      targetKind: updatedArtifact ? "artifact" : "collection",
      lease,
      liveness: deriveTargetLiveness(this, updated),
    };
  }

  getTargetLiveness(
    targetId: string,
    options?: { upstreamReachable?: boolean; nowMs?: number },
  ): LivenessState | null {
    const target = this.getArtifact(targetId) ?? this.getCollection(targetId);
    if (!target) return null;
    return deriveTargetLiveness(this, target, options);
  }

  listThreads(targetId: string): Thread[] {
    return this.records.listThreads(targetId);
  }

  listAllThreads(): Thread[] {
    return this.records.listAllThreads();
  }

  getThread(targetId: string, threadId: string): Thread | null {
    return this.records.getThread(targetId, threadId);
  }

  createThread(targetId: string, rawInput: CreateThreadInput): Thread {
    return this.records.createThread(targetId, rawInput);
  }

  addThreadMessage(
    targetId: string,
    threadId: string,
    rawInput: AddThreadMessageInput,
  ): Thread | null {
    return this.records.addThreadMessage(targetId, threadId, rawInput);
  }

  toggleReaction(
    targetId: string,
    threadId: string,
    input: { messageId: string; emoji: string },
  ): Thread | null {
    return this.records.toggleReaction(targetId, threadId, input);
  }

  updateThreadState(
    targetId: string,
    threadId: string,
    state: ThreadState,
  ): Thread | null {
    return this.records.updateThreadState(targetId, threadId, state);
  }

  deleteThread(targetId: string, threadId: string): boolean {
    return this.records.deleteThread(targetId, threadId);
  }

  listFeedback(targetId: string): FeedbackBatch[] {
    return this.records.listFeedback(targetId);
  }

  getFeedback(targetId: string, batchId: string): FeedbackBatch | null {
    return this.records.getFeedback(targetId, batchId);
  }

  createFeedback(
    targetId: string,
    rawInput: CreateFeedbackInput,
  ): FeedbackBatch {
    return this.records.createFeedback(targetId, rawInput);
  }

  replyFeedback(
    targetId: string,
    batchId: string,
    rawInput: ReplyFeedbackInput,
  ): FeedbackBatch | null {
    return this.records.replyFeedback(targetId, batchId, rawInput);
  }

  getFeedbackReplyMeta(
    targetId: string,
    batchId: string,
  ): FeedbackReplyMeta | null {
    return this.records.getFeedbackReplyMeta(targetId, batchId);
  }

  saveAttachment(targetId: string, attachment: Attachment): Attachment {
    return this.records.saveAttachment(targetId, attachment);
  }

  getAttachment(targetId: string, attachmentId: string): Attachment | null {
    return this.records.getAttachment(targetId, attachmentId);
  }

  listAttachments(targetId: string): Attachment[] {
    return this.records.listAttachments(targetId);
  }

  saveNotification(item: NotificationItem): NotificationItem {
    return this.records.saveNotification(item);
  }

  listNotifications(): NotificationItem[] {
    return this.records.listNotifications();
  }

  markNotificationRead(id: string): NotificationItem | null {
    return this.records.markNotificationRead(id);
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
