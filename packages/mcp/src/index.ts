/**
 * @ryansaxe/pair-mcp: Standalone MCP server and SEP-2640 skills for interactive artifacts.
 */
export const PACKAGE_NAME = "@ryansaxe/pair-mcp";

export {
  AskUserContextSchema,
  AskUserToolInputSchema,
  AskUserToolShape,
  AttachUrlToolInputSchema,
  AttachUrlToolShape,
  CreateArtifactToolInputSchema,
  CreateArtifactToolShape,
  ListArtifactsToolInputSchema,
  ListArtifactsToolShape,
  ListCollectionsToolInputSchema,
  ListCollectionsToolShape,
  ReadArtifactToolInputSchema,
  ReadArtifactToolShape,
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
  SetStatusToolInputSchema,
  SetStatusToolShape,
  UpdateArtifactToolInputSchema,
  UpdateArtifactToolShape,
  createToolHandlers,
} from "./tools.ts";
export type {
  AskUserResult,
  AskUserToolInput,
  AttachUrlResult,
  AttachUrlToolInput,
  CreateArtifactResult,
  CreateArtifactToolInput,
  CreateToolHandlersOptions,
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
  ReadArtifactResult,
  ReadArtifactToolInput,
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
  SetStatusResult,
  SetStatusToolInput,
  UpdateArtifactResult,
  UpdateArtifactToolInput,
} from "./tools.ts";

export {
  PAIR_MCP_INSTRUCTIONS,
  SKILL_COMPONENTS_URI,
  SKILL_MAIN_URI,
  createPairMcpServer,
} from "./server.ts";
export type {
  CreatePairMcpServerOptions,
  PairMcpExtension,
  PairMcpExtensionContext,
} from "./server.ts";

export { formatPairMcpHelp, shouldPrintHelp, startPairMcpCli } from "./cli.ts";
export type { StartPairMcpCliOptions, StartedPairMcpCli } from "./cli.ts";
