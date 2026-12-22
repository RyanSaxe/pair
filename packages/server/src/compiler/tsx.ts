/**
 * In-memory TSX compiler and 3-tier import resolver for current and previous
 * artifact revisions. Lazy-loads esbuild on first compile, keeps the nine
 * bundled /__pair/vendor/* packages external via the local import map, bundles
 * local workspace node_modules packages offline, optionally rewrites remaining
 * bare imports to esm.sh (or fails clearly when CDN is disabled), caches
 * compiled modules in a 128-entry LRU, and emits the artifact HTML shell.
 */
import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import type {
  OnResolveArgs,
  OnResolveResult,
  PartialMessage,
  Plugin,
  PluginBuild,
} from "esbuild";
import {
  CUSTOM_COMPONENT_PREFIX,
  fingerprintCustomComponentsDir,
} from "./custom-components.ts";
import {
  readUserConfig,
  resolveCustomComponentsDir,
  type CdnMode,
} from "./settings.ts";
import type { ArtifactMeta } from "@ryansaxe/pair-protocol/overlay-types";
import { createCustomComponentsPlugin } from "./custom-components-plugin.ts";
import { LruCache } from "./lru.ts";
import { buildTsxErrorHtml, buildTsxShellHtml } from "./shell.ts";
import {
  RADIX_VALUE_EXPORTS,
  UI_VALUE_EXPORTS,
  validateCompiledTsxDisallowedAttrs,
  validateCompiledTsxEntryExport,
  validateCompiledTsxUiImports,
  validateCompiledTsxUnboundUiComponents,
} from "./tsx-validate.ts";
import { validateTsxUiProps } from "./tsx-ui-prop-warnings.ts";
import { collectTsxAuthoringWarnings } from "./tsx-warnings.ts";

export { RADIX_VALUE_EXPORTS, UI_VALUE_EXPORTS, collectTsxAuthoringWarnings };

const TSX_CACHE_MAX = 128;
const SKIP_RESOLVE_MARKER = Symbol("pair-mcp-skip-resolve");
const BUNDLED_SUMMARY =
  "react, lucide-react, echarts, @observablehq/plot, pele, temml, @/ui, @/ui/radix, @pair-mcp/sdk, @/components/<name>";

type EsbuildModule = typeof import("esbuild");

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

interface CachedUserSettings {
  exists: boolean;
  mtimeMs: number;
  size: number;
  cdn?: CdnMode;
  componentsDir: string;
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

let esbuildPromise: Promise<EsbuildModule> | null = null;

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
  if (typeof value !== "object" || value === null) return false;
  return typeof Reflect.get(value, "text") === "string";
}

function fallbackError(err: unknown): Error {
  if (err instanceof Error) return err;
  if (typeof err === "string") return new Error(err);
  return new Error(JSON.stringify(err));
}

