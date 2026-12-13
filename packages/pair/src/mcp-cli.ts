#!/usr/bin/env node
/**
 * Thin `pair-mcp` binary shim shipped with `@ryansaxe/pair` so a global
 * `npm install -g @ryansaxe/pair` links both `pair` and `pair-mcp` on PATH.
 */
import {
  formatPairMcpHelp,
  shouldPrintHelp,
  startPairMcpCli,
} from "@ryansaxe/pair-mcp";

async function run(): Promise<void> {
  const argv = process.argv.slice(2);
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

void run().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`pair-mcp failed to start: ${message}\n`);
  process.exit(1);
});
