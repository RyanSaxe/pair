#!/usr/bin/env node
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  createPairServer,
  resolveConfigDir,
  resolveHubHost,
  resolveHubPort,
  resolveStateDir,
} from "@pair/server";
import type { PairServerHandle } from "@pair/server";
import { z } from "zod";
import { createPairMcpServer } from "./server.ts";
import type { PlanBundleProvider } from "./tools.ts";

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
  readonly getPlanBundle?: PlanBundleProvider;
  readonly transport?: StdioServerTransport;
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
    const existingUrl = `http://${options.bindHost}:${options.port}`;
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
  const port = options.port ?? resolveHubPort(env);
  const resolvedHost = resolveHubHost(env);
  const bindHost = options.host ?? resolvedHost.bindHost;

  const hub = createPairServer({
    port,
    host: bindHost,
    publicHost: resolvedHost.publicHost,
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
    getPlanBundle: options.getPlanBundle,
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
    "Start the @pair/mcp stdio server connected to a local pair hub.",
    "",
    "Options:",
    "  -h, --help    Show this help message and exit",
    "",
    "Environment variables:",
    "  PAIR_HUB_PORT    Hub HTTP port (default: 4747)",
    "  PAIR_HUB_HOST    Hub bind host (default: 127.0.0.1)",
    "  PAIR_HOST        Public host for phone URLs (non-loopback)",
    "  PAIR_STATE_DIR   Override state directory",
    "  PAIR_CONFIG_DIR  Override config directory",
  ].join("\n");
}

function isDirectEntrypoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return path.resolve(entry) === fileURLToPath(import.meta.url);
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
    process.stderr.write(`@pair/mcp failed to start: ${message}\n`);
    process.exit(1);
  });
}
