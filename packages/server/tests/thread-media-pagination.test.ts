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

function buildTinyPng(width: number, height: number): Buffer {
  const buf = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write("IHDR", 12, "ascii");
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

void test("binary image uploads store natural dimensions and overlay wires inline static HTML with img width/height while keeping scripted HTML framed", async (t) => {
  const env = await startHub(t, {
    prefix: "pair-inline-dims-",
    env: { PAIR_WAKE: "off" },
    overlayBundle: "window.__pairOverlayLoaded = true;",
  });
  env.server.store.createArtifact({
    id: "dims-art",
    title: "Dims Art",
    kind: "html",
    content: "<p>Canvas</p>",
  });
  const uploadRes = await fetch(
    `${env.url}/__pair/api/artifacts/dims-art/assets?filename=shot.png`,
    {
      method: "POST",
      headers: { "Content-Type": "image/png" },
      body: new Uint8Array(buildTinyPng(780, 1688)),
    },
  );
  assert.equal(uploadRes.status, 201);
  const uploaded = z
    .object({
      id: z.string(),
      width: z.number(),
      height: z.number(),
      url: z.string(),
    })
    .parse(await uploadRes.json());
  assert.equal(uploaded.width, 780);
  assert.equal(uploaded.height, 1688);

  const thread = env.server.store.createThread("dims-art", {
    revision: 1,
    anchor: { type: "page" },
    author: "reviewer",
    text: "Show screenshots",
  });
  env.server.store.addThreadMessage("dims-art", thread.id, {
    author: "agent",
    html: `<p>Static capture</p><img src="${uploaded.url}" alt="shot" style="width:100%;display:block;" />`,
  });
  env.server.store.addThreadMessage("dims-art", thread.id, {
    author: "agent",
    html: `<style>.x{color:red}</style><div class="x">Interactive</div>`,
  });

  const fbRes = await fetch(
    `${env.url}/__pair/api/artifacts/dims-art/feedback`,
  );
  assert.equal(fbRes.status, 200);
  const fb = z
    .object({
      threads: z.array(
        z.object({
          id: z.string(),
          messages: z.array(z.object({ html: z.string().optional() })),
        }),
      ),
    })
    .parse(await fbRes.json());
  const overlayThread = fb.threads.find((item) => item.id === thread.id);
  assert.ok(overlayThread);
  const staticHtml = overlayThread.messages[1]?.html ?? "";
  assert.match(staticHtml, /width="780"/);
  assert.match(staticHtml, /height="1688"/);
  assert.equal(staticHtml.includes('loading="lazy"'), false);
  assert.equal(overlayThread.messages[2]?.html, "1");
});

function buildTinyMp4(
  width: number,
  height: number,
  rotated90 = false,
): Buffer {
  const buf = Buffer.alloc(128);
  buf.writeUInt32BE(16, 0);
  buf.write("ftyp", 4, "ascii");
  buf.write("isom", 8, "ascii");
  const tkhd = 16;
  buf.writeUInt32BE(92, tkhd);
  buf.write("tkhd", tkhd + 4, "ascii");
  buf[tkhd + 8] = 0; // version 0
  const m = tkhd + 48;
  if (rotated90) {
    buf.writeInt32BE(0, m);
    buf.writeInt32BE(0x10000, m + 4);
    buf.writeInt32BE(-0x10000, m + 12);
    buf.writeInt32BE(0, m + 16);
  } else {
    buf.writeInt32BE(0x10000, m);
    buf.writeInt32BE(0, m + 4);
    buf.writeInt32BE(0, m + 12);
    buf.writeInt32BE(0x10000, m + 16);
  }
  buf.writeUInt32BE(width << 16, tkhd + 84);
  buf.writeUInt32BE(height << 16, tkhd + 88);
  return buf;
}

function buildTinyWebm(width: number, height: number): Buffer {
  return Buffer.from([
    0x1a,
    0x45,
    0xdf,
    0xa3,
    0x9f,
    0x42,
    0x86,
    0x81,
    0x01,
    0xb0,
    0x82,
    (width >> 8) & 0xff,
    width & 0xff,
    0xba,
    0x82,
    (height >> 8) & 0xff,
    height & 0xff,
    0x00,
    0x00,
  ]);
}

void test("video uploads extract MP4 (including 90-degree rotation) and WebM dimensions and stamp width/height on inline reply videos", async (t) => {
  const env = await startHub(t, {
    prefix: "pair-video-dims-",
    env: { PAIR_WAKE: "off" },
    overlayBundle: "window.__pairOverlayLoaded = true;",
  });
  env.server.store.createArtifact({
    id: "vdims-art",
    title: "Video Dims Art",
    kind: "html",
    content: "<p>Canvas</p>",
  });
  const mp4Res = await fetch(
    `${env.url}/__pair/api/artifacts/vdims-art/assets?filename=portrait.mp4`,
    {
      method: "POST",
      headers: { "Content-Type": "video/mp4" },
      body: new Uint8Array(buildTinyMp4(1920, 1080, true)),
    },
  );
  assert.equal(mp4Res.status, 201);
  const mp4 = z
    .object({ url: z.string(), width: z.number(), height: z.number() })
    .parse(await mp4Res.json());
  assert.equal(mp4.width, 1080);
  assert.equal(mp4.height, 1920);

  const webmRes = await fetch(
    `${env.url}/__pair/api/artifacts/vdims-art/assets?filename=clip.webm`,
    {
      method: "POST",
      headers: { "Content-Type": "video/webm" },
      body: new Uint8Array(buildTinyWebm(1280, 720)),
    },
  );
  assert.equal(webmRes.status, 201);
  const webm = z
    .object({ url: z.string(), width: z.number(), height: z.number() })
    .parse(await webmRes.json());
  assert.equal(webm.width, 1280);
  assert.equal(webm.height, 720);

  const thread = env.server.store.createThread("vdims-art", {
    revision: 1,
    anchor: { type: "page" },
    author: "reviewer",
    text: "Show video captures",
  });
  env.server.store.addThreadMessage("vdims-art", thread.id, {
    author: "agent",
    html: `<video controls src="${mp4.url}"></video><video controls src="${webm.url}"></video>`,
  });

  const fbRes = await fetch(
    `${env.url}/__pair/api/artifacts/vdims-art/feedback`,
  );
  assert.equal(fbRes.status, 200);
  const fb = z
    .object({
      threads: z.array(
        z.object({
          id: z.string(),
          messages: z.array(z.object({ html: z.string().optional() })),
        }),
      ),
    })
    .parse(await fbRes.json());
  const html =
    fb.threads.find((item) => item.id === thread.id)?.messages[1]?.html ?? "";
  assert.match(html, /width="1080" height="1920"/);
  assert.match(html, /width="1280" height="720"/);
});

void test("/__pair/api/threads keeps full tails for recent threads, summarizes older threads beyond 20, and honors If-None-Match ETag 304", async (t) => {
  const env = await startHub(t, {
    prefix: "pair-threads-etag-",
    env: { PAIR_WAKE: "off" },
    overlayBundle: "window.__pairOverlayLoaded = true;",
  });
  env.server.store.createArtifact({
    id: "bulk-art",
    title: "Bulk Threads",
    kind: "html",
    content: "<p>Canvas</p>",
  });
  for (let i = 0; i < 25; i += 1) {
    const th = env.server.store.createThread("bulk-art", {
      revision: 1,
      anchor: { type: "page" },
      author: "reviewer",
      text: `Thread ${i}`,
    });
    for (let m = 1; m <= 4; m += 1) {
      env.server.store.addThreadMessage("bulk-art", th.id, {
        author: m % 2 === 0 ? "reviewer" : "agent",
        text: `Turn ${m} of thread ${i}`,
      });
    }
    // Leave every thread unread to verify the hot-unread cap still summarizes threads past 20.
    env.server.store.addThreadMessage("bulk-art", th.id, {
      author: "agent",
      text: `Agent unread turn on thread ${i}`,
    });
  }

  const firstRes = await fetch(`${env.url}/__pair/api/threads`);
  assert.equal(firstRes.status, 200);
  const etag = firstRes.headers.get("etag");
  assert.ok(etag, "expected weak ETag on /__pair/api/threads");
  assert.equal(firstRes.headers.get("cache-control"), "no-cache");

  const payload = z
    .object({
      threads: z.array(
        z.object({
          id: z.string(),
          messages: z.array(z.object({ id: z.string() })),
          hasOlderMessages: z.boolean().optional(),
          totalMessageCount: z.number().optional(),
        }),
      ),
    })
    .parse(await firstRes.json());
  assert.equal(payload.threads.length, 25);

  const hotThread = payload.threads[0];
  const coldThread = payload.threads[24];
  assert.ok(hotThread && coldThread);
  assert.equal(hotThread.messages.length, 6);
  assert.equal(hotThread.hasOlderMessages, undefined);
  assert.equal(coldThread.messages.length, 2);
  assert.equal(coldThread.hasOlderMessages, true);
  assert.equal(coldThread.totalMessageCount, 6);

  const notModRes = await fetch(`${env.url}/__pair/api/threads`, {
    headers: { "If-None-Match": etag },
  });
  assert.equal(notModRes.status, 304);
});
