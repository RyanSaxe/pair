import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import temml from "temml";
import { THEME_PRESETS } from "@ryansaxe/pair-protocol";
import type { ThemeTokenKey } from "@ryansaxe/pair-protocol";
import * as ui from "@ryansaxe/pair-ui";
import * as uiRadix from "@ryansaxe/pair-ui/radix";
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

void test("ui vendor bundle ships kit.js, radix.js (lazy-split), kit.css (@layer components), and core runtime modules with strict path containment", () => {
  const kitJsBuf = readUiVendorFile("kit.js");
  assert.ok(kitJsBuf && kitJsBuf.length > 0, "Expected dist/vendor/kit.js");
  const kitJs = kitJsBuf.toString("utf8");

  const radixJsBuf = readUiVendorFile("radix.js");
  assert.ok(
    radixJsBuf && radixJsBuf.length > 0,
    "Expected dist/vendor/radix.js",
  );

  // Baseline kit.js must NOT statically import radix.js; it lazy-loads it on demand
  assert.doesNotMatch(kitJs, /from"\.\/radix\.js"/);
  assert.match(kitJs, /import\("\.\/radix\.js"\)/);

  const kitCssBuf = readUiVendorFile("kit.css");
  assert.ok(kitCssBuf && kitCssBuf.length > 0, "Expected dist/vendor/kit.css");
  const kitCss = kitCssBuf.toString("utf8");

  // Cascade safety: Tailwind v4 layer order + @layer components wrapping
  assert.match(kitCss, /@layer theme,base,components,utilities;/);
  assert.match(kitCss, /@layer components\{/);

  // shadcn-compatible CSS token aliases (non-cyclic DAG)
  for (const token of [
    "--background:",
    "--foreground:",
    "--card:",
    "--card-foreground:",
    "--popover:",
    "--popover-foreground:",
    "--primary:",
    "--primary-foreground:",
    "--muted:",
    "--muted-foreground:",
    "--border:",
    "--ring:",
    "--destructive:",
  ]) {
    assert.ok(kitCss.includes(token), `Expected ${token} in kit.css`);
  }
  assert.doesNotMatch(kitCss, /--pk-bg:[^;]*var\(--background/);

  assert.ok(readUiVendorFile("react.js"), "Expected dist/vendor/react.js");
  assert.ok(
    readUiVendorFile("react-dom-client.js"),
    "Expected dist/vendor/react-dom-client.js",
  );
  assert.ok(readUiVendorFile("temml.js"), "Expected dist/vendor/temml.js");
  assert.ok(readUiVendorFile("mount.js"), "Expected dist/vendor/mount.js");

  // Strict path containment rejects traversal and empty paths
  assert.equal(readUiVendorFile(""), null);
  assert.equal(readUiVendorFile("../package.json"), null);
  assert.equal(readUiVendorFile("../../package.json"), null);
  assert.equal(readUiVendorFile("does-not-exist.js"), null);
});

void test("existing primitives accept className and style passthrough", () => {
  const html = renderToStaticMarkup(
    createElement(
      ui.Page,
      {
        title: "Demo",
        className: "p-6",
        style: { maxWidth: "800px" },
      },
      createElement(
        ui.Section,
        { title: "Sec", className: "mt-4" },
        createElement(
          ui.Card,
          {
            title: "Card",
            className: "border-primary",
            style: { padding: "24px" },
          },
          createElement(ui.Badge, { className: "tracking-wide" }, "New"),
          createElement(
            ui.Callout,
            { className: "my-2", title: "Note" },
            "Body",
          ),
          createElement(
            ui.MetricGrid,
            { className: "gap-4" },
            createElement(ui.Metric, {
              label: "Latency",
              value: "12ms",
              className: "shadow-sm",
            }),
          ),
          createElement(ui.Tabs, {
            className: "mt-3",
            tabs: [{ id: "a", label: "A", content: "Tab A" }],
          }),
          createElement(ui.Sources, {
            className: "mt-3",
            items: [{ title: "Doc" }],
          }),
          createElement(ui.Steps, {
            className: "mt-3",
            items: [{ label: "Step 1", status: "done" }],
          }),
        ),
      ),
    ),
  );

  assert.match(html, /class="pk-page p-6"/);
  assert.match(html, /max-width:800px/);
  assert.match(html, /class="pk-section mt-4"/);
  assert.match(html, /class="pk-card border-primary"/);
  assert.match(html, /padding:24px/);
  assert.match(html, /class="pk-badge tracking-wide"/);
  assert.match(html, /class="pk-callout my-2"/);
  assert.match(html, /class="pk-grid gap-4"/);
  assert.match(html, /class="pk-metric shadow-sm"/);
  assert.match(html, /class="pk-tabs mt-3"/);
  assert.match(html, /class="pk-fold mt-3"/);
});

void test("zero-dep form and data primitives render variants, validation, DataTable, Progress, Separator, and Alert", () => {
  interface ScoreRow {
    id: number;
    name: string;
    score: number;
  }
  const rows: ScoreRow[] = [
    { id: 1, name: "Alpha", score: 92 },
    { id: 2, name: "Beta", score: 85 },
  ];
  const dataTableEl = createElement<ui.DataTableProps<ScoreRow>>(ui.DataTable, {
    searchable: true,
    sortable: true,
    className: "mt-2",
    columns: [
      { key: "name", header: "Name" },
      { key: "score", header: "Score", align: "right" },
    ],
    rows,
    rowKey: (r) => r.id,
  });
  const html = renderToStaticMarkup(
    createElement(
      "div",
      null,
      createElement(
        ui.Button,
        {
          variant: "destructive",
          size: "lg",
          className: "w-full",
          disabled: true,
        },
        "Delete",
      ),
      createElement(ui.Input, {
        label: "Email",
        error: "Required",
        placeholder: "a@b.com",
        className: "font-mono",
      }),
      createElement(ui.Textarea, {
        label: "Notes",
        hint: "Markdown supported",
        className: "min-h-32",
      }),
      dataTableEl,
      createElement(ui.Progress, {
        value: 140,
        max: 100,
        label: "Upload",
        tone: "ok",
        className: "my-2",
      }),
      createElement(ui.Separator, {
        orientation: "vertical",
        className: "mx-2",
      }),
      createElement(
        ui.Alert,
        { title: "Warning", tone: "danger", className: "mt-4" },
        "Check config",
      ),
    ),
  );

  assert.match(
    html,
    /class="pk-btn w-full"[^>]*data-variant="destructive"[^>]*data-size="lg"/,
  );
  assert.match(html, /disabled=""/);
  assert.match(html, /class="pk-input font-mono"[^>]*aria-invalid="true"/);
  assert.match(html, /role="alert">Required</);
  assert.match(html, /class="pk-textarea min-h-32"/);
  assert.match(html, /class="pk-datatable mt-2"/);
  assert.match(html, /type="search"/);
  assert.match(html, /aria-sort="none"/);
  assert.match(html, /<progress class="pk-progress-bar" value="100" max="100"/);
  assert.match(html, /data-tone="ok"/);
  assert.match(
    html,
    /role="separator" aria-orientation="vertical" data-orientation="vertical" class="pk-separator mx-2"/,
  );
  assert.match(
    html,
    /role="alert" class="pk-callout pk-alert mt-4" data-tone="danger"/,
  );

  // DataTable accepts string field key for rowKey without throwing
  const stringRowKeyHtml = renderToStaticMarkup(
    createElement<ui.DataTableProps<ScoreRow>>(ui.DataTable, {
      columns: [
        { key: "name", header: "Name" },
        { key: "score", header: "Score" },
      ],
      rows,
      rowKey: "id",
    }),
  );
  assert.match(stringRowKeyHtml, /Alpha/);
  assert.match(stringRowKeyHtml, /Beta/);
});

void test("Radix primitives export from both @/ui (lazy) and @/ui/radix (direct) and render with className passthrough", () => {
  const pairs: ReadonlyArray<readonly [string, unknown, unknown]> = [
    ["Dialog", ui.Dialog, uiRadix.Dialog],
    ["Popover", ui.Popover, uiRadix.Popover],
    ["Tooltip", ui.Tooltip, uiRadix.Tooltip],
    ["Select", ui.Select, uiRadix.Select],
    ["Accordion", ui.Accordion, uiRadix.Accordion],
    ["Switch", ui.Switch, uiRadix.Switch],
    ["Slider", ui.Slider, uiRadix.Slider],
  ];
  for (const [name, lazyFn, directFn] of pairs) {
    assert.equal(typeof lazyFn, "function", `Expected @/ui export ${name}`);
    assert.equal(
      typeof directFn,
      "function",
      `Expected @/ui/radix export ${name}`,
    );
  }

  const html = renderToStaticMarkup(
    createElement(
      "div",
      null,
      createElement(
        uiRadix.Dialog,
        { trigger: "Open Modal", title: "Confirm" },
        "Body",
      ),
      createElement(uiRadix.Popover, { trigger: "Details" }, "More info"),
      createElement(
        uiRadix.Tooltip,
        { content: "Help" },
        createElement("button", { type: "button" }, "?"),
      ),
      createElement(uiRadix.Select, {
        label: "Theme",
        placeholder: "Pick one",
        className: "w-48",
        options: [
          { value: "light", label: "Light" },
          { value: "dark", label: "Dark" },
        ],
      }),
      createElement(uiRadix.Accordion, {
        className: "my-4",
        defaultValue: "q1",
        items: [{ value: "q1", title: "Question 1", content: "Answer 1" }],
      }),
      createElement(uiRadix.Switch, {
        label: "Auto-sync",
        defaultChecked: true,
        className: "mt-2",
      }),
      createElement(uiRadix.Slider, {
        label: "Threshold",
        defaultValue: [40],
        showValue: true,
        className: "mt-2",
      }),
    ),
  );

  assert.match(html, /Open Modal/);
  assert.match(html, /Details/);
  assert.match(html, /class="pk-select-trigger w-48"/);
  assert.match(html, /class="pk-accordion my-4"/);
  assert.match(html, /Answer 1/);
  assert.match(html, /class="pk-switch-row mt-2"/);
  assert.match(html, /data-state="checked"/);
  assert.match(html, /class="pk-slider-wrap mt-2"/);
  assert.match(html, />40</);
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

  // Omitted/loose fields and tex/description aliases normalize safely (B49)
  const looseParts = resolveFormulaParts([
    { symbol: "E", label: "Energy", text: "Total rest energy" },
    { id: "cap", label: "Cap", description: "Maximum backoff window" },
    { id: "base", tex: "T_0", label: "Base", description: "Initial delay" },
    {},
  ]);
  assert.deepEqual(
    looseParts.map(({ id, symbol, label, text }) => ({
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
  const looseMathml = temml.renderToString(
    rewritePartsToTemmlData(
      "\\part{cap}{T_{\\max}} + \\part{base}{T_0}",
      looseParts,
    ),
    {
      displayMode: true,
      throwOnError: true,
      trust: (ctx) => ctx.command === "\\data",
    },
  );
  assert.match(looseMathml, /data-part="base"/);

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

void test("B47 & U07: Progress, Slider, and Badge forward accessible names and standard HTML attributes", () => {
  const html = renderToStaticMarkup(
    createElement(
      "div",
      null,
      createElement(
        ui.Badge,
        {
          id: "tsx-pe-badge",
          title: "Read-only status",
          "aria-label": "Status badge",
          tone: "ok",
          style: { pointerEvents: "none" },
        },
        "Active",
      ),
      createElement(ui.Progress, {
        value: 63,
        max: 100,
        tone: "warn",
        "aria-label": "Cache utilization",
        "aria-valuetext": "63 of 100 entries",
      }),
      createElement(ui.Progress, {
        value: 80,
        label: "Upload progress",
        tone: "danger",
      }),
      createElement(uiRadix.Slider, {
        label: "Cache capacity",
        defaultValue: [64],
        min: 16,
        max: 128,
        "aria-valuetext": "64 entries",
      }),
    ),
  );

  assert.match(
    html,
    /<span id="tsx-pe-badge" title="Read-only status" aria-label="Status badge" style="pointer-events:none" class="pk-badge" data-tone="ok">Active<\/span>/,
  );
  assert.match(
    html,
    /<progress class="pk-progress-bar" value="63" max="100" aria-label="Cache utilization" aria-valuetext="63 of 100 entries"><\/progress>/,
  );
  assert.match(
    html,
    /<progress class="pk-progress-bar" value="80" max="100" aria-label="Upload progress"><\/progress>/,
  );
  assert.match(
    html,
    /role="slider"[^>]*aria-label="Cache capacity"[^>]*aria-valuetext="64 entries"/,
  );
});

void test("Decision normalizes option id fallback and avoids multi-highlight when value is omitted", () => {
  const optionsWithId: ui.DecisionOption[] = [
    { id: "hold-5pct", label: "Hold 5%" },
    { id: "rollback", label: "Rollback" },
  ];

  const html = renderToStaticMarkup(
    createElement(ui.Decision, {
      id: "canary-call",
      label: "Rollout action",
      options: optionsWithId,
      defaultValue: "hold-5pct",
    }),
  );

  assert.match(html, /data-selected="true"[^>]*><input[^>]*value="hold-5pct"/);
  assert.match(html, /checked=""[^>]*value="hold-5pct"/);
  assert.match(html, /data-selected="false"[^>]*><input[^>]*value="rollback"/);
});

void test("DataTable tolerates circular object cell values without throwing", () => {
  const cyclic: Record<string, unknown> = { label: "loop" };
  cyclic.self = cyclic;
  const html = renderToStaticMarkup(
    createElement(ui.DataTable, {
      columns: [
        { key: "name", header: "Name" },
        { key: "meta", header: "Meta" },
      ],
      rows: [
        { name: "alpha", meta: cyclic },
        { name: "beta", meta: null },
      ],
      sortable: true,
    }),
  );
  assert.match(html, /alpha/);
  assert.match(html, /beta/);
});

void test("tokens.css Catppuccin light-dark() fallbacks match THEME_PRESETS.catppuccin", () => {
  const css = readFileSync(
    new URL("../src/styles/tokens.css", import.meta.url),
    "utf8",
  );
  const catppuccin = THEME_PRESETS.catppuccin;
  const mappings: ReadonlyArray<readonly [string, ThemeTokenKey]> = [
    ["--pk-bg", "page"],
    ["--pk-fg", "fg"],
    ["--pk-surface", "raise"],
    ["--pk-muted", "fg-2"],
    ["--pk-accent", "accent"],
    ["--pk-accent-fg", "on-accent"],
    ["--pk-ok", "ok"],
    ["--pk-warn", "warn"],
    ["--pk-danger", "red"],
  ];
  for (const [cssVar, tokenKey] of mappings) {
    const expected = `light-dark(${catppuccin.light[tokenKey]}, ${catppuccin.dark[tokenKey]})`;
    const declRe = new RegExp(`${cssVar}:[^;]*light-dark\\([^)]+\\)`);
    const match = declRe.exec(css);
    assert.ok(match, `Expected light-dark() fallback for ${cssVar}`);
    assert.ok(
      match[0].includes(expected),
      `${cssVar} fallback drifted: got "${match[0]}", expected "${expected}"`,
    );
  }
});
