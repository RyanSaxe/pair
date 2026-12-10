/**
 * Discovery, metadata extraction, cache fingerprinting, and MCP instruction
 * formatting for user-provided custom TSX components under
 * `~/.config/pair-mcp/components/` (or `componentsDir` in `config.json`).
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
  exports: string[];
  hasDefaultExport: boolean;
  summary?: string;
  propsSignature?: string;
}

interface BuildEntryInput {
  name: string;
  entryPath: string;
  cssCandidates: readonly string[];
  docPath: string;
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

function collectExportListNames(source: string, names: Set<string>): void {
  for (const match of source.matchAll(/\bexport\s+\{([^}]+)\}/g)) {
    const block = match[1] ?? "";
    for (const rawItem of block.split(",")) {
      const item = rawItem.trim();
      if (!item || item.startsWith("type ")) continue;
      const parts = item.split(/\s+as\s+/);
      const exported = (parts[1] ?? parts[0] ?? "").trim();
      if (exported) names.add(exported);
    }
  }
}

function extractExports(source: string): {
  exports: string[];
  hasDefaultExport: boolean;
} {
  const names = new Set<string>();
  const hasDefaultExport = /\bexport\s+default\b/.test(source);
  if (hasDefaultExport) names.add("default");

  for (const match of source.matchAll(
    /\bexport\s+(?:async\s+)?(?:function|const|let|var|class)\s+([A-Za-z_$][A-Za-z0-9_$]*)/g,
  )) {
    if (match[1]) names.add(match[1]);
  }
  collectExportListNames(source, names);
  return { exports: [...names], hasDefaultExport };
}

function cleanDocBlock(raw: string): string | undefined {
  const lines = raw
    .split("\n")
    .map((line) => line.replace(/^\s*\*?\s?/, "").trim())
    .filter((line) => line.length > 0 && !line.startsWith("@"));
  if (lines.length === 0) return undefined;
  const joined = lines.join(" ").replace(/\s+/g, " ").trim();
  return joined.length > 180 ? `${joined.slice(0, 177)}...` : joined;
}

function extractMarkdownSummary(markdown: string): string | undefined {
  const lines = markdown
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));
  if (lines.length === 0) return undefined;
  const text = lines.slice(0, 2).join(" ").replace(/\s+/g, " ").trim();
  return text.length > 180 ? `${text.slice(0, 177)}...` : text;
}

function extractPropsSignature(source: string): string | undefined {
  const match =
    /\b(?:export\s+)?interface\s+[A-Za-z0-9_]*Props\s*\{([^}]{1,280})\}/.exec(
      source,
    );
  const body = match?.[1];
  if (!body) return undefined;
  const compact = body
    .split("\n")
    .map((line) => line.replace(/\/\/.*$/, "").trim())
    .filter((line) => line.length > 0)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  if (!compact) return undefined;
  return `{ ${compact.length > 160 ? `${compact.slice(0, 157)}...` : compact} }`;
}

async function readOptionalSummary(
  source: string,
  docPath: string,
): Promise<string | undefined> {
  if (await fileExists(docPath)) {
    const md = await readFile(docPath, "utf8").catch(() => "");
    const fromMd = extractMarkdownSummary(md);
    if (fromMd) return fromMd;
  }
  const jsDoc = /^\s*\/\*\*([\s\S]*?)\*\//.exec(source);
  return jsDoc?.[1] ? cleanDocBlock(jsDoc[1]) : undefined;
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
  const { exports, hasDefaultExport } = extractExports(source);
  const [cssPaths, summary] = await Promise.all([
    collectAutoCssPaths(source, input.cssCandidates),
    readOptionalSummary(source, input.docPath),
  ]);
  const propsSignature = extractPropsSignature(source);
  return {
    name: input.name,
    importPath: `${CUSTOM_COMPONENT_PREFIX}${input.name}`,
    entryPath: input.entryPath,
    cssPaths,
    exports,
    hasDefaultExport,
    ...(summary ? { summary } : {}),
    ...(propsSignature ? { propsSignature } : {}),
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
    docPath: join(dirPath, "README.md"),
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
    docPath: join(componentsDir, `${name}.md`),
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

export function formatCustomComponentsInstructions(
  components: readonly CustomComponentEntry[],
): string | undefined {
  if (components.length === 0) return undefined;
  const lines: string[] = [
    "## Custom user components (`@/components/<name>`)",
    "",
    'The user configured custom TSX components that compile offline in `format: "tsx"` artifacts (with sibling CSS injected automatically):',
    "",
  ];
  for (const item of components) {
    const exportList =
      item.exports.length > 0
        ? ` (exports: ${item.exports.map((name) => `\`${name}\``).join(", ")})`
        : "";
    const parts: string[] = [`- \`${item.importPath}\`${exportList}`];
    if (item.summary) parts.push(`: ${item.summary}`);
    if (item.propsSignature) parts.push(` Props: \`${item.propsSignature}\``);
    lines.push(parts.join(""));
  }
  return lines.join("\n");
}
