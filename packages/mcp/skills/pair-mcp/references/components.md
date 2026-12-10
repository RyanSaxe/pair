# pair UI Components and Theme Reference

Artifacts published through `create_artifact` and `update_artifact` can be plain
HTML, interactive HTML with inline scripts, or React TSX that imports from
`"@/ui"` (also aliased as `"@pair-mcp/sdk"`). Read this reference when authoring
TSX artifacts or themed HTML pages.

## Theme CSS variables

When the pair server renders a page, it injects the active theme palette as CSS
custom properties on `:root` and sets `data-theme-preset` and `data-theme-mode`
on `<html>`. Use these tokens so pages match both light and dark themes without
hardcoded colors:

| Token | Role |
| --- | --- |
| `--page` | Page background canvas |
| `--card` | Primary card or panel surface |
| `--raise` | Elevated surface for controls and nested blocks |
| `--fg` | Primary body text |
| `--fg-2` | Secondary text and captions |
| `--fg-3` | Muted labels and subtle dividers |
| `--accent` | Interactive highlight and primary action color |
| `--on-accent` | Foreground text placed on `--accent` backgrounds |
| `--note` | Annotation and warning highlight |
| `--ok` | Positive or completed state |
| `--red` | Destructive or error state |
| `--ink` | High-contrast surface ink |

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
`pele`, `temml`) is bundled locally by the hub.

### Layout and primitives

- `Page`: Page wrapper with `title` (required), optional `badge`, optional
  `subtitle`, and `children`.
- `Section`: Titled section block with `title` (required), optional
  `description`, and `children`.
- `Card`: Surface panel with optional `title`, optional `subtitle`, and
  `children`.
- `Badge`: Inline status pill with optional `tone` (`"default"`, `"accent"`,
  `"ok"`, `"warn"`, `"danger"`) and `children`.
- `Button`: Action button with optional `variant` (`"default"`, `"primary"`),
  optional `onClick`, and `children`.
- `Callout`: Highlighted aside with optional `tone` (`"accent"`, `"ok"`,
  `"warn"`, `"danger"`), optional `title`, and `children`.
- `Metric` and `MetricGrid`: `MetricGrid` lays out `Metric` tiles, each taking
  `label`, `value` (`string | number`), and optional `delta`.
- `Tabs`: Tabbed panels taking `tabs` (`{ id, label, content }[]`) and optional
  `defaultTab`.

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
  optional `parts` for color-linked equation explanations.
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

## Authoring guidelines

- Prefer semantic HTML, `@/ui` primitives, and CSS custom properties over fixed
  pixel layouts so pages stay readable on desktop and mobile viewports.
- Keep standalone artifacts self-contained so every revision renders cleanly on
  its own when opened from `/a/<id>/rev/<n>`.
- Validate TSX compiles cleanly before publishing. Invalid TSX is rejected
  immediately with the compiler diagnostic.
