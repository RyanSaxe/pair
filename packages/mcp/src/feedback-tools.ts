import { randomUUID } from "node:crypto";
import { resolveNamespace } from "@ryansaxe/pair-protocol";
import type { Anchor, FeedbackBatch, Thread } from "@ryansaxe/pair-protocol";
import {
  broadcastTargetStatus,
  buildThreadSearchDocument,
  compactThreadMediaForMcp,
  externalizeInlineReplyMedia,
  formatThreadRunId,
  notifyThreadCreated,
  notifyThreadReplied,
  notifyThreadResolved,
  persistTargetStatus,
  readTargetLiveStatus,
  shouldIndexThread,
  syncStoppedRunNotifications,
  toSafeNamespace,
  updateTargetStatus,
  validateHtmlContent,
} from "@ryansaxe/pair-server";
import type {
  PairServerHandle,
  TargetStatusUpdateResult,
} from "@ryansaxe/pair-server";
import type { z } from "zod";
import {
  completePublishedPageRuns,
  findCollectionForArtifact,
} from "./collection-tools.ts";
import {
  announceFeedbackReply,
  assertUpdatedRevisionAfterBatch,
  buildImageContentBlocks,
  buildReadFeedbackNextHint,
  buildTargetUrls,
  collectBatchAttachments,
  maybeOpenBrowser,
  runPluginAfterTool,
  saveAgentReplyNotification,
} from "./tool-helpers.ts";
import type { LeaseSessionManager } from "./tool-helpers.ts";
import { withToolLifecycle } from "./tool-registry.ts";
import {
  AskUserToolInputSchema,
  ReadFeedbackToolInputSchema,
  ReadThreadToolInputSchema,
  ReplyFeedbackToolInputSchema,
  ReplyThreadToolInputSchema,
  SetStatusToolInputSchema,
} from "./tool-schemas.ts";
import type {
  CreateToolHandlersOptions,
  McpContentBlock,
  PairToolHandlers,
  ResolvedAttachmentInfo,
  SetStatusResult,
} from "./tool-schemas.ts";

function isBatchPending(batch: FeedbackBatch): boolean {
  return batch.repliedAt === undefined && batch.outcome === undefined;
}

export function buildReadFeedbackHandler(
  options: CreateToolHandlersOptions,
  leases: LeaseSessionManager,
): PairToolHandlers["read_feedback"] {
  const { hub } = options;
  return withToolLifecycle({
    hub,
    leases,
    schema: ReadFeedbackToolInputSchema,
    run: async (input) => {
      const allBatches = hub.store.listFeedback(input.targetId);
      const pendingCount = allBatches.filter(isBatchPending).length;
      const owningCollectionId =
        allBatches.length === 0
          ? (findCollectionForArtifact({ hub, artifactId: input.targetId })
              ?.collection.id ?? null)
          : null;
      const selected = input.includeReplied
        ? allBatches
        : allBatches.filter(isBatchPending);
      const deduped = new Map<string, ResolvedAttachmentInfo>();
      const resolvedBatches = selected.map((batch) =>
        collectBatchAttachments(hub.store.stateDir, batch, deduped),
      );
      const attachments = [...deduped.values()];
      const imageBlocks = buildImageContentBlocks(attachments);
      if (pendingCount > 0) {
        updateTargetStatus(hub, input.targetId, {
          text: "Read feedback",
          state: "running",
          runId: "main",
        });
      }
      const guidance = await runPluginAfterTool({
        hub,
        tool: "read_feedback",
        targetId: input.targetId,
        input: { ...input },
        result: {
          targetId: input.targetId,
          pendingCount,
          batches: resolvedBatches,
        },
      });
      const next = buildReadFeedbackNextHint({
        pendingCount,
        guidance,
        targetId: input.targetId,
        owningCollectionId,
      });
      const textPayload = {
        targetId: input.targetId,
        pendingCount,
        batches: resolvedBatches,
        attachments,
        ...(next ? { next } : {}),
        ...(guidance ? { guidance } : {}),
      };
      const content: McpContentBlock[] = [
        { type: "text", text: JSON.stringify(textPayload, null, 2) },
        ...imageBlocks,
      ];
      return {
        targetId: input.targetId,
        pendingCount,
        batches: resolvedBatches,
        attachments,
        imageBlocks,
        content,
        ...(guidance ? { guidance } : {}),
      };
    },
  });
}

