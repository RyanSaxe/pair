#!/usr/bin/env node
/**
 * `pair-mcp` binary shipped with `@ryansaxe/pair`: pre-enables the
 * `@ryansaxe/pair` hub plugin automatically alongside `settings.json` plugins.
 */
import { fileURLToPath } from "node:url";
import { runPairMcpCli } from "@ryansaxe/pair-mcp";
import { createPairAppPlugin } from "./plugin.ts";

void runPairMcpCli(process.argv.slice(2), {
  defaultPluginFactories: [createPairAppPlugin],
  daemonEntrypoint: fileURLToPath(import.meta.url),
})
  .then((code) => {
    if (code !== 0) process.exit(code);
  })
  .catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`pair-mcp failed to start: ${message}\n`);
    process.exit(1);
  });
