import type {
  PairPlugin,
  Thread,
  ThreadMessage,
} from "@ryansaxe/pair-protocol";
import type { PluginHost } from "./plugins.ts";
import type { PairStore } from "./storage.ts";

interface ThreadHookContext {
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

async function dispatchThreadHook(options: {
  readonly ctx: ThreadHookContext;
  readonly targetId: string;
  readonly hookName: string;
  readonly invoke: (
    plugin: PairPlugin,
    base: {
      readonly targetId: string;
      readonly collection?: ReturnType<PairStore["getCollection"]> & object;
      readonly artifact?: ReturnType<PairStore["getArtifact"]> & object;
    },
  ) => Promise<void> | void | undefined;
}): Promise<void> {
  const { ctx, targetId, hookName, invoke } = options;
  const { collection, artifact, plugin } = resolveThreadHookOwner(
    ctx,
    targetId,
  );
  if (!plugin) return;
  try {
    await invoke(plugin, {
      targetId,
      ...(collection ? { collection } : {}),
      ...(artifact ? { artifact } : {}),
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.warn(`[pair] plugin "${plugin.id}" ${hookName} failed: ${msg}`);
  }
}

export function notifyThreadCreated(
  ctx: ThreadHookContext,
  options: {
    readonly targetId: string;
    readonly thread: Thread;
    readonly message?: ThreadMessage;
  },
): Promise<void> {
  const message = options.message ?? options.thread.messages[0];
  if (!message) return Promise.resolve();
  return dispatchThreadHook({
    ctx,
    targetId: options.targetId,
    hookName: "onThreadCreated",
    invoke: (plugin, base) =>
      plugin.onThreadCreated?.({ ...base, thread: options.thread, message }),
  });
}

export function notifyThreadReplied(
  ctx: ThreadHookContext,
  options: {
    readonly targetId: string;
    readonly thread: Thread;
    readonly message?: ThreadMessage;
  },
): Promise<void> {
  const message = options.message ?? options.thread.messages.at(-1);
  if (!message) return Promise.resolve();
  return dispatchThreadHook({
    ctx,
    targetId: options.targetId,
    hookName: "onThreadReplied",
    invoke: (plugin, base) =>
      plugin.onThreadReplied?.({ ...base, thread: options.thread, message }),
  });
}

export function notifyThreadResolved(
  ctx: ThreadHookContext,
  options: {
    readonly targetId: string;
    readonly thread: Thread;
    readonly resolved: boolean;
  },
): Promise<void> {
  return dispatchThreadHook({
    ctx,
    targetId: options.targetId,
    hookName: "onThreadResolved",
    invoke: (plugin, base) =>
      plugin.onThreadResolved?.({
        ...base,
        thread: options.thread,
        resolved: options.resolved,
      }),
  });
}
