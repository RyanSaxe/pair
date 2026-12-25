import { constants as fsConstants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { getErrorCode } from "./process.ts";

export type JsonObject = Record<string, unknown>;

const READONLY_ERR_CODES = new Set(["EACCES", "EROFS", "EPERM"]);

export function isRecord(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function cloneJsonObject(value: unknown): JsonObject {
  return isRecord(value) ? { ...value } : {};
}

export async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.lstat(targetPath);
    return true;
  } catch (err) {
    if (getErrorCode(err) === "ENOENT") return false;
    throw err;
  }
}

export async function readJsonConfig(
  configPath: string,
): Promise<
  | { readonly ok: true; readonly data: JsonObject }
  | { readonly ok: false; readonly detail: string }
> {
  let raw: string;
  try {
    raw = await fs.readFile(configPath, "utf8");
  } catch (err) {
    if (getErrorCode(err) === "ENOENT") return { ok: true, data: {} };
    return {
      ok: false,
      detail: `Cannot read ${configPath} (${getErrorCode(err) ?? "ERR"}).`,
    };
  }
  if (raw.trim().length === 0) return { ok: true, data: {} };
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed)
      ? { ok: true, data: parsed }
      : { ok: false, detail: `${configPath} must contain a JSON object.` };
  } catch {
    return {
      ok: false,
      detail: `${configPath} is not valid JSON. Update it manually.`,
    };
  }
}

export async function checkReadonlySymlink(
  targetPath: string,
): Promise<{ readonly isSymlink: boolean; readonly readonly: boolean }> {
  try {
    const stat = await fs.lstat(targetPath);
    if (!stat.isSymbolicLink()) return { isSymlink: false, readonly: false };
    const targetStat = await fs.stat(targetPath);
    if ((targetStat.mode & 0o222) === 0) {
      return { isSymlink: true, readonly: true };
    }
    await fs.access(targetPath, fsConstants.W_OK);
    return { isSymlink: true, readonly: false };
  } catch (err) {
    return getErrorCode(err) === "ENOENT"
      ? { isSymlink: false, readonly: false }
      : { isSymlink: true, readonly: true };
  }
}

export async function writeJsonConfigSafe(
  configPath: string,
  data: JsonObject,
): Promise<
  { readonly ok: true } | { readonly ok: false; readonly detail: string }
> {
  const linkInfo = await checkReadonlySymlink(configPath);
  const readonlyMsg = `${configPath} is a read-only symlink (for example, managed by Nix). Configure it manually using the snippet.`;
  if (linkInfo.readonly) return { ok: false, detail: readonlyMsg };
  try {
    const writeTarget = linkInfo.isSymlink
      ? await fs.realpath(configPath)
      : configPath;
    await fs.mkdir(path.dirname(writeTarget), { recursive: true });
    await fs.writeFile(
      writeTarget,
      `${JSON.stringify(data, null, 2)}\n`,
      "utf8",
    );
    return { ok: true };
  } catch (err) {
    const code = getErrorCode(err);
    if (code && READONLY_ERR_CODES.has(code)) {
      return {
        ok: false,
        detail: linkInfo.isSymlink
          ? readonlyMsg
          : `Cannot write ${configPath} (${code}). Configure it manually using the snippet.`,
      };
    }
    throw err;
  }
}
