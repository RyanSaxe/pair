# @ryansaxe/pair-protocol

Shared domain schemas, plugin contracts, formatting helpers, and theme tokens
for pair 1.0.

## Exports

- `@ryansaxe/pair-protocol`: Zod schemas and TypeScript types (`Artifact`,
  `Revision`, `Collection`, `CollectionPage`, `Thread`, `FeedbackBatch`,
  `NotificationItem`, `SearchDocument`, `PairPlugin`, `NotificationProvider`,
  `SearchAdapter`), plus theme presets (`catppuccin`, `warm`, `neutral`,
  `tokyo-night`, `rose-pine`), mode resolution (`system`, `light`, `dark`), and
  theme CSS helpers from `themes.ts`.
- `@ryansaxe/pair-protocol/overlay-types`: shared overlay note, thread,
  submission, attachment, and status types.
- `@ryansaxe/pair-protocol/page-theme`: theme token resolution and CSS
  generation.
- `@ryansaxe/pair-protocol/format`: shared feedback and timeline formatting
  helpers.
- `@ryansaxe/pair-protocol/user-theme`: `HighlightColorTokens` type and
  `formatInlineStyleTag` helper.
