import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import temml from "temml";
import {
  resolveFormulaParts,
  rewritePartsToTemmlData,
  stripPartWrappers,
  type FormulaPart,
} from "../src/formulaTex.ts";
import {
  buildPersistedInput,
  createInputSyncController,
  isReadOnlyDocument,
  readPageId,
  readSnapshotInputs,
  scopeInputKey,
  unwrapInputValue,
} from "../src/hooks/useArtifactBridge.ts";

const here = dirname(fileURLToPath(import.meta.url));
const stylesDir = join(here, "..", "src", "styles");

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

void test("B45: rapid typing with 200ms delayed echoes preserves 100% of typed characters", async () => {
  const phrase = "Three failed charges in a row.";
  const controller = createInputSyncController("", 500);
  let localValue = "";
  let serverValue = "";
  const pendingEchoTimers: ReturnType<typeof setTimeout>[] = [];

  try {
    const send = async (payload: unknown): Promise<void> => {
      const value = unwrapInputValue(payload);
      await delay(200);
      if (typeof value === "string") {
        serverValue = value;
      }
      // Simulate delayed __pair_inputs__ echo arriving after server persist
      const echoVal = serverValue;
      const timer = setTimeout(() => {
        if (controller.shouldApplyRemote(echoVal)) {
          localValue = echoVal;
        }
      }, 20);
      pendingEchoTimers.push(timer);
    };

    for (const ch of phrase) {
      localValue += ch;
      const snapshot = localValue;
      const payload = buildPersistedInput(snapshot, { pageId: "retry" });
      controller.write(snapshot, payload, send);
      // Also fire an immediate stale echo from earlier server state
      const stale = serverValue;
      if (controller.shouldApplyRemote(stale)) {
        localValue = stale;
      }
      await delay(25);
    }

    // Wait for the serialized final write and its echo to complete
    await delay(500);

    assert.equal(localValue, phrase);
    assert.equal(serverValue, phrase);

    // Late out-of-order echo from an earlier prefix must not clobber final text
    const controller2 = createInputSyncController("", 1000);
    try {
      let local2 = "";
      controller2.write("A", buildPersistedInput("A"), () => Promise.resolve());
      local2 = "A";
      controller2.write("AB", buildPersistedInput("AB"), () =>
        Promise.resolve(),
      );
      local2 = "AB";
      await delay(20);
      // Stale echo of "A" after "AB" resolved is ignored
      assert.equal(controller2.shouldApplyRemote("A"), false);
      assert.equal(local2, "AB");
      // Matching echo of "AB" clears pending state
      assert.equal(controller2.shouldApplyRemote("AB"), true);
      // Subsequent genuine remote update from another tab is accepted
      assert.equal(controller2.shouldApplyRemote("Remote edit"), true);
    } finally {
      controller2.dispose();
    }
  } finally {
    for (const timer of pendingEchoTimers) clearTimeout(timer);
    controller.dispose();
  }
});

void test("B46: page scoping isolates duplicate input IDs and structured metadata envelopes round-trip cleanly", () => {
  assert.equal(scopeInputKey("approach", "storage"), "storage::approach");
  assert.equal(scopeInputKey("approach", "alerts"), "alerts::approach");
  assert.equal(
    scopeInputKey("storage::approach", "storage"),
    "storage::approach",
  );
  assert.equal(scopeInputKey("approach", undefined), "approach");

  const decisionPayload = buildPersistedInput("60s", {
    label: "Maximum delay",
    valueLabel: "60 seconds",
    kind: "decision",
    pageId: "change",
  });
  assert.deepEqual(decisionPayload, {
    value: "60s",
    label: "Maximum delay",
    valueLabel: "60 seconds",
    kind: "decision",
    pageId: "change",
  });
  assert.equal(unwrapInputValue(decisionPayload), "60s");

  const checklistPayload = buildPersistedInput(["runbook", "alerts"], {
    label: "Pre-flight",
    valueLabel: "Runbook updated, Alerts silenced",
    kind: "checklist",
    pageId: "change",
  });
  assert.deepEqual(checklistPayload, {
    value: ["runbook", "alerts"],
    label: "Pre-flight",
    valueLabel: "Runbook updated, Alerts silenced",
    kind: "checklist",
    pageId: "change",
  });
  assert.deepEqual(unwrapInputValue(checklistPayload), ["runbook", "alerts"]);

  // Text values default to kind: "text"
  const textPayload = buildPersistedInput("Three failed charges", {
    pageId: "policy",
  });
  assert.deepEqual(textPayload, {
    value: "Three failed charges",
    kind: "text",
    pageId: "policy",
  });
  assert.equal(unwrapInputValue(textPayload), "Three failed charges");

  // Legacy plain values and custom objects remain 100% backward-compatible
  assert.equal(unwrapInputValue("60s"), "60s");
  assert.deepEqual(unwrapInputValue(["a", "b"]), ["a", "b"]);
  assert.deepEqual(unwrapInputValue({ count: 3 }), { count: 3 });
  assert.deepEqual(unwrapInputValue({ value: 42, extra: "keep" }), {
    value: 42,
    extra: "keep",
  });
});

