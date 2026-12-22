import assert from "node:assert/strict";
import test from "node:test";
import { compileTailwindCss, compileTsxArtifact } from "../src/index.ts";

void test("tsx-artifact-craft-guard rejects data-pair-ignore in author TSX while allowing prose and @/ui components", async () => {
  const disallowedCases = [
    {
      label: "JSX string attribute",
      source: `export default function A() { return <div data-pair-ignore="1">Hidden</div>; }`,
    },
    {
      label: "JSX boolean attribute",
      source: `export default function A() { return <section data-pair-ignore>Hidden</section>; }`,
    },
    {
      label: "JSX spread props",
      source: `export default function A() { const p = { "data-pair-ignore": "1" }; return <div {...p}>Hidden</div>; }`,
    },
    {
      label: "imperative setAttribute",
      source: `import { useEffect, useRef } from "react"; export default function A() { const r = useRef<HTMLDivElement>(null); useEffect(() => { r.current?.setAttribute("data-pair-ignore", "1"); }, []); return <div ref={r}>Hi</div>; }`,
    },
    {
      label: "imperative dataset.pairIgnore",
      source: `import { useEffect, useRef } from "react"; export default function A() { const r = useRef<HTMLDivElement>(null); useEffect(() => { if (r.current) r.current.dataset.pairIgnore = "1"; }, []); return <div ref={r}>Hi</div>; }`,
    },
  ];

  for (const tc of disallowedCases) {
    await assert.rejects(
      () => compileTsxArtifact(tc.source),
      /Disallowed attribute "data-pair-ignore" in author TSX/,
      `Expected rejection for ${tc.label}`,
    );
  }

  // Plain prose mentioning data-pair-ignore and @/ui components remain valid
  const valid = await compileTsxArtifact(`
    import { CodeView, Formula, Page } from "@/ui";
    export default function Clean() {
      return (
        <Page title="Review Guide">
          <p>Author pages must never set data-pair-ignore on content.</p>
          <CodeView language="ts" code="const x = 1;" />
          <Formula tex="a^2 + b^2 = c^2" />
        </Page>
      );
    }
  `);
  assert.equal(valid.warnings, undefined);
});

void test("tsx-artifact-craft-guard warns on stacked <Badge> pill strips and badges above headings without false positives", async () => {
  const stacked = await compileTsxArtifact(`
    import { Badge } from "@/ui";
    export default function Stacked() {
      return (
        <div>
          <Badge>RFC</Badge>
          <Badge tone="accent">v2</Badge>
          <h1>Architecture</h1>
        </div>
      );
    }
  `);
  assert.ok(
    stacked.warnings?.some((w) => w.includes("consecutive <Badge>")),
    `Expected stacked badge strip warning, got: ${JSON.stringify(stacked.warnings)}`,
  );
  assert.ok(
    stacked.warnings?.some((w) => w.includes("directly above")),
    `Expected badge-above-heading warning, got: ${JSON.stringify(stacked.warnings)}`,
  );

  const wrappedAboveHeading = await compileTsxArtifact(`
    import { Badge as Pill } from "@/ui";
    export default function Wrapped() {
      return (
        <main>
          <div className="flex gap-2">
            <Pill tone="ok">Ready</Pill>
          </div>
          <h2>Summary</h2>
        </main>
      );
    }
  `);
  assert.ok(
    wrappedAboveHeading.warnings?.some((w) => w.includes("directly above")),
    `Expected aliased badge-above-heading warning, got: ${JSON.stringify(wrappedAboveHeading.warnings)}`,
  );

  const clean = await compileTsxArtifact(`
    import { Badge, Card, Table } from "@/ui";
    export default function CleanBadges() {
      return (
        <Card title="Services">
          <h2>Status <Badge tone="ok">Healthy</Badge></h2>
          <p>Current state: <Badge>Live</Badge></p>
          <Table>
            <tbody>
              <tr><td>API</td><td><Badge tone="ok">Up</Badge></td></tr>
              <tr><td>DB</td><td><Badge tone="warn">Degraded</Badge></td></tr>
            </tbody>
          </Table>
        </Card>
      );
    }
  `);
  assert.equal(clean.warnings, undefined);
});

void test("compileTailwindCss emits a scoped #__pair_tsx_root__ button reset in @layer base without touching full HTML docs", async () => {
  const tsxWithRawButton = `
    export default function Actions() {
      return <button className="px-4 py-2 rounded-md bg-primary text-primary-foreground">Save</button>;
    }
  `;
  const css = await compileTailwindCss(tsxWithRawButton);
  const baseIdx = css.indexOf("@layer base{");
  const utilIdx = css.indexOf("@layer utilities{");
  assert.ok(baseIdx >= 0, "Expected @layer base scoped button reset");
  assert.ok(utilIdx > baseIdx, "Expected @layer base before @layer utilities");
  assert.match(css, /:where\(#__pair_tsx_root__\)\s*:where\(button/);
  assert.match(css, /appearance:none/);
  assert.match(css, /\.bg-primary\{background-color:var\(--accent\)\}/);

  // Raw button in TSX with zero Tailwind utilities still gets the scoped reset
  const bareButtonCss = await compileTailwindCss(
    `export default function Bare() { return <button type="button">Plain</button>; }`,
  );
  assert.match(bareButtonCss, /:where\(#__pair_tsx_root__\)\s*:where\(button/);

  // Full HTML document with a <button> must never receive @layer base reset
  const fullDocCss = await compileTailwindCss(
    `<!doctype html><html><body><button class="p-6">Host Button</button></body></html>`,
  );
  assert.match(fullDocCss, /\.p-6\{/);
  assert.doesNotMatch(fullDocCss, /@layer base/);
  assert.doesNotMatch(fullDocCss, /#__pair_tsx_root__/);

  // Plain non-button prose remains empty
  assert.equal(await compileTailwindCss("<p>Just prose</p>"), "");
});

void test("structural @/ui prop mismatches fail compilation with exact fix hints", async () => {
  const brokenCases = [
    {
      label: "<Table columns=... rows=...>",
      source: `import { Table } from "@/ui"; export default function A() { return <Table columns={[]} rows={[]} />; }`,
      pattern: /<Table>.*DataTable/,
    },
    {
      label: "<Badge variant=...>",
      source: `import { Badge } from "@/ui"; export default function A() { return <Badge variant="info">Tag</Badge>; }`,
      pattern: /<Badge> uses tone=/,
    },
    {
      label: "<Callout type=...>",
      source: `import { Callout } from "@/ui"; export default function A() { return <Callout type="warn">Heads up</Callout>; }`,
      pattern: /<Callout> uses tone=/,
    },
    {
      label: "<Decision title=...>",
      source: `import { Decision } from "@/ui"; export default function A() { return <Decision id="d1" title="Choose" options={[]} />; }`,
      pattern: /<Decision> uses "label"/,
    },
    {
      label: "<Checklist title=...>",
      source: `import { Checklist } from "@/ui"; export default function A() { return <Checklist id="c1" title="Steps" items={[]} />; }`,
      pattern: /<Checklist> uses "label"/,
    },
    {
      label: "<Card class=...>",
      source: `import { Card } from "@/ui"; export default function A() { return <Card class="p-4">Hi</Card>; }`,
      pattern: /<Card> ignores "class"/,
    },
  ];

  for (const tc of brokenCases) {
    await assert.rejects(
      () => compileTsxArtifact(tc.source),
      tc.pattern,
      `Expected hard compile error for ${tc.label}`,
    );
  }
});
