import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { PairPlugin } from "@ryansaxe/pair-protocol";
import { createPairServer } from "@ryansaxe/pair-server";
import { createToolHandlers } from "../src/index.ts";

void test("search_all indexes revision data JSON, syncs dynamic plugin SearchAdapters, parses in:<ns>, and read_feedback hints owning collection", async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pair-mcp-search-fix-"));
  const dynamicDocs: { id: string; title: string; body: string }[] = [];
  const dynamicPlugin: PairPlugin = {
    id: "dyn-ops",
    version: "1.0.0",
    register(ctx) {
      ctx.registerSearchAdapter({
        id: "dyn-ops",
        listDocuments() {
          return dynamicDocs.map((d) => ({
            id: `dyn:${d.id}`,
            providerId: "dyn-ops",
            namespace: "ops",
            targetId: d.id,
            title: d.title,
            body: d.body,
            href: `/ops/${d.id}`,
            tier: "live" as const,
            tags: ["ops"],
            updatedAt: new Date().toISOString(),
          }));
        },
      });
    },
  };
  const hub = createPairServer({
    port: 0,
    host: "127.0.0.1",
    stateDir: path.join(dir, "state"),
    configDir: path.join(dir, "config"),
    heartbeatMs: 0,
    plugins: [dynamicPlugin],
    loadSettingsPlugins: false,
  });
  const bound = await hub.listen();
  t.after(async () => {
    await hub.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const handlers = createToolHandlers({
    hub,
    baseUrl: bound.url,
    openBrowserUrl: () => {},
    env: { PAIR_WAKE: "off" },
  });
  t.after(() => handlers.releaseLeases());

  await handlers.create_artifact({
    id: "eval-bench",
    title: "Retriever Eval",
    kind: "tsx",
    namespace: "evals",
    content: "export default function P() { return <main>Eval</main>; }",
    data: { checkpoint: "ckpt-rlhf-r2", notes: "Matryoshka rerank win" },
  });
  const dataHit = await handlers.search_all({ text: "in:evals ckpt-rlhf-r2" });
  assert.equal(dataHit.namespace, "evals");
  assert.equal(dataHit.total, 1);
  assert.equal(dataHit.hits[0]?.document.targetId, "eval-bench");

  dynamicDocs.push({
    id: "hotfix-991",
    title: "Fraud Hotfix",
    body: "zephyr-hotfix-991 canary rollout",
  });
  const pluginHit = await handlers.search_all({ text: "zephyr-hotfix-991" });
  assert.equal(pluginHit.total, 1);
  assert.equal(pluginHit.hits[0]?.document.targetId, "hotfix-991");

  await handlers.create_collection({
    id: "spec-col",
    title: "Spec Collection",
    pages: [
      { id: "checkout", title: "Checkout", kind: "html", content: "<p>v1</p>" },
    ],
  });
  const hintRes = await handlers.read_feedback({
    targetId: "spec-col--checkout",
  });
  const textBlock = hintRes.content.find((b) => b.type === "text");
  assert.ok(textBlock && textBlock.type === "text");
  const parsed: unknown = JSON.parse(textBlock.text);
  assert.ok(parsed && typeof parsed === "object" && "next" in parsed);
  assert.match(
    String(parsed.next),
    /read_feedback\(\{ targetId: "spec-col" \}\)/,
  );
});
