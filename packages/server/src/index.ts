export {
  DEFAULT_HUB_HOST,
  DEFAULT_HUB_PORT,
  ServerConfigPatchSchema,
  ServerConfigSchema,
  ThemePatchSchema,
  WakeConfigSchema,
  WakePatchSchema,
  WakeProviderCommandSchema,
  loadConfig,
  resolveConfigDir,
  resolveHubHost,
  resolveHubPort,
  resolveStateDir,
  saveConfig,
} from "./config.ts";
export type {
  ResolvedHubHost,
  ServerConfig,
  ServerConfigPatch,
  WakeConfig,
} from "./config.ts";

export {
  AddRevisionInputSchema,
  AddThreadMessageInputSchema,
  AgreeThreadInputSchema,
  CreateArtifactInputSchema,
  CreateCollectionInputSchema,
  CreateFeedbackInputSchema,
  CreateThreadInputSchema,
  LeaseHeartbeatInputSchema,
  PairStore,
  ReplyFeedbackInputSchema,
  UpdateArtifactInputSchema,
  UpdateCollectionInputSchema,
  extractIndexableText,
} from "./storage.ts";
export type {
  AddRevisionInput,
  AddThreadMessageInput,
  AgreeThreadInput,
  CreateArtifactInput,
  CreateCollectionInput,
  CreateFeedbackInput,
  CreateThreadInput,
  FeedbackReplyMeta,
  LeaseHeartbeatInput,
  LeaseResult,
  ReplyFeedbackInput,
  RevisionReadResult,
  UpdateArtifactInput,
  UpdateCollectionInput,
} from "./storage.ts";

export { PairIndexDb } from "./index-db.ts";
export type {
  CurationTier,
  NotificationListOptions,
  NotificationListResult,
  RebuildIndexInput,
  RebuildSource,
} from "./index-db.ts";

export {
  DEFAULT_MAX_UPLOAD_BYTES,
  PayloadTooLargeError,
  handleBinaryUpload,
  sanitizeFilename,
} from "./uploads.ts";
export type { BinaryUploadOptions } from "./uploads.ts";

export {
  checkUpstreamReachable,
  injectOverlayBeforeBodyClose,
  isLoopbackUrl,
  proxyToUpstream,
} from "./proxy.ts";
export type { ProxyUpstreamOptions } from "./proxy.ts";

export { SseBroker } from "./sse.ts";
export type {
  SseBrokerOptions,
  SseEventListener,
  SseEventName,
} from "./sse.ts";

export { PluginHost } from "./plugins.ts";
export type {
  ExtendedPluginContext,
  PluginRoute,
  PluginRouteContext,
} from "./plugins.ts";

export {
  DEFAULT_OVERLAY_SCRIPT_URL,
  buildOverlayInjectionHtml,
  formatOverlayScriptTag,
} from "./http-utils.ts";

export {
  formatOverlayThemeCss,
  formatPageThemeCss,
  renderArtifactHtml,
  renderEmptyRootHtml,
  renderInboxPageForTarget,
  renderInboxRootHtml,
} from "./html.ts";
export type { RenderArtifactHtmlOptions } from "./html.ts";

export {
  TsxCompiler,
  UI_VALUE_EXPORTS,
  VENDOR_IMPORT_ENTRIES,
  compileTsxArtifact,
} from "./compiler/tsx.ts";
export type {
  CompileTsxArtifactOptions,
  CompiledTsxModule,
  TsxCompilerOptions,
} from "./compiler/tsx.ts";

export {
  HighlightBatchRequestSchema,
  HighlightDiffRequestSchema,
  HighlightRequestSchema,
  ShikiHighlightService,
} from "./compiler/highlight.ts";
export type {
  HighlightDiffRequest,
  HighlightDiffResult,
  HighlightRequest,
  HighlightResult,
  HighlightToken,
} from "./compiler/highlight.ts";

export { normalizeReplyTheme } from "./compiler/reply-render.ts";
export type { ReplyTheme } from "./compiler/reply-render.ts";

export {
  LiveRunSchema,
  LiveRunStateSchema,
  LiveRunStepSchema,
  StatusLineSchema,
  TargetStatusUpdateInputSchema,
  buildArtifactIndexEntries,
  buildArtifactSnapshot,
  buildFeedbackState,
  buildSnapshotSummaries,
  updateTargetStatus,
} from "./overlay-store.ts";
export type {
  LiveRunState,
  TargetStatusUpdateInput,
  TargetStatusUpdateResult,
} from "./overlay-store.ts";

export {
  buildThreadSearchDocument,
  enrichThread,
  listEnrichedThreads,
  resolveThreadMeta,
  shouldIndexThread,
  toSafeNamespace,
} from "./thread-meta.ts";
export type {
  EnrichedThread,
  ResolvedThreadMeta,
  ThreadLookupStore,
} from "./thread-meta.ts";

export { createPairServer } from "./server.ts";
export type { PairServerHandle, PairServerOptions } from "./server.ts";

export const PACKAGE_NAME = "@ryansaxe/pair-server";
