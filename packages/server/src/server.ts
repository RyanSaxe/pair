import http from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { getOverlayAssetHash } from "@ryansaxe/pair-overlay";
import type { PairPlugin } from "@ryansaxe/pair-protocol";
import { ZodError } from "zod";
import { ShikiHighlightService } from "./compiler/highlight.ts";
import { TsxCompiler } from "./compiler/tsx.ts";
import {
  loadConfig,
  loadMcpSettings,
  resolveConfigDir,
  resolveHubHost,
  resolveHubPort,
  resolveStateDir,
} from "./config.ts";
import type { ServerConfig } from "./config.ts";
import { InvalidIdError } from "./fs-utils.ts";
import {
  DEFAULT_OVERLAY_SCRIPT_URL,
  HttpError,
  buildOverlayInjectionHtml,
  formatHostForUrl,
  sendError,
  sendJson,
  validateCsrf,
} from "./http-utils.ts";
import { PairIndexDb } from "./index-db.ts";
import { PluginHost, loadConfiguredPlugins } from "./plugins.ts";
import { handleArtifactViewRoutes } from "./routes-artifact-views.ts";
import { startQuietRunNudgeLoop } from "./thread-wake.ts";
import { handleGenericCollectionFallback } from "./routes-collection-views.ts";
import { handleAssetAndComputeRoutes } from "./routes-assets.ts";
import {
  getHubPackageVersion,
  handleLifecycleRoutes,
  resolveEffectiveBuildHash,
} from "./routes-lifecycle.ts";
import { handleOverlayBridgeRoutes } from "./routes-overlay.ts";
import {
  handleArtifactApiRoutes,
  handleDiscoveryRoutes,
  handleSystemRoutes,
} from "./routes-system.ts";
import type {
  HubRpcHandler,
  PluginSyncState,
  ServerRouteContext,
} from "./routes-system.ts";
import { SseBroker } from "./sse.ts";
import { PairStore } from "./storage.ts";
import { DEFAULT_MAX_UPLOAD_BYTES, PayloadTooLargeError } from "./uploads.ts";

const MUTATING_METHODS = new Set(["POST", "PATCH", "PUT", "DELETE"]);

export interface PairServerOptions {
  readonly port?: number;
  readonly host?: string;
  readonly publicHost?: string;
  readonly stateDir?: string;
  readonly configDir?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly maxUploadBytes?: number;
  readonly overlayScriptUrl?: string;
  readonly overlayBundle?: string;
  readonly heartbeatMs?: number;
  readonly upstreamTimeoutMs?: number;
  readonly plugins?: readonly PairPlugin[];
  readonly defaultPlugins?: readonly PairPlugin[];
  readonly pluginSpecifiers?: readonly string[];
  readonly loadSettingsPlugins?: boolean;
  readonly buildHash?: string;
  readonly onShutdown?: () => void;
  readonly rpcHandler?: HubRpcHandler;
  readonly rpcToken?: string;
}

export type CreatePairServerOptions = PairServerOptions;

function assertNonEmptyOption(value: string | undefined, name: string): void {
  if (value !== undefined && value.trim().length === 0) {
    throw new Error(`createPairServer option "${name}" must not be empty.`);
  }
}

function assertValidPort(port: number | undefined): void {
  if (port === undefined) return;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(
      `Invalid port "${String(port)}": expected an integer between 0 and 65535.`,
    );
  }
}

function assertPositiveInt(value: number | undefined, name: string): void {
  if (value === undefined) return;
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(
      `Invalid ${name} "${String(value)}": expected a positive integer.`,
    );
  }
}

function assertFiniteMin(
  value: number | undefined,
  name: string,
  min: number,
): void {
  if (value === undefined) return;
  if (!Number.isFinite(value) || value < min) {
    throw new Error(
      `Invalid ${name} "${String(value)}": expected a number >= ${min}.`,
    );
  }
}

function validateServerOptions(options: PairServerOptions): void {
  assertValidPort(options.port);
  assertNonEmptyOption(options.host, "host");
  assertNonEmptyOption(options.stateDir, "stateDir");
  assertNonEmptyOption(options.configDir, "configDir");
  assertPositiveInt(options.maxUploadBytes, "maxUploadBytes");
  assertFiniteMin(options.heartbeatMs, "heartbeatMs", 0);
  if (
    options.upstreamTimeoutMs !== undefined &&
    (!Number.isFinite(options.upstreamTimeoutMs) ||
      options.upstreamTimeoutMs <= 0)
  ) {
    throw new Error(
      `Invalid upstreamTimeoutMs "${String(options.upstreamTimeoutMs)}": expected a positive number.`,
    );
  }
}

