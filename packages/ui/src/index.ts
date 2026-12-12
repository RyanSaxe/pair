/**
 * Public entrypoint for @/ui and @pair-mcp/sdk inside TSX artifacts.
 */
export { CodeView, type CodeViewProps } from "./components/CodeView.tsx";
export {
  Formula,
  type FormulaPart,
  type FormulaProps,
  type FormulaTone,
} from "./components/Formula.tsx";
export {
  Badge,
  Button,
  Callout,
  Card,
  Metric,
  MetricGrid,
  Page,
  Section,
  Tabs,
  type TabSpec,
} from "./components/Primitives.tsx";
export {
  Checklist,
  Decision,
  Sources,
  Steps,
  type ChecklistItem,
  type ChecklistProps,
  type DecisionOption,
  type DecisionProps,
  type SourceItem,
  type SourcesProps,
  type StepItem,
  type StepsProps,
} from "./components/ReviewBlocks.tsx";
export {
  Chart,
  Diagram,
  Plot,
  type ChartProps,
  type DiagramProps,
  type PlotProps,
} from "./components/Visuals.tsx";
export {
  annotateElement,
  useArtifactData,
  useFeedbackState,
  useInputMeta,
  usePageTheme,
} from "./hooks/useArtifactBridge.ts";
export type { InputDescriptor } from "@ryansaxe/pair-protocol/overlay-types";
