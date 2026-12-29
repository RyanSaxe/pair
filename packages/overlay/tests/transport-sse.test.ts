import assert from "node:assert/strict";
import test from "node:test";
import { createHttpTransport } from "../src/transport.ts";

function restoreGlobalProperty(key: string, prev: unknown): void {
  if (prev === undefined) {
    Reflect.deleteProperty(globalThis, key);
    return;
  }
  Object.defineProperty(globalThis, key, {
    value: prev,
    configurable: true,
    writable: true,
  });
}

void test("createHttpTransport.subscribe forwards artifact_data_updated and updated SSE events as pair:hub-event", () => {
  const prevWindow = Reflect.get(globalThis, "window");
  const prevDocument = Reflect.get(globalThis, "document");
  const prevNavigator = Reflect.get(globalThis, "navigator");
  const prevEventSource = Reflect.get(globalThis, "EventSource");

  const windowTarget = new EventTarget();
  const docTarget = new EventTarget();
  Object.defineProperty(docTarget, "visibilityState", {
    value: "visible",
    configurable: true,
  });

  const sources: FakeEventSource[] = [];
  class FakeEventSource extends EventTarget {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSED = 2;
    readyState = 1;
    readonly url: string;
    constructor(url: string) {
      super();
      this.url = url;
      sources.push(this);
    }
    close(): void {
      this.readyState = 2;
    }
  }

  Object.defineProperty(globalThis, "window", {
    value: {
      addEventListener: windowTarget.addEventListener.bind(windowTarget),
      removeEventListener: windowTarget.removeEventListener.bind(windowTarget),
      dispatchEvent: windowTarget.dispatchEvent.bind(windowTarget),
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    },
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "document", {
    value: docTarget,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "navigator", {
    value: { onLine: true },
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "EventSource", {
    value: FakeEventSource,
    configurable: true,
    writable: true,
  });

  try {
    const hubEvents: unknown[] = [];
    windowTarget.addEventListener("pair:hub-event", (ev) => {
      hubEvents.push(ev instanceof CustomEvent ? ev.detail : null);
    });
    const receivedServerEvents: unknown[] = [];
    const transport = createHttpTransport({
      artifactId: "dash-1",
      title: "Live Dash",
      apiBase: "http://127.0.0.1:4886/__pair/api/artifacts/dash-1",
      revision: 1,
      hasPrevious: false,
    });
    const unsub = transport.subscribe((ev) => receivedServerEvents.push(ev));
    const source = sources[0];
    assert.ok(source);

    // Malformed JSON on artifact_data_updated is safely ignored
    source.dispatchEvent(
      new MessageEvent("artifact_data_updated", { data: "{not-json" }),
    );
    assert.equal(hubEvents.length, 0);

    // Named artifact_data_updated dispatches pair:hub-event without triggering ServerEvent listener
    source.dispatchEvent(
      new MessageEvent("artifact_data_updated", {
        data: JSON.stringify({ artifactId: "dash-1", pageId: "metrics" }),
      }),
    );
    assert.equal(receivedServerEvents.length, 0);
    assert.equal(hubEvents.length, 1);
    assert.deepEqual(hubEvents[0], {
      type: "artifact:data-updated",
      artifactId: "dash-1",
      pageId: "metrics",
      payload: { artifactId: "dash-1", pageId: "metrics" },
    });

    // Paired named artifact:data-updated + unnamed artifact_data_updated with same timestamp deduplicate
    const pairedPayload = {
      targetId: "dash-1",
      artifactId: "dash-1",
      pageId: "metrics",
      revision: 1,
      updatedAt: "2026-12-25T17:30:00.000Z",
    };
    source.dispatchEvent(
      new MessageEvent("artifact:data-updated", {
        data: JSON.stringify(pairedPayload),
      }),
    );
    source.dispatchEvent(
      new MessageEvent("message", {
        data: JSON.stringify({
          type: "artifact_data_updated",
          ...pairedPayload,
        }),
      }),
    );
    assert.equal(hubEvents.length, 2);

    // Unnamed ServerEvent `updated` forwards to both listener and pair:hub-event with type "artifact:updated"
    source.dispatchEvent(
      new MessageEvent("message", {
        data: JSON.stringify({
          type: "updated",
          revision: 2,
          hasPrevious: true,
          pageId: "metrics",
        }),
      }),
    );
    assert.equal(receivedServerEvents.length, 2);
    assert.equal(hubEvents.length, 3);
    assert.deepEqual(hubEvents[2], {
      type: "artifact:updated",
      revision: 2,
      hasPrevious: true,
      pageId: "metrics",
      payload: {
        type: "updated",
        revision: 2,
        hasPrevious: true,
        pageId: "metrics",
      },
    });

    unsub();
  } finally {
    restoreGlobalProperty("window", prevWindow);
    restoreGlobalProperty("document", prevDocument);
    restoreGlobalProperty("navigator", prevNavigator);
    restoreGlobalProperty("EventSource", prevEventSource);
  }
});
