/**
 * Pure hub search helpers: parses SQLite FTS `[...]` highlight markers into
 * structured segments (never showing literal brackets), manages namespace chip
 * lists so active filters remain visible even with zero hits, and validates
 * `/api/search` responses without unsafe casts.
 */
import type { SearchDocument, SearchHit, SearchTier } from "@pair/protocol";

export interface SnippetSegment {
  readonly text: string;
  readonly match: boolean;
}

export function parseSnippetHighlights(snippet: string): SnippetSegment[] {
  if (!snippet) return [];
  const segments: SnippetSegment[] = [];
  let cursor = 0;
  while (cursor < snippet.length) {
    const open = snippet.indexOf("[", cursor);
    if (open === -1) {
      segments.push({ text: snippet.slice(cursor), match: false });
      break;
    }
    const close = snippet.indexOf("]", open + 1);
    if (close === -1) {
      const rest = snippet
        .slice(cursor)
        .replaceAll("[", "")
        .replaceAll("]", "");
      if (rest) segments.push({ text: rest, match: false });
      break;
    }
    if (open > cursor) {
      segments.push({ text: snippet.slice(cursor, open), match: false });
    }
    const inner = snippet.slice(open + 1, close);
    if (inner) segments.push({ text: inner, match: true });
    cursor = close + 1;
  }
  return segments;
}

export function collectNamespaces(options: {
  readonly hits: readonly SearchHit[];
  readonly activeNamespace: string | null;
  readonly knownNamespaces: readonly string[];
}): string[] {
  const set = new Set<string>();
  for (const ns of options.knownNamespaces) {
    if (ns) set.add(ns);
  }
  for (const hit of options.hits) {
    if (hit.document.namespace) set.add(hit.document.namespace);
  }
  if (options.activeNamespace) {
    set.add(options.activeNamespace);
  }
  return Array.from(set).toSorted((a, b) => a.localeCompare(b));
}

const VALID_TIERS = new Set<SearchTier>([
  "pinned",
  "live",
  "recent",
  "archived",
  "excluded",
]);

function parseTier(raw: unknown): SearchTier {
  if (typeof raw === "string") {
    for (const valid of VALID_TIERS) {
      if (valid === raw) return valid;
    }
  }
  return "live";
}

function toRecord(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  return { ...raw };
}

function strField(rec: Record<string, unknown>, key: string): string | null {
  const val = rec[key];
  return typeof val === "string" ? val : null;
}

function strOrDefault(
  rec: Record<string, unknown>,
  key: string,
  fallback: string,
): string {
  return strField(rec, key) ?? fallback;
}

function parseTags(raw: unknown): string[] {
  return Array.isArray(raw)
    ? raw.filter((t): t is string => typeof t === "string")
    : [];
}

function parseSearchDocument(raw: unknown): SearchDocument | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const id = strField(rec, "id");
  const title = strField(rec, "title");
  const href = strField(rec, "href");
  if (!id || !title || !href) return null;
  return {
    id,
    providerId: strOrDefault(rec, "providerId", "hub"),
    namespace: strOrDefault(rec, "namespace", "default"),
    targetId: strOrDefault(rec, "targetId", id),
    title,
    subtitle: strField(rec, "subtitle") ?? undefined,
    body: strOrDefault(rec, "body", ""),
    href,
    tier: parseTier(rec.tier),
    tags: parseTags(rec.tags),
    updatedAt: strOrDefault(rec, "updatedAt", ""),
  };
}

function parseSearchHit(raw: unknown): SearchHit | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const document = parseSearchDocument(rec.document);
  if (!document) return null;
  return {
    document,
    snippet: strField(rec, "snippet") ?? "",
    score: typeof rec.score === "number" ? rec.score : 0,
  };
}

export function parseSearchHitsPayload(raw: unknown): SearchHit[] | null {
  const rec = toRecord(raw);
  const list = Array.isArray(raw) ? raw : rec?.hits;
  if (!Array.isArray(list)) return null;
  return list
    .map(parseSearchHit)
    .filter((item): item is SearchHit => item !== null);
}
