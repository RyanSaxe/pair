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
  compactThreadMediaForMcp,
  enhanceServedReplyHtml,
  externalizeInlineReplyMedia,
} from "./reply-media.ts";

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

export {
  PluginHost,
  assertPluginCompatibility,
  computeHubFingerprint,
  loadConfiguredPlugins,
  loadPluginFromSpecifier,
} from "./plugins.ts";
export type {
  ExtendedPluginContext,
  LoadConfiguredPluginsOptions,
  LoadedPluginEntry,
  PairPluginFactory,
  PairPluginFactoryContext,
  PluginDescriptor,
  PluginRoute,
  PluginRouteContext,
  PluginServerContext,
} from "./plugins.ts";

export { writeJsonAtomic } from "./fs-utils.ts";

export {
  getHubPackageVersion,
  readPackageVersion,
  resolveEffectiveBuildHash,
} from "./routes-lifecycle.ts";
export type { ResolveBuildHashOptions } from "./routes-lifecycle.ts";

export {
  DEFAULT_OVERLAY_SCRIPT_URL,
  HttpError,
  SUBRESOURCE_RETRY_JS,
  buildOverlayInjectionHtml,
  escapeHtml,
  escapeJsonForScript,
  formatHostForUrl,
  formatOverlayScriptTag,
  isPreviewOrAutomationRequest,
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

export { compileTailwindCss } from "./compiler/tailwind.ts";

export {
  RADIX_VALUE_EXPORTS,
  TsxCompiler,
  UI_VALUE_EXPORTS,
  VENDOR_IMPORT_ENTRIES,
  collectTsxAuthoringWarnings,
} from "./compiler/tsx.ts";
export type { CompiledTsxModule, TsxCompilerOptions } from "./compiler/tsx.ts";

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

export {
  notifyThreadCreated,
  notifyThreadReplied,
  notifyThreadResolved,
} from "./plugin-thread-hooks.ts";
export type { ThreadHookContext } from "./plugin-thread-hooks.ts";

export { buildArtifactRevisionEntries } from "./routes-artifact-views.ts";
export {
  buildArtifactIndexEntries,
  buildCollectionBackingIndex,
  isCollectionBackingArtifact,
  isInactiveCollectionBackingArtifact,
} from "./overlay-index.ts";
export type { CollectionBackingIndex } from "./overlay-index.ts";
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
  broadcastTargetStatus,
  formatThreadRunId,
  persistTargetStatus,
  readTargetLiveStatus,
  resolveThreadRunLabel,
  updateTargetStatus,
} from "./live-status.ts";
export {
  archiveTargetWithCascade,
  buildArchivePatch,
  deriveTargetLiveness,
  findAttachedChildIds,
  hasTargetActiveReviewerState,
  syncCollectionBackingArtifactsArchived,
} from "./archive-targets.ts";
export type {
  ArchiveCascadeResult,
  ArchiveTargetHub,
} from "./archive-targets.ts";
export {
  createTargetNotification,
  formatRunGroupKey,
  syncStoppedRunNotifications,
} from "./stopped-run-notifications.ts";
export type {
  CreateTargetNotificationOptions,
  TargetNotificationHub,
} from "./stopped-run-notifications.ts";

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

export { createPairServer } from "./server.ts";
export type {
  CreatePairServerOptions,
  PairServerHandle,
  PairServerOptions,
} from "./server.ts";
export { computeArtifactLiveness } from "./routes-system.ts";
export type {
  HubRpcHandler,
  HubRpcRequest,
  HubRpcResponse,
} from "./routes-system.ts";

export const PACKAGE_NAME = "@ryansaxe/pair-server";
