/**
 * @pair/ui: Opt-in React component library for interactive artifacts.
 */
export const PACKAGE_NAME = "@pair/ui";

export { UI_BASE_CSS, buildUiThemeCss } from "./theme.ts";
export {
  AgreedCard,
  ComparisonCard,
  DecisionCard,
  LiveProgressCard,
  Page,
  ProposalCard,
  QuestionCard,
  ScopeChecklistCard,
  WorkCard,
  formatElapsedSeconds,
} from "./components/Cards.ts";
export type {
  AgreedCardProps,
  AgreedItem,
  AgreedTask,
  ComparisonCardProps,
  ComparisonColumn,
  ComparisonRow,
  DecisionCardProps,
  DecisionOption,
  LiveProgressCardProps,
  LiveProgressRow,
  LiveProgressStatus,
  PageProps,
  ProposalCardProps,
  ProposalState,
  QuestionCardProps,
  ScopeChecklistCardProps,
  ScopeChecklistItem,
  WorkCardProps,
  WorkStep,
  WorkStepStatus,
} from "./components/Cards.ts";
export { Formula, renderFormulaToMathMl } from "./components/Formula.ts";
export type { FormulaProps } from "./components/Formula.ts";
export {
  CodeView,
  computeUnifiedDiff,
  highlightCodeHtml,
} from "./components/CodeView.ts";
export type {
  CodeViewProps,
  DiffLine,
  DiffLineKind,
  HighlightCodeOptions,
} from "./components/CodeView.ts";
export { renderUiHtml } from "./render.ts";
export type { RenderUiHtmlOptions } from "./render.ts";
