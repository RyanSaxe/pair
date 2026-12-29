/**
 * @ryansaxe/pair: pair 1.0 Quiet Left Rail shell, Rounds/Agreed/Work/Plan workflow, and OS terminal CLI.
 */
export const PACKAGE_NAME = "@ryansaxe/pair";

export {
  PairSessionSchema,
  PlanBundleSchema,
  getPhaseSendIntents,
} from "./session-types.ts";
export type {
  PairPage,
  PairProposal,
  PairRound,
  PairSession,
  PairSessionSummary,
  PlanBundle,
  SessionPhase,
} from "./session-types.ts";

export { createInitialPairState, transitionPairState } from "./round-state.ts";
export type {
  PairStateEvent,
  PairStateTransitionResult,
  PairSyncScope,
} from "./round-state.ts";

export { ReviewerProposalError } from "./proposal-rules.ts";
export {
  PlanSnapshotError,
  countOpenDecisions,
  countRoundOpenDecisions,
} from "./session-rules.ts";
export type { PlanBundleResult } from "./session-rules.ts";

export { PairSessionStore } from "./session-store.ts";
export type {
  GetSessionOptions,
  PairSessionStoreOptions,
} from "./session-store.ts";

export { renderPairRoundExportHtml } from "./shell-export.ts";
export type { RenderPairRoundExportOptions } from "./shell-export.ts";

export { renderPairShellPage, renderPairViewFragment } from "./shell.ts";
export type {
  PairViewFragment,
  RenderPairShellOptions,
  RenderPairViewFragmentOptions,
  ShellView,
} from "./shell.ts";

export { WORK_TABS, countProposedWorkItems } from "./shell-work.ts";
export type { WorkTabDefinition, WorkTabId } from "./shell-work.ts";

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
