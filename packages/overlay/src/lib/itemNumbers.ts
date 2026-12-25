/**
 * Permanent, non-shifting note and thread numbers.
 */
import type { Note, Thread } from "@ryansaxe/pair-protocol/overlay-types";

const fallbackByArtifact = new Map<string, Map<string, number>>();

function isPositiveInt(val: number | undefined): val is number {
  return typeof val === "number" && Number.isInteger(val) && val > 0;
}

export function computeItemNumbers(
  notes: readonly Note[],
  threads: readonly Thread[],
  artifactId = "",
): ReadonlyMap<string, number> {
  let cache: Map<string, number> | null = null;
  if (artifactId) {
    cache = fallbackByArtifact.get(artifactId) ?? new Map();
    fallbackByArtifact.set(artifactId, cache);
  }
  const items = [...notes, ...threads].map((it, order) => ({
    id: it.id,
    seq: it.seq,
    createdAt: it.createdAt,
    order,
  }));
  const numbers = new Map<string, number>();
  const used = new Set<number>();
  for (const it of items) {
    if (isPositiveInt(it.seq)) {
      numbers.set(it.id, it.seq);
      used.add(it.seq);
      cache?.set(it.id, it.seq);
    }
  }
  const remaining = items.filter((it) => {
    if (numbers.has(it.id)) return false;
    const prev = cache?.get(it.id);
    if (prev !== undefined && !used.has(prev)) {
      numbers.set(it.id, prev);
      used.add(prev);
      return false;
    }
    return true;
  });
  remaining.sort(
    (a, b) => a.createdAt.localeCompare(b.createdAt) || a.order - b.order,
  );
  let next = 1;
  for (const it of remaining) {
    while (used.has(next)) next += 1;
    used.add(next);
    numbers.set(it.id, next);
    cache?.set(it.id, next);
    next += 1;
  }
  return numbers;
}
