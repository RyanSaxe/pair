/**
 * @ryansaxe/pair: pair 1.0 Quiet Left Rail shell, Rounds/Agreed/Work/Plan workflow, and OS terminal CLI.
 */
export const PACKAGE_NAME = "@ryansaxe/pair";

export {
  CreateAgreedInputSchema,
  CreateProposalInputSchema,
  CreateRoundInputSchema,
  CreateSessionInputSchema,
  CreateWorkItemInputSchema,
  PairAgreedItemSchema,
  PairAgreedSchema,
  PairAgreedTaskSchema,
  PairPageProgressLogEntrySchema,
  PairPageSchema,
  PairPageStatusSchema,
  PairProgressEntrySchema,
  PairProposalActionSchema,
  PairProposalImageSchema,
  PairProposalOriginSchema,
  PairProposalRecommendSchema,
  PairProposalSchema,
  PairProposalStateSchema,
  PairRoundSchema,
  PairSessionNotificationSchema,
  PairSessionSchema,
  PairWorkStepSchema,
  PairWorkStepStatusSchema,
  ProposalActionInputSchema,
  UpdatePhaseInputSchema,
  UpsertPageInputSchema,
  WorkItemPlaceSchema,
} from "./session-types.ts";
export type {
  CreateAgreedInput,
  CreateProposalInput,
  CreateRoundInput,
  CreateSessionInput,
  CreateWorkItemInput,
  PairAgreed,
  PairAgreedItem,
  PairAgreedTask,
  PairPage,
  PairPageProgressLogEntry,
  PairPageStatus,
  PairProgressEntry,
  PairProposal,
  PairProposalAction,
  PairProposalImage,
  PairProposalOrigin,
  PairProposalRecommend,
  PairProposalState,
  PairRound,
  PairSession,
  PairSessionNotification,
  PairWorkStep,
  PairWorkStepStatus,
  ProposalActionInput,
  UpdatePhaseInput,
  UpsertPageInput,
  WorkItemPlace,
} from "./session-types.ts";

export {
  PAIR_CARDS_CSS,
  formatDurationMs,
  formatRelativeAge,
  renderAgreedCard,
  renderProposalCard,
  renderRoundProgressCard,
  renderRoundTimingSummary,
} from "./cards/pair-cards.ts";
export type {
  AgreedCardInput,
  ProposalCardInput,
  RoundProgressCardInput,
  RoundProgressItem,
  RoundTimingPageItem,
  RoundTimingSummaryInput,
} from "./cards/pair-cards.ts";

export {
  buildPairImportMapTag,
  buildTsxCompileErrorMarkup,
  buildTsxMountMarkup,
} from "./tsx-mount.ts";

export {
  StoredPairPagePointerSchema,
  StoredPairPluginStateSchema,
  StoredPairRoundSchema,
  createInitialPairState,
  findFallbackRoundForPage,
  findLatestRound,
  findLatestRoundWithPage,
  stripPageToPointer,
  stripSessionToPluginState,
  transitionPairState,
} from "./round-state.ts";
export type {
  PairStateEvent,
  PairStateTransitionResult,
  PairSyncScope,
  StoredPairPagePointer,
  StoredPairPluginState,
  StoredPairRound,
} from "./round-state.ts";

export {
  PairSessionStore,
  PlanSnapshotError,
  ReviewerProposalError,
  assertSafeSessionId,
  buildOfflineHandoffPrompt,
  buildPlanHandoffPrompt,
  countOpenDecisions,
  countRoundOpenDecisions,
  renderAgreedStaticHtml,
} from "./session-store.ts";
export {
  WORK_TABS,
  countProposedWorkItems,
  partitionProposalsByTab,
  resolveDefaultWorkTab,
  resolveProposalWorkTab,
} from "./work-tabs.ts";
export type { WorkTabDefinition, WorkTabId } from "./work-tabs.ts";
export type {
  PairSessionStoreOptions,
  PlanBundleResult,
} from "./session-store.ts";

export type {
  RoundProgressSummary,
  ShellClientBootstrap,
} from "./shared/work-copy.ts";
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

export { createPairAppPlugin, createPairPlugin, default } from "./plugin.ts";
export type {
  CreatePairPluginOptions,
  PairMutationEvent,
  PairMutationKind,
  PairPluginHandle,
} from "./plugin.ts";

export { buildPairAfterToolGuidance } from "./plugin-guidance.ts";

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

export { runPairCli } from "./cli.ts";
export type { PairCliIo } from "./cli.ts";
