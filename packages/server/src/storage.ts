import { randomUUID } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import path from "node:path";
import {
  ArtifactSchema,
  AttachmentSchema,
  FeedbackBatchSchema,
  NotificationItemSchema,
  transitionThread,
} from "@ryansaxe/pair-protocol";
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
import { deriveTargetLiveness } from "./archive-targets.ts";
import {
  assertSafeId,
  isSafeId,
  listDirNames,
  readJsonIfExists,
  readTextIfExists,
  writeFileAtomic,
  writeJsonAtomic,
} from "./fs-utils.ts";
import type { JsonFileCache } from "./fs-utils.ts";
import * as S from "./storage-schemas.ts";
import { ensureTargetItemSeqs } from "./target-state.ts";
import {
  buildArtifactSearchDoc,
  buildCollectionSearchDoc,
  buildPlainCollectionPageMap,
  collectPluginPageArtifactIds,
  collectStoreSearchDocuments,
} from "./thread-meta.ts";

export { extractIndexableText } from "./text-extract.ts";
export { CreateFeedbackInputSchema } from "./storage-schemas.ts";
export type { RevisionReadResult } from "./storage-schemas.ts";

const nowIso = (): string => new Date().toISOString();
const generateId = (prefix: string): string =>
  `${prefix}-${randomUUID().slice(0, 12)}`;
const isPlainRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const byDesc = (a: string, b: string): number => b.localeCompare(a);
const byAsc = (a: string, b: string): number => a.localeCompare(b);

export class PairStore {
  readonly stateDir: string;
  private readonly caches = S.createStoreCaches();
  private readonly paths: ReturnType<typeof S.createStorePaths>;

  constructor(stateDir: string) {
    this.stateDir = path.resolve(stateDir);
    this.paths = S.createStorePaths(this.stateDir);
  }

  private listDirMeta<T extends { readonly updatedAt: string }>(
    cache: JsonFileCache<T>,
    subDir: string,
  ): T[] {
    const root = path.join(this.stateDir, subDir);
    return cache
      .readRecords(root, (id) => path.join(root, id, "meta.json"))
      .toSorted((a, b) => byDesc(a.updatedAt, b.updatedAt));
  }

  private listJsonDir<T extends { readonly createdAt: string }>(
    cache: JsonFileCache<T>,
    dir: string,
    opts?: {
      readonly suffix?: string;
      readonly exclude?: string;
      readonly desc?: boolean;
    },
  ): T[] {
    const suffix = opts?.suffix ?? ".json";
    const cmp = opts?.desc ? byDesc : byAsc;
    return cache
      .readRecords(dir, (n) =>
        n.endsWith(suffix) && (!opts?.exclude || !n.endsWith(opts.exclude))
          ? path.join(dir, n)
          : null,
      )
      .toSorted((a, b) => cmp(a.createdAt, b.createdAt));
  }

  private writeRevisionFiles(opts: {
    readonly artifactId: string;
    readonly revNum: number;
    readonly title: string;
    readonly content: string;
    readonly data?: unknown;
  }): { contentPath: string; dataPath?: string } {
    const contentPath = path.join("revisions", `${opts.revNum}.content`);
    writeFileAtomic(
      this.paths.artifact(opts.artifactId, contentPath),
      opts.content,
    );
    const metaPath = this.paths.artifact(
      opts.artifactId,
      "revisions",
      `${opts.revNum}.meta.json`,
    );
    writeJsonAtomic(metaPath, { title: opts.title });
    this.caches.revisionTitle.set(metaPath, opts.title);
    if (opts.data === undefined) return { contentPath };
    const dataPath = path.join("revisions", `${opts.revNum}.data.json`);
    writeJsonAtomic(this.paths.artifact(opts.artifactId, dataPath), opts.data);
    return { contentPath, dataPath };
  }

  private readOverlayInputs(targetId: string): Record<string, unknown> {
    const raw = readJsonIfExists(this.paths.target(targetId, "overlay.json"));
    const inputs = isPlainRecord(raw) ? Reflect.get(raw, "inputs") : null;
    return isPlainRecord(inputs) ? { ...inputs } : {};
  }

