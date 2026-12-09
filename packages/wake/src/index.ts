/**
 * @pair/wake: Agent CLI wake adapters, registration hooks, and multi-agent messaging.
 */
export const PACKAGE_NAME = "@pair/wake";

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
  findAgent,
  listAgents,
  matchAgent,
  registerAgent,
  resolveAgentsDir,
  resolveStateDir,
  unregisterAgent,
  validateAgentName,
} from "./registry.ts";
export type {
  RegisterAgentOptions,
  RegistryOptions,
  StateDirOptions,
} from "./registry.ts";

export {
  listenSocket,
  sendSocketLine,
  sendSocketLines,
  sendSocketRequest,
} from "./socket.ts";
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

export { detectCurrentAgent, wakeAgent } from "./wake.ts";
export type { DetectAgentOptions } from "./wake.ts";

export {
  buildSpawnPrompt,
  sendMessageToAgent,
  spawnAgent,
} from "./messaging.ts";

export {
  DEFAULT_PAIR_CODEX_RULE,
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
