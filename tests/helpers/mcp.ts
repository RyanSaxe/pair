import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createPairMcpServer } from "@ryansaxe/pair-mcp";
import type { CreatePairMcpServerOptions } from "@ryansaxe/pair-mcp";
import type { PairServerHandle } from "@ryansaxe/pair-server";
import { z } from "zod";
import { startHub } from "./hub.ts";
import type { StartHubOptions, TestHub } from "./hub.ts";

const ToolContentSchema = z.array(
  z.object({
    type: z.string(),
    text: z.string().optional(),
  }),
);

export function parseToolJson(
  callResult: Awaited<ReturnType<Client["callTool"]>>,
): Record<string, unknown> {
  assert.notEqual(callResult.isError, true, JSON.stringify(callResult.content));
  const blocks = ToolContentSchema.parse(callResult.content);
  const textBlock = blocks.find(
    (block) => block.type === "text" && typeof block.text === "string",
  );
  assert.ok(textBlock?.text, "Expected JSON text block from MCP tool");
  return z.record(z.unknown()).parse(JSON.parse(textBlock.text));
}

export interface ConnectMcpClientOptions extends Omit<
  CreatePairMcpServerOptions,
  "hub"
> {
  readonly hub?: TestHub;
  readonly hubOptions?: StartHubOptions;
  readonly clientName?: string;
  readonly clientVersion?: string;
}

export interface ConnectedMcpClient {
  readonly client: Client;
  readonly mcpServer: ReturnType<typeof createPairMcpServer>;
  readonly hub: PairServerHandle;
  readonly server: PairServerHandle;
  readonly url: string;
  readonly rootDir: string;
  readonly stateDir: string;
  readonly configDir: string;
  readonly callToolJson: (
    name: string,
    args?: Record<string, unknown>,
  ) => Promise<Record<string, unknown>>;
  readonly close: () => Promise<void>;
}

export async function connectMcpClient(
  t: TestContext,
  opts: ConnectMcpClientOptions = {},
): Promise<ConnectedMcpClient> {
  const {
    hub: existingHub,
    hubOptions,
    clientName = "pair-mcp-test-client",
    clientVersion = "1.0.0",
    ...mcpOpts
  } = opts;
  const env = existingHub ?? (await startHub(t, hubOptions));
  const mcpServer = createPairMcpServer({
    ...mcpOpts,
    hub: env.hub,
  });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await mcpServer.connect(serverTransport);
  const client = new Client({ name: clientName, version: clientVersion });
  await client.connect(clientTransport);

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    await client.close();
    await mcpServer.close();
  };
  env.onBeforeClose(close);

  return {
    client,
    mcpServer,
    hub: env.hub,
    server: env.server,
    url: env.url,
    rootDir: env.rootDir,
    stateDir: env.stateDir,
    configDir: env.configDir,
    callToolJson: async (name, args = {}) =>
      parseToolJson(await client.callTool({ name, arguments: args })),
    close,
  };
}
