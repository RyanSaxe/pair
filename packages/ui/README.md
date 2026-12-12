# @ryansaxe/pair-ui

Opt-in React TSX component library and offline vendor bundle exposed to compiled
pair artifacts and session pages as `"@/ui"`.

## Exports

- **Layout:** `Page`, `Section`, `Card`, `Badge`, `Button`, `Callout`, `Metric`,
  `MetricGrid`, `Tabs`, `Sources`, `Steps`.
- **Review controls:** `Decision`, `Checklist`.
- **Rich renderers:** `CodeView`, `Formula`, `Chart`, `Diagram`, `Plot`.
- **Bridge hooks:** `useArtifactData`, `useFeedbackState`, `useInputMeta`,
  `usePageTheme`, `annotateElement`.
- **Vendor assets (`@ryansaxe/pair-ui/vendor`):** reads pre-bundled offline ESM
  files from `packages/ui/dist/vendor/` built by `npm run build`.
