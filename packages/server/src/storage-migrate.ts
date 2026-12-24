import { existsSync } from "node:fs";
import path from "node:path";
import {
  AnchorSchema,
  AssetMetaSchema,
  type FeedbackBatch,
  InputDescriptorSchema,
  LiveRunSchema,
  type OverlayAnchor,
  OverlayNoteSchema,
  type OverlaySidecar,
  OverlaySidecarSchema,
  StatusLineSchema,
  SubmissionExtraSchema,
  type Thread,
  ThreadExtraSchema,
  type ThreadMessage,
  ThreadMessageSchema,
  ThreadSchema,
} from "@ryansaxe/pair-protocol";
import type { z } from "zod";
import {
  assertSafeId,
  isSafeId,
  readJsonIfExists,
  writeJsonAtomic,
} from "./fs-utils.ts";
import { normalizeAnchorRoute } from "./thread-meta.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pickString(
  raw: Record<string, unknown>,
  primary: string,
  fallback: string,
): string | undefined {
  if (typeof raw[primary] === "string") return raw[primary];
  if (typeof raw[fallback] === "string") return raw[fallback];
  return undefined;
}

function intOrFallback(value: unknown, fallback: number, min: number): number {
  return typeof value === "number" && Number.isInteger(value) && value >= min
    ? value
    : fallback;
}

export function normalizeOverlayAnchor(anchor: OverlayAnchor): OverlayAnchor {
  const normalizedRoute = normalizeAnchorRoute(anchor.route);
  if (normalizedRoute === anchor.route) return anchor;
  if (normalizedRoute === undefined) {
    const { route: _dropped, ...rest } = anchor;
    return rest;
  }
  return { ...anchor, route: normalizedRoute };
}

function upgradeLegacyAttachment(raw: unknown): unknown {
  if (!isRecord(raw)) return raw;
  const fileName = pickString(raw, "fileName", "name");
  const filePath = pickString(raw, "filePath", "path");
  return {
    ...raw,
    ...(fileName ? { fileName } : {}),
    ...(filePath ? { filePath } : {}),
    width: typeof raw.width === "number" ? raw.width : 0,
    height: typeof raw.height === "number" ? raw.height : 0,
  };
}

function upgradeLegacyNote(raw: unknown): unknown {
  if (!isRecord(raw)) return raw;
  const createdAt =
    typeof raw.createdAt === "string"
      ? raw.createdAt
      : new Date().toISOString();
  return {
    ...raw,
    text: typeof raw.text === "string" ? raw.text : "",
    draft: typeof raw.draft === "boolean" ? raw.draft : false,
    attachments: Array.isArray(raw.attachments)
      ? raw.attachments.map(upgradeLegacyAttachment)
      : [],
    createdAt,
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : createdAt,
  };
}

function parseMap<T extends z.ZodTypeAny>(
  raw: unknown,
  schema: T,
): Record<string, z.output<T>> {
  if (!isRecord(raw)) return {};
  const out: Record<string, z.output<T>> = {};
  for (const [key, val] of Object.entries(raw)) {
    const parsed = schema.safeParse(val);
    if (parsed.success) out[key] = parsed.data;
  }
  return out;
}

function normalizeAnchors(sidecar: OverlaySidecar): OverlaySidecar {
  const threadExtras: OverlaySidecar["threadExtras"] = {};
  for (const [id, extra] of Object.entries(sidecar.threadExtras)) {
    threadExtras[id] = extra.anchor
      ? { ...extra, anchor: normalizeOverlayAnchor(extra.anchor) }
      : extra;
  }
  return {
    ...sidecar,
    notes: sidecar.notes.map((n) => ({
      ...n,
      anchor: normalizeOverlayAnchor(n.anchor),
    })),
    threadExtras,
  };
}

