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
import type { PairServerHandle } from "@ryansaxe/pair-server";
import type { z } from "zod";
import {
  completePublishedPageRuns,
  findCollectionForArtifact,
} from "./collection-pages.ts";
import {
  announceFeedbackReply,
  assertUpdatedRevisionAfterBatch,
  buildImageContentBlocks,
  buildTargetUrls,
  collectBatchAttachments,
  maybeOpenBrowser,
  runPluginAfterTool,
  saveAgentReplyNotification,
  withToolLifecycle,
} from "./tool-helpers.ts";
import type { ToolCtx } from "./tool-helpers.ts";
import {
  AskUserToolInputSchema,
  ReadFeedbackToolInputSchema,
  ReadThreadToolInputSchema,
  ReplyFeedbackToolInputSchema,
  ReplyThreadToolInputSchema,
  SetStatusToolInputSchema,
} from "./tool-schemas.ts";
import type {
  McpContentBlock,
  ResolvedAttachmentInfo,
  SetStatusResult,
} from "./tool-schemas.ts";

const isBatchPending = (batch: FeedbackBatch): boolean =>
  batch.repliedAt === undefined && batch.outcome === undefined;

function resolveReadFeedbackNextHint(options: {
  readonly hub: PairServerHandle;
  readonly targetId: string;
  readonly allCount: number;
  readonly pendingCount: number;
  readonly guidance?: string;
}): string | undefined {
  if (options.pendingCount > 0) {
    return options.guidance
      ? undefined
      : "Next: if work is multi-step, call set_status with a brief phase update. Fetch current source with read_artifact before calling update_artifact, then close with reply_feedback.";
  }
  if (options.allCount > 0) return undefined;
  const ownerId = findCollectionForArtifact({
    hub: options.hub,
    artifactId: options.targetId,
  })?.collection.id;
  return ownerId
    ? `Note: "${options.targetId}" is a page inside collection "${ownerId}". Feedback for collection pages is stored on the collection; call read_feedback({ targetId: "${ownerId}" }).`
    : undefined;
}

