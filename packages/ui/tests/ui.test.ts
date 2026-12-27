import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createElement as h } from "react";
import { renderToStaticMarkup as render } from "react-dom/server";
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

function assertHasClass(html: string, token: string): void {
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  assert.match(html, new RegExp(`class="[^"]*\\b${escaped}\\b[^"]*"`));
}

function assertElemAttrs(html: string, ...attrs: readonly string[]): void {
  const tags = html.match(/<[a-z][a-z0-9-]*\b[^>]*>/gi) ?? [];
  assert.ok(
    tags.some((tag) => attrs.every((a) => tag.includes(a))),
    `Expected element containing [${attrs.join(", ")}]`,
  );
}

function renderTex(tex: string): string {
  return temml.renderToString(tex, {
    displayMode: true,
    throwOnError: true,
    trust: (ctx) => ctx.command === "\\data",
  });
}

void test("ui vendor bundle ships kit.js, lazy radix.js, layered kit.css, and core modules with path containment", () => {
  const kitJsBuf = readUiVendorFile("kit.js");
  const radixJsBuf = readUiVendorFile("radix.js");
  const kitCssBuf = readUiVendorFile("kit.css");
  assert.ok(kitJsBuf && kitJsBuf.length > 0);
  assert.ok(radixJsBuf && radixJsBuf.length > 0);
  assert.ok(kitCssBuf && kitCssBuf.length > 0);
  const kitJs = kitJsBuf.toString("utf8");
  assert.doesNotMatch(kitJs, /from"\.\/radix\.js"/);
  assert.match(kitJs, /import\("\.\/radix\.js"\)/);

  const kitCss = kitCssBuf.toString("utf8");
  assert.match(kitCss, /@layer theme,base,components,utilities;/);
  assert.match(kitCss, /@layer components\{/);
  const tokens =
    "--background: --foreground: --card: --card-foreground: --popover: --popover-foreground: --primary: --primary-foreground: --muted: --muted-foreground: --border: --ring: --destructive:".split(
      " ",
    );
  for (const token of tokens) {
    assert.ok(kitCss.includes(token), `Expected ${token} in kit.css`);
  }
  assert.doesNotMatch(kitCss, /--pk-bg:[^;]*var\(--background/);

  for (const f of ["react.js", "react-dom-client.js", "temml.js", "mount.js"]) {
    assert.ok(readUiVendorFile(f), `Expected dist/vendor/${f}`);
  }
  for (const bad of ["", "../package.json", "../../package.json", "x.js"]) {
    assert.equal(readUiVendorFile(bad), null, `Expected null for "${bad}"`);
  }
});

void test("primitives forward className, style, and ARIA attributes while clamping Progress and normalizing Decision", () => {
  const html = render(
    h(
      "div",
      null,
      h(ui.Page, {
        title: "Demo",
        className: "p-6",
        style: { maxWidth: "800px" },
      }),
      h(ui.Section, { title: "Sec", className: "mt-4" }),
      h(ui.Card, {
        title: "Card",
        className: "border-primary",
        style: { padding: "24px" },
      }),
      h(
        ui.Badge,
        {
          id: "tsx-pe-badge",
          title: "Read-only",
          "aria-label": "Status badge",
          tone: "ok",
          className: "tracking-wide",
          style: { pointerEvents: "none" },
        },
        "Active",
      ),
      h(ui.Callout, { className: "my-2", title: "Note" }, "Body"),
      h(
        ui.MetricGrid,
        { className: "gap-4" },
        h(ui.Metric, { label: "P95", value: "12ms", className: "shadow-sm" }),
      ),
      h(ui.Tabs, {
        className: "mt-3",
        tabs: [{ id: "a", label: "A", content: "Tab A" }],
      }),
      h(ui.Sources, { className: "mt-5", items: [{ title: "Doc" }] }),
      h(ui.Steps, {
        className: "mt-6",
        items: [{ label: "Step 1", status: "done" }],
      }),
      h(
        ui.Button,
        {
          variant: "destructive",
          size: "lg",
          className: "w-full",
          disabled: true,
        },
        "Delete",
      ),
      h(ui.Input, {
        label: "Email",
        error: "Required",
        placeholder: "a@b.com",
        className: "font-mono",
      }),
      h(ui.Textarea, {
        label: "Notes",
        hint: "Markdown",
        className: "min-h-32",
      }),
      h(ui.Progress, {
        value: 140,
        max: 100,
        label: "Upload progress",
        tone: "ok",
        className: "my-1",
      }),
      h(ui.Progress, {
        value: 63,
        max: 100,
        tone: "warn",
        "aria-label": "Cache utilization",
        "aria-valuetext": "63 of 100",
      }),
      h(ui.Separator, { orientation: "vertical", className: "mx-2" }),
      h(
        ui.Alert,
        { title: "Warn", tone: "danger", className: "mt-8" },
        "Check",
      ),
      h(ui.Decision, {
        id: "canary-call",
        label: "Rollout",
        options: [
          { id: "hold-5pct", label: "Hold" },
          { id: "rollback", label: "Rollback" },
        ],
        defaultValue: "hold-5pct",
      }),
    ),
  );
  const classes =
    "p-6 mt-4 border-primary tracking-wide my-2 gap-4 shadow-sm mt-3 mt-5 mt-6 w-full font-mono min-h-32 my-1 mx-2 mt-8";
  for (const cls of classes.split(" ")) assertHasClass(html, cls);
  assert.match(html, /max-width:800px[\s\S]*padding:24px/);
  assert.match(html, /role="alert">Required</);
  for (const attrs of [
    [
      'id="tsx-pe-badge"',
      'title="Read-only"',
      'aria-label="Status badge"',
      'style="pointer-events:none"',
      'data-tone="ok"',
    ],
    ['data-variant="destructive"', 'data-size="lg"', 'disabled=""', "w-full"],
    ['aria-invalid="true"', "font-mono"],
    ["<progress", 'value="100"', 'max="100"', 'aria-label="Upload progress"'],
    [
      "<progress",
      'value="63"',
      'max="100"',
      'aria-label="Cache utilization"',
      'aria-valuetext="63 of 100"',
    ],
    ['role="separator"', 'aria-orientation="vertical"', "mx-2"],
    ['role="alert"', 'data-tone="danger"', "mt-8"],
    ["<input", 'checked=""', 'value="hold-5pct"'],
  ]) {
    assertElemAttrs(html, ...attrs);
  }
  assert.match(html, /data-selected="true"[^>]*><input[^>]*value="hold-5pct"/);
  assert.match(html, /data-selected="false"[^>]*><input[^>]*value="rollback"/);
});

void test("DataTable supports search/sort, string rowKey, and circular object cell values", () => {
  interface Row {
    id: number;
    name: string;
    meta: unknown;
  }
  const cyclic: Record<string, unknown> = { label: "loop" };
  cyclic.self = cyclic;
  const html = render(
    h<ui.DataTableProps<Row>>(ui.DataTable, {
      searchable: true,
      sortable: true,
      className: "mt-2",
      columns: [
        { key: "name", header: "Name" },
        { key: "meta", header: "Meta", align: "right" },
      ],
      rows: [
        { id: 1, name: "Alpha", meta: cyclic },
        { id: 2, name: "Beta", meta: null },
      ],
      rowKey: "id",
    }),
  );
  assertHasClass(html, "mt-2");
  assert.match(
    html,
    /type="search"[\s\S]*aria-sort="none"[\s\S]*Alpha[\s\S]*Beta/,
  );
});

void test("Radix primitives export from both @/ui (lazy) and @/ui/radix (direct) and forward className and ARIA", () => {
  for (const name of "Dialog Popover Tooltip Select Accordion Switch Slider".split(
    " ",
  )) {
    assert.equal(typeof Reflect.get(ui, name), "function", `@/ui.${name}`);
    assert.equal(
      typeof Reflect.get(uiRadix, name),
      "function",
      `@/ui/radix.${name}`,
    );
  }

  const html = render(
    h(
      "div",
      null,
      h(uiRadix.Dialog, { trigger: "Open Modal", title: "Confirm" }, "Body"),
      h(uiRadix.Popover, { trigger: "Details" }, "More info"),
      h(
        uiRadix.Tooltip,
        { content: "Help" },
        h("button", { type: "button" }, "?"),
      ),
      h(uiRadix.Select, {
        label: "Theme",
        placeholder: "Pick one",
        className: "w-48",
        options: [
          { value: "light", label: "Light" },
          { value: "dark", label: "Dark" },
        ],
      }),
      h(uiRadix.Accordion, {
        className: "my-4",
        defaultValue: "q1",
        items: [{ value: "q1", title: "Question 1", content: "Answer 1" }],
      }),
      h(uiRadix.Switch, {
        label: "Auto-sync",
        defaultChecked: true,
        className: "mt-2",
      }),
      h(uiRadix.Slider, {
        label: "Cache capacity",
        defaultValue: [64],
        min: 16,
        max: 128,
        showValue: true,
        "aria-valuetext": "64 entries",
        className: "mt-3",
      }),
    ),
  );
  assert.match(html, /Open Modal[\s\S]*Details[\s\S]*Answer 1/);
  assert.match(html, /data-state="checked"/);
  assert.match(html, />64</);
  for (const cls of ["w-48", "my-4", "mt-2", "mt-3"]) assertHasClass(html, cls);
  assertElemAttrs(
    html,
    'role="slider"',
    'aria-label="Cache capacity"',
    'aria-valuetext="64 entries"',
  );
});

void test("formulaTex helpers validate annotated parts, rewrite to Temml data, strip wrappers, and render MathML", () => {
  const parts = resolveFormulaParts([
    { id: "energy", symbol: "E", label: "Energy", text: "Total rest energy" },
    { id: "mass", symbol: "m", label: "Mass", text: "Rest mass", tone: "rose" },
  ]);
  assert.deepEqual(
    parts.map((p) => p.tone),
    ["blue", "rose"],
  );

  const rawTex = "\\part{energy}{E} = \\part{mass}{m} c^2";
  const rewritten = rewritePartsToTemmlData(rawTex, parts);
  assert.equal(
    rewritten,
    "\\data{part=energy,tone=blue}{E} = \\data{part=mass,tone=rose}{m} c^2",
  );
  assert.equal(stripPartWrappers(rawTex), "E = m c^2");
  assert.equal(
    stripPartWrappers("\\part{num}{\\frac{1}{\\sqrt{2\\pi}}} + \\{x\\}"),
    "\\frac{1}{\\sqrt{2\\pi}} + \\{x\\}",
  );
  assert.match(
    renderTex(rewritten),
    /<math\b[\s\S]*data-part="energy"[\s\S]*data-tone="rose"[\s\S]*<msup>/,
  );

  // Omitted/loose fields and tex/description aliases normalize safely (B49)
  const looseParts = resolveFormulaParts([
    { symbol: "E", label: "Energy", text: "Total rest energy" },
    { id: "cap", label: "Cap", description: "Maximum backoff window" },
    { id: "base", tex: "T_0", label: "Base", description: "Initial delay" },
    {},
  ]);
  assert.deepEqual(
    looseParts.map((p) => [p.id, p.symbol, p.label, p.text]),
    [
      ["part-0", "E", "Energy", "Total rest energy"],
      ["cap", "", "Cap", "Maximum backoff window"],
      ["base", "T_0", "Base", "Initial delay"],
      ["part-3", "", "", ""],
    ],
  );
  assert.match(
    renderTex(
      rewritePartsToTemmlData(
        "\\part{cap}{T_{\\max}} + \\part{base}{T_0}",
        looseParts,
      ),
    ),
    /data-part="base"/,
  );

  assert.throws(
    () =>
      resolveFormulaParts([
        { id: "dup", symbol: "a", label: "A", text: "1" },
        { id: "dup", symbol: "b", label: "B", text: "2" },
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
        Array.from({ length: 7 }, (_v, i) => ({ id: `p${i}` })),
      ),
    /at most/,
  );
});

void test("diff helpers compute line diffs with inline word emphasis and align split rows", () => {
  const rows = computeLineDiff(
    "const a = 1;\nconst port = 4747;\nreturn a;",
    "const a = 1;\nconst port = 4880;\nconst ok = true;\nreturn a;",
  );
  assert.deepEqual(
    [rows[0]?.kind, rows[0]?.oldLine, rows[0]?.newLine],
    ["ctx", 1, 1],
  );

  const delRow = rows.find((r) => r.kind === "del");
  const addRow = rows.find((r) => r.kind === "add" && r.newLine === 2);
  assert.ok(delRow?.emphasis && addRow?.emphasis);
  assert.equal(
    delRow.text.slice(delRow.emphasis.start, delRow.emphasis.end),
    "4747",
  );
  assert.equal(
    addRow.text.slice(addRow.emphasis.start, addRow.emphasis.end),
    "4880",
  );

  assert.deepEqual(
    pairSplitRows(rows).map((row) => [row.left?.kind, row.right?.kind]),
    [
      ["ctx", "ctx"],
      ["del", "add"],
      [undefined, "add"],
      ["ctx", "ctx"],
    ],
  );
  assert.equal(trimSingleTrailingNewline("a\nb\n"), "a\nb");
  assert.equal(trimSingleTrailingNewline("a\nb\r\n"), "a\nb");
  assert.equal(trimSingleTrailingNewline("a\nb\n\n"), "a\nb\n");
  assert.equal(computeLineDiff("const x = 1;\n", "const x = 2;\n").length, 2);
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
    ["--pk-note", "note"],
    ["--pk-ok", "ok"],
    ["--pk-warn", "warn"],
    ["--pk-danger", "red"],
  ];
  for (const [cssVar, tokenKey] of mappings) {
    const expected = `light-dark(${catppuccin.light[tokenKey]}, ${catppuccin.dark[tokenKey]})`;
    const match = new RegExp(`${cssVar}:[^;]*light-dark\\([^)]+\\)`).exec(css);
    assert.ok(
      match?.[0].includes(expected),
      `${cssVar} fallback drifted: got "${match?.[0]}"`,
    );
  }
});

void test("Input and Textarea honor read-only revision documents via data-pair-readonly", () => {
  const prevDocument = Reflect.get(globalThis, "document");
  const prevWindow = Reflect.get(globalThis, "window");
  Object.defineProperty(globalThis, "document", {
    value: {
      documentElement: {
        getAttribute: (name: string) =>
          name === "data-pair-readonly" ? "1" : null,
      },
      querySelector: () => null,
    },
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "window", {
    value: { location: { search: "" } },
    configurable: true,
    writable: true,
  });
  try {
    const readOnlyHtml = render(
      h(
        "div",
        null,
        h(ui.Input, {
          id: "rev-input",
          label: "Rollout note",
          defaultValue: "Shipped",
        }),
        h(ui.Textarea, {
          id: "rev-notes",
          label: "Summary",
          defaultValue: "Frozen text",
        }),
      ),
    );
    assertElemAttrs(
      readOnlyHtml,
      "<input",
      'id="rev-input"',
      'disabled=""',
      'readOnly=""',
      'data-readonly="true"',
    );
    assertElemAttrs(
      readOnlyHtml,
      "<textarea",
      'id="rev-notes"',
      'disabled=""',
      'readOnly=""',
      'data-readonly="true"',
    );
  } finally {
    if (prevDocument === undefined) {
      Reflect.deleteProperty(globalThis, "document");
    } else {
      Object.defineProperty(globalThis, "document", {
        value: prevDocument,
        configurable: true,
        writable: true,
      });
    }
    if (prevWindow === undefined) {
      Reflect.deleteProperty(globalThis, "window");
    } else {
      Object.defineProperty(globalThis, "window", {
        value: prevWindow,
        configurable: true,
        writable: true,
      });
    }
  }

  const editableHtml = render(
    h(
      "div",
      null,
      h(ui.Input, { id: "live-input", defaultValue: "Live" }),
      h(ui.Textarea, { id: "live-notes", defaultValue: "Editable" }),
    ),
  );
  assert.doesNotMatch(editableHtml, /data-readonly="true"/);
  assert.doesNotMatch(editableHtml, /\bdisabled=""/);
});
