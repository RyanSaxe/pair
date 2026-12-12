import http from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { PairPlugin } from "@ryansaxe/pair-protocol";
import { ZodError } from "zod";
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
  HttpError,
  sendError,
  sendJson,
  validateCsrf,
} from "./http-utils.ts";
import { PairIndexDb } from "./index-db.ts";
import { PluginHost } from "./plugins.ts";
import { handleAssetAndComputeRoutes } from "./routes-assets.ts";
import { handleOverlayBridgeRoutes } from "./routes-overlay.ts";
import {
  handleArtifactApiRoutes,
  handleArtifactViewRoutes,
  handleDiscoveryRoutes,
  handleSystemRoutes,
} from "./routes-system.ts";
import type { ServerRouteContext } from "./routes-system.ts";
import { handleTargetApiRoutes } from "./routes-targets.ts";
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
}

export interface PairServerHandle {
  readonly server: Server;
  readonly listen: () => Promise<{ url: string; port: number }>;
  readonly close: () => Promise<void>;
  readonly listening: boolean;
  readonly url: string;
  readonly port: number;
  readonly store: PairStore;
  readonly indexDb: PairIndexDb;
  readonly sse: SseBroker;
  readonly plugins: PluginHost;
  readonly tsxCompiler: TsxCompiler;
  readonly highlighter: ShikiHighlightService;
  readonly getConfig: () => ServerConfig;
}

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
  if (error instanceof ZodError) {
    const first = error.issues[0];
    sendError(res, 400, first ? first.message : "Validation failed.");
    return;
  }
  const message =
    error instanceof Error ? error.message : "Internal server error.";
  sendError(res, 500, message);
}

async function routeRequest(ctx: ServerRouteContext): Promise<void> {
  if (await handleAssetAndComputeRoutes(ctx)) return;
  if (await handleSystemRoutes(ctx)) return;
  if (await handleDiscoveryRoutes(ctx)) return;
  if (await handleOverlayBridgeRoutes(ctx)) return;
  if (await handleArtifactApiRoutes(ctx)) return;
  if (await handleTargetApiRoutes(ctx)) return;
  if (await handleArtifactViewRoutes(ctx)) return;
  const handledByPlugin = await ctx.plugins.dispatchRoute({
    req: ctx.req,
    res: ctx.res,
    url: ctx.url,
    pathname: ctx.pathname,
    method: ctx.method,
  });
  if (!handledByPlugin) {
    sendError(ctx.res, 404, "Not found.");
  }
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

  let currentConfig = loadConfig(configDir);
  let boundPort = 0;
  let isListening = false;
  const markedReadIds = new Set<string>();

  const store = new PairStore(stateDir);
  const indexDb = new PairIndexDb(stateDir, () => ({
    documents: store.buildSearchDocuments(),
    notifications: store.listNotifications(),
  }));
  const sse = new SseBroker({ heartbeatMs: options.heartbeatMs });
  const plugins = new PluginHost();
  const tsxCompiler = new TsxCompiler({ configDir });
  const highlighter = new ShikiHighlightService(configDir);

  indexDb.rebuild();

  const onRequest = async (
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> => {
    const method = (req.method ?? "GET").toUpperCase();
    const rawUrl = req.url ?? "/";
    const parsedUrl = new URL(rawUrl, `http://${bindHost}:${boundPort}`);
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
      markedReadIds,
    };

    await routeRequest(ctx);
  };

  const server = http.createServer((req, res) => {
    void onRequest(req, res).catch((error: unknown) => {
      formatErrorResponse(res, error);
    });
  });

  const listen = async (): Promise<{ url: string; port: number }> => {
    if (options.plugins) {
      for (const plugin of options.plugins) {
        await plugins.registerPlugin(plugin);
      }
      const pluginDocs = await plugins.collectSearchDocuments();
      for (const doc of pluginDocs) {
        indexDb.upsertDocument(doc);
      }
      const pluginNotifs = await plugins.collectNotifications();
      for (const notif of pluginNotifs) {
        indexDb.upsertNotification(notif);
      }
    }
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
    const url = `http://${bindHost}:${boundPort}`;
    return { url, port: boundPort };
  };

  const close = async (): Promise<void> => {
    sse.close();
    if (server.listening) {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err) reject(err);
          else resolve();
        });
        server.closeAllConnections();
      });
    }
    isListening = false;
    boundPort = 0;
    indexDb.close();
  };

  return {
    server,
    listen,
    close,
    get listening(): boolean {
      return isListening;
    },
    get url(): string {
      return isListening ? `http://${bindHost}:${boundPort}` : "";
    },
    get port(): number {
      return boundPort;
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