  private snapshotCurrentInputs(artifactId: string, revNum: number): void {
    if (this.readRevisionInputs(artifactId, revNum) !== null) return;
    const owner = this.listCollections().find((c) =>
      c.pages.some((p) => p.artifactId === artifactId),
    );
    writeJsonAtomic(
      this.paths.artifact(artifactId, "revisions", `${revNum}.inputs.json`),
      {
        ...(owner ? this.readOverlayInputs(owner.id) : {}),
        ...this.readOverlayInputs(artifactId),
      },
    );
  }

  private writeArtifactMeta(id: string, record: Artifact): Artifact {
    return this.caches.artifact.write(
      this.paths.artifact(id, "meta.json"),
      record,
    );
  }

  private persistArtifactRevision(opts: {
    readonly existing: Artifact;
    readonly rawInput: S.AddRevisionInput;
    readonly revNum: number;
    readonly createdAt: string;
    readonly replace?: {
      readonly idx: number;
      readonly prev: Artifact["revisions"][number];
    };
    readonly ts: string;
  }): Artifact {
    const { existing, revNum, replace, ts } = opts;
    const input = S.AddRevisionInputSchema.parse(opts.rawInput);
    const files = this.writeRevisionFiles({
      artifactId: existing.id,
      revNum,
      title: input.title ?? existing.title,
      content: input.content,
      data: input.data,
    });
    if (replace?.prev.dataPath && input.data === undefined) {
      rmSync(this.paths.artifact(existing.id, replace.prev.dataPath), {
        force: true,
      });
    }
    return this.writeArtifactMeta(
      existing.id,
      S.applyArtifactRevision({
        existing,
        input,
        revNum,
        files,
        createdAt: opts.createdAt,
        summary: input.summary ?? replace?.prev.summary,
        round: input.round ?? replace?.prev.round,
        replaceIdx: replace?.idx,
        ts,
      }),
    );
  }

  createArtifact(rawInput: S.CreateArtifactInput): Artifact {
    const input = S.CreateArtifactInputSchema.parse(rawInput);
    const id = assertSafeId(input.id ?? generateId("art"), "artifactId");
    const ts = nowIso();
    const files = this.writeRevisionFiles({
      artifactId: id,
      revNum: 1,
      title: input.title,
      content: input.content,
      data: input.data,
    });
    return this.writeArtifactMeta(
      id,
      S.buildNewArtifactRecord({ id, input, files, ts }),
    );
  }

  getArtifact(id: string): Artifact | null {
    return this.caches.artifact.read(this.paths.artifact(id, "meta.json"));
  }

  listArtifacts(): Artifact[] {
    return this.listDirMeta(this.caches.artifact, "artifacts");
  }

  addRevision(id: string, rawInput: S.AddRevisionInput): Artifact | null {
    const existing = this.getArtifact(id);
    if (!existing) return null;
    this.snapshotCurrentInputs(existing.id, existing.currentRevision);
    const ts = nowIso();
    return this.persistArtifactRevision({
      existing,
      rawInput,
      revNum: existing.currentRevision + 1,
      createdAt: ts,
      ts,
    });
  }

  replaceLatestRevision(
    id: string,
    rawInput: S.AddRevisionInput,
  ): Artifact | null {
    const existing = this.getArtifact(id);
    if (!existing) return null;
    const idx = S.findLatestRevisionIndex(existing);
    const prev = existing.revisions[idx];
    if (!prev) return null;
    return this.persistArtifactRevision({
      existing,
      rawInput,
      revNum: prev.number,
      createdAt: prev.createdAt,
      replace: { idx, prev },
      ts: nowIso(),
    });
  }

  readRevisionInputs(artifactId: string, revNum: number) {
    const raw = readJsonIfExists(
      this.paths.artifact(artifactId, "revisions", `${revNum}.inputs.json`),
    );
    return isPlainRecord(raw) ? { ...raw } : null;
  }

