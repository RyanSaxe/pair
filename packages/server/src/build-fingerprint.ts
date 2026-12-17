import { createHash } from "node:crypto";
import { readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface ResolveBuildHashOptions {
  readonly buildHash?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly entrypointPath?: string;
  readonly moduleUrl?: string;
}

function toFilePath(input: string): string {
  if (input.startsWith("file://")) {
    return fileURLToPath(input);
  }
  return path.resolve(input);
}

function safeRealpath(filePath: string): string {
  try {
    return realpathSync(filePath);
  } catch {
    return path.resolve(filePath);
  }
}

function isSourceTsFile(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  return lower.endsWith(".ts") || lower.endsWith(".tsx");
}

function isDirectory(dirPath: string): boolean {
  try {
    return statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

function isDistAssetFile(filename: string): boolean {
  const lower = filename.toLowerCase();
  return lower.endsWith(".js") || lower.endsWith(".css");
}

function findEnclosingDistDir(targetPath: string): string | null {
  let current = isDirectory(targetPath) ? targetPath : path.dirname(targetPath);
  while (current.length > 0) {
    if (path.basename(current) === "dist") {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  return null;
}

function collectChildDistDirs(
  parentDir: string,
  filterPrefix?: string,
): string[] {
  let entries: string[];
  try {
    entries = readdirSync(parentDir);
  } catch {
    return [];
  }
  const results: string[] = [];
  for (const name of entries) {
    if (filterPrefix && name !== "pair" && !name.startsWith(filterPrefix)) {
      continue;
    }
    const candidate = path.join(parentDir, name, "dist");
    if (isDirectory(candidate)) {
      results.push(safeRealpath(candidate));
    }
  }
  return results;
}

function discoverRelevantDistDirs(distDir: string): string[] {
  const found = new Set<string>([safeRealpath(distDir)]);
  const pkgDir = path.dirname(distDir);
  const parentDir = path.dirname(pkgDir);
  const parentName = path.basename(parentDir);

  if (parentName === "packages") {
    for (const dir of collectChildDistDirs(parentDir)) {
      found.add(dir);
    }
  } else if (parentName === "@ryansaxe") {
    for (const dir of collectChildDistDirs(parentDir, "pair-")) {
      found.add(dir);
    }
  }

  const nestedScope = path.join(pkgDir, "node_modules", "@ryansaxe");
  if (isDirectory(nestedScope)) {
    for (const dir of collectChildDistDirs(nestedScope, "pair-")) {
      found.add(dir);
    }
  }

  return [...found].toSorted((a, b) => a.localeCompare(b));
}

function collectDistAssets(dir: string, relPrefix = ""): string[] | null {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return null;
  }
  names.sort((a, b) => a.localeCompare(b));
  const files: string[] = [];
  for (const name of names) {
    const fullPath = path.join(dir, name);
    const relPath = relPrefix ? `${relPrefix}/${name}` : name;
    if (isDirectory(fullPath)) {
      const nested = collectDistAssets(fullPath, relPath);
      if (nested === null) return null;
      files.push(...nested);
    } else if (isDistAssetFile(name)) {
      files.push(relPath);
    }
  }
  return files;
}

function hashDistDir(
  hash: ReturnType<typeof createHash>,
  distDir: string,
): number | null {
  const relFiles = collectDistAssets(distDir);
  if (relFiles === null) return null;
  const pkgLabel = path.basename(path.dirname(distDir));
  let count = 0;
  for (const relPath of relFiles) {
    let bytes: Buffer;
    try {
      bytes = readFileSync(path.join(distDir, ...relPath.split("/")));
    } catch {
      return null;
    }
    hash.update(pkgLabel);
    hash.update("/");
    hash.update(relPath);
    hash.update("\0");
    hash.update(bytes);
    hash.update("\0");
    count += 1;
  }
  return count;
}

export function computeDiskBuildHash(entrypointPath?: string): string {
  const rawPath = entrypointPath ?? fileURLToPath(import.meta.url);
  const resolved = safeRealpath(toFilePath(rawPath));
  if (isSourceTsFile(resolved)) {
    return "";
  }
  const distDir = findEnclosingDistDir(resolved);
  if (!distDir) {
    return "";
  }
  const distDirs = discoverRelevantDistDirs(distDir);
  const hash = createHash("sha256");
  let hashedFiles = 0;
  for (const dir of distDirs) {
    const count = hashDistDir(hash, dir);
    if (count === null) {
      return "";
    }
    hashedFiles += count;
  }
  return hashedFiles > 0 ? hash.digest("hex").slice(0, 12) : "";
}

export function computeRuntimeBuildHash(moduleUrl?: string): string {
  return computeDiskBuildHash(moduleUrl ?? import.meta.url);
}

export function resolveEffectiveBuildHash(
  options: ResolveBuildHashOptions = {},
): string {
  if (options.buildHash !== undefined) {
    return options.buildHash.trim();
  }
  const override = options.env?.PAIR_BUILD_HASH_OVERRIDE?.trim();
  if (override) {
    return override;
  }
  if (options.entrypointPath) {
    const entryHash = computeDiskBuildHash(options.entrypointPath);
    if (entryHash.length > 0) {
      return entryHash;
    }
  }
  return computeRuntimeBuildHash(options.moduleUrl);
}
