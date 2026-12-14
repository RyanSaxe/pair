/**
 * @ryansaxe/pair: pair 1.0 Quiet Left Rail shell, Rounds/Agreed/Work/Plan workflow, and OS terminal CLI.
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
  UpdatePhaseInputSchema,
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
  UpdatePhaseInput,
  UpdateProgressInput,
  UpsertPageInput,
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
