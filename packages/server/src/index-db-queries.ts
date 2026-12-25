import {
  NotificationItemSchema,
  SearchDocumentSchema,
  SearchTierSchema,
} from "@ryansaxe/pair-protocol";
import type { NotificationItem, SearchHit } from "@ryansaxe/pair-protocol";
import { z } from "zod";

export type CurationTier = "pinned" | "excluded";

export const CurationTierSchema = z.enum(["pinned", "excluded"]);
export const CurationFileSchema = z.record(
  z.string().min(1),
  CurationTierSchema,
);

const SearchRowSchema = z.object({
  id: z.string(),
  provider_id: z.string(),
  namespace: z.string(),
  target_id: z.string(),
  title: z.string(),
  subtitle: z.string().nullable(),
  body: z.string(),
  href: z.string(),
  effective_tier: SearchTierSchema,
  tags_json: z.string(),
  updated_at: z.string(),
  tier_rank: z.number(),
  title_rank: z.number().optional(),
  snippet: z.string().nullable().optional(),
  bm25_score: z.number().nullable().optional(),
});

const NotificationRowSchema = z.object({
  id: z.string(),
  provider_id: z.string(),
  namespace: z.string(),
  target_id: z.string(),
  title: z.string(),
  summary: z.string(),
  category: z.string(),
  href: z.string(),
  fallback_href: z.string(),
  unread: z.number(),
  created_at: z.string(),
});

const TagsArraySchema = z.array(z.string());
export const CountRowSchema = z.object({ cnt: z.number() });

export interface NotificationListOptions {
  readonly currentTargetId?: string;
  readonly currentNamespace?: string;
  readonly unreadOnly?: boolean;
  readonly limit?: number;
}

export const SCHEMA_SQL = `
PRAGMA busy_timeout = 5000;
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;

CREATE TABLE IF NOT EXISTS search_docs (
  id TEXT PRIMARY KEY,
  provider_id TEXT NOT NULL,
  namespace TEXT NOT NULL,
  target_id TEXT NOT NULL,
  title TEXT NOT NULL,
  subtitle TEXT,
  body TEXT NOT NULL,
  href TEXT NOT NULL,
  tier TEXT NOT NULL,
  tags_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_search_docs_namespace
  ON search_docs (namespace);

CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(
  id UNINDEXED,
  title,
  subtitle,
  body,
  tags,
  tokenize = 'unicode61'
);

CREATE TABLE IF NOT EXISTS search_curation (
  id TEXT PRIMARY KEY,
  tier TEXT NOT NULL CHECK (tier IN ('pinned', 'excluded')),
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  provider_id TEXT NOT NULL,
  namespace TEXT NOT NULL,
  target_id TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  category TEXT NOT NULL,
  href TEXT NOT NULL,
  fallback_href TEXT NOT NULL,
  unread INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_notifications_order
  ON notifications (unread DESC, created_at DESC);
`;

const TIER_RANK_EXPR = `
  CASE COALESCE(c.tier, d.tier)
    WHEN 'pinned' THEN 0
    WHEN 'live' THEN 1
    WHEN 'recent' THEN 2
    WHEN 'archived' THEN 3
    ELSE 4
  END AS tier_rank`;

export const BROWSE_SEARCH_SQL = `
  SELECT
    d.id, d.provider_id, d.namespace, d.target_id, d.title,
    d.subtitle, d.body, d.href, d.tags_json, d.updated_at,
    COALESCE(c.tier, d.tier) AS effective_tier,
    ${TIER_RANK_EXPR}
  FROM search_docs d
  LEFT JOIN search_curation c ON c.id = d.id
  WHERE (? = 1 OR COALESCE(c.tier, d.tier) != 'excluded')
    AND (? IS NULL OR d.namespace = ?)
  ORDER BY tier_rank ASC, d.updated_at DESC
  LIMIT ?`;

