/**
 * Pure hub search helpers: parses SQLite FTS `[...]` highlight markers into
 * structured segments, manages namespace chip lists, and validates `/api/search`
 * responses without unsafe casts.
 */
import type {
  SearchDocument,
  SearchHit,
  SearchTier,
} from "@ryansaxe/pair-protocol";
import {
  readEnum,
  readList,
  readString,
  readStringOr,
  readStrings,
  toRecord,
} from "../lib/decode.ts";
import { buildSearchPattern } from "../searchDomHighlight.ts";

interface SnippetSegment {
  readonly text: string;
  readonly match: boolean;
}

function highlightQueryTerms(text: string, query: string): SnippetSegment[] {
  const pattern = buildSearchPattern(query);
  if (!pattern) return [{ text, match: false }];
  const segments: SnippetSegment[] = [];
  let cursor = 0;
  for (const hit of text.matchAll(pattern)) {
    const matched = hit[0];
    if (!matched) continue;
    if (hit.index > cursor) {
      segments.push({ text: text.slice(cursor, hit.index), match: false });
    }
    segments.push({ text: matched, match: true });
    cursor = hit.index + matched.length;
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
  if (bracketed.some((seg) => seg.match) || !query?.trim()) return bracketed;
  return highlightQueryTerms(snippet, query);
}

export function collectNamespaces(options: {
  readonly hits: readonly SearchHit[];
  readonly activeNamespace: string | null;
  readonly knownNamespaces: readonly string[];
}): string[] {
  const set = new Set<string>(options.knownNamespaces.filter(Boolean));
  for (const hit of options.hits) {
    if (hit.document.namespace) set.add(hit.document.namespace);
  }
  if (options.activeNamespace) set.add(options.activeNamespace);
  return Array.from(set).toSorted((a, b) => a.localeCompare(b));
}

const VALID_TIERS = new Set<SearchTier>([
  "pinned",
  "live",
  "recent",
  "archived",
  "excluded",
]);

function parseSearchDocument(raw: unknown): SearchDocument | null {
  const rec = toRecord(raw);
  if (!rec) return null;
  const id = readString(rec, "id");
  const title = readString(rec, "title");
  const href = readString(rec, "href");
  if (!id || !title || !href) return null;
  return {
    id,
    providerId: readStringOr(rec, "providerId", "hub"),
    namespace: readStringOr(rec, "namespace", "default"),
    targetId: readStringOr(rec, "targetId", id),
    title,
    subtitle: readString(rec, "subtitle") ?? undefined,
    body: readStringOr(rec, "body", ""),
    href,
    tier: readEnum(rec.tier, VALID_TIERS) ?? "live",
    tags: readStrings(rec.tags),
    updatedAt: readStringOr(rec, "updatedAt", ""),
  };
}

function parseSearchHit(raw: unknown): SearchHit | null {
  const rec = toRecord(raw);
  const document = rec ? parseSearchDocument(rec.document) : null;
  if (!rec || !document) return null;
  return {
    document,
    snippet: readStringOr(rec, "snippet", ""),
    score: typeof rec.score === "number" ? rec.score : 0,
  };
}

export function parseSearchHitsPayload(raw: unknown): SearchHit[] | null {
  const rec = toRecord(raw);
  const list = Array.isArray(raw) ? raw : rec?.hits;
  return Array.isArray(list) ? readList(list, parseSearchHit) : null;
}

export function parsePinnedIdsPayload(raw: unknown): string[] | null {
  const rec = toRecord(raw);
  if (!rec || !Array.isArray(rec.pinnedIds)) return null;
  return readStrings(rec.pinnedIds);
}
