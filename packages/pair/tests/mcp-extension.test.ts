import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createPairMcpServer } from "@ryansaxe/pair-mcp";
import { SearchDocumentSchema } from "@ryansaxe/pair-protocol";
import { createPairServer } from "@ryansaxe/pair-server";
import { z } from "zod";
import {
  PairSessionStore,
  PlanBundleSchema,
  createPairMcpExtension,
  createPairPlugin,
} from "../src/index.ts";

void test("createPairMcpExtension registers get_plan and list_pair_sessions and extracts readable TSX text", async (t) => {
  const rootDir = mkdtempSync(path.join(os.tmpdir(), "pair-mcp-ext-test-"));
  const stateDir = path.join(rootDir, "state");
  const configDir = path.join(rootDir, "config");
  const sessions = new PairSessionStore({ stateDir });
  const plugin = createPairPlugin({ sessions, configDir });
  const server = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir,
    configDir,
    heartbeatMs: 0,
    overlayBundle: "window.__pairOverlayLoaded = true;",
    plugins: [plugin],
  });
  plugin.attachServer(server);
  const bound = await server.listen();
  t.after(async () => {
    await server.close();
    rmSync(rootDir, { recursive: true, force: true });
  });

  const tsxPlanOpen = [
    'import { Page, Section, Decision } from "@/ui";',
    "export default function ThemePlan() {",
    '  return <Page title="Catppuccin"><Section title="Palette"><Decision id="accent" question="Accent color?" options={[]} /></Section></Page>;',
    "}",
  ].join("\n");

  const tsxPlanSettled = [
    'import { Page, Section } from "@/ui";',
    "export default function ThemePlan() {",
    '  return <Page title="Catppuccin"><Section title="Palette"><p>Warm mocha surface with crisp contrast.</p></Section></Page>;',
    "}",
  ].join("\n");

  sessions.createSession({
    id: "mcp-plan",
    title: "Theme plan",
    phase: "plan",
    agreed: {
      task: { title: "Ship Catppuccin defaults" },
      items: [{ title: "Latte light and Mocha dark" }],
    },
    pages: [
      {
        id: "palette",
        title: "Palette",
        kind: "tsx",
        content: tsxPlanOpen,
      },
    ],
  });

  const mcpServer = createPairMcpServer({
    hub: server,
    extensions: [createPairMcpExtension({ sessions })],
  });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await mcpServer.connect(serverTransport);
  const client = new Client({ name: "pair-test-client", version: "0.0.1" });
  await client.connect(clientTransport);
  t.after(async () => {
    await client.close();
    await mcpServer.close();
  });

  const openCall = await client.callTool({
    name: "get_plan",
    arguments: { collectionId: "mcp-plan" },
  });
  assert.equal(openCall.isError, true);

  sessions.upsertPage("mcp-plan", {
    id: "palette",
    title: "Palette",
    kind: "tsx",
    content: tsxPlanSettled,
  });

  const searchRes = await fetch(
    `${bound.url}/api/search?q=Catppuccin&namespace=pair`,
  );
  assert.equal(searchRes.status, 200);
  const searchPayload = z
    .object({
      hits: z.array(
        z.object({
          document: SearchDocumentSchema,
          snippet: z.string(),
        }),
      ),
    })
    .parse(await searchRes.json());
  const tsxHit = searchPayload.hits.find(
    (h) => h.document.href === "/s/mcp-plan/p/palette",
  );
  assert.ok(tsxHit, 'Expected TSX search hit for "Catppuccin"');
  assert.equal(tsxHit.document.body.includes("export default function"), false);
  assert.equal(tsxHit.document.body.includes("import { Page"), false);

  const settledCall = await client.callTool({
    name: "get_plan",
    arguments: { sessionId: "mcp-plan" },
  });
  assert.notEqual(settledCall.isError, true);
  const settledTextBlock = z
    .array(z.object({ type: z.literal("text"), text: z.string() }))
    .parse(settledCall.content)[0];
  assert.ok(settledTextBlock);
  const planResult = z
    .object({
      bundle: PlanBundleSchema,
      handoffPrompt: z.string(),
    })
    .parse(JSON.parse(settledTextBlock.text));
  assert.equal(planResult.bundle.collectionId, "mcp-plan");
  assert.match(planResult.handoffPrompt, /Catppuccin/);
  assert.match(planResult.handoffPrompt, /Warm mocha surface/);
  assert.equal(
    planResult.handoffPrompt.includes("export default function"),
    false,
  );

  const listCall = await client.callTool({
    name: "list_pair_sessions",
    arguments: { phase: "plan" },
  });
  assert.notEqual(listCall.isError, true);
  const listBlock = z
    .array(z.object({ type: z.literal("text"), text: z.string() }))
    .parse(listCall.content)[0];
  assert.ok(listBlock);
  const listResult = z
    .object({
      sessions: z.array(
        z.object({
          id: z.string(),
          phase: z.string(),
          url: z.string(),
        }),
      ),
    })
    .parse(JSON.parse(listBlock.text));
  assert.equal(listResult.sessions[0]?.id, "mcp-plan");
  assert.equal(listResult.sessions[0]?.phase, "plan");
  assert.match(listResult.sessions[0]?.url ?? "", /\/s\/mcp-plan\/agreed$/);
});
