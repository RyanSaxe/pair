# Build-round review pages

Use Build-round pages to present a clear code review and proof of work after
implementing changes. Treat this guide as prompts for clear engineering
communication, not a rigid template.

## What to include

1. Lead with the behavior change. State what works now that did not work before,
   and name the files or modules you changed.
2. Show the critical diffs inline. Use `CodeView` from `@/ui` or focused HTML
   code blocks for the lines that carry risk, API contracts, or state
   transitions. Skip mechanical boilerplate diffs.
3. Prove the change ran. Include exact command output, test counts, screenshots,
   or interactive widgets that exercise the real behavior. Never claim a check
   passed without running it.
4. Call out trade-offs and edge cases. State any constraint you hit, any scope
   boundary you kept, and any open question that still needs a decision.

## Authoring with HTML, TSX, and `@ryansaxe/pair-ui`

- Author each page in plain HTML or React TSX. You do not have to force every
  review into one layout.
- Opt into `@/ui` components in TSX pages when they make the review clearer:
  `CodeView` for syntax-highlighted source and unified or split diffs, `Formula`
  for equations, `Tabs` and `Card` for before-and-after trade-offs, `Chart`,
  `Diagram`, and `Plot` for visuals, and `Decision` or `Checklist` when a build
  uncovers a new choice.
- Reuse the twelve theme CSS variables (`--page`, `--card`, `--raise`, `--fg`,
  `--fg-2`, `--fg-3`, `--accent`, `--on-accent`, `--note`, `--ok`, `--red`,
  `--ink`) so custom HTML matches every light and dark theme preset.

## Before publishing

1. Update Agreed with `pair agreed --session ID ...` for any new alignment
   settled during implementation.
2. Run `pair progress --session ID --page PAGE_ID --note "TEXT"` while building
   slow demonstrations or test runs.
3. Publish each review page with
   `pair publish --session ID --page PAGE_ID --title "TITLE" --file PATH`.
4. Return to `pair guide` for the core session workflow.
