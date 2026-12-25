/**
 * In-memory TSX compiler and 3-tier import resolver. Lazy-loads esbuild on
 * first compile, keeps bundled /__pair/vendor/* packages external via the
 * local import map, bundles local node_modules packages offline, optionally
 * rewrites remaining bare imports to esm.sh, caches compiled modules in an
 * LRU, and emits the artifact HTML shell.
 */
import { createHash } from "node:crypto";
import type { Dirent } from "node:fs";
import { access, readdir, readFile, stat } from "node:fs/promises";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import type { ArtifactMeta } from "@ryansaxe/pair-protocol/overlay-types";
import type {
  OnLoadArgs,
  OnLoadResult,
  OnResolveArgs,
  OnResolveResult,
  PartialMessage,
  Plugin,
  PluginBuild,
} from "esbuild";
import { getConfigSnapshot, type CdnMode } from "../config.ts";
import { loadEsbuild, type EsbuildModule } from "./esbuild.ts";
import { LruCache } from "./lru.ts";
import { buildTsxErrorHtml, buildTsxShellHtml } from "./reply-render.ts";
import {
  RADIX_VALUE_EXPORTS,
  UI_VALUE_EXPORTS,
  collectTsxAuthoringWarnings,
  validateAndAnalyzeTsx,
} from "./tsx-analyze.ts";

export { RADIX_VALUE_EXPORTS, UI_VALUE_EXPORTS, collectTsxAuthoringWarnings };

const COMPONENT_EXTS = [".tsx", ".ts", ".jsx", ".js"] as const;
const COMPONENT_EXT_SET = new Set<string>(COMPONENT_EXTS);
const SAFE_COMPONENT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const CUSTOM_COMPONENT_NS = "pair-custom-component";
const CUSTOM_COMPONENT_PREFIX = "@/components/";

