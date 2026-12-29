import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { getErrorCode } from "@ryansaxe/pair-wake";

const SAFE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

export class InvalidIdError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidIdError";
  }
}

export function assertSafeId(value: string, label = "id"): string {
  if (SAFE_ID_RE.test(value)) return value;
  throw new InvalidIdError(`Invalid ${label}: "${value}".`);
}

export function isSafeId(value: string): boolean {
  return SAFE_ID_RE.test(value);
}

export function ensureDir(dirPath: string): void {
  mkdirSync(dirPath, { recursive: true });
}

export function writeFileAtomic(
  filePath: string,
  content: string,
  mode?: number,
): void {
  ensureDir(path.dirname(filePath));
  const tmpPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmpPath, content, {
      encoding: "utf8",
      ...(mode === undefined ? {} : { mode }),
    });
    renameSync(tmpPath, filePath);
  } catch (error) {
    rmSync(tmpPath, { force: true });
    throw error;
  }
}

export function writeJsonAtomic(
  filePath: string,
  value: unknown,
  mode?: number,
): void {
  writeFileAtomic(filePath, `${JSON.stringify(value, null, 2)}\n`, mode);
}

export function isEnoent(error: unknown): boolean {
  return getErrorCode(error) === "ENOENT";
}

export function readTextIfExists(filePath: string): string | null {
  try {
    return readFileSync(filePath, "utf8");
  } catch (error) {
    if (isEnoent(error)) return null;
    throw error;
  }
}

export function readJsonIfExists(filePath: string): unknown {
  const raw = readTextIfExists(filePath);
  return raw === null ? null : JSON.parse(raw);
}

export function listDirNames(dirPath: string): string[] {
  try {
    return readdirSync(dirPath);
  } catch (error) {
    if (isEnoent(error)) return [];
    throw error;
  }
}

const DEFAULT_JSON_CACHE_MAX = 1024;

interface FileStamp {
  readonly ino: bigint;
  readonly mtimeNs: bigint;
  readonly size: bigint;
}

interface CachedJsonEntry<T> extends FileStamp {
  readonly value: T;
}

function statFileStamp(filePath: string): FileStamp | null {
  try {
    return statSync(filePath, { bigint: true });
  } catch (error) {
    if (isEnoent(error)) return null;
    throw error;
  }
}

export class JsonFileCache<T> {
  private readonly entries = new Map<string, CachedJsonEntry<T>>();
  private readonly parse: (raw: unknown) => T;
  private readonly maxEntries: number;

  constructor(
    parse: (raw: unknown) => T,
    maxEntries: number = DEFAULT_JSON_CACHE_MAX,
  ) {
    this.parse = parse;
    this.maxEntries = maxEntries;
  }

  private putStamped(filePath: string, info: FileStamp, value: T): void {
    this.entries.delete(filePath);
    if (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    this.entries.set(filePath, {
      ino: info.ino,
      mtimeNs: info.mtimeNs,
      size: info.size,
      value,
    });
  }

  read(filePath: string): T | null {
    const info = statFileStamp(filePath);
    if (!info) {
      this.entries.delete(filePath);
      return null;
    }
    const cached = this.entries.get(filePath);
    if (
      cached &&
      cached.ino === info.ino &&
      cached.mtimeNs === info.mtimeNs &&
      cached.size === info.size
    ) {
      return cached.value;
    }
    const raw = readJsonIfExists(filePath);
    if (raw === null) {
      this.entries.delete(filePath);
      return null;
    }
    const value = this.parse(raw);
    this.putStamped(filePath, info, value);
    return value;
  }

  /** Write-through cache population after atomic disk write (avoids immediate re-read). */
  set(filePath: string, value: T): void {
    const info = statFileStamp(filePath);
    if (info) this.putStamped(filePath, info, value);
    else this.entries.delete(filePath);
  }

  /** Atomically writes JSON to disk and populates the cache in one step. */
  write(filePath: string, value: T, mode?: number): T {
    writeJsonAtomic(filePath, value, mode);
    this.set(filePath, value);
    return value;
  }

  readRecords(
    dirPath: string,
    selectPath: (entry: string) => string | null,
  ): T[] {
    const items: T[] = [];
    for (const entry of listDirNames(dirPath)) {
      const filePath = selectPath(entry);
      if (filePath === null) continue;
      const item = this.read(filePath);
      if (item !== null) items.push(item);
    }
    return items;
  }

  invalidate(filePath: string): void {
    this.entries.delete(filePath);
  }
}
