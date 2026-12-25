import http from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { resolveEffectiveBuildHash } from "./build-fingerprint.ts";
import { ShikiHighlightService } from "./compiler/highlight.ts";
import { TsxCompiler } from "./compiler/tsx.ts";
import {
  loadConfig,
  resolveConfigDir,
  resolveHubHost,
  resolveHubPort,
  resolveStateDir,
} from "./config.ts";
import type { ServerConfig } from "./config.ts";
import {
  DEFAULT_OVERLAY_SCRIPT_URL,
  buildOverlayInjectionHtml,
  formatHostForUrl,
  sendError,
  validateCsrf,
} from "./http-utils.ts";
import { PairIndexDb } from "./index-db.ts";
import { PluginHost } from "./plugins.ts";
import { handleArtifactViewRoutes } from "./routes-artifact-views.ts";
import { handleAssetAndComputeRoutes } from "./routes-assets.ts";
import {
  handleArtifactApiRoutes,
  handleDiscoveryRoutes,
} from "./routes-discovery.ts";
import { handleGenericCollectionFallback } from "./routes-collections.ts";
import {
  getHubPackageVersion,
  handleLifecycleRoutes,
} from "./routes-lifecycle.ts";
import { handleOverlayBridgeRoutes } from "./routes-overlay.ts";
import { handleSystemRoutes } from "./routes-system.ts";
import type { HubRpcHandler, ServerRouteContext } from "./routes-system.ts";
import {
  buildAllowedHosts,
  formatErrorResponse,
  registerServerPlugins,
  requiresCsrfCheck,
  validateServerOptions,
} from "./server-setup.ts";
import type { PairServerOptions } from "./server-setup.ts";
import { SseBroker } from "./sse.ts";
import { PairStore } from "./storage.ts";
import { DEFAULT_MAX_UPLOAD_BYTES } from "./uploads.ts";

export type { PairServerOptions } from "./server-setup.ts";
export type CreatePairServerOptions = PairServerOptions;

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
    options.overlayScriptUrl ?? DEFAULT_OVERLAY_SCRIPT_URL;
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

  const store = new PairStore(stateDir);
  const indexDb = new PairIndexDb(stateDir, () => ({
    documents: store.buildSearchDocuments(),
    notifications: store.listNotifications(),
  }));
  const sse = new SseBroker({ heartbeatMs: options.heartbeatMs });
  const plugins = new PluginHost();
  plugins.setBuildHash(buildHash);
  const tsxCompiler = new TsxCompiler({ configDir });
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
        overlayPrefs: currentConfig.overlay,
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
    if (addr && typeof addr === "object") {
      boundPort = addr.port;
    }
    isListening = true;
    const url = `http://${formatHostForUrl(bindHost)}:${boundPort}`;
    return { url, port: boundPort };
  };

  const close = async (): Promise<void> => {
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