export const FTS_SEARCH_SQL = `
  SELECT
    d.id, d.provider_id, d.namespace, d.target_id, d.title,
    d.subtitle, d.body, d.href, d.tags_json, d.updated_at,
    COALESCE(c.tier, d.tier) AS effective_tier,
    ${TIER_RANK_EXPR},
    CASE
      WHEN LOWER(TRIM(d.title)) = ? THEN 0
      WHEN LOWER(TRIM(d.title)) LIKE ? ESCAPE '\\' THEN 1
      WHEN LOWER(d.title) LIKE ? ESCAPE '\\' THEN 2
      WHEN d.id IN (SELECT id FROM search_fts WHERE search_fts MATCH ?) THEN 3
      WHEN d.id IN (SELECT id FROM search_fts WHERE search_fts MATCH ?) THEN 4
      ELSE 5
    END AS title_rank,
    snippet(search_fts, 3, '[', ']', '...', 16) AS snippet,
    bm25(search_fts, 0.0, 10.0, 3.0, 1.0, 1.0) AS bm25_score
  FROM search_fts
  JOIN search_docs d ON d.id = search_fts.id
  LEFT JOIN search_curation c ON c.id = d.id
  WHERE search_fts MATCH ?
    AND (? = 1 OR COALESCE(c.tier, d.tier) != 'excluded')
    AND (? IS NULL OR d.namespace = ?)
  ORDER BY tier_rank ASC, title_rank ASC, bm25_score ASC, d.updated_at DESC
  LIMIT ?`;

export function extractQueryTokens(text: string): string[] {
  return text
    .trim()
    .split(/[^\p{L}\p{N}_]+/u)
    .filter((token) => token.length > 0);
}

export function buildFtsMatchQuery(tokens: readonly string[]): string | null {
  if (tokens.length === 0) return null;
  return tokens.map((token) => `"${token}"*`).join(" ");
}

export function buildFtsTitleAllQuery(tokens: readonly string[]): string {
  return tokens.map((token) => `title:"${token}"*`).join(" ");
}

export function buildFtsTitleAnyQuery(tokens: readonly string[]): string {
  return `title:(${tokens.map((token) => `"${token}"*`).join(" OR ")})`;
}

export function escapeSqlLike(value: string): string {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll("%", "\\%")
    .replaceAll("_", "\\_");
}

function makeFallbackSnippet(
  subtitle: string | null,
  body: string,
  title: string,
): string {
  const source = (body.trim() || subtitle?.trim() || title).trim();
  if (source.length <= 160) return source;
  return `${source.slice(0, 157)}...`;
}

function parseTags(tagsJson: string): string[] {
  try {
    return TagsArraySchema.parse(JSON.parse(tagsJson));
  } catch {
    return [];
  }
}

export function rowToSearchHit(rawRow: unknown): SearchHit {
  const row = SearchRowSchema.parse(rawRow);
  const document = SearchDocumentSchema.parse({
    id: row.id,
    providerId: row.provider_id,
    namespace: row.namespace,
    targetId: row.target_id,
    title: row.title,
    ...(row.subtitle === null ? {} : { subtitle: row.subtitle }),
    body: row.body,
    href: row.href,
    tier: row.effective_tier,
    tags: parseTags(row.tags_json),
    updatedAt: row.updated_at,
  });
  const rawSnippet = row.snippet?.trim() ?? "";
  const snippet =
    rawSnippet.length > 0
      ? rawSnippet
      : makeFallbackSnippet(row.subtitle, row.body, row.title);
  const tierBonus = (5 - row.tier_rank) * 1000;
  const titleBonus = (5 - (row.title_rank ?? 5)) * 100;
  const bm25 = row.bm25_score ?? 0;
  return {
    document,
    snippet,
    score: tierBonus + titleBonus - bm25,
  };
}

export function rowToNotification(rawRow: unknown): NotificationItem {
  const row = NotificationRowSchema.parse(rawRow);
  return NotificationItemSchema.parse({
    id: row.id,
    providerId: row.provider_id,
    namespace: row.namespace,
    targetId: row.target_id,
    title: row.title,
    summary: row.summary,
    category: row.category,
    href: row.href,
    fallbackHref: row.fallback_href,
    unread: row.unread !== 0,
    createdAt: row.created_at,
  });
}

export function isNotificationHere(
  item: NotificationItem,
  options: NotificationListOptions,
): boolean {
  if (options.currentTargetId) {
    return item.targetId === options.currentTargetId;
  }
  if (options.currentNamespace) {
    return item.namespace === options.currentNamespace;
  }
  return false;
}
