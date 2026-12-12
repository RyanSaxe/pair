import assert from "node:assert/strict";
import test from "node:test";
import temml from "temml";
import {
  computeLineDiff,
  pairSplitRows,
  trimSingleTrailingNewline,
} from "../src/diff.ts";
import {
  resolveFormulaParts,
  rewritePartsToTemmlData,
  stripPartWrappers,
} from "../src/formulaTex.ts";
import { readUiVendorFile } from "../src/vendor.ts";

void test("ui vendor bundle ships kit.js, kit.css, and core runtime modules with strict path containment", () => {
  const kitJsBuf = readUiVendorFile("kit.js");
  assert.ok(kitJsBuf && kitJsBuf.length > 0, "Expected dist/vendor/kit.js");

  const kitCssBuf = readUiVendorFile("kit.css");
  assert.ok(kitCssBuf && kitCssBuf.length > 0, "Expected dist/vendor/kit.css");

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
  assert.equal(parts[0]?.tone, "blue");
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
        Array.from({ length: 7 }, (_v, idx) => ({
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
