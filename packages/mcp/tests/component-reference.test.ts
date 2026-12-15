import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createPairServer } from "@ryansaxe/pair-server";
import { COMPONENTS_RESOURCE_URI, createPairMcpServer } from "../src/index.ts";

async function connectClient(t: TestContext): Promise<Client> {
  const rootDir = mkdtempSync(path.join(os.tmpdir(), "pair-mcp-reference-"));
  const hub = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir: path.join(rootDir, "state"),
    configDir: path.join(rootDir, "config"),
    heartbeatMs: 0,
  });
  await hub.listen();
  const server = createPairMcpServer({ hub });
  const client = new Client({ name: "reference-test", version: "1.0.0" });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  t.after(async () => {
    await client.close();
    await server.close();
    await hub.close();
    rmSync(rootDir, { recursive: true, force: true });
  });
  return client;
}

async function callTool(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<{ readonly isError: boolean; readonly text: string }> {
  const result = await client.callTool({ name, arguments: args });
  assert.ok(Array.isArray(result.content));
  const block = result.content[0];
  assert.ok(block && block.type === "text");
  return { isError: result.isError === true, text: block.text };
}

void test("get_component_reference without a component returns the list and the full resource text, with no session-package coupling", async (t) => {
  const client = await connectClient(t);
  const { isError, text } = await callTool(
    client,
    "get_component_reference",
    {},
  );
  assert.equal(isError, false);

  const resource = await client.readResource({ uri: COMPONENTS_RESOURCE_URI });
  const contents = resource.contents[0];
  assert.ok(contents && "text" in contents);
  assert.ok(text.endsWith(contents.text.trim()));

  const index = text.slice(0, text.indexOf(contents.text.trim()));
  assert.match(index, /`Diagram`/);
  assert.match(index, /`useFeedbackState`/);
  assert.doesNotMatch(text, /@ryansaxe\/pair(?!-)|providerId/);
});

void test("get_component_reference returns one component in any case with its props, examples, and craft rules", async (t) => {
  const client = await connectClient(t);
  const diagram = await callTool(client, "get_component_reference", {
    component: "diagram",
  });
  assert.equal(diagram.isError, false);
  assert.match(diagram.text, /^# Diagram\n/);
  assert.match(diagram.text, /Takes `source` and\s+optional `caption`/);
  assert.match(diagram.text, /<Diagram\n/);
  assert.match(diagram.text, /Do\s+not set fixed colors in Mermaid/);
  assert.doesNotMatch(diagram.text, /`Accordion`|<CodeView/);

  const metric = await callTool(client, "get_component_reference", {
    component: " MetricGrid ",
  });
  assert.match(metric.text, /^# Metric and MetricGrid\n/);

  const annotate = await callTool(client, "get_component_reference", {
    component: "annotateElement",
  });
  assert.match(annotate.text, /CSS selector string/);
});

void test("get_component_reference rejects an unknown component and lists every real @/ui export", async (t) => {
  const client = await connectClient(t);
  const unknown = await callTool(client, "get_component_reference", {
    component: "Carousel",
  });
  assert.equal(unknown.isError, true);
  assert.match(unknown.text, /Unknown "@\/ui" component "Carousel"/);
  const documented = /Valid names: (.*)\.$/
    .exec(unknown.text)?.[1]
    ?.split(", ");
  assert.ok(documented);

  const compilerError = await callTool(client, "create_artifact", {
    title: "Unknown import",
    kind: "tsx",
    content: `import { Carousel } from "@/ui"; export default function A() { return <Carousel />; }`,
  });
  assert.equal(compilerError.isError, true);
  const exported = /Valid @\/ui exports: ([\w, ]+)\./
    .exec(compilerError.text)?.[1]
    ?.split(", ");
  assert.ok(exported, compilerError.text);
  assert.deepEqual(documented.toSorted(), exported.toSorted());
});

void test("every agent finds get_component_reference from the server instructions and the artifact tools", async (t) => {
  const client = await connectClient(t);
  assert.match(client.getInstructions() ?? "", /get_component_reference/);
  const { tools } = await client.listTools();
  for (const name of ["create_artifact", "update_artifact"]) {
    const description = tools.find((tool) => tool.name === name)?.description;
    assert.match(description ?? "", /get_component_reference/, name);
  }
});