interface CustomComponentEntry {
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

async function discoverCustomComponents(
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

async function fingerprintCustomComponentsDir(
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

function createCustomComponentsPlugin(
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

const TSX_CACHE_MAX = 128;
const SKIP_RESOLVE_MARKER = Symbol("pair-mcp-skip-resolve");
const BUNDLED_SUMMARY =
  "react, lucide-react, echarts, @observablehq/plot, pele, temml, @/ui, @/ui/radix, @pair-mcp/sdk, @/components/<name>";

export type TsxModuleKind = "artifact" | "reply";

export interface TsxCompilerOptions {
  getAssetHash?: (relPath: string) => string | undefined;
  cwd?: string;
  cdn?: CdnMode;
  cdnExplicit?: boolean;
  configDir?: string;
}

export interface CompiledTsxModule {
  code: string;
  externalPackages: string[];
  warnings?: string[];
}

export interface RenderTsxDocumentOptions {
  readonly data: Record<string, unknown>;
  readonly revision?: number;
  readonly hasData?: boolean;
  readonly rawData?: unknown;
  readonly dataUrl?: string;
  readonly userKitCss?: string;
  readonly tailwindCss?: string;
  readonly htmlThemeAttrs?: string;
  readonly overlayHtml?: string;
  readonly overlayScriptUrl?: string;
  readonly readOnly?: boolean;
  readonly snapshotInputs?: Record<string, unknown>;
}

export const VENDOR_IMPORT_ENTRIES: ReadonlyArray<readonly [string, string]> = [
  ["react", "react.js"],
  ["react/jsx-runtime", "react-jsx-runtime.js"],
  ["react-dom/client", "react-dom-client.js"],
  ["lucide-react", "lucide-react.js"],
  ["echarts", "echarts.js"],
  ["@observablehq/plot", "plot.js"],
  ["pele", "pele.js"],
  ["temml", "temml.js"],
  ["@/ui", "kit.js"],
  ["@ryansaxe/pair-ui", "kit.js"],
  ["@pair-mcp/sdk", "kit.js"],
  ["@/ui/radix", "radix.js"],
  ["@ryansaxe/pair-ui/radix", "radix.js"],
];

const VENDOR_SPECIFIERS = new Set(
  VENDOR_IMPORT_ENTRIES.map(([specifier]) => specifier),
);

function isBarePackageSpecifier(specifier: string): boolean {
  if (
    specifier.length === 0 ||
    specifier.startsWith(".") ||
    specifier.startsWith("/") ||
    specifier.startsWith("#") ||
    specifier.startsWith("@/")
  ) {
    return false;
  }
  return !/^[a-z][a-z0-9+.-]*:/i.test(specifier);
}

function isEsbuildMessage(value: unknown): value is PartialMessage {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof Reflect.get(value, "text") === "string"
  );
}

function fallbackError(err: unknown): Error {
  if (err instanceof Error) return err;
  return new Error(typeof err === "string" ? err : JSON.stringify(err));
}

async function formatBuildError(
  esbuild: EsbuildModule,
  err: unknown,
): Promise<Error> {
  const rawErrors: unknown =
    typeof err === "object" && err !== null ? Reflect.get(err, "errors") : null;
  if (!Array.isArray(rawErrors)) return fallbackError(err);
  const messages = rawErrors.filter(isEsbuildMessage);
  if (messages.length === 0) return fallbackError(err);
  const formatted = await esbuild.formatMessages(messages, {
    kind: "error",
    color: false,
  });
  return new Error(`TSX compile error:\n${formatted.join("\n").trim()}`);
}

function isDisallowedPairImport(specifier: string): boolean {
  return (
    specifier === "pair" ||
    specifier.startsWith("pair/") ||
    ((specifier.startsWith("@pair/") ||
      specifier.startsWith("@ryansaxe/pair")) &&
      !VENDOR_SPECIFIERS.has(specifier))
  );
}

async function resolveImport(
  pluginBuild: PluginBuild,
  args: OnResolveArgs,
  options: { cwd: string; cdn: CdnMode; externalPackages: Set<string> },
): Promise<OnResolveResult | null> {
  if (VENDOR_SPECIFIERS.has(args.path) || /^https?:\/\//i.test(args.path)) {
    return { path: args.path, external: true };
  }
  if (isDisallowedPairImport(args.path)) {
    return {
      errors: [
        {
          text: `Invalid import "${args.path}": import built-in UI components from "@/ui" (for example: import { Page, Callout, Decision } from "@/ui").`,
        },
      ],
    };
  }
  if (!isBarePackageSpecifier(args.path)) return null;
  const resolved = await pluginBuild.resolve(args.path, {
    kind: args.kind,
    resolveDir: args.resolveDir || options.cwd,
    importer: args.importer,
    pluginData: SKIP_RESOLVE_MARKER,
  });
  if (resolved.errors.length === 0 && resolved.path.length > 0) {
    return {
      path: resolved.path,
      external: resolved.external,
      namespace: resolved.namespace,
      suffix: resolved.suffix,
      sideEffects: resolved.sideEffects,
    };
  }
  if (options.cdn === "off") {
    return {
      errors: [
        {
          text: `Package "${args.path}" is not bundled or installed locally, and CDN fallback is disabled (cdn: "off" in config.json). Bundled packages: ${BUNDLED_SUMMARY}.`,
        },
      ],
    };
  }
  options.externalPackages.add(args.path);
  return {
    path: `https://esm.sh/${args.path}?external=react,react-dom`,
    external: true,
  };
}

function createThreeTierPlugin(options: {
  cwd: string;
  cdn: CdnMode;
  externalPackages: Set<string>;
}): Plugin {
  return {
    name: "pair-mcp-three-tier-resolver",
    setup(pluginBuild: PluginBuild): void {
      pluginBuild.onResolve(
        { filter: /.*/ },
        async (args: OnResolveArgs): Promise<OnResolveResult | null> => {
          if (args.pluginData === SKIP_RESOLVE_MARKER) return null;
          return resolveImport(pluginBuild, args, options);
        },
      );
    },
  };
}

async function bundleTsx(
  source: string,
  options: {
    cwd: string;
    cdn: CdnMode;
    componentsDir?: string;
    kind: TsxModuleKind;
  },
): Promise<CompiledTsxModule> {
  const esbuild = await loadEsbuild();
  const externalPackages = new Set<string>();
  let result;
  try {
    result = await esbuild.build({
      stdin: {
        contents: source,
        resolveDir: options.cwd,
        sourcefile: "artifact.tsx",
        loader: "tsx",
      },
      absWorkingDir: options.cwd,
      bundle: true,
      platform: "browser",
      format: "esm",
      target: "es2022",
      jsx: "automatic",
      sourcemap: "inline",
      write: false,
      metafile: true,
      logLevel: "silent",
      define: { "process.env.NODE_ENV": '"production"' },
      plugins: [
        createCustomComponentsPlugin(options.componentsDir),
        createThreeTierPlugin({
          cwd: options.cwd,
          cdn: options.cdn,
          externalPackages,
        }),
      ],
    });
  } catch (err) {
    throw await formatBuildError(esbuild, err);
  }
  const output = result.outputFiles[0];
  if (!output) {
    throw new Error("TSX compiler produced no output bundle.");
  }
  const outputMeta = Object.values(result.metafile.outputs)[0];
  const warnings = await validateAndAnalyzeTsx({
    source,
    code: output.text,
    exports: outputMeta?.exports ?? [],
    kind: options.kind,
  });
  return {
    code: output.text,
    externalPackages: [...externalPackages],
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

export class TsxCompiler {
  private readonly cache = new LruCache<string, CompiledTsxModule>(
    TSX_CACHE_MAX,
  );
  private readonly inFlight = new Map<string, Promise<CompiledTsxModule>>();
  private readonly getAssetHash?: (relPath: string) => string | undefined;
  private readonly cwd: string;
  private readonly cdn: CdnMode;
  private readonly cdnExplicit: boolean;
  private readonly configDir?: string;

  constructor(options: TsxCompilerOptions = {}) {
    this.getAssetHash = options.getAssetHash;
    this.cwd = options.cwd ?? process.cwd();
    this.cdn = options.cdn ?? "esm.sh";
    this.cdnExplicit = options.cdnExplicit ?? false;
    this.configDir = options.configDir;
  }

  private async resolveEffectiveSettings(): Promise<{
    cdn: CdnMode;
    componentsDir?: string;
  }> {
    if (!this.configDir) return { cdn: this.cdn };
    const snap = await getConfigSnapshot(this.configDir);
    const cdn = this.cdnExplicit ? this.cdn : (snap.config.cdn ?? this.cdn);
    return { cdn, componentsDir: snap.componentsDir };
  }

  async compile(
    source: string,
    _cacheKey?: string,
    options?: { readonly kind?: TsxModuleKind },
  ): Promise<CompiledTsxModule> {
    const kind: TsxModuleKind = options?.kind ?? "artifact";
    const { cdn, componentsDir } = await this.resolveEffectiveSettings();
    const customStamp =
      componentsDir && source.includes(CUSTOM_COMPONENT_PREFIX)
        ? `:${await fingerprintCustomComponentsDir(componentsDir)}`
        : "";
    const contentKey = `${kind}:${cdn}${customStamp}:src:${createHash("sha256").update(source).digest("hex")}`;
    const cached = this.cache.get(contentKey);
    if (cached !== undefined) return cached;

    let pending = this.inFlight.get(contentKey);
    if (!pending) {
      pending = bundleTsx(source, { cwd: this.cwd, cdn, componentsDir, kind })
        .then((compiled) => {
          this.cache.set(contentKey, compiled);
          return compiled;
        })
        .finally(() => {
          this.inFlight.delete(contentKey);
        });
      this.inFlight.set(contentKey, pending);
    }
    return pending;
  }

  async compileModule(
    source: string,
    cacheKey?: string,
    options?: { readonly kind?: TsxModuleKind },
  ): Promise<string> {
    return (await this.compile(source, cacheKey, options)).code;
  }

  async renderDocument(
    meta: ArtifactMeta,
    source: string,
    options: RenderTsxDocumentOptions,
  ): Promise<string> {
    const encodedId = encodeURIComponent(meta.artifactId);
    const moduleUrl =
      options.revision === undefined
        ? `/a/${encodedId}/module.js?rev=${meta.revision}`
        : `/a/${encodedId}/rev/${options.revision}/module.js`;
    const cacheKey =
      options.revision === undefined
        ? `${meta.artifactId}:rev:${meta.revision}`
        : `${meta.artifactId}:snap:${options.revision}`;
    try {
      await this.compile(source, cacheKey);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const errorHtml = buildTsxErrorHtml(
        meta.title,
        message,
        this.getAssetHash,
      );
      return options.overlayHtml
        ? errorHtml.replace(/<\/body>/i, `  ${options.overlayHtml}\n</body>`)
        : errorHtml;
    }
    const dataUrl =
      options.dataUrl ??
      (options.revision === undefined
        ? `/a/${encodedId}/data.json`
        : `/a/${encodedId}/rev/${options.revision}/data.json`);
    return buildTsxShellHtml({
      meta,
      data: options.data,
      hasData: options.hasData,
      rawData: options.rawData,
      dataUrl,
      moduleUrl,
      vendorEntries: VENDOR_IMPORT_ENTRIES,
      getAssetHash: this.getAssetHash,
      userKitCss: options.userKitCss,
      tailwindCss: options.tailwindCss,
      htmlThemeAttrs: options.htmlThemeAttrs,
      overlayHtml: options.overlayHtml,
      overlayScriptUrl: options.overlayScriptUrl,
      readOnly: options.readOnly,
      snapshotInputs: options.snapshotInputs,
    });
  }
}
