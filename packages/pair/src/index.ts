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
  buildPairImportMapTag,
  buildTsxCompileErrorMarkup,
  buildTsxMountMarkup,
} from "./tsx-mount.ts";

export {
  StoredPairPagePointerSchema,
  StoredPairPluginStateSchema,
  StoredPairRoundSchema,
  stripPageToPointer,
  stripSessionToPluginState,
} from "./plugin-state.ts";
export type {
  StoredPairPagePointer,
  StoredPairPluginState,
  StoredPairRound,
} from "./plugin-state.ts";
export {
  findFallbackRoundForPage,
  findLatestRound,
  findLatestRoundWithPage,
  transitionPairState,
} from "./round-state.ts";
export { createInitialPairState } from "./round-transitions.ts";
export { assertSafeSessionId } from "./state-events.ts";
export type {
  PairStateEvent,
  PairStateTransitionResult,
  PairSyncScope,
} from "./state-events.ts";

export { ReviewerProposalError } from "./proposal-helpers.ts";
export {
  buildOfflineHandoffPrompt,
  countOpenDecisions,
  countRoundOpenDecisions,
} from "./session-helpers.ts";
export {
  PlanSnapshotError,
  buildPlanHandoffPrompt,
  renderAgreedStaticHtml,
} from "./plan-bundle.ts";
export type { PlanBundleResult } from "./plan-bundle.ts";
export { PairSessionStore } from "./session-store.ts";
export type { PairSessionStoreOptions } from "./session-store.ts";
export { WORK_TABS, countProposedWorkItems } from "./work-tabs.ts";
export type { WorkTabDefinition, WorkTabId } from "./work-tabs.ts";

export type {
  RoundProgressSummary,
  ShellClientBootstrap,
} from "./shared/work-copy.ts";
export { renderPairRoundExportHtml } from "./shell-export.ts";
export type { RenderPairRoundExportOptions } from "./shell-export.ts";
export { renderPairShellPage, renderPairViewFragment } from "./shell.ts";
export type {
  PairViewFragment,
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