function buildAllowedHosts(options: {
  bindHost: string;
  publicHost?: string;
  configHost?: string;
}): Set<string> {
  const hosts = new Set<string>(["127.0.0.1", "localhost", "::1", "[::1]"]);
  hosts.add(options.bindHost.toLowerCase());
  if (options.publicHost) hosts.add(options.publicHost.toLowerCase());
  if (options.configHost) hosts.add(options.configHost.toLowerCase());
  return hosts;
}

function requiresCsrfCheck(pathname: string, method: string): boolean {
  if (!MUTATING_METHODS.has(method)) return false;
  if (pathname.startsWith("/api/")) return true;
  if (pathname === "/__pair/api/highlight-batch") return false;
  return pathname.startsWith("/__pair/api/");
}

function formatErrorResponse(res: ServerResponse, error: unknown): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  if (error instanceof PayloadTooLargeError) {
    res.setHeader("Connection", "close");
    sendJson(res, 413, { error: error.message, maxBytes: error.maxBytes });
    return;
  }
  if (error instanceof HttpError) {
    sendError(res, error.statusCode, error.message);
    return;
  }
  if (error instanceof InvalidIdError) {
    sendError(res, 400, error.message);
    return;
  }
  if (error instanceof ZodError) {
    const first = error.issues[0];
    const fieldPath = first?.path.length ? `${first.path.join(".")}: ` : "";
    sendError(
      res,
      400,
      first ? `${fieldPath}${first.message}` : "Validation failed.",
    );
    return;
  }
  const message =
    error instanceof Error ? error.message : "Internal server error.";
  sendError(res, 500, message);
}

async function indexRegisteredPlugins(
  plugins: PluginHost,
  indexDb: PairIndexDb,
  pluginSync: PluginSyncState,
): Promise<void> {
  if (plugins.listPlugins().length === 0) return;
  const pluginDocs = await plugins.collectSearchDocuments();
  indexDb.rebuild();
  indexDb.upsertDocuments(pluginDocs);
  const pluginNotifs = await plugins.collectNotifications();
  indexDb.upsertNotifications(pluginNotifs);
  const now = Date.now();
  pluginSync.docsDirty = false;
  pluginSync.docsSyncedAtMs = now;
  pluginSync.notificationsDirty = false;
  pluginSync.notificationsSyncedAtMs = now;
}

function collectPluginSpecifiers(
  serverOptions: PairServerOptions,
  env: NodeJS.ProcessEnv,
): string[] {
  const settingsSpecifiers =
    serverOptions.loadSettingsPlugins === false
      ? []
      : loadMcpSettings({ configDir: serverOptions.configDir, env }).plugins;
  return [...settingsSpecifiers, ...(serverOptions.pluginSpecifiers ?? [])];
}

async function registerServerPlugins(options: {
  readonly serverOptions: PairServerOptions;
  readonly plugins: PluginHost;
  readonly indexDb: PairIndexDb;
  readonly pluginSync: PluginSyncState;
  readonly stateDir: string;
  readonly configDir: string;
  readonly env: NodeJS.ProcessEnv;
}): Promise<void> {
  const {
    serverOptions,
    plugins,
    indexDb,
    pluginSync,
    stateDir,
    configDir,
    env,
  } = options;

  for (const plugin of serverOptions.plugins ?? []) {
    await plugins.registerPlugin(plugin);
  }

  const specifiers = collectPluginSpecifiers(serverOptions, env);
  if (specifiers.length > 0) {
    const loaded = await loadConfiguredPlugins({
      specifiers,
      ctx: { stateDir, configDir, env },
    });
    for (const entry of loaded) {
      await plugins.registerPlugin(entry.plugin, {
        specifier: entry.specifier,
      });
    }
  }

  for (const plugin of serverOptions.defaultPlugins ?? []) {
    if (!plugins.hasPlugin(plugin.id)) {
      await plugins.registerPlugin(plugin);
    }
  }

  await indexRegisteredPlugins(plugins, indexDb, pluginSync);
}

