import path from "node:path";
import {
  type FeedbackBatch,
  type OverlayAnchor,
  type OverlaySidecar,
  OverlaySidecarSchema,
  type Thread as ProtocolThread,
} from "@ryansaxe/pair-protocol";
import { assertSafeId, readJsonIfExists, writeJsonAtomic } from "./fs-utils.ts";
import { normalizeAnchorRoute } from "./thread-meta.ts";

export interface SidecarStore {
  readonly stateDir: string;
  listThreads(targetId: string): ProtocolThread[];
}

function sidecarPath(stateDir: string, targetId: string): string {
  return path.join(
    stateDir,
    "targets",
    assertSafeId(targetId, "targetId"),
    "overlay.json",
  );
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

function normalizeSidecarAnchors(sidecar: OverlaySidecar): OverlaySidecar {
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

function parseOverlaySidecar(raw: unknown): OverlaySidecar {
  const parsed = OverlaySidecarSchema.safeParse(raw);
  if (!parsed.success) return OverlaySidecarSchema.parse({});
  return normalizeSidecarAnchors(parsed.data);
}

export function readOverlaySidecar(
  store: Pick<SidecarStore, "stateDir">,
  targetId: string,
): OverlaySidecar {
  return parseOverlaySidecar(
    readJsonIfExists(sidecarPath(store.stateDir, targetId)),
  );
}

export function writeOverlaySidecar(
  store: Pick<SidecarStore, "stateDir">,
  targetId: string,
  sidecar: OverlaySidecar,
): OverlaySidecar {
  const validated = OverlaySidecarSchema.parse(sidecar);
  writeJsonAtomic(sidecarPath(store.stateDir, targetId), validated);
  return validated;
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
  threads: readonly ProtocolThread[],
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
  threads: readonly ProtocolThread[],
): OverlaySidecar {
  const filePath = sidecarPath(stateDir, targetId);
  const sidecar = parseOverlaySidecar(readJsonIfExists(filePath));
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

export function ensureOverlayItemSeqs(
  store: SidecarStore,
  targetId: string,
  threads?: readonly ProtocolThread[],
): OverlaySidecar {
  return ensureTargetItemSeqs(
    store.stateDir,
    targetId,
    threads ?? store.listThreads(targetId),
  );
}

export function markThreadActiveForReview(
  store: Pick<SidecarStore, "stateDir">,
  targetId: string,
  thread: ProtocolThread,
): void {
  if (thread.state === "resolved") return;
  const sidecar = readOverlaySidecar(store, targetId);
  writeOverlaySidecar(store, targetId, {
    ...sidecar,
    threadExtras: {
      ...sidecar.threadExtras,
      [thread.id]: {
        ...sidecar.threadExtras[thread.id],
        includeInReview: true,
      },
    },
  });
}

export function buildThreadLastSentMap(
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
