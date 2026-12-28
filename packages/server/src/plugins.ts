import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  NotificationItemSchema,
  PLUGIN_API_VERSION,
  SearchDocumentSchema,
} from "@ryansaxe/pair-protocol";
import type {
  NotificationItem,
  NotificationProvider,
  PairPlugin,
  PairPluginContext,
  SearchAdapter,
  SearchDocument,
} from "@ryansaxe/pair-protocol";
import type { OverlayConfig } from "@ryansaxe/pair-protocol/overlay-types";
import type { TsxCompiler } from "./compiler/tsx.ts";
import type { ServerConfig } from "./config.ts";
import type { PairIndexDb } from "./index-db.ts";
import { getHubPackageVersion } from "./routes-lifecycle.ts";
import type { SseBroker } from "./sse.ts";
import type { PairStore } from "./storage.ts";

export interface PluginRouteContext {
  readonly req: IncomingMessage;
  readonly res: ServerResponse;
  readonly url: URL;
  readonly pathname: string;
  readonly method: string;
}

interface PluginRoute {
  readonly method?: string;
  readonly prefix?: string;
  readonly match?: (pathname: string) => boolean;
  readonly handle: (
    ctx: PluginRouteContext,
  ) => Promise<boolean | void> | boolean | void;
}

export interface PluginServerContext {
  readonly store: PairStore;
  readonly indexDb: PairIndexDb;
  readonly sse: SseBroker;
  readonly tsxCompiler: TsxCompiler;
  readonly stateDir: string;
  readonly configDir: string;
  readonly env: NodeJS.ProcessEnv;
  readonly getConfig: () => ServerConfig;
  readonly buildOverlayHtml: (
    config: OverlayConfig,
    options?: { readonly scriptUrl?: string },
  ) => string;
}

export interface ExtendedPluginContext extends PairPluginContext {
  registerRoute(route: PluginRoute): void;
  readonly server?: PluginServerContext;
}

export interface PluginDescriptor {
  readonly id: string;
  readonly version: string;
}

const normalizePrefix = (prefix: string): string => {
  const t = prefix.trim();
  return t.length <= 1 ? t : t.replace(/\/+$/, "");
};

const formatRemovalHint = (spec?: string): string =>
  spec ? ` Run "pair-mcp plugin remove ${spec}" to disable it.` : "";

const SEMVER_RE =
  /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/;

function parseSemver(version: string) {
  const m = SEMVER_RE.exec(version.trim());
  return m
    ? {
        nums: [Number(m[1]), Number(m[2]), Number(m[3])] as const,
        pre: m[4] ? m[4].split(".") : [],
      }
    : null;
}

function comparePreId(a: string, b: string): number {
  if (a === b) return 0;
  const aNum = /^\d+$/.test(a);
  const bNum = /^\d+$/.test(b);
  if (aNum && bNum) return Number(a) - Number(b);
  if (aNum !== bNum) return aNum ? -1 : 1;
  return a < b ? -1 : 1;
}

function comparePrerelease(a: readonly string[], b: readonly string[]): number {
  if (a.length === 0 || b.length === 0) return b.length - a.length;
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
    const diff = comparePreId(a[i] ?? "", b[i] ?? "");
    if (diff !== 0) return diff;
  }
  return a.length - b.length;
}

