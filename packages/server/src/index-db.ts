import { rmSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  NotificationItemSchema,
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
import { ensureDir, readJsonIfExists, writeJsonAtomic } from "./fs-utils.ts";
import {
  BROWSE_SEARCH_SQL,
  CountRowSchema,
  CurationFileSchema,
  CurationTierSchema,
  FTS_SEARCH_SQL,
  SCHEMA_SQL,
  buildFtsMatchQuery,
  buildFtsTitleAllQuery,
  buildFtsTitleAnyQuery,
  escapeSqlLike,
  extractQueryTokens,
  isNotificationHere,
  rowToNotification,
  rowToSearchHit,
} from "./index-db-queries.ts";
import type {
  CurationTier,
  NotificationListOptions,
} from "./index-db-queries.ts";

export type { CurationTier, NotificationListOptions };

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
      .run(doc.id, doc.title, doc.subtitle ?? "", doc.body, doc.tags.join(" "));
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

  upsertNotification(rawItem: NotificationItem): NotificationItem {
    const item = NotificationItemSchema.parse(rawItem);
    this.db
      .prepare(
        `INSERT OR REPLACE INTO notifications (
          id, provider_id, namespace, target_id, title, summary,
          category, href, fallback_href, unread, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        item.id,
        item.providerId,
        item.namespace,
        item.targetId,
        item.title,
        item.summary,
        item.category,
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
          category, href, fallback_href, unread, created_at
        FROM notifications
        WHERE (? = 0 OR unread = 1)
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
        .prepare("SELECT COUNT(*) AS cnt FROM notifications WHERE unread = 1")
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