  readRevisionTitle(artifact: Artifact, revNum: number): string {
    return (
      this.caches.revisionTitle.read(
        this.paths.artifact(artifact.id, "revisions", `${revNum}.meta.json`),
      ) ?? artifact.title
    );
  }

  readRevision(
    id: string,
    revisionNumber?: number,
  ): S.RevisionReadResult | null {
    const artifact = this.getArtifact(id);
    const revision = artifact?.revisions.find(
      (r) => r.number === (revisionNumber ?? artifact.currentRevision),
    );
    if (!artifact || !revision) return null;
    const content = readTextIfExists(
      this.paths.artifact(artifact.id, revision.contentPath),
    );
    if (content === null) return null;
    const rawData = revision.dataPath
      ? readJsonIfExists(this.paths.artifact(artifact.id, revision.dataPath))
      : null;
    return {
      artifact,
      revision,
      title: this.readRevisionTitle(artifact, revision.number),
      content,
      data: revision.dataPath ? rawData : undefined,
      hasData: revision.dataPath !== undefined && rawData !== null,
    };
  }

  updateArtifact(id: string, rawPatch: S.UpdateArtifactInput): Artifact | null {
    const existing = this.getArtifact(id);
    if (!existing) return null;
    return this.writeArtifactMeta(
      existing.id,
      S.applyArtifactPatch(
        existing,
        S.UpdateArtifactInputSchema.parse(rawPatch),
        nowIso(),
      ),
    );
  }

  updateArtifactData(id: string, data: unknown): Artifact | null {
    const existing = this.getArtifact(id);
    if (!existing) return null;
    if (existing.kind === "url") {
      throw new Error(
        `Cannot update data for URL proxy artifact "${existing.id}".`,
      );
    }
    const idx = S.findLatestRevisionIndex(existing);
    const latest = existing.revisions[idx];
    if (!latest) return null;
    const dataPath =
      latest.dataPath ?? path.join("revisions", `${latest.number}.data.json`);
    writeJsonAtomic(this.paths.artifact(existing.id, dataPath), data);
    const revisions = latest.dataPath
      ? existing.revisions
      : existing.revisions.map((r, i) =>
          i === idx ? Object.assign({}, r, { dataPath }) : r,
        );
    return this.writeArtifactMeta(
      existing.id,
      ArtifactSchema.parse({ ...existing, revisions, updatedAt: nowIso() }),
    );
  }

  private setCollectionContentMeta(id: string, ts: string): void {
    const p = this.paths.collection(id, "content-meta.json");
    writeJsonAtomic(p, { contentUpdatedAt: ts });
    this.caches.collectionContentMeta.set(p, ts);
  }

  createCollection(rawInput: S.CreateCollectionInput): Collection {
    const input = S.CreateCollectionInputSchema.parse(rawInput);
    const id = assertSafeId(input.id ?? generateId("col"), "collectionId");
    const ts = nowIso();
    const col = this.caches.collection.write(
      this.paths.collection(id, "meta.json"),
      S.buildNewCollectionRecord({ id, input, ts }),
    );
    this.setCollectionContentMeta(id, ts);
    return col;
  }

  getCollection(id: string): Collection | null {
    return this.caches.collection.read(this.paths.collection(id, "meta.json"));
  }

  getCollectionContentUpdatedAt(id: string): string | null {
    return (
      this.caches.collectionContentMeta.read(
        this.paths.collection(id, "content-meta.json"),
      ) ??
      this.getCollection(id)?.updatedAt ??
      null
    );
  }

  listCollections(): Collection[] {
    return this.listDirMeta(this.caches.collection, "collections");
  }

  updateCollection(
    id: string,
    rawPatch: S.UpdateCollectionInput,
  ): Collection | null {
    const existing = this.getCollection(id);
    if (!existing) return null;
    const patch = S.UpdateCollectionInputSchema.parse(rawPatch);
    const ts = nowIso();
    const updated = this.caches.collection.write(
      this.paths.collection(existing.id, "meta.json"),
      S.mergeCollectionUpdate(existing, patch, ts),
    );
    if (
      !patch.preserveContentUpdatedAt &&
      S.hasCollectionContentChange(patch)
    ) {
      this.setCollectionContentMeta(existing.id, ts);
    }
    return updated;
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
    const raw = this.caches.pluginState.read(
      this.paths.pluginState(collectionId, pluginId),
    );
    if (raw === null) return null;
    return parse ? parse(raw) : raw;
  }

