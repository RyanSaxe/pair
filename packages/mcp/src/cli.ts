#!/usr/bin/env node
import { realpathSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { PairPlugin } from "@ryansaxe/pair-protocol";
import {
  PluginHost,
  addPluginToSettings,
  createPairServer,
  loadConfiguredPlugins,
  loadMcpSettings,
  removePluginFromSettings,
  resolveConfigDir,
  resolveHubHost,
  resolveHubPort,
  resolveStateDir,
} from "@ryansaxe/pair-server";
import type {
  PairPluginFactory,
  PairServerHandle,
} from "@ryansaxe/pair-server";
import { z } from "zod";
import { createPairMcpServer, getMcpPackageVersion } from "./server.ts";

const HealthResponseSchema = z.object({
  ok: z.literal(true),
  fingerprint: z.string().optional(),
  plugins: z.array(z.string()).optional(),
});

type HubHealthInfo = z.infer<typeof HealthResponseSchema>;

export interface StartPairMcpCliOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly port?: number;
  readonly host?: string;
  readonly stateDir?: string;
  readonly configDir?: string;
  readonly referencesDir?: string;
  readonly plugins?: readonly PairPlugin[];
  readonly defaultPlugins?: readonly PairPlugin[];
  readonly defaultPluginFactories?: readonly PairPluginFactory[];
  readonly loadSettingsPlugins?: boolean;
  readonly transport?: Transport;
}

export interface StartedPairMcpCli {
  readonly hub: PairServerHandle;
  readonly mcpServer: McpServer;
  readonly baseUrl: string;
  readonly attached: boolean;
  readonly restarted: boolean;
  readonly close: () => Promise<void>;
}

export interface PairMcpCliIo {
  readonly stdout?: (line: string) => void;
  readonly stderr?: (line: string) => void;
  readonly env?: NodeJS.ProcessEnv;
  readonly configDir?: string;
  readonly stateDir?: string;
  readonly defaultPluginFactories?: readonly PairPluginFactory[];
}

function isAddrInUseError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  if (!("code" in error)) return false;
  return error.code === "EADDRINUSE";
}

function probePairHealth(
  baseUrl: string,
  timeoutMs = 1500,
): Promise<HubHealthInfo | null> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (info: HubHealthInfo | null): void => {
      if (settled) return;
      settled = true;
      resolve(info);
    };
    const req = http.get(`${baseUrl}/health`, { timeout: timeoutMs }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer | string) => {
        chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
      });
      res.on("end", () => {
        if (res.statusCode !== 200) {
          done(null);
          return;
        }
        try {
          const parsed: unknown = JSON.parse(
            Buffer.concat(chunks).toString("utf8"),
          );
          const result = HealthResponseSchema.safeParse(parsed);
          done(result.success ? result.data : null);
        } catch {
          done(null);
        }
      });
      res.on("error", () => done(null));
    });
    req.on("timeout", () => {
      req.destroy();
      done(null);
    });
    req.on("error", () => done(null));
  });
}

function requestHubShutdown(
  baseUrl: string,
  timeoutMs = 1500,
): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };
    const target = new URL(`${baseUrl}/api/system/shutdown`);
    const req = http.request(
      target,
      {
        method: "POST",
        timeout: timeoutMs,
        headers: {
          "Content-Type": "application/json",
          "Content-Length": 2,
          Origin: baseUrl,
        },
      },
      (res) => {
        res.resume();
        res.on("end", () => done(res.statusCode === 200));
        res.on("error", () => done(false));
      },
    );
    req.on("timeout", () => {
      req.destroy();
      done(false);
    });
    req.on("error", () => done(false));
    req.end("{}");
  });
}

function parseUrlPort(parsed: URL): number | null {
  const defaultPort = parsed.protocol === "https:" ? 443 : 80;
  const port = parsed.port ? Number(parsed.port) : defaultPort;
  return Number.isInteger(port) && port >= 0 && port <= 65535 ? port : null;
}

