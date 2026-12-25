# @ryansaxe/pair-ui

Opt-in React TSX component library and offline vendor bundle exposed to compiled
pair artifacts and session pages as `"@/ui"` and `"@/ui/radix"`.

## Exports

- **Layout:** `Page`, `Section`, `Card`, `Badge`, `Callout`, `Metric`,
  `MetricGrid`, `Tabs`, `Sources`, `Steps`.
- **Form and data primitives:** `Button` (`default`, `primary`, `secondary`,
  `outline`, `ghost`, `destructive` variants and `sm`, `md`, `lg` sizes),
  `Input`, `Textarea`, `Table`, `DataTable`, `Progress`, `Separator`, `Alert`.
- **Review controls:** `Decision`, `Checklist`.
- **Radix UI primitives:** `Dialog`, `Popover`, `Tooltip`, `Select`,
  `Accordion`, `Switch`, `Slider`. `@/ui` exports lazy wrappers that load the
  Radix chunk on demand, and `@/ui/radix` (`@ryansaxe/pair-ui/radix`) exports
  all seven primitives directly.
- **Rich renderers:** `CodeView`, `Formula`, `Chart`, `Diagram`, `Plot`.
- **Bridge hooks:** `useArtifactData` (pass `{ live: true }` to subscribe to
  `pair:hub-event` data updates and refetch `data.json` after data-only
  `update_artifact({ id, data })` calls), `useFeedbackState`, `useInputMeta`,
  `usePageTheme`, `annotateElement`.
- **Styling:** every component forwards `className` and `style`, and kit rules
  live inside `@layer components` so Tailwind v4 utility classes override them
  without `!important`.
- **Vendor assets (`@ryansaxe/pair-ui/vendor`):** reads pre-bundled offline ESM
  files from `packages/ui/dist/vendor/` built by `npm run build`.
