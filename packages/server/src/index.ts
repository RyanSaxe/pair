export {
  DEFAULT_HUB_HOST,
  DEFAULT_HUB_PORT,
  ServerConfigPatchSchema,
  ServerConfigSchema,
  ThemePatchSchema,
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
} from "./storage.ts";
export type {
  AddRevisionInput,
  AddThreadMessageInput,
  AgreeThreadInput,
  CreateArtifactInput,
  CreateCollectionInput,
  CreateFeedbackInput,
  CreateThreadInput,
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
export type { SseBrokerOptions, SseEventName } from "./sse.ts";

export { PluginHost } from "./plugins.ts";
export type {
  ExtendedPluginContext,
  PluginRoute,
  PluginRouteContext,
} from "./plugins.ts";

export { createPairServer } from "./server.ts";
export type { PairServerHandle, PairServerOptions } from "./server.ts";

export const PACKAGE_NAME = "@pair/server";
