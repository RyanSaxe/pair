import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import temml from "temml";
import {
  computeLineDiff,
  pairSplitRows,
  trimSingleTrailingNewline,
} from "../src/diff.ts";
import {
  FORMULA_TONES,
  MAX_FORMULA_PARTS,
  resolveFormulaParts,
  rewritePartsToTemmlData,
  stripPartWrappers,
} from "../src/formulaTex.ts";
import { defaultHydrate } from "../src/hooks/useArtifactBridge.ts";
import { UI_VENDOR_DIST_DIR, readUiVendorFile } from "../src/vendor.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const UI_SRC_INDEX = path.resolve(HERE, "..", "src", "index.ts");

void test("ui vendor bundle ships kit.js, kit.css, and core runtime modules with strict path containment", () => {
  assert.ok(UI_VENDOR_DIST_DIR.endsWith(path.join("dist", "vendor")));

  const kitJsBuf = readUiVendorFile("kit.js");
  assert.ok(kitJsBuf && kitJsBuf.length > 0, "Expected dist/vendor/kit.js");
  const kitJs = kitJsBuf.toString("utf8");

  const kitCssBuf = readUiVendorFile("kit.css");
  assert.ok(kitCssBuf && kitCssBuf.length > 0, "Expected dist/vendor/kit.css");
  const kitCss = kitCssBuf.toString("utf8");

  assert.ok(readUiVendorFile("react.js"), "Expected dist/vendor/react.js");
  assert.ok(
    readUiVendorFile("react-dom-client.js"),
    "Expected dist/vendor/react-dom-client.js",
  );
  assert.ok(readUiVendorFile("temml.js"), "Expected dist/vendor/temml.js");

  // Strict path containment rejects traversal and empty paths
  assert.equal(readUiVendorFile(""), null);
  assert.equal(readUiVendorFile("../package.json"), null);
  assert.equal(readUiVendorFile("../../package.json"), null);
  assert.equal(readUiVendorFile("does-not-exist.js"), null);

  // Generic kit CSS tokens and blocks are present
  assert.match(kitCss, /--pk-bg:/);
  assert.match(kitCss, /--pk-accent:/);
  assert.match(kitCss, /\.pk-page\b/);
  assert.match(kitCss, /\.pk-card\b/);
  assert.match(kitCss, /\.pk-decision\b/);
  assert.match(kitCss, /\.pk-code\b/);
  assert.match(kitCss, /\.pk-formula\b/);
  assert.match(kitCss, /\.pk-figure\b/);

  // Public entrypoint exports the generic kit and zero pair-workflow cards
  const indexSrc = readFileSync(UI_SRC_INDEX, "utf8");
  for (const symbol of [
    "CodeView",
    "Formula",
    "Page",
    "Section",
    "Card",
    "Badge",
    "Button",
    "Callout",
    "Metric",
    "MetricGrid",
    "Tabs",
    "Decision",
    "Checklist",
    "Sources",
    "Steps",
    "Chart",
    "Diagram",
    "Plot",
    "useFeedbackState",
    "useInputMeta",
    "useArtifactData",
    "usePageTheme",
  ]) {
    assert.ok(
      indexSrc.includes(symbol),
      `Expected packages/ui/src/index.ts to export ${symbol}`,
    );
    assert.ok(
      kitJs.includes(symbol),
      `Expected dist/vendor/kit.js to include ${symbol}`,
    );
  }

  for (const forbidden of [
    "AgreedCard",
    "WorkCard",
    "ProposalCard",
    "LiveProgressCard",
  ]) {
    assert.equal(
      indexSrc.includes(forbidden),
      false,
      `@pair/ui must stay decoupled from pair-specific ${forbidden}`,
    );
    assert.equal(
      kitJs.includes(forbidden),
      false,
      `kit.js must not bundle pair-specific ${forbidden}`,
    );
  }
});