export function buildReadFeedbackHandler(ctx: ToolCtx) {
  const { hub } = ctx;
  return withToolLifecycle({
    ctx,
    schema: ReadFeedbackToolInputSchema,
    run: async (input) => {
      const allBatches = hub.store.listFeedback(input.targetId);
      const pendingCount = allBatches.filter(isBatchPending).length;
      const selected = input.includeReplied
        ? allBatches
        : allBatches.filter(isBatchPending);
      const deduped = new Map<string, ResolvedAttachmentInfo>();
      const resolvedBatches = selected.map((b) =>
        collectBatchAttachments(hub.store.stateDir, b, deduped),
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
      const next = resolveReadFeedbackNextHint({
        hub,
        targetId: input.targetId,
        allCount: allBatches.length,
        pendingCount,
        guidance,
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

export function buildReplyFeedbackHandler(ctx: ToolCtx) {
  const { hub, leases } = ctx;
  return withToolLifecycle({
    ctx,
    schema: ReplyFeedbackToolInputSchema,
    afterTool: { tool: "reply_feedback", targetId: (input) => input.targetId },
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

export function buildReadThreadHandler(ctx: ToolCtx) {
  const { hub } = ctx;
  return withToolLifecycle({
    ctx,
    schema: ReadThreadToolInputSchema,
    afterTool: { tool: "read_thread", targetId: (input) => input.targetId },
    run: async (input) => {
      if (input.threadId) {
        const rawThread = hub.store.getThread(input.targetId, input.threadId);
        if (!rawThread) {
          throw new Error(
            `Thread "${input.threadId}" not found for target "${input.targetId}".`,
          );
        }
        advanceRunningThreadReadMilestone(hub, input.targetId, rawThread);
        return {
          targetId: input.targetId,
          thread: compactThreadMediaForMcp(
            hub.store,
            input.targetId,
            rawThread,
          ),
        };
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

function broadcastThreadReplyTurn(
  hub: PairServerHandle,
  input: z.output<typeof ReplyThreadToolInputSchema>,
  updated: Thread,
): void {
  const beforeRuns = readTargetLiveStatus(hub.store, input.targetId).runs;
  const isSubstantive = Boolean(input.text || input.html || input.tsx);
  const statusResult =
    isSubstantive || input.ack
      ? persistTargetStatus(hub.store, input.targetId, {
          text: isSubstantive ? "Replied to thread" : "Acknowledged",
          state: "done",
          runId: formatThreadRunId(input.threadId),
          threadId: input.threadId,
        })
      : null;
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
  if (isSubstantive) {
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

async function validateReplyThreadInput(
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

export function buildReplyThreadHandler(ctx: ToolCtx) {
  const { hub, leases } = ctx;
  return withToolLifecycle({
    ctx,
    schema: ReplyThreadToolInputSchema,
    afterTool: { tool: "reply_thread", targetId: (input) => input.targetId },
    run: async (input) => {
      await validateReplyThreadInput(hub, input);
      const wasResolved =
        hub.store.getThread(input.targetId, input.threadId)?.state ===
        "resolved";
      const updated = hub.store.addThreadMessage(
        input.targetId,
        input.threadId,
        {
          author: "agent",
          ack: input.ack,
          text: input.text,
          html: externalizeInlineReplyMedia(
            hub.store,
            input.targetId,
            input.html,
          ),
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
      const message = updated.messages.at(-1);
      if (!message) {
        throw new Error(`Thread "${input.threadId}" has no messages.`);
      }
      if (shouldIndexThread(updated)) {
        hub.indexDb.upsertDocument(
          buildThreadSearchDocument(hub.store, updated),
        );
      }
      broadcastThreadReplyTurn(hub, input, updated);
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

export function buildSetStatusHandler(ctx: ToolCtx) {
  const { hub, leases } = ctx;
  return withToolLifecycle({
    ctx,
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

function resolveStandaloneAskTarget(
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

const buildAttachedTargetHrefs = (baseHref: string) => (threadId: string) => ({
  href: `${baseHref}#thread=${encodeURIComponent(threadId)}`,
  fallbackHref: baseHref,
});

function resolveAttachedAskTarget(
  hub: PairServerHandle,
  targetId: string,
  namespace?: string,
): ResolvedAskTarget {
  const artifact = hub.store.getArtifact(targetId);
  if (artifact) {
    return {
      targetId,
      revision: artifact.currentRevision,
      anchor: { type: "page" },
      namespace:
        namespace ?? resolveNamespace(artifact.namespace, artifact.providerId),
      providerId: artifact.providerId,
      buildHrefs: buildAttachedTargetHrefs(
        `/a/${encodeURIComponent(artifact.id)}`,
      ),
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
        namespace ??
        resolveNamespace(collection.namespace, collection.providerId),
      providerId: collection.providerId,
      buildHrefs: buildAttachedTargetHrefs(baseHref),
    };
  }
  return {
    targetId,
    revision: 1,
    anchor: { type: "page" },
    namespace: namespace ?? "ask",
    providerId: "artifact",
    buildHrefs: buildAttachedTargetHrefs(`/a/${encodeURIComponent(targetId)}`),
  };
}

function resolveAskTarget(
  hub: PairServerHandle,
  input: z.output<typeof AskUserToolInputSchema>,
): ResolvedAskTarget {
  return input.targetId
    ? resolveAttachedAskTarget(hub, input.targetId, input.namespace)
    : resolveStandaloneAskTarget(input);
}

function deriveQuestionTitle(question: string, explicit?: string): string {
  const trimmed = explicit?.trim();
  if (trimmed) return trimmed;
  const firstLine =
    question
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean) ?? question.trim();
  return firstLine.length <= 60
    ? firstLine
    : `${firstLine.slice(0, 57).trimEnd()}...`;
}

export function buildAskUserHandler(ctx: ToolCtx) {
  const { hub, leases } = ctx;
  return async (rawInput: unknown) => {
    const input = AskUserToolInputSchema.parse(rawInput);
    if (input.tsx !== undefined) {
      await hub.tsxCompiler.compile(input.tsx, undefined, { kind: "reply" });
    }
    if (input.html !== undefined) validateHtmlContent(input.html);
    await leases.ensureRegistered(input.context?.branch);
    leases.refreshAll();
    const title = deriveQuestionTitle(input.question, input.title);
    const target = resolveAskTarget(hub, input);
    const thread = hub.store.createThread(target.targetId, {
      revision: target.revision,
      anchor: target.anchor,
      namespace: target.namespace,
      title,
      options: input.options,
      lease: leases.resolveForCreate(undefined) ?? undefined,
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
    hub.sse.broadcast("thread:updated", { targetId: target.targetId, thread });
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
    const urls = buildTargetUrls(ctx.options, href);
    const openedBrowser = maybeOpenBrowser({
      handlerOptions: ctx.options,
      env: ctx.options.env ?? process.env,
      openBrowser: input.openBrowser,
      url: urls.url,
    });
    if (input.targetId) leases.claimTarget(input.targetId);
    return {
      threadId: thread.id,
      targetId: target.targetId,
      url: urls.url,
      ...(urls.phoneUrl ? { phoneUrl: urls.phoneUrl } : {}),
      openedBrowser,
    };
  };
}