export function migrateOverlaySidecar(raw: unknown): OverlaySidecar {
  if (!isRecord(raw)) return OverlaySidecarSchema.parse({});
  const direct = OverlaySidecarSchema.safeParse(raw);
  if (direct.success) return normalizeAnchors(direct.data);

  const notes: OverlaySidecar["notes"] = [];
  for (const entry of Array.isArray(raw.notes) ? raw.notes : []) {
    const parsed = OverlayNoteSchema.safeParse(upgradeLegacyNote(entry));
    if (parsed.success) notes.push(parsed.data);
  }
  const status = StatusLineSchema.safeParse(raw.status);
  const runs = parseMap(raw.runs, LiveRunSchema);
  return normalizeAnchors({
    lastEventId: intOrFallback(raw.lastEventId, 0, 0),
    nextSeq: intOrFallback(raw.nextSeq, 1, 1),
    notes,
    inputs: isRecord(raw.inputs) ? { ...raw.inputs } : {},
    inputMeta: parseMap(raw.inputMeta, InputDescriptorSchema),
    threadExtras: parseMap(raw.threadExtras, ThreadExtraSchema),
    submissionExtras: parseMap(raw.submissionExtras, SubmissionExtraSchema),
    assetMeta: parseMap(raw.assetMeta, AssetMetaSchema),
    ...(status.success ? { status: status.data } : {}),
    ...(Object.keys(runs).length > 0 ? { runs } : {}),
  });
}

function isPositiveSeq(value: number | undefined): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function computeNextFreeSeq(sidecar: OverlaySidecar): number {
  let maxSeq = sidecar.nextSeq - 1;
  for (const note of sidecar.notes) {
    if (isPositiveSeq(note.seq) && note.seq > maxSeq) maxSeq = note.seq;
  }
  for (const extra of Object.values(sidecar.threadExtras)) {
    if (isPositiveSeq(extra.seq) && extra.seq > maxSeq) maxSeq = extra.seq;
  }
  return Math.max(1, maxSeq + 1);
}

interface UnnumberedSeqItem {
  readonly kind: "note" | "thread";
  readonly id: string;
  readonly createdAt: string;
  readonly index: number;
}

function compareUnnumberedItems(
  a: UnnumberedSeqItem,
  b: UnnumberedSeqItem,
): number {
  const byTime = a.createdAt.localeCompare(b.createdAt);
  if (byTime !== 0) return byTime;
  if (a.kind === b.kind) return a.index - b.index;
  return a.kind === "note" ? -1 : 1;
}

function collectUnnumberedItems(
  sidecar: OverlaySidecar,
  threads: readonly Thread[],
): UnnumberedSeqItem[] {
  const missing: UnnumberedSeqItem[] = [];
  sidecar.notes.forEach((note, index) => {
    if (!isPositiveSeq(note.seq)) {
      missing.push({
        kind: "note",
        id: note.id,
        createdAt: note.createdAt,
        index,
      });
    }
  });
  threads.forEach((thread, index) => {
    if (!isPositiveSeq(sidecar.threadExtras[thread.id]?.seq)) {
      missing.push({
        kind: "thread",
        id: thread.id,
        createdAt: thread.createdAt,
        index,
      });
    }
  });
  missing.sort(compareUnnumberedItems);
  return missing;
}

/**
 * Ensures every note and thread on a target has a persistent monotonic `seq`
 * in `overlay.json` and that `nextSeq` stays strictly above all assigned values.
 * Performs no disk write when all items already have valid `seq` numbers.
 */
export function ensureTargetItemSeqs(
  stateDir: string,
  targetId: string,
  threads: readonly Thread[],
): OverlaySidecar {
  const safeTarget = assertSafeId(targetId, "targetId");
  const filePath = path.join(stateDir, "targets", safeTarget, "overlay.json");
  const sidecar = migrateOverlaySidecar(readJsonIfExists(filePath));
  let nextSeq = computeNextFreeSeq(sidecar);
  const missing = collectUnnumberedItems(sidecar, threads);
  if (missing.length === 0 && sidecar.nextSeq >= nextSeq) {
    return sidecar;
  }
  const noteSeqs = new Map<string, number>();
  const threadExtras: OverlaySidecar["threadExtras"] = {
    ...sidecar.threadExtras,
  };
  for (const item of missing) {
    const assigned = nextSeq;
    nextSeq += 1;
    if (item.kind === "note") {
      noteSeqs.set(item.id, assigned);
    } else {
      threadExtras[item.id] = { ...threadExtras[item.id], seq: assigned };
    }
  }
  const notes =
    noteSeqs.size > 0
      ? sidecar.notes.map((note) => {
          const assigned = noteSeqs.get(note.id);
          return assigned === undefined ? note : { ...note, seq: assigned };
        })
      : sidecar.notes;
  const updated = OverlaySidecarSchema.parse({
    ...sidecar,
    nextSeq,
    notes,
    threadExtras,
  });
  writeJsonAtomic(filePath, updated);
  return updated;
}

