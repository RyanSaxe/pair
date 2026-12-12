#!/usr/bin/env node
import { realpathSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
  createPairServer,
  resolveConfigDir,
  resolveHubHost,
  resolveHubPort,
  resolveStateDir,
} from "@ryansaxe/pair-server";
import type { PairServerHandle } from "@ryansaxe/pair-server";
import { z } from "zod";
import { createPairMcpServer } from "./server.ts";
import type { PairMcpExtension } from "./server.ts";

const HealthResponseSchema = z.object({
  ok: z.literal(true),
});

export interface StartPairMcpCliOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly port?: number;
  readonly host?: string;
  readonly stateDir?: string;
  readonly configDir?: string;
  readonly skillsDir?: string;
  readonly extensions?: readonly PairMcpExtension[];
  readonly transport?: Transport;
}

export interface StartedPairMcpCli {
  readonly hub: PairServerHandle;
  readonly mcpServer: McpServer;
  readonly baseUrl: string;
  readonly attached: boolean;
  readonly close: () => Promise<void>;
}

function isAddrInUseError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  if (!("code" in error)) return false;
  return error.code === "EADDRINUSE";
}

function probePairHealth(baseUrl: string, timeoutMs = 1500): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };
    const req = http.get(`${baseUrl}/health`, { timeout: timeoutMs }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer | string) => {
        chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
      });
      res.on("end", () => {
        if (res.statusCode !== 200) {
          done(false);
          return;
        }
        try {
          const parsed: unknown = JSON.parse(
            Buffer.concat(chunks).toString("utf8"),
          );
          done(HealthResponseSchema.safeParse(parsed).success);
        } catch {
          done(false);
        }
      });
      res.on("error", () => done(false));
    });
    req.on("timeout", () => {
      req.destroy();
      done(false);
    });
    req.on("error", () => done(false));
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
  return host.includes(":") ? `[${host}]` : host;
}

async function bootOrAttachHub(options: {
  hub: PairServerHandle;
  bindHost: string;
  port: number;
}): Promise<{ baseUrl: string; attached: boolean }> {
  try {
    const bound = await options.hub.listen();
    return { baseUrl: bound.url, attached: false };
  } catch (error) {
    if (!isAddrInUseError(error) || options.port === 0) {
      throw error;
    }
    const existingUrl = `http://${formatHostForUrl(options.bindHost)}:${options.port}`;
    const healthy = await probePairHealth(existingUrl);
    if (!healthy) {
      throw new Error(
        `Port ${options.port} on ${options.bindHost} is in use by another process that is not a pair hub.`,
        { cause: error },
      );
    }
    return { baseUrl: existingUrl, attached: true };
  }
}

export async function startPairMcpCli(
  options: StartPairMcpCliOptions = {},
): Promise<StartedPairMcpCli> {
  const env = options.env ?? process.env;
  const stateDir = options.stateDir ?? resolveStateDir(env);
  const configDir = options.configDir ?? resolveConfigDir(env);
  const { port, bindHost, publicHost } = resolveCliHubEndpoint(options, env);

  const hub = createPairServer({
    port,
    host: bindHost,
    publicHost,
    stateDir,
    configDir,
    env,
  });

  const { baseUrl, attached } = await bootOrAttachHub({
    hub,
    bindHost,
    port,
  });

  const mcpServer = createPairMcpServer({
    hub,
    baseUrl,
    skillsDir: options.skillsDir,
    extensions: options.extensions,
    env,
  });

  const transport = options.transport ?? new StdioServerTransport();
  await mcpServer.connect(transport);

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    await mcpServer.close();
    await hub.close();
  };

  return { hub, mcpServer, baseUrl, attached, close };
}

export function shouldPrintHelp(argv: readonly string[]): boolean {
  return argv.includes("--help") || argv.includes("-h");
}

export function formatPairMcpHelp(): string {
  return [
    "Usage: pair-mcp [options]",
    "",
    "Start the @ryansaxe/pair-mcp stdio server connected to a local pair hub.",
    "",
    "Options:",
    "  -h, --help    Show this help message and exit",
    "",
    "Environment variables:",
    "  PAIR_HUB_URL     Hub HTTP URL fallback when host/port are unset",
    "  PAIR_HUB_PORT    Hub HTTP port (default: 4747)",
    "  PAIR_HUB_HOST    Hub bind host (default: 127.0.0.1)",
    "  PAIR_HOST        Public host for phone URLs (non-loopback)",
    "  PAIR_STATE_DIR   Override state directory",
    "  PAIR_CONFIG_DIR  Override config directory",
  ].join("\n");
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

async function runCliProcess(argv: readonly string[]): Promise<void> {
  if (shouldPrintHelp(argv)) {
    process.stdout.write(`${formatPairMcpHelp()}\n`);
    return;
  }
  const started = await startPairMcpCli();
  const shutdown = (): void => {
    void started.close().finally(() => {
      process.exit(0);
    });
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

if (isDirectEntrypoint()) {
  void runCliProcess(process.argv.slice(2)).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`@ryansaxe/pair-mcp failed to start: ${message}\n`);
    process.exit(1);
  });
}