void test("formulaTex helpers validate annotated parts, rewrite to Temml data, strip wrappers, and render MathML", () => {
  const parts = resolveFormulaParts([
    { id: "energy", symbol: "E", label: "Energy", text: "Total rest energy" },
    {
      id: "mass",
      symbol: "m",
      label: "Mass",
      text: "Rest mass",
      tone: "rose",
    },
  ]);
  assert.equal(parts.length, 2);
  assert.equal(parts[0]?.tone, FORMULA_TONES[0]);
  assert.equal(parts[1]?.tone, "rose");

  const rawTex = "\\part{energy}{E} = \\part{mass}{m} c^2";
  const rewritten = rewritePartsToTemmlData(rawTex, parts);
  assert.equal(
    rewritten,
    "\\data{part=energy,tone=blue}{E} = \\data{part=mass,tone=rose}{m} c^2",
  );

  const stripped = stripPartWrappers(rawTex);
  assert.equal(stripped, "E = m c^2");

  // Nested braces and escaped braces survive stripPartWrappers cleanly
  const nested = stripPartWrappers(
    "\\part{num}{\\frac{1}{\\sqrt{2\\pi}}} + \\{x\\}",
  );
  assert.equal(nested, "\\frac{1}{\\sqrt{2\\pi}} + \\{x\\}");

  // Temml renders rewritten annotated formula to offline MathML
  const mathml = temml.renderToString(rewritten, {
    displayMode: true,
    throwOnError: true,
    trust: (ctx) => ctx.command === "\\data",
  });
  assert.match(mathml, /<math\b/);
  assert.match(mathml, /data-part="energy"/);
  assert.match(mathml, /data-tone="rose"/);
  assert.match(mathml, /<msup>/);

  // Validation errors on duplicate IDs, unknown part references, and > max parts
  assert.throws(
    () =>
      resolveFormulaParts([
        { id: "dup", symbol: "a", label: "A", text: "First" },
        { id: "dup", symbol: "b", label: "B", text: "Second" },
      ]),
    /Duplicate formula part id/,
  );
  assert.throws(
    () => rewritePartsToTemmlData("\\part{missing}{x}", parts),
    /no matching entry/,
  );
  assert.throws(
    () =>
      resolveFormulaParts(
        Array.from({ length: MAX_FORMULA_PARTS + 1 }, (_v, idx) => ({
          id: `p${idx}`,
          symbol: "x",
          label: `P${idx}`,
          text: "Too many",
        })),
      ),
    /at most/,
  );
});

void test("diff helpers compute line diffs with inline word emphasis and align split rows", () => {
  const rows = computeLineDiff(
    "const a = 1;\nconst port = 4747;\nreturn a;",
    "const a = 1;\nconst port = 4880;\nconst ok = true;\nreturn a;",
  );
  const first = rows[0];
  assert.ok(first);
  assert.equal(first.kind, "ctx");
  assert.equal(first.oldLine, 1);
  assert.equal(first.newLine, 1);

  const delRow = rows.find((r) => r.kind === "del");
  const addRow = rows.find((r) => r.kind === "add" && r.newLine === 2);
  assert.ok(delRow?.emphasis);
  assert.ok(addRow?.emphasis);
  assert.equal(
    delRow.text.slice(delRow.emphasis.start, delRow.emphasis.end),
    "4747",
  );
  assert.equal(
    addRow.text.slice(addRow.emphasis.start, addRow.emphasis.end),
    "4880",
  );

  const split = pairSplitRows(rows);
  assert.deepEqual(
    split.map((row) => [row.left?.kind, row.right?.kind]),
    [
      ["ctx", "ctx"],
      ["del", "add"],
      [undefined, "add"],
      ["ctx", "ctx"],
    ],
  );

  // Single trailing newline does not create a phantom blank trailing diff row
  assert.equal(trimSingleTrailingNewline("a\nb\n"), "a\nb");
  assert.equal(trimSingleTrailingNewline("a\nb\r\n"), "a\nb");
  assert.equal(trimSingleTrailingNewline("a\nb\n\n"), "a\nb\n");
  const trimmedRows = computeLineDiff("const x = 1;\n", "const x = 2;\n");
  assert.equal(trimmedRows.length, 2);
});

void test("defaultHydrate preserves matching runtime kinds and rejects mismatched values", () => {
  assert.equal(defaultHydrate("hello", "default"), "hello");
  assert.equal(defaultHydrate(42, "default"), undefined);
  assert.equal(defaultHydrate(7, 0), 7);
  assert.equal(defaultHydrate(Number.NaN, 0), undefined);
  assert.equal(defaultHydrate(true, false), true);
  assert.deepEqual(defaultHydrate(["a", "b"], []), ["a", "b"]);
  assert.equal(defaultHydrate("not-array", []), undefined);
  assert.deepEqual(defaultHydrate({ k: 1 }, {}), { k: 1 });
  assert.equal(defaultHydrate(["arr"], {}), undefined);
});
