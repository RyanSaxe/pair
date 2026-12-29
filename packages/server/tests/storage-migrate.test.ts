import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  PairStore,
  createPairServer,
  readOverlaySidecar,
} from "@ryansaxe/pair-server";
import { createTempDir, startHub } from "../../../tests/helpers/hub.ts";

void test("readOverlaySidecar normalizes anchor routes without mutating disk and recovers cleanly from corrupt overlay.json", (t) => {
  const dir = createTempDir(t, "pair-sidecar-");
  const store = new PairStore(dir);
  const targetDir = path.join(dir, "targets", "art-norm");
  mkdirSync(targetDir, { recursive: true });
  const payload = {
    lastEventId: 4,
    nextSeq: 3,
    notes: [
      {
        id: "note-1",
        anchor: { kind: "page", route: "/a/art-norm/rev/2?rev=2#top" },
        text: "Note on revision route",
        draft: false,
        attachments: [
          {
            id: "att-1",
            kind: "image",
            mimeType: "image/png",
            fileName: "shot.png",
            filePath: "uploads/art-norm/shot.png",
            width: 0,
            height: 0,
          },
        ],
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ],
    inputs: { choice: "a" },
    threadExtras: {
      "thr-1": {
        seq: 1,
        anchor: { kind: "page", route: "/a/art-norm/rev/3?rev=3" },
      },
    },
  };
  const filePath = path.join(targetDir, "overlay.json");
  const rawJson = JSON.stringify(payload);
  writeFileSync(filePath, rawJson);

  const sidecar = readOverlaySidecar(store, "art-norm");
  assert.equal(sidecar.lastEventId, 4);
  assert.equal(sidecar.nextSeq, 3);
  assert.deepEqual(sidecar.inputs, { choice: "a" });
  assert.equal(sidecar.notes.length, 1);
  assert.equal(sidecar.notes[0]?.anchor.route, "/a/art-norm");
  assert.equal(sidecar.threadExtras["thr-1"]?.anchor?.route, "/a/art-norm");
  assert.equal(readFileSync(filePath, "utf8"), rawJson);

  const badDir = path.join(dir, "targets", "art-corrupt");
  mkdirSync(badDir, { recursive: true });
  writeFileSync(
    path.join(badDir, "overlay.json"),
    JSON.stringify({ status: "bad" }),
  );
  const recovered = readOverlaySidecar(store, "art-corrupt");
  assert.equal(recovered.lastEventId, 0);
  assert.deepEqual(recovered.notes, []);
});

void test("PairStore reads, writes, and lists generic collection plugin state files", (t) => {
  const dir = createTempDir(t, "pair-plugin-state-");
  const store = new PairStore(dir);
  assert.equal(store.readCollectionPluginState("col-1", "custom"), null);
  assert.deepEqual(store.listCollectionIdsWithPluginState("custom"), []);

  store.writeCollectionPluginState("col-1", "custom", {
    version: 1,
    items: ["a", "b"],
  });
  const diskPath = path.join(dir, "collections", "col-1", "plugin-custom.json");
  assert.deepEqual(JSON.parse(readFileSync(diskPath, "utf8")), {
    version: 1,
    items: ["a", "b"],
  });

  const parsed = store.readCollectionPluginState("col-1", "custom", (raw) => {
    if (typeof raw !== "object" || raw === null) {
      throw new Error("expected object");
    }
    const version = Reflect.get(raw, "version");
    if (typeof version !== "number") throw new Error("expected version");
    return { version };
  });
  assert.deepEqual(parsed, { version: 1 });
  assert.deepEqual(store.listCollectionIdsWithPluginState("custom"), ["col-1"]);
  assert.deepEqual(store.listCollectionIdsWithPluginState("other"), []);
  assert.throws(() => store.readCollectionPluginState("../escape", "custom"));
  assert.throws(() => store.readCollectionPluginState("col-1", "../escape"));
});

void test("PairIndexDb deletes and rebuilds a corrupted cache/index.sqlite on boot", async (t) => {
  const dir = createTempDir(t, "pair-corrupt-fts-");
  const first = createPairServer({
    stateDir: dir,
    configDir: dir,
    port: 0,
    loadSettingsPlugins: false,
  });
  const created = first.store.createArtifact({
    title: "Recoverable Alpha",
    kind: "html",
    content: "<p>Searchable phoenix token</p>",
  });
  first.indexDb.upsertDocument(
    first.store.buildArtifactSearchDocument(created),
  );
  await first.close();

  writeFileSync(
    path.join(dir, "cache", "index.sqlite"),
    "CORRUPTED_NOT_A_SQLITE_DB_0123456789",
  );

  const second = createPairServer({
    stateDir: dir,
    configDir: dir,
    port: 0,
    loadSettingsPlugins: false,
  });
  try {
    const hits = second.indexDb.search({ text: "phoenix" });
    assert.equal(hits.length, 1);
    assert.equal(hits[0]?.document.targetId, created.id);
  } finally {
    await second.close();
  }
});

void test("upload downloads send nosniff + sandbox CSP, force attachment on SVG/HTML, and /a/ traversal returns 400", async (t) => {
  const { server: hub, url } = await startHub(t, {
    prefix: "pair-sec-headers-",
  });

  const art = hub.store.createArtifact({
    title: "Upload Security",
    kind: "html",
    content: "<p>Hello</p>",
  });

  const traversal = await fetch(`${url}/a/..%2f..%2fpackage.json`);
  assert.equal(traversal.status, 400);

  const svgUpload = await fetch(
    `${url}/__pair/api/artifacts/${art.id}/assets?filename=xss.svg`,
    {
      method: "POST",
      headers: { "content-type": "image/svg+xml" },
      body: `<svg xmlns="http://www.w3.org/2000/svg" onload="window.__xss=1"/>`,
    },
  );
  assert.equal(svgUpload.status, 201);
  const svgJson: { id?: string } = await svgUpload.json();
  assert.ok(svgJson.id);

  const svgDownload = await fetch(`${url}/api/uploads/${art.id}/${svgJson.id}`);
  assert.equal(svgDownload.status, 200);
  assert.equal(svgDownload.headers.get("x-content-type-options"), "nosniff");
  assert.equal(
    svgDownload.headers.get("content-security-policy"),
    "default-src 'none'; sandbox",
  );
  assert.match(
    svgDownload.headers.get("content-disposition") ?? "",
    /^attachment;/,
  );
});
