# pair UI Components and Theme Reference

Artifacts published through `create_artifact` and `update_artifact` can be plain
HTML fragments, full HTML documents with inline scripts and styles, or React TSX
that imports from `"@/ui"` (also aliased as `"@pair-mcp/sdk"`). Read this
reference when authoring TSX artifacts or themed HTML pages.

## Offline Tailwind v4 utilities

The pair server compiles Tailwind v4 utility classes locally on demand with zero
CDN dependency and injects only the utilities referenced by the artifact.
Tailwind works in HTML fragments, full HTML documents, and TSX artifacts:

- Semantic theme utilities bind to the active pair preset and adapt to light and
  dark mode automatically: `bg-background`, `text-foreground`, `bg-card`,
  `text-card-foreground`, `bg-popover`, `text-popover-foreground`, `bg-primary`,
  `text-primary-foreground`, `bg-secondary`, `text-secondary-foreground`,
  `bg-muted`, `text-muted-foreground`, `bg-accent`, `text-accent-foreground`,
  `border-border`, `border-input`, `ring-ring`, `bg-destructive`,
  `text-destructive-foreground`, `text-success`, `text-warning`, and
  `rounded-sm`, `rounded-md`, `rounded-lg`, `rounded-xl`, `rounded-2xl`.
- Dark mode variants (`dark:*`) match both explicit `data-theme="dark"` and
  system dark mode (`prefers-color-scheme: dark` when not forced to light).
- Layout, spacing, typography, responsive (`sm:`, `md:`, `lg:`), state
  (`hover:`, `focus:`), arbitrary values (`bg-[#123]`, `grid-cols-[1fr_2fr]`),
  and `!` important modifiers work out of the box.
- HTML fragments receive a clean semantic `@layer base` stylesheet so utility
  classes win without `!important`.
- Full HTML documents (`<!doctype html>`, `<html>`, or `<body>`) receive
  zero-specificity `:where(:root)` theme tokens and compiled utilities with zero
  CSS reset or Preflight, preserving custom author styles.

## Theme CSS variables

When the pair server renders a page, it injects the active theme palette as CSS
custom properties on `:root` and sets `data-theme`, `data-theme-preset`, and
`data-theme-mode` on `<html>`. Use these tokens so pages match both light and
dark themes without hardcoded colors:

| Token | Role |
| --- | --- |
| `--page` (`--background`) | Page background canvas |
| `--card` | Primary card or panel surface |
| `--raise` (`--popover`) | Elevated surface for controls and nested blocks |
| `--fg` (`--foreground`) | Primary body text |
| `--fg-2` (`--muted-foreground`) | Secondary text and captions |
| `--fg-3` | Muted labels and subtle dividers |
| `--wash` (`--muted`, `--secondary`) | Subtle tinted background wash |
| `--line` (`--border`), `--line-2` (`--input`) | Hairline and stronger borders |
| `--accent` (`--primary`, `--ring`) | Interactive highlight and primary action color |
| `--on-accent` (`--primary-foreground`) | Foreground text placed on `--accent` backgrounds |
| `--note` | Annotation note highlight |
| `--warn` | Warning or caution state |
| `--ok` | Positive or completed state |
| `--red` (`--destructive`) | Destructive or error state |
| `--ink` | High-contrast surface ink |
| `--radius` | Base corner radius (`8px`) |

Built-in theme presets are `catppuccin`, `warm`, `neutral`, `tokyo-night`, and
`rose-pine`.

## Revision data

Passing `data` to `create_artifact` or `update_artifact` stores JSON alongside
the revision. The server serves that JSON at `/a/<id>/data.json` and
`/a/<id>/rev/<n>/data.json`, and embeds it in rendered TSX documents inside a
`<script id="__pair_data__" type="application/json">` tag. In TSX artifacts,
pass a plain JSON object for `data` and read it via the `data` prop on your
default export or via `useArtifactData()` (arrays and primitives return `{}`).

## `@/ui` components for TSX artifacts

Import any of these components directly from `"@/ui"` inside `kind: "tsx"`
artifacts. React (`react`, `lucide-react`, `echarts`, `@observablehq/plot`,
`pele`, `temml`) is bundled locally by the hub. Every component accepts optional
`className` and `style` props, and `@/ui` rules live in `@layer components` so
Tailwind utility classes in `className` cleanly override defaults.

### Layout, forms, and data primitives

- `Page`: Page wrapper with `title` (required), optional `badge`, optional
  `subtitle`, and `children`.
- `Section`: Titled section block with `title` (required), optional `id`,
  optional `description`, and `children`.
- `Card`: Surface panel with optional `id`, optional `title`, optional
  `subtitle`, and `children`.
- `Badge`: Inline status pill with optional `tone` (`"default"`, `"accent"`,
  `"ok"`, `"warn"`, `"danger"`) and `children`.
