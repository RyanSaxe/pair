/**
 * Discovery, metadata extraction, and cache fingerprinting for user-provided
 * custom TSX components under `$PAIR_CONFIG_DIR/components/` (or
 * `componentsDir` in `config.json`).
 */
import { createHash } from "node:crypto";
import type { Dirent } from "node:fs";
import { access, readdir, readFile, stat } from "node:fs/promises";
import { basename, extname, join, resolve, sep } from "node:path";

const COMPONENT_EXTS = [".tsx", ".ts", ".jsx", ".js"] as const;
const COMPONENT_EXT_SET = new Set<string>(COMPONENT_EXTS);
const SAFE_COMPONENT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export const CUSTOM_COMPONENT_PREFIX = "@/components/";

export interface CustomComponentEntry {
  name: string;
  importPath: string;
  entryPath: string;
  cssPaths: string[];
  hasDefaultExport: boolean;
}

interface BuildEntryInput {
  name: string;
  entryPath: string;
  cssCandidates: readonly string[];
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

function isWithinDir(parentDir: string, candidatePath: string): boolean {
  const base = resolve(parentDir);
  const target = resolve(candidatePath);
  return target === base || target.startsWith(`${base}${sep}`);
}

async function collectAutoCssPaths(
  entrySource: string,
  candidates: readonly string[],
): Promise<string[]> {
  const checks = await Promise.all(
    candidates.map(async (candidate) => ({
      candidate,
      exists: await fileExists(candidate),
    })),
  );
  return checks
    .filter(({ candidate, exists }) => {
      if (!exists) return false;
      const base = basename(candidate);
      const importPattern = new RegExp(
        `import\\s+(?:[^'"]*from\\s+)?['"]\\.\\/${base.replaceAll(".", "\\.")}['"]`,
      );
      return !importPattern.test(entrySource);
    })
    .map(({ candidate }) => candidate);
}

async function buildEntryFromFile(
  input: BuildEntryInput,
): Promise<CustomComponentEntry> {
  const source = await readFile(input.entryPath, "utf8");
  const cssPaths = await collectAutoCssPaths(source, input.cssCandidates);
  return {
    name: input.name,
    importPath: `${CUSTOM_COMPONENT_PREFIX}${input.name}`,
    entryPath: input.entryPath,
    cssPaths,
    hasDefaultExport: /\bexport\s+default\b/.test(source),
  };
}

async function discoverDirectoryComponent(
  componentsDir: string,
  dirName: string,
): Promise<CustomComponentEntry | null> {
  if (!SAFE_COMPONENT_NAME.test(dirName)) return null;
  const dirPath = join(componentsDir, dirName);
  const candidates = COMPONENT_EXTS.map((ext) => join(dirPath, `index${ext}`));
  const checks = await Promise.all(candidates.map((p) => fileExists(p)));
  const entryPath = candidates.find((_, idx) => checks[idx]);
  if (!entryPath) return null;
  return buildEntryFromFile({
    name: dirName,
    entryPath,
    cssCandidates: [
      join(dirPath, "index.css"),
      join(dirPath, "styles.css"),
      join(dirPath, `${dirName}.css`),
    ],
  });
}

async function discoverDirent(
  componentsDir: string,
  dirent: Dirent,
): Promise<CustomComponentEntry | null> {
  if (dirent.name.startsWith(".")) return null;
  if (dirent.isDirectory()) {
    return discoverDirectoryComponent(componentsDir, dirent.name);
  }
  if (
    !dirent.isFile() ||
    dirent.name.endsWith(".d.ts") ||
    /\.(test|spec)\.[jt]sx?$/i.test(dirent.name)
  ) {
    return null;
  }
  const ext = extname(dirent.name);
  if (!COMPONENT_EXT_SET.has(ext)) return null;
  const name = dirent.name.slice(0, -ext.length);
  if (!SAFE_COMPONENT_NAME.test(name)) return null;
  return buildEntryFromFile({
    name,
    entryPath: join(componentsDir, dirent.name),
    cssCandidates: [join(componentsDir, `${name}.css`)],
  });
}

export async function discoverCustomComponents(
  componentsDir: string,
): Promise<CustomComponentEntry[]> {
  let entries: Dirent[];
  try {
    entries = await readdir(componentsDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const sorted = [...entries].toSorted((a, b) => a.name.localeCompare(b.name));
  const discovered = await Promise.all(
    sorted.map((dirent) => discoverDirent(componentsDir, dirent)),
  );
  const byName = new Map<string, CustomComponentEntry>();
  for (const item of discovered) {
    if (item && !byName.has(item.name)) {
      byName.set(item.name, item);
    }
  }
  return [...byName.values()].toSorted((a, b) => a.name.localeCompare(b.name));
}

export async function resolveCustomComponentSpecifier(
  componentsDir: string,
  specifier: string,
): Promise<{
  component: CustomComponentEntry | null;
  available: CustomComponentEntry[];
}> {
  const available = await discoverCustomComponents(componentsDir);
  if (!specifier.startsWith(CUSTOM_COMPONENT_PREFIX)) {
    return { component: null, available };
  }
  const rawName = specifier.slice(CUSTOM_COMPONENT_PREFIX.length);
  if (!SAFE_COMPONENT_NAME.test(rawName)) {
    return { component: null, available };
  }
  const match = available.find((entry) => entry.name === rawName) ?? null;
  if (match && !isWithinDir(componentsDir, match.entryPath)) {
    return { component: null, available };
  }
  return { component: match, available };
}

export async function fingerprintCustomComponentsDir(
  componentsDir: string,
): Promise<string> {
  const components = await discoverCustomComponents(componentsDir);
  if (components.length === 0) return "none";
  const allPaths = components.flatMap((item) => [
    item.entryPath,
    ...item.cssPaths,
  ]);
  const stats = await Promise.all(
    allPaths.map(async (filePath) => {
      const info = await stat(filePath).catch(() => null);
      return `${filePath}:${info?.mtimeMs ?? 0}:${info?.size ?? 0}`;
    }),
  );
  const hash = createHash("sha256");
  hash.update(components.map((item) => item.name).join(","));
  hash.update("|");
  hash.update(stats.join("|"));
  return hash.digest("hex").slice(0, 16);
}
