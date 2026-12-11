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
  formatElapsedSeconds,
  renderAgreedCard,
  renderLiveProgressCard,
  renderProposalCard,
  renderWorkCard,
} from "./cards/pair-cards.ts";
export type {
  AgreedCardInput,
  LiveProgressCardInput,
  LiveProgressRow,
  ProposalCardInput,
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
export type { ShellClientBootstrap } from "./shell-client.ts";
export { renderPairShellPage, renderPairViewFragment } from "./shell.ts";
export type {
  PairViewFragment,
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