export interface PairServerHandle {
  readonly server: Server;
  readonly prepare: () => Promise<void>;
  readonly listen: () => Promise<{ url: string; port: number }>;
  readonly close: () => Promise<void>;
  readonly setRpcHandler: (
    handler: HubRpcHandler | undefined,
    token?: string,
  ) => void;
  readonly listening: boolean;
  readonly url: string;
  readonly port: number;
  readonly version: string;
  readonly buildHash: string;
  readonly fingerprint: string;
  readonly store: PairStore;
  readonly indexDb: PairIndexDb;
  readonly sse: SseBroker;
  readonly plugins: PluginHost;
  readonly tsxCompiler: TsxCompiler;
  readonly highlighter: ShikiHighlightService;
  readonly getConfig: () => ServerConfig;
}

const CORE_ROUTE_HANDLERS: ReadonlyArray<
  (ctx: ServerRouteContext) => Promise<boolean> | boolean
> = [
  handleLifecycleRoutes,
  handleAssetAndComputeRoutes,
  handleSystemRoutes,
  handleDiscoveryRoutes,
  handleOverlayBridgeRoutes,
  handleArtifactApiRoutes,
  handleArtifactViewRoutes,
];

async function routeRequest(ctx: ServerRouteContext): Promise<void> {
  for (const handler of CORE_ROUTE_HANDLERS) {
    if (await handler(ctx)) return;
  }
  const handledByPlugin = await ctx.plugins.dispatchRoute({
    req: ctx.req,
    res: ctx.res,
    url: ctx.url,
    pathname: ctx.pathname,
    method: ctx.method,
  });
  if (handledByPlugin || (await handleGenericCollectionFallback(ctx))) return;
  sendError(ctx.res, 404, "Not found.");
}

function noopAsync(): Promise<void> {
  return Promise.resolve();
}

function resolveDefaultOverlayScriptUrl(hasCustomBundle: boolean): string {
  if (hasCustomBundle) return DEFAULT_OVERLAY_SCRIPT_URL;
  const hash = getOverlayAssetHash("overlay.js");
  return hash
    ? `${DEFAULT_OVERLAY_SCRIPT_URL}?v=${encodeURIComponent(hash)}`
    : DEFAULT_OVERLAY_SCRIPT_URL;
}

function bindPluginSyncInvalidation(
  sse: SseBroker,
  pluginSync: PluginSyncState,
): void {
  sse.subscribe((eventName) => {
    if (
      eventName === "collection:updated" ||
      eventName === "artifact:updated" ||
      eventName === "thread:updated" ||
      eventName === "feedback:created"
    ) {
      pluginSync.docsDirty = true;
      pluginSync.notificationsDirty = true;
    } else if (
      eventName === "notification:created" ||
      eventName === "notification:read"
    ) {
      pluginSync.notificationsDirty = true;
    }
  });
}

