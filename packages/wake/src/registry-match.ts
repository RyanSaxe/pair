import { realpathSync } from "node:fs";
import path from "node:path";
import type { RegisteredAgent } from "./types.ts";

interface DirectoryMatchScore {
  readonly dirRank: 0 | 1 | 2;
  readonly dirDistance: number;
}

interface AncestorMatchCandidate {
  readonly entry: RegisteredAgent;
  readonly pidRank: number;
  readonly dirRank: 0 | 1 | 2;
  readonly dirDistance: number;
}

function canonicalizeDir(dir: string): string {
  const resolved = path.resolve(dir);
  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function containedDepth(parent: string, child: string): number | null {
  const rel = path.relative(parent, child);
  if (
    !rel ||
    rel === ".." ||
    rel.startsWith(`..${path.sep}`) ||
    path.isAbsolute(rel)
  ) {
    return null;
  }
  return rel.split(path.sep).length;
}

function scoreDirectoryMatch(
  entryDir: string,
  targetCwd: string | null,
): DirectoryMatchScore {
  if (targetCwd === null) {
    return { dirRank: 0, dirDistance: 0 };
  }
  const canonicalEntry = canonicalizeDir(entryDir);
  if (canonicalEntry === targetCwd) {
    return { dirRank: 0, dirDistance: 0 };
  }
  const distance =
    containedDepth(canonicalEntry, targetCwd) ??
    containedDepth(targetCwd, canonicalEntry);
  if (distance !== null) {
    return { dirRank: 1, dirDistance: distance };
  }
  return { dirRank: 2, dirDistance: Number.POSITIVE_INFINITY };
}

function isBetterAncestorCandidate(
  candidate: AncestorMatchCandidate,
  currentBest: AncestorMatchCandidate | null,
): boolean {
  if (!currentBest) return true;
  if (candidate.pidRank !== currentBest.pidRank) {
    return candidate.pidRank < currentBest.pidRank;
  }
  if (candidate.dirRank !== currentBest.dirRank) {
    return candidate.dirRank < currentBest.dirRank;
  }
  if (candidate.dirDistance !== currentBest.dirDistance) {
    return candidate.dirDistance < currentBest.dirDistance;
  }
  return (
    candidate.entry.registeredAt.localeCompare(currentBest.entry.registeredAt) >
    0
  );
}

export function buildPidOrderMap(pids: readonly number[]): Map<number, number> {
  const order = new Map<number, number>();
  for (const pid of pids) {
    if (Number.isInteger(pid) && pid > 0 && !order.has(pid)) {
      order.set(pid, order.size);
    }
  }
  return order;
}

export function resolveTargetCwd(cwd?: string): string | null {
  const trimmed = cwd?.trim();
  return trimmed ? canonicalizeDir(trimmed) : null;
}

export function pickNearestAncestorMatch(
  entries: readonly RegisteredAgent[],
  pidOrder: ReadonlyMap<number, number>,
  targetCwd: string | null,
): RegisteredAgent | null {
  let best: AncestorMatchCandidate | null = null;
  for (const entry of entries) {
    const pidRank = pidOrder.get(entry.pid);
    if (pidRank === undefined) continue;
    const { dirRank, dirDistance } = scoreDirectoryMatch(
      entry.directory,
      targetCwd,
    );
    const candidate: AncestorMatchCandidate = {
      entry,
      pidRank,
      dirRank,
      dirDistance,
    };
    if (isBetterAncestorCandidate(candidate, best)) {
      best = candidate;
    }
  }
  return best?.entry ?? null;
}

export function matchAgent(
  entries: readonly RegisteredAgent[],
  query: string,
): RegisteredAgent | null {
  const trimmed = query.trim();
  if (!trimmed) return null;

  const exactById = entries.find((entry) => entry.id === trimmed);
  if (exactById) return exactById;

  const exactByName = entries.find((entry) => entry.name === trimmed);
  if (exactByName) return exactByName;

  const prefixMatches = entries.filter((entry) => {
    const colon = entry.id.indexOf(":");
    const sessionPart = colon >= 0 ? entry.id.slice(colon + 1) : "";
    return (
      entry.id.startsWith(trimmed) ||
      entry.name.startsWith(trimmed) ||
      sessionPart.startsWith(trimmed)
    );
  });

  if (prefixMatches.length > 1) {
    const summary = prefixMatches
      .map((entry) => `${entry.name} (${entry.id})`)
      .join(", ");
    throw new Error(
      `Ambiguous agent reference "${trimmed}" matches ${prefixMatches.length} agents: ${summary}.`,
    );
  }

  return prefixMatches[0] ?? null;
}
