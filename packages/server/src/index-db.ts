import { rmSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  NotificationItemSchema,
  SEARCH_SNIPPET_MARK_CLOSE,
  SEARCH_SNIPPET_MARK_OPEN,
  SearchDocumentSchema,
  SearchTierSchema,
} from "@ryansaxe/pair-protocol";
import type {
  NotificationItem,
  SearchDocument,
  SearchHit,
  SearchQuery,
  SearchTier,
} from "@ryansaxe/pair-protocol";
import { z } from "zod";
import { ensureDir, readJsonIfExists, writeJsonAtomic } from "./fs-utils.ts";

export type CurationTier = "pinned" | "excluded";

const CurationTierSchema = z.enum(["pinned", "excluded"]);
const CurationFileSchema = z.record(z.string().min(1), CurationTierSchema);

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
  attention: z.string().nullable(),
  group_key: z.string().nullable(),
  thread_id: z.string().nullable(),
  status_label: z.string().nullable(),
  href: z.string(),
  fallback_href: z.string(),
  unread: z.number(),
  created_at: z.string(),
});

const NOTIFICATION_MIGRATION_COLUMNS = [
  "attention",
  "group_key",
  "thread_id",
  "status_label",
] as const;

const TagsArraySchema = z.array(z.string());
const CountRowSchema = z.object({ cnt: z.number() });

export interface NotificationListOptions {
  readonly currentTargetId?: string;
  readonly currentNamespace?: string;
  readonly unreadOnly?: boolean;
  readonly limit?: number;
}

const SCHEMA_SQL = `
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
  attention TEXT,
  group_key TEXT,
  thread_id TEXT,
  status_label TEXT,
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

const BROWSE_SEARCH_SQL = `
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

const FTS_SEARCH_SQL = `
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
    snippet(search_fts, 3, '${SEARCH_SNIPPET_MARK_OPEN}', '${SEARCH_SNIPPET_MARK_CLOSE}', '...', 16) AS snippet,
    bm25(search_fts, 0.0, 10.0, 3.0, 1.0, 1.0) AS bm25_score
  FROM search_fts
  JOIN search_docs d ON d.id = search_fts.id
  LEFT JOIN search_curation c ON c.id = d.id
  WHERE search_fts MATCH ?
    AND (? = 1 OR COALESCE(c.tier, d.tier) != 'excluded')
    AND (? IS NULL OR d.namespace = ?)
  ORDER BY tier_rank ASC, title_rank ASC, bm25_score ASC, d.updated_at DESC
  LIMIT ?`;

function stripSearchSentinels(text: string): string {
  return text
    .replaceAll(SEARCH_SNIPPET_MARK_OPEN, "")
    .replaceAll(SEARCH_SNIPPET_MARK_CLOSE, "");
}

function extractQueryTokens(text: string): string[] {
  return text
    .trim()
    .split(/[^\p{L}\p{N}_]+/u)
    .filter((token) => token.length > 0);
}

function buildFtsMatchQuery(tokens: readonly string[]): string | null {
  if (tokens.length === 0) return null;
  return tokens.map((token) => `"${token}"*`).join(" ");
}

function buildFtsTitleAllQuery(tokens: readonly string[]): string {
  return tokens.map((token) => `title:"${token}"*`).join(" ");
}

function buildFtsTitleAnyQuery(tokens: readonly string[]): string {
  return `title:(${tokens.map((token) => `"${token}"*`).join(" OR ")})`;
}

