/**
 * Discovery, cache fingerprinting, and esbuild plugin for user-provided custom
 * TSX components under `$PAIR_CONFIG_DIR/components/` (or `componentsDir` in
 * `config.json`), including inline `<style>` injection for `.css` files.
 */
import { createHash } from "node:crypto";
import type { Dirent } from "node:fs";
import { access, readdir, readFile, stat } from "node:fs/promises";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import type {
  OnLoadArgs,
  OnLoadResult,
  OnResolveArgs,
  OnResolveResult,
  Plugin,
  PluginBuild,
} from "esbuild";

const COMPONENT_EXTS = [".tsx", ".ts", ".jsx", ".js"] as const;
const COMPONENT_EXT_SET = new Set<string>(COMPONENT_EXTS);
const SAFE_COMPONENT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const CUSTOM_COMPONENT_NS = "pair-custom-component";

export const CUSTOM_COMPONENT_PREFIX = "@/components/";

export interface CustomComponentEntry {
  readonly name: string;
  readonly importPath: string;
  readonly entryPath: string;
  readonly cssPaths: readonly string[];
  readonly hasDefaultExport: boolean;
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
      const base = basename(candidate).replaceAll(".", "\\.");
      return !new RegExp(
        `import\\s+(?:[^'"]*from\\s+)?['"]\\.\\/${base}['"]`,
      ).test(entrySource);
    })
    .map(({ candidate }) => candidate);
}

async function buildEntryFromFile(input: {
  readonly name: string;
  readonly entryPath: string;
  readonly cssCandidates: readonly string[];
}): Promise<CustomComponentEntry> {
  const source = await readFile(input.entryPath, "utf8");
  return {
    name: input.name,
    importPath: `${CUSTOM_COMPONENT_PREFIX}${input.name}`,
    entryPath: input.entryPath,
    cssPaths: await collectAutoCssPaths(source, input.cssCandidates),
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
  const checks = await Promise.all(candidates.map(fileExists));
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
    if (item && !byName.has(item.name)) byName.set(item.name, item);
  }
  return [...byName.values()].toSorted((a, b) => a.name.localeCompare(b.name));
}

async function resolveCustomComponentSpecifier(
  componentsDir: string,
  specifier: string,
): Promise<{
  readonly component: CustomComponentEntry | null;
  readonly available: CustomComponentEntry[];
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
  return createHash("sha256")
    .update(components.map((item) => item.name).join(","))
    .update("|")
    .update(stats.join("|"))
    .digest("hex")
    .slice(0, 16);
}

function buildStyleInjectorJs(css: string): string {
  const hash = createHash("sha256").update(css).digest("hex").slice(0, 12);
  const id = `pair-custom-css-${hash}`;
  return [
    `const css = ${JSON.stringify(css)};`,
    `if (typeof document !== "undefined" && !document.getElementById(${JSON.stringify(id)})) {`,
    `  const style = document.createElement("style");`,
    `  style.id = ${JSON.stringify(id)};`,
    `  style.textContent = css;`,
    `  document.head.appendChild(style);`,
    `}`,
    `export default css;`,
  ].join("\n");
}

function buildWrapperModule(component: CustomComponentEntry): string {
  const lines = component.cssPaths.map(
    (cssPath) => `import ${JSON.stringify(cssPath)};`,
  );
  lines.push(`export * from ${JSON.stringify(component.entryPath)};`);
  if (component.hasDefaultExport) {
    lines.push(
      `export { default } from ${JSON.stringify(component.entryPath)};`,
    );
  }
  return lines.join("\n");
}

function isCustomComponentEntry(value: unknown): value is CustomComponentEntry {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof Reflect.get(value, "entryPath") === "string" &&
    Array.isArray(Reflect.get(value, "cssPaths"))
  );
}

export function createCustomComponentsPlugin(
  componentsDir: string | undefined,
): Plugin {
  return {
    name: "pair-mcp-custom-components",
    setup(pluginBuild: PluginBuild): void {
      pluginBuild.onResolve(
        { filter: /^@\/components\// },
        async (args: OnResolveArgs): Promise<OnResolveResult> => {
          if (!componentsDir) {
            return {
              errors: [
                {
                  text: `Custom component "${args.path}" cannot be resolved because no config directory is set.`,
                },
              ],
            };
          }
          const { component, available } =
            await resolveCustomComponentSpecifier(componentsDir, args.path);
          if (!component) {
            const list =
              available.length > 0
                ? `Available: ${available.map((item) => item.importPath).join(", ")}.`
                : `No custom components found in ${componentsDir}.`;
            return {
              errors: [
                { text: `Custom component "${args.path}" not found. ${list}` },
              ],
            };
          }
          if (component.cssPaths.length === 0) {
            return { path: component.entryPath };
          }
          return {
            path: component.entryPath,
            namespace: CUSTOM_COMPONENT_NS,
            pluginData: component,
          };
        },
      );

      pluginBuild.onLoad(
        { filter: /.*/, namespace: CUSTOM_COMPONENT_NS },
        (args: OnLoadArgs): OnLoadResult => {
          if (!isCustomComponentEntry(args.pluginData)) {
            return {
              errors: [
                {
                  text: `Missing metadata for custom component at ${args.path}.`,
                },
              ],
            };
          }
          return {
            contents: buildWrapperModule(args.pluginData),
            resolveDir: dirname(args.pluginData.entryPath),
            loader: "ts",
          };
        },
      );

      pluginBuild.onLoad(
        { filter: /\.css$/ },
        async (args: OnLoadArgs): Promise<OnLoadResult> => ({
          contents: buildStyleInjectorJs(await readFile(args.path, "utf8")),
          loader: "js",
        }),
      );
    },
  };
}