export function buildReplyFeedbackHandler(
  options: CreateToolHandlersOptions,
  leases: LeaseSessionManager,
): PairToolHandlers["reply_feedback"] {
  const { hub } = options;
  return withToolLifecycle({
    hub,
    leases,
    schema: ReplyFeedbackToolInputSchema,
    afterTool: {
      tool: "reply_feedback",
      targetId: (input) => input.targetId,
    },
    run: async (input) => {
      const existing = hub.store.getFeedback(input.targetId, input.batchId);
      if (!existing) {
        throw new Error(
          `Feedback batch "${input.batchId}" not found for target "${input.targetId}".`,
        );
      }
      if (input.outcome === "updated") {
        assertUpdatedRevisionAfterBatch(hub, input.targetId, existing);
      }
      const updated = hub.store.replyFeedback(input.targetId, input.batchId, {
        outcome: input.outcome,
        text: input.text,
        summary: input.summary,
      });
      if (!updated) {
        throw new Error(
          `Feedback batch "${input.batchId}" not found for target "${input.targetId}".`,
        );
      }
      const claim = leases.claimTarget(input.targetId);
      const replySummary = input.summary ?? input.text;
      updateTargetStatus(hub, input.targetId, {
        text: "Replied to feedback",
        state: "done",
        runId: "main",
      });
      const collection = hub.store.getCollection(input.targetId);
      if (collection) completePublishedPageRuns(hub, collection);
      await announceFeedbackReply({
        hub,
        targetId: input.targetId,
        batch: updated,
        outcome: input.outcome,
        text: input.text,
        summary: replySummary,
      });
      return {
        feedback: updated,
        ...(input.text === undefined ? {} : { text: input.text }),
        ...(replySummary === undefined ? {} : { summary: replySummary }),
        ...(claim.takenOverFrom ? { takenOverFrom: claim.takenOverFrom } : {}),
      };
    },
  });
}

function advanceRunningThreadReadMilestone(
  hub: PairServerHandle,
  targetId: string,
  thread: Thread,
): void {
  if (
    thread.state === "resolved" ||
    thread.messages.at(-1)?.author !== "reviewer"
  ) {
    return;
  }
  const runId = formatThreadRunId(thread.id);
  const existing = readTargetLiveStatus(hub.store, targetId).runs[runId];
  const lastStep = existing?.steps.at(-1)?.text;
  if (
    existing?.state === "running" &&
    lastStep !== "Sent to agent" &&
    lastStep !== "Reading thread"
  ) {
    return;
  }
  updateTargetStatus(hub, targetId, {
    text: "Reading thread",
    state: "running",
    runId,
    threadId: thread.id,
  });
}

export function buildReadThreadHandler(
  options: CreateToolHandlersOptions,
  leases: LeaseSessionManager,
): PairToolHandlers["read_thread"] {
  const { hub } = options;
  return withToolLifecycle({
    hub,
    leases,
    schema: ReadThreadToolInputSchema,
    afterTool: {
      tool: "read_thread",
      targetId: (input) => input.targetId,
    },
    run: async (input) => {
      if (input.threadId) {
        const rawThread = hub.store.getThread(input.targetId, input.threadId);
        if (!rawThread) {
          throw new Error(
            `Thread "${input.threadId}" not found for target "${input.targetId}".`,
          );
        }
        advanceRunningThreadReadMilestone(hub, input.targetId, rawThread);
        const thread = compactThreadMediaForMcp(
          hub.store,
          input.targetId,
          rawThread,
        );
        return { targetId: input.targetId, thread };
      }
      return {
        targetId: input.targetId,
        threads: hub.store
          .listThreads(input.targetId)
          .map((t) => compactThreadMediaForMcp(hub.store, input.targetId, t)),
      };
    },
  });
}

function persistThreadReplyRunStatus(options: {
  readonly hub: PairServerHandle;
  readonly input: z.output<typeof ReplyThreadToolInputSchema>;
}): TargetStatusUpdateResult | null {
  const { hub, input } = options;
  const isSubstantive = Boolean(input.text || input.html || input.tsx);
  if (!isSubstantive && !input.ack) return null;
  return persistTargetStatus(hub.store, input.targetId, {
    text: isSubstantive ? "Replied to thread" : "Acknowledged",
    state: "done",
    runId: formatThreadRunId(input.threadId),
    threadId: input.threadId,
  });
}

function broadcastThreadReplyTurn(options: {
  readonly hub: PairServerHandle;
  readonly input: z.output<typeof ReplyThreadToolInputSchema>;
  readonly updated: Thread;
}): void {
  const { hub, input, updated } = options;
  const beforeRuns = readTargetLiveStatus(hub.store, input.targetId).runs;
  const statusResult = persistThreadReplyRunStatus({ hub, input });
  // Broadcast thread:updated before progress:updated so the overlay receives
  // the new reply and finished run state in one atomic snapshot.
  hub.sse.broadcast("thread:updated", {
    targetId: input.targetId,
    thread: updated,
  });
  if (statusResult) {
    broadcastTargetStatus(hub.sse, input.targetId, statusResult);
    syncStoppedRunNotifications(hub, input.targetId, {
      before: beforeRuns,
      after: statusResult.runs,
    });
  }
  if (input.text || input.html || input.tsx) {
    saveAgentReplyNotification({
      hub,
      targetId: input.targetId,
      title: "Agent replied",
      summary: input.text ?? "Agent responded on thread",
      thread: updated,
      threadId: updated.id,
    });
  }
}

