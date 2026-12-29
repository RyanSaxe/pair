export {
  addPluginToSettings,
  loadConfig,
  loadMcpSettings,
  loadUserThemeCss,
  removePluginFromSettings,
  resolveConfigDir,
  resolveHubHost,
  resolveHubPort,
  resolveMcpSettingsPath,
  resolveStateDir,
  saveConfig,
  saveMcpSettings,
} from "./config.ts";
export type { ServerConfig } from "./config.ts";

export {
  CreateFeedbackInputSchema,
  PairStore,
  extractIndexableText,
} from "./storage.ts";
export type { RevisionReadResult } from "./storage.ts";

export { PairIndexDb } from "./index-db.ts";
export {
  compactThreadMediaForMcp,
  externalizeInlineReplyMedia,
} from "./reply-media.ts";
export { checkUpstreamReachable, isLoopbackUrl } from "./proxy.ts";
export { SseBroker } from "./sse.ts";
export type { SseBroadcastArgs, SseEventMap, SseEventName } from "./sse.ts";

export {
  PluginHost,
  computeHubFingerprint,
  loadConfiguredPlugins,
} from "./plugins.ts";
export type {
  ExtendedPluginContext,
  PairPluginFactory,
  PairPluginFactoryContext,
  PluginDescriptor,
  PluginRouteContext,
  PluginServerContext,
} from "./plugins.ts";

export { writeJsonAtomic } from "./fs-utils.ts";

export {
  getHubPackageVersion,
  readPackageVersion,
  resolveEffectiveBuildHash,
} from "./routes-lifecycle.ts";

export {
  DEFAULT_OVERLAY_SCRIPT_URL,
  HttpError,
  SUBRESOURCE_RETRY_JS,
  buildOverlayInjectionHtml,
  escapeJsonForScript,
  formatHostForUrl,
  isPreviewOrAutomationRequest,
  prefersJsonResponse,
  readJsonBody,
  sendJson,
  sendRedirect,
} from "./http-utils.ts";

export {
  composeHtmlDocument,
  formatOverlayThemeCss,
  formatPageThemeCss,
  renderArtifactHtml,
  resolveHtmlThemeAttrs,
  validateHtmlContent,
} from "./document-shell.ts";
export type { ComposeHtmlDocumentOptions } from "./document-shell.ts";

export { createStaticAssetHandler } from "./routes-assets.ts";
export type {
  StaticAssetHandler,
  StaticAssetHandlerOptions,
} from "./routes-assets.ts";

export { compileTailwindCss } from "./compiler/tailwind.ts";
export {
  RADIX_VALUE_EXPORTS,
  TsxCompiler,
  UI_VALUE_EXPORTS,
  VENDOR_IMPORT_ENTRIES,
} from "./compiler/tsx.ts";
export {
  bundleTsxForOfflineExport,
  readUiKitCss,
} from "./compiler/tsx-export.ts";
export type { BundleTsxOfflineOptions } from "./compiler/tsx-export.ts";

export {
  decodeJsStringLiteral,
  extractExprStringLiterals,
  findMatchingBracket,
  isIdentChar,
  isIdentStart,
  isTagNamePart,
  readJsxAttrQuotedSpan,
  readQuotedSpan,
  scanHtmlOpenTags,
  scanJsxSource,
  scanTemplateLiteral,
  singleFlight,
  skipBracedSpan,
  skipJsComment,
  skipJsTokenAt,
  skipSpaces,
  splitTopLevelCommas,
  stripLeadingJsComments,
} from "./compiler/js-scan.ts";
export type { JsxScanVisitor, ScannedJsxAttr } from "./compiler/js-scan.ts";

export {
  notifyThreadCreated,
  notifyThreadReplied,
  notifyThreadResolved,
} from "./plugin-thread-hooks.ts";

export { buildArtifactRevisionEntries } from "./routes-views.ts";
export {
  buildCollectionBackingIndex,
  isInactiveCollectionBackingArtifact,
} from "./overlay-index.ts";

export { LiveRunSchema, StatusLineSchema } from "@ryansaxe/pair-protocol";
export type {
  TargetStatusUpdateInput,
  TargetStatusUpdateResult,
} from "@ryansaxe/pair-protocol";

export {
  buildFeedbackState,
  readOverlaySidecar,
  updateOverlaySidecar,
} from "./target-state.ts";
export {
  broadcastTargetStatus,
  formatThreadRunId,
  persistTargetStatus,
  readTargetLiveStatus,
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
export {
  createTargetNotification,
  syncStoppedRunNotifications,
} from "./stopped-run-notifications.ts";

export {
  buildThreadSearchDocument,
  resolveThreadMeta,
  shouldIndexThread,
  toSafeNamespace,
} from "./thread-meta.ts";

export { wakeTargetWithMessage } from "./thread-wake.ts";

export { createPairServer } from "./server.ts";
export type { PairServerHandle, PairServerOptions } from "./server.ts";

export { computeArtifactLiveness } from "./routes-system.ts";
export type {
  HubRpcHandler,
  HubRpcRequest,
  HubRpcResponse,
} from "./routes-system.ts";
