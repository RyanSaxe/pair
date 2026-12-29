import assert from "node:assert/strict";
import test from "node:test";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { connectMcpClient } from "../../../tests/helpers/mcp.ts";
import { COMPONENTS_RESOURCE_URI } from "../src/index.ts";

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
  const { client } = await connectMcpClient(t, {
    hubOptions: { prefix: "pair-mcp-reference-" },
    clientName: "reference-test",
  });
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
  assert.doesNotMatch(text, /@ryansaxe\/pair(?!-)|providerId|phase:\s*"plan"/);
  assert.match(text, /id="__pair_data__"/);
  assert.doesNotMatch(text, /id="pair-revision-data"/);
  assert.match(text, /plain JSON object/);
  assert.match(text, /`Callout`:[\s\S]*?"default"/);
});

void test("get_component_reference returns one component in any case with its props, examples, and craft rules", async (t) => {
  const { client } = await connectMcpClient(t, {
    hubOptions: { prefix: "pair-mcp-reference-" },
    clientName: "reference-test",
  });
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
  const { client } = await connectMcpClient(t, {
    hubOptions: { prefix: "pair-mcp-reference-" },
    clientName: "reference-test",
  });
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
  const { client } = await connectMcpClient(t, {
    hubOptions: { prefix: "pair-mcp-reference-" },
    clientName: "reference-test",
  });
  assert.match(client.getInstructions() ?? "", /get_component_reference/);
  const { tools } = await client.listTools();
  for (const name of ["create_artifact", "update_artifact"]) {
    const description = tools.find((tool) => tool.name === name)?.description;
    assert.match(description ?? "", /get_component_reference/, name);
  }
});