void test("B46: DOM helpers detect page ID, read-only snapshots, and __pair_snapshot_inputs__", () => {
  const prevDocument = Reflect.get(globalThis, "document");
  try {
    const elements: Record<
      string,
      {
        textContent?: string;
        getAttribute?: (name: string) => string | null;
      }
    > = {
      __pair_tsx_root__: {
        getAttribute: (name: string) =>
          name === "data-pair-page-id" ? "storage" : null,
      },
      __pair_snapshot_inputs__: {
        textContent: JSON.stringify({
          "storage::approach": {
            value: "redis",
            label: "Storage backend",
            valueLabel: "Redis",
            kind: "decision",
            pageId: "storage",
          },
        }),
      },
    };

    Reflect.set(globalThis, "document", {
      documentElement: {
        getAttribute: (name: string) =>
          name === "data-pair-readonly" ? "1" : null,
      },
      body: {
        getAttribute: () => null,
      },
      getElementById: (id: string) => elements[id] ?? null,
      querySelector: () => null,
    });

    assert.equal(readPageId(), "storage");
    assert.equal(scopeInputKey("approach"), "storage::approach");
    assert.equal(isReadOnlyDocument(), true);
    assert.deepEqual(readSnapshotInputs(), {
      "storage::approach": {
        value: "redis",
        label: "Storage backend",
        valueLabel: "Redis",
        kind: "decision",
        pageId: "storage",
      },
    });
  } finally {
    if (prevDocument === undefined) {
      Reflect.deleteProperty(globalThis, "document");
    } else {
      Reflect.set(globalThis, "document", prevDocument);
    }
  }
});

void test("B49: resolveFormulaParts guards omitted/non-string fields and supports tex/description aliases", () => {
  const looseParts: FormulaPart[] = [
    { symbol: "E", label: "Energy", text: "Total rest energy" },
    { id: "cap", label: "Cap", description: "Maximum backoff window" },
    {
      id: "base",
      tex: "T_0",
      label: "Base",
      description: "Initial delay",
    },
    {},
  ];

  const resolved = resolveFormulaParts(looseParts);
  assert.deepEqual(
    resolved.map(({ id, symbol, label, text }) => ({
      id,
      symbol,
      label,
      text,
    })),
    [
      { id: "part-0", symbol: "E", label: "Energy", text: "Total rest energy" },
      { id: "cap", symbol: "", label: "Cap", text: "Maximum backoff window" },
      { id: "base", symbol: "T_0", label: "Base", text: "Initial delay" },
      { id: "part-3", symbol: "", label: "", text: "" },
    ],
  );

  // Non-empty symbols render cleanly with Temml while omitted symbols are skipped
  const mainTex = rewritePartsToTemmlData(
    "\\part{cap}{T_{\\max}} + \\part{base}{T_0}",
    resolved,
  );
  const mathml = temml.renderToString(mainTex, {
    displayMode: true,
    throwOnError: true,
    trust: (ctx) => ctx.command === "\\data",
  });
  assert.match(mathml, /<math\b/);
  assert.equal(stripPartWrappers("\\part{cap}{T_{\\max}}"), "T_{\\max}");
});

void test("B47 & B48: Progress tone rules are split per engine and CodeView split panes scroll with gutter spacing", () => {
  const formCss = readFileSync(join(stylesDir, "form-and-data.css"), "utf8");
  // Must not combine -webkit-progress-value and -moz-progress-bar in one selector list
  assert.doesNotMatch(
    formCss,
    /::-webkit-progress-value,\s*\n?\s*[^\n]*::-moz-progress-bar/,
  );
  for (const tone of ["accent", "ok", "warn", "danger"]) {
    assert.match(
      formCss,
      new RegExp(
        `\\.pk-progress\\[data-tone="${tone}"\\] \\.pk-progress-bar::-webkit-progress-value`,
      ),
    );
    assert.match(
      formCss,
      new RegExp(
        `\\.pk-progress\\[data-tone="${tone}"\\] \\.pk-progress-bar::-moz-progress-bar`,
      ),
    );
  }

  const codeCss = readFileSync(join(stylesDir, "code.css"), "utf8");
  assert.match(codeCss, /\.pk-split-pane\s*\{[^}]*overflow-x:\s*auto/);
  assert.match(codeCss, /\.pk-code-text\s*\{[^}]*padding:\s*0 16px 0 6px/);
});
