/**
 * @ryansaxe/pair-wake: Agent CLI wake adapters, registration hooks, and multi-agent messaging.
 */
export const PACKAGE_NAME = "@ryansaxe/pair-wake";

export {
  AgentCliSchema,
  AgentIdentitySchema,
  RegisteredAgentSchema,
  toAgentLease,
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
  extractLiveSocketPid,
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
  getAncestorPids,
  getErrorCode,
  isProcessAlive,
  isSameProcessSince,
  readProcessStartMs,
} from "./process.ts";

export { listenSocket, sendSocketLines, sendSocketRequest } from "./socket.ts";
export type {
  SocketDeliverHandler,
  SocketListener,
  SocketListenerOptions,
  SocketSendOptions,
  SocketSendResult,
} from "./socket.ts";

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

export { detectCurrentAgent, isWakeOff, wakeAgent } from "./wake.ts";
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
  WakeProviderCommandSchema,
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
  buildSpawnPrompt,
  sendMessageToAgent,
  spawnAgent,
} from "./messaging.ts";

export {
  DEFAULT_PAIR_CODEX_RULE,
  checkCodexRules,
  checkReadonlySymlink,
  installCodexRules,
  resolveCodexHome,
  resolveCodexRulesPath,
} from "./setup-specs.ts";
export type {
  CodexRulesStatus,
  InstallCodexRulesOptions,
  InstallCodexRulesResult,
} from "./setup-specs.ts";

export {
  formatRegisterHelp,
  registerFromCliOptions,
  runRegisterCli,
} from "./register-cli.ts";
export type { RegisterCliIo, RegisterCliOptions } from "./register-cli.ts";

export {
  DEFAULT_WAKE_HOOK_COMMAND,
  SUPPORTED_SETUP_CLIS,
  formatSetupHelp,
  formatWakeSetupReport,
  normalizeSetupClis,
  runSetupCli,
  setupMcpConfigs,
  setupWakeHooks,
} from "./setup.ts";
export type {
  McpServerSetupSpec,
  SetupCli,
  SetupCliIo,
  SetupMcpConfigsOptions,
  SetupWakeHooksOptions,
  WakeSetupResult,
  WakeSetupStatus,
} from "./setup.ts";
