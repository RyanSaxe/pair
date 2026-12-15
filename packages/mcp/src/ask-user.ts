import { randomUUID } from "node:crypto";
import { resolveNamespace } from "@ryansaxe/pair-protocol";
import type { Anchor } from "@ryansaxe/pair-protocol";
import {
  buildThreadSearchDocument,
  toSafeNamespace,
  validateHtmlContent,
} from "@ryansaxe/pair-server";
import type { PairServerHandle } from "@ryansaxe/pair-server";
import { registerAgent } from "@ryansaxe/pair-wake";
import type { AgentIdentity } from "@ryansaxe/pair-wake";
import type { z } from "zod";
import {
  buildTargetUrls,
  maybeOpenBrowser,
  saveAgentReplyNotification,
} from "./tool-helpers.ts";
import type { LeaseSessionManager } from "./tool-helpers.ts";
import { AskUserToolInputSchema } from "./tool-schemas.ts";
import type {
  CreateToolHandlersOptions,
  PairToolHandlers,
} from "./tool-schemas.ts";

function deriveQuestionTitle(question: string, explicit?: string): string {
  const trimmed = explicit?.trim();
  if (trimmed) return trimmed;
  const firstLine =
    question
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? question.trim();
  if (firstLine.length <= 60) return firstLine;
  return `${firstLine.slice(0, 57).trimEnd()}...`;
}

interface ResolvedAskTarget {
  readonly targetId: string;
  readonly revision: number;
  readonly anchor: Anchor;
  readonly namespace: string;
  readonly providerId: string;
  readonly buildHrefs: (threadId: string) => {
    readonly href: string;
    readonly fallbackHref: string;
  };
}

function resolveAttachedTarget(
  hub: PairServerHandle,
  targetId: string,
  explicitNamespace?: string,
): ResolvedAskTarget {
  const artifact = hub.store.getArtifact(targetId);
  if (artifact) {
    const baseHref = `/a/${encodeURIComponent(artifact.id)}`;
    return {
      targetId,
      revision: artifact.currentRevision,
      anchor: { type: "page" },
      namespace:
        explicitNamespace ??
        resolveNamespace(artifact.namespace, artifact.providerId),
      providerId: artifact.providerId,
      buildHrefs: (threadId) => ({
        href: `${baseHref}#thread=${encodeURIComponent(threadId)}`,
        fallbackHref: baseHref,
      }),
    };
  }
  const collection = hub.store.getCollection(targetId);
  if (collection) {
    const baseHref = `/s/${encodeURIComponent(collection.id)}`;
    return {
      targetId,
      revision: collection.round,
      anchor: { type: "page" },
      namespace:
        explicitNamespace ??
        resolveNamespace(collection.namespace, collection.providerId),
      providerId: collection.providerId,
      buildHrefs: (threadId) => ({
        href: `${baseHref}#thread=${encodeURIComponent(threadId)}`,
        fallbackHref: baseHref,
      }),
    };
  }
  const baseHref = `/a/${encodeURIComponent(targetId)}`;
  return {
    targetId,
    revision: 1,
    anchor: { type: "page" },
    namespace: explicitNamespace ?? "ask",
    providerId: "artifact",
    buildHrefs: (threadId) => ({
      href: `${baseHref}#thread=${encodeURIComponent(threadId)}`,
      fallbackHref: baseHref,
    }),
  };
}

function resolveStandaloneTarget(
  input: z.output<typeof AskUserToolInputSchema>,
): ResolvedAskTarget {
  const context = input.context ?? { source: "agent", label: "Question" };
  return {
    targetId: `ask-${randomUUID().slice(0, 10)}`,
    revision: 1,
    anchor: {
      type: "external",
      source: context.source,
      label: context.label,
      ...(context.branch ? { branch: context.branch } : {}),
      ...(context.cwd ? { cwd: context.cwd } : {}),
      ...(context.href ? { href: context.href } : {}),
    },
    namespace: input.namespace ?? toSafeNamespace(context.source, "ask"),
    providerId: "ask",
    buildHrefs: (threadId) => ({
      href: `/?inbox=1&thread=${encodeURIComponent(threadId)}`,
      fallbackHref: "/?inbox=1",
    }),
  };
}

function resolveAskTarget(
  hub: PairServerHandle,
  input: z.output<typeof AskUserToolInputSchema>,
): ResolvedAskTarget {
  if (input.targetId) {
    return resolveAttachedTarget(hub, input.targetId, input.namespace);
  }
  return resolveStandaloneTarget(input);
}

async function registerDetectedAgentBestEffort(options: {
  readonly identity: AgentIdentity | null;
  readonly stateDir: string;
  readonly env: NodeJS.ProcessEnv;
  readonly branch?: string;
}): Promise<void> {
  if (!options.identity) return;
  try {
    await registerAgent({
      identity: options.identity,
      stateDir: options.stateDir,
      env: options.env,
      branch: options.branch ?? null,
    });
  } catch {
    // Best-effort agent registration; lease still persists on the thread.
  }
}

export function buildAskUserHandler(
  options: CreateToolHandlersOptions,
  leases: LeaseSessionManager,
): PairToolHandlers["ask_user"] {
  const { hub } = options;
  return async (rawInput) => {
    leases.refreshAll();
    const input = AskUserToolInputSchema.parse(rawInput);
    if (input.tsx !== undefined) {
      await hub.tsxCompiler.compile(input.tsx);
    }
    if (input.html !== undefined) {
      validateHtmlContent(input.html);
    }
    const env = options.env ?? process.env;
    const lease = leases.resolveForCreate(undefined) ?? undefined;
    await registerDetectedAgentBestEffort({
      identity: leases.detectedIdentity,
      stateDir: hub.store.stateDir,
      env,
      branch: input.context?.branch,
    });

    const title = deriveQuestionTitle(input.question, input.title);
    const target = resolveAskTarget(hub, input);
    const thread = hub.store.createThread(target.targetId, {
      revision: target.revision,
      anchor: target.anchor,
      namespace: target.namespace,
      title,
      options: input.options,
      lease,
      author: "agent",
      text: input.question,
      html: input.html,
      tsx: input.tsx,
    });

    const { href, fallbackHref } = target.buildHrefs(thread.id);
    hub.indexDb.upsertDocument(
      buildThreadSearchDocument(hub.store, thread, {
        namespace: target.namespace,
      }),
    );
    hub.sse.broadcast("thread:updated", {
      targetId: target.targetId,
      thread,
    });
    saveAgentReplyNotification({
      hub,
      targetId: target.targetId,
      title,
      summary: input.question,
      href,
      fallbackHref,
      namespace: target.namespace,
      providerId: target.providerId,
    });

    const urls = buildTargetUrls(options, href);
    const openedBrowser = maybeOpenBrowser({
      handlerOptions: options,
      env,
      openBrowser: input.openBrowser,
      url: urls.url,
    });
    return {
      threadId: thread.id,
      targetId: target.targetId,
      url: urls.url,
      ...(urls.phoneUrl ? { phoneUrl: urls.phoneUrl } : {}),
      openedBrowser,
    };
  };
}
