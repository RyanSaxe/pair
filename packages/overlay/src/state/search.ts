/**
 * Pure hub search helpers: parses SQLite FTS `[...]` highlight markers into
 * structured segments (never showing literal brackets), manages namespace chip
 * lists so active filters remain visible even with zero hits, and validates
 * `/api/search` responses without unsafe casts.
 */
import type {
  SearchDocument,
  SearchHit,
  SearchTier,
} from "@ryansaxe/pair-protocol";

export interface SnippetSegment {
  readonly text: string;
  readonly match: boolean;
}

function extractQueryTerms(query: string): string[] {
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const raw of query.trim().split(/[\s"()[\]*:]+/)) {
    const term = raw.trim();
    if (!term || /^(?:AND|OR|NOT)$/i.test(term)) continue;
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    terms.push(term);
  }
  return terms.toSorted((a, b) => b.length - a.length);
}

function escapeRegExp(str: string): string {
  return str.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function highlightQueryTerms(text: string, query: string): SnippetSegment[] {
  const terms = extractQueryTerms(query);
  if (terms.length === 0) return [{ text, match: false }];
  const pattern = new RegExp(`(${terms.map(escapeRegExp).join("|")})`, "gi");
  const segments: SnippetSegment[] = [];
  let cursor = 0;
  for (const hit of text.matchAll(pattern)) {
    const idx = hit.index;
    const matched = hit[0];
    if (!matched) continue;
    if (idx > cursor) {
      segments.push({ text: text.slice(cursor, idx), match: false });
    }
    segments.push({ text: matched, match: true });
    cursor = idx + matched.length;
  }
  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor), match: false });
  }
  return segments;
}

function parseBracketHighlights(snippet: string): SnippetSegment[] {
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

export function parseSnippetHighlights(
  snippet: string,
  query?: string,
): SnippetSegment[] {
  if (!snippet) return [];
  const bracketed = parseBracketHighlights(snippet);
  if (bracketed.some((seg) => seg.match) || !query?.trim()) {
    return bracketed;
  }
  return highlightQueryTerms(snippet, query);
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

export function parsePinnedIdsPayload(raw: unknown): string[] | null {
  const rec = toRecord(raw);
  if (!rec || !Array.isArray(rec.pinnedIds)) return null;
  return rec.pinnedIds.filter(
    (id): id is string => typeof id === "string" && id.length > 0,
  );
}