  writeCollectionPluginState<T>(
    collectionId: string,
    pluginId: string,
    state: T,
  ): T {
    this.caches.pluginState.write(
      this.paths.pluginState(collectionId, pluginId),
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

  heartbeatLease(
    targetId: string,
    rawInput: S.LeaseHeartbeatInput,
  ): S.LeaseResult | null {
    const lease = S.buildLeaseFromHeartbeat(
      S.LeaseHeartbeatInputSchema.parse(rawInput),
    );
    const art = this.updateArtifact(targetId, { lease });
    const updated = art ?? this.updateCollection(targetId, { lease });
    if (!updated) return null;
    return {
      targetId,
      targetKind: art ? "artifact" : "collection",
      lease,
      liveness: deriveTargetLiveness(this, updated),
    };
  }

  getTargetLiveness(
    targetId: string,
    options?: { upstreamReachable?: boolean; nowMs?: number },
  ): LivenessState | null {
    const target = this.getArtifact(targetId) ?? this.getCollection(targetId);
    return target ? deriveTargetLiveness(this, target, options) : null;
  }

  listThreads(targetId: string): Thread[] {
    return this.listJsonDir(
      this.caches.thread,
      this.paths.target(targetId, "threads"),
    );
  }

  listAllThreads(): Thread[] {
    const threads: Thread[] = [];
    for (const id of listDirNames(path.join(this.stateDir, "targets"))) {
      if (isSafeId(id)) threads.push(...this.listThreads(id));
    }
    return threads.toSorted((a, b) => byDesc(a.updatedAt, b.updatedAt));
  }

  getThread(targetId: string, threadId: string): Thread | null {
    return this.caches.thread.read(this.paths.thread(targetId, threadId));
  }

  createThread(targetId: string, rawInput: S.CreateThreadInput): Thread {
    const safeTarget = assertSafeId(targetId, "targetId");
    const input = S.CreateThreadInputSchema.parse(rawInput);
    const id = assertSafeId(input.id ?? generateId("thr"), "threadId");
    const thread = this.caches.thread.write(
      this.paths.thread(safeTarget, id),
      S.buildNewThreadRecord({ id, targetId: safeTarget, input, ts: nowIso() }),
    );
    ensureTargetItemSeqs(
      this.stateDir,
      safeTarget,
      this.listThreads(safeTarget),
    );
    return thread;
  }

  private mutateThread(
    targetId: string,
    threadId: string,
    mutate: (existing: Thread, ts: string) => Thread | null,
  ): Thread | null {
    const existing = this.getThread(targetId, threadId);
    if (!existing) return null;
    const next = mutate(existing, nowIso());
    return next
      ? this.caches.thread.write(this.paths.thread(targetId, threadId), next)
      : null;
  }

  addThreadMessage(
    targetId: string,
    threadId: string,
    rawInput: S.AddThreadMessageInput,
  ): Thread | null {
    return this.mutateThread(targetId, threadId, (existing, ts) => {
      const input = S.AddThreadMessageInputSchema.parse(rawInput);
      return transitionThread(existing, {
        type: "append_message",
        message: S.buildThreadMessage(input, ts),
        ...(input.state ? { state: input.state } : {}),
        now: ts,
      });
    });
  }

  toggleReaction(
    targetId: string,
    threadId: string,
    input: { messageId: string; emoji: string },
  ): Thread | null {
    return this.mutateThread(targetId, threadId, (existing, now) =>
      existing.messages.some((m) => m.id === input.messageId)
        ? transitionThread(existing, {
            type: "toggle_reaction",
            messageId: input.messageId,
            emoji: input.emoji,
            now,
          })
        : null,
    );
  }

  updateThreadState(
    targetId: string,
    threadId: string,
    state: ThreadState,
  ): Thread | null {
    return this.mutateThread(targetId, threadId, (existing, now) =>
      transitionThread(existing, { type: "set_state", state, now }),
    );
  }

  deleteThread(targetId: string, threadId: string): boolean {
    const p = this.paths.thread(targetId, threadId);
    if (this.caches.thread.read(p) === null) return false;
    rmSync(p, { force: true });
    this.caches.thread.invalidate(p);
    return true;
  }

  listFeedback(targetId: string): FeedbackBatch[] {
    return this.listJsonDir(
      this.caches.feedback,
      this.paths.target(targetId, "feedback"),
      { exclude: ".reply.json" },
    );
  }

  getFeedback(targetId: string, batchId: string): FeedbackBatch | null {
    return this.caches.feedback.read(this.paths.feedback(targetId, batchId));
  }

  createFeedback(
    targetId: string,
    rawInput: S.CreateFeedbackInput,
  ): FeedbackBatch {
    const safeTarget = assertSafeId(targetId, "targetId");
    const input = S.CreateFeedbackInputSchema.parse(rawInput);
    const id = assertSafeId(input.id ?? generateId("fb"), "batchId");
    return this.caches.feedback.write(
      this.paths.feedback(safeTarget, id),
      S.buildNewFeedbackRecord({
        id,
        targetId: safeTarget,
        input,
        ts: nowIso(),
      }),
    );
  }

  replyFeedback(
    targetId: string,
    batchId: string,
    rawInput: S.ReplyFeedbackInput,
  ): FeedbackBatch | null {
    const existing = this.getFeedback(targetId, batchId);
    if (!existing) return null;
    const input = S.ReplyFeedbackInputSchema.parse(rawInput);
    const repliedAt = input.repliedAt ?? nowIso();
    const updated = this.caches.feedback.write(
      this.paths.feedback(targetId, batchId),
      FeedbackBatchSchema.parse({
        ...existing,
        outcome: input.outcome,
        repliedAt,
      }),
    );
    const summary = input.summary ?? input.text;
    this.caches.feedbackReplyMeta.write(
      this.paths.feedback(targetId, batchId, ".reply.json"),
      {
        outcome: input.outcome,
        repliedAt,
        ...(input.text === undefined ? {} : { text: input.text }),
        ...(summary === undefined ? {} : { summary }),
      },
    );
    return updated;
  }

  getFeedbackReplyMeta(
    targetId: string,
    batchId: string,
  ): S.FeedbackReplyMeta | null {
    return this.caches.feedbackReplyMeta.read(
      this.paths.feedback(targetId, batchId, ".reply.json"),
    );
  }

  saveAttachment(targetId: string, attachment: Attachment): Attachment {
    const v = AttachmentSchema.parse(attachment);
    return this.caches.attachment.write(
      this.paths.uploadMeta(targetId, v.id),
      v,
    );
  }

  getAttachment(targetId: string, attachmentId: string): Attachment | null {
    return this.caches.attachment.read(
      this.paths.uploadMeta(targetId, attachmentId),
    );
  }

  listAttachments(targetId: string): Attachment[] {
    return this.listJsonDir(
      this.caches.attachment,
      path.join(this.stateDir, "uploads", assertSafeId(targetId, "targetId")),
      { suffix: ".meta.json" },
    );
  }

  saveNotification(item: NotificationItem): NotificationItem {
    const v = NotificationItemSchema.parse(item);
    return this.caches.notification.write(this.paths.notification(v.id), v);
  }

  listNotifications(): NotificationItem[] {
    return this.listJsonDir(
      this.caches.notification,
      path.join(this.stateDir, "notifications"),
      { desc: true },
    );
  }

  markNotificationRead(id: string): NotificationItem | null {
    if (!isSafeId(id)) return null;
    const p = this.paths.notification(id);
    const existing = this.caches.notification.read(p);
    if (!existing) return null;
    return this.caches.notification.write(
      p,
      NotificationItemSchema.parse({ ...existing, unread: false }),
    );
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
      readLatestRevision: (a) => this.readRevision(a.id, a.currentRevision),
      nowMs: options?.nowMs,
    });
  }
}
