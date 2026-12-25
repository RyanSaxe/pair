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
  PairSessionSummary,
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
  renderPairRoundExportHtml,
} from "./shell-export.ts";
export type { RenderPairRoundExportOptions } from "./shell-export.ts";

export {
  PlanBundleSchema,
  PlanPageSnapshotSchema,
  SendIntentSchema,
  SessionPhaseSchema,
  StoredPairPagePointerSchema,
  StoredPairPluginStateSchema,
  StoredPairRoundSchema,
  getPhaseSendIntents,
  stripPageToPointer,
  stripSessionToPluginState,
} from "./session-types.ts";
export type {
  PhaseSendIntentOption,
  PlanBundle,
  PlanPageSnapshot,
  SendIntent,
  SessionPhase,
  StoredPairPagePointer,
  StoredPairPluginState,
  StoredPairRound,
} from "./session-types.ts";
export {
  assertSafeSessionId,
  createInitialPairState,
  findFallbackRoundForPage,
  findLatestRound,
  findLatestRoundWithPage,
  transitionPairState,
} from "./round-state.ts";
export type {
  PairStateEvent,
  PairStateTransitionResult,
  PairSyncScope,
} from "./round-state.ts";

export { ReviewerProposalError } from "./proposal-helpers.ts";
export {
  PlanSnapshotError,
  buildOfflineHandoffPrompt,
  buildPlanHandoffPrompt,
  countOpenDecisions,
  countRoundOpenDecisions,
  renderAgreedStaticHtml,
} from "./session-helpers.ts";
export type { PlanBundleResult } from "./session-helpers.ts";
export { PairSessionStore } from "./session-store.ts";
export type {
  GetSessionOptions,
  PairSessionStoreOptions,
} from "./session-store.ts";
export { WORK_TABS, countProposedWorkItems } from "./shell-work.ts";
export type { WorkTabDefinition, WorkTabId } from "./shell-work.ts";

export type {
  RoundProgressSummary,
  ShellClientBootstrap,
} from "./shared/work-copy.ts";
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

export { runPairCli } from "./cli.ts";
export type { PairCliIo } from "./cli.ts";
