/**
 * In-memory TSX compiler and 3-tier import resolver with single-pass custom
 * components discovery, single-flight compile dedup, and LRU caching.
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
import { singleFlight } from "./js-scan.ts";
import { LruCache } from "./lru.ts";
import { buildTsxErrorHtml, buildTsxShellHtml } from "../document-shell.ts";
import {
  RADIX_VALUE_EXPORTS,
  UI_VALUE_EXPORTS,
  validateAndAnalyzeTsx,
} from "./tsx-analyze.ts";

import { VENDOR_IMPORT_ENTRIES } from "./tsx-ui-manifest.ts";

export { RADIX_VALUE_EXPORTS, UI_VALUE_EXPORTS, VENDOR_IMPORT_ENTRIES };

const COMPONENT_EXTS = [".tsx", ".ts", ".jsx", ".js"] as const;
const COMPONENT_EXT_SET = new Set<string>(COMPONENT_EXTS);
const SAFE_COMPONENT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const CUSTOM_COMPONENT_NS = "pair-custom-component";
const CUSTOM_COMPONENT_PREFIX = "@/components/";
const TSX_CACHE_MAX = 128;
const SKIP_RESOLVE_MARKER = Symbol("pair-mcp-skip-resolve");
const BUNDLED_SUMMARY =
  "react, lucide-react, echarts, @observablehq/plot, pele, temml, @/ui, @/ui/radix, @pair-mcp/sdk, @/components/<name>";

type TsxModuleKind = "artifact" | "reply";

interface CustomComponentEntry {
  readonly name: string;
  readonly importPath: string;
  readonly entryPath: string;
  readonly cssPaths: readonly string[];
  readonly hasDefaultExport: boolean;
}

interface DiscoveredComponents {
  readonly byName: ReadonlyMap<string, CustomComponentEntry>;
  readonly list: readonly CustomComponentEntry[];
  readonly fingerprint: string;
}

interface TsxCompilerOptions {
  getAssetHash?: (relPath: string) => string | undefined;
  cwd?: string;
  cdn?: CdnMode;
  cdnExplicit?: boolean;
  configDir?: string;
}

interface CompiledTsxModule {
  code: string;
  externalPackages: string[];
  warnings?: string[];
}

interface RenderTsxDocumentOptions {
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

const VENDOR_SPECIFIERS = new Set(VENDOR_IMPORT_ENTRIES.map(([spec]) => spec));

async function fileExists(filePath: string): Promise<boolean> {
  return access(filePath).then(
    () => true,
    () => false,
  );
}

function isWithinDir(parentDir: string, candidatePath: string): boolean {
  const base = resolve(parentDir);
  const target = resolve(candidatePath);
  return target === base || target.startsWith(`${base}${sep}`);
}

async function buildEntryFromFile(input: {
  readonly name: string;
  readonly entryPath: string;
  readonly cssCandidates: readonly string[];
}): Promise<CustomComponentEntry> {
  const [source, existsFlags] = await Promise.all([
    readFile(input.entryPath, "utf8"),
    Promise.all(input.cssCandidates.map(fileExists)),
  ]);
  const cssPaths = input.cssCandidates.filter((candidate, idx) => {
    if (!existsFlags[idx]) return false;
    const base = basename(candidate).replaceAll(".", "\\.");
    return !new RegExp(
      `import\\s+(?:[^'"]*from\\s+)?['"]\\.\\/${base}['"]`,
    ).test(source);
  });
  return {
    name: input.name,
    importPath: `${CUSTOM_COMPONENT_PREFIX}${input.name}`,
    entryPath: input.entryPath,
    cssPaths,
    hasDefaultExport: /\bexport\s+default\b/.test(source),
  };
}

async function discoverDirent(
  componentsDir: string,
  dirent: Dirent,
): Promise<CustomComponentEntry | null> {
  if (dirent.name.startsWith(".")) return null;
  if (dirent.isDirectory()) {
    if (!SAFE_COMPONENT_NAME.test(dirent.name)) return null;
    const dirPath = join(componentsDir, dirent.name);
    const candidates = COMPONENT_EXTS.map((ext) =>
      join(dirPath, `index${ext}`),
    );
    const checks = await Promise.all(candidates.map(fileExists));
    const entryPath = candidates.find((_, idx) => checks[idx]);
    if (!entryPath) return null;
    return buildEntryFromFile({
      name: dirent.name,
      entryPath,
      cssCandidates: [
        join(dirPath, "index.css"),
        join(dirPath, "styles.css"),
        join(dirPath, `${dirent.name}.css`),
      ],
    });
  }
  const ext = extname(dirent.name);
  if (
    !dirent.isFile() ||
    !COMPONENT_EXT_SET.has(ext) ||
    dirent.name.endsWith(".d.ts") ||
    /\.(test|spec)\.[jt]sx?$/i.test(dirent.name)
  ) {
    return null;
  }
  const name = dirent.name.slice(0, -ext.length);
  if (!SAFE_COMPONENT_NAME.test(name)) return null;
  return buildEntryFromFile({
    name,
    entryPath: join(componentsDir, dirent.name),
    cssCandidates: [join(componentsDir, `${name}.css`)],
  });
}

async function scanCustomComponentsDir(
  componentsDir: string,
): Promise<DiscoveredComponents> {
  let entries: Dirent[];
  try {
    entries = await readdir(componentsDir, { withFileTypes: true });
  } catch {
    return { byName: new Map(), list: [], fingerprint: "none" };
  }
  const sorted = [...entries].toSorted((a, b) => a.name.localeCompare(b.name));
  const discovered = await Promise.all(
    sorted.map((dirent) => discoverDirent(componentsDir, dirent)),
  );
  const byName = new Map<string, CustomComponentEntry>();
  for (const item of discovered) {
    if (
      item &&
      !byName.has(item.name) &&
      isWithinDir(componentsDir, item.entryPath)
    ) {
      byName.set(item.name, item);
    }
  }
  const list = [...byName.values()].toSorted((a, b) =>
    a.name.localeCompare(b.name),
  );
  if (list.length === 0) return { byName, list, fingerprint: "none" };
  const allPaths = list.flatMap((item) => [item.entryPath, ...item.cssPaths]);
  const stats = await Promise.all(
    allPaths.map(async (filePath) => {
      const info = await stat(filePath).catch(() => null);
      return `${filePath}:${info?.mtimeMs ?? 0}:${info?.size ?? 0}`;
    }),
  );
  const fingerprint = createHash("sha256")
    .update(list.map((item) => item.name).join(","))
    .update("|")
    .update(stats.join("|"))
    .digest("hex")
    .slice(0, 16);
  return { byName, list, fingerprint };
}

function buildStyleInjectorJs(css: string): string {
  const id = `pair-custom-css-${createHash("sha256").update(css).digest("hex").slice(0, 12)}`;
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
  const lines = component.cssPaths.map((p) => `import ${JSON.stringify(p)};`);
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
  discovered: DiscoveredComponents | undefined,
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
          const catalog =
            discovered ?? (await scanCustomComponentsDir(componentsDir));
          const rawName = args.path.slice(CUSTOM_COMPONENT_PREFIX.length);
          const component = SAFE_COMPONENT_NAME.test(rawName)
            ? (catalog.byName.get(rawName) ?? null)
            : null;
          if (!component) {
            const list =
              catalog.list.length > 0
                ? `Available: ${catalog.list.map((i) => i.importPath).join(", ")}.`
                : `No custom components found in ${componentsDir}.`;
            return {
              errors: [
                { text: `Custom component "${args.path}" not found. ${list}` },
              ],
            };
          }
          return component.cssPaths.length === 0
            ? { path: component.entryPath }
            : {
                path: component.entryPath,
                namespace: CUSTOM_COMPONENT_NS,
                pluginData: component,
              };
        },
      );
      pluginBuild.onLoad(
        { filter: /.*/, namespace: CUSTOM_COMPONENT_NS },
        (args: OnLoadArgs): OnLoadResult =>
          isCustomComponentEntry(args.pluginData)
            ? {
                contents: buildWrapperModule(args.pluginData),
                resolveDir: dirname(args.pluginData.entryPath),
                loader: "ts",
              }
            : {
                errors: [
                  {
                    text: `Missing metadata for custom component at ${args.path}.`,
                  },
                ],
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

function isBarePackageSpecifier(specifier: string): boolean {
  return (
    specifier.length > 0 &&
    !specifier.startsWith(".") &&
    !specifier.startsWith("/") &&
    !specifier.startsWith("#") &&
    !specifier.startsWith("@/") &&
    !/^[a-z][a-z0-9+.-]*:/i.test(specifier)
  );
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

function isEsbuildMessage(value: unknown): value is PartialMessage {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof Reflect.get(value, "text") === "string"
  );
}

async function formatBuildError(
  esbuild: EsbuildModule,
  err: unknown,
): Promise<Error> {
  const rawErrors: unknown =
    typeof err === "object" && err !== null ? Reflect.get(err, "errors") : null;
  const messages = Array.isArray(rawErrors)
    ? rawErrors.filter(isEsbuildMessage)
    : [];
  if (messages.length === 0) {
    return err instanceof Error
      ? err
      : new Error(typeof err === "string" ? err : JSON.stringify(err));
  }
  const formatted = await esbuild.formatMessages(messages, {
    kind: "error",
    color: false,
  });
  return new Error(`TSX compile error:\n${formatted.join("\n").trim()}`);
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

async function bundleTsx(
  source: string,
  options: {
    cwd: string;
    cdn: CdnMode;
    componentsDir?: string;
    discovered?: DiscoveredComponents;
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
        createCustomComponentsPlugin(options.componentsDir, options.discovered),
        {
          name: "pair-mcp-three-tier-resolver",
          setup(pluginBuild: PluginBuild): void {
            pluginBuild.onResolve({ filter: /.*/ }, (args) =>
              args.pluginData === SKIP_RESOLVE_MARKER
                ? null
                : resolveImport(pluginBuild, args, {
                    cwd: options.cwd,
                    cdn: options.cdn,
                    externalPackages,
                  }),
            );
          },
        },
      ],
    });
  } catch (err) {
    throw await formatBuildError(esbuild, err);
  }
  const output = result.outputFiles[0];
  if (!output) throw new Error("TSX compiler produced no output bundle.");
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
    return {
      cdn: this.cdnExplicit ? this.cdn : (snap.config.cdn ?? this.cdn),
      componentsDir: snap.componentsDir,
    };
  }

  async compile(
    source: string,
    _cacheKey?: string,
    options?: { readonly kind?: TsxModuleKind },
  ): Promise<CompiledTsxModule> {
    const kind: TsxModuleKind = options?.kind ?? "artifact";
    const { cdn, componentsDir } = await this.resolveEffectiveSettings();
    const discovered =
      componentsDir && source.includes(CUSTOM_COMPONENT_PREFIX)
        ? await scanCustomComponentsDir(componentsDir)
        : undefined;
    const customStamp = discovered ? `:${discovered.fingerprint}` : "";
    const contentKey = `${kind}:${cdn}${customStamp}:src:${createHash("sha256").update(source).digest("hex")}`;
    const cached = this.cache.get(contentKey);
    if (cached !== undefined) return cached;

    return singleFlight(this.inFlight, contentKey, async () => {
      const compiled = await bundleTsx(source, {
        cwd: this.cwd,
        cdn,
        componentsDir,
        discovered,
        kind,
      });
      this.cache.set(contentKey, compiled);
      return compiled;
    });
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
    try {
      await this.compile(source);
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