function parseHubUrlFallback(
  rawUrl: string | undefined,
): { host: string; port: number } | null {
  const trimmed = rawUrl?.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  const isHttp = parsed.protocol === "http:" || parsed.protocol === "https:";
  if (!isHttp || !parsed.hostname) return null;
  const port = parseUrlPort(parsed);
  if (port === null) return null;
  return { host: parsed.hostname.replace(/^\[(.*)\]$/, "$1"), port };
}

function resolveEnvWithHubUrl(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const fallback = parseHubUrlFallback(env.PAIR_HUB_URL);
  if (!fallback) return env;
  return {
    ...env,
    PAIR_HUB_HOST: env.PAIR_HUB_HOST?.trim() || fallback.host,
    PAIR_HUB_PORT: env.PAIR_HUB_PORT?.trim() || String(fallback.port),
  };
}

function resolveCliHubEndpoint(
  options: StartPairMcpCliOptions,
  env: NodeJS.ProcessEnv,
): { port: number; bindHost: string; publicHost?: string } {
  const effectiveEnv = resolveEnvWithHubUrl(env);
  const resolvedHost = resolveHubHost(effectiveEnv);
  return {
    port: options.port ?? resolveHubPort(effectiveEnv),
    bindHost: options.host ?? resolvedHost.bindHost,
    ...(resolvedHost.publicHost ? { publicHost: resolvedHost.publicHost } : {}),
  };
}

function formatHostForUrl(host: string): string {
  if (host === "0.0.0.0") return "127.0.0.1";
  if (host === "::" || host === "[::]") return "[::1]";
  return host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
}

async function retryListenAfterShutdown(
  hub: PairServerHandle,
  existingUrl: string,
): Promise<{ url: string; port: number }> {
  const maxAttempts = 40;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    await delay(50);
    try {
      return await hub.listen();
    } catch (error) {
      if (!isAddrInUseError(error) || attempt === maxAttempts - 1) {
        throw new Error(
          `Failed to restart stale pair hub at ${existingUrl}: port remained in use after shutdown request.`,
          { cause: error },
        );
      }
    }
  }
  throw new Error(`Failed to restart stale pair hub at ${existingUrl}.`);
}

async function bootOrAttachHub(options: {
  hub: PairServerHandle;
  bindHost: string;
  port: number;
}): Promise<{ baseUrl: string; attached: boolean; restarted: boolean }> {
  await options.hub.prepare();
  try {
    const bound = await options.hub.listen();
    return { baseUrl: bound.url, attached: false, restarted: false };
  } catch (error) {
    if (!isAddrInUseError(error) || options.port === 0) {
      throw error;
    }
    const existingUrl = `http://${formatHostForUrl(options.bindHost)}:${options.port}`;
    const health = await probePairHealth(existingUrl);
    if (!health) {
      throw new Error(
        `Port ${options.port} on ${options.bindHost} is in use by another process that is not a pair hub.`,
        { cause: error },
      );
    }
    if (health.fingerprint === options.hub.fingerprint) {
      return { baseUrl: existingUrl, attached: true, restarted: false };
    }
    const stopped = await requestHubShutdown(existingUrl);
    if (!stopped) {
      throw new Error(
        `Running pair hub at ${existingUrl} has stale fingerprint "${health.fingerprint ?? "unknown"}" (expected "${options.hub.fingerprint}") and refused shutdown.`,
        { cause: error },
      );
    }
    const bound = await retryListenAfterShutdown(options.hub, existingUrl);
    return { baseUrl: bound.url, attached: false, restarted: true };
  }
}

async function instantiateDefaultPlugins(options: {
  readonly defaultPlugins?: readonly PairPlugin[];
  readonly defaultPluginFactories?: readonly PairPluginFactory[];
  readonly stateDir: string;
  readonly configDir: string;
  readonly env: NodeJS.ProcessEnv;
}): Promise<PairPlugin[]> {
  const plugins: PairPlugin[] = [...(options.defaultPlugins ?? [])];
  for (const factory of options.defaultPluginFactories ?? []) {
    plugins.push(
      await factory({
        stateDir: options.stateDir,
        configDir: options.configDir,
        env: options.env,
      }),
    );
  }
  return plugins;
}

