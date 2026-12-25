import type { ServerResponse } from "node:http";
import type { PairPlugin } from "@ryansaxe/pair-protocol";
import { ZodError } from "zod";
import { loadMcpSettings } from "./config.ts";
import { InvalidIdError } from "./fs-utils.ts";
import { HttpError, sendError, sendJson } from "./http-utils.ts";
import type { PairIndexDb } from "./index-db.ts";
import { loadConfiguredPlugins } from "./plugin-loader.ts";
import type { PluginHost } from "./plugins.ts";
import type { HubRpcHandler } from "./routes-system.ts";
import { PayloadTooLargeError } from "./uploads.ts";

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

export function validateServerOptions(options: PairServerOptions): void {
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

export function buildAllowedHosts(options: {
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

export function requiresCsrfCheck(pathname: string, method: string): boolean {
  if (!MUTATING_METHODS.has(method)) return false;
  if (pathname.startsWith("/api/")) return true;
  if (pathname === "/__pair/api/highlight-batch") return false;
  return pathname.startsWith("/__pair/api/");
}

export function formatErrorResponse(res: ServerResponse, error: unknown): void {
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
): Promise<void> {
  if (plugins.listPlugins().length === 0) return;
  const pluginDocs = await plugins.collectSearchDocuments();
  indexDb.rebuild();
  for (const doc of pluginDocs) {
    indexDb.upsertDocument(doc);
  }
  const pluginNotifs = await plugins.collectNotifications();
  for (const notif of pluginNotifs) {
    indexDb.upsertNotification(notif);
  }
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

export async function registerServerPlugins(options: {
  readonly serverOptions: PairServerOptions;
  readonly plugins: PluginHost;
  readonly indexDb: PairIndexDb;
  readonly stateDir: string;
  readonly configDir: string;
  readonly env: NodeJS.ProcessEnv;
}): Promise<void> {
  const { serverOptions, plugins, indexDb, stateDir, configDir, env } = options;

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

  await indexRegisteredPlugins(plugins, indexDb);
}
