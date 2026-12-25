import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { CollectionSchema } from "@ryansaxe/pair-protocol";
import type { Collection } from "@ryansaxe/pair-protocol";
import {
  assertSafeId,
  listDirNames,
  readJsonIfExists,
  writeJsonAtomic,
} from "./fs-utils.ts";
import {
  CollectionContentMetaSchema,
  CreateCollectionInputSchema,
  UpdateCollectionInputSchema,
  hasCollectionContentChange,
  mergeCollectionUpdate,
} from "./storage-schemas.ts";
import type {
  CreateCollectionInput,
  UpdateCollectionInput,
} from "./storage-schemas.ts";

function collectionMetaPath(stateDir: string, id: string): string {
  return path.join(
    stateDir,
    "collections",
    assertSafeId(id, "collectionId"),
    "meta.json",
  );
}

function collectionContentMetaPath(stateDir: string, id: string): string {
  return path.join(
    stateDir,
    "collections",
    assertSafeId(id, "collectionId"),
    "content-meta.json",
  );
}

function collectionPluginStatePath(
  stateDir: string,
  collectionId: string,
  pluginId: string,
): string {
  return path.join(
    stateDir,
    "collections",
    assertSafeId(collectionId, "collectionId"),
    `plugin-${assertSafeId(pluginId, "pluginId")}.json`,
  );
}

export function createCollectionRecord(
  stateDir: string,
  rawInput: CreateCollectionInput,
): Collection {
  const input = CreateCollectionInputSchema.parse(rawInput);
  const id = assertSafeId(
    input.id ?? `col-${randomUUID().slice(0, 12)}`,
    "collectionId",
  );
  const timestamp = new Date().toISOString();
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
  writeJsonAtomic(collectionMetaPath(stateDir, id), collection);
  writeJsonAtomic(collectionContentMetaPath(stateDir, id), {
    contentUpdatedAt: timestamp,
  });
  return collection;
}

export function getCollectionRecord(
  stateDir: string,
  id: string,
): Collection | null {
  const raw = readJsonIfExists(collectionMetaPath(stateDir, id));
  return raw === null ? null : CollectionSchema.parse(raw);
}

export function getCollectionContentUpdatedAtRecord(
  stateDir: string,
  id: string,
): string | null {
  const raw = readJsonIfExists(collectionContentMetaPath(stateDir, id));
  if (raw !== null) {
    const parsed = CollectionContentMetaSchema.safeParse(raw);
    if (parsed.success) return parsed.data.contentUpdatedAt;
  }
  return getCollectionRecord(stateDir, id)?.updatedAt ?? null;
}

export function listCollectionRecords(stateDir: string): Collection[] {
  const root = path.join(stateDir, "collections");
  const items: Collection[] = [];
  for (const id of listDirNames(root)) {
    const raw = readJsonIfExists(path.join(root, id, "meta.json"));
    if (raw !== null) items.push(CollectionSchema.parse(raw));
  }
  return items.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function updateCollectionRecord(
  stateDir: string,
  id: string,
  rawPatch: UpdateCollectionInput,
): Collection | null {
  const existing = getCollectionRecord(stateDir, id);
  if (!existing) return null;
  const patch = UpdateCollectionInputSchema.parse(rawPatch);
  const timestamp = new Date().toISOString();
  const updated = mergeCollectionUpdate(existing, patch, timestamp);
  writeJsonAtomic(collectionMetaPath(stateDir, existing.id), updated);
  if (!patch.preserveContentUpdatedAt && hasCollectionContentChange(patch)) {
    writeJsonAtomic(collectionContentMetaPath(stateDir, existing.id), {
      contentUpdatedAt: timestamp,
    });
  }
  return updated;
}

export function readCollectionPluginStateRecord(
  stateDir: string,
  collectionId: string,
  pluginId: string,
): unknown {
  return readJsonIfExists(
    collectionPluginStatePath(stateDir, collectionId, pluginId),
  );
}

export function writeCollectionPluginStateRecord<T>(options: {
  readonly stateDir: string;
  readonly collectionId: string;
  readonly pluginId: string;
  readonly state: T;
}): T {
  writeJsonAtomic(
    collectionPluginStatePath(
      options.stateDir,
      options.collectionId,
      options.pluginId,
    ),
    options.state,
  );
  return options.state;
}

export function listCollectionIdsWithPluginStateRecord(
  stateDir: string,
  pluginId: string,
): string[] {
  const safePlugin = assertSafeId(pluginId, "pluginId");
  const root = path.join(stateDir, "collections");
  const fileName = `plugin-${safePlugin}.json`;
  return listDirNames(root).filter((id) =>
    existsSync(path.join(root, id, fileName)),
  );
}