- `Button`: Action button with optional `variant` (`"default"`, `"primary"`,
  `"secondary"`, `"outline"`, `"ghost"`, `"destructive"`), optional `size`
  (`"sm"`, `"md"`, `"lg"`), standard HTML button props, and `children`.
- `Input`: Text input with optional `label`, `hint`, `error`,
  `wrapperClassName`, and standard HTML input props.
- `Textarea`: Multi-line text input with optional `label`, `hint`, `error`,
  `wrapperClassName`, and standard HTML textarea props.
- `Table`: Styled responsive HTML table wrapper taking optional `caption`,
  `wrapperClassName`, standard table props, and `children`.
- `DataTable`: Sortable and filterable data table taking `columns`
  (`{ key, header, align?, sortable?, accessor?, render? }[]`, where `render`
  receives `(row, index)`), `rows`, and optional `id`, `rowKey` (a field key
  string such as `rowKey="id"`, or `(row, index) => string | number`),
  `searchable`, `searchPlaceholder`, `sortable`, `emptyMessage`, and `caption`.
- `Progress`: Progress bar taking `value` (required), optional `id`, optional
  `max` (default `100`), `label`, `showValue`, and `tone` (`"accent"`, `"ok"`,
  `"warn"`, `"danger"`).
- `Separator`: Visual divider taking optional `orientation` (`"horizontal"`,
  `"vertical"`) and `decorative`.
- `Alert`: Status or alert banner taking optional `id`, optional `title`,
  optional `tone` (`"default"`, `"accent"`, `"ok"`, `"warn"`, `"danger"`), and
  `children`.
- `Callout`: Highlighted aside with optional `id`, optional `tone` (`"default"`,
  `"accent"`, `"ok"`, `"warn"`, `"danger"`), optional `title`, and `children`.
- `Metric` and `MetricGrid`: `MetricGrid` lays out `Metric` tiles, each taking
  `label`, `value` (`string | number`), and optional `delta`.
- `Tabs`: Tabbed panels taking `tabs` (`{ id, label, content }[]`), optional
  `id`, and optional `defaultTab`.

### Accessible Radix UI primitives

All 7 Radix UI primitives are exported lazily from `"@/ui"` (loading the bundled
`radix.js` chunk on first use) and synchronously from `"@/ui/radix"`:

- `Dialog`: Modal dialog taking optional `trigger`, `title`, `description`,
  `open`, `defaultOpen`, `onOpenChange`, `children`, and `footer`.
- `Popover`: Floating popover taking `trigger` (required), `children`, and
  optional `open`, `defaultOpen`, `onOpenChange`, `side`, `align`, and
  `sideOffset`.
- `Tooltip`: Hover and focus tooltip taking `content` (required), `children`,
  and optional `side`, `sideOffset`, and `delayDuration`.
- `Select`: Accessible dropdown select taking `options`
  (`{ value, label, disabled? }[]` with non-empty `value` strings) and optional
  `value`, `defaultValue`, `onValueChange`, `placeholder`, `label`, `disabled`,
  `name`, and `id`.
- `Accordion`: Collapsible sections taking `items`
  (`{ value, title, content, disabled? }[]`) and optional `type` (`"single"`,
  `"multiple"`), `collapsible`, `defaultValue`, `value`, and `onValueChange`.
- `Switch`: Toggle switch taking optional `checked`, `defaultChecked`,
  `onCheckedChange`, `label`, `description`, `disabled`, `id`, and `name`.
- `Slider`: Range slider taking optional `value` (`number[]`), `defaultValue`,
  `onValueChange`, `min`, `max`, `step`, `label`, `showValue`, `disabled`, and
  `name`.

### Structured review blocks

- `Decision`: Single-choice selector bound automatically to overlay feedback
  inputs. Takes `id`, `label`, and `options`
  (`{ value, label, description? }[]`, where every option requires a non-empty
  `value` or `id` string). Do not pass `defaultValue`, because decisions start
  unselected.
- `Checklist`: Multi-select checkbox list bound automatically to overlay
  feedback inputs. Takes `id`, `label`, `items` (`{ id, label, detail? }[]`),
  and optional `defaultChecked`.
- `Sources`: Collapsible source list taking `items`
  (`{ title, path?, excerpt? }[]`), optional `title`, and optional
  `defaultOpen`.
- `Steps`: Collapsible progress checklist taking `items`
  (`{ label, detail?, status?: "pending" | "active" | "done" }[]`), optional
  `title`, and optional `defaultOpen`.

### Code, formulas, and visuals

- `CodeView`: Syntax-highlighted code and diff viewer. Takes optional `id`,
  optional `file`, optional `title`, optional `language`, `code` for single-file
  view, or `before` and `after` for diff view, plus optional `mode` (`"code"`,
  `"unified"`, `"split"`) and optional `startLine`.
