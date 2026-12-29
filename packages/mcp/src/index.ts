/**
 * @ryansaxe/pair-mcp: Standalone MCP server and component references for browser visuals and interactive artifacts.
 */
export const PACKAGE_NAME = "@ryansaxe/pair-mcp";

export { createToolHandlers } from "./artifact-tools.ts";
export {
  AskUserContextSchema,
  AskUserToolInputSchema,
  AttachUrlToolInputSchema,
  CollectionPageInputSchema,
  CreateArtifactToolInputSchema,
  CreateCollectionToolInputSchema,
  ListArtifactsToolInputSchema,
  ListCollectionsToolInputSchema,
  ReadArtifactToolInputSchema,
  ReadFeedbackToolInputSchema,
  ReadThreadToolInputSchema,
  ReplyFeedbackToolInputSchema,
  ReplyThreadToolInputSchema,
  SearchAllToolInputSchema,
  SetStatusToolInputSchema,
  UpdateArtifactToolInputSchema,
  UpdateCollectionToolInputSchema,
} from "./tool-schemas.ts";
export type {
  AskUserResult,
  AskUserToolInput,
  AttachUrlResult,
  AttachUrlToolInput,
  CollectionPageInput,
  CreateArtifactResult,
  CreateArtifactToolInput,
  CreateCollectionResult,
  CreateCollectionToolInput,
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
  UpdateCollectionResult,
  UpdateCollectionToolInput,
} from "./tool-schemas.ts";

export {
  COMPONENTS_RESOURCE_URI,
  PAIR_MCP_INSTRUCTIONS,
  createPairMcpServer,
} from "./server.ts";
export type { CreatePairMcpServerOptions } from "./server.ts";

export {
  formatPairMcpHelp,
  runPairMcpCli,
  shouldPrintHelp,
  startPairMcpCli,
} from "./cli.ts";
export type {
  PairMcpCliIo,
  StartPairMcpCliOptions,
  StartedPairMcpCli,
} from "./cli.ts";
