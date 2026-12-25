import type { Thread, ThreadMessage } from "@ryansaxe/pair-protocol";
import type { PluginHost } from "./plugins.ts";
import type { PairStore } from "./storage.ts";

export interface ThreadHookContext {
  readonly store: PairStore;
  readonly plugins: PluginHost;
}

function resolveThreadHookOwner(ctx: ThreadHookContext, targetId: string) {
  const collection = ctx.store.getCollection(targetId) ?? undefined;
  const artifact = ctx.store.getArtifact(targetId) ?? undefined;
  const providerId = collection?.providerId ?? artifact?.providerId;
  const plugin = providerId ? ctx.plugins.getPlugin(providerId) : undefined;
  return { collection, artifact, plugin };
}

async function invokeThreadHookSafely(
  pluginId: string,
  hookName: string,
  fn: () => Promise<void> | void,
): Promise<void> {
  try {
    await fn();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`[pair] plugin "${pluginId}" ${hookName} failed: ${message}`);
  }
}

export async function notifyThreadCreated(
  ctx: ThreadHookContext,
  options: {
    readonly targetId: string;
    readonly thread: Thread;
    readonly message?: ThreadMessage;
  },
): Promise<void> {
  const message = options.message ?? options.thread.messages[0];
  if (!message) return;
  const { collection, artifact, plugin } = resolveThreadHookOwner(
    ctx,
    options.targetId,
  );
  if (!plugin?.onThreadCreated) return;
  const onThreadCreated = plugin.onThreadCreated.bind(plugin);
  await invokeThreadHookSafely(plugin.id, "onThreadCreated", () =>
    onThreadCreated({
      targetId: options.targetId,
      ...(collection ? { collection } : {}),
      ...(artifact ? { artifact } : {}),
      thread: options.thread,
      message,
    }),
  );
}

export async function notifyThreadReplied(
  ctx: ThreadHookContext,
  options: {
    readonly targetId: string;
    readonly thread: Thread;
    readonly message?: ThreadMessage;
  },
): Promise<void> {
  const message = options.message ?? options.thread.messages.at(-1);
  if (!message) return;
  const { collection, artifact, plugin } = resolveThreadHookOwner(
    ctx,
    options.targetId,
  );
  if (!plugin?.onThreadReplied) return;
  const onThreadReplied = plugin.onThreadReplied.bind(plugin);
  await invokeThreadHookSafely(plugin.id, "onThreadReplied", () =>
    onThreadReplied({
      targetId: options.targetId,
      ...(collection ? { collection } : {}),
      ...(artifact ? { artifact } : {}),
      thread: options.thread,
      message,
    }),
  );
}

export async function notifyThreadResolved(
  ctx: ThreadHookContext,
  options: {
    readonly targetId: string;
    readonly thread: Thread;
    readonly resolved: boolean;
  },
): Promise<void> {
  const { collection, artifact, plugin } = resolveThreadHookOwner(
    ctx,
    options.targetId,
  );
  if (!plugin?.onThreadResolved) return;
  const onThreadResolved = plugin.onThreadResolved.bind(plugin);
  await invokeThreadHookSafely(plugin.id, "onThreadResolved", () =>
    onThreadResolved({
      targetId: options.targetId,
      ...(collection ? { collection } : {}),
      ...(artifact ? { artifact } : {}),
      thread: options.thread,
      resolved: options.resolved,
    }),
  );
}