- `Formula`: Offline LaTeX-to-MathML renderer backed by Temml. Takes `tex`
  (required, wrap JavaScript template literals in `String.raw` so backslashes
  such as `\frac` and `\text` stay intact), optional `id`, optional `inline` (do
  not combine `inline` with `parts`), optional `caption`, optional `copy`, and
  optional `parts` for color-linked equation explanations (up to 6 items of
  `{ id, symbol, label, text, tone? }`, where `id` matches `/^[\w-]+$/` and
  links to `\part{id}{...}` wrappers inside `tex`, `symbol` is the TeX snippet
  shown on the legend chip, `label` is the bold heading, `text` is the
  explanation, and `tone` is `"blue"`, `"amber"`, `"green"`, `"rose"`,
  `"violet"`, or `"teal"`).
- `Chart`: ECharts SVG chart taking `option`, optional `id`, optional `height`,
  and optional `caption`.
- `Diagram`: Mermaid diagram rendered locally via Pele. Takes `source` and
  optional `caption` and `id`.
- `Plot`: Observable Plot figure taking `render(Plot, width, theme)`, optional
  `id`, and optional `caption`.

### Bridge hooks

- `useArtifactData(options?)`: Returns the current revision's `data` payload
  from `<script id="__pair_data__">` as a plain JSON object. Arrays, null, and
  primitives return `{}`. Pass `{ live: true }` to subscribe to
  `artifact:data-updated` hub events and re-fetch `data.json` in place when the
  agent calls data-only `update_artifact({ id, data })`, without reloading the
  page or remounting the component. Pass optional `hydrate` to normalize or
  validate the object.
- `useFeedbackState(key, initialValue, options?)`: Returns `[value, setValue]`
  and includes the value in the reviewer's next feedback batch. `options` takes
  `label`, `kind` (`"decision"`, `"checklist"`, `"text"`), `pageId`,
  `formatValueLabel`, and `hydrate`, or pass the `hydrate` function itself.
- `useInputMeta(key, descriptor)`: Registers human-readable labels and option
  names for custom feedback keys.
- `usePageTheme()`: Returns the active `"light"` or `"dark"` theme.
- `annotateElement(selector, label?)`: Opens the overlay annotation composer
  anchored to the element that matches `selector`, a CSS selector string such as
  `"#latency-chart"`. Do not pass a DOM element or a ref. `label` names the
  element in the composer and defaults to the selector.

### Component examples

Show a flow, then ask the choice it raises:

```tsx
<Diagram
  source={`flowchart LR
  A["Checkout API"] --> B["PaymentClient"]
  B -->|"one retry"| C["Gateway"]`}
  caption="PaymentClient retries once. Checkout API sees one slow call."
/>
<Decision
  id="retry-delay"
  label="How long should PaymentClient wait before the retry?"
  options={[
    {
      value: "fixed-200ms",
      label: "Fixed 200 ms",
      description: "Recommended. The gateway's median restart takes 120 ms.",
    },
    {
      value: "jitter",
      label: "100 to 400 ms, random",
      description: "Spreads retries, and adds up to 200 ms per order.",
    },
  ]}
/>
```

Show a change as a diff:

```tsx
<CodeView
  file="src/payments/client.ts"
  language="ts"
  mode="unified"
  startLine={41}
  before={`const response = await gateway.charge(order);`}
  after={`const response = await retryOnce(() => gateway.charge(order));`}
/>
```

Define a `Chart` option and a `Plot` render function outside the component, or
memoize them. A new `option` or `render` value draws the figure again:

```tsx
const LATENCY_OPTION = {
  grid: { left: 48, right: 16, top: 32, bottom: 32 },
  tooltip: { trigger: "axis" },
  xAxis: { type: "category", data: ["Mon", "Tue", "Wed"] },
  yAxis: { type: "value", name: "ms" },
  series: [{ type: "bar", data: [212, 188, 140] }],
};

<Chart
  option={LATENCY_OPTION}
  height={240}
  caption="p95 checkout latency by day. Sample data."
/>;
```

Put a `Badge` in the row whose state it names:

```tsx
<DataTable
  rowKey="route"
  rows={[
    { route: "POST /charge", p95: 140, state: "Within target" },
    { route: "POST /refund", p95: 910, state: "Over target" },
  ]}
  columns={[
    { key: "route", header: "Route" },
    { key: "p95", header: "p95 (ms)", align: "right" },
    {
      key: "state",
      header: "State",
      render: (row) => (
        <Badge tone={row.p95 > 500 ? "danger" : "ok"}>{row.state}</Badge>
      ),
    },
  ]}
/>
```

Link each symbol of an equation to its meaning:

