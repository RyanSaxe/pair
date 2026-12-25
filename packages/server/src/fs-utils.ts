import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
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
  if (SAFE_ID_RE.test(value)) {
    return value;
  }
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
  if (raw === null) return null;
  return JSON.parse(raw);
}

export function listDirNames(dirPath: string): string[] {
  try {
    return readdirSync(dirPath);
  } catch (error) {
    if (isEnoent(error)) return [];
    throw error;
  }
}

export function readJsonRecords<T>(
  dirPath: string,
  selectPath: (entry: string) => string | null,
  parse: (raw: unknown) => T,
): T[] {
  const items: T[] = [];
  for (const entry of listDirNames(dirPath)) {
    const filePath = selectPath(entry);
    if (filePath === null) continue;
    const raw = readJsonIfExists(filePath);
    if (raw !== null) items.push(parse(raw));
  }
  return items;
}