export function createPairServer(
  options: PairServerOptions = {},
): PairServerHandle {
  validateServerOptions(options);
  const env = options.env ?? process.env;
  const stateDir = options.stateDir ?? resolveStateDir(env);
  const configDir = options.configDir ?? resolveConfigDir(env);
  const resolvedHost = resolveHubHost(env);
  const bindHost = options.host ?? resolvedHost.bindHost;
  const publicHost = options.publicHost ?? resolvedHost.publicHost;
  const requestedPort = options.port ?? resolveHubPort(env);
  const maxUploadBytes = options.maxUploadBytes ?? DEFAULT_MAX_UPLOAD_BYTES;
  const overlayScriptUrl =
    options.overlayScriptUrl ??
    resolveDefaultOverlayScriptUrl(options.overlayBundle !== undefined);
  const startedAtMs = Date.now();
  const version = getHubPackageVersion();
  const buildHash = resolveEffectiveBuildHash({
    buildHash: options.buildHash,
    env,
    moduleUrl: import.meta.url,
  });

  let currentConfig = loadConfig(configDir);
  let boundPort = 0;
  let isListening = false;
  let pluginsPrepared = false;
  let activeRpcHandler = options.rpcHandler;
  let activeRpcToken = options.rpcToken;
  const markedReadIds = new Set<string>();
  const pluginSync: PluginSyncState = {
    docsDirty: true,
    docsSyncedAtMs: 0,
    notificationsDirty: true,
    notificationsSyncedAtMs: 0,
  };

  const store = new PairStore(stateDir);
  const indexDb = new PairIndexDb(stateDir, () => ({
    documents: store.buildSearchDocuments(),
    notifications: store.listNotifications(),
  }));
  const sse = new SseBroker({ heartbeatMs: options.heartbeatMs });
  bindPluginSyncInvalidation(sse, pluginSync);
  const plugins = new PluginHost();
  plugins.setBuildHash(buildHash);
  plugins.setHubVersion(version);
  const tsxCompiler = new TsxCompiler({
    configDir,
    getAssetHash: getOverlayAssetHash,
  });
  const highlighter = new ShikiHighlightService(configDir);

  plugins.setServerContext({
    store,
    indexDb,
    sse,
    tsxCompiler,
    stateDir,
    configDir,
    env,
    getConfig: () => currentConfig,
    buildOverlayHtml: (config, opts) =>
      buildOverlayInjectionHtml(config, {
        scriptUrl: opts?.scriptUrl ?? overlayScriptUrl,
        overlayPrefs: currentConfig.overlay ?? {},
      }),
  });

  indexDb.rebuild();

  let closeFn: () => Promise<void> = noopAsync;

  const onRequest = async (
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> => {
    const method = (req.method ?? "GET").toUpperCase();
    const rawUrl = req.url ?? "/";
    const urlHost = formatHostForUrl(bindHost);
    const parsedUrl = new URL(rawUrl, `http://${urlHost}:${boundPort}`);
    const pathname = parsedUrl.pathname;

    const allowedHosts = buildAllowedHosts({
      bindHost,
      publicHost,
      configHost: currentConfig.host,
    });

    if (requiresCsrfCheck(pathname, method)) {
      const csrf = validateCsrf({ req, port: boundPort, allowedHosts });
      if (!csrf.ok) {
        sendError(res, 403, csrf.reason);
        return;
      }
    }

    const ctx: ServerRouteContext = {
      req,
      res,
      url: parsedUrl,
      pathname,
      method,
      store,
      indexDb,
      sse,
      plugins,
      tsxCompiler,
      highlighter,
      configDir,
      env,
      maxUploadBytes,
      overlayScriptUrl,
      overlayBundle: options.overlayBundle,
      upstreamTimeoutMs: options.upstreamTimeoutMs,
      startedAtMs,
      getPort: () => boundPort,
      getAllowedHosts: () => allowedHosts,
      getConfig: () => currentConfig,
      setConfig: (next) => {
        currentConfig = next;
      },
      requestShutdown: async () => {
        await closeFn();
        options.onShutdown?.();
      },
      markedReadIds,
      pluginSync,
      rpcHandler: activeRpcHandler,
      rpcToken: activeRpcToken,
    };

    await routeRequest(ctx);
  };

  const server = http.createServer((req, res) => {
    void onRequest(req, res).catch((error: unknown) => {
      formatErrorResponse(res, error);
    });
  });

  const prepare = async (): Promise<void> => {
    if (pluginsPrepared) return;
    await registerServerPlugins({
      serverOptions: options,
      plugins,
      indexDb,
      pluginSync,
      stateDir,
      configDir,
      env,
    });
    pluginsPrepared = true;
  };

  let stopQuietNudge: (() => void) | null = null;

  const listen = async (): Promise<{ url: string; port: number }> => {
    await prepare();
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(requestedPort, bindHost, () => {
        server.removeListener("error", reject);
        resolve();
      });
    });
    const addr = server.address();
    if (addr && typeof addr === "object") {
      boundPort = addr.port;
    }
    isListening = true;
    stopQuietNudge?.();
    stopQuietNudge = startQuietRunNudgeLoop({ store, configDir, env });
    const url = `http://${formatHostForUrl(bindHost)}:${boundPort}`;
    return { url, port: boundPort };
  };

  const close = async (): Promise<void> => {
    stopQuietNudge?.();
    stopQuietNudge = null;
    sse.close();
    if (server.listening) {
      await new Promise<void>((resolve, reject) => {
        const forceCloseTimer = setTimeout(() => {
          server.closeAllConnections();
        }, 300);
        forceCloseTimer.unref();
        server.close((err) => {
          clearTimeout(forceCloseTimer);
          if (err) reject(err);
          else resolve();
        });
        server.closeIdleConnections();
      });
    }
    isListening = false;
    boundPort = 0;
    indexDb.close();
  };
  closeFn = close;

  return {
    server,
    prepare,
    listen,
    close,
    setRpcHandler: (handler, token): void => {
      activeRpcHandler = handler;
      activeRpcToken = token;
    },
    get listening(): boolean {
      return isListening;
    },
    get url(): string {
      return isListening
        ? `http://${formatHostForUrl(bindHost)}:${boundPort}`
        : "";
    },
    get port(): number {
      return boundPort;
    },
    version,
    buildHash,
    get fingerprint(): string {
      return plugins.computeFingerprint(version, buildHash);
    },
    store,
    indexDb,
    sse,
    plugins,
    tsxCompiler,
    highlighter,
    getConfig: () => currentConfig,
  };
}