function escapeSqlLike(value: string): string {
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

function rowToSearchHit(rawRow: unknown): SearchHit {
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

function ensureNotificationColumns(db: DatabaseSync): void {
  const existing = new Set<string>();
  for (const row of db.prepare("PRAGMA table_info(notifications)").all()) {
    if (typeof row === "object" && row !== null) {
      const name: unknown = Reflect.get(row, "name");
      if (typeof name === "string") existing.add(name);
    }
  }
  for (const col of NOTIFICATION_MIGRATION_COLUMNS) {
    if (!existing.has(col)) {
      db.exec(`ALTER TABLE notifications ADD COLUMN ${col} TEXT`);
    }
  }
}

function rowToNotification(rawRow: unknown): NotificationItem {
  const row = NotificationRowSchema.parse(rawRow);
  return NotificationItemSchema.parse({
    id: row.id,
    providerId: row.provider_id,
    namespace: row.namespace,
    targetId: row.target_id,
    title: row.title,
    summary: row.summary,
    category: row.category,
    ...(row.attention === null ? {} : { attention: row.attention }),
    ...(row.group_key === null ? {} : { groupKey: row.group_key }),
    ...(row.thread_id === null ? {} : { threadId: row.thread_id }),
    ...(row.status_label === null ? {} : { statusLabel: row.status_label }),
    href: row.href,
    fallbackHref: row.fallback_href,
    unread: row.unread !== 0,
    createdAt: row.created_at,
  });
}

function isNotificationHere(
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

export interface NotificationListResult {
  readonly items: NotificationItem[];
  readonly here: NotificationItem[];
  readonly elsewhere: NotificationItem[];
  readonly unreadCount: number;
}

export interface RebuildIndexInput {
  readonly documents: readonly SearchDocument[];
  readonly notifications: readonly NotificationItem[];
}

export type RebuildSource = () => RebuildIndexInput;

export class PairIndexDb {
  readonly stateDir: string;
  readonly dbPath: string;
  readonly curationPath: string;
  private db: DatabaseSync;
  private rebuildSource: RebuildSource | null = null;

  constructor(stateDir: string, rebuildSource?: RebuildSource) {
    this.stateDir = path.resolve(stateDir);
    this.dbPath = path.join(this.stateDir, "cache", "index.sqlite");
    this.curationPath = path.join(this.stateDir, "search-curation.json");
    this.rebuildSource = rebuildSource ?? null;
    this.db = this.openFreshConnection();
    this.syncCurationFromDisk();
  }

  setRebuildSource(source: RebuildSource): void {
    this.rebuildSource = source;
  }

  private openFreshConnection(): DatabaseSync {
    ensureDir(path.dirname(this.dbPath));
    let db: DatabaseSync | null = null;
    try {
      db = new DatabaseSync(this.dbPath);
      db.exec(SCHEMA_SQL);
      ensureNotificationColumns(db);
      return db;
    } catch {
      try {
        db?.close();
      } catch {
        // Ignore close failure on corrupted handle.
      }
      for (const suffix of ["", "-wal", "-shm"]) {
        rmSync(`${this.dbPath}${suffix}`, { force: true });
      }
      const fresh = new DatabaseSync(this.dbPath);
      fresh.exec(SCHEMA_SQL);
      return fresh;
    }
  }

  close(): void {
    try {
      this.db.close();
    } catch {
      // Ignore already-closed handles.
    }
  }

  loadCurationMap(): Record<string, CurationTier> {
    const raw = readJsonIfExists(this.curationPath);
    if (raw === null) return {};
    return CurationFileSchema.parse(raw);
  }

  listPinnedIds(): string[] {
    const rows = this.db
      .prepare("SELECT id FROM search_curation WHERE tier = 'pinned'")
      .all();
    const out: string[] = [];
    for (const row of rows) {
      if (typeof row === "object" && row !== null) {
        const id: unknown = Reflect.get(row, "id");
        if (typeof id === "string" && id.length > 0) out.push(id);
      }
    }
    return out;
  }

  private syncCurationFromDisk(): void {
    const map = this.loadCurationMap();
    const now = new Date().toISOString();
    const stmt = this.db.prepare(
      `INSERT OR REPLACE INTO search_curation (id, tier, updated_at)
       VALUES (?, ?, ?)`,
    );
    for (const [id, tier] of Object.entries(map)) {
      stmt.run(id, tier, now);
    }
  }

  setCuration(docId: string, tier: CurationTier | null): CurationTier | null {
    const map = this.loadCurationMap();
    if (tier === null) {
      delete map[docId];
      writeJsonAtomic(this.curationPath, map);
      this.db.prepare("DELETE FROM search_curation WHERE id = ?").run(docId);
      return null;
    }
    const validTier = CurationTierSchema.parse(tier);
    map[docId] = validTier;
    writeJsonAtomic(this.curationPath, map);
    this.db
      .prepare(
        `INSERT OR REPLACE INTO search_curation (id, tier, updated_at)
         VALUES (?, ?, ?)`,
      )
      .run(docId, validTier, new Date().toISOString());
    return validTier;
  }

  private runInTransaction(work: () => void): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      work();
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  upsertDocuments(docs: readonly SearchDocument[]): void {
    if (docs.length === 0) return;
    this.runInTransaction(() => {
      for (const doc of docs) {
        this.upsertDocument(doc);
      }
    });
  }

  upsertDocument(rawDoc: SearchDocument): SearchDocument {
    const doc = SearchDocumentSchema.parse(rawDoc);
    this.db
      .prepare(
        `INSERT OR REPLACE INTO search_docs (
          id, provider_id, namespace, target_id, title, subtitle,
          body, href, tier, tags_json, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        doc.id,
        doc.providerId,
        doc.namespace,
        doc.targetId,
        doc.title,
        doc.subtitle ?? null,
        doc.body,
        doc.href,
        doc.tier,
        JSON.stringify(doc.tags),
        doc.updatedAt,
      );
    this.db.prepare("DELETE FROM search_fts WHERE id = ?").run(doc.id);
    this.db
      .prepare(
        `INSERT INTO search_fts (id, title, subtitle, body, tags)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(
        doc.id,
        stripSearchSentinels(doc.title),
        stripSearchSentinels(doc.subtitle ?? ""),
        stripSearchSentinels(doc.body),
        stripSearchSentinels(doc.tags.join(" ")),
      );
    return doc;
  }

  deleteDocument(id: string): void {
    this.db.prepare("DELETE FROM search_docs WHERE id = ?").run(id);
    this.db.prepare("DELETE FROM search_fts WHERE id = ?").run(id);
  }

  updateDocumentTier(id: string, tier: SearchTier): void {
    const validTier = SearchTierSchema.parse(tier);
    this.db
      .prepare("UPDATE search_docs SET tier = ? WHERE id = ?")
      .run(validTier, id);
  }

  search(query: SearchQuery): SearchHit[] {
    const tokens = extractQueryTokens(query.text);
    const ftsQuery = buildFtsMatchQuery(tokens);
    const includeExcluded = query.includeExcluded ? 1 : 0;
    const namespace = query.namespace ?? null;
    const limit = query.limit ?? 50;

    if (ftsQuery === null) {
      const rows = this.db
        .prepare(BROWSE_SEARCH_SQL)
        .all(includeExcluded, namespace, namespace, limit);
      return rows.map((row) => rowToSearchHit(row));
    }

    const normalizedLower = query.text
      .trim()
      .replace(/\s+/g, " ")
      .toLowerCase();
    const escapedLike = escapeSqlLike(normalizedLower);
    const rows = this.db
      .prepare(FTS_SEARCH_SQL)
      .all(
        normalizedLower,
        `${escapedLike}%`,
        `%${escapedLike}%`,
        buildFtsTitleAllQuery(tokens),
        buildFtsTitleAnyQuery(tokens),
        ftsQuery,
        includeExcluded,
        namespace,
        namespace,
        limit,
      );
    return rows.map((row) => rowToSearchHit(row));
  }

  upsertNotifications(items: readonly NotificationItem[]): void {
    if (items.length === 0) return;
    this.runInTransaction(() => {
      for (const item of items) {
        this.upsertNotification(item);
      }
    });
  }

  upsertNotification(rawItem: NotificationItem): NotificationItem {
    const item = NotificationItemSchema.parse(rawItem);
    this.db
      .prepare(
        `INSERT OR REPLACE INTO notifications (
          id, provider_id, namespace, target_id, title, summary,
          category, attention, group_key, thread_id, status_label,
          href, fallback_href, unread, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        item.id,
        item.providerId,
        item.namespace,
        item.targetId,
        item.title,
        item.summary,
        item.category,
        item.attention ?? null,
        item.groupKey ?? null,
        item.threadId ?? null,
        item.statusLabel ?? null,
        item.href,
        item.fallbackHref,
        item.unread ? 1 : 0,
        item.createdAt,
      );
    return item;
  }

  markRead(id: string): boolean {
    const res = this.db
      .prepare("UPDATE notifications SET unread = 0 WHERE id = ?")
      .run(id);
    return Number(res.changes) > 0;
  }

  listNotifications(
    options: NotificationListOptions = {},
  ): NotificationListResult {
    const unreadOnly = options.unreadOnly ? 1 : 0;
    const limit = options.limit ?? 100;
    const rows = this.db
      .prepare(
        `SELECT
          id, provider_id, namespace, target_id, title, summary,
          category, attention, group_key, thread_id, status_label,
          href, fallback_href, unread, created_at
        FROM notifications
        WHERE (? = 0 OR (unread = 1 AND COALESCE(attention, '') != 'quiet'))
        ORDER BY unread DESC, created_at DESC
        LIMIT ?`,
      )
      .all(unreadOnly, limit);
    const items = rows.map((row) => rowToNotification(row));
    const here: NotificationItem[] = [];
    const elsewhere: NotificationItem[] = [];
    for (const item of items) {
      if (isNotificationHere(item, options)) {
        here.push(item);
      } else {
        elsewhere.push(item);
      }
    }
    const countRow = CountRowSchema.parse(
      this.db
        .prepare(
          "SELECT COUNT(*) AS cnt FROM notifications WHERE unread = 1 AND COALESCE(attention, '') != 'quiet'",
        )
        .get(),
    );
    return { items, here, elsewhere, unreadCount: countRow.cnt };
  }

  private tryRemoveDbFiles(): boolean {
    try {
      rmSync(this.dbPath, { force: true });
      rmSync(`${this.dbPath}-wal`, { force: true });
      rmSync(`${this.dbPath}-shm`, { force: true });
      return true;
    } catch (error) {
      const code =
        typeof error === "object" && error !== null
          ? Reflect.get(error, "code")
          : undefined;
      if (code === "EPERM" || code === "EBUSY") {
        return false;
      }
      throw error;
    }
  }

  rebuild(input?: RebuildIndexInput): void {
    const resolved = input ??
      this.rebuildSource?.() ?? {
        documents: [],
        notifications: [],
      };
    this.close();
    const removed = this.tryRemoveDbFiles();
    this.db = this.openFreshConnection();
    this.db.exec("BEGIN");
    try {
      if (!removed) {
        this.db.exec(
          "DELETE FROM search_docs; DELETE FROM search_fts; DELETE FROM notifications;",
        );
      }
      this.syncCurationFromDisk();
      for (const doc of resolved.documents) {
        this.upsertDocument(doc);
      }
      for (const notif of resolved.notifications) {
        this.upsertNotification(notif);
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
}
