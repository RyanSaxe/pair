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
  `rounded-sm`, `rounded-md`, `rounded-lg`, `rounded-xl`.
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
custom properties on `:root` and sets `data-theme-preset` and `data-theme-mode`
on `<html>`. Use these tokens so pages match both light and dark themes without
hardcoded colors:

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
| `--note` | Annotation and warning highlight |
| `--ok` | Positive or completed state |
| `--red` (`--destructive`) | Destructive or error state |
| `--ink` | High-contrast surface ink |
| `--radius` | Base corner radius (`8px`) |

Built-in theme presets are `catppuccin`, `warm`, `neutral`, `tokyo-night`, and
`rose-pine`.

## Revision data

Passing `data` to `create_artifact` or `update_artifact` stores JSON alongside
the revision. The server serves that JSON at `/a/<id>/data.json` and
`/a/<id>/rev/<n>/data.json`, and embeds it in the rendered HTML inside a
`<script type="application/json" id="pair-revision-data">` tag. In TSX
artifacts, read this data via the `data` prop on your default export or via
`useArtifactData()`.

## `@/ui` components for TSX artifacts

Import any of these components directly from `"@/ui"` inside `kind: "tsx"`
artifacts. React (`react`, `lucide-react`, `echarts`, `@observablehq/plot`,
`pele`, `temml`) is bundled locally by the hub. Every component accepts optional
`className` and `style` props, and `@/ui` rules live in `@layer components` so
Tailwind utility classes in `className` cleanly override defaults.

### Layout, forms, and data primitives

- `Page`: Page wrapper with `title` (required), optional `badge`, optional
  `subtitle`, and `children`.
- `Section`: Titled section block with `title` (required), optional
  `description`, and `children`.
- `Card`: Surface panel with optional `title`, optional `subtitle`, and
  `children`.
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
  (`{ key, header, align?, sortable?, accessor?, render? }[]`), `rows`, and
  optional `rowKey` (a field key string such as `rowKey="id"`, or
  `(row, index) => string | number`), `searchable`, `searchPlaceholder`,
  `sortable`, `emptyMessage`, and `caption`.
- `Progress`: Progress bar taking `value` (required), optional `max` (default
  `100`), `label`, `showValue`, and `tone` (`"accent"`, `"ok"`, `"warn"`,
  `"danger"`).
- `Separator`: Visual divider taking optional `orientation` (`"horizontal"`,
  `"vertical"`) and `decorative`.
- `Alert`: Status or alert banner taking optional `title`, optional `tone`
  (`"default"`, `"accent"`, `"ok"`, `"warn"`, `"danger"`), and `children`.
- `Callout`: Highlighted aside with optional `tone` (`"accent"`, `"ok"`,
  `"warn"`, `"danger"`), optional `title`, and `children`.
- `Metric` and `MetricGrid`: `MetricGrid` lays out `Metric` tiles, each taking
  `label`, `value` (`string | number`), and optional `delta`.
- `Tabs`: Tabbed panels taking `tabs` (`{ id, label, content }[]`) and optional
  `defaultTab`.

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
  (`{ value, label, disabled? }[]`) and optional `value`, `defaultValue`,
  `onValueChange`, `placeholder`, `label`, `disabled`, `name`, and `id`.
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
  inputs. Takes `id`, `label`, `options` (`{ value, label, description? }[]`),
  and optional `defaultValue`.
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

- `CodeView`: Syntax-highlighted code and diff viewer. Takes optional `file`,
  optional `title`, optional `language`, `code` for single-file view, or
  `before` and `after` for diff view, plus optional `mode` (`"code"`,
  `"unified"`, `"split"`) and optional `startLine`.
- `Formula`: Offline LaTeX-to-MathML renderer backed by Temml. Takes `tex`
  (required), optional `inline`, optional `caption`, optional `copy`, and
  optional `parts` for color-linked equation explanations (up to 6 items of
  `{ id, symbol, label, text, tone? }`, where `id` matches `/^[\w-]+$/` and
  links to `\part{id}{...}` wrappers inside `tex`, `symbol` is the TeX snippet
  shown on the legend chip, `label` is the bold heading, `text` is the
  explanation, and `tone` is `"blue"`, `"amber"`, `"green"`, `"rose"`,
  `"violet"`, or `"teal"`).
- `Chart`: ECharts SVG chart taking `option`, optional `height`, and optional
  `caption`.
- `Diagram`: Mermaid diagram rendered locally via Pele. Takes `source` and
  optional `caption`.
- `Plot`: Observable Plot figure taking `render(Plot, width, theme)` and
  optional `caption`.

### Bridge hooks

- `useArtifactData()`: Returns the current revision's `data` payload.
- `useFeedbackState(key, initialValue, hydrate?)`: Persists custom interactive
  input state into overlay feedback submissions.
- `useInputMeta(key, descriptor)`: Registers human-readable labels and option
  names for custom feedback keys.
- `usePageTheme()`: Returns the active `"light"` or `"dark"` theme.
- `annotateElement(element)`: Opens the overlay annotation composer anchored to
  an element.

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
  compiler rejects unknown `"@/ui"` imports, and does not check props. Pass
  Mermaid text to `Diagram` in `source`, not as children.
- Open a page that has a diagram, a chart, or custom script in a browser before
  you share it. Publishing does not check Mermaid syntax or runtime errors.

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
- Put one to three words in a diagram node and the sentence in `caption`. Do not
  set fixed colors in Mermaid `classDef`.
- Check the page at 375px and at desktop width, in light and dark.
