import assert from "node:assert/strict";
import test from "node:test";
import { parseEnrichedThreadsPayload } from "../src/hooks/workbenchTypes.ts";
import { createCoalescedPoll } from "../src/state/coalescedPoll.ts";
import {
  deriveConsoleModel,
  statusAttentionKey,
} from "../src/state/consoleModel.ts";
import {
  edgeOfSlot,
  orientationOfSlot,
  resolveEffectiveDockSlot,
} from "../src/state/dockModel.ts";
import { createHttpTransport } from "../src/transport.ts";

void test("createCoalescedPoll transitions idle -> in_flight -> rerun_queued -> idle and coalesces overlapping schedules", async () => {
  const runs: number[] = [];
  const resolvers: Array<() => void> = [];

  const poll = createCoalescedPoll({
    coalesceMs: 0,
    run: () => {
      runs.push(runs.length + 1);
      return new Promise<void>((resolve) => {
        resolvers.push(resolve);
      });
    },
  });

  assert.equal(poll.getPhase(), "idle");
  poll.schedule(true);
  assert.equal(poll.getPhase(), "in_flight");
  assert.deepEqual(runs, [1]);

  poll.schedule(true);
  poll.schedule(true);
  assert.equal(poll.getPhase(), "rerun_queued");
  assert.deepEqual(runs, [1]);

  resolvers.shift()?.();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(poll.getPhase(), "in_flight");
  assert.deepEqual(runs, [1, 2]);

  resolvers.shift()?.();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(poll.getPhase(), "idle");
  poll.dispose();
});

void test("parseEnrichedThreadsPayload preserves agent sources and steps for Inbox parity", () => {
  const threads = parseEnrichedThreadsPayload({
    threads: [
      {
        id: "th-1",
        targetId: "art-1",
        targetTitle: "Design Doc",
        namespace: "pair",
        href: "/a/art-1#thread=th-1",
        state: "unread",
        anchor: { type: "page" },
        messages: [
          {
            id: "m-1",
            author: "agent",
            markdown: "Checked the compiler",
            sources: [
              {
                label: "tsx-analyze.ts",
                path: "packages/server/src/compiler/tsx-analyze.ts",
              },
            ],
            steps: [
              { title: "Scan imports", status: "done" },
              {
                title: "Validate props",
                status: "active",
                detail: "checking Card",
              },
            ],
            attachments: [],
            createdAt: "2026-12-23T12:00:00.000Z",
          },
        ],
        createdAt: "2026-12-23T12:00:00.000Z",
        updatedAt: "2026-12-23T12:00:00.000Z",
      },
    ],
  });

  assert.ok(threads && threads.length === 1);
  const msg = threads[0]?.messages[0];
  assert.deepEqual(msg?.sources, [
    {
      label: "tsx-analyze.ts",
      path: "packages/server/src/compiler/tsx-analyze.ts",
    },
  ]);
  assert.deepEqual(msg?.steps, [
    { title: "Scan imports", status: "done" },
    { title: "Validate props", status: "running", detail: "checking Card" },
  ]);
});

void test("DockSlot invariants keep edge/orientation consistent across desktop and narrow viewports", () => {
  assert.equal(edgeOfSlot("bc"), "bottom");
  assert.equal(orientationOfSlot("bc"), "horizontal");
  assert.equal(edgeOfSlot("rm"), "right");
  assert.equal(orientationOfSlot("rm"), "vertical");
  assert.equal(resolveEffectiveDockSlot("rm", 390, 844), "bc");
  assert.equal(resolveEffectiveDockSlot("tc", 390, 844), "tc");
  assert.equal(resolveEffectiveDockSlot("rm", 1280, 800), "rm");
});

void test("deriveConsoleModel allows explicit tuck over transient toast shelf and stays tucked after toast clears", () => {
  const baseStatus = {
    tone: "accent" as const,
    text: "2 agents working",
    busy: true,
    drawerEnabled: true,
  };
  const withToast = {
    ...baseStatus,
    shelves: [{ tone: "ok" as const, text: "Sent to agent" }],
  };
  const attentionKey = statusAttentionKey(withToast);
  assert.equal(attentionKey, statusAttentionKey(baseStatus));

  const tuckedWithToast = deriveConsoleModel({
    status: withToast,
    pastRevision: null,
    dismissedReplies: new Set(),
    statusVisibility: "visible",
    drawerOpen: false,
    tuckedForKey: attentionKey,
    expandedForKey: null,
    copyFallback: null,
    drawerMorphTick: 0,
  });
  assert.equal(tuckedWithToast.tucked, true);
  assert.equal(tuckedWithToast.shellClass, "tec is-tucked");

  const tuckedAfterToast = deriveConsoleModel({
    status: baseStatus,
    pastRevision: null,
    dismissedReplies: new Set(),
    statusVisibility: "visible",
    drawerOpen: false,
    tuckedForKey: attentionKey,
    expandedForKey: null,
    copyFallback: null,
    drawerMorphTick: 0,
  });
  assert.equal(tuckedAfterToast.tucked, true);
});

void test("createHttpTransport.retryWake routes cross-target Inbox retries to thread.targetId", async () => {
  const calls: Array<{ url: string; body: string }> = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    let url: string;
    if (typeof input === "string") {
      url = input;
    } else if (input instanceof URL) {
      url = input.href;
    } else {
      url = input.url;
    }
    calls.push({
      url,
      body: typeof init?.body === "string" ? init.body : "",
    });
    return new Response(
      JSON.stringify({
        receipt: { state: "delivered", updatedAt: "2026-12-23T12:00:00.000Z" },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
  try {
    const transport = createHttpTransport({
      artifactId: "art-host",
      title: "Host",
      apiBase: "http://127.0.0.1:4886/__pair/api/artifacts/art-host",
      revision: 1,
      hasPrevious: false,
    });
    await transport.retryWake({
      targetKind: "thread",
      targetId: "thr-standalone",
      messageId: "m-2",
      artifactId: "ask-remote",
    });
    assert.equal(calls.length, 1);
    assert.equal(
      calls[0]?.url,
      "http://127.0.0.1:4886/__pair/api/artifacts/ask-remote/wake-retry",
    );
    assert.deepEqual(JSON.parse(calls[0]?.body ?? "{}"), {
      targetKind: "thread",
      targetId: "thr-standalone",
      messageId: "m-2",
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});
