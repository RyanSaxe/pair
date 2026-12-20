import { spawn } from "node:child_process";
import type {
  PluginAfterToolEvent,
  PluginAfterToolName,
} from "@ryansaxe/pair-protocol";
import type { PairServerHandle } from "@ryansaxe/pair-server";
import type { CreateToolHandlersOptions } from "./tool-schemas.ts";

export function isTestProcess(env: NodeJS.ProcessEnv): boolean {
  return (
    env.NODE_ENV === "test" ||
    process.env.NODE_ENV === "test" ||
    process.env.NODE_TEST_CONTEXT !== undefined
  );
}

function resolveBrowserCommand(url: string): [string, readonly string[]] {
  if (process.platform === "darwin") return ["open", [url]];
  if (process.platform === "win32") return ["cmd", ["/c", "start", "", url]];
  return ["xdg-open", [url]];
}

function defaultOpenBrowserUrl(url: string): void {
  if (isTestProcess(process.env)) return;
  const [command, args] = resolveBrowserCommand(url);
  try {
    const child = spawn(command, [...args], {
      detached: true,
      stdio: "ignore",
    });
    child.on("error", () => undefined);
    child.unref();
  } catch {
    // Best-effort browser open; never fail if launcher is unavailable.
  }
}

export function maybeOpenBrowser(options: {
  readonly handlerOptions: CreateToolHandlersOptions;
  readonly env: NodeJS.ProcessEnv;
  readonly openBrowser: boolean;
  readonly url: string;
}): boolean {
  const { handlerOptions, env, openBrowser, url } = options;
  const wakeOff = (env.PAIR_WAKE ?? "").trim().toLowerCase() === "off";
  if (!openBrowser || wakeOff || handlerOptions.hub.sse.clientCount() !== 0) {
    return false;
  }
  const injected = handlerOptions.openBrowserUrl;
  if (!injected && isTestProcess(env)) {
    return false;
  }
  const opener = injected ?? defaultOpenBrowserUrl;
  try {
    opener(url);
    return true;
  } catch {
    return false;
  }
}

const GENERIC_PROVIDERS = new Set(["artifact", "collection", "ask"]);

export function resolveTargetProviderId(
  hub: PairServerHandle,
  targetId: string,
): string | undefined {
  const collection = hub.store.getCollection(targetId);
  if (collection) return collection.providerId;
  const artifact = hub.store.getArtifact(targetId);
  if (artifact) return artifact.providerId;
  return undefined;
}

export async function runPluginAfterTool(options: {
  readonly hub: PairServerHandle;
  readonly tool: PluginAfterToolName;
  readonly targetId: string;
  readonly providerId?: string;
  readonly input: Record<string, unknown>;
  readonly result: Record<string, unknown>;
}): Promise<string | undefined> {
  const providerId =
    options.providerId ??
    resolveTargetProviderId(options.hub, options.targetId);
  if (!providerId || GENERIC_PROVIDERS.has(providerId)) {
    return undefined;
  }
  const plugin = options.hub.plugins.getPlugin(providerId);
  if (!plugin?.afterTool) {
    return undefined;
  }
  const event: PluginAfterToolEvent = {
    tool: options.tool,
    targetId: options.targetId,
    providerId,
    input: options.input,
    result: options.result,
  };
  const raw = await plugin.afterTool(event);
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}