async function formatBuildError(
  esbuild: EsbuildModule,
  err: unknown,
): Promise<Error> {
  if (typeof err !== "object" || err === null) {
    return fallbackError(err);
  }
  const rawErrors: unknown = Reflect.get(err, "errors");
  if (!Array.isArray(rawErrors)) {
    return fallbackError(err);
  }
  const messages = rawErrors.filter(isEsbuildMessage);
  if (messages.length === 0) {
    return fallbackError(err);
  }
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
  if (!isBarePackageSpecifier(args.path)) {
    return null;
  }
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

async function loadEsbuild(): Promise<EsbuildModule> {
  if (!esbuildPromise) {
    esbuildPromise = import("esbuild").catch((err: unknown) => {
      esbuildPromise = null;
      throw err;
    });
  }
  return esbuildPromise;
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
      define: {
        "process.env.NODE_ENV": '"production"',
      },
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
  validateCompiledTsxUiImports(output.text);
  validateCompiledTsxDisallowedAttrs(output.text);
  validateCompiledTsxUnboundUiComponents(output.text);
  validateCompiledTsxEntryExport(outputMeta?.exports ?? [], options.kind);
  validateTsxUiProps(source);
  const warnings = collectTsxAuthoringWarnings(source);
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
  private userSettingsCache: CachedUserSettings | null = null;

  constructor(options: TsxCompilerOptions = {}) {
    this.getAssetHash = options.getAssetHash;
    this.cwd = options.cwd ?? process.cwd();
    this.cdn = options.cdn ?? "esm.sh";
    this.cdnExplicit = options.cdnExplicit ?? false;
    this.configDir = options.configDir;
  }

  private pickCdn(configCdn: CdnMode | undefined): CdnMode {
    return this.cdnExplicit ? this.cdn : (configCdn ?? this.cdn);
  }

  private async resolveEffectiveSettings(): Promise<{
    cdn: CdnMode;
    componentsDir?: string;
  }> {
    if (!this.configDir) {
      return { cdn: this.cdn };
    }
    const configPath = join(this.configDir, "config.json");
    const info = await stat(configPath).catch(() => null);
    if (!info) {
      const componentsDir = join(this.configDir, "components");
      this.userSettingsCache = {
        exists: false,
        mtimeMs: 0,
        size: 0,
        componentsDir,
      };
      return { cdn: this.cdn, componentsDir };
    }
    const hit = this.userSettingsCache;
    if (hit?.exists && hit.mtimeMs === info.mtimeMs && hit.size === info.size) {
      return {
        cdn: this.pickCdn(hit.cdn),
        componentsDir: hit.componentsDir,
      };
    }
    const config = await readUserConfig(this.configDir);
    const componentsDir = await resolveCustomComponentsDir(
      this.configDir,
      config,
    );
    this.userSettingsCache = {
      exists: true,
      mtimeMs: info.mtimeMs,
      size: info.size,
      cdn: config.cdn,
      componentsDir,
    };
    return { cdn: this.pickCdn(config.cdn), componentsDir };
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
    if (cached !== undefined) {
      return cached;
    }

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
    const compiled = await this.compile(source, cacheKey, options);
    return compiled.code;
  }

  async prewarm(
    artifactId: string,
    revision: number,
    source: string,
  ): Promise<void> {
    try {
      await this.compile(source, `${artifactId}:rev:${revision}`);
    } catch {
      // Leave invalid TSX uncached so opening the artifact renders the compile error overlay.
    }
  }

  async renderDocument(
    meta: ArtifactMeta,
    source: string,
    options: {
      data: Record<string, unknown>;
      hasData?: boolean;
      rawData?: unknown;
      userKitCss?: string;
      tailwindCss?: string;
      htmlThemeAttrs?: string;
      overlayHtml?: string;
      readOnly?: boolean;
      snapshotInputs?: Record<string, unknown>;
    },
  ): Promise<string> {
    const moduleUrl = `/a/${encodeURIComponent(meta.artifactId)}/module.js?rev=${meta.revision}`;
    const cacheKey = `${meta.artifactId}:rev:${meta.revision}`;
    return this.renderWithModuleUrl(meta, source, {
      data: options.data,
      hasData: options.hasData,
      rawData: options.rawData,
      moduleUrl,
      cacheKey,
      userKitCss: options.userKitCss,
      tailwindCss: options.tailwindCss,
      htmlThemeAttrs: options.htmlThemeAttrs,
      overlayHtml: options.overlayHtml,
      readOnly: options.readOnly,
      snapshotInputs: options.snapshotInputs,
    });
  }

  async renderPreviousDocument(
    meta: ArtifactMeta,
    source: string,
    options: {
      data: Record<string, unknown>;
      hasData?: boolean;
      rawData?: unknown;
      userKitCss?: string;
      tailwindCss?: string;
      htmlThemeAttrs?: string;
      overlayHtml?: string;
      readOnly?: boolean;
      snapshotInputs?: Record<string, unknown>;
    },
  ): Promise<string> {
    const moduleUrl = `/a/${encodeURIComponent(meta.artifactId)}/previous/module.js?rev=${meta.revision}`;
    const cacheKey = `${meta.artifactId}:prev:${meta.revision}`;
    return this.renderWithModuleUrl(meta, source, {
      data: options.data,
      hasData: options.hasData,
      rawData: options.rawData,
      moduleUrl,
      cacheKey,
      userKitCss: options.userKitCss,
      tailwindCss: options.tailwindCss,
      htmlThemeAttrs: options.htmlThemeAttrs,
      overlayHtml: options.overlayHtml,
      readOnly: options.readOnly,
      snapshotInputs: options.snapshotInputs,
    });
  }

  async renderRevisionDocument(
    meta: ArtifactMeta,
    revision: number,
    options: {
      source: string;
      data: Record<string, unknown>;
      hasData?: boolean;
      rawData?: unknown;
      userKitCss?: string;
      tailwindCss?: string;
      htmlThemeAttrs?: string;
      overlayHtml?: string;
      readOnly?: boolean;
      snapshotInputs?: Record<string, unknown>;
    },
  ): Promise<string> {
    const moduleUrl = `/a/${encodeURIComponent(meta.artifactId)}/rev/${revision}/module.js`;
    const cacheKey = `${meta.artifactId}:snap:${revision}`;
    return this.renderWithModuleUrl(meta, options.source, {
      data: options.data,
      hasData: options.hasData,
      rawData: options.rawData,
      moduleUrl,
      cacheKey,
      userKitCss: options.userKitCss,
      tailwindCss: options.tailwindCss,
      htmlThemeAttrs: options.htmlThemeAttrs,
      overlayHtml: options.overlayHtml,
      readOnly: options.readOnly,
      snapshotInputs: options.snapshotInputs,
    });
  }

  private async renderWithModuleUrl(
    meta: ArtifactMeta,
    source: string,
    options: {
      data: Record<string, unknown>;
      hasData?: boolean;
      rawData?: unknown;
      moduleUrl: string;
      cacheKey: string;
      userKitCss?: string;
      tailwindCss?: string;
      htmlThemeAttrs?: string;
      overlayHtml?: string;
      readOnly?: boolean;
      snapshotInputs?: Record<string, unknown>;
    },
  ): Promise<string> {
    try {
      await this.compile(source, options.cacheKey);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const errorHtml = buildTsxErrorHtml(
        meta.title,
        message,
        this.getAssetHash,
      );
      if (options.overlayHtml) {
        return errorHtml.replace(
          /<\/body>/i,
          `  ${options.overlayHtml}\n</body>`,
        );
      }
      return errorHtml;
    }
    return buildTsxShellHtml({
      meta,
      data: options.data,
      hasData: options.hasData,
      rawData: options.rawData,
      moduleUrl: options.moduleUrl,
      vendorEntries: VENDOR_IMPORT_ENTRIES,
      getAssetHash: this.getAssetHash,
      userKitCss: options.userKitCss,
      tailwindCss: options.tailwindCss,
      htmlThemeAttrs: options.htmlThemeAttrs,
      overlayHtml: options.overlayHtml,
      readOnly: options.readOnly,
      snapshotInputs: options.snapshotInputs,
    });
  }
}

export interface CompileTsxArtifactOptions extends TsxCompilerOptions {
  readonly cacheKey?: string;
  readonly kind?: TsxModuleKind;
}

const defaultCompiler = new TsxCompiler({ cdn: "off", cdnExplicit: false });

export function compileTsxArtifact(
  source: string,
  options?: CompileTsxArtifactOptions,
): Promise<CompiledTsxModule> {
  if (!options) {
    return defaultCompiler.compile(source);
  }
  const hasCustomOptions =
    options.cwd !== undefined ||
    options.cdn !== undefined ||
    options.cdnExplicit !== undefined ||
    options.configDir !== undefined ||
    options.getAssetHash !== undefined;
  const compiler = hasCustomOptions
    ? new TsxCompiler(options)
    : defaultCompiler;
  return compiler.compile(source, options.cacheKey, { kind: options.kind });
}
