import assert from "node:assert/strict";
import test from "node:test";
import { createElement as h } from "react";
import { renderToStaticMarkup as render } from "react-dom/server";
import { createLiveArtifactDataStore } from "../src/hooks/artifactDataStore.ts";
import { useArtifactData } from "../src/hooks/useArtifactBridge.ts";

interface FakeScriptEl {
  id: string;
  textContent: string | null;
  readonly attrs: Map<string, string>;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
}

function makeScriptEl(
  id: string,
  textContent: string | null,
  attrs: Readonly<Record<string, string>> = {},
): FakeScriptEl {
  const map = new Map<string, string>(Object.entries(attrs));
  return {
    id,
    textContent,
    attrs: map,
    getAttribute(name: string): string | null {
      return map.get(name) ?? null;
    },
    setAttribute(name: string, value: string): void {
      map.set(name, value);
    },
  };
}

interface FakeBrowserEnv {
  readonly scripts: Map<string, FakeScriptEl>;
  readonly windowTarget: EventTarget;
  readonly location: { pathname: string; search: string };
  readonly docAttrs: Map<string, string>;
  readonly dispatchHubEvent: (detail: unknown) => void;
  readonly restore: () => void;
}

function installFakeBrowserEnv(options: {
  readonly pathname?: string;
  readonly search?: string;
  readonly scripts?: readonly FakeScriptEl[];
  readonly readOnly?: boolean;
}): FakeBrowserEnv {
  const prevWindow = Reflect.get(globalThis, "window");
  const prevDocument = Reflect.get(globalThis, "document");
  const prevFetch = globalThis.fetch;

  const scripts = new Map<string, FakeScriptEl>();
  for (const el of options.scripts ?? []) scripts.set(el.id, el);
  const docAttrs = new Map<string, string>();
  if (options.readOnly) docAttrs.set("data-pair-readonly", "1");

  const windowTarget = new EventTarget();
  const location = {
    pathname: options.pathname ?? "/a/live-dash",
    search: options.search ?? "",
  };
  const fakeWindow = {
    location,
    addEventListener: windowTarget.addEventListener.bind(windowTarget),
    removeEventListener: windowTarget.removeEventListener.bind(windowTarget),
    dispatchEvent: windowTarget.dispatchEvent.bind(windowTarget),
  };
  const fakeDocument = {
    documentElement: {
      getAttribute: (name: string) => docAttrs.get(name) ?? null,
    },
    getElementById: (id: string) => scripts.get(id) ?? null,
    querySelector: (selector: string) =>
      selector === '[data-pair-readonly="1"]' &&
      docAttrs.get("data-pair-readonly") === "1"
        ? {}
        : null,
  };

  Object.defineProperty(globalThis, "window", {
    value: fakeWindow,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "document", {
    value: fakeDocument,
    configurable: true,
    writable: true,
  });

  const dispatchHubEvent = (detail: unknown): void => {
    windowTarget.dispatchEvent(new CustomEvent("pair:hub-event", { detail }));
  };

  const restore = (): void => {
    globalThis.fetch = prevFetch;
    if (prevWindow === undefined) Reflect.deleteProperty(globalThis, "window");
    else {
      Object.defineProperty(globalThis, "window", {
        value: prevWindow,
        configurable: true,
        writable: true,
      });
    }
    if (prevDocument === undefined) {
      Reflect.deleteProperty(globalThis, "document");
    } else {
      Object.defineProperty(globalThis, "document", {
        value: prevDocument,
        configurable: true,
        writable: true,
      });
    }
  };

  return {
    scripts,
    windowTarget,
    location,
    docAttrs,
    dispatchHubEvent,
    restore,
  };
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function readFetchUrl(input: string | URL | Request): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function StaticArtifactDataView() {
  const raw = useArtifactData();
  const typed = useArtifactData({
    hydrate: (obj) => ({
      count: typeof obj.count === "number" ? obj.count : 0,
    }),
  });
  return h("span", null, `${Object.keys(raw).length}:${typed.count}`);
}

void test("useArtifactData remains backwards compatible with zero args and optional hydrate", () => {
  assert.equal(render(h(StaticArtifactDataView)), "<span>0:0</span>");
});

void test("live artifact data store reacts to pair:hub-event, respects pageId/data-url, skips no-op JSON, and updates script tags", async () => {
  const revisionEl = makeScriptEl(
    "pair-revision-data",
    JSON.stringify({ count: 1, label: "init" }),
    { "data-url": "/s/ses-1/p/metrics/data.json" },
  );
  const pairDataEl = makeScriptEl(
    "__pair_data__",
    JSON.stringify({ count: 1, label: "init" }),
    { "data-url": "/s/ses-1/p/metrics/data.json" },
  );
  const env = installFakeBrowserEnv({
    pathname: "/s/ses-1/p/metrics",
    scripts: [revisionEl, pairDataEl],
  });

  const requests: Array<{ url: string; cache: RequestCache | undefined }> = [];
  const payloads: Array<Record<string, unknown>> = [
    { count: 2, label: "updated" },
    { count: 2, label: "updated" },
    { count: 3, label: "rev-updated" },
  ];
  globalThis.fetch = async (input, init) => {
    requests.push({ url: readFetchUrl(input), cache: init?.cache });
    const next = payloads.shift() ?? { count: 3, label: "rev-updated" };
    return new Response(JSON.stringify(next), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const store = createLiveArtifactDataStore({
      readPageId: () => "metrics",
      isReadOnly: () => false,
    });
    assert.deepEqual(store.getSnapshot(), { count: 1, label: "init" });

    let notifications = 0;
    const unsubscribe = store.subscribe(() => {
      notifications += 1;
    });

    // Event for another page is ignored
    env.dispatchHubEvent({
      type: "artifact:data-updated",
      pageId: "other-page",
    });
    await flushMicrotasks();
    assert.equal(requests.length, 0);
    assert.equal(notifications, 0);

    // Matching pageId triggers fetch using data-url + no-store
    env.dispatchHubEvent({ type: "artifact:data-updated", pageId: "metrics" });
    await flushMicrotasks();
    assert.equal(requests.length, 1);
    assert.equal(requests[0]?.url, "/s/ses-1/p/metrics/data.json");
    assert.equal(requests[0]?.cache, "no-store");
    assert.deepEqual(store.getSnapshot(), { count: 2, label: "updated" });
    assert.equal(
      revisionEl.textContent,
      JSON.stringify({ count: 2, label: "updated" }),
    );
    assert.equal(
      pairDataEl.textContent,
      JSON.stringify({ count: 2, label: "updated" }),
    );
    assert.equal(notifications, 1);

    // Identical JSON response does not trigger a redundant re-render
    env.dispatchHubEvent({ type: "artifact:data-updated", pageId: "metrics" });
    await flushMicrotasks();
    assert.equal(requests.length, 2);
    assert.equal(notifications, 1);

    // Full revision update (`artifact:updated`) also refreshes data
    env.dispatchHubEvent({ type: "artifact:updated", revision: 2 });
    await flushMicrotasks();
    assert.equal(requests.length, 3);
    assert.deepEqual(store.getSnapshot(), { count: 3, label: "rev-updated" });
    assert.equal(notifications, 2);

    // SSE reconnect (`pair:hub-reconnected`) refetches data missed while disconnected
    payloads.push({ count: 4, label: "reconnected" });
    env.windowTarget.dispatchEvent(new CustomEvent("pair:hub-reconnected"));
    await flushMicrotasks();
    assert.equal(requests.length, 4);
    assert.deepEqual(store.getSnapshot(), { count: 4, label: "reconnected" });
    assert.equal(
      pairDataEl.textContent,
      JSON.stringify({ count: 4, label: "reconnected" }),
    );
    assert.equal(notifications, 3);

    unsubscribe();
  } finally {
    env.restore();
  }
});

void test("live artifact data store coalesces rapid in-flight fetches and falls back to pathname/data.json", async () => {
  const env = installFakeBrowserEnv({
    pathname: "/a/metrics-board/",
    scripts: [makeScriptEl("__pair_data__", JSON.stringify({ step: 0 }))],
  });

  const requestedUrls: string[] = [];
  const resolvers: Array<(res: Response) => void> = [];
  globalThis.fetch = (input) => {
    requestedUrls.push(readFetchUrl(input));
    return new Promise<Response>((resolve) => {
      resolvers.push(resolve);
    });
  };

  try {
    const store = createLiveArtifactDataStore({
      readPageId: () => undefined,
      isReadOnly: () => false,
    });
    let notifications = 0;
    const unsubscribe = store.subscribe(() => {
      notifications += 1;
    });

    // Fire 3 rapid updates before first fetch resolves -> 1 in-flight + 1 coalesced follow-up
    env.dispatchHubEvent({ type: "artifact:data-updated" });
    env.dispatchHubEvent({ type: "artifact:data-updated" });
    env.dispatchHubEvent({ type: "artifact:data-updated" });
    assert.equal(requestedUrls.length, 1);
    assert.equal(requestedUrls[0], "/a/metrics-board/data.json");

    resolvers.shift()?.(
      new Response(JSON.stringify({ step: 1 }), { status: 200 }),
    );
    await flushMicrotasks();
    assert.deepEqual(store.getSnapshot(), { step: 1 });
    assert.equal(notifications, 1);
    assert.equal(requestedUrls.length, 2);

    resolvers.shift()?.(
      new Response(JSON.stringify({ step: 3 }), { status: 200 }),
    );
    await flushMicrotasks();
    assert.deepEqual(store.getSnapshot(), { step: 3 });
    assert.equal(notifications, 2);
    assert.equal(requestedUrls.length, 2);

    unsubscribe();
  } finally {
    env.restore();
  }
});

void test("live artifact data store skips subscriptions and fetches on read-only snapshots", async () => {
  const env = installFakeBrowserEnv({
    pathname: "/a/live-dash/rev/1",
    readOnly: true,
    scripts: [
      makeScriptEl("pair-revision-data", JSON.stringify({ count: 1 }), {
        "data-url": "/a/live-dash/rev/1/data.json",
      }),
    ],
  });

  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount += 1;
    return new Response(JSON.stringify({ count: 99 }), { status: 200 });
  };

  try {
    const store = createLiveArtifactDataStore({
      readPageId: () => undefined,
      isReadOnly: () => true,
    });
    assert.deepEqual(store.getSnapshot(), { count: 1 });

    let notifications = 0;
    const unsubscribe = store.subscribe(() => {
      notifications += 1;
    });
    env.dispatchHubEvent({ type: "artifact:data-updated" });
    env.dispatchHubEvent({ type: "artifact:updated", revision: 2 });
    await flushMicrotasks();

    assert.equal(fetchCount, 0);
    assert.equal(notifications, 0);
    assert.deepEqual(store.getSnapshot(), { count: 1 });
    unsubscribe();
  } finally {
    env.restore();
  }
});