function relaySseEventToHub(
  baseUrl: string,
  event: string,
  data: unknown,
): void {
  const payload = JSON.stringify({ event, data });
  const targetUrl = new URL("/api/system/broadcast", baseUrl);
  const req = http.request(
    targetUrl,
    {
      method: "POST",
      timeout: 2_000,
      headers: {
        "content-type": "application/json",
        "content-length": Buffer.byteLength(payload),
      },
    },
    (res) => {
      res.resume();
    },
  );
  req.on("timeout", () => req.destroy());
  req.on("error", () => {
    // Primary hub may have restarted or exited; ignore relay failure.
  });
  req.end(payload);
}

export async function startPairMcpCli(
  options: StartPairMcpCliOptions = {},
): Promise<StartedPairMcpCli> {
  const env = options.env ?? process.env;
  const stateDir = options.stateDir ?? resolveStateDir(env);
  const configDir = options.configDir ?? resolveConfigDir(env);
  const { port, bindHost, publicHost } = resolveCliHubEndpoint(options, env);
  const defaultPlugins = await instantiateDefaultPlugins({
    defaultPlugins: options.defaultPlugins,
    defaultPluginFactories: options.defaultPluginFactories,
    stateDir,
    configDir,
    env,
  });

  const hub = createPairServer({
    port,
    host: bindHost,
    publicHost,
    stateDir,
    configDir: options.configDir,
    env,
    plugins: options.plugins,
    defaultPlugins,
    loadSettingsPlugins: options.loadSettingsPlugins,
  });

  const { baseUrl, attached, restarted } = await bootOrAttachHub({
    hub,
    bindHost,
    port,
  });

  const stopRelay = attached
    ? hub.sse.subscribe((event, data) => {
        relaySseEventToHub(baseUrl, event, data);
      })
    : null;

  const mcpServer = createPairMcpServer({
    hub,
    baseUrl,
    referencesDir: options.referencesDir,
    env,
  });

  const transport = options.transport ?? new StdioServerTransport();
  await mcpServer.connect(transport);

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    stopRelay?.();
    await mcpServer.close();
    await hub.close();
  };

  return { hub, mcpServer, baseUrl, attached, restarted, close };
}

export function shouldPrintHelp(argv: readonly string[]): boolean {
  return argv.includes("--help") || argv.includes("-h");
}

export function formatPairMcpHelp(): string {
  return [
    "Usage: pair-mcp [command] [options]",
    "",
    "Start the @ryansaxe/pair-mcp stdio server connected to a local pair hub,",
    "or manage configured hub plugins.",
    "",
    "Commands:",
    "  plugin list                  List configured hub plugins in settings.json",
    "  plugin add <specifier>       Validate and enable a hub plugin package or path",
    "  plugin remove <specifier>    Remove a configured hub plugin from settings.json",
    "",
    "Options:",
    "  -h, --help                   Show this help message and exit",
    "  -v, --version                Show version and exit",
    "",
    "Environment variables:",
    "  PAIR_HUB_URL                 Hub HTTP URL fallback when host/port are unset",
    "  PAIR_HUB_PORT                Hub HTTP port (default: 4747)",
    "  PAIR_HUB_HOST                Hub bind host (default: 127.0.0.1)",
    "  PAIR_HOST                    Public host for phone URLs (non-loopback)",
    "  PAIR_WAKE                    Set to off to disable wake delivery and log to hub.log",
    "  PAIR_STATE_DIR               Override state directory",
    "  PAIR_CONFIG_DIR              Override config directory",
  ].join("\n");
}

async function notifyRunningHubIfPresent(
  env: NodeJS.ProcessEnv,
): Promise<boolean> {
  const { port, bindHost } = resolveCliHubEndpoint({}, env);
  if (port === 0) return false;
  const baseUrl = `http://${formatHostForUrl(bindHost)}:${port}`;
  const health = await probePairHealth(baseUrl, 500);
  if (!health) return false;
  return requestHubShutdown(baseUrl, 1000);
}

