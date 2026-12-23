import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createPairMcpServer } from "@ryansaxe/pair-mcp";
import { createPairServer } from "@ryansaxe/pair-server";
import { createPairAppPlugin } from "../src/index.ts";

void test("post-send round locking: blocks Send while sibling pages stream, auto-opens Preparing Round N+1, freezes Round N read-only, and renders /agreed preparing strip", async (t) => {
  const rootDir = mkdtempSync(path.join(os.tmpdir(), "pair-w42-lock-"));
  const stateDir = path.join(rootDir, "state");
  const configDir = path.join(rootDir, "config");
  const env: NodeJS.ProcessEnv = { PAIR_WAKE: "off" };

  const pairPlugin = createPairAppPlugin({ stateDir, configDir, env });
  const hub = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir,
    configDir,
    env,
    heartbeatMs: 0,
    plugins: [pairPlugin],
    loadSettingsPlugins: false,
  });
  const bound = await hub.listen();
  const mcpServer = createPairMcpServer({ hub, baseUrl: bound.url, env });
  const client = new Client({ name: "w42-client", version: "1.0.0" });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await mcpServer.connect(serverTransport);
  await client.connect(clientTransport);
  t.after(async () => {
    await client.close();
    await mcpServer.close();
    await hub.close();
    rmSync(rootDir, { recursive: true, force: true });
  });

  // Round 1 opens with 1 published page + 1 started sibling page
  await client.callTool({
    name: "create_collection",
    arguments: {
      id: "lock-ses",
      title: "Post-Send Lock Session",
      providerId: "pair",
      pages: [
        {
          id: "overview",
          title: "Overview",
          status: "published",
          content: "<h1>Round 1 Overview</h1>",
        },
        { id: "details", title: "Details", status: "started" },
      ],
    },
  });

  // SSR embeds sendDisabledReason while sibling page is unfinished
  const pageWhileStreaming = await (
    await fetch(`${bound.url}/s/lock-ses/p/overview`)
  ).text();
  assert.match(pageWhileStreaming, /"sendDisabledReason":/);
  assert.match(pageWhileStreaming, /Wait for 1 remaining page in Round 1/);

  // Submission is rejected with 409 while sibling page is still started
  const blockedSend = await fetch(
    `${bound.url}/__pair/api/artifacts/lock-ses/submissions`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: bound.url },
      body: JSON.stringify({ intent: "keep-iterating", summary: "Too early" }),
    },
  );
  assert.equal(blockedSend.status, 409);

  // Publish sibling page -> Send succeeds and auto-opens Preparing Round 2
  await client.callTool({
    name: "create_artifact",
    arguments: {
      collectionId: "lock-ses",
      pageId: "details",
      title: "Details",
      content: "<h1>Round 1 Details</h1>",
    },
  });

  const okSend = await fetch(
    `${bound.url}/__pair/api/artifacts/lock-ses/submissions`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: bound.url },
      body: JSON.stringify({
        intent: "keep-iterating",
        summary: "Refine details",
      }),
    },
  );
  assert.equal(okSend.status, 201);

  // Round 1 is frozen read-only, /agreed shows Preparing Round 2 strip, and duplicate Send is blocked
  const round1Html = await (
    await fetch(`${bound.url}/s/lock-ses/r/1/p/overview`)
  ).text();
  assert.match(round1Html, /data-pair-readonly="1"/);
  assert.match(round1Html, /"readOnlyNotes":true/);

  const agreedHtml = await (
    await fetch(`${bound.url}/s/lock-ses/agreed`)
  ).text();
  assert.match(agreedHtml, /data-agreed-preparing="1"/);
  assert.match(agreedHtml, /Preparing Round 2/);

  const dupSend = await fetch(
    `${bound.url}/__pair/api/artifacts/lock-ses/submissions`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: bound.url },
      body: JSON.stringify({ intent: "keep-iterating", summary: "Duplicate" }),
    },
  );
  assert.equal(dupSend.status, 409);

  // Agent publishes Round 2 page -> lands in Round 2 and unlocks Send
  await client.callTool({
    name: "update_collection",
    arguments: {
      collectionId: "lock-ses",
      pages: [
        {
          id: "overview",
          title: "Overview",
          status: "published",
          content: "<h1>Round 2 Overview</h1>",
        },
      ],
    },
  });
  const r2Html = await (
    await fetch(`${bound.url}/s/lock-ses/p/overview`)
  ).text();
  assert.doesNotMatch(r2Html, /"sendDisabledReason":/);
  assert.match(r2Html, /Round 2 Overview/);
});
