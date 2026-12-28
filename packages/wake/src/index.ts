/**
 * @ryansaxe/pair-wake: Agent CLI wake adapters, registration hooks, and multi-agent messaging.
 */
export const PACKAGE_NAME = "@ryansaxe/pair-wake";

export {
  AgentCliSchema,
  AgentIdentitySchema,
  RegisteredAgentSchema,
} from "./types.ts";
export type {
  AgentCli,
  AgentIdentity,
  LaunchArgsOptions,
  ProcessRunOptions,
  ProcessRunResult,
  ProcessRunner,
  RegisteredAgent,
  SendMessageOptions,
  SendMessageResult,
  SpawnAgentOptions,
  SpawnAgentResult,
  WakeAdapter,
  WakeMode,
  WakeOptions,
  WakeResult,
} from "./types.ts";

export {
  agentFileName,
  canonicalAgentId,
  findAgent,
  findAgentByAncestorPids,
  findAgentInDefaultDirReadOnly,
  listAgents,
  matchAgent,
  registerAgent,
  resolveAgentsDir,
  resolveStateDir,
  unregisterAgent,
  validateAgentName,
} from "./registry.ts";
export type {
  FindAgentByAncestorPidsOptions,
  RegisterAgentOptions,
  RegistryOptions,
  StateDirOptions,
} from "./registry.ts";

export {
  checkReadonlySymlink,
  extractLiveSocketPid,
  getAncestorPids,
  getErrorCode,
  getErrorMessage,
  isProcessAlive,
  isSameProcessSince,
  listenSocket,
  normalizeBooleanFlags,
  parsePositivePid,
  pathExists,
  readProcessStartMs,
  resolveHomeDir,
  resolveRealPath,
  sendSocketLines,
  sendSocketRequest,
} from "./process.ts";
export type {
  SocketDeliverHandler,
  SocketListener,
  SocketListenerOptions,
  SocketSendOptions,
  SocketSendResult,
} from "./process.ts";

export {
  BUILTIN_ADAPTERS,
  antigravityAdapter,
  claudeCodeAdapter,
  codexAdapter,
  copilotAdapter,
  findAdapterByCliOrCommand,
  genericAdapter,
  getWakeAdapter,
  opencodeAdapter,
  piAdapter,
} from "./adapters.ts";

export {
  buildSpawnPrompt,
  detectCurrentAgent,
  isWakeOff,
  sendMessageToAgent,
  spawnAgent,
  wakeAgent,
} from "./wake.ts";
export type { DetectAgentOptions } from "./wake.ts";

export {
  DEFAULT_PROVIDER_TIMEOUT_MS,
  DEFAULT_SPAWN_PROVIDER_TIMEOUT_MS,
  ProviderListResponseSchema,
  ProviderMessageResponseSchema,
  ProviderRegisterResponseSchema,
  ProviderSpawnResponseSchema,
  ProviderWakeResponseSchema,
  WAKE_PROVIDER_PROTOCOL_VERSION,
  WAKE_PROVIDER_UNSUPPORTED_EXIT_CODE,
  WakeProviderVerbSchema,
  invokeWakeProvider,
  resolveConfigDir,
  resolveWakeProvider,
} from "./provider.ts";
export type {
  InvokeWakeProviderOptions,
  ProviderListResponse,
  ProviderMessageResponse,
  ProviderRegisterResponse,
  ProviderSpawnResponse,
  ProviderWakeResponse,
  ResolveWakeProviderOptions,
  WakeProviderCallResult,
  WakeProviderVerb,
} from "./provider.ts";

export {
  DEFAULT_CODEX_RULES_FILE,
  DEFAULT_CODEX_WAKE_RULE,
  checkCodexRules,
  installCodexRules,
  resolveCodexHome,
  resolveCodexRulesPath,
} from "./setup-codex.ts";
export type {
  CodexRulesStatus,
  InstallCodexRulesOptions,
  InstallCodexRulesResult,
} from "./setup-codex.ts";

export { CLI_DETECT_DIRS } from "./setup-targets.ts";

export {
  DEFAULT_WAKE_HOOK_COMMAND,
  SUPPORTED_SETUP_CLIS,
  formatRegisterHelp,
  formatSetupHelp,
  formatWakeSetupReport,
  normalizeSetupClis,
  registerFromCliOptions,
  runRegisterCli,
  runSetupCli,
  setupMcpConfigs,
  setupWakeHooks,
} from "./setup.ts";
export type {
  McpServerSetupSpec,
  RegisterCliIo,
  RegisterCliOptions,
  SetupCli,
  SetupCliIo,
  SetupExtraStepContext,
  SetupExtraStepReport,
  SetupMcpConfigsOptions,
  SetupWakeHooksOptions,
  WakeSetupResult,
  WakeSetupStatus,
} from "./setup.ts";