async function validatePluginSetBeforeAdd(options: {
  readonly specifiers: readonly string[];
  readonly stateDir: string;
  readonly configDir: string;
  readonly env: NodeJS.ProcessEnv;
}): Promise<void> {
  const loaded = await loadConfiguredPlugins({
    specifiers: options.specifiers,
    ctx: {
      stateDir: options.stateDir,
      configDir: options.configDir,
      env: options.env,
    },
  });
  const host = new PluginHost();
  for (const entry of loaded) {
    await host.registerPlugin(entry.plugin, { specifier: entry.specifier });
  }
}

function isRelativePluginPath(specifier: string): boolean {
  if (specifier.startsWith("file://") || path.isAbsolute(specifier)) {
    return false;
  }
  if (specifier.startsWith("@")) return false;
  return (
    specifier.startsWith(".") ||
    specifier.includes("/") ||
    specifier.includes("\\")
  );
}

function normalizePluginSpecifier(raw: string): string {
  const trimmed = raw.trim();
  return isRelativePluginPath(trimmed)
    ? path.resolve(process.cwd(), trimmed)
    : trimmed;
}

function formatPluginAddValidationError(
  error: unknown,
  specifier: string,
): Error {
  const raw = error instanceof Error ? error.message : String(error);
  const removeHint = `Run "pair-mcp plugin remove ${specifier}" to disable it.`;
  if (!raw.includes(removeHint)) {
    return error instanceof Error ? error : new Error(raw);
  }
  const cleaned = raw.replace(removeHint, "").trim();
  return new Error(
    `${cleaned} Plugin "${specifier}" failed validation and was not saved.`,
    { cause: error },
  );
}

async function runPluginAdd(
  specifier: string | undefined,
  io: Required<Pick<PairMcpCliIo, "stdout" | "stderr" | "env">> &
    Pick<PairMcpCliIo, "configDir" | "stateDir">,
): Promise<number> {
  if (!specifier?.trim()) {
    io.stderr("Usage: pair-mcp plugin add <specifier>");
    return 1;
  }
  const normalized = normalizePluginSpecifier(specifier);
  const current = loadMcpSettings({ configDir: io.configDir, env: io.env });
  const alreadyConfigured = current.plugins.includes(normalized);
  const candidateList = alreadyConfigured
    ? current.plugins
    : [...current.plugins, normalized];
  try {
    await validatePluginSetBeforeAdd({
      specifiers: candidateList,
      stateDir: io.stateDir ?? resolveStateDir(io.env),
      configDir: io.configDir ?? resolveConfigDir(io.env),
      env: io.env,
    });
  } catch (error) {
    throw alreadyConfigured
      ? error
      : formatPluginAddValidationError(error, normalized);
  }
  const { added } = addPluginToSettings(normalized, {
    configDir: io.configDir,
    env: io.env,
  });
  const signaled = await notifyRunningHubIfPresent(io.env);
  const restartNote = signaled ? " (signaled running hub to restart)" : "";
  io.stdout(
    added
      ? `Added plugin "${normalized}"${restartNote}`
      : `Plugin "${normalized}" is already configured${restartNote}`,
  );
  return 0;
}

async function runPluginRemove(
  specifier: string | undefined,
  io: Required<Pick<PairMcpCliIo, "stdout" | "stderr" | "env">> &
    Pick<PairMcpCliIo, "configDir">,
): Promise<number> {
  if (!specifier?.trim()) {
    io.stderr("Usage: pair-mcp plugin remove <specifier>");
    return 1;
  }
  const trimmed = specifier.trim();
  const normalized = normalizePluginSpecifier(trimmed);
  let target = trimmed;
  let { removed } = removePluginFromSettings(trimmed, {
    configDir: io.configDir,
    env: io.env,
  });
  if (!removed && normalized !== trimmed) {
    target = normalized;
    ({ removed } = removePluginFromSettings(normalized, {
      configDir: io.configDir,
      env: io.env,
    }));
  }
  if (!removed) {
    io.stderr(`Plugin "${trimmed}" is not configured.`);
    return 1;
  }
  const signaled = await notifyRunningHubIfPresent(io.env);
  const restartNote = signaled ? " (signaled running hub to restart)" : "";
  io.stdout(`Removed plugin "${target}"${restartNote}`);
  return 0;
}