function compareSemver(
  a: NonNullable<ReturnType<typeof parseSemver>>,
  b: NonNullable<ReturnType<typeof parseSemver>>,
): number {
  for (let i = 0; i < 3; i += 1) {
    const diff = (a.nums[i] ?? 0) - (b.nums[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return comparePrerelease(a.pre, b.pre);
}

function isZeroSemver(v: NonNullable<ReturnType<typeof parseSemver>>): boolean {
  return v.nums[0] === 0 && v.nums[1] === 0 && v.nums[2] === 0;
}

function assertPluginMinHubVersion(
  plugin: PairPlugin,
  hubVersion: string,
  hint: string,
): void {
  if (plugin.minHubVersion === undefined) return;
  const requiredRaw =
    typeof plugin.minHubVersion === "string"
      ? plugin.minHubVersion.trim()
      : null;
  if (requiredRaw === "") return;
  const required = requiredRaw ? parseSemver(requiredRaw) : null;
  if (!required || !requiredRaw) {
    throw new Error(
      `Plugin "${plugin.id}" declares invalid minHubVersion "${plugin.minHubVersion}". Expected semver like "1.0.0".${hint}`,
    );
  }
  const current = parseSemver(hubVersion);
  if (
    current &&
    !isZeroSemver(current) &&
    compareSemver(current, required) < 0
  ) {
    throw new Error(
      `Plugin "${plugin.id}" requires pair-mcp hub >= ${requiredRaw}, but hub is ${hubVersion}. Update @ryansaxe/pair-mcp to >= ${requiredRaw}.${hint}`,
    );
  }
}

function assertPluginCompatibility(
  plugin: PairPlugin,
  options?: { readonly specifier?: string; readonly hubVersion?: string },
): void {
  const hint = formatRemovalHint(options?.specifier);
  if (
    plugin.pluginApiVersion !== undefined &&
    plugin.pluginApiVersion !== PLUGIN_API_VERSION
  ) {
    throw new Error(
      `Plugin "${plugin.id}" targets plugin API v${plugin.pluginApiVersion}, but this hub supports plugin API v${PLUGIN_API_VERSION}. Update @ryansaxe/pair-mcp or the plugin package so both target plugin API v${PLUGIN_API_VERSION}.${hint}`,
    );
  }
  const hubVersion = (options?.hubVersion ?? getHubPackageVersion()).trim();
  assertPluginMinHubVersion(plugin, hubVersion, hint);
}

export function computeHubFingerprint(
  hubVersion: string,
  plugins: readonly PluginDescriptor[],
  buildHash?: string,
): string {
  const hash = buildHash?.trim() ?? "";
  const hubSegment = hash ? `hub@${hubVersion}+${hash}` : `hub@${hubVersion}`;
  const sorted = plugins
    .map((p) => `${p.id}@${p.version}`)
    .toSorted((a, b) => a.localeCompare(b));
  return sorted.length > 0 ? `${hubSegment}|${sorted.join(",")}` : hubSegment;
}

export class PluginHost implements ExtendedPluginContext {
  private readonly notificationProviders = new Map<
    string,
    NotificationProvider
  >();
  private readonly searchAdapters = new Map<string, SearchAdapter>();
  private readonly routes: PluginRoute[] = [];
  private readonly pluginsById = new Map<string, PairPlugin>();
  private readonly prefixOwners = new Map<
    string,
    Array<{ readonly ownerId: string; readonly method: string | null }>
  >();
  private serverContext: PluginServerContext | undefined;
  private buildHash = "";
  private hubVersion: string | undefined;
  private activeRegistration: {
    readonly pluginId: string;
    readonly specifier?: string;
  } | null = null;

  get server(): PluginServerContext | undefined {
    return this.serverContext;
  }
  setServerContext(ctx: PluginServerContext): void {
    this.serverContext = ctx;
  }
  setBuildHash(buildHash: string): void {
    this.buildHash = buildHash.trim();
  }
  setHubVersion(version: string): void {
    this.hubVersion = version.trim();
  }
  getBuildHash(): string {
    return this.buildHash;
  }
  registerNotificationProvider(provider: NotificationProvider): void {
    this.notificationProviders.set(provider.id, provider);
  }
  registerSearchAdapter(adapter: SearchAdapter): void {
    this.searchAdapters.set(adapter.id, adapter);
  }

  private claimRoutePrefix(route: PluginRoute): void {
    if (!route.prefix) return;
    const prefix = normalizePrefix(route.prefix);
    const ownerId = this.activeRegistration?.pluginId ?? "__direct__";
    const method = route.method ? route.method.toUpperCase() : null;
    const list = this.prefixOwners.get(prefix) ?? [];
    const conflict = list.find(
      (ex) =>
        ex.ownerId !== ownerId &&
        (ex.method === null || method === null || ex.method === method),
    );
    if (conflict) {
      throw new Error(
        `Plugin "${ownerId}" cannot register duplicate route prefix "${prefix}" (already claimed by "${conflict.ownerId}").${formatRemovalHint(this.activeRegistration?.specifier)}`,
      );
    }
    list.push({ ownerId, method });
    this.prefixOwners.set(prefix, list);
  }

  registerRoute(route: PluginRoute): void {
    this.claimRoutePrefix(route);
    this.routes.push(route);
  }

  async registerPlugin(
    plugin: PairPlugin,
    options?: { readonly specifier?: string; readonly hubVersion?: string },
  ): Promise<void> {
    assertPluginCompatibility(plugin, {
      specifier: options?.specifier,
      hubVersion: options?.hubVersion ?? this.hubVersion,
    });
    if (this.pluginsById.has(plugin.id)) {
      throw new Error(
        `Plugin "${plugin.id}" is already registered.${formatRemovalHint(options?.specifier)}`,
      );
    }
    this.pluginsById.set(plugin.id, plugin);
    this.activeRegistration = {
      pluginId: plugin.id,
      specifier: options?.specifier,
    };
    try {
      await plugin.register(this);
    } catch (error) {
      this.pluginsById.delete(plugin.id);
      throw error;
    } finally {
      this.activeRegistration = null;
    }
  }

  getPlugin(id: string): PairPlugin | undefined {
    return this.pluginsById.get(id);
  }
  hasPlugin(id: string): boolean {
    return this.pluginsById.has(id);
  }
  listPlugins(): readonly PairPlugin[] {
    return [...this.pluginsById.values()];
  }
  listPluginIds(): string[] {
    return [...this.pluginsById.keys()];
  }
  listPluginDescriptors(): PluginDescriptor[] {
    return [...this.pluginsById.values()]
      .map((p) => ({ id: p.id, version: p.version ?? "0.0.0" }))
      .toSorted((a, b) => a.id.localeCompare(b.id));
  }
  computeFingerprint(hubVersion: string, buildHash?: string): string {
    return computeHubFingerprint(
      hubVersion,
      this.listPluginDescriptors(),
      buildHash ?? this.buildHash,
    );
  }
  listNotificationProviders(): readonly NotificationProvider[] {
    return [...this.notificationProviders.values()];
  }
  listSearchAdapters(): readonly SearchAdapter[] {
    return [...this.searchAdapters.values()];
  }
  listRoutes(): readonly PluginRoute[] {
    return this.routes;
  }
  listRoutePrefixes(): string[] {
    const prefixes = new Set<string>();
    for (const r of this.routes) {
      if (r.prefix) prefixes.add(normalizePrefix(r.prefix));
    }
    return [...prefixes];
  }

  async collectSearchDocuments(): Promise<SearchDocument[]> {
    const docs: SearchDocument[] = [];
    for (const adapter of this.searchAdapters.values()) {
      for (const item of await adapter.listDocuments()) {
        docs.push(SearchDocumentSchema.parse(item));
      }
    }
    return docs;
  }

  async collectNotifications(): Promise<NotificationItem[]> {
    const items: NotificationItem[] = [];
    for (const provider of this.notificationProviders.values()) {
      for (const item of await provider.listNotifications()) {
        items.push(NotificationItemSchema.parse(item));
      }
    }
    return items;
  }

  async markProviderNotificationRead(notificationId: string): Promise<void> {
    for (const provider of this.notificationProviders.values()) {
      await provider.markRead?.(notificationId);
    }
  }

  async dispatchRoute(ctx: PluginRouteContext): Promise<boolean> {
    for (const route of this.routes) {
      if (
        matchesPluginRoute(route, ctx.method, ctx.pathname) &&
        (await route.handle(ctx)) !== false
      ) {
        return true;
      }
    }
    return false;
  }
}

function matchesPluginRoute(
  route: PluginRoute,
  method: string,
  pathname: string,
): boolean {
  if (route.method && route.method.toUpperCase() !== method.toUpperCase()) {
    return false;
  }
  if (route.match) return route.match(pathname);
  if (!route.prefix) return false;
  const prefix = normalizePrefix(route.prefix);
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

export interface PairPluginFactoryContext {
  readonly stateDir: string;
  readonly configDir: string;
  readonly env: NodeJS.ProcessEnv;
}

export type PairPluginFactory = (
  ctx: PairPluginFactoryContext,
) => PairPlugin | Promise<PairPlugin>;

function isPairPlugin(value: unknown): value is PairPlugin {
  if (typeof value !== "object" || value === null) return false;
  const id = Reflect.get(value, "id");
  return (
    typeof id === "string" &&
    id.trim().length > 0 &&
    typeof Reflect.get(value, "register") === "function"
  );
}

function resolveImportTarget(specifier: string, baseDir?: string): string {
  if (specifier.startsWith("file://")) return specifier;
  if (path.isAbsolute(specifier) || /^\.\.?[/\\]/.test(specifier)) {
    const resolved = path.isAbsolute(specifier)
      ? specifier
      : path.resolve(baseDir ?? process.cwd(), specifier);
    return pathToFileURL(resolved).href;
  }
  return specifier;
}

function pickModuleExport(mod: object): unknown {
  for (const key of [
    "createPairAppPlugin",
    "createPairPlugin",
    "default",
    "plugin",
  ]) {
    const val: unknown = Reflect.get(mod, key);
    if (
      key.startsWith("create") ? typeof val === "function" : val !== undefined
    ) {
      return val;
    }
  }
  return undefined;
}

async function importPluginModule(
  trimmed: string,
  hint: string,
  baseDir?: string,
): Promise<object> {
  let mod: unknown;
  try {
    mod = await import(resolveImportTarget(trimmed, baseDir));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to load plugin "${trimmed}": ${reason}.${hint}`, {
      cause: error,
    });
  }
  if (typeof mod !== "object" || mod === null) {
    throw new Error(
      `Plugin "${trimmed}" did not export an object or module namespace.${hint}`,
    );
  }
  return mod;
}

async function loadPluginFromSpecifier(
  specifier: string,
  ctx: PairPluginFactoryContext,
  baseDir?: string,
): Promise<PairPlugin> {
  const trimmed = specifier.trim();
  if (!trimmed) {
    throw new Error("Configured plugin specifier must not be empty.");
  }
  const hint = formatRemovalHint(trimmed);
  const mod = await importPluginModule(trimmed, hint, baseDir);
  const candidate = pickModuleExport(mod);
  if (candidate === undefined) {
    throw new Error(
      `Plugin "${trimmed}" must export createPairAppPlugin, createPairPlugin, or a default plugin/factory.${hint}`,
    );
  }
  let resolved: unknown;
  try {
    resolved =
      typeof candidate === "function" ? await candidate(ctx) : candidate;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Plugin "${trimmed}" failed during initialization: ${reason}.${hint}`,
      { cause: error },
    );
  }
  if (!isPairPlugin(resolved)) {
    throw new Error(
      `Plugin "${trimmed}" did not return a valid PairPlugin (expected non-empty "id" and "register" function).${hint}`,
    );
  }
  return resolved;
}

export async function loadConfiguredPlugins(options: {
  readonly specifiers: readonly string[];
  readonly ctx: PairPluginFactoryContext;
  readonly baseDir?: string;
}): Promise<
  Array<{ readonly specifier: string; readonly plugin: PairPlugin }>
> {
  const entries: Array<{
    readonly specifier: string;
    readonly plugin: PairPlugin;
  }> = [];
  const seenIds = new Map<string, string>();
  for (const rawSpecifier of options.specifiers) {
    const specifier = rawSpecifier.trim();
    const plugin = await loadPluginFromSpecifier(
      specifier,
      options.ctx,
      options.baseDir,
    );
    const prev = seenIds.get(plugin.id);
    if (prev !== undefined) {
      throw new Error(
        `Duplicate plugin id "${plugin.id}" from "${specifier}" (already loaded from "${prev}").${formatRemovalHint(specifier)}`,
      );
    }
    seenIds.set(plugin.id, specifier);
    entries.push({ specifier, plugin });
  }
  return entries;
}
