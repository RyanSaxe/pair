import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { PairStore, readOverlaySidecar } from "@ryansaxe/pair-server";

void test("readOverlaySidecar lazily upgrades legacy disk state without mutating the file", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pair-migrate-"));
  try {
    const store = new PairStore(dir);
    const targetDir = path.join(dir, "targets", "legacy-art");
    mkdirSync(targetDir, { recursive: true });
    const legacyPayload = {
      lastEventId: 4,
      nextSeq: 3,
      notes: [
        {
          id: "note-legacy",
          anchor: { kind: "page", route: "/a/legacy-art/rev/2?rev=2#top" },
          text: "Legacy note without draft flag",
          attachments: [
            {
              id: "att-1",
              kind: "image",
              mimeType: "image/png",
              name: "shot.png",
              path: "uploads/legacy-art/shot.png",
            },
          ],
          createdAt: "2026-01-01T00:00:00.000Z",
        },
        { bad: "ignored-entry" },
      ],
      inputs: { choice: "a" },
      threadExtras: {
        "thr-1": {
          seq: 1,
          anchor: { kind: "page", route: "/a/legacy-art/rev/3?rev=3" },
        },
        "thr-bad": "not-an-object",
      },
      status: "invalid-status-does-not-wipe-sidecar",
    };
    const filePath = path.join(targetDir, "overlay.json");
    const rawJson = JSON.stringify(legacyPayload);
    writeFileSync(filePath, rawJson);

    const sidecar = readOverlaySidecar(store, "legacy-art");
    assert.equal(sidecar.lastEventId, 4);
    assert.equal(sidecar.nextSeq, 3);
    assert.deepEqual(sidecar.inputs, { choice: "a" });
    assert.equal(sidecar.notes.length, 1);
    assert.equal(sidecar.notes[0]?.draft, false);
    assert.equal(sidecar.notes[0]?.anchor.route, "/a/legacy-art");
    assert.equal(sidecar.notes[0]?.attachments[0]?.fileName, "shot.png");
    assert.equal(
      sidecar.notes[0]?.attachments[0]?.filePath,
      "uploads/legacy-art/shot.png",
    );
    assert.equal(sidecar.threadExtras["thr-1"]?.anchor?.route, "/a/legacy-art");
    assert.equal(sidecar.status, undefined);
    assert.equal(readFileSync(filePath, "utf8"), rawJson);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test("PairStore reads, writes, and lists generic collection plugin state files", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pair-plugin-state-"));
  try {
    const store = new PairStore(dir);
    assert.equal(store.readCollectionPluginState("col-1", "custom"), null);
    assert.deepEqual(store.listCollectionIdsWithPluginState("custom"), []);

    store.writeCollectionPluginState("col-1", "custom", {
      version: 1,
      items: ["a", "b"],
    });
    const diskPath = path.join(
      dir,
      "collections",
      "col-1",
      "plugin-custom.json",
    );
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
    assert.deepEqual(store.listCollectionIdsWithPluginState("custom"), [
      "col-1",
    ]);
    assert.deepEqual(store.listCollectionIdsWithPluginState("other"), []);
    assert.throws(() => store.readCollectionPluginState("../escape", "custom"));
    assert.throws(() => store.readCollectionPluginState("col-1", "../escape"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test("PairStore lazily materializes legacy embedded threads and reactions from targets/<id>/overlay.json", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pair-overlay-threads-"));
  try {
    const targetDir = path.join(dir, "targets", "legacy-art");
    mkdirSync(targetDir, { recursive: true });
    const overlayPath = path.join(targetDir, "overlay.json");
    const legacyOverlay = {
      lastEventId: 2,
      nextSeq: 2,
      notes: [],
      inputs: {},
      threads: [
        {
          id: "thr-embedded-1",
          targetId: "legacy-art",
          revision: 1,
          anchor: { type: "page" },
          state: "open",
          unread: true,
          messages: [
            {
              id: "msg-1",
              author: "agent",
              text: "Legacy embedded thread body",
              reactions: ["👍", "🔥"],
              createdAt: "2026-01-01T00:00:00.000Z",
            },
          ],
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    };
    const rawOverlayJson = JSON.stringify(legacyOverlay, null, 2);
    writeFileSync(overlayPath, rawOverlayJson);

    const store = new PairStore(dir);
    const listed = store.listThreads("legacy-art");
    assert.equal(listed.length, 1);
    assert.equal(listed[0]?.id, "thr-embedded-1");
    assert.deepEqual(listed[0]?.messages[0]?.reactions, ["👍", "🔥"]);

    const fetched = store.getThread("legacy-art", "thr-embedded-1");
    assert.equal(fetched?.messages[0]?.text, "Legacy embedded thread body");
    assert.equal(readFileSync(overlayPath, "utf8"), rawOverlayJson);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
