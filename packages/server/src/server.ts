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
import {
  handleArtifactViewRoutes,
  handleGenericCollectionFallback,
} from "./routes-views.ts";
import { SseBroker } from "./sse.ts";
import { PairStore } from "./storage.ts";
import { startQuietRunNudgeLoop } from "./thread-wake.ts";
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

const noopAsync = (): Promise<void> => Promise.resolve();

function validateOptionNumber(
  value: number | undefined,
  predicate: (n: number) => boolean,
  message: string,
): void {
  if (value !== undefined && !predicate(value)) throw new Error(message);
}

function validateServerOptions(o: PairServerOptions): void {
  validateOptionNumber(
    o.port,
    (n) => Number.isInteger(n) && n >= 0 && n <= 65535,
    `Invalid port "${String(o.port)}": expected an integer between 0 and 65535.`,
  );
  for (const [name, val] of [
    ["host", o.host],
    ["stateDir", o.stateDir],
    ["configDir", o.configDir],
  ] as const) {
    if (val !== undefined && val.trim().length === 0) {
      throw new Error(`createPairServer option "${name}" must not be empty.`);
    }
  }
  validateOptionNumber(
    o.maxUploadBytes,
    (n) => Number.isInteger(n) && n > 0,
    `Invalid maxUploadBytes "${String(o.maxUploadBytes)}": expected a positive integer.`,
  );
  validateOptionNumber(
    o.heartbeatMs,
    (n) => Number.isFinite(n) && n >= 0,
    `Invalid heartbeatMs "${String(o.heartbeatMs)}": expected a number >= 0.`,
  );
  validateOptionNumber(
    o.upstreamTimeoutMs,
    (n) => Number.isFinite(n) && n > 0,
    `Invalid upstreamTimeoutMs "${String(o.upstreamTimeoutMs)}": expected a positive number.`,
  );
}

function buildAllowedHosts(
  bindHost: string,
  publicHost?: string,
  configHost?: string,
): Set<string> {
  const hosts = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
  hosts.add(bindHost.toLowerCase());
  if (publicHost) hosts.add(publicHost.toLowerCase());
  if (configHost) hosts.add(configHost.toLowerCase());
  return hosts;
}

function requiresCsrfCheck(pathname: string, method: string): boolean {
  if (!MUTATING_METHODS.has(method)) return false;
  if (pathname.startsWith("/api/")) return true;
  return (
    pathname !== "/__pair/api/highlight-batch" &&
    pathname.startsWith("/__pair/api/")
  );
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
    const prefix = first?.path.length ? `${first.path.join(".")}: ` : "";
    sendError(
      res,
      400,
      first ? `${prefix}${first.message}` : "Validation failed.",
    );
    return;
  }
  sendError(
    res,
    500,
    error instanceof Error ? error.message : "Internal server error.",
  );
}

async function syncInitialPluginIndex(
  plugins: PluginHost,
  indexDb: PairIndexDb,
  pluginSync: PluginSyncState,
): Promise<void> {
  if (plugins.listPlugins().length === 0) return;
  const pluginDocs = await plugins.collectSearchDocuments();
  indexDb.rebuild();
  indexDb.upsertDocuments(pluginDocs);
  indexDb.upsertNotifications(await plugins.collectNotifications());
  const now = Date.now();
  pluginSync.docsDirty = false;
  pluginSync.docsSyncedAtMs = now;
  pluginSync.notificationsDirty = false;
  pluginSync.notificationsSyncedAtMs = now;
}

async function registerServerPlugins(opts: {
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
  } = opts;
  for (const plugin of serverOptions.plugins ?? []) {
    await plugins.registerPlugin(plugin);
  }
  const settingsSpecs =
    serverOptions.loadSettingsPlugins === false
      ? []
      : loadMcpSettings({ configDir: serverOptions.configDir, env }).plugins;
  const specifiers = [
    ...settingsSpecs,
    ...(serverOptions.pluginSpecifiers ?? []),
  ];
  if (specifiers.length > 0) {
    for (const entry of await loadConfiguredPlugins({
      specifiers,
      ctx: { stateDir, configDir, env },
    })) {
      await plugins.registerPlugin(entry.plugin, {
        specifier: entry.specifier,
      });
    }
  }
  for (const plugin of serverOptions.defaultPlugins ?? []) {
    if (!plugins.hasPlugin(plugin.id)) await plugins.registerPlugin(plugin);
  }
  await syncInitialPluginIndex(plugins, indexDb, pluginSync);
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
  const handled = await ctx.plugins.dispatchRoute({
    req: ctx.req,
    res: ctx.res,
    url: ctx.url,
    pathname: ctx.pathname,
    method: ctx.method,
  });
  if (handled || (await handleGenericCollectionFallback(ctx))) return;
  sendError(ctx.res, 404, "Not found.");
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
  let stopQuietNudge: (() => void) | null = null;

  const onRequest = async (
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> => {
    const method = (req.method ?? "GET").toUpperCase();
    const parsedUrl = new URL(
      req.url ?? "/",
      `http://${formatHostForUrl(bindHost)}:${boundPort}`,
    );
    const allowedHosts = buildAllowedHosts(
      bindHost,
      publicHost,
      currentConfig.host,
    );
    if (requiresCsrfCheck(parsedUrl.pathname, method)) {
      const csrf = validateCsrf({ req, port: boundPort, allowedHosts });
      if (!csrf.ok) {
        sendError(res, 403, csrf.reason);
        return;
      }
    }
    await routeRequest({
      req,
      res,
      url: parsedUrl,
      pathname: parsedUrl.pathname,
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
    });
  };

  const server = http.createServer((req, res) => {
    void onRequest(req, res).catch((err: unknown) =>
      formatErrorResponse(res, err),
    );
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
    if (addr && typeof addr === "object") boundPort = addr.port;
    isListening = true;
    stopQuietNudge?.();
    stopQuietNudge = startQuietRunNudgeLoop({ store, configDir, env });
    return {
      url: `http://${formatHostForUrl(bindHost)}:${boundPort}`,
      port: boundPort,
    };
  };

  const close = async (): Promise<void> => {
    stopQuietNudge?.();
    stopQuietNudge = null;
    sse.close();
    if (server.listening) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => server.closeAllConnections(), 300);
        timer.unref();
        server.close((err) => {
          clearTimeout(timer);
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
    get listening() {
      return isListening;
    },
    get url() {
      return isListening
        ? `http://${formatHostForUrl(bindHost)}:${boundPort}`
        : "";
    },
    get port() {
      return boundPort;
    },
    version,
    buildHash,
    get fingerprint() {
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