async function runPluginSubcommand(
  rest: readonly string[],
  io: Required<Pick<PairMcpCliIo, "stdout" | "stderr" | "env">> &
    Pick<PairMcpCliIo, "configDir" | "stateDir">,
): Promise<number> {
  const [action, specifier] = rest;
  if (action === "list") {
    const settings = loadMcpSettings({ configDir: io.configDir, env: io.env });
    if (settings.plugins.length === 0) {
      io.stdout("No plugins configured.");
      return 0;
    }
    for (const entry of settings.plugins) {
      io.stdout(entry);
    }
    return 0;
  }
  if (action === "add") {
    return runPluginAdd(specifier, io);
  }
  if (action === "remove") {
    return runPluginRemove(specifier, io);
  }
  io.stderr(
    "Usage: pair-mcp plugin <list | add <specifier> | remove <specifier>>",
  );
  return 1;
}

function attachStdioShutdown(started: StartedPairMcpCli): void {
  let shuttingDown = false;
  const shutdown = (): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    void started.close().finally(() => {
      process.exit(0);
    });
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  if (process.stdin.readableEnded) {
    shutdown();
    return;
  }
  process.stdin.once("end", shutdown);
  process.stdin.once("close", shutdown);
}

function isVersionRequest(argv: readonly string[]): boolean {
  return argv.length === 1 && (argv[0] === "--version" || argv[0] === "-v");
}

async function runPluginCliCatching(
  rest: readonly string[],
  io: Required<Pick<PairMcpCliIo, "stdout" | "stderr" | "env">> &
    Pick<PairMcpCliIo, "configDir" | "stateDir">,
): Promise<number> {
  try {
    return await runPluginSubcommand(rest, io);
  } catch (error) {
    io.stderr(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

export async function runPairMcpCli(
  argv: readonly string[],
  io: PairMcpCliIo = {},
): Promise<number> {
  const stdout =
    io.stdout ?? ((line: string) => process.stdout.write(`${line}\n`));
  const stderr =
    io.stderr ?? ((line: string) => process.stderr.write(`${line}\n`));
  const env = io.env ?? process.env;

  if (shouldPrintHelp(argv)) {
    stdout(formatPairMcpHelp());
    return 0;
  }
  if (isVersionRequest(argv)) {
    stdout(getMcpPackageVersion());
    return 0;
  }
  if (argv[0] === "plugin") {
    return runPluginCliCatching(argv.slice(1), {
      stdout,
      stderr,
      env,
      configDir: io.configDir,
      stateDir: io.stateDir,
    });
  }
  if (argv.length > 0) {
    stderr(
      `Unknown command or option "${argv[0]}". Run "pair-mcp --help" for usage.`,
    );
    return 1;
  }
  const started = await startPairMcpCli({
    env,
    configDir: io.configDir,
    stateDir: io.stateDir,
    defaultPluginFactories: io.defaultPluginFactories,
  });
  attachStdioShutdown(started);
  return 0;
}

function resolveRealPath(filePath: string): string {
  try {
    return realpathSync(filePath);
  } catch {
    return path.resolve(filePath);
  }
}

function isDirectEntrypoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return (
    resolveRealPath(entry) === resolveRealPath(fileURLToPath(import.meta.url))
  );
}

if (isDirectEntrypoint()) {
  void runPairMcpCli(process.argv.slice(2))
    .then((code) => {
      if (code !== 0) process.exit(code);
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(`@ryansaxe/pair-mcp failed to start: ${message}\n`);
      process.exit(1);
    });
}
