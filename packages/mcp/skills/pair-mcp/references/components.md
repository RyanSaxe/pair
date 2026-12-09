# pair UI Components and Theme Reference

Artifacts published through `create_artifact` and `update_artifact` can be plain
HTML, interactive HTML with inline scripts, or TSX built with the opt-in
`@pair/ui` component library. Read this reference when authoring styled pages or
structured review cards.

## Theme CSS variables

When the pair server renders an HTML fragment, it injects the active theme
palette as CSS custom properties on `:root` and sets `data-theme-preset` and
`data-theme-mode` on `<html>`. Use these tokens so pages match both light and
dark themes without hardcoded colors:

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
`<script type="application/json" id="pair-revision-data">` tag. Client scripts
in the artifact can read that element directly to hydrate charts, tables, or
interactive controls without duplicating large payloads in markup.

## Opt-in `@pair/ui` components

Use `@pair/ui` when a page benefits from structured review blocks. Render
components to static HTML with `renderUiHtml` or compose them in TSX artifacts:

- `Page`: Wraps a page with optional `eyebrow`, `title`, and `subtitle` header
  fields.
- `AgreedCard`: Lists settled alignments with optional `task` summary, `New` or
  `Updated` badges, and expandable source quotes.
- `DecisionCard`: Presents an open choice with labeled options so the reviewer
  can pick a direction.
- `ComparisonCard`: Displays a side-by-side matrix of columns and rows for
  evaluating tradeoffs.
- `ScopeChecklistCard`: Shows scoped work items with completion state for
  reviewing boundaries.
- `QuestionCard`: Captures an open question that needs an answer before
  finalizing a plan.
- `ProposalCard`: Summarizes a proposed task and its current state.
- `WorkCard`: Displays ordered implementation steps with `done`, `running`, or
  `queued` status indicators.
- `LiveProgressCard`: Tracks active step rows and elapsed time during ongoing
  work.
- `CodeView`: Renders syntax-highlighted code blocks and unified diffs using
  `computeUnifiedDiff` and `highlightCodeHtml`.
- `Formula`: Renders mathematical expressions to MathML with
  `renderFormulaToMathMl`.

## Authoring guidelines

- Prefer clean semantic HTML and CSS custom properties over brittle inline pixel
  layouts so pages stay readable on desktop and mobile viewports.
- Keep standalone artifacts self-contained so every revision renders cleanly on
  its own when opened from `/a/<id>/rev/<n>`.
- Keep zero open decisions in plan snapshots before calling `get_plan` so the
  returned `PlanBundle` passes validation with `openDecisionCount: 0`.