function nonEmptyString(value: unknown, fallback: string): string {
  return typeof value === "string" && value.length > 0 ? value : fallback;
}

function parseLegacyReactions(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const list = raw.filter(
    (entry): entry is string => typeof entry === "string" && entry.length > 0,
  );
  return list.length > 0 ? list : undefined;
}

function upgradeLegacyThreadMessage(
  raw: unknown,
  fallbackTimestamp: string,
): ThreadMessage | null {
  if (!isRecord(raw)) return null;
  const direct = ThreadMessageSchema.safeParse(raw);
  if (direct.success) return direct.data;
  const text = pickString(raw, "text", "markdown");
  const reactions = parseLegacyReactions(raw.reactions);
  const parsed = ThreadMessageSchema.safeParse({
    ...raw,
    id: nonEmptyString(raw.id, "msg-legacy"),
    author: raw.author === "agent" ? "agent" : "reviewer",
    ...(text === undefined ? {} : { text }),
    ...(reactions ? { reactions } : {}),
    createdAt: nonEmptyString(raw.createdAt, fallbackTimestamp),
  });
  return parsed.success ? parsed.data : null;
}

function parseLegacyAnchor(raw: unknown): Thread["anchor"] {
  const candidate = isRecord(raw) ? raw : { type: "page" };
  const parsed = AnchorSchema.safeParse(candidate);
  return parsed.success ? parsed.data : { type: "page" };
}

const VALID_THREAD_STATES = new Set([
  "waiting",
  "replied",
  "unread",
  "resolved",
]);

function normalizeLegacyThreadState(
  rawState: unknown,
  unread: boolean,
): string {
  if (typeof rawState === "string" && VALID_THREAD_STATES.has(rawState)) {
    return rawState;
  }
  return unread ? "unread" : "waiting";
}

function upgradeLegacyThread(raw: unknown, targetId: string): Thread | null {
  if (!isRecord(raw) || typeof raw.id !== "string" || !isSafeId(raw.id)) {
    return null;
  }
  const createdAt = nonEmptyString(raw.createdAt, new Date().toISOString());
  const rawMessages = Array.isArray(raw.messages) ? raw.messages : [];
  const messages = rawMessages
    .map((m) => upgradeLegacyThreadMessage(m, createdAt))
    .filter((m): m is ThreadMessage => m !== null);
  if (messages.length === 0) return null;
  const unread = raw.unread === true;
  const parsed = ThreadSchema.safeParse({
    ...raw,
    targetId: nonEmptyString(raw.targetId, targetId),
    revision: intOrFallback(raw.revision, 1, 1),
    anchor: parseLegacyAnchor(raw.anchor),
    state: normalizeLegacyThreadState(raw.state, unread),
    unread,
    messages,
    createdAt,
    updatedAt: nonEmptyString(raw.updatedAt, createdAt),
  });
  return parsed.success ? parsed.data : null;
}

/**
 * Lazily materializes pre-C5 embedded `threads` arrays from
 * `targets/<id>/overlay.json` into `targets/<id>/threads/<tid>.json` without
 * modifying `overlay.json`.
 */
export function materializeLegacyOverlayThreads(
  stateDir: string,
  targetId: string,
): void {
  const safeTarget = assertSafeId(targetId, "targetId");
  const rawOverlay = readJsonIfExists(
    path.join(stateDir, "targets", safeTarget, "overlay.json"),
  );
  if (!isRecord(rawOverlay) || !Array.isArray(rawOverlay.threads)) return;
  const threadsDir = path.join(stateDir, "targets", safeTarget, "threads");
  for (const entry of rawOverlay.threads) {
    const thread = upgradeLegacyThread(entry, safeTarget);
    if (!thread) continue;
    const dest = path.join(threadsDir, `${thread.id}.json`);
    if (!existsSync(dest)) {
      writeJsonAtomic(dest, thread);
    }
  }
}

export function buildLegacyThreadLastSentMap(
  batches: readonly FeedbackBatch[],
  sidecar: OverlaySidecar,
): Map<string, string> {
  const map = new Map<string, string>();
  for (const batch of batches) {
    for (const threadId of sidecar.submissionExtras[batch.id]?.threadIds ??
      []) {
      const prev = map.get(threadId);
      if (!prev || batch.createdAt > prev) map.set(threadId, batch.createdAt);
    }
  }
  return map;
}
