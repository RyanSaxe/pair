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

export interface PluginRoute {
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

function normalizePrefix(prefix: string): string {
  const trimmed = prefix.trim();
  if (trimmed.length <= 1) return trimmed;
  return trimmed.replace(/\/+$/, "");
}

function matchesPluginRoute(
  route: PluginRoute,
  method: string,
  pathname: string,
): boolean {
  if (route.method && route.method.toUpperCase() !== method.toUpperCase()) {
    return false;
  }
  if (route.match) {
    return route.match(pathname);
  }
  if (route.prefix) {
    const clean = normalizePrefix(route.prefix);
    return pathname === clean || pathname.startsWith(`${clean}/`);
  }
  return false;
}

interface RegisteredPrefixOwner {
  readonly ownerId: string;
  readonly method: string | null;
}

function prefixesConflict(
  existing: RegisteredPrefixOwner,
  incomingMethod: string | null,
  incomingOwner: string,
): boolean {
  if (existing.ownerId === incomingOwner) return false;
  if (existing.method === null || incomingMethod === null) return true;
  return existing.method === incomingMethod;
}

function formatRemovalHint(specifier: string | undefined): string {
  return specifier
    ? ` Run "pair-mcp plugin remove ${specifier}" to disable it.`
    : "";
}

const SEMVER_RE =
  /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/;
const NUMERIC_IDENT_RE = /^\d+$/;

interface ParsedSemver {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: readonly string[];
}

function parseSemver(version: string): ParsedSemver | null {
  const match = SEMVER_RE.exec(version.trim());
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split(".") : [],
  };
}

function compareSemverIdentifier(a: string, b: string): number {
  if (a === b) return 0;
  const aNum = NUMERIC_IDENT_RE.test(a);
  const bNum = NUMERIC_IDENT_RE.test(b);
  if (aNum && bNum) return Number(a) - Number(b);
  if (aNum !== bNum) return aNum ? -1 : 1;
  return a < b ? -1 : 1;
}

function comparePrerelease(a: readonly string[], b: readonly string[]): number {
  if (a.length === 0 && b.length === 0) return 0;
  if (a.length === 0) return 1;
  if (b.length === 0) return -1;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const diff = compareSemverIdentifier(a[i] ?? "", b[i] ?? "");
    if (diff !== 0) return diff;
  }
  return a.length - b.length;
}

function compareSemver(a: ParsedSemver, b: ParsedSemver): number {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  if (a.patch !== b.patch) return a.patch - b.patch;
  return comparePrerelease(a.prerelease, b.prerelease);
}

function assertPluginMinHubVersion(
  plugin: PairPlugin,
  hubVersion: string,
  hint: string,
): void {
  if (plugin.minHubVersion === undefined) return;
  if (typeof plugin.minHubVersion !== "string") {
    throw new Error(
      `Plugin "${plugin.id}" declares invalid minHubVersion "${String(plugin.minHubVersion)}". Expected semver like "1.0.0".${hint}`,
    );
  }
  const requiredRaw = plugin.minHubVersion.trim();
  if (!requiredRaw) return;
  const required = parseSemver(requiredRaw);
  if (!required) {
    throw new Error(
      `Plugin "${plugin.id}" declares invalid minHubVersion "${plugin.minHubVersion}". Expected semver like "1.0.0".${hint}`,
    );
  }
  const normalizedHub = hubVersion.trim();
  const current = parseSemver(normalizedHub);
  if (!current) return;
  if (current.major === 0 && current.minor === 0 && current.patch === 0) return;
  if (compareSemver(current, required) < 0) {
    throw new Error(
      `Plugin "${plugin.id}" requires pair-mcp hub >= ${requiredRaw}, but hub is ${normalizedHub}. Update @ryansaxe/pair-mcp to >= ${requiredRaw}.${hint}`,
    );
  }
}

export function assertPluginCompatibility(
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
  const hubVersion = options?.hubVersion ?? getHubPackageVersion();
  assertPluginMinHubVersion(plugin, hubVersion, hint);
}

