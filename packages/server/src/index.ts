export {
  DEFAULT_HUB_HOST,
  DEFAULT_HUB_PORT,
  McpSettingsSchema,
  ServerConfigPatchSchema,
  ServerConfigSchema,
  ThemePatchSchema,
  WakeConfigSchema,
  WakePatchSchema,
  WakeProviderCommandSchema,
  addPluginToSettings,
  loadConfig,
  loadMcpSettings,
  removePluginFromSettings,
  resolveConfigDir,
  resolveHubHost,
  resolveHubPort,
  resolveMcpSettingsPath,
  resolveStateDir,
  saveConfig,
  saveMcpSettings,
} from "./config.ts";
export type {
  McpSettings,
  McpSettingsPathOptions,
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

export { PluginHost, computeHubFingerprint } from "./plugins.ts";
export type {
  ExtendedPluginContext,
  PluginDescriptor,
  PluginRoute,
  PluginRouteContext,
  PluginServerContext,
} from "./plugins.ts";

export {
  loadConfiguredPlugins,
  loadPluginFromSpecifier,
} from "./plugin-loader.ts";
export type {
  LoadConfiguredPluginsOptions,
  LoadedPluginEntry,
  PairPluginFactory,
  PairPluginFactoryContext,
} from "./plugin-loader.ts";

export { writeJsonAtomic } from "./fs-utils.ts";

export {
  getHubPackageVersion,
  readPackageVersion,
} from "./routes-lifecycle.ts";

export {
  DEFAULT_OVERLAY_SCRIPT_URL,
  HttpError,
  SUBRESOURCE_RETRY_JS,
  buildOverlayInjectionHtml,
  escapeHtml,
  escapeJsonForScript,
  formatHostForUrl,
  formatOverlayScriptTag,
  readJsonBody,
  sendError,
  sendHtml,
  sendJson,
} from "./http-utils.ts";

export {
  formatOverlayThemeCss,
  formatPageThemeCss,
  formatZeroSpecificityThemeCss,
  renderArtifactHtml,
  renderEmptyRootHtml,
  renderInboxPageForTarget,
  renderInboxRootHtml,
  resolveHtmlThemeAttrs,
  validateHtmlContent,
} from "./html.ts";
export type { RenderArtifactHtmlOptions } from "./html.ts";

export {
  compileTailwindCss,
  extractTailwindCandidates,
} from "./compiler/tailwind.ts";

export {
  RADIX_VALUE_EXPORTS,
  TsxCompiler,
  UI_VALUE_EXPORTS,
  VENDOR_IMPORT_ENTRIES,
  collectTsxAuthoringWarnings,
  compileTsxArtifact,
} from "./compiler/tsx.ts";
export type {
  CompileTsxArtifactOptions,
  CompiledTsxModule,
  TsxCompilerOptions,
} from "./compiler/tsx.ts";

export {
  HighlightBatchRequestSchema,
  HighlightRequestSchema,
  ShikiHighlightService,
} from "./compiler/highlight.ts";
export type {
  HighlightRequest,
  HighlightResult,
  HighlightToken,
} from "./compiler/highlight.ts";

export { normalizeReplyTheme } from "./compiler/reply-render.ts";
export type { ReplyTheme } from "./compiler/reply-render.ts";

export { buildArtifactRevisionEntries } from "./routes-artifact-views.ts";
export { buildArtifactIndexEntries } from "./overlay-index.ts";
export { buildSnapshotSummaries } from "./overlay-actions.ts";
export type { SnapshotQueryOptions } from "./overlay-actions.ts";
export {
  LiveRunSchema,
  LiveRunStateSchema,
  LiveRunStepSchema,
  StatusLineSchema,
  TargetStatusUpdateInputSchema,
} from "@ryansaxe/pair-protocol";
export type {
  LiveRunState,
  TargetStatusUpdateInput,
  TargetStatusUpdateResult,
} from "@ryansaxe/pair-protocol";
export {
  buildArtifactSnapshot,
  buildFeedbackState,
  readOverlaySidecar,
} from "./target-state.ts";
export {
  formatThreadRunId,
  pruneCompletedRuns,
  readTargetLiveStatus,
  resolveThreadRunLabel,
  updateTargetStatus,
} from "./live-status.ts";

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

export {
  resolveTargetWakeLease,
  wakeResultToDeliveryReceipt,
  wakeTargetWithMessage,
} from "./thread-wake.ts";
export type { TargetWakeContext } from "./thread-wake.ts";

export {
  computeDiskBuildHash,
  computeRuntimeBuildHash,
  resolveEffectiveBuildHash,
} from "./build-fingerprint.ts";
export type { ResolveBuildHashOptions } from "./build-fingerprint.ts";

export { createPairServer } from "./server.ts";
export type {
  CreatePairServerOptions,
  PairServerHandle,
  PairServerOptions,
} from "./server.ts";
export {
  computeArtifactLiveness,
  createTargetNotification,
} from "./routes-system.ts";
export type {
  HubRpcHandler,
  HubRpcRequest,
  HubRpcResponse,
  TargetNotificationHub,
} from "./routes-system.ts";

export const PACKAGE_NAME = "@ryansaxe/pair-server";
