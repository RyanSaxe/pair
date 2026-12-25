import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import path from "node:path";
import { ArtifactSchema } from "@ryansaxe/pair-protocol";
import type { Artifact, Revision } from "@ryansaxe/pair-protocol";
import {
  assertSafeId,
  listDirNames,
  readJsonIfExists,
  readTextIfExists,
  writeFileAtomic,
  writeJsonAtomic,
} from "./fs-utils.ts";
import { snapshotCurrentInputsForRevision } from "./revision-inputs.ts";
import { listCollectionRecords } from "./storage-collections.ts";
import {
  AddRevisionInputSchema,
  CreateArtifactInputSchema,
  RevisionMetaSidecarSchema,
  UpdateArtifactInputSchema,
  buildReplacedRevisionEntry,
  findLatestRevisionIndex,
  isLeaseOnlyArtifactPatch,
} from "./storage-schemas.ts";
import type {
  AddRevisionInput,
  CreateArtifactInput,
  RevisionReadResult,
  UpdateArtifactInput,
} from "./storage-schemas.ts";

function nowIso(): string {
  return new Date().toISOString();
}

function artifactDir(stateDir: string, id: string): string {
  return path.join(stateDir, "artifacts", assertSafeId(id, "artifactId"));
}

function artifactMetaPath(stateDir: string, id: string): string {
  return path.join(artifactDir(stateDir, id), "meta.json");
}

function revisionMetaPath(
  stateDir: string,
  artifactId: string,
  revNum: number,
): string {
  return path.join(
    artifactDir(stateDir, artifactId),
    "revisions",
    `${revNum}.meta.json`,
  );
}

function writeRevisionFiles(options: {
  readonly stateDir: string;
  readonly artifactId: string;
  readonly revNum: number;
  readonly title: string;
  readonly content: string;
  readonly data?: unknown;
}): { contentPath: string; dataPath?: string } {
  const dir = artifactDir(options.stateDir, options.artifactId);
  const revRelContent = path.join("revisions", `${options.revNum}.content`);
  writeFileAtomic(path.join(dir, revRelContent), options.content);
  writeJsonAtomic(
    revisionMetaPath(options.stateDir, options.artifactId, options.revNum),
    { title: options.title },
  );
  if (options.data === undefined) {
    return { contentPath: revRelContent };
  }
  const revRelData = path.join("revisions", `${options.revNum}.data.json`);
  writeJsonAtomic(path.join(dir, revRelData), options.data);
  return { contentPath: revRelContent, dataPath: revRelData };
}

export function createArtifactRecord(
  stateDir: string,
  rawInput: CreateArtifactInput,
): Artifact {
  const input = CreateArtifactInputSchema.parse(rawInput);
  const id = assertSafeId(
    input.id ?? `art-${randomUUID().slice(0, 12)}`,
    "artifactId",
  );
  const timestamp = nowIso();
  const files = writeRevisionFiles({
    stateDir,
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
  writeJsonAtomic(artifactMetaPath(stateDir, id), artifact);
  return artifact;
}

export function getArtifactRecord(
  stateDir: string,
  id: string,
): Artifact | null {
  const raw = readJsonIfExists(artifactMetaPath(stateDir, id));
  return raw === null ? null : ArtifactSchema.parse(raw);
}

export function listArtifactRecords(stateDir: string): Artifact[] {
  const root = path.join(stateDir, "artifacts");
  const items: Artifact[] = [];
  for (const id of listDirNames(root)) {
    const raw = readJsonIfExists(path.join(root, id, "meta.json"));
    if (raw !== null) items.push(ArtifactSchema.parse(raw));
  }
  return items.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function addArtifactRevision(
  stateDir: string,
  id: string,
  rawInput: AddRevisionInput,
): Artifact | null {
  const existing = getArtifactRecord(stateDir, id);
  if (!existing) return null;
  snapshotCurrentInputsForRevision({
    stateDir,
    artifactId: existing.id,
    revNum: existing.currentRevision,
    collections: listCollectionRecords(stateDir),
  });
  const input = AddRevisionInputSchema.parse(rawInput);
  const nextNum = existing.currentRevision + 1;
  const nextKind = input.kind ?? existing.kind;
  const nextTitle = input.title ?? existing.title;
  const timestamp = nowIso();
  const files = writeRevisionFiles({
    stateDir,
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
  writeJsonAtomic(artifactMetaPath(stateDir, existing.id), updated);
  return updated;
}

export function replaceLatestArtifactRevision(
  stateDir: string,
  id: string,
  rawInput: AddRevisionInput,
): Artifact | null {
  const existing = getArtifactRecord(stateDir, id);
  if (!existing) return null;
  const idx = findLatestRevisionIndex(existing);
  const latestRev = existing.revisions[idx];
  if (!latestRev) return null;
  const input = AddRevisionInputSchema.parse(rawInput);
  const nextKind = input.kind ?? existing.kind;
  const nextTitle = input.title ?? existing.title;
  const files = writeRevisionFiles({
    stateDir,
    artifactId: existing.id,
    revNum: latestRev.number,
    title: nextTitle,
    content: input.content,
    data: input.data,
  });
  if (latestRev.dataPath && !files.dataPath) {
    rmSync(path.join(artifactDir(stateDir, existing.id), latestRev.dataPath), {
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
    revisions: existing.revisions.map((r, i) => (i === idx ? replacedRev : r)),
    updatedAt: nowIso(),
  });
  writeJsonAtomic(artifactMetaPath(stateDir, existing.id), updated);
  return updated;
}

export function readArtifactRevisionTitle(
  stateDir: string,
  artifact: Artifact,
  revNum: number,
): string {
  const rawMeta = readJsonIfExists(
    revisionMetaPath(stateDir, artifact.id, revNum),
  );
  if (rawMeta !== null) {
    const parsed = RevisionMetaSidecarSchema.safeParse(rawMeta);
    if (parsed.success) return parsed.data.title;
  }
  return artifact.title;
}

export function readArtifactRevision(
  stateDir: string,
  id: string,
  revisionNumber?: number,
): RevisionReadResult | null {
  const artifact = getArtifactRecord(stateDir, id);
  if (!artifact) return null;
  const targetNum = revisionNumber ?? artifact.currentRevision;
  const revision = artifact.revisions.find((r) => r.number === targetNum);
  if (!revision) return null;
  const dir = artifactDir(stateDir, artifact.id);
  const content = readTextIfExists(path.join(dir, revision.contentPath));
  if (content === null) return null;
  const title = readArtifactRevisionTitle(stateDir, artifact, revision.number);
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

export function updateArtifactRecord(
  stateDir: string,
  id: string,
  rawPatch: UpdateArtifactInput,
): Artifact | null {
  const existing = getArtifactRecord(stateDir, id);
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
    updatedAt: isLeaseOnlyArtifactPatch(patch) ? existing.updatedAt : nowIso(),
  });
  writeJsonAtomic(artifactMetaPath(stateDir, existing.id), updated);
  return updated;
}
