/**
 * @pair/mcp: Standalone MCP server and SEP-2640 skills for interactive artifacts.
 */
export const PACKAGE_NAME = "@pair/mcp";

export {
  AttachUrlToolInputSchema,
  AttachUrlToolShape,
  CreateArtifactToolInputSchema,
  CreateArtifactToolShape,
  GetPlanToolInputSchema,
  GetPlanToolShape,
  ListArtifactsToolInputSchema,
  ListArtifactsToolShape,
  ListCollectionsToolInputSchema,
  ListCollectionsToolShape,
  ReadFeedbackToolInputSchema,
  ReadFeedbackToolShape,
  ReadThreadToolInputSchema,
  ReadThreadToolShape,
  ReplyFeedbackToolInputSchema,
  ReplyFeedbackToolShape,
  ReplyThreadToolInputSchema,
  ReplyThreadToolShape,
  SearchAllToolInputSchema,
  SearchAllToolShape,
  UpdateArtifactToolInputSchema,
  UpdateArtifactToolShape,
  buildPlanHandoffPrompt,
  createToolHandlers,
} from "./tools.ts";
export type {
  AttachUrlResult,
  AttachUrlToolInput,
  CreateArtifactResult,
  CreateArtifactToolInput,
  CreateToolHandlersOptions,
  GetPlanResult,
  GetPlanToolInput,
  ListArtifactsResult,
  ListArtifactsToolInput,
  ListCollectionsResult,
  ListCollectionsToolInput,
  ListedArtifactSummary,
  ListedCollectionSummary,
  McpContentBlock,
  McpImageContent,
  McpTextContent,
  PairToolHandlers,
  PlanBundleProvider,
  ReadFeedbackResult,
  ReadFeedbackToolInput,
  ReadThreadResult,
  ReadThreadToolInput,
  ReplyFeedbackResult,
  ReplyFeedbackToolInput,
  ReplyThreadResult,
  ReplyThreadToolInput,
  ResolvedAttachmentInfo,
  ResolvedFeedbackBatch,
  ResolvedFeedbackItem,
  SearchAllResult,
  SearchAllToolInput,
  UpdateArtifactResult,
  UpdateArtifactToolInput,
} from "./tools.ts";

export {
  SKILL_COMPONENTS_URI,
  SKILL_MAIN_URI,
  createPairMcpServer,
} from "./server.ts";
export type { CreatePairMcpServerOptions } from "./server.ts";

export { formatPairMcpHelp, shouldPrintHelp, startPairMcpCli } from "./cli.ts";
export type { StartPairMcpCliOptions, StartedPairMcpCli } from "./cli.ts";