export function computeHubFingerprint(
  hubVersion: string,
  plugins: readonly PluginDescriptor[],
  buildHash?: string,
): string {
  const trimmedHash = buildHash?.trim() ?? "";
  const hubSegment = trimmedHash
    ? `hub@${hubVersion}+${trimmedHash}`
    : `hub@${hubVersion}`;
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
  private readonly prefixOwners = new Map<string, RegisteredPrefixOwner[]>();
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

  private assertUniqueRoutePrefix(route: PluginRoute): void {
    if (!route.prefix) return;
    const prefix = normalizePrefix(route.prefix);
    const ownerId = this.activeRegistration?.pluginId ?? "__direct__";
    const incomingMethod = route.method ? route.method.toUpperCase() : null;
    const existingList = this.prefixOwners.get(prefix) ?? [];
    for (const existing of existingList) {
      if (prefixesConflict(existing, incomingMethod, ownerId)) {
        const hint = formatRemovalHint(this.activeRegistration?.specifier);
        throw new Error(
          `Plugin "${ownerId}" cannot register duplicate route prefix "${prefix}" (already claimed by "${existing.ownerId}").${hint}`,
        );
      }
    }
    existingList.push({ ownerId, method: incomingMethod });
    this.prefixOwners.set(prefix, existingList);
  }

  registerRoute(route: PluginRoute): void {
    this.assertUniqueRoutePrefix(route);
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
      const hint = formatRemovalHint(options?.specifier);
      throw new Error(`Plugin "${plugin.id}" is already registered.${hint}`);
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
      .map((plugin) => ({
        id: plugin.id,
        version: plugin.version ?? "0.0.0",
      }))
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
    for (const route of this.routes) {
      if (route.prefix) {
        prefixes.add(normalizePrefix(route.prefix));
      }
    }
    return [...prefixes];
  }

  async collectSearchDocuments(): Promise<SearchDocument[]> {
    const docs: SearchDocument[] = [];
    for (const adapter of this.searchAdapters.values()) {
      const items = await adapter.listDocuments();
      for (const item of items) {
        docs.push(SearchDocumentSchema.parse(item));
      }
    }
    return docs;
  }

  async collectNotifications(): Promise<NotificationItem[]> {
    const items: NotificationItem[] = [];
    for (const provider of this.notificationProviders.values()) {
      const list = await provider.listNotifications();
      for (const item of list) {
        items.push(NotificationItemSchema.parse(item));
      }
    }
    return items;
  }

  async markProviderNotificationRead(notificationId: string): Promise<void> {
    for (const provider of this.notificationProviders.values()) {
      if (provider.markRead) {
        await provider.markRead(notificationId);
      }
    }
  }

  async dispatchRoute(ctx: PluginRouteContext): Promise<boolean> {
    for (const route of this.routes) {
      if (matchesPluginRoute(route, ctx.method, ctx.pathname)) {
        const result = await route.handle(ctx);
        if (result !== false) {
          return true;
        }
      }
    }
    return false;
  }
}

export interface PairPluginFactoryContext {
  readonly stateDir: string;
  readonly configDir: string;
  readonly env: NodeJS.ProcessEnv;
}

export type PairPluginFactory = (
  ctx: PairPluginFactoryContext,
) => PairPlugin | Promise<PairPlugin>;

export interface LoadedPluginEntry {
  readonly specifier: string;
  readonly plugin: PairPlugin;
}

export interface LoadConfiguredPluginsOptions {
  readonly specifiers: readonly string[];
  readonly ctx: PairPluginFactoryContext;
  readonly baseDir?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isPairPlugin(value: unknown): value is PairPlugin {
  if (!isRecord(value)) return false;
  const id = Reflect.get(value, "id");
  const register = Reflect.get(value, "register");
  return (
    typeof id === "string" &&
    id.trim().length > 0 &&
    typeof register === "function"
  );
}

function resolveImportTarget(specifier: string, baseDir?: string): string {
  if (specifier.startsWith("file://")) {
    return specifier;
  }
  if (
    path.isAbsolute(specifier) ||
    specifier.startsWith("./") ||
    specifier.startsWith("../") ||
    specifier.startsWith(".\\") ||
    specifier.startsWith("..\\")
  ) {
    const resolved = path.isAbsolute(specifier)
      ? specifier
      : path.resolve(baseDir ?? process.cwd(), specifier);
    return pathToFileURL(resolved).href;
  }
  return specifier;
}

async function invokeFactoryOrPlugin(
  candidate: unknown,
  ctx: PairPluginFactoryContext,
): Promise<unknown> {
  if (typeof candidate === "function") {
    return await candidate(ctx);
  }
  return candidate;
}

function pickModuleExport(mod: Record<string, unknown>): unknown {
  const appFactory = Reflect.get(mod, "createPairAppPlugin");
  if (typeof appFactory === "function") return appFactory;
  const pairFactory = Reflect.get(mod, "createPairPlugin");
  if (typeof pairFactory === "function") return pairFactory;
  const def = Reflect.get(mod, "default");
  if (def !== undefined) return def;
  const pluginExport = Reflect.get(mod, "plugin");
  if (pluginExport !== undefined) return pluginExport;
  return undefined;
}

export async function loadPluginFromSpecifier(
  specifier: string,
  ctx: PairPluginFactoryContext,
  baseDir?: string,
): Promise<PairPlugin> {
  const trimmed = specifier.trim();
  if (trimmed.length === 0) {
    throw new Error("Configured plugin specifier must not be empty.");
  }

  let mod: unknown;
  try {
    const target = resolveImportTarget(trimmed, baseDir);
    mod = await import(target);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Failed to load plugin "${trimmed}": ${reason}.${formatRemovalHint(trimmed)}`,
      { cause: error },
    );
  }

  if (!isRecord(mod)) {
    throw new Error(
      `Plugin "${trimmed}" did not export an object or module namespace.${formatRemovalHint(trimmed)}`,
    );
  }

  const candidate = pickModuleExport(mod);
  if (candidate === undefined) {
    throw new Error(
      `Plugin "${trimmed}" must export createPairAppPlugin, createPairPlugin, or a default plugin/factory.${formatRemovalHint(trimmed)}`,
    );
  }

  let resolved: unknown;
  try {
    resolved = await invokeFactoryOrPlugin(candidate, ctx);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Plugin "${trimmed}" failed during initialization: ${reason}.${formatRemovalHint(trimmed)}`,
      { cause: error },
    );
  }

  if (!isPairPlugin(resolved)) {
    throw new Error(
      `Plugin "${trimmed}" did not return a valid PairPlugin (expected non-empty "id" and "register" function).${formatRemovalHint(trimmed)}`,
    );
  }
  return resolved;
}

export async function loadConfiguredPlugins(
  options: LoadConfiguredPluginsOptions,
): Promise<LoadedPluginEntry[]> {
  const entries: LoadedPluginEntry[] = [];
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
