/**
 * Public entrypoint for @/ui and @pair-mcp/sdk inside TSX artifacts.
 */
export {
  CodeView,
  type CodeViewMode,
  type CodeViewProps,
} from "./components/CodeView.tsx";
export {
  DataTable,
  Table,
  type CellScalar,
  type DataTableColumn,
  type DataTableProps,
  type TableProps,
} from "./components/DataTable.tsx";
export {
  Button,
  Input,
  Progress,
  Separator,
  Textarea,
  type ButtonProps,
  type ButtonSize,
  type ButtonVariant,
  type InputProps,
  type ProgressProps,
  type ProgressTone,
  type SeparatorProps,
  type TextareaProps,
} from "./components/FormControls.tsx";
export {
  Formula,
  type FormulaPart,
  type FormulaProps,
  type FormulaTone,
} from "./components/Formula.tsx";
export {
  Alert,
  Badge,
  Callout,
  Card,
  Metric,
  MetricGrid,
  Page,
  Section,
  Tabs,
  type AlertProps,
  type AlertTone,
  type BadgeProps,
  type CalloutProps,
  type CardProps,
  type MetricGridProps,
  type MetricProps,
  type PageProps,
  type SectionProps,
  type TabSpec,
  type TabsProps,
} from "./components/Primitives.tsx";
export {
  Accordion,
  Dialog,
  Popover,
  Select,
  Slider,
  Switch,
  Tooltip,
} from "./components/RadixLazy.tsx";
export type {
  AccordionItemSpec,
  AccordionProps,
  SelectOption,
  SelectProps,
  SliderProps,
  SwitchProps,
} from "./components/RadixControls.tsx";
export type {
  DialogProps,
  PopoverProps,
  TooltipProps,
} from "./components/RadixOverlays.tsx";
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
  type FeedbackInputKind,
  type FeedbackInputMeta,
  type PersistedInputEnvelope,
  type UseFeedbackStateOptions,
} from "./hooks/useArtifactBridge.ts";
export type { InputDescriptor } from "@ryansaxe/pair-protocol/overlay-types";
