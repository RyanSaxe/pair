/**
 * Permanent non-shifting item numbering across notes and threads: prefers the
 * server-assigned monotonic `seq` field and falls back to stable creation
 * order (never shifting an existing Thread's number when a Note is added).
 */
import type { Note, Thread } from "@ryansaxe/pair-protocol/overlay-types";

interface NumberedCandidate {
  id: string;
  seq?: number;
  createdAt: string;
  order: number;
}

const fallbackAssignedByArtifact = new Map<string, Map<string, number>>();

function getArtifactFallbackMap(artifactId: string): Map<string, number> {
  let map = fallbackAssignedByArtifact.get(artifactId);
  if (!map) {
    map = new Map();
    fallbackAssignedByArtifact.set(artifactId, map);
  }
  return map;
}

function collectCandidates(
  notes: readonly Note[],
  threads: readonly Thread[],
): NumberedCandidate[] {
  const list: NumberedCandidate[] = [];
  let order = 0;
  for (const note of notes) {
    list.push({ id: note.id, seq: note.seq, createdAt: note.createdAt, order });
    order += 1;
  }
  for (const thread of threads) {
    list.push({
      id: thread.id,
      seq: thread.seq,
      createdAt: thread.createdAt,
      order,
    });
    order += 1;
  }
  return list;
}

function compareByCreation(a: NumberedCandidate, b: NumberedCandidate): number {
  const cmp = a.createdAt.localeCompare(b.createdAt);
  return cmp === 0 ? a.order - b.order : cmp;
}

function isValidSeq(seq: number | undefined): seq is number {
  return typeof seq === "number" && Number.isInteger(seq) && seq > 0;
}

function claimNextUnused(used: Set<number>, cursor: { next: number }): number {
  while (used.has(cursor.next)) cursor.next += 1;
  const assigned = cursor.next;
  used.add(assigned);
  cursor.next += 1;
  return assigned;
}

interface NumberingCtx {
  numbers: Map<string, number>;
  used: Set<number>;
  cache: Map<string, number> | null;
}

function assignKnownNumbers(
  candidates: readonly NumberedCandidate[],
  ctx: NumberingCtx,
): NumberedCandidate[] {
  for (const item of candidates) {
    if (isValidSeq(item.seq)) {
      ctx.numbers.set(item.id, item.seq);
      ctx.used.add(item.seq);
      ctx.cache?.set(item.id, item.seq);
    }
  }
  const remaining: NumberedCandidate[] = [];
  for (const item of candidates) {
    if (ctx.numbers.has(item.id)) continue;
    const remembered = ctx.cache?.get(item.id);
    if (remembered !== undefined && !ctx.used.has(remembered)) {
      ctx.numbers.set(item.id, remembered);
      ctx.used.add(remembered);
    } else {
      remaining.push(item);
    }
  }
  return remaining;
}

export function computeItemNumbers(
  notes: readonly Note[],
  threads: readonly Thread[],
  artifactId = "",
): ReadonlyMap<string, number> {
  const candidates = collectCandidates(notes, threads);
  const ctx: NumberingCtx = {
    numbers: new Map(),
    used: new Set(),
    cache: artifactId ? getArtifactFallbackMap(artifactId) : null,
  };
  const remaining = assignKnownNumbers(candidates, ctx);

  remaining.sort(compareByCreation);
  const cursor = { next: 1 };
  for (const item of remaining) {
    const num = claimNextUnused(ctx.used, cursor);
    ctx.numbers.set(item.id, num);
    ctx.cache?.set(item.id, num);
  }
  return ctx.numbers;
}
