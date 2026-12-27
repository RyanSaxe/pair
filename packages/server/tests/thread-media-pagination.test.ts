import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import { startHub } from "../../../tests/helpers/hub.ts";

function seedLongVideoThread(
  env: Awaited<ReturnType<typeof startHub>>,
  mp4Bytes: Buffer,
) {
  env.server.store.createArtifact({
    id: "long-media-art",
    title: "Long Media Thread",
    kind: "html",
    content: "<p>Canvas</p>",
  });
  const thread = env.server.store.createThread("long-media-art", {
    revision: 1,
    anchor: { type: "page" },
    author: "reviewer",
    text: "Opening question",
  });
  for (let i = 1; i <= 16; i += 1) {
    env.server.store.addThreadMessage("long-media-art", thread.id, {
      author: i % 2 === 0 ? "reviewer" : "agent",
      text: `Message ${i}`,
    });
  }
  const updatedThread = env.server.store.addThreadMessage(
    "long-media-art",
    thread.id,
    {
      author: "agent",
      text: "Here is the capture",
      html: `<video controls src="data:video/mp4;base64,${mp4Bytes.toString("base64")}"></video>`,
    },
  );
  const videoMsg = updatedThread?.messages.at(-1);
  assert.ok(videoMsg);
  return { thread, videoMsg };
}

void test("long threads window list payloads, paginate via cursor endpoint, externalize inline reply video, and serve HTTP Range", async (t) => {
  const env = await startHub(t, {
    prefix: "pair-thread-media-",
    env: { PAIR_WAKE: "off" },
    overlayBundle: "window.__pairOverlayLoaded = true;",
  });
  const mp4Bytes = Buffer.alloc(4096);
  for (let i = 0; i < mp4Bytes.length; i += 1) mp4Bytes[i] = i % 251;
  const { thread, videoMsg } = seedLongVideoThread(env, mp4Bytes);

  const listRes = await fetch(`${env.url}/api/threads`);
  assert.equal(listRes.status, 200);
  const listBody = z
    .object({
      threads: z.array(
        z.object({
          id: z.string(),
          totalMessageCount: z.number().optional(),
          hasOlderMessages: z.boolean().optional(),
          messages: z.array(
            z.object({
              id: z.string(),
              html: z.string().optional(),
            }),
          ),
        }),
      ),
    })
    .parse(await listRes.json());
  const listed = listBody.threads.find((item) => item.id === thread.id);
  assert.ok(listed);
  assert.equal(listed.totalMessageCount, 18);
  assert.equal(listed.hasOlderMessages, true);
  assert.equal(listed.messages.length, 13);
  assert.equal(listed.messages[0]?.id, thread.messages[0]?.id);
  assert.equal(listed.messages.at(-1)?.id, videoMsg.id);
  assert.equal(listed.messages.at(-1)?.html, "1");

  const firstTailId = listed.messages[1]?.id;
  assert.ok(firstTailId);
  const cursorRes = await fetch(
    `${env.url}/__pair/api/artifacts/long-media-art/threads/${encodeURIComponent(thread.id)}/messages?before=${encodeURIComponent(firstTailId)}&limit=10&format=overlay`,
  );
  assert.equal(cursorRes.status, 200);
  const cursorBody = z
    .object({
      messages: z.array(z.object({ id: z.string() })),
      totalCount: z.number(),
      hasOlder: z.boolean(),
    })
    .parse(await cursorRes.json());
  assert.equal(cursorBody.totalCount, 18);
  assert.equal(cursorBody.messages.length, 6);
  assert.equal(cursorBody.hasOlder, false);

  const replyRes = await fetch(
    `${env.url}/__pair/reply/long-media-art/${encodeURIComponent(thread.id)}/${encodeURIComponent(videoMsg.id)}`,
  );
  assert.equal(replyRes.status, 200);
  const replyHtml = await replyRes.text();
  assert.equal(replyHtml.includes("data:video/mp4;base64,"), false);
  assert.match(replyHtml, /\bplaysinline\b/i);
  assert.match(replyHtml, /preload="metadata"/i);
  const assetMatch = replyHtml.match(
    /\/api\/uploads\/long-media-art\/att-m-[a-f0-9]+/,
  );
  assert.ok(assetMatch, "expected externalized upload URL in served reply");
  const assetUrl = `${env.url}${assetMatch[0]}`;

  const headRes = await fetch(assetUrl, { method: "HEAD" });
  assert.equal(headRes.status, 200);
  assert.equal(headRes.headers.get("accept-ranges"), "bytes");
  assert.equal(headRes.headers.get("content-type"), "video/mp4");
  assert.match(headRes.headers.get("content-disposition") ?? "", /^inline\b/);

  const rangeRes = await fetch(assetUrl, {
    headers: { Range: "bytes=0-15" },
  });
  assert.equal(rangeRes.status, 206);
  assert.equal(
    rangeRes.headers.get("content-range"),
    `bytes 0-15/${mp4Bytes.length}`,
  );
  assert.deepEqual(
    Buffer.from(await rangeRes.arrayBuffer()),
    mp4Bytes.subarray(0, 16),
  );

  const badRangeRes = await fetch(assetUrl, {
    headers: { Range: "bytes=999999-" },
  });
  assert.equal(badRangeRes.status, 416);
});