async function validateThreadReplyBody(
  hub: PairServerHandle,
  input: z.output<typeof ReplyThreadToolInputSchema>,
): Promise<void> {
  if (!input.ack && !input.text && !input.html && !input.tsx) {
    throw new Error(
      "reply_thread requires at least one of ack: true, text, html, or tsx.",
    );
  }
  if (input.tsx !== undefined) {
    await hub.tsxCompiler.compile(input.tsx, undefined, { kind: "reply" });
  }
  if (input.html !== undefined) validateHtmlContent(input.html);
}

export function buildReplyThreadHandler(
  options: CreateToolHandlersOptions,
  leases: LeaseSessionManager,
): PairToolHandlers["reply_thread"] {
  const { hub } = options;
  return withToolLifecycle({
    hub,
    leases,
    schema: ReplyThreadToolInputSchema,
    afterTool: {
      tool: "reply_thread",
      targetId: (input) => input.targetId,
    },
    run: async (input) => {
      await validateThreadReplyBody(hub, input);
      const wasResolved =
        hub.store.getThread(input.targetId, input.threadId)?.state ===
        "resolved";
      const externalizedHtml = externalizeInlineReplyMedia(
        hub.store,
        input.targetId,
        input.html,
      );
      const updated = hub.store.addThreadMessage(
        input.targetId,
        input.threadId,
        {
          author: "agent",
          ack: input.ack,
          text: input.text,
          html: externalizedHtml,
          tsx: input.tsx,
          state: input.state,
        },
      );
      if (!updated) {
        throw new Error(
          `Thread "${input.threadId}" not found for target "${input.targetId}".`,
        );
      }
      const claim = leases.claimTarget(input.targetId);
      const message = updated.messages[updated.messages.length - 1];
      if (!message) {
        throw new Error(`Thread "${input.threadId}" has no messages.`);
      }
      if (shouldIndexThread(updated)) {
        hub.indexDb.upsertDocument(
          buildThreadSearchDocument(hub.store, updated),
        );
      }
      broadcastThreadReplyTurn({ hub, input, updated });
      await notifyThreadReplied(hub, {
        targetId: input.targetId,
        thread: updated,
        message,
      });
      const isResolvedNow = updated.state === "resolved";
      if (wasResolved !== isResolvedNow) {
        await notifyThreadResolved(hub, {
          targetId: input.targetId,
          thread: updated,
          resolved: isResolvedNow,
        });
      }
      return {
        targetId: input.targetId,
        thread: updated,
        message,
        ...(claim.takenOverFrom ? { takenOverFrom: claim.takenOverFrom } : {}),
      };
    },
  });
}

export function buildSetStatusHandler(
  options: CreateToolHandlersOptions,
  leases: LeaseSessionManager,
): PairToolHandlers["set_status"] {
  const { hub } = options;
  return withToolLifecycle({
    hub,
    leases,
    schema: SetStatusToolInputSchema,
    run: async (input): Promise<SetStatusResult> => {
      leases.claimTarget(input.targetId, { onlyIfDeadOrUnowned: true });
      const result = updateTargetStatus(hub, input.targetId, {
        text: input.text,
        runId: input.runId,
        label: input.label,
        state: input.state,
        threadId: input.threadId,
        guardUnansweredThread: true,
      });
      return {
        ok: true,
        targetId: input.targetId,
        ...(result.status ? { status: result.status } : {}),
        runs: result.runs,
        ...(result.warning ? { warning: result.warning } : {}),
      };
    },
  });
}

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
    const baseHref =
      collection.baseHref ?? `/s/${encodeURIComponent(collection.id)}`;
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

export function buildAskUserHandler(
  options: CreateToolHandlersOptions,
  leases: LeaseSessionManager,
): PairToolHandlers["ask_user"] {
  const { hub } = options;
  return async (rawInput) => {
    const input = AskUserToolInputSchema.parse(rawInput);
    if (input.tsx !== undefined) {
      await hub.tsxCompiler.compile(input.tsx, undefined, { kind: "reply" });
    }
    if (input.html !== undefined) {
      validateHtmlContent(input.html);
    }
    await leases.ensureRegistered(input.context?.branch);
    leases.refreshAll();
    const env = options.env ?? process.env;
    const lease = leases.resolveForCreate(undefined) ?? undefined;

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
    await notifyThreadCreated(hub, {
      targetId: target.targetId,
      thread,
      message: thread.messages[0],
    });
    saveAgentReplyNotification({
      hub,
      targetId: target.targetId,
      title,
      summary: input.question,
      threadId: thread.id,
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
