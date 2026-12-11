/**
 * @ryansaxe/pair: pair 1.0 Quiet Left Rail shell, Rounds/Agreed/Work/Plan workflow, and CLI.
 */
export const PACKAGE_NAME = "@ryansaxe/pair";

export {
  CreateAgreedInputSchema,
  CreateProposalInputSchema,
  CreateRoundInputSchema,
  CreateSessionInputSchema,
  PairAgreedItemSchema,
  PairAgreedSchema,
  PairAgreedTaskSchema,
  PairPageProgressLogEntrySchema,
  PairPageSchema,
  PairPageStatusSchema,
  PairProgressEntrySchema,
  PairProposalActionSchema,
  PairProposalRecommendSchema,
  PairProposalSchema,
  PairProposalStateSchema,
  PairRoundSchema,
  PairSessionNotificationSchema,
  PairSessionSchema,
  PairWorkStepSchema,
  PairWorkStepStatusSchema,
  ProposalActionInputSchema,
  UpdateProgressInputSchema,
  UpsertPageInputSchema,
} from "./session-types.ts";
export type {
  CreateAgreedInput,
  CreateProposalInput,
  CreateRoundInput,
  CreateSessionInput,
  PairAgreed,
  PairAgreedItem,
  PairAgreedTask,
  PairPage,
  PairPageProgressLogEntry,
  PairPageStatus,
  PairProgressEntry,
  PairProposal,
  PairProposalAction,
  PairProposalRecommend,
  PairProposalState,
  PairRound,
  PairSession,
  PairSessionNotification,
  PairWorkStep,
  PairWorkStepStatus,
  ProposalActionInput,
  UpdateProgressInput,
  UpsertPageInput,
} from "./session-types.ts";

export {
  PAIR_CARDS_CSS,
  formatDurationMs,
  formatElapsedSeconds,
  formatRelativeAge,
  renderAgreedCard,
  renderLiveProgressCard,
  renderProposalCard,
  renderRoundProgressCard,
  renderRoundTimingSummary,
  renderWorkCard,
} from "./cards/pair-cards.ts";
export type {
  AgreedCardInput,
  LiveProgressCardInput,
  LiveProgressRow,
  ProposalCardInput,
  RoundProgressCardInput,
  RoundProgressItem,
  RoundTimingPageItem,
  RoundTimingSummaryInput,
  WorkCardInput,
} from "./cards/pair-cards.ts";

export {
  PAIR_VENDOR_IMPORT_ENTRIES,
  PairTsxCompiler,
  buildPairImportMapTag,
  buildTsxCompileErrorMarkup,
  buildTsxMountMarkup,
} from "./tsx-page.ts";

export {
  PairSessionStore,
  PlanSnapshotError,
  assertSafeSessionId,
  buildOfflineHandoffPrompt,
  buildPlanHandoffPrompt,
  countOpenDecisions,
  countRoundOpenDecisions,
  renderAgreedStaticHtml,
} from "./session-store.ts";
export type {
  PairSessionStoreOptions,
  PlanBundleResult,
} from "./session-store.ts";

export { PAIR_SHELL_CSS, buildPairThemeCss } from "./shell-styles.ts";
export { buildShellClientScript } from "./shell-client.ts";
export type {
  RoundProgressSummary,
  ShellClientBootstrap,
} from "./shell-client.ts";
export {
  renderPairRoundExportHtml,
  renderPairShellPage,
  renderPairViewFragment,
} from "./shell.ts";
export type {
  PairViewFragment,
  RenderPairRoundExportOptions,
  RenderPairShellOptions,
  RenderPairViewFragmentOptions,
  ShellView,
} from "./shell.ts";

export { createPairPlugin } from "./plugin.ts";
export type {
  CreatePairPluginOptions,
  PairMutationEvent,
  PairMutationKind,
  PairPluginHandle,
} from "./plugin.ts";

export {
  PlanBundleSchema,
  PlanPageSnapshotSchema,
  SendIntentSchema,
  SessionPhaseSchema,
  getPhaseSendIntents,
} from "./workflow.ts";
export type {
  PhaseSendIntentOption,
  PlanBundle,
  PlanPageSnapshot,
  SendIntent,
  SessionPhase,
} from "./workflow.ts";

export {
  GetPlanToolInputSchema,
  GetPlanToolShape,
  ListPairSessionsToolInputSchema,
  ListPairSessionsToolShape,
  createPairMcpExtension,
} from "./mcp-extension.ts";
export type {
  CreatePairMcpExtensionOptions,
  GetPlanToolInput,
  ListPairSessionsToolInput,
  ListedPairSessionSummary,
} from "./mcp-extension.ts";

export { runPairCli } from "./cli.ts";
export type { PairCliIo } from "./cli.ts";