```tsx
<Formula
  tex={String.raw`\part{load}{L} = \part{rate}{\lambda} \times \part{time}{W}`}
  parts={[
    { id: "load", symbol: "L", label: "In flight", text: "Open requests" },
    {
      id: "rate",
      symbol: String.raw`\lambda`,
      label: "Arrival rate",
      text: "Requests per second",
    },
    { id: "time", symbol: "W", label: "Latency", text: "Seconds per request" },
  ]}
/>
```

Ask for a prose answer with a `Textarea` bound through `useFeedbackState`:

```tsx
const [note, setNote] = useFeedbackState("pinned-accounts", "", {
  label: "Which accounts must stay on the old client?",
});

<Textarea
  label="Which accounts must stay on the old client?"
  value={note}
  onChange={(event) => setNote(event.target.value)}
/>;
```

### Minimal complete TSX artifact example

```tsx
import { useState } from "react";
import { Card, Metric, MetricGrid, Page, Switch, useArtifactData } from "@/ui";

export default function RetrySummary() {
  const data = useArtifactData();
  const p95Ms = typeof data.p95Ms === "number" ? data.p95Ms : 140;
  const retryRate =
    typeof data.retryRate === "string" ? data.retryRate : "2.4%";
  const [showRaw, setShowRaw] = useState(false);

  return (
    <Page title="Retry latency">
      <MetricGrid>
        <Metric label="p95 latency" value={`${p95Ms} ms`} />
        <Metric label="Retry rate" value={retryRate} />
      </MetricGrid>
      <Card title="Payload details" className="mt-4">
        <Switch
          label="Show raw revision data"
          checked={showRaw}
          onCheckedChange={setShowRaw}
        />
        {showRaw && (
          <pre className="mt-3 text-xs">{JSON.stringify(data, null, 2)}</pre>
        )}
      </Card>
    </Page>
  );
}
```

## Authoring guidelines

- Prefer semantic HTML, Tailwind v4 utilities, `@/ui` primitives, and CSS custom
  properties over fixed pixel layouts so pages stay readable on desktop and
  mobile viewports.
- Keep standalone artifacts self-contained so every revision renders cleanly on
  its own when opened from `/a/<id>/rev/<n>`.
- Validate TSX and HTML before publishing. Invalid TSX or HTML with unclosed
  `<script>` or `<style>` tags is rejected immediately with a diagnostic.
- Compare every prop name and value with this reference before publishing. The
  compiler rejects unknown `"@/ui"` imports, structural `@/ui` prop mismatches,
  unmapped Tailwind color tokens, stacked `<Badge>` strips, and invalid static
  `Diagram` Mermaid syntax, and it emits non-blocking warnings for contrast or
  fixed-color classes. Pass Mermaid text to `Diagram` in `source`, not as
  children.
- Give every `Decision`, `Checklist`, and option a stable semantic ID that names
  the topic or choice (such as `id="retry-delay"` and `value: "fixed-200ms"`,
  not `d1` or `q1`).
- Open a page that has a diagram, a chart, or custom script in a browser before
  you share it. The compiler validates static `Diagram` Mermaid syntax at
  publish time, while dynamic diagrams and runtime errors appear only in the
  browser.

### Writing

- Put what matters most first, and write only what the reader needs in order to
  understand or decide something.
- Write in the active voice and name who acts. Keep a sentence to one idea and
  about twenty words. Do not use em dashes or prose semicolons.
- Use real names, numbers, and reasons. Delete a sentence that would still make
  sense with the project's names and numbers removed.
- Do not write a thing as if it thinks or wants. Write "the deploy fails unless
  the migration runs first", not "the schema wants a migration".
- Say each thing once. Do not restate a heading, describe the page, or announce
  a table or figure that follows.

### Visual craft

- Give the page one title and no row of `Badge` pills above it. Use `Badge` only
  beside the item it describes, for a real state or value. Leave `badge` off
  `Page` when it would name a version, a topic, or the page itself.
- Use a figure where a figure is clearer than prose: `Diagram` for a flow or
  structure, `Chart` or `Plot` for numbers, `CodeView` for code and diffs, and a
  table for rows the reader compares.
- Show options that differ visually as rendered figures, screenshots, or working
  prototypes, with the same content and size in each. Do not describe them only
  in prose, and do not use gray boxes or placeholder text in place of an
  interface.
- Use `Card` for an object with its own content, and `Callout` for the one thing
  the reader must not miss. Do not wrap every paragraph.
- Label sample data and prototypes as such. Never present invented metrics, test
  results, or running tasks as real.
- Put one to three words in a `Diagram` node and the sentence in `caption`. Do
  not set fixed colors in Mermaid `classDef`.
- Check the page at 375px and at desktop width, in light and dark.
